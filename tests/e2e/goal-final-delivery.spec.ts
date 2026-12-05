import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { JoiGoalCardDto } from "../../src/shared/joi";
import type { GoalResultDto } from "../../src/shared/goal-results";
import { enqueueGoalResultSynthesis } from "../../src/main/infrastructure/persistence/sqlite-goal-result-synthesis.js";
import { waitForDesktopTestReady } from "./locale";

const scenarios = [
  { request: "Synthetic explicit delivery check", answer: "Confirmed explicit delivery is complete.", repair: false },
  { request: "Synthetic empty final delivery check", answer: "Confirmed repaired delivery is complete.", repair: true },
] as const;
const progress = "Synthetic progress before verification.";
const shadowId = "synthetic-shadow-goal";
const shadowAnswer = "The synthetic read result satisfies the declared scope.";

type Block = { type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown>; id: string };

function reply(response: ServerResponse, sequence: number, blocks: Block[]) {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (event: Record<string, unknown>) => response.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
  send({ type: "message_start", message: { id: `synthetic-message-${String(sequence)}`, type: "message", role: "assistant", model: "synthetic-joi", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } });
  for (const [index, block] of blocks.entries()) {
    send({ type: "content_block_start", index, content_block: block.type === "text" ? { type: "text", text: "" } : { type: "tool_use", id: block.id, name: block.name, input: {} } });
    send({ type: "content_block_delta", index, delta: block.type === "text" ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    send({ type: "content_block_stop", index });
  }
  send({ type: "message_delta", delta: { stop_reason: blocks.some(block => block.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  send({ type: "message_stop" });
  response.end();
}

async function startModel() {
  const counts = new Map<string, number>();
  const repairTools: string[] = [];
  const unexpected: string[] = [];
  let sequence = 0;
  let shadowSynthesisCalls = 0;
  let shadowReviewCalls = 0;
  let releaseReview: () => void = () => undefined;
  const reviewGate = new Promise<void>(resolve => { releaseReview = resolve; });
  async function handleRequest(request: IncomingMessage, response: ServerResponse) {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages?: unknown; tools?: { name: string }[] };
      const history = JSON.stringify(body.messages ?? []);
      const scenario = scenarios.find(item => history.includes(item.request));
      sequence++;
      const tool = (name: string, input: Record<string, unknown>): Block => ({ type: "tool_use", name, input, id: `synthetic-tool-${String(sequence)}` });
      if (history.includes(shadowId)) {
        if (history.includes("Harness review: assess")) {
          shadowReviewCalls++;
          await reviewGate;
          reply(response, sequence, [tool("turn_complete", { requirementsRevision: 1, outcome: "MAP_CLEARED", finalOutput: "The review is complete." })]);
        } else if (shadowSynthesisCalls++ === 0) reply(response, sequence, [tool("work_read_result", { resultId: "synthetic-shadow-result" })]);
        else reply(response, sequence, [tool("turn_complete", { requirementsRevision: 1, outcome: "RESULT_SYNTHESIZED", finalOutput: shadowAnswer,
          synthesisState: { version: 1, claims: [{ statement: shadowAnswer, requirementIds: ["scope"], resultIds: ["synthetic-shadow-result"] }], unresolved: [], conflicts: [] } })]);
        return;
      }
      if (scenario === undefined) { reply(response, sequence, [{ type: "text", text: "OK" }]); return; }
      const step = counts.get(scenario.request) ?? 0;
      counts.set(scenario.request, step + 1);
      if (step === 0) reply(response, sequence, [{ type: "text", text: progress }, tool("goal_read_inputs", { sourceRevision: 1 })]);
      else if (step === 1) reply(response, sequence, [tool("goal_update_requirements", {
        expectedRevision: 0, processedSourceRevision: 1, retirements: [], upserts: [{ id: "delivery", kind: "DELIVERABLE", text: scenario.request,
          mandatory: true, scope: "GLOBAL", acceptanceReview: "SYNTHESIS", source: { sourceRevision: 1, quote: scenario.request } }],
      })]);
      else if (step === 2) reply(response, sequence, [tool("turn_complete", { requirementsRevision: 1, outcome: "DIRECT_ANSWER", ...(scenario.repair ? {} : { finalOutput: scenario.answer }) })]);
      else if (scenario.repair && step === 3) reply(response, sequence, []);
      else if (scenario.repair && step === 4) {
        repairTools.push(...(body.tools ?? []).map(item => item.name));
        reply(response, sequence, [{ type: "text", text: scenario.answer }]);
      } else {
        unexpected.push(`unexpected_step_${String(step)}`);
        reply(response, sequence, [{ type: "text", text: "Unexpected synthetic response." }]);
      }
    } catch {
      response.writeHead(500); response.end();
    }
  }
  const server = createServer((request, response) => { void handleRequest(request, response); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("synthetic_model_not_listening");
  return { url: `http://127.0.0.1:${String(address.port)}`, counts, repairTools, unexpected, releaseReview,
    shadowCalls: () => ({ synthesis: shadowSynthesisCalls, review: shadowReviewCalls }),
    close: () => { releaseReview(); server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); } };
}

async function configure(page: Page, baseUrl: string) {
  return page.evaluate(async url => {
    const bridge = window.digitalLifeDesktop;
    if (bridge === undefined) throw new Error("desktop_bridge_missing");
    const grant = await bridge.createBootstrapNonce();
    const origin = (await bridge.getRuntimeInfo()).apiOrigin;
    const bootstrap = await fetch(`${origin}/api/v1/auth/bootstrap`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce: grant.nonce }) });
    if (!bootstrap.ok) throw new Error("bootstrap_failed");
    const { csrfToken } = await bootstrap.json() as { csrfToken: string };
    const post = async (route: string, body: object) => {
      const response = await fetch(`${origin}/api/v1${route}`, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrfToken }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`setup_failed:${route}:${String(response.status)}`);
      return response.status === 204 ? undefined : response.json() as Promise<unknown>;
    };
    await post("/auth/setup", { password: "Disposable delivery check password" });
    const source = await post("/model-sources", { kind: "generic-openai", protocol: "anthropic", accessMode: "custom", displayName: "Synthetic delivery model", modelId: "synthetic-joi", baseUrl: url, apiKey: "disposable-fixture-key", thinkingEffort: "off" }) as { sourceId: string };
    const validated = await post(`/model-sources/${source.sourceId}/validate`, {}) as { status: string; reasonCode?: string };
    if (validated.status !== "READY") throw new Error(`model_validation_failed:${validated.reasonCode ?? "unknown"}`);
    const workbench = await post("/workbenches", { name: "Synthetic delivery", personaSummary: "Return the confirmed result", projectLabel: "Synthetic checks", scopeSummary: "Disposable local verification" }) as { workbenchId: string };
    const partner = await post("/partners", { kind: "local-pi", displayName: "Synthetic evidence partner", capabilities: [], skills: [], tools: [] }) as { partnerRevisionId: string };
    return { workbenchId: workbench.workbenchId, partnerRevisionId: partner.partnerRevisionId };
  }, baseUrl);
}

async function submit(page: Page, text: string, workbenchId: string) {
  return page.evaluate(async input => {
    const bridge = window.digitalLifeDesktop;
    if (bridge === undefined) throw new Error("desktop_bridge_missing");
    const nonce = await bridge.createBootstrapNonce();
    const bootstrap = await fetch("/api/v1/auth/bootstrap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce: nonce.nonce }) });
    const { csrfToken } = await bootstrap.json() as { csrfToken: string };
    const response = await fetch("/api/v1/joi/messages", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrfToken, "idempotency-key": input.text }, body: JSON.stringify(input) });
    if (response.status !== 202) throw new Error(`goal_not_accepted:${String(response.status)}`);
    return (await response.json() as { inputId: string }).inputId;
  }, { text, workbenchId });
}

