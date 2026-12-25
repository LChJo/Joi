import type { KeyCommand, LetterDetail, LetterEvent, NewLetter } from "../../../shared/letters.js";
import { DomainError } from "../../domain/errors.js";
import type { LetterStore, LetterUpload } from "../ports/letters.js";
import type { Clock } from "../ports/runtime-store.js";

export const HEARTBEAT_MS = 15_000;

export function letterEvent(letter: LetterDetail, now: number): LetterEvent {
  const { id, state } = letter;
  if (state === "replied")
    return { id, state, type: "reply", eventId: id + ":reply", from: letter.recipient, body: letter.reply ?? "" };
  if (state === "failed")
    return {
      id,
      state,
      type: "failed",
      eventId: id + ":failed",
      code: letter.code ?? "letter_failed",
      message: "The recipient could not complete this request.",
    };
  return {
    id,
    state,
    type: "heartbeat",
    eventId: id + ":" + String(now),
    ...(letter.handler ? { handler: letter.handler } : {}),
  };
}

interface Observer {
  key: string;
  close: () => void;
  update: (now: number, heartbeat: boolean) => void;
  next: number;
}

export class LetterService {
  readonly #observers = new Set<Observer>();
  #stopped = false;
  #revision = 0;
  constructor(
    readonly store: LetterStore,
    private readonly clock: Clock,
    private readonly onChange?: (key: string) => void,
    private readonly copyLetterKey?: (encrypted: Uint8Array) => Promise<void>,
  ) {}

  async manage(command: KeyCommand) {
    const { store } = this;
    if (command.action === "create") return store.issue(command);
    if (command.action === "copy") {
      if (!this.copyLetterKey) throw new DomainError("letter_copy_unavailable", "Clipboard unavailable.");
      await this.copyLetterKey(store.encryptedKey(command.id));
      return {};
    }
    const key = store.keys().find((item) => item.id === command.id);
    if (!key) throw new DomainError("letter_key_not_found", "Writing key not found.");
    let result;
    if (command.action === "rotate") result = await store.issue({ replace: key.id, name: key.name });
    else if (command.action === "webhook") result = await store.webhook(key.id, command.webhook);
    else store.change(key.id, command.action);
    this.onChange?.(key.id);
    this.tick(true);
    return result ?? {};
  }

  async send(key: string, id: string, input: NewLetter, uploads: LetterUpload[] = []) {
    if (this.#stopped || !this.store.active(key))
      throw new DomainError("letter_key_invalid", "Writing service unavailable.");
    const receipt = uploads.length
      ? await this.store.acceptWithFiles(key, id, input, uploads)
      : this.store.accept(key, id, input);
    this.tick();
    return receipt;
  }

  watch(key: string, update: Observer["update"], close: Observer["close"]) {
    const now = this.clock.now().getTime();
    const observer = { key, update, close, next: now + HEARTBEAT_MS };
    if (this.#stopped || !this.store.active(key)) close();
    else {
      this.#observers.add(observer);
      try {
        update(now, true);
      } catch (error) {
        this.#observers.delete(observer);
        throw error;
      }
    }
    return () => this.#observers.delete(observer);
  }

  tick(force = false) {
    if (!this.#observers.size) return;
    const now = this.clock.now().getTime();
    const revision = this.store.revision();
    const changed = force || this.#revision !== revision;
    this.#revision = revision;
    for (const observer of this.#observers) {
      const heartbeat = now >= observer.next;
      if (!changed && !heartbeat) continue;
      try {
        if (this.store.active(observer.key)) {
          observer.update(now, heartbeat);
          if (heartbeat) observer.next = now + HEARTBEAT_MS;
          continue;
        }
      } catch {
        /* A disconnected reader can resume from the persisted receipt. */
      }
      this.#observers.delete(observer);
      observer.close();
    }
  }
  stop() {
    this.#stopped = true;
    for (const observer of this.#observers) observer.close();
    this.#observers.clear();
  }
}
