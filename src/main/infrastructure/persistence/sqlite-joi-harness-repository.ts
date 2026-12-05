import { admitGoalAcceptance, clarifyJoiInputInTransaction } from "./sqlite-joi-inbox-repository.js";
import { goalAcceptanceObligations } from "./sqlite-goal-acceptance.js";
import { readGoalClosureFacts } from "./sqlite-goal-closure-facts.js";
import { hasCurrentGoalSynthesisCoverage } from "./sqlite-goal-synthesis-state.js";
import { settleGoalCompletion } from "./sqlite-goal-completion.js";
import { AUTO_CONTINUATION_GATE_SQL, CONTINUATION_PAUSED_SQL, CONTINUATION_DECISION_FROM_SQL, CONTINUATION_DECISION_READY_SQL, dueContinuationCutoff, raiseGoalContinuationDecision } from "./sqlite-goal-continuation-decision.js";
import { unresolvedWorkFailureSql, workRecoveryHighWaterSql } from "./sqlite-work-recovery-state.js";
import { enqueueGoalResultSynthesis } from "./sqlite-goal-result-synthesis.js";
import { goalRequirementsCurrentSql } from "./sqlite-goal-requirements.js";
import { joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import { enqueueHistoricalMemory } from "./sqlite-historical-memory-store.js";
import { canRedriveSynthesis, joiTurnRetryDelay } from "../../domain/work/joi-turn-recovery.js";
import { loadGoalRequirements } from "./sqlite-goal-requirements-repository.js";
/* SQLite is synchronous by design; this adapter keeps the async port shape. */
/* eslint-disable @typescript-eslint/require-await */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  HarnessContinuationDecisionSeed,
  HarnessDecisionKind,
  HarnessFeedbackTarget,
  HarnessGoalProjection,
  HarnessGoalSeed,
  HarnessMapStatus,
  HarnessPathStatus,
  HarnessReviewDigest,
  HarnessReviewRecoveryCandidate,
  HarnessReviewRecoveryResult,
  HarnessFinishedGoalSeed,
  HarnessStalledSynthesisSeed,
  HarnessUnreviewedMapSeed,
  HarnessWorkRecoverySeed,
  JoiHarnessScan,
  JoiHarnessStore,
  JoiHarnessWriter,
} from "../../application/ports/joi-harness.js";
import { composeReviewBody } from "../../application/joi/joi-harness-review-body.js";
import { DomainError } from "../../domain/errors.js";
import { retireSupersededReviews, harnessReviewInputId as reviewInputId, harnessReviewInputIdSql, REVIEW_UNSEEN_SQL } from "./sqlite-joi-harness-review-identity.js";
import { quarantineHistoricalReview } from "./sqlite-joi-historical-review.js";
import { visibleHarnessPathSql } from "./sqlite-joi-harness-paths.js";

interface TransactionalDatabase {
  transaction<T>(operation: (database: DatabaseSync) => T): T;
}

type Row = Record<string, unknown>;

const DECISION_KINDS: readonly HarnessDecisionKind[] = ["APPROACH", "WORKBENCH_REFINE", "OUT_OF_SCOPE", "SCOPE"];
const DESTINATION_LIMIT = 240;
const PATH_TITLE_LIMIT = 160;
const DECISION_SUMMARY_LIMIT = 240;
const DECISION_DETAIL_LIMIT = 4_000;
const FOG_NOTE_LIMIT = 480;
const LAYER_MIN = 1;
const TASK_SUMMARY_KEEP_CHARS = 2_000;

const TRIVIAL_GOAL_IDLE_SQL = `NOT EXISTS (
  SELECT 1 FROM joi_inbox_messages owner
  WHERE (owner.input_id = g.input_id OR owner.goal_input_id = g.input_id)
    AND (owner.status IN ('PENDING', 'ROUTED', 'CLARIFICATION_REQUIRED')
      OR EXISTS (SELECT 1 FROM joi_turns turn WHERE turn.input_id = owner.input_id
        AND turn.status IN ('PENDING', 'RUNNING', 'WAITING'))))`;

/**
 * Shared review-recovery predicates. The scan (listReviewRecoveries) and its write-time
 * recheck (reconcileReview) must stay in lockstep: a candidate that passes the scan but
 * no longer passes the recheck is rejected instead of written. Both queries bind these
 * fragments against the same aliases (m = joi_harness_maps, r = review input, o = outcome).
 */
const REVIEW_GATE_OPEN_SQL = `NOT EXISTS (SELECT 1 FROM joi_goal_execution_gates gate
                            WHERE gate.goal_input_id = m.goal_input_id AND gate.status <> 'OPEN')`;
// Outcome-driven actions wait for the current synthesis owner, including a parked clarification.
const SYNTHESIS_IDLE_SQL = `EXISTS(SELECT 1 FROM joi_inbox_messages goal WHERE goal.input_id=m.goal_input_id
  AND goal.status<>'PENDING' AND (goal.status<>'ROUTED' OR NOT EXISTS(SELECT 1 FROM joi_turns root_turn
    WHERE root_turn.input_id=goal.input_id AND root_turn.status IN ('PENDING','RUNNING','WAITING'))) AND ${joiUserGoalRootSql("goal")}) AND NOT EXISTS (
                SELECT 1 FROM joi_inbox_messages synthesis
                 WHERE synthesis.goal_input_id = m.goal_input_id
                   AND synthesis.input_id LIKE 'joi_result_input:%'
                   AND (synthesis.status IN ('PENDING', 'ROUTED', 'CLARIFICATION_REQUIRED')
                     OR EXISTS (SELECT 1 FROM joi_turns live_synthesis
                                 WHERE live_synthesis.input_id = synthesis.input_id
                                   AND live_synthesis.status IN ('PENDING', 'RUNNING', 'WAITING'))))`;
const FEEDBACK_READY_SQL = `${SYNTHESIS_IDLE_SQL} AND NOT EXISTS (
                SELECT 1 FROM joi_current_goal_outcomes feedback_outcome
                  JOIN joi_inbox_messages feedback_goal ON feedback_goal.input_id = feedback_outcome.input_id
                 WHERE feedback_outcome.input_id = m.goal_input_id
                   AND feedback_outcome.completed_at < COALESCE(feedback_goal.reopened_at, feedback_goal.created_at))`;
const REVIEW_FACTS_COMPLETE_SQL = `
                r.status = 'CONSUMED' AND o.disposition = 'COMPLETED'
                AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
                AND EXISTS (SELECT 1 FROM joi_turns finished_review
                             WHERE finished_review.input_id = r.input_id AND finished_review.status = 'COMPLETED')
                AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p
                                 WHERE p.goal_input_id = m.goal_input_id AND p.status = 'OPEN')
                AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = m.goal_input_id
                                 AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.work_id = w.work_id))`;
// A settled continuation review needs either a next evidence layer or an explicit
// recovery decision. Internal map writes alone do not establish replay safety;
// only persisted proof permits a bounded retry, otherwise the goal must pause.
const REVIEW_INCOMPLETE_TURN_SQL = `
                o.disposition = 'CONTINUE'
                AND EXISTS (SELECT 1 FROM joi_turns settled_review
                             WHERE settled_review.input_id = r.input_id AND settled_review.status = 'COMPLETED')`;
const REVIEW_WASTED_TURN_COUNT_SQL = `
                (SELECT COUNT(*) FROM joi_turns wasted_review
                  WHERE wasted_review.input_id = r.input_id AND wasted_review.status = 'COMPLETED'
                    AND wasted_review.side_effect_started = 0)`;
const REVIEW_RETRY_COUNT_SQL = `(SELECT COUNT(*) FROM joi_turns settled_review
  WHERE settled_review.input_id = r.input_id AND settled_review.status IN ('COMPLETED', 'FAILED'))`;
const REVIEW_REQUEUE_LIMIT = 1;
// Review reconciliation waits for every eligible terminal result to enter the goal result set.
// Waiting states and late results are excluded by the synthesis scan.
const REVIEW_RESULTS_ABSORBED_SQL = `NOT EXISTS (
                SELECT 1 FROM partner_result_events pending_event
                  JOIN work_items pending_work ON pending_work.work_id = pending_event.work_id
                  JOIN work_results pending_result ON pending_result.run_id = pending_event.run_id
                    AND pending_result.status = pending_event.status
                 WHERE pending_work.input_id = m.goal_input_id
                   AND pending_work.status IN ('COMPLETED', 'FAILED')
                   AND pending_result.is_authoritative = 1
                   AND pending_result.is_late = 0
                   AND pending_result.status IN ('COMPLETED', 'FAILED', 'UNKNOWN')
                   AND NOT EXISTS (SELECT 1 FROM joi_goal_result_members pending_member
                                    WHERE pending_member.event_id = pending_event.event_id))`;

function textValue(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error("joi_harness_row_invalid");
  return value;
}

function optionalText(row: Row, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error("joi_harness_row_invalid");
  return value;
}

function numberValue(row: Row, key: string): number {
  const value = row[key];
  if (typeof value !== "number") throw new Error("joi_harness_row_invalid");
  return value;
}

function requireText(value: string, limit: number, code: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > limit) throw new DomainError(code, "Harness map entry is out of bounds.");
  return trimmed;
}

function reviewDigest(row: Row): HarnessReviewDigest {
  const recoveryEpoch = optionalText(row, "review_recovery_epoch");
  return {
    ...(recoveryEpoch === null ? {} : { recoveryEpoch }),
    ...(row.outcome_disposition === "CONTINUE" ? { continuationRequested: true as const } : {}),
    workbenchId: textValue(row, "workbench_id"),
    goalInputId: textValue(row, "goal_input_id"),
    resultRevision: numberValue(row, "result_revision"),
  };
}

