import { _electron as electron, expect, test } from "@playwright/test";
import { mockTaskRooms } from "./desktop-helpers";
import { setDesktopTestLocale } from "./locale";
import type { JoiGoalCardDto, JoiSnapshotDto } from "../../src/shared/joi";

test("paused goals keep the instructions and three actions reachable in both locales", async () => {
  test.setTimeout(60_000);
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await application.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await application.firstWindow();
    const goal: JoiGoalCardDto = {
      agentCount: 3, canDelete: false, goalId: "continuation",
      status: "NEEDS_ATTENTION", title: "核对本轮扫描结果和待处理事项",
      updatedAt: "2026-11-24T08:59:03Z", workbench: { workbenchId: "fixture", name: "工程工作台" },
      clarification: { reasonCode: "goal_continuation_required", questionId: "decision", questionVersion: 2 },
      completionSummary: "## 已核对\n\n本轮已整理扫描范围。\n\n## 待补充\n\n继续核对一条遗漏结果，历史缺口等新证据。",
      work: { active: 0, completed: 2, failed: 1, total: 3 },
    };
    await page.route("**/api/v1/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/api/v1/settings" || pathname === "/api/v1/auth/bootstrap") {
        await route.fallback();
        return;
      }
      const body = pathname === "/api/v1/auth/status" ? { configured: true }
        : pathname === "/api/v1/joi" ? { workbenchChanges: [], workbenches: [], modelSources: [], work: [], partners: [], runtime: { configured: true, status: "READY" } }
        : pathname === "/api/v1/joi/home-feed" ? { goals: [goal], thinking: [], unassignedActions: [] }
        : { items: [] };
      await route.fulfill({ json: body });
    });
    await mockTaskRooms(page,()=>[goal]);
    for (const locale of ["zh-CN", "en"] as const) {
      await page.setViewportSize({width:1280,height:1100});
      await setDesktopTestLocale(page, locale);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      // The same card also runs in the remote web shell without the desktop minimum.
      await page.addStyleTag({ content: "html { min-width: 0; }" });
      await page.locator("#rail .group").click();
      const card = page.locator(".desk-question");
      const controls = card.locator(".joi-continuation-controls");
      const actions = controls.getByRole("button");
      await expect(actions).toHaveCount(3);
      await expect(actions.last()).toHaveText(locale === "en" ? "Continue with instructions" : "补充要求并继续");
      await expect(actions.nth(1)).toHaveClass("button primary");
      await expect(actions.last()).toBeDisabled();
      for (const width of [1280, 390, 360]) {
        await page.setViewportSize({ width, height: 1_100 });
        expect(await page.evaluate(() => innerWidth)).toBe(width);
        await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
        const input = controls.getByRole("textbox");
        await input.fill(locale === "en" ? "Check only this scan first." : "先查本轮漏项。");
        await expect(actions.last()).toHaveClass("button primary");
        await expect(actions.last()).toBeEnabled();
        expect(await controls.evaluate(element => {
          const bounds = element.getBoundingClientRect();
          const text = element.querySelector("textarea")?.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= innerWidth && text !== undefined && text.width >= bounds.width - 26 &&
            Array.from(element.querySelectorAll("button")).every(button => {
              const box = button.getBoundingClientRect();
              return box.left >= bounds.left && box.right <= bounds.right && box.top > text.bottom && box.bottom <= bounds.bottom &&
                button.scrollWidth <= button.clientWidth + 1;
            });
        })).toBe(true);
        if (width === 1280 || width === 360) {
          await controls.scrollIntoViewIfNeeded();
          await expect(actions.last()).toBeInViewport({ ratio: .98 });
          const preview = width === 360 ? controls : card;
          await preview.screenshot({ path: test.info().outputPath(`continuation-${locale}-${String(width)}.png`) });
        }
        await input.fill("");
      }
    }
  } finally {
    await application.close();
  }
});

