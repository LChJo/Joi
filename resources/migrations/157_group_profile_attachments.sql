CREATE TABLE desktop_group_attachments (
  attachment_id TEXT PRIMARY KEY REFERENCES joi_attachments(attachment_id),
  workbench_id TEXT NOT NULL REFERENCES desktop_groups(workbench_id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  UNIQUE (workbench_id, position)
);
