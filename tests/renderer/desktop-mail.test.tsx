// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterDeletion } from "../../src/renderer/desktop-cache";
import { ConsoleApp } from "../../src/renderer/Console";
import type { MailboxDto, MailLetter, MailTask } from "../../src/shared/mailbox";
import { fixture, goal, group, now } from "./desktop-fixture";

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const input = () => screen.getByRole("textbox", { name: "输入消息" });
const research = { ...group, workbenchId: "research", name: "读者研究" };
const letter: MailLetter = {
  id: "m1",
  from: "weekly",
  to: "research",
  at: now,
  phase: "done",
  archived: false,
  body: "周五几点发布？",
  subject: "确认发布时间",
  sourceIds: [],
  replyIds: [],
  files: [],
};

function setup() {
  const app = fixture();
  app.data.groups.push(research);
  app.data.mail = { signals: { research: "done", weekly: "pending" }, cards: [] };
  const read = vi.spyOn(app.api, "mailbox").mockImplementation(
    (owner): Promise<MailboxDto> =>
      Promise.resolve({
        owner,
        drafts: [],
        letters: owner === "joi" ? [] : [letter],
      }),
  );
  const write = vi.spyOn(app.api, "writeMail").mockResolvedValue(undefined);
  return { ...app, read, write };
}
describe("J29–J32 mailbox in the desktop shell", () => {
  async function openInbox(api: ReturnType<typeof setup>["api"]) {
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开读者研究的邮箱" }));
    const dialog = await screen.findByRole("dialog", { name: "邮箱" });
    const box = within(dialog);
    const click = (name: string | RegExp) => fireEvent.click(box.getByRole("button", { name }));
    return { dialog, box, click };
  }
  it("J29 AC-57 exports only the selected mail body and keeps the thread open on Escape", async () => {
    const { api, read, write } = setup();
    const original = { ...letter, body: "## 原信\n\n**正文**  \n", replyIds: ["m2"], files: ["note.txt"] };
    const reply = { ...letter, id: "m2", subject: "Re: 确认", from: "research", to: "weekly", sourceIds: ["m1"], body: "## 回信\n\n周五。" };
    read.mockResolvedValue({ owner: "research", drafts: [], letters: [original, reply] });
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    const digest = vi.fn().mockResolvedValue(new Uint8Array([14]).buffer);
    Object.defineProperty(globalThis.crypto, "subtle", { configurable: true, value: { digest } });
    const request = vi.spyOn(api, "request").mockResolvedValue({ status: "completed", count: 1, exportId: "file" });
    const { box, click } = await openInbox(api);
    await box.findByRole("heading", { name: "原信" });
    const toggle = box.getByRole("button", { name: "导出全文" });
    expect(toggle.closest(".mail-tools")).not.toBeNull();
    fireEvent.click(toggle);
    expect(box.getAllByRole("menuitem").map(b => b.textContent)).toEqual(["复制全文", "导出 MD", "导出 PDF", "导出 PNG"]);
    fireEvent.keyDown(box.getByRole("menu"), { key: "Escape" });
    expect(box.queryByRole("menu")).toBeNull();
    expect(toggle).toHaveFocus();
    click("导出全文");
    fireEvent.click(box.getByRole("menuitem", { name: "复制全文" }));
    await box.findByText("已复制全文");
    expect(copy).toHaveBeenCalledExactlyOnceWith(original.body);
    expect(write).not.toHaveBeenCalled();
    click("查看回信");
    await box.findByRole("heading", { name: reply.subject });
    expect(box.queryByText("已复制全文")).toBeNull();
    for (const format of ["md", "pdf", "png"]) {
      click("导出全文");
      fireEvent.click(box.getByRole("menuitem", { name: "导出 " + format.toUpperCase() }));
      await box.findByText("已保存 1 个文件");
      expect(digest).toHaveBeenLastCalledWith("SHA-256", new TextEncoder().encode(reply.body));
      const idempotencyKey = request.mock.calls.at(-1)?.[1]?.body?.idempotencyKey;
      expect(idempotencyKey).toBeTruthy();
      expect(request).toHaveBeenLastCalledWith("/api/v1/result-exports", {
        method: "POST", body: { mailId: reply.id, mailOwner: "research", format, digest: "0e", idempotencyKey },
      });
    }
    fireEvent.click(box.getByRole("heading", { name: reply.subject }));
    expect(box.queryByText("已保存 1 个文件")).toBeNull();
    click("写邮件");
    await box.findByLabelText("邮件正文");
    expect(box.queryByRole("button", { name: "导出全文" })).toBeNull();
  });
  it("J29 clamps drag, corner resizing and restoring the mailbox to the viewport", async () => {
    const { api } = setup();
    const { dialog, box } = await openInbox(api);
    await box.findByRole("heading", { name: letter.subject });
    const caption = box.getByText("邮箱");
    const drag = (node: HTMLElement, x: number, y: number) => {
      const handle = node === caption ? node.parentElement : node;
      if (!handle) throw Error("Missing handle");
      handle.setPointerCapture = vi.fn();
      const point = { button: 0, pointerId: 2, clientX: 100, clientY: 100 };
      fireEvent.pointerDown(node, point);
      expect(dialog).toHaveClass("mail-dragging");
      fireEvent.pointerMove(dialog, { ...point, pointerId: 3, clientX: 999 });
      fireEvent.pointerMove(dialog, { ...point, clientX: 100 + x, clientY: 100 + y });
      fireEvent.pointerUp(dialog, point);
      expect(dialog).not.toHaveClass("mail-dragging");
    };
    drag(caption, -1000, -1000);
    expect(dialog.style.left).toBe("0px");
    expect(dialog.style.top).toBe("0px");
    const edge = (name: string) => {
      const handle = dialog.querySelector<HTMLElement>('[data-edge="' + name + '"]');
      if (!handle) throw Error("Missing edge");
      return handle;
    };
    drag(edge("se"), -2000, -2000);
    expect(dialog.style.width).toBe("320px");
    expect(dialog.style.height).toBe("360px");
    drag(edge("se"), 230, 200);
    drag(edge("nw"), 30, 20);
    expect(dialog.style.width).toBe("520px");
    expect(dialog.style.height).toBe("540px");
    fireEvent.doubleClick(caption);
    drag(caption, 1, 1);
    expect(dialog).toHaveClass("maximized");
    drag(caption, 40, 40);
    expect(dialog).not.toHaveClass("maximized");
    expect(dialog.style.width).toBe("520px");
    fireEvent.mouseDown(dialog, { clientX: 0, clientY: 0 });
    expect(dialog).toBeInTheDocument();
    fireEvent.mouseDown(dialog, { clientX: 42 });
    expect(dialog).not.toBeInTheDocument();
  });
  it("J29 preserves composition while handling narrow layout, keyboard back and native cancel", async () => {
    vi.stubGlobal("innerWidth", 600);
    try {
      const { api } = setup();
      const { dialog, box, click } = await openInbox(api);
      await box.findByRole("heading", { name: letter.subject });
      expect(dialog.style.width).toBe("580px");
      click("写邮件");
      fireEvent.keyDown(dialog, { key: "Escape", isComposing: true });
      expect(box.getByLabelText("邮件正文")).toBeInTheDocument();
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(box.queryByLabelText("邮件正文")).toBeNull();
      vi.stubGlobal("innerWidth", 1440);
      fireEvent(window, new Event("resize"));
      for (const [name, max] of [
        ["调整邮箱导航宽度", 320],
        ["调整邮件列表宽度", 520],
      ] as const) {
        const splitter = box.getByRole("separator", { name });
        fireEvent.keyDown(splitter, { key: "End" });
        expect(splitter).toHaveAttribute("aria-valuenow", String(max));
        fireEvent.doubleClick(splitter);
        expect(splitter).not.toHaveAttribute("aria-valuenow", String(max));
      }
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
      expect(dialog).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("J29 restores a letter while the desktop is still refreshing after archive", async () => {
    const { api, read, write, desktop, data } = setup();
    let archived = false;
    read.mockImplementation((owner) => Promise.resolve({ owner, letters: [{ ...letter, archived }], drafts: [] }));
    write.mockImplementation((command) => {
      if (command.action === "archive") archived = command.archived;
      return Promise.resolve(undefined);
    });
    const { box, click } = await openInbox(api);
    await box.findByRole("heading", { name: letter.subject });
    const refresh = Promise.withResolvers<typeof data>();
    desktop.mockReturnValueOnce(refresh.promise);
    click("归档");
    await waitFor(() => expect(box.queryByRole("heading", { name: letter.subject })).toBeNull());
    click(/已归档/);
    click("移回");
    click(/收件箱/);
    refresh.resolve(structuredClone(data));
    expect(await box.findByRole("button", { name: "回复" })).toBeEnabled();
    expect(write.mock.calls.map(([command]) => command)).toEqual(
      [true, false].map((archived) => ({ action: "archive", owner: "research", id: letter.id, archived })),
    );
    expect(box.getByRole("button", { name: /收件箱/ })).toHaveAttribute("aria-current", "page");
    expect(box.getByRole("heading", { name: letter.subject })).toBeVisible();
  });
  it("J29 retries a failed read, searches by name, and archives then restores the selected letter", async () => {
    const { api, read, write } = setup();
    read.mockRejectedValueOnce(new Error("offline"));
    const { box, click } = await openInbox(api);
    expect(await box.findByRole("alert")).toHaveTextContent("暂时无法读取邮箱");
    click("重试");
    await box.findByRole("heading", { name: letter.subject });
    const filter = box.getByLabelText("搜索邮件");
    fireEvent.change(filter, { target: { value: "not found" } });
    expect(box.getByText("没有匹配的邮件")).toBeVisible();
    fireEvent.change(filter, { target: { value: " 灵感 " } });
    expect(box.getByRole("heading", { name: letter.subject })).toBeVisible();
    read.mockResolvedValue({ owner: "research", letters: [{ ...letter, archived: true }], drafts: [] });
    click("归档");
    await box.findByText("没有匹配的邮件");
    click(/已归档/);
    expect(filter).toHaveValue("");
    click("移回");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls.map(([command]) => command)).toEqual(
      [true, false].map((archived) => ({ action: "archive", id: letter.id, owner: "research", archived })),
    );
  });
  it("J29 keeps replies linked through autosave, explicit save and discard", async () => {
    const { api, write, read } = setup();
    const { box, click } = await openInbox(api);
    await box.findByRole("heading", { name: letter.subject });
    click("回复");
    expect(box.getByLabelText("收件人")).toBeDisabled();
    expect(box.getByLabelText("主题")).toHaveValue("回复：" + letter.subject);
    fireEvent.change(box.getByLabelText("邮件正文"), { target: { value: "Friday" } });
    await box.findByText("已存草稿", {}, { timeout: 4000 });
    const saved = write.mock.calls[0]?.[0];
    if (saved?.action !== "draft") throw Error("Expected draft");
    expect(saved).toMatchObject({ replyTo: letter.id, to: letter.from, body: "Friday" });
    read.mockResolvedValue({ owner: "research", letters: [letter], drafts: [{ ...saved, at: now }] });
    click("存草稿");
    fireEvent.click(await box.findByText(saved.subject));
    expect(box.getByLabelText("邮件正文")).toHaveValue("Friday");
    click("丢弃");
    await waitFor(() => expect(write).toHaveBeenLastCalledWith({ action: "discard", owner: "research", id: saved.id }));
    expect(box.queryByLabelText("邮件正文")).toBeNull();
  });
  it("J29 follows related originals across folders and switches to the recipient's inbox", async () => {
    const { api, read, write } = setup();
    const original = {
      ...letter,
      id: "a",
      from: "research",
      to: "weekly",
      files: ["notes.md"],
      replyIds: ["missing", "b"],
    };
    const reply = { ...letter, id: "b", subject: "Re:", sourceIds: ["a"], body: "**answer**" };
    read.mockImplementation((owner) => Promise.resolve({ owner, letters: [original, reply], drafts: [] }));
    const { box, click } = await openInbox(api);
    await box.findByRole("heading", { name: reply.subject });
    click(/确认发布时间/);
    expect(box.getByText("notes.md")).toBeVisible();
    expect(box.getByText("answer", { selector: "strong" })).toBeVisible();
    click("查看回信");
    expect(box.getByRole("heading", { name: "Re:" })).toBeVisible();
    await waitFor(() => expect(write).toHaveBeenCalledWith({ action: "read", owner: "research", id: "b" }));
    click(/发件箱/);
    click("切换到灵感周刊的收件箱");
    await waitFor(() => expect(write).toHaveBeenCalledWith({ action: "read", owner: "weekly", id: "a" }));
    fireEvent.change(screen.getByLabelText("切换邮箱"), { target: { value: "joi" } });
    await waitFor(() => expect(read).toHaveBeenCalledWith("joi"));
  });
  it("J30 retries a failed dispatch without creating another letter", async () => {
    const { api, read, write } = setup();
    read.mockResolvedValue({
      owner: "research",
      nextCheckAt: new Date(Date.now() + 30000).toISOString(),
      letters: [{ ...letter, phase: "pending", reason: "dispatch" }],
      drafts: [],
    });
    const { box, click } = await openInbox(api);
    await box.findByText(/暂时无法创建任务/);
    click("重试");
    await waitFor(() => expect(write).toHaveBeenCalledWith({ action: "retry", owner: "research", id: letter.id }));
    expect(write).toHaveBeenCalledTimes(1);
  });
  it("J29 rejects an oversized upload and allows saving again after a write failure", async () => {
    const { api, write } = setup();
    vi.spyOn(api, "uploadJoiAttachment").mockResolvedValue({
      attachmentId: "bad",
      filename: "big",
      size: 8388609,
      mimeType: "image/png",
      createdAt: now,
    });
    const { box, click } = await openInbox(api);
    await box.findByRole("heading", { name: letter.subject });
    click("写邮件");
    click("发送邮件");
    expect(box.getByRole("alert")).toHaveTextContent("请选择收件人");
    fireEvent.paste(box.getByLabelText("邮件正文"), { clipboardData: { files: [new File(["x"], "x.png")] } });
    await box.findByText(/附件合计不能超过/);
    expect(box.queryByText("big")).toBeNull();
    write.mockRejectedValueOnce(new Error("offline"));
    fireEvent.change(box.getByLabelText("邮件正文"), { target: { value: "keep" } });
    click("返回列表");
    await box.findByText(/操作未完成/);
    expect(box.getByLabelText("邮件正文")).toHaveValue("keep");
    click("返回列表");
    await waitFor(() => expect(box.queryByLabelText("邮件正文")).toBeNull());
    expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ action: "draft", body: "keep" }));
  });
  it("opens a different room's inbox without changing the active conversation or marking a passive preview", async () => {
    const { api, write } = setup();
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.change(input(), { target: { value: "未发送草稿" } });
    const shortcut = screen.getByRole("button", { name: "打开读者研究的邮箱" });
    expect(shortcut.querySelector(".mail-dot")).toBeNull();
    expect(document.querySelector("header .mail-entry .mail-dot.pending")).not.toBeNull();
    fireEvent.click(shortcut);
    const box = await screen.findByRole("dialog", { name: "邮箱" });
    expect(await within(box).findByRole("heading", { name: "确认发布时间" })).toBeVisible();
    expect(write).not.toHaveBeenCalled();
    expect(box.querySelectorAll(".mail-grip")).toHaveLength(8);
    press("最大化邮箱");
    expect(box).toHaveClass("maximized");
    press("还原邮箱");
    expect(box).not.toHaveClass("maximized");
    fireEvent.click(within(box).getByRole("button", { name: /确认发布时间/u }));
    await waitFor(() => expect(write).toHaveBeenCalledWith({ action: "read", owner: "research", id: "m1" }));
    press("关闭邮箱");
    expect(input()).toHaveValue("未发送草稿");
    expect(screen.getByRole("button", { name: "灵感周刊" })).toHaveAttribute("aria-current", "page");
  });

  it("shows the key label for incoming external mail and no pending notice once Joi has answered", async () => {
    const { api, read } = setup();
    const source = { ...letter, from: "writer:one", to: "joi", external: "Studio", replyIds: ["m2"] };
    const reply = { ...letter, from: "joi", to: "writer:one", id: "m2", sourceIds: ["m1"], body: "已发布。", external: "Studio" };
    read.mockResolvedValue({ owner: "joi", drafts: [], letters: [source, reply] });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开Joi的邮箱" }));
    const box = await screen.findByRole("dialog", { name: "邮箱" });
    expect(await within(box).findByText("已发布。")).toBeVisible();
    expect(within(box).getAllByText(/Studio/u).length).toBeGreaterThan(1);
    expect(box).toHaveTextContent("外部来信");
    expect(box.querySelector(".letter-next")).toBeNull();
    expect(box).not.toHaveTextContent("writer:one");
    expect(within(box).queryByRole("button", { name: "回复" })).toBeNull();
  });

  it("renders the incoming Markdown body and restores draft files for sending", async () => {
    const { api, read, write } = setup();
    const attachment = { filename: "brief.md", attachmentId: "file-1", size: 4 };
    read.mockResolvedValue({
      owner: "research",
      letters: [{ ...letter, body: "## 安排\n\n**周五**" }],
      drafts: [{ id: "d", from: "research", to: "weekly", subject: "Brief", body: "Please read", at: now, attachments: [attachment] }],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开读者研究的邮箱" }));
    const box = within(await screen.findByRole("dialog", { name: "邮箱" }));
    expect(await box.findByRole("heading", { name: "安排" })).toBeVisible();
    expect(box.getByText("周五", { selector: "strong" }).tagName).toBe("STRONG");
    expect(document.querySelector(".mail-preview")).toHaveTextContent(/^周五$/u);
    fireEvent.click(box.getByRole("button", { name: /草稿/u }));
    fireEvent.click(await box.findByText("Brief"));
    expect(box.getByText("brief.md")).toBeVisible();
    fireEvent.click(box.getByRole("button", { name: "发送邮件" }));
    await waitFor(() => expect(write).toHaveBeenCalledWith(expect.objectContaining({ action: "send", attachmentIds: ["file-1"] })));
  });
  it("saves pasted files when leaving the composer", async () => {
    const { api, write } = setup();
    const upload = vi.spyOn(api, "uploadJoiAttachment").mockResolvedValue({
      attachmentId: "file-2", filename: "clip.png", size: 4, mimeType: "image/png", createdAt: now,
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开Joi的邮箱" }));
    const box = within(await screen.findByRole("dialog", { name: "邮箱" }));
    fireEvent.click(await box.findByRole("button", { name: "写邮件" }));
    const file = new File(["data"], "clip.png", { type: "image/png" });
    fireEvent.paste(box.getByLabelText("邮件正文"), { clipboardData: { files: [file] } });
    await waitFor(() => expect(upload).toHaveBeenCalledWith(file, "mail"));
    expect(await box.findByText("clip.png")).toBeVisible();
    fireEvent.click(box.getByRole("button", { name: "发件箱" }));
    await waitFor(() => expect(write).toHaveBeenCalledWith(expect.objectContaining({ action: "draft", attachmentIds: ["file-2"] })));
  });

  it("opens Joi's mailbox, saves a draft before switching folders and retains the compose fields when sending fails", async () => {
    const { api, write } = setup();
    render(<ConsoleApp api={api} />);
    await screen.findByRole("button", { name: "灵感周刊" });
    press("打开Joi的邮箱");
    const box = within(await screen.findByRole("dialog", { name: "邮箱" }));
    fireEvent.click(await box.findByRole("button", { name: "写邮件" }));
    fireEvent.change(box.getByLabelText("收件人"), { target: { value: "weekly" } });
    fireEvent.change(box.getByLabelText("主题"), { target: { value: "问卷结果" } });
    fireEvent.change(box.getByLabelText("邮件正文"), { target: { value: "请发给我。" } });
    write.mockImplementation((action) =>
      action.action === "send" ? Promise.reject(Error("Offline")) : Promise.resolve(undefined),
    );
    fireEvent.click(box.getByRole("button", { name: "发送邮件" }));
    expect(await box.findByRole("alert")).toBeVisible();
    expect(box.getByLabelText("邮件正文")).toHaveValue("请发给我。");
    fireEvent.click(box.getByRole("button", { name: "发件箱" }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "draft",
          from: "joi",
          to: "weekly",
          subject: "问卷结果",
          body: "请发给我。",
        }),
      ),
    );
  });

  it("enforces the mail limit when changing a chat draft to a group letter and before uploading more", async () => {
    const { api, write } = setup();
    const upload = vi.spyOn(api, "uploadJoiAttachment").mockResolvedValue({
      attachmentId: "file", filename: "big.txt", size: 8 * 1024 * 1024 + 1, createdAt: now, mimeType: "text/plain",
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    const paste = (file: File) => fireEvent.paste(input(), { clipboardData: { files: [file] } });
    fireEvent.change(input(), { target: { value: "Read" } });
    paste(new File(["ok"], "big.txt"));
    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    press("提及群成员");
    fireEvent.click(within(screen.getByRole("dialog")).getByText("读者研究"));
    press("发送邮件");
    expect(await screen.findByText(/8 MB/u)).toBeVisible();
    expect(write).not.toHaveBeenCalled();
    paste(new File(["abc"], "more.txt"));
    expect(upload).toHaveBeenCalledOnce();
    expect(input()).toHaveValue("Read");
  });

  it("selects another group below the partners, preserves text, and sends a single mini letter instead of a task", async () => {
    const { api, write, data, send, interject } = setup();
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.change(input(), { target: { value: "周五几点发布？" } });
    press("提及群成员");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("其他群聊")).toBeVisible();
    expect(dialog.queryByText("灵感周刊")).toBeNull();
    fireEvent.click(dialog.getByText("读者研究"));
    expect(input()).toHaveValue("周五几点发布？");
    expect(screen.getByText("群邮件 · 回信写入当前任务")).toBeVisible();
    expect(screen.queryByRole("button", { name: "续聊" })).toBeNull();
    write.mockImplementation((command) => {
      if (command.action === "send")
        data.mail?.cards.push({
          id: command.id,
          from: command.from,
          to: command.to,
          at: now,
          preview: command.body,
          goalId: "a",
          phase: "done",
          replies: [{ id: "response", preview: "周五上午十点" }],
        });
      return Promise.resolve(undefined);
    });
    press("发送邮件");
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "send",
          from: "weekly",
          to: "research",
          origin: { goalId: "a" },
          body: "周五几点发布？",
        }),
      ),
    );
    expect(await screen.findByText("已写入任务上下文")).toBeVisible();
    expect(document.querySelectorAll(".mini-letter")).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
    expect(interject).not.toHaveBeenCalled();
  });

  it("recognizes a full-width typed group mention and keeps ambiguous input editable", async () => {
    const { api, data } = setup();
    data.groups.push({ ...research, workbenchId: "a1", name: "重名" }, { ...research, workbenchId: "a2", name: "重名" });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.change(input(), { target: { value: "@重名 统计" } });
    expect(input()).toHaveValue("@重名 统计");
    fireEvent.change(input(), { target: { value: "＠读者研究，统计" } });
    expect(input()).toHaveValue("统计");
    press("取消群邮件");
    expect(input()).toHaveValue("统计");
    expect(screen.getByRole("button", { name: "续聊" })).toBeVisible();
  });

  it("shows task envelopes, keeps the job on × and offers an immediate hide without altering its normal actions", async () => {
    const { api, data, write } = setup();
    const mail: MailTask = {
      goalId: "a",
      title: "采访提纲",
      owner: "weekly",
      workbenchId: "weekly",
      from: "research",
      sourceIds: ["m2"],
      replyId: "answer",
      hideAt: new Date(Date.now() + 300000).toISOString(),
      kept: false,
      hidden: false,
      version: 2,
    };
    if (!data.goals[0]) throw Error("Missing goal");
    data.goals[0].mail = mail;
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    expect(document.querySelector(".flow-tab .mail-task-icon")).not.toBeNull();
    press("取消倒计时，永久保留此任务");
    await waitFor(() => expect(write).toHaveBeenCalledWith({ action: "keep", owner: "weekly", id: "m2" }));
    press("立即隐藏");
    await waitFor(() => expect(write).toHaveBeenCalledWith({ action: "hide", owner: "weekly", id: "m2" }));
  });

  it("refreshes an open reader without navigating or losing text, and accepts a new address for a retired recipient", async () => {
    const { api, read, data, write } = setup();
    const draft = { id: "retired", from: "weekly", to: "gone", subject: "确认时间", body: "下周三", replyTo: "old", at: now };
    const inbox = {
      owner: "weekly",
      drafts: [draft],
      letters: [{ ...letter, to: "weekly", from: "research", phase: "pending" as const }],
    };
    read.mockImplementation(() => Promise.resolve(structuredClone(inbox)));
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    const entry = document.querySelector("header .mail-entry");
    if (!entry) throw Error("Missing mailbox entry");
    fireEvent.click(entry);
    const box = within(await screen.findByRole("dialog", { name: "邮箱" }));
    await box.findByRole("heading", { name: letter.subject });
    inbox.letters.push({ ...letter, to: "weekly", from: "research", phase: "pending", id: "another", subject: "第二封" });
    if (!data.mail) throw Error("Missing overview");
    data.mail.revision = 2;
    fireEvent(document, new Event("visibilitychange"));
    expect(await box.findByText("第二封")).toBeVisible();
    fireEvent.click(box.getByRole("button", { name: /草稿/u }));
    fireEvent.click(box.getByRole("button", { name: /确认时间/u }));
    expect(box.getByLabelText("收件人")).toBeEnabled();
    fireEvent.change(box.getByLabelText("收件人"), { target: { value: "research" } });
    expect(box.getByLabelText("邮件正文")).toHaveValue("下周三");
    fireEvent.click(box.getByRole("button", { name: "发送邮件" }));
    await waitFor(() => expect(write).toHaveBeenCalledWith(expect.objectContaining({ action: "send", to: "research" })));
    expect(write.mock.calls.at(-1)?.[0]).not.toHaveProperty("replyTo");
  });

  it("J30 shows an external sender and opens the original letter from a dedicated task card",async()=>{
    const {api,data,chatTask,read}=setup();
    if(!data.goals[0])throw Error("Missing goal");
    data.goals[0].mail={goalId:"a",title:"任务标题",owner:"weekly",workbenchId:"weekly",from:"writer:key",external:"QA用",sourceIds:["m1"],kept:false,hidden:false,version:1};
    chatTask.mockResolvedValue({goalId:"a",mailSubject:"问候",original:"你好",files:[],answers:[],assignments:[]});
    render(<ConsoleApp api={api}/>);
    fireEvent.click(await screen.findByRole("button",{name:"灵感周刊"}));
    const card=await screen.findByRole("button",{name:/问候.*你好/u});
    expect(screen.getAllByText("来自 QA用")).toHaveLength(2);
    expect(screen.queryByText(/原群已删除|writer:key|External mail/u)).toBeNull();
    fireEvent.click(card);
    await waitFor(()=>expect(read).toHaveBeenCalledWith("weekly"));
    expect(await screen.findByRole("dialog",{name:"邮箱"})).toBeVisible();
  });
  it("labels the original mail request and closes the old member conversation if the task expires", async () => {
    const { api, data, goals } = setup();
    const job: MailTask = {
      goalId: "a",
      title: "采访提纲",
      owner: "weekly",
      workbenchId: "weekly",
      from: "research",
      sourceIds: ["m2"],
      replyId: "answer",
      hideAt: new Date(Date.now() + 300000).toISOString(),
      kept: false,
      hidden: false,
      version: 2,
    };
    if (!data.goals[0]) throw Error("Missing goal");
    data.goals[0].mail = job;
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    const original = await screen.findByText("Original a");
    expect(original.closest(".mine")).toBeNull();
    expect(screen.getAllByText("来自 读者研究")).toHaveLength(2);
    fireEvent.click(await screen.findByText("初稿第二段"));
    await screen.findByRole("button", { name: "返回" });
    data.goals.shift();
    goals.shift();
    fireEvent(document, new Event("visibilitychange"));
    await screen.findByText("Original b");
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
    expect(document.querySelector(".mail-taskbar")).toBeNull();
  });

  it("J32 keeps the latest reply on a single mini card and each distinct reply in the goal pane", async () => {
    const { api, data } = setup();
    const replies = [
      { id: "ack", preview: "正在核对选票" },
      { id: "result", preview: "周五上午十点" },
    ];
    data.mail?.cards.push({
      id: "one",
      from: "weekly",
      to: "research",
      phase: "done",
      at: now,
      preview: "确认时间",
      goalId: "a",
      replies,
    });
    data.mail?.cards.push({
      id: "two",
      from: "weekly",
      to: "research",
      phase: "done",
      at: now,
      preview: "确认日期",
      goalId: "a",
      replies: replies.slice(1),
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    if (!document.querySelector(".mail-context")) press("当前目标");
    expect(await screen.findByText("群邮件 · 2 封回信")).toBeVisible();
    expect(document.querySelectorAll(".mail-context-item")).toHaveLength(2);
    expect(document.querySelectorAll(".mini-letter")).toHaveLength(2);
    expect(document.querySelector(".mini-letter")).toHaveTextContent("周五上午十点");
    expect(document.querySelector(".mini-letter")).not.toHaveTextContent("正在核对选票");
    expect(await screen.findByText("正在核对选票")).toBeVisible();
  });
  it("J32 distinguishes a reply waiting for the first task from an already attached reply", async () => {
    const { api, data } = setup();
    data.mail?.cards.push({
      id: "one",
      from: "research",
      to: "weekly",
      phase: "done",
      at: now,
      preview: "确认时间",
      replies: [{ id: "result", preview: "周五上午十点" }],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "读者研究" }));
    expect(await screen.findByText("首个任务会带上这封回信")).toBeVisible();
  });

  it("J29 keeps other groups' signals when a local deletion updates the desktop cache", async () => {
    const { api, data } = setup();
    const chat = {
      ...data,
      mail: {
        signals: { weekly: "running" as const, research: "done" as const },
        cards: [
          { id: "one", from: "weekly", to: "research", phase: "pending" as const, at: now, preview: "确认时间", replies: [] },
          { id: "two", from: "research", to: "weekly", phase: "done" as const, at: now, preview: "确认时间", replies: [] },
        ],
      },
    };
    const { next } = afterDeletion(
      { chat, conversations: [], snapshot: await api.joiSnapshot(), feed: await api.joiHomeFeed(), legacy: false },
      research,
    );
    expect(next.chat.mail?.signals).toEqual({ weekly: "running" });
    expect(next.chat.mail?.cards.map((c) => c.id)).toEqual(["one"]);
  });

  it("J30 an incoming task adds a tab without stealing the editor in an empty group", async () => {
    const { api, data, goals } = setup();
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "读者研究" }));
    fireEvent.change(input(), { target: { value: "我的草稿" } });
    const info = goal("incoming", "外部选题");
    goals.push({ ...info, workbench: research });
    data.goals.push({
      goalId: "incoming",
      title: "外部选题",
      createdAt: now,
      archived: false,
      partnerIds: [],
      workbenchId: "research",
      mail: {
        goalId: "incoming",
        title: "外部选题",
        workbenchId: "research",
        owner: "research",
        from: "weekly",
        sourceIds: ["one"],
        version: 1,
        hidden: false,
        kept: false,
      },
    });
    fireEvent(document, new Event("visibilitychange"));
    const button = await screen.findByRole("tab", { name: /外部选题/u });
    expect(button).toHaveAttribute("aria-selected", "false");
    expect(input()).toHaveValue("我的草稿");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-selected", "true");
    expect(input()).toHaveValue("");
  });

  it("J31 returns to the selected source of a merged task instead of the first message", async () => {
    const { api, data, read } = setup();
    const job: MailTask = {
      goalId: "a",
      title: "采访提纲",
      owner: "weekly",
      workbenchId: "weekly",
      from: "research",
      sourceIds: ["one", "two"],
      version: 1,
      hidden: false,
      kept: false,
    };
    if (!data.goals[0]) throw Error("Expected goal");
    data.goals[0].mail = job;
    const source = { ...letter, to: "weekly", from: "research", phase: "running" as const, task: job };
    read.mockResolvedValue({
      owner: "weekly",
      drafts: [],
      letters: [
        { ...source, id: "one", subject: "第一封来信" },
        { ...source, id: "two", subject: "第二封来信" },
      ],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开灵感周刊的邮箱" }));
    const box = within(await screen.findByRole("dialog", { name: "邮箱" }));
    fireEvent.click(await box.findByRole("button", { name: /读者研究.*第二封来信/u }));
    fireEvent.click(box.getByRole("button", { name: "查看任务单" }));
    fireEvent.click(await screen.findByRole("button", { name: "返回邮件" }));
    expect(await screen.findByRole("heading", { name: "第二封来信" })).toBeVisible();
  });

  it("J31 hiding a delivered task opens a passive preview without acknowledging the result", async () => {
    const { api, data, write, read } = setup();
    if (!data.goals[0]) throw Error("Expected goal");
    const job: MailTask = {
      goalId: "a",
      owner: "weekly",
      from: "research",
      workbenchId: "weekly",
      sourceIds: ["one"],
      title: "采访提纲",
      kept: false,
      hidden: false,
      replyId: "r1",
      version: 2,
      hideAt: new Date(Date.now() + 300000).toISOString(),
    };
    data.goals[0].mail = job;
    read.mockResolvedValue({
      owner: "weekly",
      drafts: [],
      letters: [{ ...letter, from: "research", to: "weekly", id: "one", body: letter.subject, task: { ...job, hidden: true } }],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    press("立即隐藏");
    const dialog = await screen.findByRole("dialog", { name: "邮箱" });
    await within(dialog).findByRole("heading", { name: letter.subject });
    expect(write.mock.calls.map(([command]) => command.action)).toEqual(["hide"]);
    expect(dialog.querySelector(".mail-row .mail-preview")).toBeNull();
    expect(dialog.querySelector(".letter-body")).toBeNull();
  });

  it("J32 offers a choice for equal room names without silently picking one or leaking the address into the body", async () => {
    const { api, data, write } = setup();
    data.groups.push({ ...research, workbenchId: "same", scopeSummary: "第二个工作区" });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.change(input(), { target: { value: "＠读者研究，统计结果" } });
    expect(input()).toHaveValue("＠读者研究，统计结果");
    press("群名有重名，请从列表选择收件群。");
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByText("第二个工作区"));
    expect(input()).toHaveValue("统计结果");
    press("发送邮件");
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(expect.objectContaining({ action: "send", to: "same", body: "统计结果" })),
    );
  });

  it("J30 shows the live question on the mail task and opens it in the group with no automatic answer", async () => {
    const { api, data, goals, read, write } = setup();
    if (!data.goals[0]) throw Error("Expected goal");
    const job: MailTask = {
      goalId: "a",
      title: "采访提纲",
      owner: "weekly",
      workbenchId: "weekly",
      from: "research",
      sourceIds: ["q"],
      version: 1,
      hidden: false,
      kept: false,
    };
    data.goals[0].mail = job;
    goals[0] = {
      ...goal("a", "采访提纲"),
      status: "NEEDS_ATTENTION",
      clarification: { reasonCode: "question_required" },
      questions: [
        {
          scope: { kind: "GOAL", id: "a" },
          kind: "QUESTION",
          ownerId: "a",
          questionId: "mq",
          version: 1,
          sourceName: "Joi",
          question: "采访哪一类读者？",
          status: "ACTIVE",
          options: [{ id: "existing", label: "老读者" }],
          allowCustom: true,
          multiSelect: false,
          defaultAnswer: "",
          defaultOptionIds: [],
          delivery: "PENDING",
          createdAt: now,
        },
      ],
    };
    read.mockResolvedValue({
      owner: "weekly",
      drafts: [],
      letters: [{ ...letter, from: "research", to: "weekly", id: "q", phase: "running", task: job }],
    });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开灵感周刊的邮箱" }));
    const box = within(await screen.findByRole("dialog", { name: "邮箱" }));
    expect(await box.findByText(/采访哪一类读者/u)).toBeVisible();
    fireEvent.click(box.getByRole("button", { name: "查看问题" }));
    expect(await screen.findByRole("button", { name: "老读者" })).toBeVisible();
    expect(write.mock.calls.map(([command]) => command.action)).toEqual(["open"]);
  });

  it.each(["enter", "click"])("J32 asks before sending an ambiguous address by %s and preserves its text", async (method) => {
    const { api, data, write, send, interject } = setup();
    data.groups.push({ ...research, workbenchId: "same", scopeSummary: "第二个工作区" });
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
    fireEvent.change(input(), { target: { value: "@读者研究 统计结果" } });
    if (method === "enter") fireEvent.keyDown(input(), { key: "Enter" });
    else press("发送消息");
    expect(screen.getByRole("dialog")).toHaveTextContent("第二个工作区");
    expect(input()).toHaveValue("@读者研究 统计结果");
    expect(write).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(interject).not.toHaveBeenCalled();
  });
});
