// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GoalMap } from "../../src/renderer/GoalDetailPresentation.js";
import { configureLocale } from "../../src/renderer/i18n.js";
import type { JoiGoalMapDetailDto, JoiGoalProgressDto, JoiGoalTurnPageDto } from "../../src/shared/joi.js";
import { useEffect } from "react";

const startedAt = "2026-11-02T00:00:00.000Z";
const progress: JoiGoalProgressDto = {
  state: "QUEUED", stage: "REVIEWING", startedAt, updatedAt: startedAt, turnCount: 16, reviewCount: 8,
  work: { active: 0, total: 38, completed: 35, failed: 2 },
  recentTurns: [{ turnId: "t", stage: "REVIEWING", status: "COMPLETED", startedAt, updatedAt: startedAt }],
};
const harness: JoiGoalMapDetailDto = { revision: 1, currentLayer: 15, mapStatus: "ACTIVE", pathCount: 47, decisionCount: 16,
  fogCount: 4, paths: [], decisions: [], fog: [], progress };

beforeEach(() => configureLocale({ preference: "zh-CN", systemLanguages: ["zh-CN"] }));

it("shows the safe independent review failure reason", () => {
  const base=progress.recentTurns[0]; if(base===undefined) throw new Error("Missing fixture turn");
  const recent={...base,status:"FAILED" as const,failureReasonCode:"goal_independent_review_assignment_invalid" as const};
  render(<GoalMap harness={{...harness,progress:{...progress,recentTurns:[recent]}}} />);
  fireEvent.click(screen.getByRole("button",{name:"查看 JOI 工作进展"}));
  expect(screen.getByText("独立评审派发条件不满足")).toBeVisible();
});

it("expands attributable turn work summaries and loads older turns independently", async () => {
  const base=progress.recentTurns[0]; if(base===undefined) throw new Error("Missing fixture turn");
  const recent={...base,summary:{plannedWork:2,dispatchAttempts:1,evidenceReads:3,decisions:1,directions:0,fogDispositions:0,
    workTitles:["交付检查"],decisionSummaries:["核对回执"],outcome:"RESULT_CONTINUE" as const}};
  const older={...base,turnId:"older",summary:{plannedWork:0,dispatchAttempts:0,evidenceReads:0,decisions:0,directions:0,fogDispositions:0,workTitles:[],decisionSummaries:[]}};
  const earlier={...older,turnId:"earlier"};
  const loadTurns=vi.fn<(cursor?:string)=>Promise<JoiGoalTurnPageDto>>()
    .mockResolvedValueOnce({items:[recent,older],nextCursor:"older"}).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({items:[older,earlier]});
  render(<GoalMap harness={{...harness,progress:{...progress,recentTurns:[recent]}}} onLoadTurns={loadTurns} />);
  fireEvent.click(screen.getByRole("button",{name:"查看 JOI 工作进展"}));
  fireEvent.click(screen.getByRole("button",{name:"查看本轮工作总结"}));
  expect(screen.getByText("交付检查")).toBeVisible();
  expect(screen.getByText("核对回执")).toBeVisible();
  expect(screen.getByText("继续补充结果")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"查看全部回合"}));
  await waitFor(()=>expect(loadTurns).toHaveBeenCalledWith(undefined));
  fireEvent.click(await screen.findByRole("button",{name:"查看本轮工作总结"}));
  expect(screen.getByText("未记录可归属于本轮的工作事实，不代表本轮没有执行。")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"加载更早的回合"}));
  expect(await screen.findByText("回合历史读取失败，已保留当前记录。")).toBeVisible();
  expect(screen.getByText("交付检查")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"重试"}));
  expect(await screen.findByText("已加载 3 / 16 个回合，可展开查看工作总结。")).toBeVisible();
  expect(loadTurns).toHaveBeenLastCalledWith("older");
});

