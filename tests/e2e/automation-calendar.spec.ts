import { _electron as electron, expect, test } from "@playwright/test";
import path from "node:path";

import { setDesktopTestLocale } from "./locale";

test("calendar schedules save through HTTP and remain usable across desktop sizes, themes and locales", async () => {
  test.setTimeout(120_000);
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    const page = await application.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.getByLabel("管理密码", { exact: true }).fill("disposable calendar password");
    await page.getByLabel("确认密码", { exact: true }).fill("disposable calendar password");
    await page.getByRole("button", { name: /保存并继续/u }).click();
    await page.getByRole("button", { name: /先只用本机/u }).click();
    await page.getByRole("button", { name: "暂时跳过", exact: true }).click();
    await page.getByRole("button", { name: "工作台", exact: true }).click();
    await page.getByRole("button", { name: "创建工作台", exact: true }).click();
    await page.getByLabel("名称", { exact: true }).fill("Calendar verification");
    await page.getByLabel("工程名称", { exact: true }).fill("Calendar");
    await page.getByLabel("职责范围", { exact: true }).fill("Synthetic schedule verification");
    await page.getByLabel("人格摘要", { exact: true }).fill("Disposable test fixture.");
    const workbenchResponse = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/workbenches");
    await page.getByRole("button", { name: "保存工作台", exact: true }).click();
    const workbench = await workbenchResponse;
    expect(workbench.status()).toBe(201);
    const { workbenchId } = await workbench.json() as { workbenchId: string };
    await expect.poll(() => page.evaluate(async id => {
      const response = await fetch(`/api/v1/workbenches/${encodeURIComponent(id)}`);
      if (!response.ok) return `HTTP ${String(response.status)}`;
      return (await response.json() as { workspace?: { status: string } }).workspace?.status;
    }, workbenchId), { timeout: 30_000 }).toBe("READY");
    await page.getByRole("button", { name: "定时任务", exact: true }).click();
    await page.getByRole("button", { name: "新建定时任务", exact: true }).click();
    await page.locator('.automation-editor select[name="workbenchId"]').selectOption(workbenchId);
    await page.getByLabel("名称", { exact: true }).fill("Calendar fixture");
    await page.getByLabel("提示词", { exact: true }).fill("Check synthetic fixture facts.");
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
    const row = page.locator(".automation-row").filter({ hasText: "Calendar fixture" });
    await expect(row.locator(".automation-plan-summary")).toContainText("08:00");
    await expect(row.locator(".automation-plan-summary")).toContainText("14:00");
    await row.getByRole("button", { name: "编辑", exact: true }).click();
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
        await page.getByRole("button", { name: "Scheduled tasks", exact: true }).click();
      }
      await page.locator(".automation-row").getByRole("button", { name: locale === "en" ? "Edit" : "编辑", exact: true }).click();
      const editor = page.locator(".automation-editor");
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
