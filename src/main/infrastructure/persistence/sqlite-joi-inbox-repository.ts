import type { ChatDispatch } from "../../application/ports/desktop-chat.js";
import { adoptGroupMail, linkMailTask } from "./sqlite-mailbox-commands.js";
import {existing as chatReceipt,insertReceipt,receiptConflict} from "./sqlite-chat-receipts.js";
/* SQLite is synchronous by design; this adapter keeps the async port shape. */
/* eslint-disable @typescript-eslint/require-await */
import { enqueueBranchReview } from "./sqlite-joi-leader-store.js";
import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

import type { JoiInboxRecord, JoiInboxRepository, JoiInboxStatus } from "../../application/ports/joi-inbox.js";
import type { JoiCoordinatorStore, JoiPendingInput } from "../../application/ports/joi-coordinator.js";
import type { Clock } from "../../application/ports/runtime-store.js";
import type { GoalInspectionCapacityReader } from "../../application/ports/goal-liveness.js";
import type { JoiActivityDto, WorkbenchProposalDto } from "../../../shared/joi.js";
import { needsWorkbenchChoice, parseWorkbenchProposal } from "../../../shared/workbench-choice.js";
import { DomainError } from "../../domain/errors.js";
import { assertCurrentRequirements, hasOnlyInitialRequirementSource, requiresWorkBackedAcceptance } from "../../domain/work/goal-requirements.js";
import { assessGoalSynthesis, hasCurrentGoalSynthesisCoverage, buildGoalSynthesisState, readStoredSynthesisState, loadGoalGapFocus } from "./sqlite-goal-synthesis-state.js";
import { assertMaterialContinuationDraft, synthesisFogIds, type GoalSynthesisDraft, type GoalSynthesisOutcome } from "../../domain/work/goal-synthesis-state.js";
import { normalizeCompletionSummary } from "../../application/partners/agent-conversation-presentation.js";
import { recordGoalDelivery } from "./sqlite-goal-completion.js";
import { ensureGoalAcceptanceQuestion, goalAcceptanceObligations, isGoalAcceptanceQuestionId } from "./sqlite-goal-acceptance.js";
import { retireSupersededReviews } from "./sqlite-joi-harness-review-identity.js";
import { readGoalClosureFacts } from "./sqlite-goal-closure-facts.js";
import type { JoiInputCompletion } from "../../application/ports/joi-coordinator.js";
import { normalizeJoiFailureReasonCode } from "../../application/joi/joi-input-failure.js";
import { cascadeDependencyCancellation } from "./sqlite-work-dependency-cascade.js";
import { closeHistoricalReviewInTransaction } from "./sqlite-joi-harness-review-closure.js";
import { prepareHistoricalReviewRecovery } from "./sqlite-joi-historical-review.js";
import { harnessReviewInputIdSql, harnessReviewResultRevision } from "./sqlite-joi-harness-review-identity.js";
import { composeReviewBody } from "../../application/joi/joi-harness-review-body.js";
import { consumeSupersededGoalSynthesis, enqueueGoalResultSynthesis } from "./sqlite-goal-result-synthesis.js";
import { consumeSatisfiedRequirementsReviews, enqueueGoalRequirementsReview } from "./sqlite-goal-requirements-review.js";
import { lastTurnStall, loadJoiGoalContext } from "./sqlite-joi-goal-context.js";
import { coverageSynthesisSql, goalSynthesisInstruction, loadGoalSynthesisContext } from "./sqlite-goal-result-synthesis.js";
import { appendGoalRequirementSource, assertGoalRequirementsReady, goalRequirementsCurrentSql } from "./sqlite-goal-requirements-repository.js";
import { applyReplyHistoryCorrections, markReplyAsExecution, consumeGoalReplyInput, fullGoalDisplayText } from "./sqlite-goal-requirement-history.js";
import { GOAL_SOURCE_PAGE_CHARS } from "../../application/ports/goal-requirements.js";
import { loadGoalRequirements, pendingDesktopReply } from "./sqlite-goal-requirements.js";
import { clearJoiTurnRetryState, joiTurnRetryState } from "./sqlite-joi-turn-retry-state.js";
import { settleInterruptedJoiPlanning } from "./sqlite-joi-planning-failure.js";
import { nextGoalReopenTime } from "./sqlite-goal-reopen-time.js";
import { assertRecoveryPostcondition, rebaseRecoveryAtClaim } from "./sqlite-joi-intent-completion.js";
import { assertGoalTurnCurrent, GOAL_UNSETTLED_TURN_SQL } from "./sqlite-goal-execution-guard.js";
import { assertGoalTurnClaim } from "./sqlite-goal-turn-claim.js";
import type { GoalIntentKind } from "../../domain/work/goal-lifecycle.js";
import { enqueueUserQuestionInTransaction, answerUserQuestionInTransaction, listUserQuestionsInTransaction, activateUserQuestionInTransaction } from "./sqlite-user-question-store.js";
import { normalizeUserQuestion, normalizeUserQuestionPrompt } from "../../application/joi/user-question-service.js";
import { consumeObsoletePartnerAnswerReview, enqueuePartnerAnswerReview, pendingPartnerAnswers } from "./sqlite-partner-answer-review.js";
import { GOAL_SYNTHESIS_WAITING_FOR_RESULTS_SQL, STALE_GOAL_SYNTHESIS_SQL, UNSYNTHESIZED_PARTNER_RESULT_SQL, joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import { queryGoalLifecycle } from "./sqlite-goal-lifecycle.js";
import {bindFiles,matchesSourceFiles} from "./sqlite-chat-attachments.js";
import type { GoalSupplementOptions,InterjectionTarget, JoiRetryOptions } from "../../../shared/joi.js";
import { claimInterjectionReview, deferInterjectionTurn, findInterjection, listGoalInterjections, pendingInterjections, pendingInterjectionsSql, releaseIncompleteInterjectionDecision } from "./sqlite-goal-interjections.js";
import type { UserQuestionRecord } from "../../application/ports/user-questions.js";
import type { UserQuestionPrompt } from "../../../shared/user-questions.js";

interface TransactionalDatabase {
  transaction<T>(operation: (database: DatabaseSync) => T): T;
}

type Row = Record<string, unknown>;

const HANDOFF_RESULT_REQUIRED = "goal_handoff_result_required";

/** A delivered instruction is not evidence that its requested external action happened. */
function commitBlockedGoalHandoff(connection: DatabaseSync, inputId: string, completion: JoiInputCompletion | undefined, now: string): void {
  if (!inputId.startsWith("joi_goal_resume:goal:") || completion?.committedByTool !== true || completion.outcome !== "DIRECT_ANSWER") return;
  const summary = normalizeCompletionSummary(completion.completionSummary);
  if (!summary) return;
  const candidate = connection.prepare(`SELECT g.input_id AS goal_id, gate.question_version, owner.input_id AS owner_id
    FROM joi_inbox_messages resume
    JOIN joi_inbox_messages g ON g.input_id=resume.goal_input_id
    JOIN joi_goal_execution_gates gate ON gate.goal_input_id=g.input_id AND gate.resume_input_id=resume.input_id AND gate.status='OPEN'
    LEFT JOIN user_questions q ON q.question_id=gate.question_id AND q.version=gate.question_version
      AND q.scope_kind='GOAL' AND q.scope_id=g.input_id AND q.status='ANSWERED' AND q.delivery='DELIVERED'
    LEFT JOIN joi_inbox_messages owner ON owner.input_id=q.owner_id AND owner.goal_input_id=g.input_id AND owner.status='PENDING'
      AND owner.canceled_at IS NULL AND owner.failed_at IS NULL AND owner.dismissed_at IS NULL
    LEFT JOIN joi_goal_intents intent ON intent.input_id=owner.input_id AND intent.goal_input_id=g.input_id
      AND intent.kind='RECONCILE' AND intent.status='COMPLETED' AND intent.receipt_kind='USER_GATE_CREATED'
    JOIN joi_goal_liveness l ON l.goal_input_id=g.input_id
    JOIN joi_goal_result_sets rs ON rs.original_input_id=g.input_id AND rs.revision=rs.synthesized_revision
    JOIN joi_current_goal_outcomes o ON o.input_id=g.input_id AND o.result_revision=rs.revision AND o.disposition='BLOCKED'
    WHERE resume.input_id=? AND g.status='CONSUMED' AND g.clarification_reason_code IS NULL
      AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
      AND o.completed_at>=COALESCE(g.reopened_at,g.created_at)
      AND (gate.reason_code=? OR (l.epoch=intent.epoch AND owner.input_id GLOB ('joi_stability:blocked-next-step:'||g.input_id||':*')))
      AND NOT EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=g.input_id AND w.status NOT IN ('COMPLETED','FAILED','CANCELED'))
      AND NOT EXISTS(SELECT 1 FROM work_items w JOIN partner_result_events e ON e.work_id=w.work_id
        JOIN work_results r ON r.run_id=e.run_id AND r.status=e.status WHERE w.input_id=g.input_id AND ${UNSYNTHESIZED_PARTNER_RESULT_SQL})
      AND NOT EXISTS(SELECT 1 FROM joi_inbox_messages i WHERE i.goal_input_id=g.input_id AND i.input_id<>resume.input_id AND i.input_id<>COALESCE(owner.input_id,'')
        AND i.status IN ('PENDING','ROUTED','CLARIFICATION_REQUIRED') AND i.canceled_at IS NULL AND i.failed_at IS NULL AND i.dismissed_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM user_questions other WHERE other.scope_kind='GOAL' AND other.scope_id=g.input_id AND other.status IN ('ACTIVE','QUEUED'))
      AND NOT EXISTS(SELECT 1 FROM joi_user_action_requests a WHERE a.input_id=g.input_id AND a.status IN ('OPEN','RESOLVED'))`).get(inputId,HANDOFF_RESULT_REQUIRED);
  if (typeof candidate?.goal_id !== "string" || typeof candidate.question_version !== "number") return;
  const goalId = candidate.goal_id;
  const latestQuestion = connection.prepare("SELECT MAX(version) AS version FROM user_questions WHERE scope_kind='GOAL' AND scope_id=?").get(goalId);
  const version = Math.max(candidate.question_version,Number(latestQuestion?.version ?? 0)) + 1;
  const prompt = summary + "\n\n请反馈实际执行结果（成功、失败、无法执行或调整范围）。未验证前不会视为完成。";
  if (typeof candidate.owner_id === "string") {
    connection.prepare(`UPDATE joi_inbox_messages SET status='CONSUMED',updated_at=? WHERE input_id=? AND status='PENDING'`).run(now,candidate.owner_id);
  }
  connection.prepare(`UPDATE joi_inbox_messages SET status='CLARIFICATION_REQUIRED',clarification_reason_code=?,clarification_prompt=?,updated_at=? WHERE input_id=?`)
    .run(HANDOFF_RESULT_REQUIRED,prompt,now,goalId);
  connection.prepare(`UPDATE joi_goal_execution_gates SET status='WAITING_INPUT',reason_code=?,question_id=?,question_version=?,resume_input_id=NULL,answered_at=NULL,created_at=?,updated_at=?
    WHERE goal_input_id=? AND status='OPEN' AND resume_input_id=?`).run(HANDOFF_RESULT_REQUIRED,`goal_question:${goalId}:v${String(version)}`,version,now,now,goalId,inputId);
  connection.prepare("UPDATE joi_goal_liveness SET next_check_at=NULL WHERE goal_input_id=?").run(goalId);
}

function goalQuestions(connection: DatabaseSync, goalId: string): UserQuestionRecord[] {
  return listUserQuestionsInTransaction(connection, { kind: "GOAL", id: goalId });
}

function focusedPartnerQuestionReview(connection: DatabaseSync, goalId: string, inputId: string): JoiPendingInput["partnerQuestionReview"] {
  const row = connection.prepare(`SELECT gate.question_id, action.action_id, action.work_id
    FROM joi_goal_execution_gates gate
    JOIN user_questions q ON q.question_id = gate.question_id AND q.version = gate.question_version
      AND q.scope_kind = 'GOAL' AND q.scope_id = gate.goal_input_id AND q.status = 'ANSWERED' AND q.delivery = 'DELIVERED'
    JOIN joi_user_action_requests action ON action.action_id = json_extract(q.payload_json, '$.actionId')
      AND action.input_id = gate.goal_input_id AND action.kind = 'PARTNER_QUESTION'
      AND action.status = 'RESOLVED' AND action.decision = 'RESUME'
    JOIN partner_runs run ON run.run_id = action.run_id AND run.work_id = action.work_id
      AND run.kind = 'LOCAL_PI' AND run.status = 'WAITING_INPUT'
    JOIN work_items w ON w.work_id = action.work_id AND w.input_id = gate.goal_input_id AND w.status = 'WAITING'
    WHERE gate.goal_input_id = ? AND gate.resume_input_id = ? AND gate.status = 'REVIEWING'
      AND NOT EXISTS (SELECT 1 FROM work_items other WHERE other.input_id = gate.goal_input_id AND other.work_id <> w.work_id
        AND other.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))
      AND NOT EXISTS (SELECT 1 FROM joi_user_action_requests other WHERE other.input_id = gate.goal_input_id
        AND other.action_id <> action.action_id AND other.status IN ('OPEN', 'RESOLVED'))`).get(goalId, inputId);
  if (typeof row?.action_id !== "string" || typeof row.work_id !== "string") return undefined;
  const question = goalQuestions(connection, goalId).find(item => item.questionId === row.question_id);
  const answer = question?.answer;
  if (question === undefined || answer === undefined || answer.selectedOptionIds.length === 0 || answer.source === "TIMEOUT_DEFAULT") return undefined;
  const labels = question.options.filter(option => answer.selectedOptionIds.includes(option.id)).map(option => option.label);
  if (labels.length !== answer.selectedOptionIds.length || labels.join("；") !== answer.text) return undefined;
  return { actionId: row.action_id, workId: row.work_id };
}

function retireGoalQuestions(connection: DatabaseSync, goalId: string, status: "CANCELED" | "SUPERSEDED"): void {
  connection.prepare(`UPDATE user_questions SET status = ?, expires_at = NULL,
    payload_json = json_remove(json_set(payload_json, '$.status', ?), '$.expiresAt')
    WHERE scope_kind = 'GOAL' AND scope_id = ? AND status IN ('ACTIVE','QUEUED')`).run(status, status, goalId);
  if (status === "CANCELED") connection.prepare(`UPDATE user_questions SET delivery = 'INTERRUPTED',
    payload_json = json_set(payload_json, '$.delivery', 'INTERRUPTED')
    WHERE scope_kind = 'GOAL' AND scope_id = ? AND status = 'ANSWERED' AND delivery = 'PENDING'`).run(goalId);
}

/** Lazy upgrade preserves the old gate/action identity; activation starts a fresh deadline. */
function importLegacyGoalQuestions(connection: DatabaseSync, now: string, goalId?: string): void {
  const rows = connection.prepare(`SELECT i.input_id, i.clarification_prompt, gate.question_id, gate.question_version,
      action.action_id, action.run_id, action.work_id
    FROM joi_inbox_messages i LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.input_id
    LEFT JOIN joi_user_action_requests action ON action.input_id = i.input_id AND action.status = 'OPEN' AND action.kind = 'PARTNER_QUESTION'
    WHERE i.status = 'CLARIFICATION_REQUIRED' AND i.canceled_at IS NULL AND i.dismissed_at IS NULL AND i.failed_at IS NULL
      AND (? IS NULL OR i.input_id = ?)
      AND (i.clarification_reason_code = 'question_required' OR action.action_id IS NOT NULL)
      AND (gate.status IS NULL OR gate.status = 'WAITING_INPUT')
      AND NOT EXISTS (SELECT 1 FROM user_questions q WHERE q.scope_kind = 'GOAL' AND q.scope_id = i.input_id
        AND (q.status IN ('ACTIVE','QUEUED') OR q.question_id = gate.question_id))`).all(goalId ?? null,goalId ?? null);
  for (const row of rows) {
    const goalId = String(row.input_id);
    const version = typeof row.question_version === "number" ? row.question_version : 1;
    const record = normalizeUserQuestion({ questionId: typeof row.question_id === "string" ? row.question_id : `legacy_question:${goalId}`,
      scope: { kind: "GOAL", id: goalId }, ownerId: goalId, sourceName: "Joi",
      question: typeof row.clarification_prompt === "string" && row.clarification_prompt.trim() ? row.clarification_prompt : "搭档正在等待你的回答。",
      ...(typeof row.action_id === "string" ? { actionId: row.action_id, runId: String(row.run_id), workId: String(row.work_id) } : {}),
    }, now);
    const saved = enqueueUserQuestionInTransaction(connection, { ...record, version }, now);
    projectActiveGoalQuestion(connection, saved, now);
  }
}

/** Revoke questions owned by canceled Work before advancing the goal's question gate. */
export function retireCanceledWorkQuestionsInTransaction(connection: DatabaseSync, workId: string, now: string): void {
  const work = connection.prepare("SELECT input_id FROM work_items WHERE work_id = ?").get(workId);
  if (typeof work?.input_id !== "string") return;
  const goalId = work.input_id;
  importLegacyGoalQuestions(connection,now,goalId);
  const canceled = connection.prepare(`UPDATE user_questions SET status = 'CANCELED', expires_at = NULL,
    payload_json = json_remove(json_set(payload_json, '$.status', 'CANCELED'), '$.expiresAt')
    WHERE scope_kind = 'GOAL' AND scope_id = ? AND delivery = 'PENDING'
      AND status IN ('ACTIVE','QUEUED','ANSWERED') AND EXISTS (SELECT 1 FROM work_items w
        WHERE w.work_id = json_extract(user_questions.payload_json, '$.workId') AND w.status = 'CANCELED')`).run(goalId);
  connection.prepare(`UPDATE joi_user_action_requests SET status = 'CANCELED', updated_at = ?
    WHERE input_id = ? AND kind = 'PARTNER_QUESTION' AND status IN ('OPEN','RESOLVED')
      AND EXISTS (SELECT 1 FROM work_items w WHERE w.work_id = joi_user_action_requests.work_id AND w.status = 'CANCELED')`).run(now,goalId);
  if (canceled.changes === 0) return;
  const gate = connection.prepare(`SELECT g.question_id, g.question_version
    FROM joi_goal_execution_gates g JOIN joi_inbox_messages i ON i.input_id = g.goal_input_id
    WHERE i.input_id = ? AND i.status = 'CLARIFICATION_REQUIRED' AND i.canceled_at IS NULL
      AND i.dismissed_at IS NULL AND i.failed_at IS NULL
      AND g.status = 'WAITING_INPUT' AND g.reason_code = 'question_required'`).get(goalId);
  if (typeof gate?.question_id !== "string" || typeof gate.question_version !== "number") return;
  if (activateQueuedGoalQuestion(connection,goalId,now) !== null) return;
  const pendingAnswer = goalQuestions(connection,goalId).find(item => item.status === "ANSWERED" && item.delivery === "PENDING");
  if (pendingAnswer !== undefined) {
    applyAnsweredGoalQuestionInTransaction(connection,pendingAnswer.questionId,now);
    return;
  }
  const resumed = clarifyJoiInputInTransaction(connection,goalId,{
    expectedQuestionId:gate.question_id,expectedQuestionVersion:gate.question_version,
  },now,"WORK_QUESTION_WITHDRAWN");
  if (resumed === null) throw new Error("goal_question_projection_conflict");
}

export function enqueueGoalQuestionInTransaction(connection: DatabaseSync, input: {
  inputId: string; prompt: string; question?: UserQuestionPrompt & { toolCallId?: string };
  action?: { actionId: string; workId: string; runId: string };
}, now: string): UserQuestionRecord | undefined {
  const source = connection.prepare(`SELECT goal.input_id FROM joi_inbox_messages source
    JOIN joi_inbox_messages goal ON goal.input_id = COALESCE(source.goal_input_id, source.input_id)
    WHERE source.input_id = ? AND goal.canceled_at IS NULL AND goal.dismissed_at IS NULL AND goal.failed_at IS NULL`).get(input.inputId);
  if (typeof source?.input_id !== "string") return;
  const goalId = source.input_id;
  const { action, question } = input;
  // Revalidate the exact Work/run at the result commit, not at the earlier model return.
  if (action !== undefined && connection.prepare(`SELECT 1 FROM partner_runs run
    JOIN work_items w ON w.work_id = run.work_id
    JOIN dispatch_attempts attempt ON attempt.dispatch_attempt_id = run.dispatch_attempt_id
    WHERE run.run_id = ? AND w.work_id = ? AND w.input_id = ? AND w.status NOT IN ('CANCELED','COMPLETED','FAILED')
      AND run.status IN ('RUNNING','WAITING_INPUT') AND attempt.status IN ('RUNNING','WAITING_INPUT')
      AND attempt.dispatch_attempt_id = (SELECT a.dispatch_attempt_id FROM dispatch_attempts a WHERE a.work_id = w.work_id
        ORDER BY a.created_at DESC, a.dispatch_attempt_id DESC LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM work_results r WHERE r.run_id = run.run_id AND r.is_authoritative = 1
        AND r.status IN ('COMPLETED','FAILED','UNKNOWN'))`).get(action.runId,action.workId,goalId) === undefined) return;
  importLegacyGoalQuestions(connection, now);
  const queue = goalQuestions(connection, goalId);
  if (queue.some(item => action !== undefined ? item.actionId === action.actionId
    : question?.toolCallId !== undefined ? item.toolCallId === question.toolCallId
      : item.ownerId === input.inputId && item.question === input.prompt && ["ACTIVE", "QUEUED"].includes(item.status))) return;
  const gateVersion = connection.prepare("SELECT question_version, status, reason_code FROM joi_goal_execution_gates WHERE goal_input_id = ?").get(goalId);
  const independentChoice = gateVersion?.status === "WAITING_INPUT" && gateVersion.reason_code !== "question_required"
    || connection.prepare("SELECT 1 FROM joi_user_action_requests WHERE input_id = ? AND status = 'OPEN' AND kind <> 'PARTNER_QUESTION'").get(goalId) !== undefined;
  const version = Math.max(Number(gateVersion?.question_version ?? 0), ...queue.map(item => item.version)) + 1;
  const saved = enqueueUserQuestionInTransaction(connection, { ...normalizeUserQuestion({
    ...question, question: input.prompt, questionId: `goal_question:${goalId}:v${String(version)}`,
    scope: { kind: "GOAL", id: goalId }, ownerId: input.inputId, sourceName: action === undefined ? "Joi" : "搭档",
    ...(action === undefined ? {} : { actionId: action.actionId, workId: action.workId, runId: action.runId }),
  }, now), version }, now, !independentChoice);
  projectActiveGoalQuestion(connection, saved, now);
  return saved;
}

function activateQueuedGoalQuestion(connection: DatabaseSync, goalId: string, now: string): JoiInboxRecord | null {
  activateUserQuestionInTransaction(connection, { kind: "GOAL", id: goalId }, now);
  const active = goalQuestions(connection, goalId).find(question => question.status === "ACTIVE");
  if (active === undefined) return null;
  projectActiveGoalQuestion(connection, active, now);
  const row = connection.prepare(`SELECT i.*, gate.question_id, gate.question_version FROM joi_inbox_messages i
    JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.input_id WHERE i.input_id = ?`).get(goalId);
  return row === undefined ? null : mapRow(row);
}

function projectActiveGoalQuestion(connection: DatabaseSync, question: UserQuestionRecord, now: string): void {
  if (question.status !== "ACTIVE") return;
  const goalId = question.scope.id;
  connection.prepare(`UPDATE joi_inbox_messages SET status = 'CLARIFICATION_REQUIRED', clarification_reason_code = 'question_required',
    clarification_prompt = ?, workbench_proposal_json = NULL, updated_at = ? WHERE input_id = ?`).run(question.question, now, goalId);
  connection.prepare(`INSERT INTO joi_goal_execution_gates
    (goal_input_id, question_id, question_version, status, reason_code, created_at, updated_at)
    VALUES (?, ?, ?, 'WAITING_INPUT', 'question_required', ?, ?)
    ON CONFLICT(goal_input_id) DO UPDATE SET question_id = excluded.question_id, question_version = excluded.question_version,
      status = 'WAITING_INPUT', reason_code = excluded.reason_code, resume_input_id = NULL, answered_at = NULL, updated_at = excluded.updated_at`)
    .run(goalId, question.questionId, question.version, now, now);
  // A queue answer may have committed just before its callback. Retire that exact old
  // projection before installing the next ACTIVE action; never swallow a unique conflict.
  connection.prepare(`UPDATE joi_user_action_requests SET status = 'RESOLVED', decision = 'RESUME',
    resolved_at = COALESCE(resolved_at, ?), updated_at = ?
    WHERE input_id = ? AND status = 'OPEN' AND kind = 'PARTNER_QUESTION'
      AND EXISTS (SELECT 1 FROM user_questions q WHERE q.scope_kind = 'GOAL' AND q.scope_id = ?
        AND q.status = 'ANSWERED' AND json_extract(q.payload_json, '$.actionId') = joi_user_action_requests.action_id)`)
    .run(now,now,goalId,goalId);
  if (question.actionId !== undefined) {
    connection.prepare(`INSERT INTO joi_user_action_requests
      (action_id,input_id,work_id,run_id,kind,status,reason_code,prompt,created_at,updated_at)
      VALUES (?,?,?,?,'PARTNER_QUESTION','OPEN','question_required',?,?,?) ON CONFLICT(action_id) DO NOTHING`)
      .run(question.actionId,goalId,question.workId ?? null,question.runId ?? null,question.question,question.createdAt,now);
  }
  connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
    WHERE goal_input_id = ? AND input_id LIKE 'joi_goal_resume:goal:%' AND status = 'PENDING'`).run(now,goalId);
}

/** All successful review paths check the current acceptance obligations; a human approval becomes a real user gate. */
export function admitGoalAcceptance(connection: DatabaseSync, goalId: string, now: string): boolean {
  if (goalAcceptanceObligations(connection, goalId).satisfied) return true;
  const question = ensureGoalAcceptanceQuestion(connection, goalId, now);
  if (question !== undefined) projectActiveGoalQuestion(connection, question, now);
  return false;
}

/**
 * How long a run may go without a heartbeat before its owner is presumed gone. The dispatch
 * actor beats every 30 seconds while a run is in flight, so this is ten missed beats: long
 * enough that a busy or briefly stalled process is never mistaken for a dead one, short enough
 * that a goal stranded by a crash becomes actionable in minutes rather than never.
 */
const REVIEW_RECOVERY_HEARTBEAT_STALE_MILLIS = 5 * 60_000;
/**
 * How long a goal-derived Turn may go without progress before it stops holding back the repair.
 * Turns have no heartbeat, only `updated_at`, and the task actor already aborts a stalled Turn
 * after 15 minutes — staying above that keeps this from racing the abort it depends on.
 */
const REVIEW_RECOVERY_TURN_STALE_MILLIS = 20 * 60_000;

function revokeGoalChildInputs(connection: DatabaseSync, goalInputId: string, canceledAt: string, now: string): void {
  connection.prepare(`UPDATE joi_inbox_messages
    SET status = 'CONSUMED', canceled_at = COALESCE(canceled_at, ?),
      clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?
    WHERE goal_input_id = ? AND status IN ('PENDING','ROUTED','CLARIFICATION_REQUIRED')`).run(canceledAt, now, goalInputId);
}

function cancelQueuedWork(connection: DatabaseSync, inputId: string, now: string): void {
  connection.prepare("UPDATE joi_goal_reply_work SET withdrawn=1 WHERE goal_input_id=? AND work_id IS NULL").run(inputId);
  retireGoalQuestions(connection, inputId, "CANCELED");
  connection.prepare(`UPDATE joi_user_action_requests
    SET status = 'CANCELED', updated_at = ? WHERE input_id = ? AND status IN ('OPEN', 'RESOLVED')`).run(now, inputId);
  // Hard cancel: in-flight work is revoked too. Its run is aborted by the dispatch actor
  // on a later tick; the terminal rows here make any late settle non-authoritative
  // (work_results.record treats a CANCELED work as late) and unclaimable.
  const queuedWorkIds = (connection.prepare(`SELECT work_id FROM work_items
    WHERE input_id = ? AND status IN ('PLANNED', 'READY', 'RUNNING', 'WAITING')`).all(inputId) as { work_id?: unknown }[])
    .map((row) => String(row.work_id));
  connection.prepare(`UPDATE work_items SET status = 'CANCELED', updated_at = ?
    WHERE input_id = ? AND status IN ('PLANNED', 'READY', 'RUNNING', 'WAITING')`).run(now, inputId);
  // Successors of the canceled Works (possibly owned by other inputs) must not run either.
  for (const workId of queuedWorkIds) {
    cascadeDependencyCancellation(connection, { cancelReason: "input_canceled", now, workId });
  }
  // A canceled queued attempt must not remain claimable by a later AgentActor tick.
  connection.prepare(`UPDATE dispatch_attempts SET status = 'FAILED', updated_at = ?
    WHERE work_id IN (SELECT work_id FROM work_items WHERE input_id = ? AND status = 'CANCELED')
      AND status NOT IN ('COMPLETED', 'FAILED', 'UNKNOWN')`).run(now, inputId);
  connection.prepare(`UPDATE outbox SET status = 'DONE', claim_owner = NULL, claim_until = NULL
    WHERE outbox_id IN (
      SELECT a.outbox_id FROM dispatch_attempts a
      JOIN work_items w ON w.work_id = a.work_id
      WHERE w.input_id = ? AND w.status = 'CANCELED' AND a.outbox_id IS NOT NULL
    ) AND status IN ('PENDING', 'CLAIMED')`).run(inputId);
  connection.prepare(`UPDATE partner_runs SET status = 'FAILED', updated_at = ?
    WHERE status IN ('RUNNING', 'WAITING_INPUT', 'WAITING_AUTH') AND work_id IN (
      SELECT work_id FROM work_items WHERE input_id = ? AND status = 'CANCELED')`).run(now, inputId);
  connection.prepare(`UPDATE dispatch_attempts SET status = 'FAILED', updated_at = ?
    WHERE status IN ('WAITING_INPUT', 'WAITING_AUTH') AND work_id IN (
      SELECT work_id FROM work_items WHERE input_id = ? AND status = 'CANCELED')`).run(now, inputId);
  connection.prepare(`DELETE FROM workspace_write_waiters WHERE work_id IN (SELECT work_id FROM work_items WHERE input_id = ? AND status = 'CANCELED')`).run(inputId);
  connection.prepare(`DELETE FROM workspace_leases WHERE work_id IN (
    SELECT a.work_id FROM local_work_execution e JOIN dispatch_attempts a ON a.dispatch_attempt_id = e.dispatch_attempt_id
    JOIN work_items w ON w.work_id = a.work_id WHERE w.input_id = ? AND e.phase = 'WRITE_QUEUED')`).run(inputId);
  connection.prepare(`UPDATE partner_instances SET status = 'DISPOSED', disposal_reason = 'work_canceled', disposed_at = ?, last_used_at = ?
    WHERE status = 'SUSPENDED' AND instance_id IN (SELECT a.instance_id FROM dispatch_attempts a JOIN work_items w ON w.work_id = a.work_id WHERE w.input_id = ?)`).run(now, now, inputId);
  connection.prepare(`UPDATE outbox SET status = 'DONE', claim_owner = NULL, claim_until = NULL WHERE kind = 'partner.continue'
    AND json_extract(payload_json, '$.workId') IN (SELECT work_id FROM work_items WHERE input_id = ? AND status = 'CANCELED')`).run(inputId);
  connection.prepare(`DELETE FROM local_work_execution WHERE phase IN ('READ_QUEUED','WRITE_QUEUED')
    AND dispatch_attempt_id IN (SELECT a.dispatch_attempt_id FROM dispatch_attempts a JOIN work_items w ON w.work_id = a.work_id WHERE w.input_id = ?)`).run(inputId);
  revokeGoalChildInputs(connection, inputId, now, now);
}

/**
 * A revoked goal has no future review or continuation, so its map must close in the same
 * transaction that revokes it. Leaving the map ACTIVE is not merely untidy: the evolution evidence
 * scan requires no ACTIVE map, so the goal's outcome — including the verification failures that are
 * the entire point of the signal — stays invisible forever, and the home feed keeps advertising
 * recoverable failures on work nobody will ever resume. Neither the review nor the AUTO_CLEAR path
 * can rescue it, because both require a COMPLETED disposition, and trivial clear requires the goal
 * to have dispatched no work at all.
 *
 * `feedback_recorded_at` is stamped as well, so a revoked goal never surfaces as a completion
 * feedback candidate. Retry and goal continuation both re-ACTIVATE a CLEARED map, so reviving the
 * goal afterwards still works exactly as before.
 */
function prepareMapClear(connection: DatabaseSync) {
  return connection.prepare(`UPDATE joi_harness_maps
    SET status = 'CLEARED', cleared_at = COALESCE(cleared_at, ?),
        feedback_recorded_at = COALESCE(feedback_recorded_at, ?),
        revision = revision + 1, updated_at = ?
    WHERE goal_input_id = ? AND status = 'ACTIVE'`);
}

function clearRevokedGoalMap(connection: DatabaseSync, goalInputId: string, now: string): void {
  prepareMapClear(connection).run(now, now, now, goalInputId);
}

/**
 * A review is a derived input, so its successful Turn must close the goal map in
 * the same transaction that consumes the review row. The checks mirror the harness
 * store's clearMap guard and deliberately remain false when the review opened work
 * or left an unresolved path behind.
 */
function clearCompletedReviewMap(connection: DatabaseSync, goalInputId: string, turnId: string, now: string): boolean {
  const eligible = connection.prepare(`
    SELECT 1 FROM joi_harness_maps AS m
     WHERE m.goal_input_id = ? AND m.status = 'ACTIVE'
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
         JOIN joi_inbox_messages goal ON goal.input_id = rs.original_input_id
          WHERE rs.original_input_id = m.goal_input_id
            AND rs.revision > 0
            AND rs.synthesized_revision = rs.revision
            AND m.reviewed_revision = rs.revision
            AND ${goalRequirementsCurrentSql('m.goal_input_id', 'm.reviewed_requirements_revision')}
            AND o.disposition = 'COMPLETED'
            AND o.completed_at >= COALESCE(goal.reopened_at, goal.created_at)
       )`).get(goalInputId, turnId);
  if (eligible === undefined || !hasCurrentGoalSynthesisCoverage(connection,goalInputId) || readGoalClosureFacts(connection, goalInputId, { turnId }).pending
    || !admitGoalAcceptance(connection, goalInputId, now)) return false;
  return connection.prepare(`UPDATE joi_harness_maps SET status='CLEARED',cleared_at=?,revision=revision+1,updated_at=?
    WHERE goal_input_id=? AND status='ACTIVE'`).run(now,now,goalInputId).changes === 1;
}

function mapRow(row: Row): JoiInboxRecord {
  const inputId = row.input_id;
  const idempotencyKey = row.idempotency_key;
  const body = row.body;
  const status = row.status;
  const workbenchId = row.workbench_id;
  const archivedAt = row.archived_at;
  const canceledAt = row.canceled_at;
  const clarificationPrompt = row.clarification_prompt;
  const clarificationReasonCode = row.clarification_reason_code;
  const createdAt = row.created_at;
  const dismissedAt = row.dismissed_at;
  const failedAt = row.failed_at;
  const failureCount = row.failure_count;
  const failureExecutionStarted = row.failure_execution_started;
  const failureReasonCode = row.failure_reason_code;
  const updatedAt = row.updated_at;
  const automationRoutineId = row.automation_routine_id;
  const questionId = row.question_id;
  const questionVersion = row.question_version;
  if (typeof inputId !== "string" || typeof idempotencyKey !== "string" || typeof body !== "string"
    || typeof status !== "string" || typeof createdAt !== "string" || typeof updatedAt !== "string"
    || (workbenchId !== null && typeof workbenchId !== "string")
    || (archivedAt !== null && archivedAt !== undefined && typeof archivedAt !== "string")
    || (canceledAt !== null && canceledAt !== undefined && typeof canceledAt !== "string")
    || (clarificationPrompt !== null && clarificationPrompt !== undefined && typeof clarificationPrompt !== "string")
    || (clarificationReasonCode !== null && clarificationReasonCode !== undefined && typeof clarificationReasonCode !== "string")
    || (dismissedAt !== null && dismissedAt !== undefined && typeof dismissedAt !== "string")
    || (failedAt !== null && failedAt !== undefined && typeof failedAt !== "string")
    || (failureCount !== null && failureCount !== undefined && (typeof failureCount !== "number" || !Number.isInteger(failureCount) || failureCount < 1))
    || (failureExecutionStarted !== null && failureExecutionStarted !== undefined && failureExecutionStarted !== 0 && failureExecutionStarted !== 1)
    || (failureReasonCode !== null && failureReasonCode !== undefined && typeof failureReasonCode !== "string")
    || (automationRoutineId !== null && automationRoutineId !== undefined && typeof automationRoutineId !== "string")
    || (questionId !== null && questionId !== undefined && typeof questionId !== "string")
    || (questionVersion !== null && questionVersion !== undefined && (typeof questionVersion !== "number" || !Number.isInteger(questionVersion) || questionVersion < 1))) {
    throw new Error("joi_inbox_record_invalid");
  }
  const workbenchProposal = needsWorkbenchChoice(typeof clarificationReasonCode === "string" ? clarificationReasonCode : undefined) && row.status === "CLARIFICATION_REQUIRED"
    ? parseWorkbenchProposal(row.workbench_proposal_json) : undefined;
  return {
    ...(typeof workbenchId === "string" ? { workbenchId } : {}),
    ...(workbenchProposal === undefined ? {} : { workbenchProposal }),
    ...(typeof automationRoutineId === "string" ? { automationRoutineId } : {}),
    ...(typeof archivedAt === "string" ? { archivedAt } : {}),
    body,
    ...(typeof canceledAt === "string" ? { canceledAt } : {}),
    ...(typeof clarificationPrompt === "string" ? { clarificationPrompt } : {}),
    ...(typeof clarificationReasonCode === "string" ? { clarificationReasonCode } : {}),
    createdAt,
    ...(typeof dismissedAt === "string" ? { dismissedAt } : {}),
    ...(typeof failedAt === "string" ? { failedAt } : {}),
    ...(typeof failureCount === "number" ? { failureCount } : {}),
    ...(failureExecutionStarted === 0 || failureExecutionStarted === 1 ? { failureExecutionStarted: failureExecutionStarted === 1 } : {}),
    ...(typeof failureReasonCode === "string" ? { failureReasonCode: normalizeJoiFailureReasonCode(failureReasonCode) } : {}),
    idempotencyKey,
    inputId,
    ...(typeof questionId === "string" ? { questionId } : {}),
    ...(typeof questionVersion === "number" ? { questionVersion } : {}),
    status: status as JoiInboxStatus,
    updatedAt,
  };
}

export class SqliteJoiInboxRepository implements JoiInboxRepository, JoiCoordinatorStore {
  readonly #clock: Clock;

  constructor(private readonly database: TransactionalDatabase, clock?: Clock, private readonly capacity?: GoalInspectionCapacityReader) {
    this.#clock = clock ?? { now: () => new Date() };
  }

  async create(record: JoiInboxRecord, dispatch?:ChatDispatch): Promise<JoiInboxRecord> {
    return this.database.transaction((connection) => {
      const existing = connection.prepare("SELECT * FROM joi_inbox_messages WHERE idempotency_key = ?").get(record.idempotencyKey) as Row | undefined;
      if (existing !== undefined) {
        if (dispatch && chatReceipt(connection,dispatch.command)?.goalId!==existing.input_id) throw receiptConflict();
        return mapRow(existing);
      }
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, workbench_id, automation_routine_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        record.inputId, record.idempotencyKey, record.body, record.status, record.workbenchId ?? null, record.automationRoutineId ?? null, record.createdAt, record.updatedAt,
      );
      if (record.automationRoutineId === undefined) appendGoalRequirementSource(connection, record.inputId, record.body);
      bindFiles(connection,record.inputId,record.attachmentIds,null,dispatch?.mailJobId);
      if(dispatch){
        for(const sibling of dispatch.siblings??[]){
          connection.prepare(`INSERT INTO joi_inbox_messages
            (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES(?,?,?,'PENDING',?,?,?)`)
            .run(sibling.goalId,"delivery:"+sibling.goalId,sibling.body,record.workbenchId??null,record.createdAt,record.updatedAt);
          appendGoalRequirementSource(connection,sibling.goalId,sibling.body);
        }
        if (record.workbenchId) {
          if (dispatch.mailJobId) linkMailTask(connection,dispatch.mailJobId,record.inputId,record.workbenchId);
          else adoptGroupMail(connection,record.workbenchId,record.inputId);
        }
        insertReceipt(connection,dispatch.command,{...dispatch.message,kind:"dispatched",goalId:record.inputId},dispatch.siblings);
      }
      return record;
    });
  }

  async interject(input: GoalSupplementOptions & { goalInputId: string; interjectionId: string; idempotencyKey: string; text: string; target?: InterjectionTarget }) {
    return this.database.transaction(db => {
      const existing=findInterjection(db,input.goalInputId,input.idempotencyKey,input.text,input.target,input);
      if(existing!==undefined)return existing;
      const now=this.#clock.now().toISOString();
      const goal=db.prepare(`SELECT i.body,i.workbench_id,i.archived_at,i.dismissed_at,l.epoch,
        EXISTS(SELECT 1 FROM workbenches w WHERE w.workbench_id=i.workbench_id AND w.status='ACTIVE') AS bound
        FROM joi_inbox_messages i JOIN joi_goal_liveness l ON l.goal_input_id=i.input_id WHERE i.input_id=? AND ${joiUserGoalRootSql('i')}`).get(input.goalInputId);
      if(goal===undefined)throw new DomainError('goal_not_found','Goal was not found.');
      const lifecycle=queryGoalLifecycle(db,input.goalInputId,now);
      const paused=lifecycle?.policyClass==="PAUSED";
      if(goal.bound!==1 || goal.archived_at!==null || goal.dismissed_at!==null || lifecycle===undefined
        || ['FINISHED','WAITING_USER'].includes(lifecycle.policyClass) || paused!==!!input.whenPaused
        || (paused && db.prepare(`SELECT 1 FROM joi_goal_execution_gates WHERE goal_input_id=? AND status<>'OPEN'
             UNION ALL SELECT 1 FROM user_questions WHERE scope_id=? AND status='ACTIVE'`).get(input.goalInputId,input.goalInputId)))
        throw new DomainError('goal_interjection_unavailable','This goal is not accepting interjections.');
      if(db.prepare('SELECT 1 FROM joi_goal_requirement_sources WHERE goal_input_id=? LIMIT 1').get(input.goalInputId)===undefined)
        appendGoalRequirementSource(db,input.goalInputId,String(goal.body),'LEGACY');
      appendGoalRequirementSource(db,input.goalInputId,input.text,'USER',`interjection:${input.interjectionId}`);
      const source=db.prepare('SELECT source_revision FROM joi_goal_requirement_sources WHERE goal_input_id=? AND source_key=?').get(input.goalInputId,`interjection:${input.interjectionId}`);
      db.prepare(`INSERT INTO joi_goal_interjections(interjection_id,goal_input_id,accepted_epoch,source_revision,idempotency_key,accepted_at,on_resume) VALUES (?,?,?,?,?,?,?)`)
        .run(input.interjectionId,input.goalInputId,Number(goal.epoch),Number(source?.source_revision),input.idempotencyKey,now,paused?1:0);
      bindFiles(db,input.goalInputId,input.attachmentIds,Number(source?.source_revision));
      if (input.target) {
        const { partnerId, workId, runId } = input.target;
        const belongs = workId ? db.prepare(`SELECT 1 FROM work_items w JOIN dispatch_attempts a USING(work_id)
          JOIN partner_revisions r USING(partner_revision_id)
          LEFT JOIN partner_runs p USING(dispatch_attempt_id)
          WHERE w.input_id=? AND w.work_id=? AND r.partner_id=? AND (? IS NULL OR p.run_id=?)`)
          .get(input.goalInputId,workId,partnerId,runId ?? null,runId ?? null)
          : !runId && db.prepare(`SELECT 1 FROM desktop_groups d,json_each(d.partner_ids) p WHERE d.workbench_id=? AND p.value=?
              UNION ALL SELECT 1 FROM workbench_agent_sessions WHERE workbench_id=? AND partner_id=? AND dismissed_at IS NULL
              UNION ALL SELECT 1 FROM partner_instances WHERE workbench_id=? AND partner_id=? AND status<>'DISPOSED'`)
            .get(String(goal.workbench_id),partnerId,String(goal.workbench_id),partnerId,String(goal.workbench_id),partnerId);
        if (!belongs) throw new DomainError("chat_target_changed", "Choose the current member or work again.");
        db.prepare("INSERT INTO desktop_interjection_targets(interjection_id,partner_id,work_id,run_id) VALUES(?,?,?,?)")
          .run(input.interjectionId,partnerId,workId ?? null,runId ?? null);
      }
      if(!paused) db.prepare(`UPDATE joi_goal_liveness SET fact_revision=fact_revision+1,next_check_at=COALESCE(next_check_at,?),updated_at=? WHERE goal_input_id=?`)
        .run(new Date(Date.parse(now)+180_000).toISOString(),now,input.goalInputId);
      const receipt=findInterjection(db,input.goalInputId,input.idempotencyKey,input.text,input.target,input);
      if(receipt===undefined)throw new Error('goal_interjection_receipt_missing');
      return receipt;
    });
  }

  async listInterjections(goalInputId: string, page?: {limit?:number;cursor?:string}) {
    return this.database.transaction(db=>{
      if(db.prepare(`SELECT 1 FROM joi_inbox_messages i WHERE i.input_id=? AND ${joiUserGoalRootSql('i')}`).get(goalInputId)===undefined)
        throw new DomainError('goal_not_found','Goal was not found.');
      return listGoalInterjections(db,goalInputId,page);
    });
  }

  async list(): Promise<JoiInboxRecord[]> {
    return this.database.transaction((connection) => {
      importLegacyGoalQuestions(connection, this.#clock.now().toISOString());
      return connection.prepare(
      `SELECT i.*, gate.question_id, gate.question_version,
        CASE WHEN EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = i.input_id) THEN 1 ELSE 0 END AS failure_execution_started
        FROM joi_inbox_messages i
        LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id = COALESCE(i.goal_input_id, i.input_id)
        WHERE i.dismissed_at IS NULL ORDER BY i.created_at, i.input_id`,
    ).all().map((row) => mapRow(row as Row));
    });
  }

  async clarify(inputId: string, patch: { actionChoice?: "RESUME" | "CONTINUE" | "ACCEPT_CURRENT"; expectedQuestionId?: string; expectedQuestionVersion?: number; expectedReasonCode?: string; workbenchId?: string; text?: string }): Promise<JoiInboxRecord | null> {
    return this.database.transaction((connection) => clarifyJoiInputInTransaction(connection, inputId, patch, this.#clock.now().toISOString()));
  }

  async applyAnsweredGoalQuestion(questionId: string): Promise<JoiInboxRecord | null> {
    return this.database.transaction(connection => applyAnsweredGoalQuestionInTransaction(connection, questionId, this.#clock.now().toISOString()));
  }

  async cancel(inputId: string): Promise<JoiInboxRecord | null> {
    return this.database.transaction((connection) => {
      const row = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
      if (row === undefined) return null;
      const current = mapRow(row);
      const now = this.#clock.now().toISOString();
      if (current.status === "CONSUMED") {
        // A consumed goal can still hold live work or an in-flight turn: a partner may be
        // mid-run or paused with a question, a resume/review turn may still be looping,
        // or an ACTIVE map may be advancing. The home feed offers a cancel affordance on
        // every non-terminal card, so honor it: hard-cancel the goal's not-yet-final work
        // and pending child inputs (in-flight runs are aborted by their dispatch actors
        // and converge as non-authoritative late results); otherwise a looping summary
        // turn would keep invoking partners with no way to stop it.
        if (current.dismissedAt !== undefined || current.canceledAt !== undefined || current.failedAt !== undefined) return null;
        const live = connection.prepare(`SELECT 1 AS hit FROM (
            SELECT 1 FROM work_items
              WHERE input_id = ? AND status IN ('PLANNED', 'READY', 'RUNNING', 'WAITING')
            UNION ALL
            SELECT 1 FROM joi_harness_maps
              WHERE goal_input_id = ? AND status = 'ACTIVE'
            UNION ALL
            SELECT 1 FROM joi_turns live
              JOIN joi_inbox_messages source ON source.input_id = live.input_id
              WHERE live.status IN ('PENDING', 'RUNNING', 'WAITING')
                AND COALESCE(source.goal_input_id, source.input_id) = ?
          ) LIMIT 1`).get(inputId, inputId, inputId);
        if (live === undefined) return null;
        const result = connection.prepare(`UPDATE joi_inbox_messages
          SET canceled_at = ?, clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?
          WHERE input_id = ? AND status = 'CONSUMED' AND dismissed_at IS NULL AND canceled_at IS NULL AND failed_at IS NULL`).run(now, now, inputId);
        if (result.changes === 0) return null;
        cancelQueuedWork(connection, inputId, now);
        clearRevokedGoalMap(connection, inputId, now);
        finishAutomationRun(connection, inputId, "CANCELED", now);
        const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
        return updated === undefined ? null : mapRow(updated);
      }
      // Every remaining status (PENDING, CLARIFICATION_REQUIRED, ROUTED) is cancelable:
      // the CONSUMED branch above already returned for the terminal-row cases.
      const result = connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'CONSUMED', canceled_at = ?, clarification_reason_code = NULL,
          clarification_prompt = NULL, updated_at = ?
        WHERE input_id = ? AND status IN ('PENDING', 'CLARIFICATION_REQUIRED', 'ROUTED')`).run(now, now, inputId);
      if (result.changes === 0) return null;
      // Canceling a goal also cancels its not-yet-final work; a WAITING work would
      // otherwise block the goal's synthesis forever with nobody left to answer it.
      cancelQueuedWork(connection, inputId, now);
      clearRevokedGoalMap(connection, inputId, now);
      finishAutomationRun(connection, inputId, "CANCELED", now);
      const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
      return updated === undefined ? null : mapRow(updated);
    });
  }

  async closeHistoricalReview(inputId: string): Promise<JoiInboxRecord | null> {
    return this.database.transaction((connection) => closeHistoricalReviewInTransaction(connection, inputId));
  }

  async cancelQueued(): Promise<number> {
    return this.database.transaction((connection) => {
      // Emergency stop honors the same hard-cancel semantics as a single cancel: routed
      // goals, goals with in-flight runs, and consumed goals still holding an ACTIVE map
      // or a live turn are revoked too; their live runs are aborted by their actors and
      // converge as late, non-authoritative results.
      const rows = connection.prepare(`SELECT i.input_id FROM joi_inbox_messages i
        WHERE i.dismissed_at IS NULL AND i.canceled_at IS NULL
          AND (i.status IN ('PENDING', 'CLARIFICATION_REQUIRED', 'ROUTED') OR (
            i.status = 'CONSUMED'
            AND (
              EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = i.input_id AND w.status IN ('PLANNED', 'READY', 'RUNNING', 'WAITING'))
              OR EXISTS (SELECT 1 FROM joi_harness_maps m WHERE m.goal_input_id = i.input_id AND m.status = 'ACTIVE')
              OR EXISTS (SELECT 1 FROM joi_turns live
                           JOIN joi_inbox_messages source ON source.input_id = live.input_id
                          WHERE live.status IN ('PENDING', 'RUNNING', 'WAITING')
                            AND COALESCE(source.goal_input_id, source.input_id) = i.input_id)
            )
          ))`).all() as { input_id?: unknown }[];
      const now = this.#clock.now().toISOString();
      let canceled = 0;
      for (const row of rows) {
        if (typeof row.input_id !== 'string') continue;
        const result = connection.prepare(`UPDATE joi_inbox_messages
          SET status = 'CONSUMED', canceled_at = ?, clarification_reason_code = NULL,
            clarification_prompt = NULL, updated_at = ?
          WHERE input_id = ? AND dismissed_at IS NULL AND canceled_at IS NULL`).run(now, now, row.input_id);
        if (result.changes === 0) continue;
        cancelQueuedWork(connection, row.input_id, now);
        clearRevokedGoalMap(connection, row.input_id, now);
        finishAutomationRun(connection, row.input_id, "CANCELED", now);
        canceled += 1;
      }
      return canceled;
    });
  }

  async park(inputId: string, failure: { failureCount: number; reasonCode: string }): Promise<JoiInboxRecord | null> {
    if (!Number.isInteger(failure.failureCount) || failure.failureCount < 1
      || failure.reasonCode.length > 80 || !/^[A-Za-z0-9_.:-]+$/u.test(failure.reasonCode)) {
      throw new Error("joi_input_failure_invalid");
    }
    return this.database.transaction((connection) => {
      const now = this.#clock.now().toISOString();
      const result = connection.prepare(`UPDATE joi_inbox_messages AS i
        SET status = 'CONSUMED', canceled_at = NULL, failed_at = ?, failure_reason_code = ?,
          failure_count = ?, clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?
        WHERE input_id = ? AND canceled_at IS NULL AND dismissed_at IS NULL
          AND (status = 'PENDING' OR (status = 'CONSUMED' AND failed_at IS NULL
            AND input_id LIKE 'joi_result_input:%'
            AND EXISTS (SELECT 1 FROM joi_goal_result_sets rs WHERE rs.synthetic_input_id = i.input_id
              AND rs.revision = i.result_revision AND rs.synthesized_revision < rs.revision)
            AND EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id = i.input_id AND t.status = 'FAILED')
            AND NOT EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id = i.input_id AND t.status IN ('PENDING','RUNNING','WAITING'))))`).run(
        now, failure.reasonCode, failure.failureCount, now, inputId,
      );
      if (result.changes === 0) return null;
      if(inputId.startsWith('joi_stability:interjections:'))connection.prepare(`UPDATE joi_goal_liveness SET paused_reason='goal_interjection_review_failed',next_check_at=NULL,updated_at=?
        WHERE goal_input_id=(SELECT goal_input_id FROM joi_inbox_messages WHERE input_id=?) AND epoch=(SELECT epoch FROM joi_goal_intents WHERE input_id=?)`).run(now,inputId,inputId);
      if(inputId.startsWith("joi_stability:blocked-next-step:"))connection.prepare(`UPDATE joi_goal_liveness SET paused_reason='goal_recovery_exhausted',next_check_at=NULL,updated_at=?
        WHERE goal_input_id=(SELECT goal_input_id FROM joi_inbox_messages WHERE input_id=?) AND epoch=(SELECT epoch FROM joi_goal_intents WHERE input_id=?)
          AND NOT EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=joi_goal_liveness.goal_input_id AND w.status IN ('PLANNED','READY','RUNNING','WAITING'))
          AND NOT EXISTS(SELECT 1 FROM joi_inbox_messages child WHERE child.goal_input_id=joi_goal_liveness.goal_input_id AND child.status IN ('PENDING','ROUTED','CLARIFICATION_REQUIRED') AND child.failed_at IS NULL AND child.canceled_at IS NULL)
          AND NOT EXISTS(SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id=joi_goal_liveness.goal_input_id AND gate.status<>'OPEN')`).run(now,inputId,inputId);
      finishAutomationRun(connection, inputId, "FAILED", now, failure.reasonCode);
      recoverInterruptedGoalReviews(connection, now);
      const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
      return updated === undefined ? null : mapRow(updated);
    });
  }

  async readDisplayText(inputId: string): Promise<string | null> {
    return this.database.transaction(connection => {
      const row = connection.prepare(`SELECT body FROM joi_inbox_messages
        WHERE input_id = ? AND dismissed_at IS NULL AND goal_input_id IS NULL
        AND input_id NOT LIKE 'joi_result_input:%' AND input_id NOT LIKE 'joi_harness_review:%'
        AND input_id NOT LIKE 'joi_signal_input:%'`).get(inputId);
      return typeof row?.body === "string" ? fullGoalDisplayText(connection, inputId, row.body) : null;
    });
  }

  async retry(inputId: string, patch: JoiRetryOptions): Promise<JoiInboxRecord | null> {
    return this.database.transaction((connection) => {
      const row = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
      if (row === undefined) return null;
      const current = mapRow(row);
      if (current.dismissedAt !== undefined) return null;
      if(patch.requestId){
        const previous=connection.prepare(`SELECT s.body,c.partner_id,c.source_revision FROM desktop_continuations c JOIN joi_goal_requirement_sources s
          ON s.goal_input_id=c.goal_id AND s.source_revision=c.source_revision WHERE c.goal_id=? AND c.request_id=?`).get(inputId,patch.requestId);
        if(previous){
          if(previous.body!==patch.text || (previous.partner_id??undefined)!==patch.partnerId || !matchesSourceFiles(connection,inputId,Number(previous.source_revision),patch.attachmentIds)) throw receiptConflict();
          return current;
        }
      }
      const rememberContinuation=(text:string, now:string)=>{
        if(patch.partnerId){
          const group=connection.prepare("SELECT partner_ids FROM desktop_groups WHERE workbench_id=?").get(current.workbenchId??null);
          if(typeof group?.partner_ids==="string" && !(JSON.parse(group.partner_ids) as string[]).includes(patch.partnerId))
            throw new DomainError("chat_target_changed","The member is no longer in this group.");
        }
        appendGoalRequirementSource(connection,inputId,text);
        const saved=connection.prepare(`INSERT INTO desktop_continuations(goal_id,source_revision,created_at,request_id,partner_id)
          SELECT ?,MAX(source_revision),?,?,? FROM joi_goal_requirement_sources WHERE goal_input_id=? RETURNING source_revision`)
          .get(inputId,now,patch.requestId??null,patch.partnerId??null,inputId);
        bindFiles(connection,inputId,patch.attachmentIds,Number(saved?.source_revision));
      };
      // Synthetic orchestration inputs (result synthesis, harness review, system
      // signals) are never user goals and must not be re-queued from the home feed.
      if (typeof row.goal_input_id === "string" || inputId.startsWith("joi_result_input:")
        || inputId.startsWith("joi_harness_review:") || inputId.startsWith("joi_signal_input:")) return null;
      const paused=connection.prepare(`SELECT 1 FROM joi_goal_liveness l WHERE goal_input_id=? AND (paused_reason IS NOT NULL OR user_paused=1)
        AND NOT EXISTS(SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id=l.goal_input_id AND gate.status<>'OPEN')`).get(inputId);
      if (paused!==undefined && current.canceledAt===undefined && current.failedAt===undefined && current.status!=='CLARIFICATION_REQUIRED') {
        const now=this.#clock.now().toISOString();
        if (patch.text!==undefined) {
          if (connection.prepare("SELECT 1 FROM joi_goal_requirement_sources WHERE goal_input_id=? LIMIT 1").get(inputId)===undefined)
            appendGoalRequirementSource(connection,inputId,current.body,"LEGACY");
          rememberContinuation(patch.text,now);
        }
        connection.prepare(`UPDATE joi_inbox_messages SET archived_at=NULL,updated_at=?,last_opened_at=? WHERE input_id=?`)
          .run(now,now,inputId);
        connection.prepare(`UPDATE joi_goal_liveness SET paused_reason=NULL,user_paused=0,check_version=check_version+1,
          no_progress_count=0,recovery_signature=NULL,check_failure_count=0,last_check_error=NULL,
          next_check_at=CASE WHEN idle_since IS NULL THEN NULL ELSE ? END,updated_at=? WHERE goal_input_id=?`).run(now,now,inputId);
        connection.prepare(`UPDATE joi_inbox_messages AS i SET status='PENDING',updated_at=? WHERE i.status='CONSUMED' AND i.goal_input_id=?
          AND i.input_id GLOB 'joi_result_input:goal:*' AND i.canceled_at IS NULL AND i.failed_at IS NULL
          AND EXISTS(SELECT 1 FROM joi_goal_result_sets rs WHERE rs.synthetic_input_id=i.input_id AND rs.revision=i.result_revision AND rs.synthesized_revision<rs.revision)
          AND NOT EXISTS(SELECT 1 FROM joi_turns t WHERE t.input_id=i.input_id)`).run(now,inputId);
        return mapRow(connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id=?").get(inputId) as Row);
      }
      if (current.status !== "CONSUMED") return null;
      // Reviving a goal while its work is still live would double-dispatch it.
      const activeExecution = connection.prepare(`SELECT 1 FROM work_items
        WHERE input_id = ? AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELED') LIMIT 1`).get(inputId);
      if (activeExecution !== undefined) return null;
      const busy = connection.prepare(`SELECT 1 WHERE EXISTS (
        SELECT 1 FROM joi_inbox_messages child WHERE child.goal_input_id=? AND ? IS NULL
          AND child.status IN ('PENDING','ROUTED','CLARIFICATION_REQUIRED'))
        OR EXISTS (SELECT 1 FROM joi_turns t JOIN joi_inbox_messages source ON source.input_id=t.input_id
          LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id
          WHERE COALESCE(source.goal_input_id,source.input_id)=? AND ${GOAL_UNSETTLED_TURN_SQL})
        OR EXISTS(SELECT 1 FROM joi_turn_finalizations f WHERE f.goal_input_id=? AND f.status='PENDING')`)
        .get(inputId, current.canceledAt ?? null, inputId,inputId);
      if (busy !== undefined) return null;
      clearJoiTurnRetryState(connection,inputId,true);
      const now = this.#clock.now().toISOString();
      if (current.canceledAt !== undefined) revokeGoalChildInputs(connection, inputId, current.canceledAt, now);
      const reopenAt = nextGoalReopenTime(connection, inputId, now);
      // An explicit continuation of a parked synthesis reuses the evidence instead of dispatching it again.
      if (patch.text === undefined && current.canceledAt === undefined && current.failedAt === undefined
        && current.clarificationReasonCode === undefined) {
        const committed = connection.prepare(`SELECT o.completed_at,COALESCE(goal.workbench_id,owner.workbench_id) AS workbench_id
          FROM joi_goal_outcomes o JOIN joi_goal_result_sets rs ON rs.original_input_id=o.input_id
          JOIN joi_inbox_messages goal ON goal.input_id=o.input_id
          LEFT JOIN joi_inbox_messages owner ON owner.input_id=rs.synthetic_input_id
          WHERE o.input_id=? AND o.disposition='CONTINUE' AND o.result_revision=rs.revision
            AND rs.synthesized_revision=rs.revision AND ${goalRequirementsCurrentSql("o.input_id", "o.requirements_revision")}
            AND NOT EXISTS (SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id=o.input_id AND gate.status<>'OPEN')`)
          .get(inputId);
        if (typeof committed?.completed_at === "string" && typeof committed.workbench_id === "string") {
          // A retry epoch advances even when the clock shares the preceding commit's millisecond.
          const reopenedAt = new Date(Math.max(Date.parse(now), Date.parse(committed.completed_at) + 1,
            typeof row.reopened_at === "string" ? Date.parse(row.reopened_at) + 1 : 0)).toISOString();
          connection.prepare(`UPDATE joi_inbox_messages SET archived_at=NULL,updated_at=?,last_opened_at=?,reopened_at=?
            WHERE input_id=?`).run(reopenedAt,reopenedAt,reopenedAt,inputId);
          if (enqueueGoalResultSynthesis(connection,inputId,committed.workbench_id,reopenedAt) === null) throw new Error("joi_synthesis_retry_not_queued");
          const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id=?").get(inputId) as Row;
          return mapRow(updated);
        }
        const retried = connection.prepare(`UPDATE joi_inbox_messages AS synth SET status = 'PENDING',
          failed_at = NULL, failure_reason_code = NULL, failure_count = NULL, updated_at = ?
          WHERE input_id = (SELECT rs.synthetic_input_id FROM joi_goal_result_sets rs
            WHERE rs.original_input_id = ? AND (rs.revision > rs.synthesized_revision OR
              (${coverageSynthesisSql("rs.synthetic_input_id")} AND EXISTS (
                SELECT 1 FROM joi_harness_maps m WHERE m.goal_input_id=rs.original_input_id AND m.status='ACTIVE'
              ))))
            AND status = 'CONSUMED' AND failed_at IS NOT NULL
            AND result_revision = (SELECT revision FROM joi_goal_result_sets WHERE original_input_id = ?)
            AND ${goalRequirementsCurrentSql("synth.goal_input_id", "synth.requirements_revision")}
            AND NOT EXISTS (SELECT 1 FROM joi_turns t JOIN joi_inbox_messages source ON source.input_id = t.input_id
              WHERE COALESCE(source.goal_input_id,source.input_id) = ? AND t.status IN ('PENDING','RUNNING','WAITING'))
            AND NOT EXISTS (SELECT 1 FROM joi_inbox_messages child WHERE child.goal_input_id = ?
              AND child.status IN ('PENDING','ROUTED','CLARIFICATION_REQUIRED'))
            AND NOT EXISTS (SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id = ? AND gate.status <> 'OPEN')`)
          .run(now, inputId, inputId, inputId, inputId, inputId);
        if (retried.changes === 1) {
          const synthesis=connection.prepare("SELECT synthetic_input_id FROM joi_goal_result_sets WHERE original_input_id=?").get(inputId);
          if(typeof synthesis?.synthetic_input_id==="string") clearJoiTurnRetryState(connection,synthesis.synthetic_input_id,true);
          connection.prepare(`UPDATE joi_inbox_messages SET archived_at=NULL,updated_at=?,last_opened_at=?,
            reopened_at=CASE WHEN ? THEN reopened_at ELSE ? END WHERE input_id=?`)
            .run(now,now,typeof synthesis?.synthetic_input_id === "string" && synthesis.synthetic_input_id.endsWith(":coverage") ? 1 : 0,now,inputId);
          const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row;
          return mapRow(updated);
        }
      }
      if (patch.text !== undefined && connection.prepare("SELECT 1 FROM joi_goal_requirement_sources WHERE goal_input_id = ? LIMIT 1").get(inputId) === undefined) {
        appendGoalRequirementSource(connection, inputId, current.body, "LEGACY");
      }
      // A failed planning turn can leave a user reply unhandled even after its requirements were classified.
      // Recover only the latest trusted desktop source. Prior delivery bindings still govern replay.
      const pendingReply = patch.text === undefined && (current.failureReasonCode === "joi_turn_outcome_uncommitted"
        || current.failureReasonCode?.startsWith("goal_requirements_"))
        && current.canceledAt === undefined
        ? connection.prepare(`SELECT s.body FROM desktop_continuations c JOIN joi_goal_requirement_sources s
            ON s.goal_input_id=c.goal_id AND s.source_revision=c.source_revision
            WHERE c.goal_id=? AND s.kind='USER' AND s.handled_once=0
              AND s.source_revision=(SELECT MAX(source_revision) FROM joi_goal_requirement_sources WHERE goal_input_id=c.goal_id)
              AND NOT EXISTS(SELECT 1 FROM joi_goal_reply_work r WHERE r.goal_input_id=c.goal_id
                AND r.source_revision=c.source_revision AND (r.work_id IS NOT NULL OR r.withdrawn=1))`).get(inputId)
        : undefined;
      const continuation = patch.text ?? (typeof pendingReply?.body === "string" ? pendingReply.body
        : "Continue from the established results and complete the remaining work for this goal.");
      // Continuing a goal also brings it back to the home feed: the card is running again, and
      // leaving the archive marker set would keep it invisible behind a live task.
      const result = connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'PENDING', archived_at = NULL, canceled_at = NULL, failed_at = NULL, failure_reason_code = NULL,
          failure_count = NULL, clarification_reason_code = NULL, clarification_prompt = NULL,
          updated_at = ?, last_opened_at = ?, reopened_at = ?, continuation_prompt = ?, automation_routine_id = NULL
        WHERE input_id = ? AND status = 'CONSUMED' AND dismissed_at IS NULL`).run(
          now, now, reopenAt, continuation, inputId,
        );
      if (result.changes === 0) return null;
      if (patch.text !== undefined) rememberContinuation(patch.text,now);
      connection.prepare(`UPDATE joi_harness_maps
        SET status = 'ACTIVE', cleared_at = NULL, feedback_recorded_at = NULL,
          revision = revision + 1, updated_at = ?
        WHERE goal_input_id = ? AND status = 'CLEARED'`).run(now, inputId);
      // An explicit retry replaces the unanswered question or the canceled review's resume input.
      connection.prepare(`UPDATE joi_goal_execution_gates
        SET status = 'OPEN', resume_input_id = NULL, updated_at = ?
        WHERE goal_input_id = ? AND (status = 'WAITING_INPUT' OR (status = 'REVIEWING' AND ? IS NOT NULL))`)
        .run(now, inputId, current.canceledAt ?? null);
      const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
      return updated === undefined ? null : mapRow(updated);
    });
  }

  async dismiss(inputId: string): Promise<JoiInboxRecord | null> {
    return this.database.transaction(connection => dismissGoal(connection, inputId, this.#clock.now().toISOString()));
  }

  async moveReplyToExecution(inputId: string, sequence: number): Promise<void> {
    this.database.transaction(db => {
      if (!markReplyAsExecution(db, inputId, sequence)) return;
      const now = this.#clock.now().toISOString();
      applyReplyHistoryCorrections(db, inputId, now);
    });
  }

  async archive(inputId: string): Promise<JoiInboxRecord | null> {
    return this.database.transaction((connection) => {
      const row = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
      if (row === undefined) return null;
      const current = mapRow(row);
      if (current.status !== "CONSUMED" || current.dismissedAt !== undefined || current.archivedAt !== undefined) return null;
      if(pendingInterjections(connection,inputId)&&current.canceledAt===undefined&&queryGoalLifecycle(connection,inputId,this.#clock.now().toISOString())?.policyClass!=='PAUSED')return null;
      // Same liveness guard as a removal: a goal whose Work or partner run has not settled is not
      // finished, and hiding it would take a running task off the feed.
      const activeExecution = connection.prepare(`SELECT 1
        FROM work_items w
        LEFT JOIN partner_runs pr ON pr.work_id = w.work_id
        WHERE w.input_id = ?
          AND (w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED')
            OR pr.status NOT IN ('COMPLETED', 'FAILED', 'UNKNOWN'))
        LIMIT 1`).get(inputId);
      if (activeExecution !== undefined) return null;
      const now = this.#clock.now().toISOString();
      const result = connection.prepare(`UPDATE joi_inbox_messages
        SET archived_at = ?, updated_at = ?
        WHERE input_id = ? AND status = 'CONSUMED' AND dismissed_at IS NULL AND archived_at IS NULL`).run(now, now, inputId);
      if (result.changes === 0) return null;
      // Deliberately unlike dismiss: the map stays as it is and scheduled continuations keep
      // running. Archiving only moves the card; the goal remains intact behind it.
      const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
      return updated === undefined ? null : mapRow(updated);
    });
  }

  async unarchive(inputId: string): Promise<JoiInboxRecord | null> {
    return this.database.transaction((connection) => {
      const now = this.#clock.now().toISOString();
      const result = connection.prepare(`UPDATE joi_inbox_messages
        SET archived_at = NULL, updated_at = ?
        WHERE input_id = ? AND archived_at IS NOT NULL`).run(now, inputId);
      if (result.changes === 0) return null;
      const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
      return updated === undefined ? null : mapRow(updated);
    });
  }

  async listActivity(limit = 100): Promise<JoiActivityDto[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = this.database.transaction((connection) => connection.prepare(`
      SELECT activity_id, workbench_id, kind, occurred_at, status, work_id FROM (
        SELECT input_id AS activity_id, workbench_id, 'MESSAGE' AS kind, created_at AS occurred_at, status, NULL AS work_id
          FROM joi_inbox_messages
        UNION ALL
        SELECT turn_id, workbench_id, 'TURN', created_at, status, NULL FROM joi_turns
        UNION ALL
        SELECT work_id, workbench_id, 'WORK', created_at, status, work_id FROM work_items
        UNION ALL
        SELECT event_id, workbench_id, 'PARTNER_RESULT', created_at, status, work_id FROM partner_result_events
      ) ORDER BY occurred_at DESC, activity_id DESC LIMIT ?`).all(safeLimit)) as Record<string, unknown>[];
    return rows.map((row) => {
      if (typeof row.activity_id !== "string" || typeof row.kind !== "string"
        || typeof row.occurred_at !== "string" || typeof row.status !== "string") throw new Error("joi_activity_record_invalid");
      return {
        activityId: row.activity_id,
        ...(typeof row.workbench_id === "string" ? { workbenchId: row.workbench_id } : {}),
        kind: row.kind as JoiActivityDto["kind"],
        occurredAt: row.occurred_at,
        status: row.status,
        ...(typeof row.work_id === "string" ? { workId: row.work_id } : {}),
      };
    });
  }

  async reviewFiles(goalId: string,turnId:string) {
    return this.database.transaction(db=>db.prepare(`SELECT a.attachment_id,a.filename,a.mime_type,a.size
      FROM joi_goal_interjection_reviews r JOIN joi_goal_liveness l ON l.goal_input_id=r.goal_input_id AND l.epoch=r.epoch
      JOIN joi_goal_interjections j ON j.goal_input_id=r.goal_input_id AND j.source_revision<=r.cutoff_source_revision
      JOIN joi_inbox_attachments ia ON ia.input_id=j.goal_input_id AND ia.source_revision=j.source_revision
      JOIN joi_attachments a USING(attachment_id)
      WHERE r.goal_input_id=? AND r.turn_id=? AND r.reviewed_at IS NULL AND j.reviewed_at IS NULL ORDER BY ia.source_revision,ia.rowid`)
      .all(goalId,turnId).map(row=>({attachmentId:String(row.attachment_id),filename:String(row.filename),mimeType:String(row.mime_type),size:Number(row.size)})));
  }

  async loadInput(inputId: string): Promise<JoiPendingInput | null> {
    const row = this.database.transaction((connection) => connection.prepare(
      `SELECT i.input_id, CASE WHEN i.goal_input_id IS NOT NULL AND
          (i.input_id LIKE 'joi_harness_review:goal:%' OR i.result_revision IS NOT NULL) THEN '' ELSE i.body END AS body,
        i.status, i.workbench_id, i.goal_input_id, i.result_revision, i.automation_routine_id,
        (SELECT intent.kind FROM joi_goal_intents intent WHERE intent.input_id=i.input_id) AS intent_kind,
        (SELECT intent.epoch FROM joi_goal_intents intent WHERE intent.input_id=i.input_id) AS intent_epoch,
        (SELECT epoch FROM joi_goal_liveness l WHERE l.goal_input_id=COALESCE(i.goal_input_id,i.input_id)) AS goal_epoch,
        (SELECT json_group_array(source_revision ORDER BY source_revision) FROM joi_goal_requirement_sources s
          WHERE s.goal_input_id=COALESCE(i.goal_input_id,i.input_id) AND s.handling_input_id IS NOT NULL) AS pending_reply_sources,
        i.continuation_prompt, i.reopened_at, i.requirements_revision,
        i.turn_failure_count,i.turn_failed_at,i.turn_failure_reason_code,i.turn_retry_at,i.session_generation,i.turn_retry_epoch,
        (SELECT run.run_id FROM joi_automation_runs run WHERE run.input_id = i.input_id AND run.routine_id = i.automation_routine_id
          ORDER BY run.queued_at DESC, run.run_id DESC LIMIT 1) AS automation_execution_id,
        (SELECT a.action_id FROM joi_user_action_requests a
          WHERE a.input_id = i.input_id AND a.status = 'RESOLVED' ORDER BY a.updated_at, a.action_id LIMIT 1) AS resolved_action_id,
        (SELECT a.work_id FROM joi_user_action_requests a
          WHERE a.input_id = i.input_id AND a.status = 'RESOLVED' ORDER BY a.updated_at, a.action_id LIMIT 1) AS resolved_work_id,
        (SELECT a.decision FROM joi_user_action_requests a
          WHERE a.input_id = i.input_id AND a.status = 'RESOLVED' ORDER BY a.updated_at, a.action_id LIMIT 1) AS resolved_decision
        FROM joi_inbox_messages i WHERE i.input_id = ?`,
    ).get(inputId)) as Row | undefined;
    if (row === undefined) return null;
    if (typeof row.input_id !== "string" || typeof row.body !== "string" || typeof row.status !== "string") {
      throw new Error("joi_inbox_record_invalid");
    }
    if (row.workbench_id !== null && typeof row.workbench_id !== "string") throw new Error("joi_inbox_record_invalid");
    if (row.goal_input_id !== null && row.goal_input_id !== undefined && typeof row.goal_input_id !== "string") throw new Error("joi_inbox_record_invalid");
    if (row.result_revision !== null && row.result_revision !== undefined && typeof row.result_revision !== "number") throw new Error("joi_inbox_record_invalid");
    if (row.automation_routine_id !== null && row.automation_routine_id !== undefined && typeof row.automation_routine_id !== "string") throw new Error("joi_inbox_record_invalid");
    if (row.resolved_action_id !== null && row.resolved_action_id !== undefined && typeof row.resolved_action_id !== "string") throw new Error("joi_user_action_invalid");
    if (row.resolved_work_id !== null && row.resolved_work_id !== undefined && typeof row.resolved_work_id !== "string") throw new Error("joi_user_action_invalid");
    if (row.resolved_decision !== null && row.resolved_decision !== undefined && row.resolved_decision !== "RESUME") throw new Error("joi_user_action_invalid");
    const attachments = this.database.transaction((connection) => {
      const boundTo = (forInputId: string) => connection.prepare(`SELECT a.attachment_id, a.filename, a.mime_type, a.size
        FROM joi_task_attachments ia JOIN joi_attachments a ON a.attachment_id = ia.attachment_id
        WHERE ia.input_id = ? AND NOT EXISTS(SELECT 1 FROM joi_goal_interjections j WHERE j.goal_input_id=ia.input_id
          AND j.source_revision=ia.source_revision AND j.reviewed_at IS NULL) ORDER BY a.created_at, a.attachment_id`).all(forInputId) as Record<string, unknown>[];
      const own = boundTo(inputId);
      // A review reads its own supplemental files after claiming the immutable cutoff.
      // A clarification can additionally refer to files on the original request.
      if (own.length === 0 && inputId.startsWith("joi_goal_resume:goal:") && typeof row.goal_input_id === "string") {
        return boundTo(row.goal_input_id);
      }
      return own;
    });
    const goalId = typeof row.goal_input_id === "string" ? row.goal_input_id : inputId;
    const interjectionResume=inputId.startsWith('joi_goal_resume:goal:')&&this.database.transaction(db=>pendingInterjections(db,goalId))
      ? '\nBefore goal_resume, also call work_inspect_goal, read the claimed interjection source range in this Turn, merge through the cutoff, and record goal_review_interjections. This does not answer a user question or authorize stopping a running partner.' : '';
    const pendingReplySources = JSON.parse(String(row.pending_reply_sources)) as number[];
    const partnerQuestionReview = inputId.startsWith("joi_goal_resume:goal:")
      ? this.database.transaction(connection => focusedPartnerQuestionReview(connection, goalId, inputId)) : undefined;
    const reviewRevision = harnessReviewResultRevision(inputId,goalId);
    const isSynthesis = reviewRevision === undefined && typeof row.goal_input_id === "string" && typeof row.result_revision === "number";
    const inspection = ['RECOVER','INSPECT','RECONCILE'].includes(String(row.intent_kind)) || inputId.startsWith('joi_recovery:goal:');
    const gapFocus = !isSynthesis && typeof row.workbench_id === "string" && row.automation_routine_id === null
      && (reviewRevision !== undefined || inspection || row.reopened_at !== null || inputId.startsWith("joi_goal_resume:goal:"))
      ? this.database.transaction(db => loadGoalGapFocus(db, goalId, String(row.workbench_id), reviewRevision))
      : undefined;
    const answers = inspection ? this.database.transaction(db => pendingPartnerAnswers(db,goalId)) : [];
    const answerReview = answers.length === 0 ? "" : [
      `\nOutstanding partner answer receipts (data, up to eight): ${JSON.stringify(answers)}`,
      "Read the complete applicable answer with goal_read_inputs and the original work_read_brief. Preserve current permissions, including for default answers.",
      "For each applicable Work, use work_resume with its exact actionId and current instructions. If changed requirements supersede it, record the reason and check dependents before work_cancel. Reuse previously committed work.",
    ].join("\n");
    const reviewBody = reviewRevision === undefined ? undefined : this.database.transaction(db => {
      const disposition = db.prepare(`SELECT o.disposition FROM joi_current_goal_outcomes o
        JOIN joi_inbox_messages g ON g.input_id=o.input_id
        WHERE o.input_id=? AND o.result_revision=? AND g.workbench_id=?`).get(goalId,reviewRevision,row.workbench_id as string)?.disposition;
      return composeReviewBody({ goalInputId: goalId,resultRevision: reviewRevision,
        ...(disposition === "CONTINUE" ? { continuationRequested: true } : {}) });
    });
    const synthesisContext = isSynthesis && typeof row.workbench_id === "string"
      ? this.database.transaction(connection => loadGoalSynthesisContext(connection, String(row.goal_input_id), String(row.workbench_id), Number(row.result_revision), Number(row.requirements_revision ?? 0)))
      : undefined;
    const goalContext = !isSynthesis && !inputId.startsWith("joi_stability:branch:") && !inspection && reviewRevision === undefined && typeof row.workbench_id === "string"
      ? this.database.transaction(connection => {
        const workbenchId = row.workbench_id as string;
        const manualReply = typeof row.continuation_prompt === "string" && row.continuation_prompt.length <= GOAL_SOURCE_PAGE_CHARS
          && goalId === inputId && row.automation_routine_id === null && typeof row.intent_kind !== "string"
          && row.resolved_decision !== "RESUME" && pendingReplySources.length === 0 && attachments.length === 0
          && pendingDesktopReply(connection, { goalInputId: goalId, workbenchId }) === row.continuation_prompt;
        return loadJoiGoalContext(connection, goalId, workbenchId,
          typeof row.automation_routine_id === "string" ? "settled-summary" : manualReply ? "settled-references" : "with-bodies");
      })
      : undefined;
    const previousDataStall = inputId === goalId && typeof row.reopened_at === "string" &&
      this.database.transaction(db => lastTurnStall(db, inputId, false) !== undefined);
    const executionPrompt = typeof row.automation_routine_id !== "string" ? undefined : this.database.transaction(db => {
      const source = db.prepare(`SELECT body FROM joi_goal_requirement_sources WHERE goal_input_id = ? AND kind = 'ROUTINE'
        AND source_key IS ? ORDER BY source_revision DESC LIMIT 1`).get(typeof row.goal_input_id === "string" ? row.goal_input_id : inputId,
          typeof row.automation_execution_id === "string" ? row.automation_execution_id : null);
      return typeof source?.body === "string" ? source.body : undefined;
    });
    return {
      ...(pendingReplySources.length ? { pendingReplySources } : {}),
      ...(previousDataStall ? { previousDataStall: true } : {}),
      ...(typeof row.goal_epoch==='number' ? { goalEpoch: row.goal_epoch } : {}),
      ...(typeof row.intent_kind==='string' ? { intent: { kind: row.intent_kind as GoalIntentKind,epoch: Number(row.intent_epoch) } } : {}),
      retryState: joiTurnRetryState(row),
      ...(typeof row.workbench_id === "string" ? { workbenchId: row.workbench_id } : {}),
      ...(typeof row.automation_routine_id === "string" ? { automationRoutineId: row.automation_routine_id } : {}),
      ...(typeof row.automation_execution_id === "string" ? { automationExecutionId: row.automation_execution_id } : {}),
      ...(executionPrompt === undefined ? {} : { automationExecutionPrompt: executionPrompt }),
      ...(attachments.length === 0 ? {} : { attachments: attachments.map((attachment) => {
        if (typeof attachment.attachment_id !== "string" || typeof attachment.filename !== "string"
          || typeof attachment.mime_type !== "string" || typeof attachment.size !== "number") throw new Error("joi_attachment_record_invalid");
        return { attachmentId: attachment.attachment_id, filename: attachment.filename, mimeType: attachment.mime_type, size: attachment.size };
      }) }),
      body: reviewBody ?? (isSynthesis ? goalSynthesisInstruction(goalId, Number(row.result_revision), Number(row.requirements_revision ?? 0)) : row.body + answerReview + interjectionResume),
      ...(synthesisContext === undefined ? {} : { synthesisContext }),
      ...(gapFocus === undefined ? {} : { gapFocus }),
      ...(typeof row.requirements_revision === "number" ? { requirementsRevision: row.requirements_revision } : {}),
      ...(goalContext === undefined ? {} : { goalContext }),
      ...(typeof row.continuation_prompt === "string" ? { continuationPrompt: row.continuation_prompt }
        : typeof row.reopened_at === "string" && row.goal_input_id === null
          ? { continuationPrompt: "Continue from the established results and complete the remaining work for this goal." } : {}),
      ...(typeof row.goal_input_id === "string" ? { goalInputId: row.goal_input_id } : {}),
      inputId: row.input_id,
      ...(partnerQuestionReview === undefined ? {} : { partnerQuestionReview }),
      ...(isSynthesis && typeof row.result_revision === "number" ? { resultRevision: row.result_revision } : {}),
      ...(typeof row.resolved_action_id === "string" && typeof row.resolved_work_id === "string" && row.resolved_decision === "RESUME" ? {
        resolvedAction: { actionId: row.resolved_action_id, decision: "RESUME" as const, workId: row.resolved_work_id },
      } : {}),
      status: row.status as JoiPendingInput["status"],
    };
  }

  async enqueuePartnerResult(event: { workbenchId: string; eventId: string; resultId: string; status: string; summary: string; workId: string }): Promise<string | null> {
    return this.database.transaction((connection) => {
      const source = connection.prepare(`SELECT r.created_at, w.input_id, i.body AS goal_body FROM work_results r
        JOIN work_items w ON w.work_id = r.work_id
        JOIN joi_inbox_messages i ON i.input_id = w.input_id
        JOIN partner_result_events e ON e.run_id = r.run_id AND e.status = r.status
        WHERE r.result_id = ? AND r.workbench_id = ? AND r.work_id = ? AND r.status = ?
          AND r.is_authoritative = 1 AND e.event_id = ?`).get(
        event.resultId, event.workbenchId, event.workId, event.status,
        event.eventId,
      ) as { created_at?: unknown; goal_body?: unknown; input_id?: unknown } | undefined;
      if (typeof source?.created_at !== "string" || typeof source.input_id !== "string" || typeof source.goal_body !== "string") throw new Error("partner_result_event_not_found");
      const goalInputId = source.input_id;
      // Keep the result authoritative and unsynthesized while the goal is paused.
      // Not claiming membership yet lets the normal result scanner reconsider it
      // after goal_resume atomically opens the gate.
      const gate = connection.prepare("SELECT status FROM joi_goal_execution_gates WHERE goal_input_id = ?")
        .get(goalInputId) as { status?: unknown } | undefined;
      if (gate !== undefined && gate.status !== "OPEN") return null;
      connection.prepare(`INSERT OR IGNORE INTO joi_goal_result_sets
        (original_input_id, revision, synthesized_revision, updated_at) VALUES (?, 0, 0, ?)`)
        .run(goalInputId, source.created_at);
      const member = connection.prepare(`INSERT OR IGNORE INTO joi_goal_result_members
        (original_input_id, event_id, revision) VALUES (?, ?, 1)`).run(goalInputId, event.eventId);
      if (member.changes > 0) {
        connection.prepare(`UPDATE joi_goal_result_sets SET revision = revision + 1, updated_at = ?
          WHERE original_input_id = ?`).run(source.created_at, goalInputId);
        const revisionRow = connection.prepare(`SELECT revision FROM joi_goal_result_sets
          WHERE original_input_id = ?`).get(goalInputId) as { revision?: unknown } | undefined;
        if (typeof revisionRow?.revision !== "number") throw new Error("goal_result_revision_invalid");
        connection.prepare(`UPDATE joi_goal_result_members SET revision = ?
          WHERE original_input_id = ? AND event_id = ?`).run(revisionRow.revision, goalInputId, event.eventId);
        if (event.status === "FAILED" || event.status === "UNKNOWN") enqueueBranchReview(connection,goalInputId,event.workbenchId,event.resultId,source.created_at);
        // A final delivery is a settlement boundary. Let the existing owner inspect pending
        // inputs before synthesis, without waking the goal for every note or duplicate event.
        const now = this.#clock.now().toISOString();
        connection.prepare(`UPDATE joi_goal_liveness AS l SET next_check_at=?,check_version=check_version+1
          WHERE l.goal_input_id=? AND l.next_check_at>? AND l.user_paused=0 AND l.paused_reason IS NULL
            AND EXISTS (SELECT 1 FROM joi_goal_interjections j WHERE j.goal_input_id=l.goal_input_id
              AND j.accepted_epoch=l.epoch AND j.reviewed_at IS NULL AND j.on_resume=0)
            AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id=l.goal_input_id
              AND w.status NOT IN ('COMPLETED','FAILED','CANCELED'))`).run(now,goalInputId,now);
      }
      return enqueueGoalResultSynthesis(connection, goalInputId, event.workbenchId, source.created_at);
    });
  }

  async enqueueSystemSignal(input: { workbenchId: string; signalId: string; type: string }): Promise<string> {
    const inputId = `joi_signal_input:${input.signalId}`;
    const now = this.#clock.now().toISOString();
    this.database.transaction((connection) => connection.prepare(`INSERT OR IGNORE INTO joi_inbox_messages
      (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
      VALUES (?, ?, ?, 'PENDING', ?, ?, ?)`
    ).run(
      inputId,
      `system_signal:${input.signalId}`,
      `A persisted Workbench-scoped system signal is ready for orchestration.\ntype=${input.type}\nsignalId=${input.signalId}`,
      input.workbenchId,
      now,
      now,
    ));
    return inputId;
  }

  async askProjectRuleDecision(inputId: string, question: UserQuestionPrompt & { toolCallId: string }): Promise<number | null> {
    return this.database.transaction(db => {
      const goal = db.prepare(`SELECT g.input_id,g.workbench_id,g.reopened_at,b.workspace_ref,b.updated_at AS binding_version
        FROM joi_inbox_messages i JOIN joi_inbox_messages g ON g.input_id=COALESCE(i.goal_input_id,i.input_id)
        LEFT JOIN workbench_workspace_bindings b ON b.workbench_id=g.workbench_id
        WHERE i.input_id=? AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL`).get(inputId);
      if (typeof goal?.input_id !== "string") throw new DomainError("goal_question_scope_invalid", "The goal is no longer available.");
      const safePrompt = normalizeUserQuestionPrompt({ ...question, defaultOptionIds: [], defaultAnswer: "Keep the existing project rule in force." });
      const digest = createHash("sha256").update(JSON.stringify([goal.workbench_id, goal.workspace_ref, goal.binding_version, goal.reopened_at, safePrompt])).digest("hex");
      const previous = db.prepare(`SELECT q.status,q.delivery,q.payload_json->>'$.answer.source' AS source,s.source_revision,
          (SELECT MAX(source_revision) FROM joi_goal_requirement_sources WHERE goal_input_id=k.goal_input_id) AS latest
        FROM joi_project_rule_questions k JOIN user_questions q USING(question_id)
        LEFT JOIN joi_goal_requirement_sources s ON s.goal_input_id=k.goal_input_id AND s.source_key='question:'||q.question_id
        WHERE k.goal_input_id=? AND k.scope_digest=? ORDER BY q.version DESC LIMIT 1`).get(goal.input_id, digest);
      if (previous?.status === "QUEUED" || previous?.status === "ACTIVE") return null;
      if (previous?.status === "ANSWERED" && previous.delivery === "DELIVERED" && previous.source === "USER"
          && typeof previous.source_revision === "number" && previous.source_revision === previous.latest
          && !db.prepare("SELECT 1 FROM joi_goal_interjections WHERE goal_input_id=? AND reviewed_at IS NULL").get(goal.input_id)) {
        return previous.source_revision;
      }
      const saved = enqueueGoalQuestionInTransaction(db, { inputId, prompt: safePrompt.question,
        question: { ...safePrompt, toolCallId: question.toolCallId } }, this.#clock.now().toISOString());
      if (saved) db.prepare("INSERT INTO joi_project_rule_questions(question_id,goal_input_id,scope_digest) VALUES (?,?,?)")
        .run(saved.questionId, goal.input_id, digest);
      return null;
    });
  }

  async requireClarification(inputId: string, reasonCode: string, prompt?: string, action?: {
    actionId: string;
    kind: "PARTNER_QUESTION";
    runId: string;
    workId: string;
  }, proposal?: WorkbenchProposalDto, question?: UserQuestionPrompt & { toolCallId?: string }): Promise<void> {
    this.database.transaction((connection) => {
      const source = connection.prepare(`SELECT COALESCE(source.goal_input_id, source.input_id) AS goal_input_id,
          goal.clarification_prompt AS existing_prompt
        FROM joi_inbox_messages source
        JOIN joi_inbox_messages goal ON goal.input_id = COALESCE(source.goal_input_id, source.input_id)
        WHERE source.input_id = ?`).get(inputId) as { existing_prompt?: unknown; goal_input_id?: unknown } | undefined;
      if (typeof source?.goal_input_id !== "string") return;
      const goalInputId = source.goal_input_id;
      const now = this.#clock.now().toISOString();
      const goal = connection.prepare("SELECT canceled_at, dismissed_at, failed_at FROM joi_inbox_messages WHERE input_id = ?").get(goalInputId);
      if (goal?.canceled_at !== null || goal.dismissed_at !== null || goal.failed_at !== null) return;
      importLegacyGoalQuestions(connection, now);
      if (reasonCode === "question_required" || action !== undefined) {
        enqueueGoalQuestionInTransaction(connection, { inputId, prompt: prompt ?? question?.question ?? "搭档正在等待你的回答。",
          ...(action === undefined ? {} : { action }), ...(question === undefined ? {} : { question }) }, now);
        return;
      }
      // Structured non-question choices keep their explicit-confirmation path, never timeout consent.
      retireGoalQuestions(connection, goalInputId, "SUPERSEDED");
      connection.prepare("UPDATE joi_user_action_requests SET status = 'CANCELED', updated_at = ? WHERE input_id = ? AND kind = 'PARTNER_QUESTION' AND status = 'OPEN'").run(now,goalInputId);
      const existingGate = connection.prepare(`SELECT question_id, question_version, status, reason_code
        FROM joi_goal_execution_gates WHERE goal_input_id = ?`).get(goalInputId) as {
          question_id?: unknown; question_version?: unknown; reason_code?: unknown; status?: unknown;
        } | undefined;
      const reuseWaiting = existingGate?.status === "WAITING_INPUT" && existingGate.reason_code === reasonCode
        && (typeof source.existing_prompt === "string" ? source.existing_prompt : undefined) === prompt;
      const questionVersion = reuseWaiting && typeof existingGate.question_version === "number"
        ? existingGate.question_version
        : (typeof existingGate?.question_version === "number" ? existingGate.question_version : 0) + 1;
      const questionId = reuseWaiting && typeof existingGate.question_id === "string"
        ? existingGate.question_id
        : `goal_question:${goalInputId}:v${String(questionVersion)}`;
      // Any live row may be (re-)raised into a question card, including an already
      // CONSUMED goal input: a partner question revives the goal so the user can answer
      // and the flow continues. Dismissed, canceled and parked rows stay untouched.
      const raised = connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'CLARIFICATION_REQUIRED', clarification_reason_code = ?, clarification_prompt = ?, workbench_proposal_json = ?, updated_at = ?
        WHERE input_id = ? AND dismissed_at IS NULL AND canceled_at IS NULL AND failed_at IS NULL`).run(
        reasonCode, prompt ?? null, proposal === undefined ? null : JSON.stringify(proposal), now, goalInputId,
      );
      if (raised.changes === 1) connection.prepare(`INSERT INTO joi_goal_execution_gates
        (goal_input_id, question_id, question_version, status, reason_code, resume_input_id, created_at, answered_at, updated_at)
        VALUES (?, ?, ?, 'WAITING_INPUT', ?, NULL, ?, NULL, ?)
        ON CONFLICT(goal_input_id) DO UPDATE SET question_id = excluded.question_id,
          question_version = excluded.question_version, status = 'WAITING_INPUT', reason_code = excluded.reason_code,
          resume_input_id = NULL, answered_at = NULL, updated_at = excluded.updated_at`).run(
        goalInputId, questionId, questionVersion, reasonCode, now, now,
      );
    });
  }

  // A follow-up Turn answered a reopened goal with prose instead of new Work: hand the
  // decision to the user. Mirrors requireClarification's gate mechanics but runs inside the
  // caller's transaction, so the turn completion and the raised question commit atomically.
  #raiseFollowupConfirmation(connection: DatabaseSync, goalInputId: string, summary: string, now: string): void {
    const reasonCode = "joi_goal_followup_answer_unconfirmed";
    const prompt = `joi 对这个继续目标只给出了回答、没有留下新工作。请确认是否接受该回答，或补充指示：\n\n${summary.slice(0, 2000)}`;
    const existingGate = connection.prepare(`SELECT question_version FROM joi_goal_execution_gates
      WHERE goal_input_id = ?`).get(goalInputId) as { question_version?: unknown } | undefined;
    const questionVersion = (typeof existingGate?.question_version === "number" ? existingGate.question_version : 0) + 1;
    const questionId = `goal_question:${goalInputId}:v${String(questionVersion)}`;
    const raised = connection.prepare(`UPDATE joi_inbox_messages
      SET status = 'CLARIFICATION_REQUIRED', clarification_reason_code = ?, clarification_prompt = ?, updated_at = ?
      WHERE input_id = ? AND dismissed_at IS NULL AND canceled_at IS NULL AND failed_at IS NULL`).run(
      reasonCode, prompt, now, goalInputId,
    );
    if (raised.changes === 1) connection.prepare(`INSERT INTO joi_goal_execution_gates
      (goal_input_id, question_id, question_version, status, reason_code, resume_input_id, created_at, answered_at, updated_at)
      VALUES (?, ?, ?, 'WAITING_INPUT', ?, NULL, ?, NULL, ?)
      ON CONFLICT(goal_input_id) DO UPDATE SET question_id = excluded.question_id,
        question_version = excluded.question_version, status = 'WAITING_INPUT', reason_code = excluded.reason_code,
        resume_input_id = NULL, answered_at = NULL, updated_at = excluded.updated_at`).run(
      goalInputId, questionId, questionVersion, reasonCode, now, now,
    );
  }

  async resumeGoal(input: { inputId: string; turnId: string; requirementsRevision?: number }): Promise<{ status: "OPEN" }> {
    return this.database.transaction((connection) => {
      const row = connection.prepare(`SELECT i.goal_input_id, gate.goal_input_id AS gated_goal_input_id,
          gate.question_id, gate.question_version, gate.status, gate.resume_input_id
        FROM joi_inbox_messages i
        JOIN joi_turns turn ON turn.input_id = i.input_id AND turn.turn_id = ? AND turn.status = 'RUNNING'
        JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.goal_input_id
        WHERE i.input_id = ? AND i.input_id LIKE 'joi_goal_resume:goal:%'`).get(input.turnId, input.inputId) as Row | undefined;
      if (row === undefined || typeof row.goal_input_id !== "string" || row.goal_input_id !== row.gated_goal_input_id
        || typeof row.question_id !== "string" || typeof row.question_version !== "number"
        || row.resume_input_id !== input.inputId) {
        throw new DomainError("goal_resume_not_allowed", "Only the matching goal recovery turn can resume this goal.");
      }
      if (goalQuestions(connection, row.goal_input_id).some(question => ["ACTIVE", "QUEUED"].includes(question.status))) {
        throw new DomainError("goal_resume_not_allowed", "All queued questions must be answered before this goal can resume.");
      }
      const goal = connection.prepare("SELECT canceled_at, dismissed_at, failed_at FROM joi_inbox_messages WHERE input_id = ?").get(row.goal_input_id);
      if (goal?.canceled_at !== null || goal.dismissed_at !== null || goal.failed_at !== null) {
        throw new DomainError("goal_resume_not_allowed", "The goal is no longer active.");
      }
      assertGoalRequirementsReady(connection, row.goal_input_id, input.requirementsRevision);
      if (row.status === "OPEN") return { status: "OPEN" };
      if (row.status !== "REVIEWING") throw new DomainError("goal_resume_not_allowed", "The goal is not ready to resume.");
      const now = this.#clock.now().toISOString();
      const opened = connection.prepare(`UPDATE joi_goal_execution_gates SET status = 'OPEN', updated_at = ?
        WHERE goal_input_id = ? AND question_id = ? AND question_version = ? AND status = 'REVIEWING'
          AND resume_input_id = ?`).run(
        now, row.goal_input_id, row.question_id, row.question_version, input.inputId,
      );
      if (opened.changes !== 1) throw new DomainError("goal_resume_conflict", "The goal resume version is no longer current.");
      // The recovery input now owns orchestration; do not leave its original goal
      // ROUTED forever, preventing result synthesis and harness convergence.
      connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
        WHERE input_id = ? AND status = 'ROUTED'`).run(now, row.goal_input_id);
      return { status: "OPEN" };
    });
  }

  async completeResolvedAction(input: { actionId: string; inputId: string; turnId: string }): Promise<void> {
    this.database.transaction((connection) => {
      const now = this.#clock.now().toISOString();
      const action = connection.prepare(`UPDATE joi_user_action_requests
        SET status = 'APPLIED', applied_at = COALESCE(applied_at, ?), updated_at = ?
        WHERE action_id = ? AND input_id = ? AND status IN ('RESOLVED', 'APPLIED')`).run(
        now, now, input.actionId, input.inputId,
      );
      if (action.changes !== 1) throw new Error("joi_user_action_not_resolved");
      const turn = connection.prepare(`UPDATE joi_turns SET status = 'COMPLETED', updated_at = ?
        WHERE turn_id = ? AND input_id = ?`).run(now, input.turnId, input.inputId);
      if (turn.changes !== 1) throw new Error("joi_turn_input_mismatch");
      connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'CONSUMED', clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?
        WHERE input_id = ?`).run(now, input.inputId);
      connection.prepare(`UPDATE joi_automation_runs SET status = 'COMPLETED', result = 'COMPLETED', completed_at = ?, reason_code = NULL
        WHERE input_id = ? AND status IN ('PENDING', 'RUNNING', 'BLOCKED')`).run(now, input.inputId);
      consumeGoalReplyInput(connection, input.inputId);
      connection.prepare("UPDATE joi_inbox_messages SET automation_routine_id = NULL WHERE input_id = ?").run(input.inputId);
    });
  }

  async createTurn(input: {
    selectionReason?: string;
    expectedGoalEpoch?: number;
    workbenchId: string;
    createdAt: string;
    inputId: string;
    modelRevisionId?: string;
    requirementsRevision?: number;
    sessionId: string;
    sessionGeneration?: number;
    sourceRevisionId?: string;
    turnId: string;
  }): Promise<void> {
    this.database.transaction((connection) => {
      assertGoalTurnClaim(connection,input);
      rebaseRecoveryAtClaim(connection,input.inputId,input.createdAt,this.capacity);
      const automationRunId = admitAutomationRun(connection, input.inputId, input.workbenchId);
      connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, workbench_id, session_id, source_revision_id, model_revision_id, requirements_revision, status, created_at, updated_at, automation_run_id, source_change_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'RUNNING', ?, ?, ?, ?)`).run(
        input.turnId, input.inputId, input.workbenchId, input.sessionId, input.sourceRevisionId ?? null,
        input.modelRevisionId ?? null, input.requirementsRevision ?? null, input.createdAt, input.createdAt, automationRunId, input.selectionReason ?? null,
      );
      connection.prepare(`UPDATE joi_inbox_messages SET status = 'ROUTED', workbench_id = ?, updated_at = ?,
        session_generation=MAX(session_generation,?) WHERE input_id = ? AND status <> 'CONSUMED'`)
        .run(input.workbenchId, input.createdAt, input.sessionGeneration ?? 0, input.inputId);
      claimInterjectionReview(connection,input.inputId,input.turnId);
    });
  }

  async assertTurnActive(turnId: string, mode: "ACTIVE" | "COMPLETION" = "ACTIVE"): Promise<void> {
    this.database.transaction(db => assertGoalTurnCurrent(db,turnId,mode));
  }

  async hasCommittedDispatch(turnId: string, planId?: string): Promise<boolean> {
    return this.database.transaction(db => planId === undefined
      ? db.prepare("SELECT 1 FROM dispatch_plans WHERE turn_id=? LIMIT 1").get(turnId) !== undefined
      : db.prepare("SELECT 1 FROM dispatch_plans WHERE dispatch_plan_id=? AND turn_id=?").get(planId, turnId) !== undefined);
  }

  async finalizeInput(inputId: string, turnId: string, completion?: JoiInputCompletion): Promise<unknown> {
    const now=this.#clock.now().toISOString();
    this.database.transaction(db => {
      assertGoalTurnCurrent(db,turnId,"COMPLETION");
      const owner=db.prepare("SELECT goal_input_id,epoch FROM joi_main_turn_supervision WHERE turn_id=? AND input_id=?").get(turnId,inputId);
      if (owner===undefined) throw new DomainError("joi_turn_fenced","The goal completion owner is unavailable.");
      const payload=JSON.stringify(completion ?? null);
      const previous=db.prepare("SELECT completion_json FROM joi_turn_finalizations WHERE turn_id=?").get(turnId);
      if (previous!==undefined && previous.completion_json!==payload) throw new DomainError("joi_finalization_conflict","The finalization identity already has a different outcome.");
      db.prepare(`INSERT INTO joi_turn_finalizations(turn_id,input_id,goal_input_id,epoch,completion_json,status,next_retry_at,created_at,updated_at)
        VALUES (?,?,?,?,?,'PENDING',?,?,?) ON CONFLICT(turn_id) DO NOTHING`).run(turnId,inputId,String(owner.goal_input_id),Number(owner.epoch),payload,now,now,now);
      db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS',next_check_at=CASE WHEN next_check_at IS NULL OR next_check_at>? THEN ? ELSE next_check_at END WHERE goal_input_id=?")
        .run(new Date(Date.parse(now)+180_000).toISOString(),new Date(Date.parse(now)+180_000).toISOString(),String(owner.goal_input_id));
    });
    try {
      const result=await this.completeInput(inputId,turnId,completion);
      this.database.transaction(db => db.prepare("UPDATE joi_turn_finalizations SET status='COMPLETED',updated_at=? WHERE turn_id=? AND status='PENDING'").run(now,turnId));
      return result;
    }
    catch (error: unknown) {
      if (retryableFinalizationError(error)) throw new DomainError("joi_turn_finalization_pending","The committed execution is waiting for durable finalization.");
      this.database.transaction(db => db.prepare("UPDATE joi_turn_finalizations SET status='FENCED',reason_code='finalization_rejected',updated_at=? WHERE turn_id=? AND status='PENDING'").run(now,turnId));
      throw error;
    }
  }

  async reconcileFinalizations(): Promise<void> {
    const now=this.#clock.now().toISOString();
    const rows=this.database.transaction(db => db.prepare(`SELECT f.*,l.epoch AS current_epoch,g.canceled_at,g.dismissed_at FROM joi_turn_finalizations f
      JOIN joi_goal_liveness l ON l.goal_input_id=f.goal_input_id JOIN joi_inbox_messages g ON g.input_id=f.goal_input_id
      WHERE f.status='PENDING' AND f.next_retry_at<=? ORDER BY f.next_retry_at,f.turn_id LIMIT 25`).all(now));
    for (const row of rows) {
      const turnId=String(row.turn_id);
      try {
        if (row.epoch!==row.current_epoch || row.canceled_at!==null || row.dismissed_at!==null) throw new DomainError("joi_turn_fenced","The completion belongs to a revoked goal epoch.");
        const completion=JSON.parse(String(row.completion_json)) as JoiInputCompletion | null;
        await this.completeInput(String(row.input_id),turnId,completion ?? undefined);
        this.database.transaction(db => db.prepare("UPDATE joi_turn_finalizations SET status='COMPLETED',updated_at=? WHERE turn_id=? AND status='PENDING'").run(now,turnId));
      } catch (error: unknown) {
        const retry=retryableFinalizationError(error);
        const next=new Date(Date.parse(now)+Math.min(180_000,2_000*2**Math.min(7,Number(row.attempts)))).toISOString();
        this.database.transaction(db => {
          db.prepare(`UPDATE joi_turn_finalizations SET status=?,attempts=attempts+1,next_retry_at=?,reason_code=?,updated_at=? WHERE turn_id=? AND status='PENDING'`)
            .run(retry ? 'PENDING' : 'FENCED',next,retry ? 'finalization_storage_unavailable' : 'finalization_rejected',now,turnId);
          if (!retry) {
            db.prepare("UPDATE joi_turns SET status='ABORTED',updated_at=? WHERE turn_id=? AND status='RUNNING'").run(now,turnId);
            db.prepare("UPDATE joi_main_turn_supervision SET state='SETTLED',updated_at=? WHERE turn_id=?").run(now,turnId);
          }
        });
      }
    }
  }

  async validateSynthesisState(inputId: string, draft: GoalSynthesisDraft | undefined, outcome: GoalSynthesisOutcome): Promise<void> {
    this.database.transaction(connection => {
      const input = connection.prepare(`SELECT goal_input_id,workbench_id,result_revision,requirements_revision
        FROM joi_inbox_messages WHERE input_id=? AND input_id LIKE 'joi_result_input:goal:%'`).get(inputId);
      if (typeof input?.goal_input_id !== "string" || typeof input.workbench_id !== "string" || typeof input.result_revision !== "number") {
        throw new DomainError("goal_synthesis_state_invalid", "Synthesis requires a versioned goal input.");
      }
      if (outcome === "RESULT_CONTINUE") assertMaterialContinuationDraft(draft, loadGoalRequirements(connection, input.goal_input_id)?.requirements);
      buildGoalSynthesisState(connection, { goalInputId: input.goal_input_id, workbenchId: input.workbench_id,
        resultRevision: input.result_revision, requirementsRevision: Number(input.requirements_revision ?? 0),
        requireCoverage: outcome === "RESULT_SYNTHESIZED",
        ...(draft === undefined ? {} : { draft }) });
    });
  }

  async deferObsoleteSynthesis(inputId: string, turnId?: string): Promise<boolean> {
    return this.database.transaction(connection => {
      const row = connection.prepare(`SELECT i.status, (${STALE_GOAL_SYNTHESIS_SQL}) AS stale,
        (${GOAL_SYNTHESIS_WAITING_FOR_RESULTS_SQL}) AS waiting_for_results, gate.status AS gate_status
        FROM joi_inbox_messages i LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.goal_input_id
        WHERE i.input_id = ? AND i.result_revision IS NOT NULL AND i.input_id GLOB 'joi_result_input:goal:*'`).get(inputId);
      if (row === undefined) return false;
      const retire = row.stale === 1 || row.status === "CONSUMED";
      if (!retire && row.waiting_for_results !== 1 && (row.gate_status === null || row.gate_status === "OPEN")) return false;
      const now = this.#clock.now().toISOString();
      if (turnId !== undefined) connection.prepare(`UPDATE joi_turns SET status = 'ABORTED', updated_at = ?
        WHERE input_id = ? AND turn_id = ? AND status = 'RUNNING'`).run(now, inputId, turnId);
      connection.prepare(`UPDATE joi_inbox_messages SET status = ?, updated_at = ?
        WHERE input_id = ? AND status IN ('PENDING', 'ROUTED')`).run(retire ? "CONSUMED" : "PENDING", now, inputId);
      return true;
    });
  }

  async consumeObsoletePartnerAnswerReview(inputId: string): Promise<boolean> {
    return this.database.transaction(db => consumeObsoletePartnerAnswerReview(db,inputId,this.#clock.now().toISOString()));
  }

  async deferInterjectionTurn(inputId:string,turnId:string):Promise<boolean> {
    return this.database.transaction(db=>deferInterjectionTurn(db,inputId,turnId,this.#clock.now().toISOString()));
  }

  async completeInput(inputId: string, turnId: string, completion?: JoiInputCompletion) {
    return this.database.transaction((connection) => {
      if ((completion?.outcome === "DIRECT_ANSWER" || completion?.outcome === "TEAM_READY")
        && connection.prepare("SELECT 1 FROM joi_turns WHERE turn_id=? AND input_id=? AND status='COMPLETED'").get(turnId, inputId) !== undefined) return undefined;
      assertGoalTurnCurrent(connection,turnId,"COMPLETION");
      const now = this.#clock.now().toISOString();
      if(deferInterjectionTurn(connection,inputId,turnId,now))return undefined;
      clearJoiTurnRetryState(connection, inputId);
      const superseded = consumeSupersededGoalSynthesis(connection, inputId, now);
      if (superseded !== null) {
        const completedTurn = connection.prepare(`UPDATE joi_turns SET status = 'COMPLETED', updated_at = ?
          WHERE turn_id = ? AND input_id = ?`).run(now, turnId, inputId);
        if (completedTurn.changes !== 1) throw new Error("joi_turn_input_mismatch");
        return { ...superseded, goalOutcomePersisted: false };
      }
      const resumeGate = connection.prepare(`SELECT gate.status, i.goal_input_id, gate.resume_input_id
        FROM joi_inbox_messages i
        JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.goal_input_id
        WHERE i.input_id = ?`).get(inputId) as { goal_input_id?: unknown; resume_input_id?: unknown; status?: unknown } | undefined;
      if (resumeGate?.status === "REVIEWING" && resumeGate.resume_input_id === inputId) {
        throw new DomainError("goal_resume_required", "Review the queued goal and call goal_resume before ending this recovery turn.");
      }
      const originalGate = connection.prepare(`SELECT gate.status, i.goal_input_id, gate.resume_input_id, gate.reason_code
        FROM joi_inbox_messages i
        JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.input_id
        WHERE i.input_id = ?`).get(inputId) as { goal_input_id?: unknown; resume_input_id?: unknown; status?: unknown; reason_code?: unknown } | undefined;
      const directGate = resumeGate ?? originalGate;
      assertRecoveryPostcondition(connection, inputId, turnId, now, this.capacity);
      if (directGate !== undefined && directGate.status !== "OPEN") {
        connection.prepare("UPDATE joi_turns SET status = 'COMPLETED', updated_at = ? WHERE turn_id = ? AND input_id = ?")
          .run(now, turnId, inputId);
        if (typeof directGate.goal_input_id === "string") {
          const pendingStatus = inputId.startsWith("joi_goal_resume:goal:") ? "CONSUMED" : "PENDING";
          connection.prepare(`UPDATE joi_inbox_messages SET status = ?, updated_at = ?
            WHERE input_id = ? AND status <> 'CLARIFICATION_REQUIRED'`).run(pendingStatus, now, inputId);
        }
        return undefined;
      }
      const checkpoint = connection.prepare(`SELECT COALESCE(i.goal_input_id, i.input_id) AS goal_input_id, t.requirements_revision, t.status
        FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id = t.input_id WHERE t.turn_id = ? AND t.input_id = ?`).get(turnId, inputId);
      const requirements = typeof checkpoint?.goal_input_id === "string" ? loadGoalRequirements(connection, checkpoint.goal_input_id) : null;
      const epoch = typeof checkpoint?.goal_input_id === "string"
        ? connection.prepare("SELECT reopened_at FROM joi_inbox_messages WHERE input_id=?").get(checkpoint.goal_input_id)?.reopened_at : undefined;
      const completionTime = typeof epoch === "string" && epoch > now ? epoch : now;
      if (requirements !== null) {
        // A plain first-source reply can finish without a Work contract. Its sources remain
        // available for any later execution, which still requires a fresh contract checkpoint.
        const initialAssignment = originalGate?.status === "OPEN" && originalGate.reason_code === "workbench_selection_invalid"
          && originalGate.resume_input_id === null;
        const initialDirectReply = completion?.outcome === "DIRECT_ANSWER" && completion.committedByTool !== true
          && checkpoint?.goal_input_id === inputId && checkpoint.requirements_revision === 0
          && hasOnlyInitialRequirementSource(requirements) && (directGate === undefined || initialAssignment) && typeof epoch !== "string"
          && connection.prepare(`SELECT 1 FROM joi_inbox_messages i WHERE i.input_id = ? AND i.automation_routine_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = i.input_id)
            AND NOT EXISTS (SELECT 1 FROM joi_goal_result_sets r WHERE r.original_input_id = i.input_id)`).get(inputId) !== undefined;
        if (!initialDirectReply) {
          assertCurrentRequirements(requirements, typeof checkpoint?.requirements_revision === "number" ? checkpoint.requirements_revision : undefined);
          consumeSatisfiedRequirementsReviews(connection, requirements, now);
          enqueueGoalRequirementsReview(connection, requirements, now);
        }
      }
      if ((completion?.outcome === "DIRECT_ANSWER" || completion?.outcome === "TEAM_READY")
        && (checkpoint?.goal_input_id === inputId || inputId.startsWith("joi_goal_resume:goal:"))
        && requiresWorkBackedAcceptance(requirements?.requirements ?? [])) {
        throw new DomainError("goal_requirements_distinct_acceptance_required", "Use Work to obtain the required delivery receipt, review or approval before completing this goal.");
      }
      // A user retry reuses the goal id, so its prior result row remains present. A Turn that
      // finishes without adding Work must not inherit that old completion as its own outcome.
      // An explicit direct answer may close a follow-up about the existing evidence; an inferred
      // answer (including planning prose from a tool-less Turn) cannot silently finish the goal.
      // When the Turn did produce a visible answer, raise it as a question instead of failing:
      // a retry would re-run the same answer and burn the crash-loop breaker on it.
      const staleFollowup = connection.prepare(`SELECT i.reopened_at, o.disposition
        FROM joi_inbox_messages i JOIN joi_goal_outcomes o ON o.input_id = i.input_id
        WHERE i.input_id = ? AND i.goal_input_id IS NULL AND i.reopened_at IS NOT NULL
          AND o.completed_at < i.reopened_at`).get(inputId) as { disposition?: unknown; reopened_at?: unknown } | undefined;
      if (typeof staleFollowup?.reopened_at === "string") {
        const newWork = connection.prepare(`SELECT 1 FROM work_items
          WHERE input_id = ? AND created_at >= ? LIMIT 1`).get(inputId, staleFollowup.reopened_at);
        if (newWork === undefined) {
          const explicitDirect = completion?.outcome === "DIRECT_ANSWER" && completion.committedByTool === true
            && (staleFollowup.disposition === "COMPLETED" || staleFollowup.disposition === "ACCEPTED_WITH_GAPS");
          const inferredSummary = completion === undefined ? "" : normalizeCompletionSummary(completion.completionSummary);
          if (!explicitDirect && inferredSummary !== "") {
            const completedTurn = connection.prepare(`UPDATE joi_turns SET status = 'COMPLETED', updated_at = ?
              WHERE turn_id = ? AND input_id = ?`).run(now, turnId, inputId);
            if (completedTurn.changes !== 1) throw new Error("joi_turn_input_mismatch");
            this.#raiseFollowupConfirmation(connection, inputId, inferredSummary, now);
            return undefined;
          }
          if (!explicitDirect) {
            throw new DomainError("joi_goal_followup_without_work", "A continued goal needs new Work or an explicit direct answer.");
          }
          const summary = normalizeCompletionSummary(completion.completionSummary);
          if (summary === "") throw new DomainError("joi_goal_followup_summary_empty", "A direct follow-up needs a visible answer.");
          connection.prepare(`UPDATE joi_goal_outcomes SET disposition = 'COMPLETED',
            completion_summary = ?, completed_at = ?, updated_at = ?, requirements_revision = ?, completion_key = ? WHERE input_id = ?`)
            .run(summary, completionTime, now, requirements?.revision ?? null, `turn:${turnId}`, inputId);
        }
      }
      const review = connection.prepare(`SELECT goal_input_id FROM joi_inbox_messages
        WHERE input_id = ? AND input_id LIKE 'joi_harness_review:goal:%'`).get(inputId) as Row | undefined;
      if (typeof review?.goal_input_id === "string") {
        // This is intentionally inferred from mechanical facts rather than from the
        // model's prose: a normal completed review must not leave an ACTIVE map that
        // the periodic recovery pass later mislabels as historical corruption.
        clearCompletedReviewMap(connection, review.goal_input_id, turnId, now);
      }
      if (completion === undefined) {
        connection.prepare("UPDATE joi_turns SET status = 'COMPLETED', updated_at = ? WHERE turn_id = ?").run(now, turnId);
      } else {
        const completedTurn = connection.prepare(`UPDATE joi_turns SET status = 'COMPLETED', updated_at = ?
          WHERE turn_id = ? AND input_id = ?`).run(now, turnId, inputId);
        if (completedTurn.changes !== 1) throw new Error("joi_turn_input_mismatch");
      }
      const synthesis = connection.prepare(`SELECT goal_input_id, result_revision FROM joi_inbox_messages
        WHERE input_id = ?`).get(inputId) as { goal_input_id?: unknown; result_revision?: unknown } | undefined;
      if (typeof synthesis?.goal_input_id === "string" && typeof synthesis.result_revision === "number") {
        const synthesisGate = connection.prepare("SELECT status FROM joi_goal_execution_gates WHERE goal_input_id = ?")
          .get(synthesis.goal_input_id) as { status?: unknown } | undefined;
        if (synthesisGate !== undefined && synthesisGate.status !== "OPEN") {
          connection.prepare("UPDATE joi_inbox_messages SET status = 'PENDING', updated_at = ? WHERE input_id = ?")
            .run(now, inputId);
          return { goalInputId: synthesis.goal_input_id, goalOutcomePersisted: false, resultRevision: synthesis.result_revision };
        }
        const current = connection.prepare(`SELECT revision FROM joi_goal_result_sets
          WHERE original_input_id = ?`).get(synthesis.goal_input_id) as { revision?: unknown } | undefined;
        if (typeof current?.revision !== "number") throw new Error("goal_result_set_invalid");
        if (current.revision !== synthesis.result_revision
          || completion === undefined
          || !["RESULT_SYNTHESIZED", "RESULT_CONTINUE", "RESULT_BLOCKED"].includes(completion.outcome)) {
          connection.prepare(`UPDATE joi_inbox_messages SET status = 'PENDING', updated_at = ? WHERE input_id = ?`)
            .run(now, inputId);
          return { goalInputId: synthesis.goal_input_id, goalOutcomePersisted: false, resultRevision: synthesis.result_revision };
        }
        const activeWork = connection.prepare(`SELECT 1 FROM work_items
          WHERE input_id = ? AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELED') LIMIT 1`).get(synthesis.goal_input_id);
        if (activeWork !== undefined) {
          // Recovery reopened the goal while this result Turn was running. Do not publish a
          // stale goal outcome or advance synthesized_revision; a later result reactivates it.
          connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
            WHERE input_id = ? AND status <> 'CLARIFICATION_REQUIRED'`).run(now, inputId);
          return { goalInputId: synthesis.goal_input_id, goalOutcomePersisted: false, resultRevision: synthesis.result_revision };
        }
        const summary = normalizeCompletionSummary(completion.completionSummary);
        if (summary === "") throw new DomainError("joi_goal_synthesis_summary_empty", "Goal synthesis must include a visible summary.");
        const existingCommit = connection.prepare(`SELECT 1 FROM joi_goal_outcome_history
          WHERE goal_input_id=? AND result_revision=? AND requirements_revision=?`)
          .get(synthesis.goal_input_id, synthesis.result_revision, requirements?.revision ?? 0);
        const currentCommit = connection.prepare(`SELECT goal.reopened_at,o.completed_at FROM joi_inbox_messages goal
          JOIN joi_goal_outcomes o ON o.input_id=goal.input_id WHERE goal.input_id=? AND o.result_revision=?
            AND COALESCE(o.requirements_revision,0)=?`).get(synthesis.goal_input_id,synthesis.result_revision,requirements?.revision ?? 0);
        const reopenedAt = typeof currentCommit?.reopened_at === "string" ? currentCommit.reopened_at : undefined;
        const explicitResume = reopenedAt !== undefined && inputId.endsWith(`:resume:${String(Date.parse(reopenedAt))}`)
          && typeof currentCommit?.completed_at === "string" && reopenedAt > currentCommit.completed_at;
        const coverageRefresh = inputId.endsWith(":coverage") && currentCommit !== undefined
          && (checkpoint?.status === "RUNNING" || checkpoint?.status === "WAITING");
        if (existingCommit !== undefined && !explicitResume && !coverageRefresh) {
          connection.prepare("UPDATE joi_inbox_messages SET status='CONSUMED',updated_at=? WHERE input_id=? AND status<>'CLARIFICATION_REQUIRED'").run(now,inputId);
          return { goalInputId: synthesis.goal_input_id, goalOutcomePersisted: false, resultRevision: synthesis.result_revision };
        }
        const committedAt = explicitResume && reopenedAt > completionTime ? reopenedAt : completionTime;
        const disposition = completion.outcome === "RESULT_SYNTHESIZED" ? "COMPLETED"
          : completion.outcome === "RESULT_CONTINUE" ? "CONTINUE" : "BLOCKED";
        if (disposition === "CONTINUE") assertMaterialContinuationDraft(completion.synthesisState, requirements?.requirements);
        const previousContinuation = disposition === "CONTINUE" ? connection.prepare(`
          SELECT o.synthesis_state_json FROM joi_goal_outcomes o JOIN joi_inbox_messages g ON g.input_id = o.input_id
          JOIN joi_harness_maps m ON m.goal_input_id = o.input_id AND m.reviewed_revision >= o.result_revision
          WHERE o.input_id = ? AND o.disposition = 'CONTINUE' AND o.completed_at >= COALESCE(g.reopened_at, g.created_at)`)
          .get(synthesis.goal_input_id) : undefined;
        const progressAfterRevision = disposition === "CONTINUE" && existingCommit === undefined
          ? Number(connection.prepare("SELECT result_revision FROM joi_goal_outcomes WHERE input_id=?").get(synthesis.goal_input_id)?.result_revision ?? 0)
          : undefined;
        const { state: synthesisState, repeatedGaps } = assessGoalSynthesis(connection, {
          goalInputId: synthesis.goal_input_id, workbenchId: requirements?.workbenchId ?? String(connection.prepare("SELECT workbench_id FROM joi_inbox_messages WHERE input_id=?").get(inputId)?.workbench_id),
          resultRevision: synthesis.result_revision, requirementsRevision: requirements?.revision ?? 0,
          requireCoverage: disposition === "COMPLETED",
          ...(progressAfterRevision === undefined ? {} : { progressAfterRevision }),
          ...(completion.synthesisState === undefined ? {} : { draft: completion.synthesisState }),
        }, readStoredSynthesisState(previousContinuation?.synthesis_state_json));
        if (disposition === "COMPLETED") {
          const completedWork = connection.prepare(`SELECT 1 FROM work_items
            WHERE input_id = ? AND status = 'COMPLETED' LIMIT 1`).get(synthesis.goal_input_id);
          if (completedWork === undefined) {
            throw new DomainError("joi_goal_synthesis_without_completed_work", "A completed goal synthesis requires verified completed Work.");
          }
        }
        const stalledRevision = repeatedGaps ? synthesis.result_revision : null;
        if (existingCommit === undefined) connection.prepare(`UPDATE joi_goal_liveness SET last_business_progress_at=MAX(COALESCE(last_business_progress_at,?),?)
          WHERE goal_input_id=?`).run(committedAt,committedAt,synthesis.goal_input_id);
        connection.prepare(`UPDATE joi_harness_maps SET continuation_stalled_revision = ?,
          continuation_allowance = CASE WHEN ? THEN MAX(continuation_allowance, continuation_used + 2) ELSE continuation_allowance END
          WHERE goal_input_id = ? AND status = 'ACTIVE'`)
          .run(stalledRevision, synthesisState.continuationProgress === true ? 1 : 0, synthesis.goal_input_id);
        connection.prepare(`INSERT INTO joi_goal_outcomes
          (input_id, result_revision, disposition, completion_summary, completed_at, updated_at, requirements_revision, synthesis_state_json, completion_key)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(input_id) DO UPDATE SET result_revision = excluded.result_revision,
            disposition = excluded.disposition, completion_summary = excluded.completion_summary, completed_at = excluded.completed_at,
            updated_at = excluded.updated_at, requirements_revision = excluded.requirements_revision, synthesis_state_json = excluded.synthesis_state_json,
            completion_key = excluded.completion_key
          WHERE excluded.result_revision >= joi_goal_outcomes.result_revision`).run(
          synthesis.goal_input_id, synthesis.result_revision, disposition, summary, committedAt, committedAt, requirements?.revision ?? null, JSON.stringify(synthesisState), `turn:${turnId}`,
        );
        connection.prepare(`INSERT INTO joi_goal_outcome_history
          (goal_input_id, result_revision, requirements_revision, disposition, completion_summary, completed_at, synthesis_state_json)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
          synthesis.goal_input_id, synthesis.result_revision, requirements?.revision ?? 0, disposition, summary, committedAt, JSON.stringify(synthesisState),
        );
        for (const item of [...synthesisState.claims, ...synthesisState.unresolved]) {
          for (const fogId of synthesisFogIds(item)) connection.prepare(`INSERT INTO joi_fog_dispositions (fog_id,turn_id,disposition)
            VALUES (?,?,?) ON CONFLICT DO NOTHING`).run(fogId, turnId, "statement" in item ? "RESOLVED" : "ADVISORY");
        }
        recordGoalDelivery(connection, { goalId: synthesis.goal_input_id, turnId, resultRevision: synthesis.result_revision,
          requirementsRevision: requirements?.revision ?? 0, completion, now });
        connection.prepare(`UPDATE joi_goal_result_sets SET synthesized_revision = ?, synthesized_requirements_revision = ?, updated_at = ?
          WHERE original_input_id = ? AND revision = ?`).run(
          synthesis.result_revision, requirements?.revision ?? null, now, synthesis.goal_input_id, synthesis.result_revision,
        );
        const reviewEpoch = coverageRefresh ? `coverage:${turnId}` : explicitResume ? reopenedAt : undefined;
        if (reviewEpoch !== undefined) {
          connection.prepare(`UPDATE joi_harness_maps SET review_recovery_epoch=?,revision=revision+1,updated_at=?
            WHERE goal_input_id=? AND status='ACTIVE' AND review_recovery_epoch IS NOT ?`)
            .run(reviewEpoch,now,synthesis.goal_input_id,reviewEpoch);
        }
        retireSupersededReviews(connection, synthesis.goal_input_id, now);
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
          WHERE goal_input_id = ? AND result_revision = ? AND requirements_revision IS ?
            AND input_id LIKE 'joi_result_input:%' AND status = 'PENDING'`).run(now, synthesis.goal_input_id, synthesis.result_revision, requirements?.revision ?? null);
        connection.prepare(`UPDATE partner_result_events SET consumed_at = ? WHERE event_id IN (
          SELECT event_id FROM joi_goal_result_members WHERE original_input_id = ? AND revision <= ?
        ) AND consumed_at IS NULL`).run(now, synthesis.goal_input_id, synthesis.result_revision);
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
          WHERE input_id = ? AND status <> 'CLARIFICATION_REQUIRED'`).run(now, inputId);
        consumeGoalReplyInput(connection, inputId);
        return { disposition, goalInputId: synthesis.goal_input_id, goalOutcomePersisted: true, resultRevision: synthesis.result_revision };
      }
      const resumedGoal = completion?.committedByTool === true && inputId.startsWith("joi_goal_resume:goal:")
        && resumeGate?.status === "OPEN" && resumeGate.resume_input_id === inputId && typeof resumeGate.goal_input_id === "string"
        ? connection.prepare(`SELECT g.input_id FROM joi_inbox_messages g JOIN joi_inbox_messages resume ON resume.input_id = ?
          WHERE g.input_id = ? AND g.goal_input_id IS NULL AND g.workbench_id = resume.workbench_id
            AND g.status = 'CONSUMED' AND g.canceled_at IS NULL AND g.failed_at IS NULL
            AND g.dismissed_at IS NULL AND g.clarification_reason_code IS NULL
            AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = g.input_id)
            AND NOT EXISTS (SELECT 1 FROM joi_goal_result_sets rs WHERE rs.original_input_id = g.input_id AND rs.revision > 0)`)
          .get(inputId, resumeGate.goal_input_id)?.input_id
        : undefined;
      if ((completion?.outcome === "DIRECT_ANSWER" || completion?.outcome === "TEAM_READY")
        && (checkpoint?.goal_input_id === inputId || typeof resumedGoal === "string")) {
        const summary = normalizeCompletionSummary(completion.completionSummary);
        if (summary === "") throw new Error("joi_turn_completion_invalid");
        connection.prepare(`INSERT INTO joi_turn_completions
          (input_id, turn_id, outcome_kind, completion_summary, completed_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(input_id) DO UPDATE SET turn_id = excluded.turn_id,
            outcome_kind = excluded.outcome_kind, completion_summary = excluded.completion_summary,
            completed_at = excluded.completed_at, updated_at = excluded.updated_at`).run(
          inputId, turnId, completion.outcome, summary, completionTime, now,
        );
        if (typeof resumedGoal === "string") {
          // The Turn completion belongs to its input; the user's result journal belongs to the goal.
          connection.prepare(`INSERT INTO joi_goal_result_history (result_id, goal_input_id, source_key, completed_at, status, body)
            VALUES (lower(hex(randomblob(16))), ?, ?, ?, 'COMPLETED', ?)
            ON CONFLICT(goal_input_id, source_key) DO NOTHING`).run(resumedGoal, `turn:${turnId}`, completionTime, summary);
        }
      }
      connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
        WHERE input_id = ? AND status <> 'CLARIFICATION_REQUIRED'`).run(now, inputId);
      connection.prepare(`UPDATE joi_automation_runs SET status = 'COMPLETED', result = 'COMPLETED', completed_at = ?, reason_code = NULL
        WHERE input_id = ? AND status IN ('PENDING', 'RUNNING', 'BLOCKED')
          AND EXISTS (SELECT 1 FROM joi_inbox_messages WHERE input_id = ? AND status = 'CONSUMED')
          AND NOT EXISTS (SELECT 1 FROM joi_automations a JOIN joi_harness_maps m ON m.goal_input_id = joi_automation_runs.input_id
            WHERE a.routine_id = joi_automation_runs.routine_id AND a.target_kind = 'GOAL_CONTINUATION' AND m.status = 'ACTIVE')`).run(now, inputId, inputId);
      connection.prepare(`UPDATE joi_automation_runs SET status = 'RUNNING', result = 'RUNNING', reason_code = NULL
        WHERE input_id = ? AND status IN ('PENDING', 'RUNNING', 'BLOCKED')
          AND EXISTS (SELECT 1 FROM joi_automations a JOIN joi_harness_maps m ON m.goal_input_id = joi_automation_runs.input_id
            WHERE a.routine_id = joi_automation_runs.routine_id AND a.target_kind = 'GOAL_CONTINUATION' AND m.status = 'ACTIVE')`).run(inputId);
      connection.prepare("UPDATE joi_inbox_messages SET automation_routine_id = NULL WHERE input_id = ?").run(inputId);
      commitBlockedGoalHandoff(connection,inputId,completion,now);
      consumeGoalReplyInput(connection, inputId);
      connection.prepare("UPDATE partner_result_events SET consumed_at = ? WHERE input_id = ? AND consumed_at IS NULL").run(now, inputId);
      if (resumeGate?.status === "OPEN" && resumeGate.resume_input_id === inputId && typeof resumeGate.goal_input_id === "string") {
        enqueuePartnerAnswerReview(connection,resumeGate.goal_input_id,inputId,now);
      }
      const historicalRecovery = inputId.startsWith("joi_goal_resume:goal:") ? connection.prepare(`SELECT i.goal_input_id, i.workbench_id, m.review_recovery_epoch
        FROM joi_inbox_messages i JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.goal_input_id
        JOIN joi_inbox_messages goal ON goal.input_id = i.goal_input_id
        JOIN joi_harness_maps m ON m.goal_input_id = goal.input_id
        LEFT JOIN joi_goal_outcomes outcome ON outcome.input_id = goal.input_id
        WHERE i.input_id = ? AND gate.resume_input_id = i.input_id AND gate.status = 'OPEN'
          AND m.review_recovery_epoch = goal.reopened_at
          AND (outcome.completed_at IS NULL OR m.review_recovery_epoch > outcome.completed_at)`).get(inputId) : undefined;
      if (typeof historicalRecovery?.goal_input_id === "string" && typeof historicalRecovery.workbench_id === "string"
        && typeof historicalRecovery.review_recovery_epoch === "string") {
        enqueueGoalResultSynthesis(connection, historicalRecovery.goal_input_id, historicalRecovery.workbench_id, now, historicalRecovery.review_recovery_epoch);
      }
      return undefined;
    });
  }

  async recordTurnProgress(turnId: string, progress: { formalOutputStarted: boolean; sideEffectStarted: boolean }): Promise<void> {
    this.database.transaction((connection) => connection.prepare(`UPDATE joi_turns
      SET formal_output_started = MAX(formal_output_started, ?), side_effect_started = MAX(side_effect_started, ?), updated_at = ?
      WHERE turn_id = ?`).run(
      progress.formalOutputStarted ? 1 : 0,
      progress.sideEffectStarted ? 1 : 0,
      this.#clock.now().toISOString(),
      turnId,
    ));
  }

  async recordTurnActivity(turnId: string, activity: { sequence: number; kind: "DATA" | "TOOL_PROGRESS" | "LIFECYCLE"; bytes: number; observedAt?: string; semanticObservedAt?: string }): Promise<void> {
    if (!Number.isSafeInteger(activity.sequence) || activity.sequence<1 || !Number.isSafeInteger(activity.bytes) || activity.bytes<0) return;
    if (activity.kind==='DATA' && activity.bytes===0) return;
    const now=this.#clock.now().toISOString();
    const observedAt=activity.observedAt ?? now;
    const semanticAt=activity.semanticObservedAt ?? (activity.kind==='LIFECYCLE' ? observedAt : null);
    this.database.transaction(db => db.prepare(`UPDATE joi_main_turn_supervision SET event_sequence=?,last_data_at=?,
      last_semantic_progress_at=COALESCE(?,last_semantic_progress_at),updated_at=?
      WHERE turn_id=? AND state='RUNNING' AND event_sequence<?
        AND epoch=(SELECT epoch FROM joi_goal_liveness WHERE goal_input_id=joi_main_turn_supervision.goal_input_id)`)
      .run(activity.sequence,observedAt,semanticAt,now,turnId,activity.sequence));
  }

  async updateTurnSource(turnId: string, sourceRevisionId: string, modelRevisionId: string, reason?: string): Promise<void> {
    this.database.transaction((connection) => connection.prepare(`UPDATE joi_turns
      SET source_revision_id = ?, model_revision_id = ?, source_change_reason = ?, updated_at = ? WHERE turn_id = ?`).run(
      sourceRevisionId, modelRevisionId, reason ?? null, this.#clock.now().toISOString(), turnId,
    ));
  }

  async failTurn(inputId: string, turnId: string, failure?: { reasonCode: string; reviewReplaySafe?: boolean; replaySafe?: boolean }): Promise<void> {
    this.database.transaction((connection) => {
      const now = this.#clock.now().toISOString();
      if (this.#settleFailedTurn(connection, inputId, turnId, now, failure)) recoverInterruptedGoalReviews(connection, now);
    });
  }

  /** Called by the exclusive desktop writer before any Turn can be started. */
  async recoverOnBoot(): Promise<void> {
    this.database.transaction((connection) => {
      const now = this.#clock.now().toISOString();
      connection.prepare(`UPDATE joi_main_turn_supervision SET state='SETTLED',updated_at=? WHERE turn_id IN
        (SELECT turn_id FROM joi_turn_finalizations WHERE status='PENDING')`).run(now);
      const interrupted = connection.prepare(`SELECT t.turn_id, t.input_id,
        COALESCE(direct.completed_at, synthesis.completed_at) AS completed_at
        FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id = t.input_id
        LEFT JOIN joi_turn_completions direct ON direct.input_id = t.input_id AND direct.turn_id = t.turn_id
        LEFT JOIN joi_goal_outcomes synthesis ON synthesis.input_id = i.goal_input_id
          AND synthesis.completion_key = 'turn:' || t.turn_id AND synthesis.result_revision = i.result_revision
        WHERE t.status = 'RUNNING' AND NOT EXISTS(SELECT 1 FROM joi_turn_finalizations f WHERE f.turn_id=t.turn_id AND f.status='PENDING')
        ORDER BY t.created_at, t.turn_id`).all() as {
        turn_id: string; input_id: string; completed_at: string | null;
      }[];
      for (const { turn_id: turnId, input_id: inputId, completed_at: completedAt } of interrupted) {
        if (completedAt === null) {
          this.#settleFailedTurn(connection, inputId, turnId, now, { reasonCode: "joi_task_turn_interrupted" }, true);
          continue;
        }
        connection.prepare("UPDATE joi_turns SET status = 'COMPLETED', updated_at = ? WHERE turn_id = ?").run(now, turnId);
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
          WHERE input_id = ? AND status = 'ROUTED' AND (reopened_at IS NULL OR reopened_at <= ?)`)
          .run(now, inputId, completedAt);
      }
      recoverInterruptedGoalReviews(connection, now);
      importLegacyGoalQuestions(connection, now);
    });
  }

  #settleFailedTurn(connection: DatabaseSync, inputId: string, turnId: string, now: string,
    failure?: { reasonCode: string; reviewReplaySafe?: boolean; replaySafe?: boolean }, interruptedAtBoot = false): boolean {
    const turn = connection.prepare("SELECT status FROM joi_turns WHERE turn_id=? AND input_id=?").get(turnId,inputId);
    if (turn === undefined || !["PENDING","RUNNING","WAITING"].includes(String(turn.status))) return false;
    let recoverySettled=false;
    if (!interruptedAtBoot && (failure?.reasonCode==='joi_turn_outcome_uncommitted' || failure?.reasonCode==='joi_intent_postcondition_missing'
      || (failure?.reasonCode==='goal_independent_review_assignment_invalid'
        && connection.prepare('SELECT 1 FROM joi_goal_interjection_reviews WHERE turn_id=?').get(turnId)===undefined))
      && connection.prepare('SELECT 1 FROM joi_goal_interjection_reviews WHERE turn_id=? AND reviewed_at IS NULL').get(turnId)===undefined) {
      const currentRecovery=connection.prepare(`SELECT 1 FROM joi_goal_intents intent JOIN joi_goal_liveness l ON l.goal_input_id=intent.goal_input_id
        WHERE intent.input_id=? AND intent.status='RUNNING' AND intent.receipt_kind IS NULL AND intent.epoch=l.epoch
          AND NOT EXISTS(SELECT 1 FROM joi_main_turn_supervision s WHERE s.turn_id=? AND s.state IN ('STOPPING','STOP_UNCONFIRMED'))`).get(inputId,turnId);
      if(currentRecovery!==undefined){
        assertRecoveryPostcondition(connection,inputId,turnId,now,this.capacity);
        recoverySettled=connection.prepare("SELECT 1 FROM joi_goal_intents WHERE input_id=? AND receipt_kind IS NOT NULL").get(inputId)!==undefined;
      }
    }
    const publicReason = failure?.reasonCode;
    if (publicReason === "goal_independent_review_assignment_invalid" || publicReason === "goal_requirements_reply_unassigned") {
      connection.prepare("UPDATE joi_turns SET public_failure_reason_code=? WHERE turn_id=? AND input_id=?").run(publicReason,turnId,inputId);
    }
    const reviewFailure = inputId.startsWith("joi_harness_review:goal:") && failure?.reviewReplaySafe !== undefined;
    if (reviewFailure || failure?.replaySafe !== undefined) {
      const columns: string[] = [];
      const values: number[] = [];
      for (const [column, value] of [
        ["review_replay_safe", reviewFailure ? failure.reviewReplaySafe : undefined],
        ["failure_replay_safe", failure.replaySafe],
      ] as const) {
        if (value === undefined) continue;
        columns.push(`${column} = CASE WHEN ? = 1 AND NOT EXISTS (
          SELECT 1 FROM dispatch_plans plan WHERE plan.turn_id = joi_turns.turn_id) THEN 1 ELSE 0 END`);
        values.push(value ? 1 : 0);
      }
      connection.prepare(`UPDATE joi_turns SET ${columns.join(", ")}, status = 'FAILED', updated_at = ?
        WHERE turn_id = ? AND input_id = ? AND status IN ('PENDING','RUNNING','WAITING')`)
        .run(...values, now, turnId, inputId);
    } else connection.prepare("UPDATE joi_turns SET status = 'FAILED', updated_at = ? WHERE turn_id = ?").run(now, turnId);
    const superseded=connection.prepare(`SELECT 1 FROM joi_main_turn_supervision s
      JOIN joi_goal_liveness l ON l.goal_input_id=s.goal_input_id WHERE s.turn_id=? AND s.epoch<>l.epoch`).get(turnId);
    if (superseded!==undefined) return true;
    releaseIncompleteInterjectionDecision(connection,turnId);
    if (!interruptedAtBoot) {
      connection.prepare(`UPDATE joi_inbox_messages SET turn_failure_count=turn_failure_count+1,
        turn_failed_at=?,turn_failure_reason_code=?,turn_retry_at=NULL WHERE input_id=?`)
        .run(now,normalizeJoiFailureReasonCode(failure?.reasonCode??"joi_task_turn_interrupted"),inputId);
    }
    consumeSupersededGoalSynthesis(connection, inputId, now);
    // Active work and unproven mutations retain ownership instead of replaying the input.
    const liveWork = connection.prepare(`SELECT 1 FROM work_items
      WHERE input_id = ? AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELED') LIMIT 1`).get(inputId);
    // Synthesis owns a versioned input; ordinary input replay also considers its current cycle's history.
    const opened = connection.prepare(`SELECT i.reopened_at,
      CASE WHEN i.canceled_at IS NOT NULL OR i.dismissed_at IS NOT NULL OR EXISTS (
        SELECT 1 FROM joi_inbox_messages goal WHERE goal.input_id = i.goal_input_id
          AND (goal.canceled_at IS NOT NULL OR goal.dismissed_at IS NOT NULL)
      ) THEN 1 ELSE 0 END AS revoked
      FROM joi_inbox_messages i WHERE i.input_id = ?`)
      .get(inputId) as { reopened_at?: unknown; revoked?: unknown } | undefined;
    const openedAt = typeof opened?.reopened_at === "string" ? opened.reopened_at : null;
    const sideEffects = inputId.startsWith("joi_result_input:")
      ? connection.prepare(`SELECT 1 FROM joi_turns WHERE turn_id = ? AND side_effect_started = 1
        AND (status <> 'FAILED' OR COALESCE(failure_replay_safe, 0) <> 1) LIMIT 1`).get(turnId)
      : connection.prepare(`SELECT 1 FROM joi_turns WHERE input_id = ? AND side_effect_started = 1
        AND (status <> 'FAILED' OR COALESCE(failure_replay_safe, 0) <> 1)
        AND (? IS NULL OR created_at >= ?) LIMIT 1`).get(inputId, openedAt, openedAt);
    // Revocation of the goal also governs late failure cleanup of its derived inputs.
    const reviewNeedsBoundedRecovery = reviewFailure && (failure.reasonCode === "joi_turn_outcome_uncommitted" || failure.replaySafe !== undefined);
    const committedPlan = interruptedAtBoot && connection.prepare("SELECT 1 FROM dispatch_plans WHERE turn_id = ? LIMIT 1").get(turnId) !== undefined;
    const nextStatus = opened?.revoked === 1 || liveWork !== undefined || sideEffects !== undefined || reviewNeedsBoundedRecovery || committedPlan || recoverySettled ? "CONSUMED" : "PENDING";
    // Never kick a row that is waiting on the user back into the scheduler: an orphan
    // turn cleanup must not swallow a live question card (CLARIFICATION_REQUIRED).
    connection.prepare(`UPDATE joi_inbox_messages
      SET status = ?, updated_at = ? WHERE input_id = ? AND status NOT IN ('CONSUMED', 'CLARIFICATION_REQUIRED')`).run(nextStatus, now, inputId);
    if (failure !== undefined && nextStatus === "CONSUMED") {
      settleInterruptedJoiPlanning(connection,{now,inputId,reasonCode:normalizeJoiFailureReasonCode(failure.reasonCode)});
    }
    return true;
  }

  async recoverInterruptedGoalReviews(): Promise<void> {
    this.database.transaction((connection) => {
      const now=this.#clock.now().toISOString();
      const partnerGates = connection.prepare(`SELECT g.goal_input_id, g.question_id, g.question_version
        FROM joi_goal_execution_gates g JOIN joi_inbox_messages i ON i.input_id=g.goal_input_id
        WHERE g.reason_code='partner_selection_required' AND g.status='WAITING_INPUT'
          AND i.status='CLARIFICATION_REQUIRED' AND i.clarification_reason_code=g.reason_code
          AND i.failed_at IS NULL AND i.canceled_at IS NULL AND i.dismissed_at IS NULL`).all();
      for (const gate of partnerGates) {
        clarifyJoiInputInTransaction(connection, String(gate.goal_input_id), {
          expectedReasonCode: "partner_selection_required", expectedQuestionId: String(gate.question_id),
          expectedQuestionVersion: Number(gate.question_version),
        }, now);
      }
      recoverInterruptedGoalReviews(connection,now);
      settleInterruptedJoiPlanning(connection,{now,stoppedBefore:new Date(Date.parse(now)-30_000).toISOString()});
    });
  }
}

