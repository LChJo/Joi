// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { ApiError } from "../../src/renderer/api";
import { ArchivePreview } from "../../src/renderer/ArchivePreview";
import { ChatDialog, ChatMenu, DeskArchive } from "../../src/renderer/ChatMenus";
import { ChatDrawer } from "../../src/renderer/ChatDrawer";
import { DesktopContext, manageChatTarget, useDesktopController, type Desk } from "../../src/renderer/useDesktopChat";
import { createForChoice, noteOwner, questionKey, routeAnswer, useChatSend } from "../../src/renderer/useChatSend";
import type { ChatMessage, ChatReport, ChatTaskDetail } from "../../src/shared/desktop-chat";
import type { ConversationDto } from "../../src/shared/conversations";
import { actor, fixture, group, now } from "./desktop-fixture";
import { ReportBasis, ReportContent, ReportFiles } from "../../src/renderer/ChatReportDetails";
import { assignmentState, deskTime, goalState, taskList } from "../../src/renderer/desktop-tasks";
import { ChatComposer, Choices, CreateGroup } from "../../src/renderer/ChatComposer";
import { GoalQuestion, GroupQuestions, HomeQuestion, Unassigned } from "../../src/renderer/ChatQuestions";
import type { UserQuestionDto } from "../../src/shared/user-questions";
import { ChatTimeline } from "../../src/renderer/ChatTimeline";
import { Discussion, Exchange } from "../../src/renderer/ChatSupplements";
import { ChatHeader, Activity, RailFoot } from "../../src/renderer/ChatNavigation";
import { starterScenes } from "../../src/shared/starter-scenes";
import { t } from "../../src/renderer/i18n";

const accepted = { inputId: "a", status: "PENDING" as const, acceptedAt: now };
const upload = { key: "u", attachmentId: "file", createdAt: now, filename: "brief.md", size: 4, mimeType: "text/plain" };
const draft = { text: "核对来源", files: [upload] };
const conversation: ConversationDto = {
  conversationId: "past",
  workbenchId: "weekly",
  title: "旧任务",
  updatedAt: now,
  archivedAt: now,
  turns: [],
};
const question: ChatMessage = { kind: "choose", requestId: "ask", input: "选群", createdAt: now };
const report: ChatReport = {
  goalId: "a",
  resultId: "v1",
  version: 1,
  status: "COMPLETED",
  completedAt: now,
  summary: "第一版",
};
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
function mount(desk: Desk, children: ReactNode) {
  return render(<DesktopContext.Provider value={desk}>{children}</DesktopContext.Provider>);
}

async function setup() {
  const base = fixture();
  const { api } = base;
  const { result } = renderHook(() => useDesktopController(api, { configured: true, status: "READY" }));
  await waitFor(() => expect(result.current.all).toHaveLength(2));
  const task = result.current.all.find((item) => item.goal?.goalId === "a");
  const data = result.current.data;
  if (task?.goal?.status !== "RUNNING" || !data) throw Error("Missing weekly task");
  const work = await api.chatTask("a");
  const job = work.assignments[0];
  if (!job) throw Error("No assignment");
  const desk: Desk = {
    ...result.current,
    group,
    current: task,
    available: result.current.all,
    scoped: { task: work, history: null, supplements: [], incomplete: false },
    scope: "a",
    draft,
    refresh: vi.fn(),
    focusInput: vi.fn(),
    setError: vi.fn(),
    onError: vi.fn(),
    setDrawer: vi.fn(),
    open: vi.fn(),
    go: vi.fn(),
    setModal: vi.fn(),
    jump: vi.fn(),
    home: vi.fn(),
    beginCreate: vi.fn(),
    closePanel: vi.fn(),
    busy: vi.fn(),
  };
  const send = (context: Desk) =>
    renderHook(() => useChatSend(), {
      wrapper: ({ children }) => <DesktopContext.Provider value={context}>{children}</DesktopContext.Provider>,
    }).result.current.send;
  return { ...base, desk, task, work, job, data, card: task.goal, controller: result, sendDraft: send };
}

describe("J07 J27 archived tasks", () => {
  it("recovers initial and earlier-page reads and preserves loaded turns", async () => {
    const { desk, task, api } = await setup();
    vi.spyOn(api, "getConversation")
      .mockRejectedValueOnce(Error())
      .mockResolvedValue({ ...conversation, historyCursor: "second" });
    const history = vi
      .spyOn(api, "conversationHistory")
      .mockRejectedValueOnce(Error())
      .mockResolvedValueOnce({ items: [], nextCursor: "first" })
      .mockResolvedValue({
        items: [
          {
            turnId: "t1",
            createdAt: now,
            status: "COMPLETED",
            text: "初版需求",
            entries: [],
            artifacts: [],
            config: {
              partnerId: actor.partnerId,
              partnerName: "小墨",
              networkId: "m",
              networkName: "test",
              modelName: "test",
              skills: [],
              attachmentIds: [],
            },
          },
        ],
        nextCursor: null,
      });
    mount(desk, <ArchivePreview task={{ ...task, conversation }} />);
    expect(screen.getByRole("status")).toBeVisible();
    fireEvent.click(await screen.findByText(t("common.retry")));
    fireEvent.click(await screen.findByText(t("chat.loadEarlier")));
    fireEvent.click(await screen.findByText(t("common.retry")));
    await waitFor(() => expect(button(t("chat.loadEarlier"))).toBeEnabled());
    click(t("chat.loadEarlier"));
    expect(await screen.findByText("初版需求")).toBeVisible();
    expect(history).toHaveBeenLastCalledWith("past", "first");
    expect(screen.queryByText(t("chat.loadEarlier"))).toBeNull();
  });

  it("J18 keeps the 99 newest report buttons in descending order without redirecting an older receipt", async () => {
    const { api, task, desk } = await setup();
    const reports = Array.from({ length: 105 }, (_, i) => ({
      ...report, resultId: "result-" + String(i + 1), version: i + 1,
      completedAt: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
    }));
    const oldest = reports[0];
    if (!oldest) throw Error("Missing original publication");
    const live = { ...task, reports };
    const result = vi.spyOn(api, "joiGoalResult").mockImplementation((goalId, resultId) =>
      Promise.resolve({ goalId, resultId, status: "COMPLETED", completedAt: now, body: "正文" + resultId }));
    const labels = Array.from({ length: 99 }, (_, i) => "v" + String(105 - i));
    const versions = () => Array.from(document.querySelectorAll(".tabs button"), button => button.textContent);
    const receipt = mount({ ...desk, all: [live], panel: { type: "report", task: live, report: oldest } }, <ChatDrawer />);
    expect(await screen.findByText("正文result-1")).toBeVisible();
    expect(versions()).toEqual(labels);
    expect(document.querySelector(".tabs [aria-pressed=true]")).toBeNull();
    click("v7");
    expect(desk.setDrawer).toHaveBeenCalledWith({ type: "report", task: live, report: reports[6] });
    expect(reports.at(-1)?.version).toBe(105);
    receipt.unmount();
    mount(desk, <ArchivePreview task={live} />);
    expect(await screen.findByText("正文result-105")).toBeVisible();
    expect(versions()).toEqual(labels);
    expect(button("v105")).toHaveAttribute("aria-pressed", "true");
    click("v7");
    expect(await screen.findByText("正文result-7")).toBeVisible();
    expect(result).toHaveBeenLastCalledWith("a", "result-7");
    expect(button("v7")).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the latest archived report, lets the reader compare older versions and handles summaries", async () => {
    const { desk, task, api } = await setup();
    const result = vi.spyOn(api, "joiGoalResult").mockImplementation((goalId, resultId) =>
      Promise.resolve({
        goalId,
        resultId,
        status: "COMPLETED",
        completedAt: now,
        body: "正文" + resultId,
      }),
    );
    const latest = { ...report, resultId: "v2", version: 2 };
    const view = mount(desk, <ChatDialog modal={{ kind: "preview", task: { ...task, reports: [report, latest] } }} />);
    expect(await screen.findByText("正文v2")).toBeVisible();
    click("v1");
    expect(await screen.findByText("正文v1")).toBeVisible();
    expect(result).toHaveBeenCalledTimes(2);
    view.unmount();
    mount(desk, <ArchivePreview task={{ ...task, summary: "历史摘要" }} />);
    expect(screen.getByText("历史摘要")).toBeVisible();
  });

  it("filters, previews and restores a legacy task without restoring its group", async () => {
    const { desk, api, conversations } = await setup();
    conversations.mockRejectedValueOnce(Error()).mockResolvedValue({ items: [conversation] });
    const restore = vi.spyOn(api, "restoreConversation").mockResolvedValue({ changed: true });
    const archive = mount(desk, <DeskArchive />);
    fireEvent.click(await screen.findByText(t("desk.retry")));
    fireEvent.click(await screen.findByText("旧任务"));
    expect(desk.setModal).toHaveBeenCalledWith(expect.objectContaining({ kind: "preview" }));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "无关" } });
    expect(screen.queryByText("旧任务")).toBeNull();
    fireEvent.change(search, { target: { value: group.name } });
    click(t("desk.delete"));
    expect(desk.setModal).toHaveBeenCalledWith(expect.objectContaining({ kind: "delete" }));
    click(t("desk.restore"));
    await waitFor(() => expect(screen.queryByText("旧任务")).toBeNull());
    expect(restore).toHaveBeenCalledWith("past");
    archive.unmount();
    const setTasksArchived = vi.fn();
    const manage = vi.spyOn(api, "manageChat").mockRejectedValueOnce(Error()).mockResolvedValue(undefined);
    mount({ ...desk, tasksArchived: true, setTasksArchived, groups: [{ ...group, archived: true }] }, <DeskArchive />);
    click(t("desk.tasks"));
    expect(setTasksArchived).toHaveBeenCalledWith(false);
    click(t("desk.restore"));
    await waitFor(() => expect(desk.onError).toHaveBeenCalled());
    click(t("desk.restore"));
    expect(manage).toHaveBeenCalledWith({ action: "restore", workbenchId: "weekly" });
  });

  it("uses the legacy task ID for management and leaves the current group on archival", async () => {
    const { desk, task, api } = await setup();
    const target = { group, task: { ...task, conversation } };
    const rename = vi.spyOn(api, "renameConversation").mockResolvedValue(conversation);
    await manageChatTarget(desk, target, "rename", "改名");
    expect(rename).toHaveBeenCalledWith("past", "改名");
    for (const action of ["archive", "delete"] as const) {
      const fn = vi
        .spyOn(api, action === "archive" ? "archiveConversation" : "deleteConversation")
        .mockResolvedValue({ changed: true });
      await manageChatTarget(desk, target, action);
      expect(fn).toHaveBeenCalledWith("past");
    }
    vi.spyOn(api, "manageChat").mockResolvedValue(undefined);
    await manageChatTarget(desk, { group }, "archive");
    expect(desk.home).toHaveBeenCalledOnce();
  });
});

