// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DigitalLifeApi, ApiError } from "../../src/renderer/api";
import { ConversationPage } from "../../src/renderer/ConversationPage";
import { ArchivePage } from "../../src/renderer/ArchivePage";
import { ConversationHistoryRow } from "../../src/renderer/ConversationHistoryRow";
import type { ConversationDto } from "../../src/shared/conversations";

const chat: ConversationDto = { conversationId: "chat",workbenchId: "wb",title: "讨论设计",updatedAt: "2026-11-11T08:00:00Z",turns: [] };
function setup() {
  const api = new DigitalLifeApi("",true);
  const workbenches = vi.spyOn(api,"listWorkbenches").mockResolvedValue({ items: [{ workbenchId: "wb",name: "设计项目",scopeSummary: "Design",updatedAt: chat.updatedAt }] });
  const list = vi.spyOn(api,"listConversations").mockResolvedValue({ items: [chat] });
  const get = vi.spyOn(api,"getConversation").mockResolvedValue(chat);
  vi.spyOn(api,"listPartners").mockResolvedValue({ items: [] });
  vi.spyOn(api,"listModelSources").mockResolvedValue({ items: [] });
  vi.spyOn(api,"conversationInheritance").mockResolvedValue({ memoryCount: 0,evolutionRevisionId: null });
  const request = vi.spyOn(api,"request").mockResolvedValue({ items: [] });
  const archive = vi.spyOn(api,"archiveConversation").mockResolvedValue({ changed: true });
  const restore = vi.spyOn(api,"restoreConversation").mockResolvedValue({ changed: true });
  const remove = vi.spyOn(api,"deleteConversation").mockResolvedValue({ changed: true });
  return { api,list,workbenches,get,request,archive,restore,remove };
}

it("CHAT-49 reorders workbenches and their conversations, keeps ownership, and restores the saved order", async () => {
  const { api,list,workbenches } = setup();
  const second = { ...chat,conversationId: "second",title: "讨论文案" };
  const third = { ...chat,conversationId: "third",title: "讨论发布",workbenchId: "ops" };
  const added = { ...chat,conversationId: "added",title: "讨论评审" };
  workbenches.mockResolvedValue({ items: [
    { workbenchId: "wb",name: "设计项目",scopeSummary: "Design",updatedAt: chat.updatedAt },
    { workbenchId: "ops",name: "运营项目",scopeSummary: "Operations",updatedAt: chat.updatedAt },
  ] });
  list.mockResolvedValue({ items: [chat,second,third] });
  const history = () => {
    const sidebar = screen.getByRole("heading",{ name: "对话" }).closest("aside");
    if (sidebar === null) throw new Error("Missing conversation sidebar");
    return sidebar;
  };
  const order = () => [...history().querySelectorAll("summary span,.chat-history-open span")].map(item => item.textContent);
  const drag = (source: HTMLElement,target: HTMLElement) => {
    const dataTransfer = { setData: vi.fn(),effectAllowed: "none",dropEffect: "none" };
    expect(source).toHaveAttribute("draggable","true");
    fireEvent.dragStart(source,{ dataTransfer });
    const accepted = !fireEvent.dragOver(target,{ dataTransfer });
    fireEvent.drop(target,{ dataTransfer });
    fireEvent.dragEnd(source,{ dataTransfer });
    return accepted;
  };
  localStorage.clear();
  try {
    const view = render(<ConversationPage api={api} />);
    fireEvent.click(await screen.findByRole("button",{ name: chat.title }));
    await screen.findByText("设计项目 · 对话");
    const row = (title: string) => within(history()).getByRole("button",{ name: title });
    const design = within(history()).getByText("设计项目").closest("summary");
    const operations = within(history()).getByText("运营项目").closest("summary");
    if (design === null || operations === null) throw new Error("Missing workbench headers");
    expect(drag(row(chat.title),row(third.title))).toBe(false);
    expect(drag(row(second.title),row(chat.title))).toBe(true);
    expect(drag(design,operations)).toBe(true);
    expect(order()).toEqual(["运营项目",third.title,"设计项目",second.title,chat.title]);
    expect(row(chat.title)).toHaveAttribute("aria-current","page");
    view.unmount();

    list.mockResolvedValue({ items: [added,chat,third,second] });
    render(<ConversationPage api={api} />);
    await within(history()).findByRole("button",{ name: added.title });
    expect(order()).toEqual(["运营项目",third.title,"设计项目",second.title,chat.title,added.title]);

    fireEvent.change(within(history()).getByRole("textbox",{ name: "搜索对话…" }),{ target: { value: "讨论文案" } });
    expect(order()).toEqual(["设计项目",second.title]);
    fireEvent.change(within(history()).getByRole("textbox",{ name: "搜索对话…" }),{ target: { value: "" } });
    row(second.title).focus();
    fireEvent.keyDown(row(second.title),{ key: "ArrowDown",altKey: true });
    expect(order()).toEqual(["运营项目",third.title,"设计项目",chat.title,second.title,added.title]);
    expect(row(second.title)).toHaveFocus();
  } finally {
    localStorage.clear();
  }
});