export function enqueueGoalReviewInTransaction(connection: DatabaseSync, input: { digest: HarnessReviewDigest; now: string }): string | null {
  const { digest, now } = input;
  const gate = connection.prepare(`
    SELECT rs.revision AS result_revision,o.disposition,
      CASE WHEN m.reviewed_revision<rs.revision AND json_valid(o.synthesis_state_json)
        THEN json_type(o.synthesis_state_json,'$.continuationProgress')='true' ELSE 0 END AS continuation_progress
      FROM joi_harness_maps m
      JOIN joi_goal_result_sets rs ON rs.original_input_id = m.goal_input_id
      JOIN joi_current_goal_outcomes o ON o.input_id = m.goal_input_id AND o.result_revision = rs.revision
      JOIN joi_inbox_messages g ON g.input_id = m.goal_input_id
     WHERE m.goal_input_id = ? AND m.status = 'ACTIVE'
        AND ${REVIEW_UNSEEN_SQL}
        AND NOT EXISTS (SELECT 1 FROM joi_goal_liveness l WHERE l.goal_input_id=m.goal_input_id AND (l.user_paused=1 OR l.paused_reason IS NOT NULL))
        AND rs.revision = ? AND m.review_recovery_epoch IS ?
        AND ${REVIEW_GATE_OPEN_SQL}
       AND rs.synthesized_revision = rs.revision
       AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
       AND ${SYNTHESIS_IDLE_SQL}
       AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
       AND (o.disposition = 'COMPLETED' OR (
         o.disposition = 'CONTINUE'
         AND g.status = 'CONSUMED'
         AND g.clarification_reason_code IS NULL
         AND NOT ${CONTINUATION_PAUSED_SQL}
        ))`).get(digest.goalInputId, digest.resultRevision, digest.recoveryEpoch ?? null) as Row | undefined;
  if (gate === undefined) return null;
  retireSupersededReviews(connection, digest.goalInputId, now);
  const resultRevision = numberValue(gate, "result_revision");
  const active = connection.prepare(`
    SELECT 1 FROM work_items
     WHERE input_id = ? AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELED') LIMIT 1`)
    .get(digest.goalInputId);
  if (active !== undefined) return null;
  const goal = connection.prepare(`
    SELECT canceled_at, dismissed_at FROM joi_inbox_messages WHERE input_id = ?`)
    .get(digest.goalInputId) as Row | undefined;
  if (goal === undefined) return null;
  if (goal.canceled_at !== null || goal.dismissed_at !== null) return null;
  if (gate.disposition === "COMPLETED" && !hasCurrentGoalSynthesisCoverage(connection,digest.goalInputId)) {
    enqueueGoalResultSynthesis(connection,digest.goalInputId,digest.workbenchId,now,undefined,true);
    return null;
  }
  const requirementRevision = loadGoalRequirements(connection, digest.goalInputId)?.revision;
  const inputId = reviewInputId(digest.goalInputId, resultRevision, requirementRevision, digest.recoveryEpoch);
  const inserted = connection.prepare(`
    INSERT OR IGNORE INTO joi_inbox_messages
      (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at)
    VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?)`).run(
    inputId,
    `harness_review_goal:${digest.goalInputId}:${String(resultRevision)}${requirementRevision === undefined ? "" : `:q${String(requirementRevision)}`}${digest.recoveryEpoch === undefined ? "" : `:resume:${digest.recoveryEpoch}`}`,
    composeReviewBody({ ...digest, resultRevision }),
    digest.workbenchId,
    digest.goalInputId,
    now,
    now,
  );
  connection.prepare(`
    UPDATE joi_harness_maps
       SET reviewed_revision = ?, reviewed_requirements_revision = ?, continuation_used = continuation_used + ?,
           revision = revision + 1, updated_at = ?
      WHERE goal_input_id = ? AND (reviewed_revision < ? OR ?)`).run(
    resultRevision, requirementRevision ?? null, gate.disposition === "CONTINUE" && gate.continuation_progress !== 1 && inserted.changes === 1 ? 1 : 0,
    now, digest.goalInputId, resultRevision, digest.recoveryEpoch === undefined ? 0 : 1,
  );
  return inputId;
}

/** The same admission policy serves the periodic actor and a due recovery of a missing review. */
export function admitCurrentGoalReviewInTransaction(connection: DatabaseSync, goalId: string, now: string): boolean {
  const row=connection.prepare(`SELECT m.goal_input_id,m.workbench_id,m.review_recovery_epoch,rs.revision AS result_revision,
    o.disposition AS outcome_disposition FROM joi_harness_maps m
    JOIN joi_goal_result_sets rs ON rs.original_input_id=m.goal_input_id
    JOIN joi_current_goal_outcomes o ON o.input_id=m.goal_input_id AND o.result_revision=rs.revision
    WHERE m.goal_input_id=? AND m.status='ACTIVE' AND ${REVIEW_UNSEEN_SQL}`).get(goalId) as Row|undefined;
  if(row===undefined)return false;
  const digest=reviewDigest(row);
  const decision=settleGoalCompletion(connection,digest,now);
  if(decision.action==="FINALIZED")return true;
  if(decision.action==="WAIT")return false;
  const inputId=enqueueGoalReviewInTransaction(connection,{digest,now});
  if(inputId!==null&&connection.prepare("SELECT 1 FROM joi_inbox_messages WHERE input_id=? AND status IN ('PENDING','ROUTED') AND failed_at IS NULL").get(inputId))return true;
  return connection.prepare(`SELECT 1 FROM joi_goal_result_sets rs JOIN joi_inbox_messages i ON i.input_id=rs.synthetic_input_id
    WHERE rs.original_input_id=? AND i.status IN ('PENDING','ROUTED') AND i.failed_at IS NULL`).get(goalId)!==undefined;
}

/**
 * Bounded per-goal harness projection. Exported so the home-feed repository can run
 * it inside its own transaction instead of nesting transactions.
 */
export function queryHarnessGoalProjections(connection: DatabaseSync): HarnessGoalProjection[] {
  const maps = connection.prepare(`
    SELECT m.goal_input_id, m.destination, m.status, m.revision, m.reviewed_revision,
           (SELECT COUNT(*) FROM joi_harness_decisions d
             WHERE d.goal_input_id = m.goal_input_id) AS decision_count,
           (SELECT COUNT(*) FROM joi_current_fog f
             WHERE f.goal_input_id = m.goal_input_id AND f.status = 'ACTIVE') AS fog_count,
           (SELECT COALESCE(MAX(p.layer), 0) FROM joi_harness_paths p
             WHERE p.goal_input_id = m.goal_input_id) AS current_layer,
           (SELECT COUNT(*) FROM joi_harness_paths p
             WHERE p.goal_input_id = m.goal_input_id AND p.status = 'OPEN' AND ${visibleHarnessPathSql("p")}) AS open_path_count,
           (SELECT f.note FROM joi_current_fog f
             WHERE f.goal_input_id = m.goal_input_id AND f.status = 'ACTIVE'
             ORDER BY f.created_at, f.fog_id LIMIT 1) AS top_fog_note
      FROM joi_harness_maps m
     ORDER BY m.created_at, m.goal_input_id`).all() as Row[];
  const pathRows = connection.prepare(`
    SELECT goal_input_id, path_id, status, substr(title, 1, 80) AS title, layer
      FROM joi_harness_paths p WHERE ${visibleHarnessPathSql("p")}
     ORDER BY goal_input_id, layer DESC, created_at DESC, path_id DESC LIMIT 500`).all() as Row[];
  const pathsByGoal = new Map<string, HarnessGoalProjection["topPaths"]>();
  const seenTitlesByGoal = new Map<string, Set<string>>();
  for (const pathRow of pathRows) {
    const goalInputId = textValue(pathRow, "goal_input_id");
    const list = pathsByGoal.get(goalInputId) ?? [];
    if (list.length >= 5) continue;
    // The same work can be re-charted in deeper layers; show it once, deepest row first.
    const title = textValue(pathRow, "title");
    const seen = seenTitlesByGoal.get(goalInputId) ?? new Set<string>();
    if (seen.has(title)) continue;
    seen.add(title);
    list.push({
      pathId: textValue(pathRow, "path_id"),
      status: textValue(pathRow, "status") as HarnessPathStatus,
      title,
    });
    pathsByGoal.set(goalInputId, list);
    seenTitlesByGoal.set(goalInputId, seen);
  }
  return maps.map((row) => {
    const goalInputId = textValue(row, "goal_input_id");
    return {
      currentLayer: numberValue(row, "current_layer"),
      decisionCount: numberValue(row, "decision_count"),
      destination: optionalText(row, "destination"),
      fogCount: numberValue(row, "fog_count"),
      goalInputId,
      mapStatus: textValue(row, "status") as HarnessMapStatus,
      openPathCount: numberValue(row, "open_path_count"),
      reviewedRevision: numberValue(row, "reviewed_revision"),
      revision: numberValue(row, "revision"),
      topFogNote: optionalText(row, "top_fog_note"),
      topPaths: pathsByGoal.get(goalInputId) ?? [],
    };
  });
}

export class SqliteJoiHarnessRepository implements JoiHarnessScan, JoiHarnessWriter, JoiHarnessStore {
  constructor(private readonly database: TransactionalDatabase) {}

  async settleCompletion(input: { digest: HarnessReviewDigest; now: string }) {
    return this.database.transaction(db => settleGoalCompletion(db, input.digest, input.now));
  }

  async listGoalsWithoutMap(): Promise<HarnessGoalSeed[]> {
    return (this.database.transaction((connection) => connection.prepare(`
      SELECT i.input_id, i.workbench_id
        FROM joi_inbox_messages i
       WHERE i.workbench_id IS NOT NULL AND i.canceled_at IS NULL AND ${joiUserGoalRootSql("i")}
         -- Explicit roadmap tools create their own map. Automatic adoption mirrors dispatched Work.
         AND EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = i.input_id AND w.workbench_id = i.workbench_id)
         AND NOT EXISTS (SELECT 1 FROM joi_harness_maps m WHERE m.goal_input_id = i.input_id)
       ORDER BY i.created_at, i.input_id LIMIT 20`).all()) as Row[])
      .map((row) => ({ workbenchId: textValue(row, "workbench_id"), goalInputId: textValue(row, "input_id") }));
  }

  async listReviewDigests(): Promise<HarnessReviewDigest[]> {
    return this.database.transaction((connection) => {
      const candidates = connection.prepare(`
        SELECT m.goal_input_id, m.workbench_id, m.destination, m.review_recovery_epoch, rs.revision AS result_revision,
               o.disposition AS outcome_disposition
          FROM joi_harness_maps m
          JOIN joi_goal_result_sets rs ON rs.original_input_id = m.goal_input_id
          JOIN joi_current_goal_outcomes o ON o.input_id = m.goal_input_id AND o.result_revision = rs.revision
          JOIN joi_inbox_messages g ON g.input_id = m.goal_input_id
         WHERE m.status = 'ACTIVE'
           AND ${REVIEW_UNSEEN_SQL}
           AND NOT EXISTS (SELECT 1 FROM joi_goal_liveness l WHERE l.goal_input_id=m.goal_input_id AND (l.user_paused=1 OR l.paused_reason IS NOT NULL))
           AND rs.synthesized_revision = rs.revision
           AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
           AND ${SYNTHESIS_IDLE_SQL}
           AND (o.disposition = 'COMPLETED' OR (
             o.disposition = 'CONTINUE'
             AND g.status = 'CONSUMED'
             AND g.clarification_reason_code IS NULL
             AND NOT ${CONTINUATION_PAUSED_SQL}
           ))
           AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM work_items w
                            WHERE w.input_id = m.goal_input_id
                              AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
         ORDER BY COALESCE(m.completion_checked_at,''), m.updated_at, m.goal_input_id LIMIT 10`).all() as Row[];
      return candidates.map((row) => reviewDigest(row));
    });
  }

