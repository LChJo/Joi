import { _electron as electron, expect, test } from "@playwright/test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setDesktopTestLocale, waitForDesktopTestReady } from "./locale";
import { reply, startReply, connectModel, type Block } from "./desktop-model";

const editorial = "scenario_starter_lime";
const article = {
  request: "给城市漫步周刊写一段开头。",
  task: "周刊开头",
  work: "写周刊开头",
  answer: "跟着老周的镜头，走进这座城的清晨。",
};
const guide = {
  request: "给采访专栏准备一条采访提问。",
  task: "采访提纲",
  work: "拟采访提问",
  answer: "你第一次带着相机走进这条街，拍下了什么？",
};
const guideDelivery = [
  guide.answer,
  "",
  "### 采访准备清单",
  "",
  "| 顺序 | 备选素材 | 拍摄地点 | 核对日期 | 负责人 | 素材编号 |",
  "| ---: | --- | --- | --- | --- | --- |",
  ...Array.from({ length: 18 }, (_, i) =>
    "| " + String(i + 1) + " | 清晨街道取景 | 街角咖啡馆 | 2026-12-31 | 小墨 | " + String(9012400100 + i) + " |"),
  "",
  "**保留受访者的原话。**",
].join("\n");
const extra = "如果素材合适，优先从老周的镜头写起。";
const liveText = "看完了三位受访者的故事，正在整理第一段。";

