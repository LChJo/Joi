-- Navigation is independent of runtime lifecycle. Archived work keeps its execution identity.
CREATE TABLE desktop_groups (
  workbench_id TEXT PRIMARY KEY REFERENCES workbenches(workbench_id),
  archived INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  directory_hint TEXT,
  partner_ids TEXT
);

CREATE TABLE desktop_tasks (
  goal_id TEXT PRIMARY KEY REFERENCES joi_inbox_messages(input_id),
  title TEXT,
  selected_partner_id TEXT,
  archived INTEGER NOT NULL DEFAULT 0
);

-- A request and its visible receipt share one identity across restarts.
CREATE TABLE desktop_chat_messages (
  request_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  message_json TEXT NOT NULL,
  pending_json TEXT,
  origin TEXT NOT NULL,
  question_id TEXT UNIQUE REFERENCES desktop_chat_messages(request_id),
  workbench_id TEXT REFERENCES workbenches(workbench_id),
  goal_id TEXT REFERENCES joi_inbox_messages(input_id),
  created_at TEXT NOT NULL
);

CREATE INDEX desktop_chat_by_goal ON desktop_chat_messages(goal_id);
CREATE INDEX desktop_chat_by_scope ON desktop_chat_messages(workbench_id, created_at);

CREATE TABLE desktop_interjection_targets (
  interjection_id TEXT PRIMARY KEY REFERENCES joi_goal_interjections(interjection_id),
  partner_id TEXT NOT NULL,
  work_id TEXT,
  run_id TEXT,
  delivery TEXT NOT NULL DEFAULT 'RECORDED',
  received_at TEXT
);

CREATE INDEX desktop_pending_targets ON desktop_interjection_targets(run_id,delivery);

CREATE TABLE desktop_continuations (
  goal_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id),
  source_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  request_id TEXT,
  partner_id TEXT,
  PRIMARY KEY(goal_id,source_revision),
  UNIQUE(goal_id,request_id)
);
