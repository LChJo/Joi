import { SettingsManager } from "@earendil-works/pi-coding-agent";
/* Faux Pi provider callbacks resolve deterministically in contract tests. */
/* eslint-disable @typescript-eslint/require-await */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { PartnerRunProgress } from "../../src/main/application/ports/partner-execution.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { getCurrentSystemPrompt, getCurrentTools, createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { vi } from "vitest";

import type { ToolTraceDraft } from "../../src/main/application/partners/tool-trace-presentation.js";
import { PiCodingPartnerRunner } from "../../src/main/infrastructure/pi/pi-coding-partner-runner.js";
import { boundPartnerModelContext, partnerContextMaxChars, PiPartnerEngineRuntime } from "../../src/main/infrastructure/pi/pi-partner-engine-runtime.js";
import {
  boundBackgroundSections,
  modelRequestBudget,
  observedContextWindow,
  observedMaxOutputTokens,
  parseContextWindowFromError,
  parseMaxOutputTokensFromError,
  rememberObservedContextWindow,
  rememberObservedMaxOutputTokens,
} from "../../src/main/infrastructure/pi/pi-model-budget.js";
import type { ModelSourceTurnPin } from "../../src/main/domain/model-sources/model-source.js";
import { createPartnerRevision } from "../../src/main/domain/partners/partner.js";
import { BuiltinPiCodingToolFactory } from "../../src/main/infrastructure/pi/pi-coding-tool-factory.js";

const contexts = { loadForExecution: async () => ({ promptSection: "Workbench context", sanitized: {}, workspacePath: "workspace_ref_1" }) };
const wait = async (milliseconds: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, milliseconds));

// Work runs enable CC Safety Net by default; isolate its policy from the host configuration.
let safetyHome: string;
beforeEach(() => {
  safetyHome = mkdtempSync(join(tmpdir(), "joi-pi-runtime-safety-"));
  vi.stubEnv("CC_SAFETY_NET_HOME", safetyHome);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(safetyHome, { recursive: true, force: true });
});

/**
 * The prompt a request actually carries. pi 0.83 and later fold `systemPrompt` into a leading system
 * message and hand providers a transcript that has no such field, so reading it directly no longer
 * describes what the model was sent.
 */
function requestSystemPrompt(context: { messages?: readonly unknown[] }): string {
  return getCurrentSystemPrompt((context.messages ?? []) as Parameters<typeof getCurrentSystemPrompt>[0]);
}

