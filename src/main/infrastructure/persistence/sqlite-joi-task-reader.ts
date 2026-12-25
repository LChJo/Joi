/* SQLite is synchronous by design; this adapter keeps the async port shape. */
/* eslint-disable @typescript-eslint/require-await */
import type { DatabaseSync } from "node:sqlite";

import type { JoiMainTurnSupervision, JoiTaskInbox, JoiTaskPendingInput, JoiTaskStaleTurn, JoiTurnRetryState } from "../../application/ports/joi-task.js";
import { joiUserGoalRootSql, GOAL_SYNTHESIS_WAITING_FOR_RESULTS_SQL, JOI_RUNNABLE_INPUT_SQL, STALE_GOAL_SYNTHESIS_SQL } from "./sqlite-joi-runnable.js";
import { joiTurnRetryState } from "./sqlite-joi-turn-retry-state.js";
import { normalizeJoiFailureReasonCode } from "../../application/joi/joi-input-failure.js";

interface TransactionalDatabase {
  transaction<T>(operation: (database: DatabaseSync) => T): T;
}

type Row = Record<string, unknown>;

function textValue(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error("joi_task_row_invalid");
  return value;
}

export class SqliteJoiTaskReader implements JoiTaskInbox {
  constructor(private readonly dependencies: {
    background?: { pending(): JoiTaskPendingInput[]; canceled(inputId: string): boolean };
    database: TransactionalDatabase;
    reconcileFinalizations?: () => Promise<void>;
    recoverInterruptedGoalReviews?: () => Promise<void>;
    failTurn: (inputId: string, turnId: string) => Promise<void>;
    park: (inputId: string, failure: { failureCount: number; reasonCode: string }) => Promise<void>;
  }) {}

  async listPendingInputs(inputsOnly = false): Promise<JoiTaskPendingInput[]> {
    // Each lane has its own scan window so a backlog in one cannot hide the other.
    const pending = (this.dependencies.database.transaction((connection) => connection.prepare(`
      WITH runnable AS NOT MATERIALIZED (
        SELECT i.input_id, i.goal_input_id, i.created_at, i.reopened_at, (i.workbench_id IS NOT NULL AND ${joiUserGoalRootSql("i")}) AS bound_goal, i.status,i.turn_failure_count,i.turn_failed_at,
               i.turn_failure_reason_code,i.turn_retry_at,i.session_generation,i.turn_retry_epoch,
               (i.goal_input_id IS NOT NULL AND i.workbench_id IS NOT NULL
                 AND instr(i.input_id,'joi_harness_review:goal:' || i.goal_input_id || ':r') = 1
                 AND EXISTS (SELECT 1 FROM joi_inbox_messages g WHERE g.input_id=i.goal_input_id
                   AND g.workbench_id=i.workbench_id AND g.goal_input_id IS NULL)) AS review_turn,
               (i.goal_input_id IS NOT NULL AND i.workbench_id IS NOT NULL AND i.result_revision IS NOT NULL
                 AND i.input_id GLOB 'joi_result_input:goal:*') AS synthesis_turn,
               EXISTS (SELECT 1 FROM joi_goal_execution_gates gate
                 WHERE gate.goal_input_id = i.goal_input_id AND gate.status = 'REVIEWING'
                   AND gate.resume_input_id = i.input_id AND gate.answered_at IS NOT NULL) AS goal_resume,
               CASE WHEN EXISTS (
                 SELECT 1 FROM joi_user_action_requests action
                  WHERE action.input_id = i.input_id AND action.status = 'RESOLVED'
               ) THEN 0 ELSE 1 END AS requires_model_source
          FROM joi_inbox_messages i WHERE ${JOI_RUNNABLE_INPUT_SQL}
          AND NOT (${STALE_GOAL_SYNTHESIS_SQL}) AND NOT (${GOAL_SYNTHESIS_WAITING_FOR_RESULTS_SQL})
      )
      SELECT * FROM (SELECT * FROM runnable WHERE synthesis_turn = 0 AND review_turn = 0 ORDER BY goal_resume DESC, created_at, input_id LIMIT 50)
      UNION ALL
      SELECT * FROM (SELECT * FROM runnable WHERE review_turn = 1 ORDER BY created_at, input_id LIMIT 50)
      UNION ALL
      SELECT * FROM (SELECT * FROM runnable WHERE synthesis_turn = 1 ORDER BY created_at, input_id LIMIT 50)
      ORDER BY goal_resume DESC, created_at, input_id`).all()) as Row[])
      .map((row) => ({
        createdAt: textValue(row, "created_at"),
        ...(typeof row.reopened_at === "string" ? { reopenedAt: row.reopened_at } : {}),
        inputId: textValue(row, "input_id"),
        ...(typeof row.goal_input_id === "string" ? { goalInputId: row.goal_input_id } : {}),
        ...(row.bound_goal === 1 ? { boundGoal: true } : {}),
        ...(row.synthesis_turn === 1 ? { synthesis: true } : {}),
        ...(row.review_turn === 1 ? { review: true } : {}),
        ...(row.goal_resume === 1 ? { goalResume: true } : {}),
        requiresModelSource: row.requires_model_source !== 0,
        retryState: joiTurnRetryState(row),
      }));
    return !inputsOnly && pending.length === 0 ? this.dependencies.background?.pending() ?? [] : pending;
  }

