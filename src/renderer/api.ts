import type { MessageImageDto, MessageImageRequest } from "../shared/message-images";
import type {
  AgentDto,
  BackupDto,
  ContinuityDto,
  DiagnosticsDto,
  ExpressionDto,
  InteractionDto,
  LifeDto,
  LifeDeletionImpactDto,
  LifeEventDto,
  LifeRuntimeActivityDto,
  PrimaryAgentHandoffDto,
  SessionDto,
  SystemSettingsDto,
  UserAttachmentDto,
} from "./types";
import type { AgentConversationMessagesDto, AgentConversationPageDto, CodexPermissionsDto, WorkbenchAgentCardDto, WorkbenchChangeRequestDto, WorkbenchDetailDto, WorkbenchDto, WorkbenchToolTraceDto, WorkbenchWorkspaceDto,GoalSupplementOptions, JoiRetryOptions, JoiAcceptedMessageDto, JoiActivityDto, JoiAttachmentDto, JoiHomeFeedDto, JoiSnapshotDto, ModelSourceAccessModeDto, ModelSourceDto, ModelSourceKindDto, ModelSourceProtocolDto, PartnerDto, PartnerEngineDto, PartnerKnowledgeDocDto, PartnerModelTestDto, PartnerPromptDto, ThinkingEffort } from "../shared/joi";
import type { MailboxDto, MailCommand } from "../shared/mailbox";
import type { ChatCommand, ChatConclusionDto, ChatManagement, ChatMessage, ChatTaskDetail, DesktopChatDto, GroupDirectoryChoice } from "../shared/desktop-chat";
import type { FeishuAdmin, FeishuApproval } from "../shared/feishu";
import type { IssuedLetterKey, KeyCommand, LetterKey } from "../shared/letters";
import type { RemoteAccessStatusDto } from "../shared/remote";
import type { InterjectionTarget, GoalInterjectionReceiptDto,GoalInterjectionsPageDto,JoiGoalTurnPage,JoiGoalTurnPageDto } from '../shared/joi';
import type { AutomationDto, AutomationPreviewInput, AutomationPreviewDto, CreateAutomationInput, UpdateAutomationInput } from "../shared/automation";
import type { UpdateSystemSettingsInput } from "../shared/system-settings";
import type { DesktopUpdateCommand, DesktopUpdateStatus } from "../shared/desktop-update";
import { randomUuid } from "./random-uuid";
import { connectDesktopLocale, localeVersion, t, errorNotice, translateNotice } from "./i18n";
import type { EvolutionDryRunReportDto, EvolutionOverviewDto, EvolutionStatusDto } from "../shared/evolution";
import type { StatisticsDto, StatisticsQuery } from "../shared/statistics";
import type { JoiGoalDetailDto, JoiGoalDetailPage, JoiRuntimeDto } from "../shared/joi";
import type { AntigravityDiagnosticsDto, CodexLoginDto, CodexLoginMethod } from "../shared/joi";
import type { GoalArtifactPage, GoalArtifactPageDto } from "../shared/goal-artifacts";
import type { GoalResultDto, GoalResultPage, GoalResultPageDto } from "../shared/goal-results";
import type { UserQuestionScope, UserQuestionDto, AnswerUserQuestionInput } from "../shared/user-questions";
import type { ConversationDto, ConversationSummaryDto, SendConversationInput, ConversationInheritanceDto, ConversationWorkspaceFileDto, ConversationWorkspaceOpenMode, GitWorkspaceDto, GitCommandInput, GitCommandDto,ConversationHistoryPageDto,ConversationEventsDto,ConversationUpdateDto } from "../shared/conversations";

import type { JoiTurnProgressSnapshotDto } from "../shared/joi";

