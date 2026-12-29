import { CHAT_CARD_PAGE, type ChatGoal, type ChatReport, type DesktopChatDto } from "../../../shared/desktop-chat.js";
import type { MobileCommand } from "../../../shared/mobile-remote.js";
import { portraitRoleFor, starterRoleFor, starterScenes } from "../../../shared/starter-scenes.js";
import type { GoalInterjectionsPageDto } from "../../../shared/joi.js";
import type { DesktopChatService } from "../joi/desktop-chat-service.js";
import type { MailboxService } from "../joi/mailbox-service.js";
import type { JoiInboxService } from "../joi/joi-inbox-service.js";
import type { JoiHomeFeedService } from "../joi/joi-home-feed-service.js";
import type { DesktopOverviewReader } from "../ports/desktop-chat.js";
import type { JoiAttachmentPort } from "../ports/managed-file-ports.js";
import type { PartnerRegistryService } from "../partners/partner-registry-service.js";
import type { WorkbenchAgentService } from "../partners/workbench-agent-service.js";
import type { AutomationService } from "../automation/automation-service.js";
import { DomainError } from "../../domain/errors.js";
import { MobileMailbox, MobileUploads, publicOwner } from "./mobile-mail.js";

export interface MobileDependencies {
  chat: Pick<DesktopChatService, "read" | "send" | "manage" | "task" | "conclusion">;
  reader?: DesktopOverviewReader;
  partners: Pick<PartnerRegistryService, "list">;
  agents?: Pick<WorkbenchAgentService, "conversation">;
  mail: Pick<MailboxService, "read" | "write">;
  attachments: Pick<JoiAttachmentPort, "upload">;
  automation?: Pick<AutomationService, "list" | "update" | "create" | "revealPrompt">;
}
type Inbox = Partial<Pick<JoiInboxService, "listInterjections" | "interject" | "retry" | "moveReplyToExecution">>;
interface Session { uploads: MobileUploads; reads: Map<string, { revision: string; payload: string }> }

function unavailable(): never {
  throw new DomainError("remote_operation_forbidden", "This mobile operation is unavailable.");
}

function reportSummary(r: ChatReport) {
  return { goalId: r.goalId, resultId: r.resultId, version: r.version, completedAt: r.completedAt, status: r.status,
    summary: r.summary, breakdown: r.breakdown, hasFiles: r.hasFiles, contributions: r.contributions };
}
function goalSummary(g: ChatGoal) {
  return !g.mail ? g : { ...g, mail: { ...g.mail, from: publicOwner(g.mail.from) } };
}

export class MobileCommandService {
  private serial = 0;
  private readonly sessions = new Map<string, Session>();
  constructor(
    private readonly deps: MobileDependencies,
    private readonly inbox: Inbox,
    private readonly homeFeed: Partial<Pick<JoiHomeFeedService, "loadGoalDetail">>,
    private readonly now: () => number = Date.now,
  ) {}

  get capabilities() {
    return ["mobile.chat.v1", "mobile.mail.v1", "mobile.manage.v1", "mobile.upload.v1", "mobile.profile.v1",
      ...(this.homeFeed.loadGoalDetail && this.inbox.moveReplyToExecution ? ["mobile.requirements.v1"] : []),
      ...(this.deps.automation ? ["mobile.routine.v1"] : [])];
  }

  release(scope: string) { this.sessions.delete(scope); }

  private async snapshot(): Promise<DesktopChatDto> {
    return this.deps.reader?.loadDesktopChat() ?? this.deps.chat.read();
  }

  private async overview(cards: number) {
    const [data, partners] = await Promise.all([this.snapshot(), this.deps.partners.list()]);
    const messages = data.messages.filter(m => !m.fromGroup);
    const reports = data.reports.slice(-cards).map(reportSummary);
    const active = partners.filter(p => p.status === "ACTIVE").map(({ partnerId, displayName }) =>
      ({ partnerId, displayName, portrait: portraitRoleFor(partnerId), starter: starterRoleFor(partnerId) }));
    return {
      groups: data.groups.map(({ workbenchId, name, fullName, scopeSummary, updatedAt, partnerIds, archived, profileAttachments }) =>
        ({ workbenchId, name, fullName, scopeSummary, updatedAt, partnerIds, archived,
          profileAttachments: profileAttachments?.map(({ attachmentId, filename, size }) => ({ attachmentId, filename, size })) })),
      goals: data.goals.map(goalSummary), reports, partners: active,
      questions: data.messages.filter(m => !m.answered && (m.kind === "ask" || m.kind === "choose")),
      messages: messages.slice(-cards), hasEarlier: messages.length > cards || data.reports.length > cards,
      signals: data.mail?.signals ?? {}, mailRevision: data.mail?.revision,
      scenes: starterScenes.map(s => ({ id: s.id, title: s.title, hint: s.hint, example: s.example,
        partnerIds: s.roles.flatMap(role => active.find(p => p.starter === role)?.partnerId ?? []) })),
    };
  }

