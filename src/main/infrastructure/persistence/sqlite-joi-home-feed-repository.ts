import { AUTO_CONTINUATION_GATE_SQL, continuationDeadline } from "./sqlite-goal-continuation-decision.js";
import { lastTurnStall } from "./sqlite-joi-goal-context.js";
/* SQLite is synchronous by design; this adapter keeps the async port shape. */
/* eslint-disable @typescript-eslint/require-await */
import type { DatabaseSync } from "node:sqlite";
import { parseWorkbenchProposal } from "../../../shared/workbench-choice.js";

import type { JoiGoalCardBaseDto, JoiGoalCardDto, JoiGoalHarnessDto, JoiGoalStatusDto, JoiHomeFeedDto, JoiThinkingItemDto } from "../../../shared/joi.js";
import type { JoiHomeFeedRepository } from "../../application/ports/joi-home-feed.js";
import type { HarnessGoalProjection } from "../../application/ports/joi-harness.js";
import { normalizeJoiFailureReasonCode, suggestedActionForJoiInputFailure } from "../../application/joi/joi-input-failure.js";
import { maskSecretText, stripPathRedactions } from "../../application/partners/agent-conversation-presentation.js";
import type { GoalArtifactPage, GoalArtifactPageDto } from "../../../shared/goal-artifacts.js";
import { GoalArtifactPreviewCache, queryGoalArtifacts } from "./sqlite-goal-artifacts.js";
import { queryHarnessGoalProjections } from "./sqlite-joi-harness-repository.js";
import type { JoiGoalDetailDto, JoiGoalDetailPage, JoiGoalTurnPage, JoiGoalTurnPageDto } from "../../../shared/joi.js";
import { goalDetailPage } from "../../application/joi/goal-detail-page.js";
import { goalExecutionHistory, goalRequirementHistory } from "./sqlite-goal-requirement-history.js";
import { queryJoiGoalDetail } from "./sqlite-joi-goal-detail.js";
import { queryJoiGoalTurns } from "./sqlite-joi-goal-progress.js";
import type { GoalResultDto, GoalResultPage, GoalResultPageDto } from "../../../shared/goal-results.js";
import { queryGoalResult, queryGoalResults } from "./sqlite-goal-result-history.js";
import { canRedriveSynthesis, joiTurnRetryDelay } from "../../domain/work/joi-turn-recovery.js";
import type { UserQuestionRecord } from "../../application/ports/user-questions.js";
import { questionDto } from "../../application/joi/user-question-service.js";
import { coverageSynthesisSql } from "./sqlite-goal-result-synthesis.js";
import { unresolvedWorkFailureSql, workRecoveryHighWaterSql } from "./sqlite-work-recovery-state.js";
import { goalLifecycleDto, queryActiveGoalLifecycle } from "./sqlite-goal-lifecycle.js";
import { interjectionProjection } from "./sqlite-goal-interjections.js";
import { visibleMailGoal } from "./sqlite-mailbox-read.js";
import { JOI_RUNNABLE_INPUT_SQL, joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import { GOAL_UNSETTLED_TURN_SQL } from "./sqlite-goal-execution-guard.js";

interface TransactionalDatabase { transaction<T>(operation: (database: DatabaseSync) => T): T }
type Row = Record<string, unknown>;

function projectedGoalQuestions(connection: DatabaseSync, goalId: string) {
  return connection.prepare(`SELECT payload_json, delivery FROM user_questions
    WHERE scope_kind='GOAL' AND scope_id=? AND status IN ('ACTIVE','QUEUED') ORDER BY sequence`)
    .all(goalId).map(row => questionDto({ ...JSON.parse(String(row.payload_json)) as UserQuestionRecord,
      delivery: row.delivery as UserQuestionRecord["delivery"] }));
}

function text(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error("joi_home_feed_record_invalid");
  return value;
}

function number(row: Row, key: string): number {
  const value = row[key];
  if (typeof value !== "number") throw new Error("joi_home_feed_record_invalid");
  return value;
}

function toHarnessDto(projection: {
  currentLayer: number;
  decisionCount: number;
  destination: string | null;
  fogCount: number;
  mapStatus: JoiGoalHarnessDto["mapStatus"];
  openPathCount: number;
  reviewedRevision: number;
  revision: number;
  topFogNote: string | null;
  topPaths: JoiGoalHarnessDto["topPaths"];
}): JoiGoalHarnessDto {
  return {
    currentLayer: projection.currentLayer,
    decisionCount: projection.decisionCount,
    ...(projection.destination === null ? {} : { destination: projection.destination }),
    fogCount: projection.fogCount,
    mapStatus: projection.mapStatus,
    openPathCount: projection.openPathCount,
    reviewedRevision: projection.reviewedRevision,
    revision: projection.revision,
    ...(projection.topFogNote === null ? {} : { topFogNote: projection.topFogNote }),
    topPaths: projection.topPaths,
  };
}

/** Turn statuses that mean the orchestrator still owns the goal right now. */
const LIVE_TURN_STATUSES: ReadonlySet<string> = new Set(["PENDING", "RUNNING", "WAITING"]);

/**
 * Evidence that the goal attained something.
 *
 * A consumed inbox row is not evidence — it only records that a Turn took the input, which is
 * equally true of a Turn that ended without dispatching anything. Completed/failed Work, a result,
 * and a current committed turn completion are evidence. A direct answer legitimately has no
 * Work behind it, and that path always writes the completion row this reads.
 */
function producedGoalEvidence(row: Row): boolean {
  return number(row, "completed_count") + number(row, "failed_count") > 0
    || number(row, "result_revision") > 0
    || number(row, "turn_completion_current") === 1;
}

/** Canceled history is not a result waiting for synthesis. This projection never requeues work. */
function historicalStoppedGoal(row: Row): boolean {
  return text(row, "inbox_status") === "CONSUMED" && row.latest_turn_status === "FAILED"
    && number(row, "work_total") > 0 && number(row, "work_active") === 0
    && !producedGoalEvidence(row) && number(row, "outcome_current") === 0
    && number(row, "live_turn_count") === 0 && number(row, "pending_child_count") === 0
    && number(row, "active_runs") === 0;
}

/** Pending requirements need an owner; historical results cannot advance a failed, inactive Turn. */
function stoppedRequirements(row: Row): boolean {
  return number(row, "requirements_pending") === 1 && row.latest_turn_status === "FAILED"
    && text(row, "inbox_status") === "CONSUMED" && number(row, "outcome_current") === 0
    && number(row, "turn_completion_current") === 0 && number(row, "work_active") === 0
    && number(row, "active_runs") === 0 && number(row, "live_turn_count") === 0
    && number(row, "pending_child_count") === 0;
}

/** Only the current, inactive synthesis may surface its durable failure on the goal. */
function stoppedSynthesis(row: Row, activeMap = false): boolean {
  return row.synthesis_status === "CONSUMED" && (typeof row.synthesis_failed_at === "string"
    || !canRedriveSynthesis({ failureCount: number(row, "synthesis_turn_failure_count"),
      reasonCode: typeof row.synthesis_turn_failure_reason_code === "string" ? row.synthesis_turn_failure_reason_code : "",
      unsafeEffects: number(row, "synthesis_unsafe_effects") === 1 }))
    && row.synthesis_result_revision === row.result_revision
    && number(row, "synthesis_requirements_current") === 1
    && text(row, "inbox_status") === "CONSUMED"
    && (number(row, "outcome_current") === 0 || (activeMap && row.synthesis_coverage === 1 && row.outcome_disposition === "COMPLETED"
      && number(row, "requirements_pending") === 0))
    && number(row, "work_active") === 0 && number(row, "active_runs") === 0
    && number(row, "live_turn_count") === 0 && number(row, "pending_child_count") === 0;
}

function synthesisRecovery(row: Row, now: Date): NonNullable<JoiGoalCardBaseDto["recovery"]> {
  const attempts = number(row, "synthesis_turn_failure_count");
  const retryAt = typeof row.synthesis_retry_at === "string" ? row.synthesis_retry_at
    : typeof row.synthesis_turn_failed_at === "string"
      ? new Date(Date.parse(row.synthesis_turn_failed_at) + joiTurnRetryDelay(attempts)).toISOString() : undefined;
  return retryAt !== undefined && Date.parse(retryAt) > now.getTime()
    ? { phase: "WAITING_RETRY", attempts, retryAt } : { phase: "QUEUED", attempts };
}

function goalStatus(row: Row, harness: HarnessGoalProjection | undefined): JoiGoalStatusDto {
  if (row.failed_at !== null && row.failed_at !== undefined) return "FAILED";
  if (row.canceled_at !== null && row.canceled_at !== undefined) return "CANCELED";
  if (row.gate_status === "WAITING_INPUT") return "NEEDS_ATTENTION";
  if (row.gate_status === "REVIEWING") return "REVIEWING";
  const blockedOutcome = number(row, "outcome_current") === 1 && row.outcome_disposition === "BLOCKED";
  const recoveryAvailable = number(row, "recovery_pending_count") > 0 || number(row, "recoverable_failed_count") > 0;
  const internalRecoveryClarification = row.clarification_reason_code === "work_dispatch_failed";
  if (blockedOutcome && recoveryAvailable
    && (row.clarification_reason_code === null || row.clarification_reason_code === undefined || internalRecoveryClarification)) {
    return "EXTENDING";
  }
  if (row.clarification_reason_code !== null && row.clarification_reason_code !== undefined) return "NEEDS_ATTENTION";
  // A transient invariant-repair window is active backend work, not a user request.
  // The Workbench actor will either restore an OPEN action or advance the Work.
  if (number(row, "waiting_count") > 0) return "RUNNING";
  // A retry is persisted before its new Turn exists. Keep the card in the arranging
  // state even when the goal still owns planned work from an earlier attempt.
  if (text(row, "inbox_status") === "PENDING") return "ARRANGING";
  if (typeof row.live_turn_input_id === "string" && number(row, "outcome_current") === 0 && number(row, "work_active") === 0
    && (row.live_turn_input_id.startsWith("joi_") || number(row,"work_total")===0 || number(row,"outcome_stale")===1)) {
    if (row.live_turn_input_id.startsWith("joi_result_input:goal:")) return "FINALIZING";
    if (row.live_turn_input_id.startsWith("joi_harness_review:goal:")) return "REVIEWING";
    if (row.live_turn_input_id.startsWith("joi_recovery:goal:")) return "EXTENDING";
    return "ARRANGING";
  }
  const activeMap = harness?.mapStatus === "ACTIVE";
  // Work still on the floor is the review's answer to a BLOCKED outcome: the replacement it
  // arranged is already running, so the goal is in supplementary execution, not settled. Reporting
  // FAILED here would call a goal joi is still executing a finished failure and hold the badge
  // until that Work ends, while the progress line next to it reads "进行中". Only a BLOCKED
  // outcome with nothing left running is the settled failure this arm exists to report.
  if (activeMap && harness.reviewedRevision > 0 && number(row, "work_active") > 0) return "EXTENDING";
  if (blockedOutcome) return "FAILED";
  if (number(row, "running_count") > 0) return "RUNNING";
  if (number(row, "arranged_count") > 0 || number(row, "write_queued_count") > 0) return "ARRANGED";
  if (stoppedSynthesis(row, activeMap)) return "FAILED";
  if (stoppedRequirements(row)) return "FAILED";
  if (activeMap && row.synthesis_coverage === 1 && row.synthesis_status === "PENDING"
    && row.synthesis_result_revision === row.result_revision && number(row, "synthesis_requirements_current") === 1
    && number(row, "requirements_pending") === 0 && number(row, "work_active") === 0 && number(row, "live_turn_count") === 0) return "FINALIZING";
  if (number(row, "work_active") === 0 && number(row, "outcome_current") === 0
    && (number(row, "completed_count") + number(row, "failed_count") > 0 || number(row, "result_revision") > 0)) return "FINALIZING";
  // The goal's latest Turn failed and left nothing running, no Work and no outcome: it
  // stopped without producing anything. Without this the card falls through to the
  // "consumed inbox means COMPLETED" fallback and reports attainment for a Turn that
  // never dispatched (an earlier Turn had already consumed the row).
  if (historicalStoppedGoal(row)) return "FAILED";
  if (row.latest_turn_status === "FAILED" && number(row, "work_total") === 0 && !producedGoalEvidence(row)
    && number(row, "outcome_current") === 0 && number(row, "live_turn_count") === 0
    && number(row, "pending_child_count") === 0 && number(row, "active_runs") === 0) return "FAILED";
  // A synthesized result is one completed Wayfinder layer. It becomes the goal's
  // terminal outcome only after the active map is explicitly cleared by review.
  if (number(row, "outcome_current") === 1 && (activeMap || row.pending_review === 1)) return "REVIEWING";
  // An up-to-date synthesized outcome means the goal lifecycle is done even when the
  // orchestration turn is still open (long wait turn) or leaked (orphan not yet recovered).
  if (number(row, "outcome_current") === 1) {
    if (row.outcome_disposition === "BLOCKED") return "FAILED";
    if (row.outcome_disposition === "ACCEPTED_WITH_GAPS") return "COMPLETED_WITH_GAPS";
    // A CONTINUE outcome is one evidence layer, never a terminal attainment, and the live-map arm
    // above has already claimed it for review. Reaching this branch means no map is ACTIVE, so
    // nothing will ever arrange that layer: the close-out outran its own evidence. Report the
    // closed lifecycle the goal actually reached instead of a badge that can never resolve.
    if (row.outcome_disposition === "CONTINUE") return "COMPLETED";
    return "COMPLETED";
  }
  // A retry may reuse the same goal and evidence revision. Its older completion remains an
  // audit fact, but cannot settle the newly opened request if the new Turn made no progress.
  if (number(row, "outcome_stale") === 1 && text(row, "inbox_status") === "CONSUMED") return "FAILED";
  // A Turn still on the wire is active backend work, so the goal cannot be terminal yet. This sits
  // below every evidence arm on purpose: a goal that already attained something kept its own
  // branch, and a synthesized outcome stays COMPLETED even while a long wait Turn is still open.
  // Nothing above this point speaks for a goal carrying no Work at all, and that is the shape a
  // gate-paused goal resumes into — before its first dispatch it owns no Work to make it active.
  const latestTurn = row.latest_turn_status;
  if (number(row, "active_runs") > 0) return "RUNNING";
  if (number(row, "live_turn_count") > 0 || number(row, "pending_child_count") > 0
    || (typeof latestTurn === "string" && LIVE_TURN_STATUSES.has(latestTurn))) return "ARRANGING";
  if (text(row, "inbox_status") === "CONSUMED") {
    if (producedGoalEvidence(row)) return "COMPLETED";
    // Consumed, but empty: the Turn ended without producing Work, a result, or a committed
    // completion. Report the closed lifecycle the goal actually reached, the same way a failed
    // Turn that left nothing behind is reported above, instead of claiming an attainment.
    return "FAILED";
  }
  return "ARRANGING";
}

function thinkingStage(goal: JoiGoalCardDto | undefined, phase: JoiThinkingItemDto["phase"], inputId: string): JoiThinkingItemDto["stage"] {
  if (inputId.startsWith("joi_harness_review:goal:")) return goal?.status === "EXTENDING" ? "EXTENDING" : "REVIEWING";
  if (phase === "queued") return "ROUTING";
  if (goal === undefined) return "PLANNING";
  if (goal.status === "ARRANGED") return "DISPATCHING";
  if (goal.status === "RUNNING") return "RUNNING";
  if (goal.status === "REVIEWING") return "REVIEWING";
  if (goal.status === "EXTENDING") return "EXTENDING";
  if (goal.status === "NEEDS_ATTENTION") return "WAITING";
  if (goal.status === "FINALIZING") return "FINALIZING";
  return "PLANNING";
}

function thinkingPhasePriority(phase: JoiThinkingItemDto["phase"]): number {
  if (phase === "progressing") return 2;
  if (phase === "queued") return 1;
  return 0;
}

/** One goal owns one visible progress row, even when recovery leaves multiple Turns active. */
function collapseThinkingByGoal(items: JoiThinkingItemDto[]): JoiThinkingItemDto[] {
  const byGoal = new Map<string, JoiThinkingItemDto>();
  for (const item of items) {
    const current = byGoal.get(item.goalId);
    if (current === undefined) {
      byGoal.set(item.goalId, item);
      continue;
    }
    const priority = thinkingPhasePriority(item.phase);
    const currentPriority = thinkingPhasePriority(current.phase);
    if (priority > currentPriority || (priority === currentPriority && priority > 0 && item.startedAt < current.startedAt)) {
      byGoal.set(item.goalId, item);
    }
  }
  return [...byGoal.values()];
}

/**
 * Failed Works a recovery chain has already superseded, per goal.
 *
 * The chain is followed to its end rather than one step, because a replacement may itself fail and
 * be replaced again; only a chain that finishes on a completed Work means the failure was actually
 * answered. A bare failure count cannot say that, and the card would otherwise report a failure that
 * is still open and one that was fixed as the same thing.
 */
function resolvedFailureCounts(connection: DatabaseSync): Map<string, number> {
  const rows = connection.prepare(`
    WITH RECURSIVE chain(origin, node, depth) AS (
      SELECT r.source_work_id, r.replacement_work_id, 1 FROM work_recovery_attempts r
       WHERE r.replacement_work_id IS NOT NULL
      UNION ALL
      SELECT c.origin, r.replacement_work_id, c.depth + 1 FROM chain c
        JOIN work_recovery_attempts r ON r.source_work_id = c.node AND r.replacement_work_id IS NOT NULL
       WHERE c.depth < 8
    )
    SELECT w.input_id AS goal_input_id, COUNT(DISTINCT w.work_id) AS resolved
      FROM work_items w
      JOIN chain c ON c.origin = w.work_id
      JOIN work_items replacement ON replacement.work_id = c.node AND replacement.status = 'COMPLETED'
     WHERE w.status = 'FAILED'
     GROUP BY w.input_id`).all() as Row[];
  return new Map(rows.map((row) => [text(row, "goal_input_id"), number(row, "resolved")]));
}

export class SqliteJoiHomeFeedRepository implements JoiHomeFeedRepository {
  readonly #artifactPreviews = new GoalArtifactPreviewCache();
  constructor(private readonly database: TransactionalDatabase) {}

  #visibleGoal<T>(goalId: string, project: (db: DatabaseSync) => T): T | null {
    return this.database.transaction(db => {
      if (db.prepare("SELECT 1 FROM desktop_mail_jobs WHERE goal_id=? AND hidden=1").get(goalId)) return null;
      return project(db);
    });
  }

  async loadGoalDetail(goalId: string, page: JoiGoalDetailPage): Promise<JoiGoalDetailDto | null> {
    const normalized = goalDetailPage(page);
    return this.#visibleGoal(goalId,connection => queryJoiGoalDetail(connection, goalId, normalized));
  }

  async listGoalTurns(goalId: string, page: JoiGoalTurnPage = {}): Promise<JoiGoalTurnPageDto | null> {
    return this.#visibleGoal(goalId,connection => queryJoiGoalTurns(connection,goalId,page));
  }

  async listGoalResults(goalId: string, page: GoalResultPage = {}): Promise<GoalResultPageDto | null> {
    return this.#visibleGoal(goalId,connection => queryGoalResults(connection, goalId, page));
  }

  async getGoalResult(goalId: string, resultId: string): Promise<GoalResultDto | null> {
    return this.#visibleGoal(goalId,connection => queryGoalResult(connection, goalId, resultId));
  }

  async listGoalArtifacts(goalId: string, page: GoalArtifactPage = {}): Promise<GoalArtifactPageDto | null> {
    return this.#visibleGoal(goalId,connection => queryGoalArtifacts(connection, goalId, page));
  }

  async load(now: Date): Promise<JoiHomeFeedDto> {
    return this.database.transaction((connection) => {
      const rows = connection.prepare(`SELECT i.input_id, COALESCE(i.automation_goal_title, (SELECT title FROM desktop_mail_jobs WHERE goal_id=i.input_id), i.body) AS display_title, i.status AS inbox_status, i.archived_at, i.clarification_reason_code, i.clarification_prompt,
        gate.status AS gate_status, gate.question_id, gate.question_version,
        (SELECT a.created_at FROM joi_user_action_requests a WHERE a.input_id=i.input_id
          AND a.kind='GOAL_CONTINUATION' AND a.status='OPEN' AND ${AUTO_CONTINUATION_GATE_SQL}
          AND NOT EXISTS (SELECT 1 FROM joi_goal_liveness l WHERE l.goal_input_id=i.input_id AND l.user_paused=1)
          ORDER BY a.created_at,a.action_id LIMIT 1) AS continuation_created_at,
        i.canceled_at, i.failed_at, i.failure_reason_code, i.failure_count,
        synth.status AS synthesis_status, synth.failed_at AS synthesis_failed_at,
        synth.result_revision AS synthesis_result_revision, ${coverageSynthesisSql("synth.input_id")} AS synthesis_coverage,
        CASE WHEN NOT EXISTS (SELECT 1 FROM joi_goal_requirements requirements WHERE requirements.goal_input_id = i.input_id
          AND requirements.revision <> COALESCE(synth.requirements_revision, -1)) THEN 1 ELSE 0 END AS synthesis_requirements_current,
        synth.failure_reason_code AS synthesis_failure_reason_code, synth.failure_count AS synthesis_failure_count,
        synth.turn_failure_count AS synthesis_turn_failure_count, synth.turn_retry_at AS synthesis_retry_at,
        synth.turn_failed_at AS synthesis_turn_failed_at, synth.turn_failure_reason_code AS synthesis_turn_failure_reason_code,
        EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id=synth.input_id AND t.side_effect_started=1
          AND (t.status <> 'FAILED' OR COALESCE(t.failure_replay_safe,0) <> 1)) AS synthesis_unsafe_effects,
        EXISTS (SELECT 1 FROM joi_goal_requirements requirements WHERE requirements.goal_input_id = i.input_id
          AND EXISTS (SELECT 1 FROM joi_goal_requirement_sources source WHERE source.goal_input_id = i.input_id
            AND source.kind <> 'LEGACY' AND source.source_revision > requirements.processed_source_revision)) AS requirements_pending,
        -- Latest orchestration Turn of this goal, resolve rows included: a goal-resume row
        -- carries the goal id in goal_input_id, so its failed recovery Turn must count too.
        (SELECT t.status FROM joi_inbox_messages source
          CROSS JOIN joi_turns t ON t.input_id = source.input_id
          WHERE source.goal_input_id = i.input_id
             OR (source.goal_input_id IS NULL AND source.input_id = i.input_id)
          ORDER BY t.created_at DESC, t.turn_id DESC LIMIT 1) AS latest_turn_status,
        (SELECT COUNT(*) FROM joi_turns t JOIN joi_inbox_messages source ON source.input_id = t.input_id
          WHERE (source.input_id = i.input_id OR source.goal_input_id = i.input_id)
            AND t.status IN ('PENDING','RUNNING','WAITING')) AS live_turn_count,
        (SELECT t.input_id FROM joi_turns t JOIN joi_inbox_messages source ON source.input_id=t.input_id
          WHERE (source.input_id=i.input_id OR source.goal_input_id=i.input_id)
            AND t.status IN ('PENDING','RUNNING','WAITING')
            AND t.created_at>=COALESCE(i.reopened_at,i.created_at)
          ORDER BY t.created_at DESC,t.turn_id DESC LIMIT 1) AS live_turn_input_id,
        (SELECT COUNT(*) FROM joi_inbox_messages child WHERE child.goal_input_id = i.input_id
          AND child.status IN ('PENDING','ROUTED','CLARIFICATION_REQUIRED')) AS pending_child_count,
        COALESCE(o.completed_at, tc.completed_at, i.updated_at) AS projection_updated_at, a.workbench_id, a.name AS workbench_name, a.project_label, a.status AS workbench_status,
        COUNT(w.work_id) AS work_total,
        COALESCE(SUM(CASE WHEN w.status IN ('PLANNED','READY','RUNNING','WAITING') THEN 1 ELSE 0 END), 0) AS work_active,
        COALESCE(SUM(CASE WHEN w.status = 'COMPLETED' THEN 1 ELSE 0 END), 0) AS completed_count,
        COALESCE(SUM(CASE WHEN w.status = 'FAILED' THEN 1 ELSE 0 END), 0) AS failed_count,
        COALESCE(SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM local_work_execution e JOIN dispatch_attempts ea
          ON ea.dispatch_attempt_id = e.dispatch_attempt_id WHERE ea.work_id = w.work_id AND e.phase = 'WRITE_QUEUED')
          AND (w.status = 'RUNNING' OR (w.status IN ('PLANNED','READY') AND EXISTS (
          SELECT 1 FROM partner_runs running
          JOIN dispatch_attempts current_attempt ON current_attempt.dispatch_attempt_id = running.dispatch_attempt_id
          WHERE running.work_id = w.work_id AND running.status = 'RUNNING'
            AND current_attempt.status IN ('PENDING','DISPATCHED','ACCEPTED','RUNNING')
            AND current_attempt.dispatch_attempt_id = (SELECT latest.dispatch_attempt_id FROM dispatch_attempts latest
              WHERE latest.work_id = w.work_id ORDER BY latest.created_at DESC, latest.dispatch_attempt_id DESC LIMIT 1)
        ))) THEN 1 ELSE 0 END), 0) AS running_count,
        COALESCE(SUM(CASE WHEN w.status = 'RUNNING' AND EXISTS (SELECT 1 FROM local_work_execution e JOIN dispatch_attempts ea
          ON ea.dispatch_attempt_id = e.dispatch_attempt_id WHERE ea.work_id = w.work_id AND e.phase = 'WRITE_QUEUED') THEN 1 ELSE 0 END), 0) AS write_queued_count,
        COALESCE(SUM(CASE WHEN w.status = 'WAITING' THEN 1 ELSE 0 END), 0) AS waiting_count,
        COALESCE(SUM(CASE WHEN w.status IN ('PLANNED','READY') THEN 1 ELSE 0 END), 0) AS arranged_count,
        (SELECT json_group_array(DISTINCT e.wait_reason) FROM local_work_execution e
          JOIN dispatch_attempts ea ON ea.dispatch_attempt_id = e.dispatch_attempt_id JOIN work_items ew ON ew.work_id = ea.work_id
          WHERE ew.input_id = i.input_id AND ew.status IN ('PLANNED','READY','RUNNING')
            AND e.phase IN ('READ_QUEUED','WRITE_QUEUED') AND e.wait_reason IS NOT NULL) AS resource_wait_reasons,
        (SELECT COUNT(DISTINCT matched.agent_id) FROM (
          SELECT s.agent_id FROM work_items aw
          CROSS JOIN dispatch_attempts da ON da.work_id = aw.work_id
          CROSS JOIN workbench_agent_sessions s ON s.backing_kind = 'LOCAL_INSTANCE' AND s.backing_id = da.instance_id
          WHERE aw.input_id = i.input_id AND s.dismissed_at IS NULL
          UNION ALL
          SELECT s.agent_id FROM work_items aw
          CROSS JOIN partner_runs pr ON pr.work_id = aw.work_id
          CROSS JOIN workbench_agent_sessions s ON s.backing_kind = 'A2A_RUN' AND s.backing_id = pr.run_id
          WHERE aw.input_id = i.input_id AND s.dismissed_at IS NULL
        ) matched) AS agent_count,
        COALESCE(rs.revision, 0) AS result_revision,
        CASE WHEN o.result_revision = rs.revision AND rs.revision > 0
          AND o.completed_at >= COALESCE(i.reopened_at, i.created_at) THEN 1 ELSE 0 END AS outcome_current,
        CASE WHEN o.completed_at < i.reopened_at THEN 1 ELSE 0 END AS outcome_stale,
        o.disposition AS outcome_disposition, o.completion_summary, o.completed_at, tc.completion_summary AS turn_completion_summary,
        EXISTS (SELECT 1 FROM joi_pending_result_reviews pending WHERE pending.goal_input_id=i.input_id) AS pending_review,
        (SELECT h.result_id FROM joi_published_goal_results h WHERE h.goal_input_id=i.input_id
          AND h.source_key=CASE WHEN o.input_id IS NOT NULL THEN COALESCE(o.completion_key,
            'legacy-outcome:' || o.result_revision || ':' || COALESCE(o.requirements_revision,0) || ':' || o.completed_at)
            ELSE 'turn:' || tc.turn_id END LIMIT 1) AS history_result_id,
        tc.completed_at AS turn_completed_at,
        CASE WHEN tc.completed_at >= COALESCE(i.reopened_at, i.created_at) THEN 1 ELSE 0 END AS turn_completion_current,
        EXISTS (SELECT 1 FROM partner_runs run JOIN work_items rw ON rw.work_id = run.work_id
          WHERE rw.input_id = i.input_id) AS execution_started,
        (SELECT COUNT(*) FROM work_items rrw CROSS JOIN partner_runs ar ON ar.work_id = rrw.work_id
          WHERE rrw.input_id = i.input_id AND ar.status IN ('RUNNING','WAITING_INPUT','WAITING_AUTH')) AS active_runs,
        (SELECT COUNT(*) FROM joi_inbox_messages recovery
          WHERE recovery.goal_input_id = i.input_id AND recovery.input_id LIKE 'joi_recovery:goal:%'
            AND recovery.status IN ('PENDING','ROUTED')) AS recovery_pending_count,
        (SELECT COUNT(*) FROM work_items failed
          WHERE failed.input_id = i.input_id AND failed.status = 'FAILED'
            AND ${unresolvedWorkFailureSql("failed.work_id", "i.input_id")}
            AND EXISTS (SELECT 1 FROM joi_harness_maps recovery_map
              WHERE recovery_map.goal_input_id = i.input_id AND recovery_map.status = 'ACTIVE')
            AND ${workRecoveryHighWaterSql("failed.work_id", "i.input_id")} < 2) AS recoverable_failed_count
        FROM joi_inbox_messages i LEFT JOIN workbenches a ON a.workbench_id = i.workbench_id
        LEFT JOIN work_items w ON w.input_id = i.input_id
        LEFT JOIN joi_goal_result_sets rs ON rs.original_input_id = i.input_id
        LEFT JOIN joi_inbox_messages synth ON synth.input_id = rs.synthetic_input_id
        LEFT JOIN joi_current_goal_outcomes o ON o.input_id = i.input_id
        LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.input_id
        LEFT JOIN joi_turn_completions tc ON tc.input_id = (SELECT completion.input_id FROM joi_turn_completions completion
          WHERE completion.input_id IN (i.input_id, (
            SELECT resume.input_id FROM joi_inbox_messages resume
            WHERE gate.status = 'OPEN' AND resume.input_id = gate.resume_input_id
              AND resume.goal_input_id = i.input_id AND resume.workbench_id = i.workbench_id
              AND resume.status = 'CONSUMED' AND resume.canceled_at IS NULL AND resume.failed_at IS NULL
          ))
          ORDER BY completion.completed_at DESC, completion.input_id DESC LIMIT 1)
        WHERE i.dismissed_at IS NULL AND ${joiUserGoalRootSql("i")} AND ${visibleMailGoal("i")}
          AND NOT (i.workbench_id IS NULL AND i.status = 'CLARIFICATION_REQUIRED')
        GROUP BY i.input_id ORDER BY COALESCE(i.last_opened_at, i.created_at) DESC, i.input_id DESC`).all() as Row[];
      const harnessByGoal = new Map(queryHarnessGoalProjections(connection).map((projection) => [projection.goalInputId, projection]));
      this.#artifactPreviews.retain(new Set(rows.map(row => text(row, "input_id"))));
      const resolvedFailures = resolvedFailureCounts(connection);
      const goals: JoiGoalCardDto[] = rows.map((row) => {
        const goalId = text(row, "input_id");
        const harnessProjection = harnessByGoal.get(goalId);
        const lifecycle = queryActiveGoalLifecycle(connection,goalId,now.toISOString());
        const mailSource = goalId.startsWith("mail-source:") && !row.canceled_at && !row.failed_at && row.inbox_status === "CONSUMED"
          ? connection.prepare(`SELECT phase,failure FROM desktop_mail_status m WHERE m.origin_goal=? AND m.origin_round=1
              AND NOT EXISTS(SELECT 1 FROM desktop_continuations c WHERE c.goal_id=m.origin_goal)
              ORDER BY m.created_at LIMIT 1`).get(goalId)
          : undefined;
        const status = lifecycle?.homeStatus ?? (mailSource
          ? mailSource.failure ? "FAILED" : ["pending", "running"].includes(String(mailSource.phase)) ? "RUNNING" : "COMPLETED"
          : goalStatus(row, harnessProjection));
        const total = number(row, "work_total");
        const active = number(row, "work_active");
        const activeRuns = number(row, "active_runs");
        const rawTitle = maskSecretText(text(row, "display_title")).replace(/\s+/gu, " ").trim();
        const title = rawTitle.length > 120 ? `${rawTitle.slice(0, 120)}…` : rawTitle;
        const blockedRecoveryExhausted = status === "FAILED" && row.outcome_disposition === "BLOCKED";
        const continuationDecision = status === "NEEDS_ATTENTION"
          && row.clarification_reason_code === "goal_continuation_required";
        const finalOutcome = number(row, "outcome_current") === 1
          && (harnessProjection?.mapStatus !== "ACTIVE" || blockedRecoveryExhausted || continuationDecision);
        const terminalStatus = ["COMPLETED", "COMPLETED_WITH_GAPS", "FAILED", "CANCELED"].includes(status);
        const historicalFailure = historicalStoppedGoal(row) || stoppedRequirements(row);
        const synthesisFailure = stoppedSynthesis(row, harnessProjection?.mapStatus === "ACTIVE");
        const failedAt = synthesisFailure ? row.synthesis_failed_at ?? row.synthesis_turn_failed_at : row.failed_at;
        const failureCode = synthesisFailure ? row.synthesis_failure_reason_code ?? row.synthesis_turn_failure_reason_code : row.failure_reason_code;
        const failureCount = synthesisFailure ? row.synthesis_failure_count ?? row.synthesis_turn_failure_count : row.failure_count;
        const stall = !synthesisFailure && (failureCode === "joi_turn_aborted" || failureCode === "main_turn_data_stalled")
          ? lastTurnStall(connection, goalId, true) : undefined;
        const failureReasonCode = stall ? "main_turn_data_stalled" : normalizeJoiFailureReasonCode(failureCode
          ?? (historicalFailure ? "joi_task_turn_failed" : undefined));
        const questions = projectedGoalQuestions(connection, goalId);
        const awaitingApproval = number(row, "outcome_current") === 1 && questions.some(question => question.status === "ACTIVE" && isGoalAcceptanceQuestionId(question.questionId));
        const artifacts = typeof row.workbench_id === "string" && (finalOutcome || awaitingApproval || (number(row, "result_revision") === 0 && text(row, "inbox_status") === "CONSUMED"))
          ? this.#artifactPreviews.read(connection, goalId, row.workbench_id)
          : {};
        const executionHistory = goalExecutionHistory(connection, goalId, 24);
        const history = goalRequirementHistory(connection, goalId, 24);
        const base: JoiGoalCardBaseDto = {
          ...interjectionProjection(connection,goalId,!terminalStatus&&status!=='NEEDS_ATTENTION'&&row.workbench_status==='ACTIVE'&&row.archived_at===null&&(!lifecycle||!['FINISHED','WAITING_USER','PAUSED'].includes(lifecycle.policyClass))),
          ...(executionHistory.length ? { executionHistory } : {}),
          ...(history.length === 0 ? {} : { requirementHistory: history }),
          ...(lifecycle === undefined ? {} : { lifecycle: goalLifecycleDto(lifecycle) }),
          agentCount: number(row, "agent_count"),
          ...(questions.length === 0 ? {} : { questions }),
          ...(status === "FINALIZING" && number(row, "live_turn_count") === 0 && active === 0 && activeRuns === 0
            && row.synthesis_result_revision === row.result_revision && number(row, "synthesis_requirements_current") === 1
            && (row.synthesis_status === "PENDING" || row.synthesis_status === "CONSUMED")
            ? { recovery: synthesisRecovery(row, now) } : {}),
          ...artifacts,
          ...(typeof row.archived_at === "string" ? { archivedAt: row.archived_at } : {}),
          workbench: {
            workbenchId: typeof row.workbench_id === "string" ? row.workbench_id : "",
            name: typeof row.workbench_name === "string" ? row.workbench_name : "等待归属",
            ...(typeof row.project_label === "string" ? { projectLabel: maskSecretText(row.project_label) } : {}),
          },
          // Archiving is reversible, so it is offered one step earlier than removal: a terminal goal
          // with nothing still running is fileable even when it never reached a finalized outcome,
          // which is the state every failed card with work behind it is stuck in.
          canArchive: terminalStatus && active === 0 && activeRuns === 0,
          canDelete: terminalStatus && (row.canceled_at !== null && row.canceled_at !== undefined
            || text(row, "inbox_status") === "CONSUMED" || finalOutcome)
            && active === 0 && activeRuns === 0
            && ((row.canceled_at !== null && row.canceled_at !== undefined) || total === 0 || finalOutcome),
          goalId,
          ...((status === "COMPLETED" || status === "COMPLETED_WITH_GAPS") && typeof row.history_result_id === "string" ? { resultId: row.history_result_id } : {}),
          ...(status === "FAILED" && (historicalFailure || (typeof failureCode === "string" && typeof failureCount === "number")) ? {
            failure: {
              attempts: typeof failureCount === "number" && failureCount > 0 ? failureCount : 1,
              executionStarted: number(row, "execution_started") === 1,
              ...(stall?.replaySafetyUnknown ? { replaySafetyUnknown: true as const } : {}),
              reasonCode: failureReasonCode,
              suggestedAction: suggestedActionForJoiInputFailure(failureReasonCode),
            },
          } : {}),
          ...(harnessProjection === undefined ? {} : { harness: toHarnessDto(harnessProjection) }),
          ...((finalOutcome || awaitingApproval) && typeof row.completion_summary === "string"
            ? { completionSummary: stripPathRedactions(row.completion_summary) }
            : number(row, "result_revision") === 0 && number(row, "turn_completion_current") === 1 && text(row, "inbox_status") === "CONSUMED" && typeof row.turn_completion_summary === "string"
              ? { completionSummary: stripPathRedactions(row.turn_completion_summary) }
              : {}),
          ...(finalOutcome && typeof row.completed_at === "string"
            ? { completedAt: row.completed_at }
            : number(row, "result_revision") === 0 && number(row, "turn_completion_current") === 1 && text(row, "inbox_status") === "CONSUMED" && typeof row.turn_completed_at === "string"
              ? { completedAt: row.turn_completed_at }
              : {}),
          title: title === "" ? "未命名目标" : title,
          updatedAt: status === "FAILED" && typeof failedAt === "string" ? failedAt : text(row, "projection_updated_at"),
          work: {
            executing: number(row, "running_count"),
            resourceWaiting: number(row, "arranged_count") + number(row, "write_queued_count"),
            ...(typeof row.resource_wait_reasons === "string" && row.resource_wait_reasons !== "[]"
              ? { waitingReasons: JSON.parse(row.resource_wait_reasons) as NonNullable<JoiGoalCardDto["work"]["waitingReasons"]> } : {}),
            active,
            completed: number(row, "completed_count"),
            failed: number(row, "failed_count"),
            failedResolved: resolvedFailures.get(goalId) ?? 0,
            total,
          },
        };
        if (status === "NEEDS_ATTENTION") {
          if (typeof row.clarification_reason_code !== "string") throw new Error("joi_home_feed_attention_invalid");
          const autoContinueAt = row.clarification_reason_code === "goal_continuation_required" ? continuationDeadline(row.continuation_created_at) : undefined;
          return {
            ...base,
            clarification: {
              ...(autoContinueAt === undefined ? {} : { autoContinueAt }),
              ...(typeof row.clarification_prompt === "string" ? { prompt: row.clarification_prompt } : {}),
              questionId: typeof row.question_id === "string" ? row.question_id : `legacy_question:${goalId}`,
              questionVersion: typeof row.question_version === "number" ? row.question_version : 1,
              reasonCode: row.clarification_reason_code,
            },
            status,
          };
        }
        return { ...base, status };
      });
      const goalsById = new Map(goals.map((goal) => [goal.goalId, goal]));
      const cutoff = new Date(now.getTime() - 15_000).toISOString();
       const turns = connection.prepare(`SELECT t.turn_id, t.input_id AS activity_input_id, COALESCE(i.goal_input_id, t.input_id) AS goal_id,
          t.status, t.created_at, t.updated_at
        FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id = t.input_id
        JOIN joi_inbox_messages goal ON goal.input_id = COALESCE(i.goal_input_id, i.input_id)
        LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id
        WHERE ${joiUserGoalRootSql("goal")} AND ${visibleMailGoal("goal")}
          AND i.canceled_at IS NULL AND goal.canceled_at IS NULL
          AND (${GOAL_UNSETTLED_TURN_SQL}
            OR (t.status='PENDING' AND ${JOI_RUNNABLE_INPUT_SQL})
            OR (t.status IN ('COMPLETED','FAILED','ABORTED') AND t.updated_at >= ?))
        UNION ALL
         SELECT 'pending:' || i.input_id, i.input_id, COALESCE(i.goal_input_id, i.input_id), 'PENDING', i.updated_at, i.updated_at
          FROM joi_inbox_messages i
          JOIN joi_inbox_messages goal ON goal.input_id = COALESCE(i.goal_input_id, i.input_id)
         WHERE ${JOI_RUNNABLE_INPUT_SQL}
           AND ${joiUserGoalRootSql("goal")} AND ${visibleMailGoal("goal")}
           AND i.canceled_at IS NULL AND goal.canceled_at IS NULL
           AND i.dismissed_at IS NULL AND goal.dismissed_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id = i.input_id
             AND t.status IN ('PENDING','RUNNING','WAITING'))
        ORDER BY 4 DESC, 1 DESC`).all(cutoff) as Row[];
      const thinking = collapseThinkingByGoal(turns.filter((row) => {
        const goal = goalsById.get(text(row, "goal_id"));
        if (goal?.lifecycle !== undefined || goal?.archivedAt !== undefined) return false;
        return goal === undefined || !["COMPLETED", "COMPLETED_WITH_GAPS", "FAILED", "CANCELED", "NEEDS_ATTENTION"].includes(goal.status);
      }).map((row) => {
        const status = text(row, "status");
        const activityInputId = text(row, "activity_input_id");
        const review = activityInputId.startsWith("joi_harness_review:goal:");
        const queued = status === "PENDING" && !review;
        const active = status === "PENDING" || ["RUNNING", "WAITING"].includes(status);
        const updatedAt = text(row, "updated_at");
        const goalId = text(row, "goal_id");
        const goal = goalsById.get(goalId);
        const phase = queued ? "queued" as const : active ? "progressing" as const : "settled" as const;
        return {
          ...(active ? {} : { expiresAt: new Date(Date.parse(updatedAt) + 15_000).toISOString() }),
          agentCount: goal?.agentCount ?? 0,
          goalId,
          phase,
          stage: thinkingStage(goal, phase, activityInputId),
          startedAt: text(row, "created_at"),
          turnId: text(row, "turn_id"),
          work: goal?.work ?? { active: 0, completed: 0, failed: 0, failedResolved: 0, total: 0 },
        };
      }).filter((item) => item.phase === "queued" || item.phase === "progressing" || Date.parse(item.expiresAt ?? "") > now.getTime()));
      const unassignedActions = (connection.prepare(`SELECT i.input_id, i.workbench_id, i.status, i.clarification_reason_code,
        i.clarification_prompt, i.workbench_proposal_json, COALESCE(i.automation_goal_title, i.body) AS display_title, i.created_at, i.canceled_at, gate.question_id, gate.question_version
        FROM joi_inbox_messages i LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.input_id
        WHERE i.dismissed_at IS NULL AND i.workbench_id IS NULL AND i.status = 'CLARIFICATION_REQUIRED'
        ORDER BY i.created_at DESC, i.input_id DESC`).all() as Row[]).map((row) => {
        const proposal = parseWorkbenchProposal(row.workbench_proposal_json);
        const questions = projectedGoalQuestions(connection, text(row, "input_id"));
        return {
        ...(questions.length === 0 ? {} : { questions }),
        acceptedAt: text(row, "created_at"),
        ...(typeof row.clarification_prompt === "string" ? { clarificationPrompt: row.clarification_prompt } : {}),
        ...(typeof row.clarification_reason_code === "string" ? { clarificationReasonCode: row.clarification_reason_code } : {}),
        ...(proposal === undefined ? {} : { workbenchProposal: proposal }),
        inputId: text(row, "input_id"),
        questionId: typeof row.question_id === "string" ? row.question_id : `legacy_question:${text(row, "input_id")}`,
        questionVersion: typeof row.question_version === "number" ? row.question_version : 1,
        status: "CLARIFICATION_REQUIRED" as const,
        textPreview: maskSecretText(text(row, "display_title")).replace(/\s+/gu, " ").trim().slice(0, 81),
      }; });
      return { goals, thinking, unassignedActions };
    });
  }
}
import { isGoalAcceptanceQuestionId } from "./sqlite-goal-acceptance.js";
