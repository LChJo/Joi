export type GoalPolicyClass = "WAITING_PARTNERS" | "DISPATCHING" | "ORGANIZING" | "RECOVERING" | "EXPLORING" | "WAITING_USER" | "PAUSED" | "FINISHED";
export type GoalIntentKind = "PLAN" | "INSPECT" | "RECOVER" | "SYNTHESIZE" | "REVIEW" | "RECONCILE" | "FINALIZE";
export type GoalExecutionState = "EXECUTING" | "QUEUED" | "SCHEDULED" | "STOPPING" | "STOP_UNCONFIRMED" | "NONE";
type HomeState = "ARRANGING" | "ARRANGED" | "RUNNING" | "REVIEWING" | "EXTENDING" | "NEEDS_ATTENTION" | "FINALIZING" | "COMPLETED" | "COMPLETED_WITH_GAPS" | "FAILED" | "CANCELED";
type ProgressState = "QUEUED" | "RUNNING" | "WAITING_PARTNERS" | "WAITING_USER" | "RECOVERING" | "IDLE" | "COMPLETED" | "FAILED" | "CANCELED";
type ProgressStage = "PLANNING" | "FINALIZING" | "REVIEWING" | "RECOVERING";

export interface GoalLifecycleFacts {
  observedAt: string;
  enteredAt: string;
  detailedState: string;
  activeWorkCount: number;
  workExecuting?: boolean;
  main?: { intent: GoalIntentKind; state: "EXECUTING" | "QUEUED"; turnId?: string };
  queuedIntent?: GoalIntentKind;
  canceled?: boolean;
  userPaused?: boolean;
  waitingUser?: boolean;
  needsSupplement?: boolean;
  pausedReason?: string;
  recovering?: boolean;
  organizing?: boolean;
  terminal?: "SUCCESS" | "GAPS" | "FAILED";
  stopState?: "STOPPING" | "STOP_UNCONFIRMED";
  nextCheckAt?: string;
  idleSince?: string;
  nextActionAt?: string;
  lastDataAt?: string;
  lastBusinessProgressAt?: string;
  noProgressCount?: number;
}

export interface GoalLifecycleDecision {
  version: 1;
  policyClass: GoalPolicyClass;
  detailedState: string;
  executionState: GoalExecutionState;
  enteredAt: string;
  observedAt: string;
  reasonCode?: string;
  nextCheckAt?: string;
  idleSince?: string;
  nextActionAt?: string;
  lastDataAt?: string;
  lastBusinessProgressAt?: string;
  ownerTurnId?: string;
  noProgressCount: number;
  noProgressLimit: number;
  homeStatus: HomeState;
  progressState: ProgressState;
  stage?: ProgressStage;
}

export const GOAL_CHECK_INTERVAL_MILLIS = 180_000;
export const GOAL_NO_PROGRESS_LIMIT = 3;
export const GOAL_CONTINUATION_WAIT_MS = 30 * 60_000;
export const MAIN_TURN_DATA_SILENCE_MILLIS = 600_000;
export const MAIN_TURN_STOP_GRACE_MILLIS = 30_000;

function intentState(intent: GoalIntentKind): { policyClass: GoalPolicyClass; detailedState: string; homeStatus: HomeState; stage: ProgressStage } {
  if (intent === "RECOVER") return { policyClass: "RECOVERING", detailedState: "RECOVERING", homeStatus: "EXTENDING", stage: "RECOVERING" };
  if (intent === "RECONCILE") return { policyClass: "EXPLORING", detailedState: "RECONCILING", homeStatus: "ARRANGING", stage: "PLANNING" };
  if (intent === "PLAN") return { policyClass: "DISPATCHING", detailedState: "ARRANGING", homeStatus: "ARRANGING", stage: "PLANNING" };
  if (intent === "INSPECT") return { policyClass: "WAITING_PARTNERS", detailedState: "INSPECTING_PARTNERS", homeStatus: "RUNNING", stage: "PLANNING" };
  if (intent === "REVIEW") return { policyClass: "ORGANIZING", detailedState: "REVIEWING", homeStatus: "REVIEWING", stage: "REVIEWING" };
  return { policyClass: "ORGANIZING", detailedState: intent === "FINALIZE" ? "SETTLING" : "FINALIZING", homeStatus: "FINALIZING", stage: "FINALIZING" };
}

