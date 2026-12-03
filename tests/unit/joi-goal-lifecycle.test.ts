import { reduceGoalLifecycle, type GoalLifecycleFacts } from "../../src/main/domain/work/goal-lifecycle";

const NOW = "2026-11-27T00:00:00.000Z";
const base: GoalLifecycleFacts = { observedAt: NOW, enteredAt: NOW, detailedState: "IDLE", activeWorkCount: 0 };

describe("goal lifecycle policy", () => {
  it("keeps a resource queue distinct from an executing partner", () => {
    expect(reduceGoalLifecycle({ ...base,detailedState: "ARRANGED",activeWorkCount: 1,workExecuting: false }))
      .toMatchObject({ policyClass: "WAITING_PARTNERS",detailedState: "ARRANGED",executionState: "QUEUED" });
    expect(reduceGoalLifecycle({ ...base,detailedState: "RUNNING",activeWorkCount: 1,workExecuting: true }))
      .toMatchObject({ policyClass: "WAITING_PARTNERS",executionState: "EXECUTING" });
  });

  it.each([
    { detailedState: "RUNNING", workExecuting: true, executionState: "EXECUTING" },
    { detailedState: "ARRANGED", workExecuting: false, executionState: "QUEUED" },
    { detailedState: "EXTENDING", workExecuting: true, executionState: "EXECUTING" },
  ] as const)("shows active Work while synthesis waits ($detailedState)", ({ detailedState,workExecuting,executionState }) => {
    expect(reduceGoalLifecycle({ ...base,detailedState,activeWorkCount: 2,workExecuting,queuedIntent: "SYNTHESIZE" }))
      .toMatchObject({ policyClass: "WAITING_PARTNERS",detailedState,executionState,progressState: "WAITING_PARTNERS" });
  });

  it("shows eligible synthesis and keeps actual main turns and other queued intents visible", () => {
    const active = { ...base,detailedState: "RUNNING",activeWorkCount: 1,workExecuting: true,queuedIntent: "SYNTHESIZE" as const };
    expect(reduceGoalLifecycle({ ...active,activeWorkCount: 0,workExecuting: false }))
      .toMatchObject({ policyClass: "ORGANIZING",detailedState: "FINALIZING",executionState: "QUEUED" });
    expect(reduceGoalLifecycle({ ...active,main: { intent: "SYNTHESIZE",state: "EXECUTING" } }))
      .toMatchObject({ policyClass: "ORGANIZING",detailedState: "FINALIZING",executionState: "EXECUTING" });
    expect(reduceGoalLifecycle({ ...active,queuedIntent: "RECONCILE" }))
      .toMatchObject({ policyClass: "EXPLORING",detailedState: "RECONCILING",executionState: "QUEUED" });
    expect(reduceGoalLifecycle({ ...active,waitingUser:true })).toMatchObject({ policyClass:"WAITING_USER" });
    expect(reduceGoalLifecycle({ ...active,stopState:"STOP_UNCONFIRMED" })).toMatchObject({ executionState:"STOP_UNCONFIRMED" });
  });

  it.each([
    ["ARRANGING", { main: { intent: "PLAN",state: "QUEUED" } }, "DISPATCHING", "ARRANGING"],
    ["RUNNING", { activeWorkCount: 1,workExecuting: true }, "WAITING_PARTNERS", "RUNNING"],
    ["FINALIZING", { main: { intent: "SYNTHESIZE",state: "EXECUTING" } }, "ORGANIZING", "FINALIZING"],
    ["COMPLETED", { terminal: "SUCCESS" }, "FINISHED", "COMPLETED"],
    ["CANCELED", { canceled: true }, "FINISHED", "CANCELED"],
    ["ARRANGED", { activeWorkCount: 1 }, "WAITING_PARTNERS", "ARRANGED"],
    ["EXTENDING", { activeWorkCount: 1 }, "WAITING_PARTNERS", "EXTENDING"],
    ["FINALIZING", { main: { intent: "PLAN", state: "EXECUTING", turnId: "current" } }, "DISPATCHING", "ARRANGING"],
    ["REVIEWING", { main: { intent: "REVIEW", state: "EXECUTING", turnId: "current" } }, "ORGANIZING", "REVIEWING"],
    ["FAILED", { recovering: true }, "RECOVERING", "EXTENDING"],
    ["IDLE", {}, "EXPLORING", "RECONCILING"],
    ["NEEDS_ATTENTION", { waitingUser: true }, "WAITING_USER", "NEEDS_ATTENTION"],
    ["FAILED", { pausedReason: "recovery_exhausted" }, "PAUSED", "FAILED"],
    ["COMPLETED_WITH_GAPS", { terminal: "GAPS" }, "FINISHED", "COMPLETED_WITH_GAPS"],
  ] as const)("maps %s using current facts without dropping meaningful state", (detailedState, changes, policyClass, retained) => {
    expect(reduceGoalLifecycle({ ...base, detailedState, ...changes })).toMatchObject({ policyClass, detailedState: retained });
  });

  it("never treats an unknown detailed state as successful or static idle", () => {
    const nextCheckAt = new Date(Date.parse(NOW)+180_000).toISOString();
    expect(reduceGoalLifecycle({ ...base, detailedState: "FUTURE_STATE", idleSince: NOW, nextCheckAt })).toMatchObject({ policyClass: "EXPLORING", executionState: "SCHEDULED", idleSince: NOW, nextCheckAt });
    expect(reduceGoalLifecycle({ ...base, detailedState: "FUTURE_STATE" }).nextCheckAt).toBeUndefined();
  });

  it("keeps user cancellation and pause independent of automatic budgets", () => {
    expect(reduceGoalLifecycle({ ...base, canceled: true, recovering: true })).toMatchObject({ policyClass: "FINISHED", detailedState: "CANCELED" });
    expect(reduceGoalLifecycle({ ...base, userPaused: true })).toMatchObject({ policyClass: "PAUSED", detailedState: "USER_PAUSED", reasonCode: "user_paused" });
  });

  it("preserves stop-unconfirmed safety instead of reporting an executing goal", () => {
    expect(reduceGoalLifecycle({ ...base, activeWorkCount: 1, stopState: "STOP_UNCONFIRMED" }))
      .toMatchObject({ policyClass: "RECOVERING", executionState: "STOP_UNCONFIRMED", reasonCode: "stop_unconfirmed" });
  });
});
