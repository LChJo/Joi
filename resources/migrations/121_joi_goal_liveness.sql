CREATE TABLE joi_goal_liveness (
  goal_input_id TEXT PRIMARY KEY REFERENCES joi_inbox_messages(input_id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL DEFAULT 1,
  epoch_started_at TEXT NOT NULL,
  authority TEXT NOT NULL DEFAULT 'LEGACY' CHECK(authority IN ('LEGACY','LIVENESS')),
  check_version INTEGER NOT NULL DEFAULT 0,
  fact_revision INTEGER NOT NULL DEFAULT 0,
  next_check_at TEXT,
  last_checked_at TEXT,
  last_business_progress_at TEXT,
  business_signature TEXT,
  fact_signature TEXT,
  no_progress_count INTEGER NOT NULL DEFAULT 0,
  check_failure_count INTEGER NOT NULL DEFAULT 0,
  last_check_error TEXT,
  paused_reason TEXT,
  user_paused INTEGER NOT NULL DEFAULT 0,
  next_intent_no INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_joi_liveness_due ON joi_goal_liveness(next_check_at,goal_input_id);

INSERT INTO joi_goal_liveness(goal_input_id,epoch_started_at,next_check_at,updated_at)
  SELECT input_id,COALESCE(reopened_at,created_at),
    strftime('%Y-%m-%dT%H:%M:%fZ',updated_at,'+180 seconds'),updated_at
  FROM joi_inbox_messages WHERE goal_input_id IS NULL;

CREATE TABLE joi_goal_intents (
  intent_id TEXT PRIMARY KEY,
  input_id TEXT NOT NULL UNIQUE REFERENCES joi_inbox_messages(input_id) ON DELETE CASCADE,
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('PLAN','INSPECT','RECOVER','SYNTHESIZE','REVIEW','RECONCILE','FINALIZE')),
  fact_signature TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('PENDING','RUNNING','COMPLETED','FAILED')),
  receipt_kind TEXT,
  receipt_reference TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX idx_joi_goal_intents_owner ON joi_goal_intents(goal_input_id,epoch,status);

-- Legacy consumption proves protocol completion only when an action reference exists.
INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,receipt_kind,receipt_reference,created_at,completed_at)
  SELECT i.input_id,i.input_id,i.goal_input_id,l.epoch,'RECOVER','',
    CASE WHEN action.dispatch_plan_id IS NULL THEN 'FAILED' ELSE 'COMPLETED' END,
    CASE WHEN action.dispatch_plan_id IS NULL THEN 'NO_ACTION' ELSE 'ACTION_COMMITTED' END,
    COALESCE(action.dispatch_plan_id,i.input_id),i.created_at,i.updated_at
  FROM joi_inbox_messages i JOIN joi_goal_liveness l ON l.goal_input_id=i.goal_input_id
  LEFT JOIN (SELECT t.input_id,MIN(p.dispatch_plan_id) AS dispatch_plan_id FROM joi_turns t
    JOIN dispatch_plans p ON p.turn_id=t.turn_id JOIN dispatch_attempts a ON a.dispatch_plan_id=p.dispatch_plan_id
    GROUP BY t.input_id) action ON action.input_id=i.input_id
  WHERE i.status='CONSUMED' AND i.input_id LIKE 'joi_recovery:goal:%' AND i.idempotency_key LIKE 'work_recovery:%';

CREATE TABLE joi_main_turn_supervision (
  turn_id TEXT PRIMARY KEY REFERENCES joi_turns(turn_id) ON DELETE CASCADE,
  input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id) ON DELETE CASCADE,
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('RUNNING','STOPPING','STOP_UNCONFIRMED','SETTLED')),
  last_data_at TEXT NOT NULL,
  last_semantic_progress_at TEXT NOT NULL,
  event_sequence INTEGER NOT NULL DEFAULT 0,
  stop_requested_at TEXT,
  reason_code TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_joi_main_supervision_input ON joi_main_turn_supervision(input_id,state);

