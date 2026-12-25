import type { MailAttachment } from "./mailbox.js";

export type LetterRecipient = { kind: "joi" } | { kind: "group"; id: string };
export type LetterAddress = LetterRecipient & { name: string; avatars?: string[] };
export type LetterState = "queued" | "processing" | "waiting" | "replied" | "failed";

export interface NewLetter {
  recipient: LetterRecipient;
  subject: string;
  body: string;
  notify?: "webhook";
}
export interface LetterSummary {
  id: string;
  subject: string;
  recipient: LetterRecipient;
  recipientName: string;
  acceptedAt: string;
  state: LetterState;
  unread: boolean;
  handler?: string;
  source?: "feishu";
  sourceBot?: string;
}
export interface LetterDetail extends LetterSummary {
  attachments?: MailAttachment[];
  body: string;
  reply?: string;
  code?: string;
}
export type LetterEvent = { id: string; eventId: string } & (
  | { type: "heartbeat"; state: "queued" | "processing" | "waiting"; handler?: string }
  | { type: "reply"; state: "replied"; from: LetterRecipient; body: string }
  | { type: "failed"; state: "failed"; code: string; message: string }
);
export interface LetterKey {
  id: string;
  name: string;
  tail: string;
  active: boolean;
  createdAt: string;
  usedAt?: string;
  webhook?: string;
  failedHooks: number;
  copyReady?: boolean;
}
export interface IssuedLetterKey {
  key: LetterKey;
  secret: string;
  signingKey?: string;
}
export type KeyAction = "disable" | "enable" | "revoke" | "retry" | "stop";
export type KeyCommand =
  | { action: "create"; name: string; webhook?: string }
  | { action: "rotate" | "copy" | KeyAction; id: string }
  | { action: "webhook"; id: string; webhook: string };