test("J01 J06 J23 home keeps compact reports, an expanding composer and reachable task actions", async () => {
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await application.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await application.firstWindow();
    await application.evaluate(({ app }) => app.setAccessibilitySupportEnabled(true));
    expect(await application.evaluate(({ app }) => app.isAccessibilitySupportEnabled())).toBe(true);
    await setDesktopTestLocale(page, "zh-CN");
    const goals: JoiGoalCardDto[] = Array.from({ length: 3 }, (_, index) => ({
      agentCount: 2, canArchive: index > 0, canDelete: index > 0, goalId: `c2-${String(index)}`,
      status: index === 0 ? "RUNNING" : "COMPLETED", title: `目标 ${String(index + 1)}：保留较长标题和完整阅读入口`,
      updatedAt: "2026-10-20T00:00:00Z", workbench: { workbenchId: "fixture", name: index === 2 ? "a_very_long_workbench_name_".repeat(6) : "工程工作台" },
      work: { active: index === 0 ? 1 : 0, completed: index === 0 ? 1 : 2, failed: 0, total: 2 },
      ...(index === 0 ? {} : { completionSummary: "# 结果概要\n\n" + "完成验证与资料整理。\n\n".repeat(300) + "完整结果末尾" }),
    }));
    const snapshot: JoiSnapshotDto = {
      workbenchChanges: [], workbenches: [], modelSources: [], work: [], runtime: { configured: true, status: "READY" },
      partners: ["one", "two"].map(partnerId => ({ partnerId, capabilities: [], createdBy: "user", displayName: partnerId,
        engine: "pi-core", inFlightCount: 0, kind: "local-pi", knowledgeDocCount: 0, lifecyclePolicy: "DRAIN",
        partnerRevisionId: partnerId, registryRevision: 1, skills: [], status: "ACTIVE", tools: [] })),
    };
    await page.route("**/api/v1/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      const body = pathname === "/api/v1/auth/status" ? { configured: true }
        : pathname === "/api/v1/auth/bootstrap" ? { csrfToken: "disposable-c2-csrf" }
        : pathname === "/api/v1/joi/attachments"? {attachmentId:"plan",filename:"plan.txt",mimeType:"text/plain",size:10,createdAt:"2026-10-20T00:00:00Z"}
        : pathname === "/api/v1/joi" ? snapshot
        : pathname === "/api/v1/joi/home-feed" ? { goals, thinking: [], unassignedActions: [] }
        : { items: [] };
      await route.fulfill({ json: body });
    });
    await mockTaskRooms(page,()=>goals);
    await page.reload();
    const reports=page.locator(".home-report");
    await expect(reports).toHaveCount(2);
    const copies=reports.locator(".result-copy");
    expect(await copies.evaluateAll(elements=>elements.every(el=>el.childElementCount===0&&el.textContent.length<=321))).toBe(true);
    const input=page.locator("#text");
    const composer=page.locator(".desk-composer");
    const feed=page.locator("#stream");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({colorScheme});
      for (const width of [1280,960,768,390]) {
        await page.setViewportSize({width,height:900});
        await page.locator("main>header b").first().click();
        const compact=await composer.boundingBox();
        if(!compact)throw new Error("Missing composer");
        expect(compact.height).toBeLessThanOrEqual(112);
        expect(compact.width).toBeLessThanOrEqual(Math.min(851,width));
        expect(compact.y+compact.height).toBeGreaterThanOrEqual(865);
        expect(compact.y+compact.height).toBeLessThanOrEqual(900);
        const open=reports.last().locator(".receipt-head");
        await open.hover();
        expect(await open.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
        await open.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(open).toBeFocused();
        await expect(open).toHaveCSS("outline-style","solid");
        expect((await copies.last().boundingBox())?.height).toBeLessThanOrEqual(96);
        await expect(copies.last()).toBeInViewport();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
        await feed.evaluate(element=>{element.scrollTop=element.scrollHeight;});
        await expect(reports.last()).toBeInViewport({ratio:.98});
        await input.fill("保留草稿\n第二行\n第三行");
        await page.locator("main>header b").first().click();
        expect((await composer.boundingBox())?.height).toBeGreaterThan(compact.height+30);
        await expect(input).toHaveValue("保留草稿\n第二行\n第三行");
        await input.fill("");
        await page.screenshot({path:`test-results/e2e-home-c2-${String(width)}-${colorScheme}.png`});
      }
    }
    const historyGoal=goals.find(goal=>goal.status==="COMPLETED");
    if(!historyGoal)throw new Error("Missing completed fixture");
    for(let index=3;index<14;index++)goals.push({...historyGoal,goalId:`history-${String(index)}`,title:`历史目标 ${String(index)}`});
    await page.setViewportSize({width:1280,height:900});
    await page.reload();
    await expect(reports).toHaveCount(13);
    await expect(reports.last()).toBeInViewport({ratio:.98});
    await expect(page.locator("#activity-items .row")).toHaveCount(14);
    await page.locator(".desk-composer input[type=file]").setInputFiles({name:"plan.txt",mimeType:"text/plain",buffer:Buffer.from("disposable")});
    await expect(composer).toContainText("plan.txt");
    expect((await composer.boundingBox())?.height).toBeGreaterThan(100);
    await reports.filter({hasText:"历史目标 13"}).locator(".receipt-head").click();
    const selected=page.getByRole("tab",{selected:true});
    await expect(selected).toContainText("历史目标 13");
    await selected.hover();
    await page.locator(".flow-item:has([aria-selected=true]) .item-more").click();
    const remove=page.getByRole("menuitem",{name:"删除"});
    await expect(remove).toBeInViewport({ratio:1});
    expect(await remove.evaluate(element=>{
      const r=element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })).toBe(true);
    await page.keyboard.press("Escape");
    await page.locator("#rail .pinned").click();
    await expect(composer).toContainText("plan.txt");
  } finally {
    await application.close();
  }
});

