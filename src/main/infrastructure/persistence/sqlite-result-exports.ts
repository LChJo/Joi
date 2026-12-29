/* SQLite ports are synchronous internally. */
/* eslint-disable @typescript-eslint/require-await */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DomainError } from "../../domain/errors.js";
import type { RuntimeDatabase } from "./runtime-database.js";
import { requireOwner } from "./sqlite-mailbox-commands.js";
import { mailContent } from "./sqlite-mailbox-read.js";
import { exportBasename, type CreateResultExport, type ResultExportDto, type ResultExportFormat, type ResultExportSource } from "../../../shared/result-export.js";

export type ExportRecord = ResultExportDto & ResultExportSource & {
  body: string; basename: string; format: ResultExportFormat; digest: string;
};

function sourceKey(input: ResultExportSource) {
  if (input.mailId !== undefined) return { kind: "mail", id: JSON.stringify([input.mailOwner, input.mailId]) };
  return input.replyRequestId !== undefined
    ? { kind: "reply", id: input.replyRequestId }
    : { kind: "goal", id: input.goalId };
}

function recordSource(row: Record<string, unknown>): ResultExportSource {
  const id = String(row.source_id);
  if (row.source_kind === "mail") {
    const [mailOwner, mailId] = JSON.parse(id) as [string, string];
    return { mailOwner, mailId };
  }
  if (row.source_kind === "reply") return { replyRequestId: id };
  return { goalId: id, ...(typeof row.result_id === "string" ? { resultId: row.result_id } : {}) };
}

function existing(db: DatabaseSync, input: CreateResultExport) {
  const row = db.prepare(`SELECT export_id, digest, format, source_kind, source_id, result_id
    FROM result_exports WHERE idempotency_key = ?`).get(input.idempotencyKey);
  if (!row) return null;
  const source = sourceKey(input);
  if (row.digest !== input.digest || row.format !== input.format || row.source_kind !== source.kind ||
      row.source_id !== source.id || row.result_id !== (input.resultId ?? null)) {
    throw new DomainError('export_idempotency_conflict', 'export_idempotency_conflict');
  }
  return String(row.export_id);
}

export class SqliteResultExports {
  constructor(private readonly db: Pick<RuntimeDatabase, "transaction">) {}
  readMail(owner: string, id: string) {
    return this.db.transaction(db => {
      requireOwner(db, owner);
      const row = db.prepare(`SELECT subject, body FROM desktop_mail_letters
        WHERE id = ? AND (sender = ? OR recipient = ?)`).get(id, owner, owner);
      if (!row) return null;
      const { subject, body } = mailContent(row);
      return { title: subject, body };
    }, "deferred");
  }
  readReply(requestId: string): string | null {
    const row = this.db.transaction(db => db.prepare(`
      SELECT json_extract(message_json, '$.reply') AS reply FROM desktop_chat_messages
      WHERE request_id = ? AND origin <> 'CREATE' AND goal_id IS NULL AND workbench_id IS NULL
        AND json_extract(message_json, '$.kind') = 'reply'
        AND json_extract(message_json, '$.fromGroup') IS NULL AND json_extract(message_json, '$.fromGoal') IS NULL
    `).get(requestId));
    return typeof row?.reply === 'string' ? row.reply : null;
  }
  async find(input: CreateResultExport): Promise<ResultExportDto | null> {
    const id = this.db.transaction(db => existing(db, input));
    return id === null ? null : this.get(id);
  }
  async create(input: CreateResultExport & { title: string; body: string }): Promise<ResultExportDto> {
    const exportId = this.db.transaction(c => {
      const old = existing(c, input);
      if (old !== null) return old;
      const source = sourceKey(input);
      const id = randomUUID(); const time = new Date().toISOString();
      c.prepare(`INSERT INTO result_exports (export_id,idempotency_key,source_kind,source_id,format,digest,body,basename,status,created_at,result_id)
        VALUES (?,?,?,?,?,?,?,?,'queued',?,?)`).run(id, input.idempotencyKey, source.kind, source.id, input.format,
          input.digest, input.body, exportBasename(input.title,time,id), time, input.resultId ?? null);
      c.prepare(`INSERT INTO outbox (outbox_id,kind,payload_json,status,attempt_count,available_at,created_at) VALUES (?,'result.export',?,'PENDING',0,?,?)`).run(`export_${id}`, JSON.stringify({ exportId: id }),time,time);
      return id;
    });
    const job = this.record(exportId);
    if (!job) throw new Error('export_not_found');
    return this.public(job);
  }
  record(id: string): ExportRecord | null {
    const r = this.db.transaction(c => c.prepare('SELECT * FROM result_exports WHERE export_id = ?').get(id));
    if (!r) return null;
    const filenames = JSON.parse(String(r.filenames_json)) as string[];
    return { exportId: id, status: r.status as ExportRecord['status'], filenames, count: filenames.length,
      body: String(r.body), basename: String(r.basename), format: r.format as ResultExportFormat, digest: String(r.digest),
      ...recordSource(r),
      ...(typeof r.error_code === 'string' ? { errorCode: r.error_code } : {}) };
  }
  public(r: ExportRecord): ResultExportDto {
    return { exportId: r.exportId, status: r.status, filenames: r.filenames, count: r.count, ...(r.errorCode ? { errorCode: r.errorCode } : {}) };
  }
  async get(id: string): Promise<ResultExportDto | null> { const r = this.record(id); return r ? this.public(r) : null; }
  update(id: string, status: ExportRecord['status'], filenames: string[] = [], error?: string) {
    this.db.transaction(c => c.prepare('UPDATE result_exports SET status = ?, filenames_json = ?, error_code = ? WHERE export_id = ?').run(status, JSON.stringify(filenames), error ?? null, id));
  }
}
