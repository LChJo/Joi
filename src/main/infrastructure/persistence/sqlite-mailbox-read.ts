import type { DatabaseSync } from "node:sqlite";
import type { MailAttachment, MailEditableDraft, MailboxDto, MailOverview, MailSignal, MailTask, MailPhase, MailReason } from "../../../shared/mailbox.js";
import { sanitizeAgentConversationText as safe } from "../../application/partners/agent-conversation-presentation.js";
import { feishuConversation } from "./sqlite-feishu-conversation.js";
import { conclusionPreview } from "../../../shared/desktop-chat.js";

const texts = (json: unknown) => JSON.parse(String(json)) as string[];
export const visibleMailGoal = (alias: "i" | "goal") =>
  `NOT EXISTS(SELECT 1 FROM desktop_mail_jobs mail WHERE mail.goal_id=${alias}.input_id AND mail.hidden=1)`;

/** The source letters are the durable user-facing request, independent of execution instructions. */
export function readMailInput(db: DatabaseSync, jobId: string) {
  const letters = db.prepare(`SELECT subject,body,in_chat FROM desktop_mail_letters
    WHERE job_id=? AND kind='request' ORDER BY created_at,rowid`).all(jobId);
  const text = letters.map(r => {
    const subject = String(r.subject), body = String(r.body);
    return subject === body || (r.in_chat && body.startsWith(subject)) ? body : subject + "\n" + body;
  }).join("\n\n");
  const single = letters.length === 1 ? letters[0] : undefined;
  return { text, subject: single && !single.in_chat ? String(single.subject) : undefined };
}

function originChannel(value: unknown) {
  if (value === "feishu") return { channel: "feishu" as const };
  if (value === "api") return { channel: "web" as const };
  return {};
}

export function mailTasks(db: DatabaseSync, owner?: string) {
  const map = new Map<string, MailTask>();
  const rows = db
    .prepare(
      `SELECT j.*, i.dismissed_at, d.deleted_at, k.name AS external,
    (SELECT r.source FROM desktop_mail_letters m JOIN remote_letters r ON r.id=m.id WHERE m.job_id=j.id LIMIT 1) AS channel,
    (SELECT json_group_array(m.id ORDER BY m.created_at,m.rowid) FROM desktop_mail_letters m WHERE m.job_id=j.id) AS sources
    FROM desktop_mail_jobs j JOIN joi_inbox_messages i ON i.input_id=j.goal_id
    LEFT JOIN letter_keys k ON j.sender LIKE 'writer:%' AND k.id=substr(j.sender,8)
    LEFT JOIN desktop_groups d ON d.workbench_id=j.workbench_id
    WHERE ${owner === undefined ? "j.hidden=0 AND i.dismissed_at IS NULL" : "j.owner=?"}`,
    )
    .all(...(owner === undefined ? [] : [owner]));
  for (const r of rows) {
    const goalId = String(r.goal_id);
    map.set(owner === undefined ? goalId : String(r.id), {
      goalId,
      workbenchId: String(r.workbench_id),
      owner: String(r.owner),
      from: String(r.sender),
      ...originChannel(r.channel),
      ...(r.external ? { external: safe(String(r.external)) } : {}),
      title: safe(String(r.title)),
      kept: !!r.kept,
      hidden: !!r.hidden,
      version: Number(r.version),
      sourceIds: texts(r.sources),
      ...(r.reply_id ? { replyId: String(r.reply_id) } : {}),
      ...(r.hide_at ? { hideAt: String(r.hide_at) } : {}),
      ...(r.deleted_at || r.dismissed_at ? { unavailable: true } : {}),
      ...(r.error === "delivery" ? { deliveryFailed: true } : {}),
    });
  }
  return map;
}

