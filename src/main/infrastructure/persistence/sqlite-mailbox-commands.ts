import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { JOI_MAILBOX, MAX_MAIL_ATTACHMENT_BYTES, MAIL_CHECK_MS, MAIL_HIDE_MS, type MailCommand, type MailSend } from "../../../shared/mailbox.js";
import { DomainError } from "../../domain/errors.js";
import { appendGoalRequirementSource } from "./sqlite-goal-requirements.js";
import { draftFiles } from "./sqlite-chat-attachments.js";
import { joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import { visibleMailGoal } from "./sqlite-mailbox-read.js";

const stale = () => new DomainError("mail_stale", "The message or task is no longer available.");
export const shifted = (now: string, ms: number) => new Date(Date.parse(now) + ms).toISOString();

export function identityProblem(db: DatabaseSync, owner: string, requireMembers = false) {
  if (owner === JOI_MAILBOX) return;
  const group = db
    .prepare(
      `SELECT w.status,d.archived,d.partner_ids FROM workbenches w
    LEFT JOIN desktop_groups d USING(workbench_id)
    WHERE w.workbench_id=? AND d.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM workbench_merges m WHERE m.source_workbench_id=w.workbench_id)`,
    )
    .get(owner);
  if (!group) return "missing";
  if (group.status !== "ACTIVE" || group.archived) return "archived";
  if (!requireMembers) return;
  const active =
    typeof group.partner_ids !== "string"
      ? db
          .prepare(
            `SELECT 1 FROM partners p WHERE p.status='ACTIVE' AND p.partner_id IN (
        SELECT partner_id FROM workbench_agent_sessions WHERE workbench_id=? AND dismissed_at IS NULL
        UNION SELECT partner_id FROM partner_instances WHERE workbench_id=? AND status<>'DISPOSED') LIMIT 1`,
          )
          .get(owner, owner)
      : db
          .prepare(`SELECT 1 FROM json_each(?) m JOIN partners p ON p.partner_id=m.value WHERE p.status='ACTIVE' LIMIT 1`)
          .get(group.partner_ids);
  return active ? undefined : "members";
}

export function requireOwner(db: DatabaseSync, owner: string) {
  if (identityProblem(db, owner) === "missing") throw stale();
}

function mailFiles(db: DatabaseSync, id: string, sender: string, ids: string[]) {
  // Release only this sender’s reservation inside the transaction that replaces it.
  db.prepare(`DELETE FROM desktop_mail_draft_files WHERE draft_id IN (
    SELECT id FROM desktop_mail_drafts WHERE id=? AND sender=?)`).run(id, sender);
  const files = draftFiles(db, ids);
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_MAIL_ATTACHMENT_BYTES)
    throw new DomainError("mail_attachments_too_large", "Attachments cannot exceed 8 MiB per letter.");
  return files;
}

function send(db: DatabaseSync, command: MailSend, now: string) {
  const { id, from, to, subject, body, replyTo, origin, attachmentIds = [] } = command;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([from, to, subject, body, replyTo, !!origin, origin?.newTask ? { newTask: true } : origin?.goalId, attachmentIds]))
    .digest("hex");
  const previous = db.prepare("SELECT fingerprint FROM desktop_mail_letters WHERE id=?").get(id);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new DomainError("chat_request_conflict", "Message ID already used.");
    return;
  }
  if (identityProblem(db, from) || identityProblem(db, to))
    throw new DomainError("mail_recipient_unavailable", "Select an active group.");
  if (
    replyTo &&
    (!db.prepare("SELECT 1 FROM desktop_mail_letters WHERE id=? AND recipient=? AND sender=?").get(replyTo, from, to) ||
      origin)
  )
    throw stale();
  if (origin && (from === JOI_MAILBOX || to === JOI_MAILBOX)) throw stale();
  let sourceId = origin?.goalId;
  let round: number | null = null;
  if (origin?.newTask) {
    if (origin.goalId) throw stale();
    // Sending a mention is already the user's action. Only the recipient executes it.
    // The source holds the conversation and is runnable only after explicit continuation.
    sourceId = "mail-source:" + createHash("sha256").update(id).digest("hex");
    db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
      VALUES (?,?,?,'CONSUMED',?,?,?)`).run(sourceId, sourceId, body, from, now, now);
    appendGoalRequirementSource(db, sourceId, body);
    db.prepare("INSERT INTO desktop_tasks(goal_id,title) VALUES (?,?)").run(sourceId, subject.trim());
    round = 1;
  }
  if (origin?.goalId) {
    const goal = db
      .prepare(
        `SELECT 1+(SELECT count(*) FROM desktop_continuations c WHERE c.goal_id=i.input_id) AS round
      FROM joi_inbox_messages i LEFT JOIN desktop_tasks t ON t.goal_id=i.input_id
      WHERE i.input_id=? AND i.workbench_id=? AND i.dismissed_at IS NULL AND i.archived_at IS NULL AND COALESCE(t.archived,0)=0
        AND ${joiUserGoalRootSql("i")} AND ${visibleMailGoal("i")}`,
      )
      .get(origin.goalId, from);
    if (!goal) throw stale();
    round = Number(goal.round);
    db.prepare("UPDATE desktop_mail_jobs SET kept=1,hide_at=NULL,version=version+1 WHERE goal_id=? AND kept=0").run(
      origin.goalId,
    );
  }
  const files = mailFiles(db, id, from, attachmentIds);
  db.prepare(
    `INSERT INTO desktop_mail_letters
    (id,sender,recipient,kind,subject,body,created_at,fingerprint,in_chat,origin_goal,origin_round)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    from,
    to,
    replyTo ? "note" : "request",
    subject.trim(),
    body.trim(),
    now,
    fingerprint,
    origin ? 1 : 0,
    sourceId ?? null,
    round,
  );
  for (const file of files)
    db.prepare("INSERT INTO desktop_mail_files(attachment_id,letter_id) VALUES (?,?)").run(file.attachmentId, id);
  if (replyTo) db.prepare("INSERT INTO desktop_mail_sources(reply_id,source_id) VALUES (?,?)").run(id, replyTo);
  else db.prepare("INSERT OR IGNORE INTO desktop_mail_checks(owner,next_at) VALUES (?,?)").run(to, shifted(now, MAIL_CHECK_MS));
  db.prepare("DELETE FROM desktop_mail_drafts WHERE id=? AND sender=?").run(id, from);
}

