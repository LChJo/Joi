import type { JoiAttachmentContext, JoiAttachmentSummary } from "../joi/joi-attachment-context.js";
import type { MailboxDto, MailCommand, MailReason } from "../../../shared/mailbox.js";

export interface ConversationTurn {
  input: string;
  reply?: string;
  pending?: boolean;
  relation?: "parent" | "root";
}

export interface IncomingRequest {
  conversation?: ConversationTurn[];
  id: string;
  from: string;
  owner: string;
  host: string;
  subject: string;
  body: string;
  files: string[];
  origin?: string;
  external?: boolean;
  previousDeferral?: "dependency" | "conflict";
}
export interface MailBatch {
  attachments?: Pick<JoiAttachmentContext, "promptAddendum" | "images">;
  owner: string;
  requests: IncomingRequest[];
  groups?: { id: string; name: string; roles?: string[] }[];
  active: { host: string; title: string; status: string }[];
  completed?: { host: string; title: string; status: string }[];
}
export type MailDecision = { ids: string[] } & (
  | { title: string; host?: string }
  | { reply: string }
  | { defer: "dependency" | "conflict" }
);
export interface MailComposition {
  requests: Pick<IncomingRequest, "subject" | "body" | "conversation">[];
  result: string;
}
export interface MailPlanner {
  compose?(input: MailComposition, signal?: AbortSignal): Promise<string>;
  plan(batch: MailBatch, signal?: AbortSignal): Promise<MailDecision[]>;
}

export interface MailDispatch {
  id: string;
  host: string;
  title: string;
  text: string;
  attachmentIds: string[];
}
export interface MailStore {
  files(id: string): JoiAttachmentSummary[];
  read(owner: string): MailboxDto;
  write(command: MailCommand, now: string): void;
  due(now: string): string[];
  check(owner: string, now: string, catchUp?: boolean): MailBatch | undefined;
  schedule(input: { jobId: string; ids: string[]; host: string; title: string }, now: string): void;
  answer(id: string, body: string, now: string): void;
  defer(ids: string[], reason: MailReason): void;
  expire(now: string): void;
  outbox(now: string, jobs?: string[]): { dispatch: MailDispatch[]; deliver: string[] };
  fail(id: string, reason: "dispatch" | "delivery", retryAt: string): void;
  composition(id: string): MailComposition | undefined;
  deliver(id: string, now: string, summary?: string): void;
}
