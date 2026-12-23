// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConsoleApp } from "../../src/renderer/Console";
import { DigitalLifeApi } from "../../src/renderer/api";
import { starterRoles } from "../../src/shared/starter-scenes";
import type { ChatGroup, ChatTaskDetail, DesktopChatDto } from "../../src/shared/desktop-chat";
import type { JoiGoalCardDto, PartnerDto } from "../../src/shared/joi";

const now = "2026-12-04T12:00:00.000Z";
const group: ChatGroup = {
  name: "灵感周刊",
  archived: false,
  scopeSummary: "编辑部",
  updatedAt: now,
  workbenchId: "weekly",
  partnerIds: ["scenario_starter_lime", "scenario_starter_rose"],
};
const actor: PartnerDto = {
  capabilities: [],
  createdBy: "joi",
  displayName: "小墨",
  engine: "pi-core",
  kind: "local-pi",
  inFlightCount: 1,
  knowledgeDocCount: 0,
  lifecyclePolicy: "DRAIN",
  partnerId: "scenario_starter_lime",
  partnerRevisionId: "rev",
  registryRevision: 1,
  skills: [],
  status: "ACTIVE",
  tools: [],
};
function goal(goalId: string, title: string): JoiGoalCardDto & { status: "RUNNING" } {
  return {
    goalId,
    workbench: group,
    title,
    canDelete: false,
    canInterject: true,
    status: "RUNNING",
    work: { active: 1, total: 1, completed: 0, failed: 0 },
    agentCount: 1,
    updatedAt: now,
  };
}
function fixture() {
  const api = new DigitalLifeApi("http://localhost", true);
  const goals: JoiGoalCardDto[] = [goal("a", "采访提纲"), goal("b", "订阅页文案")];
  const data: DesktopChatDto = {
    groups: [group],
    messages: [],
    reports: [],
    goals: goals.map(({ goalId, title }) => ({
      goalId,
      title,
      workbenchId: "weekly",
      createdAt: now,
      partnerIds: [actor.partnerId],
      archived: false,
    })),
  };
  const runtime = { configured: true, status: "READY" as const };
  vi.spyOn(api, "listInteractions").mockResolvedValue({ items: [] });
  const runtimeRequest = vi.spyOn(api, "joiRuntime").mockResolvedValue(runtime);
  vi.spyOn(api, "listConversations").mockResolvedValue({ items: [] });
  vi.spyOn(api, "joiSnapshot").mockResolvedValue({
    workbenchChanges: [],
    workbenches: [group],
    modelSources: [],
    runtime,
    partners: [actor, { ...actor, partnerId: "scenario_starter_rose", displayName: "小播" }],
    work: [],
  });
  const feed = vi.spyOn(api, "joiHomeFeed").mockResolvedValue({ goals, thinking: [], unassignedActions: [] });
  vi.spyOn(api, "desktopChat").mockResolvedValue(data);
  const listGoalInterjections = vi.spyOn(api, "listGoalInterjections").mockResolvedValue({ items: [] });
  const chatTask = vi.spyOn(api, "chatTask").mockImplementation((goalId) =>
    Promise.resolve<ChatTaskDetail>({
      goalId,
      original: "Original " + goalId,
      files: [],
      answers: [],
      assignments: [
        {
          workId: "w" + goalId,
          partnerId: actor.partnerId,
          name: actor.displayName,
          status: "RUNNING",
          dependencies: [],
          title: "写初稿",
          latest: ["初稿第一段", "初稿第二段"],
          createdAt: now,
          updatedAt: now,
        },
      ],
    }),
  );
  vi.spyOn(api, "joiGoalDetail").mockImplementation((goalId) => Promise.resolve({ goalId, fullTitle: "Original " + goalId }));
  const listWorkbenchAgents = vi.spyOn(api, "listWorkbenchAgents").mockResolvedValue({ items: [] });
  const send = vi
    .spyOn(api, "sendChat")
    .mockImplementation((command) =>
      Promise.resolve({ requestId: command.requestId, input: command.text, kind: "reply", createdAt: now }),
    );
  const interject = vi
    .spyOn(api, "sendGoalInterjection")
    .mockResolvedValue({ goalId: "a", interjectionId: "i", acceptedAt: now, sourceRevision: 2, status: "PENDING" });
  return { api, listWorkbenchAgents, listGoalInterjections, data, goals, send, interject, chatTask, feed, runtimeRequest };
}
function message() {
  return screen.getByRole("textbox", { name: "输入消息" });
}
const press = (label: string) => fireEvent.click(screen.getByRole("button", { name: label }));
function type(text: string) {
  fireEvent.change(message(), { target: { value: text } });
}

