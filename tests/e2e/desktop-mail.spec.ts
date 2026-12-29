import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { connectModel, reply, type Block } from "./desktop-model";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { _electron as electron, expect, test, type Locator } from "@playwright/test";
import { createRoom, enterDesktop, feature } from "./desktop-helpers";
import { setDesktopTestLocale, waitForDesktopTestReady } from "./locale";

async function launchMailDesktop() {
  const info = test.info();
  const root = info.outputPath("catalog");
  await mkdir(root, { recursive: true });
  const env = {
    ...process.env,
    JOI_TEST: "1",
    JOI_AGENTS_SKILLS_DIR: root,
    JOI_CODEX_SKILLS_DIR: root,
    JOI_CLAUDE_SKILLS_DIR: root,
  };
  Reflect.deleteProperty(env, "VITE_DEV_SERVER_URL");
  Reflect.deleteProperty(env, "JOI_DEV_USER_DATA_DIR");
  return electron.launch({ args: ["."], env });
}

test("J29/J32 exchanges mail between real desktop groups and preserves the underlying chat while resizing", async () => {
  const info = test.info();
  test.setTimeout(150_000);
  const app = await launchMailDesktop();
  const child = app.process();
  try {
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await app.firstWindow({ timeout: 60_000 });
    page.setDefaultTimeout(60_000);
    await setDesktopTestLocale(page, "zh-CN");
    page.setDefaultTimeout(12_000);
    await page.setViewportSize({ width: 1440, height: 920 });
    await enterDesktop(page);
    await createRoom(page, "读者研究");
    await createRoom(page, "灵感周刊");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const box = page.locator("#mail-window");
    const capture = (name: string) => page.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled" });
    const drag = async (node: Locator, dx: number, dy: number) => {
      const b = await node.boundingBox();
      if (!b) throw Error("Missing window handle");
      const x = b.x + b.width / 2,
        y = b.y + b.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 7 });
      await page.mouse.up();
    };
    const fit = async () => {
      const overflow = await box.evaluate((el) =>
        [
          ...el.querySelectorAll<HTMLElement>(
            "#mail-desk, #mail-nav, #mail-reader, .letter-scroll, .mail-compose,.mail-rows, .mail-tools",
          ),
        ]
          .filter((node) => node.clientWidth && node.scrollWidth - node.clientWidth > 2)
          .map((node) => node.id || node.className),
      );
      expect.soft(overflow).toEqual([]);
    };
    const input = page.locator("#text");
    await input.fill("帮我核对上次选题投票的结果，这期从哪里讲起更合适？");
    await button("提及群成员").click();
    await expect(page.locator(".other-rooms .row")).toHaveCount(1);
    await page.locator(".other-rooms .row").click();
    await button("发送邮件").click();
    await expect(page.locator(".mini-letter")).toHaveCount(1);
    await expect(page.locator(".flow-item")).toHaveCount(0);
    await input.fill("留在主聊天中的草稿");
    await button("打开读者研究的邮箱").click();
    await expect(box.locator(".letter h1")).toContainText("帮我核对上次选题");
    await expect(box.locator(".mail-tools .mail-dot.pending")).toBeVisible();
    await expect(page.locator(".room-title")).toContainText("灵感周刊");
    await expect(box.locator(".mail-grip")).toHaveCount(8);
    await capture("inbox");
    await fit();
    const bounds = () =>
      box.evaluate((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      });
    const initial = await bounds();
    expect(initial.width).toBe(1240);
    await drag(box.locator(".mail-caption"), -43, -29);
    expect((await bounds()).x).toBeLessThan(initial.x - 20);
    const listDivider = page.getByRole("separator", { name: "调整邮件列表宽度" });
    const listWidth = () => page.locator("#mail-list").evaluate((el) => el.clientWidth);
    const width = await listWidth();
    await listDivider.press("ArrowLeft");
    expect(await listWidth()).toBeLessThan(width);
    await listDivider.dblclick();
    expect(await listWidth()).toBe(width);
    await drag(box.locator('[data-edge="se"]'), -545, -154);
    const compact = await bounds();
    expect(compact.width).toBeLessThan(740);
    await expect(box.locator("#mail-list")).toBeVisible();
    await box.locator(".mail-row").first().click();
    await expect(box.locator("#mail-reader")).toBeVisible();
    await fit();
    await capture("narrow");
    const exportBody = box.getByRole("button", { name: "导出全文" });
    await exportBody.click();
    await expect(box.getByRole("menuitem", { name: "导出 PNG" })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(exportBody).toBeFocused();
    await expect(box.getByRole("menu")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(box.locator("#mail-list")).toBeVisible();
    await box.locator(".mail-caption").dblclick();
    await expect(box).toHaveClass(/maximized/u);
    expect((await bounds()).width).toBe(1440);
    await button("还原邮箱").click();
    expect(await bounds()).toEqual(compact);
    await button("最大化邮箱").click();
    await drag(box.locator(".mail-caption"), -70, 80);
    await expect(box).not.toHaveClass(/maximized/u);
    expect((await bounds()).width).toBe(compact.width);
    const corner = box.locator('[data-edge="se"]');
    await drag(corner, 300 - compact.width, 340 - compact.height);
    const minimum = await bounds();
    expect(minimum).toMatchObject({ width: 320, height: 360 });
    await fit();
    await capture("minimum");
    await expect.soft(box.locator(".mail-row").first()).toBeInViewport({ ratio: 1, timeout: 1000 });
    await button("写邮件").click();
    await expect(page.getByLabel("邮件正文")).toBeVisible();
    await fit();
    await capture("small-compose");
    await expect.soft(box.locator(".mail-compose textarea")).toBeInViewport({ ratio: 1, timeout: 1000 });
    await expect.soft(box.getByRole("button", { name: "发送邮件", exact: true })).toBeInViewport({ ratio: 1, timeout: 1000 });
    await page.keyboard.press("Escape");
    await expect(box.locator("#mail-list")).toBeVisible();
    await drag(corner, 850 - minimum.width, 620 - minimum.height);
    await expect(box.locator("#mail-list")).toBeVisible();
    await expect(box.locator("#mail-reader")).toBeVisible();
    await fit();
    await capture("two-columns");
    await button("最大化邮箱").click();
    await button("归档").click();
    await expect(box.locator(".mail-row")).toHaveCount(0);
    await box.locator("#mail-nav nav button").filter({ hasText: "已归档" }).click();
    await expect(box.locator(".mail-tools .mail-dot.pending")).toBeVisible();
    await button("移回").click();
    await box.locator("#mail-nav nav button").filter({ hasText: "收件箱" }).click();
    await button("回复").click();
    await page.getByLabel("邮件正文").fill("128 位读者参与投票，**76 位**希望了解 AI 协作。");
    await button("发送邮件").click();
    await expect(box.locator(".letter-body")).toContainText("128 位读者");
    await expect(box.locator(".letter-body strong")).toHaveText("76 位");
    await button("关闭邮箱").click();
    await expect(input).toHaveValue("留在主聊天中的草稿");
    await expect(page.locator(".mini-letter")).toContainText("128 位读者");
    await expect(page.locator("header .mail-dot.done")).toBeVisible();
    await capture("mini");
    await page.locator(".mini-letter").click();
    await expect(box.locator(".letter-body")).toContainText("128 位读者");
    await expect(box).toHaveClass(/maximized/u);
    await button("写邮件").click();
    await page.getByLabel("收件人", { exact: true }).selectOption("joi");
    await page.getByLabel("主题", { exact: true }).fill("本周选题");
    const body = "## 下周选题\n\n请汇总**选题**并参考 `brief.txt`。\n\n| 时间 | 内容 |\n|---|---|\n| 周五 | 发布 |";
    await page.getByLabel("邮件正文").fill(body);
    await page.getByLabel("邮件正文").evaluate(node => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File(["brief"], "brief.txt", { type: "text/plain" }));
      node.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    });
    await expect(box.locator(".mail-file-name")).toHaveText("brief.txt");
    const bitmap = Buffer.from(
      "424d3a00000000000000360000002800000001000000010000000100180000000000040000000000000000000000000000000000000042783300",
      "hex",
    );
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      box.getByRole("button", { name: "添加附件", exact: true }).click(),
    ]);
    await chooser.setFiles({ name: "样图.bmp", mimeType: "image/bmp", buffer: bitmap });
    await expect(box.locator(".mail-file-name")).toHaveText(["brief.txt", "样图.bmp"]);
    await button("关闭邮箱").click();
    await expect(box).toHaveCount(0);
    await expect(page.locator("header .mail-dot")).toHaveCount(0);
    await button("打开灵感周刊的邮箱").click();
    await box.locator("#mail-nav nav button").filter({ hasText: "草稿" }).click();
    await box.locator(".mail-row").first().click();
    await expect(page.getByLabel("邮件正文")).toHaveValue(body);
    await expect(box.locator(".mail-file-name")).toHaveText(["brief.txt", "样图.bmp"]);
    await fit();
    await capture("compose");
    await button("发送邮件").click();
    await expect(box.locator(".letter h1")).toHaveText("本周选题");
    await page.getByLabel("切换邮箱").selectOption("joi");
    await expect(page.getByLabel("切换邮箱")).toHaveValue("joi");
    await expect(box.locator(".letter h1")).toHaveText("本周选题");
    await expect(box.locator(".letter-body h2")).toHaveText("下周选题");
    await expect(box.locator(".letter-body table")).toBeVisible();
    for (const [filename, bytes] of [["brief.txt", Buffer.from("brief")], ["样图.bmp", bitmap]] as const) {
      const download = box.getByRole("button", { name: "下载 " + filename });
      await expect(download).toBeVisible();
      const target = info.outputPath("received-" + filename);
      await app.evaluate(({ session }, path) => {
        session.defaultSession.once("will-download", (_event, item) => item.setSavePath(path));
      }, target);
      await download.click();
      await expect.poll(async () => (await readFile(target).catch(() => Buffer.alloc(0))).equals(bytes)).toBe(true);
    }
    await fit();
    await capture("mail-markdown");
    const downloads = join(await app.evaluate(({ app }) => app.getPath("userData")), "downloads", "Joi");
    for (const format of ["md", "pdf", "png"]) {
      await exportBody.click();
      await expect(box.getByRole("menu")).toBeInViewport({ ratio: 1 });
      await box.getByRole("menuitem", { name: "导出 " + format.toUpperCase() }).click();
      await expect(box.getByRole("status")).toContainText("已保存", { timeout: 20_000 });
      const file = (await readdir(downloads)).find(name => name.endsWith("." + format));
      if (!file) throw new Error("Missing exported mail");
      const bytes = await readFile(join(downloads, file));
      if (format === "md") expect(bytes.equals(Buffer.from(body))).toBe(true);
      else if (format === "pdf") expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
      else expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    }
    await expect(box.locator(".mail-tools .mail-dot.pending")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
  } finally {
    // A failed assertion can leave the disposable host inside a modal during teardown.
    const cleanup = setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, 15_000);
    try {
      await app.close();
    } finally {
      clearTimeout(cleanup);
    }
  }
});