/** Execution facts select one policy; detailed states preserve meaningful workflow distinctions. */
export function reduceGoalLifecycle(facts: GoalLifecycleFacts): GoalLifecycleDecision {
  const decision: GoalLifecycleDecision = {
    version: 1, policyClass: "EXPLORING", detailedState: "RECONCILING", executionState: "SCHEDULED",
    enteredAt: facts.enteredAt, observedAt: facts.observedAt,
    ...(facts.main !== undefined || facts.nextCheckAt === undefined ? {} : { nextCheckAt: facts.nextCheckAt }),
    ...(facts.main !== undefined || facts.idleSince === undefined ? {} : { idleSince: facts.idleSince }),
    noProgressCount: facts.noProgressCount ?? 0, noProgressLimit: GOAL_NO_PROGRESS_LIMIT,
    homeStatus: "ARRANGING", progressState: "IDLE",
    ...(facts.nextActionAt === undefined ? {} : { nextActionAt: facts.nextActionAt }),
    ...(facts.lastDataAt === undefined ? {} : { lastDataAt: facts.lastDataAt }),
    ...(facts.lastBusinessProgressAt === undefined ? {} : { lastBusinessProgressAt: facts.lastBusinessProgressAt }),
    ...(facts.main?.turnId === undefined ? {} : { ownerTurnId: facts.main.turnId }),
  };
  const staticState = (policyClass: GoalPolicyClass, detailedState: string, homeStatus: HomeState, progressState: ProgressState): GoalLifecycleDecision => {
    const rest = { ...decision };
    delete rest.nextCheckAt;
    delete rest.nextActionAt;
    delete rest.idleSince;
    return { ...rest, policyClass, detailedState, homeStatus, progressState, executionState: facts.stopState ?? "NONE" };
  };
  if (facts.canceled) return staticState("FINISHED", "CANCELED", "CANCELED", "CANCELED");
  if (facts.userPaused) return { ...staticState("PAUSED", "USER_PAUSED", "FAILED", "FAILED"), reasonCode: "user_paused" };
  if (facts.waitingUser) return staticState("WAITING_USER", facts.needsSupplement ? "NEEDS_SUPPLEMENT" : "NEEDS_ATTENTION", "NEEDS_ATTENTION", "WAITING_USER");
  if (facts.pausedReason !== undefined) return { ...staticState("PAUSED", "FAILED", "FAILED", "FAILED"), reasonCode: facts.pausedReason };
  if (facts.stopState !== undefined) return { ...decision, policyClass: "RECOVERING", detailedState: facts.stopState,
    executionState: facts.stopState, homeStatus: "EXTENDING", progressState: "RECOVERING", stage: "RECOVERING",
    reasonCode: facts.stopState === "STOPPING" ? "stop_requested" : "stop_unconfirmed" };
  // Queued synthesis cannot run while active Work is still settling.
  const queuedIntent = facts.queuedIntent === "SYNTHESIZE" && facts.activeWorkCount > 0 ? undefined : facts.queuedIntent;
  if (facts.main !== undefined || queuedIntent !== undefined) {
    const intent = facts.main?.intent ?? queuedIntent ?? "RECONCILE";
    return { ...decision, ...intentState(intent), executionState: facts.main?.state ?? "QUEUED",
      progressState: facts.main?.state === "EXECUTING" ? "RUNNING" : "QUEUED" };
  }
  if (facts.activeWorkCount > 0) {
    const retained = ["ARRANGED", "EXTENDING"].includes(facts.detailedState) ? facts.detailedState : "RUNNING";
    return { ...decision, policyClass: "WAITING_PARTNERS", detailedState: retained, homeStatus: retained as HomeState,
      progressState: "WAITING_PARTNERS", executionState: facts.workExecuting===true ? "EXECUTING" : "QUEUED" };
  }
  if (facts.terminal !== undefined) {
    const status = facts.terminal === "SUCCESS" ? "COMPLETED" : facts.terminal === "GAPS" ? "COMPLETED_WITH_GAPS" : "FAILED";
    return staticState("FINISHED", status, status, facts.terminal === "FAILED" ? "FAILED" : "COMPLETED");
  }
  if (facts.recovering) return { ...decision, ...intentState("RECOVER"), progressState: "RECOVERING", detailedState: "EXTENDING" };
  if (facts.organizing) return { ...decision, ...intentState("SYNTHESIZE"), progressState: "QUEUED" };
  return decision;
}
