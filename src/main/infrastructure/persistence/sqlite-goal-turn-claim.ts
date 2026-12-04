import type { DatabaseSync } from "node:sqlite";
import { DomainError } from "../../domain/errors.js";
import { decideGoalClaim, type GoalClaimSnapshot } from "../../domain/work/goal-control-transition.js";
import { GOAL_UNSETTLED_TURN_SQL } from "./sqlite-goal-execution-guard.js";
import { JOI_AUTONOMOUS_CHILD_SQL, joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import { INTERJECTION_INTENT_PREFIX, pendingInterjections } from "./sqlite-goal-interjections.js";

export function assertGoalTurnClaim(db: DatabaseSync, input: { inputId: string; workbenchId: string; expectedGoalEpoch?: number }): void {
  const row = db.prepare(`SELECT i.status,i.canceled_at,i.dismissed_at,i.failed_at,i.workbench_id,
      g.canceled_at AS goal_canceled,g.dismissed_at AS goal_dismissed,g.failed_at AS goal_failed,g.workbench_id AS goal_workbench,
      l.goal_input_id,l.epoch,l.paused_reason,l.user_paused,intent.epoch AS intent_epoch,
      (NOT ${JOI_AUTONOMOUS_CHILD_SQL} OR ${joiUserGoalRootSql("g")}) AS autonomy_scope_valid,
      EXISTS(SELECT 1 FROM workbenches wb WHERE wb.workbench_id=? AND wb.status='ACTIVE') AS workbench_active
    FROM joi_inbox_messages i JOIN joi_inbox_messages g ON g.input_id=COALESCE(i.goal_input_id,i.input_id)
    JOIN joi_goal_liveness l ON l.goal_input_id=g.input_id LEFT JOIN joi_goal_intents intent ON intent.input_id=i.input_id
    WHERE i.input_id=?`).get(input.workbenchId,input.inputId);
  if (row === undefined) throw new DomainError("joi_turn_fenced", "The goal claim is unavailable.");
  const owner = db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM joi_turn_finalizations f WHERE f.goal_input_id=? AND f.status='PENDING')
    OR EXISTS(SELECT 1 FROM joi_inbox_messages i CROSS JOIN joi_turns t ON t.input_id=i.input_id
      LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id WHERE (i.input_id=? OR i.goal_input_id=?)
      AND ${GOAL_UNSETTLED_TURN_SQL})`)
    .get(String(row.goal_input_id),String(row.goal_input_id),String(row.goal_input_id));
  const decision=decideGoalClaim({ inputStatus: row.status as GoalClaimSnapshot["inputStatus"],
    inputRevoked: row.canceled_at!==null || row.dismissed_at!==null || row.failed_at!==null,
    goalRevoked: row.goal_canceled!==null || row.goal_dismissed!==null || row.goal_failed!==null,
    goalPaused: row.paused_reason!==null || row.user_paused===1,
    scopeMatches: row.autonomy_scope_valid===1 && (row.workbench_id===null || row.workbench_id===input.workbenchId) && (row.goal_workbench===null || row.goal_workbench===input.workbenchId),
    workbenchActive: row.workbench_active===1,goalEpoch: Number(row.epoch),unsettledOwner: owner!==undefined,
    ...(typeof row.intent_epoch==='number' ? { intentEpoch: row.intent_epoch } : {}),
    ...(input.expectedGoalEpoch===undefined ? {} : { expectedEpoch: input.expectedGoalEpoch }),
  });
  if (decision.kind==='REJECT') throw new DomainError(decision.reasonCode,"The input no longer has permission to claim this goal.");
  if(pendingInterjections(db,String(row.goal_input_id))&&!input.inputId.startsWith(INTERJECTION_INTENT_PREFIX)
    &&db.prepare(`SELECT 1 FROM joi_goal_execution_gates WHERE goal_input_id=? AND status='REVIEWING' AND resume_input_id=?`).get(String(row.goal_input_id),input.inputId)===undefined)
    throw new DomainError('joi_goal_owner_busy','The next inspection must process newly accepted interjections.');
}