const mailRequests = [
  {
    text: "核实读者投票结果并给出选题方向",
    title: "核实读者投票结果并给出本期周刊值得关注的选题方向",
    result: "76 位读者希望了解 AI 协作。",
  },
  { text: "确认周刊发布时间", title: "确认周刊发布时间", result: "周五上午 10 点发布。" },
];

async function localMailModel() {
  const answered = new Set<string>();
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let sequence = 0;
  let checks = 0;
  let sawMailScope = false;
  const groupAccess = { history: false, dispatch: false, context: false };
  const requestIds = new Map<string, string>();
  async function handle(request: IncomingMessage, response: ServerResponse) {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(Buffer.from(chunk as Uint8Array));
    const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as {
      messages?: unknown;
      system?: unknown;
      tools?: { name: string }[];
    };
    const history = JSON.stringify(body.messages);
    const tools = body.tools?.map((tool) => tool.name) ?? [];
    const seq = ++sequence;
    const call = (name: string, input: Record<string, unknown>): Block => ({
      type: "tool_use",
      name,
      input,
      id: "call-" + String(seq),
    });
    if (tools.includes("create_group")) {
      const groupTitle = history.includes("读者研究") && !history.includes("灵感周刊") ? "读者研究" : "灵感周刊";
      reply(response, seq, [call("create_group", { groupTitle, scope: "编辑与选题", partnerIds: ["scenario_starter_lime"] })]);
      return;
    }
    if (tools.includes("classify_mail")) {
      checks++;
      const receipt = /M-[a-f0-9-]{36}/u.exec(history)?.[0];
      if (receipt) {
        const decision = history.includes("只用来信润色")
          ? { ids: [receipt], reply: "祝你周末愉快！" }
          : { ids: [receipt], title: "确认周刊发布时间", host: requestIds.get("handler") };
        reply(response, seq, [call("classify_mail", { decisions: [decision] })]);
        return;
      }
      const decisions = mailRequests
        .map(({ text, title }) => ({ ids: [requestIds.get(text)], title }))
        .filter((d) => d.ids[0] && history.includes(d.ids[0]));
      reply(response, seq, [call("classify_mail", { decisions })]);
      return;
    }
    if (tools.length === 1 && tools[0] === "reply" && history.includes("MAIL_REPLY")) {
      reply(response, seq, [call("reply", { text: "Joi 已确认，周五上午 10 点发布。" })]);
      return;
    }
    if (tools.includes("title")) {
      reply(response, seq, [call("title", { taskTitle: "读者投票" })]);
      return;
    }
    const item = mailRequests.find((r) => history.includes(r.text));
    if (!item) {
      reply(response, seq, [{ type: "text", text: "OK" }]);
      return;
    }
    await hold;
    answered.add(item.text);
    const instructions=JSON.stringify(body.system ?? "");
    if (instructions.includes("external mail") || history.includes("external mail")) {
      groupAccess.history ||= tools.includes("workbench_read_history");
      groupAccess.dispatch ||= tools.includes("work_dispatch");
      groupAccess.context ||= (history+instructions).includes("编辑与选题") && !(history+instructions).includes("Use only the supplied content");
    }
    sawMailScope ||= history.includes("mailRequest") || JSON.stringify(body.system ?? "").includes("mailRequest");
    reply(response, seq, [{ type: "text", text: item.result }]);
  }
  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing disposable model port");
  return {
    url: "http://127.0.0.1:" + String(address.port),
    requestIds,
    release,
    groupAccess,
    status: () => ({ checks, sawMailScope, answered: answered.size }),
    close: () => {
      release();
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("J30/J31 runs the real scheduler, delivers through Joi and restores the same temporary task", async () => {
  const info = test.info();
  test.setTimeout(180_000);
  const model = await localMailModel();
  const app = await launchMailDesktop().catch(async (error: unknown) => {
    await model.close();
    throw error;
  });
  const child = app.process();
  let db: DatabaseSync | undefined;
  try {
    const profile = await app.evaluate(({ app }) => app.getPath("userData"));
    expect(profile).toContain("joi-e2e");
    const page = await app.firstWindow({ timeout: 60_000 });
    page.setDefaultTimeout(60_000);
    await setDesktopTestLocale(page, "zh-CN");
    await waitForDesktopTestReady(page);
    page.setDefaultTimeout(15_000);
    await connectModel(page, model.url);
    await page.reload();
    await page.setViewportSize({ width: 1440, height: 920 });
    await createRoom(page, "读者研究");
    await createRoom(page, "灵感周刊");
    const input = page.locator("#text");
    const box = page.locator("#mail-window");
    const action = (name: string) => page.getByRole("button", { name, exact: true });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled" });
    for (const [i, item] of mailRequests.entries()) {
      await input.fill("@读者研究 " + item.text);
      await action("发送邮件").click();
      await expect(page.locator(".mini-letter")).toHaveCount(i + 1);
    }
    await action("打开读者研究的邮箱").click();
    await expect(box.locator(".mail-row")).toHaveCount(2);
    await expect(box.locator(".mail-tools .mail-dot.pending")).toBeVisible();

    // Advance only the wake-up on this disposable runtime. The normal host and model own all subsequent transitions.
    db = new DatabaseSync(join(profile, "runtime.sqlite"));
    db.exec("PRAGMA busy_timeout=5000");
    for (const row of db.prepare("SELECT body,id FROM desktop_mail_letters WHERE kind='request'").all())
      model.requestIds.set(String(row.body), String(row.id));
    expect(model.requestIds.size).toBe(2);
    expect(model.status().checks).toBe(0);
    db.prepare("UPDATE desktop_mail_checks SET next_at=?").run(new Date().toISOString());
    await expect(box.locator(".mail-tools .mail-dot.running")).toBeVisible({ timeout: 20000 });
    await expect(box.locator(".mail-row .mail-dot.running")).toHaveCount(2);
    await expect(page.locator(".room-title")).toContainText("灵感周刊");
    await shot("running");
    await action("查看任务单").click();
    await expect(page.locator(".room-title")).toContainText("读者研究");
    await expect(page.locator(".flow-tab .mail-task-icon")).toHaveCount(2);
    await expect(page.locator(".mail-taskbar")).toContainText("灵感周刊");
    await expect(page.locator(".mail-request-card")).toBeVisible();
    await page.locator(".switch-task").click();
    const menu = page.locator(".task-options");
    await expect(menu.locator('[role="option"]')).toHaveCount(2);
    const heights = await menu.evaluate((el) => [...el.querySelectorAll("button")].map((b) => b.clientHeight));
    expect(new Set(heights).size).toBe(1);
    expect(await menu.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await shot("switcher");
    const card = page.locator(".joi-turn .mail-request-card");
    const content = await card.innerText();
    const original = mailRequests.find(item => content.includes(item.text));
    if (!original) throw Error("Missing original request");
    expect(content.split(original.text)).toHaveLength(2);
    expect(await card.locator("strong").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    model.release();
    await expect(page.locator(".mail-taskbar .mail-expiry")).toBeVisible({ timeout: 40000 });
    await expect(page.locator("header .mail-dot.done")).toBeVisible({ timeout: 35000 });
    await shot("result");
    const visible = () =>
      db
        ?.prepare("SELECT goal_id FROM desktop_mail_jobs WHERE hidden=0 ORDER BY goal_id")
        .all()
        .map((r) => String(r.goal_id));
    const before = visible();
    expect(before).toHaveLength(2);
    await action("立即隐藏").click();
    await expect(box.locator(".letter-job")).toContainText("已回复");
    expect(visible()).toHaveLength(1);
    await expect(box.locator(".mail-tools .mail-dot.done")).toBeVisible({ timeout: 1500 });
    await shot("hidden");
    await action("查看任务单").click();
    await expect(box).toHaveCount(0);
    expect(visible()).toEqual(before);
    await action("取消倒计时，永久保留此任务").click();
    await expect(page.locator(".mail-taskbar")).toContainText("已保留");
    await action("返回邮件").click();
    await expect(box.locator(".mail-kept")).toHaveCount(1);
    await shot("kept");
    await action("关闭邮箱").click();
    await action("灵感周刊").click();
    await expect(page.locator(".mini-answer")).toHaveCount(2);
    expect(model.status()).toMatchObject({ checks: 1, sawMailScope: true, answered: 2 });
    for (const item of mailRequests) await expect(page.locator(".mini-answer").filter({ hasText: item.result })).toBeVisible();
    expect(db.prepare("SELECT count(*) AS total FROM desktop_mail_letters WHERE kind='response'").get()?.total).toBe(2);
  } finally {
    db?.close();
    await model.close();
    const cleanup = setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, 15_000);
    try {
      await app.close();
    } finally {
      clearTimeout(cleanup);
    }
  }
});

// Desktop mail setup includes one-time credentials that must stay out of trace archives.
test.use({ trace: "off" });
test.describe("remote writing in a disposable desktop", () => {
  test("J33–36 issues and revokes a key, routes separate receipts and returns the two Joi replies", async () => {
    test.setTimeout(150_000);
    const model = await localMailModel();
    const app = await launchMailDesktop().catch(async (error:unknown)=>{await model.close();throw error;});
    let db: DatabaseSync | undefined;
    try {
      const profile = await app.evaluate(({ app })=>app.getPath("userData"));
      expect(profile).toContain("joi-e2e");
      const page = await app.firstWindow({timeout:60_000});
      await setDesktopTestLocale(page,"zh-CN");
      await waitForDesktopTestReady(page);
      await connectModel(page,model.url);
      await page.reload();
      await page.setViewportSize({width:1440,height:920});
      await createRoom(page,"灵感周刊");
      await feature(page,"设备连接");
      const panel=page.locator(".letter-settings");
      const button=(name:string)=>panel.getByRole("button",{name,exact:true});
      await button("新建密钥").click();
      await panel.getByLabel("名称",{exact:true}).fill("Studio");
      await button("创建密钥").click();
      await expect(button("完成")).toBeVisible();
      model.release();
      db = new DatabaseSync(join(profile,"runtime.sqlite"));
      db.exec("PRAGMA busy_timeout=5000");
      const host=db.prepare("SELECT workbench_id FROM workbenches WHERE name=?").get("灵感周刊");
      if(!host)throw new Error("missing test group");
      model.requestIds.set("handler",String(host.workbench_id));
      const submitted=await page.evaluate(async()=>{
        const key=document.querySelector(".letter-edit code")?.textContent;
        if(!key)throw new Error("missing one-time value");
        const origin=(await window.digitalLifeDesktop?.getRuntimeInfo())?.apiOrigin??location.origin;
        const url=origin+"/api/v1/letters";
        const headers={Authorization:"Bearer "+key};
        const web=await fetch(origin+"/write",{credentials:"omit"});
        const receipts=await Promise.all(["只用来信润色","确认周刊发布时间"].map(async subject=>{
          const response=await fetch(url,{method:"POST",credentials:"omit",
            headers:{...headers,"Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},
            body:JSON.stringify({subject,body:subject,recipient:{kind:"joi"},
              ...(subject==="确认周刊发布时间" ? {attachments:[{filename:"brief.txt",mimeType:"text/plain",bytes:"YWJj"}]} : {})})});
          if(response.status!==202)throw new Error("send failed "+String(response.status));
          return (await response.json() as {id:string}).id;
        }));
        return {page:web.ok&&(await web.text()).includes("assets/write-"),unique:new Set(receipts).size};
      });
      expect(submitted).toEqual({page:true,unique:2});
      db.prepare("UPDATE desktop_mail_checks SET next_at=?").run(new Date().toISOString());
      await expect.poll(()=>db?.prepare("SELECT count(*) AS n FROM remote_letter_status WHERE state='replied'").get()?.n,{timeout:60000}).toBe(2);
      expect(db.prepare("SELECT count(*) AS n FROM desktop_mail_jobs").get()?.n).toBe(1);
      expect(db.prepare(`SELECT count(*) AS n FROM desktop_mail_jobs j JOIN joi_inbox_attachments i ON j.goal_id=i.input_id
        JOIN desktop_mail_files f ON i.attachment_id=f.attachment_id JOIN remote_letters r ON r.id=f.letter_id`).get()?.n).toBe(1);
      const checks=await page.evaluate(async()=>{
        const origin=(await window.digitalLifeDesktop?.getRuntimeInfo())?.apiOrigin??location.origin;
        const headers={Authorization:"Bearer "+(document.querySelector(".letter-edit code")?.textContent??"")};
        const url=origin+"/api/v1/letters";
        const rows=await (await fetch(url,{headers,credentials:"omit"})).json() as {id:string;unread:boolean}[];
        const events=await Promise.all(rows.map(async row=>(await fetch(url+"/"+row.id+"/events",{headers,credentials:"omit"})).text()));
        return [rows.every(row=>row.unread),events.every(value=>value.includes("event: reply")),events.some(value=>value.includes("祝你周末愉快")),events.some(value=>value.includes("Joi 已确认"))];
      });
      expect(checks).toEqual([true,true,true,true]);
      expect(model.groupAccess).toEqual({ history: true, dispatch: true, context: true });
      await button("完成").click();
      await expect(panel.locator(".letter-edit")).toHaveCount(0);
      await panel.screenshot({path:test.info().outputPath("letter-settings.png")});
      await app.evaluate(({ clipboard }) => {
        Object.defineProperty(clipboard, "writeText", { value: (value: string) => {
          if (!value.startsWith("joi_mail_")) throw new Error("Unexpected clipboard content");
          Object.defineProperty(clipboard, "copiedWritingKey", { value: true });
        } });
      });
      await button("复制密钥").click();
      await expect(button("已复制")).toBeVisible();
      expect(await app.evaluate(({ clipboard }) => Reflect.has(clipboard, "copiedWritingKey"))).toBe(true);
      await button("管理").click();
      await expect(button("飞书授权")).toHaveCount(0);
      await button("撤销").click();
      await button("确认").click();
      await expect(panel.getByText("还没有写信密钥。")).toBeVisible();
      expect(db.prepare("SELECT count(*) AS n FROM letter_keys WHERE verifier IS NOT NULL").get()?.n).toBe(0);
    } finally {
      db?.close();
      try { await app.close(); } finally {await model.close();}
    }
  });
});
