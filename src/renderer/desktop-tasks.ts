import { conclusionPreview } from "../shared/desktop-chat";
import type { ChatAssignment, ChatGoal, ChatGroup, ChatReport, DesktopChatDto } from "../shared/desktop-chat";
import type { ConversationSummaryDto } from "../shared/conversations";
import type { JoiAttachmentDto, JoiGoalCardDto, JoiHomeFeedDto, JoiSnapshotDto, PartnerDto } from "../shared/joi";
import type { UserQuestionDto } from "../shared/user-questions";
import { currentLocale, t } from "./i18n";

// Keep joiners and other formatting characters intact when they accompany visible text.
export function visibleMessageText(text: string | undefined) {
  return text && /[^\s\p{Default_Ignorable_Code_Point}]/u.test(text) ? text : "";
}

export function workTitlePreview(title: string) {
  const line = title.trim().replace(/\s+/gu, " ");
  if (line.length <= 36) return line;
  const topic = /「[^」]+」|“[^”]+”|《[^》]+》/u.exec(line)?.[0];
  const excerpt = topic ?? line;
  return excerpt.length <= 36 ? excerpt : Array.from(excerpt).slice(0, 35).join("") + "…";
}

export type ChatStatus =
  | "wait"
  | "done"
  | "running"
  | "preparing"
  | "stopped"
  | "failed"
  | "queued"
  | "scheduled"
  | "waitRetry"
  | "unknown"
  | "gaps"
  | "paused";
export type GroupTool = "goal" | "goals" | "workspace" | "info" | "requirements";
export type DeskPage =
  | "connect"
  | "chat"
  | "create"
  | "agents"
  | "connections"
  | "models"
  | "automations"
  | "statistics"
  | "archive"
  | "settings"
  | "version";
export type Drawer =
  | { type: "default" | "closed" | "activity" | GroupTool | "context" | "evolution" | "invite" }
  | { type: "member" | "conclusion"; assignment: ChatAssignment }
  | { type: "reply"; requestId: string; body: string }
  | { type: "report"; task: DeskTask; report: ChatReport };
export interface DeskTask {
  key: string;
  group: ChatGroup;
  title: string;
  summary: string;
  state: ChatStatus;
  live?: boolean;
  updatedAt: string;
  createdAt: string;
  archived: boolean;
  participantIds: string[];
  reports: ChatReport[];
  mail?: ChatGoal["mail"];
  routine?: ChatGoal["routine"];
  goal?: JoiGoalCardDto;
  conversation?: ConversationSummaryDto;
}
export interface DeskData {
  chat: DesktopChatDto;
  feed: JoiHomeFeedDto;
  snapshot: JoiSnapshotDto;
  conversations: ConversationSummaryDto[];
  legacy: boolean;
}
export interface DraftUpload {
  key: string;
  source: File | string;
  filename: string;
  uploading: boolean;
}
export interface Draft {
  text: string;
  files: ((JoiAttachmentDto & { key: string }) | DraftUpload)[];
  mention?: string;
  mentionWork?: string;
  mailTo?: string;
  to?: string;
  onlyChat?: boolean;
  scene?: string;
  newTask?: boolean;
}
export function draftFileSize(files: Draft["files"]): number {
  return files.reduce((size, file) => size + ("size" in file ? file.size : typeof file.source === "string" ? 0 : file.source.size), 0);
}

export const emptyDraft: Draft = { text: "", files: [] };
const pendingStates = ["queued", "scheduled", "waitRetry"] as const;
const workingStates = ["running", "preparing", ...pendingStates] as const;
const isWorking = (status: ChatStatus) => workingStates.some(state => state === status);
export const pendingTask = (task: DeskTask) => pendingStates.some(state => state === task.state);
export const activeTask = (task: DeskTask) => isWorking(task.state);
export function activeSections(tasks: DeskTask[]) {
  return workingStates
    .map((state) => ({
      state,
      title: t(`desk.${state}`),
      countLabel: ({
        running: "desk.progress", preparing: "desk.preparingCount", queued: "desk.queuedCount", scheduled: "desk.scheduledCount",
        waitRetry: "desk.retryCount",
      } as const)[state],
      items: tasks.filter((task) => task.state === state),
    }))
    .filter((section) => section.items.length > 0);
}
export const completedTask = (task: DeskTask) => task.state === "done" || task.state === "gaps";
export const hasQuestion = (task: DeskTask) => task.state === "wait";

