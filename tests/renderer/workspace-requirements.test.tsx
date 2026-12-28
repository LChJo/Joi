// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConsoleApp } from "../../src/renderer/Console";
import type { GoalReplyHistoryEntry, JoiGoalDetailDto } from "../../src/shared/joi";
import { fixture, goal, group } from "./desktop-fixture";

function setup() {
  const { api, goals, data, feed, chatTask } = fixture();
  const files = vi.spyOn(api, "conversationFiles").mockResolvedValue({ items: [] });
  const git = vi.spyOn(api, "conversationGit");
  const detail = vi.spyOn(api, "joiGoalDetail");
  const move = vi.spyOn(api, "moveReplyToExecution");
  const open = async () => {
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: group.name }));
    if (goals.length) fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    return within(screen.getByRole("navigation", { name: "群工具" }));
  };
  const requirements = async () => {
    const tools = await open();
    fireEvent.click(tools.getByRole("button", { name: "需求" }));
    return within(screen.getByRole("complementary", { name: "详情" }));
  };
  return { api, detail, move, git, files, open, requirements, goals, data, feed, chatTask };
}

it("J07 J23 opens requirements after group info and leaves the workspace on its four file tools", async () => {
  const { open, detail, files, git } = setup();
  const tools = await open();
  expect(tools.getAllByRole("button").map(button => button.textContent)).toEqual(["目标", "任务", "工作区", "群资料", "需求"]);
  expect(tools.getByRole("button", { name: "任务" })).toHaveAttribute("title", "任务");
  expect(detail).not.toHaveBeenCalled();
  fireEvent.click(tools.getByRole("button", { name: "需求" }));
  expect(await screen.findByRole("heading", { name: "总任务" })).toBeVisible();
  const active = screen.getByRole("button", { name: "需求", pressed: true });
  expect(screen.queryByRole("navigation", { name: "工作区" })).toBeNull();
  expect(files).not.toHaveBeenCalled();
  expect(git).not.toHaveBeenCalled();
  fireEvent.click(active);
  expect(screen.queryByRole("complementary", { name: "详情" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "需求", pressed: false }));
  expect(await screen.findByRole("heading", { name: "总任务" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "工作区" }));
  const nav = within(screen.getByRole("navigation", { name: "工作区" }));
  expect(nav.getAllByRole("button").map(button => button.textContent).filter(Boolean)).toEqual(["文件", "变更", "Git", "浏览器"]);
  expect(nav.getByRole("button", { name: "文件" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("button", { name: "需求", pressed: false })).toBeVisible();
  await waitFor(() => expect(files).toHaveBeenCalledWith(group.workbenchId, ""));
});

it("J07 reads requirements without a desktop filesystem bridge", async () => {
  const { api, requirements, files, git } = setup();
  Object.defineProperty(api, "desktop", { value: false });
  const drawer = await requirements();
  expect(await drawer.findByText("暂无需求变更")).toBeVisible();
  expect(files).not.toHaveBeenCalled();
  expect(git).not.toHaveBeenCalled();
});

it("J05 ASK-09 keeps the input between reports and moves just one extracted requirement from its bubble", async () => {
  const { open, data, chatTask, detail, move } = setup();
  data.reports.push(
    { goalId: "a", resultId: "v1", status: "COMPLETED", version: 1, completedAt: "2026-12-04T13:00:00Z", summary: "首版已交付" },
    { goalId: "a", resultId: "v2", status: "COMPLETED", version: 2, completedAt: "2026-12-04T15:00:00Z", summary: "第二版已交付" },
  );
  const requirements: GoalReplyHistoryEntry[] = [
    { sequence: 7, kind: "ADDITION", placement: "REQUIREMENT", text: "附上数据来源" },
    { sequence: 8, kind: "REVISION", placement: "REQUIREMENT", text: "讲稿改为五分钟" },
  ];
  chatTask.mockImplementation(goalId => Promise.resolve({
    goalId, original: "Original " + goalId, files: [], assignments: [], answers: [],
    continuations: [
      { id: "9", at: "2026-12-04T13:30:00Z", text: "看看这份稿子" },
      { id: "10", at: "2026-12-04T14:00:00Z", text: "请加来源，改成五分钟", files: ["讲稿.txt"], requirements },
    ],
  }));
  detail.mockImplementation(goalId => Promise.resolve({ goalId, fullTitle: "Original " + goalId, replyHistory: requirements }));
  move.mockRejectedValueOnce(Error("offline")).mockResolvedValue({ placement: "EXECUTION" });
  const tools = await open();
  const bubble = (await screen.findByText("请加来源，改成五分钟")).closest(".mine");
  if (!(bubble instanceof HTMLElement)) throw Error("Missing continuation");
  const message = within(bubble);
  expect(screen.getByText("首版已交付").compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText("第二版已交付").compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  expect(screen.getByText("看看这份稿子").closest(".mine")?.querySelector("button")).toBeNull();
  expect(message.getByText("讲稿.txt")).toBeVisible();
  expect(message.getByText(/补充\s*7/u)).toBeVisible();
  expect(message.getByText(/修订\s*8/u)).toBeVisible();
  expect(message.getByText("讲稿改为五分钟")).toBeVisible();
  expect(detail).not.toHaveBeenCalled();
  fireEvent.click(tools.getByRole("button", { name: "需求" }));
  const drawer = within(screen.getByRole("complementary", { name: "详情" }));
  await drawer.findByText("讲稿改为五分钟");
  const revise = message.getByRole("button", { name: "转为临时需求", description: "讲稿改为五分钟" });
  fireEvent.click(revise);
  expect(await message.findByRole("alert")).toHaveTextContent("未能移动这条记录");
  fireEvent.click(revise);
  expect(await message.findByText("临时需求")).toBeVisible();
  expect(move).toHaveBeenLastCalledWith("a", 8);
  expect(message.getByRole("button", { name: "转为临时需求" })).toHaveAccessibleDescription("附上数据来源");
  expect(message.queryByRole("alert")).toBeNull();
  expect(drawer.getByRole("list", { name: "临时需求" })).toHaveTextContent("讲稿改为五分钟");
  fireEvent.click(drawer.getByRole("button", { name: "转为临时需求" }));
  await waitFor(() => expect(message.queryByRole("button", { name: "转为临时需求" })).toBeNull());
  expect(move).toHaveBeenLastCalledWith("a", 7);
  expect(message.getByText("请加来源，改成五分钟")).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
  await waitFor(() => expect(drawer.getAllByRole("button", { name: "转为临时需求" })).toHaveLength(2));
});

it("J07 ASK-09 moves only the selected numbered entry", async () => {
  const { requirements, detail, move, git, feed } = setup();
  const history: GoalReplyHistoryEntry[] = [
    { sequence: 1, kind: "ADDITION", text: "保留采访录音", placement: "REQUIREMENT" },
    { sequence: 2, kind: "ADDITION", text: "先发一份草稿", placement: "EXECUTION" },
    { sequence: 31, kind: "REVISION", text: "改为采访三位作者", placement: "REQUIREMENT" },
    { sequence: 32, kind: "LESSON", text: "核对作者姓名", placement: "REQUIREMENT" },
  ];
  detail.mockImplementation(goalId => Promise.resolve({
    goalId, fullTitle: "Original a\n\n补充1：保留采访录音\n修订31：改为采访三位作者", replyHistory: structuredClone(history),
  }));
  move.mockRejectedValueOnce(Error("unavailable")).mockImplementation((_id, sequence) => {
    const entry = history.find(item => item.sequence === sequence);
    if (entry) entry.placement = "EXECUTION";
    return Promise.resolve({ placement: "EXECUTION" as const });
  });
  const drawer = await requirements();
  expect(await drawer.findByText("Original a")).toBeVisible();
  expect(drawer.getByRole("heading", { name: "总任务" })).toBeVisible();
  const changes = within(await drawer.findByRole("list", { name: "需求变更" }));
  expect(detail).toHaveBeenCalledWith("a", { view: "summary" });
  const temporary = within(drawer.getByRole("list", { name: "临时需求" }));
  expect(temporary.getByText("先发一份草稿")).toBeVisible();
  expect(temporary.queryByRole("button")).toBeNull();
  expect(changes.getByText(/修订\s*31/u)).toBeVisible();
  expect(changes.getByText(/教训\s*32/u)).toBeVisible();
  expect(drawer.getAllByText(/保留采访录音/u)).toHaveLength(1);
  const addition = changes.getByText("保留采访录音").closest("li");
  if (!addition) throw Error("Missing addition");
  expect(addition).toHaveTextContent(/补充\s*1/u);
  const convert = within(addition).getByRole("button", { name: "转为临时需求" });
  fireEvent.click(convert);
  expect(await drawer.findByRole("alert")).toHaveTextContent("未能移动这条记录");
  expect(move).toHaveBeenCalledWith("a", 1);
  expect(convert).toBeEnabled();
  feed.mockClear();
  fireEvent.click(convert);
  expect(await temporary.findByText("保留采访录音")).toBeVisible();
  expect(changes.queryByText("保留采访录音")).toBeNull();
  expect(changes.getByText("改为采访三位作者")).toBeVisible();
  expect(drawer.queryByRole("alert")).toBeNull();
  expect(move).toHaveBeenCalledTimes(2);
  expect(feed).toHaveBeenCalled();
  expect(git).not.toHaveBeenCalled();
});

it("J07 ASK-09 shows the latest 30 temporary entries without limiting requirement changes", async () => {
  const { requirements, detail, move } = setup();
  const replyHistory = Array.from({ length: 62 }, (_, index): GoalReplyHistoryEntry => ({
    sequence: index + 1,
    kind: "ADDITION",
    text: "条目 " + String(index + 1),
    placement: index < 30 ? "EXECUTION" : "REQUIREMENT",
  }));
  detail.mockResolvedValue({ goalId: "a", fullTitle: "Original a", replyHistory });
  move.mockResolvedValue({ placement: "EXECUTION" });
  const drawer = await requirements();
  const temporary = within(await drawer.findByRole("list", { name: "临时需求" }));
  const changes = within(drawer.getByRole("list", { name: "需求变更" }));
  expect(temporary.getAllByRole("listitem")).toHaveLength(30);
  expect(temporary.getByText("条目 1")).toBeVisible();
  expect(changes.getAllByRole("listitem")).toHaveLength(32);
  const next = changes.getByText("条目 31").closest("li");
  if (!next) throw Error("Missing requirement");
  fireEvent.click(within(next).getByRole("button", { name: "转为临时需求" }));
  expect(await temporary.findByText("条目 31")).toBeVisible();
  const visible = temporary.getAllByRole("listitem");
  expect(visible).toHaveLength(30);
  expect(visible[0]).toHaveTextContent("补充 2");
  expect(visible.at(-1)).toHaveTextContent("补充 31");
  expect(temporary.queryByText("条目 1")).toBeNull();
  expect(changes.getAllByRole("listitem")).toHaveLength(31);
  expect(move).toHaveBeenCalledWith("a", 31);
});

it("J07 caps a read-only temporary history at the latest 30 entries as well", async () => {
  const { requirements, goals } = setup();
  goals[0] = {
    ...goal("a", "采访提纲"),
    executionHistory: Array.from({ length: 31 }, (_, index) => String(index + 1) + " · 本轮草稿"),
  };
  const drawer = await requirements();
  const temporary = within(await drawer.findByRole("list", { name: "临时需求" }));
  expect(temporary.getAllByRole("listitem")).toHaveLength(30);
  expect(temporary.queryByText("1 · 本轮草稿")).toBeNull();
  expect(temporary.getByText("31 · 本轮草稿")).toBeVisible();
});

it("J07 ASK-09 retries the selected task's summary, keeps legacy text read-only and ignores a late response after switching tasks", async () => {
  const { requirements, detail, move, goals, git } = setup();
  goals[0] = { ...goal("a", "采访提纲"), requirementHistory: ["补充8：保留初版"], executionHistory: ["4 · 本次导出草稿"] };
  const late = Promise.withResolvers<JoiGoalDetailDto>();
  detail.mockRejectedValueOnce(Error("offline")).mockReturnValueOnce(late.promise);
  const drawer = await requirements();
  expect(await drawer.findByRole("alert")).toBeVisible();
  expect(drawer.getByText("补充8：保留初版")).toBeVisible();
  expect(drawer.getByText("4 · 本次导出草稿")).toBeVisible();
  expect(drawer.queryByRole("button", { name: "转为临时需求" })).toBeNull();
  fireEvent.click(drawer.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(detail).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
  const next = within(screen.getByRole("complementary", { name: "详情" }));
  expect(next.getByRole("button", { name: "需求", pressed: true })).toBeVisible();
  expect(await next.findByText("暂无需求变更")).toBeVisible();
  await act(async () => {
    late.resolve({ goalId: "a", fullTitle: "Original a", replyHistory: [
      { sequence: 8, kind: "ADDITION", placement: "REQUIREMENT", text: "保留初版" },
    ] });
    await late.promise;
  });
  expect(next.getByText("Original b")).toBeVisible();
  expect(next.queryByText(/保留初版/u)).toBeNull();
  expect(next.queryByText(/本次导出草稿/u)).toBeNull();
  expect(detail).toHaveBeenLastCalledWith("b", { view: "summary" });
  expect(move).not.toHaveBeenCalled();
  expect(git).not.toHaveBeenCalled();
});

it("ASK-09 retains the complete request and a confirmed one-time change across a stale refresh", async () => {
  const { requirements, detail, move, git, chatTask } = setup();
  const original = "按以下材料准备提纲。\n" + "甲乙丙丁".repeat(140) + "\n最后列出采访时间。";
  chatTask.mockImplementation(goalId => Promise.resolve({ goalId, original, files: [], assignments: [], answers: [] }));
  detail.mockResolvedValue({
    goalId: "a", fullTitle: original + "\n\n补充9：这次先发初稿",
    replyHistory: [{ placement: "REQUIREMENT", kind: "ADDITION", sequence: 9, text: "这次先发初稿" }],
  });
  move.mockResolvedValue({ placement: "EXECUTION" });
  const drawer = await requirements();
  fireEvent.click(await drawer.findByRole("button", { name: "转为临时需求" }));
  await waitFor(() => expect(move).toHaveBeenCalledWith("a", 9));
  detail.mockClear();
  fireEvent.click(drawer.getByRole("button", { name: "刷新" }));
  await waitFor(() => expect(detail).toHaveBeenCalledWith("a", { view: "summary" }));
  expect(drawer.getByText(/最后列出采访时间/u).textContent).toBe(original);
  expect(drawer.queryByRole("button", { name: "转为临时需求" })).toBeNull();
  expect(drawer.getByText("暂无需求变更")).toBeVisible();
  expect(drawer.getByRole("list", { name: "临时需求" })).toHaveTextContent("这次先发初稿");
  expect(move).toHaveBeenCalledTimes(1);
  expect(git).not.toHaveBeenCalled();
});

it("J07 keeps the group requirements tab usable before the first task without fetching an unrelated goal", async () => {
  const { requirements, goals, data, detail } = setup();
  goals.length = data.goals.length = 0;
  const drawer = await requirements();
  expect(drawer.getByText("还没有任务")).toBeVisible();
  expect(detail).not.toHaveBeenCalled();
  fireEvent.click(drawer.getByRole("button", { name: "工作区" }));
  expect(await drawer.findByText("群里的文件")).toBeVisible();
});
