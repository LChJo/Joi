import { MAX_MAIL_ATTACHMENT_BYTES, JOI_MAILBOX, type MailCommand, type MailboxDto, type MailLetter } from "../../../shared/mailbox.js";
import type { MobileCommand, MobileUpload } from "../../../shared/mobile-remote.js";
import type { JoiAttachmentPort } from "../ports/managed-file-ports.js";
import type { MailboxService } from "../joi/mailbox-service.js";
import { DomainError } from "../../domain/errors.js";
import { conclusionPreview } from "../../../shared/desktop-chat.js";
import { isProfileText } from "../joi/joi-attachment-context.js";

type Reader = Pick<MailboxService, "read" | "write">;
interface Pending { metadata: string; offset: number; parts: Uint8Array[] }

function invalid(): never {
  throw new DomainError("remote_attachment_invalid", "Upload this file again.");
}

/** Partial uploads and newly staged attachment references are private to one transport connection. */
export class MobileUploads {
  private readonly pending = new Map<string, Pending>();
  private readonly owned = new Map<string, number>();
  private readonly profileFiles = new Set<string>();
  constructor(private readonly storage: Pick<JoiAttachmentPort, "upload">) {}

  async receive(input: MobileUpload) {
    const { uploadId, filename, mimeType, purpose, total, offset } = input;
    if (purpose === "mail" && total > MAX_MAIL_ATTACHMENT_BYTES) throw new DomainError("mail_attachments_too_large", "The attachment exceeds 8 MiB.");
    const metadata = JSON.stringify([filename, mimeType, purpose, total]);
    const pending: Pending | undefined = offset === 0 ? { metadata, offset: 0, parts: [] } : this.pending.get(uploadId);
    if (pending?.metadata !== metadata || pending.offset !== offset) invalid();
    let part: Uint8Array;
    try { part = Uint8Array.from(atob(input.data), c => c.charCodeAt(0)); } catch { invalid(); }
    if ((!part.length && total !== 0) || offset + part.length > total) invalid();
    pending.parts.push(part);
    pending.offset += part.length;
    if (pending.offset < total) {
      this.pending.set(uploadId, pending);
      return { offset: pending.offset };
    }
    this.pending.delete(uploadId);
    const bytes = new Uint8Array(total);
    let pos = 0;
    for (const chunk of pending.parts) { bytes.set(chunk, pos); pos += chunk.length; }
    if (purpose === "profile" && !isProfileText({ bytes, filename, mimeType }))
      throw new DomainError("group_attachment_invalid", "Choose a UTF-8 text file.");
    const file = await this.storage.upload({ bytes, filename, mimeType, ...(purpose === "mail" ? { purpose } : {}) });
    if (purpose === "profile") this.profileFiles.add(file.attachmentId);
    else this.owned.set(file.attachmentId, file.size);
    return { offset: total, attachmentId: file.attachmentId, size: file.size, filename: file.filename };
  }

  checkProfile(ids: string[], retained: string[]) {
    const current = new Set(retained);
    for (const id of ids) if (!current.has(id) && !this.profileFiles.has(id)) invalid();
  }

  check(ids?: string[], draft?: MailboxDto["drafts"][number], mail = false) {
    let total = 0;
    for (const id of ids ?? []) {
      const size = this.owned.get(id) ?? draft?.attachments?.find(file => file.attachmentId === id)?.size;
      if (size === undefined) invalid();
      total += size;
    }
    if (mail && total > MAX_MAIL_ATTACHMENT_BYTES) throw new DomainError("mail_attachments_too_large", "The attachments exceed 8 MiB.");
  }
}

function unavailable(): never {
  throw new DomainError("mail_unavailable", "Select a visible mailbox and letter.");
}

/** The remote peer can display an external source label but cannot use an external writer ID as a mailbox. */
export function publicOwner(id: string) {
  return id.startsWith("writer:") ? "external" : id;
}

export function publicLetter(letter: MailLetter) {
  return { ...letter, from: publicOwner(letter.from), to: publicOwner(letter.to),
    ...(letter.task ? { task: { ...letter.task, from: publicOwner(letter.task.from) } } : {}) };
}

export class MobileMailbox {
  private readonly owners: Set<string>;
  constructor(private readonly store: Reader, private readonly groups: ReadonlyMap<string, string>) {
    this.owners = new Set([JOI_MAILBOX, ...groups.keys()]);
  }
  private box(owner: string) {
    if (!this.owners.has(owner)) unavailable();
    return this.store.read(owner);
  }

  list(c: Extract<MobileCommand, { kind: "mobile.mail.list" }>) {
    const query = c.query?.trim().toLowerCase();
    const rows = [...(c.owner ? [c.owner] : this.owners)].flatMap(owner => {
      const box = this.box(owner);
      const entries = c.folder === "drafts" ? box.drafts : box.letters.filter(l =>
        c.folder === "archived" ? l.archived : !l.archived && (c.folder === "inbox" ? l.to === owner : l.from === owner));
      return entries.filter(l => !query || [l.subject, l.body, this.names(l.from), this.names(l.to), "external" in l ? l.external ?? "" : ""]
        .some(field => field.toLowerCase().includes(query))).map(l => ({
          owner, id: l.id, from: publicOwner(l.from), to: publicOwner(l.to), at: l.at, subject: l.subject, preview: conclusionPreview(l.body.slice(0,400)),
          attachmentCount: l.attachments?.length ?? 0, ...("phase" in l ? {
            phase: l.phase, channel: l.channel, external: l.external, failed: l.failed, reason: l.reason, reply: !!l.sourceIds.length,
          } : { draft: true }),
        }));
    }).sort((a,b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id) || a.owner.localeCompare(b.owner));
    const key = (r: typeof rows[number]) => JSON.stringify([r.owner, r.id]);
    const start = c.cursor ? rows.findIndex(r => key(r) === c.cursor) + 1 : 0;
    if (c.cursor && !start) throw new DomainError("remote_cursor_expired", "Refresh the folder.");
    const items = rows.slice(start, start + 40);
    const last = items.at(-1);
    return { items, ...(last && start + items.length < rows.length ? { nextCursor: key(last) } : {}) };
  }

  private names(id: string) {
    return id === JOI_MAILBOX ? "Joi" : this.groups.get(id) ?? "";
  }

  get(c: Extract<MobileCommand, { kind: "mobile.mail.get" }>) {
    const box = this.box(c.owner);
    if (c.draft) {
      const draft = box.drafts.find(d => d.id === c.id);
      if (!draft) unavailable();
      return { letter: draft, draft: true };
    }
    const letter = box.letters.find(l => l.id === c.id);
    if (!letter) unavailable();
    return { letter: publicLetter(letter),
      replies: box.letters.filter(l => letter.replyIds.includes(l.id)).map(publicLetter),
      sources: box.letters.filter(l => letter.sourceIds.includes(l.id)).map(publicLetter) };
  }

  write(command: MailCommand, uploads: MobileUploads) {
    if ("from" in command) {
      if (!this.owners.has(command.from) || ((command.to || command.action === "send") && !this.owners.has(command.to))) unavailable();
      if (command.attachmentIds?.length || command.replyTo) {
        const box = this.box(command.from);
        if (command.replyTo && !box.letters.some(l => l.id === command.replyTo && l.to === command.from && l.from === command.to)) unavailable();
        uploads.check(command.attachmentIds, box.drafts.find(d => d.id === command.id), true);
      }
    } else if (!this.owners.has(command.owner)) unavailable();
    this.store.write(command);
    return { id: command.id, changed: true };
  }
}
