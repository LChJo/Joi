ALTER TABLE joi_harness_maps ADD COLUMN completion_checked_at TEXT;
CREATE INDEX idx_harness_completion_scan ON joi_harness_maps(status,completion_checked_at,updated_at,goal_input_id);

CREATE TABLE joi_goal_delivery_receipts (
  turn_id TEXT PRIMARY KEY REFERENCES joi_turns(turn_id),
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id),
  result_revision INTEGER NOT NULL,
  requirements_revision INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  execution_key TEXT NOT NULL,
  message_id TEXT NOT NULL,
  summary_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_goal_delivery_receipts_goal ON joi_goal_delivery_receipts(goal_input_id,result_revision,requirements_revision);

CREATE TABLE joi_goal_completion_decisions (
  decision_id TEXT PRIMARY KEY,
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id),
  result_revision INTEGER NOT NULL,
  requirements_revision INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  map_revision INTEGER NOT NULL,
  policy_version INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('enforce','shadow','review')),
  candidate TEXT NOT NULL CHECK(candidate IN ('FINALIZE','REVIEW','WAIT')),
  action TEXT NOT NULL CHECK(action IN ('FINALIZED','REVIEW','WAIT')),
  reason_code TEXT NOT NULL,
  obligations_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_goal_completion_decisions_goal ON joi_goal_completion_decisions(goal_input_id,result_revision,requirements_revision);