  private async task(id: string, cards: number) {
    const overview = await this.snapshot();
    const goal = overview.goals.find(g => g.goalId === id);
    if (!goal) unavailable();
    const task = this.deps.chat.task(id, cards);
    const supplements: GoalInterjectionsPageDto["items"] = [];
    let cursor: string | undefined;
    if (this.inbox.listInterjections) {
      do {
        const page = await this.inbox.listInterjections(id, { limit: Math.min(100, cards - supplements.length), ...(cursor ? { cursor } : {}) });
        supplements.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor && supplements.length < cards);
    }
    const reports = overview.reports.filter(r => r.goalId === id);
    const messages = overview.messages.filter(m => m.fromGoal === id || m.goalId === id || m.goalIds?.includes(id));
    const letters = overview.mail?.cards.filter(c => c.goalId === id) ?? [];
    return { ...task, supplements, task: goalSummary(goal),
      reports: reports.slice(-cards).map(reportSummary), messages: messages.slice(-cards), letters: letters.slice(-cards),
      hasEarlier: cursor !== undefined || task.hasEarlier === true || reports.length > cards || messages.length > cards || letters.length > cards };
  }

  private mailbox() {
    const groups = this.deps.chat.read("groups").groups.filter(g => !g.archived);
    return new MobileMailbox(this.deps.mail, new Map(groups.map(g => [g.workbenchId, g.name])));
  }

  private async origin(from: string, id: string) {
    const snapshot = await this.snapshot();
    return snapshot.mail?.cards.find(card => card.id === id && card.from === from)?.goalId;
  }

  private async routine(c: Extract<MobileCommand, { kind: `mobile.routine.${string}` }>) {
    const service = this.deps.automation;
    if (!service) unavailable();
    if (c.kind === "mobile.routine.list") {
      const items = await service.list();
      return { items: items.map(({ workbenchId, routineId, name, enabled, frequency, nextRunAt, target, lifecycle }) =>
        ({ workbenchId, routineId, name, enabled, frequency, nextRunAt, target, lifecycle })) };
    }
    if (c.kind === "mobile.routine.prompt") return service.revealPrompt(c.routineId);
    if (c.kind === "mobile.routine.toggle") {
      await service.update(c.routineId, { enabled: c.enabled }, c.idempotencyKey);
      return { changed: true };
    }
    const { workbenchId, target, frequency } = c.plan;
    const data = await this.snapshot();
    const goals = data.goals.filter(g => g.workbenchId === workbenchId && !g.archived);
    if (!data.groups.some(g => g.workbenchId === workbenchId && !g.archived) ||
        (target.kind === "DEFAULT_CONTINUATION" ? goals.length > 0 : !goals.some(g => g.goalId === target.goalId))) unavailable();
    if (c.routineId) {
      await service.update(c.routineId, { ...c.plan, ...(frequency ? { scheduleVersion: 2 as const } : {}) }, c.idempotencyKey);
      return { routineId: c.routineId, changed: true };
    }
    if (!frequency) unavailable();
    const saved = await service.create({ ...c.plan, frequency }, c.idempotencyKey);
    return { routineId: saved.routineId, changed: true };
  }

