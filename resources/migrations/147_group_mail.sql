-- Mail is local to this desktop. Each party files its copy independently.
CREATE TABLE desktop_mail_drafts (
  id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL,
  subject TEXT NOT NULL, body TEXT NOT NULL, reply_to TEXT, updated_at TEXT NOT NULL
);
CREATE INDEX desktop_mail_drafts_owner ON desktop_mail_drafts(sender, updated_at);

CREATE TABLE desktop_mail_checks (
  owner TEXT PRIMARY KEY, next_at TEXT NOT NULL
);
CREATE INDEX desktop_mail_due ON desktop_mail_checks(next_at);

-- Durable outbox. A null goal is a pending dispatch. A result without a reply is a pending delivery.
CREATE TABLE desktop_mail_jobs (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, sender TEXT NOT NULL,
  workbench_id TEXT NOT NULL REFERENCES workbenches(workbench_id),
  title TEXT NOT NULL, created_at TEXT NOT NULL,
  goal_id TEXT UNIQUE REFERENCES joi_inbox_messages(input_id),
  result_id TEXT UNIQUE REFERENCES joi_goal_result_history(result_id),
  reply_id TEXT UNIQUE REFERENCES desktop_mail_letters(id),
  error TEXT, retry_at TEXT, opened_at TEXT, hide_at TEXT,
  hidden INTEGER NOT NULL DEFAULT 0, kept INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
  CHECK (hide_at IS NULL OR (reply_id IS NOT NULL AND kept=0 AND hidden=0))
);
CREATE INDEX desktop_mail_expiry ON desktop_mail_jobs(hide_at) WHERE hide_at IS NOT NULL;
CREATE INDEX desktop_mail_outbox ON desktop_mail_jobs(retry_at) WHERE reply_id IS NULL;
CREATE INDEX desktop_mail_host ON desktop_mail_jobs(workbench_id, goal_id);

CREATE TABLE desktop_mail_letters (
  id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('request','response','note')),
  subject TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
  fingerprint TEXT, sender_archived INTEGER NOT NULL DEFAULT 0, recipient_archived INTEGER NOT NULL DEFAULT 0,
  viewed_at TEXT, job_id TEXT REFERENCES desktop_mail_jobs(id), reason TEXT,
  in_chat INTEGER NOT NULL DEFAULT 0, origin_goal TEXT REFERENCES joi_inbox_messages(input_id), origin_round INTEGER,
  CHECK (sender<>recipient), CHECK (kind='request' OR job_id IS NULL)
);
CREATE INDEX desktop_mail_received ON desktop_mail_letters(recipient,created_at);
CREATE INDEX desktop_mail_sent ON desktop_mail_letters(sender,created_at);
CREATE INDEX desktop_mail_pending ON desktop_mail_letters(recipient,created_at) WHERE kind='request' AND job_id IS NULL;
CREATE INDEX desktop_mail_unviewed ON desktop_mail_letters(recipient) WHERE viewed_at IS NULL;
CREATE INDEX desktop_mail_bundle ON desktop_mail_letters(job_id);
CREATE INDEX desktop_mail_context ON desktop_mail_letters(origin_goal,sender) WHERE in_chat=1;

CREATE TABLE desktop_mail_sources (
  reply_id TEXT NOT NULL REFERENCES desktop_mail_letters(id),
  source_id TEXT NOT NULL REFERENCES desktop_mail_letters(id),
  PRIMARY KEY (reply_id, source_id)
);
CREATE INDEX desktop_mail_thread ON desktop_mail_sources(source_id,reply_id);
CREATE TABLE desktop_mail_files (
  attachment_id TEXT PRIMARY KEY REFERENCES joi_attachments(attachment_id),
  letter_id TEXT NOT NULL REFERENCES desktop_mail_letters(id)
);
CREATE INDEX desktop_mail_attached ON desktop_mail_files(letter_id);

-- Retention follows accepted human input, including replies from a partner's drawer.
CREATE TRIGGER desktop_mail_keep_interjection AFTER INSERT ON joi_goal_interjections
BEGIN
  UPDATE desktop_mail_jobs SET kept=1, hide_at=NULL, hidden=0, version=version+1
   WHERE goal_id=NEW.goal_input_id AND kept=0;
END;
CREATE TRIGGER desktop_mail_keep_continuation AFTER INSERT ON desktop_continuations
BEGIN
  UPDATE desktop_mail_jobs SET kept=1, hide_at=NULL, hidden=0, version=version+1
   WHERE goal_id=NEW.goal_id AND kept=0;
END;
CREATE TRIGGER desktop_mail_keep_answer AFTER UPDATE OF status ON user_questions
WHEN NEW.scope_kind='GOAL' AND NEW.status='ANSWERED' AND OLD.status<>'ANSWERED'
 AND COALESCE(NEW.payload_json->>'$.answer.source','')<>'TIMEOUT_DEFAULT'
BEGIN
  UPDATE desktop_mail_jobs SET kept=1, hide_at=NULL, hidden=0, version=version+1
   WHERE goal_id=NEW.scope_id AND kept=0;
END;

CREATE VIEW desktop_mail_status AS
SELECT m.*,
  CASE WHEN m.viewed_at IS NOT NULL THEN 'read'
       WHEN m.kind<>'request' OR j.reply_id IS NOT NULL THEN 'done'
       WHEN j.goal_id IS NOT NULL THEN 'running'
       ELSE 'pending' END AS phase,
  COALESCE(j.error,m.reason) AS problem
FROM desktop_mail_letters m LEFT JOIN desktop_mail_jobs j ON j.id=m.job_id;

-- Unread colors alone cannot signal a second arrival or a new delivery attempt to an open reader.
CREATE TABLE desktop_mail_revision (revision INTEGER NOT NULL);
INSERT INTO desktop_mail_revision VALUES(0);
CREATE TRIGGER desktop_mail_arrival AFTER INSERT ON desktop_mail_letters
BEGIN
  UPDATE desktop_mail_revision SET revision=revision+1;
END;
CREATE TRIGGER desktop_mail_change AFTER UPDATE ON desktop_mail_letters
BEGIN
  UPDATE desktop_mail_revision SET revision=revision+1;
END;
CREATE TRIGGER desktop_mail_job_change AFTER UPDATE ON desktop_mail_jobs
BEGIN
  UPDATE desktop_mail_revision SET revision=revision+1;
END;
