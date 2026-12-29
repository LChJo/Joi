// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JoiGoalLifecycleDto, JoiTurnProgressSnapshotDto } from "../../src/shared/joi";
import { ConsoleApp } from "../../src/renderer/Console";
import { TaskWait } from "../../src/renderer/TaskWait";
import { taskActivity } from "../../src/renderer/joi-activity";
import { fixture, goal, group, now } from "./desktop-fixture";

const activity = () => document.querySelector("#stream .joi-activity");

const idle: JoiGoalLifecycleDto = {
  version: 1, policyClass: "EXPLORING", detailedState: "RECONCILING", executionState: "SCHEDULED",
  observedAt: now, enteredAt: now, nextCheckAt: "2026-12-04T12:03:00.000Z", noProgressCount: 0, noProgressLimit: 3,
};

it.each([
  ["INSPECTING_PARTNERS", "WAITING_PARTNERS", "等待检查伙伴进展"],
  ["REVIEWING", "ORGANIZING", "等待核对结果"],
  ["RECOVERING", "RECOVERING", "等待恢复执行"],
  ["RECONCILING", "EXPLORING", "等待核查任务状态"],
  ["RUNNING", "WAITING_PARTNERS", "等待伙伴开始工作"],
  ["RUNNING", "RECOVERING", "等待恢复执行"],
  ["ARRANGED", "DISPATCHING", "等待调度"],
] as const)("J19 explains queued %s work under %s without a scheduled time", (detailedState, policyClass, label) => {
  const lifecycle = { ...idle, executionState: "QUEUED" as const, detailedState, policyClass };
  const { container } = render(<TaskWait goal={{ ...goal("a", "采访提纲"), lifecycle }} />);
  expect(container).toHaveTextContent(label);
  expect(container.querySelector("time")).toBeNull();
});

it("J19 includes the date for a later inspection and suppresses elapsed deadlines and duplicate workspace waits", () => {
  const base = goal("a", "采访提纲");
  const nextCheckAt = "2026-12-06T12:03:00.000Z";
  const lifecycle = { ...idle, detailedState: "RUNNING", nextCheckAt };
  const { container, rerender } = render(<TaskWait goal={{ ...base, lifecycle }} />);
  expect(container).toHaveTextContent("等待下一次巡查");
  expect(container.querySelector("time")).toHaveTextContent(new Date(nextCheckAt).toLocaleDateString("zh-CN", { dateStyle: "short" }));
  rerender(<TaskWait goal={{ ...base, lifecycle: { ...lifecycle, observedAt: nextCheckAt } }} />);
  expect(container.querySelector("time")).toBeNull();
  const workspaceWaits = [{ reason: "WORKSPACE_READ" as const, waitingSince: now, blockerCount: 0, blockers: [] }];
  rerender(<TaskWait goal={base} workspaceWaits={workspaceWaits} />);
  expect(container).toBeEmptyDOMElement();
  rerender(<TaskWait goal={{ ...base, work: { ...base.work, waitingReasons: ["CAPACITY", "WORKSPACE_READ"] } }} workspaceWaits={workspaceWaits} />);
  expect(container.textContent).toBe("等待执行容量");
});

it("J19 uses only live thinking stages and gives pending and extending tasks priority", () => {
  const base = goal("a", "采访提纲");
  const task = { key: "a", group, goal: base, title: base.title, summary: "", state: "running" as const,
    updatedAt: now, createdAt: now, archived: false, participantIds: [], reports: [] };
  const turn = { agentCount: 0, goalId: "a", turnId: "turn", startedAt: now, work: base.work };
  for (const [stage, activity] of [
    ["PLANNING", "preparing"], ["DISPATCHING", "assigning"], ["RUNNING", "processing"],
    ["REVIEWING", "reviewing"], ["FINALIZING", "summarizing"], ["EXTENDING", "extending"],
  ] as const) {
    expect(taskActivity(task, undefined, { ...turn, stage, phase: "progressing" })).toBe(activity);
  }
  const review = { ...turn, stage: "REVIEWING" as const, phase: "queued" as const };
  expect(taskActivity(task, undefined, review)).toBe("queued");
  expect(taskActivity(task, undefined, { ...review, phase: "settled" })).toBeUndefined();
  expect(taskActivity({ ...task, goal: { ...base, status: "EXTENDING" } }, undefined, review)).toBe("extending");
});

