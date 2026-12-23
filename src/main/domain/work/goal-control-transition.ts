import { GOAL_CHECK_INTERVAL_MILLIS, GOAL_NO_PROGRESS_LIMIT, reduceGoalLifecycle, type GoalIntentKind, type GoalLifecycleFacts } from "./goal-lifecycle.js";

/** Admission is evaluated against the same snapshot that commits the new owner. */
export interface GoalClaimSnapshot {
  inputStatus: "PENDING" | "ROUTED" | "CONSUMED" | "CLARIFICATION_REQUIRED";
  inputRevoked: boolean;
  goalRevoked: boolean;
  goalPaused: boolean;
  scopeMatches: boolean;
  workbenchActive: boolean;
  goalEpoch: number;
  intentEpoch?: number;
  expectedEpoch?: number;
  unsettledOwner: boolean;
}

export type GoalClaimDecision = { kind: "CLAIM" } | { kind: "REJECT"; reasonCode: "joi_turn_fenced" | "joi_goal_owner_busy" };

export function decideGoalClaim(snapshot: GoalClaimSnapshot): GoalClaimDecision {
  if (snapshot.inputRevoked || snapshot.goalRevoked || snapshot.goalPaused || !snapshot.scopeMatches || !snapshot.workbenchActive
    || !["PENDING", "ROUTED"].includes(snapshot.inputStatus)
    || snapshot.intentEpoch !== undefined && snapshot.intentEpoch !== snapshot.goalEpoch
    || snapshot.expectedEpoch !== undefined && snapshot.expectedEpoch !== snapshot.goalEpoch) {
    return { kind: "REJECT", reasonCode: "joi_turn_fenced" };
  }
  return snapshot.unsettledOwner ? { kind: "REJECT", reasonCode: "joi_goal_owner_busy" } : { kind: "CLAIM" };
}

export function settleGoalInspection(input: { inspectedSignature: string; currentSignature: string }): { inspectedSignature: string; pendingSignature?: string } {
  return { inspectedSignature: input.inspectedSignature,
    ...(input.inspectedSignature===input.currentSignature ? {} : { pendingSignature: input.currentSignature }) };
}

export interface GoalControlSnapshot {
  facts: GoalLifecycleFacts;
  budgets: { noProgress: number; inspectionFailures: number };
  businessChanged: boolean;
  healthyExecution: boolean;
  legitimateBackoff: boolean;
  hasPendingInput: boolean;
  needsInspection: boolean;
  hasPendingInterjections?: boolean;
  hasUnsynthesizedDelivery?: boolean;
  hasQueuedInterjectionInspection?: boolean;
  /** The main Turn has settled; partner work and other goals do not reset this clock. */
  idleSince?: string;
  hasKnownNextStep?: boolean;
  blockedNextStep?: { kind: "REVIEW" | "SYNTHESIS" | "CONTINUATION" | "DISPATCH"; reasonCode: string; resultRevision: number; requirementsRevision: number };
  stateContradiction?: boolean;
  canSynthesize?: boolean;
  canAdmitReview?: boolean;
  canFinalize?: boolean;
  mustFinalize?: boolean;
  canRequestContinuation?: boolean;
}

export type GoalControlEvent = { kind: "CHECK_DUE"; now: string; sourceReady: boolean } | { kind: "CHECK_FAILED"; now: string };

/** Commands describe durable effects; the reducer performs no I/O or clock reads. */
export type GoalControlTransition = {
  noProgressCount: number;
  inspectionFailureCount: number;
} & (
  | { kind: "QUIESCENT"; pausedReason?: never; intent?: never; nextCheckAt?: never }
  | { kind: "PAUSE"; pausedReason: "goal_recovery_exhausted"; intent?: never; nextCheckAt?: never }
  | { kind: "REQUEST_CONTINUATION"; pausedReason?: never; intent?: never; nextCheckAt?: string }
  | { kind: "SCHEDULE"; nextCheckAt: string; intent?: GoalIntentKind; pausedReason?: never }
);