test("task and result headers keep long titles readable and actions horizontal", async () => {
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await application.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await application.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    const goal: JoiGoalCardDto = {
      agentCount: 0, canDelete: true, completionSummary: "## 核对结果\n\n" + "合成验证内容，完整结果可以继续阅读。\n\n".repeat(30),
      goalId: "long-title", status: "COMPLETED", title: "在任务项目中核对附件、分析问题并回传结论，保留完整资料和必要证据。".repeat(6),
      updatedAt: "2026-10-20T00:00:00Z", completedAt: "2026-10-20T00:00:00Z",
      workbench: { workbenchId: "fixture", name: "工程工作台", projectLabel: "ai mana front debug" },
      work: { active: 0, completed: 1, failed: 0, total: 1 },
    };
    await page.route("**/api/v1/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      const body = pathname === "/api/v1/auth/status" ? { configured: true }
        : pathname === "/api/v1/auth/bootstrap" ? { csrfToken: "disposable-header-csrf" }
        : pathname === "/api/v1/joi" ? { workbenchChanges: [], workbenches: [], modelSources: [], work: [], partners: [], runtime: { configured: true, status: "READY" } }
        : pathname === "/api/v1/joi/home-feed" ? { goals: [goal], thinking: [], unassignedActions: [] }
        : pathname.includes("/goals/") ? { goalId: goal.goalId, fullTitle: goal.title }
        : { items: [] };
      await route.fulfill({ json: body });
    });
    await mockTaskRooms(page,()=>[goal]);
    await page.reload();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [1280, 768, 480]) {
        await page.setViewportSize({width,height:900});
        await page.locator(".home-report .flow-result").click();
        const report=page.locator(".desk-report");
        await expect(report.getByRole("heading",{name:"核对结果"})).toBeVisible();
        expect(await report.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
        expect(await report.locator(".desk-native").evaluate(el=>getComputedStyle(el).fontSize)).toBe("15px");
        const head=page.locator("#drawer .drawer-head");
        for(const name of ["返回","关闭"]){
          const button=head.getByRole("button",{name,exact:true});
          await expect(button).toBeInViewport({ratio:1});
          expect((await button.boundingBox())?.height).toBeLessThanOrEqual(44);
        }
        await page.screenshot({path:`test-results/e2e-result-header-${String(width)}-${colorScheme}.png`,animations:"disabled"});
        await page.getByRole("button",{name:"进入任务对话",exact:true}).click();
        if(width<=1170)await page.getByRole("button",{name:"当前目标",exact:true}).click();
        const objective = page.locator("#drawer .goal-summary");
        await expect(objective.locator("h2")).toBeVisible();
        await expect(page.getByRole("button",{name:"执行记录",exact:true})).toHaveCount(0);
        expect(await objective.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await page.screenshot({ path: `test-results/e2e-task-header-${String(width)}-${colorScheme}.png`, animations: "disabled" });
        if(width<=1170)await page.locator("#drawer .group-tools button").first().click();
        if(width<=810)await page.getByRole("button",{name:"聊天列表"}).click();
        await page.locator("#rail .pinned").click();
      }
    }
  } finally { await application.close(); }
});