it("J19 distinguishes an idle check after a past report from dispatch, retry and resource waits", async () => {
  const { api, data, goals, chatTask } = fixture();
  const base = { ...goal("a", "采访提纲"), work: { active: 0, total: 1, completed: 1, failed: 0, executing: 0, resourceWaiting: 0 } };
  goals.length = data.goals.length = 1;
  goals[0] = { ...base, lifecycle: idle, status: "ARRANGING" };
  data.reports.push({ goalId: "a", resultId: "past", version: 3, summary: "上次结论", status: "COMPLETED_WITH_GAPS", completedAt: now });
  chatTask.mockResolvedValue({ ...await chatTask("a"), assignments: [] });
  render(<ConsoleApp api={api} />);
  const room = await screen.findByRole("button", { name: "灵感周刊" });
  expect(room).toHaveTextContent("1 项待巡查");
  fireEvent.click(room);
  await screen.findByText("上次结论");
  if (!document.querySelector(".goal-body")) fireEvent.click(screen.getByRole("button", { name: "当前目标" }));
  const summary = () => document.querySelector(".goal-summary");
  expect(activity()).toHaveTextContent("等待下一次巡查");
  expect(summary()).toHaveTextContent("待巡查");
  for (const view of [activity(), summary()]) {
    expect(view).not.toHaveTextContent("排队");
    expect(view?.querySelector("time")).toHaveAttribute("datetime", idle.nextCheckAt);
  }
  const update = async (lifecycle: JoiGoalLifecycleDto, label: string) => {
    goals[0] = { ...base, status: "ARRANGING", lifecycle };
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(activity()).toHaveTextContent(label));
    expect(summary()).toHaveTextContent(label);
  };
  const queued = { ...idle, executionState: "QUEUED" as const, policyClass: "DISPATCHING" as const, detailedState: "ARRANGING" };
  await update(queued, "等待安排分工");
  expect(activity()?.querySelector("time")).toBeNull();
  expect(room).toHaveTextContent("1 项排队中");
  const nextActionAt = "2026-12-04T12:01:00.000Z";
  await update({ ...queued, nextActionAt }, "等待重试");
  expect(room).toHaveTextContent("1 项待重试");
  expect(room).not.toHaveTextContent("排队中");
  expect(activity()?.querySelector("time")).toHaveAttribute("datetime", nextActionAt);
  await update({ ...queued, nextActionAt: now, detailedState: "SETTLING" }, "等待本轮收尾");
  expect(activity()?.querySelector("time")).toBeNull();
  await update({ ...idle, policyClass: "ORGANIZING", detailedState: "FINALIZING", nextCheckAt: "invalid" }, "等待汇总结果");
  expect(activity()?.querySelector("time")).toBeNull();
  goals[0] = { ...base, status: "ARRANGED", work: { ...base.work, resourceWaiting: 2, waitingReasons: ["CAPACITY", "WORKSPACE_READ"] } };
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(activity()).toHaveTextContent("等待执行容量 · 等待工作区可读"));
  expect(summary()).toHaveTextContent("等待执行容量 · 等待工作区可读");
  goals[0] = { ...base, status: "COMPLETED_WITH_GAPS", lifecycle: { ...idle, policyClass: "FINISHED", executionState: "NONE" } };
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(activity()).toBeNull());
  expect(summary()).not.toHaveTextContent("等待");
});

it("J19 gives an executing inspection priority over planned work and keeps legacy retries distinct", async () => {
  const { api, goals, chatTask } = fixture();
  const base = goal("a", "采访提纲");
  goals[0] = {
    ...base, work: { ...base.work, executing: 0, resourceWaiting: 1 },
    lifecycle: { ...idle, executionState: "EXECUTING", detailedState: "INSPECTING_PARTNERS", policyClass: "WAITING_PARTNERS" },
  };
  chatTask.mockResolvedValue({ ...await chatTask("a"), assignments: [] });
  render(<ConsoleApp api={api} />);
  const room = await screen.findByRole("button", { name: "灵感周刊" });
  fireEvent.click(room);
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  await screen.findByText("Original a");
  expect(room).not.toHaveTextContent("排队中");
  expect(activity()).toHaveTextContent("我在处理");
  const retryAt = "2026-12-04T12:01:30.000Z";
  goals[0] = { ...base, status: "FINALIZING", recovery: { phase: "WAITING_RETRY", retryAt, attempts: 1 } };
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(room).toHaveTextContent("1 项待重试"));
  expect(activity()?.querySelector("time")).toHaveAttribute("datetime", retryAt);
  goals[0] = { ...base, status: "FINALIZING", recovery: { phase: "QUEUED", attempts: 1 } };
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(activity()).toHaveTextContent("等待汇总结果"));
  expect(activity()?.querySelector("time")).toBeNull();
});