  async listContinuationDecisionSeeds(): Promise<HarnessContinuationDecisionSeed[]> {
    return (this.database.transaction((connection) => connection.prepare(`
      SELECT m.goal_input_id, m.workbench_id, rs.revision AS result_revision
        ${CONTINUATION_DECISION_FROM_SQL}
       WHERE ${CONTINUATION_DECISION_READY_SQL}
       ORDER BY m.updated_at, m.goal_input_id LIMIT 10`).all()) as Row[])
      .map((row) => ({
        goalInputId: textValue(row, "goal_input_id"),
        resultRevision: numberValue(row, "result_revision"),
        workbenchId: textValue(row, "workbench_id"),
      }));
  }

  async listWorkRecoverySeeds(): Promise<HarnessWorkRecoverySeed[]> {
    return this.database.transaction((connection) => {
      const rows = connection.prepare(`SELECT m.goal_input_id, m.workbench_id,
        (SELECT failed.work_id FROM work_items failed
          WHERE failed.input_id = m.goal_input_id AND failed.status = 'FAILED'
            AND ${unresolvedWorkFailureSql("failed.work_id", "m.goal_input_id")}
            AND ${workRecoveryHighWaterSql("failed.work_id", "m.goal_input_id")} < 2
          ORDER BY failed.updated_at DESC, failed.work_id DESC LIMIT 1) AS source_work_id
        FROM joi_harness_maps m
        JOIN joi_goal_result_sets rs ON rs.original_input_id = m.goal_input_id
        JOIN joi_current_goal_outcomes o ON o.input_id = m.goal_input_id AND o.result_revision = rs.revision
        JOIN joi_inbox_messages g ON g.input_id = m.goal_input_id
        WHERE m.status = 'ACTIVE' AND rs.synthesized_revision = rs.revision
          AND NOT EXISTS(SELECT 1 FROM joi_goal_liveness l WHERE l.goal_input_id=m.goal_input_id AND l.authority='LIVENESS')
          AND o.disposition = 'BLOCKED'
          AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
          AND ${SYNTHESIS_IDLE_SQL}
          AND NOT EXISTS (SELECT 1 FROM work_items active WHERE active.input_id = m.goal_input_id
            AND active.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
          AND NOT EXISTS (SELECT 1 FROM joi_inbox_messages pending WHERE pending.goal_input_id = m.goal_input_id
            AND pending.input_id LIKE 'joi_recovery:goal:%' AND pending.status IN ('PENDING', 'ROUTED'))
        ORDER BY m.updated_at, m.goal_input_id LIMIT 10`).all() as Row[];
      return rows.flatMap((row) => {
        const sourceWorkId = optionalText(row, "source_work_id");
        if (sourceWorkId === null) return [];
        const attemptRow = connection.prepare(`SELECT
          ${workRecoveryHighWaterSql("w.work_id", "w.input_id")} AS high_water
          FROM work_items w WHERE w.work_id=? AND w.input_id=?`)
          .get(sourceWorkId, textValue(row, "goal_input_id")) as Row;
        return [{
          attemptNo: numberValue(attemptRow, "high_water") + 1,
          goalInputId: textValue(row, "goal_input_id"),
          sourceWorkId,
          workbenchId: textValue(row, "workbench_id"),
        }];
      });
    });
  }

