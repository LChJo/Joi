// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { AgentMessageStream } from "../../src/renderer/JoiHome.js";
import { DigitalLifeApi } from "../../src/renderer/api.js";
import type { AgentConversationEntryDto, WorkbenchAgentCardDto } from "../../src/shared/joi.js";

const agent: WorkbenchAgentCardDto = {
  agentId: "a", workbenchId: "w", canDelete: false, createdAt: "2026-09-18T10:00:00Z", engine: "pi-core",
  lastActivityAt: "2026-09-18T10:00:00Z", partnerId: "p", partnerName: "搭档", sessionPolicy: "EPHEMERAL", status: "RUNNING", transport: "LOCAL",
};
const entry = (sequence: number): AgentConversationEntryDto => ({ entryId: `e${String(sequence)}`, sequence, createdAt: `2026-09-18T10:${String(sequence).padStart(2, "0")}:00Z`, kind: "MARKDOWN", role: "AGENT", text: `输出 ${String(sequence)}` });

afterEach(()=>{vi.useRealTimers();});

describe("AC-60 latest conversation viewport", () => {
  it("SUP-06: shows stop supervision independently of transcript entries", async () => {
    const api = new DigitalLifeApi("", true);
    const observed = { ...agent, supervision: { state: "STOP_UNCONFIRMED" as const, lastProgressAt: agent.createdAt,
      lastActivityAt: agent.lastActivityAt, outputBytes: 8192, toolName: "bash", toolStartedAt: agent.createdAt } };
    vi.spyOn(api, "agentConversation").mockResolvedValue({ agent: observed, items: [] });
    render(<AgentMessageStream agent={observed} api={api} workbenchId="w" live />);
    expect(await screen.findByText("停止未确认")).toBeVisible();
    expect(screen.getByText(/已接收输出：8192 字节/u)).toBeVisible();
  });
  it("CHAT-PERF-05 reads completed transcripts without fetching a full card", async () => {
    const api = new DigitalLifeApi("", true);
    const completed = { ...agent, status: "COMPLETED" as const };
    const read = vi.spyOn(api, "agentConversation").mockResolvedValue({ agent: completed, items: [entry(0)] });
    render(<AgentMessageStream agent={completed} api={api} workbenchId="w" goalId="g" />);
    expect(await screen.findByText("输出 0")).toBeVisible();
    expect(read).toHaveBeenCalledExactlyOnceWith("w", "a", { goalId: "g", latest: true, limit: 50, view: "messages" });
  });
  it("matches ordinary chat prose and gives dispatched tasks a smaller font", async () => {
    const api = new DigitalLifeApi("", true);
    vi.spyOn(api, "agentConversation").mockResolvedValue({
      agent, items: [{ ...entry(0), role: "USER", text: "**合成任务**\n\n复核交付。\n\n1. 阅读 `docs/edition/**`\n2. 验证安装" }, entry(1)],
    });
    const stylesheet = document.createElement("style");
    stylesheet.textContent = readFileSync("src/renderer/conversations.css", "utf8") + "\n" + readFileSync("src/renderer/styles.css", "utf8");
    document.head.append(stylesheet);
    try {
      render(<>
        <div className="conversation-layout"><div className="chat-user">普通对话</div></div>
        <AgentMessageStream agent={agent} api={api} workbenchId="w" />
      </>);
      const task = (await screen.findByText("合成任务")).closest(".chat-user");
      const prose = screen.getByText("输出 1").closest(".agent-message-stream");
      const ordinary = screen.getByText("普通对话").closest(".conversation-layout");
      if (task === null || prose === null || ordinary === null) throw new Error("Missing conversation typography container.");
      expect(getComputedStyle(ordinary).fontSize).toBe("13px");
      expect(getComputedStyle(prose).fontSize).toBe(getComputedStyle(ordinary).fontSize);
      expect(getComputedStyle(task).fontSize).toBe("12px");
      expect(within(task as HTMLElement).getAllByRole("listitem")).toHaveLength(2);
      expect(task.querySelector("code")).toHaveTextContent("docs/edition/**");
      expect(parseFloat(getComputedStyle(screen.getByText("复核交付。")).marginBlockStart)).toBeGreaterThan(0);
    } finally {
      stylesheet.remove();
    }
  });
  it("renders partner prose and consecutive mixed tools using the ordinary chat layout", async () => {
    const api = new DigitalLifeApi("", true);
    const call = (sequence: number, toolName: string): AgentConversationEntryDto => ({ ...entry(sequence), kind: "TOOL_CALL", role: "TOOL", toolName, toolCallId: `call-${String(sequence)}` });
    vi.spyOn(api, "agentConversation").mockResolvedValue({ agent, items: [{ ...entry(0), text: "## 扫描进展\n\n| 会话 | 状态 |\n| --- | --- |\n| 合成记录 | 完成 |" }, call(1, "read"), call(2, "bash")] });
    render(<AgentMessageStream agent={agent} api={api} workbenchId="w" />);
    await screen.findByRole("heading", { name: "扫描进展" });
    expect(screen.getByRole("table").closest(".chat-output")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "扫描进展" }).closest(".agent-message")).toBeNull();
    const log = screen.getByRole("log");
    const summary = log.querySelector(".chat-tool-group > summary");
    if (summary === null) throw new Error("Missing shared tool disclosure");
    expect(log.querySelectorAll(".chat-tool-group")).toHaveLength(1);
    expect(summary).toHaveTextContent("bash");
    expect(summary).toHaveTextContent("共 2 次");
    expect(summary.querySelector(".chat-tool-running")).toBeInTheDocument();
    fireEvent.click(summary);
    expect(within(log).getByText("read")).toBeVisible();
  });
  it("follows latest output, auto-loads history without stopping polling, and preserves a reader's position", async () => {
    vi.useFakeTimers();
    const api = new DigitalLifeApi("", true);
    const read = vi.spyOn(api, "agentConversation")
      .mockResolvedValueOnce({ agent, items: [entry(2), entry(3)], nextCursor: "older" })
      .mockResolvedValueOnce({ agent, items: [entry(3), entry(4)], nextCursor: "between" })
      .mockResolvedValueOnce({ agent, items: [entry(0), entry(1)] })
      .mockResolvedValue({ agent, items: [entry(4), entry(5)], nextCursor: "between" });
    render(<AgentMessageStream agent={agent} api={api} workbenchId="w" live />);
    const log = screen.getByRole("log", { name: "伙伴对话" });
    const reveal = vi.fn();
    log.scrollIntoView = reveal;
    Object.defineProperties(log, { clientHeight: { value: 200 }, scrollHeight: { get: () => 600 + log.querySelectorAll("article").length * 200 } });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledWith("w", "a", { limit: 50, latest: true, view: "messages" });
    expect(log.scrollTop).toBe(1000);
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: "end", inline: "nearest" });
    await act(() => vi.advanceTimersByTimeAsync(750));
    expect(read).toHaveBeenCalledWith("w", "a", { limit: 50, latest: true });
    expect(screen.getByText("输出 4")).toBeInTheDocument();
    expect(log.scrollTop).toBe(1200);
    log.scrollTop = 0;
    fireEvent.scroll(log);
    await act(async () => { await Promise.resolve(); });
    expect(read).toHaveBeenCalledWith("w", "a", { limit: 50, latest: true, cursor: "older", view: "messages" });
    expect(log.scrollTop).toBe(400);
    expect(screen.getByText("输出 0")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(750));
    expect(screen.getByText("输出 5")).toBeInTheDocument();
    expect(log.scrollTop).toBe(400);
    expect(screen.queryByRole("button", { name: "加载更早记录" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "回到最新" }));
    expect(log.scrollTop).toBe(1800);
    expect(reveal).toHaveBeenCalledTimes(2);
    expect([...log.querySelectorAll("article time")].map(time => time.getAttribute("datetime"))).toEqual(Array.from({ length: 6 }, (_, i) => entry(i).createdAt));
  });

  it("bridges missed live pages and fetches the final page when the run stops", async () => {
    vi.useFakeTimers();
    const api = new DigitalLifeApi("", true);
    const read = vi.spyOn(api, "agentConversation")
      .mockResolvedValueOnce({ agent, items: [entry(0), entry(1)] })
      .mockResolvedValueOnce({ agent, items: [entry(4), entry(5)], nextCursor: "gap" })
      .mockResolvedValueOnce({ agent, items: [entry(1), entry(2), entry(3)], nextCursor: "old" })
      .mockResolvedValue({ agent, items: [entry(5), entry(6)] });
    const view = render(<AgentMessageStream agent={agent} api={api} workbenchId="w" live />);
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(() => vi.advanceTimersByTimeAsync(750));
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.getAllByText(/^输出 /)).toHaveLength(6);
    view.rerender(<AgentMessageStream agent={{ ...agent, status: "COMPLETED" }} api={api} workbenchId="w" live={false} />);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText("输出 6")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("fills a short viewport automatically and stops polling on a terminal response", async () => {
    vi.useFakeTimers();
    const api = new DigitalLifeApi("", true);
    const read = vi.spyOn(api, "agentConversation")
      .mockResolvedValueOnce({ agent, items: [entry(2)], nextCursor: "older" })
      .mockResolvedValueOnce({ agent, items: [entry(0), entry(1)] })
      .mockResolvedValue({ agent: { ...agent, status: "COMPLETED" }, items: [entry(2), entry(3)] });
    render(<AgentMessageStream agent={agent} api={api} workbenchId="w" live />);
    const log = screen.getByRole("log", { name: "伙伴对话" });
    Object.defineProperties(log, { clientHeight: { value: 600 }, scrollHeight: { get: () => log.querySelectorAll("article").length * 250 } });
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText("输出 0")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(750));
    expect(screen.getByText("输出 3")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("retains history after a paging error and retries on the next upward scroll", async () => {
    vi.useFakeTimers();
    const api = new DigitalLifeApi("", true);
    const read = vi.spyOn(api, "agentConversation")
      .mockResolvedValueOnce({ agent, items: [entry(2)], nextCursor: "older" })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ agent, items: [entry(0), entry(1)] });
    render(<AgentMessageStream agent={agent} api={api} workbenchId="w" />);
    const log = screen.getByRole("log", { name: "伙伴对话" });
    Object.defineProperties(log, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } });
    await act(() => vi.advanceTimersByTimeAsync(1));
    log.scrollTop = 0;
    fireEvent.scroll(log);
    fireEvent.scroll(log);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("alert")).toHaveTextContent("没能读取更早记录");
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.scroll(log);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText("输出 0")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

