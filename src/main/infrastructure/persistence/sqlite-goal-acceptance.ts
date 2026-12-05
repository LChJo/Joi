import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { UserQuestionRecord } from "../../application/ports/user-questions.js";
import { normalizeUserQuestion } from "../../application/joi/user-question-service.js";
import { parseWorkHandoff } from "../../domain/work/work-handoff.js";
import { loadGoalRequirements } from "./sqlite-goal-requirements.js";
import { hasCompleteGoalEvidenceReads, readStoredSynthesisState } from "./sqlite-goal-synthesis-state.js";
import { enqueueUserQuestionInTransaction } from "./sqlite-user-question-store.js";

const APPROVAL_PREFIX = "goal_acceptance:";
export const isGoalAcceptanceQuestionId = (id: unknown): id is string => typeof id === "string" && /^goal_acceptance:[a-f0-9]{64}(?::[1-9][0-9]*)?$/u.test(id);
const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const sameSet = (left: readonly string[], right: readonly string[]) => new Set(left).size === new Set(right).size && left.every(id => right.includes(id));

function parsedJson(value: unknown): unknown {
  if (typeof value !== "string") return undefined;
  try { return JSON.parse(value) as unknown; } catch { return undefined; }
}

function ids(value: unknown): string[] {
  return Array.isArray(value) && value.every((item: unknown): item is string => typeof item === "string") ? value : [];
}

export interface GoalAcceptanceObligations {
  satisfied: boolean;
  evidenceComplete: boolean;
  independentPending: boolean;
  approvalPending: boolean;
  approvalQuestionId?: string;
}

