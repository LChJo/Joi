import type { CredentialVault } from "../../application/ports/a2a-ports.js";
import type { HookTicket, LetterOutbox, LetterStore } from "../../application/ports/letters.js";
import { letterEvent } from "../../application/remote/letter-service.js";
import type { RuntimeDatabase } from "./runtime-database.js";

const pending = `FROM remote_letters r JOIN letter_keys k ON r.key_id=k.id AND r.hook_version=k.hook_version
  WHERE r.hook_due IS NOT NULL AND k.enabled AND k.verifier IS NOT NULL`;

export class SqliteLetterOutbox implements LetterOutbox {
  constructor(
    private readonly database: Pick<RuntimeDatabase, "transaction">,
    private readonly vault: CredentialVault,
    private readonly store: LetterStore,
  ) {}
  due(now: string) {
    return this.database.transaction(
      (db) =>
        db
          .prepare(
            `SELECT r.id,r.key_id,r.hook_version,
      EXISTS(SELECT 1 FROM remote_letter_status s WHERE s.id=r.id AND s.state IN ('replied','failed')) AS terminal ${pending} AND r.hook_due<=?`,
          )
          .all(now)
          .map((r) => ({
            id: String(r.id),
            keyId: String(r.key_id),
            version: Number(r.hook_version),
            terminal: !!r.terminal,
          })),
      "deferred",
    );
  }
  async prepare(ticket: HookTicket, now: number) {
    const { id, keyId, version } = ticket;
    const current = () =>
      this.database.transaction(
        (db) =>
          db
            .prepare(
              `SELECT k.webhook,k.hook_secret ${pending}
      AND r.id=? AND k.id=? AND r.hook_version=?`,
            )
            .get(id, keyId, version),
        "deferred",
      );
    const row = current();
    if (!(row?.hook_secret instanceof Uint8Array)) return;
    const signingKey = await this.vault.decrypt(row.hook_secret);
    if (!current()) return;
    const letter = this.store.read(keyId, id);
    if (!letter) return;
    return {
      signingKey,
      url: String(row.webhook),
      timestamp: String(Math.floor(now / 1000)),
      event: letterEvent(letter, now),
    };
  }
  settle(ticket: HookTicket, terminal: boolean, success: boolean, next: string) {
    // An in-flight heartbeat may have been superseded by a committed reply.
    this.database.transaction((db) =>
      db
        .prepare(
          `UPDATE remote_letters SET hook_due=?,hook_failed=?
      WHERE id=? AND key_id=? AND hook_version=? AND hook_due IS NOT NULL
      AND EXISTS (SELECT 1 FROM remote_letter_status s WHERE s.id=remote_letters.id
        AND (s.state IN ('failed','replied'))=?)`,
        )
        .run(terminal && success ? null : next, success ? 0 : 1, ticket.id, ticket.keyId, ticket.version, terminal ? 1 : 0),
    );
  }
}