describe("desktop shell prototype", () => {
  it("J07 J26 opens the six icon settings tabs with the adjustable settings divider", async () => {
    const { api } = fixture();
    vi.spyOn(api, "listModelSources").mockResolvedValue({ items: [] });
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "灵感周刊" });
    press("全部功能");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "设置" }));
    expect(screen.getByRole("heading", { name: "设置" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "模型连接" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "版本与外观" })).toBeVisible();
    expect(document.querySelectorAll(".settings-tabs button svg")).toHaveLength(6);
    expect(screen.getByRole("separator", { name: "调整设置导航宽度" })).toBeVisible();
    await screen.findByRole("button", { name: "添加连接" });
    press("添加连接");
    expect(screen.getByRole("heading", { name: "连接一个模型" })).toBeVisible();
    expect(screen.queryByText("第一次见面")).toBeNull();
    press("返回聊天");
    press("全部功能");
    press("查看伙伴");
    press("创建伙伴");
    expect(screen.getByRole("heading", { name: "创建伙伴" })).toBeVisible();
  });
  it("J25 J28 jumps from the home activity row to the original Joi question even if another task is running", async () => {
    const { api, goals } = fixture();
    goals[0] = {
      ...goal("a", "采访提纲"),
      status: "NEEDS_ATTENTION",
      questions: [
        {
          scope: { kind: "GOAL", id: "a" },
          kind: "QUESTION",
          ownerId: "a",
          questionId: "q7",
          version: 1,
          sourceName: "Joi",
          question: "采访谁？",
          status: "ACTIVE",
          options: [],
          allowCustom: true,
          multiSelect: false,
          defaultAnswer: "保留草稿",
          defaultOptionIds: [],
          delivery: "PENDING",
          createdAt: now,
        },
      ],
    };
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "灵感周刊" });
    press("全部动态");
    const list = document.querySelector<HTMLElement>("#activity-items");
    if (!list) throw Error("Missing activity list");
    const target = within(list).getByRole("button", { name: /Joi.*采访谁|采访谁.*Joi/u });
    fireEvent.click(target);
    await waitFor(() => expect(document.querySelector(".joi-question")).toHaveFocus());
    expect(screen.getByRole("tab", { name: /采访提纲/u })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(/在「采访提纲」中继续/u)).toBeVisible();
  });
  it("J19 J28 labels answers and never attributes an automatic answer to the user", async () => {
    const { api, chatTask, data } = fixture();
    data.messages.push(
      { kind: "ask", input: "将内容发出去", reply: "发给谁？", requestId: "q", createdAt: now, answered: true },
      {
        kind: "dispatched",
        input: "同事",
        requestId: "answer-q",
        questionId: "q",
        createdAt: now,
        workbenchId: "weekly",
        goalId: "a",
      },
    );
    chatTask.mockResolvedValue({
      goalId: "a",
      original: "最初要求",
      assignments: [],
      files: [],
      answers: [
        { id: "old", at: now, prompt: "怎么准备？", text: "保留在草稿箱", automatic: true },
        { id: "explicit", at: now, prompt: "哪个版本？", text: "今天的版本", automatic: false },
      ],
    });
    render(<ConsoleApp api={api} />);
    const answer = await screen.findByText("同事");
    expect(answer.closest(".mine")).toHaveTextContent("发给谁？");
    fireEvent.click(screen.getByRole("button", { name: "灵感周刊" }));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    expect((await screen.findByText("保留在草稿箱")).closest(".mine")).toBeNull();
    expect(screen.getByText("已采用默认选项")).toBeVisible();
    expect(screen.getByText("今天的版本").closest(".mine")).toHaveTextContent("哪个版本？");
  });
  it("J14 presents programmatic creation when a configured provider has no ready source", async () => {
    const { api, runtimeRequest } = fixture();
    runtimeRequest.mockResolvedValue({
      configured: true,
      status: "NEEDS_ATTENTION",
      modelHealth: { ready: 0, recovering: 0, unavailable: 1 },
    });
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "灵感周刊" });
    press("新建群聊");
    await waitFor(() => expect(document.querySelector(".compose-group")).toHaveAttribute("data-mode", "local"));
  });

  it("J02 J08 distinguishes preparing a new task from actual work and a resource wait", async () => {
    const { api, data, goals } = fixture();
    goals[0] = { ...goal("a", "采访提纲"), status: "ARRANGING", work: { active: 0, total: 0, completed: 0, failed: 0 } };
    goals[1] = {
      ...goal("b", "订阅页文案"),
      status: "RUNNING",
      work: { active: 1, executing: 0, resourceWaiting: 1, total: 1, completed: 0, failed: 0 },
    };
    data.messages.push({
      kind: "dispatched",
      requestId: "queue",
      input: "分别准备这两项",
      createdAt: now,
      workbenchId: "weekly",
      goalId: "a",
      goalIds: ["a", "b"],
    });
    render(<ConsoleApp api={api} />);
    await screen.findByText("分别准备这两项");
    const receipt = document.querySelector<HTMLElement>(".receipt");
    if (!receipt) throw new Error("No receipt");
    expect(receipt).toHaveTextContent("准备中");
    expect(receipt).toHaveTextContent("排队中");
    expect(receipt).not.toHaveTextContent("进行中");
    expect(screen.getByRole("button", { name: "灵感周刊" })).not.toHaveTextContent("进行中");
    expect(await screen.findByText("我已把 2 项工作分别交给「灵感周刊」。")).toBeVisible();
  });
  it("J08 identifies a verified workspace blocker and keeps unstarted dependencies in preparation", async () => {
    const { api, goals } = fixture();
    const work = { active: 1, executing: 0, resourceWaiting: 1, total: 1, completed: 0, failed: 0 };
    goals[0] = { ...goal("a", "采访提纲"), status: "ARRANGED", work };
    goals[1] = { ...goal("b", "订阅页文案"), status: "ARRANGED", work: { ...work, waitingReasons: ["WORKSPACE_WRITE"] } };
    vi.spyOn(api, "joiGoalDetail").mockResolvedValue({
      goalId: "b",
      fullTitle: "订阅页文案",
      harness: {
        currentLayer: 0,
        decisionCount: 0,
        mapStatus: "ACTIVE",
        revision: 1,
        pathCount: 1,
        fogCount: 0,
        paths: [],
        decisions: [],
        fog: [],
        progress: {
          state: "WAITING_PARTNERS",
          startedAt: now,
          updatedAt: now,
          turnCount: 1,
          reviewCount: 0,
          work,
          recentTurns: [],
          workspaceWaits: [
            {
              workId: "wb",
              waitingSince: now,
              reason: "WORKSPACE_WRITE",
              queuePosition: 1,
              blockerCount: 1,
              blockers: [{ workId: "w-held", title: "排版导出", kind: "LEASE" }],
            },
          ],
        },
      },
    });
    render(<ConsoleApp api={api} />);
    const rail = await screen.findByRole("button", { name: "灵感周刊" });
    expect(rail).toHaveTextContent("1 项准备中");
    expect(rail).toHaveTextContent("1 项排队中");
    fireEvent.click(rail);
    fireEvent.click(await screen.findByRole("tab", { name: /订阅页文案/u }));
    if (!document.querySelector(".goal-body")) press("当前目标");
    expect(await screen.findByText(/排版导出/u)).toBeVisible();
    expect(screen.getByText("工作区可用后会自动继续。")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: /采访提纲/u }));
    await waitFor(() => expect(screen.queryByText(/排版导出/u)).toBeNull());
  });

  it("J02 J04 gives each independent task its own row in the same home receipt", async () => {
    const { api, data } = fixture();
    data.messages.push({
      kind: "dispatched",
      requestId: "two",
      input: "两项分别交付",
      createdAt: now,
      workbenchId: "weekly",
      goalId: "a",
      goalIds: ["a", "b"],
    });
    render(<ConsoleApp api={api} />);
    await screen.findByText("两项分别交付");
    const receipt = document.querySelector(".receipt");
    if (!receipt) throw new Error("No receipt");
    expect(receipt.querySelectorAll(".receipt-row")).toHaveLength(2);
    fireEvent.click(within(receipt as HTMLElement).getByRole("button", { name: /订阅页文案/u }));
    expect(await screen.findByRole("tab", { name: /订阅页文案/u })).toHaveAttribute("aria-selected", "true");
    expect((await screen.findByText("Original b")).closest(".group-turn")).toHaveTextContent("代你发起");
  });

  it("J24 keeps the raw prompt in the message and stable duplicate placeholders in the tabs", async () => {
    const { api, data } = fixture();
    data.goals.forEach((item) => {
      delete item.title;
      item.titlePending = true;
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    await screen.findByRole("tab", { name: /新任务 · 2/u });
    expect(screen.queryByRole("tab", { name: /采访提纲/u })).toBeNull();
    await screen.findByText(/Original [ab]/u, { selector: ".mine .bubble" });
  });

  it("J13 J15 opens the dedicated form for a bare create request without making model setup a prerequisite", async () => {
    const { api, send, runtimeRequest } = fixture();
    runtimeRequest.mockResolvedValue({ configured: false, status: "NOT_CONFIGURED" });
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "灵感周刊" });
    type("建个群");
    press("发送消息");
    expect(await screen.findByRole("button", { name: "创建群聊" })).toBeVisible();
    expect(screen.getByRole("button", { name: /小墨/u })).toBeVisible();
    expect(send).not.toHaveBeenCalled();
  });
  it("J01, J03, J07, J25 keeps Joi fixed, filters groups, and always exposes the activity heading", async () => {
    const { api } = fixture();
    render(<ConsoleApp api={api} />);
    const home = await screen.findByRole("button", { name: "和 Joi 聊聊" });
    expect(home.querySelector("svg.joi-art")).toHaveAttribute("width", "60");
    fireEvent.click(home);
    expect(message()).toHaveFocus();
    const rail = screen.getByRole("complementary", { name: "聊天" });
    expect(within(rail).getAllByText("灵感周刊")).toHaveLength(1);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索群聊" }), { target: { value: "invisible" } });
    expect(within(rail).queryByText("灵感周刊")).toBeNull();
    expect(home).toBeVisible();
    press("全部动态");
    expect(await screen.findByText("进行中 · 2")).toBeVisible();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByText("全部动态")).toBeVisible();
    press("全部功能");
    expect(await screen.findByText("查看伙伴")).toBeVisible();
    expect(screen.getByText("定时任务")).toBeVisible();
    expect(screen.queryByText("过往对话")).toBeNull();
  });
  it.each(["header", "rail"])("J07 J27 starts a fresh scheduled task in the chosen group from the %s", async entry => {
    const { api, data } = fixture();
    const other = { ...group, name: "会议跟进", workbenchId: "meetings" };
    data.groups.push(other);
    const target = entry === "header" ? group : other;
    vi.spyOn(api, "listAutomations").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listWorkbenches").mockResolvedValue({ items: entry === "header" ? [other, group] : [group, other] });
    vi.spyOn(api, "listPartners").mockResolvedValue({ items: [] });
    vi.spyOn(api, "previewAutomation").mockImplementation(body => Promise.resolve({
      calculatedAt: now, frequency: body.frequency, hostDate: "2026-12-04", timezone: "Asia/Shanghai", status: "READY", occurrences: [],
    }));
    const save = vi.spyOn(api, "createAutomation").mockResolvedValue({
      routineId: "daily", name: "每日待办", workbenchId: target.workbenchId, target: { kind: "NEW_GOAL" },
      enabled: true, lifecycle: "ACTIVE", promptConfigured: true, createdAt: now, runs: [],
      frequency: { kind: "cycle", unit: "day", localTime: "09:00" },
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    type("未发出的采访想法");
    const menu = entry === "header" ? document.querySelector<HTMLElement>(".room-title") : screen.getByRole("complementary", { name: "聊天" });
    if (!menu) throw new Error("Missing group actions");
    fireEvent.click(within(menu).getByRole("button", { name: target.name + "的更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "定时任务" }));
    expect(await screen.findByLabelText("任务类型")).toHaveValue("NEW_GOAL");
    expect(screen.getByLabelText("群聊")).toHaveValue(target.workbenchId);
    expect(screen.queryByLabelText("关联任务")).toBeNull();
    expect(screen.getByText("每次运行都在所选群里新建任务，不续聊已有任务。")).toBeVisible();
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "每日待办" } });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "检查待办事项" } });
    press("保存");
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      name: "每日待办", prompt: "检查待办事项", workbenchId: target.workbenchId,
    });
    expect(save.mock.calls[0]?.[0].target).toEqual({ kind: "NEW_GOAL" });
    await waitFor(() => expect(screen.queryByLabelText("任务类型")).toBeNull());
    press("返回聊天");
    expect(await screen.findByRole("tab", { name: /采访提纲/u })).toHaveAttribute("aria-selected", "true");
    expect(message()).toHaveValue("未发出的采访想法");
    press("全部功能");
    fireEvent.click(screen.getByText("定时任务"));
    await screen.findByText("新建定时任务");
    expect(screen.queryByLabelText("任务类型")).toBeNull();
  });

  it("J07 J27 schedules the chosen tab and has no group record browser", async () => {
    const { api, listWorkbenchAgents } = fixture();
    vi.spyOn(api, "listAutomations").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listWorkbenches").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listPartners").mockResolvedValue({ items: [] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    await screen.findByText("Original a");
    expect(screen.queryByText("执行记录")).toBeNull();
    expect(screen.queryByText("定时任务")).toBeNull();
    press("群资料");
    expect(screen.queryByText("成员执行记录")).toBeNull();
    expect(listWorkbenchAgents).not.toHaveBeenCalled();
    press("订阅页文案的更多操作");
    fireEvent.click(screen.getByRole("menuitem", { name: "定时任务" }));
    await waitFor(() => expect(document.querySelector("select[name=targetGoalId]")).toHaveValue("b"));
    expect(document.querySelector("select[name=targetKind]")).toHaveValue("GOAL_CONTINUATION");
  });
  it("J07 opens model connections directly between partners and automations", async () => {
    const { api } = fixture();
    vi.spyOn(api, "listModelSources").mockResolvedValue({ items: [] });
    render(<ConsoleApp api={api} />);
    await screen.findByText("灵感周刊");
    press("全部功能");
    const modal = within(screen.getByRole("dialog"));
    const actions = modal.getAllByRole("button").map(button => button.textContent).filter(Boolean);
    expect(actions.slice(0, 3)).toEqual(["查看伙伴", "模型连接", "定时任务"]);
    fireEvent.click(modal.getByRole("button", { name: "模型连接" }));
    expect(await screen.findByRole("heading", { name: "模型连接" })).toBeVisible();
    expect(await screen.findByRole("button", { name: "添加连接" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "版本与外观" })).toBeNull();
  });
  it("J04–05, J17, J20, J22–23 keep drafts, member updates, and sends scoped to one task", async () => {
    const { api, send, interject } = fixture();
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    const a = await screen.findByRole("tab", { name: /采访提纲/u });
    fireEvent.click(a);
    expect(await screen.findByText("初稿第二段")).toBeVisible();
    const tools = screen.getByRole("navigation", { name: "群工具" });
    expect(within(tools).getAllByRole("button")).toHaveLength(4);
    type("note a");
    fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
    expect(message()).toHaveValue("");
    type("note b");
    fireEvent.click(a);
    expect(message()).toHaveValue("note a");
    fireEvent.click(await screen.findByRole("button", { name: "@小墨" }));
    press("发送消息");
    await waitFor(() =>
      expect(interject).toHaveBeenCalledWith(
        "a",
        expect.stringContaining("note a"),
        expect.any(String),
        expect.objectContaining({ workId: "wa", partnerId: actor.partnerId }),
      ),
    );
    fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
    expect(message()).toHaveValue("note b");
    press("新任务");
    press("发送消息");
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ intent: "TASK", text: "note b", workbenchId: "weekly" })),
    );
    expect(interject).toHaveBeenCalledTimes(1);
  });
  it("J03 J13 distinguishes the suggested directory from the actual workspace and omits duplicate local scope", async () => {
    const { api, data } = fixture();
    data.groups.push({
      name: "新建样刊",
      scopeSummary: "新建样刊",
      workbenchId: "sample",
      partnerIds: [actor.partnerId],
      archived: false,
      updatedAt: now,
      directoryHint: "sample-work",
      workspace: { kind: "MANAGED", status: "READY", displayName: "App workspace" },
    });
    render(<ConsoleApp api={api} />);
    const room = await screen.findByRole("button", { name: "新建样刊" });
    expect(room).toHaveTextContent("1 位伙伴");
    fireEvent.click(room);
    const greeting = document.querySelector<HTMLElement>(".first-home");
    if (!greeting) throw new Error("Missing group greeting");
    expect(within(greeting).getAllByText("新建样刊")).toHaveLength(1);
    expect(within(greeting).getByText("说说想做什么，也可以点名字指定成员。")).toBeVisible();
    expect(within(greeting).getByText("待确认目录 · sample-work")).toBeVisible();
    press("群资料");
    expect(document.querySelector(".identity small")).toHaveTextContent(/^1 位伙伴$/u);
  });

  it("J03 J07 lists affected work and lets the last assigned member leave without stopping a task", async () => {
    const { api, data } = fixture();
    data.groups = [{ ...group, partnerIds: [actor.partnerId, "scenario_starter_rose"] }];
    const manage = vi.spyOn(api, "manageChat").mockResolvedValue(undefined);
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    press("群资料");
    press("邀请伙伴");
    const list = document.querySelector<HTMLElement>(".partner-choices");
    if (!list) throw new Error("Missing membership editor");
    fireEvent.click(within(list).getByRole("button", { name: /小墨/u }));
    fireEvent.click(within(list).getByRole("button", { name: /小播/u }));
    const impact = screen.getByRole("status");
    expect(impact).toHaveTextContent("小播");
    expect(impact).toHaveTextContent("小墨");
    expect(impact).toHaveTextContent("采访提纲");
    expect(impact).toHaveTextContent("订阅页文案");
    expect(impact).toHaveTextContent("已分配的工作会继续");
    expect(manage).not.toHaveBeenCalled();
    press("保存");
    expect(manage).toHaveBeenCalledWith({ action: "members", workbenchId: "weekly", partnerIds: [] });
  });

  it("J04 J08 keeps overlapping uploads in selection order, including a retry and an ignored late removal", async () => {
    const { api, interject } = fixture();
    const uploaded = (id: string) => ({
      filename: id + ".txt",
      mimeType: "text/plain",
      size: 3,
      createdAt: now,
      attachmentId: id,
    });
    const one = Promise.withResolvers<ReturnType<typeof uploaded>>();
    const three = Promise.withResolvers<ReturnType<typeof uploaded>>();
    const upload = vi
      .spyOn(api, "uploadJoiAttachment")
      .mockReturnValueOnce(one.promise)
      .mockResolvedValueOnce(uploaded("two"))
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockReturnValueOnce(three.promise)
      .mockResolvedValueOnce(uploaded("retry"));
    const { container } = render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    type("有附件");
    const picker = container.querySelector<HTMLInputElement>(".desk-composer input[type=file]");
    if (!picker) throw new Error("No file picker");
    const add = (...ids: string[]) =>
      fireEvent.change(picker, { target: { files: ids.map((id) => new File(["txt"], id + ".txt")) } });
    add("one");
    add("two", "retry");
    add("three");
    expect(await screen.findByText("two.txt")).toBeVisible();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    fireEvent.click(await screen.findByRole("button", { name: "移除 three.txt" }));
    three.resolve(uploaded("three"));
    fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
    expect(screen.queryByText(/retry\.txt/u)).toBeNull();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
    one.resolve(uploaded("one"));
    fireEvent.click(screen.getByRole("tab", { name: /采访提纲/u }));
    fireEvent.click(await screen.findByRole("button", { name: "重新上传 retry.txt" }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled());
    expect(screen.queryByText(/three\.txt/u)).toBeNull();
    press("发送消息");
    await waitFor(() =>
      expect(interject).toHaveBeenCalledWith("a", "有附件", expect.any(String), undefined, {
        attachmentIds: ["one", "two", "retry"],
      }),
    );
  });
  it("J20 never silently drops a member from a draft if the directory changes", async () => {
    const { api, interject } = fixture();
    const snapshot = await api.joiSnapshot();
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    fireEvent.click(await screen.findByRole("button", { name: "@小墨" }));
    type("仅补充给这位成员");
    vi.spyOn(api, "joiSnapshot").mockResolvedValue({ ...snapshot, partners: [] });
    fireEvent(document, new Event("visibilitychange"));
    const remove = await screen.findByRole("button", { name: "移除已失效的提及" });
    press("发送消息");
    expect(interject).not.toHaveBeenCalled();
    expect(message()).toHaveValue("仅补充给这位成员");
    fireEvent.click(remove);
    press("发送消息");
    await waitFor(() => expect(interject).toHaveBeenCalledWith("a", "仅补充给这位成员", expect.any(String), undefined));
  });

  it("J04 J05 J08 keeps uploads scoped to their original task and never resumes a paused goal on send", async () => {
    const { api, goals, interject } = fixture();
    const retry = vi.spyOn(api, "retryJoiMessage").mockRejectedValue(new Error("test"));
    goals[0] = {
      ...goal("a", "采访提纲"),
      canInterject: false,
      lifecycle: {
        version: 1,
        policyClass: "PAUSED",
        executionState: "NONE",
        detailedState: "USER_PAUSED",
        observedAt: now,
        enteredAt: now,
        noProgressCount: 0,
        noProgressLimit: 0,
      },
    };
    vi.spyOn(api, "uploadJoiAttachment").mockResolvedValue({
      filename: "draft.txt",
      mimeType: "text/plain",
      size: 1,
      createdAt: now,
      attachmentId: "draft",
    });
    const { container } = render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    type("Please review");
    const target = container.querySelector<HTMLInputElement>(".desk-composer input[type=file]");
    if (!target) throw new Error("missing upload");
    fireEvent.change(target, { target: { files: [new File(["a"], "draft.txt")] } });
    await screen.findByText("draft.txt");
    fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
    expect(screen.queryByText("draft.txt")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /采访提纲/u }));
    expect(screen.getByText("draft.txt")).toBeVisible();
    press("发送消息");
    await waitFor(() =>
      expect(interject).toHaveBeenCalledWith("a", "Please review", expect.any(String), undefined, {
        whenPaused: true,
        attachmentIds: ["draft"],
      }),
    );
    expect(retry).not.toHaveBeenCalled();
    press("恢复任务");
    expect(retry).toHaveBeenCalledWith("a");
  });
  it("J05 J14 J28 creates a suggested destination without dispatching and confirms the original version explicitly", async () => {
    const { api, data, send } = fixture();
    data.messages.push({
      kind: "choose",
      input: "周刊整理",
      reply: "选一个群吧",
      version: 3,
      requestId: "source",
      createdAt: now,
    });
    send.mockImplementationOnce((command) => {
      data.groups.push({ ...group, workbenchId: "created", name: "编辑室" });
      return Promise.resolve({
        requestId: command.requestId,
        input: command.text,
        kind: "created",
        workbenchId: "created",
        createdAt: now,
      });
    });
    render(<ConsoleApp api={api} />);
    const prompt = (await screen.findByText("选一个群吧")).closest("article");
    if (!prompt) throw new Error("Missing request");
    type("Private draft");
    fireEvent.click(within(prompt).getByRole("button", { name: "新建群聊" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述群聊" }), { target: { value: "专栏文章" } });
    press("创建群聊");
    await screen.findByRole("button", { name: "分发到该群" });
    expect(message()).toHaveValue("Private draft");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ intent: "CREATE", text: "专栏文章" });
    press("其他选择");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }));
    press("分发到该群");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[0]).toMatchObject({ intent: "ANSWER", questionId: "source", version: 3, workbenchId: "created" });
    expect(message()).toHaveValue("Private draft");
  });
  it("J28 keeps the typed answer through creating a replacement destination, then asks for explicit dispatch", async () => {
    const { api, data, send } = fixture();
    data.messages.push({
      kind: "ask",
      workbenchId: "removed",
      input: "准备发布清单",
      reply: "发给谁？",
      version: 4,
      requestId: "old",
      createdAt: now,
    });
    send.mockImplementationOnce((command) => {
      data.groups.push({ ...group, workbenchId: "created", name: "内测小组" });
      return Promise.resolve({
        requestId: command.requestId,
        input: command.text,
        kind: "created",
        workbenchId: "created",
        createdAt: now,
      });
    });
    render(<ConsoleApp api={api} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "你的回答" }), { target: { value: "内测读者" } });
    press("回答并继续");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /新建群聊/u }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述群聊" }), { target: { value: "安排内测发布" } });
    press("创建群聊");
    expect(await screen.findByRole("textbox", { name: "你的回答" })).toHaveValue("内测读者");
    expect(send).toHaveBeenCalledTimes(1);
    press("分发到该群");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[0]).toMatchObject({
      intent: "ANSWER",
      questionId: "old",
      text: "内测读者",
      workbenchId: "created",
      version: 4,
    });
  });
  it("J25 J28 sends a group-originated question back to the exact task even if another tab was last open", async () => {
    const { api, data } = fixture();
    data.messages.push({
      kind: "ask",
      fromGroup: "weekly",
      fromGoal: "b",
      input: "安排新分组",
      reply: "要邀请哪些人？",
      version: 1,
      requestId: "origin",
      createdAt: now,
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.click(screen.getByRole("tab", { name: /采访提纲/u }));
    fireEvent.click(screen.getByRole("button", { name: "和 Joi 聊聊" }));
    if (!document.querySelector(".activity-heading")) press("全部动态");
    const row = await screen.findByRole("button", { name: /要邀请哪些人/u });
    fireEvent.click(row);
    expect(await screen.findByRole("tab", { name: /订阅页文案/u })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("textbox", { name: "你的回答" })).toBeVisible();
  });
  it("J10 J13 expands all remaining presets and uses the chosen office team", async () => {
    const { api, send, runtimeRequest } = fixture();
    const partners = Object.entries(starterRoles).map(([key, [displayName]]) => ({
      ...actor, displayName, partnerId: "scenario_starter_" + key,
    }));
    const snapshot = await api.joiSnapshot();
    vi.spyOn(api, "joiSnapshot").mockResolvedValue({ ...snapshot, partners });
    runtimeRequest.mockResolvedValue({ configured: true, status: "READY" });
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "和 Joi 聊聊" });
    press("新建群聊");
    press("更多预设群");
    const list = screen.getByRole("group", { name: "更多预设群" });
    expect(within(list).getAllByRole("button")).toHaveLength(9);
    expect(within(list).getByText("PPT 制作")).toBeVisible();
    fireEvent.click(within(list).getByText("Excel 分析"));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "描述群聊" }).value).toContain("Excel");
    expect(screen.queryByRole("group", { name: "更多预设群" })).toBeNull();
    press("创建群聊");
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
      partnerIds: ["scenario_starter_sheet", "scenario_starter_blue"],
    })));
  });

  it("J13 uses only the selected folder reference and keeps it on picker cancellation", async () => {
    const { api, send } = fixture();
    const picker = vi.spyOn(api, "chooseGroupDirectory")
      .mockResolvedValueOnce({ selectionId: "folder-a", displayName: "Drafts" })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ selectionId: "folder-b", displayName: "Archive" });
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "和 Joi 聊聊" });
    press("新建群聊");
    fireEvent.change(screen.getByRole("textbox", { name: "描述群聊" }), { target: { value: "Write drafts" } });
    press("工作目录");
    fireEvent.click(await screen.findByRole("button", { name: "Drafts" }));
    await waitFor(() => expect(picker).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Drafts" })).toBeEnabled());
    press("Drafts");
    await screen.findByRole("button", { name: "Archive" });
    press("创建群聊");
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ directorySelectionId: "folder-b" })));
    expect(send.mock.calls[0]?.[0]).not.toHaveProperty("directory");
  });

  it("J13 clears a chosen folder without interpreting paths in the draft as authorization", async () => {
    const { api, send } = fixture();
    const picker = vi.spyOn(api, "chooseGroupDirectory")
      .mockResolvedValueOnce({ selectionId: "folder-ref", displayName: "Office" })
      .mockResolvedValueOnce(null);
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "和 Joi 聊聊" });
    press("新建群聊");
    fireEvent.change(screen.getByRole("textbox", { name: "描述群聊" }), { target: { value: "Prepare slides in /drafts" } });
    press("工作目录");
    fireEvent.click(await screen.findByRole("button", { name: "移除工作目录" }));
    await screen.findByRole("button", { name: "工作目录" });
    expect(picker).toHaveBeenLastCalledWith("folder-ref", true);
    press("创建群聊");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).not.toHaveProperty("directorySelectionId");
  });

  it("J13–15 isolates new group drafts and retries with the original identity", async () => {
    const { api, send } = fixture();
    send.mockRejectedValueOnce(new Error("disconnected"));
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "和 Joi 聊聊" });
    type("unsent");
    press("新建群聊");
    const input = screen.getByRole("textbox", { name: "描述群聊" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Write drafts" } });
    press("创建群聊");
    await screen.findByRole("alert");
    expect(input).toHaveValue("Write drafts");
    press("创建群聊");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[0]).toEqual(send.mock.calls[0]?.[0]);
    press("和 Joi 聊聊");
    expect(message()).toHaveValue("unsent");
  });
  it("J17 J19 keeps Joi's dispatch before the member card when a completed task is reopened", async () => {
    const { api, chatTask } = fixture();
    const task = await chatTask("a");
    const dispatch = "小墨负责核对本周待办。";
    const load = (status: string) =>
      chatTask.mockResolvedValue({
        ...task,
        assignments: task.assignments.map((work) => ({ ...work, title: "核对本周待办", status })),
      });
    load("RUNNING");
    const view = render(<ConsoleApp api={api} />);
    const open = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
      fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
      await screen.findByText("Original a");
    };
    await open();
    const record = screen.getByText(dispatch);
    expect(record.closest(".group-turn")).toHaveTextContent("Joi");
    expect(screen.getByText("Original a").compareDocumentPosition(record)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const card = document.querySelector(".agent-progress");
    if (!card) throw new Error("Missing member card");
    expect(record.compareDocumentPosition(card)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    view.unmount();
    load("COMPLETED");
    render(<ConsoleApp api={api} />);
    await open();
    expect(await screen.findByRole("button", { name: "查看结论" })).toBeVisible();
    expect(screen.getAllByText(dispatch)).toHaveLength(1);
  });

  it("J17 J19 shows a handoff after a real dependency is delivered and the next member has started", async () => {
    const { api, chatTask } = fixture();
    const common = { createdAt: now, updatedAt: now, latest: [] };
    const detail: ChatTaskDetail = {
      goalId: "a",
      original: "编排周刊",
      files: [],
      answers: [],
      assignments: [
        {
          ...common,
          workId: "draft",
          partnerId: actor.partnerId,
          name: "小墨",
          status: "COMPLETED",
          title: "周刊初稿",
          dependencies: [],
          result: "完成初稿",
        },
        { ...common, workId: "cover", partnerId: "other", name: "小绘", status: "RUNNING", title: "封面", dependencies: [] },
        {
          ...common,
          workId: "schedule",
          partnerId: "scenario_starter_rose",
          name: "小播",
          status: "RUNNING",
          title: "安排发布",
          dependencies: ["draft"],
          runId: "r3",
          startedAt: "2026-12-04T12:12:01.000Z",
        },
        {
          ...common,
          workId: "audit",
          partnerId: "other",
          name: "小绘",
          status: "PLANNED",
          title: "复核封面",
          dependencies: ["cover"],
        },
      ],
    };
    chatTask.mockResolvedValue(detail);
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    await screen.findByText("编排周刊");
    const note = await screen.findByText("小墨已交付「周刊初稿」，小播接手「安排发布」。");
    expect(note.closest(".group-turn")).not.toBeNull();
    expect(screen.getAllByText("分工更新")).toHaveLength(1);
    const dispatch = screen.getByText(/小墨负责周刊初稿。/u);
    expect(dispatch.closest(".group-turn")).toHaveTextContent("小绘负责封面。");
    expect(screen.queryByText(/小播负责安排发布|小绘负责复核封面/u)).toBeNull();
    expect(document.querySelectorAll(".agent-progress")).toHaveLength(3);
    expect(document.querySelector("[data-job='draft']")?.compareDocumentPosition(note)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const next = document.querySelector("[data-job='schedule']");
    if (!next) throw new Error("No incoming work");
    expect(note.compareDocumentPosition(next)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(screen.getByRole("tab", { name: /订阅页文案/u }));
    await waitFor(() => expect(screen.queryByText("分工更新")).toBeNull());
    expect(screen.queryByText(/小墨负责周刊初稿。/u)).toBeNull();
  });

  it("J07 J27 archives a completed goal through its task menu", async () => {
    const { api, goals, data } = fixture();
    goals[0] = { ...goal("a", "采访提纲"), status: "COMPLETED", completionSummary: "完成", resultId: "report-a" };
    data.reports.push({ goalId: "a", resultId: "report-a", version: 1, status: "COMPLETED", completedAt: now, summary: "完成" });
    const manage = vi.spyOn(api, "manageChat").mockResolvedValue(undefined);
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /进入群聊/u }));
    await screen.findByRole("tab", { name: /采访提纲/u });
    if (!document.querySelector(".goal-body")) press("当前目标");
    expect(document.querySelector(".goal-extra")).toBeNull();
    expect(screen.queryByRole("button", { name: "归档任务" })).toBeNull();
    press("采访提纲的更多操作");
    fireEvent.click(screen.getByRole("menuitem", { name: "归档" }));
    await waitFor(() => expect(manage).toHaveBeenCalledWith({ action: "archive", workbenchId: "weekly", goalId: "a" }));
  });

  it("J19 keeps a user request without a reply free of a second empty signature before the report", async () => {
    const { api, data } = fixture();
    data.messages.push({ kind: "reply", requestId: "mine", createdAt: now, input: "选题结果呢？" });
    data.reports.push({
      goalId: "a",
      resultId: "one",
      version: 1,
      completedAt: now,
      status: "COMPLETED",
      summary: "用于核对的汇总",
    });
    render(<ConsoleApp api={api} />);
    await screen.findByText("选题结果呢？");
    expect(document.querySelectorAll(".home-turn")).toHaveLength(1);
  });

  it("J18–19 opens the same report version from the receipt and jumps to its exact group task", async () => {
    const { api, goals, data } = fixture();
    goals[0] = {
      ...goal("a", "采访提纲"),
      status: "COMPLETED",
      completionSummary: "Finished",
      resultId: "result",
    };
    data.reports.push({
      goalId: "a",
      resultId: "result",
      version: 1,
      status: "COMPLETED",
      completedAt: now,
      summary: "Finished",
    });
    const report = vi
      .spyOn(api, "joiGoalResult")
      .mockResolvedValue({ goalId: "a", resultId: "result", status: "COMPLETED", completedAt: now, body: "Full report" });
    vi.spyOn(api, "joiGoalResults").mockResolvedValue({ items: [] });
    render(<ConsoleApp api={api} />);
    const link = await screen.findByRole("button", { name: /进入群聊/u });
    expect(link.closest(".home-turn")).not.toBeNull();
    press("查看报告");
    await waitFor(() => expect(report).toHaveBeenCalledWith("a", "result"));
    fireEvent.click(link);
    expect(await screen.findByRole("tab", { name: /采访提纲/u })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "查看报告" }).closest(".group-turn")).not.toBeNull();
  });
  it("J18 shows uploaded names as separate read-only file rows in the current goal", async () => {
    const { api, chatTask } = fixture();
    const task = await chatTask("a");
    chatTask.mockResolvedValue({ ...task, files: ["编辑计划.xlsx", "供稿清单.csv"] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    if (!document.querySelector(".goal-body")) press("当前目标");
    const summary = await screen.findByText("随消息发送的附件");
    fireEvent.click(summary);
    const files = summary.closest("details");
    expect(files?.querySelectorAll(".result-file")).toHaveLength(2);
    expect(files?.querySelector("button")).toBeNull();
    expect(files?.querySelector(".result-file-name")).toHaveTextContent("编辑计划.xlsx");
  });

  it("J18–19 keeps the old report's evidence, contributors and files when newer work exists", async () => {
    const { api, goals, data } = fixture();
    goals[0] = {
      ...goal("a", "采访提纲"),
      status: "COMPLETED",
      completionSummary: "New version",
      resultId: "v2",
    };
    data.reports.push(
      {
        goalId: "a",
        resultId: "v1",
        version: 1,
        completedAt: now,
        status: "COMPLETED",
        summary: "First choice",
        contributions: [
          {
            partnerId: "scenario_starter_rose",
            name: "小播",
            title: "汇总票数",
            summary: "76 件有效答复。",
            workResultId: "tally",
          },
        ],
        hasFiles: true,
      },
      {
        goalId: "a",
        resultId: "v2",
        version: 2,
        completedAt: "2026-12-05T00:00:00Z",
        status: "COMPLETED",
        summary: "New version",
        contributions: [],
      },
    );
    const list = vi.spyOn(api, "joiGoalArtifacts").mockResolvedValue({
      items: [
        { artifactId: "work_result_artifact:survey:0", name: "survey.csv", kind: "FILE", mimeType: "text/csv", size: 8 },
        { artifactId: "out", name: "out", directory: "out", kind: "DIRECTORY", mimeType: "inode/directory", fileCount: 46, size: 0 },
        { artifactId: "nodes", name: "nodes", directory: "out/nodes", kind: "DIRECTORY", mimeType: "inode/directory", fileCount: 74, size: 0 },
        { name: "readonly.csv", kind: "FILE", mimeType: "text/csv", size: 12 },
      ],
    });
    const open = vi.spyOn(api, "openWorkbenchArtifact").mockResolvedValue({ opened: true });
    vi.spyOn(api, "joiGoalResult").mockImplementation((goalId, resultId) =>
      Promise.resolve({ goalId, resultId, completedAt: now, status: "COMPLETED", body: "Body " + resultId }),
    );
    render(<ConsoleApp api={api} />);
    vi.spyOn(api, "chatConclusion").mockResolvedValue({
      goalId: "a", workResultId: "tally", workId: "votes", runId: "count-run", body: "76 件有效答复。\n\n详细核对完成",
    });
    const first = (await screen.findByText("First choice")).closest("article");
    if (!first) throw new Error("Missing report card");
    fireEvent.click(within(first).getByText("判断依据"));
    expect(within(first).getByText(/76 件有效答复/u)).toHaveTextContent("小播");
    fireEvent.click(within(first).getByText("查看报告"));
    await screen.findByText("Body v1");
    expect(await screen.findByText("survey.csv")).toBeVisible();
    const attachment = screen.getByText("survey.csv").closest("button");
    expect(attachment?.querySelector("svg:last-child")).toHaveAttribute("aria-hidden", "true");
    if (!attachment) throw new Error("Missing file action");
    fireEvent.contextMenu(attachment);
    expect(open).toHaveBeenCalledWith("weekly", {
      artifactId: "work_result_artifact:survey:0",
      source: "GOAL",
      sourceId: "a",
      mode: "REVEAL",
    });
    expect(list).toHaveBeenCalledWith("a", { resultId: "v1" });
    const folder = screen.getByRole("button", { name: "打开产物 out/nodes" });
    expect(folder).toHaveClass("result-file");
    expect(within(folder).getByText("74 个文件")).toBeVisible();
    expect(within(folder).getByText("out/nodes")).toHaveAttribute("title", "out/nodes");
    expect(screen.getByText("readonly.csv").closest("button")).toBeNull();
    expect(screen.getByText("readonly.csv").closest(".result-file")?.querySelectorAll("svg")).toHaveLength(1);
    fireEvent.click(folder);
    expect(open).toHaveBeenCalledWith("weekly", { artifactId: "nodes", source: "GOAL", sourceId: "a", mode: "OPEN_FOLDER" });
    const drawer = screen.getByRole("complementary", { name: "详情" });
    for (const heading of ["完整结论", "交付文件", "成员分工"])
      expect(within(drawer).getByRole("heading", { name: heading })).toBeVisible();
    fireEvent.click(within(drawer).getByRole("button", { name: /汇总票数/u }));
    expect(await within(drawer).findByText("76 件有效答复。")).toBeVisible();
    expect(await within(drawer).findByText("详细核对完成")).toBeVisible();
    expect(within(drawer).queryByRole("button", { name: "设为定时任务" })).toBeNull();
    expect(within(drawer).getByText("导出报告")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "v2" }));
    await screen.findByText("Body v2");
    expect(screen.queryByText("survey.csv")).toBeNull();
    expect(screen.queryByText("Body v1")).toBeNull();
    expect(screen.queryByRole("button", { name: "设为定时任务" })).toBeNull();
    expect(within(drawer).queryByText("汇总票数")).toBeNull();
    press("进入任务对话");
    const card = (await screen.findByText("survey.csv")).closest("button");
    if (!card) throw new Error("Missing report file");
    expect(card.closest(".report-files")?.querySelectorAll(".result-file")).toHaveLength(4);
    expect(card.closest(".report-files")?.querySelector(".flow-result")).toBeNull();
    fireEvent.click(card);
    expect(open).toHaveBeenCalledWith("weekly", {
      artifactId: "work_result_artifact:survey:0",
      source: "GOAL",
      sourceId: "a",
      mode: "OPEN",
    });
    expect((await screen.findByText("First choice")).closest(".group-turn")).not.toBeNull();
  });
  it("J28 keeps the homepage question draft separate from normal messages and submits an explicit versioned reply", async () => {
    const { api, data, send } = fixture();
    data.messages.push({
      kind: "ask",
      input: "Outline",
      reply: "Who?",
      version: 1,
      options: ["Readers", "Writers"],
      requestId: "question",
      createdAt: now,
      workbenchId: "weekly",
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("Readers"));
    expect(screen.getByText(/确认后.*「灵感周刊」/u)).toBeVisible();
    type("unsent");
    expect(send).not.toHaveBeenCalled();
    press("回答并继续");
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ intent: "ANSWER", questionId: "question", version: 1, text: "Readers" }),
      ),
    );
    expect(message()).toHaveValue("unsent");
  });
});

