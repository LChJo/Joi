import type { DatabaseSync } from "node:sqlite";
import { hasCurrentGoalSynthesisCoverage } from "./sqlite-goal-synthesis-state.js";
import { goalAcceptanceObligations } from "./sqlite-goal-acceptance.js";
import { readGoalClosureFacts } from "./sqlite-goal-closure-facts.js";
import { GOAL_NO_PROGRESS_LIMIT } from "../../domain/work/goal-lifecycle.js";

/** A remaining gap requires explicit user acceptance; historical deliverables do not close it. */
export function finalizeGoalWithAvailableEvidence(db: DatabaseSync, goalId: string, now: string): boolean {
  if(db.prepare('SELECT 1 FROM joi_goal_interjections WHERE goal_input_id=? AND reviewed_at IS NULL LIMIT 1').get(goalId)!==undefined)return false;
  const outcome=db.prepare(`SELECT o.result_revision,o.requirements_revision,o.disposition,l.epoch
    FROM joi_current_goal_outcomes o JOIN joi_goal_result_sets rs ON rs.original_input_id=o.input_id
    JOIN joi_inbox_messages g ON g.input_id=o.input_id JOIN joi_goal_liveness l ON l.goal_input_id=g.input_id
    WHERE o.input_id=? AND o.disposition IN ('BLOCKED','COMPLETED') AND o.result_revision=rs.revision AND rs.synthesized_revision=rs.revision
      AND o.completed_at>=COALESCE(g.reopened_at,g.created_at) AND length(trim(o.completion_summary))>0
      AND g.status IN ('CONSUMED','ROUTED') AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
      AND g.clarification_reason_code IS NULL AND l.user_paused=0
      AND NOT EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=g.input_id AND w.status NOT IN ('COMPLETED','FAILED','CANCELED'))
      AND NOT EXISTS(SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id=g.input_id AND gate.status<>'OPEN')
      AND NOT EXISTS(SELECT 1 FROM joi_user_action_requests a WHERE a.input_id=g.input_id AND a.status='OPEN')
      AND NOT EXISTS(SELECT 1 FROM joi_inbox_messages i WHERE i.goal_input_id=g.input_id AND i.status IN ('PENDING','CLARIFICATION_REQUIRED') AND i.canceled_at IS NULL AND i.failed_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM joi_main_turn_supervision s JOIN joi_turns t ON t.turn_id=s.turn_id WHERE s.goal_input_id=g.input_id
        AND (s.state IN ('STOPPING','STOP_UNCONFIRMED') OR s.state='RUNNING' AND t.status IN ('PENDING','RUNNING','WAITING')))
      AND NOT EXISTS(SELECT 1 FROM joi_turn_finalizations f WHERE f.goal_input_id=g.input_id AND f.status='PENDING')`).get(goalId);
  if (outcome===undefined) {
    const absent=db.prepare(`SELECT 1 FROM joi_inbox_messages i JOIN joi_goal_liveness l ON l.goal_input_id=i.input_id
      WHERE i.input_id=? AND l.no_progress_count>=? AND l.user_paused=0 AND i.status IN ('CONSUMED','ROUTED') AND i.canceled_at IS NULL AND i.dismissed_at IS NULL AND i.failed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM work_items WHERE input_id=i.input_id)
      AND NOT EXISTS(SELECT 1 FROM joi_goal_result_sets WHERE original_input_id=i.input_id)
      AND NOT EXISTS(SELECT 1 FROM joi_inbox_messages child WHERE child.goal_input_id=i.input_id AND child.status IN ('PENDING','CLARIFICATION_REQUIRED') AND child.canceled_at IS NULL AND child.failed_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id=i.input_id AND gate.status<>'OPEN')`).get(goalId,GOAL_NO_PROGRESS_LIMIT);
    if(absent===undefined)return false;
    db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED',failed_at=?,failure_reason_code='goal_recovery_exhausted',updated_at=? WHERE input_id=?").run(now,now,goalId);
    db.prepare("UPDATE joi_goal_liveness SET next_check_at=NULL WHERE goal_input_id=?").run(goalId);
    return true;
  }
  if(outcome.disposition==='COMPLETED') {
    // An active map retains its review obligation until the review or completion policy settles it.
    if(db.prepare("SELECT 1 FROM joi_harness_maps WHERE goal_input_id=? AND status='ACTIVE'").get(goalId)!==undefined) return false;
    if(!hasCurrentGoalSynthesisCoverage(db,goalId) || readGoalClosureFacts(db,goalId).pending || !goalAcceptanceObligations(db,goalId).satisfied || db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM joi_harness_paths WHERE goal_input_id=? AND status='OPEN')
      OR EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=? AND NOT EXISTS(SELECT 1 FROM joi_harness_paths p WHERE p.work_id=w.work_id))`).get(goalId,goalId)!==undefined) return false;
    db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED',updated_at=? WHERE input_id=? AND status='ROUTED'").run(now,goalId);
    db.prepare("UPDATE joi_goal_liveness SET paused_reason=NULL,next_check_at=NULL WHERE goal_input_id=?").run(goalId);
    return true;
  }
  return false;
}
