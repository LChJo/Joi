import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { CredentialVault } from "../../application/ports/a2a-ports.js";
import type { JoiAttachmentService, PreparedAttachment } from "../artifacts/joi-attachment-service.js";
import { mailFileId } from "./sqlite-mailbox-read.js";
import { WRITER_SESSION_SECONDS, type LetterStore, type LetterUpload } from "../../application/ports/letters.js";
import type { Clock } from "../../application/ports/runtime-store.js";
import type {
  KeyAction,
  LetterAddress,
  LetterDetail,
  LetterKey,
  LetterSummary,
  NewLetter,
} from "../../../shared/letters.js";
import { portraitRoleFor } from "../../../shared/starter-scenes.js";
import { JOI_MAILBOX, MAIL_CHECK_MS, MAX_MAIL_ATTACHMENT_BYTES } from "../../../shared/mailbox.js";
import { DomainError } from "../../domain/errors.js";
import { letterText, publicLetterText } from "../../application/remote/public-letter.js";
import { identityProblem, shifted } from "./sqlite-mailbox-commands.js";
import { callbackAddress } from "../remote/callback-address.js";
import type { RuntimeDatabase } from "./runtime-database.js";

type Row = Record<string, SQLOutputValue>;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const stale = () => new DomainError("letter_key_invalid", "Invalid or inactive writing key.");
const keyColumns = `SELECT k.id,k.name,k.tail,k.created_at,k.enabled,k.used_at,k.webhook,
  k.key_secret IS NOT NULL AS copy_ready,
  (SELECT count(*) FROM remote_letters r WHERE r.key_id=k.id AND r.hook_version=k.hook_version AND r.hook_failed=1) AS failures
  FROM letter_keys k WHERE k.verifier IS NOT NULL`;

function keyDto(row: Row): LetterKey {
  return {
    id: String(row.id),
    name: String(row.name),
    tail: String(row.tail),
    active: !!row.enabled,
    createdAt: String(row.created_at),
    failedHooks: Number(row.failures),
    copyReady: !!row.copy_ready,
    ...(row.used_at ? { usedAt: String(row.used_at) } : {}),
    ...(row.webhook ? { webhook: String(row.webhook) } : {}),
  };
}
function summary(r: Row): LetterSummary {
  return {
    id: String(r.id),
    subject: String(r.subject),
    state: r.state as LetterSummary["state"],
    recipient: r.recipient === JOI_MAILBOX ? { kind: "joi" } : { kind: "group", id: String(r.recipient) },
    recipientName: String(r.recipient_name),
    acceptedAt: String(r.created_at),
    unread: !r.read_at && (r.state === "replied" || r.state === "failed"),
    ...(r.handler ? { handler: publicLetterText(String(r.handler)) } : {}),
    ...(r.source === "feishu" ? { source: "feishu" } : {}),
    ...(r.source_bot ? { sourceBot: publicLetterText(String(r.source_bot)) } : {}),
  };
}

export function mailDirectory(db: DatabaseSync): LetterAddress[] {
  const rows = db
    .prepare(
      `SELECT w.workbench_id AS id,COALESCE(CASE WHEN w.name=d.title_for
    THEN COALESCE(d.display_title,json_extract(c.message_json,'$.title')) END,w.name) AS name,COALESCE(d.partner_ids,(
      SELECT json_group_array(partner_id) FROM (
        SELECT partner_id FROM workbench_agent_sessions WHERE workbench_id=w.workbench_id AND dismissed_at IS NULL
        UNION SELECT partner_id FROM partner_instances WHERE workbench_id=w.workbench_id AND status<>'DISPOSED'
      ))) AS partner_ids
    FROM workbenches w LEFT JOIN desktop_groups d USING(workbench_id)
    LEFT JOIN desktop_chat_messages c ON c.request_id=d.title_request
    WHERE w.status='ACTIVE' AND coalesce(d.archived,0)=0 AND d.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM workbench_merges m WHERE m.source_workbench_id=w.workbench_id)
    ORDER BY w.updated_at DESC,w.workbench_id`,
    )
    .all();
  return [
    { kind: "joi", name: "Joi" },
    ...rows.map((r) => ({
      kind: "group" as const,
      id: String(r.id),
      name: publicLetterText(String(r.name)),
      avatars: (JSON.parse(String(r.partner_ids ?? "[]")) as string[]).slice(0, 3).map(portraitRoleFor),
    })),
  ];
}