export function goalRequiresCheck(facts: GoalLifecycleFacts): boolean {
  return !["FINISHED", "WAITING_USER", "PAUSED"].includes(reduceGoalLifecycle(facts).policyClass);
}

export function transitionGoalCheckFailure(snapshot: Pick<GoalControlSnapshot, "facts" | "budgets">, now: string): GoalControlTransition {
  const state = { noProgressCount: snapshot.budgets.noProgress, inspectionFailureCount: snapshot.budgets.inspectionFailures };
  if (!goalRequiresCheck(snapshot.facts) || snapshot.facts.main !== undefined) return { ...state,kind: "QUIESCENT" };
  return { ...state, inspectionFailureCount: state.inspectionFailureCount + 1, kind: "SCHEDULE",
    nextCheckAt: new Date(Date.parse(now) + GOAL_CHECK_INTERVAL_MILLIS).toISOString() };
}

export function transitionGoalControl(snapshot: GoalControlSnapshot, event: GoalControlEvent): GoalControlTransition {
  if (event.kind === "CHECK_FAILED") return transitionGoalCheckFailure(snapshot,event.now);
  const state = { noProgressCount: snapshot.budgets.noProgress, inspectionFailureCount: snapshot.budgets.inspectionFailures };
  if (!goalRequiresCheck(snapshot.facts) || snapshot.facts.main !== undefined) return { ...state,kind: "QUIESCENT" };
  const nextCheckAt = new Date(Date.parse(event.now) + GOAL_CHECK_INTERVAL_MILLIS).toISOString();
  const count = snapshot.businessChanged ? 0 : state.noProgressCount;
  const checked = { kind: "SCHEDULE" as const, inspectionFailureCount: 0, noProgressCount: count, nextCheckAt };
  const settling = snapshot.hasPendingInterjections && snapshot.hasUnsynthesizedDelivery && snapshot.facts.activeWorkCount === 0;
  if (!settling && snapshot.idleSince !== undefined) {
    const firstCheck = new Date(Math.min(Date.parse(snapshot.idleSince),Date.parse(event.now)) + GOAL_CHECK_INTERVAL_MILLIS).toISOString();
    if (firstCheck > event.now) return { ...checked, nextCheckAt: firstCheck };
  }
  if (snapshot.hasPendingInterjections) {
    return event.sourceReady && !snapshot.facts.stopState && !snapshot.hasQueuedInterjectionInspection
      ? { ...checked, intent: "INSPECT" } : checked;
  }
  if (snapshot.hasPendingInput || snapshot.legitimateBackoff || snapshot.facts.stopState
    || !snapshot.stateContradiction && (snapshot.hasKnownNextStep || snapshot.healthyExecution)) return checked;
  if (snapshot.canAdmitReview) return { ...checked, intent: "REVIEW" };
  if (count >= GOAL_NO_PROGRESS_LIMIT && snapshot.canRequestContinuation) return { ...checked, kind: "REQUEST_CONTINUATION" };
  if (snapshot.mustFinalize || count >= GOAL_NO_PROGRESS_LIMIT && snapshot.canFinalize) return { ...checked, intent: "FINALIZE" };
  if (snapshot.blockedNextStep !== undefined && count >= GOAL_NO_PROGRESS_LIMIT) return {kind:"PAUSE",pausedReason:"goal_recovery_exhausted",noProgressCount:count,inspectionFailureCount:0};
  if (!event.sourceReady) return checked;
  const lifecycle = reduceGoalLifecycle(snapshot.facts);
  const intent:GoalIntentKind=snapshot.blockedNextStep !== undefined ? "RECONCILE" : snapshot.canSynthesize === true ? "SYNTHESIZE" : lifecycle.policyClass === "RECOVERING" ? "RECOVER" : "RECONCILE";
  return { ...checked, intent };
}
