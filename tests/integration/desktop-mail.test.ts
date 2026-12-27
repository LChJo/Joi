import { join, resolve } from "node:path";
import { RemoteCommandService } from "../../src/main/application/remote/remote-command-service.js";
import type { RemoteReadPage } from "../../src/shared/remote.js";
import { DesktopChatService } from "../../src/main/application/joi/desktop-chat-service.js";
import { MailboxService } from "../../src/main/application/joi/mailbox-service.js";
import { JoiInboxService } from "../../src/main/application/joi/joi-inbox-service.js";
import type { MailPlanner } from "../../src/main/application/ports/mailbox.js";
import { JoiAttachmentService } from "../../src/main/infrastructure/artifacts/joi-attachment-service.js";
import { SqliteDesktopChat } from "../../src/main/infrastructure/persistence/sqlite-desktop-chat.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { openRuntimeDatabase } from "../../src/main/infrastructure/persistence/runtime-database.js";
import { DomainError } from "../../src/main/domain/errors.js";
import {
  enqueueUserQuestionInTransaction,
  answerUserQuestionInTransaction,
} from "../../src/main/infrastructure/persistence/sqlite-user-question-store.js";
import { SqliteMailbox } from "../../src/main/infrastructure/persistence/sqlite-mailbox.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture.js";