export function acceptLetter(
  db: DatabaseSync,
  keyId: string,
  requestId: string,
  letter: NewLetter,
  now: string,
  source: "api" | "feishu" = "api",
  sourceBot?: string,
  bundle?: { files: PreparedAttachment[]; linked: boolean },
) {
  const account = db
    .prepare("SELECT hook_version,webhook FROM letter_keys WHERE id=? AND enabled AND verifier IS NOT NULL")
    .get(keyId);
  if (!account) throw stale();
  const { subject, body, recipient, notify } = letter;
  const to = recipient.kind === "joi" ? JOI_MAILBOX : recipient.id;
  if (!requestId.trim() || !subject.trim() || !body.trim() || (recipient.kind === "group" && to === JOI_MAILBOX))
    throw new DomainError("letter_invalid", "Provide a recipient, subject, message and request identifier.");
  const request = source + ":" + requestId;
  const signatures = bundle?.files.map(({ dto, sha256 }) => [dto.filename, dto.mimeType, sha256]);
  const fingerprint = digest(JSON.stringify([to, subject, body, notify, ...(signatures?.length ? [signatures] : [])]));
  const found = db
    .prepare("SELECT id,fingerprint FROM remote_letters WHERE key_id=? AND request_id=?")
    .get(keyId, request);
  if (found) {
    if (found.fingerprint !== fingerprint)
      throw new DomainError("letter_conflict", "Request identifier already in use.");
    return { id: String(found.id), state: "queued" as const };
  }
  if (notify && !account.webhook) throw new DomainError("letter_hook_missing", "No callback configured.");
  const address = mailDirectory(db).find((a) => (a.kind === "joi" ? to === JOI_MAILBOX : to === a.id));
  if (!address || identityProblem(db, to))
    throw new DomainError("letter_recipient_unavailable", "Select an active recipient.");
  const id = "M-" + randomUUID();
  db.prepare(
    `INSERT INTO desktop_mail_letters(id,sender,recipient,kind,subject,body,created_at)
      VALUES(?,?,?,'request',?,?,?)`,
  ).run(id, "writer:" + keyId, to, letterText(subject.trim()), letterText(body.trim()), now);
  db.prepare(
    `INSERT INTO remote_letters(id,key_id,request_id,fingerprint,recipient_name,created_at,source,source_bot,hook_version,hook_due)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    keyId,
    request,
    fingerprint,
    address.name,
    now,
    source,
    sourceBot ?? null,
    notify ? Number(account.hook_version) : null,
    notify ? now : null,
  );
  if (bundle) {
    for (const file of bundle.files) {
      file.insert(db);
      db.prepare("INSERT INTO desktop_mail_files(attachment_id,letter_id) VALUES (?,?)").run(file.dto.attachmentId, id);
    }
    bundle.linked = true;
  }
  db.prepare("INSERT OR IGNORE INTO desktop_mail_checks(owner,next_at) VALUES(?,?)").run(
    to,
    shifted(now, MAIL_CHECK_MS),
  );
  return { id, state: "queued" as const };
}

export class SqliteLetters implements LetterStore {
  constructor(
    private readonly database: Pick<RuntimeDatabase, "transaction">,
    private readonly clock: Clock,
    private readonly vault: CredentialVault,
    private readonly storage?: Pick<JoiAttachmentService, "prepare">,
  ) {}

  #now() {
    return this.clock.now().toISOString();
  }
  revision() {
    return this.database.transaction(
      (db) => Number(db.prepare("SELECT revision FROM desktop_mail_revision").get()?.revision),
      "deferred",
    );
  }
  keys() {
    return this.database.transaction(
      (db) =>
        db
          .prepare(keyColumns + " ORDER BY k.created_at DESC,k.rowid DESC")
          .all()
          .map(keyDto),
      "deferred",
    );
  }
  encryptedKey(id: string) {
    const encrypted = this.database.transaction(
      (db) => db.prepare("SELECT key_secret FROM letter_keys WHERE id=? AND verifier IS NOT NULL").get(id)?.key_secret,
      "deferred",
    );
    if (!(encrypted instanceof Uint8Array)) throw new DomainError("letter_copy_unavailable", "No protected copy.");
    return encrypted;
  }
  async #protect(secret: string) {
    try {
      return this.vault.isAvailable() ? await this.vault.encrypt(secret) : null;
    } catch {
      // A missing clipboard copy must not invalidate a working credential.
      return null;
    }
  }
  readonly #protecting = new Set<string>();
  async #remember(id: string, secret: string) {
    if (this.#protecting.has(id)) return;
    this.#protecting.add(id);
    try {
      const encrypted = await this.#protect(secret);
      if (encrypted)
        this.database.transaction((db) =>
          db
            .prepare("UPDATE letter_keys SET key_secret=? WHERE id=? AND verifier=? AND key_secret IS NULL")
            .run(encrypted, id, digest(secret)),
        );
    } finally {
      this.#protecting.delete(id);
    }
  }
  async #signing(address: string) {
    if (!address) return undefined;
    callbackAddress(address);
    if (!this.vault.isAvailable())
      throw new DomainError("letter_vault_unavailable", "Cannot protect the callback credential.");
    const secret = "joi_hook_" + randomBytes(32).toString("base64url");
    return { secret, encrypted: await this.vault.encrypt(secret) };
  }
  async issue(input: { name: string; webhook?: string; replace?: string }) {
    const name = input.name.trim();
    if (!name) throw new DomainError("letter_name_required", "Provide a name.");
    const id = randomUUID(),
      secret = "joi_mail_" + randomBytes(32).toString("base64url");
    const webhook = input.webhook?.trim() ?? "";
    const signing = await this.#signing(webhook);
    const encrypted = await this.#protect(secret);
    return this.database.transaction((db) => {
      const old = input.replace
        ? db.prepare("SELECT * FROM letter_keys WHERE id=? AND verifier IS NOT NULL").get(input.replace)
        : undefined;
      if (input.replace && !old) throw stale();
      if (old) this.#revoke(db, String(old.id));
      db.prepare(
        `INSERT INTO letter_keys(id,name,verifier,tail,created_at,enabled,webhook,hook_secret,key_secret)
        VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        name,
        digest(secret),
        secret.slice(-4),
        this.#now(),
        old?.enabled ?? 1,
        old ? (old.webhook ?? null) : webhook || null,
        old ? (old.hook_secret ?? null) : (signing?.encrypted ?? null),
        encrypted,
      );
      const created = db.prepare(keyColumns + " AND id=?").get(id);
      if (!created) throw stale();
      const key = keyDto(created);
      return { secret, key, ...(signing ? { signingKey: signing.secret } : {}) };
    });
  }
  #revoke(db: DatabaseSync, id: string) {
    db.prepare(
      "UPDATE letter_keys SET enabled=0,verifier=NULL,key_secret=NULL,webhook=NULL,hook_secret=NULL WHERE id=?",
    ).run(id);
    db.prepare(
      "UPDATE remote_letters SET hook_due=NULL,hook_version=NULL,hook_failed=0 WHERE key_id=? AND hook_version IS NOT NULL",
    ).run(id);
  }
  change(id: string, action: KeyAction) {
    this.database.transaction((db) => {
      if (!db.prepare("SELECT 1 FROM letter_keys WHERE id=? AND verifier IS NOT NULL").get(id)) throw stale();
      if (action === "revoke") return this.#revoke(db, id);
      if (action === "retry") {
        db.prepare(
          "UPDATE remote_letters SET hook_due=? WHERE key_id=? AND hook_failed=1 AND hook_version IS NOT NULL",
        ).run(this.#now(), id);
      } else if (action === "stop") {
        db.prepare(
          "UPDATE remote_letters SET hook_due=NULL,hook_version=NULL,hook_failed=0 WHERE key_id=? AND hook_due IS NOT NULL",
        ).run(id);
      } else db.prepare("UPDATE letter_keys SET enabled=? WHERE id=?").run(action === "enable" ? 1 : 0, id);
    });
  }
  async webhook(id: string, address: string) {
    const signing = await this.#signing(address);
    this.database.transaction((db) => {
      const updated = db
        .prepare(
          `UPDATE letter_keys SET webhook=?,hook_secret=?,hook_version=hook_version+1
        WHERE id=? AND verifier IS NOT NULL`,
        )
        .run(address || null, signing?.encrypted ?? null, id);
      if (!updated.changes) throw stale();
    });
    return signing ? { signingKey: signing.secret } : {};
  }
  authenticate(secret: string) {
    const now = this.#now();
    return this.database.transaction((db) => {
      const row = db
        .prepare("SELECT id,used_at,key_secret IS NULL AS missing FROM letter_keys WHERE verifier=? AND enabled=1")
        .get(digest(secret));
      if (!row) return;
      const id = String(row.id);
      if (row.missing) void this.#remember(id, secret).catch(() => undefined);
      if (row.used_at !== now) db.prepare("UPDATE letter_keys SET used_at=? WHERE id=?").run(now, id);
      return id;
    }, "deferred");
  }
  startSession(keyId: string) {
    const now = this.clock.now().getTime();
    return this.database.transaction((db) => {
      const row = db.prepare("SELECT tail FROM letter_keys WHERE id=? AND enabled AND verifier IS NOT NULL").get(keyId);
      if (!row) throw stale();
      db.prepare("DELETE FROM writer_sessions WHERE expires_at<=?").run(now);
      const token = randomBytes(32).toString("base64url");
      const id = randomUUID();
      db.prepare("INSERT INTO writer_sessions(id,verifier,key_id,expires_at) VALUES(?,?,?,?)").run(
        id,
        digest(token),
        keyId,
        now + WRITER_SESSION_SECONDS * 1000,
      );
      return { id, token, tail: String(row.tail) };
    });
  }
  session(id: string, token: string, renew = false) {
    const now = this.clock.now().getTime();
    return this.database.transaction((db) => {
      const row = db
        .prepare(
          `SELECT s.key_id,k.tail FROM writer_sessions s JOIN letter_keys k ON k.id=s.key_id
        WHERE s.id=? AND s.verifier=? AND s.expires_at>? AND k.enabled AND k.verifier IS NOT NULL`,
        )
        .get(id, digest(token), now);
      if (!row) return;
      if (renew) {
        db.prepare("UPDATE writer_sessions SET expires_at=? WHERE id=?").run(now + WRITER_SESSION_SECONDS * 1000, id);
        db.prepare("UPDATE letter_keys SET used_at=? WHERE id=?").run(this.#now(), String(row.key_id));
      }
      return { key: String(row.key_id), tail: String(row.tail) };
    }, "deferred");
  }
  endSession(token: string) {
    this.database.transaction((db) => db.prepare("DELETE FROM writer_sessions WHERE verifier=?").run(digest(token)));
  }
  active(keyId: string) {
    return this.database.transaction(
      (db) => !!db.prepare("SELECT 1 FROM letter_keys WHERE id=? AND enabled AND verifier IS NOT NULL").get(keyId),
      "deferred",
    );
  }
  recipients() {
    return this.database.transaction(mailDirectory, "deferred");
  }
  accept(keyId: string, requestId: string, letter: NewLetter) {
    return this.database.transaction((db) => acceptLetter(db, keyId, requestId, letter, this.#now()));
  }
  async acceptWithFiles(keyId: string, requestId: string, letter: NewLetter, uploads: LetterUpload[]) {
    if (!this.storage) throw new Error("Attachment storage is unavailable.");
    if (uploads.reduce((sum, upload) => sum + upload.bytes.byteLength, 0) > MAX_MAIL_ATTACHMENT_BYTES)
      throw new DomainError("letter_attachments_too_large", "Attachments cannot exceed 8 MiB per letter.");
    const files: PreparedAttachment[] = [];
    const bundle = { files, linked: false };
    let committed = false;
    try {
      for (const upload of uploads) files.push(await this.storage.prepare(upload));
      const result = this.database.transaction((db) =>
        acceptLetter(db, keyId, requestId, letter, this.#now(), "api", undefined, bundle),
      );
      committed = bundle.linked;
      return result;
    } finally {
      // An idempotent replay returns the original receipt without owning any staged bytes.
      if (!committed) await Promise.all(files.map((file) => file.discard()));
    }
  }
  attachment(keyId: string, id: string, index: number) {
    return this.database.transaction((db) => {
      const receipt = db.prepare("SELECT 1 FROM remote_letters WHERE key_id=? AND id=?").get(keyId, id);
      return receipt && mailFileId(db, id, index);
    }, "deferred");
  }
  recent(keyId: string) {
    return this.database.transaction(
      (db) =>
        db
          .prepare(
            `SELECT s.* FROM
      (SELECT id,created_at,rowid AS seq FROM remote_letters WHERE key_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100) r
      JOIN remote_letter_status s ON s.id=r.id ORDER BY r.created_at DESC,r.seq DESC`,
          )
          .all(keyId)
          .map(summary),
      "deferred",
    );
  }
  read(keyId: string, id: string): LetterDetail | undefined {
    return this.database.transaction((db) => {
      const row = db
        .prepare(
          `SELECT s.*,m.body,r.body AS reply FROM remote_letter_status s
        JOIN desktop_mail_letters m ON m.id=s.id LEFT JOIN desktop_mail_letters r ON r.id=s.reply_id
        WHERE s.key_id=? AND s.id=?`,
        )
        .get(keyId, id);
      if (!row) return;
      const attachments = db
        .prepare(
          `SELECT a.filename,a.size FROM desktop_mail_files f
        JOIN joi_attachments a USING(attachment_id) WHERE f.letter_id=? ORDER BY f.rowid`,
        )
        .all(id)
        .map((file) => ({ filename: letterText(String(file.filename)), size: Number(file.size) }));
      return {
        ...summary(row),
        ...(attachments.length ? { attachments } : {}),
        body: String(row.body),
        ...(row.reply ? { reply: publicLetterText(String(row.reply)) } : {}),
        ...(row.failure ? { code: String(row.failure) } : {}),
      };
    }, "deferred");
  }
  markRead(keyId: string, id: string) {
    this.database.transaction((db) => {
      const state = db.prepare("SELECT state FROM remote_letter_status WHERE key_id=? AND id=?").get(keyId, id)?.state;
      if (!state) throw new DomainError("letter_not_found", "Letter not found.");
      if (state === "replied" || state === "failed")
        db.prepare("UPDATE remote_letters SET read_at=? WHERE id=? AND read_at IS NULL").run(this.#now(), id);
    });
  }
}
