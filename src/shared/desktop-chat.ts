import { imageLabels } from "./message-images.js";
import type { MailOverview, MailTask } from "./mailbox.js";
import type { GoalReplyHistoryEntry, JoiAttachmentDto, WorkbenchDto, WorkbenchWorkspaceDto } from "./joi.js";
import type { GoalResultSummaryDto } from "./goal-results.js";

export interface ChatGroup extends WorkbenchDto {
  profileAttachments?: JoiAttachmentDto[];
  fullName?: string;
  taskCount?: number;
  partnerIds: string[];
  archived: boolean;
  directoryHint?: string;
  workspace?: WorkbenchWorkspaceDto;
}

export interface GroupDirectoryChoice {
  selectionId: string;
  displayName: string;
}

export interface ChatCommand {
  intent: "CREATE" | "CHAT" | "AUTO" | "TASK" | "ANSWER";
  requestId: string;
  text: string;
  workbenchId?: string;
  fromGroup?: string;
  fromGoal?: string;
  partnerIds?: string[];
  directory?: string;
  directorySelectionId?: string;
  attachmentIds?: string[];
  questionId?: string;
  version?: number;
  scene?: string;
  onlyChat?: boolean;
}

export interface ChatMessage {
  files?: string[];
  kind: "created" | "dispatched" | "reply" | "ask" | "choose";
  requestId: string;
  createdAt: string;
  input: string;
  reply?: string;
  local?: boolean;
  workbenchId?: string;
  fromGroup?: string;
  fromGoal?: string;
  goalId?: string;
  goalIds?: string[];
  deliverables?: { taskTitle: string; excerpt: string }[];
  title?: string;
  options?: string[];
  version?: number;
  answered?: boolean;
  questionId?: string;
}

export interface GroupProfileChange {
  scopeSummary?: string;
  profileAttachmentIds?: string[];
}

export interface ChatManagement extends GroupProfileChange {
  action: "rename" | "invite" | "members" | "archive" | "restore" | "delete";
  workbenchId: string;
  goalId?: string;
  name?: string;
  partnerIds?: string[];
}

export interface ChatGoal {
  mail?: MailTask;
  goalId: string;
  workbenchId: string;
  createdAt: string;
  title?: string;
  titlePending?: true;
  /** Only the creating run identifies a scheduled topic. A later scheduled continuation keeps its original author. */
  routine?: { name?: string };
  archived: boolean;
  hostArchived?: boolean;
  partnerIds: string[];
}

export interface ReportBreakdown {
  title: string;
  metric: string;
  rows: { label: string; value: number }[];
}

/** Only an intact two-column count table supports a proportional preview. */
export function reportBreakdown(text: string): ReportBreakdown | undefined {
  const lines = text.trim().split(/\r?\n/u).map(s => s.trim()).filter(Boolean);
  const index = lines.findIndex(s => s.startsWith("|"));
  if (index < 0 || index > 1 || !/^\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|$/u.test(lines[index + 1] ?? "")) return;
  const header = /^\|[^|]+\|\s*(票数|票|人数|数量|次数|份数|项数|votes?|count|responses|people)\s*\|$/iu.exec(lines[index] ?? "");
  if (!header?.[1]) return;
  const rows: ReportBreakdown["rows"] = [];
  const labels = new Set<string>();
  for (const line of lines.slice(index + 2)) {
    const match = /^\|([^|]+)\|\s*(\d+)\s*\|$/u.exec(line);
    const label = match?.[1]?.trim();
    const value = Number(match?.[2]);
    if (!label || !Number.isSafeInteger(value) || labels.has(label) || /^(?:合计|总计|总数|total)$/iu.test(label)) return;
    labels.add(label);
    rows.push({ label, value });
  }
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  if (rows.length < 2 || total === 0 || !Number.isSafeInteger(total)) return;
  return { title: index ? conclusionPreview(lines[0] ?? "") : "", metric: header[1], rows };
}

export interface ChatReport extends GoalResultSummaryDto {
  breakdown?: ReportBreakdown;
  previewImages?: { alt: string; path: string }[];
  contributions?: { workResultId?: string; partnerId: string; name: string; title: string; summary: string }[];
  hasFiles?: boolean;
  goalId: string;
  summary: string;
  version: number;
}

