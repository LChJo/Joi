import type { DatabaseSync } from "node:sqlite";
import type { JoiAttachmentDto } from "../../../shared/joi.js";
import { DomainError } from "../../domain/errors.js";
import { sanitizeAgentConversationText } from "../../application/partners/agent-conversation-presentation.js";

export function draftFiles(db: DatabaseSync, ids: readonly string[], mailJobId?: string) {
  if (new Set(ids).size !== ids.length) throw new DomainError("joi_attachments_invalid", "Message attachments are invalid.");
  const lookup = db.prepare(`SELECT a.attachment_id,a.filename,a.mime_type,a.size,ia.input_id,d.draft_id,g.workbench_id FROM joi_attachments a
    LEFT JOIN desktop_group_attachments g USING(attachment_id)
    LEFT JOIN desktop_mail_draft_files d USING(attachment_id)
    LEFT JOIN joi_inbox_attachments ia USING(attachment_id) WHERE a.attachment_id=?`);
  const reserved = db.prepare(`SELECT m.job_id FROM desktop_mail_files f JOIN desktop_mail_letters m ON m.id=f.letter_id
    WHERE f.attachment_id=?`);
  return ids.map((attachmentId) => {
    const row = lookup.get(attachmentId);
    if (!row) throw new DomainError("joi_attachment_not_found", "Attachment was not found.");
    const mail = reserved.get(attachmentId);
    if (row.workbench_id !== null || row.draft_id !== null || row.input_id !== null || (mail && mail.job_id !== mailJobId))
      throw new DomainError("joi_attachment_already_bound", "Attachment is already bound to another input.");
    return { attachmentId, filename: String(row.filename), mimeType: String(row.mime_type), size: Number(row.size) };
  });
}

export function groupFiles(db: DatabaseSync, workbenchId?: string) {
  const result = new Map<string, { profileAttachments: JoiAttachmentDto[] }>();
  const rows = db.prepare(`SELECT g.workbench_id, a.attachment_id, a.filename, a.mime_type, a.size, a.created_at
    FROM desktop_group_attachments g JOIN joi_attachments a USING(attachment_id)
    ${workbenchId === undefined ? "" : "WHERE g.workbench_id=?"}
    ORDER BY g.workbench_id, g.position`).all(...(workbenchId === undefined ? [] : [workbenchId]));
  for (const row of rows) {
    const id = String(row.workbench_id);
    const files = result.get(id) ?? { profileAttachments: [] };
    files.profileAttachments.push({ attachmentId: String(row.attachment_id), filename: String(row.filename),
      size: Number(row.size), mimeType: String(row.mime_type), createdAt: String(row.created_at) });
    result.set(id, files);
  }
  return result;
}

export function replaceGroupFiles(db: DatabaseSync, workbenchId: string, ids: string[]) {
  // Releasing and reclaiming retained files in one transaction preserves exclusive ownership.
  db.prepare("DELETE FROM desktop_group_attachments WHERE workbench_id=?").run(workbenchId);
  const link = db.prepare("INSERT INTO desktop_group_attachments(workbench_id, attachment_id, position) VALUES (?,?,?)");
  draftFiles(db, ids).forEach(({ attachmentId }, position) => link.run(workbenchId, attachmentId, position));
}

export function bindFiles(db: DatabaseSync, goal: string, files: string[] | undefined, revision: number | null = null, mailJobId?: string) {
  if (!files?.length) return;
  const attach = db.prepare("INSERT INTO joi_inbox_attachments(input_id, attachment_id, source_revision) VALUES (?,?,?)");
  for (const file of draftFiles(db, files, mailJobId)) attach.run(goal, file.attachmentId, revision);
}

export function sourceFiles(db: DatabaseSync, goal: string, revision: number) {
  return db
    .prepare(
      `SELECT a.attachment_id,a.filename FROM joi_inbox_attachments ia JOIN joi_attachments a USING(attachment_id)
    WHERE ia.input_id=? AND ia.source_revision=? ORDER BY ia.rowid`,
    )
    .all(goal, revision)
    .map((row) => ({
      attachmentId: String(row.attachment_id),
      name: sanitizeAgentConversationText(String(row.filename)),
    }));
}
export function matchesSourceFiles(db: DatabaseSync, goal: string, revision: number, files: string[] = []) {
  const prior = sourceFiles(db, goal, revision);
  return files.length === prior.length && prior.every((file, i) => file.attachmentId === files[i]);
}
