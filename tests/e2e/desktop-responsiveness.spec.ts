import { _electron as electron, expect, test } from "@playwright/test";
import { enterDesktop, feature, mockTaskRooms } from "./desktop-helpers";
import { setDesktopTestLocale } from "./locale";

test("J08 J27 deleting a group settles after the write even if the next activity read stalls", async () => {
  test.setTimeout(60_000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.setViewportSize({ width: 1340, height: 800 });
    await enterDesktop(page);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.locator("#text").fill("保留的草稿");
    await button("新建群聊").click();
    await page.locator("#text").fill("临时资料组");
    await button("创建群聊").click();
    await expect(page.locator(".room-title")).toContainText("临时资料组");
    await page.locator(".room-title").hover();
    await page.locator(".room-title .item-more").click();
    await page.getByRole("menuitem", { name: "删除" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("临时资料组");
    await expect.soft(dialog).not.toContainText("0 项任务");
    await page.route("**/api/v1/joi/home-feed", async route => {
      await held;
      await route.continue();
    });
    const patched = page.waitForResponse(response =>
      response.url().endsWith("/api/v1/desktop-chat") && response.request().method() === "PATCH");
    const start = performance.now();
    await dialog.getByRole("button", { name: "删除" }).click();
    expect((await patched).ok()).toBe(true);
    const committed = performance.now();
    await expect(page.locator("#rail .group-item")).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("#text")).toHaveValue("保留的草稿");
    console.log("Delete timing (ms)", { throughWrite: Math.round(committed - start), visibleAfterWrite: Math.round(performance.now() - committed) });
    release();
    await page.reload();
    await expect(page.locator(".first-home")).toBeVisible();
    await expect(page.locator("#rail .group-item")).toHaveCount(0);
  } finally {
    release();
    await app.close();
  }
});

test("J23–27 management keeps navigation in place and distinguishes empty searches", async () => {
  test.setTimeout(90_000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.setViewportSize({ width: 1280, height: 800 });
    await enterDesktop(page);
    await feature(page, "查看伙伴");
    const directory = page.locator(".agent-directory");
    await directory.locator(".directory article").first().waitFor();
    const tab = directory.getByRole("tab").nth(1);
    const before = await tab.boundingBox();
    await tab.click();
    await directory.locator(".catalog-sets article").first().waitFor();
    expect.soft(await tab.boundingBox()).toEqual(before);
    expect.soft(await directory.locator(".scene-row").evaluateAll(rows => rows.every(row => {
      const title = row.querySelector("h2");
      const face = row.querySelector(".team-faces .face:last-child");
      return !face || !title || face.getBoundingClientRect().right < title.getBoundingClientRect().left;
    }))).toBe(true);
    await feature(page, "模型连接");
    expect.soft(await page.locator(".full h1").count()).toBe(1);
    await feature(page, "定时任务");
    await page.getByText("还没有定时任务。").waitFor();
    expect.soft(await page.locator(".desk-routines .blank p").count()).toBe(1);
    await feature(page, "用量统计");
    await page.locator(".usage-overview").waitFor();
    expect.soft(await page.locator(".usage-overview .blank strong").count()).toBe(1);
    await feature(page, "设置");
    await page.setViewportSize({ width: 390, height: 812 });
    const nav = page.locator("#settings-nav");
    await nav.waitFor();
    expect.soft(await nav.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect.soft(await page.locator(".settings-page-header").evaluate(node => {
      const heading = node.querySelector("h1")?.getBoundingClientRect();
      const select = node.querySelector("select")?.getBoundingClientRect();
      return !!heading && !!select && heading.bottom > select.top && heading.right <= select.left;
    })).toBe(true);
    await nav.getByRole("tab").last().click();
    await expect(nav.getByRole("tab").last()).toHaveAttribute("aria-selected", "true");
    await feature(page, "归档");
    const search = page.locator(".archive-search");
    await search.fill("test-no-results");
    await expect(page.getByText("还没有归档内容")).toHaveCount(0);
    await page.getByRole("button", { name: "清空搜索" }).click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(page.getByText("还没有归档内容")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("J03 J08 long sidebars defer offscreen rows and keep every group searchable and reachable", async () => {
  test.setTimeout(60_000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    const rooms = Array.from({ length: 180 }, (_, i) => ({
      goalId: String(i), title: "Notes",
      workbench: { name: "Team " + String(i), workbenchId: "t-" + String(i) },
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 300 - i)).toISOString(),
    }));
    await mockTaskRooms(page, () => rooms);
    const lastRoom = rooms.at(-1);
    if (!lastRoom) throw Error("Expected a final group");
    const work = Array.from({ length: 100 }, (_, index) => ({
      workId: String(index), name: "Tester", partnerId: "member", status: "RUNNING", title: "Step " + String(index),
      latest: ["Testing"], dependencies: [], createdAt: lastRoom.updatedAt, updatedAt: lastRoom.updatedAt,
    }));
    await page.route("**/api/v1/joi/home-feed", route => route.fulfill({
      json: {
        goals: [{ ...lastRoom, status: "RUNNING", canDelete: false, agentCount: 1,
          work: { active: work.length, total: work.length, completed: 0, failed: 0 } }],
        unassignedActions: [], thinking: [],
      },
    }));
    await page.route("**/api/v1/desktop-chat/tasks/179**", route => route.fulfill({
      json: { goalId: "179", original: "Test", files: [], assignments: work, answers: [] },
    }));
    await page.setViewportSize({ width: 1360, height: 800 });
    await enterDesktop(page);
    const rows = page.locator("#groups .group-item");
    await expect(rows).toHaveCount(rooms.length);
    expect.soft(await rows.last().evaluate(el => getComputedStyle(el).contentVisibility)).toBe("auto");
    const handle = page.locator('[aria-controls="rail"][role="separator"]');
    const shell = page.locator(".desktop-ui");
    const previous = await shell.getAttribute("style");
    const width = await page.locator("#rail").evaluate(el => el.clientWidth);
    await handle.press("ArrowRight");
    await expect.poll(() => page.locator("#rail").evaluate(el => el.clientWidth)).toBe(width + 12);
    expect.soft(await shell.getAttribute("style")).toEqual(previous);
    const search = page.locator("#search");
    await search.fill("Team 179");
    await expect(rows).toHaveCount(1);
    await search.clear();
    const last = page.locator("#groups .group").last();
    await last.scrollIntoViewIfNeeded();
    await last.focus();
    await expect(last).toBeInViewport();
    await last.press("Enter");
    await expect(page.locator(".room-title")).toContainText("Team 179");
    const entries = page.locator(".work-plan .plan-entry");
    await expect(entries).toHaveCount(work.length);
    expect.soft(await entries.last().evaluate(el => getComputedStyle(el).contentVisibility)).toBe("auto");
    const job = entries.last().locator(".agent-row");
    await job.scrollIntoViewIfNeeded();
    await expect(job).toBeInViewport();
    await expect(job).toContainText("Step 99");
    await job.click();
    await expect(page.locator("#drawer .member-heading + small")).toContainText("Step 99");
  } finally {
    await app.close();
  }
});

test("J03 J19 working portraits move within a stable rail and empty turns leave no bubble", async () => {
  test.setTimeout(60_000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.setViewportSize({ width: 1360, height: 770 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const rooms = ["编辑部", "产品开发", "读者研究"].map((name, i) => ({
      goalId: "portrait-" + String(i), title: ["本周选题", "订阅页改版", "周刊投票"][i] ?? "",
      workbench: { workbenchId: "room-" + String(i), name },
      partnerIds: ["scenario_starter_lime", "scenario_starter_tangerine", "scenario_starter_rose"].slice(0, i + 1),
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      status: i === 1 ? "COMPLETED" : "RUNNING", agentCount: i + 1, canDelete: false,
      work: { active: i === 1 ? 0 : 1, total: 1, completed: i === 1 ? 1 : 0, failed: 0 },
    }));
    await mockTaskRooms(page, () => rooms);
    await page.route("**/api/v1/joi/home-feed", route => route.fulfill({
      json: { goals: rooms, unassignedActions: [], thinking: [] },
    }));
    await page.route("**/api/v1/joi/goals/*/interjections**", route => route.fulfill({ json: { items: [] } }));
    await page.route("**/api/v1/desktop-chat/tasks/portrait-2**", route => route.fulfill({
      json: {
        goalId: "portrait-2", original: "整理周刊投票", files: [], assignments: [], answers: [],
        continuations: [
          { id: "empty", at: "2026-01-01T01:00:00Z", text: "", files: [] },
          { id: "file", at: "2026-01-01T01:01:00Z", text: "", files: ["投票清单.csv"] },
        ],
      },
    }));
    await enterDesktop(page);
    const rail = page.locator("#groups");
    const working = rail.getByRole("button", { name: "读者研究", exact: true });
    await working.click();
    await expect(page.locator("#stream .mine .sent-file")).toHaveText("投票清单.csv");
    const bubbles = await page.locator("#stream .mine .bubble").evaluateAll(items =>
      items.filter(el => !el.textContent.trim()).map(el => [el.clientWidth, el.clientHeight]));
    expect.soft(bubbles).toEqual([]);
    const faces = working.locator(".face");
    const motion = await faces.evaluateAll(els => els.map(el => getComputedStyle(el).animationDelay));
    expect.soft(new Set(motion).size).toBe(3);
    const moving = () => rail.locator(".cluster > .face").evaluateAll(faces =>
      faces.filter(face => face.getAnimations().length > 0).length);
    expect.soft(await moving()).toBe(4);
    await expect(rail.locator(".count1 > i")).toBeVisible();
    expect(await page.locator(".room-title .cluster").evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    const before = await working.boundingBox();
    const label = await working.locator("strong").boundingBox();
    const frame = await faces.first().evaluate(el => {
      const animation = el.getAnimations()[0];
      if (!animation || !el.parentElement) return 0;
      animation.pause();
      const top = el.parentElement.getBoundingClientRect().top;
      const duration = Number(animation.effect?.getComputedTiming().duration);
      animation.currentTime = Number(animation.effect?.getComputedTiming().delay);
      const y = el.getBoundingClientRect().top - top;
      animation.currentTime += duration * 0.15;
      return Math.abs(el.getBoundingClientRect().top - top - y);
    });
    expect(frame).toBeGreaterThan(1);
    expect(frame).toBeLessThan(5);
    expect(await working.boundingBox()).toEqual(before);
    expect(await working.locator("strong").boundingBox()).toEqual(label);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(moving).toBe(0);
    await expect(working).toContainText("1 项进行中");
  } finally {
    await app.close();
  }
});

test("J23 J27 compact task tabs fit the chat width and the switcher stays inside the window", async () => {
  test.setTimeout(75_000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.setViewportSize({ width: 1440, height: 690 });
    const tasks = ["第 07 期 · AI 协作", "订阅页文案", "第 07 期 · 封面提案", "采访提纲"].map((title, index) => ({
      goalId: "compact-" + String(index), title,
      partnerIds: Array.from({ length: 32 }, (_, i) => "member-" + String(i)),
      workbench: { workbenchId: "compact", name: "灵感周刊编辑部与读者访谈小组" },
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      status: index ? "RUNNING" : "COMPLETED", agentCount: 1, canDelete: false,
      work: { active: index ? 1 : 0, total: 1, completed: index ? 0 : 1, failed: 0 },
    }));
    await mockTaskRooms(page, () => tasks);
    await page.route("**/api/v1/joi/goals/*/interjections**", route => route.fulfill({ json: { items: [] } }));
    await page.route("**/api/v1/joi/home-feed", route => route.fulfill({
      json: { goals: tasks, unassignedActions: [], thinking: [] },
    }));
    await enterDesktop(page);
    await page.locator("#groups .group").click();
    const header = page.locator("main > header");
    const tabs = page.getByRole("tablist", { name: "任务对话" });
    const toggle = page.getByRole("button", { name: "切换任务", exact: true });
    const members = header.locator(".room-link small");
    await expect(members).toHaveText("32 位伙伴");
    const checkRows = async () => {
      await expect(members).toBeInViewport({ ratio: 0.99 });
      const metrics = await page.locator("main").evaluate(main => {
        const rect = (selector: string) => {
          const element = main.querySelector(selector);
          if (!element) throw new Error("Missing header element " + selector);
          return element.getBoundingClientRect();
        };
        const title = rect("header"), name = rect(".room-link b"), count = rect(".room-link small");
        const bar = rect(".flow-bar"), strip = rect(".flow-tabs"), stream = rect("#stream");
        return { viewport: innerWidth, nameWidth: name.width, adjacent: Math.abs(bar.top - title.bottom) < 1 && Math.abs(stream.top - bar.bottom) < 1,
          fullWidth: Math.abs(bar.width - title.width) < 1 && strip.left - title.left < 25,
          nameVisible: name.width > 20 && count.left >= name.right && count.right <= title.right };
      });
      const { viewport, nameWidth, ...layout } = metrics;
      expect(layout, `Group header at ${String(viewport)}px (name width ${String(nameWidth)}px)`)
        .toEqual({ adjacent: true, fullWidth: true, nameVisible: true });
    };
    await checkRows();
    await expect(tabs.getByRole("tab")).toHaveText(["采访提纲", "第 07 期 · 封面提案", "订阅页文案", "第 07 期 · AI 协作"]);
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText("采访提纲");
    await page.setViewportSize({ width: 1360, height: 690 });
    await page.mouse.move(5, 5);
    const widths = await tabs.evaluate(el => [...el.querySelectorAll(".flow-tab span:last-child")]
      .map(title => title.scrollWidth - title.clientWidth));
    expect(Math.max(...widths)).toBeLessThanOrEqual(1);
    const clip = await page.locator(".flow-bar").evaluate(el => {
      const bar = el.getBoundingClientRect(), top = el.previousElementSibling?.getBoundingClientRect();
      if (!top) throw new Error("Missing group header");
      return { x: bar.left, y: top.top, width: bar.width, height: bar.bottom - top.top };
    });
    await page.screenshot({ path: "tmp/desktop-review/task-tabs.png", clip, animations: "disabled" });
    const tabPositions = () => tabs.evaluate(el => [...el.querySelectorAll(".flow-item")].map(item => item.getBoundingClientRect().left));
    const positions = await tabPositions();
    const first = tabs.getByRole("tab").first();
    await first.hover();
    expect(await tabPositions()).toEqual(positions);
    expect(await first.evaluate(button => {
      const title = button.querySelector("span:last-child");
      const action = button.nextElementSibling;
      return !!title && !!action && title.getBoundingClientRect().right <= action.getBoundingClientRect().left + 1;
    })).toBe(true);
    await toggle.click();
    const list = page.getByRole("listbox", { name: "任务对话" });
    const options = list.getByRole("option");
    await expect(options).toHaveCount(tasks.length);
    await expect(list).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: "tmp/desktop-review/task-tabs-open.png", animations: "disabled" });
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await options.last().dragTo(options.first());
    await expect(tabs.getByRole("tab").first()).toHaveText("第 07 期 · AI 协作");
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText("采访提纲");
    await options.first().click();
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText("第 07 期 · AI 协作");
    for (const width of [1180, 980, 840, 560, 390, 320]) {
      await page.setViewportSize({ width, height: 690 });
      await checkRows();
      if (width === 320) {
        await expect(header.locator(".room-link b")).toBeInViewport({ ratio: 0.99 });
        const mail = await header.locator(".mail-entry").boundingBox();
        const count = await members.boundingBox();
        if (!mail || !count) throw new Error("Missing mail or member count");
        expect(Math.abs(mail.y + mail.height / 2 - count.y - count.height / 2)).toBeLessThan(2);
        await expect(header.locator(".group-tools button")).toHaveCount(5);
        await expect(header.locator(".group-tools button").last()).toBeInViewport({ ratio: 0.99 });
        await page.screenshot({ path: "tmp/desktop-review/task-tabs-compact.png", animations: "disabled" });
      }
      await expect(toggle).toBeInViewport({ ratio: 0.98 });
      await expect(tabs.getByRole("tab", { selected: true })).toBeInViewport({ ratio: 0.96 });
      expect(await header.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await toggle.click();
      await expect(list).toBeInViewport({ ratio: 0.99 });
      if (width === 390) await page.screenshot({ path: "tmp/desktop-review/task-tabs-small.png", animations: "disabled" });
      await page.keyboard.press("Escape");
      await expect(toggle).toBeFocused();
    }
  } finally {
    await app.close();
  }
});

test("J23 J27 a long task strip keeps the selected tab and distant menus reachable", async () => {
  test.setTimeout(60_000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    const recent = ["界面异常排查", "重现操作步骤", "整理反馈清单", "对比日志", "跟进待处理事项", "检查修复结果", "分析反馈"];
    const tasks = Array.from({ length: 240 }, (_, index) => ({
      goalId: "tab-" + String(index),
      partnerIds: Array.from({ length: 32 }, (_, i) => "member-" + String(i)),
      title: (recent[index - 233] ?? (index % 2 ? "长标题项目任务排期和交付复核" : "摘要")) + String(index),
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      workbench: { workbenchId: "tabs", name: "移动端项目反馈与协同排查" },
      status: index % 2 ? "RUNNING" : "COMPLETED", agentCount: 1, canDelete: false,
      work: { active: index % 2, total: 1, completed: 1 - index % 2, failed: 0 },
    }));
    await mockTaskRooms(page, () => tasks);
    await page.route("**/api/v1/joi/home-feed", route => route.fulfill({
      json: { goals: tasks, unassignedActions: [], thinking: [] },
    }));
    await page.route("**/api/v1/joi/goals/*/interjections**", route => route.fulfill({ json: { items: [] } }));
    await page.setViewportSize({ width: 1280, height: 800 });
    await enterDesktop(page);
    await page.locator("#groups .group").click();
    await expect(page.locator(".room-link small")).toHaveText("32 位伙伴");
    await expect(page.locator(".room-link b")).toHaveText("移动端项目反馈与协同排查");
    const tabs = page.locator(".flow-item");
    await expect(tabs).toHaveCount(tasks.length);
    expect.soft(await tabs.first().evaluate(el => getComputedStyle(el).contentVisibility)).toBe("auto");
    const current = page.locator('.flow-tab[aria-selected="true"]');
    await expect(current).toHaveText(/239$/u);
    await expect(current).toBeInViewport({ ratio: 0.98 });
    const strip = page.locator(".flow-tabs");
    const box = await strip.boundingBox();
    if (!box) throw new Error("Missing task strip");
    const before = await strip.evaluate(el => el.scrollLeft);
    const drag = Math.min(145, box.width * 0.55);
    const y = box.y + box.height / 2;
    const pan = async (start: number, distance: number) => {
      await page.mouse.move(start, y);
      await page.mouse.down();
      await page.mouse.move(start + distance, y, { steps: 12 });
      await page.mouse.up();
    };
    // Start on a fully visible title with enough room to drag toward the older tabs.
    const x = await strip.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const visible = [...el.querySelectorAll(".flow-tab")].map(tab => tab.getBoundingClientRect())
        .findLast(rect => rect.left >= bounds.left && rect.right <= bounds.right);
      if (!visible) throw new Error("Missing a fully visible task tab");
      return visible.left + visible.width / 2;
    });
    await page.mouse.move(x, y);
    expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".flow-tab"), { x, y })).toBe(true);
    await pan(x, -drag);
    expect((await strip.evaluate(el => el.scrollLeft)) - before).toBeGreaterThan(drag * 0.8);
    const action = await strip.evaluate(el => {
      const { left, right } = el.getBoundingClientRect();
      const visible = [...el.querySelectorAll(".item-more")].map(item => item.getBoundingClientRect())
        .find(rect => rect.left > left && rect.right < left + (right - left) / 2);
      if (!visible) throw new Error("Missing visible task action");
      return visible.x + visible.width / 2;
    });
    await pan(action, drag);
    expect(Math.abs(before - await strip.evaluate(el => el.scrollLeft))).toBeLessThan(2);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await pan(x, -drag);
    await expect(current).toHaveText(/239$/u);
    await expect(tabs.first()).toHaveText(/239$/u);
    const toggle = page.getByRole("button", { name: "切换任务", exact: true });
    await expect(toggle).toBeInViewport({ ratio: 0.99 });
    await toggle.click();
    const list = page.getByRole("listbox", { name: "任务对话" });
    const options = list.getByRole("option");
    await expect(options).toHaveCount(tasks.length);
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await expect(options.first()).toBeInViewport({ ratio: 0.98 });
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(page.locator("#drawer")).toBeVisible();
    await toggle.click();
    await options.first().click();
    await expect(current).toBeInViewport({ ratio: 0.98 });
    await tabs.nth(1).getByRole("tab").click();
    await expect(current).toHaveText(/238$/u);
    await toggle.click();
    await expect(list).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: "tmp/desktop-review/task-switcher.png", animations: "disabled" });
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 980, height: 800 });
    await expect(current).toBeInViewport({ ratio: 0.98 });
    await toggle.click();
    await expect(list).toBeInViewport({ ratio: 0.99 });
    const query = page.getByRole("searchbox", { name: "搜索任务" });
    await query.fill("交付复核119");
    await expect(options).toHaveCount(1);
    await query.press("Enter");
    await expect(current).toHaveText(/119$/u);
    await expect(current).toBeInViewport({ ratio: 0.98 });
    await expect(list).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(current).toBeInViewport({ ratio: 0.98 });
    const first = tabs.first().getByRole("tab");
    await first.focus();
    await first.press("Enter");
    await expect(first).toHaveAttribute("aria-selected", "true");
    await expect(first).toBeInViewport({ ratio: 0.98 });
    const middle = tabs.nth(119);
    await middle.scrollIntoViewIfNeeded();
    await middle.hover();
    await middle.locator(".item-more").click();
    await expect(page.getByRole("menuitem", { name: "删除" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(first).toHaveAttribute("aria-selected", "true");
  } finally {
    await app.close();
  }
});