  async reconcileFinalizations(): Promise<void> { await this.dependencies.reconcileFinalizations?.(); }

  async park(inputId: string, failure: { failureCount: number; reasonCode: string }): Promise<void> {
    await this.dependencies.park(inputId, failure);
  }

  async loadTurnSupervision(inputId: string): Promise<JoiMainTurnSupervision | undefined> {
    return this.dependencies.database.transaction(db => {
      const row = db.prepare(`SELECT s.*,l.epoch AS current_epoch FROM joi_main_turn_supervision s JOIN joi_turns t ON t.turn_id=s.turn_id
        JOIN joi_goal_liveness l ON l.goal_input_id=s.goal_input_id
        WHERE s.input_id=? AND s.state<>'SETTLED' ORDER BY t.rowid DESC LIMIT 1`).get(inputId);
      if (row===undefined) return undefined;
      return { turnId: String(row.turn_id), state: row.state as JoiMainTurnSupervision["state"],superseded: row.epoch!==row.current_epoch,
        lastDataAt: String(row.last_data_at), eventSequence: Number(row.event_sequence),
        ...(typeof row.stop_requested_at==='string' ? { stopRequestedAt: row.stop_requested_at } : {}) };
    });
  }

  async requestTurnStop(inputId: string, turnId: string, request: { state: "STOPPING" | "STOP_UNCONFIRMED"; at: string; reasonCode: string }): Promise<void> {
    this.dependencies.database.transaction(db => db.prepare(`UPDATE joi_main_turn_supervision SET state=?,
      stop_requested_at=COALESCE(stop_requested_at,?),reason_code=?,updated_at=?
      WHERE turn_id=? AND input_id=? AND state<>'SETTLED'`).run(request.state,request.at,request.reasonCode,request.at,turnId,inputId));
  }

  async confirmTurnStopped(inputId: string, turnId: string): Promise<void> {
    this.dependencies.database.transaction(db => db.prepare(`UPDATE joi_main_turn_supervision SET state='SETTLED'
      WHERE turn_id=? AND input_id=?`).run(turnId,inputId));
  }

  async getRetryState(inputId: string): Promise<JoiTurnRetryState | undefined> {
    const row = this.dependencies.database.transaction(db => db.prepare(`SELECT status,turn_failure_count,turn_failed_at,
      turn_failure_reason_code,turn_retry_at,session_generation,turn_retry_epoch FROM joi_inbox_messages WHERE input_id=?`).get(inputId));
    return row === undefined ? undefined : joiTurnRetryState(row);
  }