export function goalRetryAt({ lifecycle, recovery, updatedAt, work }: JoiGoalCardDto) {
  if (work.waitingReasons?.length) return;
  if (lifecycle && lifecycle.executionState !== "QUEUED" && lifecycle.executionState !== "SCHEDULED") return;
  const retry = lifecycle ? lifecycle.nextActionAt : recovery?.phase === "WAITING_RETRY" ? recovery.retryAt : undefined;
  // The host's observation and retry deadline share a clock even when the viewer's clock differs.
  return retry && Date.parse(retry) > Date.parse(lifecycle?.observedAt ?? updatedAt) ? retry : undefined;
}

export function goalState(goal: JoiGoalCardDto): ChatStatus {
  if (goal.questions?.some((q) => q.status === "ACTIVE")) return "wait";
  if (goal.lifecycle?.policyClass === "PAUSED") return "paused";
  switch (goal.status) {
    case "COMPLETED":
      return "done";
    case "COMPLETED_WITH_GAPS":
      return "gaps";
    case "NEEDS_ATTENTION":
      return "wait";
    case "FAILED":
      return "failed";
    case "CANCELED":
      return "stopped";
    default:
      if (goalRetryAt(goal)) return "waitRetry";
      if (goal.lifecycle?.executionState === "SCHEDULED") return "scheduled";
      if (goal.lifecycle?.executionState === "QUEUED" || (!goal.lifecycle && goal.recovery)) return "queued";
      // A planned dependency counts as resourceWaiting even before a worker requests resources.
      if (!goal.lifecycle && !goal.work.executing && goal.work.resourceWaiting && (goal.status === "RUNNING" || goal.work.waitingReasons?.length))
        return "queued";
      if (!goal.work.executing && (goal.status === "ARRANGING" || goal.status === "ARRANGED")) return "preparing";
      return "running";
  }
}

export function showsProgress(work: ChatAssignment) {
  return work.status !== "PLANNED" && work.status !== "READY" && !!(work.partnerId ?? work.agentId);
}

export function memberQuestionOwner(goalId: string, jobs: ChatAssignment[], question: UserQuestionDto) {
  if (
    question.scope.kind !== "GOAL" ||
    question.scope.id !== goalId ||
    question.status !== "ACTIVE" ||
    question.kind === "CONFIRM" ||
    question.explicitApproval ||
    question.delivery === "INTERRUPTED"
  )
    return;
  return jobs.find(
    (work) =>
      showsProgress(work) &&
      work.pendingQuestion?.id === question.questionId &&
      work.pendingQuestion.version === question.version,
  );
}

export function assignmentState(work: ChatAssignment): ChatStatus {
  if (work.phase?.endsWith("QUEUED")) return "queued";
  switch (work.status) {
    case "COMPLETED":
      return "done";
    case "CANCELED":
      return "stopped";
    case "FAILED":
      return "failed";
    case "RUNNING":
      return "running";
    case "PLANNED":
    case "READY":
      return "preparing";
    case "WAITING":
    case "WAITING_AUTH":
    case "WAITING_INPUT":
      return "wait";
    default:
      return "unknown";
  }
}

