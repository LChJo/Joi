// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { ApiError } from "../../src/renderer/api";
import { ConsoleApp } from "../../src/renderer/Console";
import { ChatDialog } from "../../src/renderer/ChatMenus";
import * as identity from "../../src/renderer/ChatIdentity";
import * as timeline from "../../src/renderer/ChatTimeline";
import { configureLocale, t } from "../../src/renderer/i18n";
import { AgentDirectory } from "../../src/renderer/AgentDirectory";
import { DesktopContext, manageChatTarget, useDesktopController } from "../../src/renderer/useDesktopChat";
import type { DesktopChatDto } from "../../src/shared/desktop-chat";
import { actor, fixture, group, now } from "./desktop-fixture";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function mountDesk() {
  const base = fixture();
  const manage = vi.spyOn(base.api, "manageChat").mockResolvedValue(undefined);
  const { result } = renderHook(() => useDesktopController(base.api));
  return { ...base, desk: result, manage };
}

describe("J03 J07 J08 desktop feedback", () => {
  it("keeps other drafts and the new selection when a group is deleted across navigation and overlapping reads", async () => {
    const { desktop, data, desk, manage } = mountDesk();
    const other = { ...group, workbenchId: "other", name: "Other" };
    data.groups.push(other);
    data.messages.push(
      { kind: "ask", requestId: "q", input: "?", workbenchId: group.workbenchId, createdAt: now },
      { kind: "reply", requestId: "r", input: "!", fromGroup: group.workbenchId, createdAt: now },
    );
    await waitFor(() => expect(desk.current.all).toHaveLength(2));
    act(() => {
      desk.current.update({ text: "Keep", to: group.workbenchId });
      desk.current.open(group);
    });
    const write = deferred<undefined>();
    const older = deferred<DesktopChatDto>();
    const refresh = deferred<DesktopChatDto>();
    manage.mockReturnValueOnce(write.promise);
    desktop.mockReturnValueOnce(older.promise).mockReturnValueOnce(refresh.promise);
    let stale!: ReturnType<typeof desk.current.refresh>;
    act(() => { stale = desk.current.refresh(); });
    const committed = manageChatTarget(desk.current, { group }, "delete");
    act(() => desk.current.open(other));
    expect(desk.current.groups).toHaveLength(2);
    await act(async () => { write.resolve(undefined); await write.promise; });
    expect(desk.current.group?.workbenchId).toBe(other.workbenchId);
    expect(desk.current.groups).toEqual([other]);
    expect(desk.current.all).toEqual([]);
    expect(desk.current.drafts.home).toEqual({ text: "Keep", files: [] });
    expect(desk.current.waitHome).toHaveLength(1);
    expect(desk.current.waitHome[0]?.workbenchId).toBeUndefined();
    await act(async () => { older.resolve(data); await stale; });
    expect(desk.current.groups).toEqual([other]);
    await act(async () => { refresh.reject(Error()); await committed; });
    await waitFor(() => expect(desk.current.offline).toBe(true));
    expect(desk.current.groups).toEqual([other]);
  });

  it("removes one deleted task from a shared dispatch and retains the other task during a stalled refresh", async () => {
    const { desktop, data, desk } = mountDesk();
    data.messages.push({ kind: "dispatched", requestId: "split", input: "Two tasks", workbenchId: group.workbenchId,
      goalId: "a", goalIds: ["a", "b"], createdAt: now });
    await waitFor(() => expect(desk.current.all).toHaveLength(2));
    const task = desk.current.all.find(x => x.goal?.goalId === "a");
    if (!task) throw Error("Missing first task");
    act(() => desk.current.open(group, task));
    await waitFor(() => expect(desk.current.scoped?.task.goalId).toBe("a"));
    const hold = deferred<DesktopChatDto>();
    desktop.mockReturnValueOnce(hold.promise);
    await act(async () => { await manageChatTarget(desk.current, { group, task }, "delete"); });
    expect(desk.current.available.map(item => item.key)).toEqual(["goal:b"]);
    expect(desk.current.data?.chat.messages[0]).toMatchObject({ goalId: "b", goalIds: ["b"] });
    expect(desk.current.scope).toBe("goal:b");
    await act(async () => { hold.reject(Error()); await hold.promise.catch(() => undefined); });
  });

  it("shows progress while deleting and keeps the group and its draft if it is busy", async () => {
    const { desk, manage } = mountDesk();
    await waitFor(() => expect(desk.current.all).toHaveLength(2));
    act(() => desk.current.open(group));
    act(() => desk.current.update({ text: "Keep" }));
    const write = deferred<undefined>();
    manage.mockReturnValueOnce(write.promise);
    render(<DesktopContext.Provider value={desk.current}><ChatDialog modal={{ kind: "delete", group }} /></DesktopContext.Provider>);
    const button = screen.getByRole("button", { name: t("desk.delete") });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.textContent).not.toBe(t("desk.delete"));
    fireEvent.click(button);
    expect(manage).toHaveBeenCalledTimes(1);
    await act(async () => { write.reject(new ApiError("workbench_busy", "busy", 409)); await write.promise.catch(() => undefined); });
    expect(button).toBeEnabled();
    expect(desk.current.error).toBe(t("desk.deleteBusy"));
    expect(desk.current.groups).toContainEqual(group);
    expect(desk.current.draft.text).toBe("Keep");
  });

  it("only fetches the archive once while confirming and removing a legacy task", async () => {
    const { api, conversations } = fixture();
    const historical = { workbenchId: group.workbenchId, conversationId: "old", title: "Archived task", updatedAt: now, archivedAt: now };
    conversations.mockImplementation(archived => Promise.resolve({ items: archived ? [historical] : [] }));
    const remove = vi.spyOn(api, "deleteConversation").mockResolvedValue({ changed: true });
    render(<ConsoleApp api={api} />);
    await screen.findByText(group.name);
    fireEvent.click(screen.getByText(t("desk.menu")));
    fireEvent.click(screen.getByText(t("desk.archive")));
    await screen.findByText(historical.title);
    fireEvent.click(screen.getByRole("button", { name: t("desk.delete") }));
    expect(conversations.mock.calls.filter(([archived]) => archived)).toHaveLength(1);
    fireEvent.click(screen.getByText(t("desk.delete")));
    await waitFor(() => expect(screen.queryByText(historical.title)).toBeNull());
    expect(remove).toHaveBeenCalledWith("old");
    expect(conversations.mock.calls.filter(([archived]) => archived)).toHaveLength(1);
  });

  it.each(["newest", "custom"])("J27 uses %s tab order, renames and numbering, never the original instructions", async order => {
    const { api, data, goals } = fixture();
    if (order === "custom") localStorage.setItem("joi.conversationHistoryOrder", JSON.stringify({ weekly: ["goal:a", "goal:b"] }));
    for (const goal of goals) goal.title = "原始任务正文".repeat(16);
    for (const goal of data.goals) goal.title = "采访提纲";
    vi.spyOn(api, "listAutomations").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listWorkbenches").mockResolvedValue({ items: [group] });
    vi.spyOn(api, "listPartners").mockResolvedValue({ items: [] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText(group.name));
    await screen.findByRole("tab", { name: /采访提纲 · 2/u });
    const titles = screen.getAllByRole("tab").map(tab => tab.textContent);
    localStorage.removeItem("joi.conversationHistoryOrder");
    expect(titles[0]).toBe(order === "custom" ? "采访提纲" : "采访提纲 · 2");
    fireEvent.click(screen.getByRole("button", { name: "全部功能" }));
    fireEvent.click(screen.getByText("定时任务"));
    fireEvent.click(await screen.findByRole("button", { name: "新建定时任务" }));
    const choices = screen.getByLabelText("关联任务");
    expect(choices).toBeDisabled();
    expect(choices).not.toHaveTextContent("采访提纲");
    fireEvent.change(screen.getByLabelText("群聊"), { target: { value: group.workbenchId } });
    expect(Array.from(choices.querySelectorAll("option[value]:not([value=''])"), item => item.textContent)).toEqual(titles);
    expect(choices).not.toHaveTextContent("原始任务正文");
  });

  it("opens the selected schedule from the live task list without waiting on another feed read", async () => {
    const { api, feed } = fixture();
    const list = vi.spyOn(api, "listAutomations").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listWorkbenches").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listPartners").mockResolvedValue({ items: [] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    const menu = await screen.findByRole("button", { name: "订阅页文案的更多操作" });
    feed.mockClear();
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("menuitem", { name: "定时任务" }));
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.getByLabelText("关联任务")).toHaveValue("b");
    expect(feed).not.toHaveBeenCalled();
  });

  it("loads schedule destinations independently after an unavailable desktop feed", async () => {
    const { api, feed, goals } = fixture();
    for (const goal of goals) goal.title = "不在选择器里展示的原始任务提示词".repeat(5);
    feed.mockRejectedValueOnce(new Error("offline"));
    vi.spyOn(api, "listAutomations").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listWorkbenches").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listPartners").mockResolvedValue({ items: [] });
    render(<ConsoleApp api={api} />);
    await screen.findByText(t("desk.disconnected"));
    fireEvent.click(screen.getByRole("button", { name: "全部功能" }));
    fireEvent.click(screen.getByText("定时任务"));
    fireEvent.click(await screen.findByRole("button", { name: "新建定时任务" }));
    expect(screen.queryByLabelText("任务类型")).toBeNull();
    fireEvent.change(screen.getByLabelText("群聊"), { target: { value: group.workbenchId } });
    expect(await screen.findByRole("option", { name: "采访提纲" })).toBeInTheDocument();
    expect(feed).toHaveBeenCalledTimes(2);
  });

  it("localizes built-in scene and role copy while keeping saved names, descriptions and drafts", async () => {
    configureLocale({ preference: "en" });
    const { desk } = mountDesk();
    await waitFor(() => expect(desk.current.all).toHaveLength(2));
    const members = [{ ...actor, displayName: "一号编辑", description: "我自己的工作说明" },
      { ...actor, partnerId: "scenario_starter_action", displayName: "小办", description: "待办跟进" }];
    const directory = (tab: "partners" | "scenarios") => (
      <DesktopContext.Provider value={desk.current}>
        <AgentDirectory partners={members} tab={tab} edit={vi.fn()} change={undefined} notice={null}
          actions={() => null} status={() => null} loaded />
      </DesktopContext.Provider>
    );
    const view = render(directory("partners"));
    expect(screen.getByText("一号编辑")).toBeVisible();
    expect(screen.getByText("我自己的工作说明")).toBeVisible();
    expect(screen.getByText("Action tracking")).toBeVisible();
    expect(screen.getByText(/owners, deadlines/u)).toBeVisible();
    view.rerender(directory("scenarios"));
    expect(screen.getByText("Meeting follow-up")).toBeVisible();
    expect(screen.getByText(/小办 · From decisions to action items/u)).toBeVisible();
    fireEvent.click(screen.getByTitle(/Summarize the meeting/u));
    const draft = desk.current.drafts.home;
    expect(draft?.scene).toBe("meeting");
    expect(draft?.text).toContain("Summarize the meeting");
    act(() => configureLocale({ preference: "zh-CN" }));
    expect(desk.current.drafts.home?.text).toBe(draft?.text);
  });

  it("preserves unchanged activity and detail between polls while applying nested changes", async () => {
    const { desk, data, desktop, feed, goals } = mountDesk();
    await waitFor(() => expect(desk.current.all).toHaveLength(2));
    act(() => desk.current.open(group, "goal:a"));
    await waitFor(() => expect(desk.current.scoped).not.toBeNull());
    const { data: first, scoped: detail, all } = desk.current;
    desktop.mockResolvedValue(structuredClone(data));
    feed.mockResolvedValue({ goals: structuredClone(goals), thinking: [], unassignedActions: [] });
    await act(async () => { await desk.current.refresh(); });
    expect(desk.current.data).toBe(first);
    expect(desk.current.all).toBe(all);
    expect(desk.current.scoped).toBe(detail);
    const updated = structuredClone(data);
    if (!updated.goals[0]) throw Error("Missing task metadata");
    updated.goals[0].title = "Updated";
    desktop.mockResolvedValue(updated);
    await act(async () => { await desk.current.refresh(); });
    expect(desk.current.current?.title).toBe("Updated");
  });

  it("does not redraw the history of partner cards for unrelated menu changes", async () => {
    const { api } = fixture();
    const face = vi.spyOn(identity, "Face");
    try {
      render(<ConsoleApp api={api} />);
      fireEvent.click(await screen.findByText(group.name));
      await screen.findByText("写初稿", { selector: ".agent-progress strong" });
      face.mockClear();
      fireEvent.click(screen.getByText(t("desk.menu")));
      expect(screen.getByRole("dialog")).toBeVisible();
      expect(face.mock.calls.filter(([props]) => props.size === 34 && props.state === "running")).toHaveLength(0);
    } finally {
      face.mockRestore();
    }
  });

  it("does not rebuild the conversation during sidebar search and splitter changes", async () => {
    const { api } = fixture();
    const draw = vi.spyOn(timeline, "ChatTimeline");
    try {
      render(<ConsoleApp api={api} />);
      await screen.findByText(group.name);
      const search = screen.getByRole("searchbox", { name: t("desk.search") });
      const handle = screen.getByRole("separator", { name: t("desk.resizeRail") });
      const start = handle.getAttribute("aria-valuenow");
      draw.mockClear();
      fireEvent.keyDown(handle, { key: "ArrowRight" });
      expect(handle.getAttribute("aria-valuenow")).not.toEqual(start);
      expect(draw).not.toHaveBeenCalled();
      fireEvent.change(search, { target: { value: "Missing" } });
      expect(screen.getByText(t("desk.noMatch"))).toBeVisible();
      expect(draw).not.toHaveBeenCalled();
    } finally {
      draw.mockRestore();
    }
  });
});