  async enqueueWorkRecovery(input: { now: string; seed: HarnessWorkRecoverySeed }): Promise<string | null> {
    return this.database.transaction((connection) => {
      const recoveryCounts = connection.prepare(`SELECT
        ${workRecoveryHighWaterSql("w.work_id", "w.input_id")} AS high_water
        FROM work_items w WHERE w.work_id=? AND w.input_id=?`).get(
        input.seed.sourceWorkId, input.seed.goalInputId,
      ) as Row | undefined;
      const currentAttempts = recoveryCounts === undefined ? 2 : numberValue(recoveryCounts, "high_water");
      if (currentAttempts >= 2 || input.seed.attemptNo !== currentAttempts + 1) return null;
      const eligible = connection.prepare(`SELECT 1 FROM work_items w
        JOIN joi_harness_maps m ON m.goal_input_id = w.input_id AND m.status = 'ACTIVE'
        JOIN joi_goal_result_sets rs ON rs.original_input_id = w.input_id
        JOIN joi_current_goal_outcomes o ON o.input_id = w.input_id AND o.result_revision = rs.revision AND o.disposition = 'BLOCKED'
        JOIN joi_inbox_messages g ON g.input_id = m.goal_input_id
        WHERE w.work_id = ? AND w.input_id = ? AND w.workbench_id = ? AND w.status = 'FAILED'
          AND ${unresolvedWorkFailureSql("w.work_id", "w.input_id")}
          AND rs.synthesized_revision = rs.revision
          AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
          AND ${SYNTHESIS_IDLE_SQL}
          AND NOT EXISTS (SELECT 1 FROM work_items active WHERE active.input_id = w.input_id
            AND active.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))`).get(
        input.seed.sourceWorkId, input.seed.goalInputId, input.seed.workbenchId,
      );
      if (eligible === undefined) return null;
      const inputId = `joi_recovery:goal:${input.seed.goalInputId}:work:${input.seed.sourceWorkId}:a${String(input.seed.attemptNo)}`;
      const body = [
        "[joi work recovery] An essential Work failed and the goal is blocked.",
        `Source Work id: ${input.seed.sourceWorkId}. Recovery round: ${String(input.seed.attemptNo)} of 2.`,
        "Inspect the safe result facts. If side effects were OBSERVED or UNKNOWN, never replay the source Work.",
        "Use completed goal evidence and call work_supplement for only the missing deliverable. If a built-in tool was missing, call partner_set_tools first.",
        "The source Work acceptance checks and access mode are inherited automatically; do not replace a required file with a Markdown response.",
        "Do not use historical Work ids as work_dispatch dependency keys and do not ask the user to repair an internal orchestration failure.",
      ].join(" ");
      const inserted = connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at)
        VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`).run(
        inputId, `work_recovery:${input.seed.sourceWorkId}:${String(input.seed.attemptNo)}`, body,
        input.seed.workbenchId, input.seed.goalInputId, input.now, input.now,
      );
      if (inserted.changes === 0) return null;
      connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'CONSUMED', clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?
        WHERE (input_id = ? OR goal_input_id = ?) AND clarification_reason_code = 'work_dispatch_failed'`)
        .run(input.now, input.seed.goalInputId, input.seed.goalInputId);
      return inputId;
    });
  }

  async listReviewRecoveries(): Promise<HarnessReviewRecoveryCandidate[]> {
    return this.database.transaction((connection) => {
      // A successful review may finish before Work paths are synchronized. Once
      // those facts converge, close it mechanically instead of waiting for a
      // failure that will never occur or replaying the completed review.
      const candidates = connection.prepare(`
        SELECT m.goal_input_id, m.workbench_id, m.destination, m.review_recovery_epoch, rs.revision AS result_revision,
               o.disposition AS outcome_disposition, r.input_id AS review_input_id,
               (SELECT COUNT(*) FROM joi_turns t WHERE t.input_id = r.input_id) AS review_turn_count,
               (SELECT COUNT(*) FROM joi_turns t WHERE t.input_id = r.input_id AND t.side_effect_started = 1
                 AND COALESCE(t.review_replay_safe, 0) <> 1) AS side_effect_turn_count,
               ${REVIEW_WASTED_TURN_COUNT_SQL} AS wasted_turn_count,
               ${REVIEW_RETRY_COUNT_SQL} AS retry_count,
               (SELECT COUNT(*) FROM work_items w
                 WHERE w.input_id = m.goal_input_id AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED')) AS active_work_count,
               (SELECT COUNT(*) FROM joi_harness_paths p
                 WHERE p.goal_input_id = m.goal_input_id AND p.status = 'OPEN') AS open_path_count,
               (SELECT COUNT(*) FROM work_items w
                 WHERE w.input_id = m.goal_input_id
                   AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.work_id = w.work_id)) AS missing_path_count
          FROM joi_harness_maps m
          JOIN joi_goal_result_sets rs ON rs.original_input_id = m.goal_input_id
          JOIN joi_current_goal_outcomes o ON o.input_id = m.goal_input_id AND o.result_revision = rs.revision
          JOIN joi_inbox_messages g ON g.input_id = m.goal_input_id
          LEFT JOIN joi_inbox_messages r
            ON r.input_id = ${harnessReviewInputIdSql("m.goal_input_id", "rs.revision")}
         WHERE m.status IN ('ACTIVE', 'CLEARED')
           AND rs.revision > 0
           AND rs.synthesized_revision = rs.revision
           AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
           AND ${SYNTHESIS_IDLE_SQL}
           AND m.reviewed_revision = rs.revision
           AND ${goalRequirementsCurrentSql('m.goal_input_id', 'm.reviewed_requirements_revision')}
           AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
           AND ${REVIEW_GATE_OPEN_SQL}
           AND (
             g.status = 'CONSUMED'
             OR (g.status = 'CLARIFICATION_REQUIRED'
                 AND g.clarification_reason_code = 'harness_review_unrecoverable'
                 AND o.disposition = 'COMPLETED'
                 AND NOT EXISTS (SELECT 1 FROM work_items w
                                  WHERE w.input_id = m.goal_input_id
                                    AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
                 AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p
                                  WHERE p.goal_input_id = m.goal_input_id AND p.status = 'OPEN')
                 AND NOT EXISTS (SELECT 1 FROM work_items w
                                  WHERE w.input_id = m.goal_input_id
                                    AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.work_id = w.work_id)))
           )
           AND NOT EXISTS (SELECT 1 FROM work_items w
                            WHERE w.input_id = m.goal_input_id
                              AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
           AND ${REVIEW_RESULTS_ABSORBED_SQL}
            AND (m.review_recovery_epoch IS NULL OR r.input_id IS NOT NULL)
           AND NOT (o.disposition = 'BLOCKED' AND EXISTS (
             SELECT 1 FROM joi_inbox_messages recovery
              WHERE recovery.goal_input_id = m.goal_input_id
                AND recovery.input_id LIKE 'joi_recovery:goal:%'
           ))
            AND (r.input_id IS NULL OR (
              r.status IN ('CONSUMED', 'ROUTED')
              AND (r.failed_at IS NOT NULL OR EXISTS (
                SELECT 1 FROM joi_turns failed_review
                 WHERE failed_review.input_id = r.input_id AND failed_review.status = 'FAILED'
              ) OR (${REVIEW_FACTS_COMPLETE_SQL}
              ) OR (${REVIEW_INCOMPLETE_TURN_SQL}
              ))
              AND NOT EXISTS (SELECT 1 FROM joi_turns live_review
                               WHERE live_review.input_id = r.input_id
                                 AND live_review.status IN ('PENDING', 'RUNNING', 'WAITING'))
            ) OR (
              g.status = 'CLARIFICATION_REQUIRED' AND r.status IN ('PENDING', 'FAILED', 'CLARIFICATION_REQUIRED', 'CONSUMED', 'ROUTED')
              AND NOT EXISTS (SELECT 1 FROM joi_turns live_review
                               WHERE live_review.input_id = r.input_id
                                 AND live_review.status IN ('PENDING', 'RUNNING', 'WAITING'))
            ))
           AND NOT (m.status = 'CLEARED' AND g.status = 'CONSUMED'
             AND g.failed_at IS NULL AND g.failure_reason_code IS NULL AND g.failure_count IS NULL
             AND g.clarification_reason_code IS NULL AND g.clarification_prompt IS NULL
             AND (r.input_id IS NULL OR r.status = 'CONSUMED'))
         ORDER BY m.updated_at, m.goal_input_id LIMIT 20`).all() as Row[];
      return candidates.map((row): HarnessReviewRecoveryCandidate => {
        const reviewInput = optionalText(row, "review_input_id");
        const turnCount = numberValue(row, "review_turn_count");
        const sideEffectTurns = numberValue(row, "side_effect_turn_count");
        const wastedTurns = numberValue(row, "wasted_turn_count");
        const retryCount = numberValue(row, "retry_count");
        const activeWork = numberValue(row, "active_work_count");
        const openPaths = numberValue(row, "open_path_count");
        const missingPaths = numberValue(row, "missing_path_count");
        const obligations = goalAcceptanceObligations(connection, textValue(row, "goal_input_id"));
        const factsComplete = activeWork === 0 && openPaths === 0 && missingPaths === 0 && obligations.evidenceComplete && !obligations.independentPending;
        const outcomeCompleted = optionalText(row, "outcome_disposition") === "COMPLETED";
        const action = factsComplete && outcomeCompleted
          ? "AUTO_CLEAR" as const
          : reviewInput === null || turnCount === 0 || sideEffectTurns > 0 || activeWork > 0 || openPaths > 0 || missingPaths > 0
            || retryCount > REVIEW_REQUEUE_LIMIT
          ? "QUARANTINE" as const
          : "REQUEUE" as const;
        const reasonCode = factsComplete && outcomeCompleted
          ? "review_facts_complete"
          : reviewInput === null
          ? "review_row_missing"
          : turnCount === 0
            ? "review_turn_missing"
            : sideEffectTurns > 0 || activeWork > 0 || openPaths > 0 || missingPaths > 0
              ? "review_side_effect_unknown"
              : wastedTurns > REVIEW_REQUEUE_LIMIT
                ? "review_repeatedly_completed_without_side_effect"
                : retryCount > REVIEW_REQUEUE_LIMIT
                  ? "review_retry_exhausted"
                : wastedTurns > 0
                  ? "review_completed_without_side_effect"
                  : "review_turn_failed_without_side_effect";
        return { action, digest: reviewDigest(row), reasonCode };
      });
    });
  }

  async listFeedbackTargets(): Promise<HarnessFeedbackTarget[]> {
    return (this.database.transaction((connection) => connection.prepare(`
      SELECT m.goal_input_id, m.workbench_id, m.destination,
             COALESCE((SELECT o.completion_summary FROM joi_current_goal_outcomes o
                        WHERE o.input_id = m.goal_input_id
                        ORDER BY o.result_revision DESC LIMIT 1), '') AS completion_summary,
             COALESCE((SELECT o.disposition FROM joi_current_goal_outcomes o
                        WHERE o.input_id = m.goal_input_id
                        ORDER BY o.result_revision DESC LIMIT 1), 'COMPLETED') AS outcome_disposition
        FROM joi_harness_maps m
       WHERE m.status = 'CLEARED' AND m.feedback_recorded_at IS NULL
         AND ${FEEDBACK_READY_SQL}
       ORDER BY m.cleared_at, m.goal_input_id LIMIT 10`).all()) as Row[])
      .map((row) => ({
        ...(optionalText(row, "outcome_disposition") === "ACCEPTED_WITH_GAPS" ? { acceptedWithGaps: true as const } : {}),
        workbenchId: textValue(row, "workbench_id"),
        completionSummary: textValue(row, "completion_summary"),
        destination: optionalText(row, "destination"),
        goalInputId: textValue(row, "goal_input_id"),
      }));
  }

  async listTrivialMapCandidates(): Promise<{ goalInputId: string }[]> {
    return (this.database.transaction((connection) => connection.prepare(`
      SELECT m.goal_input_id
        FROM joi_harness_maps m
       WHERE m.status = 'ACTIVE' AND m.destination IS NULL
         AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.goal_input_id = m.goal_input_id)
         AND NOT EXISTS (SELECT 1 FROM joi_harness_decisions d WHERE d.goal_input_id = m.goal_input_id)
         AND NOT EXISTS (SELECT 1 FROM joi_harness_fog f WHERE f.goal_input_id = m.goal_input_id)
         AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = m.goal_input_id)
         AND NOT EXISTS (SELECT 1 FROM joi_goal_result_sets rs
                          WHERE rs.original_input_id = m.goal_input_id AND rs.revision > 0)
         AND EXISTS (SELECT 1 FROM joi_inbox_messages g
                      WHERE g.input_id = m.goal_input_id
                        AND (g.canceled_at IS NOT NULL OR (g.status = 'CONSUMED' AND ${TRIVIAL_GOAL_IDLE_SQL})))
       ORDER BY m.created_at, m.goal_input_id LIMIT 10`).all()) as Row[])
      .map((row) => ({ goalInputId: textValue(row, "goal_input_id") }));
  }

  async loadGoalProjections(): Promise<HarnessGoalProjection[]> {
    return this.database.transaction((connection) => queryHarnessGoalProjections(connection));
  }

  async createMap(input: { workbenchId: string; goalInputId: string; now: string }): Promise<boolean> {
    return this.database.transaction((connection) => connection.prepare(`
      INSERT OR IGNORE INTO joi_harness_maps
        (goal_input_id, workbench_id, status, created_at, updated_at)
      VALUES (?, ?, 'ACTIVE', ?, ?)`).run(input.goalInputId, input.workbenchId, input.now, input.now).changes > 0);
  }

  async synchronizeWorkPaths(input: { now: string }): Promise<{ closed: number; created: number }> {
    return this.database.transaction((connection) => {
      const missing = connection.prepare(`WITH missing AS MATERIALIZED (
        SELECT w.work_id, w.input_id AS goal_input_id, w.title, w.status, w.created_at, w.planned_by_turn_id, w.planned_layer
        FROM work_items w JOIN joi_harness_maps m ON m.goal_input_id=w.input_id AND m.status='ACTIVE'
        WHERE NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.work_id=w.work_id)
        ORDER BY w.created_at, w.work_id LIMIT 100
      ) SELECT w.*, CASE WHEN turn.turn_id IS NOT NULL THEN CASE
          WHEN turn.input_id<>w.goal_input_id OR goal.reopened_at<=w.created_at THEN turn.created_at END
        ELSE NULLIF(MAX(
          COALESCE(CASE WHEN goal.reopened_at<=w.created_at THEN goal.reopened_at END,''),
          COALESCE((SELECT MAX(r.created_at) FROM joi_inbox_messages r
            WHERE r.goal_input_id=w.goal_input_id AND r.created_at<=w.created_at AND (
              r.input_id GLOB 'joi_harness_review:goal:*' OR r.input_id GLOB 'joi_goal_resume:goal:*'
              OR r.input_id GLOB 'joi_recovery:*')), '')
        ),'') END AS round_at
        FROM missing w JOIN joi_inbox_messages goal ON goal.input_id=w.goal_input_id
        LEFT JOIN joi_turns turn ON turn.turn_id=w.planned_by_turn_id
        ORDER BY w.created_at,w.work_id`).all() as Row[];
      const existingRound = connection.prepare(`SELECT MAX(p.layer) AS layer FROM work_items w
        JOIN joi_harness_paths p ON p.work_id=w.work_id AND p.goal_input_id=w.input_id
        WHERE w.input_id=? AND w.planned_by_turn_id=?`);
      const existingLegacyRound = connection.prepare(`SELECT MAX(p.layer) AS layer FROM joi_harness_paths p
        WHERE p.goal_input_id=? AND p.work_id IS NOT NULL AND p.created_at>=? AND p.created_at<=?`);
      const latestAtWork = connection.prepare(`
        SELECT layer,created_at FROM joi_harness_paths WHERE goal_input_id=$goal AND created_at<=$workAt
        ORDER BY layer DESC,created_at DESC LIMIT 1`);
      const insert = connection.prepare(`INSERT OR IGNORE INTO joi_harness_paths
        (path_id, goal_input_id, layer, title, status, work_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      const assignedLayers = new Map<string, number>();
      let created = 0;
      for (const row of missing) {
        const workId = textValue(row, "work_id");
        const workStatus = textValue(row, "status");
        const goalId = textValue(row, "goal_input_id");
        const workAt = textValue(row, "created_at");
        const roundAt = typeof row.round_at === "string" ? row.round_at : undefined;
        const turnId = typeof row.planned_by_turn_id === "string" ? row.planned_by_turn_id : undefined;
        const cohort = JSON.stringify([goalId, turnId ?? null, turnId === undefined ? roundAt ?? workAt : null]);
        let layer = typeof row.planned_layer === "number" ? row.planned_layer : assignedLayers.get(cohort);
        if (layer === undefined) {
          const existing = turnId === undefined
            ? existingLegacyRound.get(goalId, roundAt ?? workAt, workAt)
            : existingRound.get(goalId, turnId);
          if (typeof existing?.layer === "number") layer = existing.layer;
          else {
            const latest = latestAtWork.get({ goal: goalId, workAt });
            layer = typeof latest?.layer === "number" ? latest.layer : LAYER_MIN;
            if (roundAt !== undefined && typeof latest?.created_at === "string" && latest.created_at < roundAt
              && layer < Number.MAX_SAFE_INTEGER) layer += 1;
          }
          assignedLayers.set(cohort, layer);
        }
        created += Number(insert.run(
          `harness_path:work:${workId}`,
          goalId,
          layer,
          textValue(row, "title").slice(0, PATH_TITLE_LIMIT),
          ["COMPLETED", "FAILED", "CANCELED"].includes(workStatus) ? "CLOSED" : "OPEN",
          workId,
          workAt,
          input.now,
        ).changes);
      }
      const closed = Number(connection.prepare(`UPDATE joi_harness_paths AS p
           SET status = 'CLOSED', updated_at = ?
         WHERE p.status = 'OPEN' AND p.work_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM work_items w WHERE w.work_id = p.work_id
                        AND w.status IN ('COMPLETED', 'FAILED', 'CANCELED'))`).run(input.now).changes);
      connection.prepare(`UPDATE joi_harness_paths AS p SET status='OPEN', updated_at=?
        WHERE p.status='CLOSED' AND p.resolved_decision_id IS NULL
          AND EXISTS (SELECT 1 FROM joi_harness_maps m WHERE m.goal_input_id=p.goal_input_id AND m.status='ACTIVE')
          AND EXISTS (SELECT 1 FROM work_items w WHERE w.work_id=p.work_id AND w.input_id=p.goal_input_id
            AND w.status NOT IN ('COMPLETED','FAILED','CANCELED') AND w.updated_at>p.updated_at)`)
        .run(input.now);
      return { closed, created };
    });
  }

  async enqueueReview(input: { digest: HarnessReviewDigest; now: string }): Promise<string | null> {
    return this.database.transaction(connection => enqueueGoalReviewInTransaction(connection,input));
  }

  async requestContinuationDecision(input: { now: string; seed: HarnessContinuationDecisionSeed }): Promise<boolean> {
    return this.database.transaction(connection => raiseGoalContinuationDecision(connection, { ...input.seed, now: input.now }));
  }

  async continueDueDecisions(input: { now: string }): Promise<string[]> {
    return this.database.transaction(connection => {
      const due = connection.prepare(`SELECT g.input_id, gate.question_id, gate.question_version
        FROM joi_user_action_requests a
        JOIN joi_inbox_messages g ON g.input_id=a.input_id
        JOIN joi_goal_execution_gates gate ON gate.goal_input_id=g.input_id
        JOIN joi_harness_maps m ON m.goal_input_id=g.input_id AND m.status='ACTIVE'
        JOIN joi_goal_result_sets rs ON rs.original_input_id=g.input_id AND rs.revision=a.result_revision AND rs.synthesized_revision=rs.revision
        JOIN joi_current_goal_outcomes o ON o.input_id=g.input_id AND o.result_revision=rs.revision AND o.disposition='CONTINUE'
          AND COALESCE(o.requirements_revision,-1)=COALESCE(a.requirements_revision,-1)
        WHERE a.kind='GOAL_CONTINUATION' AND a.status='OPEN' AND a.created_at<=?
          AND ${AUTO_CONTINUATION_GATE_SQL}
          AND g.status='CLARIFICATION_REQUIRED' AND g.clarification_reason_code='goal_continuation_required'
          AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM joi_goal_liveness l WHERE l.goal_input_id=g.input_id AND l.user_paused=1)
          AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id=g.input_id AND w.status NOT IN ('COMPLETED','FAILED','CANCELED'))
        ORDER BY a.created_at,a.action_id LIMIT 10`).all(dueContinuationCutoff(input.now));
      const applied: string[] = [];
      for (const row of due) {
        const goalId = textValue(row,"input_id");
        const resolved = clarifyJoiInputInTransaction(connection, goalId, {
          actionChoice: "CONTINUE", expectedReasonCode: "goal_continuation_required",
          expectedQuestionId: textValue(row,"question_id"), expectedQuestionVersion: numberValue(row,"question_version"),
          automaticContinuation: true,
        }, input.now);
        if (resolved !== null) applied.push(goalId);
      }
      return applied;
    });
  }

  /** Ownerless synthesis recovery preserves the execution owner's retry and replay constraints. */
  async listStalledSyntheses(input: { now: string }): Promise<HarnessStalledSynthesisSeed[]> {
    return this.database.transaction((connection) => (connection.prepare(`
      SELECT rs.original_input_id AS goal_input_id, rs.revision AS result_revision, synth.input_id
        FROM joi_goal_result_sets rs
        JOIN joi_inbox_messages goal ON goal.input_id = rs.original_input_id
        JOIN joi_inbox_messages synth ON synth.input_id = rs.synthetic_input_id
       WHERE rs.synthesized_revision < rs.revision
         AND goal.canceled_at IS NULL AND goal.dismissed_at IS NULL AND goal.failed_at IS NULL
         AND goal.clarification_reason_code IS NULL
         AND synth.status = 'CONSUMED'
         AND synth.failed_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM work_items w
                          WHERE w.input_id = rs.original_input_id
                            AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
         AND NOT EXISTS (SELECT 1 FROM joi_turns t
                          JOIN joi_inbox_messages source ON source.input_id = t.input_id
                          WHERE COALESCE(source.goal_input_id, source.input_id) = rs.original_input_id
                            AND t.status IN ('PENDING', 'RUNNING', 'WAITING'))
         AND NOT EXISTS (SELECT 1 FROM joi_user_action_requests action
                          WHERE action.input_id = rs.original_input_id AND action.status = 'OPEN')
       ORDER BY rs.updated_at, rs.original_input_id`).all() as Row[])
      .filter(row => this.#canRedriveSynthesis(connection, textValue(row, "input_id"), input.now))
      .slice(0, 20)
      .map((row) => ({
        goalInputId: textValue(row, "goal_input_id"),
        resultRevision: numberValue(row, "result_revision"),
      })));
  }

  #canRedriveSynthesis(connection: DatabaseSync, inputId: string, now: string): boolean {
    const row = connection.prepare(`SELECT i.turn_failure_count, i.turn_failure_reason_code,
      i.turn_failed_at, i.turn_retry_at,
      EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id=i.input_id AND t.side_effect_started=1
        AND (t.status <> 'FAILED' OR COALESCE(t.failure_replay_safe,0) <> 1)) AS unsafe_effects
      FROM joi_inbox_messages i WHERE i.input_id=?`).get(inputId) as Row | undefined;
    if (row === undefined) return false;
    const failureCount = numberValue(row, "turn_failure_count");
    const retryAt = typeof row.turn_retry_at === "string" ? Date.parse(row.turn_retry_at)
      : typeof row.turn_failed_at === "string" ? Date.parse(row.turn_failed_at) + joiTurnRetryDelay(failureCount) : 0;
    return retryAt <= Date.parse(now) && canRedriveSynthesis({ failureCount,
      reasonCode: typeof row.turn_failure_reason_code === "string" ? row.turn_failure_reason_code : "",
      unsafeEffects: numberValue(row, "unsafe_effects") === 1 });
  }

  /** Returns a stalled synthesis to the scheduler for the revision the result set currently holds. */
  async redriveSynthesis(input: { now: string; seed: HarnessStalledSynthesisSeed }): Promise<boolean> {
    return this.database.transaction((connection) => {
      const current = connection.prepare("SELECT synthetic_input_id FROM joi_goal_result_sets WHERE original_input_id=?").get(input.seed.goalInputId);
      if (typeof current?.synthetic_input_id !== "string" || !this.#canRedriveSynthesis(connection, current.synthetic_input_id, input.now)) return false;
      const updated = connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'PENDING', result_revision = ?, updated_at = ?
        WHERE input_id = (
          SELECT rs.synthetic_input_id FROM joi_goal_result_sets rs
          JOIN joi_inbox_messages goal ON goal.input_id = rs.original_input_id
          WHERE rs.original_input_id = ? AND rs.revision = ? AND rs.synthesized_revision < rs.revision
            AND goal.canceled_at IS NULL AND goal.dismissed_at IS NULL AND goal.failed_at IS NULL
            AND goal.clarification_reason_code IS NULL
            AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = rs.original_input_id
              AND w.status NOT IN ('COMPLETED','FAILED','CANCELED'))
            AND NOT EXISTS (SELECT 1 FROM joi_turns t JOIN joi_inbox_messages source ON source.input_id = t.input_id
              WHERE COALESCE(source.goal_input_id, source.input_id) = rs.original_input_id AND t.status IN ('PENDING','RUNNING','WAITING'))
            AND NOT EXISTS (SELECT 1 FROM joi_user_action_requests action
              WHERE action.input_id = rs.original_input_id AND action.status = 'OPEN')
        ) AND status = 'CONSUMED' AND failed_at IS NULL`).run(
        input.seed.resultRevision, input.now, input.seed.goalInputId, input.seed.resultRevision,
      );
      return updated.changes === 1;
    });
  }

  /**
   * Maps that were closed while a newer evidence layer was still arriving. The close-out reads
   * "every Work is terminal" as "every result is in", but a Work finishes a few milliseconds
   * before its result joins the result set, so a map can be CLEARED with `result_revision` already
   * past `reviewed_revision`. Every surface that could arrange that layer — review and
   * continuation — requires an ACTIVE map, so nothing revisits the goal and its card reports
   * review forever. Terminal-reaching goals settle to `reviewed_revision = result_revision`, so a
   * CLEARED map is only ever a candidate here when the close-out truly outran its evidence.
   */
  async listUnreviewedClearedMaps(): Promise<HarnessUnreviewedMapSeed[]> {
    return (this.database.transaction((connection) => connection.prepare(`
      SELECT m.goal_input_id, m.workbench_id, rs.revision AS result_revision
        FROM joi_harness_maps m
        JOIN joi_goal_result_sets rs ON rs.original_input_id = m.goal_input_id
        JOIN joi_current_goal_outcomes o ON o.input_id = m.goal_input_id AND o.result_revision = rs.revision
        JOIN joi_inbox_messages g ON g.input_id = m.goal_input_id
       WHERE m.status = 'CLEARED'
         AND rs.revision > m.reviewed_revision
         AND rs.synthesized_revision = rs.revision
         AND o.disposition IN ('COMPLETED', 'CONTINUE')
         AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
         AND ${SYNTHESIS_IDLE_SQL}
         AND g.status = 'CONSUMED'
         AND g.clarification_reason_code IS NULL
         AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
         AND ${REVIEW_GATE_OPEN_SQL}
         AND NOT EXISTS (SELECT 1 FROM work_items w
                          WHERE w.input_id = m.goal_input_id
                            AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
       ORDER BY m.updated_at, m.goal_input_id LIMIT 20`).all()) as Row[])
      .map((row) => ({
        goalInputId: textValue(row, "goal_input_id"),
        resultRevision: numberValue(row, "result_revision"),
        workbenchId: textValue(row, "workbench_id"),
      }));
  }

  /**
   * Returns the map to ACTIVE so the ordinary review path can adopt the layer it outran. The
   * recheck re-reads the revision under the write lock: a goal that moved on (or that the user
   * retried, which also re-activates) must not be re-opened a second time. `feedback_recorded_at`
   * is cleared with it — the completion feedback already written described the layer the map was
   * closed on, and the adopted layer needs its own record once it settles.
   */
  async reopenUnreviewedMap(input: { now: string; seed: HarnessUnreviewedMapSeed }): Promise<boolean> {
    return this.database.transaction((connection) => {
      const updated = connection.prepare(`UPDATE joi_harness_maps AS m
        SET status = 'ACTIVE', cleared_at = NULL, feedback_recorded_at = NULL,
            revision = revision + 1, updated_at = ?
        WHERE goal_input_id = ? AND status = 'CLEARED'
          AND (SELECT rs.revision FROM joi_goal_result_sets rs
                WHERE rs.original_input_id = m.goal_input_id) = ?
          AND (SELECT rs.synthesized_revision FROM joi_goal_result_sets rs
                WHERE rs.original_input_id = m.goal_input_id) = ?
          AND ${SYNTHESIS_IDLE_SQL}
          AND EXISTS (SELECT 1 FROM joi_current_goal_outcomes o
            JOIN joi_inbox_messages g ON g.input_id=o.input_id
            WHERE o.input_id=m.goal_input_id AND o.result_revision=?
              AND o.disposition IN ('COMPLETED','CONTINUE')
              AND o.completed_at >= COALESCE(g.reopened_at,g.created_at)
              AND g.status='CONSUMED' AND g.clarification_reason_code IS NULL
              AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL)
          AND ${REVIEW_GATE_OPEN_SQL}
          AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id=m.goal_input_id
            AND w.status NOT IN ('COMPLETED','FAILED','CANCELED'))`).run(
        input.now, input.seed.goalInputId, input.seed.resultRevision, input.seed.resultRevision, input.seed.resultRevision,
      );
      return updated.changes === 1;
    });
  }

  /**
   * Goals whose review has run to its end while routes it superseded are still open.
   *
   * The review's own input row is what proves it finished: `reviewed_revision` cannot, because
   * `enqueueReview` advances it as it queues. A review that ends with a route still open leaves
   * that route with no successor — close-out requires every path closed, and the next review only
   * comes with a new revision, of which there will be none while nothing is running.
   */
  async listFinishedGoalsWithOpenPaths(): Promise<HarnessFinishedGoalSeed[]> {
    return (this.database.transaction((connection) => connection.prepare(`
      SELECT m.goal_input_id, m.workbench_id,
             (SELECT COUNT(*) FROM joi_harness_paths p
               WHERE p.goal_input_id = m.goal_input_id AND p.status = 'OPEN') AS open_paths
        FROM joi_harness_maps m
        JOIN joi_goal_result_sets rs ON rs.original_input_id = m.goal_input_id
        JOIN joi_current_goal_outcomes o ON o.input_id = m.goal_input_id AND o.result_revision = rs.revision
        JOIN joi_inbox_messages review
          ON review.input_id = ${harnessReviewInputIdSql("m.goal_input_id", "rs.revision")}
        JOIN joi_inbox_messages goal ON goal.input_id = m.goal_input_id
       WHERE m.status = 'ACTIVE'
         AND rs.synthesized_revision = rs.revision
         AND o.disposition = 'COMPLETED'
         AND o.completed_at >= COALESCE(goal.reopened_at, goal.created_at)
         AND ${SYNTHESIS_IDLE_SQL}
         AND review.status = 'CONSUMED'
         AND EXISTS (SELECT 1 FROM joi_harness_paths p
                      WHERE p.goal_input_id = m.goal_input_id AND p.status = 'OPEN')
         AND NOT EXISTS (SELECT 1 FROM work_items w
                          WHERE w.input_id = m.goal_input_id
                            AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
       ORDER BY m.updated_at, m.goal_input_id LIMIT 20`).all()) as Row[])
      .map((row) => ({
        goalInputId: textValue(row, "goal_input_id"),
        openPaths: numberValue(row, "open_paths"),
        workbenchId: textValue(row, "workbench_id"),
      }));
  }

  /**
   * Closes what is left of a finished goal's route map so the close-out can read it as complete.
   *
   * The write re-reads every predicate rather than trusting the scan: a goal that started running
   * again, gained a revision or lost its COMPLETED outcome between the two must keep its routes,
   * and only a still-finished goal may have them closed.
   */
  async closeFinishedGoalPaths(input: { now: string; seed: HarnessFinishedGoalSeed }): Promise<number> {
    return this.database.transaction((connection) => {
      const stillFinished = connection.prepare(`
        SELECT 1 FROM joi_harness_maps m
          JOIN joi_goal_result_sets rs ON rs.original_input_id = m.goal_input_id
          JOIN joi_current_goal_outcomes o ON o.input_id = m.goal_input_id AND o.result_revision = rs.revision
          JOIN joi_inbox_messages review
            ON review.input_id = ${harnessReviewInputIdSql("m.goal_input_id", "rs.revision")}
          JOIN joi_inbox_messages goal ON goal.input_id = m.goal_input_id
         WHERE m.goal_input_id = ? AND m.status = 'ACTIVE'
           AND rs.synthesized_revision = rs.revision
           AND o.disposition = 'COMPLETED'
           AND o.completed_at >= COALESCE(goal.reopened_at, goal.created_at)
           AND ${SYNTHESIS_IDLE_SQL}
           AND review.status = 'CONSUMED'
           AND NOT EXISTS (SELECT 1 FROM work_items w
                            WHERE w.input_id = m.goal_input_id
                              AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))`).get(input.seed.goalInputId);
      if (stillFinished === undefined) return 0;
      const closed = connection.prepare(`UPDATE joi_harness_paths
        SET status = 'CLOSED', updated_at = ?
        WHERE goal_input_id = ? AND status = 'OPEN'`).run(input.now, input.seed.goalInputId);
      if (closed.changes > 0) this.#bumpRevision(connection, input.seed.goalInputId, input.now);
      return Number(closed.changes);
    });
  }

  async reconcileReview(input: { candidate: HarnessReviewRecoveryCandidate; now: string }): Promise<HarnessReviewRecoveryResult | null> {
    return this.database.transaction((connection) => {
      const { candidate, now } = input;
      const { goalInputId, resultRevision } = candidate.digest;
      const reviewId = reviewInputId(goalInputId, resultRevision, loadGoalRequirements(connection, goalInputId)?.revision, candidate.digest.recoveryEpoch);
      const current = connection.prepare(`
        SELECT m.reviewed_revision, m.status AS map_status, o.disposition AS outcome_disposition, rs.revision AS result_revision
          FROM joi_harness_maps m
          JOIN joi_goal_result_sets rs ON rs.original_input_id = m.goal_input_id
          JOIN joi_current_goal_outcomes o ON o.input_id = m.goal_input_id AND o.result_revision = rs.revision
          JOIN joi_inbox_messages g ON g.input_id = m.goal_input_id
          LEFT JOIN joi_inbox_messages r ON r.input_id = ?
         WHERE m.goal_input_id = ? AND m.status IN ('ACTIVE', 'CLEARED')
           AND rs.synthesized_revision = rs.revision
           AND rs.revision = ? AND m.reviewed_revision = rs.revision
            AND m.review_recovery_epoch IS ?
            AND (m.review_recovery_epoch IS NULL OR r.input_id IS NOT NULL)
           AND ${goalRequirementsCurrentSql('m.goal_input_id', 'm.reviewed_requirements_revision')}
           AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
           AND ${SYNTHESIS_IDLE_SQL}
           AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
           AND ${REVIEW_GATE_OPEN_SQL}
           AND (g.status = 'CONSUMED' OR (g.status = 'CLARIFICATION_REQUIRED'
             AND g.clarification_reason_code = 'harness_review_unrecoverable'))
           AND (r.input_id IS NULL OR (
             r.status IN ('CONSUMED', 'ROUTED')
             AND (r.failed_at IS NOT NULL OR EXISTS (
               SELECT 1 FROM joi_turns failed_review
                WHERE failed_review.input_id = r.input_id AND failed_review.status = 'FAILED'
             ) OR (${REVIEW_FACTS_COMPLETE_SQL}
             ) OR (${REVIEW_INCOMPLETE_TURN_SQL}
             ))
             AND NOT EXISTS (SELECT 1 FROM joi_turns live_review
                              WHERE live_review.input_id = r.input_id
                                AND live_review.status IN ('PENDING', 'RUNNING', 'WAITING'))
           ) OR (g.status = 'CLARIFICATION_REQUIRED' AND r.status IN ('PENDING', 'FAILED', 'CLARIFICATION_REQUIRED', 'CONSUMED', 'ROUTED')
             AND NOT EXISTS (SELECT 1 FROM joi_turns live_review
                              WHERE live_review.input_id = r.input_id
                                AND live_review.status IN ('PENDING', 'RUNNING', 'WAITING')))
           )
           AND NOT EXISTS (SELECT 1 FROM work_items w
                            WHERE w.input_id = m.goal_input_id
                              AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
           AND ${REVIEW_RESULTS_ABSORBED_SQL}`).get(
        reviewId, goalInputId, resultRevision, candidate.digest.recoveryEpoch ?? null,
      ) as Row | undefined;
      if (current === undefined) return null;

      retireSupersededReviews(connection, goalInputId, now);
      if (candidate.action === "AUTO_CLEAR") {
        if (optionalText(current, "outcome_disposition") !== "COMPLETED") return null;
        if (!hasCurrentGoalSynthesisCoverage(connection,goalInputId)) {
          if (current.map_status === "ACTIVE") enqueueGoalResultSynthesis(connection,goalInputId,candidate.digest.workbenchId,now,undefined,true);
          return null;
        }
        const safe = connection.prepare(`
          SELECT 1
            FROM joi_harness_maps m
           WHERE m.goal_input_id = ?
             AND NOT EXISTS (SELECT 1 FROM work_items w
                              WHERE w.input_id = m.goal_input_id
                                AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
             AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p
                              WHERE p.goal_input_id = m.goal_input_id AND p.status = 'OPEN')
             AND NOT EXISTS (SELECT 1 FROM work_items w
                              WHERE w.input_id = m.goal_input_id
                                AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.work_id = w.work_id))
             AND ${REVIEW_RESULTS_ABSORBED_SQL}`).get(goalInputId);
        if (safe === undefined) return null;
        if (readGoalClosureFacts(connection, goalInputId, { inputId: reviewId }).pending || !admitGoalAcceptance(connection, goalInputId, now)) return null;
        const cleared = connection.prepare(`UPDATE joi_harness_maps
          SET status = 'CLEARED', cleared_at = COALESCE(cleared_at, ?), revision = revision + 1, updated_at = ?
          WHERE goal_input_id = ? AND status = 'ACTIVE'`).run(now, now, goalInputId);
        // Only touch rows that actually change: an already CLEARED map with clean inbox rows
        // must not bump updated_at again, or every actor tick re-sorts the home feed.
        const goalCleaned = connection.prepare(`UPDATE joi_inbox_messages
          SET status = 'CONSUMED', failed_at = NULL, failure_reason_code = NULL, failure_count = NULL,
              clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?
          WHERE input_id = ? AND (
            (status = 'CLARIFICATION_REQUIRED' AND clarification_reason_code = 'harness_review_unrecoverable')
            OR (status = 'CONSUMED' AND (failed_at IS NOT NULL OR failure_reason_code IS NOT NULL
              OR failure_count IS NOT NULL OR clarification_reason_code IS NOT NULL OR clarification_prompt IS NOT NULL)))`).run(now, goalInputId);
        const reviewCleaned = connection.prepare(`UPDATE joi_inbox_messages
          SET status = 'CONSUMED', failed_at = NULL, failure_reason_code = NULL, failure_count = NULL,
              clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?
          WHERE input_id = ? AND (
            status IN ('PENDING', 'FAILED', 'CLARIFICATION_REQUIRED', 'ROUTED')
            OR (status = 'CONSUMED' AND (failed_at IS NOT NULL OR failure_reason_code IS NOT NULL
              OR failure_count IS NOT NULL OR clarification_reason_code IS NOT NULL OR clarification_prompt IS NOT NULL)))
            AND NOT EXISTS (SELECT 1 FROM joi_turns t
                            WHERE t.input_id = joi_inbox_messages.input_id
                              AND t.status IN ('PENDING', 'RUNNING', 'WAITING'))`).run(now, reviewId);
        if (Number(cleared.changes) + Number(goalCleaned.changes) + Number(reviewCleaned.changes) === 0) return null;
        return { action: "AUTO_CLEARED" as const };
      }

      if (candidate.action === "REQUEUE") {
        const safe = connection.prepare(`
          SELECT 1
            FROM joi_inbox_messages r
           WHERE r.input_id = ? AND r.status IN ('CONSUMED', 'ROUTED')
             AND EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id = r.input_id)
             AND NOT EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id = r.input_id AND t.status IN ('PENDING', 'RUNNING', 'WAITING'))
             AND NOT EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id = r.input_id AND t.side_effect_started = 1
               AND COALESCE(t.review_replay_safe, 0) <> 1)
             AND ${REVIEW_RETRY_COUNT_SQL} <= ${String(REVIEW_REQUEUE_LIMIT)}
             AND NOT EXISTS (SELECT 1 FROM work_items w
                              WHERE w.input_id = ? AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
             AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p
                              WHERE p.goal_input_id = ? AND p.status = 'OPEN')
             AND NOT EXISTS (SELECT 1 FROM work_items w
                              WHERE w.input_id = ?
                                AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.work_id = w.work_id))`).get(
          reviewId, goalInputId, goalInputId, goalInputId,
        );
        if (safe === undefined) return null;
        // Refresh the body on replay: the retried review must see the current result
        // ids and digests, not the stale prompt the wasted turn choked on.
        const updated = connection.prepare(`UPDATE joi_inbox_messages
          SET status = 'PENDING', body = ?, failed_at = NULL, failure_reason_code = NULL, failure_count = NULL,
              canceled_at = NULL, clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?
          WHERE input_id = ? AND status IN ('CONSUMED', 'ROUTED')`).run(composeReviewBody(candidate.digest), now, reviewId);
        return updated.changes === 1 ? { action: "REQUEUED" as const, inputId: reviewId } : null;
      }

      return quarantineHistoricalReview(connection, goalInputId, now) ? { action: "QUARANTINED" as const } : null;
    });
  }

  async recordCompletionFeedback(input: { workbenchId: string; entry: string; goalInputId: string; now: string }): Promise<boolean> {
    return this.database.transaction((connection) => {
      const gate = connection.prepare(`
        UPDATE joi_harness_maps AS m
           SET feedback_recorded_at = ?, updated_at = ?
         WHERE goal_input_id = ? AND status = 'CLEARED' AND feedback_recorded_at IS NULL
           AND ${FEEDBACK_READY_SQL}`)
        .run(input.now, input.now, input.goalInputId);
      if (gate.changes === 0) return false;
      const row = connection.prepare(`
        SELECT task_summary FROM workbenches WHERE workbench_id = ? AND status = 'ACTIVE'`)
        .get(input.workbenchId) as Row | undefined;
      if (row === undefined) return true;
      const current = typeof row.task_summary === "string" ? row.task_summary : "";
      const next = `${current}${current === "" ? "" : "\n"}${input.entry}`.slice(-TASK_SUMMARY_KEEP_CHARS);
      connection.prepare(`
        UPDATE workbenches SET task_summary = ?, updated_at = ? WHERE workbench_id = ? AND status = 'ACTIVE'`)
        .run(next, input.now, input.workbenchId);
      enqueueHistoricalMemory(connection,{ workbenchId: input.workbenchId,kind: "goal",subjectId: input.goalInputId,now: input.now });
      return true;
    });
  }

  async clearTrivialMap(input: { goalInputId: string; now: string }): Promise<boolean> {
    return this.database.transaction((connection) => connection.prepare(`
      UPDATE joi_harness_maps
         SET status = 'CLEARED', cleared_at = ?, feedback_recorded_at = ?,
             revision = revision + 1, updated_at = ?
       WHERE goal_input_id = ? AND status = 'ACTIVE' AND destination IS NULL
         AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.goal_input_id = joi_harness_maps.goal_input_id)
         AND NOT EXISTS (SELECT 1 FROM joi_harness_decisions d WHERE d.goal_input_id = joi_harness_maps.goal_input_id)
         AND NOT EXISTS (SELECT 1 FROM joi_harness_fog f WHERE f.goal_input_id = joi_harness_maps.goal_input_id)
         AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = joi_harness_maps.goal_input_id)
         AND NOT EXISTS (SELECT 1 FROM joi_goal_result_sets rs
                          WHERE rs.original_input_id = joi_harness_maps.goal_input_id AND rs.revision > 0)
         AND EXISTS (SELECT 1 FROM joi_inbox_messages g
                      WHERE g.input_id = joi_harness_maps.goal_input_id
                        AND (g.canceled_at IS NOT NULL OR (g.status = 'CONSUMED' AND ${TRIVIAL_GOAL_IDLE_SQL})))`)
      .run(input.now, input.now, input.now, input.goalInputId).changes > 0);
  }

  async nameDestination(input: { destination: string; goalInputId: string; turnId: string }): Promise<{ destination: string; revision: number }> {
    const destination = requireText(input.destination, DESTINATION_LIMIT, "harness_destination_invalid");
    return this.database.transaction((connection) => {
      const now = new Date().toISOString();
      this.#requireActiveMap(connection, input.goalInputId, now);
      connection.prepare(`
        UPDATE joi_harness_maps SET destination = ?, revision = revision + 1, updated_at = ?
         WHERE goal_input_id = ?`).run(destination, now, input.goalInputId);
      const row = connection.prepare(`
        SELECT revision FROM joi_harness_maps WHERE goal_input_id = ?`).get(input.goalInputId) as Row;
      return { destination, revision: numberValue(row, "revision") };
    });
  }

  async chartPath(input: {
    close?: { pathId: string; status: "CLOSED" | "OUT_OF_SCOPE" };
    goalInputId: string;
    open?: { layer: number; title: string; workId?: string };
    turnId: string;
  }): Promise<{ pathId: string; status: HarnessPathStatus }> {
    const hasOpen = input.open !== undefined;
    const hasClose = input.close !== undefined;
    if (hasOpen === hasClose) throw new DomainError("harness_path_invalid", "Chart exactly one path action.");
    return this.database.transaction((connection) => {
      const now = new Date().toISOString();
      this.#requireActiveMap(connection, input.goalInputId, now);
      if (input.close !== undefined) {
        const result = connection.prepare(`
          UPDATE joi_harness_paths SET status = ?, updated_at = ?
           WHERE path_id = ? AND goal_input_id = ? AND status = 'OPEN'`)
          .run(input.close.status, now, input.close.pathId, input.goalInputId);
        if (result.changes === 0) throw new DomainError("harness_path_invalid", "Path is not open.");
        this.#bumpRevision(connection, input.goalInputId, now);
        return { pathId: input.close.pathId, status: input.close.status };
      }
      const open = input.open;
      if (open === undefined) throw new DomainError("harness_path_invalid", "Path action is missing.");
      if (!Number.isSafeInteger(open.layer) || open.layer < LAYER_MIN) {
        throw new DomainError("harness_path_invalid", "Path layer is out of bounds.");
      }
      const title = requireText(open.title, PATH_TITLE_LIMIT, "harness_path_invalid");
      const workId = this.#validatedWorkId(connection, input.goalInputId, open.workId);
      const work = workId === null ? undefined : connection.prepare("SELECT status FROM work_items WHERE work_id=?").get(workId);
      const status: HarnessPathStatus = work !== undefined && ["COMPLETED", "FAILED", "CANCELED"].includes(String(work.status)) ? "CLOSED" : "OPEN";
      if (workId !== null) {
        const existing = connection.prepare(`SELECT path_id,title,layer,status,resolved_decision_id FROM joi_harness_paths
          WHERE goal_input_id=? AND work_id=? AND status<>'OUT_OF_SCOPE'
          ORDER BY layer DESC,created_at DESC,path_id DESC LIMIT 1`).get(input.goalInputId, workId);
        if (existing !== undefined) {
          const nextStatus = existing.resolved_decision_id === null ? status : existing.status as HarnessPathStatus;
          if (existing.title !== title || existing.layer !== open.layer || existing.status !== nextStatus) {
            connection.prepare("UPDATE joi_harness_paths SET title=?,layer=?,status=?,updated_at=? WHERE path_id=?")
              .run(title, open.layer, nextStatus, now, String(existing.path_id));
            this.#bumpRevision(connection, input.goalInputId, now);
          }
          return { pathId: String(existing.path_id), status: nextStatus };
        }
      }
      const pathId = randomUUID();
      connection.prepare(`
        INSERT INTO joi_harness_paths
          (path_id, goal_input_id, layer, title, status, work_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        pathId, input.goalInputId, open.layer, title, status, workId, now, now,
      );
      this.#bumpRevision(connection, input.goalInputId, now);
      return { pathId, status };
    });
  }

  async recordDecision(input: {
    closePathId?: string;
    detail?: string;
    goalInputId: string;
    kind: HarnessDecisionKind;
    summary: string;
    turnId: string;
  }): Promise<{ decisionId: string }> {
    if (!(DECISION_KINDS as readonly string[]).includes(input.kind)) {
      throw new DomainError("harness_decision_invalid", "Decision kind is unknown.");
    }
    const summary = requireText(input.summary, DECISION_SUMMARY_LIMIT, "harness_decision_invalid");
    const detail = input.detail === undefined ? "" : input.detail.trim();
    if (detail.length > DECISION_DETAIL_LIMIT) throw new DomainError("harness_decision_invalid", "Decision detail is too long.");
    return this.database.transaction((connection) => {
      const now = new Date().toISOString();
      this.#requireActiveMap(connection, input.goalInputId, now);
      const decisionId = randomUUID();
      connection.prepare(`
        INSERT INTO joi_harness_decisions
          (decision_id, goal_input_id, kind, summary, detail, turn_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        decisionId, input.goalInputId, input.kind, summary, detail, input.turnId, now,
      );
      if (input.closePathId !== undefined) {
        connection.prepare(`
          UPDATE joi_harness_paths SET status = 'CLOSED', resolved_decision_id = ?, updated_at = ?
           WHERE path_id = ? AND goal_input_id = ? AND status = 'OPEN'`)
          .run(decisionId, now, input.closePathId, input.goalInputId);
      }
      this.#bumpRevision(connection, input.goalInputId, now);
      return { decisionId };
    });
  }

  async noteFog(input: { goalInputId: string; note: string; requirementIds?: string[]; turnId: string }): Promise<{ fogId: string }> {
    const note = requireText(input.note, FOG_NOTE_LIMIT, "harness_fog_invalid");
    return this.database.transaction((connection) => {
      const now = new Date().toISOString();
      this.#requireActiveMap(connection, input.goalInputId, now);
      const ids = [...new Set(input.requirementIds ?? [])].sort();
      const contract = ids.length ? loadGoalRequirements(connection, input.goalInputId) : null;
      if (ids.length && (contract?.status !== "READY" || !ids.every(id => contract.requirements.some(item => item.id === id))
        || connection.prepare(`SELECT 1 FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id=t.input_id
          WHERE t.turn_id=? AND COALESCE(i.goal_input_id,i.input_id)=? AND t.requirements_revision=?`)
          .get(input.turnId, input.goalInputId, contract.revision) === undefined)) {
        throw new DomainError("harness_fog_invalid", "Bind fog to current requirements in the owning turn.");
      }
      const scope = JSON.stringify(ids);
      const prior = connection.prepare(`SELECT fog_id FROM joi_current_fog WHERE goal_input_id=? AND status='ACTIVE'
        AND note=? AND requirement_ids_json=? AND scope_revision IS ? LIMIT 1`).get(input.goalInputId, note, scope, contract?.revision ?? null);
      if (typeof prior?.fog_id === "string") return { fogId: prior.fog_id };
      const fogId = randomUUID();
      connection.prepare(`
        INSERT INTO joi_harness_fog
          (fog_id, goal_input_id, note, status, created_at, updated_at, scope_revision, requirement_ids_json)
        VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?, ?)`).run(fogId, input.goalInputId, note, now, now, contract?.revision ?? null, scope);
      this.#bumpRevision(connection, input.goalInputId, now);
      return { fogId };
    });
  }

  async graduateFog(input: {
    fogId: string;
    goalInputId: string;
    layer?: number;
    title: string;
    turnId: string;
    workId?: string;
  }): Promise<{ fogId: string; pathId: string }> {
    const title = requireText(input.title, PATH_TITLE_LIMIT, "harness_fog_invalid");
    return this.database.transaction((connection) => {
      const now = new Date().toISOString();
      this.#requireActiveMap(connection, input.goalInputId, now);
      const layer = input.layer ?? this.#layerForNewPath(connection, input.goalInputId);
      if (!Number.isSafeInteger(layer) || layer < LAYER_MIN) {
        throw new DomainError("harness_fog_invalid", "Graduated path layer is out of bounds.");
      }
      const workId = this.#validatedWorkId(connection, input.goalInputId, input.workId);
      const existing = connection.prepare(`
        SELECT 1 FROM joi_current_fog WHERE fog_id = ? AND goal_input_id = ? AND status = 'ACTIVE'`)
        .get(input.fogId, input.goalInputId);
      if (existing === undefined) throw new DomainError("harness_fog_invalid", "Fog note is not active.");
      const pathId = randomUUID();
      connection.prepare(`
        INSERT INTO joi_harness_paths
          (path_id, goal_input_id, layer, title, status, work_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'OPEN', ?, ?, ?)`).run(
        pathId, input.goalInputId, layer, title, workId, now, now,
      );
      connection.prepare(`
        UPDATE joi_harness_fog SET status = 'GRADUATED', graduated_path_id = ?, updated_at = ?
         WHERE fog_id = ? AND goal_input_id = ? AND status = 'ACTIVE'`)
        .run(pathId, now, input.fogId, input.goalInputId);
      this.#bumpRevision(connection, input.goalInputId, now);
      return { fogId: input.fogId, pathId };
    });
  }

  async clearMap(input: { goalInputId: string; turnId: string }): Promise<boolean> {
    return this.database.transaction((connection) => {
      const eligible = connection.prepare(`
        SELECT 1 FROM joi_harness_maps AS m
         WHERE m.goal_input_id = ? AND m.status = 'ACTIVE'
           AND ${REVIEW_GATE_OPEN_SQL}
           AND EXISTS (
             SELECT 1 FROM joi_turns t
             JOIN joi_inbox_messages r ON r.input_id = t.input_id
             JOIN joi_goal_result_sets current_rs ON current_rs.original_input_id = m.goal_input_id
              WHERE t.turn_id = ? AND t.status IN ('RUNNING', 'WAITING')
                AND r.goal_input_id = m.goal_input_id
                AND r.input_id = ${harnessReviewInputIdSql("m.goal_input_id", "current_rs.revision")}
                AND current_rs.revision = m.reviewed_revision
           )
           AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = m.goal_input_id
                            AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
           AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.goal_input_id = m.goal_input_id
                            AND p.status = 'OPEN')
           AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = m.goal_input_id
                            AND NOT EXISTS (SELECT 1 FROM joi_harness_paths p WHERE p.work_id = w.work_id))
           AND EXISTS (
             SELECT 1 FROM joi_goal_result_sets rs
             JOIN joi_current_goal_outcomes o ON o.input_id = rs.original_input_id
                                      AND o.result_revision = rs.revision
             JOIN joi_inbox_messages g ON g.input_id = m.goal_input_id
              WHERE rs.original_input_id = m.goal_input_id
                AND rs.revision > 0
                AND rs.synthesized_revision = rs.revision
                AND m.reviewed_revision = rs.revision
           AND ${goalRequirementsCurrentSql('m.goal_input_id', 'm.reviewed_requirements_revision')}
                AND o.disposition = 'COMPLETED'
                AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)
                AND ${SYNTHESIS_IDLE_SQL}
           )`)
        .get(input.goalInputId, input.turnId);
      if (eligible === undefined || !hasCurrentGoalSynthesisCoverage(connection,input.goalInputId)) return false;
      const now = new Date().toISOString();
      if (readGoalClosureFacts(connection, input.goalInputId, { turnId: input.turnId }).pending || !admitGoalAcceptance(connection, input.goalInputId, now)) return false;
      return connection.prepare(`UPDATE joi_harness_maps SET status='CLEARED',cleared_at=?,revision=revision+1,updated_at=?
        WHERE goal_input_id=? AND status='ACTIVE'`).run(now,now,input.goalInputId).changes === 1;
    });
  }

  async readCompletionObligations(goalId: string) {
    return this.database.transaction(db => {
      const facts = goalAcceptanceObligations(db, goalId);
      const approvalQuestionActive = facts.approvalQuestionId !== undefined && db.prepare("SELECT 1 FROM user_questions WHERE question_id=? AND scope_kind='GOAL' AND scope_id=? AND status='ACTIVE'").get(facts.approvalQuestionId, goalId) !== undefined;
      return { evidenceComplete: facts.evidenceComplete, independentPending: facts.independentPending, approvalPending: facts.approvalPending, approvalQuestionActive };
    });
  }

  #requireActiveMap(connection: DatabaseSync, goalInputId: string, now: string): void {
    connection.prepare(`
      INSERT OR IGNORE INTO joi_harness_maps
        (goal_input_id, workbench_id, status, created_at, updated_at)
      SELECT ?, i.workbench_id, 'ACTIVE', ?, ?
        FROM joi_inbox_messages i
       WHERE i.input_id = ? AND i.workbench_id IS NOT NULL`)
      .run(goalInputId, now, now, goalInputId);
    const row = connection.prepare(`
      SELECT status FROM joi_harness_maps WHERE goal_input_id = ?`).get(goalInputId) as Row | undefined;
    if (row?.status !== "ACTIVE") {
      throw new DomainError("harness_map_unavailable", "Goal map is missing or not active.");
    }
  }

  #bumpRevision(connection: DatabaseSync, goalInputId: string, now: string): void {
    connection.prepare(`
      UPDATE joi_harness_maps SET revision = revision + 1, updated_at = ? WHERE goal_input_id = ?`)
      .run(now, goalInputId);
  }

  #layerForNewPath(connection: DatabaseSync, goalInputId: string): number {
    const row = connection.prepare(`
      WITH latest AS (SELECT COALESCE(MAX(layer), 0) AS layer FROM joi_harness_paths WHERE goal_input_id = ?)
      SELECT latest.layer, EXISTS (
        SELECT 1 FROM joi_harness_paths p WHERE p.goal_input_id = ? AND p.layer = latest.layer AND p.status = 'OPEN'
          AND ${visibleHarnessPathSql("p")}
      ) AS has_open_path FROM latest`).get(goalInputId, goalInputId) as Row;
    return numberValue(row, "layer") + (row.has_open_path === 1 ? 0 : 1);
  }

  #validatedWorkId(connection: DatabaseSync, goalInputId: string, workId: string | undefined): string | null {
    if (workId === undefined) return null;
    const row = connection.prepare(`
      SELECT 1 FROM work_items WHERE work_id = ? AND input_id = ?`).get(workId, goalInputId);
    if (row === undefined) throw new DomainError("harness_path_invalid", "Work does not belong to this goal.");
    return workId;
  }
}
