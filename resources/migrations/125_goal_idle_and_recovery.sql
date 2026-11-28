-- The idle clock belongs to the main Turn, not partner events or polling observations.
ALTER TABLE joi_goal_liveness ADD COLUMN idle_since TEXT;
ALTER TABLE joi_goal_liveness ADD COLUMN recovery_signature TEXT;

-- The old count described inspections, not completed recovery attempts.
UPDATE joi_goal_liveness SET no_progress_count=0,recovery_signature=NULL;

-- Only automatic supervision pauses are re-evaluated. Existing user gates, Work,
-- physical leases, finalization owners and execution epochs are untouched.
UPDATE joi_goal_liveness SET paused_reason=NULL,check_failure_count=0,last_check_error=NULL,
  check_version=check_version+1,next_check_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE user_paused=0 AND paused_reason IN ('goal_queue_stalled','goal_no_progress','goal_inspection_failed','goal_source_unavailable','main_turn_stop_unconfirmed')
  AND goal_input_id IN (SELECT input_id FROM joi_inbox_messages WHERE goal_input_id IS NULL AND canceled_at IS NULL AND dismissed_at IS NULL AND failed_at IS NULL
    AND input_id NOT GLOB 'joi_result_input:*' AND input_id NOT GLOB 'joi_harness_review:*' AND input_id NOT GLOB 'joi_signal_input:*'
    AND input_id NOT GLOB 'joi_goal_resume:*' AND input_id NOT GLOB 'joi_recovery:*' AND input_id NOT GLOB 'joi_stability:*' AND input_id NOT GLOB 'evolution:*');

-- A synthesis retired before any Turn ran is still the same outstanding business action.
UPDATE joi_inbox_messages AS i SET status='PENDING',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE i.status='CONSUMED' AND i.input_id GLOB 'joi_result_input:goal:*' AND i.canceled_at IS NULL AND i.failed_at IS NULL
  AND EXISTS (SELECT 1 FROM joi_goal_result_sets rs JOIN joi_goal_liveness l ON l.goal_input_id=rs.original_input_id
    JOIN joi_inbox_messages g ON g.input_id=rs.original_input_id
    WHERE rs.synthetic_input_id=i.input_id AND rs.revision=i.result_revision AND rs.synthesized_revision<rs.revision
      AND l.authority='LIVENESS' AND l.paused_reason IS NULL AND l.user_paused=0 AND g.dismissed_at IS NULL AND g.canceled_at IS NULL AND g.failed_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM joi_turns t WHERE t.input_id=i.input_id);