test("J17–19 card times stay opposite the actions in wide and narrow chats", async () => {
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.setViewportSize({ width: 1440, height: 900 });
    const updatedAt = "2025-11-24T07:00:00.000Z";
    const goalId = "timed";
    const tasks = [{
      goalId, updatedAt, title: "整理周报", status: "COMPLETED", agentCount: 1,
      workbench: { workbenchId: "weekly", name: "周报组" },
      work: { active: 0, total: 1, completed: 1, failed: 0 },
    }];
    await mockTaskRooms(page, () => tasks, () => [{
      goalId, resultId: "report", version: 1, hasFiles: true, summary: "周报已整理完成",
      status: "COMPLETED", completedAt: "2025-11-24T07:15:00.000Z",
    }]);
    await page.route("**/api/v1/joi/home-feed", route => route.fulfill({
      json: { goals: tasks, unassignedActions: [], thinking: [] },
    }));
    await page.route("**/api/v1/joi/goals/timed/interjections**", route => route.fulfill({ json: { items: [] } }));
    await page.route("**/api/v1/desktop-chat/tasks/timed**", route => route.fulfill({
      json: { goalId, original: "帮我整理周报", files: [], answers: [], assignments: [{
        workId: "weekly-report", title: "整理本周的工作记录", partnerId: "writer", name: "飞书操作搭档",
        status: "COMPLETED", dependencies: [], result: "已完成整理", latest: [], createdAt: updatedAt, updatedAt,
      }] },
    }));
    await page.route("**/api/v1/joi/goals/timed/artifacts?**", route => route.fulfill({
      json: { items: ["report.md", "notes.md"].map(name => ({
        artifactId: name, name, kind: "FILE", mimeType: "text/markdown", size: 16,
      })) },
    }));
    await enterDesktop(page);
    await page.locator("#groups .group").filter({ hasText: "周报组" }).click();
    const thread = page.locator("#stream .thread");
    await expect(thread.locator(".result-file")).toHaveCount(2);
    await expect(thread.locator(".agent-actions time")).toHaveAttribute("datetime", updatedAt);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      for (const side of ["agent", "result"]) {
        const actions = thread.locator("." + side + "-actions");
        const layout = await actions.evaluate(row => {
          const bounds = row.getBoundingClientRect();
          const time = row.querySelector("time")?.getBoundingClientRect();
          if (!time) throw new Error("Missing card timestamp");
          const buttons = [...row.querySelectorAll(":scope > button")].map(button => button.getBoundingClientRect());
          return {
            atEdge: Math.abs(row.classList.contains("agent-actions") ? time.right - bounds.right : time.left - bounds.left) < 1,
            separate: buttons.every(b => time.right <= b.left || b.right <= time.left || b.bottom <= time.top || time.bottom <= b.top),
            fits: row.scrollWidth <= row.clientWidth,
          };
        });
        expect(layout).toEqual({ atEdge: true, separate: true, fits: true });
      }
      await page.screenshot({ path: test.info().outputPath("cards-" + String(width) + ".png"), animations: "disabled" });
    }
  } finally {
    await app.close();
  }
});