test("AC-PERF-01 opens a long task at its newest 100 cards and preserves drafts across pages", async () => {
  test.setTimeout(90000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow({ timeout: 60_000 });
    await setDesktopTestLocale(page, "zh-CN");
    const stamp = (i: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString();
    const goals: JoiGoalCardDto[] = ["long", "short"].map((goalId, i) => ({
      goalId, title: i ? "短任务" : "长任务", agentCount: 1, canDelete: false, status: "RUNNING",
      updatedAt: stamp(1300 - i), workbench: { workbenchId: "test", name: "测试群" },
      work: { active: 1, completed: 0, failed: 0, total: 1 },
    }));
    const short = goals[1];
    if (!short) throw Error("Missing short task");
    goals[1] = {
      goalId: "short", title: short.title, updatedAt: stamp(1299), workbench: { workbenchId: "test", name: "测试群" }, agentCount: 1, canDelete: false, status: "FAILED", work: { active: 0, total: 59, completed: 59, failed: 0 },
      failure: { attempts: 1, executionStarted: true, reasonCode: "joi_turn_outcome_uncommitted", suggestedAction: "RETRY_OR_EXPORT_DIAGNOSTICS" },
    };
    goals.push({ goalId: "feedback", title: "本周反馈排查", agentCount: 1, canDelete: false, status: "RUNNING",
      updatedAt: stamp(1250), workbench: { workbenchId: "office", name: "产品反馈" },
      work: { active: 2, completed: 0, failed: 0, total: 2, waitingReasons: ["WORKSPACE_WRITE"] },
    });
    const rows = Array.from({ length: 1200 }, (_, i) => ({
      workId: String(i), title: "工作 " + String(i), status: "COMPLETED", partnerId: "test", name: "伙伴",
      latest: [], dependencies: ["earlier"], createdAt: stamp(i), updatedAt: stamp(i),
    }));
    await page.route("**/api/v1/**", async route => {
      const { pathname } = new URL(route.request().url());
      const body = pathname.endsWith("/auth/status") ? { configured: true }
        : pathname.endsWith("/joi") ? { workbenchChanges: [], workbenches: [], modelSources: [], work: [], partners: [], runtime: { configured: true, status: "READY" } }
        : pathname.endsWith("/home-feed") ? { goals, thinking: [], unassignedActions: [] }
        : { items: [] };
      await route.fulfill({ json: body });
    });
    await mockTaskRooms(page, () => goals.map(goal => ({ ...goal, partnerIds: ["scenario_starter_lime"] })));
    const objective = "逐一核对本周新增话题的反馈、附件与复现条件，整理有证据支持的结论与下一步安排，保留来源链接供复核。";
    const jobs = ["导出表格缺少日期", "任务状态没有更新"].map((topic, i) => ({
      workId: String(i), name: "小墨", partnerId: "scenario_starter_lime", createdAt: stamp(1201), updatedAt: stamp(1201),
      title: "整理群聊记录与反馈附件「" + topic + "」，核对复现条件与日志并输出对应的排查报告，标明未确认的结论。",
      latest: [], status: "RUNNING", phase: "WORKSPACE_QUEUED", dependencies: [],
    }));
    await page.route("**/desktop-chat/tasks/feedback**", route => route.fulfill({ json: {
      goalId: "feedback", original: objective, files: [], assignments: jobs, answers: [],
    } }));
    await page.route("**/goals/feedback/detail**", route => route.fulfill({ json: {
      goalId: "feedback", fullTitle: objective, harness: { destination: objective, progress: {
        workspaceWaits: jobs.map((job, n) => ({ workId: job.workId, waitingSince: new Date().toISOString(),
          queuePosition: n + 1, reason: "WORKSPACE_WRITE", blockerCount: 1,
          blockers: [{ workId: "owner", title: "合并本周反馈与附件清单", kind: "LEASE" }] })),
      } },
    } }));
    await page.route("**/desktop-chat/tasks/long**", async route => {
      const limit = Number(new URL(route.request().url()).searchParams.get("cards")) || rows.length;
      await route.fulfill({ json: { goalId: "long", original: "原始任务", files: [], answers: [],
        assignments: rows.slice(-limit), hasEarlier: limit < rows.length } });
    });
    await page.reload();
    await page.setViewportSize({ width: 1380, height: 900 });
    const homeFailure = page.locator(".home-turn .stack").filter({ has: page.locator(".turn-failure") });
    await expect(homeFailure).toContainText("本轮未完成");
    await homeFailure.screenshot({ path: "tmp/desktop-review/joi-error-home.png", animations: "disabled" });
    await page.locator("#rail .group").filter({ hasText: "测试群" }).click();
    const feed = page.locator("#stream");
    await feed.locator('[data-job="1199"]').waitFor();
    const count = await feed.locator(".agent-progress").count();
    const input = page.locator("#text");
    const typing = await input.evaluate(async node => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
      const start = performance.now();
      for (let i = 0; i < 8; i++) {
        setter?.set?.call(node, "A".repeat(i + 1));
        node.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise(requestAnimationFrame);
      }
      return Math.round(performance.now() - start);
    });
    const scrolling = await feed.evaluate(async element => {
      const gaps: number[] = [];
      const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
      let previous = await frame();
      for (let i = 0; i < 150; ++i) {
        element.scrollTop -= 90;
        const next = await frame();
        gaps.push(next - previous);
        previous = next;
      }
      gaps.sort((a, b) => a - b);
      return { p95: Math.round(gaps[142] ?? 0), worst: Math.round(gaps.at(-1) ?? 0),
        over50: gaps.filter(ms => ms > 50).length, nodes: element.querySelectorAll("*").length };
    });
    console.log("Timeline sample", { count, typing, ...scrolling });
    expect(count).toBe(100);
    await expect(input).toHaveValue("AAAAAAAA");
    const earlier = feed.getByRole("button", { name: "加载更早消息" });
    await earlier.click();
    await expect(feed.locator(".agent-progress")).toHaveCount(200);
    const top = await feed.evaluate(node => { node.scrollTop = 1300; return node.scrollTop; });
    await expect.poll(() => feed.evaluate(node => node.scrollTop)).toBeGreaterThan(400);
    const thumb = await feed.evaluate(node => getComputedStyle(node, "::-webkit-scrollbar-thumb").minHeight);
    expect(parseFloat(thumb)).toBeGreaterThanOrEqual(44);
    await expect(input).toHaveValue("AAAAAAAA");
    await page.getByRole("tab", { name: /短任务/u }).click();
    await expect(feed.locator(".agent-progress")).toHaveCount(0);
    const failure = feed.locator(".group-turn .turn-failure");
    await expect(failure).toContainText("已完成的 59 项工作都保留了。");
    await expect(failure.locator("code")).toBeHidden();
    const failedTurn = feed.locator(".group-turn .stack").filter({ has: page.locator(".turn-failure") });
    await failedTurn.screenshot({ path: "tmp/desktop-review/joi-error-chat.png", animations: "disabled" });
    await failure.getByRole("button", { name: "查看明细" }).click();
    await page.setViewportSize({ width: 1040, height: 820 });
    await expect(failure.locator("code")).toBeVisible();
    expect(await failure.evaluate(card => card.scrollWidth <= card.clientWidth)).toBe(true);
    await failedTurn.screenshot({ path: "tmp/desktop-review/joi-error-details.png", animations: "disabled" });
    await page.setViewportSize({ width: 1380, height: 900 });
    await failure.getByRole("button", { name: "收起" }).click();
    await expect(feed.locator(".joi-goal-failure")).toHaveCount(0);
    await page.screenshot({ path: "tmp/desktop-review/joi-failed-turn.png", animations: "disabled" });
    await page.getByRole("tab", { name: /长任务/u }).click();
    await expect(feed.locator(".agent-progress")).toHaveCount(200);
    await expect.poll(() => feed.evaluate(node => node.scrollTop)).toBeGreaterThan(top - 200);
    await page.locator("#rail .group").filter({ hasText: "产品反馈" }).click();
    const card = feed.locator(".dispatch-card");
    await expect(card.locator(".dispatch-owner")).toHaveCount(1);
    await expect(card.locator("li")).toHaveCount(2);
    await expect(page.locator(".plan-queue")).toHaveCount(1);
    await expect(page.locator(".plan-entry")).toHaveCount(2);
    const drawer = page.locator(".goal-body");
    expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: "tmp/desktop-review/group-dispatch.png", animations: "disabled" });
    await card.getByRole("button").click();
    await expect(card).toContainText(jobs[0]?.title ?? "");
    await page.locator(".plan-queue summary").click();
    await expect(page.locator(".plan-queue li")).toHaveCount(2);
    await page.locator("#rail .group").filter({ hasText: "测试群" }).click();
    await expect(feed.locator(".agent-progress")).toHaveCount(200);
    await expect.poll(() => feed.evaluate(node => node.scrollTop)).toBeGreaterThan(top - 200);
    await expect(input).toHaveValue("AAAAAAAA");
  } finally { await app.close(); }
});

