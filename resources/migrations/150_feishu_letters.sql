-- Only owner-approved CLI profiles are projected into a writer's address book.
CREATE TABLE feishu_accounts (
  key_id TEXT PRIMARY KEY REFERENCES letter_keys(id), label TEXT, requested INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE feishu_bots (
  id TEXT PRIMARY KEY, key_id TEXT NOT NULL REFERENCES feishu_accounts(key_id) ON DELETE CASCADE,
  app TEXT NOT NULL UNIQUE, profile TEXT NOT NULL UNIQUE, open_id TEXT NOT NULL, name TEXT NOT NULL,
  recipient TEXT, binding TEXT UNIQUE, bound_at TEXT,
  CHECK ((recipient IS NULL)=(binding IS NULL))
);
CREATE INDEX feishu_bots_account ON feishu_bots(key_id);
CREATE TRIGGER feishu_revoke AFTER UPDATE OF verifier ON letter_keys WHEN NEW.verifier IS NULL
BEGIN
  DELETE FROM feishu_accounts WHERE key_id=NEW.id;
END;

-- Source-message tombstones survive unbinding. Old callbacks cannot target a replacement grant.
CREATE TABLE feishu_deliveries (
  nonce TEXT PRIMARY KEY, app TEXT NOT NULL, tenant TEXT NOT NULL, origin TEXT NOT NULL,
  binding TEXT NOT NULL, chat TEXT NOT NULL, author TEXT NOT NULL, in_thread INTEGER NOT NULL,
  letter_id TEXT UNIQUE REFERENCES remote_letters(id), card_id TEXT, text_only INTEGER NOT NULL DEFAULT 0,
  expanded INTEGER NOT NULL DEFAULT 0, page INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, sent_version INTEGER,
  notice TEXT CHECK(notice IN ('empty','unavailable')),
  last_state TEXT, retry_at TEXT, settled INTEGER NOT NULL DEFAULT 0, started_at TEXT,
  UNIQUE(app,tenant,origin)
);
CREATE INDEX feishu_deliveries_due ON feishu_deliveries(binding,retry_at) WHERE settled=0;
CREATE TABLE feishu_actions (
  nonce TEXT NOT NULL REFERENCES feishu_deliveries(nonce),event_id TEXT NOT NULL,PRIMARY KEY(nonce,event_id)
);
