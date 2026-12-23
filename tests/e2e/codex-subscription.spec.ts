import {enterDesktop,feature} from "./desktop-helpers";
import { _electron as electron, expect, test } from "@playwright/test";
import { setDesktopTestLocale } from "./locale";

for (const provider of ["codex", "antigravity"] as const) {
  test(`opens the ${provider} authorization link in the system browser`, async () => {
    test.setTimeout(60_000);
    const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
    try {
      await application.evaluate(({ shell }) => {
        shell.openExternal = (url) => {
          (globalThis as typeof globalThis & { openedCodexUrl?: string }).openedCodexUrl = url;
          return Promise.resolve();
        };
      });
      const window = await application.firstWindow();
      await setDesktopTestLocale(window, "zh-CN");
      await enterDesktop(window);
      await feature(window,"设置");
      await window.getByRole("button", { name: "添加连接" }).click();

      const url = provider === "codex" ? "https://auth.openai.com/oauth/authorize?state=synthetic-state" : "https://accounts.google.com/o/oauth2/v2/auth?state=synthetic-state";
      await window.route(`**/api/v1/model-sources/${provider}-login`, async (route) => {
        expect(route.request().postDataJSON()).toEqual({ method: "browser" });
        await route.fulfill({ status: 202, json: { attemptId: "browser-attempt", status: "browser", url, acceptsCallback: true } });
      });
      await window.route(`**/api/v1/model-sources/${provider}-login/browser-attempt`, async (route) => {
        if (route.request().method() === "DELETE") await route.fulfill({ status: 204 });
        else await route.fulfill({ json: { attemptId: "browser-attempt", status: "browser", url, acceptsCallback: true } });
      });
      await window.getByRole("button", { name: provider === "codex" ? "连接 Codex 订阅" : "连接 反重力订阅" }).click();
      await window.getByRole("button", { name: provider === "codex" ? "使用 ChatGPT 登录" : "使用 Google 登录" }).click();
      await window.getByRole("link", { name: "在浏览器中打开授权页" }).click();
      await expect.poll(() => application.evaluate(() => (
        globalThis as typeof globalThis & { openedCodexUrl?: string }
      ).openedCodexUrl)).toBe(url);
      expect(application.windows()).toHaveLength(1);
      await window.getByRole("button", { name: "取消", exact: true }).click();
      await expect(window.getByRole("link", { name: "在浏览器中打开授权页" })).toHaveCount(0);
    } finally {
      await application.close();
    }
  });

}