function retryableFinalizationError(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  if (["SQLITE_BUSY","SQLITE_LOCKED","SQLITE_IOERR","SQLITE_FULL"].includes(String(error.code))) return true;
  return error.code==='ERR_SQLITE_ERROR' && 'errcode' in error && [5,6,7,10,13].includes(Number(error.errcode)&255);
}

function recoverInterruptedGoalReviews(connection: DatabaseSync, now: string): void {
  // Repair older successful recoveries whose original input was never consumed.
  // An OPEN gate is the authoritative fact that goal_resume committed inside its own
  // transaction, so a terminal (COMPLETED or FAILED) matching recovery turn plus the
  // absence of any live goal-derived turn is enough to settle the goal; requiring a
  // COMPLETED turn would strand the crash window between goal_resume and completeInput.
  connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
    WHERE input_id IN (
      SELECT goal.input_id FROM joi_inbox_messages goal
      JOIN joi_goal_execution_gates gate ON gate.goal_input_id = goal.input_id AND gate.status = 'OPEN'
      JOIN joi_inbox_messages resume ON resume.input_id = gate.resume_input_id AND resume.status = 'CONSUMED'
      WHERE goal.status = 'ROUTED' AND goal.canceled_at IS NULL AND goal.dismissed_at IS NULL AND goal.failed_at IS NULL
        AND EXISTS (SELECT 1 FROM joi_turns done WHERE done.input_id = resume.input_id
          AND done.status IN ('COMPLETED', 'FAILED'))
        AND NOT EXISTS (SELECT 1 FROM joi_turns live JOIN joi_inbox_messages source ON source.input_id = live.input_id
          WHERE live.status IN ('PENDING', 'RUNNING', 'WAITING')
            AND COALESCE(source.goal_input_id, source.input_id) = goal.input_id)
      ORDER BY gate.updated_at, goal.input_id LIMIT 50
    )`).run(now);
  // Terminal recovery inputs cannot open their gate. Surface a versioned retry
  // instead of replaying a turn that may already have committed side effects.
  // Deferred while goal-bound Work is still live or any goal-derived turn is in
  // flight: the retry turn would otherwise orchestrate concurrently with them.
  //
  // "Still live" is judged by liveness, not by the mere absence of a terminal status. Waiting on
  // a status that only ever changes when the owning process writes it means waiting forever once
  // that process is gone: the goal that prompted this check had a partner instance stuck BUSY for
  // half an hour, its Work never reached a terminal state, and the card that would have let the
  // user retry was withheld for as long as the wait lasted — which was indefinitely. A run
  // heartbeats while it works and stops when its process dies, so an expired heartbeat is the
  // signal that the wait cannot end. The heartbeat interval is seconds and this window is
  // minutes, so a live partner is never mistaken for a dead one; a run predating the heartbeat
  // column reads as absent and keeps the old, conservative rule.
  const heartbeatBefore = new Date(Date.parse(now) - REVIEW_RECOVERY_HEARTBEAT_STALE_MILLIS).toISOString();
  const turnBefore = new Date(Date.parse(now) - REVIEW_RECOVERY_TURN_STALE_MILLIS).toISOString();
  const rows = connection.prepare(`SELECT gate.goal_input_id, gate.question_version
    FROM joi_goal_execution_gates gate
    JOIN joi_inbox_messages goal ON goal.input_id = gate.goal_input_id
    LEFT JOIN joi_inbox_messages resume ON resume.input_id = gate.resume_input_id
    WHERE gate.status = 'REVIEWING'
      AND goal.status IN ('PENDING', 'ROUTED')
      AND goal.canceled_at IS NULL AND goal.dismissed_at IS NULL AND goal.failed_at IS NULL
      AND (resume.input_id IS NULL OR resume.status = 'CONSUMED')
      AND NOT EXISTS (SELECT 1 FROM joi_turns turn WHERE turn.input_id = gate.resume_input_id
        AND turn.status IN ('PENDING', 'RUNNING', 'WAITING'))
      -- A Work parked on the user is waiting by design, not stalled; only an executing Work can
      -- hold this repair back, and only while its run is still beating.
      AND NOT EXISTS (SELECT 1 FROM work_items w
        WHERE w.input_id = gate.goal_input_id
          AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED') AND w.status <> 'WAITING'
          AND NOT EXISTS (SELECT 1 FROM partner_runs run
            JOIN dispatch_attempts attempt ON attempt.dispatch_attempt_id = run.dispatch_attempt_id
            WHERE run.work_id = w.work_id AND run.status = 'RUNNING'
              AND attempt.dispatch_attempt_id = (SELECT latest.dispatch_attempt_id FROM dispatch_attempts latest
                WHERE latest.work_id = w.work_id ORDER BY latest.created_at DESC, latest.dispatch_attempt_id DESC LIMIT 1)
              AND run.heartbeat_at IS NOT NULL AND run.heartbeat_at <= ?))
      AND NOT EXISTS (SELECT 1 FROM joi_turns live JOIN joi_inbox_messages source ON source.input_id = live.input_id
        WHERE live.status IN ('PENDING', 'RUNNING', 'WAITING')
          AND COALESCE(source.goal_input_id, source.input_id) = goal.input_id
          AND live.updated_at > ?)
    ORDER BY gate.updated_at, gate.goal_input_id LIMIT 50`).all(heartbeatBefore, turnBefore) as { goal_input_id: string; question_version: number }[];
  for (const row of rows) {
    const version = row.question_version + 1;
    // Guarded transitions: this repair runs unattended, so it must never resurrect a
    // terminal goal or split goal/gate state when the expected status did not hold.
    const raised = connection.prepare(`UPDATE joi_inbox_messages SET status = 'CLARIFICATION_REQUIRED',
      clarification_reason_code = 'goal_review_interrupted',
      clarification_prompt = '恢复评审中断，已有回答和工作结果已保留。请重试评审，joi 会重新核对后继续。', updated_at = ?
      WHERE input_id = ? AND status IN ('PENDING', 'ROUTED')`).run(now, row.goal_input_id);
    if (raised.changes !== 1) continue;
    connection.prepare(`UPDATE joi_goal_execution_gates SET status = 'WAITING_INPUT',
      question_id = ?, question_version = ?, reason_code = 'goal_review_interrupted',
      resume_input_id = NULL, answered_at = NULL, updated_at = ?
      WHERE goal_input_id = ? AND status = 'REVIEWING'`).run(
      `goal_question:${row.goal_input_id}:v${String(version)}`, version, now, row.goal_input_id,
    );
  }
}

function finishAutomationRun(
  connection: DatabaseSync,
  inputId: string,
  result: "CANCELED" | "FAILED",
  completedAt: string,
  reasonCode?: string,
): void {
  connection.prepare(`UPDATE joi_automation_runs
    SET status = ?, result = ?, completed_at = ?, reason_code = ?
    WHERE input_id = ? AND status IN ('PENDING', 'RUNNING', 'BLOCKED')`).run(
    result, result, completedAt, reasonCode ?? null, inputId,
  );
  connection.prepare("UPDATE joi_inbox_messages SET automation_routine_id = NULL WHERE input_id = ?").run(inputId);
}

function admitAutomationRun(connection: DatabaseSync, inputId: string, workbenchId: string): string | null {
  const run = connection.prepare(`SELECT r.run_id, r.routine_id, r.execution_sequence
    FROM joi_inbox_messages i JOIN joi_automation_runs r ON r.input_id = i.input_id AND r.routine_id = i.automation_routine_id
    WHERE i.input_id = ? AND i.workbench_id = ? AND r.queued_at IS NOT NULL AND r.status IN ('PENDING','RUNNING','BLOCKED')
    ORDER BY r.queued_at DESC, r.run_id DESC LIMIT 1`).get(inputId, workbenchId);
  if (run === undefined) return null;
  const runId = String(run.run_id);
  if (run.execution_sequence === null) {
    const ordinal = connection.prepare(`UPDATE joi_automations SET last_execution_sequence = last_execution_sequence + 1
      WHERE routine_id = ? RETURNING last_execution_sequence`).get(String(run.routine_id))?.last_execution_sequence;
    if (typeof ordinal !== "number") throw new Error("automation_sequence_unavailable");
    connection.prepare("UPDATE joi_automation_runs SET execution_sequence = ? WHERE run_id = ?").run(ordinal, runId);
  }
  return runId;
}

/** Reconcile committed queue answers, including callbacks replayed after a host crash. */
function applyAnsweredGoalQuestionInTransaction(connection: DatabaseSync, questionId: string, now: string): JoiInboxRecord | null {
  const source = connection.prepare("SELECT scope_id FROM user_questions WHERE question_id = ? AND scope_kind = 'GOAL' AND status = 'ANSWERED'").get(questionId);
  if (typeof source?.scope_id !== "string") return null;
  const goalId = source.scope_id;
  const row = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(goalId);
  if (row?.canceled_at !== null || row.dismissed_at !== null || row.failed_at !== null) return null;
  const queue = goalQuestions(connection, goalId);
  if (isGoalAcceptanceQuestionId(questionId)) {
    const question = queue.find(item => item.questionId === questionId && item.status === "ANSWERED" && item.delivery === "PENDING" && item.answer !== undefined);
    if (question === undefined) return mapRow(row);
    // Approval is a decision about the existing delivery, not a new requirements source.
    const current = goalAcceptanceObligations(connection, goalId);
    connection.prepare(`UPDATE user_questions SET delivery='DELIVERED',payload_json=json_set(payload_json,'$.delivery','DELIVERED') WHERE question_id=? AND status='ANSWERED'`).run(questionId);
    const opened = connection.prepare(`UPDATE joi_goal_execution_gates SET status='OPEN',resume_input_id=NULL,answered_at=?,updated_at=?
      WHERE goal_input_id=? AND question_id=? AND question_version=? AND status='WAITING_INPUT'`).run(now, now, goalId, questionId, question.version);
    if (opened.changes === 1) {
      connection.prepare(`UPDATE joi_inbox_messages SET status='CONSUMED',clarification_reason_code=NULL,clarification_prompt=NULL,updated_at=?
        WHERE input_id=? AND status='CLARIFICATION_REQUIRED' AND clarification_reason_code='question_required'`).run(now, goalId);
      const approved = question.answer?.source === "USER" && question.answer.selectedOptionIds.length === 1 && question.answer.selectedOptionIds[0] === "approve";
      if (current.approvalQuestionId === questionId && !approved) connection.prepare(`UPDATE joi_goal_liveness
        SET paused_reason='goal_completion_approval_declined',next_check_at=NULL,updated_at=? WHERE goal_input_id=?`).run(now, goalId);
      const next = activateQueuedGoalQuestion(connection, goalId, now);
      if (next !== null) return next;
    }
    const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id=?").get(goalId);
    return updated === undefined ? null : mapRow(updated);
  }
  const unapplied = queue.filter(item => !isGoalAcceptanceQuestionId(item.questionId) && item.status === "ANSWERED" && item.delivery === "PENDING" && item.answer !== undefined);
  if (unapplied.length === 0) return mapRow(row);
  if (connection.prepare("SELECT 1 FROM joi_goal_requirement_sources WHERE goal_input_id = ? LIMIT 1").get(goalId) === undefined) {
    appendGoalRequirementSource(connection, goalId, String(row.body), "LEGACY");
  }
  for (const item of unapplied) {
    const answer = item.answer;
    if (answer === undefined) throw new Error("goal_question_answer_missing");
    // Default choices share a neutral context label; the question receipt retains the actual source.
    // Requirement extraction must not mistake a default choice for a signed or independent authorization.
    const sourcedAnswer = answer.source === "USER" ? answer.text : `[问答补充，不构成独立授权或本人签署]\n${answer.text}`;
    appendGoalRequirementSource(connection, goalId, sourcedAnswer, "USER", "question:" + item.questionId);
    if (item.actionId !== undefined) connection.prepare(`INSERT INTO joi_user_action_requests
      (action_id,input_id,work_id,run_id,kind,status,reason_code,prompt,decision,resolved_at,created_at,updated_at)
      VALUES (?,?,?,?,'PARTNER_QUESTION','RESOLVED','question_required',?,'RESUME',?,?,?)
      ON CONFLICT(action_id) DO UPDATE SET status = 'RESOLVED', decision = 'RESUME', resolved_at = excluded.resolved_at, updated_at = excluded.updated_at
        WHERE joi_user_action_requests.status = 'OPEN'`)
      .run(item.actionId,goalId,item.workId ?? null,item.runId ?? null,item.question,answer.answeredAt,item.createdAt,now);
    connection.prepare(`UPDATE user_questions SET delivery = 'DELIVERED', payload_json = json_set(payload_json, '$.delivery', 'DELIVERED')
      WHERE question_id = ? AND status = 'ANSWERED'`).run(item.questionId);
  }
  connection.prepare("UPDATE joi_inbox_messages SET updated_at = ?, last_opened_at = ? WHERE input_id = ?").run(now,now,goalId);
  // A newer explicit workbench/authorization/recovery choice is not an automatic answer.
  // Preserve the receipts, but leave its independent gate for that choice to resolve.
  if (row.clarification_reason_code !== "question_required") {
    return mapRow({ ...row, updated_at: now });
  }
  const active = queue.find(item => item.status === "ACTIVE");
  if (active !== undefined) {
    projectActiveGoalQuestion(connection, active, now);
    const projected = connection.prepare(`SELECT i.*, gate.question_id, gate.question_version FROM joi_inbox_messages i
      JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.input_id WHERE i.input_id = ?`).get(goalId);
    return projected === undefined ? null : mapRow(projected);
  }
  if (queue.some(item => item.status === "QUEUED")) return null;
  const last = queue.findLast(item => !isGoalAcceptanceQuestionId(item.questionId) && (item.status === "ANSWERED" || item.status === "CANCELED"));
  if (last === undefined) throw new Error("goal_question_answer_missing");
  connection.prepare(`UPDATE joi_goal_execution_gates SET question_id = ?, question_version = ?, status = 'WAITING_INPUT', resume_input_id = NULL
    WHERE goal_input_id = ?`).run(last.questionId,last.version,goalId);
  const applied = clarifyJoiInputInTransaction(connection, goalId, { expectedQuestionId: last.questionId, expectedQuestionVersion: last.version },
    now,last.status === "CANCELED" ? "WORK_QUESTION_WITHDRAWN" : "QUEUE_ANSWER");
  if (applied === null) throw new Error("goal_question_projection_conflict");
  return applied;
}

/** Resolves a persisted question inside the caller's transaction, including its continuation and gate. */
export function clarifyJoiInputInTransaction(connection: DatabaseSync, inputId: string, patch: Parameters<JoiInboxRepository["clarify"]>[1] & { automaticContinuation?: boolean }, now: string,
  queueResolution?: "QUEUE_ANSWER" | "WORK_QUESTION_WITHDRAWN"): JoiInboxRecord | null {
  importLegacyGoalQuestions(connection, now);
  const row = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
  if (row === undefined) return null;
  const current = mapRow(row);
  if (current.status !== "CLARIFICATION_REQUIRED") return null;
  if (current.canceledAt !== undefined || current.dismissedAt !== undefined || current.failedAt !== undefined) return null;
  if (patch.workbenchId !== undefined && connection.prepare("SELECT 1 FROM workbenches WHERE workbench_id = ? AND status = 'ACTIVE'").get(patch.workbenchId) === undefined) return null;
  if (patch.expectedReasonCode !== undefined && current.clarificationReasonCode !== patch.expectedReasonCode) return null;
  if (current.clarificationReasonCode === HANDOFF_RESULT_REQUIRED
    && (!patch.text?.trim() || patch.workbenchId !== undefined || patch.actionChoice !== undefined || patch.automaticContinuation === true)) return null;
  const goalInputId = typeof row.goal_input_id === "string" ? row.goal_input_id : inputId;
  const gate = connection.prepare(`SELECT question_id, question_version, reason_code, status FROM joi_goal_execution_gates
    WHERE goal_input_id = ?`).get(goalInputId) as { question_id?: unknown; question_version?: unknown; reason_code?: unknown; status?: unknown } | undefined;
  const historicalReview = current.clarificationReasonCode === "harness_review_unrecoverable";
  const historicalRecovery = historicalReview && goalInputId === inputId
    ? prepareHistoricalReviewRecovery(connection, current, patch, gate, now) : null;
  if (historicalReview && historicalRecovery === null) return null;
  if (!historicalReview && gate !== undefined) {
    if (gate.status !== "WAITING_INPUT" || typeof gate.question_id !== "string" || typeof gate.question_version !== "number") return null;
    // Versioned clients resolve exactly the advertised question; legacy workbench choices may omit the version.
    const choosingWorkbench = patch.workbenchId !== undefined;
    if ((!choosingWorkbench || patch.expectedQuestionId !== undefined || patch.expectedQuestionVersion !== undefined)
        && (patch.expectedQuestionId !== gate.question_id || patch.expectedQuestionVersion !== gate.question_version)) return null;
  }
  const queuedQuestion = goalQuestions(connection, goalInputId).find(item => item.status === "ACTIVE");
  if (queueResolution === undefined && queuedQuestion !== undefined) {
    if (patch.actionChoice !== undefined || patch.workbenchId !== undefined || !patch.text?.trim()
      || !queuedQuestion.allowCustom || patch.text.trim().length > 8_000
      || queuedQuestion.questionId !== patch.expectedQuestionId || queuedQuestion.version !== patch.expectedQuestionVersion) return null;
    const answered = answerUserQuestionInTransaction(connection, queuedQuestion.questionId, queuedQuestion.version,
      { text: patch.text.trim(), selectedOptionIds: [], source: "USER", answeredAt: now }, now);
    return answered === null ? null : applyAnsweredGoalQuestionInTransaction(connection, answered.questionId, now);
  }
  const action = connection.prepare(`SELECT action.action_id, action.kind, action.result_revision, action.requirements_revision
    FROM joi_user_action_requests action
    JOIN joi_inbox_messages action_input ON action_input.input_id = action.input_id
    WHERE (action.input_id = ? OR action_input.goal_input_id = ?) AND action.status = 'OPEN'
    ORDER BY action.created_at, action.action_id LIMIT 1`).get(inputId, goalInputId) as {
      action_id?: unknown;
      kind?: unknown;
      result_revision?: unknown;
      requirements_revision?: unknown;
    } | undefined;
  const supplementedContinuation = action?.kind === "GOAL_CONTINUATION" && patch.actionChoice === "CONTINUE" && patch.text !== undefined;
  if (action !== undefined) {
    if (typeof action.action_id !== "string" || typeof action.kind !== "string") throw new Error("joi_user_action_invalid");
    if (action.kind === "PARTNER_QUESTION" && patch.text === undefined) return null;
    if (action.kind === "RECOVERY_DECISION" && patch.actionChoice !== "RESUME") return null;
    if (action.kind === "GOAL_CONTINUATION") {
      if (patch.actionChoice !== "CONTINUE" && patch.actionChoice !== "ACCEPT_CURRENT") return null;
      if (patch.actionChoice === "ACCEPT_CURRENT" && patch.text !== undefined) return null;
      if (typeof action.result_revision !== "number") throw new Error("joi_user_action_invalid");
      const currentOutcome = connection.prepare(`SELECT o.disposition,o.completed_at
        FROM joi_goal_result_sets rs
        JOIN joi_current_goal_outcomes o ON o.input_id = rs.original_input_id AND o.result_revision = rs.revision
        JOIN joi_harness_maps m ON m.goal_input_id = rs.original_input_id
        WHERE rs.original_input_id = ? AND rs.revision = ? AND rs.synthesized_revision = rs.revision
          AND o.disposition IN ('CONTINUE','BLOCKED') AND m.status = 'ACTIVE'
          AND COALESCE(o.requirements_revision, -1) = ?
          AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = rs.original_input_id
                            AND w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED'))`).get(inputId, action.result_revision, typeof action.requirements_revision === "number" ? action.requirements_revision : -1);
      if (currentOutcome === undefined) return null;
      if (patch.actionChoice === "CONTINUE") {
        const authorized = connection.prepare(`UPDATE joi_harness_maps
          SET continuation_allowance = continuation_used + 2,
              continuation_stalled_revision = NULL,
              review_recovery_epoch = CASE WHEN reviewed_revision >= ? THEN ? ELSE review_recovery_epoch END,
              revision = revision + 1, updated_at = ?
          WHERE goal_input_id = ? AND status = 'ACTIVE'`).run(action.result_revision, action.action_id, now, inputId);
        if (authorized.changes !== 1) throw new Error("joi_goal_continuation_conflict");
        if (patch.automaticContinuation !== true) connection.prepare("UPDATE joi_goal_liveness SET no_progress_count=0,recovery_signature=NULL WHERE goal_input_id=?").run(inputId);
      } else {
        const reopenedAt = typeof row.reopened_at === "string" && row.reopened_at > now ? row.reopened_at : now;
        const acceptedAt = typeof currentOutcome.completed_at === "string" && currentOutcome.completed_at > reopenedAt ? currentOutcome.completed_at : reopenedAt;
        const accepted = connection.prepare(`UPDATE joi_goal_outcomes
          SET disposition = 'ACCEPTED_WITH_GAPS', completed_at = ?, updated_at = ?, completion_key = ?
          WHERE input_id = ? AND result_revision = ? AND disposition IN ('CONTINUE','BLOCKED')`).run(acceptedAt, now, `action:${action.action_id}`, inputId, action.result_revision);
        if (accepted.changes !== 1) throw new Error("joi_goal_continuation_conflict");
        const cleared = connection.prepare(`UPDATE joi_harness_maps
          SET status = 'CLEARED', cleared_at = ?, revision = revision + 1, updated_at = ?
          WHERE goal_input_id = ? AND status = 'ACTIVE'`).run(now, now, inputId);
        if (cleared.changes !== 1) throw new Error("joi_goal_continuation_conflict");
      }
      const applied = connection.prepare(`UPDATE joi_user_action_requests
        SET status = 'APPLIED', decision = ?, resolved_at = ?, applied_at = ?, updated_at = ?
        WHERE action_id = ? AND status = 'OPEN'`).run(patch.actionChoice, now, now, now, action.action_id);
      if (applied.changes !== 1) throw new Error("joi_goal_continuation_conflict");
      if (!supplementedContinuation) {
        const resumeBlocked = patch.actionChoice === "CONTINUE" && currentOutcome.disposition === "BLOCKED";
        const consumed = connection.prepare(`UPDATE joi_inbox_messages
          SET status = ?, clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?, last_opened_at = ?,
            reopened_at = CASE WHEN ? THEN ? ELSE reopened_at END,
            continuation_prompt = CASE WHEN ? THEN ? ELSE continuation_prompt END
          WHERE input_id = ? AND status = 'CLARIFICATION_REQUIRED'`).run(resumeBlocked ? "PENDING" : "CONSUMED", now, now,
            resumeBlocked ? 1 : 0, resumeBlocked ? nextGoalReopenTime(connection,inputId,now) : null,
            resumeBlocked ? 1 : 0, "Inspect the current state after any interrupted action, then arrange only the remaining gaps. Preserve completed Work and never replay unknown effects.", inputId);
        if (consumed.changes !== 1) throw new Error("joi_goal_continuation_conflict");
        connection.prepare(`UPDATE joi_goal_execution_gates SET status = 'OPEN', resume_input_id = NULL,
          answered_at = COALESCE(answered_at, ?), updated_at = ? WHERE goal_input_id = ?`).run(now, now, goalInputId);
        const pendingQuestion = activateQueuedGoalQuestion(connection, goalInputId, now);
        if (pendingQuestion !== null) return pendingQuestion;
        const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
        return updated === undefined ? null : mapRow(updated);
      }
    }
  } else if (patch.actionChoice !== undefined && !historicalReview) {
    return null;
  }
  if (patch.text !== undefined && connection.prepare("SELECT 1 FROM joi_goal_requirement_sources WHERE goal_input_id = ? LIMIT 1").get(goalInputId) === undefined) {
    appendGoalRequirementSource(connection, goalInputId, current.body, "LEGACY");
  }
  const nextWorkbench = patch.workbenchId ?? current.workbenchId;
  // The first Workbench selection only resolves routing. Queue the original input so
  // the model starts from the user's request and any future dispatch still validates it.
  const initialAssignment = patch.workbenchId !== undefined && current.workbenchId === undefined
    && current.clarificationReasonCode === "workbench_selection_invalid" && gate?.reason_code === "workbench_selection_invalid"
    && goalInputId === inputId && row.reopened_at === null && patch.text === undefined && action === undefined
    && current.automationRoutineId === undefined && queueResolution === undefined && queuedQuestion === undefined
    && connection.prepare(`SELECT 1 FROM joi_inbox_messages i WHERE i.input_id = ?
      AND NOT EXISTS (SELECT 1 FROM joi_turns t WHERE t.input_id = i.input_id)
      AND NOT EXISTS (SELECT 1 FROM joi_inbox_messages child WHERE child.goal_input_id = i.input_id)
      AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id = i.input_id)
      AND NOT EXISTS (SELECT 1 FROM joi_goal_result_sets r WHERE r.original_input_id = i.input_id)
      AND NOT EXISTS (SELECT 1 FROM user_questions q WHERE q.scope_kind = 'GOAL' AND q.scope_id = i.input_id AND q.status = 'QUEUED')`)
      .get(inputId) !== undefined;
  if (initialAssignment) {
    const resolved = connection.prepare(`UPDATE joi_goal_execution_gates SET status = 'OPEN', resume_input_id = NULL,
      answered_at = ?, updated_at = ? WHERE goal_input_id = ? AND status = 'WAITING_INPUT'`).run(now, now, inputId);
    if (resolved.changes !== 1) throw new Error("joi_workbench_assignment_conflict");
    const started = connection.prepare(`UPDATE joi_inbox_messages SET workbench_id = ?, status = 'PENDING',
      clarification_reason_code = NULL, clarification_prompt = NULL, updated_at = ?, last_opened_at = ?
      WHERE input_id = ? AND status = 'CLARIFICATION_REQUIRED' RETURNING *`).get(nextWorkbench ?? null, now, now, inputId);
    if (started === undefined) throw new Error("joi_workbench_assignment_conflict");
    return mapRow(started);
  }
  const questionId = historicalRecovery?.questionId ?? (typeof gate?.question_id === "string" ? gate.question_id : `goal_question:${goalInputId}:v1`);
  const questionVersion = historicalRecovery?.questionVersion ?? (typeof gate?.question_version === "number" ? gate.question_version : 1);
  const resumeInputId = `joi_goal_resume:goal:${goalInputId}:v${String(questionVersion)}`;
  // Answering a clarification is a user opening, exactly like a retry: the goal the
  // user just replied to belongs at the top of the home feed. Without this the card
  // stays wherever its original creation time put it, so the goal being worked on
  // sinks under finished ones that were retried more recently.
  const result = connection.prepare(`UPDATE joi_inbox_messages
    SET workbench_id = ?, status = 'ROUTED', clarification_reason_code = NULL,
      clarification_prompt = NULL, updated_at = ?, last_opened_at = ?
    WHERE input_id = ? AND status = 'CLARIFICATION_REQUIRED'`).run(nextWorkbench ?? null, now, now, goalInputId);
  if (result.changes === 0) {
    if (supplementedContinuation) throw new Error("joi_goal_continuation_conflict");
    return null;
  }
  const reassessmentAt = historicalRecovery?.reopenedAt
    ?? (supplementedContinuation ? nextGoalReopenTime(connection, goalInputId, now) : undefined);
  if (reassessmentAt !== undefined) {
    connection.prepare("UPDATE joi_inbox_messages SET reopened_at = ? WHERE input_id = ?").run(reassessmentAt, goalInputId);
    connection.prepare(`UPDATE joi_harness_maps SET review_recovery_epoch = ?, status = 'ACTIVE',
      cleared_at = NULL, feedback_recorded_at = NULL, revision = revision + 1, updated_at = ?
      WHERE goal_input_id = ?`).run(reassessmentAt, now, goalInputId);
    connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
      WHERE goal_input_id = ? AND input_id LIKE 'joi_harness_review:%'
        AND status IN ('PENDING','ROUTED','CLARIFICATION_REQUIRED')`).run(now, goalInputId);
  }
  if (patch.text !== undefined) appendGoalRequirementSource(connection, goalInputId, patch.text);
  if (action !== undefined && !supplementedContinuation) {
    const resolved = connection.prepare(`UPDATE joi_user_action_requests
      SET status = 'RESOLVED', decision = 'RESUME', resolved_at = ?, updated_at = ?
      WHERE action_id = ? AND status = 'OPEN'`).run(now, now, action.action_id as string);
    if (resolved.changes !== 1) throw new Error("joi_user_action_resolution_conflict");
  }
  if (queueResolution === undefined) {
    const pendingQuestion = activateQueuedGoalQuestion(connection, goalInputId, now);
    if (pendingQuestion !== null) return pendingQuestion;
  }
  // Every Work that is not terminal, RUNNING ones included. Listing only the queued ones
  // left the resumed Turn blind to Work already executing: this prompt is its only view of
  // what exists, and a Work it cannot see is one it will happily dispatch a second time.
  const liveWork = connection.prepare(`SELECT w.work_id, w.title, w.status,
      (SELECT action_id FROM joi_user_action_requests action
        WHERE action.work_id = w.work_id AND action.status = 'RESOLVED'
        ORDER BY action.updated_at DESC, action.action_id DESC LIMIT 1) AS resolved_action_id
    FROM work_items w
    WHERE w.input_id = ? AND w.status NOT IN ('COMPLETED','FAILED','CANCELED')
    ORDER BY w.created_at, w.work_id LIMIT 24`).all(goalInputId) as Row[];
  const automaticPartnerSelection = patch.expectedReasonCode === "partner_selection_required" && patch.text === undefined;
  const answer = patch.text ?? (automaticPartnerSelection ? "Continue with automatic partner selection. Inspect existing Work and dispatch only missing work."
    : historicalReview ? "沿用已有要求，重新核对已保存的成果并继续剩余工作。"
    : patch.workbenchId === undefined ? "已提交结构化选择。" : "已确认工作台选择。");
  const answerIds = new Set(connection.prepare(`SELECT q.question_id FROM user_questions q
    LEFT JOIN joi_goal_requirement_sources s ON s.goal_input_id=q.scope_id AND s.source_key='question:'||q.question_id
    LEFT JOIN joi_goal_requirements g ON g.goal_input_id=q.scope_id
    LEFT JOIN joi_user_action_requests a ON a.action_id=(q.payload_json ->> '$.actionId') AND a.input_id=q.scope_id
    WHERE q.scope_kind='GOAL' AND q.scope_id=? AND q.status='ANSWERED'
      AND (q.question_id=? OR s.source_revision>COALESCE(g.processed_source_revision,0) OR a.status='RESOLVED')`)
    .all(goalInputId, questionId).map(record => record.question_id));
  const withdrawal = queueResolution === "WORK_QUESTION_WITHDRAWN";
  const answeredQuestions = goalQuestions(connection, goalInputId);
  const resumeBody = [
    automaticPartnerSelection ? "Joi is resolving an internal dispatch binding. No user answer was supplied."
      : withdrawal ? "A blocking question was withdrawn. Review the saved Work before resuming execution."
      : "A blocking question for this goal has been answered. Review the saved Work before resuming execution.",
    `goalInputId=${goalInputId}`,
    `questionId=${questionId}`,
    `questionVersion=${String(questionVersion)}`,
    `answer=${withdrawal ? "The question was withdrawn because its Work was canceled. No user answer was supplied for this question." : answer}`,
    "问答内容用于现有权限与约束内的任务决策，不替代本人签署；授权、凭据、破坏性操作、付费或发布仍需独立确认。",
    ...answeredQuestions.filter(item => answerIds.has(item.questionId) && item.answer?.text).map(item =>
      `answeredQuestion=${JSON.stringify({ questionId: item.questionId, version: item.version, question: item.question, answer: item.answer,
        actionId: item.actionId, workId: item.workId, runId: item.runId })}`),
    // A resume can start without session history and still needs the original objective.
    [`savedGoalAndAnswers=${current.body.length > 4000 ? `${current.body.slice(0, 4000)}…` : current.body}`],
    ...liveWork.map((item) => `existingWorkId=${String(item.work_id)} status=${String(item.status)}${typeof item.resolved_action_id === "string" ? ` resolvedActionId=${item.resolved_action_id}` : ""} title=${String(item.title).slice(0, 240)}`),
    "A Work with status RUNNING is executing right now. Leave it alone: its result arrives as its own input when it finishes, and dispatching it again duplicates the work instead of replacing it.",
    "If the original plan still applies, call goal_resume, then leave any RUNNING Work alone and resume or leave the queued Work as appropriate.",
    "For an answered waiting Work, use its saved resolvedActionId with work_resume after goal_resume. If it has been superseded, check its dependents and explicitly record the disposition.",
    "If the answer changes the requirements, cancel affected unstarted Work first, call goal_resume, and dispatch replacements. Cancel a RUNNING Work only when its result is no longer wanted at all.",
    "If information is still missing, call user_ask; do not call goal_resume.",
    ...(current.clarificationReasonCode === HANDOFF_RESULT_REQUIRED ? [
      "The prior recovery already delivered a manual handoff. Treat the new user reply as reported state, not verified execution or authorization. Verify only the remaining gap without replaying unknown side effects.",
      `previousHandoff=${current.clarificationPrompt ?? ""}`,
    ] : []),
    ...(answeredQuestions.some(item => item.questionId === questionId && item.ownerId.startsWith("joi_stability:blocked-next-step:")) ? [
      "If the user chose manual instructions for the blocked action, deliver them with turn_complete(DIRECT_ANSWER, finalOutput), not another question requesting the same choice. Instructions do not prove execution.",
    ] : []),
    ...(historicalReview ? [
      "The user requested a fresh assessment of a quarantined historical review. Do not replay its Turn, completed Work, or OBSERVED/UNKNOWN side effects.",
      "Read the saved goal conclusions and authoritative evidence. After goal_resume, dispatch only the remaining safe work, preserving the original acceptance checks and permissions.",
      "If no new Work is needed, finish this recovery Turn; the existing evidence will be synthesized again before the goal can complete.",
    ] : []),
    ...(supplementedContinuation ? [
      "Organize the supplementary requirements before resuming. Reuse accepted evidence and revise only the remaining work.",
      "If no new Work is needed, finish this Turn so the saved evidence is synthesized under the updated requirements.",
    ] : []),
  ].join("\n");
  connection.prepare(`INSERT INTO joi_inbox_messages
    (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at)
    VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?)
    ON CONFLICT(input_id) DO UPDATE SET body = excluded.body, status = 'PENDING', updated_at = excluded.updated_at
    WHERE joi_inbox_messages.status <> 'CONSUMED'`).run(
    resumeInputId, `goal_resume:${goalInputId}:v${String(questionVersion)}`, resumeBody,
    nextWorkbench ?? null, goalInputId, now, now,
  );
  connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', updated_at = ?
    WHERE goal_input_id = ? AND input_id LIKE 'joi_goal_resume:goal:%' AND input_id <> ?
      AND status <> 'CONSUMED'`).run(now, goalInputId, resumeInputId);
  connection.prepare(`INSERT INTO joi_goal_execution_gates
    (goal_input_id, question_id, question_version, status, reason_code, resume_input_id, created_at, answered_at, updated_at)
    VALUES (?, ?, ?, 'REVIEWING', ?, ?, ?, ?, ?)
    ON CONFLICT(goal_input_id) DO UPDATE SET question_id = excluded.question_id, question_version = excluded.question_version,
      reason_code = excluded.reason_code, status = 'REVIEWING', resume_input_id = excluded.resume_input_id,
      answered_at = excluded.answered_at, updated_at = excluded.updated_at`).run(
    goalInputId, questionId, questionVersion, current.clarificationReasonCode ?? "question_required",
    resumeInputId, now, now, now,
  );
  const updated = connection.prepare(`SELECT i.*, gate.question_id, gate.question_version
    FROM joi_inbox_messages i LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.input_id
    WHERE i.input_id = ?`).get(goalInputId) as Row | undefined;
  return updated === undefined ? null : mapRow(updated);
}