test("J19 animates Joi while a new round is preparing and respects reduced motion", async () => {
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    const goal: JoiGoalCardDto = {
      goalId: "weekly", title: "读者反馈整理", agentCount: 1, canDelete: false, status: "ARRANGING",
      updatedAt: "2026-12-24T04:01:00Z", workbench: { workbenchId: "test", name: "灵感周刊" },
      work: { active: 0, completed: 1, failed: 0, total: 1 },
    };
    await page.route("**/api/v1/**", async route => {
      const { pathname } = new URL(route.request().url());
      const body = pathname.endsWith("/auth/status") ? { configured: true }
        : pathname.endsWith("/joi") ? { workbenchChanges: [], workbenches: [], modelSources: [], work: [], partners: [], runtime: { configured: true, status: "READY" } }
        : pathname.endsWith("/home-feed") ? { goals: [goal], thinking: [], unassignedActions: [] }
        : { items: [] };
      await route.fulfill({ json: body });
    });
    await mockTaskRooms(page, () => [goal], () => [{
      goalId: goal.goalId, resultId: "prior", version: 5, status: "COMPLETED", completedAt: "2026-12-24T04:00:00Z",
      summary: "收到 27 条读者反馈，已整理成 8 项待办。",
    }]);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.setViewportSize({ width: 1060, height: 800 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.locator("#rail .group").click();
    const card = page.locator("#stream .group-turn").filter({ has: page.locator(".joi-activity") });
    await expect(card).toContainText("我在准备这一轮");
    await expect(card.locator(".joi-gaze")).toHaveCSS("animation-name", "joi-look");
    await expect(card.locator(".open-eye").first()).toHaveCSS("animation-name", "joi-blink");
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.locator("#stream .thread").screenshot({ path: "tmp/desktop-review/joi-waiting.png", animations: "disabled" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(card.locator(".joi-gaze")).toHaveCSS("animation-name", "none");
    await expect(card.locator(".activity-dots i").first()).toHaveCSS("animation-name", "none");
    await expect(card).toBeVisible();
  } finally { await app.close(); }
});
