import type { ConversationTurn } from "./mailbox.js";
import type { JoiAttachmentContext, JoiAttachmentSummary } from "../joi/joi-attachment-context.js";
import type {
  ChatCommand,
  ChatConclusionDto,
  ChatGroup,
  ChatManagement,
  ChatMessage,
  ChatTaskDetail,
  DesktopChatDto,
} from "../../../shared/desktop-chat.js";
import type { Workbench } from "../../domain/workbench/workbench.js";

export type ChatDecision =
  | { kind: "createGroup"; groupTitle: string; scope: string; partnerIds: string[]; directory?: string }
  | { kind: "reply"; text: string }
  | { kind: "task"; taskTitle: string; workbenchId?: string; deliverables?: NonNullable<ChatMessage["deliverables"]> }
  | { kind: "ask"; text: string; options: string[]; taskTitle?: string; workbenchId?: string }
  | { kind: "choose"; text: string };

export interface ChatModel {
  /** Only an affirmative absence of available sources returns null. */
  decide(
    input: {
      message: string;
      intent: ChatCommand["intent"] | "TITLE" | "GROUP_TITLE";
      attachments?: Pick<JoiAttachmentContext, "promptAddendum" | "images">;
      groups: Pick<ChatGroup, "workbenchId" | "name" | "scopeSummary">[];
      members: { partnerId: string; displayName: string; role: string }[];
      scene?: { id: string; title: string; partnerIds: string[] };
      reports?: { group: string; title?: string; summary: string; completedAt: string }[];
      history: { input: string; reply: string }[];
    },
    signal?: AbortSignal,
  ): Promise<ChatDecision | null>;
}

export interface GroupDirectory { rootPath: string; displayName: string }

export interface ChatRecord {
  command: ChatCommand;
  message: ChatMessage;
  group?: { workbench: Workbench; partnerIds: string[]; directory?: GroupDirectory; directoryHint?: string; alias?: { display?: string } };
}

export interface ChatDispatch {
  mailJobId?: string;
  command: ChatCommand;
  message: Omit<ChatMessage, "kind" | "goalId">;
  siblings?: { goalId: string; body: string; title?: string }[];
}
export interface GroupContext {
  mailReplies?: { id: string; from: string; body: string; round: number }[];
  mailRequest?: { from: string; count: number; external?: boolean; conversation?: ConversationTurn[] };
  sharedRequest?: string;
  members: { partnerId: string; name: string; role: string; status: string }[];
  selectedPartnerId?: string;
  mentions: { sourceRevision: number; partnerId: string; workId?: string; received: boolean }[];
}
export interface PendingTitle {
  subject: "task" | "group";
  id: string;
  requestId: string;
  message: string;
}
export interface DesktopOverviewReader {
  loadDesktopChat(): Promise<DesktopChatDto>;
  invalidateDesktopChat(): void;
}

export interface DesktopChatStore {
  read(view?: "groups" | "routing"): DesktopChatDto;
  task(goalId: string, cards?: number): ChatTaskDetail;
  conclusion(goalId: string, workResultId: string): ChatConclusionDto;
  draftFiles(ids: string[]): JoiAttachmentSummary[];
  find(command: ChatCommand): ChatMessage | undefined;
  question(id: string): { command: ChatCommand; message: ChatMessage } | undefined;
  save(record: ChatRecord): ChatMessage;
  pendingTitles(): PendingTitle[];
  title(source: PendingTitle, title: string): void;
  isHostArchived(workbenchId: string, goalId: string): boolean;
  manage(change: ChatManagement, now: string): void;
}