it("explains a stalled turn and how to continue without implying that no tools ran", async () => {
  const { api, goals } = fixture();
  goals[0] = { ...goal("a", "采访提纲"), status: "FAILED", failure: { attempts: 1, executionStarted: false,
    reasonCode: "main_turn_data_stalled", replaySafetyUnknown: true, suggestedAction: "RETRY_OR_EXPORT_DIAGNOSTICS" } };
  render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("长时间未收到新数据");
  expect(alert).toHaveTextContent("已执行的操作");
  expect(alert).not.toHaveTextContent("尚未启动伙伴");
  expect(alert).toHaveTextContent("未自动重试");
  fireEvent.click(within(alert).getByRole("button", { name: /查看明细/ }));
  expect(alert).toHaveTextContent("本轮尝试次数 1");
  expect(alert).not.toHaveTextContent("已停止重试");
});

it("replaces queued preparation with live tool time, then refreshes the failed round without waiting for the history poll", async () => {
  const { api, goals, chatTask } = fixture();
  const base = { ...goal("a", "采访提纲"), work: { active: 0, total: 0, completed: 0, failed: 0 } };
  goals[0] = { ...base, status: "ARRANGING" };
  chatTask.mockResolvedValue({ ...await chatTask("a"), assignments: [] });
  let publish!: (snapshot: JoiTurnProgressSnapshotDto) => void;
  const stop = vi.fn();
  vi.spyOn(api, "watchJoiProgress").mockImplementation(listener => { publish = listener; return stop; });
  const view = render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  await screen.findByText("我在准备这一轮");
  if (!document.querySelector(".goal-body")) fireEvent.click(screen.getByRole("button", { name: "当前目标" }));
  const at = Date.parse(now);
  const turn = { goalId: "a", turnId: "now", startedAt: at, phaseStartedAt: at, lastDataAt: at };
  act(() => publish({ revision: 1, observedAt: at, items: [{ ...turn, phase: "MODEL" }] }));
  expect(await screen.findByText("等待模型响应")).toBeVisible();
  act(() => publish({ revision: 2, observedAt: at + 460000, items: [{ ...turn, phase: "TOOL", tool: "bash" }] }));
  expect(activity()).toHaveTextContent("执行命令");
  expect(activity()).toHaveTextContent("bash");
  expect(activity()).toHaveTextContent("07:40");
  expect(activity()).toHaveTextContent("最近更新");
  expect(document.querySelector(".goal-heading .status")).toHaveTextContent("进行中");
  goals[0] = { ...base, status: "FAILED" };
  act(() => publish({ revision: 3, observedAt: at + 460100, items: [] }));
  await waitFor(() => expect(activity()).toBeNull());
  expect(document.querySelector(".goal-heading .status")).toHaveClass("failed");
  view.unmount();
  expect(stop).toHaveBeenCalledOnce();
});

it("follows system motion by default and saves an explicit Joi-only preference", async () => {
  const { api } = fixture();
  vi.spyOn(api, "listModelSources").mockResolvedValue({ items: [] });
  localStorage.removeItem("joi.motion");
  try {
    const view = render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "灵感周刊" });
    const root = () => document.querySelector(".desktop-ui");
    expect(root()).toHaveAttribute("data-joi-motion", "system");
    fireEvent.click(screen.getByRole("button", { name: "全部功能" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "版本与外观" }));
    const motion = within(screen.getByRole("group", { name: "Joi 头像动画" }));
    fireEvent.click(motion.getByRole("button", { name: "关闭" }));
    expect(root()).toHaveAttribute("data-joi-motion", "off");
    fireEvent.click(motion.getByRole("button", { name: "开启" }));
    expect(root()).toHaveAttribute("data-joi-motion", "on");
    view.unmount();
    render(<ConsoleApp api={api} />);
    expect(root()).toHaveAttribute("data-joi-motion", "on");
  } finally { localStorage.removeItem("joi.motion"); }
});