  async deferRetry(inputId: string, input: { failureCount: number; retryAt: string; epoch?: number }): Promise<boolean> {
    if (!Number.isInteger(input.failureCount) || input.failureCount < 1 || !Number.isFinite(Date.parse(input.retryAt))) throw new Error("joi_retry_state_invalid");
    return this.dependencies.database.transaction(db => db.prepare(`UPDATE joi_inbox_messages SET turn_retry_at=?
      WHERE input_id=? AND status='PENDING' AND turn_failure_count=? AND failed_at IS NULL
        AND canceled_at IS NULL AND dismissed_at IS NULL AND (? IS NULL OR turn_retry_epoch=?)`)
      .run(input.retryAt, inputId, input.failureCount, input.epoch ?? null, input.epoch ?? null).changes === 1);
  }

  async recordSchedulingFailure(inputId: string, input: { startedAt: string; failedAt: string; reasonCode: string; epoch?: number }): Promise<void> {
    this.dependencies.database.transaction(db => db.prepare(`UPDATE joi_inbox_messages SET turn_failure_count=turn_failure_count+1,
      turn_failed_at=?,turn_failure_reason_code=?,turn_retry_at=NULL WHERE input_id=? AND status='PENDING'
        AND canceled_at IS NULL AND dismissed_at IS NULL AND failed_at IS NULL
        AND (turn_failed_at IS NULL OR turn_failed_at<?) AND (? IS NULL OR turn_retry_epoch=?)`)
      .run(input.failedAt, normalizeJoiFailureReasonCode(input.reasonCode), inputId, input.startedAt, input.epoch ?? null, input.epoch ?? null));
  }

  async recoverInterruptedGoalReviews(): Promise<void> {
    await this.dependencies.recoverInterruptedGoalReviews?.();
  }

  async listStaleRunningTurns(olderThan: string): Promise<JoiTaskStaleTurn[]> {
    return (this.dependencies.database.transaction((connection) => connection.prepare(`
      SELECT input_id, turn_id FROM joi_turns
       WHERE status = 'RUNNING' AND updated_at <= ? AND NOT EXISTS(
         SELECT 1 FROM joi_turn_finalizations f WHERE f.turn_id=joi_turns.turn_id AND f.status='PENDING')
       ORDER BY updated_at, turn_id LIMIT 50`).all(olderThan)) as Row[])
      .map((row) => ({ inputId: textValue(row, "input_id"), turnId: textValue(row, "turn_id") }));
  }

  async failTurn(inputId: string, turnId: string): Promise<void> {
    await this.dependencies.failTurn(inputId, turnId);
  }

  async canYieldSynthesis(inputId: string): Promise<boolean> {
    return this.dependencies.database.transaction(connection => connection.prepare(`SELECT 1 FROM joi_turns
      WHERE input_id = ? AND status = 'RUNNING' AND side_effect_started = 1 LIMIT 1`).get(inputId) === undefined);
  }

  async isCanceled(inputId: string): Promise<boolean> {
    if (inputId.startsWith("evolution:")) return this.dependencies.background?.canceled(inputId) ?? true;
    // A turn may run under a derived child input (resume/review) whose goal row carries
    // the cancellation, so resolve the goal through goal_input_id as well: without this
    // the in-flight turn would never be aborted after the user cancels the goal.
    return this.dependencies.database.transaction((connection) => connection.prepare(`
      SELECT 1 AS hit FROM joi_inbox_messages me
       WHERE me.input_id = ?
         AND (me.canceled_at IS NOT NULL
           OR EXISTS (SELECT 1 FROM joi_inbox_messages goal
                       WHERE goal.input_id = me.goal_input_id AND goal.canceled_at IS NOT NULL))
       LIMIT 1`).get(inputId)) !== undefined;
  }
}
