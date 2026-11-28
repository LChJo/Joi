CREATE TABLE partner_run_supervision (
  dispatch_attempt_id TEXT PRIMARY KEY REFERENCES dispatch_attempts(dispatch_attempt_id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('RUNNING','STOPPING','STOP_UNCONFIRMED')),
  last_progress_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL,
  output_bytes INTEGER NOT NULL CHECK (output_bytes >= 0),
  tool_name TEXT,
  tool_started_at TEXT,
  stop_requested_at TEXT,
  reason_code TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE partner_run_quarantines (
  dispatch_attempt_id TEXT PRIMARY KEY REFERENCES dispatch_attempts(dispatch_attempt_id) ON DELETE CASCADE,
  work_id TEXT NOT NULL REFERENCES work_items(work_id) ON DELETE CASCADE,
  root_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TRIGGER partner_run_supervision_settled AFTER UPDATE OF status ON partner_runs
WHEN NEW.status <> 'RUNNING' AND NOT EXISTS (
  SELECT 1 FROM partner_run_quarantines WHERE dispatch_attempt_id=NEW.dispatch_attempt_id
)
BEGIN
  DELETE FROM partner_run_supervision WHERE dispatch_attempt_id = NEW.dispatch_attempt_id;
END;
