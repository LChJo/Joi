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
}

export type GoalControlEvent = { kind: "CHECK_DUE"; now: string; sourceReady: boolean } | { kind: "CHECK_FAILED"; now: string };

/** Commands describe durable effects; the reducer performs no I/O or clock reads. */
export type GoalControlTransition = {
  noProgressCount: number;
  inspectionFailureCount: number;
} & (
  | { kind: "QUIESCENT"; pausedReason?: never; intent?: never; nextCheckAt?: never }
  | { kind: "SCHEDULE"; nextCheckAt: string; intent?: GoalIntentKind; pausedReason?: never }
  | { kind: "PAUSE"; pausedReason: string; intent?: never; nextCheckAt?: never }
);

export function goalRequiresCheck(facts: GoalLifecycleFacts): boolean {
  return !["FINISHED", "WAITING_USER", "PAUSED"].includes(reduceGoalLifecycle(facts).policyClass);
}

export function transitionGoalControl(snapshot: GoalControlSnapshot, event: GoalControlEvent): GoalControlTransition {
  const state = { noProgressCount: snapshot.budgets.noProgress, inspectionFailureCount: snapshot.budgets.inspectionFailures };
  if (!goalRequiresCheck(snapshot.facts)) return { ...state,kind: "QUIESCENT" };
  const nextCheckAt = new Date(Date.parse(event.now) + GOAL_CHECK_INTERVAL_MILLIS).toISOString();
  if (event.kind === "CHECK_FAILED") {
    const inspectionFailureCount = state.inspectionFailureCount + 1;
    return { ...state, inspectionFailureCount, ...(inspectionFailureCount >= GOAL_NO_PROGRESS_LIMIT
      ? { kind: "PAUSE",pausedReason: "goal_inspection_failed" } : { kind: "SCHEDULE",nextCheckAt }) };
  }
  const count = snapshot.businessChanged ? 0 : state.noProgressCount;
  const checked = { inspectionFailureCount: 0 };
  if (snapshot.healthyExecution || snapshot.legitimateBackoff) return { ...checked, kind: "SCHEDULE",noProgressCount: count, nextCheckAt,
    ...(snapshot.needsInspection && !snapshot.facts.main && !snapshot.hasPendingInput && event.sourceReady ? { intent: "INSPECT" as const } : {}) };
  const noProgressCount = count + 1;
  if (noProgressCount >= GOAL_NO_PROGRESS_LIMIT) return { ...checked, kind: "PAUSE",noProgressCount,
    pausedReason: snapshot.facts.stopState ? "main_turn_stop_unconfirmed" : !event.sourceReady ? "goal_source_unavailable"
      : snapshot.hasPendingInput ? "goal_queue_stalled" : "goal_no_progress" };
  if (snapshot.hasPendingInput || snapshot.facts.main) return { ...checked, kind: "SCHEDULE",noProgressCount, nextCheckAt };
  const lifecycle = reduceGoalLifecycle(snapshot.facts);
  return { ...checked, kind: "SCHEDULE",noProgressCount, nextCheckAt, ...(event.sourceReady ? {
    intent: lifecycle.policyClass === "RECOVERING" ? "RECOVER" as const : lifecycle.policyClass === "ORGANIZING" ? "SYNTHESIZE" as const : "RECONCILE" as const,
  } : {}) };
}
