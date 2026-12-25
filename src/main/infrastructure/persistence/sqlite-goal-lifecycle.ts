import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { GOAL_NO_PROGRESS_LIMIT, reduceGoalLifecycle, type GoalIntentKind, type GoalLifecycleDecision, type GoalLifecycleFacts } from "../../domain/work/goal-lifecycle.js";
import type { GoalCheckCandidate, GoalInspectionCapacityReader } from "../../application/ports/goal-liveness.js";
import { goalResourceProgress } from "./sqlite-goal-resource-witness.js";
import { GOAL_UNSETTLED_TURN_SQL } from "./sqlite-goal-execution-guard.js";
import { firstPendingGoalInput } from "./sqlite-partner-answer-review.js";
import { unresolvedWorkFailureSql, workRecoveryHighWaterSql } from "./sqlite-work-recovery-state.js";
import type { JoiGoalLifecycleDto } from "../../../shared/joi.js";
import { JOI_TURN_FAILURE_LIMIT,JOI_TURN_RETRY_MAX_MILLIS,isTerminalTurnFailure } from "../../domain/work/joi-turn-recovery.js";
import { harnessReviewInputIdSql } from "./sqlite-joi-harness-review-identity.js";
import { hasCurrentGoalSynthesisCoverage } from "./sqlite-goal-synthesis-state.js";
import { CONTINUATION_SUPPLEMENT_GATE_REASON, hasGoalContinuationDecision } from "./sqlite-goal-continuation-decision.js";
import { hasUnresolvedUnknownGoalRuns, readGoalClosureFacts } from "./sqlite-goal-closure-facts.js";
import { interruptedDependencySql } from "./sqlite-work-dependency-cascade.js";
import { latestAttemptSql } from "./sqlite-work-attempt-sql.js";

type Row = Record<string, unknown>;
const n = (row: Row, key: string): number => Number(row[key] ?? 0);
const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
const signature = (facts: unknown): string => createHash("sha256").update(JSON.stringify(facts)).digest("hex");
const BUSINESS_SIGNATURE_PREFIX = "v2:";
export const isCurrentGoalBusinessSignature = (value: unknown): value is string => typeof value==='string' && value.startsWith(BUSINESS_SIGNATURE_PREFIX);

export function goalIntentKind(inputId: string, declared?: unknown): GoalIntentKind {
  if (["PLAN", "INSPECT", "RECOVER", "SYNTHESIZE", "REVIEW", "RECONCILE", "FINALIZE"].includes(String(declared))) return declared as GoalIntentKind;
  if (inputId.startsWith("joi_result_input:goal:")) return "SYNTHESIZE";
  if (inputId.startsWith("joi_harness_review:goal:")) return "REVIEW";
  if (inputId.startsWith("joi_recovery:goal:") || inputId.startsWith("joi_goal_resume:goal:")) return "RECOVER";
  return "PLAN";
}

// Only the fixed observation queries are shared on a connection. Every read
// binds the current goal and sees the facts in the caller's transaction.
const observations = new WeakMap<DatabaseSync, Map<string, StatementSync>>();
function observationStatement(db: DatabaseSync, sql: string): StatementSync {
  let cache = observations.get(db);
  if (!cache) {
    cache = new Map();
    observations.set(db, cache);
  }
  let statement = cache.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    cache.set(sql, statement);
  }
  return statement;
}