  async handle(c: MobileCommand, scope: string): Promise<unknown> {
    let session = this.sessions.get(scope);
    if (!session) {
      session = { uploads: new MobileUploads(this.deps.attachments), reads: new Map() };
      this.sessions.set(scope, session);
    }
    const { reads, uploads } = session;
    // A client revision is a hint only. Never skip a fresh authorization or ownership check.
    const read = (value: object, key: string = c.kind) => {
      const payload = JSON.stringify(value);
      const prior = reads.get(key);
      if (prior && "revision" in c && prior.revision === c.revision && payload === prior.payload)
        return { unchanged: true, revision: prior.revision };
      const revision = String(++this.serial);
      reads.set(key, { revision, payload });
      return { ...value, revision };
    };
    const changed = <T>(data?: T) => {
      this.deps.reader?.invalidateDesktopChat();
      return data ?? { changed: true };
    };
    switch (c.kind) {
      case "mobile.overview": {
        // Clock samples accompany fresh snapshots. Time alone must not invalidate an unchanged view.
        const page = read(await this.overview(c.cards ?? CHAT_CARD_PAGE));
        return "unchanged" in page ? page : { ...page, hostTimeMs: this.now() };
      }
      case "mobile.task": return read(await this.task(c.goalId, c.cards ?? CHAT_CARD_PAGE));
      case "mobile.requirements.list":
      case "mobile.requirements.move": {
        if (!this.homeFeed.loadGoalDetail || !this.inbox.moveReplyToExecution ||
          !(await this.snapshot()).goals.some(goal => goal.goalId === c.goalId)) unavailable();
        if (c.kind === "mobile.requirements.move") {
          await this.inbox.moveReplyToExecution(c.goalId, c.sequence);
          return changed({ placement: "EXECUTION" });
        }
        const detail = await this.homeFeed.loadGoalDetail(c.goalId, { view: "summary" });
        if (detail?.goalId !== c.goalId) unavailable();
        return { goalId: c.goalId, items: detail.replyHistory ?? [] };
      }
      case "mobile.profile.save": {
        const group = this.deps.chat.read("groups").groups.find(g => g.workbenchId === c.workbenchId && !g.archived);
        if (!group) unavailable();
        if (c.profileAttachmentIds) uploads.checkProfile(c.profileAttachmentIds, group.profileAttachments?.map(file => file.attachmentId) ?? []);
        await this.deps.chat.manage({ action: "rename", workbenchId: group.workbenchId, name: c.name, scopeSummary: c.scopeSummary,
          ...(c.profileAttachmentIds ? { profileAttachmentIds: c.profileAttachmentIds } : {}) });
        return changed();
      }
      case "mobile.conclusion": return this.deps.chat.conclusion(c.goalId, c.workResultId);
      case "mobile.partner": {
        const goal = (await this.snapshot()).goals.find(g => g.goalId === c.goalId);
        if (!goal || !this.deps.agents) unavailable();
        return this.deps.agents.conversation({ goalId: c.goalId, agentId: c.agentId, workbenchId: goal.workbenchId,
          ...(c.runId ? { runId: c.runId } : {}), ...(c.cursor ? { cursor: c.cursor } : {}), latest: true, limit: 50 });
      }
      case "mobile.upload": return uploads.receive(c);
      case "mobile.send": {
        uploads.check(c.command.attachmentIds);
        return changed(await this.deps.chat.send(c.command));
      }
      case "mobile.manage": {
        if ((c.change.action === "invite" || c.change.action === "members") && (c.change.goalId || !c.change.partnerIds)) unavailable();
        await this.deps.chat.manage(c.change);
        return changed();
      }
      case "mobile.continue": {
        uploads.check(c.attachmentIds);
        const files = c.attachmentIds?.length ? { attachmentIds: c.attachmentIds } : {};
        if (c.mode === "retry") {
          if (!this.inbox.retry) unavailable();
          await this.inbox.retry({ inputId: c.goalId, requestId: c.idempotencyKey, text: c.text,
            ...(c.target ? { partnerId: c.target.partnerId } : {}), ...files });
          return changed();
        }
        if (!this.inbox.interject) unavailable();
        return changed(await this.inbox.interject({ goalInputId: c.goalId, idempotencyKey: c.idempotencyKey,
          text: c.text, ...(c.mode === "paused" ? { whenPaused: true } : {}), ...(c.target ? { target: c.target } : {}), ...files }));
      }
      case "mobile.mail.list": return read(this.mailbox().list(c));
      case "mobile.mail.get": {
        const result = this.mailbox().get(c);
        const origin = !c.draft && result.letter.from === c.owner && c.owner !== "joi"
          ? await this.origin(c.owner, c.id) : undefined;
        return read(origin ? { ...result, originGoalId: origin } : result);
      }
      case "mobile.mail.write": {
        const command = c.command;
        const box = this.mailbox();
        if (command.action === "send" && command.origin && !command.origin.goalId) {
          const receipt = changed(box.write({ ...command, origin: { newTask: true } }, uploads));
          const goalId = await this.origin(command.from, command.id);
          return { ...receipt, goalId };
        }
        return changed(box.write(command, uploads));
      }
      default: return this.routine(c);
    }
  }
}
