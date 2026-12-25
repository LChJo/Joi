import type {
  IssuedLetterKey,
  LetterEvent,
  KeyAction,
  LetterAddress,
  LetterDetail,
  LetterKey,
  LetterSummary,
  NewLetter,
} from "../../../shared/letters.js";

export interface LetterUpload {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export const WRITER_SESSION_SECONDS = 48 * 60 * 60;

export interface LetterStore {
  startSession(keyId: string): { id: string; token: string; tail: string };
  session(id: string, token: string, renew?: boolean): { key: string; tail: string } | undefined;
  endSession(token: string): void;
  attachment(keyId: string, id: string, index: number): string | undefined;
  acceptWithFiles(
    keyId: string,
    requestId: string,
    letter: NewLetter,
    uploads: LetterUpload[],
  ): Promise<{ id: string; state: "queued" }>;
  keys(): LetterKey[];
  encryptedKey(id: string): Uint8Array;
  revision(): number;
  issue(input: { name: string; webhook?: string; replace?: string }): Promise<IssuedLetterKey>;
  change(id: string, action: KeyAction): void;
  webhook(id: string, address: string): Promise<{ signingKey?: string }>;
  authenticate(secret: string): string | undefined;
  active(keyId: string): boolean;
  recipients(): LetterAddress[];
  accept(keyId: string, requestId: string, letter: NewLetter): { id: string; state: "queued" };
  recent(keyId: string): LetterSummary[];
  read(keyId: string, id: string): LetterDetail | undefined;
  markRead(keyId: string, id: string): void;
}

export interface HookTicket {
  id: string;
  keyId: string;
  version: number;
  terminal: boolean;
}
export interface HookDelivery {
  url: string;
  signingKey: string;
  timestamp: string;
  event: LetterEvent;
}
export interface LetterCallback {
  send(message: HookDelivery, signal: AbortSignal): Promise<void>;
}
export interface LetterOutbox {
  due(now: string): HookTicket[];
  prepare(ticket: HookTicket, now: number): Promise<HookDelivery | undefined>;
  settle(ticket: HookTicket, terminal: boolean, success: boolean, next: string): void;
}
