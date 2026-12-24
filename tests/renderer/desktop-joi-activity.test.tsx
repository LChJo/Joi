// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConsoleApp } from "../../src/renderer/Console";
import { fixture, goal, now } from "./desktop-fixture";

const activity = () => document.querySelector("#stream .joi-activity");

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
  const queued = await screen.findByText("这轮正在排队");
  expect(queued.closest(".group-turn")?.querySelector(".joi-art.waiting")).toBeInTheDocument();
  chatTask.mockResolvedValue(task);
  fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
  fireEvent.click(screen.getByRole("tab", { name: /采访提纲/u }));
  await screen.findByText("初稿第一段");
  expect(activity()).toBeNull();
});

it("J19 shows a single left-aligned Joi expression while a home reply is pending", async () => {
  const { api, send } = fixture();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  send.mockImplementationOnce(async command => {
    await pending;
    return { requestId: command.requestId, input: command.text, kind: "reply", createdAt: now };
  });
  render(<ConsoleApp api={api} />);
  await screen.findByRole("button", { name: "灵感周刊" });
  const input = screen.getByRole("textbox", { name: "输入消息" });
  fireEvent.change(input, { target: { value: "整理一下思路" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(activity()?.closest(".home-turn")?.querySelector(".joi-art.thinking")).toBeInTheDocument();
  finish();
  await waitFor(() => expect(activity()).toBeNull());
});
