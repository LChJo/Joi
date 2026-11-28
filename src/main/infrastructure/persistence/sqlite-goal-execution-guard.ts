import type { DatabaseSync } from "node:sqlite";
import { DomainError } from "../../domain/errors.js";

/** Shared by claim and observation; a legacy WAITING record is not a running SDK owner. */
export const GOAL_UNSETTLED_TURN_SQL = `(s.state IN ('STOPPING','STOP_UNCONFIRMED')
  OR t.status IN ('PENDING','RUNNING','WAITING') AND s.state='RUNNING'
  OR s.turn_id IS NULL AND t.status='RUNNING')`;

/** The expression is a repository-owned goal reference. */
export function goalExecutionBlockedSql(goalId: string): string {
  return `(EXISTS(SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id=${goalId} AND gate.status<>'OPEN')
    OR EXISTS(SELECT 1 FROM joi_goal_liveness l WHERE l.goal_input_id=${goalId} AND (l.paused_reason IS NOT NULL OR l.user_paused=1))
    OR EXISTS(SELECT 1 FROM joi_turn_finalizations f WHERE f.goal_input_id=${goalId} AND f.status='PENDING')
    OR EXISTS(SELECT 1 FROM joi_main_turn_supervision s WHERE s.goal_input_id=${goalId} AND s.state IN ('STOPPING','STOP_UNCONFIRMED')))`;
}

export function assertGoalTurnCurrent(db: DatabaseSync, turnId: string, mode: "ACTIVE" | "COMPLETION" = "ACTIVE"): void {
  const current=db.prepare(`SELECT 1 FROM joi_main_turn_supervision s JOIN joi_goal_liveness l ON l.goal_input_id=s.goal_input_id
    JOIN joi_turns t ON t.turn_id=s.turn_id JOIN joi_inbox_messages i ON i.input_id=t.input_id
    JOIN joi_inbox_messages g ON g.input_id=s.goal_input_id WHERE s.turn_id=? AND s.epoch=l.epoch
      AND i.canceled_at IS NULL AND i.dismissed_at IS NULL AND g.canceled_at IS NULL AND g.dismissed_at IS NULL
      AND (? OR l.paused_reason IS NULL AND l.user_paused=0)
      AND (s.state='RUNNING' AND (t.status='RUNNING' OR ? AND t.status='WAITING')
        OR ? AND s.state='SETTLED' AND (t.status='COMPLETED' OR EXISTS(
          SELECT 1 FROM joi_turn_finalizations f WHERE f.turn_id=s.turn_id AND f.epoch=l.epoch AND f.status='PENDING')))`)
    .get(turnId,mode==='COMPLETION' ? 1 : 0,mode==='COMPLETION' ? 1 : 0,mode==='COMPLETION' ? 1 : 0);
  if (current===undefined) throw new DomainError("joi_turn_fenced", "The execution no longer owns the current goal epoch.");
}
