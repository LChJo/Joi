import type { DatabaseSync } from "node:sqlite";
import { GOAL_SYNTHESIS_WAITING_FOR_RESULTS_SQL, STALE_GOAL_SYNTHESIS_SQL, joiUserGoalRootSql } from "./sqlite-joi-runnable.js";

/** A delivered answer follows the same Work and its latest waiting attempt. */
function pendingAnswersSql(goal: "?" | "i.goal_input_id"): string {
  return `SELECT action.action_id AS actionId, w.work_id AS workId, q.question_id AS questionId,
      substr(json_extract(q.payload_json,'$.question'),1,512) AS questionExcerpt,
      substr(json_extract(q.payload_json,'$.answer.text'),1,1024) AS answerExcerpt,
      json_extract(q.payload_json,'$.answer.source') AS answerSource
    FROM joi_user_action_requests action
    JOIN work_items w ON w.work_id=action.work_id AND w.input_id=action.input_id AND w.status='WAITING'
    JOIN partner_runs r ON r.run_id=action.run_id AND r.work_id=w.work_id AND r.status='WAITING_INPUT'
    JOIN user_questions q ON q.scope_kind='GOAL' AND q.scope_id=w.input_id AND q.status='ANSWERED' AND q.delivery='DELIVERED'
      AND json_extract(q.payload_json,'$.actionId')=action.action_id
    WHERE action.input_id=${goal} AND action.kind='PARTNER_QUESTION' AND action.status='RESOLVED' AND action.decision='RESUME'
      AND r.dispatch_attempt_id=(SELECT a.dispatch_attempt_id FROM dispatch_attempts a WHERE a.work_id=w.work_id
        ORDER BY a.created_at DESC,a.dispatch_attempt_id DESC LIMIT 1)`;
}

export function pendingPartnerAnswers(db: DatabaseSync, goalId: string) {
  return db.prepare(`${pendingAnswersSql("?")} ORDER BY q.version,action.action_id LIMIT 8`).all(goalId);
}

export function consumeObsoletePartnerAnswerReview(db: DatabaseSync, inputId: string, now: string): boolean {
  const consumed = db.prepare(`UPDATE joi_inbox_messages AS i SET status='CONSUMED',updated_at=?
    WHERE i.input_id=? AND i.input_id GLOB 'joi_stability:answer:*' AND i.status='PENDING'
      AND (NOT EXISTS (SELECT 1 FROM joi_goal_execution_gates g WHERE g.goal_input_id=i.goal_input_id
        AND g.status='OPEN' AND i.input_id='joi_stability:answer:' || g.resume_input_id)
        OR NOT EXISTS (${pendingAnswersSql("i.goal_input_id")}))`).run(now,inputId);
  if (!consumed.changes) return false;
  db.prepare(`UPDATE joi_goal_intents SET status='COMPLETED',completed_at=?,receipt_kind='ANSWER_REVIEW_OBSOLETE'
    WHERE input_id=? AND status='PENDING'`).run(now,inputId);
  return true;
}

export function firstPendingGoalInput(db: DatabaseSync, goalId: string, epoch: number) {
  const pending = `SELECT i.input_id,i.created_at,i.turn_retry_at,i.turn_failed_at,i.turn_failure_count,i.turn_failure_reason_code,intent.kind
    FROM joi_inbox_messages i LEFT JOIN joi_goal_intents intent ON intent.input_id=i.input_id
    WHERE (i.input_id=? OR i.goal_input_id=?) AND i.status='PENDING' AND i.failed_at IS NULL
      AND i.canceled_at IS NULL AND i.dismissed_at IS NULL AND (intent.input_id IS NULL OR intent.epoch=?)`;
  const first = "ORDER BY i.created_at,i.input_id LIMIT 1";
  const head = db.prepare(`${pending} ${first}`).get(goalId,goalId,epoch);
  if (typeof head?.input_id !== "string" || !head.input_id.startsWith("joi_result_input:goal:")) return head;
  return db.prepare(`${pending}
      AND NOT (${STALE_GOAL_SYNTHESIS_SQL})
      AND NOT ((${GOAL_SYNTHESIS_WAITING_FOR_RESULTS_SQL}) AND EXISTS (${pendingAnswersSql("i.goal_input_id")}))
    ${first}`).get(goalId,goalId,epoch);
}

/** The answer review is a goal intent. Only a disposition of the original Work can settle its answer action. */
export function enqueuePartnerAnswerReview(db: DatabaseSync, goalId: string, resumeId: string, now: string): void {
  const goal = db.prepare(`SELECT l.epoch,i.workbench_id FROM joi_inbox_messages i JOIN joi_goal_liveness l ON l.goal_input_id=i.input_id
    WHERE i.input_id=? AND ${joiUserGoalRootSql("i")} AND i.failed_at IS NULL AND i.dismissed_at IS NULL AND i.canceled_at IS NULL
      AND l.user_paused=0 AND l.paused_reason IS NULL`).get(goalId);
  if (typeof goal?.epoch !== "number" || typeof goal.workbench_id !== "string"
    || !db.prepare(pendingAnswersSql("?")).get(goalId) || firstPendingGoalInput(db,goalId,goal.epoch)) return;

  const id = `joi_stability:answer:${resumeId}`;
  const body = "Review outstanding partner answers against the current requirements. If all have been handled, end this review.";
  const inserted = db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
    VALUES (?,?,?,'PENDING',?,?,?,?) ON CONFLICT(idempotency_key) DO NOTHING`).run(id,id,body,goal.workbench_id,goalId,now,now);
  if (inserted.changes === 1) db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
    VALUES (?,?,?,?,'RECONCILE','','PENDING',?)`).run(id,id,goalId,goal.epoch,now);
}