it("J22 renders scoped member chat with separate Joi, member and user turns",async()=>{
  const api=new DigitalLifeApi("",true);
  vi.spyOn(api,"agentConversation").mockResolvedValue({agent,items:[
    {...entry(1),role:"USER",text:"分工"},
    entry(2),
    {...entry(3),role:"USER",text:"补充",steeringTurnId:"s"}
  ]});
  render(<AgentMessageStream agent={agent} api={api} workbenchId="w" goalId="g" runId="r"
    faces={{agent:<span>成员头像</span>,joi:<span>Joi 头像</span>}}/>);
  expect((await screen.findByText("输出 2")).closest("article")).toHaveTextContent("成员头像");
  expect(screen.getByText("分工").closest("article")).toHaveTextContent("Joi 头像");
  expect(screen.getByText("补充").closest("article")).not.toHaveTextContent("Joi 头像");
});

it("J22 never merges previous run messages or a different run's status into scoped member chat",async()=>{
  vi.useFakeTimers();
  const api=new DigitalLifeApi("",true);
  const read=vi.spyOn(api,"agentConversation")
    .mockResolvedValueOnce({agent,items:[entry(1)]})
    .mockResolvedValueOnce({agent:{...agent,status:"COMPLETED"},items:[entry(2)]})
    .mockResolvedValue({agent,items:[entry(3)]});
  const pane=(runId:string)=><AgentMessageStream agent={agent} api={api} workbenchId="w" goalId="g" runId={runId}
    live faces={{agent:<span>成员头像</span>,joi:<span>Joi 头像</span>}}/>;
  const {rerender}=render(pane("r1"));
  await act(()=>vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText("输出 1")).toBeVisible();
  rerender(pane("r2"));
  expect(screen.queryByText("输出 1")).toBeNull();
  await act(()=>vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByText("输出 3")).toBeVisible();
  for (const [, , args] of read.mock.calls.slice(1))expect(args).toMatchObject({runId:"r2",view:"messages"});
});