test("J07 J18 cached report files and scroll position return with the first frame of a group or task", async () => {
  test.setTimeout(60_000);
  const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.setViewportSize({ width: 1400, height: 660 });
    const updatedAt = "2026-11-24T07:00:00.000Z";
    const tasks = ["复盘组", "记录组", "复盘组"].map((name, i) => ({
      workbench: { workbenchId: i === 1 ? "notes" : "reviews", name }, goalId: "goal-" + String(i),
      title: i === 2 ? "月度整理" : name + "周报", updatedAt: i === 2 ? "2026-11-23T07:00:00.000Z" : updatedAt,
      status: "COMPLETED", agentCount: 1, canDelete: true,
      work: { active: 0, total: 1, completed: 1, failed: 0 },
    }));
    const report = { goalId: "goal-0", resultId: "published", version: 1, hasFiles: true,
      summary: "周报已整理完成", status: "COMPLETED" as const, completedAt: updatedAt };
    await mockTaskRooms(page, () => tasks, () => [report]);
    await page.route("**/api/v1/joi/home-feed", route => route.fulfill({
      json: { goals: tasks, unassignedActions: [], thinking: [] },
    }));
    const items = Array.from({ length: 15 }, (_, i) => ({
      artifactId: "artifact-" + String(i), name: i % 2 ? "report.md" : "card.md", kind: "FILE",
      mimeType: "text/markdown", size: 16, ...(i === 6 ? { directory: "daily/raw", fileCount: 42 } : {}),
    }));
    const reads: (string | null)[] = [];
    await page.route("**/api/v1/joi/goals/goal-0/artifacts?**", route => {
      reads.push(new URL(route.request().url()).searchParams.get("resultId"));
      return route.fulfill({ json: { items } });
    });
    await page.route("**/api/v1/joi/goals/goal-0/results/published", route => route.fulfill({
      json: { ...report, body: "周报正文" },
    }));
    await enterDesktop(page);
    const group = (name: string) => page.locator("#groups .group").filter({ hasText: name });
    const stream = page.locator("#stream");
    const files = stream.locator(".report-files .result-file");
    await group("复盘组").click();
    await expect(files).toHaveCount(items.length);
    await expect(stream.getByText("42 个文件")).toBeVisible();
    const position = await stream.evaluate(async node => {
      node.scrollTop = node.scrollHeight - node.clientHeight - 96;
      await new Promise(requestAnimationFrame);
      return node.scrollTop;
    });
    expect(position).toBeGreaterThan(0);
    const firstFrame = async (node: HTMLElement | SVGElement) => {
      if (!(node instanceof HTMLElement)) throw Error("Expected a navigation button");
      node.click();
      await new Promise(requestAnimationFrame);
      const chat = document.querySelector("#stream");
      return { count: chat?.querySelectorAll(".report-files .result-file").length, top: chat?.scrollTop };
    };
    await group("记录组").click();
    await expect(files).toHaveCount(0);
    expect(await group("复盘组").evaluate(firstFrame)).toEqual({ count: items.length, top: position });
    await expect(page.locator(".room-title small")).toHaveText("0 位伙伴");
    await expect(page.getByRole("button", { name: "切换任务", exact: true })).toBeVisible();
    const topics = page.locator(".flow-tab");
    await expect(topics).toHaveText(["复盘组周报", "月度整理"]);
    await expect(topics.first()).toBeInViewport({ ratio: 0.98 });
    await expect(topics.last()).toBeInViewport({ ratio: 0.98 });
    await topics.last().click();
    await expect(files).toHaveCount(0);
    await expect(topics).toHaveCount(2);
    expect(await topics.first().evaluate(firstFrame)).toEqual({ count: items.length, top: position });
    const allTasks = page.getByRole("button", { name: "任务", exact: true });
    const task = (name: string) => page.locator("#drawer .drawer-body button").filter({ hasText: name });
    await allTasks.click();
    await task("月度整理").click();
    await expect(files).toHaveCount(0);
    await allTasks.click();
    expect(await task("复盘组周报").evaluate(firstFrame))
      .toEqual({ count: items.length, top: position });
    await stream.locator(".flow-result").click();
    await expect(page.locator("#drawer .report-files .result-file")).toHaveCount(items.length);
    expect(reads).toEqual(["published"]);
  } finally {
    await app.close();
  }
});
