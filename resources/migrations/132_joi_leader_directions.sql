CREATE TABLE joi_work_directions (
  sequence INTEGER PRIMARY KEY,
  action_id TEXT NOT NULL UNIQUE,
  run_id TEXT NOT NULL REFERENCES partner_runs(run_id) ON DELETE CASCADE,
  instructions TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  observed_at TEXT
) STRICT;
CREATE INDEX idx_joi_directions_run ON joi_work_directions(run_id, sequence DESC);

CREATE TABLE joi_leader_leases (
  work_id TEXT PRIMARY KEY REFERENCES outbox(outbox_id) ON DELETE CASCADE,
  workspace_ref TEXT NOT NULL,
  access_mode TEXT NOT NULL CHECK (access_mode IN ('READ','WRITE')),
  lease_owner TEXT NOT NULL,
  generation INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  root_key TEXT,
  UNIQUE(workspace_ref,work_id)
) STRICT;

ALTER TABLE joi_turns ADD COLUMN source_change_reason TEXT;

CREATE INDEX idx_joi_leader_tool_goal ON outbox(json_extract(payload_json,'$.goalId'),created_at DESC) WHERE kind='joi.leader.tool';

CREATE TRIGGER joi_retire_branch_review AFTER UPDATE OF status ON work_items
WHEN OLD.status<>NEW.status AND NEW.status IN ('COMPLETED','FAILED','CANCELED') AND NEW.input_id IS NOT NULL
BEGIN
  UPDATE joi_inbox_messages SET status='CONSUMED', updated_at=NEW.updated_at
    WHERE goal_input_id=NEW.input_id AND input_id GLOB 'joi_stability:branch:*' AND status='PENDING'
      AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.input_id=NEW.input_id AND w.status NOT IN ('COMPLETED','FAILED','CANCELED'));
END;