export interface DesktopChatDto {
  mail?: MailOverview;
  groups: ChatGroup[];
  goals: ChatGoal[];
  messages: ChatMessage[];
  reports: ChatReport[];
}

export interface ChatConclusionDto {
  goalId: string;
  workId: string;
  runId: string;
  workResultId: string;
  body: string;
}

export interface ChatAssignment {
  workId: string;
  title: string;
  partnerId?: string;
  name?: string;
  agentId?: string;
  runId?: string;
  startedAt?: string;
  layer?: number;
  dependencies: string[];
  status: string;
  phase?: string;
  tool?: string;
  workResultId?: string;
  latest: string[];
  latestSequences?: number[];
  pendingQuestion?: { id: string; version: number };
  result?: string;
  createdAt: string;
  updatedAt: string;
}

export const CHAT_CARD_PAGE = 100;

export interface ChatTaskDetail {
  mailSubject?: string;
  hasEarlier?: boolean;
  goalId: string;
  original: string;
  files: string[];
  assignments: ChatAssignment[];
  continuations?: {
    id: string;
    text: string;
    at: string;
    partnerId?: string;
    files?: string[];
    requirements?: GoalReplyHistoryEntry[];
  }[];
  answers: {
    id: string;
    text: string;
    prompt?: string;
    at: string;
    workId?: string;
    runId?: string;
    delivered?: boolean;
    automatic?: boolean;
    requirements?: GoalReplyHistoryEntry[];
  }[];
}

/** Without a model, only a direct request with a supplied name can create a group from chat. */
export function groupRequest(input: string) {
  const text = input.trim().replace(/[\s。！!]+$/u, "");
  const zh =
    /^(?:请|麻烦)?(?:帮我|给我|帮忙)?(?:新建|创建|(?:建|开|拉)(?=一下|一|个|名为|叫|群|[「“"'‘]))(?:一下)?(?:一个新|个新|一个|一|个)?(?:名为|名字叫|叫)?([^，,。？?!！\n]*?)的?群(?:聊|组)?(.*)$/u.exec(
      text,
    );
  const en =
    /^(?:please\s+)?(?:create|start|make|open)\s+(?!(?:the|this|that|my|our|your)\s+)(?:a\s+)?(?:new\s+)?(.*?)\s*\bgroup\b(.*)$/iu.exec(
      text,
    );
  if (!zh && !en) return;
  const after = (zh?.[2] ?? en?.[2] ?? "").trim();
  if (
    /^(?:的|里|怎么|如何|需要|可以吗|是否|之后|能否|要不要|为什么|settings\b|permissions\b|status\b|instructions\b)/iu.test(after)
  )
    return;
  const named = /^(?:[，, ]*?(?:名字叫|叫做|叫|名为|名称为|named|called)\s*)([^，,。！？?!\n]+)/iu.exec(after)?.[1];
  const name = (named ?? zh?.[1] ?? en?.[1])?.replace(/^[「“"'‘\s]+|[」”"'’\s]+$/gu, "").trim();
  if (!name && !after) return { bare: true };
  return { bare: false, ...(name ? { name } : {}) };
}

export function localGroupMember(activeIds: string[]) {
  return (
    activeIds.find((id) => id === "scenario_starter_lime" || id.startsWith("scenario_starter_lime_replacement")) ?? activeIds[0]
  );
}

export function conclusionPreview(raw: string) {
  const text = imageLabels(raw);
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() && !/^\s*(?:#{1,6} |```|\|[\s:|-]+\|)/u.test(line));
  const preview = (lines.join(" ").trim() || text)
    .replace(/!?\[([^\]]*)\]\([^)]+\)/gu, "$1")
    .replace(/(?:\*\*|__|`|^#+\s*|^[-*+]\s+)/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (preview.length <= 140) return preview;
  const sentence = /^(.+?[。！？]|.+?[.!?](?=\s))/u.exec(preview.slice(0, 140))?.[1];
  return sentence ?? Array.from(preview).slice(0, 137).join("") + "…";
}