function loadGoalObservation(db: DatabaseSync, goalId: string, now: string, settlingTurnId?: string) {
  const goal = observationStatement(db, `SELECT i.status,i.created_at,i.updated_at,i.reopened_at,i.canceled_at,i.failed_at,i.failure_reason_code,
      i.clarification_reason_code,i.dismissed_at,i.workbench_id,l.*,gate.status AS gate_status,gate.reason_code AS gate_reason,
      m.status AS map_status,m.reviewed_revision,m.destination,m.continuation_used,m.continuation_allowance,m.continuation_stalled_revision,
      EXISTS(SELECT 1 FROM joi_harness_paths p WHERE p.goal_input_id=i.input_id)
        OR EXISTS(SELECT 1 FROM joi_harness_decisions d WHERE d.goal_input_id=i.input_id)
        OR EXISTS(SELECT 1 FROM joi_harness_fog f WHERE f.goal_input_id=i.input_id) AS map_has_content,
      rs.revision AS result_revision,rs.synthesized_revision,
      o.disposition,o.completed_at,o.requirements_revision AS outcome_requirements_revision,
      tc.completed_at AS direct_completed_at,gr.revision AS requirements_revision,gr.processed_source_revision,
      (SELECT MAX(source_revision) FROM joi_goal_requirement_sources source WHERE source.goal_input_id=i.input_id) AS source_revision,
      (SELECT MAX(source_revision) FROM joi_goal_interjections j WHERE j.goal_input_id=i.input_id AND j.reviewed_at IS NULL) AS interjection_watermark,
      EXISTS(SELECT 1 FROM joi_goal_requirement_sources source WHERE source.goal_input_id=i.input_id
        AND source.kind<>'LEGACY' AND source.source_revision>COALESCE(gr.processed_source_revision,0)) AS requirements_pending
    FROM joi_inbox_messages i JOIN joi_goal_liveness l ON l.goal_input_id=i.input_id
    LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id=i.input_id
    LEFT JOIN joi_harness_maps m ON m.goal_input_id=i.input_id
    LEFT JOIN joi_goal_result_sets rs ON rs.original_input_id=i.input_id
    LEFT JOIN joi_current_goal_outcomes o ON o.input_id=i.input_id AND o.result_revision=rs.revision
    LEFT JOIN joi_turn_completions tc ON tc.input_id=(SELECT completion.input_id FROM joi_turn_completions completion
      WHERE completion.input_id IN (i.input_id,(SELECT resume.input_id FROM joi_inbox_messages resume
        WHERE gate.status='OPEN' AND resume.input_id=gate.resume_input_id AND resume.goal_input_id=i.input_id
          AND resume.workbench_id=i.workbench_id AND resume.status='CONSUMED' AND resume.canceled_at IS NULL AND resume.failed_at IS NULL))
      ORDER BY completion.completed_at DESC,completion.input_id DESC LIMIT 1)
    LEFT JOIN joi_goal_requirements gr ON gr.goal_input_id=i.input_id WHERE i.input_id=?`).get(goalId) as Row | undefined;
  if (goal === undefined) return undefined;
  const currentEpoch = String(goal.reopened_at ?? goal.created_at);
  const currentOutcome = text(goal.completed_at) !== undefined && String(goal.completed_at) >= currentEpoch
    && n(goal, "outcome_requirements_revision") === n(goal, "requirements_revision") && n(goal, "requirements_pending") === 0 && goal.interjection_watermark===null;
  const blockedOutcome = currentOutcome && goal.disposition === "BLOCKED";
  const work = observationStatement(db, `SELECT COUNT(*) AS total,
      COALESCE(SUM(status IN ('PLANNED','READY','RUNNING','WAITING')),0) AS active,
      COALESCE(SUM(status='COMPLETED'),0) AS completed,COALESCE(SUM(status='FAILED'),0) AS failed,
      COALESCE(SUM(status='RUNNING'),0) AS running,MAX(created_at) AS newest_work,
      ${blockedOutcome ? `COALESCE(SUM(CASE WHEN status='FAILED' THEN ${unresolvedWorkFailureSql("w.work_id", "w.input_id")} ELSE 0 END),0)` : "0"} AS unresolved,
      ${blockedOutcome ? `COALESCE(SUM(CASE WHEN status='FAILED' THEN CASE WHEN ${unresolvedWorkFailureSql("w.work_id", "w.input_id")} THEN
        ${workRecoveryHighWaterSql("w.work_id", "w.input_id")}<2 ELSE 0 END ELSE 0 END),0)` : "0"} AS recoverable
    FROM work_items w WHERE input_id=?`).get(goalId) as Row;
  const main = observationStatement(db, `SELECT t.turn_id,t.input_id,t.status,t.created_at,s.state,s.last_data_at,s.event_sequence,s.epoch,
      intent.kind,f.status AS finalization_status FROM joi_inbox_messages i CROSS JOIN joi_turns t ON t.input_id=i.input_id
    LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id
    LEFT JOIN joi_goal_intents intent ON intent.input_id=i.input_id
    LEFT JOIN joi_turn_finalizations f ON f.turn_id=t.turn_id AND f.status='PENDING'
    WHERE (i.input_id=? OR i.goal_input_id=?) AND t.turn_id<>? AND (f.status='PENDING' OR ${GOAL_UNSETTLED_TURN_SQL})
    ORDER BY t.rowid DESC LIMIT 1`).get(goalId,goalId,settlingTurnId ?? '') as Row | undefined;
  const pending = firstPendingGoalInput(db,goalId,Number(goal.epoch));
  const partners = observationStatement(db, `SELECT MAX(CASE WHEN r.status='RUNNING' AND s.state='RUNNING'
      AND (e.phase IS NULL OR e.phase IN ('READ_RUNNING','WRITE_RUNNING')) THEN s.last_progress_at END) AS last_progress_at,
      COALESCE(SUM(r.status='RUNNING' AND (e.phase IS NULL OR e.phase IN ('READ_RUNNING','WRITE_RUNNING'))),0) AS executing,
      MAX(CASE WHEN q.dispatch_attempt_id IS NOT NULL OR r.status='RUNNING' THEN s.last_activity_at END) AS last_activity_at,
      MAX(CASE s.state WHEN 'STOP_UNCONFIRMED' THEN 2 WHEN 'STOPPING' THEN 1 ELSE 0 END) AS stopping
    FROM work_items w JOIN dispatch_attempts a ON a.work_id=w.work_id
    JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN partner_run_quarantines q ON q.dispatch_attempt_id=a.dispatch_attempt_id
    WHERE w.input_id=? AND (r.status='RUNNING' OR q.dispatch_attempt_id IS NOT NULL)`).get(goalId) as Row;
  const hasQueue = pending !== undefined;
  const noExecution = main === undefined && n(work, "active") === 0 && !hasQueue;
  const currentDirect=text(goal.direct_completed_at)!==undefined && String(goal.direct_completed_at)>=currentEpoch;
  const initialDirect=currentDirect && goal.reopened_at===null && n(work,'total')===0 && n(goal,'result_revision')===0
    && n(goal,'requirements_revision')===0 && n(goal,'processed_source_revision')===0 && n(goal,'source_revision')<=1;
  const trivialDirect=initialDirect && goal.destination===null && n(goal,"map_has_content")===0;
  const terminal = noExecution && goal.failed_at!==null ? "FAILED" as const : noExecution && goal.interjection_watermark===null && (goal.map_status !== "ACTIVE" || trivialDirect) && (n(goal, "requirements_pending") === 0 || initialDirect)
    ? currentOutcome && ["COMPLETED", "ACCEPTED_WITH_GAPS"].includes(String(goal.disposition))
      ? goal.disposition === "ACCEPTED_WITH_GAPS" ? "GAPS" as const : "SUCCESS" as const
      : currentDirect ? "SUCCESS" as const : undefined
    : undefined;
  const mainStop = main?.state === "STOP_UNCONFIRMED" ? "STOP_UNCONFIRMED" : main?.state === "STOPPING" ? "STOPPING" : undefined;
  const stopState = mainStop ?? (n(partners, "stopping") === 2 ? "STOP_UNCONFIRMED" : n(partners, "stopping") === 1 ? "STOPPING" : undefined);
  const pausedReason = text(goal.paused_reason);
  const reason = terminal !== undefined ? undefined
    : pausedReason === "goal_recovery_exhausted" && noExecution && currentOutcome && goal.disposition === "COMPLETED"
      && goal.map_status === "ACTIVE" && hasUnresolvedUnknownGoalRuns(db, goalId)
      ? "goal_unknown_effects_unresolved"
      : pausedReason ?? (goal.failed_at !== null ? text(goal.failure_reason_code) ?? "joi_task_turn_failed" : undefined);
  const mainIntent = main === undefined ? undefined : main.finalization_status==='PENDING' ? "FINALIZE" as const : goalIntentKind(String(main.input_id),main.kind);
  const facts: GoalLifecycleFacts = {
    observedAt: now, enteredAt: String(goal.epoch_started_at), detailedState: n(work, "active") > 0
      ? n(goal, "reviewed_revision") > 0 ? "EXTENDING" : n(partners, "executing") > 0 ? "RUNNING" : "ARRANGED" : "IDLE",
    activeWorkCount: n(work, "active"), workExecuting: n(partners,"executing")>0, canceled: goal.canceled_at !== null, userPaused: goal.user_paused === 1,
    waitingUser: goal.gate_status === "WAITING_INPUT" || typeof goal.clarification_reason_code === "string" && goal.clarification_reason_code !== "work_dispatch_failed",
    needsSupplement: goal.gate_status==='WAITING_INPUT' && goal.gate_reason===CONTINUATION_SUPPLEMENT_GATE_REASON,
    recovering: currentOutcome && goal.disposition === "BLOCKED" && n(work, "recoverable") > 0,
    organizing: n(work, "active") === 0 && n(goal, "requirements_pending") === 0 && n(goal, "result_revision") > 0
      && (!currentOutcome || goal.map_status === "ACTIVE" && ["COMPLETED", "CONTINUE"].includes(String(goal.disposition))),
    noProgressCount: n(goal, "no_progress_count"),
    ...(reason === undefined ? {} : { pausedReason: reason }), ...(terminal === undefined ? {} : { terminal }),
    ...(mainIntent === undefined || main === undefined ? {} : { main: { intent: mainIntent,
      state: main.status === "PENDING" || main.finalization_status==='PENDING' ? "QUEUED" as const : "EXECUTING" as const, turnId: String(main.turn_id) } }),
    ...(pending === undefined ? {} : { queuedIntent: goalIntentKind(String(pending.input_id),pending.kind) }),
    ...(stopState === undefined ? {} : { stopState }),
    ...(text(goal.next_check_at) === undefined ? {} : { nextCheckAt: String(goal.next_check_at) }),
    ...(main !== undefined || text(goal.idle_since) === undefined ? {} : { idleSince: String(goal.idle_since) }),
    ...(text(pending?.turn_retry_at) === undefined ? {} : { nextActionAt: String(pending?.turn_retry_at) }),
    ...(text(main?.last_data_at) === undefined ? {} : { lastDataAt: String(main?.last_data_at) }),
    ...(text(goal.last_business_progress_at) === undefined ? {} : { lastBusinessProgressAt: String(goal.last_business_progress_at) }),
  };
  return { goal,work,main,pending,partners,stopState,facts,hasQueue,currentOutcome,noExecution };
}

