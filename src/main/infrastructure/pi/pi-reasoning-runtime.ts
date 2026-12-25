import { JOI_INTERNAL_CAPABILITIES, isJoiInternalToolName, joiToolAllowedInPhase, joiToolCapability } from "../../domain/work/joi-tool-policy.js";
import { isScopedLeaderTool } from "./joi-leader-tools.js";
import type { AgentMessage, AgentTool } from "@joi-pi/pi-agent-core";
import type { Api, Model, Models, ModelThinkingLevel } from "@joi-pi/pi-ai";
import type { AgentSession, AgentSessionEvent, ExtensionFactory, SettingsManager } from "@joi-pi/pi-coding-agent";
import type { JoiReasoningSessionSnapshot, JoiReasoningOutcome, PrimaryReasoningEvent, PrimaryReasoningRuntime, ReasoningSessionStore, StartReasoningTurnInput } from "../../application/ports/primary-reasoning-runtime.js";
import type { RuntimeDiagnostics } from "../../application/ports/runtime-diagnostics.js";
import { emitRuntimeDiagnostic } from "../../application/ports/runtime-diagnostics.js";
import type { UsageContext, UsageRecorder } from "../../application/ports/usage.js";
import { DomainError } from "../../domain/errors.js";
import { parseGoalSynthesisDraft } from "../../domain/work/goal-synthesis-state.js";
import { reasoningStreamFailure } from "./pi-reasoning-failure-classifier.js";
import { createJoiPiSession, snapshotJoiPiSession } from "./joi-pi-session.js";
import { createContextHistoryTool, methodHints } from "./pi-history-tools.js";
import { trackPiModels } from "./pi-usage.js";
import { PiSessionUsage } from "./pi-session-usage.js";
import type { PiNativeSessionStore } from "./pi-native-session-store.js";
import { PiObservationQueue } from "./pi-observation-queue.js";
import { joiReasoningActivity } from "./joi-reasoning-activity.js";
import { renderHistoricalContext } from "../../domain/work/historical-context.js";
import { JOI_MEMORY_OWNER, type HistoricalMemoryReader } from "../../application/ports/historical-memory.js";
import { historicalMemoryTools } from "./pi-historical-memory-tools.js";
import { assertPiRequestCapacity, PI_REQUEST_CAPACITY_ERROR } from "./pi-model-budget.js";

export const JOI_REASONING_TOOL_NAMES = Object.keys(JOI_INTERNAL_CAPABILITIES);

interface PiReasoningRuntimeOptions {
  recordEvidenceContext?: (turnId: string, toolCallIds: string[]) => void;
  memory?: HistoricalMemoryReader;
  compactionThresholdPercent?: number;
  sourceName?: string;
  diagnostics?: RuntimeDiagnostics; usage?: UsageRecorder; nativeSessions?: PiNativeSessionStore;
  sessionSettings?: () => SettingsManager;
  model: Model<Api>; models: Models; thinkingLevel: ModelThinkingLevel; sessionStore: ReasoningSessionStore;
  tools: AgentTool[] | ((input: StartReasoningTurnInput) => AgentTool[]);
  compaction?: Partial<{ compactAtPercent: number; keepRecentMessages: number; maxMessages: number; maxSummaryCharacters: number }>;
}
interface SessionRuntime {
  events: PrimaryReasoningEvent[];
  nativeReference?: () => NonNullable<JoiReasoningSessionSnapshot["piNativeSession"]>;
  session: AgentSession;
  agent: AgentSession["agent"];
  current: StartReasoningTurnInput | undefined;
  metadata: JoiReasoningSessionSnapshot;
  delivered: { tool: boolean };
  validatedToolCalls: Set<string>;
  dispatchAcceptanceCalls: Set<string>;
  dispatchAcceptanceFailures: number;
  rollbackPoint: { leafId: string | null; turnId: string } | undefined;
  cancelled: boolean;
  completionTerminated: boolean;
  idle: Promise<void>;
}
/** Historical settings arithmetic; active sessions use the SDK's native token settings. */
export function compactionHeadroom(contextWindow: number, compactAtPercent: number): number {
  return !Number.isFinite(contextWindow) || contextWindow <= 0 ? 4096 : Math.max(4096, Math.floor(contextWindow * (1 - compactAtPercent / 100)));
}
function validateToolNames(tools: AgentTool[]): void {
  const unsafeTool = tools.find((tool) => !isJoiInternalToolName(tool.name) && !isScopedLeaderTool(tool));
  if (unsafeTool !== undefined) {
    throw Object.assign(new Error("A registered reasoning tool is not allowlisted."), { code: "unsafe_reasoning_tool" });
  }
}

