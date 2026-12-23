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
