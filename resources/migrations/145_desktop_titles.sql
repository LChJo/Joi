-- A display alias is valid only for the original name and its creation receipt.
ALTER TABLE desktop_groups ADD COLUMN title_for TEXT;
ALTER TABLE desktop_groups ADD COLUMN display_title TEXT;
ALTER TABLE desktop_groups ADD COLUMN title_request TEXT REFERENCES desktop_chat_messages(request_id);

CREATE INDEX desktop_tasks_waiting_for_title ON desktop_tasks(goal_id) WHERE title IS NULL;
CREATE INDEX desktop_groups_waiting_for_title ON desktop_groups(title_request) WHERE title_request IS NOT NULL AND display_title IS NULL;
