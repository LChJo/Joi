import {enterDesktop,feature,createRoom} from "./desktop-helpers";
import { _electron as electron, expect, test } from "@playwright/test";
import path from "node:path";

import { setDesktopTestLocale } from "./locale";

test("calendar schedules save through HTTP and remain usable across desktop sizes, themes and locales", async () => {
  test.setTimeout(120_000);
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    const page = await application.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await enterDesktop(page);
    const workbenchResponse=page.waitForResponse(response=>response.request().method()==="POST"&& new URL(response.url()).pathname==="/api/v1/desktop-chat");
    await createRoom(page,"Calendar verification");
    const workbench=await workbenchResponse;
    expect(workbench.ok()).toBe(true);
    const {workbenchId}=await workbench.json() as {workbenchId:string};
    await expect.poll(() => page.evaluate(async id => {
      const response = await fetch(`/api/v1/workbenches/${encodeURIComponent(id)}`);
      if (!response.ok) return `HTTP ${String(response.status)}`;
      return (await response.json() as { workspace?: { status: string } }).workspace?.status;
    }, workbenchId), { timeout: 30_000 }).toBe("READY");
    await feature(page,"定时任务");
    await page.getByRole("button", { name: "新建定时任务", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "关联任务", exact: true })).toBeDisabled();
    await expect(page.locator('select[name="targetKind"]')).toHaveCount(0);
    await page.locator('.automation-editor select[name="workbenchId"]').selectOption(workbenchId);
    await expect(page.locator('select[name="targetGoalId"] option:checked')).toHaveText("默认");
    await page.getByLabel("名称", { exact: true }).fill("Calendar fixture");
    await page.getByRole("textbox", { name: "续聊指令", exact: true }).fill("Check synthetic fixture facts.");
    await expect(page.locator(".automation-preview li")).toHaveCount(5);
    await page.getByRole("radio", { name: "每周", exact: true }).check();
    await page.getByRole("button", { name: "清空星期", exact: true }).click();
    for (const name of ["周一", "周二", "周三"]) await page.getByRole("checkbox", { name, exact: true }).check();
    await page.getByLabel("第 1 个执行时间", { exact: true }).fill("08:00");
    await page.getByRole("button", { name: "添加时间", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("第 2 个执行时间", { exact: true })).toBeFocused();
    await page.getByLabel("第 2 个执行时间", { exact: true }).fill("10:00");
    await page.getByRole("button", { name: "添加时间", exact: true }).click();
    await page.getByLabel("第 3 个执行时间", { exact: true }).fill("14:00");
    await expect(page.locator(".automation-preview li")).toHaveCount(5);
    await page.locator(".automation-schedule").screenshot({ path: path.resolve("test-results/automation-calendar-weekly-times.png") });
    const createdResponse = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/automations");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    const created = await createdResponse;
    const creationCode = created.ok() ? undefined : (await created.json() as { code?: string }).code;
    expect(created.status(), `Automations create error code: ${creationCode ?? "none"}`).toBe(201);
    expect((await created.json() as { target: unknown }).target).toEqual({ kind: "DEFAULT_CONTINUATION" });
    const row = page.locator(".scheduled-item").filter({ hasText: "Calendar fixture" });
    await expect(row.locator(".row small")).toContainText("08:00");
    await expect(row.locator(".row small")).toContainText("14:00");
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "续聊指令", exact: true })).toHaveValue("Check synthetic fixture facts.");
    await page.getByRole("textbox", { name: "续聊指令", exact: true }).fill("Follow up on the synthetic fixture.");
    await expect(page.getByRole("checkbox", { name: "周三", exact: true })).toBeChecked();
    await page.getByRole("radio", { name: "每月", exact: true }).check();
    await page.getByRole("button", { name: "清空月日期", exact: true }).click();
    for (const day of [1, 15, 31]) await page.getByRole("checkbox", { name: `每月 ${String(day)} 日`, exact: true }).check();
    await page.getByRole("radio", { name: "时间段内间隔", exact: true }).check();
    await expect(page.getByLabel("时段开始", { exact: true })).toHaveValue("08:00");
    await expect(page.getByLabel("时段结束", { exact: true })).toHaveValue("18:00");
    const updatedResponse = page.waitForResponse(response => response.request().method() === "PATCH" && new URL(response.url()).pathname.startsWith("/api/v1/automations/"));
    await page.getByRole("button", { name: "保存", exact: true }).click();
    const updated = await updatedResponse;
    const updateCode = updated.ok() ? undefined : (await updated.json() as { code?: string }).code;
    expect(updated.status(), `Automations update error code: ${updateCode ?? "none"}`).toBe(200);
    await expect(row.locator(".automation-plan-summary")).toContainText("18:00");

    for (const locale of ["zh-CN", "en"] as const) {
      if (locale === "en") {
        await setDesktopTestLocale(page, locale);
        await feature(page,"Schedules");
      }
      await page.locator(".scheduled-item").getByRole("button", { name: locale === "en" ? "Edit" : "编辑", exact: true }).click();
      const editor = page.locator(".automation-editor");
      await expect(editor.locator("textarea[name=prompt]")).toHaveValue("Follow up on the synthetic fixture.");
      await expect(editor.locator(".automation-preview li")).toHaveCount(5);
      for (const width of [1280, 960, 768]) {
        await page.setViewportSize({ width, height: 1500 });
        for (const colorScheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
          const overflow = await editor.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
          expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          const daySize = await editor.locator(".schedule-monthdays label").first().boundingBox();
          expect(daySize?.height).toBeGreaterThanOrEqual(36);
          expect(daySize?.width).toBeGreaterThanOrEqual(36);
          await editor.locator(".automation-schedule").screenshot({ path: path.resolve(`test-results/automation-calendar-${locale}-${String(width)}-${colorScheme}.png`) });
        }
      }
      if (locale === "en") {
        await editor.getByLabel("Window end", { exact: true }).fill("02:00");
        await expect(editor.getByText("The end must be after the start on the same day.", { exact: true })).toBeVisible();
        await editor.locator(".automation-schedule").screenshot({ path: path.resolve("test-results/automation-calendar-window-error.png") });
      }
      await editor.getByRole("button", { name: locale === "en" ? "Cancel" : "取消", exact: true }).click();
    }
  } finally { await application.close(); }
});

