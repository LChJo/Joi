import {feature,mockTaskRooms} from "./desktop-helpers";
import { _electron as electron, expect, test } from "@playwright/test";
import { setDesktopTestLocale } from "./locale";
import { mkdir } from "node:fs/promises";
import { PI_AGENT_BROWSER_TOOLS } from "../../src/main/domain/partners/pi-extension-tools";

test("CHAT-41/43 partner tools group browser permissions in one default-off switch",async () => {
  const application = await electron.launch({ args: ["."],env: { ...process.env,JOI_TEST: "1" } });
  try {
    expect(await application.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await application.firstWindow();await setDesktopTestLocale(page,"zh-CN");
    const partner = { partnerId: "browser-fixture",partnerRevisionId: "r1",displayName: "Tool permissions",capabilities: [],createdBy: "user",engine: "pi-core",inFlightCount: 0,kind: "local-pi",knowledgeDocCount: 0,lifecyclePolicy: "DRAIN",promptConfigured: false,registryRevision: 1,skills: [],status: "ACTIVE",tools: [],toolPolicyMode: "ALL" };
    let saved: unknown;
    await page.route("**/api/v1/**",async route => {
      const url = new URL(route.request().url());let body: unknown = { items: [] };
      if (url.pathname === "/api/v1/auth/status") body = { configured: true };
      else if (url.pathname === "/api/v1/auth/bootstrap") body = { csrfToken: "disposable-tool-fixture" };
      else if (url.pathname === "/api/v1/diagnostics") body = {};
      else if (url.pathname === "/api/v1/joi") body = { workbenchChanges: [],workbenches: [],partners: [partner],modelSources: [],work: [],runtime: { configured: true,status: "READY" } };
      else if (url.pathname === "/api/v1/joi/home-feed") body = { goals: [],thinking: [],unassignedActions: [] };
      else if (url.pathname === "/api/v1/partners") body = { items: [partner] };
      else if (url.pathname === "/api/v1/engines") body = { items: [{ available: true,id: "pi-core",tools: ["read","edit",...PI_AGENT_BROWSER_TOOLS] },{ available: true,id: "claude-code",tools: ["Bash","Read"] }] };
      else if (url.pathname === "/api/v1/partners/browser-fixture" && route.request().method() === "PATCH") { saved = route.request().postDataJSON() as unknown;body = partner; }
      await route.fulfill({ json: body });
    });
    await mockTaskRooms(page,()=>[]);
    await page.reload();await feature(page,"查看伙伴");
    await page.getByRole("button",{ name: "Tool permissions 更多操作" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.locator(".directory").getByRole("button",{name:"编辑",exact:true}).click();await page.getByRole("tab",{ name: "高级" }).click();
    const tools = page.getByRole("group",{ name: "工具白名单" });
    await expect(tools.getByRole("checkbox",{ name: "read",exact: true })).toBeChecked();
    await expect(tools.getByRole("checkbox")).toHaveCount(2);
    const browser = tools.getByRole("switch",{ name: "伙伴浏览器",exact: true });
    await expect(tools.getByRole("switch")).toHaveCount(1);
    await expect(browser).not.toBeChecked();
    await expect(tools.getByRole("checkbox",{ name: /^browser_/ })).toHaveCount(0);
    await expect(tools.getByText(/openwiki/i)).toHaveCount(0);
    await page.setViewportSize({ width: 1100,height: 900 });
    expect(await tools.locator(".tool-choice span").evaluateAll(elements => elements.every(element => element.scrollWidth <= element.clientWidth && getComputedStyle(element).textOverflow !== "ellipsis"))).toBe(true);
    await mkdir("test-results",{ recursive: true });await tools.screenshot({ path: "test-results/partner-browser-permissions.png" });
    await browser.focus();await page.keyboard.press("Space");await expect(browser).toBeChecked();
    await page.keyboard.press("Space");await expect(browser).not.toBeChecked();
    await page.setViewportSize({ width: 960,height: 844 });
    await expect(browser).toBeVisible();
    expect(await browser.evaluate(element => { const rect=element.getBoundingClientRect();return { width: rect.width,height: rect.height }; })).toEqual({ width: 32,height: 18 });
    await page.emulateMedia({ colorScheme: "dark" });
    await browser.check();await expect(browser).toBeChecked();
    await browser.uncheck();await expect(browser).not.toBeChecked();
    await tools.screenshot({ path: "test-results/partner-browser-permissions-dark-compact.png" });
    await page.setViewportSize({ width: 1100,height: 900 });
    await tools.getByRole("checkbox",{ name: "read",exact: true }).uncheck();
    await expect(browser).not.toBeChecked();
    await page.getByRole("button",{ name: "全部开启",exact: true }).click();
    await expect(browser).toBeChecked();
    await page.getByRole("button",{ name: "全部关闭",exact: true }).click();
    await expect(browser).not.toBeChecked();
    await browser.check();
    await page.getByRole("button",{ name: "保存修改",exact: true }).click();
    await expect.poll(() => saved).toMatchObject({ toolPolicyMode: "CUSTOM",tools: [...PI_AGENT_BROWSER_TOOLS] });
  } finally { await application.close(); }
});