export class ApiError extends Error {
  get userMessage() { return errorNotice(this.code, this.message); }
  get displayMessage() { return translateNotice(this.userMessage); }
  constructor(public readonly code: string, message: string, public readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export interface RequestOptions {
  body?: Record<string, unknown>;
  idempotencyKey?: string;
  method?: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  signal?: AbortSignal;
}

interface AgentConversationOptions { runId?: string; cursor?: string; goalId?: string; latest?: boolean; limit?: number }

export class DigitalLifeApi {
  resumeConversationQuestion(conversationId: string, questionId: string) {
    return this.request<ConversationDto>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/questions/${encodeURIComponent(questionId)}/resume`,{method:"POST"});
  }
  answerQuestion(scope: UserQuestionScope, questionId: string, input: AnswerUserQuestionInput) {
    const route = scope.kind === "GOAL" ? "joi/goals" : "conversations";
    return this.request<UserQuestionDto>(`/api/v1/${route}/${encodeURIComponent(scope.id)}/questions/${encodeURIComponent(questionId)}/answer`,{ method: "POST",body: { ...input } });
  }
  private csrfToken: string | null = null;

  constructor(readonly origin: string, readonly desktop = false) {}

  readonly conversationAttachments: boolean = true;
  readonly conversationForks: boolean = true;

  setCsrfToken(token: string) {
    this.csrfToken = token;
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? "GET";
    const headers: Record<string, string> = { accept: "application/json" };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (options.idempotencyKey !== undefined) headers["idempotency-key"] = options.idempotencyKey;
    if (method !== "GET" && this.csrfToken !== null) headers["x-csrf-token"] = this.csrfToken;
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort",abort,{ once: true });
    if (options.signal?.aborted === true) abort();
    const timer = method === "GET" ? setTimeout(() => { controller.abort(new ApiError("read_timed_out",t("common.theRequestFailed"),0)); },10_000) : undefined;
    let rejectAborted: (() => void) | undefined;
    const canceled = new Promise<never>((_resolve,reject) => {
      rejectAborted = () => reject(new DOMException("Request canceled","AbortError"));
      controller.signal.addEventListener("abort",rejectAborted,{ once: true });
      if (controller.signal.aborted) rejectAborted();
    });
    try {
      return await Promise.race([canceled,(async () => {
        const response = await fetch(`${this.origin}${path}`, {
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          credentials: "include",
          headers,
          method,
          signal: controller.signal,
        });
        if (!response.ok) {
          const failure: unknown = await response.json().catch(() => null);
          const value = failure !== null && typeof failure === "object" ? failure as {
            code?: string; message?: string;
          } : {};
          const code = response.status === 401 ? "authentication_required" : response.status === 403 ? "request_forbidden"
            : response.status === 429 ? "request_rate_limited" : response.status === 502 || response.status === 503 || response.status === 504 ? "connection_unavailable"
            : response.status >= 500 ? "backend_unavailable" : "request_failed";
          throw new ApiError(typeof value.code === "string" ? value.code : code,typeof value.message === "string" ? value.message : t("common.theRequestFailed"),response.status);
        }
        if (response.status === 204) return undefined as T;
        return response.json() as Promise<T>;
      })()]);
    } catch (error) {
      if (controller.signal.reason instanceof ApiError) throw controller.signal.reason;
      if (error instanceof ApiError || controller.signal.aborted) throw error;
      throw new ApiError("connection_unavailable",t("common.theRequestFailed"),0);
    } finally {
      clearTimeout(timer);options.signal?.removeEventListener("abort",abort);
      if (rejectAborted !== undefined) controller.signal.removeEventListener("abort",rejectAborted);
    }
  }

  authStatus() { return this.request<{ configured: boolean }>("/api/v1/auth/status"); }
  listConversations(archived = false) { return this.request<{ items: ConversationSummaryDto[] }>(`/api/v1/conversations${archived ? "?archived=true" : ""}`); }
  renameConversation(id: string,title: string) { return this.request<ConversationSummaryDto>(`/api/v1/conversations/${encodeURIComponent(id)}/title`,{ method: "PUT",body: { title } }); }
  archiveConversation(id: string) { return this.request<{ changed: boolean }>(`/api/v1/conversations/${encodeURIComponent(id)}/archive`,{ method: "POST" }); }
  restoreConversation(id: string) { return this.request<{ changed: boolean }>(`/api/v1/conversations/${encodeURIComponent(id)}/restore`,{ method: "POST" }); }
  deleteConversation(id: string) { return this.request<{ changed: boolean }>(`/api/v1/conversations/${encodeURIComponent(id)}`,{ method: "DELETE" }); }
  getConversation(id: string,options: Pick<RequestOptions,"signal"> = {}) { return this.request<ConversationDto>(`/api/v1/conversations/${encodeURIComponent(id)}`,options); }
  forkConversation(id: string,turnId: string,conversationId: string) {
    return this.request<ConversationDto>(`/api/v1/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/fork`,{
      method: "POST",body: { conversationId },idempotencyKey: conversationId,
    });
  }
  watchConversation(id: string,onUpdate: (update: ConversationUpdateDto) => void,onError: () => void): (() => void) | undefined {
    if (typeof EventSource === "undefined") return undefined;
    let source: EventSource;
    try { source = new EventSource(`${this.origin}/api/v1/conversations/${encodeURIComponent(id)}/stream`,{ withCredentials: true }); }
    catch { return undefined; }
    let closed = false;
    const dispose = () => {
      if (closed) return;
      closed = true;source.removeEventListener("conversation",receive);source.removeEventListener("error",fail);source.close();
    };
    const fail = () => { if (!closed) { dispose();onError(); } };
    const receive = (event: MessageEvent<string>) => {
      if (closed) return;
      try {
        const update = JSON.parse(event.data) as ConversationUpdateDto;
        if (update.conversationId !== id || typeof update.turn.turnId !== "string" || !Array.isArray(update.turn.entries)) { fail();return; }
        onUpdate(update);
      } catch { fail(); }
    };
    source.addEventListener("conversation",receive);source.addEventListener("error",fail);
    return dispose;
  }
  conversationHistory(id: string,cursor: string) { return this.request<ConversationHistoryPageDto>(`/api/v1/conversations/${encodeURIComponent(id)}/history?${new URLSearchParams({ cursor }).toString()}`); }
  conversationEvents(id: string,cursor: string,options: Pick<RequestOptions,"signal"> = {}) { return this.request<ConversationEventsDto>(`/api/v1/conversations/${encodeURIComponent(id)}/events?${new URLSearchParams({ cursor }).toString()}`,options); }
  cancelConversationChild(id: string,childId: string) { return this.request<{ canceled: boolean }>(`/api/v1/conversations/${encodeURIComponent(id)}/children/${encodeURIComponent(childId)}/cancel`,{ method: "POST" }); }
  sendConversation(body: SendConversationInput) { return this.request<ConversationDto>("/api/v1/conversations",{ body: { ...body },method: "POST",idempotencyKey: body.requestId }); }
  stopConversation(id: string) { return this.request<{ stopped: boolean }>(`/api/v1/conversations/${encodeURIComponent(id)}/stop`,{ method: "POST" }); }
  conversationInheritance(workbenchId: string,partnerId: string,networkId: string) {
    return this.request<ConversationInheritanceDto>(`/api/v1/conversation-inheritance/${encodeURIComponent(workbenchId)}?${new URLSearchParams({ partnerId,networkId }).toString()}`);
  }
  quickConversationWorkbench() { return this.request<WorkbenchDto>("/api/v1/conversation-workbenches",{ method: "POST" }); }
  conversationGit(workbenchId: string) { return this.request<GitWorkspaceDto>(`/api/v1/conversation-workspaces/${encodeURIComponent(workbenchId)}/git`); }
  conversationDiff(workbenchId: string,path: string,staged: boolean) { return this.request<{ patch: string; truncated: boolean }>(`/api/v1/conversation-workspaces/${encodeURIComponent(workbenchId)}/diff?${new URLSearchParams({ path,staged: String(staged) }).toString()}`); }
  conversationFiles(workbenchId: string,path = "") { return this.request<{ items: { path: string; directory: boolean }[] }>(`/api/v1/conversation-workspaces/${encodeURIComponent(workbenchId)}/files?${new URLSearchParams({ path }).toString()}`); }
  conversationFile(workbenchId: string,path: string) { return this.request<ConversationWorkspaceFileDto>(`/api/v1/conversation-workspaces/${encodeURIComponent(workbenchId)}/file?${new URLSearchParams({ path }).toString()}`); }
  openConversationFile(workbenchId: string,path: string,mode: ConversationWorkspaceOpenMode) { return this.request<{ opened: true }>(`/api/v1/conversation-workspaces/${encodeURIComponent(workbenchId)}/open`,{ method: "POST",body: { path,mode } }); }
  runConversationGit(workbenchId: string,body: GitCommandInput) { return this.request<GitCommandDto>(`/api/v1/conversation-workspaces/${encodeURIComponent(workbenchId)}/git`,{ body: { ...body },method: "POST",idempotencyKey: body.requestId }); }
  getConversationGitCommand(id: string) { return this.request<GitCommandDto>(`/api/v1/conversation-git-commands/${encodeURIComponent(id)}`); }
  statistics(query: StatisticsQuery) {
    const parameters = new URLSearchParams({ from: query.from, to: query.to, timeZone: query.timeZone });
    if (query.workbenchId !== undefined) parameters.set("workbenchId", query.workbenchId);
    if (query.modelKey !== undefined) parameters.set("modelKey", query.modelKey);
    if (query.purpose !== undefined) parameters.set("purpose", query.purpose);
    return this.request<StatisticsDto>(`/api/v1/statistics?${parameters.toString()}`);
  }
  bootstrap(nonce: string) { return this.request<{ csrfToken: string }>("/api/v1/auth/bootstrap", { body: { nonce }, method: "POST" }); }
  login(password: string) { return this.request<{ csrfToken: string }>("/api/v1/auth/login", { body: { password }, method: "POST" }); }
  setup(password: string) { return this.request<undefined>("/api/v1/auth/setup", { body: { password }, method: "POST" }); }
  logout() { return this.request<undefined>("/api/v1/auth/logout", { method: "POST" }); }
  listSessions() { return this.request<{ items: SessionDto[] }>("/api/v1/auth/sessions"); }
  logoutAllLan() { return this.request<undefined>("/api/v1/auth/logout-all", { method: "POST" }); }
  changePassword(currentPassword: string, newPassword: string) {
    return this.request<undefined>("/api/v1/auth/password", { body: { currentPassword, newPassword }, method: "POST" });
  }
  joiSnapshot() { return this.request<JoiSnapshotDto>("/api/v1/joi"); }
  joiGoalArtifacts(goalId: string, page: GoalArtifactPage = {}) {
    const query = new URLSearchParams({ limit: String(page.limit ?? 20) });
    if (page.cursor !== undefined) query.set("cursor", page.cursor);
    if (page.resultId !== undefined) query.set("resultId", page.resultId);
    return this.request<GoalArtifactPageDto>(`/api/v1/joi/goals/${encodeURIComponent(goalId)}/artifacts?${query.toString()}`);
  }
  joiRuntime() { return this.request<JoiRuntimeDto>("/api/v1/joi/runtime"); }
  listWorkbenches() { return this.request<{ items: WorkbenchDto[] }>("/api/v1/workbenches"); }
  evolutionStatus(workbenchId: string) { return this.request<EvolutionStatusDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution`); }
  evolutionOverview() { return this.request<EvolutionOverviewDto>("/api/v1/evolution"); }
  configureGlobalEvolution(enabled: boolean, dailyCallLimit: number) { return this.request<EvolutionOverviewDto>("/api/v1/evolution", { method: "PATCH", body: { enabled, dailyCallLimit } }); }
  resumeGlobalEvolution() { return this.request<EvolutionOverviewDto>("/api/v1/evolution/resume", { method: "POST" }); }
  resumeEvolution(workbenchId: string) { return this.request<EvolutionStatusDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution/resume`, { method: "POST" }); }
  setEvolutionParticipation(workbenchId: string, enabled: boolean) { return this.request<EvolutionStatusDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution`, { method: "PATCH", body: { enabled } }); }
  configureEvolution(workbenchId: string, dailyCallLimit: number) { return this.request<EvolutionStatusDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution`, { method: "PATCH", body: { dailyCallLimit } }); }
  rollbackEvolution(workbenchId: string, revisionId: string) { return this.request<EvolutionStatusDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution/rollback`, { method: "POST", body: { revisionId } }); }
  evolutionNegativeFeedback(workbenchId: string, goalId: string) { return this.request<EvolutionStatusDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution/feedback`, { method: "POST", body: { goalId } }); }
  runEvolutionNow(workbenchId: string) { return this.request<EvolutionStatusDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution/run-now`, { method: "POST" }); }
  runEvolutionShadow(workbenchId: string, callLimit: number) {
    return this.request<EvolutionStatusDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution/shadow`, {method:"POST",body:{callLimit}});
  }
  dryRunEvolution(workbenchId: string) { return this.request<EvolutionDryRunReportDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/evolution/dry-run`, { method: "POST" }); }
  listAutomations() { return this.request<{ items: AutomationDto[] }>("/api/v1/automations"); }
  previewAutomation(body: AutomationPreviewInput, signal?: AbortSignal) { return this.request<AutomationPreviewDto>("/api/v1/automations/preview", { body: { ...body }, method: "POST", ...(signal === undefined ? {} : { signal }) }); }
  getAutomation(routineId: string) { return this.request<AutomationDto>(`/api/v1/automations/${encodeURIComponent(routineId)}`); }
  createAutomation(body: CreateAutomationInput) { return this.request<AutomationDto>("/api/v1/automations", { body: body as unknown as Record<string, unknown>, idempotencyKey: randomUuid(), method: "POST" }); }
  revealAutomationPrompt(routineId: string) { return this.request<{ prompt: string }>(`/api/v1/automations/${encodeURIComponent(routineId)}/prompt/reveal`, { idempotencyKey: randomUuid(), method: "POST" }); }
  updateAutomation(routineId: string, body: UpdateAutomationInput) { return this.request<AutomationDto>(`/api/v1/automations/${encodeURIComponent(routineId)}`, { body: body as unknown as Record<string, unknown>, idempotencyKey: randomUuid(), method: "PATCH" }); }
  runAutomationNow(routineId: string) { return this.request<AutomationDto>(`/api/v1/automations/${encodeURIComponent(routineId)}/run-now`, { idempotencyKey: randomUuid(), method: "POST" }); }
  deleteAutomation(routineId: string) { return this.request<undefined>(`/api/v1/automations/${encodeURIComponent(routineId)}`, { idempotencyKey: randomUuid(), method: "DELETE" }); }
  createWorkbench(body: { name: string; personaSummary: string; projectLabel: string; scopeSummary: string; bindInputId?: string; questionId?: string; questionVersion?: number; idempotencyKey?: string }) {
    return this.request<WorkbenchDto>("/api/v1/workbenches", { body, method: "POST" });
  }
  archiveWorkbench(workbenchId: string) {
    return this.request<WorkbenchChangeRequestDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/archive`, { method: "POST" });
  }
  getWorkbench(workbenchId: string) { return this.request<WorkbenchDetailDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}`); }
  updateWorkbench(workbenchId: string, body: { name?: string; persona?: string; projectLabel?: string; responsibility?: string }) {
    return this.request<WorkbenchDetailDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}`, { body, method: "PATCH" });
  }
  bindWorkbenchWorkspace(workbenchId: string) {
    return this.request<WorkbenchWorkspaceDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/workspace/bind`, { method: "POST" });
  }
  chooseGroupDirectory(previous?: string, clear = false) {
    return this.request<GroupDirectoryChoice | null>("/api/v1/desktop-chat/directory", { method: "POST", body: { previous, clear } });
  }
  mailbox(owner: string) { return this.request<MailboxDto>("/api/v1/desktop-mail?owner=" + encodeURIComponent(owner)); }
  async mailAttachment(id: string, index: number) {
    const response = await fetch(`${this.origin}/api/v1/desktop-mail/${encodeURIComponent(id)}/attachments/${String(index)}`, {
      credentials: "include", cache: "no-store", redirect: "error",
    });
    if (!response.ok) throw new Error("mail_attachment_unavailable");
    return response.blob();
  }
  writeMail(body: MailCommand) { return this.request<undefined>("/api/v1/desktop-mail", { method: "POST", body: { ...body } }); }
  desktopChat(view?: "groups") { return this.request<DesktopChatDto>(view ? "/api/v1/desktop-chat?view=groups" : "/api/v1/desktop-chat"); }
  chatTask(goalId: string, cards?: number) {
    const query = cards === undefined ? "" : "?cards=" + String(cards);
    return this.request<ChatTaskDetail>(`/api/v1/desktop-chat/tasks/${encodeURIComponent(goalId)}${query}`);
  }
  chatConclusion(goalId: string, workResultId: string) {
    return this.request<ChatConclusionDto>(`/api/v1/desktop-chat/tasks/${encodeURIComponent(goalId)}/conclusions/${encodeURIComponent(workResultId)}`);
  }
  sendChat({ requestId, ...body }: ChatCommand) {
    return this.request<ChatMessage>("/api/v1/desktop-chat", { method: "POST", idempotencyKey: requestId, body });
  }
  manageChat(body: ChatManagement) { return this.request<undefined>("/api/v1/desktop-chat", { method: "PATCH", body: { ...body } }); }
  joiHomeFeed() { return this.request<JoiHomeFeedDto>("/api/v1/joi/home-feed"); }
  joiGoalDetail(goalId: string, page: JoiGoalDetailPage = {}) {
    const query = new URLSearchParams({ offset: String(page.offset ?? 0), limit: String(page.limit ?? 50) });
    if (page.view !== undefined) query.set("view", page.view);
    return this.request<JoiGoalDetailDto>(`/api/v1/joi/goals/${encodeURIComponent(goalId)}/detail?${query.toString()}`);
  }
  joiGoalTurns(goalId: string, page: JoiGoalTurnPage = {}) {
    const query = new URLSearchParams({ limit: String(page.limit ?? 24) });
    if (page.cursor !== undefined) query.set("cursor", page.cursor);
    return this.request<JoiGoalTurnPageDto>(`/api/v1/joi/goals/${encodeURIComponent(goalId)}/turns?${query.toString()}`);
  }
  joiGoalResults(goalId: string, page: GoalResultPage = {}) {
    const query = new URLSearchParams({ limit: String(page.limit ?? 20) });
    if (page.cursor !== undefined) query.set("cursor", page.cursor);
    return this.request<GoalResultPageDto>(`/api/v1/joi/goals/${encodeURIComponent(goalId)}/results?${query.toString()}`);
  }
  joiGoalResult(goalId: string, resultId: string) {
    return this.request<GoalResultDto>(`/api/v1/joi/goals/${encodeURIComponent(goalId)}/results/${encodeURIComponent(resultId)}`);
  }
  listWorkbenchAgents(workbenchId: string, options: { cursor?: string; goalId?: string; limit?: number } = {}) {
    const query = [
      ...(options.cursor === undefined ? [] : [`cursor=${encodeURIComponent(options.cursor)}`]),
      ...(options.goalId === undefined ? [] : [`goalId=${encodeURIComponent(options.goalId)}`]),
      ...(options.limit === undefined ? [] : [`limit=${encodeURIComponent(String(options.limit))}`]),
    ];
    const suffix = query.length === 0 ? "" : `?${query.join("&")}`;
    return this.request<{ items: WorkbenchAgentCardDto[]; nextCursor?: string }>(
      `/api/v1/workbenches/${encodeURIComponent(workbenchId)}/agents${suffix}`,
    );
  }
  agentConversation(workbenchId: string, agentId: string, options: AgentConversationOptions & { view: "messages" }): Promise<AgentConversationMessagesDto>;
  agentConversation(workbenchId: string, agentId: string, options?: AgentConversationOptions): Promise<AgentConversationPageDto>;
  agentConversation(workbenchId: string, agentId: string, options: AgentConversationOptions & { view?: "messages" } = {}) {
    const query = [
      ...(options.latest === true ? ["latest=true"] : []),
      ...(options.runId === undefined ? [] : [`runId=${encodeURIComponent(options.runId)}`]),
      ...(options.goalId === undefined ? [] : [`goalId=${encodeURIComponent(options.goalId)}`]),
      ...(options.cursor === undefined ? [] : [`cursor=${encodeURIComponent(options.cursor)}`]),
      ...(options.limit === undefined ? [] : [`limit=${encodeURIComponent(String(options.limit))}`]),
      ...(options.view === "messages" ? ["view=messages"] : []),
    ];
    const suffix = query.length === 0 ? "" : `?${query.join("&")}`;
    return this.request<AgentConversationMessagesDto | AgentConversationPageDto>(
      `/api/v1/workbenches/${encodeURIComponent(workbenchId)}/agents/${encodeURIComponent(agentId)}/conversation${suffix}`,
    );
  }
  deleteWorkbenchAgent(workbenchId: string, agentId: string) {
    return this.request<undefined>(
      `/api/v1/workbenches/${encodeURIComponent(workbenchId)}/agents/${encodeURIComponent(agentId)}`,
      { method: "DELETE" },
    );
  }
  /** Reads one tool call's private command and output; desktop-only and never cached. */
  revealWorkbenchToolTrace(workbenchId: string, agentId: string, toolCallId: string) {
    return this.request<WorkbenchToolTraceDto>(
      `/api/v1/workbenches/${encodeURIComponent(workbenchId)}/agents/${encodeURIComponent(agentId)}`
      + `/tool-traces/${encodeURIComponent(toolCallId)}/reveal`,
      { method: "POST" },
    );
  }
  previewMessageImage(workbenchId: string, input: MessageImageRequest) {
    return this.request<MessageImageDto>(
      `/api/v1/workbenches/${encodeURIComponent(workbenchId)}/message-images/preview`,
      { method: "POST", body: { ...input } },
    );
  }
  openWorkbenchArtifact(workbenchId: string, input: {
    artifactId: string;
    mode: "OPEN" | "REVEAL" | "OPEN_FOLDER";
    source: "AGENT" | "GOAL";
    sourceId: string;
  }) {
    return this.request<{ opened: true }>(
      `/api/v1/workbenches/${encodeURIComponent(workbenchId)}/artifacts/${encodeURIComponent(input.artifactId)}/open`,
      { body: { mode: input.mode, source: input.source, sourceId: input.sourceId }, method: "POST" },
    );
  }
  rebuildWorkbenchWorkspace(workbenchId: string) {
    return this.request<WorkbenchWorkspaceDto>(`/api/v1/workbenches/${encodeURIComponent(workbenchId)}/workspace/rebuild`, { method: "POST" });
  }
  decideWorkbenchChange(requestId: string, decision: "CONFIRM" | "REJECT") {
    return this.request<WorkbenchChangeRequestDto>(`/api/v1/workbench-change-requests/${encodeURIComponent(requestId)}/decision`, {
      body: { decision }, method: "POST",
    });
  }
  listJoiMessages() { return this.request<{ items: JoiAcceptedMessageDto[] }>("/api/v1/joi/messages"); }
  watchJoiProgress(onUpdate: (snapshot: JoiTurnProgressSnapshotDto) => void, onError: () => void) {
    const controller = new AbortController();
    const { signal } = controller;
    const active = () => !signal.aborted;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const watch = async () => {
      let after = "";
      while (active()) {
        let next: JoiTurnProgressSnapshotDto;
        try {
          next = await this.request<JoiTurnProgressSnapshotDto>("/api/v1/joi/turn-progress" + after, { signal });
        } catch (error) {
          if (signal.aborted) return;
          onError();
          if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return;
          retry = setTimeout(() => void watch(), 2500);
          return;
        }
        if (signal.aborted) return;
        after = "?after=" + String(next.revision);
        onUpdate(next);
      }
    };
    void watch();
    return () => { clearTimeout(retry); controller.abort(); };
  }
  listJoiActivity() { return this.request<{ items: JoiActivityDto[] }>("/api/v1/joi/activity"); }
  sendJoiMessage(text: string, options: { attachmentIds?: string[]; workbenchId?: string } = {}) {
    return this.request<JoiAcceptedMessageDto>("/api/v1/joi/messages", {
      body: {
        text,
        ...(options.attachmentIds === undefined || options.attachmentIds.length === 0 ? {} : { attachmentIds: options.attachmentIds }),
        ...(options.workbenchId === undefined ? {} : { workbenchId: options.workbenchId }),
      },
      idempotencyKey: randomUuid(), method: "POST",
    });
  }
  sendGoalInterjection(goalId:string,text:string,idempotencyKey:string,target?:InterjectionTarget,options?:GoalSupplementOptions) {
    return this.request<GoalInterjectionReceiptDto>(`/api/v1/joi/goals/${encodeURIComponent(goalId)}/interjections`,{body:{text,...target,...options},idempotencyKey,method:'POST'});
  }
  listGoalInterjections(goalId:string,cursor?:string,limit?:number) {
    const query = new URLSearchParams();
    if(cursor !== undefined) query.set("cursor",cursor);
    if(limit !== undefined) query.set("limit",String(limit));
    return this.request<GoalInterjectionsPageDto>(`/api/v1/joi/goals/${encodeURIComponent(goalId)}/interjections${query.size ? "?" + query.toString() : ""}`);
  }
  clarifyJoiMessage(inputId: string, resolution: { actionChoice?: "RESUME" | "CONTINUE" | "ACCEPT_CURRENT"; partnerId?: string; questionId?: string; questionVersion?: number; workbenchId?: string; text?: string }) {
    return this.request<JoiAcceptedMessageDto>(`/api/v1/joi/messages/${encodeURIComponent(inputId)}/clarify`, {
      body: {
        ...(resolution.actionChoice === undefined ? {} : { actionChoice: resolution.actionChoice }),
        ...(resolution.partnerId === undefined ? {} : { partnerId: resolution.partnerId }),
        ...(resolution.questionId === undefined ? {} : { questionId: resolution.questionId }),
        ...(resolution.questionVersion === undefined ? {} : { questionVersion: resolution.questionVersion }),
        ...(resolution.workbenchId === undefined ? {} : { workbenchId: resolution.workbenchId }),
        ...(resolution.text === undefined ? {} : { text: resolution.text }),
      },
      method: "POST",
    });
  }
  cancelJoiMessage(inputId: string) {
    return this.request<JoiAcceptedMessageDto>(`/api/v1/joi/messages/${encodeURIComponent(inputId)}/cancel`, {
      method: "POST",
    });
  }
  closeHistoricalReview(inputId: string) {
    return this.request<JoiAcceptedMessageDto>(`/api/v1/joi/messages/${encodeURIComponent(inputId)}/close-historical-review`, {
      method: "POST",
    });
  }
  moveReplyToExecution(goalId: string, sequence: number) {
    return this.request<{ placement: "EXECUTION" }>(`/api/v1/joi/goals/${encodeURIComponent(goalId)}/history/${String(sequence)}/execution`, { method: "POST" });
  }

  archiveJoiMessage(inputId: string) {
    return this.request<JoiAcceptedMessageDto>(`/api/v1/joi/messages/${encodeURIComponent(inputId)}/archive`, {
      method: "POST",
    });
  }
  unarchiveJoiMessage(inputId: string) {
    return this.request<JoiAcceptedMessageDto>(`/api/v1/joi/messages/${encodeURIComponent(inputId)}/unarchive`, {
      method: "POST",
    });
  }
  dismissJoiMessage(inputId: string) {
    return this.request<JoiAcceptedMessageDto>(`/api/v1/joi/messages/${encodeURIComponent(inputId)}/dismiss`, {
      method: "POST",
    });
  }
  retryJoiMessage(inputId: string, options: JoiRetryOptions = {}) {
    return this.request<JoiAcceptedMessageDto>(`/api/v1/joi/messages/${encodeURIComponent(inputId)}/retry`, {
      body: { ...options },
      method: "POST",
    });
  }
  async uploadJoiAttachment(file: File, purpose?: "mail" | "profile") {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return this.request<JoiAttachmentDto>("/api/v1/joi/attachments", {
      body: { bytes: btoa(binary), filename: file.name, mimeType: file.type || "application/octet-stream", ...(purpose ? { purpose } : {}) },
      method: "POST",
    });
  }
  importJoiAttachment(path: string) {
    return this.request<JoiAttachmentDto>("/api/v1/joi/attachments/import", {
      body: { path },
      method: "POST",
    });
  }
  listModelSources(includeCodexAccount = false) {
    return this.request<{ items: ModelSourceDto[] }>(this.desktop && includeCodexAccount ? "/api/v1/model-sources?include=codex-account" : "/api/v1/model-sources");
  }
  startAntigravityLogin(sourceId?: string) {
    return this.request<CodexLoginDto>("/api/v1/model-sources/antigravity-login", { method: "POST", body: { method: "browser", sourceId } });
  }
  antigravityLoginStatus(attemptId: string, signal: AbortSignal) {
    return this.request<CodexLoginDto>(`/api/v1/model-sources/antigravity-login/${encodeURIComponent(attemptId)}`, { signal });
  }
  completeAntigravityCallback(attemptId: string, callbackUrl: string) {
    return this.request<undefined>(`/api/v1/model-sources/antigravity-login/${encodeURIComponent(attemptId)}/callback`, { method: "POST", body: { callbackUrl } });
  }
  cancelAntigravityLogin(attemptId: string) {
    return this.request<undefined>(`/api/v1/model-sources/antigravity-login/${encodeURIComponent(attemptId)}`, { method: "DELETE" });
  }
  antigravityDiagnostics(signal?: AbortSignal) {
    return this.request<AntigravityDiagnosticsDto>("/api/v1/model-sources/antigravity-diagnostics", { ...(signal === undefined ? {} : { signal }) });
  }
  startCodexLogin(method: CodexLoginMethod, sourceId?: string) {
    return this.request<CodexLoginDto>("/api/v1/model-sources/codex-login", { method: "POST", body: { method, sourceId } });
  }
  codexLoginStatus(attemptId: string, signal: AbortSignal) {
    return this.request<CodexLoginDto>(`/api/v1/model-sources/codex-login/${encodeURIComponent(attemptId)}`, { signal });
  }
  completeCodexCallback(attemptId: string, callbackUrl: string) {
    return this.request<undefined>(`/api/v1/model-sources/codex-login/${encodeURIComponent(attemptId)}/callback`, { method: "POST", body: { callbackUrl } });
  }
  cancelCodexLogin(attemptId: string) {
    return this.request<undefined>(`/api/v1/model-sources/codex-login/${encodeURIComponent(attemptId)}`, { method: "DELETE" });
  }
  engineCatalog() {
    return this.request<{ items: { available: boolean; id: PartnerEngineDto; reason?: string; tools: string[] }[] }>("/api/v1/engines");
  }
  engineSkills(engine: PartnerEngineDto) {
    return this.request<{ items: { displayName: string; id: string }[] }>(`/api/v1/engines/${encodeURIComponent(engine)}/skills`);
  }
  ensureStarters() {
    return this.request<{ failed: string[] }>("/api/v1/partners/ensure-starters", { body: {}, method: "POST" });
  }
  createModelSource(body: { accessMode: ModelSourceAccessModeDto; apiKey: string; baseUrl?: string; compactionThresholdPercent?: number; contextWindow?: number; displayName?: string; kind: ModelSourceKindDto; maxOutputTokens?: number; modelId?: string; protocol: ModelSourceProtocolDto; thinkingEffort?: ThinkingEffort }) {
    return this.request<ModelSourceDto>("/api/v1/model-sources", { body, method: "POST" });
  }
  validateModelSource(sourceId: string) {
    return this.request<ModelSourceDto>(`/api/v1/model-sources/${encodeURIComponent(sourceId)}/validate`, { method: "POST" });
  }
  updateModelSource(sourceId: string, body: Record<string, unknown>) {
    return this.request<ModelSourceDto>(`/api/v1/model-sources/${encodeURIComponent(sourceId)}`, { body, method: "PATCH" });
  }
  deleteModelSource(sourceId: string) {
    return this.request<undefined>(`/api/v1/model-sources/${encodeURIComponent(sourceId)}`, { method: "DELETE" });
  }
  orderModelSources(sourceIds: string[]) {
    return this.request<{ items: ModelSourceDto[] }>("/api/v1/model-sources/order", { body: { sourceIds }, method: "PUT" });
  }
  listPartners() { return this.request<{ items: PartnerDto[] }>("/api/v1/partners"); }
  createPartner(body: {
    capabilities?: string[]; codexPermissions?: CodexPermissionsDto; description?: string; displayName: string; engine?: PartnerEngineDto; engineModelId?: string;
    kind: "a2a" | "local-pi"; modelIdOverride?: string; modelSourceId?: string; prompt?: string; skills: string[];
    toolPolicyMode?: "ALL" | "CUSTOM"; tools: string[];
  }) {
    return this.request<PartnerDto>("/api/v1/partners", { body, method: "POST" });
  }
  updatePartner(partnerId: string, body: {
    capabilities?: string[]; codexPermissions?: CodexPermissionsDto; description?: string; displayName: string; engine?: PartnerEngineDto; engineModelId?: string | null;
    modelIdOverride?: string | null; modelSourceId?: string | null; prompt?: string; promptMode?: "APPEND" | "REPLACE"; skills: string[]; toolPolicyMode?: "ALL" | "CUSTOM"; tools: string[];
  }) {
    return this.request<PartnerDto>(`/api/v1/partners/${encodeURIComponent(partnerId)}`, { body, method: "PATCH" });
  }
  revealPartnerPrompt(partnerId: string) {
    return this.request<PartnerPromptDto>(`/api/v1/partners/${encodeURIComponent(partnerId)}/prompt/reveal`, { method: "POST" });
  }
  testPartnerModel(partnerId: string) {
    return this.request<PartnerModelTestDto>(`/api/v1/partners/${encodeURIComponent(partnerId)}/test-model`, { method: "POST" });
  }
  setPartnerEnabled(partnerId: string, enabled: boolean) {
    return this.request<PartnerDto>(`/api/v1/partners/${encodeURIComponent(partnerId)}`, { body: { disabled: !enabled }, method: "PATCH" });
  }
  disablePartner(partnerId: string) {
    return this.request<PartnerDto>(`/api/v1/partners/${encodeURIComponent(partnerId)}`, { body: { disabled: true }, method: "PATCH" });
  }
  duplicatePartner(partnerId: string) {
    return this.request<PartnerDto>(`/api/v1/partners/${encodeURIComponent(partnerId)}/duplicate`, { method: "POST" });
  }
  deletePartner(partnerId: string) {
    return this.request<PartnerDto>(`/api/v1/partners/${encodeURIComponent(partnerId)}`, { method: "DELETE" });
  }
  listKnowledgeDocs(partnerId: string) {
    return this.request<{ items: PartnerKnowledgeDocDto[] }>(`/api/v1/partners/${encodeURIComponent(partnerId)}/knowledge`);
  }
  async uploadKnowledgeDoc(partnerId: string, file: File) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return this.request<PartnerKnowledgeDocDto>(`/api/v1/partners/${encodeURIComponent(partnerId)}/knowledge`, {
      body: { contentBase64: btoa(binary), filename: file.name },
      method: "POST",
    });
  }
  deleteKnowledgeDoc(partnerId: string, docId: string) {
    return this.request<undefined>(`/api/v1/partners/${encodeURIComponent(partnerId)}/knowledge/${encodeURIComponent(docId)}`, { method: "DELETE" });
  }
  partnerMemory(workbenchId: string, partnerId: string) {
    return this.request<{
      entries: { createdAt: string; memoryId: string; outcome: string; partnerId: string; sessionDataSource: string; title: string; workId?: string }[];
      summary?: string;
      summaryUpdatedAt?: string;
    }>(`/api/v1/partners/${encodeURIComponent(partnerId)}/memory?workbenchId=${encodeURIComponent(workbenchId)}`);
  }
  listPartnerInstances(workbenchId: string, partnerId: string) {
    return this.request<{ items: {
      createdAt: string; engine: string; externalSessionRef?: string; instanceId: string; lastUsedAt: string;
      partnerId: string; sessionPolicy: string; status: string;
    }[] }>(`/api/v1/partners/${encodeURIComponent(partnerId)}/instances?workbenchId=${encodeURIComponent(workbenchId)}`);
  }
  listLives() { return this.request<{ items: LifeDto[] }>("/api/v1/lives?limit=100"); }
  getLife(lifeId: string) { return this.request<LifeDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}`); }
  createLife(body: Record<string, unknown>) {
    return this.request<LifeDto>("/api/v1/lives", { body, idempotencyKey: randomUuid(), method: "POST" });
  }
  updateLife(lifeId: string, body: Record<string, unknown>) {
    return this.request<LifeDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}`, { body, method: "PATCH" });
  }
  archiveLife(lifeId: string) {
    return this.request<LifeDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/archive`, { method: "POST" });
  }
  deleteLife(lifeId: string) {
    return this.request<undefined>(`/api/v1/lives/${encodeURIComponent(lifeId)}`, { method: "DELETE" });
  }
  getLifeDeletionImpact(lifeId: string) {
    return this.request<LifeDeletionImpactDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/deletion-impact`);
  }
  changePrimaryAgent(lifeId: string, agentConnectionId: string) {
    return this.request<{ handoff: PrimaryAgentHandoffDto; life: LifeDto }>(`/api/v1/lives/${encodeURIComponent(lifeId)}/primary-agent`, {
      body: { agentConnectionId }, method: "POST",
    });
  }
  runtime(lifeId: string, action: "cancel-run" | "emergency-stop" | "pause" | "resume" | "start" | "stop") {
    return this.request<LifeDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/runtime/${action}`, { method: "POST" });
  }
  emergencyStopAll() { return this.request<undefined>("/api/v1/runtime/emergency-stop", { method: "POST" }); }
  sendMessage(lifeId: string, text: string, attachmentIds?: string[]) {
    return this.request<LifeEventDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/messages`, {
      body: { text, ...(attachmentIds === undefined || attachmentIds.length === 0 ? {} : { attachmentIds }) }, idempotencyKey: randomUuid(), method: "POST",
    });
  }
  async uploadAttachment(lifeId: string, file: File) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 32_768) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 32_768, bytes.length)));
    }
    return this.request<UserAttachmentDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/attachments`, {
      body: { bytes: btoa(binary), filename: file.name, mimeType: file.type || "application/octet-stream" },
      method: "POST",
    });
  }
  listEvents(lifeId: string) { return this.request<{ items: LifeEventDto[] }>(`/api/v1/lives/${encodeURIComponent(lifeId)}/events`); }
  listActivity(lifeId: string) { return this.request<{ items: LifeRuntimeActivityDto[] }>(`/api/v1/lives/${encodeURIComponent(lifeId)}/activity`); }
  listExpressions(lifeId: string) { return this.request<{ items: ExpressionDto[] }>(`/api/v1/lives/${encodeURIComponent(lifeId)}/expressions`); }
  continuity(lifeId: string) { return this.request<ContinuityDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/continuity`); }
  updateSchedule(lifeId: string, scheduleId: string, localTime: string, enabled: boolean) {
    return this.request<ContinuityDto["schedules"][number]>(`/api/v1/lives/${encodeURIComponent(lifeId)}/schedules/${encodeURIComponent(scheduleId)}`, {
      body: { enabled, localTime }, method: "PATCH",
    });
  }
  updateRhythm(lifeId: string, body: Record<string, unknown>) {
    return this.request<LifeDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/rhythm`, { body, method: "PATCH" });
  }
  listAgents() { return this.request<{ items: AgentDto[] }>("/api/v1/agents"); }
  addAgent(cardUrl: string, token: string) { return this.request<AgentDto>("/api/v1/agents", { body: { cardUrl, token }, method: "POST" }); }
  agentAction(agentId: string, action: "disable" | "enable" | "refresh", body?: Record<string, unknown>) {
    return this.request<AgentDto>(`/api/v1/agents/${encodeURIComponent(agentId)}/${action}`, { ...(body === undefined ? {} : { body }), method: "POST" });
  }
  getAgentDeletionImpact(agentId: string) {
    return this.request<{ activeInvocations: number; bindings: { lifeId: string; name: string; role: "COLLABORATOR" | "PRIMARY" }[] }>(`/api/v1/agents/${encodeURIComponent(agentId)}/deletion-impact`);
  }
  deleteAgent(agentId: string) { return this.request<undefined>(`/api/v1/agents/${encodeURIComponent(agentId)}`, { method: "DELETE" }); }
  rotateAgentToken(agentId: string, token: string) {
    return this.request<AgentDto>(`/api/v1/agents/${encodeURIComponent(agentId)}/rotate-token`, { body: { token }, method: "POST" });
  }
  bindCollaborator(lifeId: string, agentConnectionId: string) {
    return this.request<{ items: AgentDto[] }>(`/api/v1/lives/${encodeURIComponent(lifeId)}/collaborators`, {
      body: { agentConnectionId }, method: "POST",
    });
  }
  unbindCollaborator(lifeId: string, agentConnectionId: string) {
    return this.request<{ items: AgentDto[] }>(`/api/v1/lives/${encodeURIComponent(lifeId)}/collaborators/${encodeURIComponent(agentConnectionId)}`, { method: "DELETE" });
  }
  listInteractions() { return this.request<{ items: InteractionDto[] }>("/api/v1/interactions"); }
  answerInteraction(interactionId: string, answer: string) {
    return this.request<InteractionDto>(`/api/v1/interactions/${encodeURIComponent(interactionId)}/answer`, { body: { answer }, method: "POST" });
  }
  resumeAuthorization(interactionId: string) {
    return this.request<InteractionDto>(`/api/v1/interactions/${encodeURIComponent(interactionId)}/resume-authorization`, { method: "POST" });
  }
  extendBudget(lifeId: string, autonomousWakes = 6, invocations = 20) {
    return this.request<ContinuityDto["budget"]>(`/api/v1/lives/${encodeURIComponent(lifeId)}/budget/extend`, {
      body: { autonomousWakes, invocations }, method: "POST",
    });
  }
  remindTodo(lifeId: string, todoId: string) {
    return this.request<LifeEventDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/todos/${encodeURIComponent(todoId)}/remind`, { method: "POST" });
  }
  createTodo(lifeId: string, title: string, options: string | { affairId?: string; assignee?: string; dueAt?: string } = {}) {
    const fields = typeof options === "string" ? { dueAt: options } : options;
    return this.request<LifeEventDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/todos`, { body: { title, ...fields }, method: "POST" });
  }
  updateTodo(lifeId: string, todoId: string, body: Record<string, unknown>) {
    return this.request<LifeEventDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/todos/${encodeURIComponent(todoId)}`, { body, method: "PATCH" });
  }
  createAlarm(lifeId: string, reason: string, nextAt: string, options: { allowQuietHours?: boolean; recurrenceRule?: "DAILY" | "WEEKDAYS" | "WEEKENDS" | "WEEKLY"; repeatEveryMinutes?: number } = {}) {
    return this.request<LifeEventDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/alarms`, { body: { nextAt, reason, ...options }, method: "POST" });
  }
  cancelAlarm(lifeId: string, alarmId: string) {
    return this.request<LifeEventDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/alarms/${encodeURIComponent(alarmId)}`, { method: "DELETE" });
  }
  correctMemory(lifeId: string, memoryId: string, content: string) {
    return this.request<LifeEventDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/memories/${encodeURIComponent(memoryId)}/correct`, {
      body: { content }, method: "POST",
    });
  }
  forgetMemory(lifeId: string, memoryId: string) {
    return this.request<LifeEventDto>(`/api/v1/lives/${encodeURIComponent(lifeId)}/memories/${encodeURIComponent(memoryId)}/forget`, { method: "POST" });
  }
  artifactUrl(lifeId: string, artifactId: string, mode: "download" | "preview") {
    return `${this.origin}/api/v1/lives/${encodeURIComponent(lifeId)}/artifacts/${encodeURIComponent(artifactId)}/${mode}`;
  }
  diagnostics() { return this.request<DiagnosticsDto>("/api/v1/diagnostics"); }
  checkDatabaseIntegrity() { return this.request<{ checkedAt?: string; checking: boolean; status: string }>("/api/v1/diagnostics/integrity-check", { method: "POST" }); }
  diagnosticsExportUrl() { return `${this.origin}/api/v1/diagnostics/export`; }
  settings() { return this.request<SystemSettingsDto>("/api/v1/settings"); }
  updateSettings(body: UpdateSystemSettingsInput) { return this.request<SystemSettingsDto>("/api/v1/settings", { body: body as Record<string, unknown>, method: "POST" }); }
  desktopUpdate(signal?: AbortSignal) { return this.request<DesktopUpdateStatus>("/api/v1/desktop-update", { ...(signal === undefined ? {} : { signal }) }); }
  updateDesktop(body: DesktopUpdateCommand) { return this.request<DesktopUpdateStatus>("/api/v1/desktop-update", { body, method: "POST" }); }
  letterKeys() { return this.request<LetterKey[]>("/api/v1/remote/letter-keys"); }
  manageLetterKey(command: KeyCommand) {
    return this.request<Partial<IssuedLetterKey>>("/api/v1/remote/letter-keys", { method: "POST", body: { ...command } });
  }
  feishuAdmin() { return this.request<FeishuAdmin>("/api/v1/remote/letter-keys/feishu"); }
  approveFeishu(approval: FeishuApproval) {
    return this.request<FeishuAdmin>("/api/v1/remote/letter-keys/feishu", { method: "POST", body: { ...approval } });
  }
  remoteAccessStatus() { return this.request<RemoteAccessStatusDto>("/api/v1/remote"); }
  updateRemoteAccess(body: { enabled?: boolean; relayAuthentication?: string | null; relayUrl?: string }) {
    return this.request<RemoteAccessStatusDto>("/api/v1/remote", { body, method: "POST" });
  }
  createRemotePairing() { return this.request<RemoteAccessStatusDto>("/api/v1/remote/pairings", { method: "POST" }); }
  revokeRemoteDevice(deviceId: string) {
    return this.request<RemoteAccessStatusDto>(`/api/v1/remote/devices/${encodeURIComponent(deviceId)}`, { method: "DELETE" });
  }
  listBackups() { return this.request<{ items: BackupDto[] }>("/api/v1/backups"); }
  createBackup() { return this.request<BackupDto>("/api/v1/backups", { method: "POST" }); }
  restoreBackup(backupId: string) {
    return this.request<{ backupId: string; restartRequired: true }>(`/api/v1/backups/${encodeURIComponent(backupId)}/restore`, { method: "POST" });
  }
}

export async function createApi(): Promise<{ api: DigitalLifeApi; configured: boolean; desktop: boolean }> {
  const startupLocaleVersion = localeVersion();
  const bridge = window.digitalLifeDesktop;
  const runtimeInfo = bridge === undefined ? undefined : await bridge.getRuntimeInfo();
  const origin = import.meta.env.DEV ? window.location.origin : runtimeInfo?.apiOrigin ?? window.location.origin;
  const api = new DigitalLifeApi(origin, bridge !== undefined);
  const { configured } = await api.authStatus();
  if (bridge !== undefined) {
    const nonce = await bridge.createBootstrapNonce();
    const grant = await api.bootstrap(nonce.nonce);
    api.setCsrfToken(grant.csrfToken);
    connectDesktopLocale({ preference: runtimeInfo?.uiLocale, systemLanguages: runtimeInfo?.systemLanguages ?? navigator.languages, save: async (uiLocale) => { await api.updateSettings({ uiLocale }); } }, startupLocaleVersion);
  }
  return { api, configured, desktop: bridge !== undefined };
}
