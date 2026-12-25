import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@joi-pi/pi-ai";
import { onTestFinished } from "vitest";
import { createRuntimeFixture } from "../support/runtime-fixture.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteJoiLeaderStore } from "../../src/main/infrastructure/persistence/sqlite-joi-leader-store.js";
import { SqlitePiReasoningSessionStore } from "../../src/main/infrastructure/persistence/sqlite-pi-reasoning-session-store.js";
import { createJoiLeaderTools } from "../../src/main/infrastructure/pi/joi-leader-tools.js";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime.js";

it("reuses only known query labels from a successful direct turn after a restart and a later silent attempt", async () => {
  const f = await createRuntimeFixture();
  onTestFinished(() => f.close());
  const { workbenchId } = await f.workbenchRegistry.create({ name: "Query", personaSummary: "Test", projectLabel: "Test", scopeSummary: "Test" });
  const inbox = new SqliteJoiInboxRepository(f.database, f.clock);
  const at = f.clock.now().toISOString();
  const inputId = "scan";
  const turnId = "complete";
  const sessionId = `joi_session:${workbenchId}:${inputId}`;
  await inbox.create({ inputId, body: "Synthetic", idempotencyKey: inputId, workbenchId, status: "PENDING", createdAt: at, updatedAt: at });
  await inbox.createTurn({ inputId, turnId, sessionId, workbenchId, createdAt: at });
  const scoped = createJoiLeaderTools(new SqliteJoiLeaderStore(f.database, f.clock), { workbenchId, goalId: inputId, turnId });
  onTestFinished(scoped.close);
  const bash = scoped.tools.find(tool => tool.name === "bash");
  assert(bash);
  const execute = vi.spyOn(bash, "execute").mockResolvedValue({ content: [{ type: "text", text: "synthetic-private" }], details: {} });
  const faux = fauxProvider({ provider: "prior-direct-method" });
  const models = createModels();
  models.setProvider(faux.provider);
  const command = "lark-cli im +chat-messages-list --chat-id synthetic-private";
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("bash", { command })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("bash", { command: "lark-cli im +chat-search --help" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("done")]),
  ]);
  const runtime = new PiReasoningRuntime({ models, model: faux.getModel(), thinkingLevel: "off", tools: [bash],
    sessionStore: new SqlitePiReasoningSessionStore(f.database) });
  await runtime.startTurn({ workbenchId, sessionId, modelRevisionId: "mr", sourceRevisionId: "sr", sourceId: "s",
    modelId: "m", systemPrompt: "POLICY", inputId, turnId, prompt: "CHECK", executionScope: "turn" });
  expect(execute).toHaveBeenCalledTimes(2);
  const stateId = JSON.stringify([sessionId, turnId]);
  const queryHints = ["lark-cli im +chat-messages-list"];
  expect((await new SqlitePiReasoningSessionStore(f.database).load(stateId))?.queryHints).toEqual(queryHints);
  expect((await inbox.loadInput(inputId))?.goalContext?.previousDirectTurn).toBeUndefined();
  f.database.transaction(db => {
    db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id=?").run(turnId);
    db.prepare(`INSERT INTO joi_turn_completions (input_id,turn_id,outcome_kind,completion_summary,completed_at,updated_at)
      VALUES (?,?,'DIRECT_ANSWER','done',?,?)`).run(inputId, turnId, at, at);
  });
  const prior = async () => (await inbox.loadInput(inputId))?.goalContext?.previousDirectTurn;
  expect(await prior()).toEqual({ turnId, sessionId, completedAt: at, queryHints });
  f.clock.advance(1_000);
  await inbox.createTurn({ inputId, turnId: "silent", sessionId, workbenchId, createdAt: f.clock.now().toISOString() });
  await inbox.recordTurnProgress("silent", { formalOutputStarted: false, sideEffectStarted: true });
  await inbox.failTurn(inputId, "silent", { reasonCode: "main_turn_data_stalled" });
  await inbox.retry(inputId, { text: "Again" });
  expect((await prior())?.queryHints).toEqual(queryHints);
  f.database.transaction(db => db.prepare(`UPDATE joi_reasoning_projections SET message_json=json_set(message_json,
    '$.queryHints',json_array('untrusted --private','lark-cli im +chat-messages-list')) WHERE session_id=? AND sequence=0`).run(stateId));
  expect((await prior())?.queryHints).toEqual(queryHints);
  f.database.transaction(db => db.prepare("UPDATE joi_reasoning_projections SET message_json='invalid' WHERE session_id=? AND sequence=0").run(stateId));
  expect((await prior())?.queryHints).toBeUndefined();
  expect(execute).toHaveBeenCalledTimes(2);
});
