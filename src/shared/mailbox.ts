export const JOI_MAILBOX = "joi";
export const MAX_MAIL_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export interface MailAttachment {
  filename: string;
  size: number;
}
export const MAIL_CHECK_MS = 33_000;
export const MAIL_HIDE_MS = 300_000;

export type MailSignal = "pending" | "running" | "done";
export type MailPhase = MailSignal | "read";
export type MailReason =
  | "dependency"
  | "conflict"
  | "planning"
  | "model"
  | "archived"
  | "members"
  | "missing"
  | "dispatch"
  | "delivery";
export type MailFolder = "inbox" | "sent" | "drafts" | "archived";

export interface MailDraft {
  id: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  replyTo?: string;
  attachmentIds?: string[];
}
export type MailSend = MailDraft & {
  action: "send";
  origin?: { goalId?: string; newTask?: true };
};
export type MailCommand =
  | MailSend
  | (MailDraft & { action: "draft" })
  | { action: "archive"; id: string; owner: string; archived: boolean }
  | { action: "read" | "discard" | "open" | "keep" | "hide" | "retry"; id: string; owner: string };

export interface MailTask {
  channel?: "feishu" | "web";
  external?: string;
  goalId: string;
  workbenchId: string;
  owner: string;
  from: string;
  title: string;
  sourceIds: string[];
  replyId?: string;
  kept: boolean;
  hidden: boolean;
  hideAt?: string;
  version: number;
  unavailable?: boolean;
  deliveryFailed?: boolean;
}
export type MailEditableDraft = Omit<MailDraft, "attachmentIds"> & {
  attachments?: (MailAttachment & { attachmentId: string })[];
};
export interface MailLetter extends Omit<MailDraft, "replyTo" | "attachmentIds"> {
  attachments?: MailAttachment[];
  at: string;
  archived: boolean;
  channel?: "feishu" | "web";
  phase: MailPhase;
  failed?: boolean;
  reason?: MailReason;
  external?: string;
  sourceIds: string[];
  replyIds: string[];
  files: string[];
  task?: MailTask;
}
export interface MailboxDto {
  owner: string;
  nextCheckAt?: string;
  letters: MailLetter[];
  drafts: (MailEditableDraft & { at: string })[];
}

/** Lightweight timeline projection. Full public messages are read from their owner's mailbox. */
export interface MailCard {
  id: string;
  from: string;
  to: string;
  at: string;
  goalId?: string;
  phase: MailPhase;
  preview: string;
  replies: { id: string; preview: string }[];
}
export interface MailOverview {
  revision?: number;
  signals: Record<string, MailSignal>;
  cards: MailCard[];
}
