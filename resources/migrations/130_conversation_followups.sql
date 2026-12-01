DROP INDEX idx_conversation_active_turn;
CREATE UNIQUE INDEX idx_conversation_active_turn ON conversation_turns(conversation_id) WHERE status='RUNNING';
CREATE INDEX idx_conversation_pending_turns ON conversation_turns(conversation_id) WHERE status IN ('QUEUED','RUNNING');

ALTER TABLE conversation_turns ADD COLUMN steering_parent_turn_id TEXT REFERENCES conversation_turns(turn_id);
CREATE INDEX idx_conversation_steering_parent ON conversation_turns(steering_parent_turn_id) WHERE steering_parent_turn_id IS NOT NULL;