it("J22 limits the inline member drawer to safe tool summaries",async()=>{
  const api=new DigitalLifeApi("",true);
  vi.spyOn(api,"agentConversation").mockResolvedValue({agent,items:[
    entry(1),{...entry(2),role:"TOOL",kind:"TOOL_CALL",toolName:"read",toolCallId:"call-1"},
    {...entry(3),role:"TOOL",kind:"TOOL_RESULT",toolName:"read",toolCallId:"call-1",toolTraceAvailable:true,text:"已读取资料"}
  ]});
  render(<AgentMessageStream agent={agent} api={api} workbenchId="w" goalId="g" runId="r"
    faces={{agent:<span>成员头像</span>,joi:<span>Joi 头像</span>}}/>);
  await screen.findByText("输出 1");
  for(const summary of document.querySelectorAll("summary"))fireEvent.click(summary);
  expect(screen.getByRole("log")).toHaveTextContent("read");
  expect(document.querySelector(".agent-tool-trace-open")).toBeNull();
});

it("J22 summarizes member tools by action, keeping command text inside the disclosure", async () => {
  const api = new DigitalLifeApi("", true);
  const action = (n: number, state: "failed" | "completed"): AgentConversationEntryDto[] => [
    { ...entry(n), role: "TOOL", kind: "TOOL_CALL", toolName: "bash", toolCallId: "tool-" + String(n), text: "node ./prepare-sample.js" },
    { ...entry(n + 1), role: "TOOL", kind: "TOOL_RESULT", toolName: "bash", toolCallId: "tool-" + String(n), toolState: state, text: state === "failed" ? "命令失败" : "处理完毕" },
  ];
  vi.spyOn(api, "agentConversation").mockResolvedValue({ agent, items: [
    entry(1), ...action(2, "failed"), ...action(4, "completed"), entry(6), ...action(7, "completed"),
  ] });
  render(<AgentMessageStream agent={agent} api={api} workbenchId="w" goalId="g" runId="r"
    faces={{agent:<span>成员头像</span>,joi:<span>Joi 头像</span>}} />);
  await screen.findByText("输出 1");
  const [first, last] = screen.getByRole("log").querySelectorAll("summary");
  if (!first || !last) throw new Error("Missing two tool summaries");
  expect(first).toHaveTextContent("执行命令");
  expect(first).toHaveTextContent("2 次");
  expect(first).toHaveTextContent("1 次失败");
  expect(first).not.toHaveTextContent("node");
  expect(last).toHaveTextContent("执行命令");
  expect(last).not.toHaveTextContent(/最近|共 1 次|成功 1|node/u);
  fireEvent.click(first);
  expect(first.parentElement?.querySelectorAll("li")).toHaveLength(2);
  expect(first.parentElement).toHaveTextContent("node ./prepare-sample.js");
  expect(first.parentElement).toHaveTextContent("处理完毕");
  expect(last.parentElement).not.toHaveAttribute("open");
});