export function writeMail(db: DatabaseSync, command: MailCommand, now: string) {
  const { id, action } = command;
  if (!id.trim() || ((action === "send" || action === "draft") && id.startsWith("delivery:"))) throw stale();
  if (action === "send") return send(db, command, now);
  if (action === "draft") {
    const { from, to, subject, body, replyTo } = command;
    requireOwner(db, from);
    if (db.prepare("SELECT 1 FROM desktop_mail_letters WHERE id=?").get(id)) return;
    const result = db
      .prepare(
        `INSERT INTO desktop_mail_drafts(id,sender,recipient,subject,body,updated_at,reply_to)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET recipient=excluded.recipient,subject=excluded.subject,
      body=excluded.body,updated_at=excluded.updated_at,reply_to=excluded.reply_to WHERE sender=excluded.sender`,
      )
      .run(id, from, to, subject, body, now, replyTo ?? null);
    if (!result.changes) throw stale();
    const files = mailFiles(db, id, from, command.attachmentIds ?? []);
    for (const file of files)
      db.prepare("INSERT INTO desktop_mail_draft_files(attachment_id,draft_id) VALUES (?,?)").run(file.attachmentId, id);
    return;
  }

  const { owner } = command;
  requireOwner(db, owner);
  if (action === "discard") {
    db.prepare("DELETE FROM desktop_mail_drafts WHERE sender=? AND id=?").run(owner, id);
    return;
  }
  const row = db
    .prepare(
      `SELECT m.sender,m.recipient,m.phase,m.job_id,j.goal_id,j.reply_id,i.dismissed_at,j.workbench_id
    FROM desktop_mail_status m LEFT JOIN desktop_mail_jobs j ON m.job_id=j.id
    LEFT JOIN joi_inbox_messages i ON i.input_id=j.goal_id WHERE m.id=?`,
    )
    .get(id);
  if (!row || (row.sender !== owner && row.recipient !== owner)) throw stale();
  if (action === "archive") {
    const field = row.sender === owner ? "sender_archived" : "recipient_archived";
    db.prepare(`UPDATE desktop_mail_letters SET ${field}=? WHERE id=?`).run(command.archived ? 1 : 0, id);
    return;
  }
  if ((action === "read" || action === "open") && row.phase === "done" && row.recipient === owner) {
    db.prepare("UPDATE desktop_mail_letters SET viewed_at=? WHERE id=? AND viewed_at IS NULL").run(now, id);
  }
  if (action === "read") return;
  if (row.recipient !== owner || !row.job_id || row.dismissed_at) throw stale();
  if (action === "retry") {
    db.prepare("UPDATE desktop_mail_jobs SET retry_at=NULL WHERE id=? AND reply_id IS NULL").run(row.job_id);
    return;
  }
  if (!row.goal_id) throw stale();
  if (action === "open") {
    if (identityProblem(db, String(row.workbench_id))) throw stale();
    db.prepare(
      `UPDATE desktop_mail_jobs SET hidden=0, opened_at=?,version=version+1,
       hide_at=CASE WHEN reply_id IS NOT NULL AND kept=0 THEN ? END WHERE id=?`,
    ).run(now, shifted(now, MAIL_HIDE_MS), row.job_id);
    db.prepare("UPDATE desktop_tasks SET archived=0 WHERE goal_id=?").run(row.goal_id);
  } else if (action === "keep") {
    db.prepare("UPDATE desktop_mail_jobs SET kept=1,hide_at=NULL,version=version+1 WHERE id=? AND kept=0").run(row.job_id);
  } else {
    if (!row.reply_id) throw stale();
    db.prepare("UPDATE desktop_mail_jobs SET hidden=1,hide_at=NULL,version=version+1 WHERE id=? AND hidden=0").run(row.job_id);
  }
}

/** Called inside the normal Joi acceptance transaction. Rollback also releases the goal and all attachment bindings. */
export function linkMailTask(db: DatabaseSync, jobId: string, goalId: string, workbenchId: string) {
  const result = db
    .prepare(
      `UPDATE desktop_mail_jobs SET goal_id=?,error=NULL,retry_at=NULL
    WHERE id=? AND goal_id IS NULL AND workbench_id=?`,
    )
    .run(goalId, jobId, workbenchId);
  if (!result.changes) throw stale();
}

export function adoptGroupMail(db: DatabaseSync, workbenchId: string, goalId: string) {
  db.prepare(
    `UPDATE desktop_mail_letters SET origin_goal=?,origin_round=1
    WHERE sender=? AND in_chat=1 AND origin_goal IS NULL`,
  ).run(goalId, workbenchId);
}
