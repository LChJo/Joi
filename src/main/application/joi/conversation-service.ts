import { DomainError } from "../../domain/errors.js";
import type { UserQuestionService } from "./user-question-service.js";
import type { AnswerUserQuestionInput } from "../../../shared/user-questions.js";
import { CONVERSATION_PI_EXTENSIONS,CONVERSATION_TITLE_MAX_LENGTH,isConversationPiExtensions,type SendConversationInput,type ConversationDto,type ConversationInheritanceDto } from "../../../shared/conversations.js";
import type { ConversationStore, ConversationHandoffPort, ConversationSegment, ConversationSubmission } from "../ports/conversations.js";
import type { Clock, IdGenerator } from "../ports/runtime-store.js";
import type { WorkbenchCatalog, WorkbenchContextSnapshotStore, WorkbenchWorkspaceRepository } from "../ports/workbench-context.js";
import type { PartnerRegistryRepository } from "../ports/partner-registry.js";
import type { PartnerInstanceManager } from "../partners/partner-instance-manager.js";
import type { PartnerSkillCatalog } from "../ports/partner-skills.js";
import { maskSecretText, normalizeAgentConversationEntries, sanitizeAgentConversationText, type AgentConversationDraft } from "../partners/agent-conversation-presentation.js";
import { workspaceArtifactRelativePath } from "../../domain/work/workspace-artifact-reference.js";
import { effectiveInitialLocalAccess } from "../../domain/work/work-execution-needs.js";
import type { ConversationContextDto,ConversationTurnDto,ConversationUpdateDto } from "../../../shared/conversations.js";
import type { ConversationSubagentPort } from "../ports/conversation-subagents.js";
import { ConversationActivity } from "./conversation-activity.js";
import { partnerRunFailureFromError,partnerRunArtifactsFromError,partnerRunConversationFromError,wrapPartnerRunFailure } from "../partners/partner-run-failure.js";
import type { PartnerRunOutput } from "../ports/partner-execution.js";
import type { ConversationSteeringHandler } from "../ports/partner-instances.js";

const PUBLIC_FAILURE_CODES = new Set(["timeout","connection_error","connect","rate_limited","server_error","auth_forbidden","invalid_api_key","http_401","http_403","model_access_forbidden","region_forbidden",
  "invalid_model","unsupported_parameter","invalid_request","model_refused","context_too_large","model_context_budget_exhausted","partner_run_timed_out","partner_run_idle_timed_out",
  "partner_tool_timed_out","partner_run_stalled","workspace_write_forbidden","workspace_write_protocol_invalid","partner_tool_not_allowed","conversation_session_invalid","conversation_persistence_failed",
  "conversation_revision_missing","workbench_not_found","conversation_interrupted","conversation_cleanup_timed_out","partner_worker_exited","partner_worker_unavailable"]);

function conversationFailure(error: unknown) {
  const failure = partnerRunFailureFromError(error);
  const reasonCode = failure.reasonCode === "http_408" ? "timeout" : failure.reasonCode === "http_429" ? "rate_limited"
    : /^http_5\d\d$/u.test(failure.reasonCode) ? "server_error" : PUBLIC_FAILURE_CODES.has(failure.reasonCode) ? failure.reasonCode
    : /^(?:E(?:CONN|NET|HOST|AI_|TIMEDOUT|NOTFOUND)|UND_ERR_)/u.test(failure.reasonCode) ? "connection_error" : "conversation_execution_failed";
  return { phase: failure.phase,reasonCode,retryable: reasonCode !== "conversation_execution_failed" && failure.retryable,sideEffectState: failure.sideEffectState };
}

interface Lease { generation: number; workspaceRef: string; workId: string; }
export interface ConversationLeasePort {
  acquire(input: { accessMode: "READ" | "WRITE"; workId: string; workspaceRef: string }): Promise<Lease | null>;
  renew(input: Lease): Promise<Lease | null>;
  requestWrite(input: Lease): Promise<Lease | null>;
  release(workId: string, generation?: number): Promise<void>;
  cancelWait(workId: string): Promise<void>;
}
export interface ConversationInheritancePort {
  read(workbenchId: string, partnerId: string, networkId: string): Promise<ConversationInheritanceDto & { instructions: string }>;
}
interface Network { sourceId: string; displayName: string;activeSourceRevisionId?: string; activeModel: { id: string;revisionId?: string }; status: string; }

function identity(value: string): void {
  if (!/^[a-z0-9_-]{1,160}$/iu.test(value)) throw new DomainError("conversation_identity_invalid", "Conversation identity is invalid.");
}

function projectDrafts(conversationId: string,turn: ConversationTurnDto,drafts: AgentConversationDraft[]): ConversationTurnDto["entries"] {
  return normalizeAgentConversationEntries({ agentId: conversationId,runId: turn.turnId,startedAt: turn.createdAt },drafts)
    .filter(e => e.role !== "USER" || e.steeringTurnId !== undefined).map(({ order,runId: _runId,artifact,...entry }) => ({ ...entry,sequence: order,
      ...(artifact === undefined ? {} : { artifact: { name: artifact.name,size: artifact.size,mimeType: artifact.mimeType,kind: "FILE" as const } }) }));
}