export function concise(text: string) {
  return text
    .replace(/^[\s#>*_~-]+/u, "")
    .replace(/[\r\n]+/gu, " ")
    .trim();
}
export function deskTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const today = now.toDateString() === date.toDateString();
  now.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return t("desk.yesterday");
  return date.toLocaleString(
    currentLocale(),
    today ? { hour: "2-digit", minute: "2-digit", hour12: false } : { month: "numeric", day: "numeric" },
  );
}

export function groupPurpose(group: ChatGroup) {
  const scope = group.scopeSummary.trim();
  return scope === group.name.trim() || scope === group.fullName?.trim() ? "" : scope;
}
export function suggestedDirectory(group: ChatGroup) {
  if (group.workspace?.kind !== "BOUND" && group.directoryHint) return t("desk.confirmDirectory", { name: group.directoryHint });
  return undefined;
}

export function groupMembers(group: ChatGroup, partners: PartnerDto[]) {
  return group.partnerIds.flatMap((id) => partners.find((p) => p.partnerId === id) ?? []);
}

export const taskOrderKey = (item: DeskTask) => item.conversation?.conversationId ?? item.key;

export function taskRequestText(task: DeskTask, original: string) {
  const name = task.routine?.name;
  return name && original.startsWith(name + "：") ? original.slice(name.length + 1) : original;
}

export function goalTabTitle(goal: JoiGoalCardDto, info?: ChatGoal) {
  if (info?.title !== undefined) return info.title;
  if (info?.routine) return info.routine.name ?? t("desk.scheduledTask");
  const title = goal.title.trim();
  return info?.titlePending || title.length > 32 || !title ? t("desk.newTask") : title;
}

export type ScheduleGoal = Pick<JoiGoalCardDto, "goalId" | "title" | "workbench">;

export function scheduleGoals(tasks: DeskTask[]): ScheduleGoal[] {
  return tasks.flatMap(task => task.goal && !task.archived && !task.group.archived
    ? [{ goalId: task.goal.goalId, workbench: task.goal.workbench, title: task.title }] : []).reverse();
}

export function taskList(data: DeskData, locale = currentLocale(), liveGoals?: ReadonlySet<string>): DeskTask[] {
  const groups = new Map(data.chat.groups.map((item) => [item.workbenchId, item]));
  const meta = new Map(data.chat.goals.map((item) => [item.goalId, item]));
  const results = new Map<string, ChatReport[]>();
  for (const report of data.chat.reports) {
    const bucket = results.get(report.goalId) ?? [];
    bucket.push(report);
    results.set(report.goalId, bucket);
  }
  const tasks: DeskTask[] = [];
  for (const goal of data.feed.goals) {
    const group = groups.get(goal.workbench.workbenchId);
    if (!group) continue;
    const info = meta.get(goal.goalId);
    const reports = results.get(goal.goalId) ?? [];
    const durable = goalState(goal);
    const live = liveGoals?.has(goal.goalId) && isWorking(durable) &&
      (!goal.work.resourceWaiting || goal.lifecycle?.executionState === "EXECUTING");
    const state = live ? "running" : durable;
    if (!reports.length && (state === "done" || state === "gaps") && goal.completionSummary) {
      reports.push({
        goalId: goal.goalId,
        resultId: goal.resultId ?? "",
        summary: conclusionPreview(goal.completionSummary),
        completedAt: goal.completedAt ?? goal.updatedAt,
        status: state === "done" ? "COMPLETED" : "COMPLETED_WITH_GAPS",
        version: 1,
      });
    }
    tasks.push({
      key: "goal:" + goal.goalId,
      goal,
      group,
      reports,
      state,
      ...(live ? { live: true } : {}),
      participantIds: info?.partnerIds ?? [],
      ...(info?.mail ? { mail: info.mail } : {}),
      ...(info?.routine ? { routine: info.routine } : {}),
      title: goalTabTitle(goal, info),
      summary: conclusionPreview(goal.completionSummary ?? goal.clarification?.prompt ?? ""),
      updatedAt: goal.updatedAt,
      createdAt: info?.createdAt ?? goal.updatedAt,
      archived: !!goal.archivedAt || !!info?.archived,
    });
  }
  for (const conversation of data.conversations) {
    const group = groups.get(conversation.workbenchId);
    if (!group) continue;
    tasks.push({
      key: "conversation:" + conversation.conversationId,
      conversation,
      group,
      reports: [],
      state: conversation.canArchive === false ? "running" : "done",
      title: conversation.title || t("desk.newChat"),
      summary: "",
      createdAt: conversation.updatedAt,
      updatedAt: conversation.updatedAt,
      archived: !!conversation.archivedAt,
      participantIds: [],
    });
  }
  const counts = new Map<string, number>();
  for (const task of tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key))) {
    const key = JSON.stringify([task.group.workbenchId, task.title]);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > 1) task.title += " · " + count.toLocaleString(locale);
  }
  return tasks;
}