describe("local Pi coding partner runtime", () => {
  it("delivers leader steering to the next provider request with the admitted partner tool set", async () => {
    const faux = fauxProvider({ provider: "leader-steer-contract" });
    const models = createModels(); models.setProvider(faux.provider);
    const executed = vi.fn(async () => ({ content: [{ type: "text" as const, text: "unexpected" }], details: {} }));
    const diagnostics = { emit: vi.fn() };
    let changed = false;
    const prompts: string[] = [];
    const runtime = new PiPartnerEngineRuntime({ contexts,readLeaderDirection: (actionId,workId) => changed && actionId==="a" && workId==="w" ? {revision:2,instructions:"Inspect the installer now"} : undefined,prompts: { read: async () => null },diagnostics,
      resolver: { resolve: async () => ({ model: faux.getModel(),models,thinkingLevel: "off" as const }) },
      sources: { selectInitial: async turnId => ({ turnId,modelId: "faux",modelRevisionId: "mr",sourceId: "s",sourceRevisionId: "sr" }) },
      tools: { names: ["bash"],create: () => [{ name: "bash",label: "bash",description: "bash",parameters: Type.Object({}),execute: executed }] } });
    faux.setResponses([context => { prompts.push(requestSystemPrompt(context)); changed=true; return fauxAssistantMessage([fauxToolCall("bash",{})], { stopReason: "toolUse" }); },
      context => { prompts.push(requestSystemPrompt(context)); return fauxAssistantMessage([fauxText("The installer was inspected")]); }]);
    const revision = createPartnerRevision({ capabilities: [],createdAt: "2026-10-13T00:00:00Z",displayName: "Verifier",kind: "local-pi",partnerId: "p",partnerRevisionId: "r",registryRevision: 1,skills: [],tools: [] });
    const result = await runtime.runResidentTurn({ instanceId: "denied",knowledgeSection: "",skillSection: "",skillEnvironmentKeys: [],revision,restoredMessages: null,
      request: { actionId: "a",workbenchId: "wb",workId: "w",contextSnapshotId: "snapshot",taskProjection: "verify",workspaceExecution: { accessCeiling: "READ",generation: 1,phase: "READ_RUNNING" } } });
    expect(prompts[0]).not.toContain("Inspect the installer now");
    expect(prompts[1]).toContain("Inspect the installer now");
    expect(result.status).toBe("COMPLETED");
    expect(executed).not.toHaveBeenCalled();
    expect((result.messages ?? []).some(message => (message as { role?: string; isError?: boolean }).role === "toolResult" && (message as { isError?: boolean }).isError === true)).toBe(true);
    runtime.evictFromMemory("denied");
  });
  it("PI-SESSION-04 excludes write tools at creation and preserves SDK handling of unknown calls", async () => {
    const faux = fauxProvider({ provider: "read-ceiling-denial" });
    const models = createModels(); models.setProvider(faux.provider);
    const executed = vi.fn(async () => ({ content: [{ type: "text" as const, text: "unexpected" }], details: {} }));
    const diagnostics = { emit: vi.fn() };
    const runtime = new PiPartnerEngineRuntime({ contexts,prompts: { read: async () => null },diagnostics,
      resolver: { resolve: async () => ({ model: faux.getModel(),models,thinkingLevel: "off" as const }) },
      sources: { selectInitial: async turnId => ({ turnId,modelId: "faux",modelRevisionId: "mr",sourceId: "s",sourceRevisionId: "sr" }) },
      tools: { names: ["bash"],create: () => [{ name: "bash",label: "bash",description: "bash",parameters: Type.Object({}),execute: executed }] } });
    faux.setResponses([fauxAssistantMessage([fauxToolCall("bash",{})], { stopReason: "toolUse" }),fauxAssistantMessage([fauxText("Shell is unavailable for this Work")])]);
    const revision = createPartnerRevision({ capabilities: [],createdAt: "2026-10-13T00:00:00Z",displayName: "Verifier",kind: "local-pi",partnerId: "p",partnerRevisionId: "r",registryRevision: 1,skills: [],tools: [] });
    const result = await runtime.runResidentTurn({ instanceId: "denied",knowledgeSection: "",skillSection: "",skillEnvironmentKeys: [],revision,restoredMessages: null,
      request: { actionId: "a",workbenchId: "wb",workId: "w",contextSnapshotId: "snapshot",taskProjection: "verify",workspaceExecution: { accessCeiling: "READ",generation: 1,phase: "READ_RUNNING" } } });
    expect(result.status).toBe("COMPLETED");
    expect(executed).not.toHaveBeenCalled();
    expect((result.messages ?? []).some(message => (message as { role?: string; isError?: boolean }).role === "toolResult" && (message as { isError?: boolean }).isError === true)).toBe(true);
    runtime.evictFromMemory("denied");
  });
  it("PI-SESSION-08 creates the next Work with its admitted complete tool set", async () => {
    const faux = fauxProvider({ provider: "work-ceiling" });
    const models = createModels(); models.setProvider(faux.provider);
    const executed = vi.fn(async () => ({ content: [{ type: "text" as const, text: "read" }], details: {} }));
    const runtime = new PiPartnerEngineRuntime({ contexts, prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async turnId => ({ turnId, modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr" }) },
      tools: { names: ["read", "write", "edit", "bash"], create: (_cwd, names) => names.map(name => ({ name, label: name, description: name, parameters: Type.Object({}), execute: executed })) } });
    const revision = createPartnerRevision({ capabilities: [], createdAt: "2026-10-13T00:00:00Z", displayName: "Reviewer", kind: "local-pi", partnerId: "partner", partnerRevisionId: "revision", registryRevision: 1, skills: [], tools: [] });
    const input = { instanceId: "ceiling", knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [], revision, restoredMessages: null,
      request: { actionId: "action", workbenchId: "wb", workId: "work", contextSnapshotId: "snapshot", taskProjection: "review" } };
    faux.setResponses([context => {
      expect(getCurrentTools(context.messages).map(tool => tool.name)).toEqual(["read", "ask_user", "work_handoff", "context_read_history"]);
      expect(requestSystemPrompt(context)).toContain("Work access ceiling: READ");
      expect(requestSystemPrompt(context)).toContain("batch related discovery, reads and edits");
      expect(requestSystemPrompt(context)).toContain("programmatic acceptance evidence for deterministic checks");
      return fauxAssistantMessage([fauxText("review complete")]);
    }]);
    await runtime.runResidentTurn({ ...input, request: { ...input.request, workspaceExecution: { accessCeiling: "READ", generation: 1, phase: "READ_RUNNING" } } });
    faux.setResponses([context => {
      expect(getCurrentTools(context.messages).map(tool => tool.name)).toContain("write");
      expect(requestSystemPrompt(context)).toContain("Work access ceiling: WRITE");
      return fauxAssistantMessage([fauxToolCall("write", {})], { stopReason: "toolUse" });
    }, fauxAssistantMessage([fauxText("Write completed")])]);
    const paused = await runtime.runResidentTurn({ ...input, request: { ...input.request, actionId: "write-action", workId: "write-work", workspaceExecution: { accessCeiling: "WRITE", generation: 1, phase: "WRITE_RUNNING" } } });
    expect(paused.status).toBe("COMPLETED");
    expect(executed).toHaveBeenCalledOnce();
    runtime.evictFromMemory(input.instanceId);
  });
  it.each([
    ["ephemeral", false], ["resident", false], ["legacy", false],
    ["ephemeral", true], ["resident", true], ["legacy", true],
  ] as const)("permits external input reads in %s runs with write tools %s", async (mode, writable) => {
    const root = mkdtempSync(join(tmpdir(), "joi-external-input-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const external = join(root, "input.txt");
    writeFileSync(external, "EXTERNAL_INPUT_EVIDENCE");
    const prompts: string[] = [];
    let observedInput = "";
    const faux = fauxProvider({ provider: `external-read-${mode}-${String(writable)}` });
    faux.setResponses([
      context => {
        prompts.push(requestSystemPrompt(context));
        return fauxAssistantMessage([fauxToolCall("read", { path: external })], { stopReason: "toolUse" });
      },
      context => {
        observedInput = JSON.stringify(context.messages);
        return fauxAssistantMessage([fauxText("Analysis complete")]);
      },
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const dependencies = {
      contexts: { loadForExecution: async () => ({ promptSection: "Workbench context", sanitized: {}, workspacePath: workspace }) },
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId: string) => ({ turnId, modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr" }) },
      tools: new BuiltinPiCodingToolFactory(),
    };
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-10-13T00:00:00Z", displayName: "Analyst", kind: "local-pi",
      partnerId: "partner", partnerRevisionId: "revision", registryRevision: 1, skills: [],
      tools: writable ? ["read", "write"] : ["read"], toolPolicyMode: "CUSTOM",
    });
    const request = { actionId: "action", workbenchId: "wb", workId: "work", contextSnapshotId: "snapshot", taskProjection: "Analyze the external input; return the findings." };
    const execution = { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [], workspacePath: workspace };
    const runtime = new PiPartnerEngineRuntime(dependencies);
    try {
      const result = mode === "legacy"
        ? await new PiCodingPartnerRunner(dependencies).run(request, revision)
        : mode === "resident"
          ? await runtime.runResidentTurn({ ...execution, instanceId: "instance", request, revision, restoredMessages: null })
          : await runtime.runEphemeral(request, revision, execution);
      expect(result).toMatchObject({ status: "COMPLETED", output: { body: "Analysis complete" } });
      expect(observedInput).toContain("EXTERNAL_INPUT_EVIDENCE");
      expect(prompts[0]).toContain("Use read to examine files instead of cat or sed.");
      expect(prompts[0]).toContain("inside or outside the workspace");
      expect(prompts[0]).toContain("reading requires no permission");
      if (writable) expect(prompts[0]).toContain("File writes are not confined to the workspace");
      else expect(prompts[0]).not.toContain("File writes are not confined");
      if (!writable && mode !== "legacy") expect(prompts[0]).toContain("File and shell writes are not available");
    } finally {
      runtime.evictFromMemory("instance");
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("bounds accumulated partner context while retaining the latest user request and a valid tail", () => {
    const messages = [
      { content: "original", role: "user", timestamp: 1 },
      ...Array.from({ length: 40 }, (_, index) => ({
        content: [{ type: "text", text: `${String(index)}-${"x".repeat(5_000)}` }],
        role: "assistant",
        timestamp: index + 2,
      })),
    ] as never[];
    const bounded = boundPartnerModelContext(messages);
    expect(bounded.length).toBeLessThan(messages.length);
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(120_000);
    expect(bounded[0]).toMatchObject({ content: "original", role: "user" });
  });

  it("bounds the partner context budget to the pinned model window", () => {
    expect(partnerContextMaxChars({ contextWindow: 32_000 })).toBe(16_000);
    // A window wider than the old fixed 120k cap has to actually yield a wider budget, or every
    // route above ~136k is fed the same context and a model advertising a million tokens is
    // indistinguishable from a 128k one.
    expect(partnerContextMaxChars({ contextWindow: 200_000 })).toBe(184_000);
    expect(partnerContextMaxChars({ contextWindow: 1_000_000 })).toBe(984_000);
    expect(partnerContextMaxChars({ contextWindow: 4_000 })).toBe(8_000);
    // A route whose window is unknown keeps the historical conservative budget.
    expect(partnerContextMaxChars({})).toBe(120_000);
    const messages = [
      { content: "original", role: "user", timestamp: 1 },
      ...Array.from({ length: 10 }, (_, index) => ({
        content: [{ type: "text", text: `${String(index)}-${"x".repeat(4_000)}` }],
        role: "assistant",
        timestamp: index + 2,
      })),
    ] as never[];
    const bounded = boundPartnerModelContext(messages, partnerContextMaxChars({ contextWindow: 32_000 }));
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(16_000);
    expect(bounded[0]).toMatchObject({ content: "original", role: "user" });
    expect(boundPartnerModelContext(messages)).toHaveLength(messages.length);
  });

  it("learns a route's real limits from the provider that rejected the request", () => {
    // Providers state the truth when they refuse; a wrong guess here would resize every later
    // request on the route, so only unambiguous wording is read.
    expect(parseContextWindowFromError("prompt is too long: 210000 tokens > 128000 maximum")).toBe(128_000);
    expect(parseContextWindowFromError("maximum context length is 65536 tokens")).toBe(65_536);
    expect(parseContextWindowFromError("connection reset by peer")).toBeUndefined();
    expect(parseContextWindowFromError("request failed with status 400")).toBeUndefined();

    // The completion cap is a separate limit that the window clamp never enforces, and only an
    // explicit comparator is trusted: a bare number is as likely to be what joi asked for as what
    // the route allows.
    expect(parseMaxOutputTokensFromError("max_tokens: 65536 > 16384, which is the maximum allowed")).toBe(16_384);
    expect(parseMaxOutputTokensFromError("max_tokens must be less than or equal to 8192")).toBe(8_192);
    expect(parseMaxOutputTokensFromError("max_tokens: 65536 was rejected")).toBeUndefined();
    expect(parseMaxOutputTokensFromError("invalid request")).toBeUndefined();

    rememberObservedContextWindow("source_a", "model_a", 65_536);
    rememberObservedMaxOutputTokens("source_a", "model_a", 8_192);
    expect(observedContextWindow("source_a", "model_a")).toBe(65_536);
    expect(observedMaxOutputTokens("source_a", "model_a")).toBe(8_192);
    // Switching either half of the route invalidates what was learned about the old one.
    expect(observedContextWindow("source_a", "model_b")).toBeUndefined();
    expect(observedMaxOutputTokens("source_a", "model_b")).toBeUndefined();
    expect(observedContextWindow("source_b", "model_a")).toBeUndefined();
  });

  it("splits one window between the background and the message list", () => {
    const total = partnerContextMaxChars({ contextWindow: 128_000 });
    const budget = modelRequestBudget({ contextWindow: 128_000 });
    // Neither payload may claim the whole window: the provider receives their sum.
    expect(budget.systemMaxChars + budget.messagesMaxChars).toBeLessThanOrEqual(total);
    expect(budget.messagesMaxChars).toBeGreaterThan(budget.systemMaxChars);
    expect(modelRequestBudget({})).toEqual({ messagesMaxChars: 80_000, systemMaxChars: 40_000 });
    expect(boundBackgroundSections(["", "a".repeat(50)], 40)).toBe(`${"a".repeat(40)}\n[truncated: Workbench background exceeded 40 characters]`);
    expect(boundBackgroundSections(["short"], 40)).toBe("short");
  });

  it("divides the background budget between its sections instead of spending it front to back", () => {
    // Workbench evidence is the section that grows without bound; Skills and knowledge are the ones
    // that say how the Work is done. Spending the budget front to back let the first section take it
    // all and hand the model an empty Skills section, which is a run that rediscovers it by trying.
    const bounded = boundBackgroundSections(["w".repeat(1_000), "s".repeat(10), "k".repeat(1_000)], 60);
    const sections = bounded.split("\n\n");
    // Two separators leave a 56-character pool: 23 each to the two oversized sections, while the
    // small one keeps all 10 rather than paying for the sections that overflow.
    expect(sections[1]).toBe("s".repeat(10));
    expect(sections[0]).toBe(`${"w".repeat(23)}\n[truncated: Workbench background section 1 of 3 exceeded its 23-character share]`);
    expect(sections[2]).toBe(`${"k".repeat(23)}\n[truncated: Workbench background section 3 of 3 exceeded its 23-character share]`);
  });

  it("sizes a partner's background against its route's window rather than a fixed ceiling", async () => {
    // A wide route hands the system prompt a third of a much larger window. A fixed ceiling made
    // that share smaller than a narrow route's would have been, so Workbench evidence crowded out
    // the Skills and knowledge sections and the run never received the instructions it needed.
    const faux = fauxProvider({ provider: "wide-window-background", models: [{ id: "fake", contextWindow: 999_424, maxTokens: 4_096 }] });
    const requests: string[] = [];
    faux.setResponses([(context) => { requests.push(JSON.stringify(context.messages)); return fauxAssistantMessage([fauxText("done")]); }]);
    const models = createModels(); models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({ contexts, prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" }) },
      sources: { selectInitial: async turnId => ({ turnId, modelId: "fake", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr" }) },
      tools: { names: ["read"], create: () => [{ name: "read", label: "Read", description: "x".repeat(100), parameters: Type.Object({}), execute: async () => ({ content: [], details: {} }) }] },
    });
    const revision = createPartnerRevision({ capabilities: [], createdAt: "2026-10-11T00:00:00Z", displayName: "fixture", kind: "local-pi", partnerId: "partner", partnerRevisionId: "revision", registryRevision: 1, skills: [], tools: ["read"], toolPolicyMode: "CUSTOM" });
    const skillSection = "SKILL_BODY ".repeat(6_000);
    await runtime.runEphemeral({ actionId: "action", workbenchId: "wb", workId: "work", contextSnapshotId: "snapshot", taskProjection: "Perform the assigned task", requiredContext: "ONLY_CURRENT_DAY" }, revision, { knowledgeSection: "", skillSection, skillEnvironmentKeys: [] });
    // 66,000 characters of Skills fit the third of a million-character window this route owns, and a
    // ceiling fixed below that would have trimmed them away.
    expect((requests[0] ?? "").includes(skillSection)).toBe(true);
  });

  it("runs one isolated Pi session with the pinned workspace, prompt and tool allowlist", async () => {
    const faux = fauxProvider({ provider: "local-partner" });
    faux.setResponses([fauxAssistantMessage([fauxText("work completed")])]);
    const models = createModels();
    models.setProvider(faux.provider);
    const toolRequests: { cwd: string; environmentKeys?: readonly string[]; names: string[] }[] = [];
    const sourceRequests: { sourceId: string; turnId: string }[] = [];
    const runner = new PiCodingPartnerRunner({
      contexts,
      prompts: { read: async (promptRef) => promptRef === "prompt_ref_1" ? "LOCAL_PARTNER_SYSTEM_SENTINEL" : null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      skills: { resolveForPi: () => ({ environmentKeys: ["TAVILY_API_KEY"], promptSection: "skill metadata", skillCount: 1 }) },
      sources: {
        selectById: async (sourceId, turnId) => {
          sourceRequests.push({ sourceId, turnId });
          return { modelId: "faux", modelRevisionId: "mr", sourceId, sourceRevisionId: "sr", turnId };
        },
        selectInitial: async () => { throw new Error("global source must not be selected for a pinned partner"); },
      },
      tools: {
        create: (cwd, names, options) => {
          toolRequests.push({ cwd, names, ...(options?.environmentKeys === undefined ? {} : { environmentKeys: options.environmentKeys }) });
          return [];
        },
        names: ["read", "edit", "bash", "write", "grep", "find", "ls"],
      },
    });
    const revision = createPartnerRevision({
      capabilities: ["code"],
      createdAt: "2026-07-28T12:00:00.000Z",
      displayName: "Local coder",
      kind: "local-pi",
      modelIdOverride: "faux",
      modelSourceId: "source_partner",
      partnerId: "partner_local",
      partnerRevisionId: "partner_revision_local",
      promptRef: "prompt_ref_1",
      registryRevision: 1,
      skills: ["typescript"],
      toolPolicyMode: "CUSTOM",
      tools: ["read", "edit"],
    });

    await expect(runner.run({
      actionId: "action_1",
      workbenchId: "workbench_1",
      contextSnapshotId: "context_1",
      taskProjection: "Implement the verified change.",
      workId: "work_1",
    }, revision)).resolves.toMatchObject({ externalRunId: "local_pi:action_1", output: { body: "work completed" }, status: "COMPLETED" });
    expect(toolRequests).toEqual([{ cwd: "workspace_ref_1", environmentKeys: ["TAVILY_API_KEY"], names: ["read", "edit"] }]);
    expect(sourceRequests).toEqual([{ sourceId: "source_partner", turnId: "local_pi:action_1" }]);
  });

  it("falls back to the source active model when a pinned model override goes stale", async () => {
    const faux = fauxProvider({ provider: "local-partner" });
    const models = createModels();
    models.setProvider(faux.provider);
    const events: { fields: unknown; name: string }[] = [];
    const runtime = new PiPartnerEngineRuntime({
      contexts,
      diagnostics: { emit: (name, fields) => { events.push({ name, fields }); } },
      prompts: { read: async () => "LOCAL_PARTNER_SYSTEM_SENTINEL" },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: {
        selectById: async (sourceId, turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId, sourceRevisionId: "sr", turnId }),
        selectInitial: async () => { throw new Error("global source must not be selected for a pinned partner"); },
      },
      tools: { create: () => [], names: [] },
    });
    const revision = createPartnerRevision({
      capabilities: ["code"],
      createdAt: "2026-07-28T12:00:00.000Z",
      displayName: "Local coder",
      kind: "local-pi",
      modelIdOverride: "stale-model",
      modelSourceId: "source_partner",
      partnerId: "partner_local",
      partnerRevisionId: "partner_revision_local",
      promptRef: "prompt_ref_1",
      registryRevision: 1,
      skills: [],
      toolPolicyMode: "ALL",
      tools: [],
    });

    await expect(runtime.preflight({ revision, turnId: "turn_stale_pin" }))
      .resolves.toMatchObject({ modelId: "faux", sourceId: "source_partner" });
    expect(events).toEqual([{
      name: "joi.partner.model_override_fallback",
      fields: { activeModelId: "faux", partnerId: "partner_local", pinnedModelId: "stale-model", sourceId: "source_partner" },
    }]);
  });

  it("fails closed when the prompt reference cannot be resolved", async () => {
    const runner = new PiCodingPartnerRunner({
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => { throw new Error("must not resolve"); } },
      sources: { selectInitial: async () => { throw new Error("must not select"); } },
      tools: { create: () => [], names: [] },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-07-28T12:00:00.000Z", displayName: "Local", kind: "local-pi",
      partnerId: "partner", partnerRevisionId: "revision", promptRef: "missing", registryRevision: 1,
      skills: [], tools: [],
    });
    await expect(runner.run({ actionId: "action", workbenchId: "workbench", contextSnapshotId: "context", taskProjection: "task", workId: "work" }, revision))
      .rejects.toHaveProperty("code", "partner_prompt_not_found");
  });
});

describe("Pi partner engine runtime", () => {
  it("SUP-02/04: an output budget stops the SDK run, preserves artifacts and cleans only its temporary output", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-output-execution-"));
    const faux = fauxProvider({ provider: "shell-resource-budget" });
    faux.setResponses([fauxAssistantMessage([fauxToolCall("bash", { command: 'node -e "require(\'fs\').writeFileSync(\'report.txt\',\'partial\');process.stdout.write(String.fromCharCode(120).repeat(131072))"' })], { stopReason: "toolUse" })]);
    const models = createModels(); models.setProvider(faux.provider);
    const sourceFailure = vi.fn();
    const files: string[] = [];
    const factory = new BuiltinPiCodingToolFactory(undefined, undefined, { perCallBytes: 65536, executionBytes: 131072 });
    const runtime = new PiPartnerEngineRuntime({
      contexts: { loadForExecution: async () => ({ promptSection: "Fixture", sanitized: {}, workspacePath: root }) },
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async turnId => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }), reportRunFailure: sourceFailure },
      tools: { names: factory.names, create: (cwd, names, options) => factory.create(cwd, names, { ...options, registerTemporaryFile: file => { files.push(file); options?.registerTemporaryFile?.(file); } }) },
    });
    const revision = createPartnerRevision({ capabilities: [], createdAt: "2026-11-26T00:00:00Z", displayName: "Fixture", kind: "local-pi",
      partnerId: "p", partnerRevisionId: "r", registryRevision: 1, skills: [], tools: ["bash"], toolPolicyMode: "CUSTOM" });
    try {
      const failure: unknown = await runtime.runEphemeral({ actionId: "a", workId: "w", workbenchId: "b", contextSnapshotId: "c", taskProjection: "Run the fixture tool" }, revision,
        { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [] }).catch((error: unknown) => error);
      expect(failure).toMatchObject({
        partnerRunFailure: { phase: "EXECUTION", reasonCode: "partner_tool_output_limit", retryable: false, sideEffectState: "OBSERVED" },
      });
      expect((failure as { partialArtifacts: { name: string }[] }).partialArtifacts.map(artifact => artifact.name)).toContain("report.txt");
      expect(sourceFailure).not.toHaveBeenCalled();
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) expect(existsSync(file)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  // The incident this reproduces: a partner run worked for hours, wrote files, and then found them
  // on disk while unable to remember writing them — so it concluded another process had been
  // editing its workspace and announced it was investigating. Nothing had touched the disk. The
  // run's own history had been dropped by a window that kept the newest 32 messages and said
  // nothing about the rest, leaving it anchored to its original task description alone.
  // The incident this reproduces, from the other side: a run that keeps calling tools while its
  // workspace never changes. Every deadline the runtime had was refreshed by those calls, so ten
  // hours passed unremarked and the run reported nothing. Thresholds are driven down because no
  // contract test can wait out a thirty-second probe interval.
  const stalledRunThresholds = {
    probeEveryToolCalls: 1,
    probeMinIntervalMillis: 0,
    probesBeforeCloseOut: 2,
    probesBeforeNudge: 1,
    toolCallCeiling: 1_000,
  };

  /**
   * A partner that can write and, when `mutating` is false, chooses not to. A read-only partner is
   * never watched at all, so an inert mutation is what separates "chose not to produce" from
   * "cannot produce" — and the distinction is the whole reason this check is safe to ship.
   */
  const stalledPartner = (input: { mutating: boolean; turns: number; workspacePath: string; onRequest: (requestMessages: string) => void }) => {
    const faux = fauxProvider({
      models: [{ contextWindow: 200_000, id: "stall", maxTokens: 4_096 }],
      provider: `local-partner-stall-${String(input.mutating)}-${String(input.turns)}`,
    });
    faux.setResponses(Array.from({ length: input.turns }, (_, index) => ((context: { messages?: readonly unknown[] }) => {
      // The nudge is a user message, not part of the prompt, so the whole request is recorded.
      input.onRequest(JSON.stringify(context.messages ?? []));
      return index === input.turns - 1
        ? fauxAssistantMessage([fauxText("交付完成")])
        : fauxAssistantMessage([fauxToolCall("bash", { command: "ls" })], { stopReason: "toolUse" });
    }) as never));
    const models = createModels();
    models.setProvider(faux.provider);
    // A new file each turn, so the evidence is a change nothing can round away: the fingerprint is
    // path, size and mtime, and a rewrite of identical bytes could satisfy all three.
    let deliveries = 0;
    return new PiPartnerEngineRuntime({
      contexts: { ...contexts, loadForExecution: async () => ({ promptSection: "Workbench context", sanitized: {}, workspacePath: input.workspacePath }) },
      diagnostics: { emit: () => undefined } as never,
      progress: { thresholds: stalledRunThresholds },
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: {
        create: () => [{
          description: "run a command",
          execute: async () => {
            if (input.mutating) {
              deliveries += 1;
              writeFileSync(join(input.workspacePath, `deliverable-${String(deliveries)}.md`), "work");
            }
            return { content: [{ text: "ok", type: "text" as const }], details: {} };
          },
          label: "bash",
          name: "bash",
          parameters: Type.Object({ command: Type.String() }),
        }],
        names: ["bash"],
      },
    });
  };
  const stalledRevision = createPartnerRevision({
    capabilities: [], createdAt: "2026-09-27T00:00:00.000Z", displayName: "Stall", kind: "local-pi",
    partnerId: "partner_stall", partnerRevisionId: "partner_revision_stall", registryRevision: 1, skills: [], tools: ["bash"],
  });

  it("never accuses a run that is still delivering", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "joi-delivering-"));
    const prompts: string[] = [];
    try {
      const runtime = stalledPartner({ mutating: true, onRequest: (prompt) => prompts.push(prompt), turns: 6, workspacePath: workspace });
      await expect(runtime.runEphemeral(
        { actionId: "action_delivering", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "交付一个文件", workId: "work_delivering" },
        stalledRevision,
        { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
      )).resolves.toMatchObject({ status: "COMPLETED" });
      expect(prompts.length).toBeGreaterThan(1);
      expect(prompts.every((prompt) => !prompt.includes("[joi progress notice]"))).toBe(true);
    } finally {
      rmSync(workspace, { force: true, recursive: true });
    }
  });

  it.each(["ephemeral", "resident"])("rejects %s Skill runs without a workspace before model initialization", async (mode) => {
    const resolve = vi.fn(async () => { throw new Error("must not initialize model"); });
    const runtime = new PiPartnerEngineRuntime({
      contexts: { loadForExecution: async () => ({ promptSection: "", sanitized: {} }) },
      prompts: { read: async () => null }, resolver: { resolve },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: { names: ["read", "bash"], create: () => [] },
    });
    const revision = createPartnerRevision({ capabilities: [], createdAt: "2026-09-09T00:00:00.000Z", displayName: "Skill partner", kind: "local-pi", partnerId: "partner", partnerRevisionId: "revision", registryRevision: 1, skills: ["agents/lark-project"], tools: ["read", "bash"] });
    const request = { actionId: "action", workbenchId: "workbench", contextSnapshotId: "snapshot", taskProjection: "Analyze tasks", workId: "work" };
    const context = { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "skill metadata" };
    const run = mode === "ephemeral" ? runtime.runEphemeral(request, revision, context)
      : runtime.runResidentTurn({ ...context, instanceId: "instance", request, revision, restoredMessages: null });
    await expect(run).rejects.toMatchObject({ partnerRunFailure: {
      phase: "CONFIGURATION", reasonCode: "partner_skill_workspace_required", retryable: false, sideEffectState: "NONE",
    } });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("publishes bounded visible text and tool lifecycle snapshots while a run is active", async () => {
    const faux = fauxProvider({ provider: "local-partner-live-conversation", tokenSize: { max: 1, min: 1 }, tokensPerSecond: 100 });
    faux.setResponses([
      fauxAssistantMessage([fauxThinking("PRIVATE_REASONING"), fauxToolCall("read", { path: "/PRIVATE/a/b/live-secret.txt", token: "PRIVATE_TOOL_ARGUMENT" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("正在整理可见结论。")]),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: {
        create: () => [{
          description: "read a bounded test value",
          execute: async () => ({ content: [{ text: "PRIVATE_TOOL_RESULT /PRIVATE/result.txt", type: "text" as const }], details: {} }),
          label: "read",
          name: "read",
          parameters: Type.Object({ path: Type.String(), token: Type.String() }),
        }],
        names: ["read"],
      },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-08-29T09:00:00.000Z", displayName: "Live partner", kind: "local-pi",
      partnerId: "partner_live", partnerRevisionId: "partner_revision_live", registryRevision: 1, skills: [], tools: ["read"],
    });
    const snapshots: unknown[] = [];
    const traces: ToolTraceDraft[] = [];
    let publishAttempts = 0;
    const context = {
      knowledgeSection: "",
      onEvent: async (event: unknown) => {
        publishAttempts += 1;
        snapshots.push(event);
        if (publishAttempts === 1) throw new Error("display projection temporarily unavailable");
      },
      onToolTrace: async (trace: ToolTraceDraft) => { traces.push(trace); },
      skillEnvironmentKeys: [],
      skillSection: "",
    };

    await expect(runtime.runEphemeral(
      { actionId: "action_live", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "分析公开资料", workId: "work_live" },
      revision,
      context,
    )).resolves.toMatchObject({ status: "COMPLETED" });

    const serialized = JSON.stringify(snapshots);
    const visibleText = snapshots.flatMap((event) => {
      const row = event as { parts?: { text?: string }[] };
      return row.parts?.map((part) => part.text ?? "") ?? [];
    }).join("");
    expect(snapshots.length).toBeGreaterThan(2);
    expect(serialized).toContain("分析公开资料");
    expect(visibleText).toContain("正在整理可见结论");
    expect(serialized).toContain('"toolName":"read"');
    expect(serialized).toContain('"state":"completed"');
    expect(serialized).not.toContain("PRIVATE_TOOL_ARGUMENT");
    expect(serialized).not.toContain("PRIVATE_TOOL_RESULT");
    expect(serialized).not.toContain("PRIVATE_REASONING");
    // The tool's target does reach the live summary — abbreviated to its last three segments —
    // while the argument payload beside it still must not.
    expect(serialized).toContain("/…/a/b/live-secret.txt");
    expect(serialized).not.toContain("/PRIVATE/a/b/live-secret.txt");

    // The same run's private channel keeps the body the event surface must not carry. The
    // `token` argument survives masking on purpose: the named-secret rule only matches
    // `token=value`, not JSON's `"token":"value"`, so these sentinels stay greppable here.
    expect(traces).toHaveLength(1);
    expect(traces[0]?.command).toContain("/PRIVATE/a/b/live-secret.txt");
    expect(traces[0]?.command).not.toContain("PRIVATE_TOOL_ARGUMENT");
    expect(traces[0]?.command).toContain('"token":"[redacted]"');
    expect(traces[0]?.result).toContain("PRIVATE_TOOL_RESULT");
    expect(traces[0]).toMatchObject({ isError: false, toolName: "read", truncated: false });
    // The opaque id is the one thing both surfaces share: it is a correlation key, not a payload.
    expect(traces[0]?.toolCallId).toEqual(expect.any(String));
    expect(serialized).toContain(traces[0]?.toolCallId ?? "unreachable");
  });

  it("ASK-07 rejects invalid recommendations before terminating the Work and accepts the corrected question", async () => {
    const faux = fauxProvider({ provider: "local-partner-question-correction" });
    const prompt = { question:"Choose a route",options:[{ id:"valid",label:"Route A" }] };
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("ask_user",{ question:"Sign off on a Git startup failure?",purpose:"EXECUTION_FAILURE" })],{ stopReason:"toolUse" }),
      fauxAssistantMessage([fauxToolCall("ask_user",{ ...prompt,defaultOptionIds:["missing"] })],{ stopReason:"toolUse" }),
      fauxAssistantMessage([fauxToolCall("ask_user",{ ...prompt,defaultOptionIds:["valid"] })],{ stopReason:"toolUse" }),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({
      contexts,prompts:{ read:async () => null },
      resolver:{ resolve:async () => ({ model:faux.getModel(),models,thinkingLevel:"off" as const }) },
      sources:{ selectInitial:async turnId => ({ modelId:"faux",modelRevisionId:"mr",sourceId:"source",sourceRevisionId:"sr",turnId }) },
      tools:{ create:() => [],names:[] },
    });
    const revision = createPartnerRevision({ capabilities:[],createdAt:"2026-07-28T12:00:00.000Z",displayName:"Fixture",kind:"local-pi",
      partnerId:"partner",partnerRevisionId:"revision",registryRevision:1,skills:[],tools:[] });
    const result = await runtime.runEphemeral({ actionId:"action",workbenchId:"workbench_1",contextSnapshotId:"context_1",taskProjection:"Choose",workId:"work" },
      revision,{ knowledgeSection:"",skillSection:"",skillEnvironmentKeys:[] });
    expect(result.status).toBe("WAITING_INPUT");
    expect(result.output.pendingQuestionSpec?.defaultOptionIds).toEqual(["valid"]);
    expect(faux.state.callCount).toBe(3);
  });

  it("PI-SESSION-07 lets the model request missing Skill input through the explicit business tool", async () => {
    const faux = fauxProvider({ provider: "local-partner-missing-skill-credential" });
    let firstSystemPrompt = "";
    faux.setResponses([
      (context) => {
        firstSystemPrompt = requestSystemPrompt(context);
        return fauxAssistantMessage([fauxToolCall("bash", { command: "run selected skill" })], { stopReason: "toolUse" });
      },
      fauxAssistantMessage([fauxToolCall("ask_user", { question: "Configure TAVILY_API_KEY using JOI_PARTNER_ENV_PASSTHROUGH and restart the partner." })], { stopReason: "toolUse" }),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const toolEnvironmentRequests: string[][] = [];
    const runtime = new PiPartnerEngineRuntime({
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: {
        create: (_cwd, _names, options) => {
          toolEnvironmentRequests.push([...(options?.environmentKeys ?? [])]);
          return [{
          description: "test bash",
          execute: async () => { throw new Error("Missing TAVILY_API_KEY. Set env var TAVILY_API_KEY. PRIVATE token=secret"); },
          label: "bash",
          name: "bash",
          parameters: Type.Object({ command: Type.String() }),
          }];
        },
        names: ["bash"],
      },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-07-28T12:00:00.000Z", displayName: "Search", kind: "local-pi",
      partnerId: "partner_search", partnerRevisionId: "partner_revision_search", registryRevision: 1,
      skills: ["agents/tavily-search"], tools: ["bash"],
    });

    const result = await runtime.runEphemeral(
      { actionId: "action_search", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "search", workId: "work_1" },
      revision,
      { knowledgeSection: "", skillEnvironmentKeys: ["TAVILY_API_KEY"], skillSection: "<available_skills><name>tavily-search</name></available_skills>" },
    );

    expect(result.status).toBe("WAITING_INPUT");
    expect(result.output.pendingQuestion).toContain("TAVILY_API_KEY");
    expect(result.output.pendingQuestion).toContain("JOI_PARTNER_ENV_PASSTHROUGH");
    expect(result.output.pendingQuestion).toContain("restart");
    expect(result.output.pendingQuestion).not.toContain("PRIVATE");
    expect(result.output.pendingQuestion).not.toContain("token=secret");
    expect(result.output.body).not.toContain("BLOCKED");
    expect(faux.state.callCount).toBe(2);
    expect(toolEnvironmentRequests).toEqual([["TAVILY_API_KEY"]]);
    expect(firstSystemPrompt).not.toContain("TAVILY_API_KEY");
  });

  it("lets the Pi Agent progressively read a selected Skill after receiving metadata only", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-skill-runtime-"));
    const workspace = join(root, "workspace");
    const skillRoot = join(root, "selected-skill");
    mkdirSync(workspace);
    mkdirSync(skillRoot);
    const skillFile = join(skillRoot, "SKILL.md");
    writeFileSync(skillFile, "SKILL_BODY_SENTINEL: answer with the verified workflow");
    const faux = fauxProvider({ provider: "local-partner-skill" });
    let firstSystemPrompt = "";
    faux.setResponses([
      (context) => {
        firstSystemPrompt = requestSystemPrompt(context);
        return fauxAssistantMessage([fauxToolCall("read", { path: skillFile })], { stopReason: "toolUse" });
      },
      fauxAssistantMessage([fauxText("verified workflow followed")]),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({
      contexts: { loadForExecution: async () => ({ promptSection: "Workbench context", sanitized: {}, workspacePath: workspace }) },
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: new BuiltinPiCodingToolFactory(),
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-07-28T12:00:00.000Z", displayName: "Skill user", kind: "local-pi",
      partnerId: "partner_skill", partnerRevisionId: "partner_revision_skill", registryRevision: 1,
      skills: ["agents/selected-skill"], tools: ["read"],
    });
    try {
      const result = await runtime.runEphemeral(
        { actionId: "action_skill", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "use the selected workflow", workId: "work_1" },
        revision,
        {
          knowledgeSection: "",
          skillEnvironmentKeys: [],
          skillSection: `<available_skills><skill><name>selected-skill</name><description>Verified workflow</description><location>${skillFile}</location></skill></available_skills>`,
        },
      );
      expect(result.output.body).toBe("verified workflow followed");
      expect(faux.state.callCount).toBe(2);
      expect(firstSystemPrompt).toContain("Verified workflow");
      expect(firstSystemPrompt).not.toContain("SKILL_BODY_SENTINEL");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("converts provider error messages into safe transient facts without returning their raw text", async () => {
    const faux = fauxProvider({ provider: "local-partner-error" });
    faux.setResponses([fauxAssistantMessage([], {
      errorMessage: "HTTP 503 PRIVATE upstream payload token=secret", stopReason: "error",
    })]);
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({ sessionSettings: () => SettingsManager.inMemory({ retry: { enabled: false } }),
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: { create: () => [], names: [] },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-07-28T12:00:00.000Z", displayName: "Local", kind: "local-pi",
      partnerId: "partner_local", partnerRevisionId: "partner_revision_local", registryRevision: 1, skills: [], tools: [],
    });

    const run = runtime.runEphemeral(
      { actionId: "action_error", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "task", workId: "work_1" },
      revision,
      { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
    );
    await expect(run).rejects.toMatchObject({
      partnerRunFailure: { phase: "MODEL", reasonCode: "http_503", retryable: true, sideEffectState: "NONE" },
    });
    await expect(run).rejects.not.toThrow("PRIVATE upstream payload");
  });

  it.each([
    { scope: "work", outcome: "recovered" },
    { scope: "work", outcome: "exhausted" },
    { scope: "work", outcome: "later-failure" },
    { scope: "work", outcome: "auth-failure" },
    { scope: "conversation", outcome: "recovered" },
  ] as const)("recovers transient model failures within $scope without replaying completed tools ($outcome)", async ({ scope, outcome }) => {
    const faux = fauxProvider({ provider: "local-partner-transient-continuation" });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: "node --version && npm --version && git rev-parse HEAD" })], { stopReason: "toolUse" }),
      (_context, options) => {
        if (scope === "work") expect(options?.maxRetries).toBe(0);
        return fauxAssistantMessage([fauxText("Partial response"), fauxToolCall("bash", { command: "never execute this incomplete call" })], {
          errorMessage: outcome === "auth-failure" ? "HTTP 401 Unauthorized (server error)" : "HTTP 502 Bad Gateway", stopReason: "error",
        });
      },
      (modelContext, options) => {
        if (scope === "work") expect(options?.maxRetries).toBe(0);
        expect(modelContext.messages.filter(message => message.role === "toolResult")).toHaveLength(1);
        expect(JSON.stringify(modelContext.messages)).not.toContain("never execute this incomplete call");
        if (outcome === "exhausted") return fauxAssistantMessage([], { errorMessage: "HTTP 502 Bad Gateway", stopReason: "error" });
        if (outcome === "later-failure") return fauxAssistantMessage([fauxToolCall("bash", { command: "git diff --stat" })], { stopReason: "toolUse" });
        return fauxAssistantMessage([fauxText("review completed after reconnect")]);
      },
      fauxAssistantMessage([], { errorMessage: "HTTP 502 Bad Gateway", stopReason: "error" }),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    let toolRuns = 0;
    const runtime = new PiPartnerEngineRuntime({
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: {
        create: () => [{
          description: "test bash",
          execute: async () => { toolRuns += 1; return { content: [{ text: "diff inspected", type: "text" as const }], details: {} }; },
          label: "bash",
          name: "bash",
          parameters: Type.Object({ command: Type.String() }),
        }],
        names: ["bash"],
      },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-07-28T12:00:00.000Z", displayName: "Reviewer", kind: "local-pi",
      partnerId: "partner_review", partnerRevisionId: "partner_revision_review", registryRevision: 1,
      skills: [], tools: ["bash"],
    });

    const run = runtime.runEphemeral(
      { actionId: "action_review", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "review", workId: "work_review", ...(scope === "conversation" ? { conversationId: "chat" } : {}) },
      revision,
      { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
    );
    if (outcome !== "recovered") await expect(run).rejects.toMatchObject({ partnerRunFailure: { phase: "MODEL", reasonCode: outcome === "auth-failure" ? "http_401" : "http_502", retryable: false, sideEffectState: "OBSERVED" } });
    else await expect(run).resolves.toMatchObject({ output: { body: "review completed after reconnect" }, status: "COMPLETED" });
    expect(toolRuns).toBe(outcome === "later-failure" ? 2 : 1);
    expect(faux.state.callCount).toBe(outcome === "auth-failure" ? 2 : outcome === "later-failure" ? 4 : 3);
  });

  it("classifies an exhausted generic connection failure as safely retryable before side effects", async () => {
    const faux = fauxProvider({ provider: "local-partner-connection-error" });
    faux.setResponses([
      fauxAssistantMessage([], { errorMessage: "Connection error.", stopReason: "error" }),
      fauxAssistantMessage([], { errorMessage: "Connection error.", stopReason: "error" }),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({ sessionSettings: () => SettingsManager.inMemory({ retry: { enabled: false } }),
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: { create: () => [], names: [] },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-07-28T12:00:00.000Z", displayName: "Local", kind: "local-pi",
      partnerId: "partner_local", partnerRevisionId: "partner_revision_local", registryRevision: 1, skills: [], tools: [],
    });

    await expect(runtime.runEphemeral(
      { actionId: "action_connection", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "task", workId: "work_1" },
      revision,
      { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
    )).rejects.toMatchObject({
      partnerRunFailure: { phase: "MODEL", reasonCode: "connection_error", retryable: true, sideEffectState: "NONE" },
    });
  });

  it("allows a model stream to run longer than the idle interval while deltas keep arriving", async () => {
    const faux = fauxProvider({ provider: "local-partner-model-progress", tokenSize: { max: 1, min: 1 }, tokensPerSecond: 100 });
    faux.setResponses([fauxAssistantMessage([fauxText("progress ".repeat(20))])]);
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      runIdleTimeoutMillis: 40,
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: { create: () => [], names: [] },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-08-24T11:30:00.000Z", displayName: "Streaming partner", kind: "local-pi",
      partnerId: "partner_streaming", partnerRevisionId: "partner_revision_streaming", registryRevision: 1, skills: [], tools: [],
    });

    const onProgress = vi.fn<(event?: PartnerRunProgress) => void>();
    await expect(runtime.runEphemeral(
      { actionId: "action_streaming", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "stream", workId: "work_streaming" },
      revision,
      { onProgress, knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
    )).resolves.toMatchObject({ status: "COMPLETED" });
    expect(onProgress.mock.calls.length).toBeGreaterThan(10);
    expect(onProgress.mock.calls.every((args) => args[0]?.kind === "PROGRESS")).toBe(true);
    const callsAfterCompletion = onProgress.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onProgress).toHaveBeenCalledTimes(callsAfterCompletion);
  });

  it("allows a tool to run longer than the idle interval while tool updates keep arriving", async () => {
    const onProgress = vi.fn<(event?: PartnerRunProgress) => void>();
    const faux = fauxProvider({ provider: "local-partner-tool-progress" });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: "long task" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("tool completed")]),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      runIdleTimeoutMillis: 35,
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: {
        create: () => [{
          description: "progressive test bash",
          execute: async (_toolCallId, _params, _signal, onUpdate) => {
            for (let index = 0; index < 5; index += 1) {
              await wait(20);
              onUpdate?.({ content: [{ text: `step ${String(index + 1)}`, type: "text" as const }], details: {} });
            }
            return { content: [{ text: "done", type: "text" as const }], details: {} };
          },
          label: "bash",
          name: "bash",
          parameters: Type.Object({ command: Type.String() }),
        }],
        names: ["bash"],
      },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-08-24T11:30:00.000Z", displayName: "Tool partner", kind: "local-pi",
      partnerId: "partner_tool_progress", partnerRevisionId: "partner_revision_tool_progress", registryRevision: 1, skills: [], tools: ["bash"],
    });

    await expect(runtime.runEphemeral(
      { actionId: "action_tool_progress", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "run tool", workId: "work_tool_progress" },
      revision,
      { onProgress, knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
    )).resolves.toMatchObject({ output: { body: "tool completed" }, status: "COMPLETED" });
    expect(onProgress.mock.calls.filter(([event]) => event?.kind === "OUTPUT")).toHaveLength(5);
    expect(onProgress.mock.calls.some(([event]) => event?.kind === "TOOL_START" && event.toolName === "bash")).toBe(true);
  });

  it("releases the run idle deadline and tool deadline after a successful run", async () => {
    vi.useFakeTimers({ toFake: ["clearTimeout", "setTimeout"] });
    try {
      const faux = fauxProvider({ provider: "local-partner-timeout-cleanup" });
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("bash", { command: "quick" })], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxText("finished")]),
      ]);
      const models = createModels();
      models.setProvider(faux.provider);
      const runtime = new PiPartnerEngineRuntime({
        contexts,
        prompts: { read: async () => null },
        resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
        runIdleTimeoutMillis: 1_000,
        sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
        toolTimeoutMillis: 1_000,
        tools: {
          create: () => [{
            description: "quick test bash",
            execute: async () => ({ content: [{ text: "done", type: "text" as const }], details: {} }),
            label: "bash",
            name: "bash",
            parameters: Type.Object({ command: Type.String() }),
          }],
          names: ["bash"],
        },
      });
      const revision = createPartnerRevision({
        capabilities: [], createdAt: "2026-08-24T11:30:00.000Z", displayName: "Cleanup partner", kind: "local-pi",
        partnerId: "partner_cleanup", partnerRevisionId: "partner_revision_cleanup", registryRevision: 1, skills: [], tools: ["bash"],
      });

      await expect(runtime.runEphemeral(
        { actionId: "action_cleanup", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "run quick tool", workId: "work_cleanup" },
        revision,
        { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
      )).resolves.toMatchObject({ status: "COMPLETED" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("classifies provider failures into distinct actionable codes", async () => {
    const cases: { errorMessage: string; reasonCode: string; retryable: boolean }[] = [
      { errorMessage: 'API error: {"type":"error","error":{"type":"api_error","code":"UPSTREAM_STREAM_INTERRUPTED","message":"Synthetic upstream stream interrupted"}}', reasonCode: "upstream_stream_interrupted", retryable: true },
      { errorMessage: 'API error: {"type":"error","error":{"type":"api_error","code":"UNKNOWN_PROVIDER_ERROR","message":"UPSTREAM_STREAM_INTERRUPTED"}}', reasonCode: "assistant_error", retryable: false },
      { errorMessage: "529 {\"type\":\"overloaded_error\",\"message\":\"upstream busy\"}", reasonCode: "server_error", retryable: true },
      // The route stated the window it allows, so a fresh attempt is sized to it rather than being
      // the same refused request.
      { errorMessage: "400 {\"error\":{\"message\":\"prompt is too long: 210000 tokens > 128000 maximum\"}}", reasonCode: "context_too_large", retryable: false },
      // Nothing was learned from this one, so a retry would be the identical request.
      { errorMessage: "400 prompt is too long", reasonCode: "context_too_large", retryable: false },
      { errorMessage: "HTTP 400: invalid model for this route", reasonCode: "invalid_model", retryable: false },
      { errorMessage: "status 400: unsupported parameter reasoning_effort", reasonCode: "unsupported_parameter", retryable: false },
      { errorMessage: "Request failed with status code 403: model access denied", reasonCode: "model_access_forbidden", retryable: true },
      { errorMessage: "The model refused to complete the request", reasonCode: "model_refused", retryable: false },
    ];
    for (const expected of cases) {
      const faux = fauxProvider({ provider: "local-partner-classify" });
      faux.setResponses([fauxAssistantMessage([], { errorMessage: expected.errorMessage, stopReason: "error" })]);
      const models = createModels();
      models.setProvider(faux.provider);
      const runtime = new PiPartnerEngineRuntime({ sessionSettings: () => SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
        contexts,
        prompts: { read: async () => null },
        resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
        sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
        tools: { create: () => [], names: [] },
      });
      const revision = createPartnerRevision({
        capabilities: [], createdAt: "2026-07-28T12:00:00.000Z", displayName: "Local", kind: "local-pi",
        partnerId: "partner_local", partnerRevisionId: "partner_revision_local", registryRevision: 1, skills: [], tools: [],
      });
      await expect(runtime.runEphemeral(
        { actionId: "action_classify", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "task", workId: "work_1" },
        revision,
        { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
      )).rejects.toMatchObject({
        partnerRunFailure: { phase: "MODEL", reasonCode: expected.reasonCode, retryable: expected.retryable },
      });
    }
  });

  it("rebuilds a resident Agent when the preflight source pin changes", async () => {
    const faux = fauxProvider({ provider: "local-partner-resident-source-change" });
    faux.setResponses([fauxAssistantMessage([fauxText("first answer")]), fauxAssistantMessage([fauxText("second answer")])]);
    const models = createModels();
    models.setProvider(faux.provider);
    const pinA: ModelSourceTurnPin = { modelId: "faux", modelRevisionId: "model-a", sourceId: "source-a", sourceRevisionId: "source-revision-a", turnId: "action_source_a" };
    const pinB: ModelSourceTurnPin = { modelId: "faux", modelRevisionId: "model-b", sourceId: "source-b", sourceRevisionId: "source-revision-b", turnId: "action_source_b" };
    const resolved = vi.fn(async (pin: ModelSourceTurnPin) => ({ model: faux.getModel(), models, pin, thinkingLevel: "off" as const }));
    const runtime = new PiPartnerEngineRuntime({
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: resolved },
      sources: { selectInitial: async () => pinA },
      tools: { create: () => [], names: [] },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-09-03T10:00:00.000Z", displayName: "Resident", kind: "local-pi",
      partnerId: "partner_resident_source", partnerRevisionId: "partner_revision_resident_source", registryRevision: 1, skills: [], tools: [],
    });
    const request = { actionId: "action_source_a", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "first", workId: "work_source" };

    const first = await runtime.runResidentTurn({ instanceId: "instance_source", knowledgeSection: "", request, restoredMessages: null, revision, skillEnvironmentKeys: [], skillSection: "", sourcePin: pinA });
    await runtime.runResidentTurn({ instanceId: "instance_source", knowledgeSection: "", request: { ...request, actionId: "action_source_b", taskProjection: "second" }, restoredMessages: first.messages ?? null, revision, skillEnvironmentKeys: [], skillSection: "", sourcePin: pinB });

    expect(resolved).toHaveBeenCalledTimes(2);
    expect(resolved.mock.calls[1]?.[0]).toMatchObject({ sourceId: "source-b", sourceRevisionId: "source-revision-b", modelRevisionId: "model-b" });
  });

  it("continues a resident conversation across turns, rebuilds after eviction and keeps ephemeral runs isolated", async () => {
    const faux = fauxProvider({ provider: "local-partner-instances" });
    faux.setResponses([
      fauxAssistantMessage([fauxText("first answer")]),
      fauxAssistantMessage([fauxText("second answer")]),
      fauxAssistantMessage([fauxText("ephemeral answer")]),
      fauxAssistantMessage([fauxText("rebuilt answer")]),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiPartnerEngineRuntime({
      contexts,
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: { create: () => [], names: [] },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-07-28T12:00:00.000Z", displayName: "Local", kind: "local-pi",
      partnerId: "partner_local", partnerRevisionId: "partner_revision_local", registryRevision: 1,
      skills: [], tools: [],
    });
    const request = { actionId: "action_1", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "first task", workId: "work_1" };

    const first = await runtime.runResidentTurn({ instanceId: "instance_1", knowledgeSection: "KB_SECTION", request, restoredMessages: null, revision, skillEnvironmentKeys: [], skillSection: "" });
    expect(first.status).toBe("COMPLETED");
    expect(first.externalSessionRef).toBe("partner_instance_messages:instance_1");

    let checkpoint: PartnerSessionState | undefined;
    const second = await runtime.runResidentTurn({
      instanceId: "instance_1", knowledgeSection: "KB_SECTION",
      request: { ...request, actionId: "action_2", taskProjection: "second task" },
      restoredMessages: first.messages ?? null,
      saveSession: (state) => { checkpoint = state; return Promise.resolve(); },
      revision,
      skillEnvironmentKeys: [],
      skillSection: "",
    });
    expect(second.messages?.length).toBeGreaterThan(first.messages?.length ?? 0);

    const ephemeral = await runtime.runEphemeral(
      { actionId: "action_3", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "one shot", workId: "work_3" },
      revision,
      { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
    );
    expect(ephemeral).toMatchObject({ externalRunId: "local_pi:action_3", output: { body: "ephemeral answer" }, status: "COMPLETED" });

    runtime.evictFromMemory("instance_1");
    if (checkpoint === undefined) throw new Error("Missing Work checkpoint");
    const rebuilt = await runtime.runResidentTurn({
      instanceId: "instance_1", knowledgeSection: "KB_SECTION",
      request: { ...request, actionId: "action_4", taskProjection: "after eviction" },
      restoredMessages: second.messages ?? null,
      sessionState: checkpoint,
      revision,
      skillEnvironmentKeys: [],
      skillSection: "",
    });
    expect(rebuilt.status).toBe("COMPLETED");
    expect(rebuilt.messages?.length).toBeGreaterThan(second.messages?.length ?? 0);

    expect(runtime.engineOf()).toBe("pi-core");
    await expect(runtime.health()).resolves.toEqual({ available: true });
  });

  it("leads a writing partner's workspace paragraph with the read permission, then states open writes under the safety net", async () => {
    const faux = fauxProvider({ provider: "local-partner-write-access" });
    let firstSystemPrompt = "";
    faux.setResponses([
      (context) => {
        firstSystemPrompt = requestSystemPrompt(context);
        return fauxAssistantMessage([fauxText("done")]);
      },
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const stubTool = (name: string) => ({
      description: `stub ${name}`,
      execute: async () => ({ content: [{ text: "ok", type: "text" as const }], details: {} }),
      label: name,
      name,
      parameters: Type.Object({}),
    });
    const runtime = new PiPartnerEngineRuntime({
      contexts: { loadForExecution: async () => ({ promptSection: "", sanitized: {}, workspacePath: "I:\\work\\partner-workspace" }) },
      prompts: { read: async () => null },
      resolver: { resolve: async () => ({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: { selectInitial: async (turnId) => ({ modelId: "faux", modelRevisionId: "mr", sourceId: "source", sourceRevisionId: "sr", turnId }) },
      tools: { create: (cwd, names) => names.map((name) => stubTool(name)) as never, names: ["bash", "edit", "read", "write"] },
    });
    const revision = createPartnerRevision({
      capabilities: [], createdAt: "2026-10-03T00:00:00.000Z", displayName: "Write access", kind: "local-pi",
      partnerId: "partner_write", partnerRevisionId: "partner_revision_write", registryRevision: 1, skills: [], tools: ["bash", "edit", "write"],
    });

    await expect(runtime.runEphemeral(
      { actionId: "action_write", workbenchId: "workbench_1", contextSnapshotId: "context_1", taskProjection: "task", workId: "work_write" },
      revision,
      { knowledgeSection: "", skillEnvironmentKeys: [], skillSection: "" },
    )).resolves.toMatchObject({ status: "COMPLETED" });

    // Reads lead as a permission (ADR 0024 追记); writes are now open under CC Safety Net. A partner
    // that once read the confinement paragraph concluded "按约束未去区外寻找" — so the read allowance
    // must not arrive as an exception inside a wall of prohibitions.
    expect(firstSystemPrompt).toContain("Reads are never confined");
    expect(firstSystemPrompt).toContain("File writes are not confined to the workspace");
    expect(firstSystemPrompt).toContain("CC Safety Net is active");
    expect(firstSystemPrompt.indexOf("Reads are never confined")).toBeLessThan(firstSystemPrompt.indexOf("File writes are not confined"));
    expect(firstSystemPrompt).not.toContain("only place your file tools will write");
  });
});
import type { PartnerSessionState } from "../../src/main/application/ports/partner-instances.js";
