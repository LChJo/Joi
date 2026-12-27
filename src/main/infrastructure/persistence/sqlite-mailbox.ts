import type { DatabaseSync } from "node:sqlite";
import { starterRoleFor, starterRoles } from "../../../shared/starter-scenes.js";
import { JOI_MAILBOX, MAIL_CHECK_MS, MAIL_HIDE_MS, type MailCommand, type MailReason } from "../../../shared/mailbox.js";
import type { MailBatch, MailDispatch, MailStore } from "../../application/ports/mailbox.js";
import { sanitizeAgentConversationText as safe } from "../../application/partners/agent-conversation-presentation.js";
import { identityProblem, requireOwner, shifted, writeMail } from "./sqlite-mailbox-commands.js";
import { publicLetterText } from "../../application/remote/public-letter.js";
import { mailDirectory } from "./sqlite-letters.js";
import { feishuConversation } from "./sqlite-feishu-conversation.js";
import { readMailbox, readMailInput } from "./sqlite-mailbox-read.js";
import { joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import type { RuntimeDatabase } from "./runtime-database.js";

function checkBatch(db: DatabaseSync, owner: string, now: string, catchUp: boolean): MailBatch | undefined {
  if (!catchUp) {
    const next = db.prepare("SELECT next_at FROM desktop_mail_checks WHERE owner=? AND next_at<=?").get(owner, now);
    if (!next) return;
    const due = String(next.next_at);
    const intervals = 1 + Math.floor((Date.parse(now) - Date.parse(due)) / MAIL_CHECK_MS);
    db.prepare("UPDATE desktop_mail_checks SET next_at=? WHERE owner=?").run(
      shifted(due, intervals * MAIL_CHECK_MS),
      owner,
    );
  }
  const rows = db
    .prepare(
      `SELECT id,sender,subject,body,origin_goal,in_chat,reason,created_at FROM desktop_mail_letters
    WHERE recipient=? AND kind='request' ${catchUp ? "AND sender NOT LIKE 'writer:%'" : ""} AND job_id IS NULL AND direct_reply_id IS NULL AND failure IS NULL ORDER BY created_at,rowid`,
    )
    .all(owner);
  const batch: MailBatch = { owner, requests: [], active: [] };
  const hosts = new Set<string>();
  const deferredSince = new Map<string, string>();
  for (const row of rows) {
    const from = String(row.sender);
    const host = owner;
    const problem = identityProblem(db, host, true);
    if (problem) {
      if (problem === "missing" && from.startsWith("writer:"))
        db.prepare("UPDATE desktop_mail_letters SET failure='letter_recipient_removed' WHERE id=?").run(String(row.id));
      else db.prepare("UPDATE desktop_mail_letters SET reason=? WHERE id=?").run(problem, String(row.id));
      continue;
    }
    hosts.add(host);
    const previousDeferral = row.reason === "conflict" || row.reason === "dependency" ? row.reason : undefined;
    if (previousDeferral && !deferredSince.has(host)) deferredSince.set(host, String(row.created_at));
    const files = db
      .prepare(
        `SELECT filename FROM desktop_mail_files JOIN joi_attachments USING(attachment_id)
      WHERE letter_id=?`,
      )
      .all(String(row.id))
      .map((file) => safe(String(file.filename)));
    batch.requests.push({
      id: String(row.id),
      from: from.startsWith("writer:") ? "external" : from,
      ...(from.startsWith("writer:") ? { external: true, ...feishuConversation(db, String(row.id)) } : {}),
      owner,
      host,
      subject: safe(String(row.subject)),
      body: safe(String(row.body)),
      files,
      ...(previousDeferral ? { previousDeferral } : {}),
      ...(row.in_chat ? { origin: String(row.origin_goal ?? "empty") } : {}),
    });
  }
  if (!hosts.size) return;
  if (owner === JOI_MAILBOX) {
    const roles =
      db.prepare(`SELECT p.partner_id,r.display_name FROM partners p JOIN partner_revisions r ON r.partner_revision_id=p.active_revision_id
      WHERE p.status='ACTIVE' AND p.partner_id IN (
        SELECT value FROM json_each((SELECT partner_ids FROM desktop_groups WHERE workbench_id=?))
        UNION SELECT partner_id FROM workbench_agent_sessions WHERE workbench_id=? AND dismissed_at IS NULL
        UNION SELECT partner_id FROM partner_instances WHERE workbench_id=? AND status<>'DISPOSED')`);
    batch.groups = mailDirectory(db).flatMap((a) =>
      a.kind === "group" && !identityProblem(db, a.id, true)
        ? [
            {
              id: a.id,
              name: a.name,
              roles: roles.all(a.id, a.id, a.id).map((r) => {
                const role = starterRoleFor(String(r.partner_id));
                const name = safe(String(r.display_name));
                return role ? name + " · " + starterRoles[role][1] : name;
              }),
            },
          ]
        : [],
    );
    return batch;
  }
  if (batch.requests.every((r) => r.external)) return batch;
  for (const row of db
    .prepare(
      `SELECT i.workbench_id,COALESCE(t.title,'') AS title,
      CASE WHEN EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=i.input_id AND w.status IN ('READY','RUNNING','WAITING','PLANNED'))
        THEN 'RUNNING' ELSE i.status END AS state
    FROM joi_inbox_messages i LEFT JOIN desktop_tasks t ON t.goal_id=i.input_id
    WHERE i.workbench_id IN (SELECT value FROM json_each(?)) AND ${joiUserGoalRootSql("i")}
      AND i.dismissed_at IS NULL AND i.canceled_at IS NULL AND i.archived_at IS NULL AND i.failed_at IS NULL
      AND (i.status<>'CONSUMED' OR state='RUNNING')`,
    )
    .all(JSON.stringify([...hosts]))) {
    batch.active.push({ host: String(row.workbench_id), title: safe(String(row.title)), status: String(row.state) });
  }
  // Re-evaluate blocked work against published outcomes, without passing any other correspondence or results.
  if (deferredSince.size) {
    const completed = db.prepare(`SELECT j.title,r.status FROM desktop_mail_jobs j
      JOIN joi_published_goal_results r ON r.goal_input_id=j.goal_id
      WHERE j.workbench_id=? AND r.completed_at>=? AND (j.result_id IS NULL OR j.result_id=r.result_id)
      ORDER BY r.completed_at`);
    batch.completed = [...deferredSince].flatMap(([host, since]) =>
      completed.all(host, since).map((row) => ({ host, title: safe(String(row.title)), status: String(row.status) })),
    );
  }
  return batch;
}

function pendingDispatch(db: DatabaseSync, jobId: string, host: string, title: string): MailDispatch {
  const { text } = readMailInput(db, jobId);
  const attachmentIds = db
    .prepare(
      `SELECT f.attachment_id FROM desktop_mail_files f JOIN desktop_mail_letters m ON m.id=f.letter_id
    WHERE m.job_id=? ORDER BY m.created_at,m.rowid,f.rowid`,
    )
    .all(jobId)
    .map((r) => String(r.attachment_id));
  return { id: jobId, host, title, text, attachmentIds };
}

function deliver(db: DatabaseSync, jobId: string, now: string, summary?: string) {
  const job = db
    .prepare(
      `SELECT j.owner,j.sender,j.title,j.goal_id,h.body FROM desktop_mail_jobs j
    JOIN joi_published_goal_results h ON h.result_id=j.result_id AND h.goal_input_id=j.goal_id
    WHERE j.id=? AND j.reply_id IS NULL AND NOT EXISTS(SELECT 1 FROM desktop_mail_letters m WHERE m.job_id=j.id AND m.failure IS NOT NULL)`,
    )
    .get(jobId);
  if (!job) return;
  const replyId = "delivery:" + jobId;
  db.prepare(
    `INSERT INTO desktop_mail_letters(id,sender,recipient,kind,subject,body,created_at)
    VALUES(?,?,?,'response',?,?,?)`,
  ).run(
    replyId,
    String(job.owner),
    String(job.sender),
    "Re: " + String(job.title),
    (String(job.sender).startsWith("writer:") ? publicLetterText : safe)(summary ?? String(job.body)),
    now,
  );
  db.prepare(
    `INSERT INTO desktop_mail_sources(reply_id,source_id)
    SELECT ?,id FROM desktop_mail_letters WHERE job_id=? AND sender=? AND recipient=? ORDER BY created_at,rowid`,
  ).run(replyId, jobId, String(job.sender), String(job.owner));
  db.prepare(
    `UPDATE desktop_mail_jobs SET reply_id=?,error=NULL,retry_at=NULL,version=version+1,
     hide_at=CASE WHEN kept=0 THEN ? END WHERE id=?`,
  ).run(replyId, shifted(now, MAIL_HIDE_MS), jobId);
}

export class SqliteMailbox implements MailStore {
  constructor(private readonly database: Pick<RuntimeDatabase, "transaction">) {}
  read(owner: string) {
    return this.database.transaction((db) => {
      requireOwner(db, owner);
      return readMailbox(db, owner);
    }, "deferred");
  }
  files(id: string) {
    return this.database.transaction(db => db.prepare(`
      SELECT a.attachment_id, a.filename, a.mime_type, a.size FROM desktop_mail_files f
      JOIN joi_attachments a USING(attachment_id) WHERE f.letter_id=? ORDER BY f.rowid`)
      .all(id).map(row => ({
        attachmentId: String(row.attachment_id), filename: safe(String(row.filename)),
        mimeType: String(row.mime_type), size: Number(row.size),
      })), "deferred");
  }
  write(command: MailCommand, now: string) {
    this.database.transaction((db) => writeMail(db, command, now));
  }
  #started = false;
  due(now: string) {
    if (!this.#started) {
      // A persisted wakeup must not postpone the first check beyond the current interval.
      const latest = shifted(now, MAIL_CHECK_MS);
      this.database.transaction(db => db.prepare("UPDATE desktop_mail_checks SET next_at=? WHERE next_at>?").run(latest, latest));
      this.#started = true;
    }
    return this.database.transaction(
      (db) =>
        db
          .prepare("SELECT owner FROM desktop_mail_checks WHERE next_at<=?")
          .all(now)
          .map((row) => String(row.owner)),
      "deferred",
    );
  }
  check(owner: string, now: string, catchUp = false) {
    return this.database.transaction((db) => checkBatch(db, owner, now, catchUp));
  }
  answer(id: string, body: string, now: string) {
    this.database.transaction((db) => {
      const req = db
        .prepare(
          `SELECT subject,sender FROM desktop_mail_letters WHERE id=? AND recipient='joi'
        AND kind='request' AND job_id IS NULL AND direct_reply_id IS NULL AND failure IS NULL`,
        )
        .get(id);
      if (!req) return;
      const reply = "delivery:direct:" + id;
      db.prepare(
        `INSERT INTO desktop_mail_letters(id,sender,recipient,kind,subject,body,created_at)
        VALUES(?,'joi',?,'response',?,?,?)`,
      ).run(
        reply,
        String(req.sender),
        "Re: " + String(req.subject),
        (String(req.sender).startsWith("writer:") ? publicLetterText : safe)(body),
        now,
      );
      db.prepare("INSERT INTO desktop_mail_sources(reply_id,source_id) VALUES(?,?)").run(reply, id);
      db.prepare("UPDATE desktop_mail_letters SET direct_reply_id=?,reason=NULL WHERE id=?").run(reply, id);
    });
  }
  defer(ids: string[], reason: MailReason) {
    this.database.transaction((db) =>
      db
        .prepare(
          `UPDATE desktop_mail_letters SET reason=? WHERE id IN (SELECT value FROM json_each(?))
      AND kind='request' AND job_id IS NULL AND direct_reply_id IS NULL AND failure IS NULL`,
        )
        .run(reason, JSON.stringify(ids)),
    );
  }
  schedule({ ids, jobId, host, title }: Parameters<MailStore["schedule"]>[0], now: string) {
    this.database.transaction((db) => {
      const keys = JSON.stringify(ids);
      const rows = db
        .prepare(
          `SELECT sender,recipient,origin_goal,in_chat,count(*) AS size FROM desktop_mail_letters
        WHERE id IN (SELECT value FROM json_each(?)) AND kind='request' AND job_id IS NULL AND direct_reply_id IS NULL AND failure IS NULL
        GROUP BY sender,recipient,origin_goal,in_chat`,
        )
        .all(keys);
      const row = rows[0];
      if (
        rows.length !== 1 ||
        row?.size !== ids.length ||
        host === JOI_MAILBOX ||
        (row.recipient !== JOI_MAILBOX && row.recipient !== host) ||
        (String(row.sender).startsWith("writer:") && ids.length !== 1)
      )
        return;
      const problem = identityProblem(db, host, true);
      if (problem) {
        db.prepare("UPDATE desktop_mail_letters SET reason=? WHERE id IN (SELECT value FROM json_each(?))").run(
          problem,
          keys,
        );
        return;
      }
      db.prepare(`INSERT INTO desktop_mail_jobs(id,owner,sender,workbench_id,title,created_at) VALUES(?,?,?,?,?,?)`).run(
        jobId,
        row.recipient,
        String(row.sender),
        host,
        safe(title),
        now,
      );
      db.prepare(
        `UPDATE desktop_mail_letters SET job_id=?,reason=NULL
        WHERE id IN (SELECT value FROM json_each(?)) AND job_id IS NULL`,
      ).run(jobId, keys);
    });
  }
  expire(now: string) {
    this.database.transaction((db) => {
      if (!db.prepare("SELECT 1 FROM desktop_mail_jobs WHERE hide_at<=? LIMIT 1").get(now)) return;
      db.prepare(
        `UPDATE desktop_mail_jobs SET hidden=1,hide_at=NULL,version=version+1
        WHERE hide_at<=? AND kept=0 AND hidden=0`,
      ).run(now);
    }, "deferred");
  }
  outbox(now: string, jobs?: string[]) {
    return this.database.transaction((db) => {
      const dispatch: MailDispatch[] = [],
        deliver: string[] = [];
      const rows = db
        .prepare(
          `SELECT j.id,j.sender,j.workbench_id,j.title,j.goal_id,j.result_id,i.canceled_at,i.dismissed_at,d.deleted_at
          FROM desktop_mail_jobs j LEFT JOIN joi_inbox_messages i ON i.input_id=j.goal_id
          LEFT JOIN desktop_groups d ON d.workbench_id=j.workbench_id
          WHERE j.reply_id IS NULL AND (j.retry_at IS NULL OR j.retry_at<=?)
          AND NOT EXISTS(SELECT 1 FROM desktop_mail_letters m WHERE m.job_id=j.id AND m.failure IS NOT NULL)
          ${jobs ? "AND j.id IN (SELECT value FROM json_each(?))" : ""}`,
        )
        .all(now, ...(jobs ? [JSON.stringify(jobs)] : []));
      for (const row of rows) {
        const id = String(row.id);
        const external = String(row.sender).startsWith("writer:");
        const failed = (code: string) =>
          db.prepare("UPDATE desktop_mail_letters SET failure=? WHERE job_id=? AND failure IS NULL").run(code, id);
        if (!row.goal_id) {
          const problem = identityProblem(db, String(row.workbench_id), true);
          if (problem === "missing" && external) failed("letter_recipient_removed");
          else if (problem) {
            db.prepare("UPDATE desktop_mail_jobs SET error=?,retry_at=? WHERE id=?").run(
              problem,
              shifted(now, MAIL_CHECK_MS),
              id,
            );
          } else dispatch.push(pendingDispatch(db, id, String(row.workbench_id), String(row.title)));
          continue;
        }
        if (!row.result_id) {
          const result = db
            .prepare(
              `SELECT result_id FROM joi_published_goal_results WHERE goal_input_id=?
            ORDER BY completed_at,result_id LIMIT 1`,
            )
            .get(row.goal_id);
          if (!result) {
            if (external && (row.canceled_at || row.dismissed_at || row.deleted_at))
              failed(row.deleted_at ? "letter_recipient_removed" : "letter_task_canceled");
            continue;
          }
          db.prepare("UPDATE desktop_mail_jobs SET result_id=? WHERE id=? AND result_id IS NULL").run(
            String(result.result_id),
            id,
          );
        }
        deliver.push(id);
      }
      return { dispatch, deliver };
    }, "deferred");
  }
  composition(jobId: string) {
    return this.database.transaction((db) => {
      const job = db
        .prepare(
          `SELECT h.body,j.sender FROM desktop_mail_jobs j JOIN joi_published_goal_results h
        ON h.result_id=j.result_id AND h.goal_input_id=j.goal_id WHERE j.id=? AND j.owner='joi' AND j.reply_id IS NULL`,
        )
        .get(jobId);
      if (!job) return;
      const requests = db
        .prepare("SELECT id,subject,body FROM desktop_mail_letters WHERE job_id=? ORDER BY created_at,rowid")
        .all(jobId)
        .map((row) => ({
          subject: safe(String(row.subject)), body: safe(String(row.body)),
          ...feishuConversation(db, String(row.id)),
        }));
      const present = String(job.sender).startsWith("writer:") ? publicLetterText : safe;
      return { requests, result: present(String(job.body)) };
    }, "deferred");
  }
  deliver(jobId: string, now: string, summary?: string) {
    this.database.transaction((db) => deliver(db, jobId, now, summary));
  }
  fail(id: string, reason: "dispatch" | "delivery", retryAt: string) {
    this.database.transaction((db) =>
      db
        .prepare(
          `UPDATE desktop_mail_jobs SET error=?,retry_at=?
      WHERE id=? AND reply_id IS NULL AND (?='delivery' OR goal_id IS NULL)`,
        )
        .run(reason, retryAt, id, reason),
    );
  }
}