/** All successful Work-backed closure entrances use these current, host-verifiable obligations. */
export function goalAcceptanceObligations(db: DatabaseSync, goalId: string): GoalAcceptanceObligations {
  const contract = loadGoalRequirements(db, goalId);
  const mandatory = contract?.requirements.filter(item => item.mandatory) ?? [];
  const explicit = mandatory.filter(item => item.acceptanceReview !== undefined);
  if (explicit.length === 0) return { satisfied: true, evidenceComplete: true, independentPending: false, approvalPending: false };
  const independent = explicit.filter(item => item.acceptanceReview === "INDEPENDENT_REVIEW");
  const approval = explicit.some(item => item.acceptanceReview === "USER_APPROVAL");
  const unavailable = { satisfied: false, evidenceComplete: false, independentPending: independent.length > 0, approvalPending: approval };
  const outcome = db.prepare(`SELECT o.result_revision,o.requirements_revision,o.completion_key,o.completion_summary,o.synthesis_state_json,
    l.epoch,COALESCE(g.reopened_at,g.created_at) AS execution_key FROM joi_current_goal_outcomes o
    JOIN joi_goal_result_sets rs ON rs.original_input_id=o.input_id AND rs.revision=o.result_revision AND rs.synthesized_revision=rs.revision
    JOIN joi_inbox_messages g ON g.input_id=o.input_id JOIN joi_goal_liveness l ON l.goal_input_id=g.input_id
    WHERE o.input_id=? AND o.disposition='COMPLETED' AND o.completed_at>=COALESCE(g.reopened_at,g.created_at)
      AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL`).get(goalId);
  const state = readStoredSynthesisState(outcome?.synthesis_state_json);
  if (contract?.status !== "READY" || outcome === undefined || state?.source !== "MODEL"
    || state.requirementsRevision !== contract.revision || state.resultRevision !== outcome.result_revision) return unavailable;
  const required = new Set(mandatory.map(item => item.id));
  if (state.unresolved.some(gap => gap.advisory !== true && (gap.requirementIds.length === 0 || gap.requirementIds.some(id => required.has(id))))
    || state.conflicts.some(conflict => conflict.resolution === undefined && (conflict.requirementIds === undefined || conflict.requirementIds.length === 0 || conflict.requirementIds.some(id => required.has(id))))) return unavailable;
  const cited = [...new Set(state.claims.filter(claim => claim.requirementIds.some(id => required.has(id))).flatMap(claim => claim.resultIds))];
  if (!hasCompleteGoalEvidenceReads(db, { goalInputId: goalId, requirementsRevision: contract.revision, resultRevision: state.resultRevision, resultIds: cited })) return unavailable;

  const rows = db.prepare(`SELECT r.result_id,r.body_ref,r.run_id,r.status,r.is_authoritative,r.is_late,r.artifacts_json,r.handoff_json,r.handoff_status,
    r.created_at,rev.partner_id,w.intent_json,w.access_mode,run.created_at AS run_created_at,run.requirements_revision,run.requirement_ids_json,
    v.status AS verification FROM work_results r JOIN work_items w ON w.work_id=r.work_id
    JOIN partner_runs run ON run.run_id=r.run_id AND run.partner_revision_id=r.partner_revision_id
    JOIN partner_revisions rev ON rev.partner_revision_id=r.partner_revision_id
    JOIN dispatch_attempts a ON a.dispatch_attempt_id=run.dispatch_attempt_id AND a.partner_revision_id=run.partner_revision_id
    JOIN work_result_verifications v ON v.result_id=r.result_id AND v.status='PASSED'
    WHERE w.input_id=? AND w.status='COMPLETED' AND r.status='COMPLETED' AND r.is_authoritative=1 AND r.is_late=0
      AND r.action_id=(SELECT latest.action_id FROM dispatch_attempts latest WHERE latest.work_id=w.work_id ORDER BY latest.created_at DESC,latest.rowid DESC LIMIT 1)
      AND EXISTS(SELECT 1 FROM joi_goal_result_members m JOIN partner_result_events e ON e.event_id=m.event_id
        WHERE m.original_input_id=w.input_id AND m.revision<=? AND e.run_id=r.run_id AND e.status=r.status)
    ORDER BY r.result_id`).all(goalId, state.resultRevision);
  const evidence = rows.map(row => {
    const parsed = parseWorkHandoff(parsedJson(row.handoff_json));
    const brief = parsedJson(row.intent_json) as { independentReview?: unknown; evidenceResultIds?: unknown } | undefined;
    return { row, handoff: row.handoff_status === "PROVIDED" && parsed.status === "PROVIDED" ? parsed.handoff : undefined,
      assignedReview: brief?.independentReview === true, assigned: ids(brief?.evidenceResultIds), runRequirements: ids(parsedJson(row.requirement_ids_json)) };
  });
  const byId = new Map(evidence.map(item => [String(item.row.result_id), item]));
  if (cited.some(id => !byId.has(id))) return unavailable;

  // An independent receipt is an actual separately assigned Work verdict, not a synthesis claim.
  const independentPending = independent.some(requirement => {
    const requirementCitations = [...new Set(state.claims.filter(claim => claim.requirementIds.includes(requirement.id)).flatMap(claim => claim.resultIds))];
    const subject = requirementCitations.filter(id => byId.get(id)?.handoff?.reviewVerdict === undefined);
    if (subject.length === 0) return true;
    const producers = new Set(subject.map(id => byId.get(id)?.row.partner_id));
    const reviewers = evidence.filter(item => item.assignedReview && item.handoff?.reviewVerdict !== undefined && item.row.access_mode === "READ"
      && !producers.has(item.row.partner_id) && item.row.requirements_revision === contract.revision
      && String(item.row.run_created_at) >= String(outcome.execution_key)
      && item.runRequirements.includes(requirement.id) && item.handoff.requirementIds.includes(requirement.id)
      && sameSet(item.assigned, subject) && sameSet(item.handoff.evidenceResultIds, subject));
    return reviewers.some(item => item.handoff?.reviewVerdict === "REJECTED") || !reviewers.some(item => item.handoff?.reviewVerdict === "ACCEPTED"
      && item.handoff.unresolved.length === 0 && item.handoff.conflicts.length === 0 && requirementCitations.includes(String(item.row.result_id)));
  });

  // The host-generated question is the durable human receipt identity for this exact result snapshot.
  const approvalBase = approval ? APPROVAL_PREFIX + digest([goalId, outcome, rows]) : undefined;
  const latest = approvalBase === undefined ? undefined : db.prepare(`SELECT question_id FROM user_questions
    WHERE scope_kind='GOAL' AND scope_id=? AND owner_id=? AND (question_id=? OR question_id GLOB ?)
    ORDER BY version DESC LIMIT 1`).get(goalId, goalId, approvalBase, `${approvalBase}:*`);
  const approvalQuestionId = typeof latest?.question_id === "string" ? latest.question_id : approvalBase;
  const approvalPending = approvalQuestionId !== undefined && db.prepare(`SELECT 1 FROM user_questions
    WHERE question_id=? AND scope_kind='GOAL' AND scope_id=? AND owner_id=? AND status='ANSWERED' AND delivery='DELIVERED'
      AND json_extract(payload_json,'$.answer.source')='USER'
      AND json_array_length(json_extract(payload_json,'$.answer.selectedOptionIds'))=1
      AND json_extract(payload_json,'$.answer.selectedOptionIds[0]')='approve'`).get(approvalQuestionId, goalId, goalId) === undefined;
  return { satisfied: !independentPending && !approvalPending, evidenceComplete: true, independentPending, approvalPending,
    ...(approvalQuestionId === undefined ? {} : { approvalQuestionId }) };
}

