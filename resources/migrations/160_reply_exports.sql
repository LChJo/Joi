-- A chat request and a goal can have the same identifier.
ALTER TABLE result_exports RENAME COLUMN goal_id TO source_id;
ALTER TABLE result_exports ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'goal';
