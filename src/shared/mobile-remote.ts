import type { ChatCommand, ChatManagement } from "./desktop-chat.js";
import type { InterjectionTarget } from "./joi.js";
import type { MailCommand, MailFolder } from "./mailbox.js";
import type { AutomationTarget, CreateAutomationInput } from "./automation.js";

type ChatInput = Omit<ChatCommand, "directory" | "directorySelectionId">;
type GroupChange = Pick<ChatManagement, "workbenchId" | "goalId" | "name" | "partnerIds"> & { action: Exclude<ChatManagement["action"], "delete"> };
type Schedule = Omit<CreateAutomationInput, "preferredPartnerId" | "target" | "frequency"> & {
  workbenchId: string;
  target: Exclude<AutomationTarget, { kind: "NEW_GOAL" }>;
  frequency?: CreateAutomationInput["frequency"];
};
export interface MobileUpload {
  kind: "mobile.upload";
  uploadId: string;
  filename: string;
  mimeType: string;
  purpose: "chat" | "mail" | "profile";
  total: number;
  offset: number;
  data: string;
}

export type MobileCommand = { requestId: string } & (
  | { kind: "mobile.overview"; revision?: string; cards?: number }
  | { kind: "mobile.task"; goalId: string; revision?: string; cards?: number }
  | { kind: "mobile.requirements.list"; goalId: string }
  | { kind: "mobile.requirements.move"; goalId: string; sequence: number }
  | { kind: "mobile.profile.save"; workbenchId: string; name: string; scopeSummary: string; profileAttachmentIds?: string[] }
  | { kind: "mobile.conclusion"; goalId: string; workResultId: string }
  | { kind: "mobile.partner"; goalId: string; agentId: string; runId?: string; cursor?: string }
  | { kind: "mobile.send"; command: ChatInput }
  | { kind: "mobile.manage"; change: GroupChange }
  | { kind: "mobile.continue"; mode: "interject" | "retry" | "paused"; goalId: string; text: string; idempotencyKey: string; target?: InterjectionTarget; attachmentIds?: string[] }
  | { kind: "mobile.mail.list"; owner?: string; folder: MailFolder; query?: string; cursor?: string; revision?: string }
  | { kind: "mobile.mail.get"; owner: string; id: string; draft?: boolean; revision?: string }
  | { kind: "mobile.mail.write"; command: MailCommand }
  | MobileUpload
  | { kind: "mobile.routine.list" }
  | { kind: "mobile.routine.prompt"; routineId: string }
  | { kind: "mobile.routine.toggle"; routineId: string; enabled: boolean; idempotencyKey: string }
  | { kind: "mobile.routine.save"; routineId?: string; plan: Schedule; idempotencyKey: string }
);

type Check = (input: unknown) => boolean;
const string: Check = value => typeof value === "string";
const id: Check = value => typeof value === "string" && !!value.trim();
const bool: Check = value => typeof value === "boolean";
const uint: Check = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const positive: Check = value => uint(value) && value !== 0;
const array = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const optional = (check: Check): Check => value => value === undefined || check(value);
const oneOf = (...choices: string[]): Check => value => typeof value === "string" && choices.includes(value);
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function shape(fields: Record<string, Check>): Check {
  return value => record(value) && Object.keys(value).every(k => Object.hasOwn(fields, k))
    && Object.entries(fields).every(([k, check]) => check(Object.hasOwn(value, k) ? value[k] : undefined));
}

const ids = optional(array(id));
const chat = shape({
  requestId: id, intent: oneOf("CREATE", "CHAT", "AUTO", "TASK", "ANSWER"), text: string,
  workbenchId: optional(id), fromGroup: optional(id), fromGoal: optional(id), partnerIds: ids,
  attachmentIds: ids, questionId: optional(id), version: optional(positive), scene: optional(id), onlyChat: optional(bool),
});
const change = shape({
  action: oneOf("rename", "invite", "members", "archive", "restore"), workbenchId: id,
  goalId: optional(id), name: optional(id), partnerIds: ids,
});
function mail(value: unknown) {
  if (!record(value)) return false;
  const letter = { id, from: id, to: string, subject: string, body: string, replyTo: optional(id), attachmentIds: ids };
  switch (value.action) {
    case "draft": return shape({ action: id, ...letter })(value);
    case "send": return shape({ action: id, ...letter, to: id, origin: optional(shape({ goalId: optional(id) })) })(value);
    case "archive": return shape({ action: id, id, owner: id, archived: bool })(value);
    default: return shape({ action: oneOf("read", "open", "keep", "hide", "retry", "discard"), id, owner: id })(value);
  }
}
const schedule = shape({
  name: id, prompt: id, workbenchId: id, from: optional(id), to: optional(id),
  target: t => shape({ kind: oneOf("DEFAULT_CONTINUATION") })(t) || shape({ kind: oneOf("GOAL_CONTINUATION"), goalId: id })(t),
  frequency: optional(value => shape({
    kind: oneOf("calendar"), unit: oneOf("day","week","month"),
    daysOfWeek: optional(array(uint)), daysOfMonth: optional(array(positive)),
    daySchedule: day => shape({ kind: oneOf("times"), times: array(id) })(day)
      || shape({ kind: oneOf("window"), start: id, end: id, everyMinutes: positive })(day),
  })(value) || shape({ kind: oneOf("once"), at: id })(value) || shape({ kind: oneOf("interval"), hours: positive })(value)),
});
const paging = { cards: optional(positive), revision: optional(id) };
const mobileChecks: Record<MobileCommand["kind"], Record<string, Check>> = {
  "mobile.overview": paging,
  "mobile.task": { ...paging, goalId: id },
  "mobile.requirements.list": { goalId: id },
  "mobile.requirements.move": { goalId: id, sequence: positive },
  "mobile.profile.save": { workbenchId: id, name: id, scopeSummary: string, profileAttachmentIds: ids },
  "mobile.conclusion": { goalId: id, workResultId: id },
  "mobile.partner": { goalId: id, agentId: id, runId: optional(id), cursor: optional(id) },
  "mobile.send": { command: chat },
  "mobile.manage": { change },
  "mobile.continue": { goalId: id, mode: oneOf("interject","retry","paused"), text: id, idempotencyKey: id,
    target: optional(shape({ partnerId: id, workId: optional(id), runId: optional(id) })), attachmentIds: ids },
  "mobile.mail.list": { owner: optional(id), folder: oneOf("inbox","sent","drafts","archived"), query: optional(string), cursor: optional(id), revision: optional(id) },
  "mobile.mail.get": { owner: id, id, draft: optional(bool), revision: optional(id) },
  "mobile.mail.write": { command: mail },
  "mobile.upload": { uploadId: id, filename: id, mimeType: id, purpose: oneOf("chat","mail","profile"), total: uint, offset: uint, data: string },
  "mobile.routine.list": {},
  "mobile.routine.prompt": { routineId: id },
  "mobile.routine.toggle": { routineId: id, enabled: bool, idempotencyKey: id },
  "mobile.routine.save": { routineId: optional(id), idempotencyKey: id, plan: schedule },
};

/** Only paired native devices receive this capability. Fields outside the public contracts stay local. */
export function isMobileCommand(value: unknown): value is MobileCommand {
  if (!record(value) || typeof value.kind !== "string" || !Object.hasOwn(mobileChecks, value.kind)) return false;
  return shape({ kind: id, requestId: id, ...mobileChecks[value.kind as MobileCommand["kind"]] })(value);
}
