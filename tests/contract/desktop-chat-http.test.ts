import { resolveGroupDirectory } from "../../src/main/infrastructure/workspace/group-directory.js";
import { mkdir, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { MailboxService } from "../../src/main/application/joi/mailbox-service.js";
import { JoiAttachmentService } from "../../src/main/infrastructure/artifacts/joi-attachment-service.js";
import { SqliteMailbox } from "../../src/main/infrastructure/persistence/sqlite-mailbox.js";
import { DesktopChatService } from "../../src/main/application/joi/desktop-chat-service.js";
import { JoiInboxService } from "../../src/main/application/joi/joi-inbox-service.js";
import { JoiTurnProgress } from "../../src/main/application/joi/joi-turn-progress.js";
import { SqliteDesktopChat } from "../../src/main/infrastructure/persistence/sqlite-desktop-chat.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { createApiHandler } from "../../src/main/interfaces/http/api-handler.js";
import { startRuntimeListeners } from "../../src/main/interfaces/http/runtime-listeners.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";
import type { ChatMessage, ChatTaskDetail } from "../../src/shared/desktop-chat.js";

it("J02, J13 and J27 serve authenticated, scoped chat requests with stable identities", async () => {
  const fixture = await createRuntimeFixture();
  const { auth, database, clock, ids, partners } = fixture;
  const inbox = new JoiInboxService({ clock, ids, partners, repository: new SqliteJoiInboxRepository(database, clock) });
  const folder = join(fixture.root, "selected");
  const picker = vi.fn((): Promise<string | null> => Promise.resolve(folder));
  const joiAttachments = new JoiAttachmentService({ database, clock, ids, rootDirectory: join(fixture.root, "artifacts") });
  const desktopChat = new DesktopChatService({
    attachments: joiAttachments,
    resolveDirectory: resolveGroupDirectory,
    clock,
    ids,
    partners,
    inbox,
    store: new SqliteDesktopChat(database),
    model: { decide: () => Promise.resolve(null) },
  });
  const emit = vi.fn();
  const progress = new JoiTurnProgress(clock);
  const invalidateDesktopChat = vi.fn();
  const loadDesktopChat = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 1050));
    return desktopChat.read();
  });
  const listeners = await startRuntimeListeners({ handler: createApiHandler({
    ...fixture, desktopChat, joiAttachments, joiTurnProgress: progress,
    mailbox: new MailboxService({ clock, ids, inbox, store: new SqliteMailbox(database), planner: { plan: () => Promise.resolve([]) } }),
    directoryPicker: picker, runtimeDiagnostics: { emit },
    desktopOverview: { loadDesktopChat, invalidateDesktopChat },
  }), loopbackPort: 0 });
  try {
    const url = listeners.loopback.url + "/api/v1";
    const bootstrap = await auth.issueDesktopBootstrap();
    const response = await fetch(url + "/auth/bootstrap", {
      body: JSON.stringify({ nonce: bootstrap.nonce }),
      headers: { "content-type": "application/json", origin: "null" },
      method: "POST",
    });
    const { csrfToken } = (await response.json()) as { csrfToken: string };
    const headers = {
      "content-type": "application/json",
      cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
      origin: "null",
      "x-csrf-token": csrfToken,
    };
    const post = (body: object, key: string) =>
      fetch(url + "/desktop-chat", {
        body: JSON.stringify(body),
        headers: { ...headers, "idempotency-key": key },
        method: "POST",
      });
    expect((await fetch(url + "/desktop-chat")).ok).toBe(false);
    const progressUrl = url + "/joi/turn-progress";
    expect((await fetch(progressUrl)).status).toBe(401);
    const initial = await fetch(progressUrl, { headers });
    expect(initial.status).toBe(200);
    const { revision } = await initial.json() as { revision: number };
    const waiting = fetch(progressUrl + "?after=" + String(revision), { headers });
    const owner = progress.open("goal", "turn");
    owner.event({ type: "tool_started", turnId: "turn", toolName: "bash", toolCallId: "private" });
    const snapshot = await (await waiting).json() as { items: unknown[] };
    expect(snapshot.items).toEqual([expect.objectContaining({ goalId: "goal", phase: "TOOL", tool: "bash" })]);
    expect(JSON.stringify(snapshot)).not.toContain("private");
    owner.close();
    const select = async () => {
      const picked = await fetch(url + "/desktop-chat/directory", { method: "POST", headers, body: "{}" });
      expect(picked.status).toBe(200);
      return (await picked.json()) as { selectionId: string; displayName: string } | null;
    };
    await mkdir(folder);
    picker.mockResolvedValueOnce(null);
    expect(await select()).toBeNull();
    const selected = await select();
    expect(selected?.displayName).toBe("selected");
    expect(selected?.selectionId).toBeTruthy();
    expect(JSON.stringify(selected)).not.toContain(fixture.root);
    await expect(desktopChat.send({
      requestId: "wrong-session", text: "Foreign", intent: "CREATE", directorySelectionId: selected?.selectionId ?? "",
    }, "unrelated")).rejects.toMatchObject({ code: "chat_directory_unavailable" });
    const create = { text: "Office", intent: "CREATE", directorySelectionId: selected?.selectionId };
    expect((await post({ ...create, directorySelectionId: folder }, "forged")).ok).toBe(false);
    const count = desktopChat.read().groups.length;
    await rmdir(folder);
    expect((await post(create, "missing")).ok).toBe(false);
    expect(desktopChat.read().groups).toHaveLength(count);
    await mkdir(folder);
    const pickedGroup = await post(create, "bound");
    expect(pickedGroup.status).toBe(200);
    const saved = await pickedGroup.json() as ChatMessage;
    expect(await (await post(create, "bound")).json()).toEqual(saved);
    expect((await post(create, "reused")).ok).toBe(false);
    expect(desktopChat.read().groups).toHaveLength(count + 1);
    const bound = desktopChat.read().groups.find(item => item.workbenchId === saved.workbenchId);
    expect(bound?.workspace).toEqual({ kind: "BOUND", status: "READY", displayName: "selected" });
    expect(JSON.stringify(bound)).not.toContain(fixture.root);
    expect(picker).toHaveBeenCalledTimes(2);
    const creation = await post({ text: "Editorial", intent: "CREATE" }, "create");
    expect(creation.status).toBe(200);
    const group = (await creation.json()) as ChatMessage;
    expect(group.kind).toBe("created");
    const workbenchId = group.workbenchId;
    const mailbox = url + "/desktop-mail";
    const save = (body: object) => fetch(mailbox, { method: "POST", headers, body: JSON.stringify(body) });
    const upload = await joiAttachments.upload({ filename: "brief.txt", mimeType: "text/plain", bytes: Buffer.from("brief") });
    const letter = { id: "letter1", attachmentIds: [upload.attachmentId], from: "joi", to: workbenchId, subject: "Cover", body: "Please create a cover" };
    expect((await fetch(mailbox + "?owner=joi")).ok).toBe(false);
    expect((await fetch(mailbox + "?owner=joi", { headers })).status).toBe(200);
    expect((await save({ ...letter, action: "draft", to: "" })).status).toBe(204);
    expect(await (await fetch(mailbox + "?owner=joi", { headers })).json()).toMatchObject({
      drafts: [{ attachments: [{ filename: "brief.txt", size: 5 }] }],
    });
    const download = mailbox + "/letter1/attachments/0";
    expect((await fetch(download, { headers })).status).toBe(404);
    expect((await save({ ...letter, action: "send", origin: { goalId: 42 } })).ok).toBe(false);
    expect((await save({ ...letter, action: "send", to: "no-such-group" })).ok).toBe(false);
    expect((await save({ ...letter, action: "send" })).status).toBe(204);
    expect((await save({ ...letter, action: "send" })).status).toBe(204);
    expect(await (await fetch(mailbox + "?owner=" + String(workbenchId), { headers })).json()).toMatchObject({
      letters: [{ id: letter.id, subject: letter.subject, body: letter.body, from: letter.from, to: letter.to,
        phase: "pending", attachments: [{ filename: "brief.txt", size: 5 }] }],
    });
    expect((await fetch(download)).status).toBe(401);
    expect(await (await fetch(download, { headers })).text()).toBe("brief");
    expect((await save({ action: "archive", id: "letter1", owner: workbenchId, archived: true })).status).toBe(204);
    expect((await save({ action: "classify_mail", id: "letter1", owner: workbenchId })).status).toBe(400);
    const task = (await (await post({ intent: "TASK", workbenchId, text: "Prepare a draft" }, "draft")).json()) as ChatMessage;
    expect(task.goalId).toBeTruthy();
    const detail = (await (
      await fetch(url + "/desktop-chat/tasks/" + String(task.goalId), { headers })
    ).json()) as ChatTaskDetail;
    expect(detail.goalId).toBe(task.goalId);
    expect(detail.assignments).toEqual([]);
    if (!workbenchId || !task.goalId) throw new Error("Missing synthetic desktop group");
    await partners.ensureStarters();
    const now = clock.now().toISOString();
    const markdown = "## Final handoff\n\n`C:\\Users\\author\\workspaces\\abc\\报告.md`\n\n" + "内容🙂".repeat(11_000) +
      "\n\n| Item | Date |\n| --- | --- |\n| Delivered | 2026-12-31 |\n\nFinal paragraph  \nNext line";
    database.transaction(db => {
      const revision = db.prepare("SELECT active_revision_id FROM partners WHERE partner_id='scenario_starter_note'").get()?.active_revision_id;
      if (typeof revision !== "string") throw new Error("Missing synthetic partner");
      const goalId = String(task.goalId);
      db.prepare("INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES ('handoff-turn',?,?,'handoff-session','COMPLETED',?,?)")
        .run(goalId,workbenchId,now,now);
      db.prepare("INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at) VALUES ('plan','handoff-turn','{}','[]',?)").run(now);
      db.prepare("INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES ('work',?,?,'Office','{}','READ','COMPLETED',?,?)")
        .run(workbenchId,goalId,now,now);
      db.prepare("INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at) VALUES ('attempt','plan','work',?,1,'action','COMPLETED',?,?)")
        .run(revision,now,now);
      db.prepare("INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,requirements_revision,requirement_ids_json,created_at,updated_at) VALUES ('run','attempt','action',?,'work',?,'LOCAL_PI','external','COMPLETED',1,'[]',?,?)")
        .run(workbenchId,revision,now,now);
      db.prepare("INSERT INTO work_result_bodies(body_ref,body,created_at) VALUES ('body',?,?)")
        .run(markdown + "\n\napi_key=synthetic-private",now);
      db.prepare("INSERT INTO work_results(result_id,run_id,action_id,workbench_id,work_id,partner_revision_id,status,summary,body_ref,artifacts_json,is_late,is_authoritative,created_at,handoff_json) VALUES ('result:1','run','action',?,'work',?,'COMPLETED','Short summary','body','[]',0,1,?,?)")
        .run(workbenchId,revision,now,'{"private":"internal-metadata"}');
    });
    const resultPath = (goalId: string) => url + "/desktop-chat/tasks/" + encodeURIComponent(goalId) + "/conclusions/result%3A1";
    const assignment = desktopChat.task(task.goalId).assignments[0];
    expect(assignment).toMatchObject({ workResultId: "result:1", runId: "run", result: "Short summary" });
    expect(JSON.stringify(assignment)).not.toContain("Final paragraph");
    expect((await fetch(resultPath(task.goalId))).ok).toBe(false);
    const handoff = await fetch(resultPath(task.goalId), { headers });
    expect(handoff.status).toBe(200);
    const projected = await handoff.json() as Record<string, unknown>;
    expect(projected).toEqual({
      goalId: task.goalId, workId: "work", runId: "run", workResultId: "result:1", body: markdown + "\n\napi_key=[redacted]",
    });
    expect((await fetch(resultPath("other"), { headers })).status).toBe(404);
    for (const [late, authoritative] of [[1, 1], [0, 0]] as const) {
      database.transaction(db => db.prepare("UPDATE work_results SET is_late=?,is_authoritative=? WHERE result_id='result:1'").run(late,authoritative));
      expect((await fetch(resultPath(task.goalId), { headers })).status).toBe(404);
    }
    database.transaction(db => db.prepare("UPDATE work_results SET is_late=0,is_authoritative=1 WHERE result_id='result:1'").run());
    invalidateDesktopChat.mockClear();
    const uploadProfile = (bytes: string) => fetch(url + "/joi/attachments", {
      method: "POST", headers, body: JSON.stringify({ purpose: "profile", filename: "group.md", mimeType: "text/markdown", bytes }),
    });
    expect((await uploadProfile("AA==")).status).toBe(400);
    const stored = await uploadProfile(btoa("guide"));
    expect(stored.status).toBe(201);
    const profileFile = await stored.json() as { attachmentId: string };
    const changed = await fetch(url + "/desktop-chat", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ workbenchId, action: "rename", name: "News", scopeSummary: "Group notes", profileAttachmentIds: [profileFile.attachmentId] }),
    });
    expect(changed.ok).toBe(true);
    expect(invalidateDesktopChat).toHaveBeenCalled();
    const navigation = await fetch(url + "/desktop-chat?view=groups", { headers });
    expect(navigation.status).toBe(200);
    expect(await navigation.json()).toMatchObject({ groups: expect.arrayContaining([
      expect.objectContaining({ workbenchId, scopeSummary: "Group notes", profileAttachments: [profileFile] }),
    ]) as unknown });
    for (const invalid of [{ goalId: task.goalId, scopeSummary: "Wrong scope" }, { profileAttachmentIds: [false] }]) {
      expect((await fetch(url + "/desktop-chat", {
        method: "PATCH", headers, body: JSON.stringify({ workbenchId, action: "rename", name: "Invalid", ...invalid }),
      })).status).toBe(400);
    }
    expect(loadDesktopChat).not.toHaveBeenCalled();
    const full = await fetch(url + "/desktop-chat?private=omitted", { headers });
    expect(await full.json()).toEqual(desktopChat.read());
    expect(loadDesktopChat).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("joi.http.read_slow", {
      route: "GET /api/v1/desktop-chat", durationMs: expect.any(Number) as unknown,
    });
    expect((await post({ intent: "unknown", text: "x" }, "bad")).status).toBe(400);
    database.transaction(db => {
      const id = String(task.goalId);
      db.prepare("INSERT INTO joi_goal_requirements VALUES (?,?,1,3)").run(id, workbenchId);
      db.prepare(`INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars,source_key)
        VALUES (?,2,'USER','Continue',8,NULL),(?,3,'USER','Readers',7,'question:audience')`).run(id, id);
      db.prepare("INSERT INTO desktop_continuations(goal_id,source_revision,created_at) VALUES (?,2,?)").run(id, now);
      db.prepare(`INSERT INTO user_questions(question_id,scope_kind,scope_id,owner_id,version,status,delivery,payload_json)
        VALUES('audience','GOAL',?,?,1,'ANSWERED','DELIVERED',?)`).run(id, id, JSON.stringify({
        actionId: "act", question: "Audience?", sourceName: "Joi",
        answer: { text: "Readers", answeredAt: now, source: "USER", selectedOptionIds: [] },
      }));
      db.prepare(`INSERT INTO joi_goal_requirement_changes VALUES
        (?,1,1,'first',2,'ADDITION','api_key=synthetic-private'),(?,2,1,'second',2,'LESSON','Count words'),
        (?,3,1,'third',3,'REVISION','For readers'),(?,4,2,'pending',4,'ADDITION','Pending')`).run(id, id, id, id);
      db.prepare("INSERT INTO joi_goal_execution_history(goal_input_id,sequence) VALUES (?,1)").run(id);
    });
    const reply = await (await fetch(url + "/desktop-chat/tasks/" + task.goalId, { headers })).json() as ChatTaskDetail;
    expect(reply.continuations?.[0]?.requirements).toEqual([
      { sequence: 1, kind: "ADDITION", placement: "EXECUTION", text: "api_key=[redacted]" },
      { sequence: 2, kind: "LESSON", placement: "REQUIREMENT", text: "Count words" },
    ]);
    expect(reply.answers[0]?.requirements).toEqual([{ sequence: 3, kind: "REVISION", placement: "REQUIREMENT", text: "For readers" }]);
  } finally {
    await listeners.close();
    await fixture.close();
  }
});
