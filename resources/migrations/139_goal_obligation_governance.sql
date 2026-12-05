-- A disposition belongs to the synthesis which verified it. Superseding that
-- outcome makes the original fog active again until the next assessment.
CREATE TABLE joi_fog_dispositions (
  fog_id TEXT NOT NULL REFERENCES joi_harness_fog(fog_id),
  turn_id TEXT NOT NULL REFERENCES joi_turns(turn_id),
  disposition TEXT NOT NULL CHECK(disposition IN ('RESOLVED','ADVISORY')),
  PRIMARY KEY(fog_id,turn_id)
) STRICT;

CREATE TABLE joi_superseded_review_receipts (
  input_id TEXT PRIMARY KEY REFERENCES joi_inbox_messages(input_id),
  result_revision INTEGER NOT NULL,
  requirements_revision INTEGER NOT NULL,
  review_epoch TEXT,
  retired_at TEXT NOT NULL
) STRICT;

ALTER TABLE joi_harness_fog ADD COLUMN scope_revision INTEGER;
ALTER TABLE joi_harness_fog ADD COLUMN requirement_ids_json TEXT NOT NULL DEFAULT '[]';

CREATE VIEW joi_current_fog AS
SELECT f.fog_id,f.goal_input_id,f.note,f.graduated_path_id,f.created_at,f.updated_at,
  f.requirement_ids_json, f.scope_revision,
  CASE WHEN f.status='ACTIVE' AND f.scope_revision IS NOT NULL AND json_array_length(f.requirement_ids_json)>0 AND EXISTS (
    SELECT 1 FROM joi_goal_requirements q JOIN joi_goal_requirement_snapshots s
      ON s.goal_input_id=q.goal_input_id AND s.revision=q.revision
    WHERE q.goal_input_id=f.goal_input_id AND q.revision>f.scope_revision
      AND q.processed_source_revision=(SELECT COALESCE(MAX(source_revision),0) FROM joi_goal_requirement_sources WHERE goal_input_id=q.goal_input_id)
      AND NOT EXISTS (SELECT 1 FROM joi_goal_interjections j WHERE j.goal_input_id=q.goal_input_id AND j.reviewed_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM json_each(s.requirements_json) item JOIN json_each(f.requirement_ids_json) assigned
        ON assigned.value=item.value->>'$.id')
  ) THEN 'OUT_OF_SCOPE' WHEN f.status='ACTIVE' THEN COALESCE((
    SELECT d.disposition FROM joi_current_goal_outcomes o
    JOIN joi_goal_result_sets rs ON rs.original_input_id=o.input_id AND rs.revision=o.result_revision
    JOIN joi_inbox_messages g ON g.input_id=o.input_id
    JOIN joi_fog_dispositions d ON d.fog_id=f.fog_id AND o.completion_key='turn:'||d.turn_id
    WHERE o.input_id=f.goal_input_id AND o.completed_at>=COALESCE(g.reopened_at,g.created_at)
  ),'ACTIVE') ELSE f.status END AS status
FROM joi_harness_fog f;

-- Uncertainty survives isolation. A closed previous occurrence whose entire
-- assigned scope expired cannot own settlement of an independent occurrence.
CREATE VIEW joi_isolated_occurrence_runs AS
SELECT run.run_id
FROM partner_runs run
JOIN work_items w ON w.work_id=run.work_id AND w.workbench_id=run.workbench_id
JOIN joi_inbox_messages g ON g.input_id=w.input_id
JOIN joi_goal_requirements q ON q.goal_input_id=g.input_id AND q.workbench_id=w.workbench_id
JOIN joi_goal_requirement_snapshots old ON old.goal_input_id=g.input_id AND old.revision=run.requirements_revision
JOIN joi_goal_requirement_snapshots current ON current.goal_input_id=g.input_id AND current.revision=q.revision
WHERE run.status='UNKNOWN' AND w.status IN ('COMPLETED','FAILED','CANCELED')
  AND g.reopened_at>run.updated_at AND g.reopened_at>w.updated_at AND q.revision>old.revision
  AND NOT EXISTS (SELECT 1 FROM joi_goal_interjections j WHERE j.goal_input_id=g.input_id AND j.reviewed_at IS NULL)
  AND q.processed_source_revision=(SELECT COALESCE(MAX(source_revision),0) FROM joi_goal_requirement_sources WHERE goal_input_id=g.input_id)
  AND CASE WHEN json_valid(run.requirement_ids_json) THEN json_type(run.requirement_ids_json)='array' AND json_array_length(run.requirement_ids_json)>0 ELSE 0 END
  AND NOT EXISTS (SELECT 1 FROM json_each(run.requirement_ids_json) assigned WHERE assigned.type<>'text'
    OR NOT EXISTS (SELECT 1 FROM json_each(old.requirements_json) item WHERE item.value->>'$.id'=assigned.value
      AND item.value->>'$.lifetime'='EXECUTION' AND item.value->>'$.scope'='SCOPED')
    OR EXISTS (SELECT 1 FROM json_each(current.requirements_json) item WHERE item.value->>'$.id'=assigned.value))
  AND NOT EXISTS (SELECT 1 FROM work_dependencies d WHERE d.depends_on_work_id=w.work_id);
ALTER TABLE workbench_agent_tool_traces ADD COLUMN environment_observation TEXT
  CHECK(environment_observation IN ('GIT_SPAWN_DENIED','GIT_REMOTE_UNAVAILABLE'));
CREATE INDEX idx_run_environment_observation ON workbench_agent_tool_traces(run_id,environment_observation)
  WHERE environment_observation IS NOT NULL;

CREATE TABLE joi_project_rule_questions (
  question_id TEXT PRIMARY KEY REFERENCES user_questions(question_id),
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id),
  scope_digest TEXT NOT NULL
) STRICT;
CREATE INDEX idx_project_rule_scope ON joi_project_rule_questions(goal_input_id,scope_digest);
