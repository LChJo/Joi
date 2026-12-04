CREATE TABLE joi_goal_interjections (
  interjection_id TEXT PRIMARY KEY,
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id) ON DELETE CASCADE,
  accepted_epoch INTEGER NOT NULL,
  source_revision INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  reviewed_at TEXT,
  review_turn_id TEXT,
  UNIQUE (goal_input_id, idempotency_key),
  UNIQUE (goal_input_id, source_revision),
  FOREIGN KEY (goal_input_id, source_revision) REFERENCES joi_goal_requirement_sources(goal_input_id, source_revision) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_goal_interjection_pending ON joi_goal_interjections(goal_input_id, source_revision) WHERE reviewed_at IS NULL;

CREATE TABLE joi_goal_interjection_reviews (
  turn_id TEXT PRIMARY KEY REFERENCES joi_turns(turn_id) ON DELETE CASCADE,
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  cutoff_source_revision INTEGER NOT NULL,
  inspected INTEGER NOT NULL DEFAULT 0 CHECK (inspected IN (0, 1)),
  reviewed_at TEXT,
  requirements_revision INTEGER,
  disposition TEXT,
  rationale TEXT,
  canceled_work_id TEXT
) STRICT;

CREATE INDEX idx_goal_interjection_review_goal ON joi_goal_interjection_reviews(goal_input_id, epoch, cutoff_source_revision);

DROP VIEW joi_current_goal_outcomes;
CREATE VIEW joi_current_goal_outcomes AS
SELECT o.* FROM joi_goal_outcomes o
WHERE NOT EXISTS (SELECT 1 FROM joi_goal_interjections j WHERE j.goal_input_id=o.input_id AND j.reviewed_at IS NULL)
AND NOT EXISTS (
  SELECT 1 FROM joi_goal_requirements g WHERE g.goal_input_id=o.input_id
  AND (COALESCE(o.requirements_revision,0)<>g.revision OR g.processed_source_revision<
    (SELECT COALESCE(MAX(s.source_revision),0) FROM joi_goal_requirement_sources s WHERE s.goal_input_id=g.goal_input_id AND s.kind<>'LEGACY'))
);