describe("J04 J16 J22 directed messages", () => {
  it("keeps targeting, version and answer text across the two clarification protocols", async () => {
    const { desk, api } = await setup();
    const proposal = { name: "科技", projectLabel: "周刊", scopeSummary: "访谈" };
    const item = { inputId: "msg", workbenchProposal: proposal };
    createForChoice(desk, item);
    expect(desk.beginCreate).toHaveBeenCalledWith(expect.objectContaining({ text: "科技 · 周刊 · 访谈" }));
    createForChoice({ ...desk, readyForCreation: false }, item);
    expect(desk.beginCreate).toHaveBeenLastCalledWith(expect.objectContaining({ text: "科技" }));
    createForChoice({ ...desk, creation: { ...desk.creation, question: item } }, item);
    expect(desk.beginCreate).toHaveBeenLastCalledWith();
    const clarify = vi.spyOn(api, "clarifyJoiMessage").mockResolvedValue(accepted);
    await routeAnswer(desk, item);
    expect(clarify).not.toHaveBeenCalled();
    await routeAnswer(desk, item, group);
    expect(clarify).toHaveBeenCalledWith("msg", {
      workbenchId: "weekly",
      questionId: "legacy_question:msg",
      questionVersion: 1,
    });
    const submit = vi.fn<Desk["submit"]>().mockResolvedValue({ ...question, questionId: "ask" });
    const q = { ...question, version: 2, fromGroup: "weekly", fromGoal: "a" };
    const key = questionKey(q);
    await routeAnswer({ ...desk, submit, responses: { [key]: { options: ["按周"], text: " 周五 " } } }, q, group);
    expect(submit).toHaveBeenCalledWith(key, {
      intent: "ANSWER",
      text: "按周\n周五",
      version: 2,
      fromGroup: "weekly",
      fromGoal: "a",
      workbenchId: "weekly",
      questionId: "ask",
    });
    await routeAnswer({ ...desk, submit }, question);
    expect(submit).toHaveBeenLastCalledWith(
      questionKey(question),
      expect.objectContaining({ onlyChat: true, version: 1, text: t("desk.onlyChat") }),
    );
    await routeAnswer({ ...desk, submit, sending: new Set([key]) }, q, group);
    expect(submit).toHaveBeenCalledTimes(2);
    submit.mockRejectedValueOnce(Error("stale"));
    await routeAnswer({ ...desk, submit }, question, group);
    expect(desk.onError).toHaveBeenCalledOnce();
    expect(desk.busy).toHaveBeenLastCalledWith(questionKey(question), false);
  });

  it("isolates member supplements by partner, work, run and reporting period", async () => {
    const { desk, task, job, work } = await setup();
    const earlier = "2026-12-02T00:00:00Z";
    const note = {
      interjectionId: "i",
      goalId: "a",
      acceptedAt: now,
      status: "PENDING" as const,
      text: "核对",
      sourceRevision: 1,
    };
    const works = [
      { ...job, createdAt: earlier, workId: "old" },
      { ...job, runId: "current" },
      { ...job, workId: "next", createdAt: "2026-12-05T00:00:00Z" },
    ];
    const scoped = { task: { ...work, assignments: works }, history: null, incomplete: false, supplements: [] };
    const current = { ...task, reports: [{ ...report, completedAt: earlier }, report] };
    expect(noteOwner({ ...desk, current, scoped }, note)).toBe(job.workId);
    expect(noteOwner({ ...desk, scoped }, note)).toBeUndefined();
    const target = { partnerId: actor.partnerId, workId: job.workId, runId: "previous" };
    expect(noteOwner({ ...desk, scoped }, { ...note, target })).toBeUndefined();
    expect(noteOwner({ ...desk, scoped }, { ...note, target: { ...target, runId: "current" } })).toBe(job.workId);
    expect(noteOwner({ ...desk, current, scoped }, { ...note, target: { partnerId: "other" } })).toBeUndefined();
  });

  it("starts an addressed follow-up after completion and retains files for a paused task", async () => {
    const { desk, task, api, interject, sendDraft, card } = await setup();
    const retry = vi.spyOn(api, "retryJoiMessage").mockResolvedValue(accepted);
    const done = { ...task, state: "done" as const, goal: { ...card, canInterject: false } };
    expect(await sendDraft({ ...desk, current: done })(draft, actor.partnerId)).toBe(true);
    expect(retry).toHaveBeenCalledWith(
      "a",
      expect.objectContaining({ text: "@小墨 核对来源", attachmentIds: ["file"], partnerId: actor.partnerId }),
    );
    const paused = { ...done, state: "paused" as const };
    await sendDraft({ ...desk, current: paused, configured: false })(draft, actor.partnerId);
    expect(interject.mock.calls[0]?.[4]).toEqual({ attachmentIds: ["file"], whenPaused: true });
    await sendDraft({ ...desk, current: { ...done, state: "wait" } })(draft, actor.partnerId);
    expect(desk.jump).toHaveBeenCalledWith(task.key, expect.objectContaining({ state: "wait" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("does not misroute a blocked, incomplete or unsupported send", async () => {
    const { desk, task, data, card, sendDraft, interject } = await setup();
    const send = sendDraft(desk);
    expect(await send({ text: " ", files: [] })).toBe(false);
    expect(await send({ text: "a", files: [{ source: "file", key: "cache", filename: "test", uploading: true }] })).toBe(false);
    expect(await send(draft, "departed")).toBe(false);
    expect(await sendDraft({ ...desk, sending: new Set(["a"]) })()).toBe(false);
    expect(await sendDraft({ ...desk, configured: false })()).toBe(false);
    expect(desk.go).toHaveBeenCalledWith("connect");
    expect(await sendDraft({ ...desk, data: { ...data, legacy: true } })()).toBe(false);
    expect(await sendDraft({ ...desk, current: { ...task, goal: { ...card, canInterject: false } } })()).toBe(false);
    expect(interject).not.toHaveBeenCalled();
    interject.mockRejectedValueOnce(Error("offline"));
    expect(await send()).toBe(false);
    const id = interject.mock.calls[0]?.[2];
    expect(desk.onError).toHaveBeenCalledOnce();
    await send(draft, actor.partnerId);
    expect(interject.mock.calls[1]?.[2]).not.toBe(id);
  });

  it("keeps parallel dispatch separate from current work, including on older hosts", async () => {
    const { desk, api, data, sendDraft, interject } = await setup();
    const submit = vi.fn<Desk["submit"]>().mockResolvedValue({ ...question, goalId: "other" });
    const routed = { ...desk, submit, setDrafts: vi.fn() };
    expect(await sendDraft(routed)({ ...draft, scene: "meeting", newTask: true }, actor.partnerId)).toBe(true);
    expect(submit).toHaveBeenCalledWith(expect.stringContaining("member:"), {
      text: draft.text,
      intent: "TASK",
      workbenchId: "weekly",
      fromGroup: "weekly",
      partnerIds: [actor.partnerId],
      scene: "meeting",
      attachmentIds: ["file"],
    });
    expect(desk.open).toHaveBeenCalledWith(group, "goal:other");
    const legacy = vi.spyOn(api, "sendJoiMessage").mockResolvedValue(accepted);
    await sendDraft({ ...routed, data: { ...data, legacy: true } })({ ...draft, newTask: true });
    expect(legacy).toHaveBeenCalledWith(draft.text, { attachmentIds: ["file"], workbenchId: "weekly" });
    expect(interject).not.toHaveBeenCalled();
  });

  it("translates actionable failures and preserves request identity only while the payload matches", async () => {
    const { controller } = await setup();
    const first = controller.current.nextRequest("goal", draft);
    expect(controller.current.nextRequest("goal", draft)).toBe(first);
    expect(controller.current.nextRequest("goal", {})).not.toBe(first);
    for (const [code, key] of [
      ["workbench_busy", "desk.deleteBusy"],
      ["joi_dismiss_unavailable", "desk.deleteBusy"],
      ["question_stale", "desk.stale"],
      ["model_source_not_ready", "desk.noSource"],
      ["route_not_found", "desk.oldHost"],
      ["chat_directory_unavailable", "desk.chooseDirectoryAgain"],
    ] as const) {
      act(() => controller.current.onError(new ApiError(code, "error", 404)));
      expect(controller.current.error).toBe(t(key));
    }
  });
});

describe("J04 J07 J21 task drawer", () => {
  it("separates tasks needing answers, live work and prior outcomes", async () => {
    const { desk, task } = await setup();
    const rows = (["failed", "done", "wait", "running", "queued", "preparing"] as const).map((state) => ({
      ...task,
      key: state,
      state,
      title: "task " + state,
      participantIds: [],
    }));
    const openTask = vi.fn();
    const setTasksArchived = vi.fn();
    const view = mount({ ...desk, available: rows, panel: { type: "goals" }, openTask, setTasksArchived }, <ChatDrawer />);
    fireEvent.click(screen.getByText("task wait"));
    expect(desk.jump).toHaveBeenCalledWith("wait", rows[2]);
    fireEvent.click(screen.getByText("task queued"));
    expect(openTask).toHaveBeenCalledWith(rows[4]);
    click(t("desk.archiveHistory"));
    expect(setTasksArchived).toHaveBeenCalledWith(false);
    expect(desk.go).toHaveBeenCalledWith("archive");
    view.unmount();
    mount({ ...desk, available: [], panel: { type: "goals" } }, <ChatDrawer />);
    expect(screen.getByText(t("desk.taskEmpty"))).toBeVisible();
  });

  it("resolves dependency stages and opens the selected member or conclusion", async () => {
    const { desk, job, work } = await setup();
    const parallel = Array.from({ length: 4 }, (_, i) => ({
      ...job,
      workId: "p" + String(i),
      title: "分工" + String(i),
      dependencies: ["missing"],
    }));
    const final = {
      ...job,
      workId: "final",
      title: "汇编",
      status: "COMPLETED",
      dependencies: parallel.map((item) => item.workId),
    };
    const scoped = {
      task: { ...work, assignments: [...parallel, final], files: ["参考.md"] },
      history: null,
      incomplete: false,
      supplements: [],
    };
    const view = mount({ ...desk, panel: { type: "goal" }, scoped }, <ChatDrawer />);
    expect(view.container.querySelectorAll(".plan-stage")).toHaveLength(2);
    expect(view.container.querySelector(".plan-stage.many")).toBeVisible();
    fireEvent.click(screen.getByText("分工0"));
    expect(desk.setDrawer).toHaveBeenCalledWith({ type: "member", assignment: parallel[0] });
    fireEvent.click(screen.getByText("汇编"));
    expect(desk.setDrawer).toHaveBeenLastCalledWith({ type: "conclusion", assignment: final });
    expect(screen.getByText("参考.md")).toBeInTheDocument();
  });

  it("routes actionable waits to their owner and retries only the selected task", async () => {
    const { desk, api, task, card } = await setup();
    const retry = vi.spyOn(api, "retryJoiMessage").mockRejectedValueOnce(Error()).mockResolvedValue(accepted);
    for (const state of ["failed", "paused", "wait", "queued"] as const) {
      const view = mount(
        {
          ...desk,
          scoped: null,
          panel: { type: "goal" },
          current: {
            ...task,
            state,
            goal: { ...card, work: { ...card.work, waitingReasons: ["CAPACITY", "WORKSPACE_READ", "WORKSPACE_WRITE"] } },
          },
        },
        <ChatDrawer />,
      );
      if (state === "queued") expect(view.container).toHaveTextContent(t("home.waitingForWorkspaceReadAccess"));
      else if (state === "wait") click(t("desk.locate"));
      else click(t(state === "failed" ? "desk.retry" : "desk.resume"));
      view.unmount();
    }
    await waitFor(() => expect(desk.onError).toHaveBeenCalledOnce());
    expect(desk.refresh).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenLastCalledWith("a");
    expect(desk.jump).toHaveBeenCalledWith(task.key, expect.objectContaining({ state: "wait" }));
  });

  it("sends a running member’s private draft and keeps a finished assignment read-only", async () => {
    const { desk, job, interject, controller } = await setup();
    const key = "member:" + JSON.stringify([desk.scope, job.workId, job.runId]);
    const queued = { text: "读第二节", files: [] };
    act(() => controller.current.setDrafts({ [key]: queued }));
    const update = vi.fn();
    const view = mount(
      { ...desk, update, drafts: controller.current.drafts, panel: { type: "member", assignment: job } },
      <ChatDrawer />,
    );
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue(queued.text);
    fireEvent.change(input, { target: { value: "继续" } });
    expect(update).toHaveBeenCalledWith({ text: "继续" }, key);
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(controller.current.drafts[key]?.text).toBe(""));
    expect(interject.mock.calls[0]?.[3]).toEqual({ partnerId: actor.partnerId, workId: job.workId });
    view.unmount();
    const past = { ...job, workId: "past", status: "COMPLETED", result: "已经核对" };
    mount({ ...desk, wide: false, panel: { type: "member", assignment: past } }, <ChatDrawer />);
    expect(screen.getByText("已经核对")).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    click(t("desk.viewResult"));
    expect(desk.setDrawer).toHaveBeenCalledWith({ type: "conclusion", assignment: past });
    click("@小墨");
    expect(desk.closePanel).toHaveBeenCalled();
  });

  it("provides a readable fallback for inactive and unassigned members", async () => {
    const { desk, job } = await setup();
    for (const status of ["WAITING", "FAILED", "CANCELED", "PLANNED"]) {
      const assignment = { ...job, status, latest: [] };
      delete assignment.name;
      delete assignment.partnerId;
      const view = mount({ ...desk, scoped: null, panel: { type: "member", assignment } }, <ChatDrawer />);
      expect(screen.getByText(t("desk.privateNote"))).toBeVisible();
      expect(screen.queryByRole("textbox")).toBeNull();
      view.unmount();
    }
  });

  it("keeps version navigation local, returning to the archive or the active group as appropriate", async () => {
    const { desk, task, api } = await setup();
    vi.spyOn(api, "joiGoalResult").mockImplementation((goalId, resultId) =>
      Promise.resolve({ goalId, resultId, status: "COMPLETED", completedAt: now, body: "已发布" }),
    );
    const recent = { ...report, resultId: "v2", version: 2 };
    for (const [archived, wide] of [
      [false, true],
      [false, false],
      [true, true],
    ] as const) {
      const current = { ...task, archived, reports: [report, recent] };
      const view = mount({ ...desk, wide, all: [], panel: { type: "report", task: current, report: recent } }, <ChatDrawer />);
      await screen.findByText("已发布");
      click("v1");
      expect(desk.setDrawer).toHaveBeenCalledWith({ type: "report", task: current, report });
      click(t(archived ? "desk.viewArchive" : "desk.reportBack"));
      if (archived) expect(desk.open).toHaveBeenCalledWith(group, current);
      else if (wide) expect(desk.setDrawer).toHaveBeenLastCalledWith({ type: "goal" });
      else expect(desk.closePanel).toHaveBeenCalledOnce();
      view.unmount();
    }
  });

  it("lists only task deliveries on the web and retries a failed desktop binding", async () => {
    const { desk, api, task, card } = await setup();
    const withFiles = { ...task, goal: { ...card, artifactCount: 2 } };
    const openTask = vi.fn();
    const browser = fixture().api;
    Object.defineProperty(browser, "desktop", { value: false });
    const web = mount(
      { ...desk, api: browser, panel: { type: "workspace" }, openTask, available: [withFiles] },
      <ChatDrawer />,
    );
    expect(screen.getByText(t("desk.desktopFiles"))).toBeVisible();
    fireEvent.click(screen.getByText(task.title));
    expect(openTask).toHaveBeenCalledWith(withFiles);
    web.unmount();
    const workspace = { kind: "BOUND" as const, status: "FAILED" as const, displayName: "周刊目录" };
    const bind = vi.spyOn(api, "bindWorkbenchWorkspace").mockRejectedValue(Error());
    const rebuild = vi.spyOn(api, "rebuildWorkbenchWorkspace").mockResolvedValue({ ...workspace, status: "READY" });
    mount({ ...desk, group: { ...group, workspace }, panel: { type: "workspace" } }, <ChatDrawer />);
    click(t("desk.bind"));
    await waitFor(() => expect(desk.onError).toHaveBeenCalled());
    expect(bind).toHaveBeenCalledWith("weekly");
    click(t("desk.retry"));
    await waitFor(() => expect(rebuild).toHaveBeenCalledWith("weekly"));
  });
});

describe("J03 J07 upgrade resilience", () => {
  it("renders the old workbench while the activity feed is pending, then keeps fresh data on partial timeout", async () => {
    const { api, feed, data, desktop, snapshot, conversations } = fixture();
    const timeout = new ApiError("read_timed_out", "timeout", 0);
    let rejectRead: (reason: Error) => void = () => {
      throw Error("No pending request");
    };
    const pending = new Promise<never>((_, reject) => {
      rejectRead = reject;
    });
    feed.mockReturnValueOnce(pending);
    const { result } = renderHook(() => useDesktopController(api));
    await waitFor(() => expect(result.current.groups).toEqual([group]));
    expect(desktop).toHaveBeenCalledWith("groups");
    await act(async () => {
      rejectRead(timeout);
      await pending.catch(() => undefined);
    });
    await waitFor(() => expect(result.current.offline).toBe(true));
    expect(result.current.groups).toEqual([group]);
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.offline).toBe(false);
    expect(result.current.all).toHaveLength(2);
    desktop.mockRejectedValue(timeout);
    snapshot.mockRejectedValue(timeout);
    conversations.mockResolvedValue({ items: [conversation] });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.offline).toBe(true);
    expect(result.current.groups).toEqual(data.groups);
    expect(result.current.all.some((item) => item.conversation?.conversationId === "past")).toBe(true);
    expect(result.current.members).toContainEqual(actor);
  });
});

describe("J03 J07 persistent group controls", () => {
  it("cycles through menu items with arrow keys and dismisses only from outside", async () => {
    const { desk } = await setup();
    const trigger = document.createElement("button");
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(100, window.innerHeight, 10, 10));
    const setMenu = vi.fn();
    mount({ ...desk, setMenu }, <ChatMenu menu={{ group, trigger }} />);
    const menu = screen.getByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(items.at(-1)).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(items[0]).toHaveFocus();
    fireEvent.pointerDown(menu);
    expect(setMenu).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(setMenu).toHaveBeenCalledWith(null);
  });

  it("does not submit invalid edits, saves valid titles and reports deletion failures", async () => {
    const { desk, api, task } = await setup();
    const manage = vi.spyOn(api, "manageChat").mockResolvedValue(undefined);
    const view = mount(desk, <ChatDialog modal={{ kind: "rename", group, task }} />);
    const field = screen.getByRole("textbox");
    expect(field).toHaveValue(task.title);
    fireEvent.change(field, { target: { value: "  " } });
    expect(button(t("desk.save"))).toBeDisabled();
    expect(screen.getByRole("alert")).toBeVisible();
    fireEvent.change(field, { target: { value: "  新标题  " } });
    click(t("desk.save"));
    await waitFor(() => expect(desk.setModal).toHaveBeenCalledWith(null));
    expect(manage).toHaveBeenCalledWith({ action: "rename", name: "新标题", workbenchId: "weekly", goalId: "a" });
    view.unmount();
    manage.mockRejectedValueOnce(Error());
    mount({ ...desk, error: "重试" }, <ChatDialog modal={{ kind: "delete", group }} />);
    expect(screen.getByText(t("desk.deleteGroup", { n: 2 }))).toBeVisible();
    click(t("desk.delete"));
    await waitFor(() => expect(desk.onError).toHaveBeenCalled());
    expect(desk.home).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole("dialog"), { clientX: 24 });
    expect(desk.setModal).toHaveBeenCalledTimes(2);
  });

  it("keeps routing separate from an inbox clarification", async () => {
    const { desk, controller } = await setup();
    const view = mount(desk, <ChatDialog modal={{ kind: "route" }} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "未知" } });
    expect(screen.queryByText(group.name)).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "周刊" } });
    fireEvent.click(screen.getByText(group.name));
    expect(controller.current.drafts.home?.to).toBe("weekly");
    fireEvent.click(screen.getByText(t("desk.onlyChat")));
    expect(controller.current.drafts.home).toEqual({ ...draft, onlyChat: true });
    fireEvent.click(screen.getByText(t("desk.auto")));
    expect(controller.current.drafts.home).toEqual({ ...draft, onlyChat: false });
    fireEvent.click(screen.getByText(t("desk.newGroup")));
    expect(desk.beginCreate).toHaveBeenCalledWith({ text: "", partnerIds: [], route: true });
    view.unmount();
    const submit = vi.fn<Desk["submit"]>().mockResolvedValue({ ...question, questionId: "ask" });
    mount({ ...desk, submit }, <ChatDialog modal={{ kind: "choose", question }} />);
    fireEvent.click(screen.getByText(group.name));
    expect(submit).toHaveBeenCalledWith(
      questionKey(question),
      expect.objectContaining({ workbenchId: "weekly", text: group.name }),
    );
    fireEvent.click(screen.getByText(t("desk.newGroup")));
    expect(desk.beginCreate).toHaveBeenLastCalledWith({ question, text: "", partnerIds: [] });
  });

  it("reuses existing memberships, opens group details and starts independent work", async () => {
    const { desk, controller } = await setup();
    const view = mount(desk, <ChatDialog modal={{ kind: "join", title: "写作", partnerIds: [actor.partnerId] }} />);
    fireEvent.click(screen.getByText(group.name));
    expect(desk.open).toHaveBeenCalledWith(group);
    fireEvent.click(screen.getByText(t("desk.newGroup")));
    expect(desk.beginCreate).toHaveBeenCalledWith({ text: "写作", partnerIds: [actor.partnerId] });
    view.unmount();
    const members = mount(desk, <ChatDialog modal={{ kind: "members" }} />);
    fireEvent.click(screen.getByText(actor.displayName));
    expect(controller.current.drafts.a?.mention).toBe(actor.partnerId);
    fireEvent.click(screen.getByText(t("desk.invite")));
    expect(desk.setDrawer).toHaveBeenCalledWith({ type: "invite" });
    members.unmount();
    const setDirectGroup = vi.fn();
    mount({ ...desk, setDirectGroup }, <ChatDialog modal={{ kind: "options" }} />);
    fireEvent.click(screen.getByText(t("desk.workspace")));
    expect(desk.setDrawer).toHaveBeenLastCalledWith({ type: "workspace" });
    fireEvent.click(screen.getByText(t("desk.newChat")));
    expect(setDirectGroup).toHaveBeenCalledWith("weekly");
    fireEvent.click(screen.getByText(t("desk.mainModel")));
    expect(desk.go).toHaveBeenCalledWith("settings");
  });

  it("preserves 0.1 goals, their report state and conversation identity without desktop metadata", async () => {
    const { card, data } = await setup();
    const old = { ...card, completionSummary: "结论", title: "很长的标题".repeat(10) };
    const tasks = taskList({
      ...data,
      chat: { ...data.chat, goals: [] },
      feed: {
        ...data.feed,
        goals: [
          { ...old, status: "COMPLETED_WITH_GAPS" },
          { ...old, goalId: "done", status: "COMPLETED", resultId: "out", completedAt: now, title: "" },
          { ...card, goalId: "other", workbench: { ...group, workbenchId: "hidden" } },
        ],
      },
      conversations: [
        { ...conversation, title: "", canArchive: false },
        { ...conversation, workbenchId: "hidden" },
      ],
    });
    expect(tasks).toHaveLength(3);
    expect(tasks.find((item) => item.key === "goal:a")).toMatchObject({
      state: "gaps",
      title: t("desk.newTask"),
      reports: [{ version: 1, resultId: "", status: "COMPLETED_WITH_GAPS" }],
    });
    expect(tasks.find((item) => item.key === "goal:done")?.reports[0]).toMatchObject({ resultId: "out", status: "COMPLETED" });
    expect(tasks.find((item) => item.key === "conversation:past")).toMatchObject({
      state: "running",
      title: t("desk.newChat"),
      archived: true,
    });
    expect(goalState({ ...card, status: "FAILED" })).toBe("failed");
    expect(goalState({ ...card, status: "CANCELED" })).toBe("stopped");
    expect(goalState({ ...card, status: "NEEDS_ATTENTION", clarification: { reasonCode: "pending" } })).toBe("wait");
    expect(deskTime("invalid")).toBe("");
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    expect(deskTime(yesterday.toISOString())).toBe(t("desk.yesterday"));
    expect(deskTime(new Date().toISOString())).toMatch(/\d+:\d+/u);
    const { job } = await setup();
    expect(assignmentState({ ...job, phase: "CAPACITY_QUEUED" })).toBe("queued");
    expect(assignmentState({ ...job, status: "WAITING_AUTH" })).toBe("wait");
    expect(assignmentState({ ...job, status: "MISSING" })).toBe("unknown");
  });
});

