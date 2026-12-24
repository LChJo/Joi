import { expect, type Page } from "@playwright/test";
import type { ChatGroup, ChatReport, DesktopChatDto } from "../../src/shared/desktop-chat";

export async function feature(page: Page, name: string) {
  const menu = page.locator(".feature-menu");
  await menu.waitFor({ state: "attached" });
  if (await page.locator("#shell:not(.show-rail) header .mobile").first().isVisible())
    await page
      .locator("#shell header")
      .getByRole("button", { name: /聊天列表|Chat list/u })
      .click();
  await menu.click();
  await page.getByRole("dialog").getByRole("button", { name, exact: true }).click();
  await expect(page.locator(".desktop-ui .full"), name).toBeVisible();
}

export async function enterDesktop(page: Page) {
  await page.locator(".journey-password input[type=password]").first().waitFor();
  await page.getByLabel("管理密码", { exact: true }).fill("disposable desktop form");
  await page.getByLabel("确认密码", { exact: true }).fill("disposable desktop form");
  await page.locator(".journey-password .next").click();
  await page.getByRole("button", { name: "稍后连接", exact: true }).click();
  await expect(page.locator("#rail .pinned")).toBeAttached();
}

export async function createRoom(page: Page, name: string) {
  await page.getByRole("button", { name: "新建群聊", exact: true }).click();
  await page.locator("#text").fill(name);
  await page.getByRole("button", { name: "创建群聊", exact: true }).click();
  await expect(page.locator(".room-title")).toContainText(name);
}

export async function mockRoom(page: Page, workbench: { name: string; workbenchId: string; updatedAt: string }) {
  await page.route("**/api/v1/desktop-chat", (route) =>
    route.fulfill({
      json: {
        messages: [],
        goals: [],
        reports: [],
        groups: [{ scopeSummary: "", ...workbench, archived: false, partnerIds: [] }],
      } satisfies DesktopChatDto,
    }),
  );
}

interface FixtureGoal {
  partnerIds?: string[];
  goalId: string;
  title: string;
  workbench: { workbenchId: string; name: string };
  updatedAt: string;
}
export async function mockTaskRooms(page: Page, goals: () => FixtureGoal[], reports: () => ChatReport[] = () => []) {
  await page.route("**/api/v1/desktop-chat**", async (route) => {
    const endpoint = new URL(route.request().url()).pathname;
    const items = goals();
    if (endpoint.endsWith("/desktop-chat")) {
      const mapped = new Map<string, ChatGroup>();
      for (const goal of items)
        mapped.set(goal.workbench.workbenchId, {
          ...goal.workbench,
          partnerIds: goal.partnerIds ?? [],
          archived: false,
          scopeSummary: "",
          updatedAt: goal.updatedAt,
        });
      const data: DesktopChatDto = {
        groups: [...mapped.values()],
        messages: [],
        reports: reports(),
        goals: items.map(({ goalId, workbench, updatedAt }) => ({
          goalId,
          workbenchId: workbench.workbenchId,
          partnerIds: [],
          createdAt: updatedAt,
          archived: false,
        })),
      };
      await route.fulfill({ json: data });
      return;
    }
    const current = items.find((item) => endpoint.endsWith("/tasks/" + encodeURIComponent(item.goalId)));
    if (current)
      await route.fulfill({ json: { goalId: current.goalId, original: current.title, files: [], assignments: [], answers: [] } });
    else await route.fallback();
  });
}
