import { _electron as electron,expect,test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { enterDesktop,mockRoom,feature } from "./desktop-helpers";
import { setDesktopTestLocale } from "./locale";

test("CHAT-13/14/44 compact task tab, rename, archive preview, restore and confirmed deletion", async () => {
  test.setTimeout(60_000);
  const app = await electron.launch({ args: ["."],env: { ...process.env,JOI_TEST: "1" } });
  try {
    const page = await app.firstWindow();await setDesktopTestLocale(page,"zh-CN");
    await enterDesktop(page);
    let archived = false,deleted = false,renames=0;
    const wb = { workbenchId: "wb",name: "股票基本面与投资建议",scopeSummary: "Research",updatedAt: "2026-11-11" };
    const chat = { conversationId: "chat",workbenchId: "wb",title: "执行多级测试，检查对话和工作台中的完整归档流程",updatedAt: "2026-11-11T08:00:00Z",canArchive: true,turns: [] };
    await page.route("**/api/v1/**",async route => {
      const url = new URL(route.request().url()),path = url.pathname,method = route.request().method();let body: unknown;
      if (path === "/api/v1/workbenches") body = { items: [wb] };
      else if (path === "/api/v1/model-sources" || path === "/api/v1/partners" || path.endsWith("/skills")) body = { items: [] };
      else if (path.includes("conversation-inheritance")) body = { memoryCount: 0,evolutionRevisionId: null };
      else if (path === "/api/v1/conversations") body = { items: deleted || archived !== (url.searchParams.get("archived") === "true") ? [] : [{ ...chat,...(archived ? { archivedAt: chat.updatedAt } : {}) }] };
      else if (path.endsWith("/chat/archive")) { archived = true;body = { changed: true }; }
      else if (path.endsWith("/chat/restore")) { archived = false;body = { changed: true }; }
      else if (path.endsWith("/chat/title") && method === "PUT") {
        if(++renames===1){await route.fulfill({status:500,json:{code:"synthetic_failure"}});return;}
        chat.title = (route.request().postDataJSON() as { title: string }).title;body = chat; }
      else if (path.endsWith("/chat") && method === "DELETE") { deleted = true;body = { changed: true }; }
      else if (path.endsWith("/chat")) body = chat;
      else if (path === "/api/v1/joi/runtime") body = {};
      else if (path === "/api/v1/interactions") body = { items: [] };
      else { await route.continue();return; }
      await route.fulfill({ json: body });
    });
    await page.setViewportSize({ width: 1440,height: 900 });
    await mockRoom(page,wb);
    await page.reload();
    await page.getByRole("button",{name:wb.name,exact:true}).click();
    const row=page.locator(".flow-tab");
    await expect(row).toContainText(chat.title);
    await expect(row).toHaveAttribute("aria-selected","true");
    await expect(page.getByText("和 AI 一起，把事情做好")).toHaveCount(0);
    expect((await row.boundingBox())?.height).toBeLessThanOrEqual(48);
    await row.hover();
    await expect(row).toHaveAttribute("title",new RegExp(chat.title));
    await expect(page.locator(".room-title")).toContainText(wb.name);
    const more=page.locator(".flow-item .item-more");
    await expect(more).toHaveCSS("opacity","1");
    await row.click();
    await page.mouse.move(10,10);
    await expect(more).toHaveCSS("opacity","0",{timeout:2000});
    await page.keyboard.press("Tab");
    await expect(more).toBeFocused();
    await expect(more).toHaveCSS("opacity","1");
    await row.hover();
    await mkdir("test-results",{ recursive: true });await page.screenshot({ path: "test-results/conversation-history-compact.png" });
    await more.click();
    await page.getByRole("menuitem",{name:"编辑"}).click();
    const rename=page.getByRole("dialog",{name:"编辑"}),title=rename.getByRole("textbox",{name:"编辑"});
    await expect(title).toBeFocused();await expect(title).toHaveValue(chat.title);
    await title.fill("   ");await expect(rename.getByRole("button",{ name: "保存",exact: true })).toBeDisabled();
    await title.fill("长".repeat(81));
    await expect(rename.getByRole("button",{name:"保存",exact:true})).toBeDisabled();
    await title.fill("重新命名的对话");await page.screenshot({ path: "test-results/conversation-rename.png" });
    await page.emulateMedia({ colorScheme: "dark" });await page.screenshot({ path: "test-results/conversation-rename-dark.png",animations: "disabled" });
    await page.emulateMedia({ colorScheme: "light" });await page.setViewportSize({ width: 390,height: 844 });
    expect((await rename.boundingBox())?.width).toBeLessThanOrEqual(358);
    await page.screenshot({ path: "test-results/conversation-rename-mobile.png" });
    await title.press("Enter");
    await expect(rename.getByRole("alert")).toBeVisible();
    await expect(title).toHaveValue("重新命名的对话");
    await expect(row).toContainText(chat.title);
    await title.press("Enter");await expect(rename).toHaveCount(0);
    expect(renames).toBe(2);await page.setViewportSize({ width: 1440,height: 900 });
    await expect(row).toContainText("重新命名的对话");
    const archive=async()=>{
      await row.hover();
      await more.click();
      await page.getByRole("menuitem",{name:"归档"}).click();
      await expect(row).toHaveCount(0);
      await feature(page,"归档");
      await expect(page.locator(".archive-page .tabs button")).toHaveCount(2);
      await expect(page.getByRole("button",{name:"对话",exact:true})).toHaveCount(0);
      await expect(page.getByRole("button",{name:chat.title,exact:true})).toBeVisible();
    };
    await archive();
    await page.getByRole("button",{ name: chat.title,exact: true }).click();
    await expect(page.getByRole("dialog",{ name: chat.title })).toBeVisible();
    await page.getByRole("button",{ name: "关闭",exact: true }).click();
    await page.screenshot({path:"test-results/conversation-archive.png"});
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => page.getByRole("button",{ name: "恢复",exact: true }).evaluate(element => {
      const luminance = (color: string) => { const rgb = (color.match(/\d+/g) ?? []).slice(0,3).map(Number).map(value => { const s=value/255;return s<=.04045 ? s/12.92 : ((s+.055)/1.055)**2.4; });return .2126*(rgb[0] ?? 0)+.7152*(rgb[1] ?? 0)+.0722*(rgb[2] ?? 0); };
      const style=getComputedStyle(element),a=luminance(style.color),b=luminance(style.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    })).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: "test-results/conversation-archive-dark.png",animations: "disabled" });await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button",{ name: "恢复",exact: true }).click();await expect(page.getByRole("button",{ name: chat.title,exact: true })).toHaveCount(0);
    await page.getByRole("button",{name:"返回聊天",exact:true}).click();
    await expect(row).toContainText("重新命名的对话");
    await archive();
    await page.setViewportSize({ width: 390,height: 844 });await expect(page.getByRole("button",{ name: "删除",exact: true })).toBeVisible();
    await page.screenshot({ path: "test-results/conversation-archive-mobile.png" });
    const dimensions = await page.evaluate(() => ({ width: document.documentElement.scrollWidth,overflow: [...document.querySelectorAll(".desktop-ui,.full,.archive-page,.archive-page .row,.archive-page .grow")].map(element => ({ class: element.className,width: element.getBoundingClientRect().width,right: element.getBoundingClientRect().right })) }));
    expect(dimensions.width,JSON.stringify(dimensions)).toBeLessThanOrEqual(390);
    await page.getByRole("button",{ name: "删除",exact: true }).click();await page.getByRole("dialog").getByRole("button",{ name: "取消" }).click();expect(deleted).toBe(false);
    await page.getByRole("button",{ name: "删除",exact: true }).click();await page.getByRole("dialog").getByRole("button",{ name: "删除",exact: true }).click();
    await expect(page.getByRole("button",{ name: chat.title,exact: true })).toHaveCount(0);expect(deleted).toBe(true);
  } finally { await app.close(); }
});