describe("J29–32 internal group mail", () => {
  let fixture: RuntimeFixture;
  let a: string, b: string, c: string;
  const plan = vi.fn<MailPlanner["plan"]>();
  const host = () => {
    const { database, clock, ids, partners } = fixture;
    const inbox = new JoiInboxService({ clock, ids, partners, repository: new SqliteJoiInboxRepository(database, clock) });
    const desktop = new SqliteDesktopChat(database);
    const chat = new DesktopChatService({
      clock,
      ids,
      inbox,
      partners,
      store: desktop,
      model: { decide: () => Promise.resolve(null) },
    });
    const mail = new MailboxService({ clock, ids, inbox, store: new SqliteMailbox(database), planner: { plan } });
    return { mail, inbox, desktop, chat };
  };
  beforeEach(async () => {
    plan
      .mockReset()
      .mockImplementation(({ requests }) =>
        Promise.resolve(requests.map(({ id, subject }) => ({ ids: [id], title: subject }))),
      );
    fixture = await createRuntimeFixture();
    await fixture.partners.ensureStarters();
    const { chat } = host();
    const group = async (name: string) => {
      const result = await chat.send({ intent: "CREATE", text: name, requestId: name });
      if (!result.workbenchId) throw Error("Expected a group");
      return result.workbenchId;
    };
    a = await group("Editorial");
    b = await group("Design");
    c = await group("Publishing");
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fixture.close();
  });

  const send = (id: string, from = a, to = b) => ({
    action: "send" as const,
    id,
    from,
    to,
    subject: "Cover " + id,
    body: "Request " + id,
  });
  const publish = (goal: string, body = "Final public result", key = "r1") => {
    fixture.database.transaction((db) => {
      db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(goal);
      db.prepare(
        `INSERT INTO joi_goal_result_history(result_id,goal_input_id,source_key,completed_at,status,body)
        VALUES (?,?,?,?,'COMPLETED',?)`,
      ).run(key, goal, key, fixture.clock.now().toISOString(), body);
    });
  };
  const advance = async (seconds: number, service = host().mail) => {
    fixture.clock.advance(seconds * 1000);
    await service.tick();
  };
  const task = (id = "one", owner = b) => {
    const job = host()
      .mail.read(owner)
      .letters.find((m) => m.id === id)?.task;
    if (!job) throw Error("Expected mail task");
    return job;
  };

  it("J29 persists drafts, archives independently and only acknowledges an incoming result after delivery", async () => {
    const { mail, chat } = host();
    mail.write({ ...send("one"), action: "draft" });
    expect(host().mail.read(a).drafts[0]?.body).toBe("Request one");
    expect(mail.read(b).letters).toEqual([]);
    expect(() => mail.write(send("one", a, a))).toThrow();
    expect(mail.read(a).drafts).toHaveLength(1);
    mail.write(send("one"));
    mail.write(send("one"));
    expect(() => mail.write({ ...send("one"), body: "Changed" })).toThrow();
    expect(mail.read(a).drafts).toEqual([]);
    expect(mail.read(b).letters).toHaveLength(1);
    mail.write({ action: "archive", owner: b, id: "one", archived: true });
    mail.write({ action: "read", owner: b, id: "one" });
    expect(mail.read(b).letters[0]).toMatchObject({ archived: true, phase: "pending" });
    expect(mail.read(a).letters[0]?.archived).toBe(false);
    expect(chat.read().mail?.signals[b]).toBe("pending");
    expect(() => mail.write({ action: "archive", owner: c, id: "one", archived: true })).toThrow();
    await advance(33);
    expect(chat.read().mail?.signals[b]).toBe("running");
    publish(task().goalId);
    await mail.tick();
    expect(chat.read().mail?.signals).toMatchObject({ [a]: "done", [b]: "done" });
    expect(mail.read(b).letters.find((m) => m.id === "one")?.phase).toBe("done");
    mail.write({ action: "read", owner: b, id: "one" });
    expect(chat.read().mail?.signals[b]).toBeUndefined();
    expect(chat.read().mail?.signals[a]).toBe("done");
    mail.write({ action: "archive", owner: b, id: "one", archived: false });
    expect(mail.read(b).letters.find((m) => m.id === "one")).toMatchObject({ archived: false, phase: "read" });
  });

  it("J30 reschedules a previous two-minute deadline on startup without delaying earlier work", async () => {
    const {mail}=host();
    mail.write(send("old"));
    fixture.database.transaction(db=>db.prepare("UPDATE desktop_mail_checks SET next_at=? WHERE owner=?")
      .run(new Date(fixture.clock.now().getTime()+120000).toISOString(),b));
    const restarted=host().mail;
    await restarted.tick();
    expect(Date.parse(restarted.read(b).nextCheckAt ?? "")-fixture.clock.now().getTime()).toBe(33000);
    await advance(32,restarted);
    expect(plan).not.toHaveBeenCalled();
    await advance(1,restarted);
    expect(plan).toHaveBeenCalledTimes(1);
  });
  it("J30 dispatches independent and merged requests at 33 seconds and rechecks dependencies next cycle", async () => {
    const { mail, chat } = host();
    await mail.tick();
    expect(plan).not.toHaveBeenCalled();
    for (const item of [send("one"), send("two"), send("three", "joi"), send("four", c)]) mail.write(item);
    plan.mockResolvedValueOnce([
      { ids: ["one", "two"], title: "Cover" },
      { ids: ["three"], title: "Publish" },
      { ids: ["four"], defer: "dependency" },
    ]);
    await advance(32);
    expect(plan).not.toHaveBeenCalled();
    fixture.clock.advance(1000);
    await Promise.all([mail.tick(), mail.tick()]);
    expect(plan).toHaveBeenCalledTimes(1);
    expect(chat.read().goals).toHaveLength(2);
    expect(task().goalId).toBe(task("two").goalId);
    expect(task().sourceIds).toEqual(["one", "two"]);
    expect(mail.read(b).letters.find((m) => m.id === "four")).toMatchObject({ phase: "pending", reason: "dependency" });
    expect(chat.read().mail?.signals[b]).toBe("pending");
    publish(task().goalId);
    await advance(32);
    expect(chat.read().goals).toHaveLength(2);
    expect(mail.read(a).letters.filter((m) => m.from === b)).toMatchObject([
      { body: "Final public result", sourceIds: ["one", "two"] },
    ]);
    await advance(1);
    expect(chat.read().goals).toHaveLength(3);
    await advance(900);
    expect(plan).toHaveBeenCalledTimes(2);
    expect(mail.read(a).letters).toHaveLength(3);
    expect(chat.read().goals.map((g) => g.goalId)).toEqual([task("three").goalId, task("four").goalId]);
  });

  it("J30 preserves scope on invalid plans and retries failed checks without replaying accepted work", async () => {
    const { mail, chat } = host();
    mail.write(send("one"));
    mail.write(send("two", c));
    plan.mockRejectedValueOnce(new Error("unavailable"));
    await advance(600);
    expect(mail.read(b).letters.every((m) => m.reason === "planning")).toBe(true);
    plan.mockResolvedValueOnce([{ ids: ["one", "two"], title: "Mixed" }]);
    await advance(33);
    expect(chat.read().goals).toEqual([]);
    await advance(33);
    expect(chat.read().goals).toHaveLength(2);
    expect(task("two").goalId).not.toBe(task().goalId);
    plan.mockResolvedValueOnce([{ ids:["j"], title:"Publish", host:c }]);
    mail.write(send("j", a, "joi"));
    await advance(33);
    expect(task("j", "joi").workbenchId).toBe(c);
  });

  it("J31 expires after delivery, reopens in place, keeps permanently and never responds twice", async () => {
    const { mail, chat } = host();
    mail.write(send("one"));
    await advance(33);
    const goalId = task().goalId;
    expect(task().hideAt).toBeUndefined();
    publish(goalId);
    await mail.tick();
    await advance(299);
    expect(chat.read().goals[0]?.mail?.sourceIds).toEqual(["one"]);
    await advance(1);
    expect(task().hidden).toBe(true);
    expect(chat.read().goals).toHaveLength(0);
    expect(chat.read().reports).toHaveLength(0);
    expect(chat.read().messages.filter((m) => m.goalId === goalId)).toHaveLength(0);
    const open = () => mail.write({ action: "open", id: "one", owner: b });
    open();
    await advance(280);
    open();
    await advance(20);
    expect(chat.read().goals[0]?.goalId).toBe(goalId);
    mail.write({ action: "keep", owner: b, id: "one" });
    expect(task()).toMatchObject({ kept: true, hidden: false });
    expect(task().hideAt).toBeUndefined();
    await advance(500);
    mail.write({ action: "hide", owner: b, id: "one" });
    expect(task().hidden).toBe(true);
    open();
    publish(goalId, "Another round", "r2");
    await advance(360);
    expect(chat.read().goals[0]?.goalId).toBe(goalId);
    expect(mail.read(a).letters.filter((m) => m.from === b)).toHaveLength(1);
  });

  it("J31 keeps a task when an interjection is accepted before delivery", async () => {
    const { mail, inbox } = host();
    mail.write(send("one"));
    await advance(33);
    const goalInputId = task().goalId;
    await inbox.interject({ goalInputId, idempotencyKey: "before", text: "Use a white background." });
    publish(goalInputId);
    await advance(1);
    expect(task().kept).toBe(true);
    expect(task().hideAt).toBeUndefined();
  });

  it("reserves draft attachments, retains them on overflow and sends the ordered files to the receiving task", async () => {
    const { mail, desktop } = host();
    const { clock, ids, database, root } = fixture;
    const service = new JoiAttachmentService({ clock, ids, database, rootDirectory: join(root, "artifacts") });
    const upload = async (filename: string, size: number) => (await service.upload({
      filename, bytes: new Uint8Array(size), mimeType: "application/octet-stream",
    })).attachmentId;
    const first = await upload("first.bin", 8 * 1024 * 1024 - 1);
    const second = await upload("second.bin", 1);
    const last = await upload("last.bin", 1);
    const message = { ...send("draft-one"), attachmentIds: [second, first] };
    mail.write({ ...message, action: "draft" });
    expect(host().mail.read(a).drafts[0]?.attachments).toEqual([
      { attachmentId: second, filename: "second.bin", size: 1 },
      { attachmentId: first, filename: "first.bin", size: 8 * 1024 * 1024 - 1 },
    ]);
    expect(() => mail.write({ ...send("stolen", c), attachmentIds: [second] })).toThrow();
    for (const action of ["draft", "send"] as const) {
      expect(() => mail.write({ ...message, action, attachmentIds: [second, first, last] }))
        .toThrow(expect.objectContaining({ code: "mail_attachments_too_large" }));
    }
    expect(mail.read(a).drafts[0]?.attachments).toHaveLength(2);
    expect(mail.read(b).letters).toHaveLength(0);
    mail.write(message);
    mail.write(message);
    expect(mail.read(a).drafts).toHaveLength(0);
    expect(mail.read(b).letters[0]?.attachments).toEqual([
      { filename: "second.bin", size: 1 }, { filename: "first.bin", size: 8 * 1024 * 1024 - 1 },
    ]);
    await advance(33);
    expect(desktop.task(task("draft-one").goalId).files).toEqual(["second.bin", "first.bin"]);
    mail.write({ ...send("answer", b, a), replyTo: "draft-one", attachmentIds: [last] });
    expect(mail.read(a).letters.find(m => m.id === "answer")?.files).toEqual(["last.bin"]);
  });

  it("J32 sends only explicit attachments, keeps one card per request and adds each public reply once to its own context", async () => {
    const { chat, mail, desktop } = host();
    const { clock, ids, database, root } = fixture;
    const files = new JoiAttachmentService({ clock, ids, database, rootDirectory: join(root, "artifacts") });
    const file = await files.upload({
      filename: "cover.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("Cover"),
    });
    const { goalId } = await chat.send({ workbenchId: a, requestId: "start", intent: "TASK", text: "Private text" });
    if (!goalId) throw Error("Expected task");
    mail.write({ ...send("one"), origin: { goalId }, attachmentIds: [file.attachmentId] });
    mail.write({ ...send("two"), origin: { goalId } });
    expect(chat.read().goals).toHaveLength(1);
    expect(() => mail.write({ ...send("foreign", c), origin: { goalId } })).toThrow();
    expect(() => mail.write({ ...send("duplicate"), attachmentIds: [file.attachmentId] })).toThrow();
    plan.mockResolvedValueOnce([{ ids: ["one", "two"], title: "Cover" }]);
    await advance(33);
    expect(JSON.stringify(plan.mock.calls[0]?.[0].requests)).not.toContain("Private text");
    expect(desktop.task(task().goalId).files).toEqual(["cover.txt"]);
    const body = "Confirmed.\n" + "Full answer ".repeat(800) + "End.";
    publish(task().goalId, body);
    await mail.tick();
    mail.write({ ...send("extra", b, a), replyTo: "one" });
    await advance(600);
    const cards = chat.read().mail?.cards;
    expect(cards).toHaveLength(2);
    expect(cards?.[0]).toMatchObject({ goalId, to: b, phase: "done" });
    const replies = desktop.context(a, goalId)?.mailReplies;
    expect(replies?.map((r) => r.body)).toEqual([body, "Request extra"]);
    expect(desktop.context(b, task().goalId)?.mailReplies).toBeUndefined();
    expect(chat.read().goals).toHaveLength(1);
  });

  const phone = (services = host()) => {
    const { inbox, chat, mail } = services;
    const { clock, ids, database, root, partners } = fixture;
    const attachments = new JoiAttachmentService({ clock, ids, database, rootDirectory: join(root, "artifacts") });
    const feed = new SqliteJoiHomeFeedRepository(database);
    const server = new RemoteCommandService({ inbox, homeFeed: { load: () => feed.load(clock.now()) },
      mobile: { chat, partners, mail, attachments } });
    const mobile = async <T = Record<string, string>>(kind: string, args: object = {}) => {
      const response = await server.handle({ kind: "mobile." + kind, requestId: "wire", ...args }, "mobile");
      expect(response.error).toBeUndefined();
      let page = response.result as RemoteReadPage;
      let result = page.chunk;
      while (page.nextCursor) {
        page = (await server.handle({ kind: "read.next", cursor: page.nextCursor, requestId: "page" }, "mobile")).result as RemoteReadPage;
        result += page.chunk;
      }
      return JSON.parse(result) as T;
    };
    return { ...services, server, feed, mobile };
  };

  it("M03 creates a preset group once, dispatches two distinct tasks, and reads a revision on the host", async () => {
    const { mobile, chat } = phone();
    const initial = await mobile<{ scenes: { id: string; partnerIds: string[] }[]; revision: string }>("overview");
    expect(initial.scenes).toHaveLength(12);
    const selected = initial.scenes.find(s => s.id === "editorial");
    expect(selected?.partnerIds).toHaveLength(3);
    expect(await mobile("overview", { revision: initial.revision })).toEqual({ unchanged: true, revision: initial.revision });
    const command = { requestId: "from-phone", intent: "CREATE", text: "Editors", partnerIds: selected?.partnerIds };
    const created = await mobile("send", { command });
    expect(await mobile("send", { command })).toEqual(created);
    const workbenchId = created.workbenchId;
    expect(workbenchId).toBeTruthy();
    const createdView = await mobile<{ groups: { workbenchId: string }[]; goals: unknown[] }>("overview", { revision: initial.revision });
    expect(createdView.goals).toHaveLength(0);
    expect(createdView.groups.find(g => g.workbenchId === workbenchId)).toMatchObject({ partnerIds: selected?.partnerIds });
    const submit = (text: string) => mobile("send", { command: { intent: "TASK", workbenchId, fromGroup: workbenchId, text, requestId: text } });
    const one = await submit("Design a cover");
    fixture.clock.advance(200);
    const two = await submit("Write a story");
    expect(one.goalId).not.toEqual(two.goalId);
    expect(await submit("Write a story")).toEqual(two);
    expect(chat.read().goals).toHaveLength(2);
    expect(await mobile("task", { goalId: one.goalId })).toMatchObject({ original: "Design a cover" });
    await mobile("manage", { change: { action: "rename", workbenchId, name: "Magazine" } });
    expect(chat.read().groups.find(g => g.workbenchId === workbenchId)?.name).toBe("Magazine");
  });

  it("M02 projects a complete, labeled count table without treating IDs or truncated reports as a chart", async () => {
    const { mobile } = phone();
    const submitted = await mobile("send", { command: { workbenchId: a, requestId: "poll", intent: "TASK", text: "Poll" } });
    if (!submitted.goalId) throw Error("Missing task");
    const table = "Reader poll\n\n|Topic|Votes|\n|:---|---:|\n|Design|4|\n|Writing|7|";
    publish(submitted.goalId, table, "poll");
    publish(submitted.goalId, table.replace("Votes", "ID"), "ids");
    publish(submitted.goalId, table + "\n|Other |2 items|", "mixed");
    publish(submitted.goalId, table + "\n|" + "A".repeat(401) + "|12|", "partial");
    const { reports } = await mobile<{ reports: { resultId: string; breakdown?: unknown }[] }>("overview");
    expect(reports.find(r => r.resultId === "poll")?.breakdown).toEqual({
      title: "Reader poll", metric: "Votes", rows: [{ label: "Design", value: 4 }, { label: "Writing", value: 7 }],
    });
    expect(reports.filter(r => r.breakdown)).toHaveLength(1);
  });

  it("M06 streams an attachment, recovers the draft after a new connection and delivers it once", async () => {
    const { mobile, server, mail } = phone();
    const upload = { filename: "proof.txt", mimeType: "text/plain", uploadId: "pair-upload", total: 6, purpose: "mail" };
    expect(await mobile("upload", { ...upload, data: btoa("abc"), offset: 0 })).toEqual({ offset: 3 });
    const { attachmentId } = await mobile("upload", { ...upload, data: btoa("def"), offset: 3 });
    expect(attachmentId).toBeTruthy();
    const command = { ...send("from-phone", "joi", a), attachmentIds: [attachmentId] };
    await mobile("mail.write", { command: { ...command, action: "draft" } });
    server.release("mobile");
    expect(await mobile("mail.list", { folder: "drafts" })).toMatchObject({ items: [{ owner: "joi", attachmentCount: 1 }] });
    expect(await mobile("mail.get", { owner: "joi", id: command.id, draft: true })).toMatchObject({
      letter: { attachments: [{ attachmentId, filename: "proof.txt", size: 6 }] },
    });
    await mobile("mail.write", { command });
    expect(mail.read("joi").drafts).toEqual([]);
    expect(await mobile("mail.list", { folder: "inbox", query: "Joi" })).toMatchObject({ items: [{ owner: a, attachmentCount: 1 }] });
    expect(await mobile("mail.get", { owner: a, id: command.id })).toMatchObject({
      letter: { attachments: [{ filename: "proof.txt", size: 6 }] },
    });
    expect(await mobile("mail.get", { owner: "joi", id: command.id })).toHaveProperty("letter.id", command.id);
    expect(mail.read(a).letters).toHaveLength(1);
  });

  it("M04–M08 creates one source per new mobile mention, couples replies to that task and reopens it on continuation", async () => {
    const { chat, mail, desktop, feed, mobile } = phone();
    const command = { ...send("phone"), origin: {} };
    const created = await mobile("mail.write", { command });
    const goalId = created.goalId;
    expect(goalId).toBeTruthy();
    if (!goalId) throw Error("Missing source");
    expect(await mobile("mail.write", { command })).toEqual(created);
    expect(chat.read().goals).toHaveLength(1);
    expect((await feed.load(fixture.clock.now())).goals.find(g => g.goalId === goalId)?.status).toBe("RUNNING");
    const other = await mobile("send", { command: { workbenchId: a, requestId: "unrelated", intent: "TASK", text: "Other" } });
    expect(other.goalId).not.toEqual(goalId);
    expect(await mobile("task", { goalId })).toMatchObject({ letters: [{ id: "phone", goalId }] });
    expect(await mobile("mail.get", { owner: a, id: "phone" })).toMatchObject({ originGoalId: goalId });
    expect(await mobile("mail.get", { owner: b, id: "phone" })).not.toHaveProperty("originGoalId");
    expect(await mobile("task", { goalId: other.goalId })).toMatchObject({ letters: [] });
    await advance(33, mail);
    const job = task("phone");
    publish(job.goalId);
    await mail.tick();
    expect((await feed.load(fixture.clock.now())).goals.find(g => g.goalId === goalId)?.status).toBe("COMPLETED");
    expect(await mobile("task", { goalId })).toMatchObject({ letters: [{ id: "phone", replies: [{ preview: "Final public result" }] }] });
    expect(await mobile("mail.get", { owner: b, id: "phone" })).toMatchObject({ letter: { task: { goalId: job.goalId } } });
    await mobile("mail.write", { command: { action: "hide", owner: b, id: "phone" } });
    expect(chat.read().goals.some(g => g.goalId === job.goalId)).toBe(false);
    await mobile("mail.write", { command: { action: "open", owner: b, id: "phone" } });
    await mobile("mail.write", { command: { action: "keep", owner: b, id: "phone" } });
    expect(task("phone").kept).toBe(true);
    await mobile("continue", { goalId, mode: "retry", text: "Follow up", idempotencyKey: "stable" });
    expect(desktop.task(goalId).continuations).toHaveLength(1);
    expect((await feed.load(fixture.clock.now())).goals.find(g => g.goalId === goalId)?.status).not.toBe("COMPLETED");
  });

  it("J32 carries a card sent in an empty group into the first ordinary task only", async () => {
    const { chat, mail, desktop } = host();
    mail.write({ ...send("one"), origin: {} });
    mail.write({ ...send("extra", b, a), replyTo: "one" });
    expect(chat.read().mail?.cards[0]?.goalId).toBeUndefined();
    const first = await chat.send({ workbenchId: a, requestId: "start", intent: "TASK", text: "First" });
    const second = await chat.send({ workbenchId: a, requestId: "other", intent: "TASK", text: "Second" });
    if (!first.goalId || !second.goalId) throw Error("Missing tasks");
    expect(chat.read().mail?.cards[0]?.goalId).toBe(first.goalId);
    expect(desktop.context(a, first.goalId)?.mailReplies?.[0]?.body).toBe("Request extra");
    expect(desktop.context(a, second.goalId)?.mailReplies).toBeUndefined();
  });

  it("J29 invalidates an open inbox when a second request arrives with the same signal", () => {
    const { mail, chat } = host();
    mail.write(send("one"));
    const first = chat.read().mail;
    mail.write(send("two"));
    const next = chat.read().mail;
    expect(next?.signals).toEqual(first?.signals);
    expect(next).not.toEqual(first);
    expect(chat.read().mail).toEqual(next);
  });

  it("J30 recovers lost dispatch acknowledgments and delivers only the first published reply after a failed attempt", async () => {
    const { mail, chat, inbox } = host();
    mail.write(send("one"));
    const accept = inbox.accept.bind(inbox);
    const dispatch = vi
      .spyOn(inbox, "accept")
      .mockRejectedValueOnce(Error("offline"))
      .mockImplementationOnce(async (input) => {
        await accept(input);
        throw Error("lost ack");
      });
    await advance(33, mail);
    expect(mail.read(b).letters[0]).toMatchObject({ phase: "pending", reason: "dispatch" });
    await advance(32, mail);
    expect(dispatch).toHaveBeenCalledTimes(1);
    await advance(1, mail);
    const job = task();
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls[0]?.[0].idempotencyKey).toBe(dispatch.mock.calls[1]?.[0].idempotencyKey);
    expect(chat.read().goals).toHaveLength(1);
    expect(mail.read(b).letters[0]?.reason).toBeUndefined();
    publish(job.goalId);
    vi.spyOn(SqliteMailbox.prototype, "deliver").mockImplementationOnce(() => {
      throw Error("offline");
    });
    await advance(1, mail);
    expect(task()).toMatchObject({ deliveryFailed: true, hidden: false });
    expect(task().hideAt).toBeUndefined();
    expect(chat.read().mail?.signals[b]).toEqual("running");
    publish(job.goalId, "Later result", "r2");
    await advance(3, mail);
    expect(mail.read(a).letters).toHaveLength(1);
    mail.write({ action: "retry", owner: b, id: "one" });
    await Promise.all([mail.tick(), host().mail.tick()]);
    expect(mail.read(a).letters.filter((m) => m.from === b)).toMatchObject([{ body: "Final public result" }]);
    expect(task().hideAt).toBeDefined();
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(plan).toHaveBeenCalledTimes(1);
  });

  it("J31 hides old links and the home feed as a unit, and brings them back on open", async () => {
    const { mail, desktop } = host();
    const feed = new SqliteJoiHomeFeedRepository(fixture.database);
    mail.write(send("one"));
    await advance(33);
    const { goalId } = task();
    publish(goalId);
    await mail.tick();
    expect((await feed.load(fixture.clock.now())).goals.some((g) => g.goalId === goalId)).toBe(true);
    expect(await feed.getGoalResult(goalId, "r1")).not.toBeNull();
    await advance(300);
    expect((await feed.load(fixture.clock.now())).goals.some((g) => g.goalId === goalId)).toBe(false);
    expect(() => desktop.task(goalId)).toThrow();
    expect(await feed.getGoalResult(goalId, "r1")).toBeNull();
    expect(await feed.listGoalResults(goalId)).toBeNull();
    expect(await feed.listGoalTurns(goalId)).toBeNull();
    expect(await feed.loadGoalDetail(goalId, {})).toBeNull();
    expect(await feed.listGoalArtifacts(goalId)).toBeNull();
    mail.write({ action: "open", owner: b, id: "one" });
    expect(await feed.getGoalResult(goalId, "r1")).not.toBeNull();
  });

  it("J30 renders requests only inside the host group and keeps the body out of the home prompt", async () => {
    const { mail, chat, desktop } = host();
    mail.write(send("one"));
    await advance(33);
    const { goalId } = task();
    expect(chat.read().messages.filter((m) => m.goalId === goalId)).toMatchObject([{ fromGroup: b, input: "Cover one" }]);
    expect(desktop.task(goalId).original).toContain("Request one");
  });

  it("J31 keeps a delivered task when another group is mentioned but leaves new independent tasks alone", async () => {
    const { mail, chat } = host();
    mail.write(send("one"));
    mail.write(send("two"));
    await advance(33);
    publish(task().goalId);
    publish(task("two").goalId, "Second", "r2");
    await mail.tick();
    const { goalId } = task();
    await chat.send({ workbenchId: b, requestId: "new", intent: "TASK", text: "New independent task" });
    expect(task().kept).toBe(false);
    mail.write({ ...send("forward", b, c), origin: { goalId } });
    expect(task().kept).toBe(true);
    await advance(300);
    expect(task().hidden).toBe(false);
    expect(task("two").hidden).toBe(true);
  });

  it("J30 leaves arrivals during a slow plan for the next interval and dispatches independent groups immediately", async () => {
    const { mail, chat } = host();
    mail.write(send("one"));
    let finish!: () => void;
    plan.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve([
              { ids: ["one"], title: "First" },
              { ids: ["two"], title: "Not in snapshot" },
            ]);
        }),
    );
    const pending = advance(33, mail);
    expect(plan).toHaveBeenCalledTimes(1);
    mail.write(send("two"));
    mail.write(send("other", b, c));
    await advance(33, mail);
    expect(task("other", c).workbenchId).toBe(c);
    expect(chat.read().goals).toHaveLength(1);
    finish();
    await pending;
    expect(chat.read().goals).toHaveLength(2);
    await mail.tick();
    expect(chat.read().goals).toHaveLength(3);
    expect(plan).toHaveBeenCalledTimes(3);
  });

  it("J30 rechecks membership, archival and the current model without consuming the request", async () => {
    const { mail, chat } = host();
    mail.write(send("one"));
    await chat.manage({ action: "archive", workbenchId: b });
    await advance(33);
    expect(mail.read(b).letters[0]?.reason).toBe("archived");
    expect(plan).not.toHaveBeenCalled();
    await chat.manage({ action: "restore", workbenchId: b });
    const members = chat.read().groups.find((g) => g.workbenchId === b)?.partnerIds ?? [];
    fixture.database.transaction((db) => db.prepare("UPDATE desktop_groups SET partner_ids='[]' WHERE workbench_id=?").run(b));
    await advance(33);
    expect(mail.read(b).letters[0]?.reason).toBe("members");
    expect(plan).not.toHaveBeenCalled();
    await chat.manage({ action: "invite", workbenchId: b, partnerIds: members });
    plan.mockRejectedValueOnce(new DomainError("model_source_not_ready", "Offline"));
    await advance(33);
    expect(mail.read(b).letters[0]?.reason).toBe("model");
    await advance(33);
    expect(task().workbenchId).toBe(b);
    expect(chat.read().goals).toHaveLength(1);
  });

  it("J31 distinguishes a human answer from a timeout default on the same group", async () => {
    const { mail } = host();
    mail.write(send("one"));
    mail.write(send("two"));
    await advance(33);
    const { database, clock } = fixture;
    for (const id of ["one", "two"]) {
      const { goalId } = task(id);
      const now = clock.now().toISOString();
      database.transaction((db) => {
        const q = enqueueUserQuestionInTransaction(
          db,
          {
            questionId: id,
            version: 1,
            scope: { kind: "GOAL", id: goalId },
            ownerId: goalId,
            sourceName: "Joi",
            question: "Which cover?",
            kind: "QUESTION",
            options: [],
            multiSelect: false,
            allowCustom: true,
            defaultAnswer: "Default",
            defaultOptionIds: [],
            status: "QUEUED",
            createdAt: now,
            delivery: "PENDING",
          },
          now,
        );
        const at = id === "one" ? now : (q.expiresAt ?? now);
        const answer = answerUserQuestionInTransaction(
          db,
          id,
          q.version,
          { text: "Confirmed", selectedOptionIds: [], source: id === "one" ? "USER" : "TIMEOUT_DEFAULT", answeredAt: at },
          at,
        );
        expect(answer?.status).toBe("ANSWERED");
      });
    }
    expect(task("one").kept).toBe(true);
    expect(task("two").kept).toBe(false);
  });

  it("J32 shows all distinct public replies for a task in the right pane without duplicating merged deliveries", async () => {
    const { mail, chat } = host();
    const { goalId } = await chat.send({ workbenchId: a, intent: "TASK", requestId: "brief", text: "Editorial brief" });
    if (!goalId) throw Error("Missing goal");
    mail.write({ ...send("one"), origin: { goalId } });
    mail.write({ ...send("ack", b, a), replyTo: "one" });
    await advance(33);
    publish(task().goalId);
    await mail.tick();
    const { cards = [] } = chat.read().mail ?? {};
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      replies: [{ id: "ack", preview: "Request ack" }, { preview: "Final public result" }],
    });
  });

  it("J30 renders an automatically derived subject once and preserves custom subject lines", async () => {
    const { mail, desktop } = host();
    const body = "核实读者投票结果并给出选题方向";
    mail.write({ ...send("one"), subject: body, body, origin: {} });
    mail.write({ ...send("two"), subject: "主题", body: "正文" });
    await advance(33);
    expect(desktop.task(task().goalId).original).toBe(body);
    expect(desktop.task(task("two").goalId).original).toBe("主题\n正文");
  });

  it("J31 keeps the exact task on an accepted follow-up, including retry and restart, without mailing the second report", async () => {
    const { inbox, mail, chat, desktop } = host();
    mail.write(send("one"));
    await advance(33);
    const { goalId } = task();
    publish(goalId);
    await mail.tick();
    expect(task().hideAt).toBeDefined();
    const input = { inputId: goalId, requestId: "round-two", text: "Continue with the alternate cover" };
    await expect(inbox.retry({ ...input, partnerId: "missing" })).rejects.toMatchObject({ code: "chat_target_changed" });
    expect(task().kept).toBe(false);
    await inbox.retry(input);
    await host().inbox.retry(input);
    expect(task().kept).toBe(true);
    expect(desktop.task(goalId).continuations).toHaveLength(1);
    publish(goalId, "Second result", "r2");
    await advance(301);
    expect(chat.read().goals.map((g) => g.goalId)).toEqual([goalId]);
    expect(mail.read(a).letters.filter((m) => m.from === b)).toMatchObject([{ body: "Final public result" }]);
  });
  it("J32 never merges distinct task contexts of one sender, even with an invalid model decision", async () => {
    const { mail, chat, desktop } = host();
    const first = await chat.send({ workbenchId: a, requestId: "sourceA", text: "Weekly issue", intent: "TASK" });
    const second = await chat.send({ workbenchId: a, requestId: "sourceB", text: "Blog post", intent: "TASK" });
    if (!first.goalId || !second.goalId) throw Error("Missing tasks");
    mail.write({ ...send("one"), origin: { goalId: first.goalId } });
    mail.write({ ...send("two"), origin: { goalId: second.goalId } });
    plan.mockResolvedValueOnce([{ ids: ["one", "two"], title: "Invalid shared work" }]);
    await advance(33);
    expect(mail.read(b).letters.every((m) => m.phase === "pending")).toBe(true);
    await advance(33);
    expect(task("one").goalId).not.toEqual(task("two").goalId);
    publish(task("one").goalId);
    await mail.tick();
    expect(desktop.context(a, first.goalId)?.mailReplies).toHaveLength(1);
    expect(desktop.context(a, second.goalId)?.mailReplies).toBeUndefined();
  });

  it("J30 includes a deferred request's newly finished dependency in the next plan without sharing the answer", async () => {
    const { mail } = host();
    mail.write(send("one"));
    mail.write(send("two", c));
    plan.mockResolvedValueOnce([
      { ids: ["one"], title: "Prepare cover" },
      { ids: ["two"], defer: "dependency" },
    ]);
    await advance(33);
    await advance(1);
    publish(task().goalId, "Private first delivery");
    await advance(32);
    expect(plan.mock.calls[1]?.[0]).toMatchObject({
      requests: [{ id: "two", previousDeferral: "dependency" }],
      completed: [{ host: b, title: "Prepare cover", status: "COMPLETED" }],
    });
    expect(JSON.stringify(plan.mock.calls[1]?.[0])).not.toContain("Private first delivery");
    expect(task("two").workbenchId).toBe(b);
  });

  it("J30 fences stale plans across two connections and preserves a single dispatch and reply", async () => {
    const { mail, chat } = host();
    const { root, database, clock, ids, partners } = fixture;
    mail.write(send("one"));
    const second = await openRuntimeDatabase({
      databasePath: join(root, "runtime.sqlite"),
      migrationsDirectory: resolve("resources/migrations"),
    });
    try {
      const store = new SqliteMailbox(second);
      const other = new MailboxService({
        store,
        clock,
        ids,
        planner: { plan },
        inbox: new JoiInboxService({
          clock,
          ids,
          partners,
          repository: new SqliteJoiInboxRepository(second, clock),
        }),
      });
      let release: () => void = () => undefined;
      plan.mockImplementationOnce(
        () =>
          new Promise((resolvePlan) => {
            release = () => resolvePlan([{ ids: ["one"], title: "Stale task" }]);
          }),
      );
      const pending = advance(33, mail);
      await other.tick();
      expect(plan).toHaveBeenCalledTimes(1);
      await advance(33, other);
      release();
      await pending;
      expect(chat.read().goals).toHaveLength(1);
      expect(task().title).not.toBe("Stale task");
      publish(task().goalId);
      await Promise.all([mail.tick(), other.tick()]);
      expect(store.read(a).letters.filter((m) => m.from === b)).toHaveLength(1);
      expect(database.transaction((db) => db.prepare("SELECT COUNT(*) n FROM desktop_mail_jobs").get()?.n)).toEqual(1);
    } finally {
      second.close();
    }
  });

  it("J30 includes the status of untitled work without copying private task text into the plan", async () => {
    const { chat, mail } = host();
    const { goalId } = await chat.send({ workbenchId: b, requestId: "pending", intent: "TASK", text: "Private untitled text" });
    if (!goalId) throw Error("Missing task");
    fixture.database.transaction((db) => {
      db.prepare("UPDATE desktop_tasks SET title=NULL WHERE goal_id=?").run(goalId);
    });
    mail.write(send("one"));
    await advance(33);
    const batch = plan.mock.calls[0]?.[0];
    expect(JSON.stringify(batch)).not.toContain("Private untitled text");
    expect(batch?.active.map((item) => item.host)).toContain(b);
    expect(task().workbenchId).toBe(b);
  });
});
