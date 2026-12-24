// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { ApiError, DigitalLifeApi } from "../../src/renderer/api";
import { AutomationPanel } from "../../src/renderer/AutomationPanel";
import type { AutomationDto, AutomationPreviewDto } from "../../src/shared/automation";

const routine: AutomationDto = {
  createdAt: "2026-01-01T00:00:00.000Z", enabled: true,
  frequency: { kind: "cycle", localTime: "09:00", unit: "week", daysOfWeek: [0, 4] }, lifecycle: "ACTIVE", name: "早间检查",
  nextRunAt: "2026-01-02T09:00:00.000Z", promptConfigured: true, routineId: "routine_1", workbenchId: "workbench_1",
  runs: [{ inputId: "input_1", occurrenceAt: "2026-01-01T09:00:00.000Z", result: "PENDING", runId: "run_1", mergeCount: 1, status: "PENDING", triggeredAt: "2026-01-01T09:00:00.000Z" }],
  target: { kind: "NEW_GOAL" },
};

const continuationRoutine: AutomationDto = {
  ...routine,
  name: "继续登录研究",
  routineId: "routine_continuation",
  runs: [],
  target: { goalId: "goal-running", kind: "GOAL_CONTINUATION" },
};

function mockApi() {
  const api = new DigitalLifeApi("");
  const listAutomations = vi.spyOn(api, "listAutomations").mockResolvedValue({ items: [routine] });
  vi.spyOn(api, "listWorkbenches").mockResolvedValue({ items: [{ name: "产品工作", scopeSummary: "scope", updatedAt: routine.createdAt, workbenchId: "workbench_1" }] });
  vi.spyOn(api, "listPartners").mockResolvedValue({ items: [{
    capabilities: [], createdBy: "user", displayName: "研究搭档", engine: "pi-core", inFlightCount: 0, kind: "a2a", knowledgeDocCount: 0,
    lifecyclePolicy: "DRAIN", partnerId: "partner_1", partnerRevisionId: "revision_1", registryRevision: 1, skills: [], status: "ACTIVE", tools: [],
  }] });
  vi.spyOn(api, "joiHomeFeed").mockResolvedValue({
    goals: [{
      agentCount: 1, canDelete: false, goalId: "goal-running", status: "RUNNING", title: "持续研究登录方案",
      updatedAt: routine.createdAt, work: { active: 1, completed: 0, failed: 0, total: 1 },
      workbench: { name: "产品工作", workbenchId: "workbench_1" },
    }],
    thinking: [], unassignedActions: [],
  });
  const createAutomation = vi.spyOn(api, "createAutomation").mockResolvedValue(routine);
  const previewAutomation = vi.spyOn(api, "previewAutomation").mockImplementation(body => Promise.resolve({
    calculatedAt: "2026-12-07T00:00:00.000Z", frequency: body.frequency, hostDate: "2026-12-07", timezone: "Asia/Shanghai", status: "READY",
    occurrences: [{ at: "2026-12-07T06:00:00.000Z", localTime: "2026-12-07 14:00 GMT+08:00" }],
  }));
  const updateAutomation = vi.spyOn(api, "updateAutomation").mockResolvedValue(routine);
  const revealAutomationPrompt = vi.spyOn(api, "revealAutomationPrompt").mockResolvedValue({ prompt: "秘密提示词" });
  const runAutomationNow = vi.spyOn(api, "runAutomationNow").mockResolvedValue(routine);
  const deleteAutomation = vi.spyOn(api, "deleteAutomation").mockResolvedValue(undefined);
  return { api, createAutomation, deleteAutomation, listAutomations, previewAutomation, revealAutomationPrompt, runAutomationNow, updateAutomation };
}

function formOf(element: HTMLElement): HTMLFormElement {
  const form = element.closest("form");
  if (!(form instanceof HTMLFormElement)) throw new Error("Expected a form.");
  return form;
}

function inputOf(form: HTMLFormElement, name: string): HTMLInputElement {
  const input = form.querySelector<HTMLInputElement>(`[name=${name}]`);
  if (input === null) throw new Error(`Missing ${name} input.`);
  return input;
}

function rowOf(element: HTMLElement): HTMLElement {
  const row = element.closest("article");
  if (row === null) throw new Error("Expected a routine row.");
  return row;
}

