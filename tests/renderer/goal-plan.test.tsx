// @vitest-environment jsdom
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { WorkspaceWaitDto } from "../../src/shared/joi";
import { ChatDrawer } from "../../src/renderer/ChatDrawer";
import { DesktopContext, useDesktopController } from "../../src/renderer/useDesktopChat";
import { t } from "../../src/renderer/i18n";
import { fixture, group, now } from "./desktop-fixture";

const destination = "整理所有反馈及本次调研的实际数据，列明需要跟进的具体事项，逐条检查并注明已完成与未完成的工作。";
const title = "topic_2314「试读稿」核查本周读者的反馈并汇总每一条记录，将整理结果提交给编辑，完成后重新核对数据来源。";
const wait = (position: number, kind: "LEASE" | "QUARANTINE" = "LEASE") => ({
  workId: String(position), waitingSince: now, queuePosition: position,
  reason: "WORKSPACE_WRITE" as const, blockerCount: 1,
  blockers: [{ workId: "review", title: "校对试读稿", kind }],
});

async function openPlan(waits: (WorkspaceWaitDto & { workId: string })[]) {
  const { api } = fixture();
  const { result } = renderHook(() => useDesktopController(api));
  await waitFor(() => expect(result.current.all).toHaveLength(2));
  const current = result.current.all.find((task) => task.goal?.goalId === "a");
  const task = await api.chatTask("a");
  const job = task.assignments[0];
  if (!current?.goal || !job) throw Error("No work");
  task.assignments = [1, 2].map((i) => ({ ...job, title: i === 1 ? title : "排版", workId: String(i), phase: "WORKSPACE_QUEUED" }));
  const setDrawer = vi.fn();
  render(
    <DesktopContext.Provider value={{
      ...result.current, group, current, setDrawer, panel: { type: "goal" },
      scoped: {
        task, incomplete: false, supplements: [], history: {
          goalId: "a", fullTitle: current.title, harness: {
            destination, currentLayer: 0, decisionCount: 0, mapStatus: "ACTIVE", revision: 1,
            pathCount: 1, fogCount: 0, paths: [], decisions: [], fog: [],
            progress: {
              state: "WAITING_PARTNERS", startedAt: now, updatedAt: now, turnCount: 1,
              reviewCount: 0, work: current.goal.work, recentTurns: [], workspaceWaits: waits,
            },
          },
        },
      },
    }}>
      <ChatDrawer />
    </DesktopContext.Provider>,
  );
  return { setDrawer, task };
}

it("J08 groups the same workspace blocker once and retains each queue position in order", async () => {
  await openPlan([wait(2), wait(1)]);
  expect(screen.getAllByText(/校对试读稿/u)).toHaveLength(1);
  expect(screen.getAllByText(t("desk.afterRelease"))).toHaveLength(1);
  const summary = screen.getByText(t("desk.queuedCount", { n: 2 }));
  const list = summary.closest("details");
  if (!list) throw Error("Missing queue disclosure");
  expect(list.open).toBe(false);
  fireEvent.click(summary);
  expect(list.open).toBe(true);
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent(t("home.workspaceWaitPosition", { position: "1" }));
  expect(rows[1]).toHaveTextContent(t("home.workspaceWaitPosition", { position: "2" }));
  expect(rows[1]).toHaveTextContent(t("home.workspaceProgressUnavailable"));
});

it("J08 keeps quarantine visible, exposes long details and preserves the member shortcut", async () => {
  const { setDrawer, task } = await openPlan([wait(1, "QUARANTINE")]);
  expect(screen.getByText(t("home.workspaceQuarantined"))).toBeVisible();
  expect(screen.queryByText(t("desk.afterRelease"))).toBeNull();
  const objective = screen.getByText(destination);
  fireEvent.click(objective);
  expect(objective.closest("details")).toHaveAttribute("open");
  const plan = screen.getByRole("region", { name: t("desk.arrangement") });
  const toggle = within(plan).getByRole("button", { expanded: false });
  expect(plan).toHaveTextContent("试读稿");
  expect(plan).not.toHaveTextContent("topic_");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(within(plan).getByText(title));
  expect(setDrawer).toHaveBeenCalledWith({ type: "member", assignment: task.assignments[0] });
});
