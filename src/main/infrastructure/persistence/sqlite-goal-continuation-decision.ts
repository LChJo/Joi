import type { DatabaseSync } from "node:sqlite";
import { GOAL_UNSETTLED_TURN_SQL } from "./sqlite-goal-execution-guard.js";
import { joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import { loadGoalRequirements } from "./sqlite-goal-requirements-repository.js";
import { GOAL_CONTINUATION_WAIT_MS, GOAL_NO_PROGRESS_LIMIT } from "../../domain/work/goal-lifecycle.js";
import { GOAL_CONTINUATION_STALLED_PROMPT } from "../../../shared/joi.js";

export const CONTINUATION_STALLED_SQL = "m.continuation_stalled_revision IS rs.revision";
export const CONTINUATION_PAUSED_SQL = `(m.continuation_used >= m.continuation_allowance OR ${CONTINUATION_STALLED_SQL})`;
export const CONTINUATION_SUPPLEMENT_GATE_REASON = "goal_continuation_recovery_exhausted";

// Ordinary continuation grants have a deadline; exhausted recovery is a user-only decision.
export const AUTO_CONTINUATION_GATE_SQL = `gate.status='WAITING_INPUT' AND gate.reason_code='goal_continuation_required'`;
export function continuationDeadline(createdAt: unknown): string | undefined {
  if (typeof createdAt !== "string") return undefined;
  const time = Date.parse(createdAt);
  return Number.isFinite(time) ? new Date(time + GOAL_CONTINUATION_WAIT_MS).toISOString() : undefined;
}
export function dueContinuationCutoff(now: string): string {
  return new Date(Date.parse(now) - GOAL_CONTINUATION_WAIT_MS).toISOString();
}

export const CONTINUATION_DECISION_FROM_SQL = `FROM joi_harness_maps m
  JOIN joi_goal_result_sets rs ON rs.original_input_id=m.goal_input_id
  JOIN joi_current_goal_outcomes o ON o.input_id=m.goal_input_id AND o.result_revision=rs.revision
  JOIN joi_inbox_messages g ON g.input_id=m.goal_input_id`;

const CONTINUATION_DECISION_IDLE_SQL = `m.status='ACTIVE'
  AND rs.synthesized_revision=rs.revision AND o.disposition IN ('CONTINUE','BLOCKED')
  AND o.completed_at>=COALESCE(g.reopened_at,g.created_at)
  AND ${joiUserGoalRootSql("g")}
  AND g.status='CONSUMED' AND g.clarification_reason_code IS NULL
  AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=m.goal_input_id AND w.status NOT IN ('COMPLETED','FAILED','CANCELED'))
  AND NOT EXISTS(SELECT 1 FROM joi_user_action_requests a WHERE a.input_id=m.goal_input_id AND a.status='OPEN')
  AND NOT EXISTS(SELECT 1 FROM joi_inbox_messages synthesis WHERE synthesis.goal_input_id=m.goal_input_id
    AND synthesis.input_id LIKE 'joi_result_input:%' AND (synthesis.status IN ('PENDING','ROUTED','CLARIFICATION_REQUIRED')
      OR EXISTS(SELECT 1 FROM joi_turns live_synthesis WHERE live_synthesis.input_id=synthesis.input_id AND live_synthesis.status IN ('PENDING','RUNNING','WAITING'))))
  AND NOT EXISTS(SELECT 1 FROM joi_goal_liveness l WHERE l.goal_input_id=m.goal_input_id AND (l.user_paused=1 OR l.paused_reason IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM joi_turn_finalizations f WHERE f.goal_input_id=m.goal_input_id AND f.status='PENDING')
  AND NOT EXISTS(SELECT 1 FROM joi_inbox_messages i JOIN joi_turns t ON t.input_id=i.input_id
    LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id
    WHERE (i.input_id=m.goal_input_id OR i.goal_input_id=m.goal_input_id) AND ${GOAL_UNSETTLED_TURN_SQL})
  AND NOT EXISTS(SELECT 1 FROM joi_goal_liveness l JOIN joi_inbox_messages i ON i.goal_input_id=l.goal_input_id
    LEFT JOIN joi_goal_intents intent ON intent.input_id=i.input_id
    WHERE l.goal_input_id=m.goal_input_id AND l.authority='LIVENESS'
      AND i.status='PENDING' AND i.failed_at IS NULL AND i.canceled_at IS NULL AND i.dismissed_at IS NULL
      AND (intent.input_id IS NULL OR intent.epoch=l.epoch))`;

export const CONTINUATION_DECISION_READY_SQL = `${CONTINUATION_DECISION_IDLE_SQL} AND o.disposition='CONTINUE' AND ${CONTINUATION_PAUSED_SQL}`;
const RECOVERY_DECISION_READY_SQL = `${CONTINUATION_DECISION_IDLE_SQL} AND EXISTS(SELECT 1 FROM joi_goal_liveness l
  WHERE l.goal_input_id=m.goal_input_id AND l.no_progress_count>=${String(GOAL_NO_PROGRESS_LIMIT)})`;

export function hasGoalContinuationDecision(db: DatabaseSync, goalId: string, cause: "ALLOWANCE" | "RECOVERY" = "ALLOWANCE"): boolean {
  return db.prepare(`SELECT 1 ${CONTINUATION_DECISION_FROM_SQL} WHERE m.goal_input_id=? AND ${cause==='RECOVERY' ? RECOVERY_DECISION_READY_SQL : CONTINUATION_DECISION_READY_SQL}`).get(goalId)!==undefined;
}

export function raiseGoalContinuationDecision(db: DatabaseSync, input: { goalInputId: string; now: string; workbenchId?: string; resultRevision?: number; cause?: "ALLOWANCE" | "RECOVERY" }): boolean {
  const eligible = db.prepare(`SELECT rs.revision as result_revision, ${CONTINUATION_STALLED_SQL} AS stalled
    ${CONTINUATION_DECISION_FROM_SQL} WHERE m.goal_input_id=? AND (? IS NULL OR m.workbench_id=?)
      AND (? IS NULL OR rs.revision=?) AND ${input.cause==='RECOVERY' ? RECOVERY_DECISION_READY_SQL : CONTINUATION_DECISION_READY_SQL}`)
    .get(input.goalInputId,input.workbenchId ?? null,input.workbenchId ?? null,input.resultRevision ?? null,input.resultRevision ?? null);
  if (eligible === undefined) return false;
  const revision = Number(eligible.result_revision);
  const recoveryExhausted = input.cause==='RECOVERY' || hasGoalContinuationDecision(db,input.goalInputId,'RECOVERY');
  const prompt = eligible.stalled === 1 || recoveryExhausted ? GOAL_CONTINUATION_STALLED_PROMPT
    : "当前结果仍有内容需要补充或核实。自动补充已达到本次上限，joi 已暂停，等待你决定是否继续。";
  const prior = db.prepare(`SELECT COUNT(*) AS n FROM joi_user_action_requests
    WHERE input_id=? AND result_revision=? AND kind='GOAL_CONTINUATION'`).get(input.goalInputId,revision);
  const inserted = db.prepare(`INSERT OR IGNORE INTO joi_user_action_requests
    (action_id,input_id,result_revision,requirements_revision,kind,status,reason_code,prompt,created_at,updated_at)
    VALUES (?,?,?,?,'GOAL_CONTINUATION','OPEN','goal_continuation_required',?,?,?)`).run(
    `joi_action:goal_continuation:${input.goalInputId}:r${String(revision)}:s${String(Number(prior?.n ?? 0)+1)}`,
    input.goalInputId,revision,loadGoalRequirements(db,input.goalInputId)?.revision ?? null,prompt,input.now,input.now);
  if (inserted.changes!==1) return false;
  const raised = db.prepare(`UPDATE joi_inbox_messages SET status='CLARIFICATION_REQUIRED',clarification_reason_code='goal_continuation_required',
    clarification_prompt=?,updated_at=? WHERE input_id=? AND status='CONSUMED' AND clarification_reason_code IS NULL
    AND dismissed_at IS NULL AND canceled_at IS NULL AND failed_at IS NULL`).run(prompt,input.now,input.goalInputId);
  if (raised.changes!==1) throw new Error("joi_goal_continuation_request_conflict");
  const currentGate = db.prepare("SELECT question_version FROM joi_goal_execution_gates WHERE goal_input_id=?").get(input.goalInputId);
  const questionVersion = Number(currentGate?.question_version ?? 0)+1;
  db.prepare(`INSERT INTO joi_goal_execution_gates
    (goal_input_id,question_id,question_version,status,reason_code,resume_input_id,created_at,answered_at,updated_at)
    VALUES (?,?,?,'WAITING_INPUT',?,NULL,?,NULL,?)
    ON CONFLICT(goal_input_id) DO UPDATE SET question_id=excluded.question_id,question_version=excluded.question_version,
    status='WAITING_INPUT',reason_code=excluded.reason_code,resume_input_id=NULL,answered_at=NULL,updated_at=excluded.updated_at`)
    .run(input.goalInputId,`goal_question:${input.goalInputId}:v${String(questionVersion)}`,questionVersion,
      recoveryExhausted ? CONTINUATION_SUPPLEMENT_GATE_REASON : 'goal_continuation_required',input.now,input.now);
  db.prepare("UPDATE joi_goal_liveness SET next_check_at=NULL WHERE goal_input_id=?").run(input.goalInputId);
  return true;
}
