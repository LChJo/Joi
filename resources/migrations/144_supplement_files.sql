-- A null source revision identifies the original request. Each later upload belongs
-- to the exact continuation or inspection source that introduced it.
ALTER TABLE joi_inbox_attachments ADD COLUMN source_revision INTEGER;
CREATE INDEX inbox_attachment_source ON joi_inbox_attachments(input_id,source_revision);
ALTER TABLE joi_goal_interjections ADD COLUMN on_resume INTEGER NOT NULL DEFAULT 0;
