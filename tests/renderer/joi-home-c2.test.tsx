// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DigitalLifeApi } from "../../src/renderer/api.js";
import { JoiHome } from "../../src/renderer/JoiHome.js";
import type { JoiGoalCardDto, JoiSnapshotDto } from "../../src/shared/joi.js";

const goal: JoiGoalCardDto = {
  agentCount: 2, canDelete: true, completionSummary: "# 结果标题\n\n完整结果末尾", goalId: "goal-c2", status: "COMPLETED",
  title: "保留目标与完整结果", updatedAt: "2026-10-20T00:00:00Z", workbench: { workbenchId: "bench-c2", name: "工作台示例" },
  work: { active: 0, completed: 2, failed: 0, total: 2 },
};

function setup(displayedGoal: JoiGoalCardDto = goal) {
  const api = new DigitalLifeApi("", true);
  const snapshot: JoiSnapshotDto = {
    modelSources: [], partners: [], runtime: { configured: true, status: "READY" }, work: [], workbenchChanges: [],
    workbenches: [{ workbenchId: "bench-c2", name: "工作台示例", scopeSummary: "示例范围", updatedAt: goal.updatedAt }],
  };
  vi.spyOn(api, "joiSnapshot").mockResolvedValue(snapshot);
  vi.spyOn(api, "joiHomeFeed").mockResolvedValue({ goals: [displayedGoal], thinking: [], unassignedActions: [] });
  render(<JoiHome api={api} />);
  return api;
}

