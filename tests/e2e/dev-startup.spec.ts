import { _electron as electron, expect, test } from "@playwright/test";
import { createServer as createTcpServer } from "node:net";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer as createViteServer } from "vite";

async function freeLoopbackPort(): Promise<number> {
  const listener = createTcpServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const address = listener.address();
  await new Promise<void>((resolve, reject) => listener.close(error => error === undefined ? resolve() : reject(error)));
  if (address === null || typeof address === "string") throw new Error("Expected a loopback TCP port.");
  return address.port;
}

test("development window loads Vite, completes local setup and opens Joi chat", async () => {
  test.setTimeout(60_000);
  const apiPort = await freeLoopbackPort();
  const vite = await createViteServer({
    logLevel: "silent",
    server: { port: 0, proxy: { "/api": `http://127.0.0.1:${String(apiPort)}` } },
  });
  const profile = await mkdtemp(path.join(tmpdir(), "joi-retained-dev-test-"));
  try {
    await vite.listen();
    const origin = vite.resolvedUrls?.local[0];
    if (origin === undefined) throw new Error("Expected a Vite loopback URL.");
    const app = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1", JOI_DEV_API_PORT: String(apiPort), JOI_DEV_USER_DATA_DIR: profile, VITE_DEV_SERVER_URL: origin } });
    try {
      const page = await app.firstWindow();
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.name));
      await expect(page.locator(".journey")).toBeVisible({ timeout: 15_000 });
      expect(await page.evaluate(() => window.digitalLifeDesktop !== undefined)).toBe(true);
      const password = page.locator('.journey-password input[type="password"]');
      await password.nth(0).fill("Synthetic dev startup password");
      await password.nth(1).fill("Synthetic dev startup password");
      await page.locator('.journey-password button[type="submit"]').click();
      await page.locator(".journey").getByRole("button",{name:/^(稍后连接|Connect later|Skip for now)$/u}).click();
      await expect(page.locator(".desktop-ui #rail")).toBeVisible();
      await page.locator("#rail .pinned").click();
      await expect(page.locator(".desk-composer textarea")).toBeFocused();
      expect(pageErrors).toEqual([]);
    } finally { await app.close(); }
    await access(path.join(profile, "runtime.sqlite"));
  } finally {
    await vite.close();
    await rm(profile, { force: true, recursive: true });
  }
});
