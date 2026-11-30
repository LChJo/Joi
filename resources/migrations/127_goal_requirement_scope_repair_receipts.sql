CREATE TABLE joi_goal_requirement_source_reads (
  turn_id TEXT NOT NULL REFERENCES joi_turns(turn_id) ON DELETE CASCADE,
  goal_input_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
  end_offset INTEGER NOT NULL CHECK (end_offset > start_offset),
  PRIMARY KEY (turn_id, goal_input_id, source_revision, start_offset),
  FOREIGN KEY (goal_input_id, source_revision) REFERENCES joi_goal_requirement_sources(goal_input_id, source_revision) ON DELETE CASCADE
) STRICT;

CREATE TABLE joi_goal_requirement_scope_repairs (
  goal_input_id TEXT NOT NULL,
  requirements_revision INTEGER NOT NULL,
  requirement_id TEXT NOT NULL,
  turn_id TEXT NOT NULL REFERENCES joi_turns(turn_id) ON DELETE CASCADE,
  source_revision INTEGER NOT NULL,
  start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
  end_offset INTEGER NOT NULL CHECK (end_offset > start_offset),
  PRIMARY KEY (goal_input_id, requirements_revision, requirement_id),
  FOREIGN KEY (goal_input_id, requirements_revision) REFERENCES joi_goal_requirement_snapshots(goal_input_id, revision) ON DELETE CASCADE,
  FOREIGN KEY (goal_input_id, source_revision) REFERENCES joi_goal_requirement_sources(goal_input_id, source_revision) ON DELETE CASCADE
) STRICT;