describe("C2 home interactions", () => {
  it("GI-01 places the pending interjection action after the inspection countdown without workspace wait labels", async () => {
    const api = setup({ ...goal, status: "RUNNING", canInterject: true, pendingInterjectionCount: 1,
      work: { active: 2, completed: 2, failed: 0, total: 4, executing: 1, resourceWaiting: 1, waitingReasons: ["WORKSPACE_WRITE", "WORKSPACE_READ", "CAPACITY"] },
      lifecycle: { version: 1, policyClass: "WAITING_PARTNERS", detailedState: "RUNNING", executionState: "EXECUTING", enteredAt: goal.updatedAt, observedAt: goal.updatedAt, nextCheckAt: goal.updatedAt, noProgressCount: 0, noProgressLimit: 3 },
    });
    const list = vi.spyOn(api, "listGoalInterjections").mockResolvedValue({ items: [] });
    const detail = vi.spyOn(api, "joiGoalDetail");
    const indicator = await screen.findByRole("button", { name: "1 条插话待巡检" });
    const progress = indicator.closest(".joi-goal-progress");
    if (!(progress instanceof HTMLElement)) throw new Error("Interjection indicator must be in the progress row");
    const countdown = within(progress).getByText(/joi 巡检/u);
    expect(countdown.compareDocumentPosition(indicator) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(indicator.parentElement?.closest("button")).toBeNull();
    expect(progress).toHaveTextContent("2 Agent");
    expect(progress).toHaveTextContent("1 执行中");
    expect(progress).toHaveTextContent("1 等待中");
    expect(progress).toHaveTextContent("等待执行容量");
    expect(progress).not.toHaveTextContent("等待写入");
    expect(progress).not.toHaveTextContent("等待工作区可读");
    fireEvent.click(indicator);
    expect(await screen.findByRole("dialog", { name: "插句话" })).toBeInTheDocument();
    await waitFor(() => expect(list).toHaveBeenCalledWith(goal.goalId));
    expect(detail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(indicator).toHaveFocus();
  });

  it("GI-01 submits multiple interjections to the running goal while preserving the composer", async () => {
    const api=setup({...goal,status:'RUNNING',canInterject:true,pendingInterjectionCount:0,work:{active:1,completed:0,failed:0,total:1}});
    vi.spyOn(api,'listGoalInterjections').mockResolvedValue({items:[]});
    const send=vi.spyOn(api,'sendGoalInterjection').mockImplementation((goalId,text,key)=>Promise.resolve({goalId,interjectionId:key,sourceRevision:text==='第一条'?2:3,acceptedAt:goal.updatedAt,status:'PENDING'}));
    await screen.findByText(goal.title);
    fireEvent.click(screen.getByRole('button',{name:`${goal.title} 更多操作`}));
    fireEvent.click(screen.getByRole('menuitem',{name:'插句话'}));
    const input=screen.getByLabelText('插话内容');
    fireEvent.change(input,{target:{value:'第一条'}});
    fireEvent.keyDown(input,{key:'Enter'});
    await waitFor(()=>expect(send).toHaveBeenCalledWith(goal.goalId,'第一条',expect.any(String)));
    await waitFor(()=>expect(input).toHaveValue(''));
    fireEvent.change(input,{target:{value:'第二条'}});
    fireEvent.keyDown(input,{key:'Enter'});
    await waitFor(()=>expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[0]?.[2]).not.toBe(send.mock.calls[1]?.[2]);
    expect(screen.getByRole('dialog',{name:'插句话'})).toBeInTheDocument();
  });
  it('GI-01 retains failed drafts and retries the same idempotency identity',async()=>{
    const api=setup({...goal,status:'RUNNING',canInterject:true,work:{active:1,completed:0,failed:0,total:1}});
    vi.spyOn(api,'listGoalInterjections').mockResolvedValue({items:[]});
    const send=vi.spyOn(api,'sendGoalInterjection').mockRejectedValueOnce(new Error('fixture disconnect'))
      .mockImplementation((goalId,_text,key)=>Promise.resolve({goalId,interjectionId:key,sourceRevision:2,acceptedAt:goal.updatedAt,status:'PENDING'}));
    await screen.findByText(goal.title);
    fireEvent.click(screen.getByRole('button',{name:`${goal.title} 更多操作`}));
    fireEvent.click(screen.getByRole('menuitem',{name:'插句话'}));
    const input=screen.getByLabelText('插话内容');
    fireEvent.change(input,{target:{value:'保留草稿'}});fireEvent.keyDown(input,{key:'Enter',isComposing:true});
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(input,{key:'Enter'});
    await screen.findByRole('alert');expect(input).toHaveValue('保留草稿');
    await waitFor(()=>expect(input).not.toBeDisabled());fireEvent.keyDown(input,{key:'Enter'});
    await waitFor(()=>expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[0]?.[2]).toBe(send.mock.calls[1]?.[2]);
  });
  it("uses a workbench monogram and preserves the full goal and result entry", async () => {
    setup();
    await screen.findByText(goal.title);
    const orb = document.querySelector(".joi-goal-open .workbench-orb");
    expect(orb).toHaveAttribute("aria-hidden", "true");
    expect(orb?.querySelector("svg")).toBeNull();
    expect(orb?.textContent).toBe("工作");
    expect(screen.getByRole("button", { name: `打开「${goal.title}」的最终结果全文` })).toBeInTheDocument();
    expect(screen.queryByText("你的目标")).not.toBeInTheDocument();
  });

  it.each([
    ["ai mana front debug", "aima"],
    ["数字生命项目", "数字"],
    ["AI 助手", "助手"],
    ["A-2", "A2"],
    ["   ", "工作"],
  ])("uses the project label %s for the circular monogram", async (projectLabel, expected) => {
    setup({ ...goal, workbench: { ...goal.workbench, projectLabel } });
    await screen.findByText(goal.title);
    expect(document.querySelector(".workbench-orb")).toHaveTextContent(expected);
  });

  it("starts without stealing focus and keeps a draft or attachment expanded after blur", async () => {
    setup();
    const input = await screen.findByLabelText("给 joi 输入");
    const form = input.closest("form");
    expect(input).not.toHaveFocus();
    fireEvent.change(input, { target: { value: "补充想法" } });
    fireEvent.blur(input);
    expect(form).toHaveClass("has-content");
    fireEvent.change(input, { target: { value: "" } });
    expect(form).not.toHaveClass("has-content");
    fireEvent.change(screen.getByLabelText("给 joi 添加附件"), { target: { files: [new File(["fixture"], "plan.txt", { type: "text/plain" })] } });
    expect(form).toHaveClass("has-content");
  });

  it("keeps an explicit workbench choice visible when the empty editor loses focus", async () => {
    setup();
    const input = await screen.findByLabelText("给 joi 输入");
    fireEvent.click(screen.getByRole("button", { name: "joi 自主分发" }));
    fireEvent.click(screen.getByRole("button", { name: "工作台示例" }));
    fireEvent.blur(input);
    expect(input.closest("form")).toHaveClass("has-content");
    expect(screen.getByRole("button", { name: "分发给 工作台示例" })).toBeInTheDocument();
  });

  it("submits with Enter while preserving composition and Shift+Enter newlines", async () => {
    const api = setup();
    const send = vi.spyOn(api, "sendJoiMessage").mockResolvedValue({ acceptedAt: goal.updatedAt, inputId: "new-c2", status: "PENDING" });
    const input = await screen.findByLabelText("给 joi 输入");
    fireEvent.change(input, { target: { value: "第一行\n第二行" } });
    expect(fireEvent.keyDown(input, { key: "Enter", shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(input, { isComposing: true, key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(input, { key: "Enter", repeat: true })).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    await waitFor(() => expect(send).toHaveBeenCalledWith("第一行\n第二行", {}));
    fireEvent.change(input, { target: { value: "新的目标" } });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    await waitFor(() => expect(send).toHaveBeenCalledWith("新的目标", {}));
  });
});
