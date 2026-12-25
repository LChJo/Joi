/* Test doubles resolve synchronously through Promise contracts. */
/* eslint-disable @typescript-eslint/require-await */
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import { JoiTurnProgress } from "../../src/main/application/joi/joi-turn-progress.js";
import { createWorkbench } from "../../src/main/domain/workbench/workbench.js";
import { TestClock, TestIds } from "../support/runtime-fixture.js";

const workbench = createWorkbench({
  workbenchId: "workbench", createdAt: "2026-07-28T10:00:00.000Z", memoryNamespaceId: "memory", name: "Code",
  personaRevisionId: "persona", personaSummary: "Careful", project: { label: "Repo" }, scopeSummary: "Code",
  taskContext: { activeWorkIds: [], summary: "" },
});

/**
 * Whether a failed Turn's transcript is taken back out of its session decides what the retry
 * inherits. The distinction the coordinator has to make is the same one `failTurn` makes to
 * decide if the input is re-queued at all: a Turn that committed a side effect is consumed and
 * never replayed, so its transcript is the only record of what it already dispatched.
 */
describe("joi coordinator session rollback", () => {
  function makeCoordinator(options: { failureCode: string; toolError?: boolean; toolName?: string; replaySafeRejection?: true;
    burst?: number; requirementFailure?: string; sourceInvalid?: boolean; scheduled?: boolean; receipt?: "missing" | "conflict" | "absent" | "no-verifier";
    priorSession?: string; queryHints?: string[]; abort?: AbortController;
    calls?: { name: string; id?: string; started?: boolean; finished?: boolean; safe?: true }[] }) {
    const rollbacks: string[] = [];
    const prompts: string[] = [];
    const backgrounds: (string | undefined)[] = [];
    const failTurn = vi.fn(async () => undefined);
    const recordTurnActivity=vi.fn(async (_turnId:string,_activity:{sequence:number})=>undefined);
    const recordTurnProgress=vi.fn(async (_turnId:string,_progress:{formalOutputStarted:boolean;sideEffectStarted:boolean})=>undefined);
    const progress = new JoiTurnProgress(new TestClock());
    const phases: string[] = [];
    const coordinator = new JoiCoordinator({
      progress,
      workbenches: { getWorkbench: async () => workbench, listSummaries: async () => [] },
      clock: new TestClock(), ids: new TestIds(),
      router: { decide: async () => ({ action: "select" as const, workbenchId: "workbench" }) },
      runtime: {
        abort: () => undefined, followUp: () => undefined, isRunning: () => false, restore: async () => false,
        rollbackTurn: async (_sessionId, turnId) => { rollbacks.push(turnId); return true; },
        startTurn: async (turn) => {
          phases.push(progress.snapshot().items[0]?.phase ?? "idle");
          prompts.push(turn.prompt);
          backgrounds.push(turn.backgroundContext);
          options.abort?.abort("main_turn_data_stalled");
          for(let i=0;i<(options.burst??0);i++) {
            turn.onActivity?.({kind:"DATA",bytes:1});
            turn.onEvent?.({type:"text_delta",turnId:turn.turnId,delta:"x"});
          }
          turn.onEvent?.({ delta: "处理完成", turnId: turn.turnId, type: "text_delta" });
          if (options.toolName !== undefined) {
            turn.onEvent?.({ toolCallId: "call_1", toolName: options.toolName, turnId: turn.turnId, type: "tool_started" });
            turn.onEvent?.({ isError: options.toolError ?? false, toolCallId: "call_1", toolName: options.toolName, turnId: turn.turnId, type: "tool_finished",
              ...(options.requirementFailure ? { reasonCode: options.requirementFailure } : {}),
              ...(options.sourceInvalid ? { reasonCode: "goal_requirements_source_invalid" } : {}),
              ...(options.receipt === "conflict" ? { dispatchRetryRequired: true as const, reasonCode: "goal_requirements_source_invalid" }
                : options.toolName === "work_dispatch" && options.receipt !== "absent" ? { dispatchPlanId: "plan" } : {}),
              ...(options.replaySafeRejection === undefined ? {} : { replaySafeRejection: options.replaySafeRejection }) });
          }
          for (const [index, call] of (options.calls ?? []).entries()) {
            const shared = { toolCallId: call.id ?? `extra-${String(index)}`, toolName: call.name, turnId: turn.turnId };
            if (call.started !== false) turn.onEvent?.({ ...shared, type: "tool_started" });
            if (call.finished !== false) turn.onEvent?.({ ...shared, type: "tool_finished", isError: true,
              ...(call.safe === undefined ? {} : { replaySafeRejection: call.safe }) });
          }
        },
        steer: () => undefined, waitForIdle: async () => undefined,
      },
      sources: { selectInitial: async (turnId) => ({ modelId: "model", modelRevisionId: "model-r", sourceId: "source", sourceRevisionId: "source-r", turnId }) },
      store: {
        ...(options.receipt === "no-verifier" ? {} : { hasCommittedDispatch: async () => options.receipt !== "missing" }),
        completeInput: async () => { throw Object.assign(new Error(options.failureCode), { code: options.failureCode }); },
        createTurn: async () => undefined,
        failTurn,
        recordTurnActivity,recordTurnProgress,
        loadInput: async () => ({ body: "研究", inputId: "input", status: "PENDING", workbenchId: "workbench",
          ...(options.priorSession ? { continuationPrompt: "Check again", previousDataStall: true as const, goalContext: {
            decisions: [], fogNotes: [], results: [], originalRequest: "Check",
            previousDirectTurn: { sessionId: options.priorSession, turnId: "success-turn", completedAt: "2026-01-01T00:01:00Z",
              ...(options.queryHints ? { queryHints: options.queryHints } : {}) },
          } } : {}),
          ...(options.scheduled ? { automationRoutineId: "routine", automationExecutionPrompt: "Check" } : {}) }),
        requireClarification: async () => undefined,
      },
    });
    return { coordinator, rollbacks, failTurn,recordTurnActivity,recordTurnProgress, prompts, backgrounds, progress, phases };
  }

  it("keeps the host silence reason when the aborted runtime reports a generic error", async () => {
    const abort = new AbortController();
    const h = makeCoordinator({ failureCode: "joi_turn_aborted", abort });
    await expect(h.coordinator.handle("input", abort.signal)).rejects.toMatchObject({ code: "main_turn_data_stalled" });
    expect(h.failTurn).toHaveBeenCalledWith("input", expect.any(String), { reasonCode: "main_turn_data_stalled" });
  });

  it.each([true, false])("reuses a successful direct method after a stall, scheduled=%s", async scheduled => {
    const h = makeCoordinator({ failureCode: "unused", priorSession: "joi_session:workbench:input", scheduled });
    await expect(h.coordinator.handle("input")).rejects.toBeDefined();
    expect(h.backgrounds[0]).toContain("success-turn");
    expect(h.backgrounds[0]).toContain("2026-01-01T00:01:00Z");
    expect(h.backgrounds[0]).toContain("context_read_history");
    expect(h.backgrounds[0]).toContain("methodsOnly");
    expect(h.backgrounds[0]).toContain("older threads");
    expect(h.backgrounds[0]).toContain("silence");
    expect(h.backgrounds[0]).not.toContain("joi_session:");
    expect(h.prompts[0]).not.toContain("success-turn");
  });

  it.each([true, false])("supplies cached methods without another history round, scheduled=%s", async scheduled => {
    const h = makeCoordinator({ failureCode: "unused", priorSession: "joi_session:workbench:input", scheduled,
      queryHints: ["lark-cli im +chat-messages-list", "untrusted --private"] });
    await expect(h.coordinator.handle("input")).rejects.toBeDefined();
    expect(h.backgrounds[0]).toContain("lark-cli im +chat-messages-list");
    expect(h.backgrounds[0]).not.toMatch(/untrusted --private|methodsOnly|success-turn/u);
    expect(h.prompts[0]).not.toContain("lark-cli");
  });

  it("does not offer history outside the active session", async () => {
    const h = makeCoordinator({ failureCode: "unused", priorSession: "joi_session:workbench:input#2", scheduled: true,
      queryHints: ["lark-cli im +chat-messages-list"] });
    await expect(h.coordinator.handle("input")).rejects.toBeDefined();
    expect(h.backgrounds[0]).not.toContain("success-turn");
    expect(h.backgrounds[0]).not.toContain("methodsOnly");
    expect(h.backgrounds[0]).not.toContain("lark-cli");
  });

  it("drops the live turn when its owner fails", async () => {
    const h = makeCoordinator({ failureCode: "fixture_failure", toolName: "bash" });
    await expect(h.coordinator.handle("input")).rejects.toBeDefined();
    expect(h.phases[0]).toBe("MODEL");
    expect(h.progress.snapshot().items).toEqual([]);
  });

  it.each(["goal_requirements_capacity_exceeded", "goal_requirements_reply_impact", "goal_requirements_user_correction_required"])(
    "RUN-02 repairs a rejected repeat request with actionable guidance for %s", async requirementFailure => {
      const h = makeCoordinator({ failureCode: "unused", toolName: "goal_update_requirements", requirementFailure });
      await expect(h.coordinator.handle("input")).rejects.toMatchObject({ code: requirementFailure });
      expect(h.failTurn).toHaveBeenCalledWith("input", expect.any(String), expect.objectContaining({ reasonCode: requirementFailure }));
      expect(h.prompts).toHaveLength(2);
      expect(h.prompts[1]).toContain(requirementFailure);
      expect(h.prompts[1]).toContain("delegatedActions");
      expect(h.prompts[1]).toContain("work_dispatch");
      expect(h.prompts[1]).toContain("assignedWork");
    });
  it("RUN-02 repairs the actual citation failure once and never retries an uncertain command", async () => {
    const h = makeCoordinator({ failureCode: "unused", toolName: "goal_update_requirements", sourceInvalid: true, scheduled: true,
      calls: [{ name: "bash" }] });
    await expect(h.coordinator.handle("input")).rejects.toMatchObject({ code: "goal_requirements_source_invalid" });
    expect(h.prompts).toHaveLength(2);
    expect(h.backgrounds[0]).toContain("work_dispatch");
    expect(h.prompts[1]).toContain("goal_requirements_source_invalid");
    expect(h.prompts[1]).toContain("Do not repeat");
    expect(h.rollbacks).toEqual([]);
  });

  it("bounds durable writes for a burst of 10000 streamed data events while retaining the final sequence and safety edge",async()=>{
    const {coordinator,recordTurnActivity,recordTurnProgress}=makeCoordinator({failureCode:"unused",burst:10_000});
    await expect(coordinator.handle("input")).rejects.toMatchObject({code:"unused"});
    expect(recordTurnActivity.mock.calls.length).toBeLessThanOrEqual(3);
    expect(recordTurnActivity.mock.calls.at(-1)?.[1].sequence).toBe(10_000);
    expect(recordTurnProgress).toHaveBeenCalledTimes(1);
    expect(recordTurnProgress.mock.calls[0]?.[1]).toEqual({formalOutputStarted:true,sideEffectStarted:false});
  });

  it("rolls a failed Turn back when its input will be re-queued", async () => {
    const { coordinator, rollbacks } = makeCoordinator({ failureCode: "goal_resume_required" });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "goal_resume_required" });
    expect(rollbacks).toHaveLength(1);
  });

  it.each(["missing", "conflict", "absent", "no-verifier"] as const)("rejects an unverified dispatch before settlement without granting replay: %s", async receipt => {
    const h = makeCoordinator({ failureCode: "unexpected_settlement", toolName: "work_dispatch", receipt });
    await expect(h.coordinator.handle("input")).rejects.toMatchObject({ code: "joi_dispatch_commit_unverified" });
    expect(h.prompts).toHaveLength(1);
    expect(h.rollbacks).toEqual([]);
    expect(h.failTurn).not.toHaveBeenCalledWith("input", expect.any(String), expect.objectContaining({ replaySafe: true }));
  });

  it("never requests a second dispatch when the first call has no terminal receipt", async () => {
    const h = makeCoordinator({ failureCode: "unexpected_settlement", calls: [{ name: "work_dispatch", finished: false }] });
    await expect(h.coordinator.handle("input")).rejects.toMatchObject({ code: "joi_dispatch_commit_unverified" });
    expect(h.prompts).toHaveLength(1);
    expect(h.rollbacks).toEqual([]);
  });

  it("keeps the transcript of a Turn that committed a side effect", async () => {
    // `work_dispatch` is not replay-safe, so this input is consumed rather than re-queued. Rolling
    // back would erase the only account of work that is now dispatched and still running. The
    // Turn still reaches completeInput (here rejected by the fixture), not the uncommitted-outcome
    // path, because a successful work_dispatch is itself a committed outcome.
    const { coordinator, rollbacks } = makeCoordinator({ failureCode: "unused", toolName: "work_dispatch" });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "unused" });
    expect(rollbacks).toEqual([]);
  });

  it("keeps the transcript of a read-only Turn that failed", async () => {
    // The counterpart to the case above: a lookup leaves nothing to duplicate, and the input is
    // re-queued, so the failed attempt comes back out.
    const { coordinator, rollbacks } = makeCoordinator({ failureCode: "unused", toolName: "partner_list_available" });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "joi_turn_outcome_uncommitted" });
    expect(rollbacks).toHaveLength(1);
  });

  it("keeps a dispatch failure whose commit state is unproven", async () => {
    const { coordinator, rollbacks } = makeCoordinator({ failureCode: "unused", toolError: true, toolName: "work_dispatch" });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "tool_execution_error" });
    expect(rollbacks).toEqual([]);
  });

  it("rolls back a dispatch rejected with trusted proof of no submission", async () => {
    const { coordinator, rollbacks } = makeCoordinator({ failureCode: "unused", toolError: true, toolName: "work_dispatch", replaySafeRejection: true });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "tool_execution_error" });
    expect(rollbacks).toHaveLength(1);
  });

  it("does not treat a nonterminal dispatch correction as a committed outcome", async () => {
    const { coordinator, rollbacks, failTurn } = makeCoordinator({ failureCode: "unused", toolName: "work_dispatch", replaySafeRejection: true });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "joi_turn_outcome_uncommitted" });
    expect(rollbacks).toHaveLength(1);
    expect(failTurn).toHaveBeenCalledWith("input", expect.any(String), expect.objectContaining({ replaySafe: true }));
  });

  it("preserves explicit goal recovery semantics for a trusted goal_resume rejection", async () => {
    const { coordinator, rollbacks, failTurn } = makeCoordinator({ failureCode: "unused", toolName: "goal_resume", toolError: true, replaySafeRejection: true });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "joi_turn_outcome_uncommitted" });
    expect(rollbacks).toEqual([]);
    expect(failTurn).not.toHaveBeenCalledWith("input", expect.any(String), expect.objectContaining({ replaySafe: true }));
  });

  it("keeps the transcript of a Turn whose cancel attempt errored out", async () => {
    // Cancellation can commit before a later step fails; SDK errors alone prove no replay safety.
    const { coordinator, rollbacks } = makeCoordinator({ failureCode: "unused", toolError: true, toolName: "work_cancel" });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "joi_turn_outcome_uncommitted" });
    expect(rollbacks).toEqual([]);
  });

  it.each([
    { calls: [{ name: "work_dispatch", safe: true as const }, { name: "work_cancel" }] },
    { calls: [{ name: "work_dispatch", safe: true as const }, { name: "work_dispatch", finished: false }] },
    { calls: [{ name: "work_dispatch", id: "duplicate" }, { name: "work_dispatch", id: "duplicate", safe: true as const }] },
    { calls: [{ name: "work_dispatch", safe: true as const, started: false }] },
  ])("retains protection for mixed or unmatched calls: %j", async ({ calls }) => {
    const { coordinator, rollbacks, failTurn } = makeCoordinator({ failureCode: "unused", calls });
    await expect(coordinator.handle("input")).rejects.toMatchObject({ code: "tool_execution_error" });
    expect(rollbacks).toEqual([]);
    expect(failTurn).not.toHaveBeenCalledWith("input", expect.any(String), expect.objectContaining({ replaySafe: true }));
  });
});