test("the actual desktop runtime delivers explicit and repaired answers, not tool progress", async () => {
  test.setTimeout(120_000);
  const model = await startModel();
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } })
    .catch(async (error: unknown) => { await model.close(); throw error; });
  try {
    expect(await application.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await application.firstWindow({ timeout: 60_000 });
    await waitForDesktopTestReady(page);
    const { workbenchId } = await configure(page, model.url);
    await page.reload();
    for (const scenario of scenarios) {
      const id = await submit(page, scenario.request, workbenchId);
      await expect.poll(async () => page.evaluate(async goalId => {
        const feed = await (await fetch("/api/v1/joi/home-feed")).json() as { goals: JoiGoalCardDto[] };
        const goal = feed.goals.find(item => item.goalId === goalId);
        return { status: goal?.status, answer: goal?.completionSummary };
      }, id), { timeout: 40_000 }).toEqual({ status: "COMPLETED", answer: scenario.answer });
      const body = await page.evaluate(async goalId => {
        const history = await (await fetch(`/api/v1/joi/goals/${goalId}/results`)).json() as { items: { resultId: string }[] };
        const resultId = history.items[0]?.resultId;
        if (resultId === undefined) throw new Error("history_result_missing");
        return (await (await fetch(`/api/v1/joi/goals/${goalId}/results/${resultId}`)).json() as GoalResultDto).body;
      }, id);
      expect(body).toBe(scenario.answer);
      expect(body).not.toContain(progress);
      expect(model.counts.get(scenario.request)).toBe(scenario.repair ? 5 : 3);
      await expect(page.locator(".joi-goal-result-preview").filter({ hasText: scenario.answer })).toBeVisible({ timeout: 15_000 });
    }
    expect(model.repairTools).toContain("goal_read_inputs");
    expect(model.repairTools).not.toContain("turn_complete");
    expect(model.repairTools).not.toContain("work_dispatch");
    expect(model.unexpected).toEqual([]);
  } finally { try { await application.close(); } finally { await model.close(); } }
});

