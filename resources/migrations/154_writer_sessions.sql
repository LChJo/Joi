CREATE TABLE writer_sessions (
  id TEXT PRIMARY KEY,
  verifier TEXT NOT NULL UNIQUE,
  key_id TEXT NOT NULL REFERENCES letter_keys(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX writer_sessions_expiry ON writer_sessions(expires_at);
CREATE INDEX writer_sessions_key ON writer_sessions(key_id);
CREATE TRIGGER writer_sessions_invalidate AFTER UPDATE OF enabled, verifier ON letter_keys
WHEN NEW.enabled = 0 OR NEW.verifier IS NOT OLD.verifier
BEGIN
  DELETE FROM writer_sessions WHERE key_id = OLD.id;
END;
