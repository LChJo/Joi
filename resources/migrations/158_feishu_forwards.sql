-- A reply to either source message resolves to the same letter and card.
ALTER TABLE feishu_deliveries ADD COLUMN forward_id TEXT;
CREATE UNIQUE INDEX feishu_delivery_forward ON feishu_deliveries(app,tenant,forward_id)
  WHERE forward_id IS NOT NULL;

CREATE TABLE feishu_forward_queue (
  app TEXT NOT NULL, tenant TEXT NOT NULL, origin TEXT NOT NULL, forward_id TEXT,
  binding TEXT NOT NULL, chat TEXT NOT NULL, author TEXT NOT NULL,
  due_ms INTEGER NOT NULL, payload TEXT,
  PRIMARY KEY(app,tenant,origin), UNIQUE(app,tenant,forward_id)
);
CREATE INDEX feishu_forward_due ON feishu_forward_queue(binding,due_ms) WHERE payload IS NOT NULL;

-- Keep source IDs for replay protection without retaining a revoked writer's pending text.
CREATE TRIGGER feishu_forward_unbind AFTER UPDATE OF binding ON feishu_bots
WHEN OLD.binding IS NOT NEW.binding BEGIN
  UPDATE feishu_forward_queue SET payload=NULL WHERE binding=OLD.binding;
END;
CREATE TRIGGER feishu_forward_remove AFTER DELETE ON feishu_bots BEGIN
  UPDATE feishu_forward_queue SET payload=NULL WHERE binding=OLD.binding;
END;