/** Only preconditions are seeded; synthesis, delivery, candidate evaluation and review run in the real Worker. */
function seedReadEvidence(database: DatabaseSync, workbenchId: string, partnerRevisionId: string, acceptanceReview: "SYNTHESIS" | "USER_APPROVAL" = "SYNTHESIS") {
  const now = new Date().toISOString();
  const body = "Check the current synthetic scope";
  database.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
  try {
    database.prepare("INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES (?,?,?,'CONSUMED',?,?,?)")
      .run(shadowId, shadowId, body, workbenchId, now, now);
    database.prepare("INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES ('shadow-original',?,?,'shadow-original-session','COMPLETED',?,?)")
      .run(shadowId, workbenchId, now, now);
    database.prepare("INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at) VALUES ('shadow-plan','shadow-original','{}','[]',?)").run(now);
    database.prepare("INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES ('shadow-work',?,?,'Read synthetic evidence','{}','READ','COMPLETED',?,?)").run(workbenchId, shadowId, now, now);
    database.prepare("INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at) VALUES ('shadow-attempt','shadow-plan','shadow-work',?,1,'shadow-action','COMPLETED',?,?)").run(partnerRevisionId, now, now);
    database.prepare("INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,requirements_revision,requirement_ids_json,created_at,updated_at) VALUES ('shadow-run','shadow-attempt','shadow-action',?,'shadow-work',?,'LOCAL_PI','shadow-external','COMPLETED',1,'[\"scope\"]',?,?)").run(workbenchId, partnerRevisionId, now, now);
    database.prepare("INSERT INTO work_result_bodies(body_ref,body,created_at) VALUES ('shadow-body','The entire synthetic scope was checked successfully.',?)").run(now);
    database.prepare("INSERT INTO work_results(result_id,run_id,action_id,workbench_id,work_id,partner_revision_id,status,summary,body_ref,artifacts_json,is_late,is_authoritative,created_at) VALUES ('synthetic-shadow-result','shadow-run','shadow-action',?,'shadow-work',?,'COMPLETED','Synthetic read succeeded','shadow-body','[]',0,1,?)").run(workbenchId, partnerRevisionId, now);
    database.prepare("INSERT INTO work_result_verifications(result_id,status,created_at) VALUES ('synthetic-shadow-result','PASSED',?)").run(now);
    database.prepare("INSERT INTO partner_result_events(event_id,run_id,workbench_id,work_id,partner_revision_id,status,created_at) VALUES ('shadow-event','shadow-run',?,'shadow-work',?,'COMPLETED',?)").run(workbenchId, partnerRevisionId, now);
    database.prepare("INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES (?,1,0,?)").run(shadowId, now);
    database.prepare("INSERT INTO joi_goal_result_members(original_input_id,event_id,revision) VALUES (?,'shadow-event',1)").run(shadowId);
    database.prepare("INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars,read_offset) VALUES (?,1,'USER',?,?,?)").run(shadowId, body, body.length, body.length);
    database.prepare("INSERT INTO joi_goal_requirements(goal_input_id,workbench_id,revision,processed_source_revision) VALUES (?,?,1,1)").run(shadowId, workbenchId);
    database.prepare("INSERT INTO joi_goal_requirement_snapshots(goal_input_id,revision,requirements_json) VALUES (?,1,?)").run(shadowId, JSON.stringify([
      { id: "scope", kind: "DELIVERABLE", text: body, mandatory: true, scope: "SCOPED", acceptanceReview, source: { sourceRevision: 1, start: 0, end: body.length } },
    ]));
    database.prepare("INSERT OR IGNORE INTO joi_goal_liveness(goal_input_id,epoch_started_at,updated_at) VALUES (?,?,?)").run(shadowId, now, now);
    database.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS' WHERE goal_input_id=?").run(shadowId);
    if (enqueueGoalResultSynthesis(database, shadowId, workbenchId, now) === null) throw new Error("synthetic_synthesis_not_admitted");
    database.exec("COMMIT");
  } catch (error) { database.exec("ROLLBACK"); throw error; }
}

