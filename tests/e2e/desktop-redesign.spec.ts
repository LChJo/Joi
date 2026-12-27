import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setDesktopTestLocale } from "./locale";

const images = path.resolve("tmp/desktop-review");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function feature(page: Page, name: string) {
  await button(page, "全部功能").click();
  await page.getByRole("dialog").getByRole("button", { name, exact: true }).click();
}
async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("J01 J07 J09–15 J25–27 opens a fresh desktop, installs roles and persists the group while keeping drafts and settings usable", async () => {
  test.setTimeout(120_000);
  test.info().annotations.push({ type: "acceptance", description: "desktop shell on disposable userData" });
  const root = await mkdtemp(path.join(tmpdir(), "joi-test-catalog-"));
  const env = {
    ...process.env,
    JOI_TEST: "1",
    JOI_AGENTS_SKILLS_DIR: root,
    JOI_CODEX_SKILLS_DIR: root,
    JOI_CLAUDE_SKILLS_DIR: root,
  };
  Reflect.deleteProperty(env, "VITE_DEV_SERVER_URL");
  Reflect.deleteProperty(env, "JOI_DEV_USER_DATA_DIR");
  const executablePath = process.env.JOI_DESKTOP_TEST_EXECUTABLE;
  const application = await electron.launch(executablePath ? { executablePath, args: [], env } : { args: ["."], env });
  try {
    const profile = await application.evaluate(({ app }) => ({ packaged: app.isPackaged, data: app.getPath("userData") }));
    expect(profile.packaged).toBe(Boolean(executablePath));
    expect(path.basename(profile.data)).toMatch(/^joi-e2e-/u);
    const page = await application.firstWindow({ timeout: 60_000 });
    page.setDefaultTimeout(9000);
    await setDesktopTestLocale(page, "zh-CN");
    const workArea = await application.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize);
    if (workArea.width >= 1280) expect(await page.evaluate(() => innerWidth)).toBeGreaterThan(1170);
    await page.setViewportSize({ width: 1440, height: 920 });
    await expect(page).toHaveTitle("joi");
    await expect(page.getByRole("heading", { name: "设置管理密码" })).toBeVisible();
    await mkdir(images, { recursive: true });
    const capture = async (name: string) =>
      page.screenshot({ path: path.join(images, "desktop-" + name + ".png"), animations: "disabled" });
    await capture("setup");
    const fields = page.locator(".journey-password input");
    await fields.first().fill("temporary-example-credential");
    await expect(page.locator("#journey-art .joi-art.private")).toBeVisible();
    await fields.last().fill("mismatch");
    await page.locator(".journey-password .next").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await fields.last().fill("temporary-example-credential");
    await page.locator(".journey-password .next").click();
    await expect(page.locator(".api-grid")).toBeVisible({ timeout: 15000 });
    await capture("connect");
    await button(page, "稍后连接").click();
    await expect(page.locator(".first-home")).toBeVisible();
    await expect(page.locator("#rail .group-item")).toHaveCount(0);
    await expect(page.locator(".activity-heading")).toBeVisible();
    await expect(button(page, "看看全部 12 个场景")).toBeVisible();
    await capture("welcome");
    const input = page.locator("#text");
    await button(page, "和 Joi 聊聊").click();
    await expect(input).toBeFocused();
    await input.fill("保留首页草稿");
    const rail = page.locator('[role="separator"][aria-controls="rail"]');
    const drawer = page.locator('[role="separator"][aria-controls="drawer"]');
    const value = async (target: typeof rail) => Number(await target.getAttribute("aria-valuenow"));
    const width = await value(rail);
    await rail.press("ArrowRight");
    expect(await value(rail)).toBeGreaterThan(width);
    await rail.dblclick();
    expect(await value(rail)).toBe(width);
    const rightWidth = await value(drawer);
    const handle = await drawer.boundingBox();
    if (!handle) throw Error("Missing visible drawer separator");
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x - 36, handle.y + handle.height / 2, { steps: 5 });
    await page.mouse.up();
    expect(await value(drawer)).toBeGreaterThan(rightWidth);
    await drawer.dblclick();
    expect(await value(drawer)).toBe(rightWidth);
    await feature(page, "查看伙伴");
    await expect(page.locator(".agent-directory article")).toHaveCount(18);
    await capture("agents");
    await page.locator(".agent-directory [role=tab]").nth(1).click();
    await expect(page.locator(".catalog-sets article").filter({ has: page.locator(".face") })).toHaveCount(12);
    await expect(page.locator(".catalog-sets article").filter({ hasText: "代码审查" })).toContainText("小审、小测");
    await expect(page.locator(".catalog-sets article").filter({ hasText: "项目调试" })).toContainText("小测、小码");
    await page.locator(".catalog-sets article").last().scrollIntoViewIfNeeded();
    await noOverflow(page);
    await capture("starter-groups");
    await button(page, "返回聊天").click();
    await expect(input).toHaveValue("保留首页草稿");
    await button(page, "新建群聊").click();
    await expect(page.locator(".compose-group")).toHaveAttribute("data-mode", "local");
    const work = path.join(root, "Team folder");
    await mkdir(work);
    await writeFile(path.join(work, "picked-folder-proof.txt"), "synthetic");
    await application.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, work);
    await button(page, "工作目录").click();
    await expect(button(page, "Team folder")).toBeVisible();
    await input.fill("本机测试");
    await button(page, "创建群聊").click();
    await expect(page.locator(".room-title")).toContainText("本机测试");
    await expect(page.locator(".room-link small")).toHaveText("1 位伙伴");
    await expect(page.locator(".flow-bar")).toHaveCount(0);
    await button(page, "工作区").click();
    await expect(page.locator("#drawer")).toContainText("Team folder");
    await expect(page.locator("#drawer")).toContainText("picked-folder-proof.txt");
    await button(page, "群资料").click();
    await expect(page.locator("#drawer")).toContainText("小墨");
    await expect(page.locator("#drawer .identity")).toContainText("1 位伙伴");
    const tools = page.locator("#drawer > .group-tools");
    await expect(tools.locator("button span")).toHaveText(["目标", "任务", "工作区", "群资料", "需求"]);
    for (const key of ["End", "Home"]) {
      await drawer.press(key);
      const layout = await tools.evaluate((bar) => {
        const { left, right } = bar.getBoundingClientRect();
        const style = getComputedStyle(bar);
        const boxes = [...bar.querySelectorAll("button")].map((item) => item.getBoundingClientRect());
        const [goal, tasks, workspace, info, requirements] = boxes;
        if (!goal || !tasks || !workspace || !info || !requirements) throw new Error("Expected five group tools");
        return {
          rows: new Set(boxes.map((box) => Math.round(box.top))).size,
          leftAligned: Math.abs(goal.left - left - parseFloat(style.paddingLeft)) < 1,
          inside: requirements.right <= right,
          gaps: [tasks.left - goal.right, workspace.left - tasks.right, info.left - workspace.right, requirements.left - info.right].map(Math.round),
          gap: parseFloat(style.columnGap),
        };
      });
      expect(layout.rows).toBe(1);
      expect(layout.leftAligned).toBe(true);
      expect(layout.inside).toBe(true);
      expect(layout.gaps).toEqual([layout.gap, layout.gap, layout.gap, layout.gap]);
    }
    await drawer.dblclick();
    await capture("group");
    const invite = page.locator("#drawer").getByRole("button", { name: "邀请伙伴", exact: true });
    await invite.click();
    const choice = (name: string) => page.locator(".partner-choices button").filter({ hasText: name });
    await choice("小墨").click();
    await expect(page.locator("#drawer [role=status]")).toContainText("小墨");
    await button(page, "保存").click();
    await expect(page.locator(".room-title .count0")).toBeVisible();
    await invite.click();
    await choice("小墨").click();
    await choice("小绘").click();
    await button(page, "保存").click();
    await expect(page.locator("#drawer .identity")).toContainText("2 位伙伴");
    await expect(page.locator(".room-link small")).toHaveText("2 位伙伴");
    await button(page, "群资料").click();
    await input.fill("@小墨 帮我整理这两份材料");
    await expect(page.locator(".mention-tag")).toContainText("@小墨");
    const names = ["notes.txt", "weekly-materials-2026-revision-17-ready-for-review.txt"];
    await page
      .locator(".desk-composer input[type=file]")
      .setInputFiles(names.map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("Local test notes.") })));
    await expect(page.locator(".draft-file")).toHaveCount(2);
    await expect(button(page, "发送消息")).toBeEnabled();
    await expect(page.locator(".draft-file.unavailable")).toHaveCount(0);
    await button(page, "和 Joi 聊聊").click();
    await expect(input).toHaveValue("保留首页草稿");
    await expect(page.locator(".draft-file")).toHaveCount(0);
    await button(page, "本机测试").click();
    await expect(input).toHaveValue("帮我整理这两份材料");
    await expect(page.locator(".draft-file")).toHaveText(names);
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow(page);
    await expect(button(page, "发送消息")).toBeInViewport();
    await capture("attachments");
    await button(page, "移除 notes.txt").click();
    await expect(page.locator(".draft-file")).toHaveCount(1);
    await page.setViewportSize({ width: 1440, height: 920 });
    await button(page, "和 Joi 聊聊").click();
    const room = page.locator("#rail .group-item").first();
    await room.hover();
    await room.getByRole("button", { name: /更多操作/u }).click();
    await page.getByRole("menuitem", { name: "编辑" }).click();
    const editor = page.getByRole("dialog", { name: "编辑群资料" });
    await editor.getByRole("textbox", { name: "群名称" }).fill("我的群");
    await editor.getByRole("textbox", { name: "群资料" }).fill("一起整理周刊\n每周一开会");
    const source = path.join(root, "weekly.md");
    await writeFile(source, "Weekly reference");
    const picker = page.waitForEvent("filechooser");
    await editor.getByRole("button", { name: "添加附件" }).click();
    await (await picker).setFiles(source);
    await expect(editor.getByText("weekly.md")).toBeVisible();
    await rm(source);
    await capture("group-editor");
    await editor.getByRole("button", { name: "保存" }).click();
    await expect(room).toContainText("我的群");
    await room.hover();
    await room.getByRole("button", { name: /更多操作/u }).click();
    await page.getByRole("menuitem", { name: "归档" }).click();
    await expect(room).toHaveCount(0);
    await feature(page, "归档");
    await expect(page.locator(".archive-page .tabs button")).toHaveCount(2);
    await page.locator(".archive-page .tabs button").last().click();
    await expect(page.locator(".archive-page")).toContainText("我的群");
    await button(page, "恢复").click();
    await expect(page.locator(".archive-page")).not.toContainText("我的群");
    await page.reload();
    await expect(button(page, "我的群")).toBeVisible();
    await button(page, "我的群").click();
    await button(page, "群资料").click();
    await expect(page.locator("#drawer .identity")).toContainText("每周一开会");
    await expect(page.locator("#drawer .group-file-list")).toContainText("weekly.md");
    await page.locator("#drawer").getByRole("button", { name: "编辑", exact: true }).click();
    const replace = page.waitForEvent("filechooser");
    await editor.getByRole("button", { name: "更新 weekly.md" }).click();
    await (await replace).setFiles({ name: "revised.txt", mimeType: "text/plain", buffer: Buffer.from("Updated reference") });
    await expect(editor.getByText("revised.txt")).toBeVisible();
    await editor.getByRole("button", { name: "保存" }).click();
    await expect(page.locator("#drawer .group-file-list")).toHaveText("revised.txt");
    await page.locator("#drawer").getByRole("button", { name: "编辑", exact: true }).click();
    await editor.getByRole("button", { name: "删除 revised.txt" }).click();
    await editor.getByRole("button", { name: "保存" }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.locator("#drawer .group-file-list")).toHaveCount(0);
    await button(page, "群资料").click();
    for (const width of [1440, 1180, 960]) {
      await page.setViewportSize({ width, height: 760 });
      await expect(page.locator(".group-tools button")).toHaveCount(5);
      const rows = await page
        .locator(".group-tools button")
        .evaluateAll((items) => new Set(items.map((node) => Math.round(node.getBoundingClientRect().top))).size);
      expect(rows).toBe(1);
      await noOverflow(page);
    }
    await feature(page, "模型连接");
    await expect(button(page, "添加连接")).toBeVisible();
    await expect(page.locator(".settings-tabs")).toHaveCount(0);
    await noOverflow(page);
    await capture("models");
    await feature(page, "设置");
    await expect(page.getByRole("tab", { name: "模型连接" })).toBeVisible();
    await noOverflow(page);
    await feature(page, "查看伙伴");
    await expect(page.locator(".agent-directory article")).toHaveCount(18);
  } finally {
    await application.close();
    await rm(root, { force: true, recursive: true });
  }
});