describe("AutomationPanel", () => {
  it("J07 presents schedules as group rows and preserves the full actions in details",async()=>{
    const {api,runAutomationNow}=mockApi();
    render(<AutomationPanel api={api} groupList={[{workbenchId:"workbench_1",name:"产品工作",scopeSummary:"",partnerIds:["scenario_starter_lime"],updatedAt:routine.createdAt,archived:false}]}/>);
    const title=await screen.findByText("早间检查");
    const row=rowOf(title);
    expect(screen.getByRole("heading",{name:"按本机时间运行"})).toBeVisible();
    expect(within(row).getByText(/产品工作/u)).toBeVisible();
    expect(within(row).getByRole("button",{name:"编辑"})).toBeVisible();
    fireEvent.click(title);
    const trigger=within(row).getByRole("button",{name:"立即执行"});
    fireEvent.click(trigger);
    await waitFor(()=>expect(runAutomationNow).toHaveBeenCalledWith("routine_1"));
  });
  it("preserves minute intervals that cannot be represented as whole hours", async () => {
    const fixture = mockApi();
    fixture.listAutomations.mockResolvedValue({ items: [{ ...routine, frequency: {
      kind: "calendar", unit: "week", daysOfWeek: [0, 4], daySchedule: { kind: "window", start: "08:00", end: "18:00", everyMinutes: 30 },
    } }] });
    render(<AutomationPanel api={fixture.api} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    await screen.findByText(/Asia\/Shanghai/);
    expect(screen.getByLabelText("触发间隔")).toHaveValue(30);
    const unit = screen.getByLabelText("间隔单位");
    expect(unit).toHaveValue("minutes");
    fireEvent.change(unit, { target: { value: "hours" } });
    expect(screen.getByText("当前时长不能换算为整数小时，已保留分钟。")).toBeInTheDocument();
    expect(unit).toHaveValue("minutes");
    fireEvent.change(screen.getByLabelText("触发间隔"), { target: { value: "120" } });
    fireEvent.change(unit, { target: { value: "hours" } });
    expect(screen.getByLabelText("触发间隔")).toHaveValue(2);
    fireEvent.change(unit, { target: { value: "minutes" } });
    expect(screen.getByLabelText("触发间隔")).toHaveValue(120);
    fireEvent.click(screen.getByRole("button", { name: "工作日" }));
    fireEvent.click(screen.getByRole("button", { name: "每天都选" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "周日" }));
    expect(screen.getByRole("checkbox", { name: "周日" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(fixture.updateAutomation).toHaveBeenCalledWith(routine.routineId, expect.objectContaining({ frequency: {
      kind: "calendar", unit: "week", daysOfWeek: [0, 1, 2, 3, 4, 5], daySchedule: { kind: "window", start: "08:00", end: "18:00", everyMinutes: 120 },
    } })));
  });

  it("displays a saved absolute instant in host time and reports bounded preview results", async () => {
    const fixture = mockApi();
    fixture.listAutomations.mockResolvedValue({ items: [{ ...routine, lifecycle: "EXPIRED", frequency: { kind: "once", at: "2026-12-07T01:00:00.000Z" } }] });
    fixture.previewAutomation.mockImplementation(body => Promise.resolve({
      calculatedAt: routine.createdAt, frequency: body.frequency, hostDate: "2026-12-07", timezone: "Asia/Shanghai", status: "LIMIT",
      occurrences: [{ at: "2026-12-07T01:00:00.000Z", localTime: "2026-12-07 09:00" }, { at: "2026-12-08T01:00:00.000Z", localTime: "2026-12-08 09:00" }],
    }));
    render(<AutomationPanel api={fixture.api} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    expect(await screen.findByText("当前任务已过期；修改计划后可重新安排。")).toBeInTheDocument();
    await screen.findByText("暂未在查询范围内找到更多触发时间。");
    expect(screen.getByLabelText("一次时间")).toHaveValue("2026-12-07T09:00");
    expect(within(screen.getByLabelText("下次执行预览")).getAllByRole("listitem")).toHaveLength(2);
  });

  it.each([404, 501, 400])("reports host preview HTTP %i without silently changing the draft", async status => {
    const fixture = mockApi();
    fixture.previewAutomation.mockRejectedValueOnce(new ApiError("routine_no_future_occurrence", "No future occurrences", status));
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByText(routine.name);
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    expect(await screen.findByText(status === 400 ? "此范围内没有未来触发时间。" : "此计划需要更新 Joi 后才能编辑。")).toBeInTheDocument();
    expect(screen.getByLabelText("第 1 个执行时间")).toHaveValue("09:00");
    expect(screen.getByRole("button", { name: "重试预览" })).toBeInTheDocument();
  });

  it("submits weekly multi-time schedules and preserves draft selections when switching modes", async () => {
    const fixture = mockApi();
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByText(routine.name);
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "每周检查" } });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "检查合成数据" } });
    await screen.findByText(/Asia\/Shanghai/);
    fireEvent.click(screen.getByRole("radio", { name: "每周" }));
    fireEvent.click(screen.getByRole("button", { name: "清空星期" }));
    for (const name of ["周一", "周二", "周三"]) fireEvent.click(screen.getByRole("checkbox", { name }));
    fireEvent.change(screen.getByLabelText("第 1 个执行时间"), { target: { value: "08:00" } });
    fireEvent.click(screen.getByRole("button", { name: "添加时间" }));
    expect(screen.getByLabelText("第 2 个执行时间")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("第 2 个执行时间"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "添加时间" }));
    fireEvent.change(screen.getByLabelText("第 3 个执行时间"), { target: { value: "14:00" } });
    fireEvent.click(screen.getByRole("radio", { name: "每天" }));
    fireEvent.click(screen.getByRole("radio", { name: "时间段内间隔" }));
    fireEvent.click(screen.getByRole("radio", { name: "指定时间" }));
    fireEvent.click(screen.getByRole("radio", { name: "每周" }));
    expect(screen.getByRole("checkbox", { name: "周三" })).toBeChecked();
    expect(screen.getByLabelText("第 3 个执行时间")).toHaveValue("14:00");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(fixture.createAutomation).toHaveBeenCalledWith(expect.objectContaining({ frequency: {
      kind: "calendar", unit: "week", daysOfWeek: [0, 1, 2], daySchedule: { kind: "times", times: ["08:00", "10:00", "14:00"] },
    } })));
    expect(fixture.previewAutomation.mock.calls.at(-1)?.[0]).not.toHaveProperty("prompt");
  });

  it("submits monthly window intervals and rejects invalid windows and duplicate times", async () => {
    const fixture = mockApi();
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByText(routine.name);
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "月度检查" } });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "合成检查" } });
    fireEvent.click(screen.getByRole("button", { name: "添加时间" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("此时间已添加，请修改。")).toBeInTheDocument();
    expect(fixture.createAutomation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "时间段内间隔" }));
    fireEvent.click(screen.getByRole("radio", { name: "每月" }));
    fireEvent.click(screen.getByRole("button", { name: "清空月日期" }));
    for (const day of [1, 15, 31]) fireEvent.click(screen.getByRole("checkbox", { name: `每月 ${String(day)} 日` }));
    expect(screen.getByText("没有该日期的月份会跳过该日。")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("时段结束"), { target: { value: "02:00" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("结束时间须晚于开始时间，目前支持当天时段。")).toBeInTheDocument();
    expect(fixture.createAutomation).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("时段结束"), { target: { value: "18:00" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(fixture.createAutomation).toHaveBeenCalledWith(expect.objectContaining({ frequency: {
      kind: "calendar", unit: "month", daysOfMonth: [1, 15, 31], daySchedule: { kind: "window", start: "08:00", end: "18:00", everyMinutes: 120 },
    } })));
  });

  it("shows a host preview and ignores stale responses after a draft change", async () => {
    const fixture = mockApi();
    let resolveOld: (value: AutomationPreviewDto) => void = () => undefined;
    fixture.previewAutomation.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByText(routine.name);
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    await waitFor(() => expect(fixture.previewAutomation).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("第 1 个执行时间"), { target: { value: "14:00" } });
    await screen.findByText(/Asia\/Shanghai/);
    resolveOld({ calculatedAt: routine.createdAt, hostDate: "2026-01-01", timezone: "UTC", frequency: routine.frequency, status: "EMPTY", occurrences: [] });
    await waitFor(() => expect(screen.getByLabelText("下次执行预览")).toHaveTextContent("2026"));
    expect(screen.queryByText("此范围内没有未来触发时间。")).not.toBeInTheDocument();
    expect(screen.getByText(/Asia\/Shanghai/)).toBeInTheDocument();
  });

  it("blocks a known empty draft, retries failed previews and retains a failed save draft", async () => {
    const fixture = mockApi();
    fixture.previewAutomation.mockRejectedValueOnce(new Error("offline"));
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByText(routine.name);
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "保留草稿" } });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "合成检查" } });
    expect(await screen.findByText("暂时无法预览，请重试。")).toBeInTheDocument();
    fixture.previewAutomation.mockImplementationOnce(body => Promise.resolve({ calculatedAt: routine.createdAt, frequency: body.frequency, hostDate: "2026-12-07", timezone: "Asia/Shanghai", status: "EMPTY", occurrences: [] }));
    fireEvent.click(screen.getByRole("button", { name: "重试预览" }));
    await screen.findByText("此范围内没有未来触发时间。");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(fixture.createAutomation).not.toHaveBeenCalled();
    fixture.createAutomation.mockRejectedValueOnce(new ApiError("routine_no_future_occurrence", "No future occurrences", 400));
    fireEvent.change(screen.getByLabelText("第 1 个执行时间"), { target: { value: "10:00" } });
    await waitFor(() => expect(screen.getByLabelText("下次执行预览").querySelector("li")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText("此范围内没有未来触发时间。", { selector: ".inline-notice" });
    expect(screen.getByLabelText("名称")).toHaveValue("保留草稿");
    expect(screen.getByLabelText("第 1 个执行时间")).toHaveValue("10:00");
  });

  it("keeps additions behind the unsaved guard and moves focus when removing a time", async () => {
    const fixture = mockApi();
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByText(routine.name);
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    fireEvent.click(screen.getByRole("button", { name: "添加时间" }));
    fireEvent.change(screen.getByLabelText("第 2 个执行时间"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "移除第 1 个时间 09:00" }));
    expect(screen.getByLabelText("第 1 个执行时间")).toHaveFocus();
    expect(screen.getByLabelText("第 1 个执行时间")).toHaveValue("10:00");
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    expect(screen.getByText("当前编辑有未保存的修改。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByLabelText("第 1 个执行时间")).toHaveValue("10:00");
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(screen.getByLabelText("第 1 个执行时间")).toHaveValue("09:00");
  });

  it("clears saved date bounds explicitly and preserves a legacy cycle on a metadata edit", async () => {
    const fixture = mockApi();
    fixture.listAutomations.mockResolvedValue({ items: [{ ...routine, from: "2026-01-01", to: "2027-01-01" }] });
    render(<AutomationPanel api={fixture.api} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "更新名称" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(fixture.updateAutomation).toHaveBeenCalledWith(routine.routineId, expect.objectContaining({ from: null, to: null, frequency: routine.frequency, name: "更新名称" })));
  });

  it("groups enabled routines above paused routines and moves them when their state changes", async () => {
    const fixture = mockApi();
    const paused: AutomationDto = { ...routine, enabled: false, lifecycle: "PAUSED", routineId: "routine_paused", name: "暂停检查", runs: [] };
    fixture.listAutomations.mockResolvedValue({ items: [paused, routine, continuationRoutine] });
    render(<AutomationPanel api={fixture.api} />);

    const running = await screen.findByRole("region", { name: "运行中" });
    const pausedGroup = screen.getByRole("region", { name: "已暂停" });
    expect(running.compareDocumentPosition(pausedGroup) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(within(running).getByText(routine.name)).toBeInTheDocument();
    expect(within(running).getByText(continuationRoutine.name)).toBeInTheDocument();
    expect(within(pausedGroup).getByText(paused.name)).toBeInTheDocument();
    expect(within(running).queryByText(paused.name)).not.toBeInTheDocument();

    fixture.listAutomations.mockResolvedValueOnce({ items: [paused, { ...routine, enabled: false, lifecycle: "PAUSED" }, continuationRoutine] });
    fireEvent.click(within(rowOf(within(running).getByText(routine.name))).getByRole("button", { name: "暂停" }));
    await waitFor(() => expect(within(pausedGroup).getByText(routine.name)).toBeInTheDocument());
    expect(fixture.updateAutomation).toHaveBeenCalledWith(routine.routineId, { enabled: false });
    fixture.listAutomations.mockResolvedValueOnce({ items: [{ ...paused, enabled: true, lifecycle: "ACTIVE" }, { ...routine, enabled: false, lifecycle: "PAUSED" }, continuationRoutine] });
    fireEvent.click(within(rowOf(within(pausedGroup).getByText(paused.name))).getByRole("button", { name: "恢复" }));
    await waitFor(() => expect(within(running).getByText(paused.name)).toBeInTheDocument());
    expect(fixture.updateAutomation).toHaveBeenCalledWith(paused.routineId, { enabled: true });
  });

  it("opens existing editors above their own row rather than above the list", async () => {
    const fixture = mockApi();
    const paused: AutomationDto = { ...routine, enabled: false, lifecycle: "PAUSED", routineId: "routine_paused", name: "暂停检查", runs: [] };
    fixture.listAutomations.mockResolvedValue({ items: [routine, paused, continuationRoutine] });
    render(<AutomationPanel api={fixture.api} />);

    const pausedRow = rowOf(await screen.findByText(paused.name));
    const activeRow = rowOf(screen.getByText(continuationRoutine.name));
    fireEvent.click(within(pausedRow).getByRole("button", { name: "编辑" }));
    const editForm = formOf(within(pausedRow).getByLabelText("名称"));
    expect(within(pausedRow).getByLabelText("名称")).toHaveValue(paused.name);
    expect(editForm.compareDocumentPosition(within(pausedRow).getByText(paused.name)) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(within(activeRow).queryByLabelText("名称")).not.toBeInTheDocument();

    fireEvent.click(within(pausedRow).getByRole("button", { name: "查看提示词" }));
    await waitFor(() => expect(within(pausedRow).getByLabelText("提示词")).toHaveValue("秘密提示词"));

    fireEvent.click(within(activeRow).getByRole("button", { name: "查看提示词" }));
    expect(await within(activeRow).findByLabelText("续聊指令")).toHaveValue("秘密提示词");
    expect(fixture.revealAutomationPrompt).toHaveBeenCalledWith(continuationRoutine.routineId);
    expect(within(pausedRow).queryByLabelText("名称")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "保存" })).toHaveLength(1);
    fireEvent.change(within(activeRow).getByLabelText("名称"), { target: { value: "调整续聊" } });
    fireEvent.click(within(activeRow).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(fixture.updateAutomation).toHaveBeenCalledWith(continuationRoutine.routineId, expect.objectContaining({ name: "调整续聊", prompt: "秘密提示词" })));
    await waitFor(() => expect(screen.queryByRole("button", { name: "保存" })).not.toBeInTheDocument());

    fireEvent.click(within(pausedRow).getByRole("button", { name: "编辑" }));
    fireEvent.click(within(pausedRow).getByRole("button", { name: "取消" }));
    expect(within(pausedRow).queryByLabelText("名称")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    const newForm = formOf(screen.getByLabelText("名称"));
    expect(newForm.closest("article")).toBeNull();
    expect(newForm.compareDocumentPosition(screen.getByRole("region", { name: "运行中" })) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it("creates, reveals, edits, toggles, runs and deletes a Routine", async () => {
    const fixture = mockApi();
    const onOpenJoi = vi.fn();
    vi.stubGlobal("confirm", vi.fn(() => true));
    render(<AutomationPanel api={fixture.api} onOpenJoi={onOpenJoi} />);
    expect(await screen.findByRole("heading", { name: "定时任务" })).toBeInTheDocument();
    expect(screen.queryByText("秘密提示词")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "新的任务" } });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "每周检查" } });
    fireEvent.submit(formOf(screen.getByRole("button", { name: "保存" })));
    await waitFor(() => expect(fixture.createAutomation).toHaveBeenCalledWith(expect.objectContaining({ name: "新的任务", prompt: "每周检查" })));

    fireEvent.click(screen.getByRole("button", { name: "查看提示词" }));
    const editor = await screen.findByLabelText("提示词");
    expect(editor).toHaveValue("秘密提示词");
    fireEvent.submit(formOf(editor));
    await waitFor(() => expect(fixture.updateAutomation).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    await waitFor(() => expect(fixture.updateAutomation).toHaveBeenCalledWith("routine_1", { enabled: false }));
    fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
    await waitFor(() => expect(fixture.runAutomationNow).toHaveBeenCalledWith("routine_1"));
    fireEvent.click(screen.getByRole("button", { name: "查看 Joi 目标" }));
    expect(onOpenJoi).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(fixture.deleteAutomation).toHaveBeenCalledWith("routine_1"));
    expect(fixture.listAutomations).toHaveBeenCalled();
  });

  it("folds the run history until the user opens it", async () => {
    const fixture = mockApi();
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByRole("heading", { name: "定时任务" });

    const summary = await screen.findByText("运行记录");
    const runs = summary.closest("details");
    expect(runs?.open).toBe(false);
    expect(summary.closest("summary")).toHaveTextContent("1 次 · 最近 PENDING");
    expect(screen.getByText(/合并 1/)).toBeInTheDocument();
    fireEvent.click(summary);
    expect(runs?.open).toBe(true);
  });

  it("shows the desktop schedule list before task details without flashing an empty list", async () => {
    const { api, listAutomations } = mockApi();
    listAutomations.mockResolvedValue({ items: [routine, continuationRoutine] });
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const feed = await api.joiHomeFeed();
    vi.spyOn(api, "joiHomeFeed").mockImplementation(async () => { await hold; return feed; });
    render(<AutomationPanel api={api} groupList={[]} />);
    expect(screen.queryByText("还没有定时任务。")).toBeNull();
    expect(await screen.findByText(routine.name)).toBeVisible();
    expect(screen.getByText(continuationRoutine.name)).toBeVisible();
    release();
    await waitFor(() => expect(screen.getByText(/持续研究登录方案/u)).toBeVisible());
  });

  it("keeps an explicitly opened editor when a deferred schedule target finally arrives", async () => {
    const { api } = mockApi();
    const feed = await api.joiHomeFeed();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(api, "joiHomeFeed").mockImplementation(async () => { await hold; return feed; });
    render(<AutomationPanel api={api} groupList={[]} initialGoalId="goal-running" />);
    expect(screen.getByLabelText("任务类型")).toHaveValue("GOAL_CONTINUATION");
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    const name = screen.getByLabelText("名称");
    fireEvent.change(name, { target: { value: "新的排期" } });
    release();
    await act(async () => { await hold; });
    expect(screen.getByLabelText("名称")).toHaveValue("新的排期");
    expect(screen.getByLabelText("任务类型")).toHaveValue("NEW_GOAL");
  });

  it("keeps the saved destination and partner while the desktop editor loads its choices", async () => {
    const { api, listAutomations, updateAutomation } = mockApi();
    listAutomations.mockResolvedValue({ items: [{ ...routine, preferredPartnerId: "partner_1" }] });
    const partners = await api.listPartners();
    const groups = await api.listWorkbenches();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(api, "listPartners").mockImplementation(async () => { await hold; return partners; });
    vi.spyOn(api, "listWorkbenches").mockImplementation(async () => { await hold; return {
      items: [{ workbenchId: "another", name: "另一个群", scopeSummary: "", updatedAt: routine.createdAt }, ...groups.items],
    }; });
    render(<AutomationPanel api={api} groupList={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    const editor = formOf(screen.getByRole("button", { name: "保存" }));
    const pending = new FormData(editor);
    release();
    await screen.findByRole("option", { name: "研究搭档" });
    expect(pending.get("workbenchId")).toBe("workbench_1");
    expect(pending.get("preferredPartnerId")).toBe("partner_1");
    fireEvent.submit(editor);
    await waitFor(() => expect(updateAutomation).toHaveBeenCalledWith(routine.routineId, expect.objectContaining({
      workbenchId: "workbench_1", preferredPartnerId: "partner_1",
    })));
  });

  it("acknowledges a successful desktop trigger without asking for the task history again", async () => {
    const { api, listAutomations } = mockApi();
    const feed = vi.spyOn(api, "joiHomeFeed");
    render(<AutomationPanel api={api} groupList={[]} />);
    fireEvent.click(await screen.findByText(routine.name));
    feed.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
    expect(await screen.findByText("已加入 Joi 目标流。")).toBeVisible();
    expect(feed).toHaveBeenCalledOnce();
    expect(listAutomations).toHaveBeenCalledTimes(2);
  });

  it("offers a retry for a failed list refresh after a confirmed desktop save", async () => {
    const { api, listAutomations, updateAutomation } = mockApi();
    render(<AutomationPanel api={api} groupList={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    listAutomations.mockRejectedValueOnce(new Error("offline"));
    fireEvent.submit(formOf(screen.getByRole("button", { name: "保存" })));
    expect(await screen.findByText("定时任务已保存。")).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    await waitFor(() => expect(listAutomations).toHaveBeenCalledTimes(3));
    expect(updateAutomation).toHaveBeenCalledOnce();
  });

  it("shows empty and failure states and lets users cancel the editor", async () => {
    const fixture = mockApi();
    fixture.listAutomations.mockResolvedValueOnce({ items: [] });
    render(<AutomationPanel api={fixture.api} />);
    expect(await screen.findByText("还没有定时任务。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fixture.listAutomations.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "失败任务" } });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "检查" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByText("定时任务未保存。")).toBeInTheDocument());
  });

  it("creates a goal continuation from any live card and derives its Workbench", async () => {
    const fixture = mockApi();
    render(<AutomationPanel api={fixture.api} initialGoalId="goal-running" />);

    expect(await screen.findByLabelText("任务类型")).toHaveValue("GOAL_CONTINUATION");
    expect(screen.getByLabelText("关联任务")).toHaveValue("goal-running");
    expect(screen.getByText("运行中的任务会等到收官后再继续，错过的触发会合并一次。")).toBeInTheDocument();
    expect(screen.queryByLabelText("Workbench")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("偏好搭档")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "继续登录研究" } });
    fireEvent.change(screen.getByLabelText("续聊指令"), { target: { value: "继续核对最新证据" } });
    fireEvent.submit(formOf(screen.getByRole("button", { name: "保存" })));
    await waitFor(() => expect(fixture.createAutomation).toHaveBeenCalledWith(expect.objectContaining({
      name: "继续登录研究",
      prompt: "继续核对最新证据",
      target: { goalId: "goal-running", kind: "GOAL_CONTINUATION" },
    })));
    const payload = fixture.createAutomation.mock.calls.at(-1)?.[0];
    expect(payload).not.toHaveProperty("workbenchId");
  });

  it("edits an idle continuation target and locks a waiting target", async () => {
    const fixture = mockApi();
    fixture.listAutomations.mockResolvedValue({ items: [continuationRoutine] });
    const view = render(<AutomationPanel api={fixture.api} />);

    expect(await screen.findByText("继续：持续研究登录方案", { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByLabelText("任务类型")).toHaveValue("GOAL_CONTINUATION");
    expect(screen.getByLabelText("关联任务")).toHaveValue("goal-running");
    fireEvent.change(screen.getByLabelText("任务类型"), { target: { value: "NEW_GOAL" } });
    expect(screen.getByLabelText("Workbench")).toBeInTheDocument();
    fireEvent.submit(formOf(screen.getByRole("button", { name: "保存" })));
    await waitFor(() => expect(fixture.updateAutomation).toHaveBeenCalledWith("routine_continuation", expect.objectContaining({
      target: { kind: "NEW_GOAL" },
      workbenchId: "workbench_1",
    })));

    view.unmount();
    fixture.listAutomations.mockResolvedValue({ items: [{
      ...continuationRoutine,
      runs: [{ mergeCount: 1, occurrenceAt: routine.createdAt, reasonCode: "goal_not_finished", result: "BLOCKED", runId: "run-waiting", status: "BLOCKED", triggeredAt: routine.createdAt }],
    }] });
    render(<AutomationPanel api={fixture.api} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    expect(screen.getByLabelText("任务类型")).toBeDisabled();
    expect(screen.getByLabelText("关联任务")).toBeDisabled();
  });

  it.each(["PENDING", "RUNNING", "BLOCKED"] as const)("saves a %s continuation with its locked goal intact", async (status) => {
    const fixture = mockApi();
    fixture.listAutomations.mockResolvedValue({ items: [{
      ...continuationRoutine,
      frequency: { kind: "interval", hours: 4 },
      runs: [{ mergeCount: 1, occurrenceAt: routine.createdAt, result: status, runId: "run-busy", status, triggeredAt: routine.createdAt }],
    }] });
    render(<AutomationPanel api={fixture.api} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    expect(screen.getByLabelText("任务类型")).toBeDisabled();
    expect(screen.getByLabelText("关联任务")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "定期检查" } });
    fireEvent.change(screen.getByLabelText("续聊指令"), { target: { value: "继续核对最新证据" } });
    fireEvent.change(screen.getByLabelText("间隔小时"), { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(fixture.updateAutomation).toHaveBeenCalledWith("routine_continuation", expect.objectContaining({
      frequency: { kind: "interval", hours: 6, anchorAt: routine.createdAt },
      name: "定期检查",
      prompt: "继续核对最新证据",
      target: { goalId: "goal-running", kind: "GOAL_CONTINUATION" },
    })));
    expect(await screen.findByText("定时任务已保存。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存" })).not.toBeInTheDocument();
  });

  it("submits interval, once and RRULE forms and reports operation failures", async () => {
    const fixture = mockApi();
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByRole("heading", { name: "定时任务" });

    const submitNew = async (kind: string, extra: (form: HTMLFormElement) => void = () => undefined) => {
      fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
      fireEvent.change(screen.getByLabelText("名称"), { target: { value: `${kind} task` } });
      fireEvent.change(screen.getByLabelText("提示词"), { target: { value: `${kind} prompt` } });
      await screen.findByText(/Asia\/Shanghai/);
      if (kind === "once") fireEvent.click(screen.getByRole("radio", { name: "单次执行" }));
      else {
        fireEvent.click(screen.getByText("连续间隔 / RRULE"));
        fireEvent.click(screen.getByRole("radio", { name: kind === "interval" ? "连续间隔" : "RRULE" }));
      }
      const form = formOf(screen.getByRole("button", { name: "保存" }));
      extra(form);
      fireEvent.submit(form);
      await waitFor(() => {
        const last = fixture.createAutomation.mock.calls[fixture.createAutomation.mock.calls.length - 1]?.[0];
        expect(last?.frequency.kind).toBe(kind);
      });
    };

    await submitNew("interval");
    await submitNew("once", (form) => fireEvent.change(inputOf(form, "at"), { target: { value: "2026-01-03T09:00" } }));
    await submitNew("rrule", (form) => {
      fireEvent.change(inputOf(form, "rule"), { target: { value: "FREQ=DAILY" } });
      fireEvent.change(inputOf(form, "dtStart"), { target: { value: "2026-01-03T09:00" } });
    });

    fixture.revealAutomationPrompt.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: "查看提示词" }));
    await waitFor(() => expect(screen.getByText("提示词未读取。")).toBeInTheDocument());
    fixture.updateAutomation.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    await waitFor(() => expect(screen.getByText("定时任务状态未更新。")).toBeInTheDocument());
    fixture.runAutomationNow.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
    await waitFor(() => expect(screen.getByText("定时任务未执行。")).toBeInTheDocument());
    vi.stubGlobal("confirm", vi.fn(() => false));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(fixture.deleteAutomation).not.toHaveBeenCalled();
    vi.stubGlobal("confirm", vi.fn(() => true));
    fixture.deleteAutomation.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.getByText("定时任务未删除。")).toBeInTheDocument());
  });

  it("shows only fields for the active visual schedule and restores date and time drafts", async () => {
    const fixture = mockApi();
    render(<AutomationPanel api={fixture.api} />);
    await screen.findByText(routine.name);
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    await screen.findByText(/Asia\/Shanghai/);
    expect(screen.getByRole("radio", { name: "每天" })).toBeChecked();
    expect(screen.getByLabelText("第 1 个执行时间")).toBeInTheDocument();
    expect(screen.queryByLabelText("间隔小时")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "每周" }));
    expect(screen.getByRole("checkbox", { name: "周一" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "每月" }));
    expect(screen.getByRole("checkbox", { name: "每月 1 日" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "周一" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "单次执行" }));
    expect(screen.getByLabelText("一次时间")).toBeInTheDocument();
    expect(screen.queryByLabelText("开始日期")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "每天" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("连续间隔 / RRULE"));
    fireEvent.click(screen.getByRole("radio", { name: "RRULE" }));
    expect(screen.getByLabelText("RRULE", { selector: "input[name=rule]" })).toBeInTheDocument();
    expect(screen.getByLabelText("RRULE 起点")).toBeInTheDocument();
    expect(screen.queryByLabelText("一次时间")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "定期执行" }));
    expect(screen.getByRole("radio", { name: "每月" })).toBeChecked();
    expect(screen.getByLabelText("第 1 个执行时间")).toHaveValue("09:00");
  });

  it("shows a load error and a saved editor preview without a next run", async () => {
    const fixture = mockApi();
    fixture.listAutomations.mockRejectedValueOnce(new Error("offline"));
    render(<AutomationPanel api={fixture.api} />);
    expect(await screen.findByText("没能读取定时任务。")).toBeInTheDocument();

    const { nextRunAt: omittedNextRunAt, ...routineWithoutNextRun } = routine;
    void omittedNextRunAt;
    const noNextRun: AutomationDto = { ...routineWithoutNextRun, runs: [] };
    fixture.listAutomations.mockResolvedValue({ items: [noNextRun] });
    fireEvent.click(screen.getByRole("button", { name: "新建定时任务" }));
    expect(screen.getByLabelText("下次执行预览")).toHaveTextContent("正在更新计划时间。");
    await screen.findByText(/Asia\/Shanghai/);
  });
});
