import { describe, expect, it, vi } from "vitest";
import { RemoteCommandService } from "../../src/main/application/remote/remote-command-service.js";
import { isRemoteCommand } from "../../src/main/infrastructure/remote/remote-access-host.js";
import type { RemoteReadPage } from "../../src/shared/remote.js";

const group = { workbenchId: "g", name: "Team", archived: false, partnerIds: ["p"], directoryHint: "private-dir", workspace: { displayName: "private-dir" } };
const goal = { goalId: "t", workbenchId: "g", partnerIds: ["p"], title: "Group task", archived: false };
const letter = { id: "letter", from: "joi", to: "g", at: "2026-12-01", subject: "Hi", body: "long text", phase: "pending", archived: false, sourceIds: [], replyIds: [], files: [] };
const send = { action: "send", from: "joi", to: "g", id: "mail-1", subject: "Hello", body: "draft" };

function setup(now?: () => number) {
  const chat = {
    read: vi.fn(() => ({ groups: [group], goals: [goal], messages: [], reports: [{ goalId: "t", version: 1, previewImages: [{ path: "private-dir" }] }] })),
    send: vi.fn(() => Promise.resolve({ kind: "dispatched", goalId: "t" })),
    task: vi.fn(() => ({ goalId: "t", assignments: [], original: "brief", files: [], answers: [] })),
    manage: vi.fn(), conclusion: vi.fn(),
  };
  const inbox = { accept: vi.fn(), retry: vi.fn(), interject: vi.fn(), listInterjections: vi.fn(() => Promise.resolve({ items: [] })) };
  const mail = { read: vi.fn((owner: string) => ({ owner, letters: [letter], drafts: [] })), write: vi.fn() };
  const attachments = { upload: vi.fn(() => Promise.resolve({ attachmentId: "file", filename: "a.txt", size: 3 })) };
  const automation = { list: vi.fn(), create: vi.fn(() => Promise.resolve({ routineId: "r" })), update: vi.fn() };
  const service = new RemoteCommandService({
    homeFeed: { load: vi.fn() }, inbox, ...(now ? { now } : {}),
    mobile: { chat, mail, attachments, automation, partners: { list: () => Promise.resolve([{ partnerId: "p", displayName: "partner", status: "ACTIVE", persona: "private-description" }]) } },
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
  return { service, run, chat, mail, inbox, attachments, automation };
}

describe("paired mobile M01–M10", () => {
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
    const incoming = { ...letter, from: "writer:private", external: "QA", channel: "feishu" };
    mail.read.mockReturnValue({ owner: "g", letters: [incoming], drafts: [] });
    const list = await run("mail.list", { owner:"g", folder: "inbox" });
    expect(list.items).toMatchObject([{from:"external", channel:"feishu"}]);
    expect(JSON.stringify(await run("mail.get", { owner:"g", id:letter.id }))).not.toContain("writer:");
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