describe("J21 published report recovery", () => {
  const version = { ...report, hasFiles: true };
  const item = { artifactId: "one", name: "first.csv", kind: "FILE" as const, mimeType: "text/csv", size: 10 };
  const timeline = <ReportFiles report={version} workbenchId="weekly" defer />;
  const drawer = <ReportFiles report={version} workbenchId="weekly" />;

  it("AC-PERF-01 restores the selected file page on first render with independent report navigation", async () => {
    const { desk, api } = await setup();
    const list = vi.spyOn(api, "joiGoalArtifacts")
      .mockResolvedValueOnce({ items: [item], nextCursor: "two" })
      .mockResolvedValue({ items: [{ ...item, artifactId: "two", name: "second.csv" }] });
    const first = mount(desk, timeline);
    fireEvent.click(await screen.findByText(t("common.nextPage")));
    await screen.findByText("second.csv");
    first.unmount();
    const details = mount(desk, drawer);
    expect(screen.getByText("first.csv")).toBeVisible();
    details.unmount();
    vi.stubGlobal("IntersectionObserver", class {
      observe = vi.fn();
      disconnect = vi.fn();
    });
    try {
      mount(desk, timeline);
      expect(screen.getByText("second.csv")).toBeVisible();
      click(t("common.previousPage"));
      expect(await screen.findByText("first.csv")).toBeVisible();
      expect(list).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it("shares an in-flight read across navigation and never substitutes another version or room", async () => {
    const { desk, api } = await setup();
    const response = Promise.withResolvers<{ items: (typeof item)[] }>();
    const list = vi.spyOn(api, "joiGoalArtifacts")
      .mockReturnValueOnce(response.promise)
      .mockResolvedValue({ items: [] });
    mount(desk, timeline).unmount();
    const visible = mount(desk, drawer);
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => { response.resolve({ items: [item] }); await response.promise; });
    expect(screen.getByText("first.csv")).toBeVisible();
    visible.rerender(<DesktopContext.Provider value={desk}>
      <ReportFiles report={{ ...version, version: 2, resultId: "v2" }} workbenchId="weekly" />
    </DesktopContext.Provider>);
    expect(screen.queryByText("first.csv")).toBeNull();
    expect(list).toHaveBeenLastCalledWith("a", { resultId: "v2" });
    visible.unmount();
    const elsewhere = mount(desk, <ReportFiles report={version} workbenchId="other" />);
    expect(screen.queryByText("first.csv")).toBeNull();
    expect(list).toHaveBeenCalledTimes(3);
    elsewhere.unmount();
    mount(desk, timeline);
    expect(screen.getByText("first.csv")).toBeVisible();
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("keeps successful empty pages across refreshes and releases them with the deleted task", async () => {
    const { api, data } = fixture();
    data.reports.push(version);
    const { result } = renderHook(() => useDesktopController(api));
    await waitFor(() => expect(result.current.all).toHaveLength(2));
    const task = result.current.all.find(entry => entry.goal?.goalId === "a");
    if (!task) throw Error("Missing task");
    const list = vi.spyOn(api, "joiGoalArtifacts")
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValue({ items: [item] });
    const first = mount(result.current, timeline);
    await waitFor(() => expect(first.container.querySelector(".report-files")).not.toBeNull());
    first.unmount();
    data.groups = [{ ...group, name: "Updated" }];
    await act(async () => { await result.current.refresh(); });
    mount(result.current, timeline).unmount();
    expect(list).toHaveBeenCalledTimes(1);
    data.reports = [];
    act(() => { result.current.deleted(group, task); });
    await waitFor(() => expect(result.current.data?.chat.reports).toHaveLength(0));
    data.reports.push(version);
    await act(async () => { await result.current.refresh(); });
    mount(result.current, timeline);
    expect(await screen.findByText("first.csv")).toBeVisible();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("discards late pages after a group deletion even if the activity service is offline", async () => {
    const { api, data, feed } = fixture();
    data.reports.push(version);
    const { result } = renderHook(() => useDesktopController(api));
    await waitFor(() => expect(result.current.all).toHaveLength(2));
    const response = Promise.withResolvers<{ items: (typeof item)[] }>();
    const list = vi.spyOn(api, "joiGoalArtifacts")
      .mockReturnValueOnce(response.promise)
      .mockResolvedValue({ items: [{ ...item, name: "new.csv" }] });
    mount(result.current, timeline).unmount();
    feed.mockRejectedValue(Error("Offline"));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.offline).toBe(true);
    data.reports = [];
    data.groups = [];
    act(() => { result.current.deleted(group); });
    await waitFor(() => expect(result.current.groups).toHaveLength(0));
    await act(async () => { response.resolve({ items: [item] }); await response.promise; });
    mount(result.current, timeline);
    expect(screen.queryByText("first.csv")).toBeNull();
    expect(await screen.findByText("new.csv")).toBeVisible();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("binds page retries and navigation to the original publication", async () => {
    const { desk, api } = await setup();
    const file = { artifactId: "file1", name: "结论.md", kind: "FILE" as const, mimeType: "text/markdown", size: 10 };
    const list = vi
      .spyOn(api, "joiGoalArtifacts")
      .mockResolvedValueOnce({ items: [file], nextCursor: "two" })
      .mockRejectedValueOnce(Error())
      .mockResolvedValueOnce({ items: [{ ...file, name: "追加.md" }] })
      .mockResolvedValue({ items: [file], nextCursor: "two" });
    mount(desk, <ReportFiles report={{ ...report, hasFiles: true }} workbenchId="weekly" />);
    fireEvent.click(await screen.findByText(t("common.nextPage")));
    const retry = await screen.findByText(t("common.retry"));
    expect(screen.getByText("结论.md")).toBeVisible();
    fireEvent.click(retry);
    expect(await screen.findByText("追加.md")).toBeVisible();
    expect(list).toHaveBeenLastCalledWith("a", { resultId: "v1", cursor: "two" });
    click(t("common.previousPage"));
    expect(await screen.findByText("结论.md")).toBeVisible();
    expect(list).toHaveBeenNthCalledWith(1, "a", { resultId: "v1" });
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("rejects mismatched results and offers an expandable attributed summary", async () => {
    const { desk, task, api } = await setup();
    const source = { name: actor.displayName, partnerId: actor.partnerId, title: "核准数字", summary: "确认来源" };
    const version = {
      ...report,
      status: "COMPLETED_WITH_GAPS" as const,
      contributions: [source, { ...source, title: "编排", summary: "" }],
    };
    const value = { goalId: "a", resultId: "v1", status: "COMPLETED" as const, completedAt: now, body: "最终结论" };
    vi.spyOn(api, "joiGoalResult")
      .mockResolvedValueOnce({ ...value, resultId: "wrong" })
      .mockResolvedValue(value);
    const view = mount(
      desk,
      <>
        <ReportBasis report={version} />
        <ReportContent task={task} report={version} />
      </>,
    );
    fireEvent.click(await screen.findByText(t("desk.retry")));
    expect(await screen.findByText("最终结论")).toBeVisible();
    fireEvent.click(screen.getByText("核准数字"));
    expect(view.container.querySelector(".contribution-copy")).toHaveTextContent("确认来源");
    view.unmount();
    mount(desk, <ReportContent task={task} report={{ ...report, resultId: "" }} />);
    expect(screen.getByText("第一版")).toBeVisible();
  });
});

describe("J13 J15 J22 routing and creation", () => {
  it("converts a unique typed mention and preserves ambiguous names as ordinary text", async () => {
    const { desk, controller } = await setup();
    const update = vi.fn();
    const view = mount({ ...desk, update, draft: { ...draft, mention: actor.partnerId } }, <ChatComposer />);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "@小墨，补充数据" } });
    expect(update).toHaveBeenCalledWith({ mention: actor.partnerId, text: "补充数据" });
    expect(screen.getByText(t("desk.fileReview"))).toBeVisible();
    fireEvent.click(screen.getByTitle(t("desk.clearMention")));
    expect(controller.current.drafts.a?.mention).toBeUndefined();
    view.unmount();
    mount({ ...desk, update, members: desk.members.map((p) => ({ ...p, displayName: "小墨" })) }, <ChatComposer />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "@小墨 你好" } });
    expect(update).toHaveBeenLastCalledWith({ text: "@小墨 你好" });
  });

  it("keeps pasted pictures, file selections, and imported desktop paths in separate upload slots", async () => {
    const { desk, controller, api } = await setup();
    const sendFile = vi.spyOn(api, "uploadJoiAttachment").mockResolvedValue(upload);
    const load = vi.spyOn(api, "importJoiAttachment").mockResolvedValue({ ...upload, attachmentId: "path" });
    const view = mount({ ...desk, draft: { text: "", files: [] } }, <ChatComposer />);
    const file = new File(["png"], "brief.png", { type: "image/png" });
    const box = screen.getByRole("textbox");
    fireEvent.paste(box, { clipboardData: { files: [file] } });
    fireEvent.paste(box, { clipboardData: { files: [], getData: () => '"C:/demo/cover.png"' } });
    fireEvent.paste(box, { clipboardData: { files: [], getData: () => "ordinary text" } });
    const input = view.container.querySelector('input[type="file"]');
    if (!input) throw Error("Missing upload input");
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(controller.current.drafts.a?.files).toHaveLength(3);
      expect(controller.current.drafts.a?.files[1]).toMatchObject({ attachmentId: "path" });
    });
    expect(load).toHaveBeenCalledWith("C:/demo/cover.png");
    expect(sendFile).toHaveBeenCalledTimes(2);
  });

  it("allows removing available and missing home destinations without losing the draft", async () => {
    const { desk, controller } = await setup();
    for (const to of ["weekly", "missing"]) {
      const view = mount({ ...desk, group: undefined, current: undefined, draft: { ...draft, to } }, <ChatComposer />);
      fireEvent.click(screen.getByText(to === "weekly" ? group.name : t("desk.roomUnavailable")));
      expect(controller.current.drafts.a).toEqual(draft);
      view.unmount();
    }
  });

  it("offers live team selection, custom members, keyboard dismissal and local presets", async () => {
    const { desk, controller } = await setup();
    const custom = { ...actor, partnerId: "custom", displayName: "同事", description: "财务" };
    const change = vi.fn();
    const view = mount({ ...desk, members: [...desk.members, custom] }, <Choices ids={[actor.partnerId]} change={change} />);
    fireEvent.click(screen.getByText(actor.displayName));
    expect(change).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByText("财务"));
    expect(change).toHaveBeenLastCalledWith([actor.partnerId, "custom"]);
    view.unmount();
    mount({ ...desk, group: undefined }, <CreateGroup />);
    click(t("desk.chooseMembers"));
    expect(screen.getByText(t("desk.joiMembers"))).toBeVisible();
    fireEvent.click(screen.getByText(actor.displayName));
    expect(controller.current.creation.partnerIds).toEqual([actor.partnerId]);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(screen.queryByText(t("desk.joiMembers"))).toBeNull();
    click(t("desk.moreGroups"));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(button(t("desk.moreGroups"))).toHaveAttribute("aria-expanded", "false");
  });

  it("resolves the originating question or draft after creation without sending a task", async () => {
    const { desk, controller } = await setup();
    const submit = vi.fn<Desk["submit"]>().mockResolvedValue({ ...question, workbenchId: "new" });
    const setLocate = vi.fn(),
      update = vi.fn();
    for (const choice of [question, { inputId: "inbox" }]) {
      const view = mount(
        { ...desk, submit, setLocate, creation: { text: "新群", partnerIds: [actor.partnerId], question: choice } },
        <CreateGroup />,
      );
      click(t("desk.create"));
      await waitFor(() =>
        expect(setLocate).toHaveBeenCalledWith({ id: "inputId" in choice ? choice.inputId : choice.requestId }),
      );
      expect(controller.current.proposedRooms[questionKey(choice)]).toBe("new");
      view.unmount();
    }
    mount(
      { ...desk, submit, update, readyForCreation: false, creation: { text: "新群", partnerIds: [], route: true } },
      <CreateGroup />,
    );
    click(t("desk.create"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ to: "new", onlyChat: false }, "home"));
    expect(desk.home).toHaveBeenCalledOnce();
    expect(desk.open).not.toHaveBeenCalled();
  });

  it("discards a directory selection after leaving the group and reports picker errors in place", async () => {
    const { desk, api } = await setup();
    const picker = vi
      .spyOn(api, "chooseGroupDirectory")
      .mockRejectedValueOnce(Error())
      .mockResolvedValueOnce({ selectionId: "x", displayName: "演示" })
      .mockResolvedValue(null);
    const view = mount(desk, <CreateGroup />);
    click(t("desk.directory"));
    await waitFor(() => expect(desk.onError).toHaveBeenCalledOnce());
    view.unmount();
    mount({ ...desk, stillHere: () => false }, <CreateGroup />);
    click(t("desk.directory"));
    await waitFor(() => expect(picker).toHaveBeenLastCalledWith("x", true));
  });
});