export function mailFileId(db: DatabaseSync, id: string, index: number) {
  if (!Number.isSafeInteger(index) || index < 0) return;
  const row = db.prepare("SELECT attachment_id FROM desktop_mail_files WHERE letter_id=? ORDER BY rowid LIMIT 1 OFFSET ?")
    .get(id, index);
  return row && String(row.attachment_id);
}

export function mailContent(row: Record<string, unknown>) {
  return { subject: safe(String(row.subject)), body: safe(String(row.body)) };
}

export function readMailbox(db: DatabaseSync, owner: string): MailboxDto {
  const tasks = mailTasks(db, owner);
  const next = db.prepare("SELECT next_at FROM desktop_mail_checks WHERE owner=?").get(owner);
  const letters = db
    .prepare(
      `SELECT m.*,k.name AS external,
      COALESCE((SELECT r.source FROM remote_letters r WHERE r.id=m.id),
        (SELECT r.source FROM desktop_mail_sources s JOIN remote_letters r ON r.id=s.source_id WHERE s.reply_id=m.id LIMIT 1)) AS channel,
      (SELECT json_group_array(s.source_id) FROM desktop_mail_sources s WHERE s.reply_id=m.id) AS sources,
      (SELECT json_group_array(s.reply_id ORDER BY r.created_at,r.rowid) FROM desktop_mail_sources s
        JOIN desktop_mail_letters r ON r.id=s.reply_id WHERE s.source_id=m.id) AS replies,
      (SELECT json_group_array(json_object('filename',a.filename,'size',a.size) ORDER BY f.rowid)
        FROM desktop_mail_files f JOIN joi_attachments a USING(attachment_id)
        WHERE f.letter_id=m.id) AS files
    FROM desktop_mail_status m JOIN desktop_mail_letters l ON l.id=m.id
    LEFT JOIN letter_keys k ON k.id=substr(CASE WHEN m.sender LIKE 'writer:%' THEN m.sender WHEN m.recipient LIKE 'writer:%' THEN m.recipient END,8)
    WHERE m.recipient=? OR m.sender=? ORDER BY m.created_at DESC,l.rowid DESC`,
    )
    .all(owner, owner);
  return {
    owner,
    ...(next ? { nextCheckAt: String(next.next_at) } : {}),
    drafts: db
      .prepare(`SELECT d.*,
        (SELECT json_group_array(json_object('attachmentId',a.attachment_id,'filename',a.filename,'size',a.size) ORDER BY f.rowid)
          FROM desktop_mail_draft_files f JOIN joi_attachments a USING(attachment_id) WHERE f.draft_id=d.id) AS files
        FROM desktop_mail_drafts d WHERE d.sender=? ORDER BY d.updated_at DESC,d.rowid DESC`)
      .all(owner)
      .map((r) => ({
        id: String(r.id),
        from: owner,
        to: String(r.recipient),
        subject: safe(String(r.subject)),
        body: safe(String(r.body)),
        at: String(r.updated_at),
        ...(r.files !== "[]" ? { attachments: (JSON.parse(String(r.files)) as NonNullable<MailEditableDraft["attachments"]>)
          .map(file => ({ ...file, filename: safe(file.filename) })) } : {}),
        ...(r.reply_to ? { replyTo: String(r.reply_to) } : {}),
      })),
    letters: letters.map((r) => {
      const attachments = (JSON.parse(String(r.files)) as MailAttachment[]).map(file => ({ ...file, filename: safe(file.filename) }));
      const incoming = r.recipient === owner;
      const task = incoming && r.job_id ? tasks.get(String(r.job_id)) : undefined;
      return {
        id: String(r.id),
        from: String(r.sender),
        to: String(r.recipient),
        ...originChannel(r.channel),
        ...mailContent(r),
        at: String(r.created_at),
        ...(r.external ? {external:safe(String(r.external))} : {}),
        archived: !!(incoming ? r.recipient_archived : r.sender_archived),
        phase: r.phase as MailPhase,
        ...(r.failure ? { failed: true } : {}),
        sourceIds: texts(r.sources),
        replyIds: texts(r.replies),
        files: attachments.map(file => file.filename),
        ...(attachments.length ? { attachments } : {}),
        ...(r.problem ? { reason: r.problem as MailReason } : {}),
        ...(task ? { task } : {}),
      };
    }),
  };
}

