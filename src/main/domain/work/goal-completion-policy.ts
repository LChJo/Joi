import type { GoalRequirement } from "./goal-requirements.js";

export interface GoalCompletionFacts {
  current: boolean;
  waiting: boolean;
  reviewableUnknownEffects?: boolean;
  requirementsReady: boolean;
  requirements: readonly GoalRequirement[];
  finalDelivery: boolean;
  coverage: boolean;
  semanticAssessment: boolean;
  materialGap: boolean;
  openRoutes: boolean;
  supportedEvidence: boolean;
}

export interface GoalCompletionDecision {
  action: "FINALIZE" | "REVIEW" | "WAIT";
  reasonCode: string;
}

export interface CompletionEvidenceFacts {
  readOnly: boolean;
  verified: boolean;
  authoritative: boolean;
  fresh: boolean;
  hasArtifacts: boolean;
}

/** Automatic closure is limited to current immutable read-result assessments. */
export function supportsAutomaticGoalCompletion(evidence: readonly CompletionEvidenceFacts[], expectedResults: number): boolean {
  return expectedResults > 0 && evidence.length === expectedResults && evidence.every(result => result.readOnly
    && result.verified && result.authoritative && result.fresh && !result.hasArtifacts);
}

/** A completion candidate discharges only the acceptance authority granted by its contract. */
export function decideGoalCompletion(facts: GoalCompletionFacts): GoalCompletionDecision {
  if (!facts.current) return { action: "WAIT", reasonCode: "completion_snapshot_changed" };
  if (facts.waiting) return { action: "WAIT", reasonCode: "completion_obligation_pending" };
  if (facts.reviewableUnknownEffects===true) return { action: "REVIEW", reasonCode: "completion_unknown_effects_review" };
  const mandatory = facts.requirements.filter(item => item.mandatory);
  if (!facts.requirementsReady || mandatory.length === 0) return { action: "REVIEW", reasonCode: "completion_contract_unknown" };
  if (mandatory.some(item => item.deliveryTarget !== undefined)) return { action: "REVIEW", reasonCode: "completion_evidence_outside_policy" };
  if (mandatory.some(item => item.acceptanceReview !== "SYNTHESIS")) return { action: "REVIEW", reasonCode: "completion_review_required" };
  if (!facts.finalDelivery) return { action: "REVIEW", reasonCode: "completion_delivery_unproven" };
  if (!facts.coverage || !facts.semanticAssessment) return { action: "REVIEW", reasonCode: "completion_coverage_unproven" };
  if (facts.materialGap || facts.openRoutes) return { action: "REVIEW", reasonCode: "completion_judgment_pending" };
  if (!facts.supportedEvidence) return { action: "REVIEW", reasonCode: "completion_evidence_outside_policy" };
  return { action: "FINALIZE", reasonCode: "completion_obligations_satisfied" };
}