/** Creates only the current host-owned approval card, never a default positive decision. */
export function ensureGoalAcceptanceQuestion(db: DatabaseSync, goalId: string, now: string): UserQuestionRecord | undefined {
  const facts = goalAcceptanceObligations(db, goalId);
  if (!facts.evidenceComplete || facts.independentPending || !facts.approvalPending || facts.approvalQuestionId === undefined) return undefined;
  if (db.prepare(`SELECT 1 FROM joi_goal_execution_gates WHERE goal_input_id=? AND status<>'OPEN'`).get(goalId) !== undefined
    || db.prepare(`SELECT 1 FROM joi_goal_liveness WHERE goal_input_id=? AND (paused_reason IS NOT NULL OR user_paused=1)`).get(goalId) !== undefined
    || db.prepare(`SELECT 1 FROM user_questions WHERE scope_kind='GOAL' AND scope_id=? AND status IN ('ACTIVE','QUEUED')`).get(goalId) !== undefined) return undefined;
  const version = Number(db.prepare(`SELECT MAX(version) AS version FROM user_questions WHERE scope_kind='GOAL' AND scope_id=?`).get(goalId)?.version ?? 0);
  const gateVersion = Number(db.prepare("SELECT question_version FROM joi_goal_execution_gates WHERE goal_input_id=?").get(goalId)?.question_version ?? 0);
  const nextVersion = Math.max(version, gateVersion) + 1;
  const previous = db.prepare("SELECT 1 FROM user_questions WHERE question_id=?").get(facts.approvalQuestionId);
  const questionId = previous === undefined ? facts.approvalQuestionId : `${facts.approvalQuestionId.slice(0, APPROVAL_PREFIX.length + 64)}:${String(nextVersion)}`;
  const saved = enqueueUserQuestionInTransaction(db, { ...normalizeUserQuestion({ questionId, scope: { kind: "GOAL", id: goalId }, ownerId: goalId,
    sourceName: "Joi", kind: "CONFIRM", question: "请先查看本轮交付结果。是否明确批准当前结果并完成目标？ / Review the current result before explicitly approving completion.",
    options: [{ id: "approve", label: "批准当前结果 / Approve" }, { id: "hold", label: "暂不批准 / Hold", recommended: true }],
    allowCustom: false, multiSelect: false, defaultOptionIds: ["hold"],
  }, now), version: nextVersion }, now);
  return saved.status === "ACTIVE" ? saved : undefined;
}