DROP TRIGGER joi_liveness_goal_created;
CREATE TRIGGER joi_liveness_goal_created AFTER INSERT ON joi_inbox_messages WHEN NEW.goal_input_id IS NULL
BEGIN
  INSERT INTO joi_goal_liveness(goal_input_id,epoch_started_at,idle_since,next_check_at,updated_at)
    VALUES(NEW.input_id,COALESCE(NEW.reopened_at,NEW.created_at),NEW.updated_at,
      strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds'),NEW.updated_at);
END;

DROP TRIGGER joi_liveness_goal_reopened;
CREATE TRIGGER joi_liveness_goal_reopened AFTER UPDATE OF reopened_at ON joi_inbox_messages
WHEN NEW.goal_input_id IS NULL AND NEW.reopened_at IS NOT OLD.reopened_at
BEGIN
  UPDATE joi_goal_liveness SET epoch=epoch+1,epoch_started_at=COALESCE(NEW.reopened_at,NEW.created_at),
    check_version=check_version+1,idle_since=NEW.updated_at,next_check_at=strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds'),last_checked_at=NULL,
    business_signature=NULL,fact_signature=NULL,recovery_signature=NULL,no_progress_count=0,check_failure_count=0,last_check_error=NULL,paused_reason=NULL,user_paused=0,updated_at=NEW.updated_at
    WHERE goal_input_id=NEW.input_id;
END;

DROP TRIGGER joi_liveness_input_changed;
CREATE TRIGGER joi_liveness_input_changed AFTER UPDATE OF status ON joi_inbox_messages WHEN NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_goal_liveness SET fact_revision=fact_revision+1,
    next_check_at=COALESCE(next_check_at,strftime('%Y-%m-%dT%H:%M:%fZ',idle_since,'+180 seconds'))
    WHERE goal_input_id=COALESCE(NEW.goal_input_id,NEW.input_id);
END;

DROP TRIGGER joi_liveness_work_changed;
CREATE TRIGGER joi_liveness_work_changed AFTER UPDATE OF status ON work_items WHEN NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_goal_liveness SET fact_revision=fact_revision+1,
    next_check_at=COALESCE(next_check_at,strftime('%Y-%m-%dT%H:%M:%fZ',idle_since,'+180 seconds')) WHERE goal_input_id=NEW.input_id;
END;

CREATE TRIGGER joi_idle_turn_started AFTER INSERT ON joi_turns WHEN NEW.status='RUNNING'
BEGIN
  UPDATE joi_goal_liveness SET idle_since=NULL,next_check_at=NULL,check_version=check_version+1
    WHERE goal_input_id=(SELECT COALESCE(goal_input_id,input_id) FROM joi_inbox_messages WHERE input_id=NEW.input_id);
END;

DROP TRIGGER joi_goal_control_turn_settled;
CREATE TRIGGER joi_goal_control_turn_settled AFTER UPDATE OF status ON joi_turns
WHEN NEW.status IN ('COMPLETED','FAILED','ABORTED') AND NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_goal_liveness SET idle_since=NEW.updated_at,next_check_at=strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds'),
    fact_revision=fact_revision+1,check_version=check_version+1
    WHERE goal_input_id=(SELECT COALESCE(goal_input_id,input_id) FROM joi_inbox_messages WHERE input_id=NEW.input_id);
END;

CREATE TRIGGER joi_idle_supervision_settled AFTER UPDATE OF state ON joi_main_turn_supervision
WHEN NEW.state='SETTLED' AND OLD.state<>'SETTLED'
BEGIN
  UPDATE joi_goal_liveness SET idle_since=NEW.updated_at,next_check_at=strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds'),check_version=check_version+1
    WHERE goal_input_id=NEW.goal_input_id AND epoch=NEW.epoch;
END;

-- A recovery budget counts only settled, current-epoch recovery receipts.
CREATE TRIGGER joi_effective_recovery_settled AFTER UPDATE OF status ON joi_goal_intents
WHEN OLD.status='RUNNING' AND NEW.status IN ('COMPLETED','FAILED') AND NEW.kind IN ('RECOVER','INSPECT','RECONCILE')
BEGIN
  UPDATE joi_goal_liveness SET no_progress_count=CASE
    WHEN NEW.receipt_kind='NO_ACTION' THEN CASE WHEN recovery_signature IS NEW.fact_signature THEN no_progress_count+1 ELSE 1 END
    WHEN NEW.receipt_kind IN ('ACTION_COMMITTED','EVIDENCE_ADVANCED','GOAL_SETTLED') THEN 0 ELSE no_progress_count END,
    recovery_signature=CASE WHEN NEW.receipt_kind='NO_ACTION' THEN NEW.fact_signature
      WHEN NEW.receipt_kind IN ('ACTION_COMMITTED','EVIDENCE_ADVANCED','GOAL_SETTLED') THEN NULL ELSE recovery_signature END
    WHERE goal_input_id=NEW.goal_input_id AND epoch=NEW.epoch;
END;

UPDATE joi_goal_liveness AS l SET idle_since=MAX(l.epoch_started_at,COALESCE((SELECT MAX(t.updated_at) FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id=t.input_id
  WHERE COALESCE(i.goal_input_id,i.input_id)=l.goal_input_id AND t.status IN ('COMPLETED','FAILED','ABORTED')),l.epoch_started_at))
WHERE NOT EXISTS(SELECT 1 FROM joi_main_turn_supervision s JOIN joi_turns t ON t.turn_id=s.turn_id
  WHERE s.goal_input_id=l.goal_input_id AND (s.state IN ('STOPPING','STOP_UNCONFIRMED') OR s.state='RUNNING' AND t.status IN ('PENDING','RUNNING','WAITING')));
UPDATE joi_goal_liveness SET next_check_at=CASE WHEN next_check_at IS NULL OR idle_since IS NULL OR user_paused=1 OR paused_reason IS NOT NULL THEN NULL
  ELSE strftime('%Y-%m-%dT%H:%M:%fZ',idle_since,'+180 seconds') END;
