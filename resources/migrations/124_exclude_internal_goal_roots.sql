-- Standalone internal inputs retain their one-shot execution history and owner records.
-- Recurring recovery/review descendants of those inputs have no user goal to own.
UPDATE joi_inbox_messages AS child
SET canceled_at=COALESCE(canceled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    status=CASE WHEN NOT EXISTS(SELECT 1 FROM joi_turns t LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id
      WHERE t.input_id=child.input_id AND (t.status='RUNNING' OR s.state IN ('RUNNING','STOPPING','STOP_UNCONFIRMED')))
      THEN 'CONSUMED' ELSE status END
WHERE child.status IN ('PENDING','ROUTED') AND child.goal_input_id IN (
  SELECT input_id FROM joi_inbox_messages WHERE goal_input_id IS NULL AND (
    input_id GLOB 'joi_result_input:*' OR input_id GLOB 'joi_harness_review:*' OR input_id GLOB 'joi_signal_input:*'
    OR input_id GLOB 'joi_goal_resume:*' OR input_id GLOB 'joi_recovery:*' OR input_id GLOB 'joi_stability:*' OR input_id GLOB 'evolution:*'))
  AND (child.input_id GLOB 'joi_stability:*' OR child.input_id GLOB 'joi_harness_review:*' OR child.input_id GLOB 'joi_recovery:*');

UPDATE joi_goal_intents SET status='FAILED',receipt_kind='INELIGIBLE_GOAL',receipt_reference=goal_input_id,
  completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE status='PENDING' AND input_id IN (SELECT i.input_id FROM joi_inbox_messages i WHERE i.canceled_at IS NOT NULL AND i.status='CONSUMED')
  AND goal_input_id IN (SELECT input_id FROM joi_inbox_messages WHERE goal_input_id IS NULL AND (
    input_id GLOB 'joi_result_input:*' OR input_id GLOB 'joi_harness_review:*' OR input_id GLOB 'joi_signal_input:*'
    OR input_id GLOB 'joi_goal_resume:*' OR input_id GLOB 'joi_recovery:*' OR input_id GLOB 'joi_stability:*' OR input_id GLOB 'evolution:*'));

UPDATE joi_goal_liveness SET next_check_at=NULL,check_version=check_version+1
WHERE goal_input_id IN (SELECT input_id FROM joi_inbox_messages WHERE goal_input_id IS NULL AND (
  input_id GLOB 'joi_result_input:*' OR input_id GLOB 'joi_harness_review:*' OR input_id GLOB 'joi_signal_input:*'
  OR input_id GLOB 'joi_goal_resume:*' OR input_id GLOB 'joi_recovery:*' OR input_id GLOB 'joi_stability:*' OR input_id GLOB 'evolution:*'));
