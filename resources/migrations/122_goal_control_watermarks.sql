ALTER TABLE joi_goal_liveness ADD COLUMN pending_inspection_signature TEXT;
ALTER TABLE joi_goal_liveness ADD COLUMN inspected_business_signature TEXT;
ALTER TABLE joi_goal_liveness ADD COLUMN work_revision INTEGER NOT NULL DEFAULT 0 CHECK(work_revision>=0);

CREATE TRIGGER joi_goal_control_work_inserted AFTER INSERT ON work_items
BEGIN
  UPDATE joi_goal_liveness SET work_revision=work_revision+1 WHERE goal_input_id=NEW.input_id;
END;

CREATE TRIGGER joi_goal_control_work_transitioned AFTER UPDATE OF status ON work_items
WHEN NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_goal_liveness SET work_revision=work_revision+1 WHERE goal_input_id=NEW.input_id;
END;

UPDATE joi_goal_liveness SET pending_inspection_signature=business_signature
  WHERE business_signature IS NOT NULL AND EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=goal_input_id AND w.status='FAILED')
    AND EXISTS(SELECT 1 FROM work_items w WHERE w.input_id=goal_input_id AND w.status IN ('PLANNED','READY','RUNNING','WAITING'));

CREATE TRIGGER joi_goal_control_reopened AFTER UPDATE OF reopened_at ON joi_inbox_messages
WHEN NEW.goal_input_id IS NULL AND NEW.reopened_at IS NOT OLD.reopened_at
BEGIN
  UPDATE joi_goal_liveness SET pending_inspection_signature=NULL,inspected_business_signature=NULL WHERE goal_input_id=NEW.input_id;
END;

CREATE TRIGGER joi_goal_control_turn_settled AFTER UPDATE OF status ON joi_turns
WHEN NEW.status IN ('COMPLETED','FAILED','ABORTED') AND NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_goal_liveness SET next_check_at=CASE
    WHEN pending_inspection_signature IS NOT NULL THEN NEW.updated_at
    WHEN next_check_at IS NULL OR next_check_at>strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds')
      THEN strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds') ELSE next_check_at END,
    fact_revision=fact_revision+1
    WHERE goal_input_id=(SELECT COALESCE(goal_input_id,input_id) FROM joi_inbox_messages WHERE input_id=NEW.input_id);
END;
