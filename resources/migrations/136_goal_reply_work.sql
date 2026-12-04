CREATE TABLE joi_goal_reply_work (
  goal_input_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL CHECK (source_revision > 1),
  start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
  end_offset INTEGER NOT NULL CHECK (end_offset > start_offset),
  work_id TEXT REFERENCES work_items(work_id),
  withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0,1)),
  PRIMARY KEY (goal_input_id,source_revision,start_offset),
  FOREIGN KEY (goal_input_id,source_revision) REFERENCES joi_goal_requirement_sources(goal_input_id,source_revision)
) STRICT;

CREATE INDEX idx_goal_reply_work_owner ON joi_goal_reply_work(work_id);

-- A confirmed change of scope applies to one recorded version of one requirement.
CREATE TABLE joi_goal_execution_history (
  goal_input_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  PRIMARY KEY (goal_input_id,sequence),
  FOREIGN KEY (goal_input_id,sequence) REFERENCES joi_goal_requirement_changes(goal_input_id,sequence)
) STRICT;
