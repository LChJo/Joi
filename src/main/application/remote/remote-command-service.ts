import { isMobileCommand } from "../../../shared/mobile-remote.js";
import { MobileCommandService, type MobileDependencies } from "./mobile-command-service.js";
import type { JoiInboxService } from "../joi/joi-inbox-service.js";
import type { JoiHomeFeedService } from "../joi/joi-home-feed-service.js";
import type { WorkbenchRegistryService } from "../joi/workbench-registry-service.js";
import type { RemoteCommand, RemoteCommandResponse, RemoteReadPage } from "../../../shared/remote.js";
import { DomainError } from "../../domain/errors.js";
import { sanitizeAgentConversationText } from "../partners/agent-conversation-presentation.js";
import type { JoiHomeFeedDto } from "../../../shared/joi.js";
import type { ConversationService } from "../joi/conversation-service.js";
import type { RemoteConversationCommand } from "../../../shared/remote.js";
import { isRemoteConversationCommand, isRemoteQuestionCommand } from "../../../shared/remote.js";
import type { UserQuestionService } from "../joi/user-question-service.js";

export interface RemoteConversations {
  service: Pick<ConversationService, "list" | "get" | "send" | "inheritance" | "page" | "events" | "stop" | "rename" | "archive" | "restore" | "delete" | "cancelChild"> & Partial<Pick<ConversationService, "answerQuestion" | "resumeQuestion" | "fork">>;
  catalog(): Promise<unknown>;
  skills(engine: string): unknown;
}

export interface RemoteHomeQueries {
  catalog(): Promise<unknown>;
  goal(goalId: string): Promise<unknown>;
  results?(goalId: string, cursor?: string): Promise<unknown>;
  turns?(goalId: string, cursor?: string): Promise<unknown>;
  map?(goalId: string, cursor?: string): Promise<unknown>;
  artifacts?(goalId: string, cursor?: string): Promise<unknown>;
  result?(goalId: string, resultId: string): Promise<unknown>;
  agents(goalId: string, cursor?: string): Promise<unknown>;
  conversation(goalId: string, agentId: string, cursor?: string): Promise<unknown>;
}

function safeResult<T>(value: T): T {
  return safeProjection(value) as T;
}

function safeProjection(value: unknown): unknown {
  if (typeof value === "string") return sanitizeAgentConversationText(value);
  if (Array.isArray(value)) return value.map(safeProjection);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safeProjection(item)]));
  return value;
}

/** Feed cards contain previews; complete results and artifacts belong to goal.get. */
function feedPreview(feed: JoiHomeFeedDto): JoiHomeFeedDto {
  return { ...feed, goals: feed.goals.map((goal) => {
    const card = { ...goal };
    delete card.artifacts;
    if (card.completionSummary !== undefined && card.completionSummary.length > 400) {
      let end = 400;
      const last = card.completionSummary.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
      card.completionSummary = `${card.completionSummary.slice(0, end)}…`;
    }
    return card;
  }) };
}

