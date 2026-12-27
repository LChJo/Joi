import {reply,configure,connectModel,type Block} from "./desktop-model";
import { readFile } from "node:fs/promises";
import { feature } from "./desktop-helpers";
import type { DesktopChatDto } from "../../src/shared/desktop-chat";
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { JoiGoalCardDto } from "../../src/shared/joi";
import type { GoalResultDto } from "../../src/shared/goal-results";
import { enqueueGoalResultSynthesis } from "../../src/main/infrastructure/persistence/sqlite-goal-result-synthesis.js";
import { setDesktopTestLocale, waitForDesktopTestReady } from "./locale";

const scenarios = [
  { request: "Synthetic explicit delivery check", answer: "Confirmed explicit delivery is complete.", repair: false },
  { request: "Synthetic empty final delivery check", answer: "Confirmed repaired delivery is complete.", repair: true },
] as const;
const separateRequest="请分别交付，写周刊开头，设计封面构图。不对外发送。";
const parts=[{request:"写周刊开头",answer:"开头从一次三人接力写稿讲起。",repair:false},{request:"设计封面构图",answer:"封面用一页纸连接三位作者。",repair:false}] as const;
const progress = "Synthetic progress before verification.";
const shadowId = "synthetic-shadow-goal";
const shadowAnswer = "The synthetic read result satisfies the declared scope.";

async function startModel(beforeFirstRequest?: () => Promise<void>) {
  const counts = new Map<string, number>();
  const channel={group:"",creates:0,asks:0};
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
      const scenario = scenarios.find(item => history.includes(item.request)) ?? parts.find(item=>history.replaceAll(separateRequest,"").includes(item.request));
      sequence++;
      const tool = (name: string, input: Record<string, unknown>): Block => ({ type: "tool_use", name, input, id: `synthetic-tool-${String(sequence)}` });
      if(body.tools?.some(t=>t.name==="create_group")){
        if(history.includes(separateRequest)){
          reply(response,sequence,[tool("start_task",{workbenchId:channel.group,taskTitle:"周刊",
            deliverables:parts.map((item,i)=>({taskTitle:i?"封面构图":"周刊开头",excerpt:item.request}))})]);
        }else if(history.includes("Synthetic explicit delivery check")){
          channel.asks++;
          reply(response,sequence,[tool("ask_user",{text:"这次准备给哪些读者？",taskTitle:"读者提纲",options:["编辑","读者"],workbenchId:channel.group})]);
        }else if(history.includes("新建一个群") || body.tools.length===1){
          channel.creates++;
          reply(response,sequence,[tool("create_group",{groupTitle:body.tools.length===1?"编辑部样刊":"采访组",scope:"编辑安排",partnerIds:["scenario_starter_lime"]})]);
        }else reply(response,sequence,[tool("reply",{text:"可以先确定读者。"})]);
        return;
      }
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
      if (step === 0) await beforeFirstRequest?.();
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
  return { url: `http://127.0.0.1:${String(address.port)}`, counts,channel, repairTools, unexpected, releaseReview,
    shadowCalls: () => ({ synthesis: shadowSynthesisCalls, review: shadowReviewCalls }),
    close: () => { releaseReview(); server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); } };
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

