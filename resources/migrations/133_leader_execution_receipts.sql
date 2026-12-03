ALTER TABLE joi_turns ADD COLUMN leader_request_requirements_revision INTEGER;
ALTER TABLE joi_work_directions ADD COLUMN requirements_revision INTEGER;
ALTER TABLE joi_work_directions ADD COLUMN turn_id TEXT REFERENCES joi_turns(turn_id) ON DELETE SET NULL;
CREATE INDEX idx_joi_directions_turn ON joi_work_directions(turn_id);

-- Existing branch reviews acquire their current business watermark when claimed.
INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
SELECT i.input_id,i.input_id,i.goal_input_id,l.epoch,'INSPECT',COALESCE(l.business_signature,''),
  CASE WHEN i.status='ROUTED' THEN 'RUNNING' ELSE 'PENDING' END,i.created_at
FROM joi_inbox_messages i JOIN joi_goal_liveness l ON l.goal_input_id=i.goal_input_id
WHERE i.input_id GLOB 'joi_stability:branch:*' AND i.status IN ('PENDING','ROUTED')
ON CONFLICT(input_id) DO NOTHING;

CREATE TRIGGER joi_settle_retired_branch_inspection AFTER UPDATE OF status ON joi_inbox_messages
WHEN OLD.status='PENDING' AND NEW.status='CONSUMED' AND NEW.input_id GLOB 'joi_stability:branch:*'
BEGIN
  UPDATE joi_goal_intents SET status='COMPLETED',receipt_kind='SUPERSEDED',receipt_reference=NEW.goal_input_id,
    completed_at=NEW.updated_at WHERE input_id=NEW.input_id AND kind='INSPECT' AND status='PENDING';
END;
