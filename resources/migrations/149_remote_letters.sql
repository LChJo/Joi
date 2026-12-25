-- A new credential issuance gets a new mailbox identity. Revocation retains desktop history.
CREATE TABLE letter_keys (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, verifier TEXT UNIQUE, tail TEXT NOT NULL,
  created_at TEXT NOT NULL, used_at TEXT, enabled INTEGER NOT NULL DEFAULT 1,
  webhook TEXT, hook_secret BLOB, hook_version INTEGER NOT NULL DEFAULT 0,
  CHECK ((webhook IS NULL) = (hook_secret IS NULL))
);

ALTER TABLE desktop_mail_letters ADD COLUMN direct_reply_id TEXT REFERENCES desktop_mail_letters(id);
ALTER TABLE desktop_mail_letters ADD COLUMN failure TEXT;

CREATE TABLE remote_letters (
  id TEXT PRIMARY KEY REFERENCES desktop_mail_letters(id), key_id TEXT NOT NULL REFERENCES letter_keys(id),
  request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, recipient_name TEXT NOT NULL,
  created_at TEXT NOT NULL, read_at TEXT, source TEXT NOT NULL DEFAULT 'api', source_bot TEXT,
  hook_version INTEGER, hook_due TEXT, hook_failed INTEGER NOT NULL DEFAULT 0,
  UNIQUE(key_id,request_id)
);
CREATE INDEX remote_letters_recent ON remote_letters(key_id,created_at DESC);
CREATE INDEX remote_letters_hooks ON remote_letters(hook_due) WHERE hook_due IS NOT NULL;

DROP VIEW desktop_mail_status;
CREATE VIEW desktop_mail_status AS
SELECT m.*,
  CASE WHEN m.viewed_at IS NOT NULL THEN 'read'
       WHEN m.kind<>'request' OR j.reply_id IS NOT NULL OR m.direct_reply_id IS NOT NULL OR m.failure IS NOT NULL THEN 'done'
       WHEN j.goal_id IS NOT NULL THEN 'running'
       ELSE 'pending' END AS phase,
  COALESCE(j.error,m.reason) AS problem
FROM desktop_mail_letters m LEFT JOIN desktop_mail_jobs j ON j.id=m.job_id;

CREATE VIEW remote_letter_status AS
SELECT x.id,x.key_id,x.recipient_name,x.created_at,x.read_at,x.source,x.source_bot,m.subject,m.recipient,
       COALESCE(m.direct_reply_id,j.reply_id) AS reply_id, m.failure,
       CASE WHEN j.owner='joi' THEN COALESCE(CASE WHEN w.name=d.title_for THEN d.display_title END,w.name) END AS handler,
       CASE WHEN COALESCE(m.direct_reply_id,j.reply_id) IS NOT NULL THEN 'replied'
            WHEN m.failure IS NOT NULL THEN 'failed'
            WHEN m.reason IS NOT NULL OR j.error IS NOT NULL OR i.failed_at IS NOT NULL OR
              EXISTS(SELECT 1 FROM user_questions q WHERE q.scope_id=j.goal_id AND q.scope_kind='GOAL' AND q.status='ACTIVE') THEN 'waiting'
            WHEN j.id IS NOT NULL THEN 'processing' ELSE 'queued' END AS state
FROM remote_letters x JOIN desktop_mail_letters m ON m.id=x.id
LEFT JOIN desktop_mail_jobs j ON j.id=m.job_id
LEFT JOIN joi_inbox_messages i ON i.input_id=j.goal_id
LEFT JOIN workbenches w ON w.workbench_id=j.workbench_id
LEFT JOIN desktop_groups d ON d.workbench_id=j.workbench_id;

-- Acknowledgement of the terminal event, not the heartbeat, settles this outbox.
CREATE TRIGGER remote_letters_reply AFTER INSERT ON desktop_mail_sources
WHEN EXISTS (SELECT 1 FROM desktop_mail_letters WHERE id=NEW.reply_id AND kind='response')
BEGIN
  UPDATE remote_letters SET hook_due=(SELECT created_at FROM desktop_mail_letters WHERE id=NEW.reply_id)
   WHERE id=NEW.source_id AND hook_version IS NOT NULL;
END;
CREATE TRIGGER remote_letters_failed AFTER UPDATE OF failure ON desktop_mail_letters
WHEN NEW.failure IS NOT NULL AND OLD.failure IS NULL
BEGIN
  UPDATE remote_letters SET hook_due=created_at WHERE id=NEW.id AND hook_version IS NOT NULL;
END;
CREATE TRIGGER remote_letters_read AFTER UPDATE OF read_at ON remote_letters
BEGIN
  UPDATE desktop_mail_revision SET revision=revision+1;
END;
CREATE TRIGGER remote_letters_question AFTER INSERT ON user_questions
WHEN NEW.scope_kind='GOAL' AND EXISTS(SELECT 1 FROM desktop_mail_jobs WHERE goal_id=NEW.scope_id)
BEGIN
  UPDATE desktop_mail_revision SET revision=revision+1;
END;
CREATE TRIGGER remote_letters_answered AFTER UPDATE OF status ON user_questions
WHEN NEW.scope_kind='GOAL' AND EXISTS(SELECT 1 FROM desktop_mail_jobs WHERE goal_id=NEW.scope_id)
BEGIN
  UPDATE desktop_mail_revision SET revision=revision+1;
END;
