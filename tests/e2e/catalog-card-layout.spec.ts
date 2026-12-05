import { _electron as electron, expect, test, type Locator } from "@playwright/test";
import type { PartnerDto, WorkbenchDto } from "../../src/shared/joi";
import { setDesktopTestLocale } from "./locale";

const names = ["编码工坊", "资料研究与长期知识整理协作搭档", "ReleaseManagementAndVerificationPartner"] as const;
const description = "整理项目的长期上下文和交付证据，确保每个步骤可验证，并且保留用户已经确认的工作范围。".repeat(3);
const workbenches: WorkbenchDto[] = names.map((name, index) => ({ workbenchId: `workbench-${String(index)}`, name,
  scopeSummary: description, updatedAt: "2026-12-05T08:00:00.000Z" }));
const partnerBase = { capabilities: [], createdBy: "user", engine: "pi-core", kind: "local-pi", inFlightCount: 0,
  knowledgeDocCount: 0, lifecyclePolicy: "DRAIN", registryRevision: 1, skills: [], status: "ACTIVE", tools: [] } as const;
const partners: PartnerDto[] = names.map((displayName, index) => ({ ...partnerBase, capabilities: [], skills: [], tools: [],
  displayName, description, partnerId: `partner-${String(index)}`, partnerRevisionId: `revision-${String(index)}`,
  ...(index === 1 ? { kind: "a2a" as const, createdBy: "joi" as const } : {}),
  ...(index === 2 ? { engine: "codex" as const, inFlightCount: 2, status: "DISABLED" as const } : {}),
}));

async function cardStyle(card: Locator) {
  return card.evaluate(element => {
    const style = getComputedStyle(element);
    const main = element.querySelector("button");
    const footer = element.querySelector("footer");
    if (main === null || footer === null) throw new Error("Catalog card requires an independent body and footer.");
    return { radius: style.borderRadius, background: style.backgroundColor, shadow: style.boxShadow,
      bodyPadding: getComputedStyle(main).padding, footerPadding: getComputedStyle(footer).padding,
      footerBorder: getComputedStyle(footer).borderTopStyle };
  });
}

test("Workbench and partner catalogs share card geometry, responsive grids and independent controls", async () => {
  test.setTimeout(120_000);
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    const page = await application.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    await page.route("**/api/v1/**", async route => {
      const url = new URL(route.request().url());
      let body: unknown = { items: [] };
      if (url.pathname === "/api/v1/auth/status") body = { configured: true };
      else if (url.pathname === "/api/v1/auth/bootstrap") body = { csrfToken: "disposable-catalog-fixture" };
      else if (url.pathname === "/api/v1/diagnostics") body = {};
      else if (url.pathname === "/api/v1/joi") body = { workbenchChanges: [], workbenches, partners, modelSources: [], work: [], runtime: { configured: true, status: "READY" } };
      else if (url.pathname === "/api/v1/joi/home-feed") body = { goals: [], thinking: [], unassignedActions: [] };
      else if (url.pathname === "/api/v1/workbenches") body = { items: workbenches };
      else if (url.pathname === "/api/v1/partners") body = { items: partners };
      await route.fulfill({ json: body });
    });
    await page.reload();
    const nav = page.getByRole("navigation", { name: "主导航" });
    for (const width of [1280, 960, 768]) {
      await page.setViewportSize({ width, height: 900 });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await nav.getByRole("button", { name: "工作台", exact: true }).click();
        const workbenchGrid = page.locator(".workbench-catalog");
        await expect(workbenchGrid.locator("article")).toHaveCount(3);
        await page.mouse.move(0, 0);
        const expectedStyle = await cardStyle(workbenchGrid.locator("article").first());
        const expectedColumns = await workbenchGrid.evaluate(element => getComputedStyle(element).gridTemplateColumns);
        if (width !== 960) await workbenchGrid.screenshot({ path: `test-results/workbench-catalog-${String(width)}-${colorScheme}.png` });

        await nav.getByRole("button", { name: "搭档", exact: true }).click();
        const partnerGrid = page.locator(".partner-grid");
        await expect(partnerGrid.locator("article")).toHaveCount(3);
        await page.mouse.move(0, 0);
        expect(await cardStyle(partnerGrid.locator("article").first())).toEqual(expectedStyle);
        expect(await partnerGrid.evaluate(element => getComputedStyle(element).gridTemplateColumns)).toBe(expectedColumns);
        expect(await partnerGrid.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const cardsFit = await partnerGrid.locator("article").evaluateAll(cards => cards.every(card => card.scrollWidth <= card.clientWidth));
        expect(cardsFit).toBe(true);
        const footerAlignment = await partnerGrid.locator("article").evaluateAll(cards => {
          const geometry = cards.map(card => ({ row: card.getBoundingClientRect().top, footer: card.querySelector("footer")?.getBoundingClientRect().top }));
          return geometry.every(card => geometry.every(other => Math.abs(card.row - other.row) > 1 ||
            (card.footer !== undefined && other.footer !== undefined && Math.abs(card.footer - other.footer) < 1)));
        });
        expect(footerAlignment).toBe(true);
        if (width !== 960) await partnerGrid.screenshot({ path: `test-results/partner-catalog-${String(width)}-${colorScheme}.png` });
        const first = partnerGrid.locator("article").first();
        await first.getByRole("button", { name: /更多操作$/u }).click();
        const menu = first.getByRole("menu");
        await expect(menu.getByRole("menuitem", { name: "编辑", exact: true })).toBeVisible();
        const menuBox = await menu.boundingBox();
        if (menuBox === null) throw new Error("Expected a visible action menu.");
        expect(menuBox.x).toBeGreaterThanOrEqual(0);
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);
        expect(await menu.getByRole("menuitem", { name: "编辑", exact: true }).evaluate(element => {
          const bounds = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
        })).toBe(true);
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
      }
    }
    await page.locator(".partner-card-open").first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: names[0], exact: true })).toBeVisible();
  } finally { await application.close(); }
});
