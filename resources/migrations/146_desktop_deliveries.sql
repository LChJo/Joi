-- One confirmed destination can own several independent goals in the same user request.
ALTER TABLE desktop_tasks ADD COLUMN receipt_id TEXT REFERENCES desktop_chat_messages(request_id);
CREATE INDEX desktop_tasks_by_receipt ON desktop_tasks(receipt_id);
UPDATE desktop_tasks SET receipt_id=(SELECT request_id FROM desktop_chat_messages WHERE goal_id=desktop_tasks.goal_id);

-- The upload keeps its single owner. Siblings see only the initial files in their shared request.
CREATE VIEW joi_task_attachments AS
  SELECT ia.input_id,ia.attachment_id,ia.source_revision,ia.rowid AS position FROM joi_inbox_attachments ia
  UNION ALL
  SELECT child.goal_id,ia.attachment_id,NULL,ia.rowid
    FROM desktop_tasks child JOIN desktop_chat_messages c ON c.request_id=child.receipt_id
    JOIN joi_inbox_messages i ON i.input_id=child.goal_id AND i.workbench_id=c.workbench_id
    JOIN joi_inbox_attachments ia ON ia.input_id=c.goal_id
    WHERE child.goal_id<>c.goal_id AND ia.source_revision IS NULL;
