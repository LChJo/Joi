import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { LetterRecipient } from "../../../shared/letters.js";
import type { FeishuAccount, FeishuCommand } from "../../../shared/feishu.js";
import type {
  BoundBot,
  BotProfile,
  FeishuClick,
  FeishuDelivery,
  FeishuStore,
  IncomingFeishu,
  PendingFeishu,
} from "../../application/ports/feishu.js";
import type { LetterStore } from "../../application/ports/letters.js";
import type { Clock } from "../../application/ports/runtime-store.js";
import { DomainError } from "../../domain/errors.js";
import type { RuntimeDatabase } from "./runtime-database.js";
import { acceptLetter } from "./sqlite-letters.js";
import { queueForward, received } from "./sqlite-feishu-forward.js";
import { identityProblem } from "./sqlite-mailbox-commands.js";

const recipientId = (value: LetterRecipient) => (value.kind === "joi" ? "joi" : value.id);
const stale = () => new DomainError("letter_binding_conflict", "The Feishu connection has changed.");
function requireWriter(db: DatabaseSync, id: string) {
  if (!db.prepare("SELECT 1 FROM letter_keys WHERE id=? AND verifier IS NOT NULL AND enabled").get(id)) throw stale();
}
function current(db: DatabaseSync, b: BoundBot) {
  return db
    .prepare(
      `SELECT b.recipient FROM feishu_bots b JOIN letter_keys k ON k.id=b.key_id
    WHERE b.binding=? AND b.id=? AND b.app=? AND b.key_id=? AND k.enabled AND k.verifier IS NOT NULL`,
    )
    .get(b.binding, b.id, b.app, b.keyId);
}
export class SqliteFeishu implements FeishuStore {
  constructor(
    private readonly database: Pick<RuntimeDatabase, "transaction">,
    private readonly clock: Clock,
    private readonly letters: LetterStore,
  ) {}
  botProfile(key: string, id: string): BotProfile | undefined {
    return this.database.transaction((db) => {
      requireWriter(db, key);
      const row = db
        .prepare("SELECT app,profile,open_id,name FROM feishu_bots WHERE key_id=? AND id=?")
        .get(key, id);
      if (!row) return;
      return {
        app: String(row.app),
        profile: String(row.profile),
        openId: String(row.open_id),
        name: String(row.name),
      };
    }, "deferred");
  }
  profileUse(app: string, profile: string) {
    return this.database.transaction((db) => {
      if (db.prepare("SELECT 1 FROM feishu_bots WHERE profile=?").get(profile)) return "profile" as const;
      return db.prepare("SELECT 1 FROM feishu_bots WHERE app=?").get(app) ? ("app" as const) : ("unused" as const);
    }, "deferred");
  }
  managedProfiles() {
    return this.database.transaction(
      (db) =>
        db
          .prepare("SELECT profile FROM feishu_bots WHERE authorized_principal IS NOT NULL")
          .all()
          .map((r) => String(r.profile)),
      "deferred",
    );
  }
  accounts() {
    return this.database.transaction(
      (db) =>
        db
          .prepare(
            `SELECT a.*,
      (SELECT json_group_array(profile) FROM feishu_bots b WHERE b.key_id=a.key_id AND b.authorized_principal IS NULL)
        AS profiles FROM feishu_accounts a WHERE a.principal IS NULL`,
          )
          .all()
          .map((r) => ({
            keyId: String(r.key_id),
            ...(r.label ? { identity: String(r.label) } : {}),
            requested: !!r.requested,
            profiles: JSON.parse(String(r.profiles)) as string[],
          })),
      "deferred",
    );
  }
  view(key: string): FeishuAccount {
    return this.database.transaction((db) => {
      requireWriter(db, key);
      const row = db.prepare("SELECT * FROM feishu_accounts WHERE key_id=?").get(key);
      const entries = db
        .prepare(
          `SELECT id,name,recipient,authorized_by,authorized_principal,EXISTS(SELECT 1 FROM feishu_deliveries d
        WHERE d.binding=b.binding AND d.settled=0 AND d.retry_at IS NOT NULL) AS failed
        FROM feishu_bots b WHERE key_id=? ORDER BY rowid`,
        )
        .all(key);
      const owners = new Set(entries.map((entry) => entry.authorized_principal));
      const identity = entries[0]?.authorized_by ?? row?.label;
      return {
        requested: false,
        ...(entries.some((entry) => entry.authorized_principal) ? { managed: true } : {}),
        ...(owners.size <= 1 && identity ? { identity: String(identity) } : {}),
        bots: entries.map((r) => ({
          id: String(r.id),
          name: String(r.name),
          ...(r.authorized_by ? { authorizedBy: String(r.authorized_by) } : {}),
          status: r.recipient ? ("connecting" as const) : ("available" as const),
          ...(r.recipient && identityProblem(db, String(r.recipient)) ? { recipientUnavailable: true } : {}),
          ...(r.failed ? { pendingRetry: true } : {}),
          ...(r.recipient
            ? {
                recipient:
                  r.recipient === "joi"
                    ? { kind: "joi" as const }
                    : { kind: "group" as const, id: String(r.recipient) },
              }
            : {}),
        })),
      };
    }, "deferred");
  }
  approve(key: string, identity: string, profiles: BotProfile[], web?: { principal: string; append: boolean }) {
    return this.database.transaction((db) => {
      requireWriter(db, key);
      if (
        !identity.trim() ||
        !profiles.length ||
        (web && !web.principal) ||
        new Set(profiles.map((p) => p.app)).size !== profiles.length ||
        new Set(profiles.map((p) => p.profile)).size !== profiles.length
      )
        throw stale();
      const existing = db.prepare("SELECT * FROM feishu_bots WHERE key_id=?").all(key);
      for (const p of profiles) {
        if (db.prepare("SELECT 1 FROM feishu_bots WHERE (app=? OR profile=?) AND key_id<>?").get(p.app, p.profile, key))
          throw stale();
        // A fresh app may have a different owner. Renewals must match the app, bot and verified person.
        if (
          web?.append &&
          existing.some(
            (row) =>
              (row.app === p.app && (row.open_id !== p.openId || row.authorized_principal !== web.principal)) ||
              (row.profile === p.profile && row.app !== p.app),
          )
        )
          throw stale();
      }
      if (!web?.append || !existing.length) {
        db.prepare(
          `INSERT INTO feishu_accounts(key_id,label,principal) VALUES(?,?,?)
          ON CONFLICT(key_id) DO UPDATE SET label=excluded.label,requested=0,principal=excluded.principal`,
        ).run(key, identity, web?.principal ?? null);
        for (const row of existing) {
          if (!profiles.some((p) => p.app === row.app && p.profile === row.profile && p.openId === row.open_id))
            db.prepare("DELETE FROM feishu_bots WHERE id=?").run(String(row.id));
        }
      }
      const save = db.prepare(
        `INSERT INTO feishu_bots(id,key_id,app,profile,open_id,name,authorized_by,authorized_principal)
        VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(app) DO UPDATE SET name=excluded.name,profile=excluded.profile,
        authorized_by=excluded.authorized_by,authorized_principal=excluded.authorized_principal
        RETURNING id`,
      );
      let first = "";
      for (const p of profiles) {
        const bot = save.get(randomUUID(), key, p.app, p.profile, p.openId, p.name, identity, web?.principal ?? null);
        if (!bot) throw stale();
        first ||= String(bot.id);
      }
      return first;
    });
  }
  command(key: string, command: FeishuCommand) {
    this.database.transaction((db) => {
      requireWriter(db, key);
      if (command.action === "disconnect") {
        db.prepare("DELETE FROM feishu_accounts WHERE key_id=?").run(key);
        return;
      }
      if (!("id" in command)) return;
      const bot = db.prepare("SELECT * FROM feishu_bots WHERE id=? AND key_id=?").get(command.id, key);
      if (!bot) throw stale();
      if (
        "expectedRecipient" in command &&
        bot.recipient !== (command.expectedRecipient ? recipientId(command.expectedRecipient) : null)
      )
        throw stale();
      if (command.action === "remove") {
        db.prepare("DELETE FROM feishu_bots WHERE id=? AND key_id=?").run(command.id, key);
        const next = db
          .prepare("SELECT authorized_by,authorized_principal FROM feishu_bots WHERE key_id=? ORDER BY rowid LIMIT 1")
          .get(key);
        if (next) {
          db.prepare("UPDATE feishu_accounts SET label=?,principal=? WHERE key_id=?").run(
            next.authorized_by ?? null,
            next.authorized_principal ?? null,
            key,
          );
        } else {
          db.prepare("DELETE FROM feishu_accounts WHERE key_id=?").run(key);
        }
      } else if (command.action === "retry") {
        db.prepare("UPDATE feishu_deliveries SET retry_at=NULL WHERE binding=? AND settled=0").run(String(bot.binding));
      } else if (command.action === "unbind") {
        db.prepare("UPDATE feishu_bots SET binding=NULL,recipient=NULL,bound_at=NULL WHERE id=?").run(command.id);
      } else if (command.action === "bind") {
        const to = recipientId(command.recipient);
        if (identityProblem(db, to))
          throw new DomainError("letter_recipient_unavailable", "Select an active recipient.");
        const occupied = db
          .prepare("SELECT id FROM feishu_bots WHERE key_id=? AND recipient=? AND id<>?")
          .get(key, to, command.id);
        if (occupied?.id !== command.replaceId) throw stale();
        if (occupied) {
          db.prepare("UPDATE feishu_bots SET binding=NULL,recipient=NULL,bound_at=NULL WHERE key_id=? AND id=?").run(
            key,
            String(occupied.id),
          );
        }
        db.prepare(
          `UPDATE feishu_bots SET binding=coalesce(binding,?),recipient=?,bound_at=coalesce(bound_at,?) WHERE id=?`,
        ).run(randomUUID(), to, this.clock.now().toISOString(), command.id);
      }
    });
  }
  active(): BoundBot[] {
    return this.database.transaction(
      (db) =>
        db
          .prepare(
            `SELECT b.* FROM feishu_bots b JOIN letter_keys k ON b.key_id=k.id
      WHERE b.binding IS NOT NULL AND k.enabled AND k.verifier IS NOT NULL`,
          )
          .all()
          .map((r) => ({
            id: String(r.id),
            keyId: String(r.key_id),
            binding: String(r.binding),
            app: String(r.app),
            openId: String(r.open_id),
            profile: String(r.profile),
            name: String(r.name),
            target: String(r.recipient),
          })),
      "deferred",
    );
  }
  ingest(bot: BoundBot, input: IncomingFeishu, kind: "forward" | "note" | "other" = "other", needsMention = false) {
    this.database.transaction((db) => {
      const row = current(db, bot);
      if (!row || received(db, bot.app, input.tenant, input.origin)) return;
      if (kind !== "other" && queueForward(db, bot, input, kind === "forward", needsMention, this.clock.now().getTime())) return;
      this.#accept(db, bot, String(row.recipient), input);
    });
  }
  pending(bot: BoundBot): PendingFeishu[] {
    return this.database.transaction(db => db.prepare(`SELECT payload FROM feishu_forward_queue
      WHERE binding=? AND payload IS NOT NULL AND due_ms<=? ORDER BY rowid`)
      .all(bot.binding, this.clock.now().getTime()).map(row => JSON.parse(String(row.payload)) as PendingFeishu), "deferred");
  }
  finish(bot: BoundBot, { input, forwardId, needsMention }: PendingFeishu, body: string) {
    this.database.transaction(db => {
      const row = current(db, bot);
      if (!row) return;
      const removed = db.prepare(`DELETE FROM feishu_forward_queue
        WHERE binding=? AND tenant=? AND origin=? AND forward_id IS ? AND payload IS NOT NULL`)
        .run(bot.binding, input.tenant, input.origin, forwardId ?? null);
      if (removed.changes && !needsMention) this.#accept(db, bot, String(row.recipient), { ...input, body }, forwardId);
    });
  }
  #accept(db: DatabaseSync, bot: BoundBot, target: string, input: IncomingFeishu, forwardId?: string) {
    const body = input.body.trim();
    const subject = Array.from(body.split(/\r?\n/u)[0] ?? "");
    const notice = !body ? "empty" : identityProblem(db, target) ? "unavailable" : null;
    const id = !notice
      ? acceptLetter(
          db,
          bot.keyId,
          JSON.stringify([bot.app, input.tenant, input.origin]),
          {
            recipient: target === "joi" ? { kind: "joi" } : { kind: "group", id: target },
            subject: subject.slice(0, 36).join("") + (subject.length > 36 ? "…" : ""),
            body,
          },
          this.clock.now().toISOString(),
          "feishu",
          bot.name,
        ).id
      : null;
    db.prepare(
      `INSERT INTO feishu_deliveries(nonce,app,tenant,origin,binding,chat,author,in_thread,letter_id,notice,
        message_ms,thread_id,parent_id,root_id,forward_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      randomUUID(),
      bot.app,
      input.tenant,
      input.origin,
      bot.binding,
      input.chat,
      input.author,
      input.inThread ? 1 : 0,
      id,
      notice,
      input.messageMs ?? this.clock.now().getTime(),
      input.threadId ?? null,
      input.parentId ?? null,
      input.rootId ?? null,
      forwardId !== input.origin ? forwardId ?? null : null,
    );
  }
  click(bot: BoundBot, click: FeishuClick) {
    this.database.transaction((db) => {
      if (!current(db, bot)) return;
      const record = db
        .prepare(
          `SELECT * FROM feishu_deliveries WHERE nonce=? AND binding=? AND card_id=?
        AND chat=? AND author=? AND tenant=? AND text_only=0`,
        )
        .get(click.nonce, bot.binding, click.card, click.chat, click.author, click.tenant);
      if (!record || (click.action !== "refresh" && record.last_state !== "replied")) return;
      if (
        !db.prepare("INSERT OR IGNORE INTO feishu_actions(nonce,event_id) VALUES(?,?)").run(click.nonce, click.event)
          .changes
      )
        return;
      db.prepare(
        `UPDATE feishu_deliveries SET expanded=?,page=?,version=version+1,settled=0,retry_at=NULL WHERE nonce=?`,
      ).run(
        click.action === "refresh" ? Number(record.expanded) : click.action === "hide" ? 0 : 1,
        click.action === "refresh" ? Number(record.page) : (click.page ?? 0),
        click.nonce,
      );
    });
  }
  due(bot: BoundBot, textOnly: boolean): FeishuDelivery[] {
    const now = this.clock.now().toISOString();
    const records = this.database.transaction((db) => {
      if (!current(db, bot)) return [];
      return db
        .prepare(
          `SELECT d.* FROM feishu_deliveries d LEFT JOIN remote_letter_status s ON s.id=d.letter_id
        WHERE d.binding=? AND d.settled=0 AND (d.retry_at IS NULL OR d.retry_at<=?)
        AND (d.sent_version IS NOT d.version OR d.last_state IS NOT coalesce(s.state,d.notice))`,
        )
        .all(bot.binding, now);
    }, "deferred");
    return records.map((row) => {
      const letter = row.letter_id ? this.letters.read(bot.keyId, String(row.letter_id)) : undefined;
      return {
        bot,
        chat: String(row.chat),
        page: Number(row.page),
        nonce: String(row.nonce),
        origin: String(row.origin),
        inThread: !!row.in_thread,
        subject: letter?.subject ?? "",
        state: letter?.state ?? (row.notice === "unavailable" ? "unavailable" : "empty"),
        recipient: letter?.recipientName ?? "",
        version: Number(row.version),
        expanded: !!row.expanded || (letter?.state === "replied" && row.last_state !== "replied"),
        textOnly: !!row.notice || (row.card_id ? !!row.text_only : textOnly),
        ...(row.card_id ? { cardId: String(row.card_id) } : {}),
        ...(letter ? { receipt: letter.id } : {}),
        ...(letter?.handler ? { handler: letter.handler } : {}),
        ...(letter?.reply ? { reply: letter.reply } : {}),
        ...(row.started_at ? { attemptAt: String(row.started_at) } : {}),
      };
    });
  }
  start(item: FeishuDelivery) {
    return this.database.transaction((db) => {
      if (!current(db, item.bot)) return false;
      return !!db
        .prepare(
          `UPDATE feishu_deliveries SET started_at=coalesce(started_at,?),expanded=?
        WHERE binding=? AND nonce=? AND version=? AND settled=0`,
        )
        .run(this.clock.now().toISOString(), item.expanded ? 1 : 0, item.bot.binding, item.nonce, item.version).changes;
    });
  }
  sent(item: FeishuDelivery, card: string) {
    const done = ["empty", "unavailable", "replied", "failed"].includes(item.state);
    this.database.transaction((db) =>
      db
        .prepare(
          `UPDATE feishu_deliveries SET card_id=?,last_state=?,sent_version=?,
      text_only=?,retry_at=NULL,started_at=NULL,settled=CASE WHEN version=? THEN ? ELSE 0 END WHERE nonce=? AND binding=?`,
        )
        .run(
          card,
          item.state,
          item.version,
          item.textOnly ? 1 : 0,
          item.version,
          done ? 1 : 0,
          item.nonce,
          item.bot.binding,
        ),
    );
  }
  retry(item: FeishuDelivery) {
    const now = this.clock.now();
    this.database.transaction((db) =>
      db
        .prepare(
          `UPDATE feishu_deliveries SET retry_at=?,started_at=coalesce(started_at,?)
      WHERE nonce=? AND binding=? AND version=?`,
        )
        .run(
          new Date(now.getTime() + 15000).toISOString(),
          now.toISOString(),
          item.nonce,
          item.bot.binding,
          item.version,
        ),
    );
  }
}
