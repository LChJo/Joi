-- Repeated equivalent brief updates are idempotent actions but not business progress.
ALTER TABLE joi_work_brief_updates ADD COLUMN effective INTEGER NOT NULL DEFAULT 1 CHECK(effective IN (0,1));