test("the default desktop exposes the current result and requires an explicit approval before completing", async () => {
  test.setTimeout(120_000);
  const model = await startModel();
  model.releaseReview();
  const env = { ...process.env, JOI_TEST: "1" };
  const application = await electron.launch({ args: ["."], env })
    .catch(async (error: unknown) => { await model.close(); throw error; });
  try {
    const userData = await application.evaluate(({ app }) => app.getPath("userData"));
    expect(userData).toContain("joi-e2e");
    const page = await application.firstWindow({ timeout: 60_000 });
    await waitForDesktopTestReady(page);
    const { workbenchId, partnerRevisionId } = await configure(page, model.url);
    await page.reload();
    const database = new DatabaseSync(path.join(userData, "runtime.sqlite"));
    try {
      seedReadEvidence(database, workbenchId, partnerRevisionId, "USER_APPROVAL");
      const readGoal = () => page.evaluate(async id => {
        const feed = await (await fetch("/api/v1/joi/home-feed")).json() as { goals: JoiGoalCardDto[] };
        return feed.goals.find(item => item.goalId === id);
      }, shadowId);
      await expect.poll(async () => (await readGoal())?.questions?.some(question => question.status === "ACTIVE"), { timeout: 40_000 }).toBe(true);
      expect((await readGoal())?.status).not.toBe("COMPLETED");
      expect((await readGoal())?.completionSummary).toBe(shadowAnswer);
      expect(database.prepare("SELECT status FROM joi_harness_maps WHERE goal_input_id=?").get(shadowId)?.status).toBe("ACTIVE");
      const card = page.locator(".user-question-form").filter({ has: page.getByRole("radio", { name: "批准当前结果 / Approve" }) }).first();
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect(page.locator(".joi-goal-result-preview").filter({ hasText: shadowAnswer })).toBeVisible();
      await card.getByRole("radio", { name: "批准当前结果 / Approve" }).check();
      await card.locator("button[type=submit]").click();
      await expect.poll(async () => (await readGoal())?.status, { timeout: 30_000 }).toBe("COMPLETED");
      expect(database.prepare("SELECT json_extract(payload_json,'$.answer.source') AS source,json_extract(payload_json,'$.answer.selectedOptionIds[0]') AS selection FROM user_questions WHERE scope_id=?").get(shadowId))
        .toEqual({ source: "USER", selection: "approve" });
      expect(database.prepare("SELECT COUNT(*) AS n FROM work_items WHERE input_id=?").get(shadowId)?.n).toBe(1);
    } finally { database.close(); }
  } finally { try { await application.close(); } finally { await model.close(); } }
});

test("the default desktop policy settles the same verified read snapshot without model review", async () => {
  test.setTimeout(120_000);
  const model = await startModel();
  const env = { ...process.env, JOI_TEST: "1" };
  const application = await electron.launch({ args: ["."], env })
    .catch(async (error: unknown) => { await model.close(); throw error; });
  try {
    const userData = await application.evaluate(({ app }) => app.getPath("userData"));
    expect(userData).toContain("joi-e2e");
    const page = await application.firstWindow({ timeout: 60_000 });
    await waitForDesktopTestReady(page);
    const { workbenchId, partnerRevisionId } = await configure(page, model.url);
    await page.reload();
    const database = new DatabaseSync(path.join(userData, "runtime.sqlite"));
    try {
      seedReadEvidence(database, workbenchId, partnerRevisionId);
      const readDecision = () => database.prepare("SELECT mode,candidate,action FROM joi_goal_completion_decisions WHERE goal_input_id=?").get(shadowId);
      await expect.poll(readDecision, { timeout: 40_000 }).not.toBeUndefined();
      expect(readDecision()).toEqual({ mode: "enforce", candidate: "FINALIZE", action: "FINALIZED" });
      await expect.poll(async () => page.evaluate(async goalId => {
        const feed = await (await fetch("/api/v1/joi/home-feed")).json() as { goals: JoiGoalCardDto[] };
        const goal = feed.goals.find(item => item.goalId === goalId);
        return { status: goal?.status, summary: goal?.completionSummary };
      }, shadowId), { timeout: 20_000 }).toEqual({ status: "COMPLETED", summary: shadowAnswer });
      expect(model.shadowCalls()).toEqual({ synthesis: 2, review: 0 });
      expect(database.prepare("SELECT COUNT(*) AS n FROM work_items WHERE input_id=?").get(shadowId)?.n).toBe(1);
      expect(database.prepare("SELECT COUNT(*) AS n FROM joi_inbox_messages WHERE goal_input_id=? AND input_id LIKE 'joi_harness_review:%'").get(shadowId)?.n).toBe(0);
    } finally { database.close(); }
  } finally { model.releaseReview(); try { await application.close(); } finally { await model.close(); } }
});