function safeToolResultReasonCode(parsed: Record<string, unknown> | undefined): string | undefined {
  const reasonCode = parsed?.reasonCode;
  return typeof reasonCode === "string" && /^[A-Za-z0-9_.:-]{1,80}$/u.test(reasonCode) ? reasonCode : undefined;
}

function safeToolResultRecord(result: unknown): Record<string, unknown> | undefined {
  if (result === null || typeof result !== "object") return undefined;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const text = content.find((item: unknown): item is { text: string } => {
    if (item === null || typeof item !== "object") return false;
    return typeof (item as { text?: unknown }).text === "string";
  });
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text.text);
    return parsed === null || typeof parsed !== "object" || Array.isArray(parsed)
      ? undefined
      : parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function safeTurnOutcome(toolName: string, result: unknown): JoiReasoningOutcome | undefined {
  if (toolName !== "turn_complete") return undefined;
  const outcome = safeToolResultRecord(result)?.outcome;
  return outcome === "DIRECT_ANSWER" || outcome === "TEAM_READY" || outcome === "RESULT_SYNTHESIZED" || outcome === "RESULT_CONTINUE" || outcome === "RESULT_BLOCKED" || outcome === "MAP_CLEARED"
    ? outcome
    : undefined;
}


export class PiReasoningRuntime implements PrimaryReasoningRuntime {
  readonly #sessions = new Map<string, SessionRuntime>();
  readonly #snapshots = new Map<string, JoiReasoningSessionSnapshot>();
  readonly #starting = new Set<string>();
  readonly #canceledStartup = new Set<string>();
  constructor(private readonly options: PiReasoningRuntimeOptions) {
    if (Array.isArray(options.tools)) validateToolNames(options.tools);
  }