it("J19 shows a new round below old work and reports, then retires it on completion", async () => {
  const { api, data, goals, chatTask } = fixture();
  const task = await chatTask("a");
  chatTask.mockResolvedValue({ ...task, assignments: task.assignments.map(work => ({ ...work, status: "COMPLETED" })) });
  data.reports.push({ goalId: "a", resultId: "past", version: 5, summary: "上一轮的结论", status: "COMPLETED", completedAt: now });
  const base = { ...goal("a", "采访提纲"), work: { active: 0, total: 1, completed: 1, failed: 0 } };
  goals[0] = { ...base, status: "ARRANGING" };
  render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  const report = await screen.findByText("上一轮的结论");
  const status = await screen.findByText("我在准备这一轮");
  expect(status.closest("[role=status]")).toBeVisible();
  expect(status.closest(".group-turn")?.querySelector(".joi-art.thinking")).toBeInTheDocument();
  expect(report.compareDocumentPosition(status)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  for (const [stage, label] of [["REVIEWING", "我在核对结果"], ["FINALIZING", "我在整理结论"]] as const) {
    goals[0] = { ...base, status: stage };
    fireEvent(document, new Event("visibilitychange"));
    await screen.findByText(label);
    expect(document.querySelectorAll("#stream .joi-activity")).toHaveLength(1);
    expect(activity()?.closest(".joi-turn")?.querySelector(".joi-art.reading")).toBeInTheDocument();
  }
  goals[0] = { ...base, status: "COMPLETED" };
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(activity()).toBeNull());
  expect(report).toBeVisible();
});

it("J19 keeps a planned member in the drawer, then hands the stream to their progress", async () => {
  const { api, goals, chatTask } = fixture();
  const task = await chatTask("a");
  const base = goal("a", "采访提纲");
  goals[0] = { ...base, status: "ARRANGED" };
  chatTask.mockResolvedValue({ ...task, assignments: task.assignments.map(work => ({ ...work, status: "PLANNED" })) });
  render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  await screen.findByText("Original a");
  expect(activity()).toHaveTextContent("我在安排分工");
  goals[0] = { ...base, work: { ...base.work, executing: 0, resourceWaiting: 1 } };
  fireEvent(document, new Event("visibilitychange"));
  const queued = await screen.findByText("等待伙伴开始工作", { selector: ".activity-label > span" });
  expect(queued.closest(".group-turn")?.querySelector(".joi-art.waiting")).toBeInTheDocument();
  chatTask.mockResolvedValue(task);
  fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
  fireEvent.click(screen.getByRole("tab", { name: /采访提纲/u }));
  await screen.findByText("初稿第一段");
  expect(activity()).toBeNull();
});

it("J02 J19 shows the outgoing home message immediately and keeps the next draft through a late reply", async () => {
  const { api, data, send } = fixture();
  const pending = Promise.withResolvers<undefined>();
  send.mockImplementationOnce(async command => {
    const result = { requestId: command.requestId, input: command.text, kind: "reply" as const, createdAt: now, reply: "整理好了" };
    data.messages.push(result);
    await pending.promise;
    return result;
  });
  render(<ConsoleApp api={api} />);
  await screen.findByRole("button", { name: "灵感周刊" });
  const input = screen.getByRole("textbox", { name: "输入消息" });
  fireEvent.change(input, { target: { value: "整理一下思路" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ intent: "AUTO", text: "整理一下思路" }));
  expect(input).toHaveValue("");
  expect(screen.getByText("整理一下思路").closest(".mine")).toBeInTheDocument();
  expect(activity()?.closest(".home-turn")?.querySelector(".joi-art.thinking")).toBeInTheDocument();
  fireEvent.change(input, { target: { value: "下一条草稿" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(send).toHaveBeenCalledOnce();
  // A background snapshot may contain the committed message before the POST returns.
  fireEvent(document, new Event("visibilitychange"));
  await screen.findByText("整理好了");
  expect(screen.getAllByText("整理一下思路")).toHaveLength(1);
  expect(activity()).toBeNull();
  await act(async () => {
    pending.resolve(undefined);
    await pending.promise;
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled());
  expect(screen.getAllByText("整理一下思路")).toHaveLength(1);
  expect(input).toHaveValue("下一条草稿");
});