test("J19 committed input reaches Pi and updates live progress with independent avatar motion", async () => {
  test.setTimeout(90_000);
  const pending = Promise.withResolvers<undefined>();
  let requestedAt = 0;
  const model = await startModel(() => {
    requestedAt = Date.now();
    return pending.promise;
  });
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } })
    .catch(async (error: unknown) => { await model.close(); throw error; });
  try {
    const userData = await app.evaluate(({ app }) => app.getPath("userData"));
    expect(userData).toContain("joi-e2e");
    const page = await app.firstWindow({ timeout: 60_000 });
    await setDesktopTestLocale(page, "zh-CN");
    await waitForDesktopTestReady(page);
    const { workbenchId } = await configure(page, model.url);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator("#groups .group").filter({ hasText: "Synthetic delivery" }).click();
    const goalId = await submit(page, scenarios[0].request, workbenchId);
    await expect.poll(() => requestedAt).toBeGreaterThan(0);
    const events = (await readFile(path.join(userData, "diagnostics", "joi-flow.jsonl"), "utf8")).trim().split(/\r?\n/u)
      .map(line => JSON.parse(line) as Record<string, unknown>).filter(row => row.inputId === goalId);
    const accepted = events.find(row => row.event === "joi.input.accepted");
    const queued = events.find(row => row.event === "joi.task.input_started");
    const started = events.find(row => row.event === "joi.turn.started");
    expect(queued?.queueAgeMs).toEqual(expect.any(Number));
    expect(started?.sourceSelectMs).toEqual(expect.any(Number));
    expect(accepted?.at).toEqual(expect.any(String));
    console.log("Joi isolated start (ms)", { wake: queued?.wake, queue: queued?.queueAgeMs, read: started?.readMs,
      route: started?.routeMs, requirements: started?.requirementsMs, selection: started?.sourceSelectMs,
      commit: started?.turnCommitMs, toLocalModel: requestedAt - Date.parse(String(accepted?.at)) });
    const activity = page.locator("#stream .joi-activity");
    await expect(activity).toContainText("等待模型响应");
    await expect(activity).toContainText("最近更新");
    const eye = page.locator("#stream .joi-turn .thinking .open-eye").first();
    const gaze = page.locator("#stream .joi-turn .thinking .joi-gaze").first();
    await expect(eye).toHaveCSS("animation-name", "none");
    const choose = async (mode: string) => {
      await feature(page, "设置");
      await page.getByRole("tab", { name: "版本与外观" }).click();
      await page.getByRole("group", { name: "Joi 头像动画" }).getByRole("button", { name: mode, exact: true }).click();
      await page.getByRole("button", { name: "返回聊天", exact: true }).click();
      await expect(activity).toContainText("等待模型响应");
    };
    await choose("开启");
    await expect(eye).toHaveCSS("animation-name", "joi-blink");
    await expect(eye).toHaveCSS("animation-duration", "4.6s");
    await expect(gaze).toHaveCSS("animation-iteration-count", "infinite");
    await expect(gaze).toHaveCSS("animation-duration", "2.8s");
    await expect(page.locator(".activity-dots i").first()).toHaveCSS("animation-name", "none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await choose("关闭");
    await expect(eye).toHaveCSS("animation-name", "none");
    await expect(gaze).toHaveCSS("animation-name", "none");
    await choose("跟随系统");
    await expect(gaze).toHaveCSS("animation-name", "joi-look");
    pending.resolve(undefined);
    await expect(page.locator("#stream .result-copy")).toContainText(scenarios[0].answer, { timeout: 30_000 });
    await expect(activity).toHaveCount(0);
  } finally {
    pending.resolve(undefined);
    try { await app.close(); } finally { await model.close(); }
  }
});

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
    await waitForDesktopTestReady(page);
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
      const receipt=page.locator(".home-report").filter({hasText:scenario.answer});
      await expect(receipt).toBeVisible({timeout:15_000});
      await receipt.locator(".flow-result").click();
      await expect(page.locator(".desk-report")).toContainText(scenario.answer);
      await page.keyboard.press("Escape");
      await expect(page.locator(".desk-report")).toHaveCount(0);
      await receipt.locator(".receipt-head").click();
      await expect(page.locator(".group-turn .result-copy").filter({hasText:scenario.answer})).toBeVisible();
      await page.locator(".pinned").click();
      await expect(receipt).toHaveCount(1);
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
      await page.locator("#rail .group-item .group").filter({hasText:"Synthetic delivery"}).click();
      const card = page.locator(".user-question-form").filter({ has: page.getByRole("radio", { name: "批准当前结果 / Approve" }) }).first();
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect(page.locator(".desk-question")).toContainText(shadowAnswer);
      expect(database.prepare("SELECT count(*) AS total, count(CASE WHEN source_key LIKE 'turn:%' THEN 1 END) AS direct FROM joi_goal_result_history WHERE goal_input_id=?").get(shadowId)).toEqual({total:0,direct:0});
      await expect(page.locator(".group-turn .flow-result")).toHaveCount(0);
      await page.screenshot({path:"tmp/desktop-review/desktop-approval.png",animations:"disabled"});
      await card.getByRole("radio", { name: "批准当前结果 / Approve" }).check();
      await card.locator("button[type=submit]").click();
      await expect.poll(async () => (await readGoal())?.status, { timeout: 30_000 }).toBe("COMPLETED");
      expect(database.prepare("SELECT json_extract(payload_json,'$.answer.source') AS source,json_extract(payload_json,'$.answer.selectedOptionIds[0]') AS selection FROM user_questions WHERE scope_id=?").get(shadowId))
        .toEqual({ source: "USER", selection: "approve" });
      expect(database.prepare("SELECT COUNT(*) AS n FROM work_items WHERE input_id=?").get(shadowId)?.n).toBe(1);
      expect(database.prepare("SELECT COUNT(*) AS n FROM joi_goal_result_history WHERE goal_input_id=?").get(shadowId)?.n).toBe(1);
      await expect(page.locator(".group-turn .flow-result")).toHaveCount(1);
      await page.setViewportSize({ width: 1040, height: 780 });
      await page.locator(".group-turn .flow-result").click();
      await expect(page.locator(".desk-report")).toContainText(shadowAnswer);
      const backdrop = page.locator("#shell .backdrop");
      await expect(backdrop).toBeVisible();
      await page.locator("#drawer .drawer-head").getByRole("button", { name: /^(关闭|Close)$/u }).click();
      await expect(backdrop).toBeHidden();
      await expect(page.locator(".desk-report")).toHaveCount(0);
      await page.locator(".pinned").click();
      await expect(page.locator(".home-report")).toHaveCount(1);
      await page.locator(".home-report .flow-result").click();
      await expect(page.locator(".desk-report")).toContainText(shadowAnswer);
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

