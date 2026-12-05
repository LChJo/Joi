import type { DatabaseSync } from "node:sqlite";
import { GOAL_UNSETTLED_TURN_SQL } from "./sqlite-goal-execution-guard.js";

const ISOLATED_UNKNOWN_EFFECT_SQL = `run.status='UNKNOWN' AND w.status IN ('COMPLETED','FAILED','CANCELED') AND
  EXISTS (SELECT 1 FROM joi_isolated_occurrence_runs isolated WHERE isolated.run_id=run.run_id)`;
const REVIEWABLE_UNKNOWN_EFFECT_SQL = `run.status='UNKNOWN' AND w.status IN ('COMPLETED','FAILED','CANCELED')
  AND EXISTS (SELECT 1 FROM dispatch_attempts attempt WHERE attempt.dispatch_attempt_id=run.dispatch_attempt_id AND attempt.status='UNKNOWN')
  AND EXISTS (SELECT 1 FROM work_results result WHERE result.run_id=run.run_id AND result.work_id=w.work_id
    AND result.status='UNKNOWN' AND result.is_authoritative=1 AND result.is_late=0)`;

/** Unknown effects remain evidence uncertainty even after their execution is terminal. */
export function hasUnresolvedUnknownGoalRuns(db: DatabaseSync, goalId: string): boolean {
  return db.prepare(`SELECT 1 FROM partner_runs run JOIN work_items w ON w.work_id=run.work_id
    WHERE w.input_id=? AND run.status='UNKNOWN' AND NOT (${ISOLATED_UNKNOWN_EFFECT_SQL}) LIMIT 1`).get(goalId) !== undefined;
}

