import type { DatabaseSync } from "node:sqlite";
import { DomainError } from "../../domain/errors.js";
import { loadGoalCheckCandidate } from "./sqlite-goal-lifecycle.js";
import { settleGoalInspection } from "../../domain/work/goal-control-transition.js";
import type { GoalInspectionCapacityReader } from "../../application/ports/goal-liveness.js";

/** Recovery completion requires committed goal work, not a model's completion declaration. */
export function assertRecoveryPostcondition(db: DatabaseSync, inputId: string, turnId: string, now: string, capacity?: GoalInspectionCapacityReader): void {
  const intent = db.prepare(`SELECT i.goal_input_id,intent.kind,intent.fact_signature,intent.epoch,intent.receipt_kind,
      l.epoch AS current_epoch FROM joi_inbox_messages i
    LEFT JOIN joi_goal_intents intent ON intent.input_id=i.input_id
    LEFT JOIN joi_goal_liveness l ON l.goal_input_id=i.goal_input_id
    WHERE i.input_id=? AND (intent.kind IN ('RECOVER','INSPECT','RECONCILE') OR i.input_id LIKE 'joi_recovery:goal:%')`).get(inputId);
  if (typeof intent?.goal_input_id !== "string") return;
  if (typeof intent.epoch==='number' && intent.epoch!==intent.current_epoch) throw new DomainError("joi_turn_fenced", "The goal execution epoch has changed.");
  if (db.prepare("SELECT 1 FROM joi_main_turn_supervision WHERE turn_id=? AND state IN ('STOPPING','STOP_UNCONFIRMED')").get(turnId)!==undefined) {
    throw new DomainError("joi_turn_fenced", "This execution is stopping and cannot commit a new outcome.");
  }
  const action = db.prepare(`SELECT p.dispatch_plan_id FROM dispatch_plans p
    JOIN joi_turns t ON t.turn_id=p.turn_id
    JOIN dispatch_attempts a ON a.dispatch_plan_id=p.dispatch_plan_id
    JOIN work_items w ON w.work_id=a.work_id AND w.input_id=?
    WHERE t.turn_id=? AND t.input_id=? LIMIT 1`).get(intent.goal_input_id,turnId,inputId);
  const candidate = loadGoalCheckCandidate(db,intent.goal_input_id,now,undefined,capacity);
  const settlement = loadGoalCheckCandidate(db,intent.goal_input_id,now,turnId,capacity);
  const brief=db.prepare(`SELECT update_action.action_id FROM joi_work_brief_updates update_action
    JOIN work_items w ON w.work_id=update_action.work_id JOIN joi_turns t ON t.workbench_id=w.workbench_id
    WHERE t.turn_id=? AND t.input_id=? AND w.input_id=?
      AND substr(update_action.action_id,1,length(?)+1)=? || ':' LIMIT 1`).get(turnId,inputId,intent.goal_input_id,turnId,turnId);
  let kind: string | undefined;
  let reference: string | undefined;
  if (typeof action?.dispatch_plan_id==='string') { kind="ACTION_COMMITTED";reference=action.dispatch_plan_id; }
  else if (typeof brief?.action_id==='string') { kind="ACTION_COMMITTED";reference=brief.action_id; }
  else if (settlement?.facts.terminal==='SUCCESS' || settlement?.facts.terminal==='GAPS') { kind="GOAL_SETTLED";reference=intent.goal_input_id; }
  else if (candidate?.facts.waitingUser) { kind="USER_GATE_CREATED";reference=intent.goal_input_id; }
  else if (candidate?.facts.pausedReason!==undefined) { kind="BUDGET_EXHAUSTED";reference=candidate.facts.pausedReason; }
  else if (candidate?.partnerHealthyExecution) {
    kind="WAIT_CONFIRMED";reference=intent.goal_input_id;
    const deadline=new Date(Date.parse(now)+180_000).toISOString();
    db.prepare(`UPDATE joi_goal_liveness SET next_check_at=CASE WHEN next_check_at IS NULL OR next_check_at>? THEN ? ELSE next_check_at END
      WHERE goal_input_id=?`).run(deadline,deadline,intent.goal_input_id);
  } else if (candidate!==undefined && typeof intent.fact_signature==='string' && intent.fact_signature!==candidate.businessSignature) {
    kind="EVIDENCE_ADVANCED";reference=candidate.businessSignature;
  }
  if (kind===undefined || reference===undefined) throw new DomainError("joi_intent_postcondition_missing", "Recovery must commit a goal action or a verified recovery receipt before ending.");
  db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,receipt_kind,receipt_reference,created_at)
    VALUES (?,?,?,?,?,?,'RUNNING',?,?,?) ON CONFLICT(input_id) DO UPDATE SET receipt_kind=excluded.receipt_kind,receipt_reference=excluded.receipt_reference`)
    .run(inputId,inputId,intent.goal_input_id,Number(intent.current_epoch ?? 1),intent.kind ?? "RECOVER",candidate?.businessSignature ?? "",kind,reference,now);
  if (intent.kind==='INSPECT' && candidate!==undefined && typeof intent.fact_signature==='string') {
    const watermark=settleGoalInspection({ inspectedSignature: intent.fact_signature,currentSignature: candidate.businessSignature });
    db.prepare(`UPDATE joi_goal_liveness SET inspected_business_signature=?,pending_inspection_signature=?,
      next_check_at=CASE WHEN ? THEN ? ELSE next_check_at END WHERE goal_input_id=? AND epoch=?`)
      .run(watermark.inspectedSignature,watermark.pendingSignature ?? null,watermark.pendingSignature===undefined ? 0 : 1,now,intent.goal_input_id,candidate.epoch);
  }
}
