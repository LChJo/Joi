ALTER TABLE joi_inbox_messages ADD COLUMN automation_goal_title TEXT;

-- The creating run shares the root input's idempotency key; continuation runs do not.
UPDATE joi_inbox_messages AS goal
SET automation_goal_title = (
  SELECT routine.name || '：' || COALESCE((
    SELECT source.body FROM joi_goal_requirement_sources AS source
    WHERE source.goal_input_id = goal.input_id AND source.source_key = run.run_id AND source.kind = 'ROUTINE'
  ), routine.prompt) FROM joi_automation_runs AS run
  JOIN joi_automations AS routine ON routine.routine_id = run.routine_id
  WHERE run.input_id = goal.input_id AND run.idempotency_key = goal.idempotency_key
)
WHERE goal.goal_input_id IS NULL AND goal.idempotency_key LIKE 'automation:%'
  AND EXISTS (
    SELECT 1 FROM joi_automation_runs AS run
    WHERE run.input_id = goal.input_id AND run.idempotency_key = goal.idempotency_key
  );