export class RemoteCommandService {
  #serial = 0;
  readonly #mobile?: MobileCommandService;
  get capabilities() { return this.#mobile?.capabilities ?? []; }
  readonly #pages = new Map<string, { scope: string; body: string; offset: number; expires: number }>();
  constructor(private readonly dependencies: {
    homeFeed: Pick<JoiHomeFeedService, "load"> & Partial<Pick<JoiHomeFeedService, "loadGoalDetail">>;
    inbox: Pick<JoiInboxService, "accept"> & Partial<Pick<JoiInboxService, "moveReplyToExecution" | "interject" | "listInterjections" | "archive" | "attachWorkbench" | "clarify" | "retry" | "cancel" | "dismiss" | "closeHistoricalReview" | "unarchive">>;
    workbenchRegistry?: Pick<WorkbenchRegistryService, "create">;
    queries?: RemoteHomeQueries;
    conversations?: RemoteConversations;
    userQuestions?: Pick<UserQuestionService, "answer">;
    mobile?: MobileDependencies;
    now?: () => number;
  }) {
    if (dependencies.mobile) this.#mobile = new MobileCommandService(dependencies.mobile, dependencies.inbox, dependencies.homeFeed, dependencies.now);
  }

  release(scope: string): void {
    this.#mobile?.release(scope);
    for (const [key, page] of this.#pages) if (page.scope === scope) this.#pages.delete(key);
  }

  async handle(command: RemoteCommand | { kind: string; requestId: string }, scope = "local"): Promise<RemoteCommandResponse> {
    const base = { kind: "response" as const, requestId: command.requestId };
    try {
      const c = command as RemoteCommand;
      if (isMobileCommand(c) && this.#mobile) return { ...base, result: this.#page(await this.#mobile.handle(c, scope), scope) };
      const queries = this.dependencies.queries;
      if (c.kind === "question.answer") {
        if (!isRemoteQuestionCommand(c)) throw new DomainError("remote_operation_forbidden", "This remote operation is not available.");
        const questions = this.dependencies.userQuestions;
        if (questions === undefined) throw new DomainError("remote_upgrade_required", "Questions are unavailable on this host.");
        return { ...base, result: this.#page(await questions.answer({ kind: c.scopeKind, id: c.scopeId }, c.questionId, c.input), scope) };
      }
      if (c.kind.startsWith("conversation.") && this.dependencies.conversations !== undefined) {
        return { ...base, result: this.#page(await this.#conversation(c as RemoteConversationCommand), scope) };
      }
      if (c.kind === "read.next") return { ...base, result: this.#next(c.cursor, scope) };
      if (c.kind === "feed.get") {
        const feed = await this.dependencies.homeFeed.load();
        return { ...base, result: c.paged === true ? this.#page(c.preview === true ? feedPreview(feed) : feed, scope) : safeResult(feed) };
      }
      if (c.kind === "catalog.get" && queries !== undefined) return { ...base, result: this.#page(await queries.catalog(), scope) };
      if (c.kind === "goal.get" && queries !== undefined) return { ...base, result: this.#page(await queries.goal(c.goalId), scope) };
      if (c.kind === "goal.turns" && queries?.turns !== undefined) return { ...base, result: this.#page(await queries.turns(c.goalId, c.cursor), scope) };
      if (c.kind === "goal.map" && queries?.map !== undefined) return { ...base, result: this.#page(await queries.map(c.goalId, c.cursor), scope) };
      if (c.kind === "goal.results" && queries?.results !== undefined) return { ...base, result: this.#page(await queries.results(c.goalId, c.cursor), scope) };
      if (c.kind === "goal.artifacts" && queries?.artifacts !== undefined) return { ...base, result: this.#page(await queries.artifacts(c.goalId, c.cursor), scope) };
      if (c.kind === "goal.result" && queries?.result !== undefined) return { ...base, result: this.#page(await queries.result(c.goalId, c.resultId), scope) };
      if (c.kind === "goal.agents" && queries !== undefined) return { ...base, result: this.#page(await queries.agents(c.goalId, c.cursor), scope) };
      if (c.kind === "agent.conversation" && queries !== undefined) return { ...base, result: this.#page(await queries.conversation(c.goalId, c.agentId, c.cursor), scope) };
      if (c.kind === "workbench.create" && this.dependencies.workbenchRegistry !== undefined) {
        // Creating a workbench is a deliberate user action, so it is not gated on the card still
        // being on screen: the phone creates and binds in one request, and a card that moved on
        // in between must not turn into an error the user cannot act on. Binding is what can
        // legitimately fail, and `bound` reports that instead of failing the creation.
        const atomic = c.bindInputId !== undefined && (c.questionId !== undefined || c.questionVersion !== undefined || c.idempotencyKey !== undefined);
        const workbench = await this.dependencies.workbenchRegistry.create({
          name: c.name, personaSummary: c.personaSummary, projectLabel: c.projectLabel, scopeSummary: c.scopeSummary,
          ...(atomic ? { bindInputId: c.bindInputId ?? "", questionId: c.questionId ?? "", questionVersion: c.questionVersion ?? 0, idempotencyKey: c.idempotencyKey ?? "" } : {}),
        });
        const attached = c.bindInputId === undefined || atomic
          ? undefined
          : await this.dependencies.inbox.attachWorkbench?.({ inputId: c.bindInputId, workbenchId: workbench.workbenchId });
        const bound = atomic || (attached !== undefined && attached !== null);
        return { ...base, result: {
          bound, name: workbench.profile.name, scopeSummary: workbench.profile.scopeSummary,
          updatedAt: workbench.updatedAt, workbenchId: workbench.workbenchId,
        } };
      }
      if (c.kind === "message.send" && typeof c.text === "string" && typeof c.idempotencyKey === "string") {
        return { ...base, result: safeResult(await this.dependencies.inbox.accept({
          idempotencyKey: c.idempotencyKey, text: c.text.trim(),
          ...(c.workbenchId === undefined ? {} : { workbenchId: c.workbenchId }),
        })) };
      }
      if (c.kind === "message.clarify" && this.dependencies.inbox.clarify !== undefined) {
        return { ...base, result: safeResult(await this.dependencies.inbox.clarify({ inputId: c.inputId,
          ...(c.text === undefined ? {} : { text: c.text }), ...(c.workbenchId === undefined ? {} : { workbenchId: c.workbenchId }),
          ...(c.partnerId === undefined ? {} : { partnerId: c.partnerId }), ...(c.actionChoice === undefined ? {} : { actionChoice: c.actionChoice }),
          // Forwarded, not merely accepted: the repository matches these against the gate's own
          // question, and a resolution that arrives without them is refused for a card the user is
          // looking at. The desktop route has always passed them through; this one dropped them.
          ...(c.questionId === undefined ? {} : { questionId: c.questionId }),
          ...(c.questionVersion === undefined ? {} : { questionVersion: c.questionVersion }),
        })) };
      }
      if (c.kind === "message.retry" && this.dependencies.inbox.retry !== undefined) {
        return { ...base, result: safeResult(await this.dependencies.inbox.retry({ inputId: c.inputId, ...(c.text === undefined ? {} : { text: c.text }) })) };
      }
      const operation = c.kind === "message.cancel" ? this.dependencies.inbox.cancel
        : c.kind === "message.dismiss" ? this.dependencies.inbox.dismiss
          : c.kind === "message.archive" ? this.dependencies.inbox.archive
            : c.kind === "message.unarchive" ? this.dependencies.inbox.unarchive
              : c.kind === "message.closeHistoricalReview" ? this.dependencies.inbox.closeHistoricalReview : undefined;
      if (operation !== undefined && "inputId" in c) return { ...base, result: safeResult(await operation.call(this.dependencies.inbox, { inputId: c.inputId })) };
      return { ...base, error: { code: "remote_operation_forbidden", message: "This remote operation is not available." } };
    } catch (error) {
      return { ...base, error: { code: error instanceof DomainError ? error.code : "remote_command_failed", message: "操作未完成，请刷新后重试。" } };
    }
  }

  async #conversation(command: RemoteConversationCommand): Promise<unknown> {
    if (!isRemoteConversationCommand(command)) throw new DomainError("remote_operation_forbidden","This remote operation is not available.");
    const remote = this.dependencies.conversations;
    if (remote === undefined) throw new DomainError("remote_operation_forbidden","This remote operation is not available.");
    const service = remote.service;
    switch (command.kind) {
      case "conversation.resumeQuestion":
        if (service.resumeQuestion === undefined) throw new DomainError("remote_upgrade_required", "Questions are unavailable on this host.");
        return service.resumeQuestion(command.conversationId, command.questionId);
      case "conversation.answerQuestion":
        if (service.answerQuestion === undefined) throw new DomainError("remote_upgrade_required", "Questions are unavailable on this host.");
        return service.answerQuestion(command.conversationId, command.questionId, command.input);
      case "conversation.catalog": return remote.catalog();
      case "conversation.skills": return { items: remote.skills(command.engine) };
      case "conversation.list": return service.list(command.archived === true);
      case "conversation.get": return service.get(command.conversationId);
      case "conversation.history": return service.page(command.conversationId,command.cursor);
      case "conversation.events": return service.events(command.conversationId,command.cursor);
      case "conversation.inheritance": return service.inheritance(command.workbenchId,command.partnerId,command.networkId);
      case "conversation.send": return service.send(command.input);
      case "conversation.fork":
        if (service.fork === undefined) throw new DomainError("remote_upgrade_required", "Conversation forks are unavailable on this host.");
        return service.fork(command.conversationId, command.turnId, command.targetId);
      case "conversation.rename": return service.rename(command.conversationId,command.title);
      case "conversation.stop": await service.stop(command.conversationId); return { stopped: true };
      case "conversation.archive": await service.archive(command.conversationId); return { changed: true };
      case "conversation.restore": await service.restore(command.conversationId); return { changed: true };
      case "conversation.delete": await service.delete(command.conversationId); return { changed: true };
      case "conversation.cancelChild": await service.cancelChild(command.conversationId,command.childId); return { canceled: true };
      default: throw new DomainError("remote_operation_forbidden","This remote operation is not available.");
    }
  }

  #page(value: unknown, scope: string): RemoteReadPage {
    const now = this.dependencies.now?.() ?? Date.now();
    for (const [key, page] of this.#pages) if (page.expires <= now) this.#pages.delete(key);
    const body = JSON.stringify(safeProjection(value));
    // A single-frame acknowledgement must not wait for space in the paged-read cache.
    if (body.length <= 12_000) return { encoding: "json", chunk: body };
    if ([...this.#pages.values()].filter((page) => page.scope === scope).length >= 8 || this.#pages.size >= 64) {
      throw new DomainError("remote_read_busy", "Too many pending reads.");
    }
    if (new TextEncoder().encode(body).length > 16 * 1024 * 1024) throw new DomainError("remote_read_too_large", "Read is too large.");
    const cursor = `page-${String(++this.#serial)}`;
    this.#pages.set(cursor, { scope, body, offset: 0, expires: now + 60_000 });
    return this.#next(cursor, scope);
  }

  #next(cursor: string, scope: string): RemoteReadPage {
    const page = this.#pages.get(cursor);
    if (page?.scope !== scope || page.expires <= (this.dependencies.now?.() ?? Date.now())) {
      throw new DomainError("remote_cursor_expired", "Refresh this read.");
    }
    // JSON escaping of 12k UTF-16 units stays under 96 KiB including the envelope.
    let end = Math.min(page.body.length, page.offset + 12_000);
    const last = page.body.charCodeAt(end - 1);
    if (end < page.body.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    const chunk = page.body.slice(page.offset, end);
    page.offset = end;
    if (end === page.body.length) this.#pages.delete(cursor);
    return { encoding: "json", chunk, ...(end === page.body.length ? {} : { nextCursor: cursor }) };
  }
}