/** Failure recording requires current lifecycle facts, not the evidence and resource inspection that may have failed. */
export function loadGoalCheckFailureSnapshot(db: DatabaseSync, goalId: string, now: string): Pick<GoalCheckCandidate, "epoch" | "checkVersion" | "facts" | "budgets"> | undefined {
  const observation=loadGoalObservation(db,goalId,now);
  if (observation===undefined) return undefined;
  const {goal,facts}=observation;
  return { epoch:n(goal,"epoch"),checkVersion:n(goal,"check_version"),facts,
    budgets:{noProgress:n(goal,"no_progress_count"),inspectionFailures:n(goal,"check_failure_count")} };
}

export function loadGoalCheckCandidate(db: DatabaseSync, goalId: string, now: string, settlingTurnId?: string, capacity?: GoalInspectionCapacityReader): GoalCheckCandidate | undefined {
  const observation=loadGoalObservation(db,goalId,now,settlingTurnId);
  if (observation===undefined) return undefined;
  const {goal,work,main,pending,partners,stopState,facts,hasQueue,currentOutcome,noExecution}=observation;
  const resourceProgress=n(work,"active")>0 ? goalResourceProgress(db,goalId,now,capacity) : [];
  const coverage = db.prepare(`WITH ranges AS (
      SELECT DISTINCT result_id,source_ref,start_offset,end_offset FROM joi_goal_evidence_reads WHERE goal_input_id=?
    ), ordered AS (
      SELECT start_offset,end_offset,MAX(end_offset) OVER (PARTITION BY result_id,source_ref
        ORDER BY start_offset,end_offset ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_end FROM ranges
    ) SELECT COALESCE(SUM(MAX(0,end_offset-MAX(start_offset,COALESCE(previous_end,start_offset)))),0) AS covered FROM ordered`).get(goalId);
  const terminalWork = n(work,'total')===0 ? undefined : db.prepare(`SELECT json_group_array(json_array(work_id,status) ORDER BY work_id) AS watermark
    FROM work_items WHERE input_id=? AND status IN ('COMPLETED','FAILED','CANCELED')`).get(goalId)?.watermark;
  const businessSignature = BUSINESS_SIGNATURE_PREFIX+signature({ requirements: [goal.requirements_revision,goal.processed_source_revision],
    results: [goal.result_revision,goal.synthesized_revision,goal.disposition],
    work: [work.total,terminalWork], gate: goal.gate_status, reviewed: goal.reviewed_revision,
    coverage: coverage?.covered });
  const factSignature = signature({ businessSignature, epoch: goal.epoch, revision: goal.fact_revision, status: goal.status, interjectionWatermark:goal.interjection_watermark,
    workRevision:goal.work_revision, outcomeAt:goal.completed_at,
    main: main===undefined ? undefined : [main.turn_id,main.input_id,main.status,main.state,main.epoch,main.kind,main.finalization_status], pending,
    inspection: [goal.pending_inspection_signature,goal.inspected_business_signature],
    stopped: stopState, canceled: goal.canceled_at, paused: goal.paused_reason, question: goal.clarification_reason_code });
  const fresh = (at: unknown, window: number): boolean => typeof at === "string" && Date.parse(now)-Date.parse(at)<window;
  const unwitnessedResource = resourceProgress.some(at => !fresh(at,32*60_000));
  const partnerHealthyExecution = stopState === undefined && n(work,"active")>0 && !unwitnessedResource && (fresh(partners.last_progress_at,32*60_000)
    || resourceProgress.length>0);
  const healthyExecution = stopState === undefined && (main !== undefined && fresh(main.last_data_at ?? main.created_at,600_000) || partnerHealthyExecution);
  const legitimateBackoff=typeof pending?.turn_retry_at==='string' && pending.turn_retry_at>now
    && n(pending,'turn_failure_count')>0 && n(pending,'turn_failure_count')<JOI_TURN_FAILURE_LIMIT
    && !isTerminalTurnFailure(text(pending.turn_failure_reason_code) ?? '') && typeof pending.turn_failed_at==='string'
    && Date.parse(pending.turn_retry_at)<=Date.parse(pending.turn_failed_at)+JOI_TURN_RETRY_MAX_MILLIS;
  const activeWithOwner = n(work,"active")===0 ? 0 : Number(db.prepare(`SELECT COUNT(*) AS n FROM work_items w WHERE w.input_id=?
    AND w.status IN ('PLANNED','READY','RUNNING','WAITING') AND EXISTS (
      SELECT 1 FROM dispatch_attempts a LEFT JOIN outbox o ON o.outbox_id=a.outbox_id
      LEFT JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id
      WHERE a.work_id=w.work_id AND a.dispatch_attempt_id=${latestAttemptSql("w.work_id", "dispatch_attempt_id")}
      AND (a.status IN ('PENDING','DISPATCHED','ACCEPTED','RUNNING') AND o.status IN ('PENDING','CLAIMED') OR r.status='RUNNING'))`).get(goalId)?.n ?? 0);
  // Progressing partner execution elsewhere in the goal owns the next action; a stranded dependency
  // is only an obligation once no healthy execution can still advance this goal.
  const interruptedDependencyBlocked = n(work,"active")>0 && !partnerHealthyExecution && db.prepare(`SELECT 1 FROM work_items queued
    JOIN work_dependencies d ON d.work_id=queued.work_id JOIN work_items parent ON parent.work_id=d.depends_on_work_id
    WHERE queued.input_id=? AND queued.status IN ('PLANNED','READY') AND parent.status='FAILED'
      AND ${interruptedDependencySql("parent.work_id")} LIMIT 1`).get(goalId)!==undefined;
  const unwitnessedDispatch = stopState === undefined && (unwitnessedResource || n(work,'active')>activeWithOwner || interruptedDependencyBlocked);
  const continuationExhausted = goal.disposition==='CONTINUE' && (n(goal,'continuation_used')>=n(goal,'continuation_allowance') || goal.continuation_stalled_revision===goal.result_revision);
  const continuationDecisionOwed = noExecution && currentOutcome && continuationExhausted && hasGoalContinuationDecision(db,goalId);
  const canRequestContinuation = noExecution && currentOutcome && ['CONTINUE','BLOCKED'].includes(String(goal.disposition)) && n(goal,'no_progress_count')>=GOAL_NO_PROGRESS_LIMIT
    && hasGoalContinuationDecision(db,goalId,'RECOVERY');
  const reviewOwed = noExecution && currentOutcome && goal.map_status==='ACTIVE' && !continuationExhausted
    && ['COMPLETED','CONTINUE'].includes(String(goal.disposition)) && db.prepare(`SELECT 1 FROM joi_harness_maps m JOIN joi_goal_result_sets rs ON rs.original_input_id=m.goal_input_id
      WHERE m.goal_input_id=? AND (rs.revision>m.reviewed_revision OR (m.review_recovery_epoch IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM joi_inbox_messages review WHERE review.input_id=${harnessReviewInputIdSql('m.goal_input_id','rs.revision')})))`).get(goalId)!==undefined;
  const hasUnsynthesizedDelivery = n(goal, "result_revision") > n(goal, "synthesized_revision");
  const canSynthesize = noExecution && n(goal,'result_revision')>0 && n(goal,'requirements_pending')===0 && !currentOutcome;
  // An obligation without a runnable input or owner is not a witnessed next action.
  const stoppedSynthesis = noExecution && n(goal,'result_revision')>0 ? db.prepare(`SELECT i.failure_reason_code
    FROM joi_goal_result_sets rs JOIN joi_inbox_messages i ON i.input_id=rs.synthetic_input_id
    WHERE rs.original_input_id=? AND i.result_revision=rs.revision AND COALESCE(i.requirements_revision,0)=?
      AND i.status='CONSUMED' AND i.failed_at IS NOT NULL`).get(goalId,n(goal,'requirements_revision')) : undefined;
  const canAdmitReview = reviewOwed && stoppedSynthesis===undefined && !readGoalClosureFacts(db,goalId,settlingTurnId===undefined?{}:{turnId:settlingTurnId}).pending;
  const blockedNextStep: GoalCheckCandidate["blockedNextStep"] = stoppedSynthesis!==undefined
    ? { kind:"SYNTHESIS", reasonCode:typeof stoppedSynthesis.failure_reason_code==='string' && /^[a-z][a-z0-9_]{0,100}$/u.test(stoppedSynthesis.failure_reason_code)
      ? stoppedSynthesis.failure_reason_code : "goal_synthesis_failed", resultRevision:n(goal,'result_revision'),requirementsRevision:n(goal,'requirements_revision') }
    : reviewOwed ? {kind:"REVIEW",reasonCode:"goal_review_not_admitted",resultRevision:n(goal,'result_revision'),requirementsRevision:n(goal,'requirements_revision')}
      : noExecution && currentOutcome && continuationExhausted && !continuationDecisionOwed
        ? {kind:"CONTINUATION",reasonCode:"goal_continuation_not_admitted",resultRevision:n(goal,'result_revision'),requirementsRevision:n(goal,'requirements_revision')}
        : unwitnessedDispatch ? {kind:"DISPATCH",reasonCode:interruptedDependencyBlocked?"goal_interrupted_dependency_unresolved":"goal_dispatch_no_progress",resultRevision:n(goal,'result_revision'),requirementsRevision:n(goal,'requirements_revision')}
          : noExecution && currentOutcome && goal.disposition==='BLOCKED' && n(work,'recoverable')===0
            ? {kind:"CONTINUATION",reasonCode:"goal_gaps_need_action",resultRevision:n(goal,'result_revision'),requirementsRevision:n(goal,'requirements_revision')} : undefined;
  const reviewSettlementPending = noExecution && currentOutcome && goal.disposition==='COMPLETED' && goal.map_status==='ACTIVE' && !reviewOwed
    && db.prepare(`SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM joi_harness_paths WHERE goal_input_id=? AND status='OPEN')
      AND NOT EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=? AND NOT EXISTS(SELECT 1 FROM joi_harness_paths p WHERE p.work_id=w.work_id))`).get(goalId,goalId)!==undefined
    && hasCurrentGoalSynthesisCoverage(db,goalId);
  // Active maps are settled exclusively by the harness review/acceptance transaction.
  const canFinalize = noExecution && goal.interjection_watermark===null && n(goal,'result_revision')===0 && n(work,'total')===0;
  const queuedInterjections=typeof goal.interjection_watermark==='number'&&db.prepare(`SELECT 1 FROM joi_goal_intents x JOIN joi_inbox_messages i ON i.input_id=x.input_id WHERE x.goal_input_id=? AND x.epoch=?
    AND x.input_id GLOB 'joi_stability:interjections:*' AND i.status='PENDING' AND i.failed_at IS NULL AND i.canceled_at IS NULL LIMIT 1`).get(goalId,Number(goal.epoch))!==undefined;
  return { goalInputId: goalId, epoch: n(goal,"epoch"), checkVersion: n(goal,"check_version"), factSignature:signature({factSignature,activeWithOwner,reviewOwed,canAdmitReview,blockedNextStep,hasUnsynthesizedDelivery,canSynthesize,canFinalize,continuationExhausted,continuationDecisionOwed,canRequestContinuation,reviewSettlementPending}), businessSignature,
    budgets: { noProgress: n(goal,"no_progress_count"),inspectionFailures: n(goal,"check_failure_count") },
    businessChanged: isCurrentGoalBusinessSignature(goal.business_signature) && goal.business_signature !== businessSignature,
    healthyExecution, partnerHealthyExecution, legitimateBackoff, ...(facts.idleSince===undefined ? {} : { idleSince:facts.idleSince }),
    ...(typeof pending?.turn_retry_at==='string' && pending.turn_retry_at>now && !legitimateBackoff && !isTerminalTurnFailure(text(pending.turn_failure_reason_code)??'') ? {invalidRetryInputId:String(pending.input_id)} : {}),
    hasKnownNextStep:continuationDecisionOwed || reviewSettlementPending,...(blockedNextStep===undefined ? {} : {blockedNextStep}),stateContradiction:unwitnessedDispatch,canSynthesize,canAdmitReview,canFinalize,canRequestContinuation,
    hasUnsynthesizedDelivery,
    hasPendingInput: hasQueue,hasPendingInterjections:typeof goal.interjection_watermark==='number',hasQueuedInterjectionInspection:queuedInterjections, needsInspection: n(work,"active")>0 && (typeof goal.pending_inspection_signature==='string'
      || typeof goal.business_signature==='string' && goal.business_signature!==businessSignature
      || goal.business_signature===null && n(work,'failed')>0 && goal.inspected_business_signature!==businessSignature),
    facts };
}

export function queryGoalLifecycle(db: DatabaseSync, goalId: string, now: string): GoalLifecycleDecision | undefined {
  const observation = loadGoalObservation(db,goalId,now);
  return observation === undefined ? undefined : reduceGoalLifecycle(observation.facts);
}

export function queryActiveGoalLifecycle(db: DatabaseSync, goalId: string, now: string): GoalLifecycleDecision | undefined {
  const enabled = db.prepare("SELECT 1 FROM joi_goal_liveness WHERE goal_input_id=? AND authority='LIVENESS'").get(goalId);
  return enabled === undefined ? undefined : queryGoalLifecycle(db,goalId,now);
}

export function goalLifecycleDto(decision: GoalLifecycleDecision): JoiGoalLifecycleDto {
  const { homeStatus: _home, progressState: _progress, ...dto } = decision;
  void _home;
  void _progress;
  return dto;
}
