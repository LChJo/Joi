import { feature } from "./desktop-helpers";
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
    const main = element.querySelector("h2");
    const footer = element.querySelector(".actions");
    if (main === null || footer === null) throw new Error("Catalog card requires an independent body and footer.");
    return { radius: style.borderRadius, background: style.backgroundColor, shadow: style.boxShadow,
      bodyPadding: getComputedStyle(main).padding, footerPadding: getComputedStyle(footer).padding,
      footerBorder: getComputedStyle(footer).borderTopStyle };
  });
}

test("Group navigation and agent catalog keep consistent geometry, responsive grids and independent controls", async () => {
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
      else if (url.pathname === "/api/v1/desktop-chat") body={groups:workbenches.map(room=>({...room,partnerIds:[],archived:false})),goals:[],messages:[],reports:[]};
      else if (url.pathname === "/api/v1/joi") body = { workbenchChanges: [], workbenches, partners, modelSources: [], work: [], runtime: { configured: true, status: "READY" } };
      else if (url.pathname === "/api/v1/joi/home-feed") body = { goals: [], thinking: [], unassignedActions: [] };
      else if (url.pathname === "/api/v1/workbenches") body = { items: workbenches };
      else if (url.pathname === "/api/v1/partners") body = { items: partners };
      await route.fulfill({ json: body });
    });
    await page.reload();
    const widths = [1280, 960, 768];
    await expect(page.locator("#rail .group")).toHaveCount(3);
    await feature(page,"查看伙伴");
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        const partnerGrid = page.locator(".directory");
        const cards=partnerGrid.locator("article");
        await expect(cards).toHaveCount(3);
        await page.mouse.move(0, 0);
        const expectedStyle = await cardStyle(cards.first());
        expect(expectedStyle.radius).toBe("20px");
        expect(await cardStyle(cards.nth(1))).toEqual(expectedStyle);
        expect(await cardStyle(cards.last())).toEqual(expectedStyle);
        const columns=await partnerGrid.evaluate(element=>getComputedStyle(element).gridTemplateColumns.split(" ").length);
        expect(columns).toBeGreaterThanOrEqual(width>960?3:2);
        expect(await partnerGrid.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const cardsFit = await partnerGrid.locator("article").evaluateAll(cards => cards.every(card => card.scrollWidth <= card.clientWidth));
        expect(cardsFit).toBe(true);
        const footerAlignment = await partnerGrid.locator("article").evaluateAll(cards => {
          const geometry = cards.map(card => ({ row: card.getBoundingClientRect().top, footer: card.querySelector(".actions")?.getBoundingClientRect().top }));
          return geometry.every(card => geometry.every(other => Math.abs(card.row - other.row) > 1 ||
            (card.footer !== undefined && other.footer !== undefined && Math.abs(card.footer - other.footer) < 1)));
        });
        expect(footerAlignment).toBe(true);
        if (width !== 960) await partnerGrid.screenshot({ path: `test-results/partner-catalog-${String(width)}-${colorScheme}.png` });
        const first = partnerGrid.locator("article").first();
        await first.getByRole("button", { name: /更多操作$/u }).click();
        const menu = first.getByRole("menu");
        await expect(menu.getByRole("menuitem").last()).toBeVisible();
        const menuBox = await menu.boundingBox();
        if (menuBox === null) throw new Error("Expected a visible action menu.");
        expect(menuBox.x).toBeGreaterThanOrEqual(0);
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);
        expect(await menu.getByRole("menuitem").last().evaluate(element => {
          const bounds = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
        })).toBe(true);
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
      }
    }
    await page.locator(".directory article").filter({hasText:names[0]}).getByRole("button",{name:"编辑",exact:true}).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: names[0],level:1, exact: true })).toBeVisible();
  } finally { await application.close(); }
});