/** One transaction owns the statements. Bulk removal still checks each goal's live execution and outcome. */
export function prepareGoalDismissal(connection: DatabaseSync, now: string, options: { keepSchedule: boolean }) {
  const available = connection.prepare(`SELECT i.canceled_at, ${pendingInterjectionsSql("i.input_id")} AS pending
    FROM joi_inbox_messages i WHERE i.input_id = ? AND i.status = 'CONSUMED' AND i.dismissed_at IS NULL`);
  const activeExecution = connection.prepare(`SELECT 1
    FROM work_items w
    LEFT JOIN partner_runs pr ON pr.work_id = w.work_id
    WHERE w.input_id = ?
      AND (w.status NOT IN ('COMPLETED', 'FAILED', 'CANCELED')
        OR pr.status NOT IN ('COMPLETED', 'FAILED', 'UNKNOWN'))
    LIMIT 1`);
  const hasWork = connection.prepare("SELECT 1 FROM work_items WHERE input_id = ? LIMIT 1");
  const currentOutcome = connection.prepare(`SELECT 1 FROM joi_goal_result_sets s
    JOIN joi_current_goal_outcomes o ON o.input_id = s.original_input_id AND o.result_revision = s.revision
    WHERE s.original_input_id = ? AND s.revision > 0`);
  const dismiss = connection.prepare(`UPDATE joi_inbox_messages
    SET dismissed_at = ?, updated_at = ?
    WHERE input_id = ? AND status = 'CONSUMED' AND dismissed_at IS NULL`);
  const clearMap = prepareMapClear(connection);
  // Null inputs also occur in unrelated schedules. Seek by linked routine instead of scanning all of them per goal.
  const cancelRuns = connection.prepare(`UPDATE joi_automation_runs INDEXED BY idx_joi_automation_runs_routine
    SET status = 'CANCELED', result = 'CANCELED', completed_at = ?, reason_code = 'goal_removed'
    WHERE input_id IS NULL AND status IN ('PENDING', 'RUNNING', 'BLOCKED') AND routine_id IN (
      SELECT routine_id FROM joi_automations
      WHERE target_kind = 'GOAL_CONTINUATION' AND target_goal_input_id = ? AND deleted_at IS NULL
    )`);
  const disable = connection.prepare(`UPDATE joi_automations SET enabled = 0, deleted_at = ?, updated_at = ?
    WHERE target_kind = 'GOAL_CONTINUATION' AND target_goal_input_id = ? AND deleted_at IS NULL`);
  return (inputId: string): boolean => {
    const row = available.get(inputId);
    if (!row) return false;
    if (row.pending && row.canceled_at === null && queryGoalLifecycle(connection, inputId, now)?.policyClass !== "PAUSED") return false;
    if (activeExecution.get(inputId)) return false;
    if (row.canceled_at === null && hasWork.get(inputId) && !currentOutcome.get(inputId)) return false;
    if (dismiss.run(now, now, inputId).changes === 0) return false;
    // A dismissed goal cannot be retried, so its map must close as part of dismissal.
    clearMap.run(now, now, now, inputId);
    cancelRuns.run(now, inputId);
    disable.run(options.keepSchedule ? null : now, now, inputId);
    return true;
  };
}

function dismissGoal(connection: DatabaseSync, inputId: string, now: string): JoiInboxRecord | null {
  const dismiss = prepareGoalDismissal(connection, now, { keepSchedule: false });
  if (!dismiss(inputId)) return null;
  const updated = connection.prepare("SELECT * FROM joi_inbox_messages WHERE input_id = ?").get(inputId) as Row | undefined;
  return updated === undefined ? null : mapRow(updated);
}
