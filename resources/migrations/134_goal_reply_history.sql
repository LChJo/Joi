CREATE TABLE joi_goal_requirement_changes (
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id),
  sequence INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  requirement_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ADDITION','REVISION','LESSON')),
  summary TEXT NOT NULL,
  PRIMARY KEY (goal_input_id, sequence),
  UNIQUE (goal_input_id, revision, requirement_id)
) STRICT;

ALTER TABLE joi_goal_requirement_sources ADD COLUMN retain_source INTEGER NOT NULL DEFAULT 0;
ALTER TABLE joi_goal_requirement_sources ADD COLUMN handling_input_id TEXT;
CREATE INDEX idx_goal_reply_handling ON joi_goal_requirement_sources(goal_input_id,source_revision) WHERE handling_input_id IS NOT NULL;

-- Recover model-authored changes only where the snapshot cites a distinct user reply.
WITH changes AS (
  SELECT s.goal_input_id, s.revision, item.key AS position, item.value ->> '$.id' AS id,
    source.source_revision, item.value ->> '$.text' AS summary,
    CASE WHEN prior.value IS NULL THEN 'ADDITION' ELSE 'REVISION' END AS kind
  FROM joi_goal_requirement_snapshots s
  JOIN json_each(s.requirements_json) item
  JOIN joi_goal_requirement_sources source ON source.goal_input_id=s.goal_input_id
    AND source.source_revision=(item.value ->> '$.source.sourceRevision') AND source.source_revision>1 AND source.kind='USER'
  LEFT JOIN joi_goal_requirement_snapshots previous ON previous.goal_input_id=s.goal_input_id AND previous.revision=s.revision-1
  LEFT JOIN json_each(previous.requirements_json) prior ON (prior.value ->> '$.id')=(item.value ->> '$.id')
  WHERE (item.value ->> '$.lifetime') IS NOT 'EXECUTION' AND prior.value IS NOT item.value
)
INSERT INTO joi_goal_requirement_changes(goal_input_id,sequence,revision,requirement_id,source_revision,kind,summary)
SELECT goal_input_id, row_number() OVER (PARTITION BY goal_input_id ORDER BY revision,source_revision,position),
  revision,id,source_revision,kind,summary FROM changes;

-- A partially processed input may already have been cited.
UPDATE joi_goal_requirement_sources AS source SET retain_source=1
WHERE EXISTS (SELECT 1 FROM joi_goal_requirements g JOIN joi_goal_requirement_snapshots s
  ON s.goal_input_id=g.goal_input_id AND s.revision=g.revision JOIN json_each(s.requirements_json) item
  WHERE g.goal_input_id=source.goal_input_id AND source.source_revision>g.processed_source_revision
    AND source.source_revision=(item.value ->> '$.source.sourceRevision'));

-- Restore an original only when independently saved sources account for the entire aggregate.
UPDATE joi_inbox_messages AS i SET body=s.body FROM joi_goal_requirement_sources s
WHERE s.goal_input_id=i.input_id AND s.source_revision=1 AND s.kind IN ('USER','LEGACY')
  AND length(s.body)<length(i.body) AND substr(i.body,1,length(s.body))=s.body
  AND i.body=s.body||(
    SELECT group_concat(char(10)||char(10)||CASE
      WHEN reply.body GLOB '[[]问答补充，不构成独立授权或本人签署]*' THEN reply.body
      ELSE '[用户补充] '||reply.body END,'' ORDER BY reply.source_revision)
    FROM joi_goal_requirement_sources reply
    WHERE reply.goal_input_id=i.input_id AND reply.source_revision>1 AND reply.kind='USER'
  );

-- A one-off Work answer stays readable through execution and recoverable failures.
ALTER TABLE joi_goal_requirement_sources ADD COLUMN handled_once INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER joi_discard_goal_reply AFTER UPDATE OF handled_once ON joi_goal_requirement_sources
WHEN NEW.handled_once=1 AND NEW.retain_source=0 AND NOT EXISTS (
  SELECT 1 FROM user_questions q JOIN work_items w ON w.work_id=(q.payload_json ->> '$.workId') AND w.input_id=NEW.goal_input_id
  WHERE NEW.source_key GLOB 'question:*' AND q.question_id=substr(NEW.source_key,10) AND q.scope_kind='GOAL' AND q.scope_id=NEW.goal_input_id
    AND w.status NOT IN ('COMPLETED','CANCELED'))
BEGIN
  UPDATE joi_goal_requirement_sources SET body='',body_chars=0,read_offset=0
    WHERE goal_input_id=NEW.goal_input_id AND source_revision=NEW.source_revision;
END;

CREATE TRIGGER joi_discard_finished_work_reply AFTER UPDATE OF status ON work_items
WHEN NEW.status IN ('COMPLETED','CANCELED') AND NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_goal_requirement_sources SET body='',body_chars=0,read_offset=0
  WHERE goal_input_id=NEW.input_id AND handled_once=1 AND retain_source=0 AND body_chars>0 AND source_key IN (
    SELECT 'question:'||q.question_id FROM user_questions q WHERE q.scope_kind='GOAL' AND q.scope_id=NEW.input_id
      AND q.payload_json ->> '$.workId'=NEW.work_id);
END;

CREATE TRIGGER joi_discard_answer_text AFTER UPDATE OF body ON joi_goal_requirement_sources
WHEN NEW.handled_once=1 AND NEW.body='' AND NEW.source_key GLOB 'question:*'
BEGIN
  UPDATE user_questions SET payload_json=json_set(payload_json,'$.answer.text','','$.answer.selectedOptionIds',json('[]'))
    WHERE question_id=substr(NEW.source_key,10) AND scope_kind='GOAL' AND scope_id=NEW.goal_input_id AND status='ANSWERED';
END;