export function mailOverview(db: DatabaseSync): MailOverview {
  const signals: Record<string, MailSignal> = {};
  for (const r of db
    .prepare(
      `SELECT recipient, min(CASE phase WHEN 'pending' THEN 0 WHEN 'running' THEN 1 ELSE 2 END) AS priority
    FROM desktop_mail_status WHERE viewed_at IS NULL AND recipient NOT LIKE 'writer:%' GROUP BY recipient`,
    )
    .all()) {
    signals[String(r.recipient)] = r.priority === 0 ? "pending" : r.priority === 1 ? "running" : "done";
  }
  const cards = db
    .prepare(
      `SELECT m.id,m.sender,m.recipient,m.created_at,m.origin_goal,m.phase,substr(m.body,1,300) AS preview,
      (SELECT json_group_array(json_object('id',r.id,'preview',substr(r.body,1,300)) ORDER BY r.created_at,r.rowid)
        FROM desktop_mail_sources s JOIN desktop_mail_letters r ON r.id=s.reply_id
        WHERE s.source_id=m.id AND r.sender=m.recipient AND r.recipient=m.sender) AS replies
    FROM desktop_mail_status m LEFT JOIN joi_inbox_messages i ON i.input_id=m.origin_goal
    WHERE m.in_chat=1 AND i.dismissed_at IS NULL AND ${visibleMailGoal("i")} ORDER BY m.created_at`,
    )
    .all()
    .map((r) => ({
      id: String(r.id),
      from: String(r.sender),
      to: String(r.recipient),
      at: String(r.created_at),
      preview: conclusionPreview(safe(String(r.preview))),
      phase: r.phase as MailPhase,
      ...(r.origin_goal ? { goalId: String(r.origin_goal) } : {}),
      replies: (JSON.parse(String(r.replies)) as { id: string; preview: string }[]).map(({ id, preview }) => ({
        id,
        preview: conclusionPreview(safe(preview)),
      })),
    }));
  const revision = Number(db.prepare("SELECT revision FROM desktop_mail_revision").get()?.revision);
  return { revision, signals, cards };
}

export function mailContext(db: DatabaseSync, workbenchId: string, goalId: string) {
  const replies = db
    .prepare(
      `SELECT r.id,r.sender,r.body,min(m.origin_round) AS round
    FROM desktop_mail_letters m JOIN desktop_mail_sources s ON s.source_id=m.id
    JOIN desktop_mail_letters r ON r.id=s.reply_id AND r.sender=m.recipient AND r.recipient=m.sender
    WHERE m.in_chat=1 AND m.origin_goal=? AND m.sender=? GROUP BY r.id ORDER BY r.created_at,r.rowid`,
    )
    .all(goalId, workbenchId)
    .map((r) => ({ id: String(r.id), from: String(r.sender), body: safe(String(r.body)), round: Number(r.round) }));
  const request = db
    .prepare(
      `SELECT j.sender,count(*) AS count,min(m.id) AS request_id FROM desktop_mail_jobs j
    JOIN desktop_mail_letters m ON j.id=m.job_id WHERE j.goal_id=? AND j.workbench_id=? GROUP BY j.id`,
    )
    .get(goalId, workbenchId);
  return {
    ...(replies.length ? { mailReplies: replies } : {}),
    ...(request ? { mailRequest: {
      ...(String(request.sender).startsWith("writer:") ? { from: "external", external: true,
        ...(request.count === 1 ? feishuConversation(db, String(request.request_id)) : {}) } : {from:String(request.sender)}),
      count: Number(request.count) } } : {}),
  };
}
