-- Each app has its own authorizing user. The existing binding and delivery lineage stay intact.
ALTER TABLE feishu_bots ADD COLUMN authorized_by TEXT;
ALTER TABLE feishu_bots ADD COLUMN authorized_principal TEXT;
UPDATE feishu_bots
SET (authorized_by, authorized_principal) = (
  SELECT label, principal FROM feishu_accounts WHERE feishu_accounts.key_id = feishu_bots.key_id
);

-- One recipient belongs to one bot within a writer key. Other grants remain available.
WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY key_id, recipient ORDER BY bound_at DESC, rowid DESC
  ) AS position
  FROM feishu_bots WHERE recipient IS NOT NULL
)
UPDATE feishu_bots SET recipient = NULL, binding = NULL, bound_at = NULL
WHERE id IN (SELECT id FROM ranked WHERE position > 1);

CREATE UNIQUE INDEX feishu_writer_recipient ON feishu_bots(key_id, recipient) WHERE recipient IS NOT NULL;
