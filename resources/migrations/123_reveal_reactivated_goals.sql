-- A newly admitted controller must remain visible on the original goal card.
-- Preserve archives that were created after the queued input, and revoked goals.
UPDATE joi_inbox_messages AS goal SET archived_at=NULL
WHERE goal.goal_input_id IS NULL AND goal.archived_at IS NOT NULL
  AND goal.canceled_at IS NULL AND goal.dismissed_at IS NULL AND goal.failed_at IS NULL
  AND EXISTS (
    SELECT 1 FROM joi_goal_liveness l JOIN joi_inbox_messages child ON child.goal_input_id=l.goal_input_id
      LEFT JOIN joi_goal_intents intent ON intent.input_id=child.input_id
    WHERE l.goal_input_id=goal.input_id AND l.authority='LIVENESS'
      AND l.user_paused=0 AND l.paused_reason IS NULL
      AND child.created_at>goal.archived_at AND child.status IN ('PENDING','ROUTED')
      AND child.canceled_at IS NULL AND child.dismissed_at IS NULL AND child.failed_at IS NULL
      AND (intent.epoch=l.epoch OR intent.input_id IS NULL AND child.input_id GLOB 'joi_result_input:goal:*'
        AND EXISTS(SELECT 1 FROM joi_goal_result_sets rs WHERE rs.original_input_id=goal.input_id
          AND rs.synthetic_input_id=child.input_id AND rs.revision=child.result_revision))
  );