it("CHAT-44 renames selected history, updates search and restores the title without losing the draft",async () => {
  const { api,list,get,request } = setup();
  const renamed = { ...chat,title: "新的项目讨论" };
  const view = render(<ConversationPage api={api} onSettings={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button",{ name: "讨论设计" }));
  await screen.findByText("设计项目 · 对话");
  fireEvent.change(screen.getByRole("textbox",{ name: "消息" }),{ target: { value: "未发送的草稿" } });
  fireEvent.click(screen.getByRole("button",{ name: "对话操作 讨论设计" }));
  fireEvent.click(screen.getByRole("menuitem",{ name: "重命名" }));
  const dialog = screen.getByRole("dialog",{ name: "重命名对话" });
  const title = within(dialog).getByRole("textbox",{ name: "对话标题" });
  expect(title).toHaveFocus();expect(title).toHaveValue("讨论设计");
  expect((title as HTMLInputElement).selectionEnd).toBe(4);
  fireEvent.change(title,{ target: { value: "  新的项目讨论  " } });
  request.mockResolvedValueOnce(renamed);list.mockResolvedValue({ items: [renamed] });get.mockResolvedValue(renamed);
  const form = title.closest("form");if (form === null) throw new Error("Missing rename form");
  fireEvent.submit(form);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(request).toHaveBeenCalledWith("/api/v1/conversations/chat/title",{ method: "PUT",body: { title: "新的项目讨论" } });
  expect(screen.getByRole("button",{ name: "新的项目讨论" })).toBeInTheDocument();
  expect(screen.getByText("新的项目讨论",{ selector: ".conversation-topbar strong" })).toBeInTheDocument();
  expect(screen.getByRole("textbox",{ name: "消息" })).toHaveValue("未发送的草稿");
  fireEvent.change(screen.getByRole("textbox",{ name: "搜索对话…" }),{ target: { value: "新的项目" } });
  expect(screen.getByRole("button",{ name: "新的项目讨论" })).toBeInTheDocument();
  view.unmount();render(<ConversationPage api={api} onSettings={vi.fn()} />);
  await screen.findByText("新的项目讨论",{ selector: ".conversation-topbar strong" });
});

it("CHAT-44 validates titles and cancels with restored focus without saving",async () => {
  const { api,request } = setup();render(<ConversationPage api={api} onSettings={vi.fn()} />);
  const trigger = await screen.findByRole("button",{ name: "对话操作 讨论设计" });
  fireEvent.click(trigger);fireEvent.click(screen.getByRole("menuitem",{ name: "重命名" }));
  const dialog = screen.getByRole("dialog"),title = within(dialog).getByRole("textbox",{ name: "对话标题" }),save = within(dialog).getByRole("button",{ name: "保存" });
  const form = title.closest("form");if (form === null) throw new Error("Missing rename form");
  expect(title).toHaveAttribute("maxlength","80");
  for (const value of ["   ","a".repeat(81)]) {
    fireEvent.change(title,{ target: { value } });expect(save).toBeDisabled();expect(within(dialog).getByRole("alert")).toBeInTheDocument();
    fireEvent.submit(form);
  }
  fireEvent.keyDown(document,{ key: "Escape" });expect(screen.queryByRole("dialog")).not.toBeInTheDocument();expect(trigger).toHaveFocus();
  fireEvent.click(trigger);fireEvent.click(screen.getByRole("menuitem",{ name: "重命名" }));
  expect(screen.getByRole("textbox",{ name: "对话标题" })).toHaveValue("讨论设计");
  fireEvent.click(screen.getByRole("button",{ name: "取消" }));
  expect(request.mock.calls.some(([path]) => path.endsWith("/title"))).toBe(false);
});

it("CHAT-44 keeps an edited title after failure and blocks dismissal while retrying",async () => {
  const { api,request } = setup();render(<ConversationPage api={api} onSettings={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button",{ name: "对话操作 讨论设计" }));fireEvent.click(screen.getByRole("menuitem",{ name: "重命名" }));
  const dialog = screen.getByRole("dialog"),title = within(dialog).getByRole("textbox",{ name: "对话标题" }),save = within(dialog).getByRole("button",{ name: "保存" });
  fireEvent.change(title,{ target: { value: "保留的标题" } });
  request.mockRejectedValueOnce(new ApiError("fixture_failed","Unavailable",503));fireEvent.click(save);
  await within(dialog).findByRole("alert");expect(title).toHaveValue("保留的标题");expect(screen.getByRole("button",{ name: "讨论设计" })).toBeInTheDocument();
  let complete: ((value: ConversationDto) => void) | undefined;
  request.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));fireEvent.click(save);
  expect(save).toBeDisabled();expect(title).toBeDisabled();fireEvent.keyDown(document,{ key: "Escape" });expect(dialog).toBeInTheDocument();
  await act(async () => { complete?.({ ...chat,title: "保留的标题" });await Promise.resolve(); });
  await screen.findByRole("button",{ name: "保留的标题" });expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByText("新建对话",{ selector: ".conversation-topbar strong" })).toBeInTheDocument();
});

it("CHAT-13 shows compact titles and a focus tooltip, archives the selected conversation and clears its composer", async () => {
  const { api,list,archive } = setup();
  const view = render(<ConversationPage api={api} onSettings={vi.fn()} />);
  const row = await screen.findByRole("button",{ name: "讨论设计" });
  expect(screen.queryByText("和 AI 一起，把事情做好")).not.toBeInTheDocument();
  expect(row.querySelector("small")).toBeNull();
  fireEvent.focus(row);
  const tooltip = screen.getByRole("tooltip");
  expect(tooltip).toHaveTextContent("讨论设计");expect(tooltip).toHaveTextContent("设计项目");expect(tooltip).toHaveTextContent("2026");
  fireEvent.keyDown(row,{ key: "Escape" });expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  fireEvent.click(row);await waitFor(() => expect(screen.getByText("设计项目 · 对话")).toBeInTheDocument());
  fireEvent.click(screen.getByRole("button",{ name: "对话操作 讨论设计" }));
  list.mockResolvedValue({ items: [] });fireEvent.click(screen.getByRole("menuitem",{ name: "归档" }));
  await waitFor(() => expect(archive).toHaveBeenCalledWith("chat"));
  await screen.findByText("今天想一起做点什么？");
  expect(screen.queryByRole("button",{ name: "讨论设计" })).not.toBeInTheDocument();
  view.unmount();render(<ConversationPage api={api} onSettings={vi.fn()} />);
  await screen.findByText("今天想一起做点什么？");
});

it("CHAT-14 searches, reads and restores archived conversations without starting execution", async () => {
  const { api,list,restore } = setup();
  list.mockResolvedValue({ items: [{ ...chat,archivedAt: chat.updatedAt }] });
  vi.spyOn(api,"joiHomeFeed").mockReturnValue(new Promise(() => undefined));
  vi.spyOn(api,"joiSnapshot").mockReturnValue(new Promise(() => undefined));
  render(<ArchivePage api={api} />);
  fireEvent.click(screen.getByRole("tab",{ name: "对话" }));
  await screen.findByRole("button",{ name: "讨论设计" });expect(list).toHaveBeenCalledWith(true);
  fireEvent.change(screen.getByRole("searchbox",{ name: "搜索归档对话…" }),{ target: { value: "不存在" } });
  expect(screen.queryByRole("button",{ name: "讨论设计" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox",{ name: "搜索归档对话…" }),{ target: { value: "设计项目" } });
  fireEvent.click(screen.getByRole("button",{ name: "讨论设计" }));
  const dialog = await screen.findByRole("dialog",{ name: "讨论设计" });expect(within(dialog).getByText("设计项目")).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button",{ name: "关闭" }));
  list.mockResolvedValue({ items: [] });fireEvent.click(screen.getByRole("button",{ name: "恢复" }));
  await waitFor(() => expect(restore).toHaveBeenCalledWith("chat"));await waitFor(() => expect(screen.queryByRole("button",{ name: "讨论设计" })).not.toBeInTheDocument());
});

it("CHAT-14 confirms deletion, keeps the row on failure and allows retry", async () => {
  const { api,list,remove } = setup();remove.mockRejectedValueOnce(new ApiError("fixture_failed","请重试",503));
  vi.spyOn(api,"joiHomeFeed").mockReturnValue(new Promise(() => undefined));
  vi.spyOn(api,"joiSnapshot").mockReturnValue(new Promise(() => undefined));
  render(<ArchivePage api={api} />);fireEvent.click(screen.getByRole("tab",{ name: "对话" }));
  fireEvent.click(await screen.findByRole("button",{ name: "删除" }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button",{ name: "取消" }));expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{ name: "删除" }));fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button",{ name: "删除" }));
  await screen.findByRole("alert");expect(screen.getByRole("button",{ name: "讨论设计" })).toBeInTheDocument();
  list.mockResolvedValue({ items: [] });fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button",{ name: "删除" }));
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
});

it("CHAT-13 disables archive/delete while a conversation is active", async () => {
  const { api,list,remove } = setup();list.mockResolvedValue({ items: [{ ...chat,canArchive: false }] });
  render(<ConversationPage api={api} onSettings={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button",{ name: "对话操作 讨论设计" }));
  expect(screen.getByRole("menuitem",{ name: "归档" })).toBeDisabled();expect(screen.getByRole("menuitem",{ name: "删除" })).toBeDisabled();
  expect(screen.getByRole("menuitem",{ name: "重命名" })).toBeEnabled();
  fireEvent.keyDown(document,{ key: "Escape" });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();expect(screen.getByRole("button",{ name: "对话操作 讨论设计" })).toHaveFocus();
  expect(remove).not.toHaveBeenCalled();
});

it("CHAT-14 retries unavailable archives, opens a formatted transcript with an unknown workbench, and recovers a failed restore", async () => {
  const { api,list,get,restore } = setup();
  list.mockRejectedValueOnce(new Error("Unavailable"));
  vi.spyOn(api,"listWorkbenches").mockResolvedValue({ items: [] });
  get.mockResolvedValue({ ...chat,turns: [{ turnId: "turn",text: "Question",createdAt: chat.updatedAt,status: "COMPLETED",config: { partnerId: "joi-chat",partnerName: "joi",networkId: "net",networkName: "Network",modelName: "Model",skills: [],attachmentIds: [] },artifacts: [],entries: [
    { entryId: "answer",sequence: 1,createdAt: chat.updatedAt,kind: "MARKDOWN",role: "AGENT",text: "## Saved answer" },
    { entryId: "tool",sequence: 2,createdAt: chat.updatedAt,kind: "TOOL_CALL",role: "TOOL",toolName: "read" },
    { entryId: "thinking",sequence: 3,createdAt: chat.updatedAt,kind: "ACTIVITY",role: "SYSTEM",activity: { type: "THINKING",thinking: { phaseId: "phase",state: "COMPLETED",summary: "Saved public summary" } } },
    { entryId: "error",sequence: 4,createdAt: chat.updatedAt,kind: "ERROR",role: "SYSTEM" },
    { entryId: "steering:supplement",sequence: 5,createdAt: chat.updatedAt,kind: "MARKDOWN",role: "USER",steeringTurnId: "supplement",text: "Saved guidance" },
    { entryId: "later",sequence: 6,createdAt: chat.updatedAt,kind: "MARKDOWN",role: "AGENT",text: "Later reply" },
  ] },{ turnId: "supplement",steeringParentTurnId: "turn",text: "Saved guidance",createdAt: chat.updatedAt,status: "COMPLETED",config: { partnerId: "joi-chat",partnerName: "joi",networkId: "net",networkName: "Network",modelName: "Model",skills: [],attachmentIds: [] },artifacts: [],entries: [] }] });
  vi.spyOn(api,"joiHomeFeed").mockReturnValue(new Promise(() => undefined));vi.spyOn(api,"joiSnapshot").mockReturnValue(new Promise(() => undefined));
  render(<ArchivePage api={api} />);
  const tabs = screen.getByRole("tablist");fireEvent.keyDown(tabs,{ key: "End" });expect(screen.getByRole("tab",{ name: "对话" })).toHaveFocus();
  await screen.findByRole("alert");fireEvent.click(screen.getByRole("button",{ name: "重试" }));
  fireEvent.click(await screen.findByRole("button",{ name: "讨论设计" }));
  const dialog = await screen.findByRole("dialog");expect(within(dialog).getByRole("heading",{ name: "Saved answer" })).toBeInTheDocument();expect(within(dialog).getByText("wb")).toBeInTheDocument();expect(within(dialog).queryByText("read")).not.toBeInTheDocument();
  const guidance = within(dialog).getByText("Saved guidance");
  expect(guidance.closest(".chat-user")).not.toBeNull();
  expect(guidance.compareDocumentPosition(within(dialog).getByText("Later reply")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await waitFor(() => expect(within(dialog).getByRole("button",{ name: "关闭" })).toHaveFocus());
  fireEvent.click(within(dialog).getByText("思考完成",{ selector: ".chat-activity-brief" }));expect(within(dialog).getByText("Saved public summary")).toBeVisible();
  fireEvent.keyDown(document,{ key: "Escape" });expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  restore.mockRejectedValueOnce(new Error("Unavailable"));fireEvent.click(screen.getByRole("button",{ name: "恢复" }));await screen.findByRole("alert");expect(screen.getByRole("button",{ name: "讨论设计" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{ name: "恢复" }));await waitFor(() => expect(screen.queryByRole("button",{ name: "讨论设计" })).not.toBeInTheDocument());
  fireEvent.keyDown(tabs,{ key: "Home" });expect(screen.getByRole("tab",{ name: "任务" })).toHaveFocus();fireEvent.keyDown(tabs,{ key: "ArrowRight" });expect(screen.getByRole("tab",{ name: "对话" })).toHaveFocus();fireEvent.keyDown(tabs,{ key: "ArrowLeft" });expect(screen.getByRole("tab",{ name: "任务" })).toHaveFocus();
});

it("CHAT-13 supports keyboard menu navigation and dismisses transient metadata when scrolling or clicking outside", () => {
  const archive = vi.fn(),remove = vi.fn(),select = vi.fn();
  render(<ConversationHistoryRow disabled={false} item={chat} onArchive={archive} onDelete={remove} onRename={vi.fn()} onSelect={select} selected workbench="设计项目" />);
  const row = screen.getByRole("button",{ name: "讨论设计" }),trigger = screen.getByRole("button",{ name: "对话操作 讨论设计" });
  fireEvent.mouseEnter(row);expect(screen.getByRole("tooltip")).toBeInTheDocument();fireEvent.mouseLeave(row);expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  fireEvent.focus(row);fireEvent.scroll(window);expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();fireEvent.focus(row);fireEvent.resize(window);expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  fireEvent.click(trigger);expect(screen.getByRole("menuitem",{ name: "重命名" })).toHaveFocus();
  const menu = screen.getByRole("menu");fireEvent.keyDown(menu,{ key: "ArrowDown" });expect(screen.getByRole("menuitem",{ name: "归档" })).toHaveFocus();fireEvent.keyDown(menu,{ key: "ArrowUp" });expect(screen.getByRole("menuitem",{ name: "重命名" })).toHaveFocus();fireEvent.keyDown(menu,{ key: "End" });expect(screen.getByRole("menuitem",{ name: "删除" })).toHaveFocus();fireEvent.keyDown(menu,{ key: "Home" });expect(screen.getByRole("menuitem",{ name: "重命名" })).toHaveFocus();
  fireEvent.keyDown(menu,{ key: "Tab" });expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  fireEvent.click(trigger);fireEvent.pointerDown(document.body);expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  fireEvent.click(trigger);fireEvent.click(screen.getByRole("menuitem",{ name: "删除" }));expect(remove).toHaveBeenCalledOnce();
  fireEvent.click(row);expect(select).toHaveBeenCalledOnce();
});

it("CHAT-13 traps deletion focus, blocks dismissal while pending, and clears deleted selected history", async () => {
  const { api,list,remove } = setup();
  let complete: ((value: { changed: boolean }) => void) | undefined;
  remove.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  render(<ConversationPage api={api} onSettings={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button",{ name: "讨论设计" }));await waitFor(() => expect(screen.queryByRole("button",{ name: "工作台" })).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole("button",{ name: "对话操作 讨论设计" }));fireEvent.click(screen.getByRole("menuitem",{ name: "删除" }));
  const dialog = screen.getByRole("alertdialog"),cancel = within(dialog).getByRole("button",{ name: "取消" }),confirm = within(dialog).getByRole("button",{ name: "删除" });
  expect(cancel).toHaveFocus();fireEvent.keyDown(document,{ key: "Tab",shiftKey: true });expect(confirm).toHaveFocus();fireEvent.keyDown(document,{ key: "Tab" });expect(cancel).toHaveFocus();
  fireEvent.click(confirm);expect(confirm).toBeDisabled();fireEvent.keyDown(document,{ key: "Escape" });expect(screen.getByRole("alertdialog")).toBeInTheDocument();fireEvent.keyDown(document,{ key: "Tab" });expect(dialog).toHaveFocus();
  list.mockResolvedValue({ items: [] });await act(async () => { complete?.({ changed: true });await Promise.resolve(); });await screen.findByText("今天想一起做点什么？");expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();expect(screen.queryByRole("button",{ name: "讨论设计" })).not.toBeInTheDocument();
});

it.each(["archived","deleted"])("CHAT-14 does not restore a remembered %s conversation into an editable composer", async state => {
  const { api,list,get } = setup();
  const view = render(<ConversationPage api={api} onSettings={vi.fn()} />);fireEvent.click(await screen.findByRole("button",{ name: "讨论设计" }));await waitFor(() => expect(screen.queryByRole("button",{ name: "工作台" })).not.toBeInTheDocument());view.unmount();
  list.mockResolvedValue({ items: [] });
  if (state === "archived") get.mockResolvedValue({ ...chat,archivedAt: chat.updatedAt });else get.mockRejectedValue(new ApiError("conversation_not_found","Unavailable",404));
  render(<ConversationPage api={api} onSettings={vi.fn()} />);await screen.findByText("今天想一起做点什么？");await waitFor(() => expect(screen.getByRole("button",{ name: "工作台" })).toBeEnabled());expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