test("J02 J13–15 J18 J28 creates groups through both model paths, then answers a bound home question and opens its result in both feeds",async()=>{
  test.setTimeout(105_000);
  const model=await startModel();
  const app=await electron.launch({args:["."],env:{...process.env,JOI_TEST:"1"}})
    .catch(async(error:unknown)=>{await model.close();throw error;});
  try{
    const page=await app.firstWindow({timeout:60_000});
    page.setDefaultTimeout(12_000);
    await setDesktopTestLocale(page,"zh-CN");
    await waitForDesktopTestReady(page);
    await connectModel(page,model.url);
    await page.reload();
    await page.setViewportSize({width:1440,height:920});
    const input=page.locator("#text");
    const send=async(text:string)=>{await input.fill(text);await input.press("Enter");};
    const state=()=>page.evaluate(async()=>{
      const snapshot=await (await fetch("/api/v1/desktop-chat")).json() as DesktopChatDto;
      return {groups:snapshot.groups.map(group=>({id:group.workbenchId,name:group.name})),
        goals:snapshot.goals.map(goal=>({group:goal.workbenchId,title:goal.title})),
        receipts:snapshot.messages.map(item=>item.kind)};
    });
    await page.locator(".start-chat").click();
    await send("整理本周样刊，对照来稿和选题。");
    await expect(page.locator(".room-title")).toContainText("编辑部样刊");
    expect((await state()).receipts).toEqual([]);
    await send("帮我新建一个群，专门做采访");
    const receipt=page.locator(".receipt-head").filter({hasText:"采访组"});
    await expect(receipt).toBeVisible();
    await expect(page.locator(".room-title")).toContainText("编辑部样刊");
    await receipt.click();
    await expect(page.locator(".room-title")).toContainText("采访组");
    const created=await state();
    expect(created.groups.map(group=>group.name).sort()).toEqual(["采访组","编辑部样刊"].sort());
    expect(created.goals).toHaveLength(0);
    expect(created.receipts).toEqual(["created"]);
    model.channel.group=created.groups.find(g=>g.name==="采访组")?.id??"";
    expect(model.channel.group).not.toBe("");
    await page.locator(".pinned").click();
    await send("选题前先想什么？");
    await expect(page.locator(".home-turn").filter({hasText:"可以先确定读者。"})).toBeVisible();
    await send(scenarios[0].request);
    const card=page.locator(".joi-question");
    await expect(card).toContainText("采访组");
    await card.getByRole("button",{name:"编辑"}).click();
    await card.locator("textarea").fill("保留采访主题");
    await input.fill("另外的草稿");
    await page.screenshot({path:"tmp/desktop-review/desktop-ask.png",animations:"disabled"});
    await card.getByRole("button",{name:"回答并继续"}).click();
    await expect(input).toHaveValue("另外的草稿");
    await expect(card).toHaveCount(0);
    await expect(page.locator(".home-report")).toContainText(scenarios[0].answer,{timeout:40_000});
    expect(model.channel).toMatchObject({creates:2,asks:1});
    const snapshot=await state();
    expect(snapshot.goals).toEqual([{group:model.channel.group,title:"读者提纲"}]);
    expect(snapshot.receipts).toEqual(["created","reply","ask","dispatched"]);
    await page.screenshot({path:"tmp/desktop-review/desktop-receipt.png",animations:"disabled"});
    await page.locator(".home-report .receipt-head").click();
    await expect(page.locator(".room-title")).toContainText("采访组");
    await expect(page.locator(".group-turn .result-copy")).toHaveText(scenarios[0].answer);
    await expect(page.locator(".group-turn").filter({hasText:"保留采访主题"})).toHaveCount(1);
    await page.locator(".group-turn .flow-result").click();
    await expect(page.locator(".desk-report")).toContainText(scenarios[0].answer);
    await page.screenshot({path:"tmp/desktop-review/desktop-report.png",animations:"disabled"});
    await page.locator(".desk-report").getByRole("button",{name:"回到对话",exact:true}).click();
    await expect(page.locator(".desk-report")).toHaveCount(0);
    await page.locator(".pinned").click();
    await expect(input).toHaveValue("另外的草稿");
    await send(separateRequest);
    const tasks=page.locator(".receipt").filter({hasText:"封面构图"}).filter({hasText:"周刊开头"});
    await expect(tasks.locator(".receipt-row")).toHaveCount(2);
    await expect(page.locator(".mine").filter({hasText:separateRequest})).toHaveCount(1);
    await page.screenshot({path:"tmp/desktop-review/desktop-parallel.png",animations:"disabled"});
    for(const part of parts)await expect(page.locator(".home-report").filter({hasText:part.answer})).toHaveCount(1,{timeout:40_000});
    await tasks.locator(".receipt-row").last().click();
    await expect(page.getByRole("tab",{name:/封面构图/u})).toHaveAttribute("aria-selected","true");
    await expect(page.locator(".group-turn .result-copy")).toHaveText(parts[1].answer);
    await expect(page.locator(".group-turn").filter({hasText:parts[0].answer})).toHaveCount(0);
  }finally{try{await app.close();}finally{await model.close();}}
});
