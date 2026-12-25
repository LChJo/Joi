ALTER TABLE joi_automations ADD COLUMN bind_on_first_run INTEGER NOT NULL DEFAULT 0
  CHECK (bind_on_first_run = 0 OR (bind_on_first_run = 1 AND target_kind = 'NEW_GOAL'));