async function startEditorialModel(db: () => DatabaseSync) {
  const resume = Promise.withResolvers<undefined>();
  let sequence = 0;
  const turns = new Map<string, number>();
  const deliveries: boolean[] = [];
  const actions: string[] = [];
  async function handle(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      system?: unknown;
      messages?: unknown[];
      tools?: { name: string }[];
    };
    const history = JSON.stringify(body.messages ?? []);
    const tools = new Set((body.tools ?? []).map((t) => t.name));
    const order = ++sequence;
    const match = (entry: typeof guide) => {
      if (history.includes(entry.request)) return true;
      const work = db().prepare("SELECT input_id,work_id FROM work_items WHERE title=?").get(entry.work);
      return (
        !!work &&
        (history.includes(String(work.input_id)) || history.includes(String(work.work_id)) || history.includes(entry.work))
      );
    };
    const scenario = order === 1 ? undefined : match(guide) ? guide : match(article) ? article : undefined;
    const call = (name: string, input: Record<string, unknown>) => {
      actions.push(name);
      const block: Block = { type: "tool_use", name, input, id: "test-action-" + String(order) };
      reply(response, order, [block]);
    };
    if (tools.has("create_group"))
      return call("create_group", { groupTitle: "周刊编辑", scope: "撰稿与采访", partnerIds: [editorial] });
    if (tools.has("title")) return call("title", { taskTitle: scenario?.task ?? article.task });
    const next = (key: string) => {
      const n = turns.get(key) ?? 0;
      turns.set(key, n + 1);
      return n;
    };
    const revision = scenario === article && turns.has("reviewed") ? 2 : 1;
    if (tools.has("goal_review_interjections") && history.includes("[joi interjection inspection]")) {
      const index = next("inspection");
      if (index === 0) return call("work_inspect_goal", {});
      if (index === 1) return call("goal_read_inputs", { sourceRevision: 2, offset: 0 });
      if (index === 2)
        return call("goal_update_requirements", {
          expectedRevision: 1,
          processedSourceRevision: 2,
          retirements: [],
          upserts: [
            {
              id: "angle",
              kind: "PREFERENCE",
              mandatory: false,
              scope: "GLOBAL",
              goalImpact: "CONTINUING_PREFERENCE",
              text: extra,
              source: { sourceRevision: 2, quote: extra },
            },
          ],
        });
      if (index === 3) {
        turns.set("reviewed", 1);
        return call("goal_review_interjections", {
          cutoffSourceRevision: 2,
          requirementsRevision: 2,
          disposition: "NO_CHANGE",
          rationale: "开头已采用老周的视角，与补充要求一致。",
        });
      }
      reply(response, order, [{ type: "text", text: "已经核对开头。" }]);
      return;
    }
    if (scenario && history.includes("Harness review: assess"))
      return call("turn_complete", { requirementsRevision: revision, outcome: "MAP_CLEARED", finalOutput: "已核对交付。" });
    if (scenario && (tools.has("goal_read_inputs") || tools.has("work_dispatch") || tools.has("turn_complete"))) {
      let n = next(scenario.task);
      if (n === 0 && JSON.stringify(body.system ?? "").includes("Host receipt: complete initial user source")) {
        actions.push("initial-source-supplied");
        n = next(scenario.task);
      }
      if (n === 0) return call("goal_read_inputs", { sourceRevision: 1 });
      if (n === 1)
        return call("goal_update_requirements", {
          expectedRevision: 0,
          processedSourceRevision: 1,
          retirements: [],
          upserts: [
            {
              id: "delivery",
              kind: "DELIVERABLE",
              text: scenario.request,
              mandatory: true,
              scope: "GLOBAL",
              acceptanceReview: "SYNTHESIS",
              source: { sourceRevision: 1, quote: scenario.request },
            },
          ],
        });
      if (n === 2)
        return call("work_dispatch", {
          requirementsRevision: 1,
          work: [
            {
              key: "draft",
              title: scenario.work,
              partnerId: editorial,
              instructions: scenario.request,
              accessMode: "READ",
              executionNeeds: [],
              acceptanceChecks: [{ kind: "BODY_PRESENT" }],
              requirementIds: ["delivery"],
            },
          ],
        });
      const resultId = db()
        .prepare(
          "SELECT r.result_id FROM work_results r JOIN work_items w ON w.work_id=r.work_id WHERE w.title=? AND r.is_authoritative=1 AND r.is_late=0",
        )
        .get(scenario.work)?.result_id;
      if (resultId && next("evidence" + scenario.task) === 0) {
        if (JSON.stringify(body.system ?? "").includes("Only evidence and completion tools")) actions.push("evidence-only");
        return call("work_read_result", { resultId });
      }
      if (resultId)
        return call("turn_complete", {
          requirementsRevision: revision,
          outcome: "RESULT_SYNTHESIZED",
          finalOutput: scenario.answer,
          synthesisState: {
            version: 1,
            claims: [{ statement: scenario.answer, requirementIds: ["delivery"], resultIds: [resultId] }],
            unresolved: [],
            conflicts: [],
          },
        });
      actions.push("arranged");
      reply(response, order, [{ type: "text", text: "小墨正在准备。" }]);
      return;
    }
    if (scenario) {
      if (scenario === article && !next("writing")) {
        actions.push("writing");
        const finish = startReply(response, order, [{ type: "text", text: liveText }]);
        await resume.promise;
        finish();
        return;
      }
      deliveries.push(history.includes(extra));
      actions.push(scenario === article ? "article" : "guide");
      reply(response, order, [{ type: "text", text: scenario === guide ? guideDelivery : scenario.answer }]);
      return;
    }
    actions.push(
      order === 1 ? "validation" : tools.has("turn_complete") ? "final" : tools.has("work_read_result") ? "synthesis" : "other",
    );
    reply(response, order, [{ type: "text", text: "OK" }]);
  }
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      actions.push("model-handler-failed");
      res.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing_test_model");
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    actions,
    deliveries,
    resume: () => resume.resolve(undefined),
    close: () => {
      resume.resolve(undefined);
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("J04 J16 J20 J21 J22 the same editor finishes B in the desktop while A is still streaming with a targeted message", async () => {
  test.setTimeout(120000);
  let store: DatabaseSync | undefined;
  const model = await startEditorialModel(() => {
    if (!store) throw new Error("missing_test_store");
    return store;
  });
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } }).catch(async (error: unknown) => {
    await model.close();
    throw error;
  });
  try {
    const userData = await app.evaluate(({ app }) => app.getPath("userData"));
    expect(userData).toContain("joi-e2e");
    const page = await app.firstWindow({ timeout: 60000 });
    await setDesktopTestLocale(page, "zh-CN");
    await waitForDesktopTestReady(page);
    await connectModel(page, model.url);
    const db = (store = new DatabaseSync(path.join(userData, "runtime.sqlite"), { readOnly: true }));
    await page.reload();
    await page.setViewportSize({ width: 1440, height: 920 });
    const input = page.locator("#text");
    const send = async (text: string) => {
      await input.fill(text);
      await input.press("Enter");
    };
    const card = page.locator(".agent-progress");
    const dispatch = page.locator("#stream .group-turn").filter({ hasText: "本次任务分工" });
    const capture = async (name: string) =>
      page.screenshot({ path: "tmp/desktop-review/desktop-" + name + ".png", animations: "disabled" });
    await expect(page.locator(".first-home")).toBeVisible();
    await expect(page.locator("#rail .group-item")).toHaveCount(0);
    await page.locator(".start-chat").click();
    await send("让小墨写稿和做采访。");
    await expect(page.locator(".room-title")).toContainText("周刊编辑");
    await send(article.request);
    await expect(card.locator(".live-preview")).toContainText(liveText, { timeout: 30000 });
    await expect(dispatch).toContainText("小墨负责写周刊开头。");
    await card.locator(".live-preview").click();
    await expect(page.locator("#drawer")).toContainText(liveText);
    await expect(page.locator("#drawer")).not.toContainText("Use current user authorization");
    await capture("editor");
    await card.locator(".agent-at").click();
    await expect(page.locator(".mention-tag")).toContainText("小墨");
    await send(extra);
    await expect(page.locator(".exchange")).toContainText(extra);
    await page.locator(".desk-composer").getByRole("button", { name: "新任务" }).click();
    await send(guide.request);
    await expect(page.locator(".flow-tab")).toHaveCount(2);
    await expect(card.locator(".agent-conclusion")).toBeVisible({ timeout: 35000 });
    await expect(card).toContainText(guide.answer);
    await expect(dispatch).toContainText("小墨负责拟采访提问。");
    await expect(page.locator(".group-turn .flow-result")).toBeVisible({ timeout: 35000 });
    await capture("editor-parallel");
    await page.route("**/desktop-chat/tasks/*/conclusions/*", route => route.fulfill({ status: 404 }));
    await card.locator(".agent-conclusion").click();
    const conclusion = page.locator("#drawer .member-conclusion");
    await expect(conclusion.getByRole("heading", { name: "采访准备清单" })).toBeVisible();
    await expect(conclusion.locator("tbody tr")).toHaveCount(18);
    await expect(conclusion.locator("strong")).toHaveText("保留受访者的原话。");
    await expect(conclusion).not.toContainText(article.answer);
    await expect(conclusion).not.toContainText(liveText);
    await capture("member-delivery");
    await conclusion.getByRole("button", { name: "逐条查看" }).click();
    const last = conclusion.locator(".md-table-rows li").last();
    await last.locator("summary").click();
    await expect(last.locator("dd").last()).toHaveText("9012400117");
    await conclusion.getByRole("button", { name: "放大表格" }).click();
    const enlarged = page.locator("dialog.md-table-dialog[open]");
    await expect(enlarged.locator("tbody tr").last()).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(enlarged).toHaveCount(0);
    await expect(last.locator("dd").last()).toBeVisible();
    const statuses = () =>
      db
        .prepare("SELECT status FROM work_items WHERE title IN (?,?) ORDER BY created_at")
        .all(article.work, guide.work)
        .map((row) => row.status);
    expect(statuses()).toEqual(["RUNNING", "COMPLETED"]);
    expect(model.deliveries).toEqual([false]);
    await page.getByRole("tab", { name: article.task }).click();
    await expect(page.locator(".exchange")).toContainText(extra);
    await expect(card).toContainText(liveText);
    model.resume();
    await expect(card.locator(".agent-conclusion")).toBeVisible({ timeout: 35000 });
    expect(model.deliveries).toEqual([false, true]);
    expect(db.prepare("SELECT count(*) AS n FROM desktop_interjection_targets WHERE delivery='RECEIVED'").get()?.n).toBe(1);
    await page.mouse.move(1, 1);
    await expect(card.locator(".discussion-toggle")).toBeVisible({ timeout: 30000 });
    await card.locator(".discussion-toggle").click();
    await expect(card.locator(".discussion-log")).toContainText(extra);
    await expect(page.locator(".group-turn .flow-result")).toBeVisible({ timeout: 30000 });
    await expect(card.locator(".discussion-log")).toContainText("已核对");
    await expect(card.locator(".discussion-log")).toContainText("小墨已收到");
    await expect(dispatch).toContainText("小墨负责写周刊开头。");
    expect(model.actions.filter((name) => name === "work_dispatch")).toHaveLength(2);
    expect(model.actions.filter((name) => name === "initial-source-supplied")).toHaveLength(2);
    expect(model.actions).toContain("evidence-only");
    expect(model.actions.filter((name) => name === "goal_read_inputs")).toHaveLength(1);
    expect(model.actions.filter((name) => name === "goal_review_interjections")).toHaveLength(1);
    expect(model.actions).not.toContain("model-handler-failed");
    expect(
      db
        .prepare(
          `SELECT w.title, g.processed_source_revision AS revision FROM work_items w
      JOIN joi_goal_requirements g ON g.goal_input_id=w.input_id WHERE w.title IN (?,?) ORDER BY w.created_at`,
        )
        .all(article.work, guide.work),
    ).toEqual([
      { title: article.work, revision: 2 },
      { title: guide.work, revision: 1 },
    ]);
    await capture("editor-note");
    await page.locator(".pinned").click();
    await expect(page.locator(".home-report")).toHaveCount(2);
    await expect(page.locator(".home-report").filter({ hasText: article.task })).toContainText(article.answer);
    await expect(page.locator(".home-report").filter({ hasText: guide.task })).toContainText(guide.answer);
    await capture("editor-reports");
    expect(statuses()).toEqual(["COMPLETED", "COMPLETED"]);
  } finally {
    model.resume();
    store?.close();
    try {
      await app.close();
    } finally {
      await model.close();
    }
  }
});