/** Settlement may ignore only its own admitted review input/turn, never other pending execution. */
export function readGoalClosureFacts(db: DatabaseSync, goalId: string, owner: { inputId?: string; turnId?: string } = {}): { pending: boolean; openRoutes: boolean; reviewableUnknownEffects: boolean } {
  const ownInput = owner.turnId === undefined ? owner.inputId : db.prepare(`SELECT t.input_id FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id=t.input_id
    WHERE t.turn_id=? AND COALESCE(i.goal_input_id,i.input_id)=?`).get(owner.turnId, goalId)?.input_id;
  const obligations = db.prepare(`SELECT
    EXISTS(SELECT 1 FROM work_items WHERE input_id=$goal AND status NOT IN ('COMPLETED','FAILED','CANCELED')) AS active_work,
    EXISTS(SELECT 1 FROM joi_goal_execution_gates WHERE goal_input_id=$goal AND status<>'OPEN') AS user_gate,
    EXISTS(SELECT 1 FROM joi_goal_interjections WHERE goal_input_id=$goal AND reviewed_at IS NULL) AS interjection,
    EXISTS(SELECT 1 FROM joi_user_action_requests WHERE input_id=$goal AND status='OPEN') AS user_action,
    EXISTS(SELECT 1 FROM user_questions WHERE scope_kind='GOAL' AND scope_id=$goal AND status IN ('ACTIVE','QUEUED','ANSWERED') AND delivery='PENDING') AS question,
    EXISTS(SELECT 1 FROM joi_turn_finalizations WHERE goal_input_id=$goal AND status='PENDING' AND turn_id<>$turn) AS finalization,
    EXISTS(SELECT 1 FROM joi_inbox_messages i WHERE (i.input_id=$goal OR i.goal_input_id=$goal) AND i.input_id<>$input
      AND (i.status IN ('PENDING','ROUTED') OR i.input_id<>$goal AND i.status='CLARIFICATION_REQUIRED')
      AND i.canceled_at IS NULL AND i.failed_at IS NULL AND i.dismissed_at IS NULL) AS pending_input,
    EXISTS(SELECT 1 FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id=t.input_id
      LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id
      WHERE COALESCE(i.goal_input_id,i.input_id)=$goal AND t.turn_id<>$turn AND ${GOAL_UNSETTLED_TURN_SQL}) AS owner,
    EXISTS(SELECT 1 FROM joi_main_turn_supervision s JOIN joi_goal_liveness l ON l.goal_input_id=s.goal_input_id AND l.epoch=s.epoch
      JOIN joi_turns t ON t.turn_id=s.turn_id WHERE s.goal_input_id=$goal AND s.state IN ('STOPPING','STOP_UNCONFIRMED') AND t.status<>'COMPLETED') AS stopping,
    (EXISTS(SELECT 1 FROM partner_runs run JOIN work_items w ON w.work_id=run.work_id
      WHERE w.input_id=$goal AND run.status NOT IN ('COMPLETED','FAILED','CANCELED')
        AND NOT (${ISOLATED_UNKNOWN_EFFECT_SQL})
        AND NOT (${REVIEWABLE_UNKNOWN_EFFECT_SQL})
        AND NOT (run.status IN ('WAITING_INPUT','WAITING_AUTH') AND w.status IN ('COMPLETED','FAILED','CANCELED')
          AND EXISTS (SELECT 1 FROM work_results terminal JOIN dispatch_attempts latest ON latest.action_id=terminal.action_id
            WHERE terminal.work_id=w.work_id AND terminal.run_id<>run.run_id AND terminal.is_authoritative=1 AND terminal.is_late=0
              AND terminal.status IN ('COMPLETED','FAILED') AND latest.dispatch_attempt_id=(SELECT a.dispatch_attempt_id FROM dispatch_attempts a
                WHERE a.work_id=w.work_id ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1))))
      OR EXISTS(SELECT 1 FROM partner_run_supervision s JOIN dispatch_attempts a ON a.dispatch_attempt_id=s.dispatch_attempt_id
        JOIN work_items w ON w.work_id=a.work_id JOIN partner_runs run ON run.dispatch_attempt_id=a.dispatch_attempt_id
        WHERE w.input_id=$goal AND s.state IN ('RUNNING','STOPPING','STOP_UNCONFIRMED')
          AND (run.status='RUNNING' OR a.status IN ('PENDING','DISPATCHED','ACCEPTED','RUNNING')))
      OR EXISTS(SELECT 1 FROM partner_run_quarantines q JOIN work_items w ON w.work_id=q.work_id WHERE w.input_id=$goal)) AS partner_unsettled,
    EXISTS(SELECT 1 FROM partner_runs run JOIN work_items w ON w.work_id=run.work_id
      WHERE w.input_id=$goal AND (${REVIEWABLE_UNKNOWN_EFFECT_SQL}) AND NOT (${ISOLATED_UNKNOWN_EFFECT_SQL})) AS reviewable_unknown_effects,
    EXISTS(SELECT 1 FROM partner_result_events e JOIN work_items w ON w.work_id=e.work_id
      JOIN work_results r ON r.run_id=e.run_id AND r.status=e.status
      WHERE w.input_id=$goal AND w.status IN ('COMPLETED','FAILED') AND r.is_authoritative=1 AND r.is_late=0
        AND r.status IN ('COMPLETED','FAILED','UNKNOWN')
        AND NOT EXISTS(SELECT 1 FROM joi_goal_result_members member WHERE member.event_id=e.event_id)) AS pending_result,
    EXISTS(SELECT 1 FROM joi_harness_paths WHERE goal_input_id=$goal AND status='OPEN') AS open_path,
    EXISTS(SELECT 1 FROM joi_current_fog WHERE goal_input_id=$goal AND status='ACTIVE') AS fog,
    EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=$goal
      AND NOT EXISTS(SELECT 1 FROM joi_harness_paths p WHERE p.work_id=w.work_id AND p.goal_input_id=$goal)) AS unmapped_work`)
    .get({ goal: goalId, input: typeof ownInput === "string" ? ownInput : "", turn: owner.turnId ?? "" });
  if (obligations === undefined) return { pending: true, openRoutes: true, reviewableUnknownEffects: false };
  return {
    pending: Object.entries(obligations).some(([key, value]) => !["open_path", "fog", "unmapped_work", "reviewable_unknown_effects"].includes(key) && value === 1),
    openRoutes: obligations.open_path === 1 || obligations.fog === 1 || obligations.unmapped_work === 1,
    reviewableUnknownEffects: obligations.reviewable_unknown_effects === 1,
  };
}