describe("desktop prototype recheck", () => {
  it("J17–19 J22 preserves execution ownership and only shows upcoming actors in the plan until work starts", async () => {
    const { api, data, chatTask, goals } = fixture();
    goals[0] = {
      ...goal("a", "采访提纲"),
      harness: {
        currentLayer: 0,
        decisionCount: 0,
        destination: "完成本期周刊的正文、封面和发布计划。",
        fogCount: 0,
        mapStatus: "ACTIVE",
        openPathCount: 1,
        reviewedRevision: 1,
        revision: 1,
        topPaths: [],
      },
    };
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    try {
      data.messages.push({
        requestId: "via",
        kind: "dispatched",
        createdAt: now,
        input: "Original a",
        goalId: "a",
        workbenchId: group.workbenchId,
      });
      const work: ChatTaskDetail = {
        goalId: "a",
        original: "Original a",
        files: [],
        answers: [],
        assignments: [
          {
            workId: "run",
            title: "撰稿",
            partnerId: actor.partnerId,
            name: "小墨",
            status: "RUNNING",
            layer: 0,
            latest: ["draft"],
            dependencies: [],
            createdAt: now,
            updatedAt: now,
          },
          {
            workId: "later",
            title: "发布",
            partnerId: "scenario_starter_rose",
            name: "小播",
            status: "PLANNED",
            layer: 1,
            latest: [],
            dependencies: ["run"],
            createdAt: now,
            updatedAt: now,
          },
        ],
      };
      chatTask.mockResolvedValue(work);
      render(<ConsoleApp api={api} />);
      fireEvent.click(await screen.findByRole("button", { name: /进入群聊/u }));
      expect(await screen.findByText("发布")).toBeVisible();
      const flow = screen.getByRole("region", { name: "消息" });
      expect(screen.getByText("完成本期周刊的正文、封面和发布计划。")).toBeVisible();
      expect(flow.querySelectorAll(".agent-progress")).toHaveLength(1);
      expect(flow.querySelector(".group-turn")).toHaveTextContent("代你发起");
      expect(within(flow).getByText("分工依据")).toBeInTheDocument();
      expect(flow.querySelector(".mine")).toBeNull();
      expect(within(flow).queryByText("小播")).toBeNull();
      expect(within(screen.getByRole("complementary", { name: "详情" })).getByText("小播")).toBeVisible();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: original });
    }
  });
  it("J28 keeps an Agent question in the exact work card, with no duplicate for a namesake", async () => {
    const { api, goals, chatTask } = fixture();
    const initial = await api.chatTask("a");
    const work = initial.assignments[0];
    if (!work) throw new Error("Missing job");
    const answer = vi.spyOn(api, "answerQuestion").mockImplementation(() => new Promise(() => undefined));
    chatTask.mockResolvedValue({
      ...initial,
      assignments: [
        { ...work, latest: ["新的线索", "计划第一段\n计划第二段"] },
        { ...work, workId: "second", status: "WAITING_INPUT", title: "决定读者群", pendingQuestion: { id: "q2", version: 5 } },
      ],
    });
    goals[0] = {
      ...goal("a", "采访提纲"),
      status: "NEEDS_ATTENTION",
      clarification: { reasonCode: "question_required" },
      questions: [
        {
          scope: { kind: "GOAL", id: "a" },
          kind: "QUESTION",
          ownerId: "a",
          questionId: "q2",
          version: 5,
          sourceName: "搭档",
          question: "采访谁？",
          status: "ACTIVE",
          options: [{ id: "reader", label: "老读者" }],
          allowCustom: true,
          multiSelect: false,
          defaultAnswer: "",
          defaultOptionIds: [],
          delivery: "PENDING",
          createdAt: now,
        },
      ],
    };
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
    await screen.findByText("决定读者群");
    const ask = await screen.findByText("采访谁？");
    expect(ask.closest(".agent-progress")).toHaveAttribute("data-job", "second");
    expect(document.querySelectorAll(".joi-question")).toHaveLength(1);
    expect(screen.queryByRole("textbox", { name: "你的回答" })).toBeNull();
    expect(screen.getByRole("button", { name: "补充回答" })).toBeVisible();
    expect(screen.getByText("新的线索")).toBeVisible();
    expect(screen.getByText("计划第一段 计划第二段")).toBeVisible();
    press("当前目标");
    expect(screen.getByRole("button", { name: /回答 小墨/u })).toBeVisible();
    press("当前目标");
    press("老读者");
    expect(answer).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "你的回答" }), { target: { value: "近 3 期有留言" } });
    press("回答并继续");
    expect(answer).toHaveBeenCalledWith({ kind: "GOAL", id: "a" }, "q2", {
      version: 5,
      selectedOptionIds: ["reader"],
      text: "近 3 期有留言",
    });
  });

  it("J04 J28 binds an agent or Joi question to that goal and sends one verified choice plus custom input", async () => {
    const { api, goals, interject, send } = fixture();
    const answer = vi.spyOn(api, "answerQuestion").mockImplementation(() => new Promise(() => undefined));
    goals[0] = {
      ...goal("a", "采访提纲"),
      status: "NEEDS_ATTENTION",
      clarification: { reasonCode: "question_required" },
      questions: [
        {
          scope: { kind: "GOAL", id: "a" },
          kind: "QUESTION",
          ownerId: "a",
          questionId: "q1",
          version: 7,
          sourceName: "Joi",
          question: "写给谁看？",
          status: "ACTIVE",
          options: [{ id: "team", label: "业务团队" }],
          allowCustom: true,
          multiSelect: false,
          defaultAnswer: "",
          defaultOptionIds: [],
          delivery: "PENDING",
          createdAt: now,
        },
      ],
    };
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    const select = async (name: RegExp) => fireEvent.click(await screen.findByRole("tab", { name }));
    await select(/采访提纲/u);
    const ask = await screen.findByText("写给谁看？");
    expect(ask.closest(".group-turn")).not.toBeNull();
    expect(message().getAttribute("placeholder")).toContain("原问题");
    press("当前目标");
    expect(screen.getByRole("button", { name: /回答 Joi/u })).toBeVisible();
    press("当前目标");
    expect(screen.queryByText("默认回答")).toBeNull();
    press("业务团队");
    fireEvent.change(screen.getByRole("textbox", { name: "你的回答" }), { target: { value: "加上实际例子" } });
    await select(/订阅页文案/u);
    expect(screen.queryByText("写给谁看？")).toBeNull();
    type("task b");
    await select(/采访提纲/u);
    expect(screen.getByRole("textbox", { name: "你的回答" })).toHaveValue("加上实际例子");
    press("回答并继续");
    press("回答并继续");
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledWith({ kind: "GOAL", id: "a" }, "q1", {
      version: 7,
      selectedOptionIds: ["team"],
      text: "加上实际例子",
    });
    expect(interject).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it("J16 collapses the visible batch once, returns keyboard focus and preserves author and file labels", async () => {
    const { api, chatTask, listGoalInterjections } = fixture();
    const initial = await chatTask("a");
    chatTask.mockResolvedValue({
      ...initial,
      answers: [{ id: "position", prompt: "放在哪一页？", workId: "wa", text: "第一页", delivered: true, at: now }],
    });
    listGoalInterjections.mockResolvedValue({
      items: [
        {
          goalId: "a",
          interjectionId: "added",
          sourceRevision: 2,
          text: "补充的材料",
          files: ["draft.txt"],
          status: "PENDING",
          acceptedAt: "2026-12-04T12:02:00.000Z",
        },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    await screen.findByText("放在哪一页？");
    const trigger = screen.getByRole("button", { name: "收起" });
    trigger.focus();
    fireEvent.click(trigger);
    const toggle = screen.getByRole("button", { name: /2 轮对话/u });
    expect(toggle).toHaveFocus();
    expect(screen.getByText("已收起 2 轮对话，可展开回看。")).toHaveAttribute("aria-live", "polite");
    expect(toggle.closest("[data-job]")).toHaveAttribute("data-job", "wa");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    const log = screen.getByRole("list", { name: "补充与回答" });
    expect(toggle).toHaveAttribute("aria-controls", log.id);
    expect(log).toHaveTextContent("小墨");
    expect(log).toHaveTextContent("放在哪一页？");
    expect(within(log).getAllByText("我")).toHaveLength(2);
    expect(log).toHaveTextContent("第一页");
    expect(log).toHaveTextContent("补充的材料");
    expect(log).toHaveTextContent("draft.txt");
    expect(log.querySelectorAll("time")).toHaveLength(2);
  });

  it("J16 folds a delivered member answer into the matching progress card, leaving Joi's decision in the timeline", async () => {
    const { api, chatTask } = fixture();
    const initial = await chatTask("a");
    chatTask.mockResolvedValue({
      ...initial,
      answers: [
        { id: "designer", prompt: "Which page?", workId: "wa", text: "The first page.", delivered: true, at: now },
        { id: "joi", prompt: "Who is it for?", text: "New readers.", delivered: true, at: now },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    await screen.findByText("Which page?");
    const agent = screen.getByText("Which page?").closest(".incoming");
    expect(agent).not.toHaveClass("group-turn");
    expect(screen.getByText("Who is it for?").closest(".incoming")).toHaveClass("group-turn");
    press("收起");
    const card = screen.getByText("写初稿").closest("article");
    if (!card) throw new Error("Missing member card");
    expect(screen.queryByText("Which page?")).toBeNull();
    fireEvent.click(within(card).getByText("1 轮对话"));
    expect(within(card).getByText("Which page?")).toBeVisible();
    expect(within(card).getByText("The first page.")).toBeVisible();
    expect(screen.getByText("New readers.")).toBeVisible();
  });

  it("J16 never folds a note into an invisible planned assignment", async () => {
    const { api, chatTask, listGoalInterjections } = fixture();
    const initial = await chatTask("a");
    chatTask.mockResolvedValue({ ...initial, assignments: initial.assignments.map((work) => ({ ...work, status: "PLANNED" })) });
    listGoalInterjections.mockResolvedValue({
      items: [
        { goalId: "a", interjectionId: "before", sourceRevision: 2, text: "开工前的提醒", status: "PENDING", acceptedAt: now },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    await screen.findByText("开工前的提醒");
    expect(document.querySelector(".agent-progress")).toBeNull();
    press("收起");
    const toggle = await screen.findByText("1 轮对话");
    expect(toggle.closest(".flow-notes")).not.toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText("开工前的提醒")).toBeVisible();
  });
  it("J16 folds a note for a multi-member task into the task thread even when a teammate joined a moment later", async () => {
    const { api, chatTask, listGoalInterjections } = fixture();
    const initial = await chatTask("a");
    const first = initial.assignments[0];
    if (!first) throw new Error("Missing assignment");
    chatTask.mockResolvedValue({
      ...initial,
      assignments: [
        ...initial.assignments,
        {
          ...first,
          workId: "later",
          partnerId: "scenario_starter_rose",
          name: "小播",
          title: "排期",
          createdAt: "2026-12-04T12:01:00.000Z",
        },
      ],
    });
    listGoalInterjections.mockResolvedValue({
      items: [
        { goalId: "a", interjectionId: "note", sourceRevision: 2, text: "给大家的补充", status: "PENDING", acceptedAt: now },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    await screen.findByText("给大家的补充");
    press("收起");
    const trigger = await screen.findByText("1 轮对话");
    expect(trigger.closest(".flow-notes")).not.toBeNull();
    expect(trigger.closest("[data-job]")).toBeNull();
  });
  it.each(["with-result", "without-result"])("J21 reads the last message of this run even without a conclusion endpoint (%s)", async mode => {
    const { api, chatTask } = fixture();
    const task = await chatTask("a");
    const job = task.assignments[0];
    if (!job) throw new Error("Missing job");
    chatTask.mockResolvedValue({ ...task, assignments: [
      { ...job, agentId: "editor", runId: "run-a", status: "COMPLETED", result: "截断的摘要",
        ...(mode === "with-result" ? { workResultId: "unavailable" } : {}) },
    ] });
    const legacy = vi.spyOn(api, "chatConclusion").mockRejectedValue(new Error("not available"));
    const request = vi.spyOn(api, "request").mockResolvedValueOnce({ items: [
      { role: "AGENT", kind: "MARKDOWN", text: "先前的说明", entryId: "a" },
      { role: "AGENT", kind: "MARKDOWN", text: "## 核对明细\n\n最后一条 **已经完成**", entryId: "b" },
      { role: "AGENT", kind: "MARKDOWN", text: "  ", entryId: "blank" },
      { role: "TOOL", kind: "TOOL_RESULT", text: "工具输出" },
      { role: "AGENT", kind: "ARTIFACT", text: "文件" },
      { role: "USER", kind: "MARKDOWN", text: "用户消息" },
    ] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByRole("button", { name: "查看结论" }));
    const panel = within(screen.getByRole("complementary", { name: "详情" }));
    expect(await panel.findByRole("heading", { name: "核对明细" })).toBeVisible();
    expect(panel.getByText("已经完成").tagName).toBe("STRONG");
    expect(panel.queryByRole("alert")).toBeNull();
    expect(panel.queryByText(/先前的说明|截断的摘要|工具输出|用户消息/u)).toBeNull();
    expect(legacy).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith(expect.stringMatching(/weekly\/agents\/editor\/conversation\?.*runId=run-a.*goalId=a.*view=messages/u));
  });

  it("J21 joins a long last answer across conversation pages without prepending the prior turn", async () => {
    const { api, chatTask } = fixture();
    const task = await chatTask("a");
    const job = task.assignments[0];
    if (!job) throw new Error("Missing job");
    chatTask.mockResolvedValue({ ...task, assignments: [
      { ...job, agentId: "editor", runId: "run-a", status: "COMPLETED" },
    ] });
    const entry = (id: string, text: string) => ({ entryId: "agent_entry:editor:run-a:" + id, role: "AGENT", kind: "MARKDOWN", text });
    vi.spyOn(api, "request")
      .mockResolvedValueOnce({ items: [{ role: "AGENT", kind: "ARTIFACT" }], nextCursor: "two" })
      .mockResolvedValueOnce({ items: [entry("2:1", "交付**")], nextCursor: "one" })
      .mockResolvedValueOnce({ items: [entry("1:0", "准备中"), entry("2:0", "**完整")] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByRole("button", { name: "查看结论" }));
    const panel = within(screen.getByRole("complementary", { name: "详情" }));
    expect((await panel.findByText("完整交付")).tagName).toBe("STRONG");
    expect(panel.queryByText("准备中")).toBeNull();
  });

  it("J21 preserves the saved summary when an older run has no conversation body or result id", async () => {
    const { api, chatTask } = fixture();
    const task = await chatTask("a");
    const job = task.assignments[0];
    if (!job) throw new Error("Missing job");
    chatTask.mockResolvedValue({ ...task, assignments: [
      { ...job, agentId: "editor", runId: "old", status: "COMPLETED", result: "早期交付摘要" },
    ] });
    vi.spyOn(api, "request").mockResolvedValue({ items: [] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByRole("button", { name: "查看结论" }));
    const panel = within(screen.getByRole("complementary", { name: "详情" }));
    expect(await panel.findByText("早期交付摘要")).toBeVisible();
    expect(panel.getByText("仅显示摘要")).toBeVisible();
    expect(panel.queryByRole("alert")).toBeNull();
  });

  it("J21 opens the selected run's complete Markdown handoff on demand and never treats a progress fragment as the answer", async () => {
    const { api, chatTask } = fixture();
    const task = await chatTask("a");
    const job = task.assignments[0];
    if (!job) throw new Error("Missing work");
    const final = {
      workId: job.workId, runId: "first", goalId: "a", workResultId: "answer:1",
      body: "## 交付明细\n\n| 项目 | 日期 |\n| --- | --- |\n| 初稿 | 2026-12-31 |\n\n**完整正文末尾**",
    };
    const read = vi.spyOn(api, "chatConclusion").mockResolvedValue(final);
    chatTask.mockResolvedValue({ ...task, assignments: [
      { ...job, status: "COMPLETED", runId: "first", workResultId: "answer:1", result: "已完成 **初稿**", latest: ["稍等一下"] },
      { ...job, title: "继续修改", runId: "second", workId: "later" },
    ] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    const button = await screen.findByRole("button", { name: "查看结论" });
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByText("已完成 初稿")).toBeVisible();
    fireEvent.click(button);
    const panel = within(screen.getByRole("complementary", { name: "详情" }));
    expect(await panel.findByRole("heading", { name: "交付明细" })).toBeVisible();
    expect(panel.getByRole("cell", { name: "2026-12-31" })).toBeVisible();
    expect(panel.getByText("完整正文末尾").tagName).toBe("STRONG");
    expect(panel.queryByText("稍等一下")).toBeNull();
    expect(read).toHaveBeenCalledWith("a", "answer:1");
    expect(read).toHaveBeenCalledTimes(1);
    expect(panel.getByRole("button", { name: "@小墨" })).toBeVisible();
  });

  it("J21 never presents an unfinished progress line as a historical delivery when no result was retained", async () => {
    const { api, chatTask } = fixture();
    const task = await chatTask("a");
    const job = task.assignments[0];
    if (!job) throw new Error("Missing work");
    chatTask.mockResolvedValue({ ...task, assignments: [
      { ...job, status: "COMPLETED", runId: "early", latest: ["正在整理输入…"] },
    ] });
    const read = vi.spyOn(api, "chatConclusion");
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByRole("button", { name: "查看结论" }));
    const panel = within(screen.getByRole("complementary", { name: "详情" }));
    expect(panel.queryByText("正在整理输入…")).toBeNull();
    expect(panel.getByText("这次交付没有正文。")).toBeVisible();
    expect(read).not.toHaveBeenCalled();
  });

  it("J21 rejects a mismatched run, offers retry and never displays it under the old title", async () => {
    const { api, chatTask } = fixture();
    const task = await chatTask("a");
    const job = task.assignments[0];
    if (!job) throw new Error("Missing work");
    const ref = { workId: job.workId, goalId: "a", workResultId: "result:1" };
    vi.spyOn(api, "chatConclusion")
      .mockResolvedValueOnce({ ...ref, runId: "unrelated", body: "别人的正文" })
      .mockResolvedValue({ ...ref, runId: "original", body: "真正的交付" });
    chatTask.mockResolvedValue({ ...task, assignments: [
      { ...job, ...ref, status: "COMPLETED", runId: "original", result: "仅摘要" },
    ] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByRole("button", { name: "查看结论" }));
    const panel = within(screen.getByRole("complementary", { name: "详情" }));
    expect(await panel.findByRole("alert")).toHaveTextContent("完整结论");
    expect(panel.queryByText("别人的正文")).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "重试" }));
    expect(await panel.findByText("真正的交付")).toBeVisible();
    expect(panel.queryByText("仅摘要")).toBeNull();
  });
  it("J21 J22 shows finished member records as read-only and routes a fresh mention to the live assignment", async () => {
    const { api, interject, chatTask } = fixture();
    const initial = await chatTask("a");
    const prior = initial.assignments[0];
    if (!prior) throw new Error("Missing job");
    chatTask.mockResolvedValue({
      ...initial,
      assignments: [
        { ...prior, status: "COMPLETED", runId: "past", result: "已完成旧稿" },
        { ...prior, workId: "next", runId: "current", title: "修改稿" },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    fireEvent.click(await screen.findByText("已完成旧稿"));
    const panel = screen.getByRole("complementary", { name: "详情" });
    expect(within(panel).getByRole("button", { name: "查看结论" })).toBeVisible();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "@小墨" }));
    type("保留原文");
    press("发送消息");
    await waitFor(() =>
      expect(interject).toHaveBeenCalledWith("a", expect.any(String), expect.any(String), {
        partnerId: actor.partnerId,
        workId: "next",
        runId: "current",
      }),
    );
  });

  it("J16 J20 keeps a member receipt distinguishable from Joi review, even on a historical card", async () => {
    const { api, chatTask, listGoalInterjections } = fixture();
    const initial = await chatTask("a");
    chatTask.mockResolvedValue({
      ...initial,
      assignments: initial.assignments.map((job) => ({ ...job, runId: "work", status: "COMPLETED" })),
    });
    const note = {
      goalId: "a",
      target: { partnerId: actor.partnerId, workId: "wa", runId: "work" },
      status: "REVIEWED" as const,
      acceptedAt: now,
      reviewedAt: now,
    };
    listGoalInterjections.mockResolvedValue({
      items: [
        { ...note, text: "保留署名", interjectionId: "one", sourceRevision: 2, receivedAt: now },
        { ...note, text: "核对配图", interjectionId: "two", sourceRevision: 3 },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    await screen.findByText("保留署名");
    expect(screen.getByText("小墨已收到")).toBeVisible();
    expect(screen.getByText("未确认小墨收到")).toBeVisible();
    press("收起");
    fireEvent.click(await screen.findByText("2 轮对话"));
    const entries = screen.getByRole("list", { name: "补充与回答" }).querySelectorAll("li");
    const received = Array.from(entries).find((item) => item.textContent.includes("保留署名"));
    const missed = Array.from(entries).find((item) => item.textContent.includes("核对配图"));
    expect(received).toHaveTextContent("小墨已收到");
    expect(received).toHaveTextContent("已核对这条补充");
    expect(missed).toHaveTextContent("未确认小墨收到");
    expect(missed).not.toHaveTextContent("已收到");
    expect(missed).toHaveTextContent("已核对这条补充");
  });

  it("J16 keeps the message from a replaced run out of a different assignment card", async () => {
    const { api, chatTask, listGoalInterjections } = fixture();
    const initial = await chatTask("a");
    const prior = initial.assignments[0];
    if (!prior) throw new Error("Missing job");
    chatTask.mockResolvedValue({ ...initial, assignments: [{ ...prior, runId: "new" }] });
    listGoalInterjections.mockResolvedValue({
      items: [
        {
          goalId: "a",
          interjectionId: "note",
          sourceRevision: 2,
          text: "上一稿的补充",
          target: { partnerId: actor.partnerId, workId: "wa", runId: "old" },
          status: "PENDING",
          acceptedAt: now,
        },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    await screen.findByText("上一稿的补充");
    press("收起");
    const trigger = await screen.findByText("1 轮对话");
    expect(trigger.closest("[data-job]")).toBeNull();
    fireEvent.click(trigger);
    expect(await screen.findByText("上一稿的补充")).toBeVisible();
  });

  it("J20 addresses the current work for a member even from a historical card", async () => {
    const { api, interject, chatTask } = fixture();
    const initial = await chatTask("a");
    const prior = initial.assignments[0];
    if (!prior) throw new Error("Missing job");
    chatTask.mockResolvedValue({
      ...initial,
      assignments: [
        { ...prior, status: "COMPLETED", runId: "old" },
        { ...prior, workId: "next", runId: "current", title: "修改稿" },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    const [old] = await screen.findAllByRole("button", { name: "@小墨" });
    if (!old) throw new Error("Missing mention action");
    fireEvent.click(old);
    type("Retain original quote");
    press("发送消息");
    await waitFor(() =>
      expect(interject).toHaveBeenCalledWith("a", expect.any(String), expect.any(String), {
        partnerId: actor.partnerId,
        workId: "next",
        runId: "current",
      }),
    );
  });

  it("J04 keeps the selected task and draft while another background task gains a newer timestamp", async () => {
    const { api, goals, feed } = fixture();
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByText("灵感周刊"));
    await screen.findByText("Original a");
    type("Keep my draft");
    feed.mockResolvedValue({
      goals: goals.map((g) => (g.goalId === "b" ? { ...g, updatedAt: "2026-12-20T12:00:00Z" } : g)),
      thinking: [],
      unassignedActions: [],
    });
    const calls = feed.mock.calls.length;
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(feed.mock.calls.length).toBeGreaterThan(calls));
    expect(message()).toHaveValue("Keep my draft");
    expect(screen.getByRole("tab", { name: /采访提纲/u })).toHaveAttribute("aria-selected", "true");
  });

  it("J10 J11 adds an entire installed scene to an existing group without starting work or overwriting the roster", async () => {
    const { api, data, send } = fixture();
    data.groups.push({ ...group, workbenchId: "meeting", name: "项目回顾", partnerIds: ["custom"] });
    const people = Object.entries(starterRoles).map(([key, [displayName]]) => ({
      ...actor,
      displayName,
      partnerId: "scenario_starter_" + key,
    }));
    vi.spyOn(api, "listPartners").mockResolvedValue({ items: people });
    vi.spyOn(api, "listModelSources").mockResolvedValue({ items: [] });
    vi.spyOn(api, "engineCatalog").mockResolvedValue({ items: [] });
    const manage = vi.spyOn(api, "manageChat").mockResolvedValue(undefined);
    render(<ConsoleApp api={api} />);
    await screen.findByText("灵感周刊");
    press("全部功能");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "查看伙伴" }));
    fireEvent.click(await screen.findByRole("tab", { name: "场景组合" }));
    expect(screen.queryByText("管理场景预设与安装")).toBeNull();
    for (const title of ["基本面分析", "投资建议", "代码审查", "项目调试", "专题调研"]) expect(await screen.findByText(title)).toBeVisible();
    expect(await screen.findByText("已自动安装 12 个场景和 18 位伙伴。使用时再建群。")).toBeVisible();
    const item = screen.getByText("小记、小办 · 从结论到待办").closest("article");
    if (!item) throw new Error("Missing scene");
    fireEvent.click(within(item).getByRole("button", { name: "加入群聊" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByText("项目回顾"));
    await waitFor(() =>
      expect(manage).toHaveBeenCalledWith({
        action: "invite",
        workbenchId: "meeting",
        partnerIds: ["scenario_starter_note", "scenario_starter_action"],
      }),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("J03 J07 J10 J11 joins an existing group or seeds a new group from an editable scene without opening a private agent chat", async () => {
    const { api, data, send } = fixture();
    data.groups.push({ ...group, workbenchId: "empty", name: "我的新项目", partnerIds: [] });
    vi.spyOn(api, "listPartners").mockResolvedValue({ items: [actor] });
    vi.spyOn(api, "listModelSources").mockResolvedValue({ items: [] });
    vi.spyOn(api, "engineCatalog").mockResolvedValue({ items: [] });
    const manage = vi.spyOn(api, "manageChat").mockResolvedValue(undefined);
    render(<ConsoleApp api={api} />);
    await screen.findByText("灵感周刊");
    press("全部功能");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "查看伙伴" }));
    expect(await screen.findByRole("heading", { name: "查看伙伴" })).toBeVisible();
    const person = await screen.findByRole("heading", { name: "小墨" });
    const card = person.closest("article");
    if (!card) throw new Error("Missing directory card");
    expect(within(card).getByText("文案编辑")).toBeVisible();
    expect(within(card).getByText("编辑部 · 专题调研")).toBeVisible();
    expect(within(card).queryByText("私聊")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "加入群聊" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByText("我的新项目"));
    await waitFor(() =>
      expect(manage).toHaveBeenCalledWith({ action: "invite", workbenchId: "empty", partnerIds: [actor.partnerId] }),
    );
    if (!screen.queryByRole("heading", { name: "查看伙伴" })) {
      press("全部功能");
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "查看伙伴" }));
    }
    fireEvent.click(await screen.findByRole("tab", { name: "场景组合" }));
    const title = await screen.findByRole("heading", { name: "编辑部" });
    const row = title.closest("article");
    if (!row) throw new Error("Missing scene");
    expect(screen.queryByText(/已自动安装 12 个场景/u)).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "加入群聊" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByText("新建群聊"));
    expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "描述群聊" })).value).toContain("周刊");
    expect(send).not.toHaveBeenCalled();
  });
  it("J27 operates on the tab or group chosen by keyboard, confirms deletion and keeps cancellation reversible", async () => {
    const { api } = fixture();
    const change = vi.spyOn(api, "manageChat").mockResolvedValue(undefined);
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    press("采访提纲的更多操作");
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
    const input = screen.getByRole("textbox", { name: "编辑" });
    fireEvent.change(input, { target: { value: "新的采访计划" } });
    press("保存");
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith({ action: "rename", workbenchId: "weekly", goalId: "a", name: "新的采访计划" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    press("订阅页文案的更多操作");
    fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("订阅页文案");
    press("取消");
    expect(change).toHaveBeenCalledTimes(1);
    fireEvent.click(
      within(screen.getByRole("complementary", { name: "聊天" })).getByRole("button", { name: "灵感周刊的更多操作" }),
    );
    expect(screen.getByRole("menuitem", { name: "定时任务" })).toBeVisible();
    fireEvent.click(screen.getByRole("menuitem", { name: "归档" }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ action: "archive", workbenchId: "weekly" }));
  });
});
