import type { DatabaseSync } from "node:sqlite";

interface Writer {
  transaction<T>(operation: (db: DatabaseSync) => T, mode?: "deferred"): T;
}

/**
 * A connection-local bit participates in rollback. The SQLite function only posts
 * a host turn; no nested query or application code runs inside a write statement.
 * Other connections and hosts without the observer still use the root tick.
 */
export function watchJoiInputs(database: Writer, wake: () => Promise<void>, failed: (error: unknown) => void): () => void {
  let pending: NodeJS.Immediate | undefined;
  let closed = false;
  const flush = () => {
    pending = undefined;
    if (closed) return;
    try {
      const changed = database.transaction(db =>
        db.prepare("UPDATE temp.joi_input_hint SET dirty=0 WHERE dirty=1").run().changes, "deferred");
      if (changed) void wake().catch(failed);
    } catch (error) { failed(error); }
  };
  database.transaction(db => {
    db.function("joi_schedule_input_check", () => {
      if (!closed) pending ??= setImmediate(flush);
      return null;
    });
    const mark = "UPDATE joi_input_hint SET dirty=1; SELECT joi_schedule_input_check();";
    db.exec(`CREATE TEMP TABLE joi_input_hint(dirty INTEGER NOT NULL);
      INSERT INTO joi_input_hint VALUES(0);
      CREATE TEMP TRIGGER joi_input_added AFTER INSERT ON main.joi_inbox_messages
      WHEN NEW.status='PENDING' BEGIN ${mark} END;
      CREATE TEMP TRIGGER joi_input_changed AFTER UPDATE OF status,turn_retry_epoch,canceled_at ON main.joi_inbox_messages
      WHEN (NEW.status='PENDING' AND (OLD.status<>'PENDING' OR OLD.turn_retry_epoch<>NEW.turn_retry_epoch))
        OR (OLD.canceled_at IS NULL AND NEW.canceled_at IS NOT NULL)
      BEGIN ${mark} END;`);
  });
  return () => {
    closed = true;
    if (pending) clearImmediate(pending);
  };
}
