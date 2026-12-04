import type { DatabaseSync } from "node:sqlite";
import { goalRequirementsCurrentSql } from "./sqlite-goal-requirements.js";
import { DomainError } from "../../domain/errors.js";
import { isCurrentGoalBusinessSignature, loadGoalCheckCandidate } from "./sqlite-goal-lifecycle.js";
import { settleGoalInspection } from "../../domain/work/goal-control-transition.js";
import type { GoalInspectionCapacityReader } from "../../application/ports/goal-liveness.js";
import { interjectionActionReceipt } from './sqlite-goal-interjections.js';

/** Capture the current business watermark when a recovery actually starts, rather than when it was queued. */
export function rebaseRecoveryAtClaim(db: DatabaseSync, inputId: string, now: string, capacity?: GoalInspectionCapacityReader): void {
  const intent=db.prepare(`SELECT i.goal_input_id,l.epoch,intent.input_id AS typed_input FROM joi_inbox_messages i
    JOIN joi_goal_liveness l ON l.goal_input_id=i.goal_input_id LEFT JOIN joi_goal_intents intent ON intent.input_id=i.input_id
    WHERE i.input_id=? AND i.status='PENDING' AND (intent.status IN ('PENDING','FAILED') AND intent.epoch=l.epoch
      AND intent.kind IN ('RECOVER','INSPECT','RECONCILE') OR intent.input_id IS NULL AND i.input_id LIKE 'joi_recovery:goal:%')`).get(inputId);
  if(typeof intent?.goal_input_id!=='string')return;
  const candidate=loadGoalCheckCandidate(db,intent.goal_input_id,now,undefined,capacity);
  if(candidate===undefined)return;
  if(intent.typed_input===null)db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
    VALUES (?,?,?,?,'RECOVER',?,'PENDING',?)`).run(inputId,inputId,candidate.goalInputId,candidate.epoch,candidate.businessSignature,now);
  else db.prepare(`UPDATE joi_goal_intents SET fact_signature=?,status='PENDING',receipt_kind=NULL,receipt_reference=NULL,completed_at=NULL
    WHERE input_id=? AND status IN ('PENDING','FAILED')`).run(candidate.businessSignature,inputId);
  db.prepare(`UPDATE joi_goal_liveness SET business_signature=?,no_progress_count=CASE WHEN ? THEN 0 ELSE no_progress_count END,
    recovery_signature=CASE WHEN ? THEN NULL WHEN no_progress_count>0 AND (recovery_signature IS NULL OR substr(recovery_signature,1,3)<>'v2:') THEN ? ELSE recovery_signature END,
    last_business_progress_at=CASE WHEN ? THEN ? ELSE last_business_progress_at END WHERE goal_input_id=? AND epoch=?`)
    .run(candidate.businessSignature,candidate.businessChanged ? 1 : 0,candidate.businessChanged ? 1 : 0,candidate.businessSignature,
      candidate.businessChanged ? 1 : 0,now,candidate.goalInputId,candidate.epoch);
}

/** Recovery completion requires committed goal work, not a model's completion declaration. */
export function assertRecoveryPostcondition(db: DatabaseSync, inputId: string, turnId: string, now: string, capacity?: GoalInspectionCapacityReader): void {
  const interjection=db.prepare('SELECT reviewed_at FROM joi_goal_interjection_reviews WHERE turn_id=?').get(turnId);
  if(interjection!==undefined){
    if(interjection.reviewed_at===null)throw new DomainError('goal_interjection_review_invalid','The claimed interjection batch still needs an inspection receipt.');
    const action=interjectionActionReceipt(db,turnId);
    if(action.required&&action.reference===undefined)throw new DomainError('goal_interjection_review_invalid','Commit the selected planning action or real user decision before finishing the review.');
    db.prepare(`UPDATE joi_goal_intents SET receipt_kind=?,receipt_reference=? WHERE input_id=?`).run(action.reference===undefined?'WAIT_CONFIRMED':'ACTION_COMMITTED',action.reference??turnId,inputId);
    return;
  }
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
    WHERE t.turn_id=? AND t.input_id=? AND w.input_id=? AND update_action.effective=1
      AND substr(update_action.action_id,1,length(?)+1)=? || ':' LIMIT 1`).get(turnId,inputId,intent.goal_input_id,turnId,turnId);
  const direction=db.prepare(`SELECT d.action_id FROM joi_work_directions d JOIN partner_runs r USING(run_id)
    JOIN work_items w ON w.work_id=r.work_id JOIN joi_turns t ON t.turn_id=d.turn_id
    WHERE t.turn_id=? AND t.input_id=? AND w.input_id=?
      AND (d.observed_at IS NOT NULL OR (r.status='RUNNING' AND d.sequence=(SELECT MAX(sequence) FROM joi_work_directions WHERE run_id=r.run_id)
        AND ${goalRequirementsCurrentSql("w.input_id","d.requirements_revision")})) LIMIT 1`).get(turnId,inputId,intent.goal_input_id);
  let kind: string | undefined;
  let reference: string | undefined;
  if (typeof action?.dispatch_plan_id==='string') { kind="ACTION_COMMITTED";reference=action.dispatch_plan_id; }
  else if (typeof direction?.action_id==='string') { kind="ACTION_COMMITTED";reference=direction.action_id; }
  else if (typeof brief?.action_id==='string') { kind="ACTION_COMMITTED";reference=brief.action_id; }
  else if (settlement?.facts.terminal==='SUCCESS' || settlement?.facts.terminal==='GAPS') { kind="GOAL_SETTLED";reference=intent.goal_input_id; }
  else if (candidate?.facts.waitingUser) { kind="USER_GATE_CREATED";reference=intent.goal_input_id; }
  else if (candidate?.facts.pausedReason!==undefined) { kind="BUDGET_EXHAUSTED";reference=candidate.facts.pausedReason; }
  else if (candidate!==undefined && isCurrentGoalBusinessSignature(intent.fact_signature) && intent.fact_signature!==candidate.businessSignature) {
    kind="EVIDENCE_ADVANCED";reference=candidate.businessSignature;
  }
  else if (settlement?.hasKnownNextStep || settlement?.hasPendingInput || candidate?.partnerHealthyExecution) {
    kind="WAIT_CONFIRMED";
    const partner = inputId.startsWith("joi_stability:branch:") ? db.prepare(`SELECT r.run_id FROM work_items w
      JOIN dispatch_attempts a ON a.work_id=w.work_id AND a.status='RUNNING'
      JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id AND r.status='RUNNING'
      JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id AND s.state='RUNNING'
      WHERE w.input_id=? AND w.status='RUNNING' ORDER BY s.last_progress_at DESC,r.run_id LIMIT 1`).get(intent.goal_input_id) : undefined;
    reference=typeof partner?.run_id==="string" ? partner.run_id : intent.goal_input_id;
    const deadline=new Date(Date.parse(now)+180_000).toISOString();
    db.prepare(`UPDATE joi_goal_liveness SET next_check_at=CASE WHEN next_check_at IS NULL OR next_check_at>? THEN ? ELSE next_check_at END
      WHERE goal_input_id=?`).run(deadline,deadline,intent.goal_input_id);
  }
  if (kind===undefined || reference===undefined) {
    kind=!isCurrentGoalBusinessSignature(intent.fact_signature) ? "BASELINE_UNAVAILABLE" : "NO_ACTION";
    reference=candidate?.businessSignature ?? intent.goal_input_id;
  }
  db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,receipt_kind,receipt_reference,created_at)
    VALUES (?,?,?,?,?,?,'RUNNING',?,?,?) ON CONFLICT(input_id) DO UPDATE SET receipt_kind=excluded.receipt_kind,receipt_reference=excluded.receipt_reference`)
    .run(inputId,inputId,intent.goal_input_id,Number(intent.current_epoch ?? 1),intent.kind ?? "RECOVER",candidate?.businessSignature ?? "",kind,reference,now);
  if(candidate!==undefined && ['ACTION_COMMITTED','EVIDENCE_ADVANCED','GOAL_SETTLED'].includes(kind)) {
    db.prepare("UPDATE joi_goal_liveness SET business_signature=?,last_business_progress_at=? WHERE goal_input_id=? AND epoch=?")
      .run(candidate.businessSignature,now,candidate.goalInputId,candidate.epoch);
  }
  if (intent.kind==='INSPECT' && candidate!==undefined && typeof intent.fact_signature==='string') {
    const watermark=settleGoalInspection({ inspectedSignature: intent.fact_signature,currentSignature: candidate.businessSignature });
    db.prepare(`UPDATE joi_goal_liveness SET inspected_business_signature=?,pending_inspection_signature=?,
      updated_at=? WHERE goal_input_id=? AND epoch=?`)
      .run(watermark.inspectedSignature,watermark.pendingSignature ?? null,now,intent.goal_input_id,candidate.epoch);
  }
}
