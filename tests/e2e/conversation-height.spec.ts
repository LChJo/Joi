import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("long conversation history and transcript scroll without clipping the composer", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "joi-chat-layout-"));
  const entry = path.join(root, "main.cjs");
  await writeFile(entry, `const {app,BrowserWindow}=require('electron');
app.setPath('userData', ${JSON.stringify(path.join(root, "userdata"))});
app.whenReady().then(()=>{const w=new BrowserWindow({width:1280,height:480,useContentSize:true});w.loadURL('data:text/html,fixture');});`);
  const application = await electron.launch({ args: [entry] });
  try {
    const page = await application.firstWindow();
    await page.setContent(`<div class="app-shell navigation-collapsed"><aside class="sidebar"></aside><main class="console-main"><div class="conversation-layout workspace-hidden"><aside class="conversation-history"><header><h1>对话</h1></header><button class="chat-new">新建</button><input class="chat-search"><div class="chat-history-groups"><details open><summary>工作台</summary>${'<div class="chat-history-row"><button class="chat-history-open">已有对话</button></div>'.repeat(100)}</details></div></aside><section class="conversation-center"><header class="conversation-topbar">对话</header><div class="conversation-stream"><div class="chat-transcript">${'<article class="chat-turn"><p>长对话正文</p></article>'.repeat(100)}</div></div><div class="chat-compose-area"><form class="chat-composer"><textarea rows="3">补充提示</textarea><div class="chat-composer-toolbar"><button class="chat-send">发送</button></div></form><div class="chat-composer-footnote">Enter</div></div></section></div></main></div>`);
    for (const file of ["src/renderer/styles.css", "src/renderer/conversations.css"]) await page.addStyleTag({ content: await readFile(file, "utf8") });
    for (const height of [480, 720]) {
      await page.setViewportSize({ width: 1280, height });
      const composer = await page.locator(".chat-compose-area").boundingBox();
      expect((composer?.y ?? 0) + (composer?.height ?? 0)).toBeLessThanOrEqual(height + 1);
      await expect(page.getByRole("button", { name: "发送" })).toBeInViewport({ ratio: 1 });
      for (const scroll of [".chat-history-groups", ".conversation-stream"]) {
        expect(await page.locator(scroll).evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
      }
    }
  } finally { await application.close(); }
});
