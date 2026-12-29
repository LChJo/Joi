import type { ChatCommand, ChatGroup, ChatManagement, ChatMessage, DesktopChatDto } from "../../../shared/desktop-chat.js";
import { groupRequest, localGroupMember } from "../../../shared/desktop-chat.js";
import { starterScenes } from "../../../shared/starter-scenes.js";
import { DomainError } from "../../domain/errors.js";
import { createWorkbench } from "../../domain/workbench/workbench.js";
import type { ChatDecision, ChatModel, DesktopChatStore, GroupDirectory, PendingTitle } from "../ports/desktop-chat.js";
import type { Clock, IdGenerator } from "../ports/runtime-store.js";
import type { PartnerRegistryService } from "../partners/partner-registry-service.js";
import type { JoiAttachmentPort } from "../ports/managed-file-ports.js";
import { buildJoiAttachmentContext, isProfileText } from "./joi-attachment-context.js";
import type { JoiInboxService } from "./joi-inbox-service.js";
import { maskSecretText, sanitizeAgentConversationText as safe } from "../partners/agent-conversation-presentation.js";

const staleQuestion = () => new DomainError("chat_question_stale", "This question is no longer current.");
function validName(text: string | undefined) {
  const title = text?.trim();
  return title && title.length <= 80 && !/[\r\n]/u.test(title) ? safe(title) : undefined;
}

