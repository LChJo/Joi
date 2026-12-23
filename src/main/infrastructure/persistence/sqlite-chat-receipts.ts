import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChatCommand, ChatMessage } from "../../../shared/desktop-chat.js";
import { DomainError } from "../../domain/errors.js";

const fingerprint = (command: ChatCommand) =>
  createHash("sha256")
    .update(JSON.stringify(command, Object.keys(command).sort()))
    .digest("hex");
export const receiptConflict = () =>
  new DomainError("chat_request_conflict", "This request was already used for another message.");

export function existing(db: DatabaseSync, command: ChatCommand) {
  const row = db.prepare("SELECT request_hash,message_json FROM desktop_chat_messages WHERE request_id=?").get(command.requestId);
  if (!row) return;
  if (row.request_hash !== fingerprint(command)) throw receiptConflict();
  return JSON.parse(String(row.message_json)) as ChatMessage;
}

/** Accepting an inbox goal consumes its pending question and appends its receipt in the same transaction. */
export function insertReceipt(
  db: DatabaseSync,
  command: ChatCommand,
  message: ChatMessage,
  siblings: readonly { goalId: string; title?: string }[] = [],
) {
  if (message.questionId) {
    const result = db
      .prepare(
        `UPDATE desktop_chat_messages SET pending_json=NULL WHERE request_id=?
      AND pending_json IS NOT NULL AND json_extract(message_json,'$.version')=?
      AND json_extract(message_json,'$.fromGroup') IS ? AND json_extract(message_json,'$.fromGoal') IS ?`,
      )
      .run(message.questionId, command.version ?? null, command.fromGroup ?? null, command.fromGoal ?? null);
    if (!result.changes) throw new DomainError("chat_question_stale", "This question is no longer current.");
  }
  if (message.goalId) {
    const current = db
      .prepare(
        `SELECT d.partner_ids FROM workbenches w LEFT JOIN desktop_groups d USING(workbench_id)
      WHERE w.workbench_id=? AND w.status='ACTIVE' AND d.deleted_at IS NULL AND COALESCE(d.archived,0)=0
      AND NOT EXISTS(SELECT 1 FROM workbench_merges m WHERE m.source_workbench_id=w.workbench_id)`,
      )
      .get(message.workbenchId ?? null);
    if (!current) throw new DomainError("workbench_not_found", "Choose an available group.");
    const member = command.partnerIds?.[0];
    if (member && typeof current.partner_ids === "string" && !(JSON.parse(current.partner_ids) as string[]).includes(member))
      throw new DomainError("chat_target_changed", "The member is no longer in this group.");
    if (siblings.length) message.goalIds = [message.goalId, ...siblings.map((item) => item.goalId)];
  }
  db.prepare(
    `INSERT INTO desktop_chat_messages(request_id,request_hash,message_json,pending_json,origin,question_id,workbench_id,goal_id,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    command.requestId,
    fingerprint(command),
    JSON.stringify(message),
    message.version ? JSON.stringify(command) : null,
    command.intent,
    message.questionId ?? null,
    message.workbenchId ?? null,
    message.goalId ?? null,
    message.createdAt,
  );
  if (message.goalId) {
    const insert = db.prepare("INSERT INTO desktop_tasks(goal_id,title,selected_partner_id,receipt_id) VALUES (?,?,?,?)");
    insert.run(message.goalId, message.title ?? null, command.partnerIds?.[0] ?? null, command.requestId);
    for (const sibling of siblings) insert.run(sibling.goalId, sibling.title ?? null, null, command.requestId);
  }
  return message;
}
