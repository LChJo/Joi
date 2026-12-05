/* Deterministic providers implement asynchronous runtime ports. */
/* eslint-disable @typescript-eslint/require-await */
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, getCurrentTools, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import type { JoiReasoningSessionSnapshot, PrimaryReasoningEvent } from "../../src/main/application/ports/primary-reasoning-runtime.js";
import { createWorkbench } from "../../src/main/domain/workbench/workbench.js";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime.js";
import { TestClock, TestIds } from "../support/runtime-fixture.js";

const workbench = createWorkbench({ workbenchId: "wb", createdAt: "2026-12-01T00:00:00.000Z", memoryNamespaceId: "memory",
  name: "Synthetic", personaRevisionId: "persona", personaSummary: "Synthetic", project: { label: "Synthetic" },
  scopeSummary: "Synthetic", taskContext: { activeWorkIds: [], summary: "" } });

function setup(final: string, repair?: string, explicitOutput?: string, terminate = false) {
  const provider = fauxProvider({ provider: "final-delivery" });
  const repairTools: string[] = [];
  const repairResponse: FauxResponseFactory = context => {
    repairTools.push(...getCurrentTools(context.messages).map(tool => tool.name));
    return fauxAssistantMessage(repair === undefined || repair === "" ? [] : [fauxText(repair)]);
  };
  provider.setResponses([
    fauxAssistantMessage([fauxText("I will inspect the current evidence."), fauxToolCall("work_read_evidence", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("turn_complete", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage(final === "" ? [] : [fauxText(final)]),
    ...(repair === undefined ? [] : [repairResponse]),
  ]);
  const models = createModels(); models.setProvider(provider.provider);
  const snapshots = new Map<string, JoiReasoningSessionSnapshot>();
  const read = vi.fn(async () => ({ content: [{ type: "text" as const, text: "Synthetic verified evidence." }], details: {} }));
  const commit = vi.fn(async () => ({ content: [{ type: "text" as const, text: JSON.stringify({ outcome: "RESULT_SYNTHESIZED", status: "VALIDATED",
    ...(explicitOutput === undefined ? {} : { finalOutput: explicitOutput }) }) }], details: {}, ...(terminate ? { terminate: true } : {}) }));
  const runtime = new PiReasoningRuntime({ model: provider.getModel(), models, thinkingLevel: "off",
    sessionStore: { load: async id => snapshots.get(id) ?? null, save: async snapshot => { snapshots.set(snapshot.sessionId, structuredClone(snapshot)); } },
    tools: [{ name: "work_read_evidence", label: "Read", description: "Read synthetic evidence", parameters: Type.Object({}), execute: read },
      { name: "turn_complete", label: "Complete", description: "Validate synthetic synthesis", parameters: Type.Object({}), execute: commit }],
  });
  const start = vi.spyOn(runtime, "startTurn");
  const complete = vi.fn(async () => undefined);
  const coordinator = new JoiCoordinator({ clock: new TestClock(), ids: new TestIds(), runtime,
    router: { decide: async () => ({}) }, workbenches: { getWorkbench: async () => workbench, listSummaries: async () => [] },
    sources: { selectInitial: async turnId => ({ turnId, sourceId: "synthetic", sourceRevisionId: "synthetic", modelId: "synthetic", modelRevisionId: "synthetic" }) },
    store: { loadInput: async () => ({ inputId: "joi_result_input:goal:g:r1:q1", goalInputId: "g", resultRevision: 1,
      workbenchId: "wb", body: "Deliver the verified result", status: "PENDING" }),
      completeInput: complete, createTurn: async () => undefined, requireClarification: async () => undefined },
  });
  return { runtime, coordinator, complete, start, read, commit, repairTools };
}

describe("CLOSE-01/02 Pi final delivery", () => {
  it("delivers an explicit successful completion when its tool terminates the SDK loop", async () => {
    const test = setup("", undefined, "The verified result is ready.", true);
    await test.coordinator.handle("joi_result_input:goal:g:r1:q1");
    expect(test.complete).toHaveBeenCalledWith("joi_result_input:goal:g:r1:q1", expect.any(String), expect.objectContaining({
      completionSummary: "The verified result is ready.", outcome: "RESULT_SYNTHESIZED",
    }));
    expect(test.start).toHaveBeenCalledOnce();
  });
  it("accepts a validated explicit tool delivery when the provider has no final prose message", async () => {
    const test = setup("", undefined, "The complete verified finding is delivered by the completion protocol.");
    await test.coordinator.handle("joi_result_input:goal:g:r1:q1");
    expect(test.start).toHaveBeenCalledOnce();
    expect(test.complete).toHaveBeenCalledWith("joi_result_input:goal:g:r1:q1", expect.any(String), expect.objectContaining({
      outcome: "RESULT_SYNTHESIZED", completionSummary: "The complete verified finding is delivered by the completion protocol.",
    }));
  });
  it("repairs an empty terminal message without saving the progress preamble or replaying tools", async () => {
    const test = setup("", "The current evidence satisfies the request. No further action is required.");
    await test.coordinator.handle("joi_result_input:goal:g:r1:q1");
    expect(test.start).toHaveBeenCalledTimes(2);
    expect(test.start.mock.calls[1]?.[0].repair).toBe("empty-completion");
    expect(test.read).toHaveBeenCalledOnce();
    expect(test.commit).toHaveBeenCalledOnce();
    expect(test.repairTools).toContain("work_read_evidence");
    expect(test.repairTools).not.toContain("turn_complete");
    expect(test.complete).toHaveBeenCalledWith("joi_result_input:goal:g:r1:q1", expect.any(String), expect.objectContaining({
      outcome: "RESULT_SYNTHESIZED", completionSummary: "The current evidence satisfies the request. No further action is required.",
    }));
  });

  it("saves only the terminal answer when earlier assistant messages contain progress text", async () => {
    const test = setup("The requested artifact and checks are complete.");
    await test.coordinator.handle("joi_result_input:goal:g:r1:q1");
    expect(test.start).toHaveBeenCalledOnce();
    expect(test.complete).toHaveBeenCalledWith("joi_result_input:goal:g:r1:q1", expect.any(String), expect.objectContaining({
      outcome: "RESULT_SYNTHESIZED", completionSummary: "The requested artifact and checks are complete.",
    }));
  });

  it("bounds empty-output repair and retains a protocol failure instead of a false completion", async () => {
    const test = setup("", "");
    await expect(test.coordinator.handle("joi_result_input:goal:g:r1:q1")).rejects.toMatchObject({ code: "joi_turn_completion_empty" });
    expect(test.start).toHaveBeenCalledTimes(2);
    expect(test.complete).not.toHaveBeenCalled();
    expect(test.commit).toHaveBeenCalledOnce();
  });

  it("replays the same explicit final delivery from the persisted execution", async () => {
    const test = setup("Verified complete.");
    const input = { inputId: "joi_result_input:goal:g:r1:q1", goalInputId: "g", workbenchId: "wb", prompt: "Synthetic",
      executionScope: "turn" as const, sessionId: "snapshot", turnId: "turn", sourceId: "synthetic", sourceRevisionId: "synthetic",
      modelId: "synthetic", modelRevisionId: "synthetic", systemPrompt: "Synthetic" };
    const live: PrimaryReasoningEvent[] = [], replay: PrimaryReasoningEvent[] = [];
    await test.runtime.startTurn({ ...input, onEvent: event => live.push(event) });
    await test.runtime.startTurn({ ...input, onEvent: event => replay.push(event) });
    const finalEvents = (events: PrimaryReasoningEvent[]) => events.filter(event => (event.type as string) === "final_output");
    expect(finalEvents(live)).toEqual([expect.objectContaining({ type: "final_output", text: "Verified complete.", turnId: "turn" })]);
    expect(finalEvents(replay)).toEqual(finalEvents(live));
    expect(test.read).toHaveBeenCalledOnce();
    expect(test.commit).toHaveBeenCalledOnce();
  });
});
