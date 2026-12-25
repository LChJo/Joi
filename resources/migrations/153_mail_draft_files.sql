CREATE TABLE desktop_mail_draft_files (
  attachment_id TEXT PRIMARY KEY REFERENCES joi_attachments(attachment_id),
  draft_id TEXT NOT NULL REFERENCES desktop_mail_drafts(id) ON DELETE CASCADE
);
CREATE INDEX desktop_mail_draft_attachments ON desktop_mail_draft_files(draft_id);