const ask: UserQuestionDto = {
  scope: { kind: "GOAL", id: "a" },
  version: 4,
  questionId: "q",
  sourceName: "Joi",
  ownerId: "joi",
  createdAt: now,
  question: "需要哪些材料",
  kind: "QUESTION",
  status: "ACTIVE",
  delivery: "PENDING",
  multiSelect: true,
  allowCustom: true,
  defaultAnswer: "访谈",
  expiresAt: "2030-01-01T12:00:00Z",
  defaultOptionIds: ["a"],
  options: [
    { id: "a", label: "访谈", description: "来源记录", recommended: true },
    { id: "b", label: "照片" },
  ],
};

describe("J16 J28 user questions", () => {
  it("preserves the human approval card and does not use the default automatically", async () => {
    const { api, desk, task, card } = await setup();
    const answer = vi.spyOn(api, "answerQuestion").mockResolvedValue(ask);
    const current = { ...task, state: "wait" as const, goal: { ...card, questions: [ask], completionSummary: "待审正文" } };
    const view = mount(
      { ...desk, current },
      <GoalQuestion anchor="a" question={{ ...ask, kind: "CONFIRM", explicitApproval: true }} />,
    );
    expect(screen.getByText("待审正文")).toBeVisible();
    expect(answer).not.toHaveBeenCalled();
    view.unmount();
    mount({ ...desk, current, available: [current], panel: { type: "goal" } }, <ChatDrawer />);
    click(t("desk.answerWhere", { name: "Joi" }));
    expect(desk.jump).toHaveBeenCalledWith(task.key, current);
  });

  it("selects and deselects multiple options and shows the next partner before handing off", async () => {
    const { api, desk, job, work, controller } = await setup();
    const answer = vi.spyOn(api, "answerQuestion").mockResolvedValue(ask);
    const key = JSON.stringify([ask.scope, ask.questionId, ask.version]);
    const scoped = {
      task: { ...work, assignments: [{ ...job, status: "READY" }] },
      history: null,
      incomplete: false,
      supplements: [],
    };
    mount({ ...desk, scoped, responses: { [key]: { text: "", options: ["a"] } } }, <GoalQuestion anchor="a" question={ask} />);
    expect(screen.getByText("来源记录")).toBeVisible();
    expect(screen.getByText(t("desk.answerHandoff", { name: actor.displayName }))).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /访谈/u }));
    expect(controller.current.responses[key]?.options).toEqual([]);
    fireEvent.click(screen.getByText("照片"));
    expect(controller.current.responses[key]?.options).toEqual(["a", "b"]);
    fireEvent.click(screen.getByText(t("desk.useDefault")));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(ask.scope, "q", { version: 4, useDefault: true }));
  });

  it("distinguishes an inbox request to pick a group from a pending member answer", async () => {
    const { desk, card } = await setup();
    const reasonCode = "workbench_selection_invalid";
    const view = mount(
      desk,
      <GroupQuestions
        goal={{
          ...card,
          status: "NEEDS_ATTENTION",
          clarification: { reasonCode, prompt: "选择团队", questionId: "id", questionVersion: 3 },
        }}
        embedded={new Set()}
      />,
    );
    click(t("desk.choose"));
    expect(desk.setModal).toHaveBeenCalledWith({
      kind: "choose",
      question: { inputId: "a", clarificationPrompt: "选择团队", questionId: "id", questionVersion: 3 },
    });
    view.unmount();
    const item = { ...accepted, clarificationReasonCode: reasonCode, textPreview: "原请求" };
    const inbox = mount(desk, <Unassigned item={item} />);
    expect(screen.getByText("原请求")).toBeVisible();
    click(t("desk.newGroup"));
    expect(desk.beginCreate).toHaveBeenCalledWith(expect.objectContaining({ question: item }));
    inbox.unmount();
    mount(
      { ...desk, current: undefined, scoped: null },
      <Unassigned item={{ ...accepted, questions: [ask, { ...ask, questionId: "done", status: "ANSWERED" }] }} />,
    );
    expect(screen.getByText(t("desk.answerReading"))).toBeVisible();
    expect(screen.getAllByText(ask.question)).toHaveLength(1);
  });

  it("allows a chat-only answer and leaves a completed question read-only", async () => {
    const { desk } = await setup();
    const submit = vi.fn<Desk["submit"]>().mockResolvedValue({ ...question, questionId: "ask" });
    const view = mount({ ...desk, submit }, <HomeQuestion message={question} />);
    click(t("desk.onlyChat"));
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(questionKey(question), expect.objectContaining({ onlyChat: true })),
    );
    view.unmount();
    mount(desk, <HomeQuestion message={{ ...question, answered: true, reply: "已确认" }} />);
    expect(screen.getByText("已确认")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("J03 J04 J16 timeline continuity", () => {
  it("keeps workbench decisions visible on the home timeline and targets the chosen request", async () => {
    const { desk, api, data } = await setup();
    const merge = {
      requestId: "merge",
      status: "PENDING" as const,
      kind: "MERGE" as const,
      createdAt: now,
      reason: "同一项目",
      sourceWorkbenchId: "weekly",
      targetWorkbenchId: "unavailable",
    };
    const archive = { ...merge, requestId: "close", kind: "ARCHIVE" as const };
    const decide = vi.spyOn(api, "decideWorkbenchChange").mockRejectedValueOnce(Error()).mockResolvedValue(archive);
    const feed = { ...data.feed, workbenchChanges: [merge, archive] };
    mount({ ...desk, group: undefined, current: undefined, scoped: null, data: { ...data, feed } }, <ChatTimeline />);
    expect(screen.getByText("灵感周刊 → unavailable")).toBeVisible();
    click(t("home.confirmMerge"));
    await waitFor(() => expect(desk.onError).toHaveBeenCalled());
    expect(decide).toHaveBeenCalledWith("merge", "CONFIRM");
    const keep = screen.getAllByText(t("home.keepAsIs")).at(-1);
    if (!keep) throw Error("No decision");
    fireEvent.click(keep);
    await waitFor(() => expect(desk.refresh).toHaveBeenCalledOnce());
    expect(decide).toHaveBeenLastCalledWith("close", "REJECT");
  });

  it("retains group receipts for missing tasks and versions with gaps in the home history", async () => {
    const { desk, data, task } = await setup();
    const dispatch = { ...question, kind: "dispatched" as const, workbenchId: "weekly" };
    const messages = [
      { ...dispatch, requestId: "missing", goalId: "absent" },
      { ...dispatch, requestId: "both", goalId: "a" },
    ];
    const item = {
      ...task,
      participantIds: group.partnerIds,
      archived: true,
      reports: [{ ...report, status: "COMPLETED_WITH_GAPS" as const, summary: "" }],
    };
    const openTask = vi.fn();
    const view = mount(
      {
        ...desk,
        group: undefined,
        current: undefined,
        scoped: null,
        all: [item],
        active: [],
        openTask,
        data: { ...data, chat: { ...data.chat, messages } },
      },
      <ChatTimeline />,
    );
    expect(view.container).toHaveTextContent(t("desk.dispatchQueued", { name: group.name }));
    expect(view.container).toHaveTextContent(t("desk.dispatchWithTeam", { name: group.name, team: "小墨、小播" }));
    const row = view.container.querySelector(".receipt-row");
    if (!row) throw Error("Missing receipt");
    fireEvent.click(row);
    expect(openTask).toHaveBeenCalledWith(item);
    expect(view.container).toHaveTextContent(t("desk.viewArchive"));
  });

  it("retains task answers, handoffs, tool progress and the scroll position across refreshes", async () => {
    const { desk, work, job, data } = await setup();
    const unknown = { ...job, workId: "no-name", title: "核稿", agentId: "employee", latest: [], tool: "读取清单" };
    delete unknown.name;
    delete unknown.partnerId;
    const assignments = [unknown, { ...job, dependencies: ["no-name", "missing"] }];
    const answers = [
      { id: "reply", at: now, text: "周五", prompt: "何时交稿" },
      { id: "reply2", at: now, text: "确认" },
    ];
    const scoped = {
      task: { ...work, answers, assignments, continuations: [{ id: "retry", at: now, text: "排版", files: ["插图.png"] }] },
      history: null,
      incomplete: false,
      supplements: [],
    };
    const repeated = {
      ...question,
      kind: "dispatched" as const,
      input: "重复的任务",
      goalId: "a",
      fromGroup: "weekly",
      fromGoal: "a",
    };
    desk.offsets.current.set("a", 32);
    const view = mount(
      { ...desk, scoped, locate: { id: "unknown" }, data: { ...data, chat: { ...data.chat, messages: [repeated] } } },
      <ChatTimeline />,
    );
    expect(view.container).toHaveTextContent("周五");
    expect(view.container).toHaveTextContent("插图.png");
    expect(view.container).toHaveTextContent("读取清单");
    expect(view.container).not.toHaveTextContent("重复的任务");
    const stream = view.container.querySelector("#stream");
    if (!stream) throw Error("No stream");
    Object.defineProperty(stream, "scrollHeight", { value: 400 });
    fireEvent.scroll(stream, { target: { scrollTop: 130 } });
    expect(desk.offsets.current.get("a")).toBe(130);
    fireEvent.scroll(stream, { target: { scrollTop: 399 } });
    expect(desk.offsets.current.get("a")).toBe(-1);
  });

  it("shows the partner question once, even when several assignments share a task", async () => {
    const { desk, task, card, job, work } = await setup();
    const q = { ...ask, sourceName: "小墨", expiresAt: now };
    const current = { ...task, state: "wait" as const, goal: { ...card, questions: [q] } };
    const assignments = [
      { ...job, pendingQuestion: { id: q.questionId, version: q.version } },
      { ...job, workId: "other", name: "小播", partnerId: "other" },
    ];
    mount(
      { ...desk, current, scoped: { task: { ...work, assignments }, history: null, incomplete: false, supplements: [] } },
      <ChatTimeline />,
    );
    expect(screen.getAllByText(q.question)).toHaveLength(1);
    expect(screen.getByText(q.question).closest(".member-question")).toBeVisible();
  });

  it("keeps pending, deferred, and reviewed attachments distinguishable after folding", async () => {
    const { desk } = await setup();
    const base = {
      ...accepted,
      interjectionId: "1",
      goalId: "a",
      sourceRevision: 1,
      text: "补充",
      files: ["参考.txt"],
      target: { partnerId: "unknown", runId: "old" },
    };
    const items = [
      { ...base, deferred: true },
      { ...base, interjectionId: "2", status: "UNREVIEWED" as const },
      { ...base, interjectionId: "3", status: "REVIEWING" as const, receivedAt: now },
    ];
    const view = mount(desk, <Discussion items={items} summary />);
    const summary = view.container.querySelector("summary");
    if (!summary) throw Error("No summary");
    fireEvent.click(summary);
    expect(await screen.findByText(t("desk.onResume"))).toBeVisible();
    expect(screen.getByText(t("desk.reviewing"))).toBeVisible();
    expect(screen.getByText(t("desk.unreviewed"))).toBeVisible();
    expect(screen.getAllByText("参考.txt")).toHaveLength(3);
    expect(screen.getAllByText(t("desk.fileReview"))).toHaveLength(3);
  });

  it("J16 pauses automatic folding while the user hovers over an extracted requirement action", async () => {
    const { desk, controller } = await setup();
    const note = {
      ...accepted, interjectionId: "note", goalId: "a", sourceRevision: 2, text: "保留图表",
      requirements: [{ sequence: 5, kind: "ADDITION" as const, placement: "REQUIREMENT" as const, text: "保留插图" }],
    };
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    try {
      mount({ ...desk, panelOpen: false },
        <section ref={desk.stream}><Exchange note={note} batch={[note]} /></section>);
      const move = button(t("desk.makeTemporary"));
      fireEvent.mouseOver(move);
      await act(async () => { await vi.advanceTimersByTimeAsync(6400); });
      expect(controller.current.folded.size).toBe(0);
      expect(desk.foldTimes.current.get(desk.scope)?.remaining).toBe(6000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits during reading, folds a received reply into the right card, and respects reduced motion", async () => {
    const { desk, job, controller } = await setup();
    const note = {
      ...accepted,
      interjectionId: "i",
      goalId: "a",
      sourceRevision: 1,
      text: "确认",
      receivedAt: now,
      files: ["稿件.md"],
      target: { workId: job.workId, partnerId: actor.partnerId },
    };
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
      const media = vi.fn(() => ({ matches: false }));
      vi.stubGlobal("matchMedia", media);
      const view = mount(
        { ...desk, panelOpen: false },
        <section ref={desk.stream}>
          <div className="thread">
            <article data-job={job.workId}>稿件</article>
            <Exchange note={note} batch={[note]} />
          </div>
        </section>,
      );
      const el = desk.stream.current;
      const card = view.container.querySelector("article");
      const bubble = view.container.querySelector(".exchange");
      if (!el || !card || !bubble) throw Error("Missing fold targets");
      for (const target of [el, card, bubble]) Object.defineProperty(target, "animate", { value: animate });
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 600));
      vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 40, 300, 120));
      const fold = button(t("desk.fold"));
      expect(desk.foldTimes.current.has("a")).toBe(true);
      act(() => {
        vi.advanceTimersByTime(6200);
      });
      expect(controller.current.folded.size).toBe(0);
      hidden.mockReturnValue(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6400);
      });
      expect(controller.current.folded.has("i")).toBe(true);
      expect(animate).toHaveBeenCalled();
      animate.mockClear();
      media.mockReturnValue({ matches: true });
      fireEvent.click(fold);
      expect(animate).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("J03 J07 recovering the desktop after an upgrade", () => {
  const timeout = new ApiError("read_timed_out", "timeout", 0);
  it("uses a successful catalog if the full history times out on first launch and recovers live members", async () => {
    const { api, desktop, snapshot, conversations, feed, data } = fixture();
    desktop.mockResolvedValueOnce({ ...data, messages: [], goals: [], reports: [] }).mockRejectedValueOnce(timeout);
    snapshot.mockRejectedValueOnce(timeout);
    conversations.mockRejectedValueOnce(timeout);
    feed.mockRejectedValueOnce(timeout);
    const { result } = renderHook(() => useDesktopController(api, undefined, starterScenes[0]));
    await waitFor(() => expect(result.current.offline).toBe(true));
    expect(result.current.data?.legacy).toBe(false);
    expect(result.current.groups).toEqual([group]);
    expect(result.current.data?.snapshot.workbenches).toEqual([group]);
    expect(result.current.data?.conversations).toEqual([]);
    expect(result.current.draft.text).toBe(starterScenes[0].example);
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.offline).toBe(false);
    expect(result.current.members).toContainEqual(actor);
    expect(result.current.all).toHaveLength(2);
  });

  it("uses snapshot workbenches on an old host, without mistaking a transient outage for legacy routing", async () => {
    const { api, desktop } = fixture();
    desktop.mockRejectedValue(timeout);
    const { result } = renderHook(() => useDesktopController(api));
    await waitFor(() => expect(result.current.offline).toBe(true));
    expect(result.current.data).toBeNull();
    desktop.mockRejectedValue(new ApiError("route_not_found", "old", 404));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.data?.legacy).toBe(true);
    expect(result.current.groups[0]).toMatchObject({ workbenchId: "weekly", partnerIds: [], archived: false });
    expect(result.current.offline).toBe(false);
    desktop.mockRejectedValue(timeout);
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.data?.legacy).toBe(true);
    expect(result.current.offline).toBe(true);
    expect(result.current.groups).toHaveLength(1);
  });

  it("ignores obsolete navigation reads, keeps the last conversation page and restores archived destinations correctly", async () => {
    const { api, desktop, conversations, data } = fixture();
    let resolveLate: (value: typeof data) => void = () => {
      throw Error("No deferred request");
    };
    desktop.mockReturnValueOnce(
      new Promise<typeof data>((resolve) => {
        resolveLate = resolve;
      }),
    );
    conversations.mockResolvedValueOnce({ items: [conversation] }).mockRejectedValueOnce(timeout);
    const { result } = renderHook(() => useDesktopController(api));
    await waitFor(() => expect(result.current.data?.conversations).toHaveLength(1));
    await act(async () => {
      resolveLate({ ...data, groups: [] });
      await result.current.refresh();
    });
    expect(result.current.groups).toHaveLength(1);
    expect(result.current.data?.conversations).toHaveLength(1);
    expect(result.current.offline).toBe(true);
    const old = result.current.all.find((item) => item.conversation);
    if (!old) throw Error("Missing archived task");
    act(() => result.current.openTask(old));
    expect(result.current.page).toBe("archive");
    expect(result.current.tasksArchived).toBe(false);
    act(() => result.current.open({ ...group, archived: true }));
    expect(result.current.tasksArchived).toBe(true);
  });

  it("preserves history when interjections fail, scopes receipts to a run and retries a task read", async () => {
    const { api, chatTask, listGoalInterjections } = fixture();
    const work = await api.chatTask("a");
    const job = work.assignments[0];
    if (!job) throw Error("Missing activity");
    const assignment = { ...job, runId: "live" };
    delete assignment.name;
    const answer = { id: "answer", text: "yes", prompt: "verify", at: now, workId: job.workId };
    const task = {
      ...work,
      assignments: [assignment, { ...job, workId: "new", status: "READY" }],
      answers: [answer, { ...answer, id: "other", runId: "past" }, { ...answer, id: "next", workId: "new" }],
    };
    chatTask
      .mockRejectedValueOnce(timeout)
      .mockResolvedValueOnce(task)
      .mockResolvedValue({ ...task, answers: [] });
    listGoalInterjections
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [] })
      .mockRejectedValueOnce(timeout);
    const { result } = renderHook(() => useDesktopController(api));
    await waitFor(() => expect(result.current.all).toHaveLength(2));
    act(() => result.current.open(group, "goal:a"));
    await waitFor(() => expect(result.current.workOffline).toBe(true));
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() =>
      expect(result.current.scoped?.supplements[0]).toMatchObject({
        interjectionId: "answer:answer",
        question: { name: t("desk.agent"), delivered: false },
      }),
    );
    expect(result.current.scoped?.task.answers.map((item) => item.id)).toEqual(["other", "next"]);
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.scoped?.incomplete).toBe(true));
    expect(result.current.scoped?.supplements).toHaveLength(1);
  });

  it("jumps to the source group, filters orphan questions and returns home without losing a draft", async () => {
    const { api, data } = fixture();
    data.messages.push(
      { ...question, requestId: "a1", fromGroup: "weekly", fromGoal: "a" },
      { ...question, requestId: "b1", fromGroup: "weekly" },
      { ...question, requestId: "retired", fromGroup: "gone" },
      { ...question, requestId: "old", fromGroup: "weekly", fromGoal: "unknown" },
    );
    const { result } = renderHook(() => useDesktopController(api));
    await waitFor(() => expect(result.current.pendingCount).toBe(2));
    act(() => result.current.update(draft));
    act(() => result.current.jump("a1"));
    expect(result.current.current?.goal?.goalId).toBe("a");
    act(() => result.current.setDirectGroup("weekly"));
    expect(result.current.scope).toBe("direct:weekly");
    act(() => result.current.jump("b1"));
    expect(result.current.group?.workbenchId).toBe("weekly");
    act(() => result.current.jump("changes"));
    expect(result.current.group).toBeUndefined();
    expect(result.current.draft).toEqual(draft);
    const task = result.current.all[0];
    if (!task) throw Error("Missing task");
    act(() => result.current.setDrawer({ type: "report", task, report }));
    act(() => result.current.back());
    expect(result.current.panel.type).not.toBe("report");
    act(() => result.current.setDrawer({ type: "report", task, report }));
    act(() => result.current.closePanel());
    expect(result.current.panel.type).not.toBe("report");
  });

  it("keeps the prior workbench editable in place after a failed read or write", async () => {
    const { desk, api } = await setup();
    const detail = {
      ...group,
      responsibility: "编辑",
      projectLabel: "周刊",
      personaRevisionId: "profile",
      activeWork: [],
      instances: [],
      recentOutcomes: [],
      recentResults: [],
      workspace: { kind: "MANAGED" as const, status: "READY" as const, displayName: "周刊" },
    };
    vi.spyOn(api, "getWorkbench").mockRejectedValueOnce(timeout).mockResolvedValue(detail);
    const update = vi.spyOn(api, "updateWorkbench").mockRejectedValueOnce(timeout).mockResolvedValue(detail);
    const back = vi.fn();
    const view = mount({ ...desk, back, panel: { type: "context" } }, <ChatDrawer />);
    expect(screen.getByText(t("desk.loading"))).toBeVisible();
    await waitFor(() => expect(view.container.querySelector(".drawer-body .pill")).not.toBeNull());
    const retry = view.container.querySelector(".drawer-body .pill");
    if (!retry) throw Error("Missing retry");
    fireEvent.click(retry);
    const name = await screen.findByLabelText(t("desk.groupName"));
    fireEvent.change(name, { target: { value: " 新周刊 " } });
    click(t("desk.save"));
    await waitFor(() => expect(desk.onError).toHaveBeenCalledOnce());
    expect(back).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(t("desk.persona")), { target: { value: " 编辑团队 " } });
    click(t("desk.save"));
    await waitFor(() => expect(back).toHaveBeenCalledOnce());
    expect(update).toHaveBeenLastCalledWith("weekly", {
      name: "新周刊",
      projectLabel: "周刊",
      responsibility: "编辑",
      persona: "编辑团队",
    });
  });

  it("locates the highest priority actionable request and lists unresolved and finished tasks", async () => {
    const { desk, task } = await setup();
    const home = { ...desk, group: undefined, current: undefined, panel: { type: "activity" as const }, pendingCount: 1 };
    const waiting = { ...task, state: "wait" as const };
    const cases = [{ waitHome: [question] }, { unassigned: [accepted] }, { waitTasks: [waiting] }, {}];
    for (const part of cases) {
      const view = mount({ ...home, ...part }, <ChatHeader />);
      click(t("desk.waitForYou"));
      view.unmount();
    }
    expect(desk.jump).toHaveBeenNthCalledWith(1, "ask");
    expect(desk.jump).toHaveBeenNthCalledWith(2, "a");
    expect(desk.jump).toHaveBeenNthCalledWith(3, task.key, waiting);
    expect(desk.jump).toHaveBeenNthCalledWith(4, "changes");
    vi.stubEnv("JOI_VERSION", "0.2.0");
    const view = mount(
      {
        ...home,
        waitHome: [question],
        unassigned: [accepted],
        active: [
          { ...task, state: "unknown" },
          { ...task, key: "finished", state: "done" },
        ],
      },
      <>
        <Activity />
        <RailFoot />
      </>,
    );
    expect(view.container).toHaveTextContent(t("desk.unknown"));
    expect(view.container).toHaveTextContent(t("desk.recent"));
    for (const row of screen.getAllByText(t("desk.chooseTarget"))) fireEvent.click(row);
    expect(desk.jump).toHaveBeenCalledTimes(6);
    vi.unstubAllEnvs();
    const version = view.container.querySelector(".app-version");
    if (!version) throw Error("Missing version");
    fireEvent.click(version);
    expect(desk.go).toHaveBeenCalledWith("version");
  });
});

