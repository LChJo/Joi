import { describe, expect, it, vi } from "vitest";
import { RemoteCommandService } from "../../src/main/application/remote/remote-command-service.js";
import { isRemoteCommand } from "../../src/main/infrastructure/remote/remote-access-host.js";
import type { RemoteReadPage } from "../../src/shared/remote.js";
import type { GoalInterjectionsPageDto } from "../../src/shared/joi.js";
import { MAX_MAIL_ATTACHMENT_BYTES, type MailboxDto, type MailLetter } from "../../src/shared/mailbox.js";

const group = { workbenchId: "g", name: "Team", archived: false, partnerIds: ["p"], directoryHint: "private-dir", workspace: { displayName: "private-dir" } };
const goal = { goalId: "t", workbenchId: "g", partnerIds: ["p"], title: "Group task", archived: false };
const letter: MailLetter = { id: "letter", from: "joi", to: "g", at: "2026-12-01", subject: "Hi", body: "long text", phase: "pending", archived: false, sourceIds: [], replyIds: [], files: [] };
const send = { action: "send", from: "joi", to: "g", id: "mail-1", subject: "Hello", body: "draft" };

function setup(now?: () => number) {
  const chat = {
    read: vi.fn(() => ({ groups: [group], goals: [goal], messages: [], reports: [{ goalId: "t", version: 1, previewImages: [{ path: "private-dir" }] }] })),
    send: vi.fn(() => Promise.resolve({ kind: "dispatched", goalId: "t" })),
    task: vi.fn(() => ({ goalId: "t", assignments: [], original: "brief", files: [], answers: [] })),
    manage: vi.fn(), conclusion: vi.fn(),
  };
  const inbox = { accept: vi.fn(), retry: vi.fn(), interject: vi.fn(), moveReplyToExecution: vi.fn(),
    listInterjections: vi.fn((): Promise<GoalInterjectionsPageDto> => Promise.resolve({ items: [] })) };
  const mail = { read: vi.fn((owner: string): MailboxDto => ({ owner, letters: [letter], drafts: [] })), write: vi.fn() };
  const attachments = { upload: vi.fn(() => Promise.resolve({ attachmentId: "file", filename: "a.txt", size: 3 })) };
  const automation = { list: vi.fn(), revealPrompt: vi.fn(), create: vi.fn(() => Promise.resolve({ routineId: "r" })), update: vi.fn() };
  const agents = { conversation: vi.fn() };
  const loadGoalDetail = vi.fn();
  const service = new RemoteCommandService({
    homeFeed: { load: vi.fn(), loadGoalDetail }, inbox, ...(now ? { now } : {}),
    mobile: { chat, mail, attachments, automation, agents, partners: { list: () => Promise.resolve([{ partnerId: "p", displayName: "partner", status: "ACTIVE", persona: "private-description" }]) } },
  } as never);
  async function run(kind: string, data = {}, scope = "A") {
    const command = { kind: "mobile." + kind, requestId: "call", ...data };
    const response = await service.handle(command, scope);
    if (response.error) return { code: response.error.code };
    let page = response.result as RemoteReadPage;
    let json = page.chunk;
    while (page.nextCursor) {
      page = (await service.handle({ kind: "read.next", cursor: page.nextCursor, requestId: "next" }, scope)).result as RemoteReadPage;
      json += page.chunk;
    }
    return JSON.parse(json) as Record<string, unknown>;
  }
  return { service, run, chat, mail, inbox, attachments, automation, agents, loadGoalDetail };
}