function projectArtifacts(artifacts: PartnerRunOutput["artifacts"]): ConversationTurnDto["artifacts"] {
  return artifacts.map(a => {
    const relativePath = workspaceArtifactRelativePath(a.artifactRef);
    return { name: sanitizeAgentConversationText(a.name),size: a.size,...(a.mimeType === undefined ? {} : { mimeType: a.mimeType }),
      ...(relativePath === undefined || sanitizeAgentConversationText(relativePath) !== relativePath ? {} : { relativePath }) };
  });
}

interface ActiveConversationRun {
  turnId: string;
  controller: AbortController;
  done: Promise<undefined>;
  steering: ConversationSteeringHandler | undefined;
  steeringWork: Promise<void> | undefined;
  steeringRequested: boolean;
}

export class ConversationService {
  readonly #active = new Map<string,ActiveConversationRun>();
  readonly #stopping = new Map<string,Promise<void>>();
  readonly #listeners = new Map<string,Set<(update: ConversationUpdateDto) => void>>();
  #closed = false;
  constructor(private readonly dependencies: {
    clock: Clock; ids: IdGenerator; store: ConversationStore;
    handoffs: ConversationHandoffPort;
    workbenches: WorkbenchCatalog;
    workspaces: Pick<WorkbenchWorkspaceRepository, "getWorkspace">;
    ensureManagedWorkspace?: (workbenchId: string) => Promise<void>;
    contexts: WorkbenchContextSnapshotStore;
    revisions: Pick<PartnerRegistryRepository, "getActive">;
    instances: Pick<PartnerInstanceManager, "dispatch"> & Partial<Pick<PartnerInstanceManager,"abandonSuspended" | "readSettledResult">>;
    networks: { list(): Promise<Network[]> };
    skills: Pick<PartnerSkillCatalog, "validateRefs">;
    inheritance: ConversationInheritancePort;
    attachments?: { validate(ids: string[]): Promise<void>; stage(input: { ids: string[]; turnId: string }): Promise<string> };
    subagents?: Pick<ConversationSubagentPort,"list" | "cancel">;
    questions?: Pick<UserQuestionService,"answer" | "subscribe" | "cancelOwner" | "recoveryRecords" | "interruptUnfinishedConversations">;
  }) {
    dependencies.questions?.subscribe(scope => {
      if (scope.kind !== "CONVERSATION") return;
      void this.get(scope.id).then(item => {
        const current = item.turns.find(turn => turn.status === "RUNNING") ?? item.turns.at(-1);
        if (current !== undefined) this.#publish({ conversationId: scope.id,turn: current,...(item.context === undefined ? {} : { context: item.context }) });
      }).catch(() => undefined);
    });
  }
  list(archived = false) { return this.dependencies.store.list(archived); }
  subscribe(id: string,listener: (update: ConversationUpdateDto) => void): () => void {
    identity(id);
    const listeners = this.#listeners.get(id) ?? new Set();
    listeners.add(listener);this.#listeners.set(id,listeners);
    return () => { listeners.delete(listener);if (listeners.size === 0) this.#listeners.delete(id); };
  }
  #publish(update: ConversationUpdateDto): void {
    if (this.dependencies.questions !== undefined) {
      void this.get(update.conversationId).then(item => {
        const turn = item.turns.find(candidate => candidate.turnId === update.turn.turnId);
        if (turn !== undefined) this.#emit({ ...update,turn });
      }).catch(() => undefined);
      return;
    }
    this.#emit(update);
  }
  #emit(update: ConversationUpdateDto): void {
    for (const listener of this.#listeners.get(update.conversationId) ?? []) {
      try { listener(update); } catch { /* Observers cannot interrupt conversation execution. */ }
    }
  }
  #canAccept(id: string): boolean { return !this.#closed && !this.#stopping.has(id); }
  #canStart(id: string): boolean { return this.#canAccept(id) && !this.#active.has(id); }
  #steeringHandler(id: string,active: ActiveConversationRun): ConversationSteeringHandler | undefined {
    return this.#canAccept(id) && !active.controller.signal.aborted ? active.steering : undefined;
  }
  #requestSteering(id: string): void {
    const active = this.#active.get(id);
    if (active === undefined || this.#steeringHandler(id,active) === undefined) return;
    active.steeringRequested = true;
    if (active.steeringWork !== undefined) return;
    active.steeringWork = Promise.resolve().then(async () => {
      while (active.steeringRequested && this.#steeringHandler(id,active) !== undefined) {
        active.steeringRequested = false;
        const candidate = await this.dependencies.store.reserveSteering(active.turnId);
        if (candidate === null) continue;
        const handler = this.#steeringHandler(id,active);
        const outcome = handler === undefined ? "DEFERRED" : await handler(candidate).catch(() => "UNKNOWN" as const);
        const turn = await this.dependencies.store.settleSteering(active.turnId,candidate.turnId,outcome);
        if (turn !== null) this.#publish({ conversationId: id,turn });
        if (outcome === "DELIVERED") active.steeringRequested = true;
        else active.steering = undefined;
      }
    }).catch(() => { active.steering = undefined; }).finally(() => {
      active.steeringWork = undefined;
      if (active.steeringRequested) this.#requestSteering(id);
    });
  }
  async rename(id: string,title: string) {
    identity(id);
    if (typeof title !== "string" || title.trim() === "" || title.trim().length > CONVERSATION_TITLE_MAX_LENGTH || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(title)) {
      throw new DomainError("conversation_title_invalid","Enter a title of 1 to 80 characters on one line.");
    }
    return this.dependencies.store.rename(id,sanitizeAgentConversationText(title.trim()),this.dependencies.clock.now().toISOString());
  }
  page(id: string,cursor?: string,limit?: number) { return this.dependencies.store.page(id,cursor,limit); }
  events(id: string,cursor?: string) { return this.dependencies.store.events(id,cursor); }
  async cancelChild(id: string,childId: string) {
    const conversation = await this.get(id),parent = conversation.turns.find(turn => turn.status === "RUNNING") ?? conversation.turns.filter(turn => turn.status !== "QUEUED" && turn.steeringParentTurnId === undefined).at(-1);
    if (parent === undefined || !(await this.dependencies.subagents?.list(parent.turnId))?.some(child => child.childId === childId)) throw new DomainError("subagent_not_found","Child does not belong to this conversation turn.");
    await this.dependencies.subagents?.cancel(parent.turnId,childId);
    await this.dependencies.questions?.cancelOwner(childId);
  }
  async archive(id: string) { identity(id);await this.dependencies.store.setState(id,"ARCHIVED",this.dependencies.clock.now().toISOString()); }
  async restore(id: string) { identity(id);await this.dependencies.store.setState(id,"ACTIVE",this.dependencies.clock.now().toISOString()); }
  async delete(id: string) { identity(id);await this.dependencies.store.setState(id,"DELETED",this.dependencies.clock.now().toISOString()); }
  async get(id: string): Promise<ConversationDto> {
    const item = await this.dependencies.store.get(id);
    if (item === null) throw new DomainError("conversation_not_found", "Conversation was not found.");
    return item;
  }
  async answerQuestion(id: string, questionId: string, input: AnswerUserQuestionInput) {
    await this.get(id);
    if (this.dependencies.questions === undefined) throw new DomainError("question_unavailable", "Questions are unavailable.");
    return this.dependencies.questions.answer({ kind: "CONVERSATION",id },questionId,input);
  }
  async resumeQuestion(id: string, questionId: string): Promise<ConversationDto> {
    const conversation = await this.get(id);
    const service = this.dependencies.questions;
    if (service === undefined) throw new DomainError("question_unavailable", "Questions are unavailable.");
    const records = await service.recoveryRecords({kind:"CONVERSATION",id});
    const question = records.find(item => item.questionId === questionId);
    if (question === undefined) throw new DomainError("question_stale", "The question is not interrupted.");
    const parentTurnId = question.parentTurnId ?? question.ownerId;
    const prior = await this.dependencies.store.latestQuestionRecovery(parentTurnId);
    if (prior !== null && ["QUEUED","RUNNING","COMPLETED"].includes(prior.status)) return this.get(id);
    const questions = records.filter(item => (item.parentTurnId ?? item.ownerId) === parentTurnId && item.delivery === "INTERRUPTED"
      && (item.status === "ACTIVE" || item.status === "QUEUED" || item.status === "ANSWERED"));
    if (question.delivery !== "INTERRUPTED" || question.status === "CANCELED" || question.status === "SUPERSEDED") throw new DomainError("question_stale", "The question is not interrupted.");
    const record = await this.dependencies.store.turn(parentTurnId);
    if (record?.conversation.conversationId !== id || !["INTERRUPTED","FAILED","STOPPED"].includes(record.turn.status)) throw new DomainError("question_stale", "The original turn cannot be resumed.");
    const recoveryContext = ["用户明确要求从已保存的回答继续此前中断的任务。先核验已有执行事实和未知副作用；不要重放历史工具。问答仅用于现有权限内的任务决策，不替代本人签署或独立授权。",`原请求：${record.text}`,
      ...questions.map(item => item.answer !== undefined
        ? `问题：${item.question}\n回答：${item.answer.text}\n回执来源：${item.answer.source}`
        : item.questionId === questionId ? `问题：${item.question}\n回答：${item.defaultAnswer}\n回执来源：USER_DEFAULT`
          : `尚未回答的问题：${item.question}\n此问题没有用户回答或默认选择；必要时重新提问，不得推定同意。`)].join("\n\n");
    const requestId = prior === null ? `question_resume_${parentTurnId}` : `question_retry_${prior.turnId}`;
    return this.send({conversationId:id,workbenchId:conversation.workbenchId,requestId,
      text:"请根据已保存的问题与答案继续中断任务，先核验已有事实，不重放未知副作用。",partnerId:record.turn.config.partnerId,networkId:record.turn.config.networkId,skills:record.turn.config.skills,attachmentIds:record.turn.config.attachmentIds,
      subagentsEnabled:record.turn.config.subagentsEnabled ?? true,piExtensions:record.turn.config.piExtensions ?? []},
      { recoveryContext,questionRecovery:{ sourceTurnId:parentTurnId,questionId } });
  }
  async fork(sourceId: string,turnId: string,targetId: string): Promise<ConversationDto> {
    identity(sourceId);identity(turnId);identity(targetId);
    const { store,handoffs,clock } = this.dependencies;
    const request = { sourceId,turnId,targetId };
    const existing = await store.existingFork(request);
    if (existing !== null) return existing;
    const source = await store.forkSource(sourceId,turnId);
    const state = await handoffs.build({ conversationId: sourceId,workbenchId: source.workbenchId,source: source.segment,history: source.history,
      fork: { turnId,...(source.messageCount === undefined ? {} : { messageCount: source.messageCount }),
        ...(source.inherited === undefined ? {} : { inherited: source.inherited }) } });
    const title = `Fork · ${source.title}`.slice(0,CONVERSATION_TITLE_MAX_LENGTH);
    return store.createFork({ ...request,state,title,at: clock.now().toISOString() });
  }
  async inheritance(workbenchId: string, partnerId: string, networkId: string): Promise<ConversationInheritanceDto> {
    const value = await this.dependencies.inheritance.read(workbenchId,partnerId,networkId);
    return { memoryCount: value.memoryCount,evolutionRevisionId: value.evolutionRevisionId };
  }
  async send(input: SendConversationInput, recovery?: Pick<ConversationSubmission,"recoveryContext" | "questionRecovery">) {
    if (this.#closed) throw new DomainError("conversation_stopped", "Conversation execution has been stopped. Restart Joi to continue.");
    identity(input.conversationId); identity(input.requestId);
    if (typeof input.text !== "string" || input.text.trim() === "" || input.text.length > 64_000) throw new DomainError("conversation_text_invalid", "Enter a message of at most 64000 characters.");
    if (!Array.isArray(input.skills) || !Array.isArray(input.attachmentIds) || input.skills.length > 64 || input.attachmentIds.length > 16
      || [...input.skills,...input.attachmentIds].some(s => typeof s !== "string" || s.length > 240)) throw new DomainError("conversation_selection_invalid", "Conversation selections are invalid.");
    if (input.subagentsEnabled !== undefined && typeof input.subagentsEnabled !== "boolean") throw new DomainError("conversation_selection_invalid","Child agent selection is invalid.");
    if (input.piExtensions !== undefined && !isConversationPiExtensions(input.piExtensions)) throw new DomainError("conversation_selection_invalid","Pi extension selection is invalid.");
    const piExtensions = CONVERSATION_PI_EXTENSIONS.filter(id => input.piExtensions?.includes(id));
    const prior = await this.dependencies.store.request(input.requestId);
    if (prior !== null) {
      if (prior.conversation.conversationId !== input.conversationId || prior.conversation.workbenchId !== input.workbenchId || prior.text !== input.text.trim()
        || prior.questionRecoverySourceTurnId !== recovery?.questionRecovery?.sourceTurnId
        || prior.turn.config.partnerId !== input.partnerId || prior.turn.config.networkId !== input.networkId
        || (prior.turn.config.subagentsEnabled ?? true) !== (input.subagentsEnabled ?? true)
        || JSON.stringify(CONVERSATION_PI_EXTENSIONS.filter(id => prior.turn.config.piExtensions?.includes(id))) !== JSON.stringify(piExtensions)
        || JSON.stringify(prior.turn.config.skills) !== JSON.stringify(input.skills) || JSON.stringify(prior.turn.config.attachmentIds) !== JSON.stringify(input.attachmentIds)) throw new DomainError("conversation_request_conflict", "Request identity is already in use.");
      return prior.conversation;
    }
    if (this.#stopping.has(input.conversationId)) throw new DomainError("conversation_busy","The conversation is stopping.");
    const existing = await this.dependencies.store.get(input.conversationId);
    if (existing !== null && existing.workbenchId !== input.workbenchId) throw new DomainError("conversation_workbench_locked", "The conversation workbench cannot be changed.");
    const revision = await this.dependencies.revisions.getActive(input.partnerId);
    if (revision?.status !== "ACTIVE" || revision.kind !== "local-pi") throw new DomainError("conversation_partner_unavailable", "Select an active local partner.");
    if (revision.engine !== "pi-core" && piExtensions.length > 0) throw new DomainError("conversation_selection_invalid","Pi extensions require a Pi partner.");
    const network = (await this.dependencies.networks.list()).find(n => n.sourceId === input.networkId);
    if (revision.engine === "pi-core" && network?.status !== "READY") throw new DomainError("model_source_not_ready", "Select a ready model network from Settings.");
    this.dependencies.skills.validateRefs(revision.engine,input.skills);
    if (input.attachmentIds.length > 0) {
      if (this.dependencies.attachments === undefined) throw new DomainError("conversation_attachments_unavailable", "Attachments are unavailable.");
      await this.dependencies.attachments.validate(input.attachmentIds);
    }
    let workspace = await this.dependencies.workspaces.getWorkspace(input.workbenchId);
    if (workspace?.kind === "MANAGED" && this.dependencies.ensureManagedWorkspace !== undefined) {
      await this.dependencies.ensureManagedWorkspace(input.workbenchId).catch(() => { throw new DomainError("workbench_workspace_not_ready","The managed workbench directory is unavailable."); });
      workspace = await this.dependencies.workspaces.getWorkspace(input.workbenchId);
    }
    if (workspace?.status !== "READY") throw new DomainError("workbench_workspace_not_ready", "Bind a workbench working directory first.");
    // Removing the optional override enforces Settings as the sole owner of Pi model choice.
    const base = { ...revision };
    delete base.modelIdOverride; delete base.modelSourceId;
    if (!this.#canAccept(input.conversationId)) throw new DomainError("conversation_busy","The conversation is stopping.");
    const turnId = this.dependencies.ids.next("chat_turn");
    const next = await this.dependencies.store.submit({ conversationId: input.conversationId,workbenchId: input.workbenchId,
      ...recovery,
      turnId,requestId: input.requestId,text: input.text.trim(),at: this.dependencies.clock.now().toISOString(),
      revision: { ...base,skills: [...input.skills],...(revision.engine === "pi-core" ? { modelSourceId: input.networkId } : {}) },
      config: { partnerId: revision.partnerId,partnerName: revision.displayName,
        networkId: revision.engine === "pi-core" ? input.networkId : "native",networkName: revision.engine === "pi-core" ? network?.displayName ?? "" : revision.engine,
        modelName: revision.engine === "pi-core" ? network?.activeModel.id ?? "" : revision.engineModelId ?? revision.engine,
        ...(revision.engine !== "pi-core" || network?.activeSourceRevisionId === undefined || network.activeModel.revisionId === undefined ? {} : { sourceRevisionId: network.activeSourceRevisionId,modelRevisionId: network.activeModel.revisionId }),
        subagentsEnabled: input.subagentsEnabled ?? true,piExtensions,skills: [...input.skills],attachmentIds: [...input.attachmentIds] } });
    const accepted = next.turns.find(turn => turn.turnId === turnId);
    if (accepted !== undefined) this.#publish({ conversationId: input.conversationId,turn: accepted });
    this.#requestSteering(input.conversationId);
    return next;
  }
  stop(id: string): Promise<void> {
    const existing = this.#stopping.get(id);
    if (existing !== undefined) return existing;
    const stopping = this.#stop(id).finally(() => this.#stopping.delete(id));
    this.#stopping.set(id,stopping);
    return stopping;
  }
  async #stop(id: string) {
    const previous = await this.get(id);
    const active = this.#active.get(id);
    active?.controller.abort();
    await this.dependencies.store.stop(id);
    for (const turn of previous.turns.filter(item => item.status === "RUNNING" || item.status === "QUEUED")) {
      await this.dependencies.questions?.cancelOwner(turn.turnId);
    }
    for (const child of previous.children ?? []) await this.dependencies.questions?.cancelOwner(child.childId);
    await active?.done;
    await this.dependencies.store.stop(id);
    const conversation = await this.get(id);
    for (const turn of conversation.turns.filter(item => previous.turns.some(prior => prior.turnId === item.turnId && prior.status === "QUEUED"))) this.#publish({ conversationId: id,turn });
  }
  close(): void { this.#closed = true; for (const active of this.#active.values()) active.controller.abort(new DomainError("conversation_shutdown", "The host is shutting down.")); }
  async emergencyStop(): Promise<void> {
    this.#closed = true;
    for (const [id,active] of this.#active) {
      active.controller.abort();
      const item = await this.get(id);
      for (const turn of item.turns.filter(candidate => candidate.status === "RUNNING" || candidate.status === "QUEUED")) {
        await this.dependencies.questions?.cancelOwner(turn.turnId);
      }
      for (const child of item.children ?? []) await this.dependencies.questions?.cancelOwner(child.childId);
    }
    await Promise.all([...this.#active.values()].map(active => active.done));await this.dependencies.store.stopAll();
  }

  async recoverInterrupted(): Promise<void> {
    const { instances,store,clock } = this.dependencies;
    await this.dependencies.questions?.interruptUnfinishedConversations();
    if (instances.readSettledResult !== undefined) {
      for (const turnId of await store.runningPiTurns()) {
        const record = await store.turn(turnId);
        if (record?.revision?.engine !== "pi-core" || record.turn.status !== "RUNNING") continue;
        const { conversationId,workbenchId } = record.conversation;
        const segment = await store.segment(conversationId,turnId);
        if (segment === undefined) continue;
        const result = await instances.readSettledResult({ revision: record.revision,request: { conversationId,workbenchId,
          conversationSegmentId: segment.segmentId,actionId: turnId,workId: turnId,contextSnapshotId: "",taskProjection: "" } }).catch(() => null);
        if (result === null || result.status === "SUSPENDED") continue;
        const entries = result.conversation === undefined ? record.turn.entries : [
          ...projectDrafts(conversationId,record.turn,result.conversation),...record.turn.entries.filter(entry => entry.kind === "ACTIVITY"),
        ];
        const completed = result.status === "COMPLETED" || result.status === "WAITING_INPUT";
        const supplements: AgentConversationDraft[] = [];
        if (result.output.body !== "" && !(completed && result.conversation !== undefined && entries.some(entry => entry.kind === "MARKDOWN" && entry.role === "AGENT"))
          && !entries.some(entry => entry.text === (completed ? maskSecretText : sanitizeAgentConversationText)(result.output.body))) {
          supplements.push({ kind: completed ? "MARKDOWN" : "ERROR",role: "AGENT",text: result.output.body });
        }
        if (result.output.pendingQuestion !== undefined && !entries.some(entry => entry.text === maskSecretText(result.output.pendingQuestion ?? ""))) {
          supplements.push({ kind: "MARKDOWN",role: "AGENT",text: result.output.pendingQuestion });
        }
        const supplementalEntries = projectDrafts(conversationId,record.turn,supplements).map(entry => ({ ...entry,entryId: `recovered:${entry.entryId}` }));
        await store.update(turnId,{ entries: [...entries,...supplementalEntries].map((entry,index) => ({ ...entry,sequence: index + 1 })),
          artifacts: projectArtifacts(result.output.artifacts),status: completed ? "COMPLETED" : "FAILED",
          ...(completed ? {} : { errorCode: "conversation_execution_failed" }) });
      }
    }
    await store.recoverInterrupted(clock.now().toISOString());
  }

  async deliver(turnId: string): Promise<void> {
    const initial = await this.dependencies.store.turn(turnId);
    if (initial?.turn.status !== "QUEUED") return;
    const conversationId = initial.conversation.conversationId;
    const predecessor = this.#active.get(conversationId);
    if (predecessor !== undefined) await predecessor.done;
    const record = predecessor === undefined ? initial : await this.dependencies.store.turn(turnId);
    if (record?.turn.status !== "QUEUED") return;
    if (!this.#canStart(conversationId)) throw new DomainError("conversation_busy","The queued conversation cannot start yet.");
    const workspace = await this.dependencies.workspaces.getWorkspace(record.conversation.workbenchId);
    if (workspace?.status !== "READY") throw new DomainError("workbench_workspace_not_ready", "Workbench workspace is unavailable.");
    if (!this.#canStart(conversationId)) throw new DomainError("conversation_busy","The queued conversation cannot start yet.");
    const controller = new AbortController();
    const completion = Promise.withResolvers<undefined>();
    const active: ActiveConversationRun = { turnId,controller,done: completion.promise,steering: undefined,steeringWork: undefined,steeringRequested: false };
    this.#active.set(record.conversation.conversationId,active);
    let entries: ConversationTurnDto["entries"] = [];
    let baseEntries: ConversationTurnDto["entries"] = [];
    const activity = new ConversationActivity(turnId,() => this.dependencies.clock.now().toISOString());
    let acceptingActivity = true,writes = Promise.resolve();
    let artifacts: ConversationTurnDto["artifacts"] = [];
    let suspendedInstanceId: string | undefined;
    let lastFlush = 0;
    let pendingFlush: ReturnType<typeof setTimeout> | undefined;
    let currentContext: ConversationContextDto | undefined;
    const publish = (update: Pick<ConversationTurnDto,"entries" | "artifacts" | "status" | "errorCode" | "failure">,context = currentContext,relatedTurn?: ConversationTurnDto) => {
      this.#publish({ conversationId: record.conversation.conversationId,turn: { ...record.turn,...update },
        ...(context === undefined ? {} : { context }),...(relatedTurn === undefined ? {} : { relatedTurn }) });
    };
    const flush = async (force = false): Promise<void> => {
      entries = activity.project(baseEntries);
      if (!acceptingActivity) return;
      const elapsed = this.dependencies.clock.now().getTime() - lastFlush;
      if (!force && elapsed < 100) {
        pendingFlush ??= setTimeout(() => { pendingFlush = undefined;void flush(true).catch(() => undefined); },100 - elapsed);
        return;
      }
      if (pendingFlush !== undefined) { clearTimeout(pendingFlush);pendingFlush = undefined; }
      lastFlush = this.dependencies.clock.now().getTime();
      if (currentContext !== undefined) { currentContext = { ...currentContext,activityAt: this.dependencies.clock.now().toISOString() };activity.context(currentContext);entries = activity.project(baseEntries); }
      const snapshot = entries,contextSnapshot = currentContext;
      writes = writes.catch(() => undefined).then(async () => {
        const update = { entries: snapshot,artifacts,status: "RUNNING" as const };
        await this.dependencies.store.update(turnId,update);
        if (contextSnapshot !== undefined) await this.dependencies.store.context(record.conversation.conversationId,turnId,contextSnapshot);
        publish(update,contextSnapshot);
      });
      await writes;
    };
    const progress = async (drafts: AgentConversationDraft[],force = false) => {
      if (!acceptingActivity) return;
      const next = projectDrafts(record.conversation.conversationId,record.turn,drafts);
      const delivered = next.some(entry => entry.steeringTurnId !== undefined && !baseEntries.some(prior => prior.steeringTurnId === entry.steeringTurnId));
      baseEntries = next;
      await flush(force || delivered);
    };
    const settle = async (patch: Parameters<ConversationStore["update"]>[1]) => {
      active.steering = undefined;
      try { await this.dependencies.store.update(turnId,patch); }
      catch { throw wrapPartnerRunFailure({ code: "conversation_persistence_failed" },{ phase: "RECOVERY",sideEffectState: "UNKNOWN" }); }
      const sourceTurnId = record.questionRecoverySourceTurnId;
      const related = patch.status === "COMPLETED" && sourceTurnId !== undefined && this.#listeners.has(record.conversation.conversationId)
        ? await this.dependencies.store.turn(sourceTurnId).catch(() => null) : null;
      publish(patch,currentContext,related?.turn);
    };
    try {
      if (!await this.dependencies.store.begin(turnId)) return;
      publish({ entries,artifacts,status: "RUNNING" });
      controller.signal.throwIfAborted();
      if (record.revision === null) throw new DomainError("conversation_revision_missing", "Conversation configuration is unavailable.");
      const revision = record.revision;
      const accessCeiling = effectiveInitialLocalAccess("WRITE", revision) === "WRITE" ? "WRITE" : "READ";
      const wb = await this.dependencies.workbenches.getWorkbench(record.conversation.workbenchId);
      if (wb === null) throw new DomainError("workbench_not_found", "Workbench was not found.");
      const inherited = await this.dependencies.inheritance.read(wb.workbenchId,record.turn.config.partnerId,record.turn.config.networkId);
      const contextSnapshotId = this.dependencies.ids.next("chat_context");
      await this.dependencies.contexts.save({ contextSnapshotId,workbenchId: wb.workbenchId,workId: turnId,createdAt: record.turn.createdAt,
        personaRevisionId: wb.profile.personaRevisionId,memorySummaryRefs: [`workbench_memory:${wb.memory.namespaceId}`],workspaceRef: workspace.workspaceRef,
        safeContext: { activeWork: [],recentResults: [],workbenchName: wb.profile.name,projectLabel: wb.project.label,responsibility: wb.profile.scopeSummary,
          work: { accessMode: accessCeiling,title: "Conversation",workId: turnId } } });
      const conversationId = record.conversation.conversationId;
      const capabilityKey = JSON.stringify([revision.partnerRevisionId,revision.skills,record.turn.config.piExtensions ?? [],record.turn.config.subagentsEnabled ?? true]);
      let segment = await this.dependencies.store.segment(conversationId,turnId);
      if (segment === undefined) {
        const previous = await this.dependencies.store.segment(conversationId);
        if (previous?.partnerId === revision.partnerId && previous.engine === revision.engine && previous.capabilityKey === capabilityKey) {
          segment = await this.dependencies.store.activateSegment(conversationId,turnId,previous,previous.segmentId);
        } else {
          const legacy = previous === undefined ? await this.dependencies.store.session(conversationId) : undefined;
          const source: ConversationSegment | undefined = previous ?? (legacy === undefined ? undefined : { segmentId: "legacy",partnerId: "legacy",engine: legacy.engine,capabilityKey: "legacy",state: legacy });
          const handoff = source === undefined ? await this.dependencies.store.forkSeed(conversationId)
            : await this.dependencies.handoffs.build({ conversationId,workbenchId: wb.workbenchId,source,
              history: await this.dependencies.store.history(conversationId,turnId) });
          controller.signal.throwIfAborted();
          segment = await this.dependencies.store.activateSegment(conversationId,turnId,{ segmentId: `execution:${turnId}`,partnerId: revision.partnerId,engine: revision.engine,capabilityKey,
            ...(previous === undefined ? {} : { predecessorId: previous.segmentId }),...(handoff === undefined ? {} : { state: { ...handoff,engine: revision.engine } }) },previous?.segmentId);
        }
      }
      let session = segment.state;
      const history = session === undefined ? await this.dependencies.store.history(conversationId,turnId) : undefined;
      const attachmentIds = [...record.turn.config.attachmentIds, ...(wb.profileAttachments ?? []).map(file => file.attachmentId)];
      const attachmentSection = await this.dependencies.attachments?.stage({ ids: attachmentIds, turnId }) ?? "";
      const priorStatus = record.conversation.turns.slice(0,record.conversation.turns.findIndex(turn => turn.turnId === turnId)).filter(turn => turn.steeringParentTurnId === undefined).at(-1)?.status;
      const requiredContext = ["Normal conversation: execute the current user's request using prior turns and workbench records as reference. Do not resume earlier tasks without the user's instruction. Runtime continuations and child results support this same request. Follow the partner's tool and safety policy.",
        `Workbench persona:\n${wb.profile.personaSummary}`,inherited.instructions,record.recoveryContext,
        "Retain prior execution facts, including stopped or failed turns. Unrecorded tool results have unknown side effects: inspect current state before retrying any such action.",
        ...(priorStatus === undefined ? [] : [`The preceding conversation turn ended with status ${priorStatus}. This status is an execution fact, not authorization to replay its tools.`]),
        attachmentSection].filter(Boolean).join("\n\n");
      const run = (phase: "READ_RUNNING" | "WRITE_RUNNING") => {
        return this.dependencies.instances.dispatch({
        signal: controller.signal,revision,
          ...(revision.engine !== "pi-core" ? {} : { steering: { connect: handler => {
            active.steering = handler;this.#requestSteering(conversationId);
            return async () => { active.steering = undefined;await active.steeringWork; };
          } } }),
        session: { ...(session === undefined ? {} : { state: session }),
        readHistory: async () => this.dependencies.handoffs.read({ conversationId,workbenchId: wb.workbenchId,segments: await this.dependencies.store.segments(conversationId) }),save: async state => {
          await this.dependencies.store.saveSession(record.conversation.conversationId,turnId,state,this.dependencies.clock.now().toISOString());
          session = state;
        } },
        onThinking: async thinking => { if (acceptingActivity) { activity.thinking({ ...thinking,phaseId: `${phase}:${thinking.phaseId}` });await flush(true); } },
        onContext: async context => {
          if (!acceptingActivity) return;
          currentContext = { ...context,...(record.conversation.context?.missingHistory === true || history !== undefined && history.length > 0 ? { missingHistory: true } : {}),activityAt: this.dependencies.clock.now().toISOString() };
          activity.context(currentContext);
          await flush(true);
        },
        ...(record.turn.config.sourceRevisionId === undefined || record.turn.config.modelRevisionId === undefined ? {} : {
          expectedSource: { sourceId: record.turn.config.networkId,sourceRevisionId: record.turn.config.sourceRevisionId,modelRevisionId: record.turn.config.modelRevisionId },
        }),
        request: { actionId: turnId,workbenchId: wb.workbenchId,workId: turnId,contextSnapshotId,taskProjection: record.text,requiredContext,
          conversationId: record.conversation.conversationId,conversationSegmentId: segment.segmentId,...(history === undefined ? {} : { conversationHistory: history }),
          conversationAttachmentContext: attachmentSection,
          subagentsEnabled: record.turn.config.subagentsEnabled ?? true,
          piExtensions: record.turn.config.piExtensions ?? [],
          workspaceExecution: { accessCeiling,generation: 1,phase } },
        onConversation: p => progress(p.conversation()),
      }); };
      const result = await run(accessCeiling === "WRITE" ? "WRITE_RUNNING" : "READ_RUNNING");
      if (result.status === "SUSPENDED") {
        suspendedInstanceId = result.instanceId;
        throw new DomainError(accessCeiling === "READ" ? "workspace_write_forbidden" : "workspace_write_protocol_invalid", "The conversation cannot change its initial access grant.");
      }
      if (controller.signal.aborted && result.conversation?.some(entry => entry.steeringTurnId !== undefined)) baseEntries = projectDrafts(conversationId,record.turn,result.conversation);
      controller.signal.throwIfAborted();
      if (result.conversation !== undefined) await progress(result.conversation);
      if (!entries.some(e => e.kind === "MARKDOWN" && e.role === "AGENT") && result.body !== "") {
        if (!baseEntries.some(entry => entry.steeringTurnId !== undefined)) await progress([{ kind: "MARKDOWN",role: "AGENT",text: result.body }]);
        else {
          const answer = projectDrafts(record.conversation.conversationId,record.turn,[{ kind: "MARKDOWN",role: "AGENT",text: result.body }]);
          baseEntries = [...baseEntries,...answer.map(entry => ({ ...entry,entryId: `answer:${entry.entryId}` }))];
          await flush(true);
        }
      }
      if (result.pendingQuestion !== undefined) {
        const questionEntries = projectDrafts(record.conversation.conversationId,record.turn,[{ kind: "MARKDOWN",role: "AGENT",text: result.pendingQuestion }]);
        baseEntries = [...baseEntries,...questionEntries.map(entry => ({ ...entry,entryId: `question:${entry.entryId}`,sequence: baseEntries.length + entry.sequence }))];
        await flush(true);
      }
      artifacts = projectArtifacts(result.artifacts);
      acceptingActivity = false;activity.interrupt();entries = activity.project(baseEntries);await writes.catch(() => undefined);
      await settle({ entries,artifacts,status: result.status === "COMPLETED" || result.status === "WAITING_INPUT" ? "COMPLETED" : "FAILED",
        ...(result.status === "COMPLETED" || result.status === "WAITING_INPUT" ? {} : { errorCode: "conversation_execution_failed" }) });
    } catch (error) {
      const partialConversation = partnerRunConversationFromError(error);
      if (partialConversation !== undefined) baseEntries = projectDrafts(conversationId,record.turn,partialConversation);
      acceptingActivity = false;activity.interrupt();entries = activity.project(baseEntries);await writes.catch(() => undefined);
      const failure = conversationFailure(error);
      const retainFailure = !controller.signal.aborted || failure.reasonCode === "conversation_cleanup_timed_out" || failure.reasonCode === "conversation_persistence_failed";
      const partial = projectArtifacts(partnerRunArtifactsFromError(error));
      artifacts = [...artifacts,...partial.filter(item => !artifacts.some(existing => existing.name === item.name))];
      await settle({ entries,artifacts,status: controller.signal.aborted ? "STOPPED" : "FAILED",
        errorCode: retainFailure ? failure.reasonCode : "conversation_stopped",...(retainFailure ? { failure } : {}) });
    } finally {
      if (pendingFlush !== undefined) clearTimeout(pendingFlush);
      try {
        if (suspendedInstanceId !== undefined) await this.dependencies.instances.abandonSuspended?.({ workbenchId: record.conversation.workbenchId,instanceId: suspendedInstanceId });
      } finally { this.#active.delete(record.conversation.conversationId);completion.resolve(undefined); }
    }
  }
}