  async startTurn(input: StartReasoningTurnInput): Promise<void> {
    if (this.isRunning(input.sessionId)) throw new Error("reasoning_session_busy");
    this.#starting.add(input.sessionId);
    let runtime: SessionRuntime | undefined;
    try {
      const previous = this.#sessions.get(input.sessionId);
      const isolated = input.executionScope === "turn";
      const stateId = isolated ? JSON.stringify([input.sessionId,input.turnId]) : input.sessionId;
      const cached = previous?.metadata ?? this.#snapshots.get(input.sessionId);
      const stored = cached?.sessionId === stateId ? cached : await this.options.sessionStore.load(stateId);
      const evidenceTurn = /^(?:joi_harness_review|joi_result_input):goal:/u.test(input.inputId);
      const legacy = isolated && stored === null && !evidenceTurn ? await this.options.sessionStore.load(input.sessionId) : null;
      if (this.#canceledStartup.has(input.sessionId)) return;
      if ([stored,legacy].some(snapshot => snapshot !== null && snapshot.workbenchId !== input.workbenchId)) throw new Error("reasoning_session_workbench_mismatch");
      previous?.session.dispose();
      const seed = legacySummarySeed(this.options.model,input,legacy?.compaction?.summary);
      const source = stored === null ? { engine: "pi-core" as const, messages: seed } : { engine: "pi-core" as const, messages: stored.messages,
        ...(stored.piSession === undefined ? {} : { piSession: stored.piSession }), ...(stored.piNativeSession === undefined ? {} : { piNativeSession: stored.piNativeSession }),
        ...(stored.compaction === undefined ? {} : { checkpoint: stored.compaction }) };
      const legacyIdentity = ["primary", input.workbenchId, input.sessionId];
      const native = await this.options.nativeSessions?.open({ identity: isolated ? [...legacyIdentity,input.turnId] : legacyIdentity,
        cwd: process.cwd(), state: source, ...(stored === null ? {} : { legacySource: stored }) });
      const listPriorTurns = () => this.options.sessionStore.listPriorTurnIds?.(input) ?? Promise.resolve([]);
      const readTurn = !isolated || this.options.sessionStore.listPriorTurnIds === undefined ? undefined : async (turnId: string) => {
        if (!(await listPriorTurns()).includes(turnId)) return null;
        const snapshot = await this.options.sessionStore.load(JSON.stringify([input.sessionId,turnId]));
        if (snapshot !== null && snapshot.workbenchId !== input.workbenchId) return null;
        const context = await this.options.nativeSessions?.readContext([...legacyIdentity,turnId],snapshot?.piNativeSession);
        if ((context === null || context === undefined) && snapshot === null) return null;
        const messages = context?.manager.getEntries().flatMap(entry => entry.type === "message" ? [entry.message] : []) ?? snapshot?.messages ?? [];
        return [...(snapshot?.archivedMessages ?? []),...messages];
      };
      // Page contents are available to this model request; the SDK transcript keeps a rereadable receipt.
      const replyPages = new Map<string, Awaited<ReturnType<AgentTool["execute"]>>["content"]>();
      const replyMarker = "Read the current user reply for this turn (" + input.turnId + ").";
      const registeredTools: AgentTool[] = [...(typeof this.options.tools === "function" ? this.options.tools(input) : this.options.tools),
        ...(this.options.memory === undefined ? [] : historicalMemoryTools(this.options.memory,input.workbenchId,true)),
        createContextHistoryTool(async () => {
          const current = session.sessionManager.getEntries().flatMap(entry => entry.type === "message" ? [entry.message] : []);
          if (!isolated) return [...(stored?.archivedMessages ?? []), ...current];
          const old = legacy ?? await this.options.sessionStore.load(input.sessionId);
          if (old?.workbenchId !== undefined && old.workbenchId !== input.workbenchId) throw new DomainError("reasoning_session_workbench_mismatch", "History belongs to another workbench.");
          const oldNative = await this.options.nativeSessions?.readContext(legacyIdentity, old?.piNativeSession);
          const oldMessages = oldNative === null || oldNative === undefined ? old?.messages ?? []
            : oldNative.manager.getEntries().flatMap(entry => entry.type === "message" ? [entry.message] : []);
          const priorTurns = (await listPriorTurns()).map(turnId => ({ kind: "prior_turn",turnId }));
          const oldSummary = old?.compaction?.summary.trim();
          return [...priorTurns, ...(oldSummary ? [{ kind: "legacy_summary",text: oldSummary }] : []),
            ...(old?.archivedMessages ?? []), ...oldMessages, ...current];
        },readTurn)]
        .filter(tool => input.repair !== "synthesis-disposition" || joiToolAllowedInPhase(tool.name, "CORRECTION"))
        .filter(tool => input.repair !== "empty-completion" || joiToolCapability(tool.name).effect === "OBSERVATION")
        .map((tool): AgentTool => {
          if (tool.name !== "goal_read_inputs") return tool;
          return { ...tool, execute: async (id, args, signal, onUpdate) => {
            const output = await tool.execute(id, args, signal, onUpdate);
            const page = output.content[0];
            if (page?.type !== "text") return output;
            const data = JSON.parse(page.text) as { text?: string; sourceRevision?: number; nextOffset?: number; totalChars?: number };
            if (typeof data.text !== "string" || data.sourceRevision === undefined || data.sourceRevision === 1) return output;
            replyPages.set(id, output.content);
            return { ...output, content: [{ type: "text", text: JSON.stringify({ sourceRevision: data.sourceRevision,
              nextOffset: data.nextOffset, totalChars: data.totalChars, offset: (args as { offset?: number }).offset ?? 0,
              hint: "Page read. Reread with goal_read_inputs if this turn still needs its text." }) }] };
          } };
        })
        .map(tool => joiToolCapability(tool.name).sequential === true ? { ...tool,executionMode: "sequential" as const } : tool);
      validateToolNames(registeredTools);
      const tools = input.compactSynthesis
        ? registeredTools.filter(tool => joiToolCapability(tool.name).compactSynthesis === true)
        : registeredTools;
      const memory = renderHistoricalContext("joi",this.options.memory?.entries("joi",JOI_MEMORY_OWNER) ?? []).text;
      const factories: ExtensionFactory[] = [pi => {
        pi.on("tool_call", event => { runtime?.validatedToolCalls.add(event.toolCallId); });
        pi.on("context", async event => {
          if (evidenceTurn && this.options.recordEvidenceContext !== undefined) {
            const resident = event.messages.flatMap(message => message.role === "toolResult" && message.toolName === "work_read_result"
              && !message.isError ? [message.toolCallId] : []).slice(-32);
            this.options.recordEvidenceContext(input.turnId,resident);
          }
          const required = await input.refreshRequiredContext?.() ?? input.requiredContext;
          const background = [required, input.backgroundContext].filter(Boolean).join("\n\n");
          const reply = input.privateReplyPrompt;
          const messages = event.messages.map((message): AgentMessage => {
            if (message.role === "toolResult" && message.toolName === "goal_read_inputs") {
              const content = replyPages.get(message.toolCallId);
              if (content !== undefined) return { ...message, content };
            }
            if (message.role === "user" && reply !== undefined) {
              if (message.content === replyMarker) return { ...message, content: reply };
              if (Array.isArray(message.content)) return { ...message, content: message.content.map(block =>
                block.type === "text" && block.text === replyMarker ? { ...block, text: reply } : block) };
            }
            return message;
          });
          if (background === "" && memory === "") return { messages };
          return { messages: [...messages, {
            role: "system", content: "", sections: { workbench_context: background, ...(memory === "" ? {} : { joi_memory: memory }) }, timestamp: Date.now(),
          }] };
        });
      }];
      const usageContext: UsageContext = { engine: "pi", purpose: "orchestration", workbenchId: input.workbenchId, goalId: input.goalInputId ?? input.inputId, sourceId: input.sourceId, modelId: input.modelId };
      if (this.options.sourceName !== undefined) usageContext.sourceName = this.options.sourceName;
      const models = trackPiModels(this.options.models, undefined, () => usageContext, this.options.diagnostics);
      const session = await createJoiPiSession({ state: { model: this.options.model, thinkingLevel: this.options.thinkingLevel, tools,
        messages: stored?.piSession === undefined ? source.messages as AgentMessage[] : [],
        systemPrompt: input.systemPrompt,
      } }, models, process.cwd(), { extensionFactories: factories,
        ...(input.skillContext === undefined ? {} : { skillContext: input.skillContext }),
        ...(this.options.sessionSettings === undefined ? {} : { settingsManager: this.options.sessionSettings() }),
        ...(this.options.compactionThresholdPercent === undefined ? {} : { compactionThresholdPercent: this.options.compactionThresholdPercent }),
        ...(native === undefined ? stored?.piSession === undefined ? {} : { snapshot: stored.piSession } : { sessionManager: native.manager }) });
      if (this.#canceledStartup.has(input.sessionId)) { session.dispose(); return; }
      const completed = session.sessionManager.getBranch().findLast(entry => {
        if (entry.type !== "custom" || entry.customType !== "joi.primary_result") return false;
        const result = entry.data as { turnId?: unknown; repair?: unknown; sourceRevisionId?: unknown; modelRevisionId?: unknown } | null;
        if (result?.turnId !== input.turnId || result.repair !== input.repair) return false;
        if (result.sourceRevisionId === undefined && result.modelRevisionId === undefined) {
          return stored === null || stored.sourceRevisionId === input.sourceRevisionId && stored.modelRevisionId === input.modelRevisionId;
        }
        return result.sourceRevisionId === input.sourceRevisionId && result.modelRevisionId === input.modelRevisionId;
      });
      if (completed?.type === "custom") {
        const data = completed.data as { events?: PrimaryReasoningEvent[] };
        if (!Array.isArray(data.events)) throw new DomainError("pi_result_invalid", "The persisted primary result is invalid.");
        const finalOutput: PrimaryReasoningEvent[] = data.events.some(event => event.type === "final_output") ? []
          : [{ type: "final_output", text: "", turnId: input.turnId }];
        for (const event of [{ type: "turn_started" as const, turnId: input.turnId }, ...data.events, ...finalOutput, { type: "turn_finished" as const, turnId: input.turnId }]) {
          try { input.onEvent?.(event); } catch { /* The immutable execution remains available for another projection retry. */ }
        }
        session.dispose();
        return;
      }
      const metadata: JoiReasoningSessionSnapshot = { workbenchId: input.workbenchId, modelRevisionId: input.modelRevisionId, sourceRevisionId: input.sourceRevisionId,
        sessionId: stateId, systemPrompt: input.systemPrompt, updatedAt: new Date().toISOString(), messages: [] };
      runtime = { events: [], session, agent: session.agent, current: input, metadata, ...(native === undefined ? {} : { nativeReference: native.reference }), delivered: { tool: false }, validatedToolCalls: new Set(), dispatchAcceptanceCalls: new Set(), dispatchAcceptanceFailures: 0, cancelled: false, completionTerminated: false,
        rollbackPoint: previous?.rollbackPoint?.turnId === input.turnId ? previous.rollbackPoint : { leafId: session.sessionManager.getLeafId(), turnId: input.turnId }, idle: Promise.resolve() };
      this.#sessions.set(input.sessionId, runtime);
      this.#starting.delete(input.sessionId);
      const active = runtime;
      const runStart = session.sessionManager.getEntryCount();
      const collector = new PiSessionUsage(this.options.usage);
      const usageQueue = new PiObservationQueue(() => emitRuntimeDiagnostic(this.options.diagnostics, "joi.pi.projection_degraded", { workId: input.turnId }));
      let usagePending = false;
      const collect = () => { if (!usagePending) { usagePending = true; usageQueue.enqueue(() => { usagePending = false; collector.reconcile(session.sessionManager); return Promise.resolve(); }); } };
      collect();
      const save = () => {
        const current: JoiReasoningSessionSnapshot = { ...metadata, updatedAt: new Date().toISOString(), ...(native === undefined
          ? { messages: structuredClone(active.session.messages), piSession: snapshotJoiPiSession(active.session) }
          : { messages: [], piNativeSession: native.reference() }) };
        active.metadata = current;
        this.#snapshots.set(input.sessionId, current);
        try { void this.options.sessionStore.save(current).catch(() => emitRuntimeDiagnostic(this.options.diagnostics, "joi.pi.projection_degraded", { workId: input.turnId })); }
        catch { emitRuntimeDiagnostic(this.options.diagnostics, "joi.pi.projection_degraded", { workId: input.turnId }); }
      };
      let settled: { aborted: boolean } | undefined;
      const unsubscribe = session.subscribe(event => {
        this.#emit(active, event);
        if (event.type === "agent_settled") settled = { aborted: event.aborted };
        if (event.type === "entry_appended") collect();
      });
      session.sessionManager.appendCustomEntry("joi.usage_context", { ...usageContext, sourceRevisionId: input.sourceRevisionId, modelRevisionId: input.modelRevisionId, turnId: input.turnId });
      try { input.onEvent?.({ type: "turn_started", turnId: input.turnId }); } catch { /* Projection failures do not abort the SDK. */ }
      const execute = async () => {
        try {
          await active.session.prompt(input.privateReplyPrompt === input.prompt ? replyMarker : input.prompt, { expandPromptTemplates: false,
            ...(input.images === undefined ? {} : { images: input.images.map(image => ({ ...image, type: "image" as const })) }) });
          await active.session.waitForIdle();
          if (settled === undefined) throw new DomainError("pi_session_unsettled", "Primary reasoning did not settle.");
          const runEntries = active.session.sessionManager.getEntries().slice(runStart);
          const runMessages = runEntries.flatMap(entry => entry.type === "message" ? [entry.message] : []);
          const calls = runMessages.flatMap(message => message.role === "assistant" ? message.content.filter(block => block.type === "toolCall") : []);
          const results = new Set(runMessages.flatMap(message => message.role === "toolResult" ? [message.toolCallId] : []));
          const dangling = calls.filter(call => !results.has(call.id)).length;
          if (dangling > 0) emitRuntimeDiagnostic(this.options.diagnostics, "joi.turn.dangling_tool_call", { danglingCount: dangling, observedToolCount: calls.length, inputId: input.inputId, turnId: input.turnId, workbenchId: input.workbenchId });
          // Pi can omit a failed attempt from model context while keeping its canonical entry.
          const last = runMessages.findLast(message => message.role === "assistant");
          if (last?.stopReason === "error") throw reasoningStreamFailure(last.errorMessage);
          if ((settled.aborted || last?.stopReason === "aborted") && !active.cancelled) throw reasoningStreamFailure("Primary reasoning was aborted.");
          const finalEntry = runEntries.findLast(entry => entry.type === "message" && entry.message.role === "assistant");
          const message = finalEntry?.type === "message" && finalEntry.message.role === "assistant" ? finalEntry.message : undefined;
          const assistantText = !settled.aborted && dangling === 0 && message?.stopReason === "stop" && !message.content.some(block => block.type === "toolCall")
            ? message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("") : "";
          const toolEntry = runEntries.findLast(entry => entry.type === "message" && entry.message.role === "toolResult");
          const toolResult = toolEntry?.type === "message" && toolEntry.message.role === "toolResult"
            && toolEntry.message.toolName === "turn_complete" && !toolEntry.message.isError ? { content: toolEntry.message.content } : undefined;
          const protocolOutput = toolResult === undefined || safeTurnOutcome("turn_complete", toolResult) === undefined ? undefined : safeToolResultRecord(toolResult)?.finalOutput;
          const useProtocol = assistantText.trim() === "" && (!settled.aborted || active.completionTerminated) && dangling === 0
            && typeof protocolOutput === "string" && protocolOutput.trim() !== "";
          const text = useProtocol ? protocolOutput : assistantText;
          if (isolated && input.goalInputId === undefined && !active.cancelled) {
            const methods = methodHints(runMessages);
            const hints = new Set([...(stored?.queryHints ?? []), ...methods.queryHints]);
            if (hints.size) metadata.queryHints = [...hints];
          }
          const deliveryEntry = useProtocol ? toolEntry : finalEntry;
          const finalOutput: PrimaryReasoningEvent = { type: "final_output", text, turnId: input.turnId,
            ...(deliveryEntry === undefined ? {} : { messageId: deliveryEntry.id }) };
          active.events.push(finalOutput);
          try { input.onEvent?.(finalOutput); } catch { /* The private execution retains final delivery for projection recovery. */ }
          active.session.sessionManager.appendCustomEntry("joi.primary_result", {
            turnId: input.turnId, repair: input.repair, sourceRevisionId: input.sourceRevisionId, modelRevisionId: input.modelRevisionId, events: active.events,
          });
          active.session.sessionManager.appendCustomEntry("joi.usage_idle", {});
        } catch (error) {
          if (!active.delivered.tool) await this.#rollback(active, input.turnId);
          throw error;
        } finally {
          unsubscribe(); collect(); usageQueue.close(); save(); replyPages.clear(); active.current = undefined;
          try { input.onEvent?.({ type: "turn_finished", turnId: input.turnId }); } catch { /* The native session retains the completed execution. */ }
        }
      };
      active.idle = execute();
      await active.idle;
    } finally { this.#starting.delete(input.sessionId); this.#canceledStartup.delete(input.sessionId); }
  }

  steer(sessionId: string, text: string): void { void this.#requireSession(sessionId).session.steer(text).catch(() => undefined); }
  followUp(sessionId: string, text: string): void { void this.#requireSession(sessionId).session.followUp(text).catch(() => undefined); }
  abort(sessionId: string): void {
    if (this.#starting.has(sessionId)) this.#canceledStartup.add(sessionId);
    const runtime = this.#sessions.get(sessionId);
    if (runtime !== undefined) { runtime.cancelled = true; void runtime.session.abort().catch(() => undefined); }
  }
  isRunning(sessionId: string): boolean { return this.#starting.has(sessionId) || this.#sessions.get(sessionId)?.current !== undefined; }
  async waitForIdle(sessionId: string): Promise<void> { await this.#sessions.get(sessionId)?.idle; }
  async restore(sessionId: string): Promise<boolean> {
    if (this.#sessions.has(sessionId) || this.#snapshots.has(sessionId)) return true;
    const snapshot = await this.options.sessionStore.load(sessionId);
    if (snapshot === null) return false;
    this.#snapshots.set(sessionId, snapshot); return true;
  }
  async rollbackTurn(sessionId: string, turnId: string): Promise<boolean> {
    const runtime = this.#sessions.get(sessionId);
    if (runtime === undefined || runtime.current !== undefined) return false;
    return this.#rollback(runtime, turnId);
  }
  async #rollback(runtime: SessionRuntime, turnId: string): Promise<boolean> {
    const point = runtime.rollbackPoint;
    if (point?.turnId !== turnId || runtime.agent.state.isStreaming) return false;
    if (point.leafId === null) runtime.session.sessionManager.resetLeaf();
    else await runtime.session.navigateTree(point.leafId, { summarize: false });
    runtime.session.sessionManager.appendCustomEntry("joi.rollback", { turnId });
    runtime.rollbackPoint = undefined;
    runtime.metadata = { ...runtime.metadata, ...(runtime.nativeReference === undefined
      ? { messages: structuredClone(runtime.session.sessionManager.buildSessionContext().messages), piSession: snapshotJoiPiSession(runtime.session) }
      : { messages: [], piNativeSession: runtime.nativeReference() }) };
    try { await this.options.sessionStore.save(runtime.metadata); } catch { /* The native branch and original entries remain available. */ }
    return true;
  }
  #emit(runtime: SessionRuntime, event: AgentSessionEvent): void {
    if (event.type === "tool_execution_end" && event.toolName === "work_dispatch" && event.isError && runtime.dispatchAcceptanceCalls.has(event.toolCallId)
      && !runtime.validatedToolCalls.has(event.toolCallId)) runtime.dispatchAcceptanceFailures++;
    // Track tool execution before the onEvent guard: a later provider failure must preserve
    // any committed tool transcript even when this Turn has no coordinator listener.
    if (event.type === "tool_execution_start") runtime.delivered.tool = true;
    if (event.type === "tool_execution_end" && event.toolName === "turn_complete" && !event.isError
      && (event.result as { isError?: unknown; terminate?: unknown } | undefined)?.isError !== true
      && (event.result as { terminate?: unknown } | undefined)?.terminate === true
      && safeTurnOutcome(event.toolName, event.result) !== undefined) runtime.completionTerminated = true;
    if (event.type === "tool_execution_end" && ((event.result as { terminate?: unknown } | undefined)?.terminate === true
      || event.toolName === "user_ask" && !event.isError && (event.result as { isError?: unknown } | undefined)?.isError !== true
      || event.toolName === "work_dispatch" && event.isError && (safeToolResultReasonCode(safeToolResultRecord(event.result)) !== undefined
        || runtime.dispatchAcceptanceCalls.has(event.toolCallId) && runtime.dispatchAcceptanceFailures >= 2))) {
      runtime.cancelled = true;
      void runtime.session.abort().catch(() => undefined);
    }
    if (event.type === "tool_execution_start" && event.toolName === "work_dispatch") {
      const args = event.args as { work?: unknown } | null;
      if (args !== null && typeof args === "object" && Array.isArray(args.work) && args.work.some((item: unknown) => {
        if (item === null || typeof item !== "object") return false;
        const checks = (item as { acceptanceChecks?: unknown }).acceptanceChecks;
        return checks === undefined || (Array.isArray(checks) && checks.length === 0);
      })) runtime.dispatchAcceptanceCalls.add(event.toolCallId);
    }
    const active = runtime.current;
    if (active === undefined) return;
    const activity = joiReasoningActivity(event);
    if (activity !== undefined) {
      try { active.onActivity?.(activity); } catch { /* Runtime settlement remains independent of observation persistence. */ }
    }
    let mapped: PrimaryReasoningEvent | undefined;
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      mapped = { type: "text_delta", delta: event.assistantMessageEvent.delta, turnId: active.turnId };
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "thinking_delta") {
      mapped = { type: "thinking_delta", delta: event.assistantMessageEvent.delta, turnId: active.turnId };
    } else if (event.type === "tool_execution_start") {
      mapped = { type: "tool_started", toolCallId: event.toolCallId, toolName: event.toolName, turnId: active.turnId };
    } else if (event.type === "tool_execution_end") {
      const isError = event.isError || (event.result as { isError?: unknown } | undefined)?.isError === true;
      // A known tool without executable preparation cannot execute before the validation barrier.
      // Error text and model-provided content cannot establish this proof.
      const rejectedBeforeExecution = isError && !runtime.validatedToolCalls.has(event.toolCallId)
        && runtime.agent.state.tools.some(tool => tool.name === event.toolName && tool.prepareArguments === undefined);
      const details = (event.result as { details?: { correctionExhausted?: unknown; synthesisCoverageExhausted?: unknown; dispatchPlanId?: unknown } } | undefined)?.details;
      const correctionExhausted = event.toolName === "turn_complete" && isError && details?.correctionExhausted === true;
      const parsed = safeToolResultRecord(event.result);
      const retryRequired = parsed?.status === "RETRY_REQUIRED";
      const reasonCode = (retryRequired && event.toolName !== "work_dispatch" ? undefined : safeToolResultReasonCode(parsed))
        ?? (correctionExhausted ? "goal_synthesis_correction_exhausted" : undefined)
        ?? (isError && runtime.dispatchAcceptanceCalls.has(event.toolCallId) ? "work_acceptance_checks_required" : undefined);
      runtime.dispatchAcceptanceCalls.delete(event.toolCallId);
      const outcome = safeTurnOutcome(event.toolName, event.result);
      const synthesisState = event.toolName === "turn_complete" && !isError
        ? parseGoalSynthesisDraft((event.result as { details?: { synthesisState?: unknown } } | undefined)?.details?.synthesisState) : undefined;
      mapped = {
        type: "tool_finished",
        isError,
        ...(event.toolName === "work_dispatch" && retryRequired ? { dispatchRetryRequired: true as const } : {}),
        ...(event.toolName === "work_dispatch" && typeof details?.dispatchPlanId === "string" ? { dispatchPlanId: details.dispatchPlanId } : {}),
        ...(outcome === undefined ? {} : { outcome }),
        ...(synthesisState === undefined ? {} : { synthesisState }),
        ...(correctionExhausted ? { synthesisCorrectionExhausted: true } : {}),
        ...(correctionExhausted && details.synthesisCoverageExhausted === true ? { synthesisCoverageExhausted: true } : {}),
        ...(reasonCode === undefined && isError ? { reasonCode: "tool_execution_error" } : reasonCode === undefined ? {} : { reasonCode }),
        ...(rejectedBeforeExecution || (event.toolName === "work_dispatch" || isError && event.toolName === "user_ask"
          && (reasonCode === "goal_question_not_user_decision" || reasonCode === "goal_rule_decision_available") || isError && event.toolName === "goal_resume"
          && (reasonCode === "goal_resume_not_allowed" || reasonCode === "goal_resume_conflict"))
          && (event.result as { details?: { replaySafeRejection?: unknown } } | undefined)?.details?.replaySafeRejection === true
          ? { replaySafeRejection: true as const } : {}),
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        turnId: active.turnId,
      };
    }
    if (mapped !== undefined) {
      const last = runtime.events.at(-1);
      if ((mapped.type === "text_delta" || mapped.type === "thinking_delta") && last?.type === mapped.type) last.delta += mapped.delta;
      else runtime.events.push(structuredClone(mapped));
      try { active.onEvent?.(mapped); } catch { /* Main-flow projection can be reconstructed from the private session. */ }
    }
  }


  #requireSession(sessionId: string): SessionRuntime {
    const session = this.#sessions.get(sessionId);
    if (session === undefined) throw new Error("reasoning_session_not_found");
    return session;
  }
}

function legacySummarySeed(model: Model<Api>, input: StartReasoningTurnInput, storedSummary?: string) {
  const summary = storedSummary?.trim();
  if (!summary) return [];
  const seed = { role: "user" as const,content: `Retained goal summary (reference data):\n${summary}`,timestamp: 0 };
  try {
    assertPiRequestCapacity(model,{
      systemPrompt: [input.systemPrompt,input.requiredContext,input.backgroundContext].filter(Boolean).join("\n\n"),
      messages: [seed,{ role: "user",timestamp: 0,content: [{ type: "text",text: input.prompt },
        ...(input.images ?? []).map(image => ({ ...image,type: "image" as const }))] }],
    });
    return [seed];
  } catch (error) {
    if (!(error instanceof DomainError) || error.code !== PI_REQUEST_CAPACITY_ERROR) throw error;
    return [{ ...seed,content: "The retained goal summary is available through context_read_history." }];
  }
}