test("AC-63 the schedule run opens its saved instructions in the group without the scheduler command", async () => {
  test.setTimeout(90_000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.setViewportSize({ width: 1360, height: 860 });
    await enterDesktop(page);
    const creating = page.waitForResponse(response =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/desktop-chat");
    await createRoom(page, "项目跟进");
    const { workbenchId } = await (await creating).json() as { workbenchId: string };
    await expect.poll(() => page.evaluate(async id => {
      const response = await fetch("/api/v1/workbenches/" + encodeURIComponent(id));
      return (await response.json() as { workspace?: { status: string } }).workspace?.status;
    }, workbenchId), { timeout: 30_000 }).toBe("READY");
    await feature(page, "定时任务");
    const name = "每日待办整理";
    const prompt = "检查本周的待办事项，按负责人和截止日期整理。优先列出即将到期的事项。";
    await page.getByRole("button", { name: "新建定时任务", exact: true }).click();
    await page.locator('.automation-editor select[name="workbenchId"]').selectOption(workbenchId);
    await expect(page.locator('select[name="targetGoalId"] option:checked')).toHaveText("默认");
    await page.getByLabel("名称", { exact: true }).fill(name);
    await page.getByRole("textbox", { name: "续聊指令", exact: true }).fill(prompt);
    await page.getByRole("textbox", { name: "续聊指令", exact: true }).blur();
    await page.screenshot({ path: "tmp/desktop-review/schedule-default.png", animations: "disabled" });
    await expect(page.locator(".automation-preview li")).toHaveCount(5);
    const saving = page.waitForResponse(response =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/automations");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    expect((await saving).status()).toBe(201);
    const row = page.locator(".scheduled-item").filter({ hasText: name });
    await row.locator("button.row").click();
    await expect(row.getByRole("button", { name: "查看提示词", exact: true })).toHaveCount(0);
    const started = page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/run-now"));
    await row.getByRole("button", { name: "立即执行", exact: true }).click();
    const run = await started;
    expect(run.ok()).toBe(true);
    const { target } = await run.json() as { target: { kind: string; goalId: string } };
    expect(target.kind).toBe("GOAL_CONTINUATION");
    await expect(row.locator(".row small")).toContainText("继续：" + name);
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(page.locator("select[name=targetGoalId]")).toHaveValue(target.goalId);
    await expect(page.locator("select[name=targetGoalId] option:checked")).toHaveText(name);
    await expect(page.getByRole("textbox", { name: "续聊指令", exact: true })).toHaveValue(prompt);
    await page.reload();
    await page.locator("#groups .group").filter({ hasText: "项目跟进" }).click();
    const request = page.locator("#stream .mine .bubble").first();
    await expect(request).toContainText(prompt);
    await expect(request.locator("small")).toHaveText("定时任务 · " + name);
    await expect(page.locator(".flow-tab[aria-selected=true]")).toHaveText(name);
    await expect(page.locator("#drawer .goal-heading")).toContainText(name);
    await expect(page.locator(".desktop-ui")).not.toContainText(/Execute Routine|routineId=/u);
    await page.screenshot({ path: "tmp/desktop-review/desktop-schedule.png", animations: "disabled" });
    await feature(page, "定时任务");
    await page.getByRole("button", { name: "新建定时任务", exact: true }).click();
    const tasks = page.locator("select[name=targetGoalId]");
    await expect(tasks).toBeDisabled();
    await expect(tasks).not.toContainText(name);
    await page.locator("select[name=workbenchId]").selectOption(workbenchId);
    await expect(tasks.locator("option")).toHaveText(["请选择任务", name]);
    await tasks.selectOption(target.goalId);
    await page.getByLabel("名称", { exact: true }).fill("每周跟进");
    await page.getByRole("textbox", { name: "续聊指令", exact: true }).fill("只看未完成的待办");
    const continued = page.waitForResponse(response =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/automations");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    const linked = await continued;
    expect(linked.status()).toBe(201);
    expect((await linked.json() as { target: unknown }).target).toEqual(target);
  } finally {
    await app.close();
  }
});
