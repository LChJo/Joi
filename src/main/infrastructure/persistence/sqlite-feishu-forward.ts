import type { DatabaseSync } from "node:sqlite";
import type { BoundBot, IncomingFeishu, PendingFeishu } from "../../application/ports/feishu.js";
import { forwardWaitMs, pairForward } from "../../application/remote/feishu-forward.js";

export function received(db: DatabaseSync, app: string, tenant: string, origin: string) {
  return db.prepare(`SELECT 1 FROM feishu_deliveries WHERE app=? AND tenant=? AND (origin=? OR forward_id=?)
    UNION ALL SELECT 1 FROM feishu_forward_queue WHERE app=? AND tenant=? AND (origin=? OR forward_id=?) LIMIT 1`)
    .get(app, tenant, origin, origin, app, tenant, origin, origin);
}

export function queueForward(
  db: DatabaseSync, bot: BoundBot, input: IncomingFeishu, forward: boolean, needsMention: boolean, now: number,
) {
  const { tenant, chat, author, origin } = input;
  const reference = input.parentId ?? input.rootId;
  const next: PendingFeishu = forward ? { input, forwardId: origin, needsMention } : { input };
  const waiting = db.prepare(`SELECT rowid,payload FROM feishu_forward_queue
    WHERE binding=? AND tenant=? AND chat=? AND author=? AND payload IS NOT NULL AND due_ms>?
    ORDER BY rowid DESC`).all(bot.binding, tenant, chat, author, now);
  let pending = next;
  for (const row of waiting) {
    const pair = pairForward(next, JSON.parse(String(row.payload)) as PendingFeishu);
    if (!pair) continue;
    db.prepare("DELETE FROM feishu_forward_queue WHERE rowid=?").run(Number(row.rowid));
    pending = pair;
    break;
  }
  // Hold an unresolved quote briefly in case the CLI delivers the reply before its parent.
  if (pending === next && !forward) {
    if (!reference || received(db, bot.app, tenant, reference)) return false;
    if (db.prepare("SELECT 1 FROM feishu_deliveries WHERE binding=? AND card_id=?").get(bot.binding, reference)) return false;
  }
  db.prepare(`INSERT INTO feishu_forward_queue(app,tenant,origin,forward_id,binding,chat,author,due_ms,payload)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(bot.app, tenant, pending.input.origin, pending.forwardId ?? null,
    bot.binding, chat, author, pending === next ? now + forwardWaitMs : now, JSON.stringify(pending));
  return true;
}
