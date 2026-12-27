-- A thread-less legacy event has an arrival order but no source timestamp.
ALTER TABLE feishu_deliveries ADD COLUMN message_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feishu_deliveries ADD COLUMN thread_id TEXT;
ALTER TABLE feishu_deliveries ADD COLUMN parent_id TEXT;
ALTER TABLE feishu_deliveries ADD COLUMN root_id TEXT;
CREATE INDEX feishu_conversation_recent
  ON feishu_deliveries(binding,tenant,chat,author,thread_id,message_ms);
CREATE INDEX feishu_conversation_card ON feishu_deliveries(binding,card_id) WHERE card_id IS NOT NULL;