/** Reject prose only as a label. The command and its full text remain valid. */
function labelFor(text: string | undefined) {
  const name = validName(text);
  if (!name || /[。！？!?]|[\\/](?:[^/\\]+[\\/])|:\/\//u.test(name)) return;
  const length = Array.from(name).reduce((width, char) => width + (/\p{Script=Han}/u.test(char) ? 2 : 1), 0);
  return length <= 32 ? name : undefined;
}
/** A label may be generated. Each independent request must be grounded in distinct user text. */
function splitRequests(text: string, parts: ChatMessage["deliverables"]) {
  if (!parts || parts.length < 2) return;
  const seen = new Set<string>();
  let cursor = 0;
  const requests = [];
  for (const item of parts) {
    const excerpt = item.excerpt.trim();
    const start = text.indexOf(excerpt, cursor);
    if (!excerpt || start < 0 || seen.has(excerpt)) return;
    seen.add(excerpt);
    cursor = start + excerpt.length;
    requests.push({ taskTitle: labelFor(item.taskTitle) ?? "", excerpt });
  }
  return requests;
}

export class DesktopChatService {
  readonly #directories = new Map<string, { owner: string; directory: GroupDirectory }>();
  readonly #naming = new Map<string, Promise<void>>();
  readonly #stopNaming = new AbortController();

  readonly #pending = new Map<string, { command: string; promise: Promise<ChatMessage> }>();

  constructor(
    private readonly deps: {
      clock: Clock;
      ids: IdGenerator;
      store: DesktopChatStore;
      inbox: Pick<JoiInboxService, "accept" | "unarchive">;
      partners: Pick<PartnerRegistryService, "list" | "inspect">;
      model: ChatModel;
      resolveDirectory?: (selected: string) => Promise<GroupDirectory>;
      attachments?: Pick<JoiAttachmentPort, "read">;
    },
  ) {}

  async chooseDirectory(owner: string, picker: () => Promise<string | null>, previous?: string, clear = false) {
    const release = () => {
      if (previous && this.#directories.get(previous)?.owner === owner) this.#directories.delete(previous);
    };
    if (clear) {
      release();
      return null;
    }
    if (!this.deps.resolveDirectory) throw this.#directoryError();
    const selected = await picker();
    if (selected === null) return null;
    const directory = await this.deps.resolveDirectory(selected);
    const selectionId = this.deps.ids.next("directory");
    release();
    this.#directories.set(selectionId, { owner, directory });
    return { selectionId, displayName: directory.displayName };
  }

  #directoryError() {
    return new DomainError("chat_directory_unavailable", "Choose the working folder again.");
  }

  read(view?: "groups"): DesktopChatDto {
    return this.deps.store.read(view);
  }
  conclusion(goalId: string, workResultId: string) {
    return this.deps.store.conclusion(goalId, workResultId);
  }
  task(goalId: string, cards?: number) {
    return this.deps.store.task(goalId, cards);
  }

  #name(source: PendingTitle): Promise<void> {
    const key = JSON.stringify([source.subject, source.id, source.requestId]);
    const prior = this.#naming.get(key);
    if (prior) return prior;
    const { signal } = this.#stopNaming;
    if (signal.aborted || !source.message) return Promise.resolve();
    const job = this.deps.model
      .decide(
        {
          message: safe(source.message),
          intent: source.subject === "task" ? "TITLE" : "GROUP_TITLE",
          groups: [],
          members: [],
          history: [],
        },
        signal,
      )
      .then((result) => {
        const title = result?.kind === "task" ? labelFor(result.taskTitle) : undefined;
        if (title && !signal.aborted) this.deps.store.title(source, title);
      })
      .catch(() => undefined)
      .finally(() => this.#naming.delete(key));
    this.#naming.set(key, job);
    return job;
  }

  /** Called on startup or a committed model recovery. A read never initiates a model call. */
  async completeTitles() {
    if (this.#stopNaming.signal.aborted) return;
    await Promise.all(this.deps.store.pendingTitles().map((item) => this.#name(item)));
  }
  stopNaming() {
    this.#stopNaming.abort();
  }

  async manage(change: ChatManagement) {
    if (change.action === "members" || change.action === "invite") await this.#checkMembers(change.partnerIds ?? []);
    if (change.action === "rename" && !validName(change.name))
      throw new DomainError("workbench_name_invalid", "The name is invalid.");
    if (change.scopeSummary !== undefined || change.profileAttachmentIds !== undefined) {
      if (change.action !== "rename" || change.goalId !== undefined)
        throw new DomainError("workbench_update_invalid", "Select a group to edit its profile.");
      if (change.scopeSummary !== undefined) {
        const scopeSummary = change.scopeSummary.trim() || (change.name?.trim() ?? "");
        if (scopeSummary.length > 1_000) throw new DomainError("workbench_scope_invalid", "The group description is too long.");
        change = { ...change, scopeSummary };
      }
      for (const id of change.profileAttachmentIds ?? []) {
        if (!this.deps.attachments || !isProfileText(await this.deps.attachments.read(id)))
          throw new DomainError("group_attachment_invalid", "Choose a UTF-8 text file.");
      }
    }
    if (change.action === "restore" && change.goalId !== undefined && this.deps.store.isHostArchived(change.workbenchId, change.goalId)) {
      await this.deps.inbox.unarchive({ inputId: change.goalId });
    }
    this.deps.store.manage(change, this.deps.clock.now().toISOString());
  }

  async #checkMembers(ids: string[]) {
    for (const id of ids) {
      const partner = await this.deps.partners.inspect(id);
      if (partner.status === "DELETED") throw new DomainError("partner_not_found", "Partner was not found.");
    }
  }

  async send(command: ChatCommand, owner?: string): Promise<ChatMessage> {
    if (!command.requestId.trim() || !command.text.trim()) throw new DomainError("joi_message_invalid", "Message is invalid.");
    const previous = this.deps.store.find(command);
    if (previous) return previous;
    if (command.directorySelectionId !== undefined && (
      command.intent !== "CREATE" || !owner || this.#directories.get(command.directorySelectionId)?.owner !== owner
    )) throw this.#directoryError();
    const pending = this.#pending.get(command.requestId);
    if (pending) {
      if (pending.command !== JSON.stringify(command)) throw new DomainError("chat_request_conflict", "The request has changed.");
      return pending.promise;
    }
    const promise = this.#send(command).finally(() => this.#pending.delete(command.requestId));
    this.#pending.set(command.requestId, { command: JSON.stringify(command), promise });
    return promise;
  }

  async #materials(command: ChatCommand) {
    if (!command.attachmentIds?.length) return {};
    const store = this.deps.attachments;
    if (!store) throw new DomainError("joi_attachment_not_found", "Attachments are unavailable.");
    const summaries = this.deps.store.draftFiles(command.attachmentIds);
    const { promptAddendum, images } = await buildJoiAttachmentContext({
      attachments: summaries,
      reader: (id) => store.read(id),
    });
    return { attachments: { promptAddendum, images } };
  }
  async #send(command: ChatCommand): Promise<ChatMessage> {
    const { store, model, clock, partners } = this.deps;
    const snapshot = this.deps.store.read("routing");
    const groups = snapshot.groups.filter((g) => !g.archived);
    const createdAt = clock.now().toISOString();
    const base = {
      requestId: command.requestId,
      createdAt,
      input: maskSecretText(command.text),
      ...(command.attachmentIds?.length
        ? { files: store.draftFiles(command.attachmentIds).map((item) => safe(item.filename)) }
        : {}),
      ...(command.fromGroup ? { fromGroup: command.fromGroup } : {}),
      ...(command.fromGoal ? { fromGoal: command.fromGoal } : {}),
    };
    if (command.fromGroup && !groups.some((g) => g.workbenchId === command.fromGroup))
      throw new DomainError("workbench_not_found", "Group not found.");
    if (command.fromGoal && !snapshot.goals.some((g) => g.goalId === command.fromGoal && g.workbenchId === command.fromGroup))
      throw new DomainError("goal_not_found", "Task not found.");
    if (command.partnerIds) await this.#checkMembers(command.partnerIds);
    if (command.intent === "ANSWER") {
      const pending = command.questionId ? store.question(command.questionId) : undefined;
      if (
        !pending ||
        command.fromGroup !== pending.message.fromGroup ||
        command.fromGoal !== pending.message.fromGoal ||
        command.version !== pending.message.version ||
        pending.message.answered
      )
        throw staleQuestion();
      const workbenchId = command.workbenchId ?? pending.message.workbenchId;
      const response = { ...base, questionId: pending.message.requestId };
      const clarified =
        pending.message.kind === "ask"
          ? `${pending.command.text}\n${pending.message.reply ?? ""}\n${command.text}`
          : pending.command.text;
      if (command.onlyChat) {
        const decision = await model.decide({
          intent: "CHAT",
          message: clarified,
          ...(await this.#materials(pending.command)),
          groups: [],
          members: [],
          history: [],
        });
        if (decision?.kind !== "reply") throw new DomainError("model_source_not_ready", "No reply available.");
        return store.save({ command, message: { ...response, kind: "reply", reply: maskSecretText(decision.text) } });
      }
      const target = this.#target(groups, workbenchId);
      return this.#dispatch(
        command,
        response,
        target,
        pending.message.title,
        clarified,
        pending.command.attachmentIds,
        pending.message.deliverables,
      );
    }

    if (command.intent === "TASK" && command.workbenchId) {
      const group = this.#target(groups, command.workbenchId);
      return this.#dispatch(command, base, group, undefined, command.text, command.attachmentIds);
    }

    const members = (await partners.list())
      .filter((p) => p.status === "ACTIVE")
      .map((p) => ({
        partnerId: p.partnerId,
        displayName: p.displayName,
        role: p.description ?? "",
      }));
    const scene = command.intent === "AUTO" ? starterScenes.find((s) => s.id === command.scene) : undefined;
    const needed = scene?.roles
      .map(
        (key) =>
          members.find(
            (m) => m.partnerId === `scenario_starter_${key}` || m.partnerId.startsWith(`scenario_starter_${key}_replacement`),
          )?.partnerId,
      )
      .filter((id): id is string => !!id);
    const history = snapshot.messages
      .filter(
        (message) =>
          message.fromGroup === command.fromGroup &&
          message.fromGoal === command.fromGoal &&
          message.kind === "reply" &&
          message.reply,
      )
      .map((message) => ({ input: message.input, reply: message.reply ?? "" }));
    const reports =
      command.intent === "CREATE"
        ? []
        : snapshot.reports.flatMap((report) => {
            const goal = snapshot.goals.find((g) => g.goalId === report.goalId);
            const group = groups.find((g) => g.workbenchId === goal?.workbenchId);
            if (
              !goal ||
              goal.archived ||
              !group ||
              (command.fromGroup && (command.fromGroup !== group.workbenchId || command.fromGoal !== goal.goalId))
            )
              return [];
            return [
              {
                group: group.name,
                ...(goal.title ? { title: goal.title } : {}),
                summary: report.summary,
                completedAt: report.completedAt,
              },
            ];
          });
    const decision = await model.decide({
      intent: command.intent,
      message: command.text,
      ...(command.intent === "CREATE" ? {} : await this.#materials(command)),
      ...(scene && needed ? { scene: { id: scene.id, title: scene.title, partnerIds: needed } } : {}),
      ...(reports.length ? { reports } : {}),
      groups:
        command.intent !== "AUTO"
          ? []
          : groups.map(({ name, scopeSummary, workbenchId }) => ({ name, scopeSummary, workbenchId })),
      members: command.intent === "CHAT" ? [] : members,
      history: command.intent === "CREATE" ? [] : history,
    });
    if (command.intent === "CREATE" || (command.intent === "AUTO" && decision?.kind === "createGroup")) {
      if (decision && decision.kind !== "createGroup")
        throw new DomainError("chat_invalid_proposal", "Check the group description and try again.");
      return this.#create(
        command,
        base,
        decision,
        members.map((member) => member.partnerId),
      );
    }
    if (!decision && command.intent === "AUTO" && groupRequest(command.text)?.name) {
      return this.#create(
        command,
        base,
        null,
        members.map((p) => p.partnerId),
      );
    }
    if (!decision) throw new DomainError("model_source_not_ready", "No model source is ready.");
    if (decision.kind === "reply")
      return store.save({ command, message: { ...base, kind: "reply", reply: maskSecretText(decision.text) } });
    if (command.intent === "CHAT") throw new DomainError("chat_invalid_proposal", "No reply was received.");
    if (decision.kind === "ask" || decision.kind === "choose") {
      const question: ChatMessage = { ...base, kind: decision.kind, version: 1, reply: maskSecretText(decision.text) };
      if (decision.kind === "ask") {
        question.options = decision.options.map(safe);
        if (decision.workbenchId && groups.some((g) => g.workbenchId === decision.workbenchId))
          question.workbenchId = decision.workbenchId;
        if (decision.taskTitle) question.title = safe(decision.taskTitle);
      }
      return store.save({ command, message: question });
    }
    if (decision.kind !== "task") throw new DomainError("chat_invalid_proposal", "No task was selected.");
    const match = needed?.length ? groups.find((g) => needed.every((id) => g.partnerIds.includes(id))) : undefined;
    let group = scene ? match : groups.find((g) => g.workbenchId === decision.workbenchId);
    if (!group && scene && needed?.length) {
      const sceneCommand: ChatCommand = {
        intent: "CREATE",
        text: scene.title,
        requestId: `scene:${command.requestId}`,
        partnerIds: needed,
      };
      const created =
        store.find(sceneCommand) ??
        (await this.#create(
          sceneCommand,
          { requestId: sceneCommand.requestId, input: scene.title, createdAt },
          { kind: "createGroup", groupTitle: scene.title, scope: scene.hint, partnerIds: needed },
          needed,
        ));
      group = this.#target(this.read("groups").groups, created.workbenchId);
    }
    const deliverables = splitRequests(command.text, decision.deliverables);
    if (!group)
      return store.save({
        command,
        message: {
          ...base,
          kind: "choose",
          version: 1,
          title: safe(decision.taskTitle),
          ...(deliverables ? { deliverables: deliverables.map((part) => ({ ...part, excerpt: safe(part.excerpt) })) } : {}),
        },
      });
    return this.#dispatch(command, base, group, decision.taskTitle, command.text, command.attachmentIds, deliverables);
  }

  #target(groups: ChatGroup[], id?: string) {
    const group = groups.find((g) => g.workbenchId === id && !g.archived);
    if (!group) throw new DomainError("workbench_not_found", "Choose an available group.");
    return group;
  }

  async #create(
    command: ChatCommand,
    base: Omit<ChatMessage, "kind">,
    proposal: Extract<ChatDecision, { kind: "createGroup" }> | null,
    available: string[],
  ) {
    const { ids, store } = this.deps;
    const provided = groupRequest(command.text)?.name ?? (!proposal ? command.text : undefined);
    const userName = validName(provided);
    const generated = labelFor(proposal?.groupTitle);
    const preferred = labelFor(userName);
    const label = preferred ?? generated;
    const fallback = /\p{Script=Han}/u.test(command.text) ? "协作小组" : "New group";
    const display = label ?? fallback;
    const name = userName ?? display;
    const alias = !label || name !== label ? { alias: label ? { display: label } : {} } : {};
    const member = localGroupMember(available);
    const partnerIds = [...new Set(command.partnerIds ?? proposal?.partnerIds ?? (member ? [member] : []))];
    await this.#checkMembers(partnerIds);
    const scope = safe(proposal?.scope.trim() ?? name);
    const workbench = createWorkbench({
      name,
      createdAt: base.createdAt,
      workbenchId: ids.next("workbench"),
      memoryNamespaceId: ids.next("memory"),
      personaRevisionId: ids.next("persona_revision"),
      personaSummary: scope,
      project: { label: name },
      scopeSummary: scope,
      taskContext: { activeWorkIds: [], summary: "" },
    });
    const selectionId = command.directorySelectionId;
    const directory = selectionId ? this.#directories.get(selectionId)?.directory : undefined;
    if (selectionId) {
      if (!directory || !this.deps.resolveDirectory) throw this.#directoryError();
      const current = await this.deps.resolveDirectory(directory.rootPath);
      // The selection may be replaced or consumed while the folder is being validated.
      if (current.rootPath !== directory.rootPath || this.#directories.get(selectionId)?.directory !== directory)
        throw this.#directoryError();
    }
    const hint = command.directory?.trim() ?? proposal?.directory;
    const result = store.save({
      command,
      message: { ...base, kind: "created", workbenchId: workbench.workbenchId, title: display, local: proposal === null },
      group: { workbench, partnerIds, ...alias, ...(directory ? { directory } : hint ? { directoryHint: safe(hint) } : {}) },
    });
    if (selectionId) this.#directories.delete(selectionId);
    return result;
  }

  async #dispatch(
    command: ChatCommand,
    base: Omit<ChatMessage, "kind">,
    target: ChatGroup,
    suggestion: string | undefined,
    text: string,
    attachmentIds?: string[],
    parts?: ChatMessage["deliverables"],
  ) {
    const { inbox, store } = this.deps;
    const member = command.partnerIds?.[0];
    if (member && !target.partnerIds.includes(member))
      throw new DomainError("chat_target_changed", "The member is no longer in this group.");
    const selected = member ? await this.deps.partners.inspect(member) : undefined;
    const deliverables = splitRequests(text, parts);
    const first = deliverables?.[0];
    const body = first?.excerpt ?? text;
    const title = labelFor(first?.taskTitle ?? suggestion);
    const siblings = deliverables?.slice(1).map((part) => ({
      goalId: this.deps.ids.next("input"),
      body: part.excerpt,
      ...(part.taskTitle ? { title: part.taskTitle } : {}),
    }));
    const task = await inbox.accept({
      workbenchId: target.workbenchId,
      idempotencyKey: `desktop:${command.requestId}`,
      text: selected ? `@${selected.displayName} ${body}` : body,
      ...(attachmentIds ? { attachmentIds } : {}),
      dispatch: {
        command,
        ...(siblings ? { siblings } : {}),
        message: { ...base, workbenchId: target.workbenchId, ...(title ? { title } : {}) },
      },
    });
    const saved = store.find(command);
    if (!saved) throw new DomainError("chat_receipt_missing", "Could not confirm the task receipt.");
    if (!title) void this.#name({ subject: "task", id: task.inputId, requestId: command.requestId, message: body });
    for (const sibling of siblings ?? [])
      if (!sibling.title) {
        void this.#name({ subject: "task", id: sibling.goalId, requestId: command.requestId, message: sibling.body });
      }
    return saved;
  }
}
