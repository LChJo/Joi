-- The transcript survives consumption without making a handled instruction available to the model.
CREATE TABLE desktop_reply_transcripts (
  goal_input_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (goal_input_id, source_revision),
  FOREIGN KEY (goal_input_id, source_revision) REFERENCES joi_goal_requirement_sources(goal_input_id, source_revision) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER desktop_keep_consumed_reply AFTER UPDATE OF body ON joi_goal_requirement_sources
WHEN NEW.handled_once=1 AND NEW.body='' AND OLD.body<>'' AND OLD.kind='USER' AND (
  EXISTS (SELECT 1 FROM desktop_continuations WHERE goal_id=OLD.goal_input_id AND source_revision=OLD.source_revision)
  OR EXISTS (SELECT 1 FROM joi_goal_interjections WHERE goal_input_id=OLD.goal_input_id AND source_revision=OLD.source_revision)
)
BEGIN
  INSERT INTO desktop_reply_transcripts(goal_input_id,source_revision,body)
    VALUES(OLD.goal_input_id,OLD.source_revision,OLD.body);
END;

-- Only chat history and request identity checks read this view.
CREATE VIEW desktop_reply_sources AS
SELECT s.goal_input_id,s.source_revision,COALESCE(t.body,s.body) AS body
  FROM joi_goal_requirement_sources s
  LEFT JOIN desktop_reply_transcripts t USING(goal_input_id,source_revision);

CREATE INDEX idx_goal_requirement_changes_source ON joi_goal_requirement_changes(goal_input_id,source_revision,sequence);
