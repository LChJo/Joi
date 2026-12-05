import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { JoiInputCompletion } from "../../application/ports/joi-coordinator.js";
import type { HarnessReviewDigest } from "../../application/ports/joi-harness.js";
import { decideGoalCompletion, supportsAutomaticGoalCompletion } from "../../domain/work/goal-completion-policy.js";
import { DomainError } from "../../domain/errors.js";
import { normalizeCompletionSummary } from "../../application/partners/agent-conversation-presentation.js";
import { loadGoalRequirements } from "./sqlite-goal-requirements.js";
import { hasCompleteGoalEvidenceReads, hasCurrentGoalSynthesisCoverage, readStoredSynthesisState } from "./sqlite-goal-synthesis-state.js";
import { joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import { goalAcceptanceObligations } from "./sqlite-goal-acceptance.js";
import { readGoalClosureFacts } from "./sqlite-goal-closure-facts.js";
import { retireSupersededReviews, REVIEW_UNSEEN_SQL } from "./sqlite-joi-harness-review-identity.js";
import { retireOrphanedGoalWaits } from "./sqlite-goal-execution-guard.js";

export interface SettledGoalCompletion {
  action: "FINALIZED" | "REVIEW" | "WAIT";
  candidate: "FINALIZE" | "REVIEW" | "WAIT";
  reasonCode: string;
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const POLICY_VERSION = 5;

/** A delivery receipt belongs to the same durable execution as the committed outcome. */
export function recordGoalDelivery(db: DatabaseSync, input: {
  goalId: string; turnId: string; resultRevision: number; requirementsRevision: number; completion: JoiInputCompletion; now: string;
}): void {
  const messageId = input.completion.finalDelivery?.messageId;
  if (messageId === undefined || !/^[A-Za-z0-9_-]{1,128}$/u.test(messageId)) return;
  const owner = db.prepare(`SELECT s.epoch,COALESCE(g.reopened_at,g.created_at) AS execution_key
    FROM joi_main_turn_supervision s JOIN joi_goal_liveness l ON l.goal_input_id=s.goal_input_id AND l.epoch=s.epoch
    JOIN joi_inbox_messages g ON g.input_id=s.goal_input_id
    WHERE s.turn_id=? AND s.goal_input_id=?`).get(input.turnId, input.goalId);
  if (owner === undefined) return;
  db.prepare(`INSERT INTO joi_goal_delivery_receipts
    (turn_id,goal_input_id,result_revision,requirements_revision,epoch,execution_key,message_id,summary_hash,created_at)
    VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(turn_id) DO NOTHING`).run(input.turnId, input.goalId, input.resultRevision,
    input.requirementsRevision, Number(owner.epoch), String(owner.execution_key), messageId, hash(normalizeCompletionSummary(input.completion.completionSummary)), input.now);
}

/** The caller owns the transaction covering observation, receipt and map settlement. */
export function settleGoalCompletion(db: DatabaseSync, digest: HarnessReviewDigest, now: string): SettledGoalCompletion {
  retireOrphanedGoalWaits(db,{goalId:digest.goalInputId},now);
  const row = db.prepare(`SELECT m.revision AS map_revision,m.status AS map_status,m.review_recovery_epoch,
    rs.revision AS result_revision,rs.synthesized_revision,o.disposition,o.requirements_revision,o.synthesis_state_json,
    o.completion_summary,o.completion_key,o.completed_at,g.workbench_id,g.status AS goal_status,
    g.canceled_at,g.dismissed_at,g.failed_at,g.clarification_reason_code,
    COALESCE(g.reopened_at,g.created_at) AS execution_key,l.epoch,l.user_paused,l.paused_reason,
    delivery.summary_hash,delivery.execution_key AS delivery_execution_key,delivery.epoch AS delivery_epoch,
    delivery.result_revision AS delivery_result_revision,delivery.requirements_revision AS delivery_requirements_revision
    FROM joi_harness_maps m JOIN joi_inbox_messages g ON g.input_id=m.goal_input_id
    JOIN joi_goal_result_sets rs ON rs.original_input_id=m.goal_input_id
    JOIN joi_current_goal_outcomes o ON o.input_id=m.goal_input_id AND o.result_revision=rs.revision
    LEFT JOIN joi_goal_liveness l ON l.goal_input_id=m.goal_input_id
    LEFT JOIN joi_goal_delivery_receipts delivery ON o.completion_key='turn:'||delivery.turn_id AND delivery.goal_input_id=m.goal_input_id
    WHERE m.goal_input_id=? AND m.workbench_id=? AND ${joiUserGoalRootSql("g")} AND ${REVIEW_UNSEEN_SQL}`).get(digest.goalInputId, digest.workbenchId);
  const unchanged = row?.map_status === "ACTIVE" && row.result_revision === digest.resultRevision
    && row.synthesized_revision === row.result_revision && (row.review_recovery_epoch ?? undefined) === digest.recoveryEpoch
    && row.completed_at !== null && String(row.completed_at) >= String(row.execution_key);
  if (!unchanged) return { action: "WAIT", candidate: "WAIT", reasonCode: "completion_snapshot_changed" };
  // Rotate every current candidate, including continuation reviews that cannot yet be admitted.
  db.prepare("UPDATE joi_harness_maps SET completion_checked_at=? WHERE goal_input_id=? AND revision=?")
    .run(now, digest.goalInputId, Number(row.map_revision));
  if (row.disposition !== "COMPLETED") return { action: "REVIEW", candidate: "REVIEW", reasonCode: "completion_not_final" };
  if (row.goal_status === "ROUTED" && db.prepare(`SELECT 1 FROM joi_turns
    WHERE input_id=? AND status IN ('PENDING','RUNNING','WAITING')`).get(digest.goalInputId) === undefined) {
    return { action: "REVIEW", candidate: "REVIEW", reasonCode: "completion_legacy_routed" };
  }
  const contract = loadGoalRequirements(db, digest.goalInputId, digest.workbenchId);
  const state = readStoredSynthesisState(row.synthesis_state_json);
  const requirements = contract?.requirements ?? [];
  const mandatory = new Set(requirements.filter(item => item.mandatory).map(item => item.id));
  const gap = state === undefined || state.unresolved.some(item => item.advisory !== true
    && (item.requirementIds.length === 0 || item.requirementIds.some(id => mandatory.has(id))))
    || state.conflicts.some(item => item.resolution === undefined
      && (item.requirementIds === undefined || item.requirementIds.some(id => mandatory.has(id))));
  retireSupersededReviews(db, digest.goalInputId, now);
  const obligations = readGoalClosureFacts(db, digest.goalInputId);
  const ids = [...new Set(state?.claims.filter(claim => claim.requirementIds.some(id => mandatory.has(id))).flatMap(claim => claim.resultIds) ?? [])];
  const evidence = db.prepare(`SELECT r.result_id,r.run_id,r.is_authoritative,r.is_late,v.status AS verification,
    w.access_mode,run.created_at,r.artifacts_json FROM work_results r JOIN work_items w ON w.work_id=r.work_id
    JOIN partner_runs run ON run.run_id=r.run_id LEFT JOIN work_result_verifications v ON v.result_id=r.result_id
    WHERE w.input_id=? AND r.result_id IN (SELECT value FROM json_each(?)) ORDER BY r.result_id`)
    .all(digest.goalInputId, JSON.stringify(ids));
  const outsideReadPolicy = db.prepare(`SELECT 1 FROM work_items w JOIN partner_runs run ON run.work_id=w.work_id
    LEFT JOIN work_results r ON r.run_id=run.run_id AND r.is_authoritative=1 AND r.is_late=0
    WHERE w.input_id=? AND run.created_at>=? AND (w.access_mode<>'READ' OR COALESCE(r.artifacts_json,'[]')<>'[]') LIMIT 1`)
    .get(digest.goalInputId, String(row.execution_key)) !== undefined;
  const supportedEvidence = !outsideReadPolicy && supportsAutomaticGoalCompletion(evidence.map(result => ({ readOnly: result.access_mode === "READ",
    verified: result.verification === "PASSED", authoritative: result.is_authoritative === 1 && result.is_late === 0,
    fresh: String(result.created_at) >= String(row.execution_key), hasArtifacts: result.artifacts_json !== "[]" })), ids.length);
  const waiting = row.canceled_at !== null || row.dismissed_at !== null || row.failed_at !== null
    || row.user_paused === 1 || row.paused_reason !== null && row.paused_reason !== undefined
    || row.clarification_reason_code !== null || row.goal_status !== "CONSUMED"
    || obligations.pending;
  const coverage = contract?.status === "READY" && hasCurrentGoalSynthesisCoverage(db, digest.goalInputId)
    && hasCompleteGoalEvidenceReads(db, { goalInputId: digest.goalInputId, resultRevision: digest.resultRevision, requirementsRevision: contract.revision, resultIds: ids })
    && goalAcceptanceObligations(db, digest.goalInputId).evidenceComplete;
  const facts = { current: true, waiting, reviewableUnknownEffects: obligations.reviewableUnknownEffects,
    requirementsReady: contract?.status === "READY" && contract.revision === row.requirements_revision,
    requirements, finalDelivery: row.summary_hash === hash(String(row.completion_summary))
      && row.delivery_epoch === row.epoch && row.delivery_execution_key === row.execution_key
      && row.delivery_result_revision === row.result_revision && row.delivery_requirements_revision === row.requirements_revision,
    coverage, semanticAssessment: state?.source === "MODEL", materialGap: gap,
    openRoutes: obligations.openRoutes, supportedEvidence };
  const candidate = decideGoalCompletion(facts);
  const action = candidate.action === "FINALIZE" ? "FINALIZED" : candidate.action;
  const reasonCode = candidate.reasonCode;
  const snapshot = { epoch: row.epoch, resultRevision: row.result_revision, requirementsRevision: row.requirements_revision,
    mapRevision: row.map_revision, completionKey: row.completion_key, policyVersion: POLICY_VERSION,
    obligations: { ...facts, requirements: requirements.map(item => ({ id: item.id, mandatory: item.mandatory, acceptanceReview: item.acceptanceReview ?? "UNKNOWN",
      ...(item.deliveryTarget === undefined ? {} : { requiresDeliveryReceipt: true }) })) },
    evidenceHash: hash(JSON.stringify(evidence)) };
  const decisionId = hash(JSON.stringify([digest.goalInputId, snapshot]));
  db.prepare(`INSERT INTO joi_goal_completion_decisions
    (decision_id,goal_input_id,result_revision,requirements_revision,epoch,map_revision,policy_version,mode,candidate,action,reason_code,obligations_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(decision_id) DO NOTHING`).run(decisionId, digest.goalInputId,
    digest.resultRevision, Number(row.requirements_revision ?? 0), Number(row.epoch ?? 0), Number(row.map_revision),
    POLICY_VERSION, "enforce", candidate.action, action, reasonCode, JSON.stringify(snapshot.obligations), now);
  if (action === "FINALIZED") {
    const updated = db.prepare(`UPDATE joi_harness_maps SET status='CLEARED',cleared_at=?,reviewed_revision=?,reviewed_requirements_revision=?,
      revision=revision+1,updated_at=? WHERE goal_input_id=? AND status='ACTIVE' AND revision=?`)
      .run(now, digest.resultRevision, Number(row.requirements_revision), now, digest.goalInputId, Number(row.map_revision));
    if (updated.changes !== 1) throw new DomainError("goal_completion_snapshot_changed", "The completion candidate no longer owns the current map.");
    db.prepare("UPDATE joi_goal_liveness SET next_check_at=NULL,paused_reason=NULL WHERE goal_input_id=?").run(digest.goalInputId);
  }
  return { action, candidate: candidate.action, reasonCode };
}