describe("J03 J21 workbench transitions and retries", () => {
  it("shows an empty workbench as a group and opens active members without duplicating their assignments", async () => {
    const { desk, job } = await setup();
    for (const ids of [[], group.partnerIds]) {
      const view = mount(
        { ...desk, current: undefined, scoped: null, group: { ...group, scopeSummary: "", partnerIds: ids } },
        <ChatTimeline />,
      );
      expect(screen.getByText(t(ids.length ? "desk.groupIntro" : "desk.unstaffed"))).toBeVisible();
      view.unmount();
    }
    const extra = { ...actor, partnerId: "extra", displayName: "翻译", description: "译稿" };
    const members = [actor, extra];
    const crew = { ...group, partnerIds: [actor.partnerId, extra.partnerId] };
    const info = mount({ ...desk, members, group: crew, panel: { type: "info" } }, <ChatDrawer />);
    fireEvent.click(screen.getByText("小墨"));
    expect(desk.setDrawer).toHaveBeenCalledWith({ type: "member", assignment: job });
    fireEvent.click(screen.getByText("翻译"));
    expect(desk.go).toHaveBeenCalledWith("agents");
    click(t("desk.invite"));
    expect(desk.setDrawer).toHaveBeenCalledWith({ type: "invite" });
    info.unmount();
    const empty = mount({ ...desk, current: undefined, panel: { type: "goal" } }, <ChatDrawer />);
    expect(screen.getByText(t("desk.taskEmpty"))).toBeVisible();
    empty.unmount();
    const view = mount({ ...desk, panel: { type: "goal" }, scoped: null }, <ChatDrawer />);
    expect(view.container).toHaveTextContent("采访提纲");
  });

  it("adds members by invite, supports retry and reports which tasks are affected by removal", async () => {
    const { desk, task, api } = await setup();
    const manage = vi.spyOn(api, "manageChat").mockRejectedValueOnce(Error()).mockResolvedValue(undefined);
    const back = vi.fn();
    mount({ ...desk, back, group: { ...group, partnerIds: [actor.partnerId] }, panel: { type: "invite" } }, <ChatDrawer />);
    fireEvent.click(screen.getByText("小播"));
    click(t("desk.save"));
    await waitFor(() => expect(desk.onError).toHaveBeenCalled());
    expect(manage).toHaveBeenCalledWith({ action: "invite", workbenchId: "weekly", partnerIds: group.partnerIds });
    expect(back).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("小墨"));
    expect(screen.getByRole("status")).toHaveTextContent(task.title);
    click(t("desk.save"));
    await waitFor(() => expect(back).toHaveBeenCalledOnce());
    expect(manage).toHaveBeenLastCalledWith({
      action: "members",
      workbenchId: "weekly",
      partnerIds: ["scenario_starter_rose"],
    });
  });

  it("requests the selected partner transcript by workbench, goal and run", async () => {
    const { desk, job, api } = await setup();
    const read = vi.spyOn(api, "agentConversation").mockRejectedValue(Error("not available"));
    const assignment = { ...job, agentId: "worker", runId: "run1", workId: "w2", status: "WAITING" };
    mount({ ...desk, panel: { type: "member", assignment } }, <ChatDrawer />);
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith("weekly", "worker", expect.objectContaining({ runId: "run1", goalId: "a" })),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("retains unsupported attachments after sending text and avoids stale targets on a completed task", async () => {
    const { desk, task, card, controller, api, sendDraft, interject, data } = await setup();
    const failed = { key: "failed", filename: "out.png", source: "out.png", uploading: false };
    const message = { text: "正文", files: [failed] };
    act(() => controller.current.setDrafts({ a: message }));
    const submit = vi.fn<Desk["submit"]>().mockResolvedValue(question);
    const context = { ...desk, draft: message, submit, current: undefined, group: undefined, scoped: null };
    const sendText = sendDraft(context);
    await act(async () => {
      await sendText({ ...message, onlyChat: true });
    });
    expect(submit).toHaveBeenCalledWith("a", { intent: "CHAT", text: "正文" });
    expect(controller.current.drafts.a).toEqual({ text: "", files: [failed] });
    const legacy = vi.spyOn(api, "sendJoiMessage").mockResolvedValue(accepted);
    const sendOld = sendDraft({ ...context, data: { ...data, legacy: true } });
    await act(async () => {
      await sendOld(message);
    });
    expect(legacy).toHaveBeenCalledWith("正文", { attachmentIds: [] });
    const retry = vi.spyOn(api, "retryJoiMessage").mockResolvedValue(accepted);
    const followUp = sendDraft({ ...desk, current: { ...task, state: "done", goal: { ...card, canInterject: false } } });
    await act(async () => {
      await followUp({ text: "下一轮", files: [] });
    });
    expect(retry).toHaveBeenCalledWith("a", { text: "下一轮", requestId: expect.any(String) as string });
    await sendDraft({ ...desk, scoped: null })({ text: "问题", files: [] }, actor.partnerId);
    expect(interject.mock.calls[0]?.[3]).toEqual({ partnerId: actor.partnerId });
    const create = sendDraft({ ...desk, submit });
    await act(async () => {
      await create({ text: "帮我新建一个叫春季计划的群，整理会议纪要", files: [] });
    });
    expect(submit).toHaveBeenLastCalledWith(
      "a",
      expect.objectContaining({ fromGoal: "a", fromGroup: "weekly", intent: "AUTO" }),
    );
    const note = {
      interjectionId: "i",
      goalId: "a",
      acceptedAt: now,
      status: "PENDING" as const,
      text: "核对",
      sourceRevision: 1,
    };
    expect(noteOwner(context, note)).toBeUndefined();
  });

  it("opens the preset catalog and builds a local group with only active matching partners", async () => {
    const { desk, controller } = await setup();
    const view = mount(desk, <ChatDialog modal={{ kind: "scenes" }} />);
    fireEvent.click(screen.getByText("PPT 制作"));
    expect(controller.current.drafts.home?.text).toContain("PPT");
    view.unmount();
    const submit = vi.fn<Desk["submit"]>().mockResolvedValue({ ...question, workbenchId: "created" });
    const creation = { text: "本地小组", partnerIds: [actor.partnerId] };
    const local = mount({ ...desk, readyForCreation: false, creation, submit }, <CreateGroup />);
    click(t("desk.groupCount", { n: 1 }));
    expect(screen.getByText(t("desk.localMembers"))).toBeVisible();
    click(t("desk.groupCount", { n: 1 }));
    expect(screen.queryByText(t("desk.localMembers"))).toBeNull();
    fireEvent.click(screen.getByText("编辑部"));
    expect(controller.current.creation).toMatchObject({ text: "编辑部", partnerIds: group.partnerIds });
    click(t("desk.create"));
    await waitFor(() => expect(desk.open).toHaveBeenCalledWith({ workbenchId: "created", archived: false }));
    local.unmount();
    mount({ ...desk, creation, submit, stillHere: () => false }, <CreateGroup />);
    click(t("desk.create"));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(desk.open).toHaveBeenCalledOnce();
  });

  it("renders current-day handoffs, failure advice and a version with remaining gaps", async () => {
    const { desk, task, card, work, job } = await setup();
    const prior = { ...job, status: "COMPLETED", result: "初稿就绪" };
    const next = { ...job, workId: "next", dependencies: [prior.workId], startedAt: now, title: "校对", name: "小播" };
    const assignments = [prior, next];
    const current = {
      ...task,
      createdAt: new Date().toISOString(),
      state: "failed" as const,
      reports: [{ ...report, status: "COMPLETED_WITH_GAPS" as const }],
      goal: {
        ...card,
        failure: { attempts: 1, executionStarted: true, reasonCode: "test", suggestedAction: "CHECK_MODEL_SOURCE" as const },
      },
    };
    const view = mount(
      { ...desk, current, scoped: { task: { ...work, assignments }, history: null, incomplete: false, supplements: [] } },
      <ChatTimeline />,
    );
    expect(view.container.querySelector(".stamp")).toHaveTextContent(t("desk.today"));
    expect(view.container).toHaveTextContent(t("desk.handoff"));
    expect(view.container).toHaveTextContent("校对");
  });
});

it("AC-PERF-01 isolates typing, skips redundant detail and bounds the initial supplement history", async () => {
  const { api, listGoalInterjections } = fixture();
  const detail = vi.spyOn(api, "joiGoalDetail");
  listGoalInterjections.mockResolvedValueOnce({ items: Array.from({length: 100}, (_, index) => ({
    goalId: "a", interjectionId: String(index), sourceRevision: 201-index, status: "PENDING" as const, acceptedAt: now, text: "note",
  })), nextCursor: "older" });
  const controller = renderHook(() => useDesktopController(api));
  await waitFor(() => expect(controller.result.current.all).toHaveLength(2));
  act(() => controller.result.current.open(group, "goal:a"));
  await waitFor(() => expect(controller.result.current.scoped?.task.goalId).toBe("a"));
  const desk = controller.result.current;
  act(() => desk.update({text:"draft"}));
  expect(controller.result.current === desk).toBe(true);
  expect(controller.result.current.draft.text).toBe("draft");
  expect(detail).not.toHaveBeenCalled();
  expect(listGoalInterjections).toHaveBeenCalledTimes(1);
});

it("J21 defers offscreen file reads and collapsed report evidence", async () => {
  const { desk, api } = await setup();
  let reveal: (() => void) | undefined;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: {isIntersecting:boolean}[]) => void) {
      reveal = () => callback([{isIntersecting:true}]);
    }
    observe = vi.fn();
    disconnect = vi.fn();
  });
  try {
    const load = vi.spyOn(api,"joiGoalArtifacts").mockResolvedValue({items:[]});
    const version = { ...report, hasFiles: true, contributions: [
      { partnerId: "p", workResultId: "w", name: "Editor", title: "Draft", summary: "Evidence" },
    ] };
    const view = mount(desk, <>
      <ReportBasis report={version} />
      <ReportFiles report={version} workbenchId="weekly" defer />
    </>);
    expect(load).not.toHaveBeenCalled();
    expect(view.container.querySelector("details p")).toBeNull();
    fireEvent.click(screen.getByText(t("desk.reportBasis")));
    await waitFor(() => expect(view.container.querySelector("details p")).toHaveTextContent("Evidence"));
    act(() => { reveal?.(); });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  } finally { vi.unstubAllGlobals(); }
});