describe("paired mobile M01–M10", () => {
  it("M04 lists confirmed requirements and reclassifies only a visible goal's numbered entry", async () => {
    const { service, run, inbox, loadGoalDetail } = setup();
    expect(service.capabilities).toContain("mobile.requirements.v1");
    const entry = { sequence: 7, kind: "LESSON", text: "Check dates", placement: "REQUIREMENT" };
    loadGoalDetail.mockResolvedValue({ goalId: "t", replyHistory: [entry], harness: { private: "hidden" } });
    expect(await run("requirements.list", { goalId: "t" })).toEqual({ goalId: "t", items: [entry] });
    expect(loadGoalDetail).toHaveBeenCalledWith("t", { view: "summary" });
    expect(await run("requirements.move", { goalId: "missing", sequence: 7 })).toHaveProperty("code");
    for (const sequence of [0, -1, 1.2, "7"]) {
      expect(isRemoteCommand({ kind: "mobile.requirements.move", requestId: "a", goalId: "t", sequence })).toBe(false);
    }
    expect(inbox.moveReplyToExecution).not.toHaveBeenCalled();
    expect(await run("requirements.move", { goalId: "t", sequence: 7 })).toEqual({ placement: "EXECUTION" });
    expect(inbox.moveReplyToExecution).toHaveBeenCalledWith("t", 7);
    expect(inbox.retry).not.toHaveBeenCalled();
  });

  it("M03 edits the group profile with only retained files and uploads from this connection", async () => {
    const { service, run, chat } = setup();
    expect(service.capabilities).toContain("mobile.profile.v1");
    const file = { attachmentId: "old", filename: "notes.md", size: 20 };
    const view = chat.read();
    Object.assign(view.groups[0] ?? {}, { profileAttachments: [{ ...file, localPath: "hidden", text: "private" }] });
    chat.read.mockReturnValue(view);
    const groups = (await run("overview")).groups as { profileAttachments?: unknown }[];
    expect(groups[0]?.profileAttachments).toEqual([file]);
    const edit = { workbenchId: "g", name: "Team", scopeSummary: "New scope", profileAttachmentIds: ["old","file"] };
    expect(isRemoteCommand({ kind: "mobile.profile.save", requestId: "a", ...edit, goalId: "t" })).toBe(false);
    await run("upload", { uploadId: "upload", purpose: "profile", filename: "a.txt", mimeType: "text/plain", total: 3, offset: 0, data: btoa("abc") });
    expect(await run("profile.save", edit, "B")).toHaveProperty("code");
    expect(await run("profile.save", { ...edit, workbenchId: "other" })).toHaveProperty("code");
    expect(chat.manage).not.toHaveBeenCalled();
    expect(await run("profile.save", edit)).toEqual({ changed: true });
    expect(chat.manage).toHaveBeenCalledWith({ action: "rename", ...edit });
  });

  it("M03 keeps profile uploads separate from chat and rejects invalid UTF-8 before staging", async () => {
    const { run, attachments, chat, service } = setup();
    const upload = { uploadId: "u", purpose: "profile", filename: "a.txt", mimeType: "text/plain", total: 1, offset: 0 };
    const edit = { workbenchId: "g", name: "Team", scopeSummary: "Scope", profileAttachmentIds: ["file"] };
    expect(await run("upload", { ...upload, data: btoa("\xff") })).toEqual({ code: "group_attachment_invalid" });
    expect(attachments.upload).not.toHaveBeenCalled();
    await run("upload", { ...upload, data: btoa("x") });
    const command = { intent: "TASK", requestId: "r", workbenchId: "g", text: "note", attachmentIds: ["file"] };
    expect(await run("send", { command })).toEqual({ code: "remote_attachment_invalid" });
    service.release("A");
    expect(await run("profile.save", edit)).toEqual({ code: "remote_attachment_invalid" });
    await run("upload", { ...upload, purpose: "chat", data: btoa("x") });
    expect(await run("profile.save", edit)).toEqual({ code: "remote_attachment_invalid" });
    expect(chat.manage).not.toHaveBeenCalled();
    expect(await run("profile.save", { ...edit, profileAttachmentIds: [] })).toEqual({ changed: true });
  });

  it("negotiates additive capabilities and rejects desktop-only and spoofed inputs", () => {
    const valid = { kind: "mobile.send", requestId: "frame", command: { intent: "TASK", requestId: "stable", workbenchId: "g", text: "brief" } };
    expect(isRemoteCommand(valid)).toBe(true);
    expect(isRemoteCommand({ ...valid, command: { ...valid.command, directorySelectionId: "host" } })).toBe(false);
    expect(isRemoteCommand({ kind: "mobile.mail.write", requestId: "x", command: { ...send, external: "other" } })).toBe(false);
    expect(isRemoteCommand({ kind: "mobile.overview", requestId: "x", path: "x" })).toBe(false);
    expect(setup().service.capabilities).toContain("mobile.mail.v1");
    expect(new RemoteCommandService({ homeFeed: { load: vi.fn() }, inbox: { accept: vi.fn() } }).capabilities).toEqual([]);
  });

  it("samples the desktop clock for mail countdowns without invalidating unchanged views", async () => {
    let now = Date.parse("2026-01-20T11:00:00Z");
    const { run } = setup(() => now);
    const initial = await run("overview");
    expect(initial.hostTimeMs).toBe(now);
    now += 33_000;
    expect(await run("overview", { revision: initial.revision })).toEqual({ unchanged: true, revision: initial.revision });
    expect((await run("overview")).hostTimeMs).toBe(now);
  });

  it("keeps projections compact, strips desktop bindings, pages 100 cards and correlates unchanged reads per connection", async () => {
    const { run, chat } = setup();
    const view = await run("overview");
    expect(view).toMatchObject({ groups: [{ workbenchId: "g" }], goals: [goal], partners: [{ partnerId: "p" }] });
    expect(JSON.stringify(view)).not.toContain("private-");
    expect(await run("overview", { revision: view.revision })).toEqual({ unchanged: true, revision: view.revision });
    expect(await run("overview", { revision: view.revision }, "B")).toHaveProperty("groups");
    expect(await run("task", { goalId: "t" })).toMatchObject({ original: "brief", goalId: "t" });
    expect(chat.task).toHaveBeenCalledWith("t", 100);
    await run("task", { goalId: "t", cards: 200 });
    expect(chat.task).toHaveBeenLastCalledWith("t", 200);
    await run("conclusion", { goalId: "t", workResultId: "res" });
    expect(chat.conclusion).toHaveBeenCalledWith("t", "res");
  });

  it("follows supplement cursors up to the requested task history and signals remaining pages", async () => {
    const { run, inbox } = setup();
    const item = { goalId: "t", sourceRevision: 1, acceptedAt: "2026-12-01T00:00:00Z", status: "PENDING" as const };
    const newer = { ...item, interjectionId: "new", text: "second" };
    const older = { ...item, interjectionId: "old", text: "first" };
    inbox.listInterjections.mockResolvedValueOnce({ items: [newer], nextCursor: "second" })
      .mockResolvedValueOnce({ items: [older], nextCursor: "third" });
    const view = await run("task", { goalId: "t", cards: 2 });
    expect(view).toMatchObject({ supplements: [newer, older], hasEarlier: true });
    expect(inbox.listInterjections).toHaveBeenCalledTimes(2);
    expect(inbox.listInterjections).toHaveBeenLastCalledWith("t", { limit: 1, cursor: "second" });
  });

  it("uses the same dispatch, addressed interjection and continuation entry points with stable IDs", async () => {
    const { run, chat, inbox } = setup();
    const command = { requestId: "stable", intent: "TASK", text: "brief", workbenchId: "g" };
    await run("send", { command });
    expect(chat.send).toHaveBeenCalledWith(command);
    const target = { partnerId: "p", workId: "w", runId: "run" };
    const input = { goalId: "t", text: "follow up", idempotencyKey: "stable", target };
    await run("continue", { ...input, mode: "interject" });
    expect(inbox.interject).toHaveBeenCalledWith({ goalInputId: "t", idempotencyKey: "stable", text: input.text, target });
    await run("continue", { ...input, mode: "retry" });
    expect(inbox.retry).toHaveBeenCalledWith({ inputId: "t", requestId: "stable", text: input.text, partnerId: "p" });
    const change = { action: "archive", workbenchId: "g", goalId: "t" };
    await run("manage", { change });
    expect(chat.manage).toHaveBeenCalledWith(change);
  });

  it("derives the partner conversation group from a visible task and forwards only the requested page", async () => {
    const { run, agents, chat } = setup();
    const request = { goalId: "t", agentId: "p" };
    agents.conversation.mockResolvedValue({ items: [] });
    expect(await run("task", { goalId: "absent" })).toEqual({ code: "remote_operation_forbidden" });
    expect(chat.task).not.toHaveBeenCalled();
    expect(await run("partner", { ...request, goalId: "absent" })).toEqual({ code: "remote_operation_forbidden" });
    expect(agents.conversation).not.toHaveBeenCalled();
    const scoped = { ...request, workbenchId: "g", latest: true, limit: 50 };
    await run("partner", request);
    expect(agents.conversation).toHaveBeenCalledWith(scoped);
    const page = { cursor: "earlier", runId: "run" };
    await run("partner", { ...request, ...page });
    expect(agents.conversation).toHaveBeenLastCalledWith({ ...scoped, ...page });
  });

  it("resumes a paused task with its own chat upload and rejects malformed chunks before storage", async () => {
    const { run, inbox, attachments } = setup();
    const upload = { uploadId: "u", filename: "a.txt", mimeType: "text/plain", purpose: "chat", total: 3, offset: 0 };
    for (const data of ["", "%%%", "YWJjZA=="]) {
      expect(await run("upload", { ...upload, data })).toEqual({ code: "remote_attachment_invalid" });
    }
    expect(attachments.upload).not.toHaveBeenCalled();
    await run("upload", { ...upload, data: "YWJj" });
    expect(attachments.upload).toHaveBeenCalledWith({ filename: "a.txt", mimeType: "text/plain", bytes: new Uint8Array([97, 98, 99]) });
    const input = { text: "resume", idempotencyKey: "stable", attachmentIds: ["file"] };
    await run("continue", { ...input, goalId: "t", mode: "paused" });
    expect(inbox.interject).toHaveBeenCalledWith({ ...input, goalInputId: "t", whenPaused: true });
    await run("continue", { ...input, goalId: "t", mode: "retry" });
    expect(inbox.retry).toHaveBeenCalledWith({ inputId: "t", text: "resume", requestId: "stable", attachmentIds: ["file"] });
  });

  it("keeps the two sides of a letter separate and only exposes the detail to the appropriate owner", async () => {
    const { run, mail } = setup();
    const list = await run("mail.list", { folder: "inbox", query: "long" });
    expect(list).toMatchObject({ items: [{ owner: "g", id: letter.id }] });
    expect((list.items as object[])[0]).not.toHaveProperty("body");
    expect(await run("mail.list", { folder: "sent" })).toMatchObject({ items: [{ owner: "joi", id: letter.id }] });
    expect(await run("mail.get", { owner: "g", id: letter.id })).toMatchObject({ letter });
    expect(await run("mail.get", { owner: "writer:hidden", id: letter.id })).toHaveProperty("code");
    expect(mail.read).not.toHaveBeenCalledWith("writer:hidden");
    await run("mail.write", { command: { ...send, from: "other", to: "g" } });
    expect(mail.write).not.toHaveBeenCalled();
    await run("mail.write", { command: send });
    expect(mail.write).toHaveBeenCalledWith(send);
  });

  it("paginates both archived copies deterministically and expires a cursor removed from the folder", async () => {
    const { run, mail } = setup();
    const letters = Array.from({ length: 21 }, (_, i) => ({ ...letter, archived: true, id: String(10 + i) }));
    mail.read.mockImplementation(owner => ({ owner, letters: [...letters, letter], drafts: [] }));
    const first = await run("mail.list", { folder: "archived" });
    expect(first.items).toHaveLength(40);
    expect(first.nextCursor).toBeTruthy();
    const page = { folder: "archived", cursor: first.nextCursor };
    const last = await run("mail.list", page);
    expect(last.items).toMatchObject([{ id: "10", owner: "g" }, { id: "10", owner: "joi" }]);
    expect(last).not.toHaveProperty("nextCursor");
    mail.read.mockImplementation(owner => ({ owner, letters: letters.filter(row => row.id !== "11"), drafts: [] }));
    expect(await run("mail.list", page)).toEqual({ code: "remote_cursor_expired" });
  });

  it("searches drafts by group name and confines saved attachments to their draft and mail size budget", async () => {
    const { run, mail } = setup();
    const attachments = [
      { attachmentId: "a", size: MAX_MAIL_ATTACHMENT_BYTES, filename: "a.txt" },
      { attachmentId: "b", size: 1, filename: "b.txt" },
    ];
    const draft = { id: send.id, from: "joi", to: "g", subject: "", body: "", at: letter.at, attachments };
    mail.read.mockReturnValue({ owner: "joi", drafts: [draft], letters: [] });
    const list = await run("mail.list", { owner: "joi", folder: "drafts", query: " TEAM " });
    expect(list.items).toMatchObject([{ id: draft.id, draft: true, attachmentCount: 2 }]);
    const read = { owner: "joi", draft: true, id: draft.id };
    expect(await run("mail.get", read)).toMatchObject({ draft: true, letter: draft });
    expect(await run("mail.get", { ...read, id: "absent" })).toEqual({ code: "mail_unavailable" });
    const command = { ...send, action: "draft", attachmentIds: ["a"] };
    expect(await run("mail.write", { command: { ...command, id: "other" } })).toEqual({ code: "remote_attachment_invalid" });
    expect(await run("mail.write", { command: { ...command, attachmentIds: ["a", "b"] } })).toEqual({ code: "mail_attachments_too_large" });
    expect(mail.write).not.toHaveBeenCalled();
    await run("mail.write", { command });
    expect(mail.write).toHaveBeenCalledWith(command);
  });

  it("checks mailbox ownership and both participants of a reply before writing", async () => {
    const { run, mail } = setup();
    const archive = { action: "archive", id: letter.id, owner: "g", archived: true };
    const reply = { ...send, replyTo: letter.id, from: "g", to: "joi" };
    expect(await run("mail.get", { id: "absent", owner: "g" })).toEqual({ code: "mail_unavailable" });
    for (const command of [{ ...archive, owner: "other" }, { ...reply, to: "g" }, { ...send, replyTo: letter.id }]) {
      expect(await run("mail.write", { command })).toEqual({ code: "mail_unavailable" });
    }
    expect(mail.write).not.toHaveBeenCalled();
    for (const command of [reply, archive, { action: "read", id: letter.id, owner: "g" }]) {
      await run("mail.write", { command });
      expect(mail.write).toHaveBeenLastCalledWith(command);
    }
  });

  it("assembles ordered chunks only in their connection, drops partial uploads on release and prevents borrowed files", async () => {
    const { run, service, attachments, mail } = setup();
    const part = { uploadId: "u", filename: "a.txt", mimeType: "text/plain", purpose: "mail", total: 3, offset: 0, data: "YQ==" };
    const end = { ...part, offset: 1, data: "YmM=" };
    expect(await run("upload", part)).toMatchObject({ offset: 1 });
    expect(await run("upload", end, "B")).toHaveProperty("code");
    service.release("A");
    expect(await run("upload", end)).toHaveProperty("code");
    expect(await run("upload", { ...part, total: 8388609 })).toHaveProperty("code");
    expect(attachments.upload).not.toHaveBeenCalled();
    await run("upload", part);
    expect(await run("upload", end)).toMatchObject({ attachmentId: "file" });
    expect(attachments.upload).toHaveBeenCalledWith({ filename: "a.txt", mimeType: "text/plain", purpose: "mail", bytes: new Uint8Array([97, 98, 99]) });
    const command = { ...send, attachmentIds: ["file"] };
    await run("mail.write", { command }, "B");
    expect(mail.write).not.toHaveBeenCalled();
    await run("mail.write", { command });
    expect(mail.write).toHaveBeenCalledWith(command);
  });

  it("M02 keeps unanswered questions reachable when newer updates fill the window", async () => {
    const { run, chat } = setup();
    const entries = [
      { requestId: "waiting", kind: "ask", version: 1, reply: "Choose a day" },
      { requestId: "answered", kind: "ask", answered: true },
      { requestId: "group", kind: "choose", fromGroup: "g", fromGoal: "t" },
      ...Array.from({ length: 100 }, (_, i) => ({ requestId: String(i), kind: "reply" })),
    ];
    chat.read.mockReturnValue({ ...chat.read(), messages: entries as never[] });
    const page = await run("overview");
    expect(page.messages).toHaveLength(100);
    expect(page.questions).toMatchObject([entries[0], entries[2]]);
    expect(page.hasEarlier).toBe(true);
    expect((await run("task", { goalId: "t" })).messages).toMatchObject([entries[2]]);
  });

  it("M06 does not lose a write acknowledgement while several large reads are in progress", async () => {
    const { service, run, chat, mail } = setup();
    chat.read.mockReturnValue({ ...chat.read(), messages: [{ requestId: "large", input: "x".repeat(18000) }] as never[] });
    for (let i=0; i<8; i++) {
      const pending=await service.handle({kind:"mobile.overview",requestId:"read-"+String(i)}, "A");
      expect(pending.result).toHaveProperty("nextCursor");
    }
    expect(await run("mail.write", { command: send })).toMatchObject({ changed: true });
    expect(mail.write).toHaveBeenCalledTimes(1);
    service.release("A");
  });

  it("M09 preserves the mail channel without disclosing external writer identifiers", async () => {
    const { run, mail } = setup();
    const incoming: MailLetter = { ...letter, from: "writer:private", external: "QA", channel: "feishu" };
    mail.read.mockReturnValue({ owner: "g", letters: [incoming], drafts: [] });
    const list = await run("mail.list", { owner:"g", folder: "inbox", query: "qa" });
    expect(list.items).toMatchObject([{from:"external", channel:"feishu"}]);
    expect(JSON.stringify(await run("mail.get", { owner:"g", id:letter.id }))).not.toContain("writer:");
  });

  it("keeps routine prompts out of the list and applies explicit updates with stable IDs", async () => {
    const { run, automation } = setup();
    const routineId = "r";
    const target = { kind: "GOAL_CONTINUATION", goalId: "t" };
    const plan = { name: "Weekly", workbenchId: "g", target, prompt: "prepare" };
    automation.list.mockResolvedValue([{ ...plan, routineId, enabled: true }]);
    automation.revealPrompt.mockResolvedValue({ prompt: plan.prompt });
    expect(await run("routine.list")).toEqual({ items: [{ name: plan.name, workbenchId: "g", target, routineId, enabled: true }] });
    expect(await run("routine.prompt", { routineId })).toEqual({ prompt: plan.prompt });
    expect(automation.revealPrompt).toHaveBeenCalledWith(routineId);
    await run("routine.toggle", { routineId, enabled: false, idempotencyKey: "disable" });
    expect(automation.update).toHaveBeenLastCalledWith(routineId, { enabled: false }, "disable");
    await run("routine.save", { routineId, plan, idempotencyKey: "edit" });
    expect(automation.update).toHaveBeenLastCalledWith(routineId, plan, "edit");
    const scheduled = { ...plan, frequency: { kind: "interval", hours: 2 } };
    await run("routine.save", { routineId, plan: scheduled, idempotencyKey: "reschedule" });
    expect(automation.update).toHaveBeenLastCalledWith(routineId, { ...scheduled, scheduleVersion: 2 }, "reschedule");
    expect(automation.create).not.toHaveBeenCalled();
  });

  it("allows a default continuation only for a visible group with no active task", async () => {
    const { run, automation, chat } = setup();
    const plan = { name: "Start", workbenchId: "g", prompt: "prepare", target: { kind: "DEFAULT_CONTINUATION" } };
    const scheduled = { ...plan, frequency: { kind: "once", at: "2027-01-01T00:00:00Z" } };
    const save = (plan: object) => run("routine.save", { plan, idempotencyKey: "create" });
    expect(await save(scheduled)).toEqual({ code: "remote_operation_forbidden" });
    chat.read.mockReturnValue({ ...chat.read(), goals: [{ ...goal, archived: true }] });
    expect(await save({ ...scheduled, workbenchId: "other" })).toEqual({ code: "remote_operation_forbidden" });
    expect(await save({ ...scheduled, target: { kind: "GOAL_CONTINUATION", goalId: "t" } })).toEqual({ code: "remote_operation_forbidden" });
    expect(await save(plan)).toEqual({ code: "remote_operation_forbidden" });
    expect(automation.create).not.toHaveBeenCalled();
    expect(await save(scheduled)).toEqual({ routineId: "r", changed: true });
    expect(automation.create).toHaveBeenCalledWith(scheduled, "create");
  });

  it("only creates scheduled continuations and validates the selected group", async () => {
    const { run, automation } = setup();
    const plan = { name: "Weekly", prompt: "prepare", workbenchId: "g", target: { kind: "GOAL_CONTINUATION", goalId: "t" }, frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["07:00"] } } };
    await run("routine.save", { plan: { ...plan, target: { kind: "NEW_GOAL" } }, idempotencyKey: "stable" });
    expect(automation.create).not.toHaveBeenCalled();
    await run("routine.save", { plan, idempotencyKey: "stable" });
    expect(automation.create).toHaveBeenCalledWith(plan, "stable");
  });
});
