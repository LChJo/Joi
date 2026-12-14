-- Preserve the publication view and its other triggers by keeping the canonical table name.
-- The migration transaction restores the original rows before installing publication callbacks.
CREATE TEMP TABLE staged_turn_completions_141 AS
  SELECT input_id,turn_id,outcome_kind,completion_summary,completed_at,updated_at FROM joi_turn_completions;
DROP TABLE joi_turn_completions;
CREATE TABLE joi_turn_completions (
  input_id TEXT PRIMARY KEY REFERENCES joi_inbox_messages(input_id) ON DELETE RESTRICT,
  turn_id TEXT NOT NULL UNIQUE REFERENCES joi_turns(turn_id) ON DELETE RESTRICT,
  outcome_kind TEXT NOT NULL CHECK (outcome_kind IN ('DIRECT_ANSWER', 'TEAM_READY')),
  completion_summary TEXT NOT NULL CHECK (length(trim(completion_summary)) > 0),
  completed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO joi_turn_completions(input_id,turn_id,outcome_kind,completion_summary,completed_at,updated_at)
  SELECT input_id,turn_id,outcome_kind,completion_summary,completed_at,updated_at FROM staged_turn_completions_141;
DROP TABLE staged_turn_completions_141;

CREATE TRIGGER journal_turn_completion_insert AFTER INSERT ON joi_turn_completions BEGIN
  INSERT INTO joi_goal_result_history (result_id,goal_input_id,source_key,completed_at,status,body)
  SELECT lower(hex(randomblob(16))),goal_input_id,source_key,completed_at,status,body
  FROM joi_final_result_candidates WHERE goal_input_id=NEW.input_id ON CONFLICT(goal_input_id,source_key) DO NOTHING;
END;
CREATE TRIGGER journal_turn_completion_update AFTER UPDATE ON joi_turn_completions BEGIN
  INSERT INTO joi_goal_result_history (result_id,goal_input_id,source_key,completed_at,status,body)
  SELECT lower(hex(randomblob(16))),goal_input_id,source_key,completed_at,status,body
  FROM joi_final_result_candidates WHERE goal_input_id=NEW.input_id ON CONFLICT(goal_input_id,source_key) DO NOTHING;
END;

CREATE TRIGGER projection_statistics_joi_turn_completions_insert AFTER INSERT ON joi_turn_completions BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;
CREATE TRIGGER projection_statistics_joi_turn_completions_update AFTER UPDATE OF input_id,outcome_kind,completed_at ON joi_turn_completions BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;
CREATE TRIGGER projection_statistics_joi_turn_completions_delete AFTER DELETE ON joi_turn_completions BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;
