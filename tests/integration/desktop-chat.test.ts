import { join } from "node:path";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { WorkAttachmentStager } from "../../src/main/infrastructure/workspace/workspace-attachment-stager.js";
import { openRuntimeDatabaseFixture } from "../support/runtime-database-fixture.js";
import { JoiAttachmentService } from "../../src/main/infrastructure/artifacts/joi-attachment-service.js";
import { DesktopChatService } from "../../src/main/application/joi/desktop-chat-service.js";
import { JoiInboxService } from "../../src/main/application/joi/joi-inbox-service.js";
import type { ChatModel } from "../../src/main/application/ports/desktop-chat.js";
import { SqliteDesktopChat } from "../../src/main/infrastructure/persistence/sqlite-desktop-chat.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture.js";

function storage({ database, clock, ids, root }: RuntimeFixture) {
  return new JoiAttachmentService({ database, clock, ids, rootDirectory: join(root, "artifacts") });
}
async function upload(fixture: RuntimeFixture, filename: string) {
  return storage(fixture).upload({
    filename,
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("Synthetic count is 118."),
  });
}

describe("J02–08, J13–15, J18, J23–28 desktop chat", () => {
  let fixture: RuntimeFixture;
  const model = vi.fn<ChatModel["decide"]>();
  function host() {
    const { clock, database, ids, partners } = fixture;
    const inbox = new JoiInboxService({ clock, ids, partners, repository: new SqliteJoiInboxRepository(database, clock) });
    return {
      inbox,
      chat: new DesktopChatService({
        clock,
        ids,
        inbox,
        attachments: storage(fixture),
        model: { decide: model },
        partners,
        store: new SqliteDesktopChat(database),
      }),
    };
  }
  it("J14 J15 handles an explicit create request locally only when there is no usable model, never a how-to question", async () => {
    const { chat } = host();
    const input = { requestId: "local-from-chat", intent: "AUTO" as const, text: "帮我新建一个叫春季计划的群，整理会议纪要" };
    const reply = await chat.send(input);
    expect(reply).toMatchObject({ kind: "created", local: true, title: "春季计划" });
    expect(chat.read().groups.find((item) => item.workbenchId === reply.workbenchId)?.partnerIds).toEqual([
      "scenario_starter_lime",
    ]);
    expect(await chat.send(input)).toEqual(reply);
    expect(chat.read().messages).toHaveLength(1);
    await expect(chat.send({ ...input, requestId: "not-create", text: "怎么建群？" })).rejects.toMatchObject({
      code: "model_source_not_ready",
    });
    for (const text of [
      "开发群里发过的文件在哪？",
      "开发群的进展",
      "开会群里有谁",
      "建群需要提前选人吗？",
      "创建群聊的步骤是什么",
      "Open the group settings",
      "Make the group name shorter",
    ]) {
      await expect(chat.send({ ...input, requestId: "inquiry", text })).rejects.toMatchObject({ code: "model_source_not_ready" });
    }
    expect(chat.read().messages).toHaveLength(1);
  });
  beforeEach(async () => {
    model.mockReset().mockResolvedValue(null);
    fixture = await createRuntimeFixture();
    await fixture.partners.ensureStarters();
  });
  afterEach(async () => {
    await fixture.close();
  });

  it("keeps paths in chat bodies across reloads and masks secrets", async () => {
    const { chat } = host();
    const path = "C:\\Users\\author\\workspaces\\abc\\报告.md";
    model.mockResolvedValueOnce({ kind: "reply", text: "已保存 " + path + " token=hidden" });
    const message = await chat.send({ intent: "CHAT", requestId: "path", text: "检查 " + path });
    expect(message).toMatchObject({ input: "检查 " + path, reply: "已保存 " + path + " token=[redacted]" });
    expect(host().chat.read().messages).toContainEqual(message);
  });

  it("limits live turns to visible user goals, including changes while a poll is open", async () => {
    const { chat } = host();
    const workbenchId = (await chat.send(create)).workbenchId;
    if (!workbenchId) throw Error("Missing workbench");
    const store = new SqliteDesktopChat(fixture.database);
    const now = fixture.clock.now().toISOString();
    const ids = ["visible", "hidden", "dismissed", "joi_recovery:goal:visible", "missing"];
    fixture.database.transaction(db => {
      const insert = db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at,dismissed_at)
        VALUES (?,?,'fixture','CONSUMED',?,?,?,?)`);
      for (const id of ids.slice(0, 4)) insert.run(id, id, workbenchId, now, now, id === "dismissed" ? now : null);
      db.prepare(`INSERT INTO desktop_mail_jobs(id,owner,sender,workbench_id,title,created_at,goal_id,hidden)
        VALUES ('mail','owner','sender',?,'fixture',?,'hidden',1)`).run(workbenchId, now);
    });
    expect(store.visibleProgressGoals(ids)).toEqual(new Set(["visible"]));
    fixture.database.transaction(db => db.prepare("UPDATE desktop_mail_jobs SET hidden=0 WHERE id='mail'").run());
    expect(store.visibleProgressGoals(ids)).toEqual(new Set(["visible", "hidden"]));
    fixture.database.transaction(db => db.prepare("UPDATE desktop_groups SET deleted_at=? WHERE workbench_id=?").run(now, workbenchId));
    expect(store.visibleProgressGoals(ids).size).toBe(0);
  });

  it("J07 manages an individual task without reading unrelated groups or histories", async () => {
    const { chat } = host();
    const workbenchId = (await chat.send(create)).workbenchId;
    if (!workbenchId) throw Error("Missing workbench");
    const other = (await chat.send({ ...create, requestId: "another", text: "另一个群" })).workbenchId;
    if (!other) throw Error("Missing second workbench");
    const { goalId } = await chat.send({ intent: "TASK", workbenchId, requestId: "single", text: "Write a note" });
    if (!goalId) throw Error("Missing task");
    const read = vi.spyOn(SqliteDesktopChat.prototype, "read");
    try {
      await expect(chat.manage({ workbenchId: other, goalId, action: "rename", name: "wrong" }))
        .rejects.toMatchObject({ code: "goal_not_found" });
      await chat.manage({ workbenchId, goalId, action: "rename", name: "Short title" });
      await chat.manage({ workbenchId, goalId, action: "archive" });
      await chat.manage({ workbenchId, goalId, action: "restore" });
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
    expect(chat.read().goals.find((item) => item.goalId === goalId)).toMatchObject({ title: "Short title", archived: false });
  });

  it("J07 removes long histories atomically with one set of dismissal statements and no message bodies", async () => {
    const { chat } = host();
    const workbenchId = (await chat.send(create)).workbenchId;
    if (!workbenchId) throw Error("Missing workbench");
    const now = fixture.clock.now().toISOString();
    const connection = fixture.database.transaction((db) => {
      const insert = db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?)`);
      for (let i = 0; i < 100; i++) {
        const id = `history-${String(i)}`;
        insert.run(id, id, "Test", i === 99 ? "PENDING" : "CONSUMED", workbenchId, now, now);
      }
      return db;
    });
    await expect(chat.manage({ workbenchId, action: "delete" })).rejects.toMatchObject({ code: "workbench_busy" });
    expect(chat.read().goals.filter((goal) => goal.workbenchId === workbenchId)).toHaveLength(100);
    fixture.database.transaction((db) => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id='history-99'").run());
    const prepare = vi.spyOn(connection, "prepare");
    try {
      await chat.manage({ workbenchId, action: "delete" });
      const sql = prepare.mock.calls.map(([query]) => query);
      expect(sql.filter((query) => /UPDATE joi_inbox_messages\s+SET dismissed_at/u.test(query))).toHaveLength(1);
      expect(sql.some((query) => query.includes("SELECT * FROM joi_inbox_messages"))).toBe(false);
      const cancel = sql.find(query => query.startsWith("UPDATE joi_automation_runs"));
      if (!cancel) throw Error("Missing cancellation of linked schedules");
      const plan = connection.prepare("EXPLAIN QUERY PLAN " + cancel).all(now, "history-0");
      expect(plan.map(row => String(row.detail)).join(" ")).toContain("idx_joi_automation_runs_routine");
    } finally {
      prepare.mockRestore();
    }
    expect(chat.read().goals.some((goal) => goal.workbenchId === workbenchId)).toBe(false);
  });

  it("J03 J07 rejects references to retired workbenches without redirecting them to a same-name group", async () => {
    const { chat } = host();
    const room = (await chat.send(create)).workbenchId;
    if (!room) throw Error("Missing group");
    expect(chat.read("groups").groups).toHaveLength(1);
    expect(chat.read("groups").messages).toEqual([]);
    const task = { intent: "TASK" as const, workbenchId: room, requestId: "continue", text: "More notes" };
    await expect(chat.send({ ...task, fromGroup: room, fromGoal: "missing" })).rejects.toMatchObject({ code: "goal_not_found" });
    await expect(chat.manage({ workbenchId: room, action: "rename", name: " " })).rejects.toMatchObject({ code: "workbench_name_invalid" });
    await expect(chat.manage({ workbenchId: room, action: "archive", goalId: "missing" })).rejects.toMatchObject({ code: "goal_not_found" });
    await chat.manage({ workbenchId: room, action: "archive" });
    await expect(chat.send({ ...task, fromGroup: room })).rejects.toMatchObject({ code: "workbench_not_found" });
    expect(chat.read().goals).toHaveLength(0);
    await chat.manage({ workbenchId: room, action: "restore" });
    expect(chat.read("groups").groups[0]).toMatchObject({ workbenchId: room, archived: false });
  });

  it("J13 rejects changed requests while a submission is pending and deduplicates identical ones", async () => {
    const { chat } = host();
    await expect(chat.send({ ...create, text: " " })).rejects.toMatchObject({ code: "joi_message_invalid" });
    await expect(chat.send({ ...create, requestId: "" })).rejects.toMatchObject({ code: "joi_message_invalid" });
    model.mockResolvedValue(proposal);
    const first = chat.send(create);
    const same = chat.send(create);
    await expect(chat.send({ ...create, text: "different" })).rejects.toMatchObject({ code: "chat_request_conflict" });
    expect(await same).toEqual(await first);
    expect(model).toHaveBeenCalledTimes(1);
    expect(chat.read().groups).toHaveLength(1);
    const picker = vi.fn().mockResolvedValue(null);
    expect(await chat.chooseDirectory("owner", picker, "stale", true)).toBeNull();
    await expect(chat.chooseDirectory("owner", picker)).rejects.toMatchObject({ code: "chat_directory_unavailable" });
    expect(picker).not.toHaveBeenCalled();
  });

  it("J14 J28 keeps unassigned deliverables intact after a failed chat-only answer", async () => {
    const { chat } = host();
    const parts = [{ taskTitle: "Story", excerpt: "Write a story" }, { taskTitle: "Cover", excerpt: "Draw a cover" }];
    model.mockResolvedValueOnce({ kind: "task", taskTitle: "Issue", deliverables: parts });
    const choice = await chat.send({ intent: "AUTO", requestId: "choice", text: "Deliver separately: Write a story, Draw a cover." });
    expect(choice).toMatchObject({ kind: "choose", deliverables: parts, version: 1 });
    const answer = { requestId: "answer", text: "Discuss", intent: "ANSWER" as const, onlyChat: true, version: 1 };
    await expect(chat.send(answer)).rejects.toMatchObject({ code: "chat_question_stale" });
    const addressed = { ...answer, questionId: choice.requestId };
    await expect(chat.send(addressed)).rejects.toMatchObject({ code: "model_source_not_ready" });
    model.mockResolvedValueOnce({ kind: "reply", text: "Discuss the two parts" });
    expect(await chat.send(addressed)).toMatchObject({ kind: "reply", questionId: "choice" });
    expect(chat.read().goals).toHaveLength(0);
  });

  it("J14 preserves the requested intent when the model returns an incompatible decision", async () => {
    const { chat } = host();
    model.mockResolvedValueOnce({ kind: "reply", text: "No room" });
    await expect(chat.send(create)).rejects.toMatchObject({ code: "chat_invalid_proposal" });
    model.mockResolvedValueOnce(proposal);
    await expect(chat.send({ ...create, intent: "CHAT" })).rejects.toMatchObject({ code: "chat_invalid_proposal" });
    expect(chat.read().groups).toHaveLength(0);
  });

  const create = { intent: "CREATE" as const, requestId: "stable-create", text: "Organize meeting notes" };

  it("J27 reopens a saved profile from the runtime database and reads the managed copy", async () => {
    const { chat } = host();
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw Error("Missing synthetic group");
    const file = await upload(fixture, "retained.md");
    await chat.manage({ action: "rename", workbenchId, name: "Notes", scopeSummary: "Archive", profileAttachmentIds: [file.attachmentId] });
    fixture.database.close();
    const database = await openRuntimeDatabaseFixture(join(fixture.root, "runtime.sqlite"));
    try {
      const group = new SqliteDesktopChat(database).read("groups").groups.find(item => item.workbenchId === workbenchId);
      expect(group).toMatchObject({ scopeSummary: "Archive", profileAttachments: [file] });
      const copy = await storage({ ...fixture, database }).read(group?.profileAttachments?.[0]?.attachmentId ?? "");
      expect(new TextDecoder().decode(copy.bytes)).toBe("Synthetic count is 118.");
    } finally {
      database.close();
    }
  });

  it("J27 persists profile text and managed files for just this group across replacement and removal", async () => {
    const { chat } = host();
    const { workbenchId } = await chat.send(create);
    const other = (await chat.send({ ...create, requestId: "other", text: "Other group" })).workbenchId;
    if (!workbenchId || !other) throw Error("Missing synthetic groups");
    const source = join(fixture.root, "guide.md");
    await writeFile(source, "# Meeting guide");
    const file = await storage(fixture).upload({ filename: "guide.md", mimeType: "text/markdown", bytes: await readFile(source) });
    await unlink(source);
    const change = { action: "rename" as const, workbenchId, name: "Weekly", scopeSummary: "  Weekly planning\nTeam notes  " };
    await chat.manage({ ...change, profileAttachmentIds: [file.attachmentId] });
    const profile = () => host().chat.read("groups").groups.find(g => g.workbenchId === workbenchId);
    expect(profile()).toMatchObject({ name: "Weekly", scopeSummary: "Weekly planning\nTeam notes", profileAttachments: [file] });
    expect(JSON.stringify(profile())).not.toContain("# Meeting guide");
    expect(await fixture.workbenches.getWorkbench(workbenchId)).toMatchObject({
      profile: { scopeSummary: "Weekly planning\nTeam notes" }, profileAttachments: [file],
    });
    expect(await fixture.workbenches.getWorkbench(other)).not.toHaveProperty("profileAttachments");
    await expect(chat.manage({ ...change, workbenchId: other, profileAttachmentIds: [file.attachmentId] }))
      .rejects.toMatchObject({ code: "joi_attachment_already_bound" });
    expect(await fixture.workbenches.getWorkbench(other)).not.toHaveProperty("profileAttachments");
    await expect(chat.manage({ ...change, name: "Wrong", profileAttachmentIds: [file.attachmentId, file.attachmentId] }))
      .rejects.toMatchObject({ code: "joi_attachments_invalid" });
    expect(profile()).toMatchObject({ name: "Weekly", profileAttachments: [file] });
    const { goalId } = await chat.send({ intent: "TASK", requestId: "read-guide", workbenchId, text: "Prepare notes" });
    if (!goalId) throw Error("Missing task");
    const stager = new WorkAttachmentStager({ database: fixture.database, attachments: storage(fixture), taskDirectory: fixture.root });
    const staged = await stager.stage({ inputId: goalId, workId: "first", workspacePath: fixture.root });
    expect(staged).toHaveLength(1);
    expect(await readFile(join(fixture.root, "first", staged[0]?.relativePath ?? ""), "utf8")).toBe("# Meeting guide");
    const updated = await upload(fixture, "replacement.txt");
    await chat.manage({ ...change, profileAttachmentIds: [updated.attachmentId] });
    await chat.manage({ action: "rename", workbenchId, name: "Revised" });
    expect(profile()).toMatchObject({ name: "Revised", scopeSummary: "Weekly planning\nTeam notes", profileAttachments: [updated] });
    expect(await stager.stage({ inputId: goalId, workId: "next", workspacePath: fixture.root })).toMatchObject([{ filename: "replacement.txt" }]);
    await chat.manage({ ...change, scopeSummary: "", profileAttachmentIds: [] });
    expect(profile()).not.toHaveProperty("profileAttachments");
    expect((await fixture.workbenches.getWorkbench(workbenchId))?.profile.scopeSummary).toBe("Weekly");
    expect(await stager.stage({ inputId: goalId, workId: "last", workspacePath: fixture.root })).toEqual([]);
  });

  it("J27 rejects missing and binary profile files without changing the saved group", async () => {
    const { chat } = host();
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw Error("Missing synthetic group");
    const file = await upload(fixture, "valid.txt");
    const change = { action: "rename" as const, workbenchId, name: "Original", profileAttachmentIds: [file.attachmentId] };
    await chat.manage(change);
    const binary = await storage(fixture).upload({ filename: "binary.md", mimeType: "text/plain", bytes: new Uint8Array([65, 0, 66]) });
    for (const id of ["missing", binary.attachmentId]) {
      await expect(chat.manage({ ...change, name: "Invalid", profileAttachmentIds: [file.attachmentId, id] })).rejects.toThrow();
    }
    await expect(chat.manage({ ...change, scopeSummary: "a".repeat(1001) })).rejects.toMatchObject({ code: "workbench_scope_invalid" });
    expect(chat.read().groups.find(g => g.workbenchId === workbenchId)).toMatchObject({ name: "Original", profileAttachments: [file] });
  });
  const proposal = {
    kind: "createGroup" as const,
    groupTitle: "Meeting",
    scope: "Write minutes",
    partnerIds: ["scenario_starter_note", "scenario_starter_action"],
  };
  it("J02 J04 passes verified attachments to ordinary Joi replies and preserves their names across reloads", async () => {
    const { chat } = host();
    const file = await upload(fixture, "sample.txt");
    const command = { intent: "CHAT" as const, text: "Count?", requestId: "attachment", attachmentIds: [file.attachmentId] };
    model.mockResolvedValueOnce({ kind: "reply", text: "118" });
    await chat.send(command);
    expect(model.mock.calls[0]?.[0].attachments?.promptAddendum).toContain("Synthetic count is 118.");
    expect(host().chat.read().messages[0]).toMatchObject({ files: ["sample.txt"] });
    await chat.send(command);
    expect(model).toHaveBeenCalledTimes(1);
    await expect(chat.send({ ...command, requestId: "bad", attachmentIds: ["missing"] })).rejects.toMatchObject({
      code: "joi_attachment_not_found",
    });
    expect(model).toHaveBeenCalledTimes(1);
  });
  it("uses the same creation tool for a dedicated draft and a chat receipt, without starting work", async () => {
    const { chat, inbox } = host();
    model.mockResolvedValue(proposal);
    const first = await chat.send(create);
    expect(first.kind).toBe("created");
    expect(await host().chat.send(create)).toEqual(first);
    expect(model).toHaveBeenCalledTimes(1);
    expect(chat.read().messages).toEqual([]);
    await expect(chat.send({ ...create, text: "Another request" })).rejects.toMatchObject({ code: "chat_request_conflict" });
    const result = await chat.send({
      ...create,
      requestId: "chat-create",
      intent: "AUTO",
      text: "Create a group for this meeting",
    });
    const snapshot = host().chat.read();
    expect(snapshot.groups).toHaveLength(2);
    expect(snapshot.groups[0]?.partnerIds).toEqual(proposal.partnerIds);
    expect(snapshot.messages).toMatchObject([{ kind: "created", workbenchId: result.workbenchId }]);
    expect(await inbox.list()).toEqual([]);
  });
  it("uses explicit members and local names only with no available model and never grants a workspace", async () => {
    const { chat } = host();
    model.mockRejectedValueOnce(new Error("unconfirmed")).mockResolvedValueOnce(null);
    const command = { ...create, text: "Meeting", partnerIds: ["scenario_starter_note"], directory: "C:\\private\\project" };
    await expect(chat.send(command)).rejects.toThrow();
    expect(chat.read().groups).toHaveLength(0);
    const result = await chat.send(command);
    expect(result).toMatchObject({ kind: "created", local: true });
    expect(chat.read().groups[0]).toMatchObject({ name: "Meeting", partnerIds: command.partnerIds });
    expect((await fixture.workbenches.listSummaries({ includeBindingPath: true }))[0]).not.toHaveProperty("bindingPath");
    await expect(chat.send({ ...create, partnerIds: ["unknown"], requestId: "unknown" })).rejects.toMatchObject({
      code: "partner_not_found",
    });
  });
  it("binds a pre-dispatch question once and keeps normal answers separate", async () => {
    const { chat, inbox } = host();
    model.mockResolvedValueOnce(proposal);
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw new Error("group missing");
    model
      .mockResolvedValueOnce({ kind: "reply", text: "A short answer" })
      .mockResolvedValueOnce({ kind: "ask", text: "Who?", options: ["Readers", "Team"], workbenchId, taskTitle: "Interviews" });
    await chat.send({ intent: "CHAT", requestId: "q1", text: "How do I create a group?" });
    const pending = await chat.send({ intent: "AUTO", requestId: "q2", text: "Prepare a draft" });
    expect(await inbox.list()).toHaveLength(0);
    expect(pending).toMatchObject({ kind: "ask", version: 1, options: ["Readers", "Team"] });
    const answer = { intent: "ANSWER" as const, requestId: "reply", text: "Readers", questionId: "q2", version: 1 };
    await expect(chat.send({ ...answer, version: 2 })).rejects.toMatchObject({ code: "chat_question_stale" });
    const first = await chat.send(answer);
    expect(first).toMatchObject({ kind: "dispatched", workbenchId });
    expect(await host().chat.send(answer)).toEqual(first);
    await expect(chat.send({ ...answer, requestId: "different" })).rejects.toMatchObject({ code: "chat_question_stale" });
    expect(await inbox.list()).toHaveLength(1);
    expect(chat.read().messages.find((m) => m.requestId === "q2")?.answered).toBe(true);
  });
  it("J28 keeps the requested answer when its suggested group is removed and reroutes it once", async () => {
    const { chat, inbox } = host();
    model.mockResolvedValueOnce(proposal).mockResolvedValueOnce({ ...proposal, groupTitle: "New group" });
    const { workbenchId } = await chat.send(create);
    const replacement = (await chat.send({ ...create, requestId: "other", text: "Newsletter" })).workbenchId;
    if (!workbenchId || !replacement) throw new Error("Missing destination");
    model.mockResolvedValueOnce({ kind: "ask", text: "For whom?", workbenchId, options: ["Readers"], taskTitle: "Audience" });
    const q = await chat.send({ requestId: "question", intent: "AUTO", text: "Prepare notes" });
    await chat.manage({ workbenchId, action: "delete" });
    const pending = chat.read().messages.find((m) => m.requestId === q.requestId);
    expect(pending).toMatchObject({ kind: "ask", answered: false });
    expect(pending?.workbenchId).toBeUndefined();
    const answer = { requestId: "answer", questionId: q.requestId, version: 1, intent: "ANSWER" as const, text: "Readers" };
    await expect(chat.send(answer)).rejects.toMatchObject({ code: "workbench_not_found" });
    expect(await inbox.list()).toHaveLength(0);
    const accepted = await chat.send({ ...answer, workbenchId: replacement });
    expect(accepted).toMatchObject({ kind: "dispatched", workbenchId: replacement });
    expect(await chat.send({ ...answer, workbenchId: replacement })).toEqual(accepted);
    expect(chat.read().messages.find((m) => m.requestId === q.requestId)?.answered).toBe(true);
    expect(await inbox.list()).toHaveLength(1);
    expect(chat.task(accepted.goalId ?? "").original).toBe("Prepare notes\nFor whom?\nReaders");
  });
  it("J28 includes the clarified audience when an answer stays in Joi chat", async () => {
    const { chat, inbox } = host();
    model
      .mockResolvedValueOnce({ kind: "ask", text: "For whom?", options: ["Readers"] })
      .mockResolvedValueOnce({ kind: "reply", text: "For readers." });
    await chat.send({ requestId: "question", intent: "AUTO", text: "Prepare notes" });
    await chat.send({
      requestId: "answer",
      intent: "ANSWER",
      text: "Readers",
      onlyChat: true,
      questionId: "question",
      version: 1,
    });
    expect(model.mock.calls.at(-1)?.[0].message).toBe("Prepare notes\nFor whom?\nReaders");
    expect(await inbox.list()).toHaveLength(0);
  });

  it("commits an answer, receipt and inbox item together, including after a failed write or competing answer", async () => {
    const { chat, inbox } = host();
    model.mockResolvedValueOnce(proposal);
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw new Error("group missing");
    model.mockResolvedValueOnce({ kind: "ask", text: "Who?", options: [], workbenchId, taskTitle: "Draft" });
    await chat.send({ intent: "AUTO", requestId: "ask", text: "Prepare" });
    const reply = { intent: "ANSWER" as const, text: "Readers", questionId: "ask", version: 1, requestId: "answer" };
    await expect(chat.send({ ...reply, fromGroup: workbenchId, requestId: "other-scope" })).rejects.toMatchObject({
      code: "chat_question_stale",
    });
    fixture.database.transaction((db) =>
      db.exec(`CREATE TRIGGER synthetic_interruption BEFORE INSERT ON desktop_chat_messages
      WHEN NEW.question_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'interrupted'); END;`),
    );
    await expect(chat.send(reply)).rejects.toThrow("interrupted");
    expect(await inbox.list()).toHaveLength(0);
    expect(chat.read().messages[0]?.answered).toBe(false);
    fixture.database.transaction((db) => db.exec("DROP TRIGGER synthetic_interruption"));
    const replies = await Promise.allSettled(["second", "third"].map((requestId) => host().chat.send({ ...reply, requestId })));
    expect(replies.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await inbox.list()).toHaveLength(1);
    expect(chat.read().messages).toHaveLength(2);
  });

  it.each([
    ["fundamentals", "基本面分析", ["ledger", "value"]],
    ["investment", "投资建议", ["value", "balance"]],
    ["review", "代码审查", ["review", "test"]],
    ["debug", "项目调试", ["test", "mint"]],
    ["research", "专题调研", ["source", "blue", "lime"]],
  ] as const)("routes %s to the selected group with exactly its starter agents", async (scene, name, roles) => {
    const { chat } = host();
    expect(chat.read().groups).toEqual([]);
    model.mockResolvedValueOnce({ kind: "task", taskTitle: name });
    const partnerIds = roles.map(role => "scenario_starter_" + role);
    await chat.send({ intent: "AUTO", requestId: scene, scene, text: name });
    expect(model.mock.calls[0]?.[0]).toMatchObject({ scene: { id: scene, partnerIds } });
    expect(chat.read().groups[0]?.name).toBe(name);
    expect(chat.read().groups[0]?.partnerIds.slice().sort()).toEqual(partnerIds.sort());
  });

  it("carries the chosen starter scene into routing, uses its exact members and keeps its roster separate from private chat", async () => {
    const { chat } = host();
    model.mockResolvedValueOnce({ kind: "task", taskTitle: "Minutes" });
    const accepted = await chat.send({
      intent: "AUTO",
      requestId: "meeting",
      scene: "meeting",
      text: "Prepare team meeting notes",
    });
    expect(model.mock.calls[0]?.[0]).toMatchObject({ scene: { id: "meeting", partnerIds: proposal.partnerIds } });
    expect(model).toHaveBeenCalledTimes(1);
    expect(chat.read().groups[0]).toMatchObject({ name: "会议跟进", partnerIds: proposal.partnerIds });
    if (!accepted.workbenchId || !accepted.goalId) throw new Error("goal missing");
    const store = new SqliteDesktopChat(fixture.database);
    const command = {
      intent: "TASK" as const,
      workbenchId: accepted.workbenchId,
      text: "Review",
      requestId: "direct",
      partnerIds: ["scenario_starter_note"],
    };
    const direct = await chat.send(command);
    if (!direct.goalId) throw new Error("goal missing");
    expect(store.context(accepted.workbenchId, direct.goalId)).toMatchObject({
      selectedPartnerId: proposal.partnerIds[0],
      members: proposal.partnerIds.map((partnerId) => ({ partnerId })),
    });
    expect(store.context(accepted.workbenchId, accepted.goalId)?.selectedPartnerId).toBeUndefined();
    expect(store.context("another", direct.goalId)).toBeUndefined();
    await chat.manage({ workbenchId: accepted.workbenchId, action: "members", partnerIds: ["scenario_starter_action"] });
    expect(store.context(accepted.workbenchId, direct.goalId)?.members).toHaveLength(1);
    await expect(chat.send({ ...command, requestId: "removed" })).rejects.toMatchObject({ code: "chat_target_changed" });
  });

  it("keeps answered decisions, report versions and the user's exact continuation across retries", async () => {
    const { chat, inbox } = host();
    const now = fixture.clock.now().toISOString();
    model.mockResolvedValueOnce(proposal);
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw new Error("group missing");
    const { goalId } = await chat.send({ intent: "TASK", workbenchId, text: "Review the release", requestId: "first" });
    if (!goalId) throw new Error("goal missing");
    fixture.database.transaction((db) => {
      db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(goalId);
      db.prepare(
        `INSERT INTO user_questions(question_id,scope_kind,scope_id,owner_id,version,status,delivery,payload_json)
        VALUES('audience','GOAL',?,?,1,'ANSWERED','DELIVERED',?)`,
      ).run(
        goalId,
        goalId,
        JSON.stringify({
          actionId: "act",
          question: "Audience?",
          sourceName: "Joi",
          answer: { text: "Readers", answeredAt: now, source: "USER", selectedOptionIds: ["readers"] },
        }),
      );
      db.prepare(
        `INSERT INTO joi_goal_result_history(result_id,goal_input_id,source_key,completed_at,status,body)
        VALUES('v1',?,'turn:t1',?,'COMPLETED',?)`,
      ).run(goalId, now, "# Report\n\n**Readers** preferred AI collaboration.\n\n![Stats](<images/a b.png>)\n![bad](https://example.invalid/pixel.png)\n" + "A long paragraph".repeat(25));
    });
    expect(chat.task(goalId).answers).toMatchObject([{ id: "audience", text: "Readers", prompt: "Audience?" }]);
    const summary = chat.read().reports[0]?.summary;
    expect(chat.read().reports[0]?.previewImages).toEqual([{alt: "Stats", path: "images/a b.png"}]);
    expect(summary).toContain("Readers preferred AI collaboration.");
    expect(summary).not.toMatch(/[#*]/u);
    const file = await upload(fixture, "version2.txt");
    const turn = {
      inputId: goalId,
      attachmentIds: [file.attachmentId],
      text: "Compare the second option",
      requestId: "continue",
      partnerId: "scenario_starter_action",
    };
    await inbox.retry(turn);
    await host().inbox.retry(turn);
    await expect(inbox.retry({ ...turn, attachmentIds: [] })).rejects.toMatchObject({ code: "chat_request_conflict" });
    expect(host().chat.task(goalId)).toMatchObject({ files: [], continuations: [{ files: ["version2.txt"] }] });
    const repo = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
    expect((await repo.loadInput(goalId))?.attachments).toMatchObject([{ attachmentId: file.attachmentId }]);
    await expect(inbox.retry({ ...turn, text: "Changed" })).rejects.toMatchObject({ code: "chat_request_conflict" });
    expect(host().chat.task(goalId)).toMatchObject({
      original: "Review the release",
      continuations: [{ text: turn.text, partnerId: turn.partnerId }],
    });
    expect(host().chat.read().reports).toHaveLength(1);
    model.mockResolvedValueOnce({ kind: "reply", text: "Readers" });
    await chat.send({ intent: "CHAT", text: "What did they prefer?", requestId: "recall" });
    expect(model.mock.calls.at(-1)?.[0].reports).toMatchObject([{ summary }]);
  });
  it("merges additions made from two directory views by stable identity without replacing other members", async () => {
    const { chat } = host();
    model.mockResolvedValueOnce(proposal);
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw new Error("group missing");
    await Promise.all(
      ["scenario_starter_lime", "scenario_starter_rose"].map((id) =>
        host().chat.manage({ action: "invite", workbenchId, partnerIds: [id, id] }),
      ),
    );
    expect(chat.read().groups[0]?.partnerIds.sort()).toEqual(
      [...proposal.partnerIds, "scenario_starter_lime", "scenario_starter_rose"].sort(),
    );
    await expect(chat.manage({ action: "invite", workbenchId, partnerIds: ["missing"] })).rejects.toMatchObject({
      code: "partner_not_found",
    });
  });
  it("J02 J04 atomically binds separately requested deliveries to one receipt and shares only the original files", async () => {
    const { chat, inbox } = host();
    model.mockResolvedValueOnce(proposal);
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw new Error("Missing room");
    const file = await upload(fixture, "brief.txt");
    const input = {
      requestId: "two",
      intent: "AUTO" as const,
      text: "Deliver separately: Write a story, Draw a cover. No publishing.",
      attachmentIds: [file.attachmentId],
    };
    const parts = [
      { taskTitle: "Story", excerpt: "Write a story" },
      { taskTitle: "Cover", excerpt: "Draw a cover" },
    ];
    model.mockResolvedValue({ kind: "task", workbenchId, taskTitle: "Newsletter", deliverables: parts });
    fixture.database.transaction((db) =>
      db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON joi_inbox_messages
      WHEN NEW.body='Draw a cover' BEGIN SELECT RAISE(ABORT,'synthetic'); END`),
    );
    await expect(chat.send(input)).rejects.toThrow();
    expect(chat.read().goals).toHaveLength(0);
    expect(chat.read().messages).toHaveLength(0);
    fixture.database.transaction((db) => db.exec("DROP TRIGGER fail_second"));
    const [a, b] = await Promise.all([chat.send(input), chat.send(input)]);
    expect(a).toEqual(b);
    expect(await host().chat.send(input)).toEqual(a);
    const [story, cover] = a.goalIds ?? [];
    if (!story || !cover) throw new Error("Missing separate delivery");
    expect(story).not.toBe(cover);
    expect(await inbox.list()).toHaveLength(2);
    expect(chat.read().messages).toMatchObject([{ input: input.text, goalIds: [story, cover] }]);
    const repository = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
    for (const [index, goal] of [story, cover].entries()) {
      expect(chat.task(goal)).toMatchObject({ original: parts[index]?.excerpt, files: ["brief.txt"] });
      expect(chat.read().goals.find((item) => item.goalId === goal)?.title).toBe(parts[index]?.taskTitle);
      expect((await repository.loadInput(goal))?.attachments).toMatchObject([{ filename: "brief.txt" }]);
      expect(new SqliteDesktopChat(fixture.database).context(workbenchId, goal)?.sharedRequest).toBe(input.text);
    }
    await inbox.cancel({ inputId: story });
    await chat.manage({ action: "delete", workbenchId, goalId: story });
    expect(chat.read().messages).toMatchObject([{ input: input.text, goalId: cover, goalIds: [cover] }]);
    expect(chat.task(cover).files).toEqual(["brief.txt"]);
    await inbox.cancel({ inputId: cover });
    await chat.manage({ action: "delete", workbenchId, goalId: cover });
    expect(chat.read().messages).toEqual([]);
  });
  it("J02 falls back to one original goal if a split would invent an instruction", async () => {
    const { chat } = host();
    model.mockResolvedValueOnce(proposal);
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw new Error("Missing room");
    model.mockResolvedValue({
      kind: "task",
      workbenchId,
      taskTitle: "Cover",
      deliverables: [
        { taskTitle: "Art", excerpt: "Sketch" },
        { taskTitle: "Not requested", excerpt: "Publish" },
      ],
    });
    const one = await chat.send({ requestId: "unsplit", intent: "AUTO", text: "Sketch the cover" });
    expect(one.goalIds).toBeUndefined();
    expect(chat.read().goals).toHaveLength(1);
    expect(chat.task(one.goalId ?? "").original).toBe("Sketch the cover");
  });

  it("J24 recovers only untitled desktop receipts after restart, once, and never overwrites a rename", async () => {
    const { chat, inbox } = host();
    model.mockResolvedValueOnce(proposal);
    const room = (await chat.send(create)).workbenchId;
    if (!room) throw new Error("Missing room");
    await inbox.accept({ text: "Pre-existing conversation", workbenchId: room, idempotencyKey: "already-stored" });
    const { goalId } = await chat.send({
      intent: "TASK",
      requestId: "untitled",
      text: "Design the anniversary poster in two sizes",
      workbenchId: room,
    });
    if (!goalId) throw new Error("Missing goal");
    expect(chat.read().goals.find((item) => item.goalId === goalId)).toMatchObject({ titlePending: true });
    expect(model).toHaveBeenCalledTimes(2);
    const restarted = host().chat;
    const title = Promise.withResolvers<{ kind: "task"; taskTitle: string }>();
    model.mockReturnValueOnce(title.promise);
    const a = restarted.completeTitles(),
      b = restarted.completeTitles();
    expect(model).toHaveBeenCalledTimes(3);
    expect(model.mock.calls.at(-1)?.[0]).toEqual({
      intent: "TITLE",
      message: "Design the anniversary poster in two sizes",
      groups: [],
      members: [],
      history: [],
    });
    await restarted.manage({ action: "rename", workbenchId: room, goalId, name: "Edited" });
    title.resolve({ kind: "task", taskTitle: "Delayed" });
    await Promise.all([a, b]);
    await restarted.completeTitles();
    expect(model).toHaveBeenCalledTimes(3);
    expect(restarted.read().goals.find((item) => item.goalId === goalId)).toMatchObject({ title: "Edited" });
    expect(await inbox.list()).toHaveLength(2);
  });

  it("J24 keeps the full chosen group name in its profile and uses the model label only for navigation", async () => {
    const { chat } = host();
    const name = "春季活动跨部门海报设计与赞助方审稿工作组";
    model.mockResolvedValueOnce({ ...proposal, groupTitle: "海报设计" });
    const { workbenchId } = await chat.send({ ...create, text: "创建一个叫「" + name + "」的群" });
    if (!workbenchId) throw new Error("Missing room");
    expect(chat.read().groups[0]).toMatchObject({ name: "海报设计", fullName: name });
    expect((await fixture.workbenches.listSummaries({}))[0]?.name).toBe(name);
    await chat.manage({ action: "rename", workbenchId, name: "春季活动" });
    expect(chat.read().groups[0]).toMatchObject({ name: "春季活动" });
    expect(chat.read().groups[0]).not.toHaveProperty("fullName");
    model.mockResolvedValueOnce({ ...proposal, groupTitle: "通用标题" });
    const other = await chat.send({ ...create, requestId: "named", text: "创建一个叫「样刊」的群" });
    expect(chat.read().groups.find((item) => item.workbenchId === other.workbenchId)?.name).toBe("样刊");
  });

  it("J24 treats an invalid generated name as a display failure and never duplicates a group or dispatch", async () => {
    const { chat, inbox } = host();
    model.mockResolvedValueOnce({ ...proposal, groupTitle: "First paragraph\nSecond paragraph" });
    const created = await chat.send({ ...create, text: "帮忙整理一下会议纪要，明确各项行动的跟进人" });
    const room = created.workbenchId;
    if (!room) throw new Error("Missing room");
    expect(chat.read().groups[0]?.name).toBe("协作小组");
    model.mockResolvedValueOnce({
      kind: "task",
      taskTitle: "Please organize a document for the third anniversary and print it.",
    });
    const task = await chat.send({ intent: "TASK", requestId: "pending", workbenchId: room, text: "Make a poster" });
    expect(chat.read().goals[0]?.title).toBeUndefined();
    model.mockImplementation(({ intent }) =>
      Promise.resolve({ kind: "task", taskTitle: intent === "GROUP_TITLE" ? "会议纪要" : "活动海报" }),
    );
    await host().chat.completeTitles();
    expect(chat.read().groups).toMatchObject([{ name: "会议纪要" }]);
    expect(chat.read().goals).toMatchObject([{ goalId: task.goalId, title: "活动海报" }]);
    expect(await inbox.list()).toHaveLength(1);
  });

  it("keeps parallel task ids, manual titles, archived children and restored groups independent", async () => {
    const { chat, inbox } = host();
    model.mockResolvedValueOnce(proposal).mockResolvedValue({ kind: "task", taskTitle: "Notes" });
    const { workbenchId } = await chat.send(create);
    if (!workbenchId) throw new Error("group missing");
    const command = { intent: "TASK" as const, text: "Write notes", workbenchId };
    const [a, b] = await Promise.all([chat.send({ ...command, requestId: "a" }), chat.send({ ...command, requestId: "b" })]);
    expect(a.goalId).not.toBe(b.goalId);
    if (!a.goalId || !b.goalId) throw new Error("task missing");
    expect(await inbox.list()).toHaveLength(2);
    await chat.manage({ action: "rename", goalId: a.goalId, name: "A", workbenchId });
    await chat.manage({ action: "archive", goalId: a.goalId, workbenchId });
    await chat.manage({ action: "archive", workbenchId });
    expect(chat.read().groups[0]).toMatchObject({ archived: true, taskCount: 2 });
    await chat.manage({ action: "restore", workbenchId });
    const snapshot = host().chat.read();
    expect(snapshot.goals.find((item) => item.goalId === a.goalId)).toMatchObject({ title: "A", archived: true });
    expect(snapshot.goals.find((item) => item.goalId === b.goalId)).toMatchObject({ archived: false });
    expect((await inbox.list()).every((item) => item.status === "PENDING")).toBe(true);
    await chat.manage({ action: "members", workbenchId, partnerIds: ["scenario_starter_note"] });
    expect(chat.read().groups[0]?.partnerIds).toEqual(["scenario_starter_note"]);
    await expect(chat.manage({ action: "delete", workbenchId })).rejects.toMatchObject({ code: "workbench_busy" });
  });
});

it("J20 stores a scoped note only for its selected group and never claims live delivery", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const now = fixture.clock.now().toISOString();
    const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
    const group = await fixture.workbenchRegistry.create({
      name: "room",
      personaSummary: "room",
      projectLabel: "room",
      scopeSummary: "notes",
    });
    const workbenchId = group.workbenchId;
    await fixture.partners.ensureStarters();
    const chat = new SqliteDesktopChat(fixture.database);
    chat.manage({ workbenchId, action: "members", partnerIds: ["scenario_starter_note"] }, now);
    await inbox.create({
      inputId: "goal",
      workbenchId,
      body: "Prepare",
      status: "PENDING",
      idempotencyKey: "goal",
      createdAt: now,
      updatedAt: now,
    });
    await inbox.createTurn({ inputId: "goal", turnId: "turn", sessionId: "session", workbenchId, createdAt: now });
    fixture.database.transaction((db) =>
      db
        .prepare(
          `INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES('w',?,'goal','Synthetic','{}','READ','RUNNING',?,?)`,
        )
        .run(workbenchId, now, now),
    );
    await inbox.completeInput("goal", "turn");
    const note = { goalInputId: "goal", interjectionId: "note", idempotencyKey: "k", text: "Keep it brief" };
    const target = { partnerId: "scenario_starter_note" };
    await expect(inbox.interject({ ...note, target: { ...target, workId: "not-this-task" } })).rejects.toMatchObject({
      code: "chat_target_changed",
    });
    expect(await inbox.interject({ ...note, target })).toMatchObject({ target, status: "PENDING" });
    expect((await inbox.listInterjections("goal")).items[0]?.target).toEqual(target);
    await expect(inbox.interject(note)).rejects.toMatchObject({ code: "goal_interjection_idempotency_conflict" });
    expect(chat.task("goal").assignments[0]?.workId).toBe("w");
    const file = await upload(fixture, "scope.txt");
    const service = new JoiInboxService({ repository: inbox, clock: fixture.clock, ids: fixture.ids });
    const withFile = { goalInputId: "goal", idempotencyKey: "f", text: "Double-check", attachmentIds: [file.attachmentId] };
    await expect(service.interject({ ...withFile, attachmentIds: [file.attachmentId, "missing"] })).rejects.toMatchObject({
      code: "joi_attachment_not_found",
    });
    const saved = await service.interject(withFile);
    expect(saved.files).toEqual(["scope.txt"]);
    expect(await service.interject(withFile)).toEqual(saved);
    await expect(service.interject({ ...withFile, attachmentIds: [] })).rejects.toMatchObject({
      code: "goal_interjection_idempotency_conflict",
    });
    await expect(service.interject({ ...withFile, idempotencyKey: "changed" })).rejects.toMatchObject({
      code: "joi_attachment_already_bound",
    });
    expect(chat.task("goal").files).toEqual([]);
    expect((await inbox.listInterjections("goal")).items[0]?.files).toEqual(["scope.txt"]);
    fixture.database.transaction((db) =>
      db.prepare("UPDATE joi_goal_liveness SET user_paused=1,next_check_at=NULL WHERE goal_input_id='goal'").run(),
    );
    const paused = { goalInputId: "goal", text: "When you resume", idempotencyKey: "pause" };
    await expect(service.interject(paused)).rejects.toMatchObject({ code: "goal_interjection_unavailable" });
    const held = await service.interject({ ...paused, whenPaused: true });
    expect(held).toMatchObject({ status: "UNREVIEWED", deferred: true });
    expect(
      fixture.database.transaction((db) =>
        db.prepare("SELECT user_paused,next_check_at FROM joi_goal_liveness WHERE goal_input_id='goal'").get(),
      ),
    ).toMatchObject({ user_paused: 1, next_check_at: null });
    await inbox.retry("goal", {});
    expect((await inbox.listInterjections("goal")).items[0]).toMatchObject({
      interjectionId: held.interjectionId,
      status: "PENDING",
    });
    await expect(service.interject({ ...paused, idempotencyKey: "moved", whenPaused: true })).rejects.toMatchObject({
      code: "goal_interjection_unavailable",
    });
  } finally {
    await fixture.close();
  }
});
