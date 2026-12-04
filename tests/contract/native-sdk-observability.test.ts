/* eslint-disable @typescript-eslint/require-await */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadEvent } from "@openai/codex-sdk";
import { createPartnerRevision } from "../../src/main/domain/partners/partner.js";
import type { NativeAgentEvent } from "../../src/main/application/ports/native-agent-events.js";
import type { ToolTraceDraft } from "../../src/main/application/partners/tool-trace-presentation.js";
import { ClaudeAgentSdkPartnerEngineRuntime } from "../../src/main/infrastructure/mana/claude-agent-sdk-partner-engine-runtime.js";
import { CodexAgentSdkPartnerEngineRuntime } from "../../src/main/infrastructure/mana/codex-agent-sdk-partner-engine-runtime.js";

const request = { actionId: "action", workbenchId: "workbench", contextSnapshotId: "context", taskProjection: "Run checks", workId: "work" };
function revision(engine: "codex" | "claude-code") {
  return createPartnerRevision({ engine, kind: "local-pi", capabilities: [], tools: ["Bash"], skills: [],
    partnerId: engine, partnerRevisionId: engine, displayName: engine, promptRef: "prompt", registryRevision: 1, createdAt: "2026-12-04T00:00:00Z" });
}
function runtime(engine: "codex" | "claude-code", stream: () => AsyncGenerator, workspacePath?: string) {
  const common = { contexts: { loadForExecution: async () => ({ promptSection: "scope", sanitized: {}, ...(workspacePath === undefined ? {} : { workspacePath }) }) }, prompts: { read: async () => "Scope" } };
  return engine === "codex"
    ? new CodexAgentSdkPartnerEngineRuntime({ ...common, resolveExecutable: () => ({ commandName: "codex", executablePath: "fake-codex", protocol: "codex" }), sdk: {
      create: () => { const thread = { id: "thread", runStreamed: async () => ({ events: stream() as AsyncGenerator<ThreadEvent> }) }; return { startThread: () => thread, resumeThread: () => thread }; },
    } })
    : new ClaudeAgentSdkPartnerEngineRuntime({ ...common, resolveExecutable: () => ({ commandName: "claude", executablePath: "fake-claude", protocol: "claude" }), sdk: { query: () => stream() as AsyncGenerator<SDKMessage> } });
}
const success = (engine: "codex" | "claude-code") => engine === "codex"
  ? { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0 } }
  : { type: "result", subtype: "success", is_error: false, result: "Done", session_id: "session" };