it("shows a scheduled state inspection and its deadline without claiming active reasoning", () => {
  render(<GoalMap harness={{ ...harness,progress: { ...progress,stage: "PLANNING",lifecycle: {
    version: 1,policyClass: "EXPLORING",detailedState: "RECONCILING",executionState: "SCHEDULED",
    enteredAt: startedAt,observedAt: new Date().toISOString(),nextCheckAt: new Date(Date.now()+180_000).toISOString(),noProgressCount: 1,noProgressLimit: 3,
  } } }} />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  const dialog=screen.getByRole("dialog", { name: "JOI 工作进展" });
  expect(within(dialog).getByText("正在核查状态")).toBeVisible();
  expect(within(dialog).getByText("等待空闲巡查")).toBeVisible();
  expect(within(dialog).getByText("下次检查")).toBeVisible();
  expect(within(dialog).queryByText("正在处理")).not.toBeInTheDocument();
});

it("explains an automatic pause and marks an old observation as stale", () => {
  render(<GoalMap harness={{ ...harness,progress: { ...progress,state: "FAILED",lifecycle: {
    version: 1,policyClass: "PAUSED",detailedState: "FAILED",executionState: "NONE",reasonCode: "goal_no_progress",
    enteredAt: startedAt,observedAt: startedAt,noProgressCount: 3,noProgressLimit: 3,
  } } }} />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  expect(screen.getByText("已暂停自动推进")).toBeVisible();
  expect(screen.getByText("连续检查没有实际进展，已暂停。")).toBeVisible();
  expect(screen.getByText("状态数据已过期，显示最近一次观测。")).toBeVisible();
});

it("explains unresolved historical effects and provides a safe recovery path", () => {
  render(<GoalMap harness={{ ...harness,progress: { ...progress,state: "FAILED",lifecycle: {
    version: 1,policyClass: "PAUSED",detailedState: "FAILED",executionState: "NONE",reasonCode: "goal_unknown_effects_unresolved",
    enteredAt: startedAt,observedAt: startedAt,noProgressCount: 3,noProgressLimit: 3,
  } } }} />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  expect(screen.getByText(/此前有历史执行结果未知/)).toBeVisible();
  expect(screen.getByText(/选择「继续」，Joi 将检查当前状态并尝试恢复/)).toBeVisible();
});
it("labels an exhausted continuation as unfinished and needing supplementation", () => {
  render(<GoalMap harness={{ ...harness,progress: { ...progress,state: "WAITING_USER",lifecycle: {
    version: 1,policyClass: "WAITING_USER",detailedState: "NEEDS_SUPPLEMENT",executionState: "NONE",
    enteredAt: startedAt,observedAt: startedAt,noProgressCount: 3,noProgressLimit: 3,
  } } }} />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  expect(within(screen.getByRole("dialog")).getByText("未完成（待补充）")).toBeVisible();
});

it("SUP-06: explains why recovery waits for an unconfirmed stop without promising replay", () => {
  render(<GoalMap harness={{ ...harness, progress: { ...progress, state: "RECOVERING", recoveryBlock: { workId: "work-fixture", reason: "STOP_UNCONFIRMED" } } }} />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  expect(screen.getByText("执行尚未确认停止，工作目录继续隔离；自动补救正在等待安全收尾。")).toBeVisible();
});

it("opens JOI's own live progress from the collapsed goal map and retains the dialog across polling", async () => {
  const parentEscape = vi.fn();
  window.addEventListener("keydown", parentEscape);
  try {
    const view = render(<GoalMap harness={harness} />);
    const trigger = screen.getByRole("button", { name: "查看 JOI 工作进展" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "JOI 工作进展" });
    expect(within(dialog).getByText("等待调度")).toBeVisible();
    expect(within(dialog).getAllByText("评审结果").length).toBeGreaterThan(0);
    expect(within(dialog).getByText("已运行 16 个回合 · 其中 8 次评审")).toBeVisible();
    expect(within(dialog).getByText("最近更新时间")).toBeVisible();
    view.rerender(<GoalMap harness={{ ...harness, progress: { ...progress, state: "RUNNING" } }} />);
    expect(within(dialog).getByText("正在处理")).toBeVisible();
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "关闭进展窗口" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(parentEscape).not.toHaveBeenCalled();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.getByRole("button", { name: "展开路线图" })).toHaveAttribute("aria-expanded", "false");
  } finally { window.removeEventListener("keydown", parentEscape); }
});

it("keeps the last progress on refresh failure, exposes retry and does not claim a finished turn is live", () => {
  const retry = vi.fn();
  render(<GoalMap harness={{ ...harness, progress: { ...progress, state: "IDLE" } }} failed onRetry={retry} />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  const dialog = screen.getByRole("dialog", { name: "JOI 工作进展" });
  expect(within(dialog).getByText("等待下一步处理")).toBeVisible();
  expect(within(dialog).getByText("状态刷新失败，当前显示上次成功获取的进展。")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "重试" }));
  expect(retry).toHaveBeenCalledOnce();
});

it("restores page scrolling when the goal details unmount with the progress window open", () => {
  const previous = document.body.style.overflow;
  function GoalDetails() {
    useEffect(() => {
      document.body.style.overflow = "hidden";
      return () => { document.body.style.overflow = previous; };
    }, []);
    return <GoalMap harness={harness} />;
  }
  const view = render(<GoalDetails />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  view.unmount();
  try { expect(document.body.style.overflow).toBe(previous); }
  finally { document.body.style.overflow = previous; }
});

it("keeps keyboard focus in the progress window and makes its scrollable facts reachable", () => {
  render(<GoalMap harness={harness} />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  const dialog = screen.getByRole("dialog", { name: "JOI 工作进展" });
  const close = within(dialog).getByRole("button", { name: "关闭进展窗口" });
  const facts = within(dialog).getByRole("region", { name: "JOI 工作进展" });
  const turnSummary = within(dialog).getByRole("button", { name: "查看本轮工作总结" });
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(turnSummary).toHaveFocus();
  fireEvent.keyDown(turnSummary, { key: "Tab" });
  expect(close).toHaveFocus();
  expect(facts).toHaveAttribute("tabindex","0");
});

it("shows a safe unavailable state for older detail responses and supports English", () => {
  configureLocale({ preference: "en", systemLanguages: ["en"] });
  const legacy = { ...harness };
  delete legacy.progress;
  render(<GoalMap harness={legacy} />);
  fireEvent.click(screen.getByRole("button", { name: "View JOI progress" }));
  const dialog = screen.getByRole("dialog", { name: "JOI progress" });
  expect(within(dialog).getByText("JOI progress is currently unavailable.")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Close progress window" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it.each(["COMPLETED", "FAILED", "CANCELED"] as const)("freezes elapsed time for a %s goal", (state) => {
  render(<GoalMap harness={{ ...harness, progress: { ...progress, state, updatedAt: "2026-11-02T00:01:00.000Z" } }} />);
  fireEvent.click(screen.getByRole("button", { name: "查看 JOI 工作进展" }));
  const dialog = screen.getByRole("dialog", { name: "JOI 工作进展" });
  expect(within(dialog).getByText("任务已用 1 分钟")).toBeVisible();
  expect(within(dialog).queryByText(/未收到新的进展/u)).not.toBeInTheDocument();
});