CREATE TABLE joi_turn_finalizations (
  turn_id TEXT PRIMARY KEY REFERENCES joi_turns(turn_id) ON DELETE CASCADE,
  input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id),
  goal_input_id TEXT NOT NULL REFERENCES joi_inbox_messages(input_id),
  epoch INTEGER NOT NULL,
  completion_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('PENDING','COMPLETED','FENCED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT NOT NULL,
  reason_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_joi_finalization_due ON joi_turn_finalizations(status,next_retry_at,turn_id);

CREATE TRIGGER joi_liveness_goal_created AFTER INSERT ON joi_inbox_messages WHEN NEW.goal_input_id IS NULL
BEGIN
  INSERT INTO joi_goal_liveness(goal_input_id,epoch_started_at,next_check_at,updated_at)
    VALUES(NEW.input_id,COALESCE(NEW.reopened_at,NEW.created_at),
      strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds'),NEW.updated_at);
END;

CREATE TRIGGER joi_liveness_goal_reopened AFTER UPDATE OF reopened_at ON joi_inbox_messages
WHEN NEW.goal_input_id IS NULL AND NEW.reopened_at IS NOT OLD.reopened_at
BEGIN
  UPDATE joi_goal_liveness SET epoch=epoch+1,epoch_started_at=COALESCE(NEW.reopened_at,NEW.created_at),
    check_version=check_version+1,next_check_at=NEW.updated_at,last_checked_at=NULL,
    business_signature=NULL,fact_signature=NULL,no_progress_count=0,check_failure_count=0,last_check_error=NULL,paused_reason=NULL,user_paused=0,updated_at=NEW.updated_at
    WHERE goal_input_id=NEW.input_id;
END;

CREATE TRIGGER joi_liveness_input_changed AFTER UPDATE OF status ON joi_inbox_messages
WHEN NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_goal_liveness SET next_check_at=CASE
    WHEN next_check_at IS NULL OR next_check_at>strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds')
    THEN strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds') ELSE next_check_at END
    ,fact_revision=fact_revision+1 WHERE goal_input_id=COALESCE(NEW.goal_input_id,NEW.input_id);
END;

CREATE TRIGGER joi_liveness_work_changed AFTER UPDATE OF status ON work_items WHEN NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_goal_liveness SET next_check_at=CASE
    WHEN next_check_at IS NULL OR next_check_at>strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds')
    THEN strftime('%Y-%m-%dT%H:%M:%fZ',NEW.updated_at,'+180 seconds') ELSE next_check_at END
    ,fact_revision=fact_revision+1 WHERE goal_input_id=NEW.input_id;
END;

CREATE TRIGGER joi_main_supervision_started AFTER INSERT ON joi_turns
BEGIN
  INSERT INTO joi_main_turn_supervision
    (turn_id,input_id,goal_input_id,epoch,state,last_data_at,last_semantic_progress_at,updated_at)
    SELECT NEW.turn_id,NEW.input_id,l.goal_input_id,l.epoch,
      CASE WHEN NEW.status IN ('PENDING','RUNNING','WAITING') THEN 'RUNNING' ELSE 'SETTLED' END,
      NEW.created_at,NEW.created_at,NEW.created_at
      FROM joi_inbox_messages i JOIN joi_goal_liveness l ON l.goal_input_id=COALESCE(i.goal_input_id,i.input_id)
      WHERE i.input_id=NEW.input_id;
  UPDATE joi_goal_intents SET status='RUNNING' WHERE input_id=NEW.input_id AND status='PENDING';
END;

CREATE TABLE work_result_failure_facts (
  result_id TEXT PRIMARY KEY REFERENCES work_results(result_id) ON DELETE CASCADE,
  phase TEXT NOT NULL CHECK(phase IN ('CONFIGURATION','ENGINE','EXECUTION','MODEL','RECOVERY')),
  reason_code TEXT NOT NULL,
  retryable INTEGER NOT NULL CHECK(retryable IN (0,1)),
  side_effect_state TEXT NOT NULL CHECK(side_effect_state IN ('NONE','OBSERVED','UNKNOWN')),
  route_limit_learned INTEGER NOT NULL DEFAULT 0 CHECK(route_limit_learned IN (0,1))
);

CREATE TRIGGER joi_liveness_dispatch_revision AFTER INSERT ON dispatch_attempts
BEGIN
  UPDATE joi_goal_liveness SET fact_revision=fact_revision+1 WHERE goal_input_id=(SELECT input_id FROM work_items WHERE work_id=NEW.work_id);
END;

CREATE TRIGGER joi_liveness_execution_revision AFTER UPDATE OF phase,generation ON local_work_execution
WHEN NEW.phase IS NOT OLD.phase OR NEW.generation IS NOT OLD.generation
BEGIN
  UPDATE joi_goal_liveness SET fact_revision=fact_revision+1 WHERE goal_input_id=(SELECT w.input_id
    FROM work_items w JOIN dispatch_attempts a ON a.work_id=w.work_id WHERE a.dispatch_attempt_id=NEW.dispatch_attempt_id);
END;

CREATE TRIGGER joi_intent_turn_finished AFTER UPDATE OF status ON joi_turns
WHEN NEW.status IN ('COMPLETED','FAILED','ABORTED') AND NEW.status IS NOT OLD.status
BEGIN
  UPDATE joi_turn_finalizations SET status=CASE WHEN NEW.status='COMPLETED' THEN 'COMPLETED' ELSE 'FENCED' END,updated_at=NEW.updated_at
    WHERE turn_id=NEW.turn_id AND status='PENDING';
  UPDATE joi_goal_intents SET status=CASE WHEN NEW.status='COMPLETED' THEN 'COMPLETED' ELSE 'FAILED' END,
    completed_at=NEW.updated_at WHERE input_id=NEW.input_id;
  UPDATE joi_main_turn_supervision SET state='SETTLED',updated_at=NEW.updated_at
    WHERE turn_id=NEW.turn_id AND state='RUNNING' AND NEW.status='COMPLETED';
END;