it("AC-PERF-01 resolves each folded exchange once across many work cards", async () => {
  const { desk } = await setup();
  const view = desk.scoped;
  const first = view?.task.assignments[0];
  if (!view || !first) throw Error("Missing work");
  const target = vi.fn(() => ({ partnerId: actor.partnerId, workId: "job-15" }));
  view.task.assignments = Array.from({ length: 16 }, (_, i) => ({ ...first, workId: "job-" + String(i) }));
  view.supplements = [{
    goalId: "a", interjectionId: "fold", sourceRevision: 1, status: "PENDING", acceptedAt: now, text: "specific note",
    get target() { return target(); },
  }];
  const ui = mount({ ...desk, folded: new Set(["fold"]) }, <ChatTimeline />);
  expect(ui.container.querySelector('[data-job="job-15"]')).toHaveTextContent("specific note");
  expect(target).toHaveBeenCalledTimes(1);
});

it("AC-PERF-01 restores a visited task immediately while refreshing in the background", async () => {
  const { api, chatTask } = fixture();
  const { result } = renderHook(() => useDesktopController(api));
  await waitFor(() => expect(result.current.all).toHaveLength(2));
  act(() => result.current.open(group, "goal:a"));
  await waitFor(() => expect(result.current.scoped?.task.goalId).toBe("a"));
  const first = result.current.scoped;
  act(() => result.current.open(group, "goal:b"));
  await waitFor(() => expect(result.current.scoped?.task.goalId).toBe("b"));
  const fresh = { ...await api.chatTask("a"), original: "updated" };
  const pending = Promise.withResolvers<ChatTaskDetail>();
  chatTask.mockReturnValueOnce(pending.promise);
  act(() => result.current.open(group, "goal:a"));
  expect(result.current.scoped === first).toBe(true);
  expect(chatTask).toHaveBeenLastCalledWith("a", 100);
  await act(async () => { pending.resolve(fresh); await pending.promise; });
  expect(result.current.scoped?.task.original).toBe("updated");
});
