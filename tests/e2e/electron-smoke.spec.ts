import type { DesktopChatDto } from "../../src/shared/desktop-chat";
import { setDesktopTestLocale } from "./locale";
import { _electron as electron, expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function seedReadyAgent(userDataDirectory: string): void {
  const database = new DatabaseSync(path.join(userDataDirectory, "runtime.sqlite"));
  const now = new Date().toISOString();
  try {
    database.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;");
    database.prepare(`
      INSERT INTO agent_credentials (credential_id, encrypted_blob, credential_version, created_at)
      VALUES ('credential_e2e', ?, 1, ?)`).run(new Uint8Array([1, 2, 3]), now);
    database.prepare(`
      INSERT INTO agent_connections
        (agent_connection_id, name, card_url, status, created_at, updated_at, description, skills_json,
         readiness, card_url_hash, credential_id, credential_version, origin_hash, last_validated_at)
      VALUES ('agent_e2e', 'Mana E2E', 'http://192.168.1.250/card.json', 'ACTIVE', ?, ?,
        'Disposable E2E readiness fixture', '["digital-life"]', 1, ?, 'credential_e2e', 1, ?, ?)`)
      .run(now, now, "a".repeat(64), "b".repeat(64), now);
    database.prepare(`
      INSERT INTO agent_card_snapshots
        (card_snapshot_id, agent_connection_id, card_url, card_url_hash, card_hash, name, description,
         rpc_url, origin, protocol_version, transport, authentication, streaming, skills_json, created_at)
      VALUES ('card_e2e', 'agent_e2e', 'http://192.168.1.250/card.json', ?, ?, 'Mana E2E',
        'Disposable E2E readiness fixture', 'http://192.168.1.250/rpc', 'http://192.168.1.250',
        '0.3.0', 'JSONRPC', 'bearer', 1, '["digital-life"]', ?)`)
      .run("a".repeat(64), "c".repeat(64), now);
    database.prepare("UPDATE agent_connections SET card_snapshot_id = 'card_e2e' WHERE agent_connection_id = 'agent_e2e'").run();
    database.prepare(`INSERT INTO model_source_credentials
      (provider_id, credential_type, encrypted_blob, credential_version, updated_at)
      VALUES ('joi-source:e2e', 'api_key', ?, 1, ?)`).run(new Uint8Array([4, 5, 6]), now);
    database.prepare(`INSERT INTO model_sources
      (source_id, status, active_source_revision_id, active_model_revision_id, created_at, updated_at)
      VALUES ('e2e', 'READY', NULL, NULL, ?, ?)`).run(now, now);
    database.prepare(`INSERT INTO model_source_revisions
      (source_revision_id, source_id, kind, access_mode, protocol, display_name, credential_ref, credential_version, created_at)
      VALUES ('source-revision-e2e', 'e2e', 'deepseek', 'api', 'openai', 'DeepSeek E2E', 'joi-source:e2e', 1, ?)`).run(now);
    database.prepare(`INSERT INTO model_source_model_revisions
      (model_revision_id, source_id, model_id, capability, preset_version, created_at)
      VALUES ('model-revision-e2e', 'e2e', 'deepseek-chat', 'release-tested', '2026-07-30', ?)`).run(now);
    database.prepare(`UPDATE model_sources
      SET active_source_revision_id = 'source-revision-e2e', active_model_revision_id = 'model-revision-e2e' WHERE source_id = 'e2e'`).run();
    database.prepare(`INSERT INTO model_source_health
      (source_id, status, updated_at, last_validated_at) VALUES ('e2e', 'READY', ?, ?)`).run(now, now);
    database.prepare("INSERT INTO model_source_order (source_id, position, is_primary) VALUES ('e2e', 0, 1)").run();
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  } finally {
    database.close();
  }
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
}

async function sidebarAppearance(page: Page) {
  return page.locator("#rail").evaluate((sidebar) => {
    const bounds = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const style = getComputedStyle(sidebar);
    return {
      background: style.backgroundColor,
      border: style.borderRightColor,
      bounds: bounds(sidebar),
      buttons: Array.from(sidebar.querySelectorAll(".pinned,.group"), (button) => {
        const buttonStyle = getComputedStyle(button);
        const icon = button.querySelector("svg");
        const label = button.querySelector("span");
        if (icon === null || label === null) throw new Error("Expected navigation icon and label.");
        const labelBounds = label.getBoundingClientRect();
        return {
          bounds: bounds(button),
          fontFamily: buttonStyle.fontFamily,
          fontSize: buttonStyle.fontSize,
          lineHeight: buttonStyle.lineHeight,
          gap: buttonStyle.gap,
          radius: buttonStyle.borderRadius,
          padding: buttonStyle.padding,
          icon: bounds(icon),
          label: { x: labelBounds.x, y: labelBounds.y, height: labelBounds.height },
        };
      }),
    };
  });
}

async function expectStableSidebar(page: Page): Promise<void> {
  const { version } = JSON.parse(await readFile("package.json", "utf8")) as { version: string };
  const label = page.locator("#rail .rail-foot .app-version");
  const pinned=page.locator("#rail .pinned");
  const room=page.locator("#rail .group").filter({hasText:"栖光"});
  await mkdir(path.resolve("tmp/desktop-smoke"),{recursive:true});
  await page.emulateMedia({reducedMotion:"reduce"});
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1280, 960, 768]) {
      await page.setViewportSize({height:760,width});
      const show=async()=>{
        if(width<=810)await page.getByRole("button",{name:"聊天列表",exact:true}).click();
        await expect(pinned).toBeInViewport();
      };
      await show();
      await pinned.click();
      await expect(page.locator("#text")).toHaveValue("");
      await show();
      const baseline=await sidebarAppearance(page);
      expect(baseline.buttons).toHaveLength(2);
      await expect(label).toHaveText(`v${version}`);
      await expect(label).toBeInViewport();
      expect(await label.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().bottom>window.innerHeight-90)).toBe(true);
      if(width===1280)await page.locator("#rail").screenshot({path:path.resolve(`tmp/desktop-smoke/e2e-sidebar-${colorScheme}-home.png`)});
      await room.click();
      await expect(page.locator(".room-title")).toContainText("栖光");
      await show();
      expect(await sidebarAppearance(page),`${colorScheme} · ${String(width)} · 群聊导航`).toEqual(baseline);
      if(width===1280)await page.locator("#rail").screenshot({path:path.resolve(`tmp/desktop-smoke/e2e-sidebar-${colorScheme}-group.png`)});
      await pinned.click();
      if(width===1280 && colorScheme==="light"){
        for(const destination of ["查看伙伴","定时任务","设置","用量统计","归档"]){
          await page.locator("#rail .feature-menu").click();
          await page.getByRole("dialog").getByRole("button",{name:destination,exact:true}).click();
          await expect(page.locator(".full"),destination).toBeVisible();
          await page.getByRole("button",{name:"返回聊天",exact:true}).click();
          await expect(pinned).toBeVisible();
          expect(await sidebarAppearance(page),destination).toEqual(baseline);
        }
      }
      await expectNoHorizontalOverflow(page);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("Electron completes setup, native workbench creation, and responsive joi-console paths", async () => {
  // A cold desktop run initializes the durable schema before opening its first window.
  test.setTimeout(120_000);
  const skillsRoot = await mkdtemp(path.join(tmpdir(), "joi-e2e-skills-"));
  await mkdir(path.join(skillsRoot, "example"));
  await writeFile(path.join(skillsRoot, "example", "SKILL.md"), "---\nname: example\ndescription: Disposable skill for main Joi settings.\n---\nUse the test workflow.\n");
  const application = await electron.launch({ args: ["."], env: {
    ...process.env, JOI_TEST: "1", JOI_AGENTS_SKILLS_DIR: skillsRoot,
    JOI_CLAUDE_SKILLS_DIR: path.join(skillsRoot, "empty-claude"), JOI_CODEX_SKILLS_DIR: path.join(skillsRoot, "empty-codex"),
  } });

  try {
    const window = await application.firstWindow({ timeout: 60_000 });
    await setDesktopTestLocale(window, "zh-CN");
    await expect(window).toHaveTitle("joi");
    if (process.platform === "win32" || process.platform === "linux") {
      expect(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMenuBarVisible())).toBe(false);
    }
    window.setDefaultTimeout(9000);
    await expect(window.getByRole("heading",{name:"设置管理密码"})).toBeVisible();
    const button=(name:string)=>window.getByRole("button",{name,exact:true});
    const feature=async(name:string)=>{
      await window.locator("#rail .feature-menu").click();
      await window.getByRole("dialog").getByRole("button",{name,exact:true}).click();
    };
    await window.getByLabel("管理密码").fill("correct horse battery staple");
    await window.getByLabel("确认密码").fill("correct horse battery staple");
    await window.locator(".journey-password .next").click();
    await expect(window.locator(".api-grid")).toBeVisible({timeout:15000});
    await button("稍后连接").click();
    await expect(window.locator(".first-home")).toBeVisible();
    await button("新建群聊").click();
    await window.locator("#text").fill("栖光");
    await button("创建群聊").click();
    await expect(window.locator(".room-title")).toContainText("栖光");
    const workbenchId=await window.evaluate(async()=>{
      const data=await (await fetch("/api/v1/desktop-chat")).json() as DesktopChatDto;
      return data.groups.find(group=>group.name==="栖光")?.workbenchId;
    });
    if(!workbenchId)throw new Error("Missing group");
    const userDataDirectory = await application.evaluate(({ app }) => app.getPath("userData"));
    expect(userDataDirectory).toContain("joi-e2e");

    seedReadyAgent(userDataDirectory);
    await window.reload();
    await expect(window.locator("#rail .pinned")).toBeVisible();
    await expect(window.locator("#rail .group")).toContainText("栖光");
    await expectStableSidebar(window);

    await window.setViewportSize({ height: 760, width: 960 });
    await feature("设置");
    const modelSource = window.locator(".model-source-item").filter({ hasText: "DeepSeek E2E" });
    await expect(modelSource).toBeVisible();
    expect(await modelSource.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(600);
    await expectNoHorizontalOverflow(window);
    await mkdir(path.resolve("tmp/desktop-smoke"), { recursive: true });
    await window.screenshot({ path: path.resolve("tmp/desktop-smoke/e2e-model-source-960.png") });

    await window.getByRole("tab", { name: "技能", exact: true }).click();
    const skill = window.getByRole("checkbox", { name: /example/ });
    await expect(skill).not.toBeChecked();
    await skill.check();
    await window.getByRole("button", { name: "保存技能选择" }).click();
    await expect(window.getByText("技能选择已保存，下次思考时生效。")).toBeVisible();
    await expectNoHorizontalOverflow(window);
    await window.screenshot({ path: path.resolve("tmp/desktop-smoke/e2e-joi-skills-960.png") });
    await window.getByRole("tab", { name: "模型连接", exact: true }).click();
    await window.getByRole("tab", { name: "技能", exact: true }).click();
    await expect(skill).toBeChecked();
    await skill.uncheck();
    await window.getByRole("button", { name: "保存技能选择" }).click();
    await expect(window.getByText("技能选择已保存，下次思考时生效。")).toBeVisible();
    await window.getByRole("tab", { name: "模型连接", exact: true }).click();

    await window.getByRole("button", { name: "添加连接" }).click();
    const embeddedNetworkTitle = window.getByRole("heading", { name: "连接一个模型" });
    await expect(embeddedNetworkTitle).toBeVisible();
    const embeddedNetworkTitleBox = await embeddedNetworkTitle.boundingBox();
    expect(embeddedNetworkTitleBox?.width).toBeGreaterThan(400);
    expect(embeddedNetworkTitleBox?.height).toBeLessThan(40);
    await expect(window.getByText("第一次见面",{exact:true})).toHaveCount(0);
    await expectNoHorizontalOverflow(window);
    await window.screenshot({ path: path.resolve("tmp/desktop-smoke/e2e-model-source-setup-960.png") });

    await button("返回聊天").click();
    await feature("查看伙伴");
    await expect(window.getByText("Mana E2E")).toBeVisible();
    await button("创建伙伴").click();
    await expect(window.getByRole("heading",{name:"创建伙伴"})).toBeVisible();
    await window.getByRole("tab", { name: "高级" }).click();
    const toolChoices = window.getByRole("group", { name: "工具白名单" });
    await expect(toolChoices).toBeVisible();
    expect(await toolChoices.locator(".tool-choice").first().evaluate((element) => getComputedStyle(element).borderRadius)).toBe("8px");
    await window.screenshot({ path: path.resolve("tmp/desktop-smoke/e2e-tool-choices-960.png") });
    await button("返回聊天").click();
    const room=window.locator("#rail .group-item").filter({hasText:"栖光"});
    await room.locator(".group").click();
    expect(await window.evaluate(()=>innerWidth)).toBe(960);
    await expectNoHorizontalOverflow(window);
    await button("群资料").click();
    await window.locator("#drawer").getByRole("button",{name:/群上下文/u}).click();
    const fields=window.locator("#context");
    await expect(fields.locator("input[name=name]")).toHaveValue("栖光");
    await fields.locator("input[name=project]").fill("长期事务");
    await fields.locator("textarea[name=scope]").fill("整理长期计划与事实");
    await fields.locator("textarea[name=persona]").fill("尊重事实，持续整理长期事务。");
    await fields.getByRole("button",{name:"保存"}).click();
    await expect(window.locator("#drawer")).toContainText("整理长期计划与事实");
    await expectNoHorizontalOverflow(window);
    await button("自主进化").click();
    await expect(window.locator(".workbench-evolution-panel")).toHaveCSS("grid-template-columns", /^\d+(?:\.\d+)?px$/u);
    // Fresh installs require explicit opt-in before any background model budget is available.
    const globalLearning = window.getByRole("checkbox", { name: "启用全局方法学习", exact: true });
    const participation = window.getByRole("checkbox", { name: "本工作台参与方法学习", exact: true });
    await expect(globalLearning).not.toBeChecked();
    await expect(participation).not.toBeChecked();
    await expect(window.getByRole("status").filter({ hasText: "方法学习已关闭" })).toBeVisible();
    await expect(window.getByRole("radio", { name: "中（每日 150 次）" })).toBeChecked();
    await globalLearning.click();
    await expect(globalLearning).toBeChecked();
    await expect(window.getByText("已更新方法学习设置")).toBeVisible();
    await participation.click();
    await expect(participation).toBeChecked();
    await window.getByRole("radio", { name: "低（每日 50 次）" }).click();
    await expect(window.getByRole("radio", { name: "低（每日 50 次）" })).toBeChecked();
    await window.getByRole("radio", { name: "关（只记录经验）" }).click();
    await expect(globalLearning).not.toBeChecked();
    await expect(participation).toBeChecked();
    await expect(window.getByRole("radio", { name: "关（只记录经验）" })).toBeChecked();
    await expectNoHorizontalOverflow(window);
    for(const value of await window.locator(".evolution-budget-options strong").all()){
      expect(await value.evaluate(el=>el.getBoundingClientRect().height)).toBeLessThan(32);
    }
    await window.screenshot({ path: path.resolve("tmp/desktop-smoke/e2e-evolution-960.png") });
    await globalLearning.click();
    await expect(globalLearning).toBeChecked();
    await expect(window.getByText("积累任务经验", { exact: true })).toBeVisible();
    await expect(window.getByText("尚无可复现缺陷案例", { exact: true })).toBeVisible();

    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
    await window.locator("#rail .pinned").click();
    const composer=window.locator(".desk-composer");
    await expect(composer).toBeVisible();
    await window.getByLabel("输入消息",{exact:true}).focus();
    await expect(button("Joi 自动判断")).toBeVisible();
    const composerBox = await composer.boundingBox();
    expect(composerBox).not.toBeNull();
    expect(760 - ((composerBox?.y ?? 0) + (composerBox?.height ?? 0))).toBeCloseTo(24,0);
    await window.screenshot({ path: path.resolve("tmp/desktop-smoke/e2e-joi-composer-960.png") });

    await window.setViewportSize({height:900,width:768});
    expect(await window.evaluate(()=>innerWidth)).toBe(768);
    await button("聊天列表").click();
    await room.locator(".group").click();
    await button("群资料").click();
    await window.locator("#drawer").getByRole("button",{name:/群上下文/u}).click();
    await expect(window.locator("#context input[name=project]")).toHaveValue("长期事务");
    await button("返回").click();
    await expect(button("成员执行记录")).toHaveCount(0);
    // AC-60: exercise the real built renderer with disposable HTTP projections.
    const agent = {
      agentId: "stream-e2e", workbenchId, canDelete: false, createdAt: "2026-09-18T10:00:00Z",
      engine: "pi-core", lastActivityAt: "2026-09-18T10:00:00Z", partnerId: "fixture", partnerName: "滚动搭档",
      sessionPolicy: "EPHEMERAL", status: "RUNNING", transport: "LOCAL",
    };
    let messageCount = 125;
    let historyReads = 0;
    await window.route("**/api/v1/workbenches/*/agents**", async route => {
      const url = new URL(route.request().url());
      if (!url.pathname.endsWith("/conversation")) { await route.fulfill({ json: { items: [agent] } }); return; }
      expect(url.searchParams.get("latest")).toBe("true");
    expect(url.searchParams.get("runId")).toBe("stream-run");
      const before = Number(url.searchParams.get("cursor") ?? messageCount);
      if (url.searchParams.has("cursor")) historyReads += 1;
      const start = Math.max(0, before - 50);
      await route.fulfill({ json: { agent, ...(start > 0 ? { nextCursor: String(start) } : {}),
        items: Array.from({ length: before - start }, (_, i) => ({
          entryId: `stream-${String(start + i)}`, sequence: start + i, kind: "MARKDOWN", role: "AGENT",
          createdAt: new Date(Date.UTC(2026, 8, 18, 10, 0, start + i)).toISOString(), text: `消息 ${String(start + i)}`,
        })),
      } });
    });
    let feedUnavailable = false;
    await window.route("**/api/v1/joi/home-feed", route => feedUnavailable
      ? route.fulfill({ status: 503, json: { error: { code: "test_feed_unavailable", message: "unavailable" } } })
      : route.fulfill({ json: {
      thinking: [], unassignedActions: [], goals: [{
        goalId: "stream-goal", title: "长任务跟进", status: "RUNNING", agentCount: 1, canDelete: false,
        workbench: { workbenchId, name: "栖光" }, updatedAt: agent.createdAt,
        work: { active: 1, completed: 0, failed: 0, total: 2 },
        harness: { destination: "完整验证最新消息的可见性。".repeat(24), topPaths: [], decisionCount: 1, fogCount: 0, currentLayer: 1 },
      }],
    } }));
    await window.route(url => url.pathname === "/api/v1/desktop-chat/tasks/stream-goal" && url.searchParams.get("cards") === "100", route => route.fulfill({json:{goalId:"stream-goal",original:"长任务跟进",files:[],assignments:[{workId:"stream-work",partnerId:agent.partnerId,name:agent.partnerName,title:"核对交付状态",agentId:agent.agentId,runId:"stream-run",latest:[],status:"RUNNING",dependencies:[],createdAt:agent.createdAt,updatedAt:agent.createdAt}],answers:[]}}));
    await window.route("**/api/v1/joi/goals/stream-goal/interjections*",route=>route.fulfill({json:{items:[]}}));
    await window.setViewportSize({height:900,width:1440});
    await window.reload();
    const runningGoal=window.locator("#activity-items button").filter({hasText:"长任务跟进"});
    await expect(runningGoal.getByText("进行中",{exact:true})).toBeVisible();
    feedUnavailable=true;
    const connection=window.getByText("状态更新已断开，显示上次的记录。",{exact:true});
    await expect(connection).toBeVisible({timeout:12000});
    await expect(runningGoal.getByText("进行中",{exact:true})).toBeVisible();
    await expect(runningGoal.getByText("排队中",{exact:true})).toHaveCount(0);
    await expect(runningGoal.getByText("已完成",{exact:true})).toHaveCount(0);
    feedUnavailable=false;
    await button("重新连接状态更新").click();
    await expect(connection).toHaveCount(0);
    await runningGoal.click();
    await expect(button("执行记录")).toHaveCount(0);
    await window.locator(".agent-progress .task-head").click();
    const stream = window.getByRole("log", { name: "伙伴对话" });
    await expect(stream.getByText("消息 124", { exact: true })).toBeInViewport();
    messageCount = 126;
    await expect(stream.getByText("消息 125", { exact: true })).toBeInViewport();
    await stream.evaluate(element => { element.scrollTop = 0; });
    await expect.poll(() => historyReads).toBeGreaterThan(0);
    await expect(stream.getByText("消息 25", { exact: true })).toBeAttached();
    await expect.poll(() => stream.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    messageCount = 127;
    await expect(stream.getByText("消息 126", { exact: true })).toBeAttached();
    await expect(stream.getByText("消息 126", { exact: true })).not.toBeInViewport();
    await window.getByRole("button", { name: "回到最新" }).click();
    await expect(stream.getByText("消息 126", { exact: true })).toBeInViewport();
    await window.screenshot({ path: path.resolve("tmp/desktop-smoke/e2e-agent-stream-latest.png") });
    await button("返回").click();
    await expectNoHorizontalOverflow(window);
    await window.setViewportSize({ height: 900, width: 768 });
    await window.unroute("**/api/v1/joi/home-feed");
    await window.reload();
    await button("聊天列表").click();
    await expectNoHorizontalOverflow(window);
    await window.screenshot({path:path.resolve("tmp/desktop-smoke/e2e-console-768.png")});
    const chooseDelete=async()=>{
      await room.hover();
      await room.getByRole("button",{name:/更多操作/u}).click();
      await window.getByRole("menuitem",{name:"删除"}).click();
    };
    await chooseDelete();
    await expect(window.getByRole("dialog")).toContainText("不会删除工作区文件");
    await window.screenshot({path:path.resolve("tmp/desktop-smoke/e2e-workbench-removal-768.png")});
    await button("取消").click();
    await expect(room).toHaveCount(1);
    await chooseDelete();
    await window.getByRole("dialog").getByRole("button",{name:"删除",exact:true}).click();
    await expect(window.getByRole("dialog")).toHaveCount(0);
    await expect(room).toHaveCount(0);
    await expect(window.locator("#text")).toBeVisible();
  } finally {
    await application.close();
    await rm(skillsRoot, { recursive: true, force: true });
  }
});