describe("AC-61 native SDK observability", () => {
  it.each((["codex", "claude-code"] as const).flatMap(engine => [401, 502].map(status => ({ engine, status }))))("retains a safe $engine reason for HTTP $status without replaying", async ({ engine, status }) => {
    const run = runtime(engine, async function* () {
      const message = `HTTP ${String(status)} PRIVATE_FAILURE token=synthetic-secret`;
      yield engine === "codex" ? { type: "turn.failed", error: { message } } : { type: "result", subtype: "error_during_execution", is_error: true, errors: [message] };
    });
    const code = status === 401 ? "partner_cli_auth_required" : "partner_cli_provider_unavailable";
    await expect(run.runEphemeral(request, revision(engine), { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [] }))
      .rejects.toMatchObject({ code, partnerRunFailure: { reasonCode: code, retryable: false } });
  });

  it.each(["codex", "claude-code"] as const)("isolates %s progress and private storage failures from execution", async engine => {
    const run = runtime(engine, async function* () {
      if (engine === "codex") yield { type: "item.completed", item: { type: "command_execution", id: "call", command: "echo done", aggregated_output: "Done", exit_code: 0, status: "completed" } };
      else {
        yield { type: "assistant", message: { content: [{ type: "tool_use", id: "call", name: "Bash", input: { command: "echo done" } }] } };
        yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call", content: "Done" }] } };
      }
      yield success(engine);
    });
    await expect(run.runEphemeral(request, revision(engine), { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [],
      onProgress: () => { throw new Error("Synthetic observer unavailable"); }, onToolTrace: async () => { throw new Error("Synthetic store unavailable"); } }))
      .resolves.toMatchObject({ status: "COMPLETED" });
  });
  it("projects a safe recoverable Codex warning without failing its turn", async () => {
    const events: NativeAgentEvent[] = [];
    const run = runtime("codex", async function* () {
      yield { type: "item.completed", item: { type: "error", id: "warning", message: "PRIVATE_FAILURE token=synthetic-secret" } };
      yield success("codex");
    });
    const result = await run.runEphemeral(request, revision("codex"), { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [], onEvent: async event => { events.push(event); } });
    expect(result.status).toBe("COMPLETED");
    expect(events).toContainEqual({ type: "notice", code: "native_run_warning" });
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE_FAILURE|synthetic-secret/);
  });
  it.each(["codex", "claude-code"] as const)("stores bounded private %s output and preserves a failed tool inside a successful run", async engine => {
    const traces: ToolTraceDraft[] = [], events: NativeAgentEvent[] = [];
    const run = runtime(engine, async function* () {
      if (engine === "codex") {
        yield { type: "item.completed", item: { type: "command_execution", id: "call", command: "echo token=synthetic-secret", aggregated_output: "PRIVATE_OUTPUT\n" + "x".repeat(10_000), exit_code: 1, status: "failed" } };
      } else {
        yield { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call", name: "Bash", input: {} } } };
        yield { type: "assistant", message: { content: [{ type: "tool_use", id: "call", name: "Bash", input: { command: "echo token=synthetic-secret" } }] } };
        yield { type: "tool_progress", tool_use_id: "call", tool_name: "Bash", elapsed_time_seconds: 2 };
        yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call", is_error: true, content: [{ type: "text", text: "PRIVATE_OUTPUT\n" + "x".repeat(10_000) }] }] } };
      }
      yield success(engine);
    }, "missing-synthetic-workspace");
    const result = await run.runEphemeral(request, revision(engine), { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [],
      onEvent: async event => { events.push(event); }, onToolTrace: async trace => { traces.push(trace); } });
    expect(result.status).toBe("COMPLETED");
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({ toolCallId: "call", isError: true, truncated: true });
    expect(traces[0]?.command).toContain("[redacted]");
    expect(traces[0]?.command).not.toContain("synthetic-secret");
    expect(traces[0]?.result).toContain("PRIVATE_OUTPUT");
    expect(traces[0]?.result.length).toBeLessThan(8_300);
    expect(events.filter(event => event.type === "tool_activity").map(event => event.state)).toEqual(["started", "failed"]);
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE_OUTPUT|synthetic-secret/);
  });

  it.each(["codex", "claude-code"] as const)("retains %s partial deliverables after failure without claiming completion", async engine => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-native-output-"));
    const events: NativeAgentEvent[] = [];
    try {
      const run = runtime(engine, async function* () {
        await writeFile(path.join(root, "report.md"), "Evidence");
        await mkdir(path.join(root, "target", "debug", "incremental"), { recursive: true });
        await writeFile(path.join(root, "target", "debug", "incremental", "cache.lock"), "");
        yield engine === "codex" ? { type: "thread.started", thread_id: "thread" } : { type: "system", subtype: "init", session_id: "session" };
        throw new Error("Synthetic interruption");
      }, root);
      await expect(run.runEphemeral(request, revision(engine), { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [], onEvent: async event => { events.push(event); } }))
        .rejects.toMatchObject({ partialArtifacts: [{ artifactRef: "workspace:report.md", name: "report.md", size: 8 }] });
      expect(events.filter(event => event.type === "artifact")).toHaveLength(1);
      expect(events).not.toContainEqual({ type: "status", state: "completed" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("recovers Claude tool identity from progress and correlates background task completion", async () => {
    const events: NativeAgentEvent[] = [];
    const run = runtime("claude-code", async function* () {
      yield { type: "tool_progress", tool_use_id: "resumed", tool_name: "Bash", elapsed_time_seconds: 3 };
      yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "resumed", content: "Done" }] } };
      yield { type: "system", subtype: "task_started", task_id: "task", tool_use_id: "background" };
      yield { type: "system", subtype: "task_notification", task_id: "task", tool_use_id: "background", status: "completed", summary: "PRIVATE_TASK_SUMMARY", output_file: "PRIVATE_PATH" };
      yield success("claude-code");
    });
    await run.runEphemeral(request, revision("claude-code"), { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [], onEvent: async event => { events.push(event); } });
    expect(events.filter(event => event.type === "tool_activity").map(event => [event.toolCallId, event.state])).toEqual([
      ["resumed", "started"], ["resumed", "completed"], ["native-task:task", "started"], ["native-task:task", "completed"],
    ]);
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE_TASK_SUMMARY|PRIVATE_PATH/);
  });
});
