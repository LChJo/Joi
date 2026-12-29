import { afterDeletion, retainIfEqual } from "./desktop-cache";
import { useJoiProgress } from "./useJoiProgress";
import { createReportFileCache } from "./report-file-cache";
import { CHAT_CARD_PAGE } from "../shared/desktop-chat";
import { createContext, useSyncExternalStore, useCallback, useContext, useEffect, useMemo, useRef, useLayoutEffect, useState } from "react";
import type { StarterScene } from "../shared/starter-scenes";
import type { ConversationDto } from "../shared/conversations";
import type { ChatCommand, ChatGroup, ChatManagement, ChatMessage, ChatTaskDetail, DesktopChatDto, GroupDirectoryChoice, GroupProfileChange } from "../shared/desktop-chat";
import type { GoalReplyHistoryEntry, JoiAcceptedMessageDto, JoiGoalDetailDto, GoalInterjectionsPageDto, JoiRuntimeDto } from "../shared/joi";
import { ApiError, type DigitalLifeApi } from "./api";
import {
  activeTask,
  emptyDraft,
  taskList,
  taskOrderKey,
  type DeskData,
  type DeskPage,
  type DeskTask,
  type Draft,
  type Drawer,
} from "./desktop-tasks";
import { randomUuid } from "./random-uuid";
import { t, useI18n } from "./i18n";
import { useWidth } from "./usePanelSizes";
import { applyHistoryOrder, useConversationHistoryOrder } from "./useConversationHistoryOrder";

export type PendingChoice =
  | ChatMessage
  | Pick<
      JoiAcceptedMessageDto,
      "inputId" | "questionId" | "questionVersion" | "workbenchId" | "workbenchProposal" | "clarificationPrompt"
    >;
export type Modal =
  | { kind: "features" | "scenes" | "route" | "members" | "options" | "choose" | "direct"; question?: PendingChoice }
  | { kind: "preview"; task: DeskTask }
  | { kind: "join"; partnerIds: string[]; title: string; example?: string }
  | { kind: "rename" | "delete"; group: ChatGroup; task?: DeskTask; onDeleted?: () => void };
export interface CreateDraft {
  text: string;
  partnerIds: string[];
  directory?: GroupDirectoryChoice | undefined;
  question?: PendingChoice;
  route?: boolean;
}
export type Supplement = GoalInterjectionsPageDto["items"][number] & {
  question?: { prompt: string; name: string; delivered: boolean };
};
interface SelectedWork {
  cards?: number;
  task: ChatTaskDetail;
  history: JoiGoalDetailDto | null;
  supplements: Supplement[];
  incomplete: boolean;
}
export interface ResponseDraft {
  text: string;
  options?: string[];
}
export interface MailTarget { owner: string; id?: string; previewOnly?: boolean }
export interface PendingTarget {
  group: ChatGroup;
  task?: DeskTask;
  trigger: HTMLElement;
}
const emptyData: DesktopChatDto = { messages: [], groups: [], goals: [], reports: [] };

export function chatFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "mail_recipient_unavailable") return t("mail.invalidRecipient");
    if (error.code === "chat_directory_unavailable") return t("desk.chooseDirectoryAgain");
    if (error.code === "workbench_busy" || error.code === "joi_dismiss_unavailable") return t("desk.deleteBusy");
    if (error.code === "chat_question_stale" || error.code.includes("stale")) return t("desk.stale");
    if (error.code === "model_source_not_ready") return t("desk.noSource");
    if (error.status === 404 && error.code === "route_not_found") return t("desk.oldHost");
    return error.displayMessage;
  }
  return t("desk.failedSend");
}

async function fetchDesktop(api: DigitalLifeApi, previous: DeskData | null, showGroups: (groups: ChatGroup[]) => void) {
  // An upgraded workbench list can render independently of activity and result history.
  const navigation = previous ? undefined : api.desktopChat("groups").then(({ groups }) => {
    showGroups(groups);
    return groups;
  }).catch(() => undefined);
  const [chat, snapshot, feed, conversations] = await Promise.allSettled([
    api.desktopChat(),
    api.joiSnapshot(),
    api.joiHomeFeed(),
    api.listConversations(),
  ]);
  const legacy = chat.status === "rejected" && chat.reason instanceof ApiError &&
    (chat.reason.status === 404 || chat.reason.code === "chat_unavailable");
  const profile = snapshot.status === "fulfilled" ? snapshot.value : previous?.snapshot;
  const groups = chat.status === "fulfilled" ? chat.value.groups : previous?.chat.groups ?? await navigation;
  if (!groups && !(legacy && profile)) return null;
  const data: DeskData = {
    snapshot: profile ?? {
      partners: [], workbenches: groups ?? [], modelSources: [], work: [], workbenchChanges: [],
      runtime: { configured: false, status: "NOT_CONFIGURED" },
    },
    feed: feed.status === "fulfilled" ? feed.value : previous?.feed ?? { goals: [], thinking: [], unassignedActions: [] },
    conversations: conversations.status === "fulfilled" ? conversations.value.items : previous?.conversations ?? [],
    legacy: legacy || (chat.status === "rejected" && previous?.legacy === true),
    chat: chat.status === "fulfilled" ? chat.value : previous?.chat ?? {
      ...emptyData,
      groups: groups ?? profile?.workbenches.map((room) => ({ ...room, archived: false, partnerIds: [] })) ?? [],
    },
  };
  const offline = !profile || snapshot.status === "rejected" || feed.status === "rejected" ||
    conversations.status === "rejected" || (chat.status === "rejected" && !legacy);
  return { data, offline };
}

async function readWork(api: DigitalLifeApi, goalId: string, cards: number, workspaceWait: boolean): Promise<SelectedWork> {
  const [task, detail, supplements] = await Promise.all([
    api.chatTask(goalId, cards),
    workspaceWait ? api.joiGoalDetail(goalId, { view: "summary" }).catch(() => null) : null,
    (async () => {
      const items: GoalInterjectionsPageDto["items"] = [];
      let cursor: string | undefined;
      do {
        const page = await api.listGoalInterjections(goalId, cursor, Math.min(100, cards - items.length));
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor && items.length < cards);
      return { items: items.reverse(), more: !!cursor };
    })().catch(() => null),
  ]);
  const history = detail?.goalId === goalId ? detail : null;
  const visible: Supplement[] = (supplements?.items ?? []).filter((item) => item.goalId === goalId);
  const answers = task.answers.filter((answer) => {
    if (!answer.prompt || !answer.workId || answer.automatic) return true;
    const owner = task.assignments.find(
      (work) => work.workId === answer.workId && (!answer.runId || work.runId === answer.runId),
    );
    if (!owner?.partnerId || owner.status === "PLANNED" || owner.status === "READY") return true;
    visible.push({
      interjectionId: "answer:" + answer.id,
      goalId,
      sourceRevision: 0,
      text: answer.text,
      acceptedAt: answer.at,
      status: "PENDING",
      ...(answer.requirements ? { requirements: answer.requirements } : {}),
      target: { partnerId: owner.partnerId, workId: owner.workId },
      question: { prompt: answer.prompt, name: owner.name ?? t("desk.agent"), delivered: answer.delivered === true },
    });
    return false;
  });
  visible.sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt));
  return { cards, task: { ...task, answers, ...(supplements?.more ? { hasEarlier: true } : {}) },
    history, supplements: visible, incomplete: (workspaceWait && !history) || !supplements };
}

function createInputStore<T extends string | Record<string, Draft>>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    write: (change: React.SetStateAction<T>) => {
      const next = typeof change === "function" ? change(value) : change;
      if (next === value) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

// Only editors subscribe to keystrokes. A draft belongs to its conversation even when the editor unmounts.
export function useEditorDraft(desk: Desk, key = desk.scope) {
  return useSyncExternalStore(desk.subscribeDraft, () => key === desk.scope ? desk.draft : desk.drafts[key] ?? emptyDraft);
}

export function useDesktopController(api: DigitalLifeApi, runtime?: JoiRuntimeDto, example?: StarterScene) {
  const { locale } = useI18n();
  const width = useWidth();
  const [data, setData] = useState<DeskData | null>(null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const [turnErrors, setTurnErrors] = useState(() => new Map<string, { message: string; draft?: string }>());
  const [page, setPage] = useState<DeskPage>("chat");
  const [mailTarget, setMailTarget] = useState<MailTarget | null>(null);
  const [mailSources, setMailSources] = useState<Record<string,string>>({});
  const [modal, setModal] = useState<Modal | null>(null);
  const [menu, setMenu] = useState<PendingTarget | null>(null);
  const [snapshot, setSnapshot] = useState<ConversationDto | null>(null);
  const [directGroup, setDirectGroup] = useState("");
  const [railOpen, showRail] = useState(false);
  const [railSearch] = useState(() => createInputStore<string>(""));
  const [groupId, setGroup] = useState("");
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [drawer, setDrawer] = useState<Drawer>({ type: "default" });
  const [homeCollapsed, collapse] = useState(false);
  const [draftStore] = useState(() => createInputStore<Record<string, Draft>>({
    home: { text: example ? t(`starters.${example.id}.example`) : "", ...(example ? { scene: example.id } : {}), files: [] },
  }));
  const setDrafts = draftStore.write;
  const [responses, setResponses] = useState<Record<string, ResponseDraft>>({});
  const [proposedRooms, suggestRoom] = useState<Record<string, string>>({});
  const [creation, setCreation] = useState<CreateDraft>({ text: "", partnerIds: [] });
  const [visited, setVisited] = useState(() => new Map<string, SelectedWork>());
  const [offlineTask, setOfflineTask] = useState("");
  const [tasksArchived, setTasksArchived] = useState(false);
  const [scheduleTarget, setScheduleTarget] = useState<{ initialGroupId: string; initialGoalId: string }>();
  const [locate, setLocate] = useState<{ id: string }>();
  const [refreshId, refreshWork] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const stream = useRef<HTMLElement>(null);
  const foldTimes = useRef(new Map<string, { remaining: number; revision: string }>());
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const offsets = useRef(new Map<string, number>());
  const requestIds = useRef(new Map<string, { data: string; key: string }>());
  const activeScope = useRef({ page, scope: "home" });
  const fetchId = useRef(0);
  const lastRead = useRef<DeskData | null>(null);
  const [initialGroups, setInitialGroups] = useState<ChatGroup[]>([]);
  const { order, sortable } = useConversationHistoryOrder();
  const reload = useCallback(async () => {
    const version = ++fetchId.current;
    const next = await fetchDesktop(api, lastRead.current, (rooms) => {
      if (fetchId.current === version && !lastRead.current) setInitialGroups(rooms);
    });
    if (fetchId.current === version) {
      setOffline(next?.offline ?? true);
      if (next) {
        const stable = retainIfEqual(lastRead.current, next.data);
        if (stable === lastRead.current) return stable;
        if (!next.offline) {
          const visible = new Set(next.data.chat.goals.filter(goal => !goal.archived).map(goal => goal.goalId));
          const expired = lastRead.current?.chat.goals.filter(goal => goal.mail && !visible.has(goal.goalId));
          if (expired?.length) {
            setDrawer(previous => {
              if (previous.type === "report" && expired.some(goal => goal.goalId === previous.report.goalId))
                return { type: "default" };
              if ((previous.type === "member" || previous.type === "conclusion") &&
                expired.some(goal => "goal:" + goal.goalId === activeScope.current.scope))
                return { type: "default" };
              return previous;
            });
          }
          setVisited(previous => {
            if (previous.size === 0 || [...previous.keys()].every(id => visible.has(id))) return previous;
            return new Map([...previous].filter(([id]) => visible.has(id)));
          });
        }
        lastRead.current = stable;
        setData(stable);
      }
    }
    return next?.data ?? null;
  }, [api]);

  const { progress, liveGoals } = useJoiProgress(api, reload);
  const groups = data?.chat.groups ?? initialGroups;
  const group = groups.find((g) => !g.archived && g.workbenchId === groupId);
  const all = useMemo(() => (data ? taskList(data, locale, liveGoals) : []), [data, locale, liveGoals]);
  const reportFiles = useMemo(() => createReportFileCache(api), [api]);
  useEffect(() => reportFiles.retain(all), [all, reportFiles]);
  const active = useMemo(() => all.filter((item) => !item.group.archived && !item.archived), [all]);
  // taskList numbers duplicate titles oldest first. Only the tab strip and its picker run newest first.
  const available = applyHistoryOrder(
    active.filter((item) => item.group === group).reverse(),
    order[groupId],
    taskOrderKey,
    "first",
  );
  const direct = !!group && directGroup === group.workbenchId;
  const recent = [...available].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  // An asynchronous mail dispatch must not redirect a draft in the group's empty conversation.
  const composingFirstTask = selected[groupId] === "initial:" + groupId && available.every(item => item.mail);
  const current = direct || composingFirstTask
    ? undefined
    : (available.find((item) => item.key === selected[groupId]) ?? recent.find(activeTask) ?? recent[0]);
  const scope = direct ? "direct:" + groupId : (current?.key ?? (group ? "initial:" + group.workbenchId : "home"));
  const [windows, setWindows] = useState(() => new Map<string, number>());
  const cards = windows.get(scope) ?? CHAT_CARD_PAGE;
  useLayoutEffect(() => {
    activeScope.current = { page, scope };
  }, [page, scope]);
  const stillHere = () => activeScope.current.page === page && activeScope.current.scope === scope;
  const [sending, setSending] = useState<Set<string>>(new Set());
  const [pendingHome, setPendingHome] = useState<Pick<ChatMessage, "requestId" | "createdAt" | "input" | "files">>();
  const busy = (key: string, pending: boolean) =>
    setSending((previous) => {
      const next = new Set(previous);
      if (pending) next.add(key);
      else next.delete(key);
      return next;
    });
  const taskId = current?.goal?.goalId;
  const scoped = taskId ? visited.get(taskId) ?? null : null;
  // A confirmed move applies to both the message and drawer, even if an older snapshot arrives.
  type ReplyMove = "saving" | "moved" | "failed";
  const [replyMoves, setReplyMoves] = useState(() => new Map<string, ReplyMove>());
  const moveKey = (sequence: number) => JSON.stringify([taskId, sequence]);
  const replyState = (entry: GoalReplyHistoryEntry) =>
    entry.placement === "EXECUTION" ? "moved" : replyMoves.get(moveKey(entry.sequence));
  const makeTemporary = async (sequence: number) => {
    if (!taskId) return;
    const key = moveKey(sequence);
    const mark = (state: ReplyMove) => setReplyMoves(previous => new Map(previous).set(key, state));
    mark("saving");
    try {
      await api.moveReplyToExecution(taskId, sequence);
      mark("moved");
      void reload();
    } catch {
      mark("failed");
    }
  };
  const needsPolling = active.some(activeTask) || !!data?.feed.thinking.length || !data || offline;
  const status = runtime ?? data?.snapshot.runtime;
  const configured = status?.configured === true;
  const readyForCreation = configured && status.modelHealth?.ready !== 0;

  useEffect(() => {
    let dead = false;
    let timer: ReturnType<typeof setTimeout>;
    const delay = needsPolling ? 1800 : 7500;
    const poll = async () => {
      await reload();
      if (!dead) timer = setTimeout(() => void poll(), delay);
    };
    // An activity transition changes the next poll interval. A write already requested a fresh snapshot.
    timer = setTimeout(() => void poll(), lastRead.current ? delay : 0);
    const wake = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      dead = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [reload, needsPolling]);
  const workRunning = current && activeTask(current);
  const workspaceWait = !!current?.goal?.work.waitingReasons?.some(reason => reason === "WORKSPACE_READ" || reason === "WORKSPACE_WRITE");
  const taskCards = taskId ? cards : CHAT_CARD_PAGE;
  useEffect(() => {
    if (!taskId || page !== "chat" || data?.legacy) return;
    let dead = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await readWork(api, taskId, taskCards, workspaceWait);
        if (!dead && next.task.goalId === taskId) {
          // Show the last complete conversation immediately while its new snapshot is in flight.
          setVisited(previous => {
            const prior = previous.get(taskId);
            const value = next.incomplete && prior
              ? {
                  ...next,
                  history: workspaceWait ? next.history ?? prior.history : null,
                  supplements: next.supplements.length ? next.supplements : prior.supplements,
                }
              : next;
            return retainIfEqual(prior, value) === prior ? previous : new Map(previous).set(taskId, value);
          });
          setOfflineTask(next.incomplete ? taskId : "");
        }
      } catch {
        if (!dead) setOfflineTask(taskId);
      }
      if (!dead) timer = setTimeout(() => void poll(), workRunning ? 1450 : 7500);
    };
    void poll();
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [api, taskId, taskCards, workspaceWait, workRunning, page, refreshId, data?.legacy]);

  const wide = width > 1170;
  const panel: Drawer =
    drawer.type !== "default"
      ? drawer
      : group
        ? { type: wide && current ? "goal" : "closed" }
        : { type: wide && !homeCollapsed ? "activity" : "closed" };
  const panelOpen = panel.type !== "closed" && page === "chat";
  const focusInput = () => requestAnimationFrame(() => input.current?.focus());
  const go = (next: DeskPage) => {
    setMailTarget(null);
    setModal(null);
    setMenu(null);
    showRail(false);
    setError("");
    setPage(next);
  };
  const home = () => {
    go("chat");
    setDirectGroup("");
    setGroup("");
    setDrawer({ type: "default" });
    if (!group && page === "chat") input.current?.focus();
    else focusInput();
  };
  const open = (room: Pick<ChatGroup, "archived" | "workbenchId">, item?: DeskTask | string) => {
    if (room.archived || (typeof item === "object" && item.archived)) {
      setTasksArchived(room.archived);
      go("archive");
      return;
    }
    go("chat");
    setDirectGroup("");
    setGroup(room.workbenchId);
    if (panel.type !== "requirements" || group?.workbenchId !== room.workbenchId || !item) {
      setDrawer({ type: "default" });
    }
    const inRoom = active
      .filter((entry) => entry.group.workbenchId === room.workbenchId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const key =
      typeof item === "string"
        ? item
        : (item?.key ??
          inRoom.find((entry) => entry.key === selected[room.workbenchId])?.key ??
          inRoom.find(activeTask)?.key ??
          inRoom[0]?.key);
    setSelected((prior) => ({ ...prior, [room.workbenchId]: key ?? "initial:" + room.workbenchId }));
  };
  const closePanel = () => {
    if (!group && (panel.type === "report" || panel.type === "reply")) setDrawer({ type: "default" });
    else {
      if (!group) collapse(true);
      setDrawer({ type: "closed" });
    }
  };
  const expandActivity = () => {
    collapse(false);
    setDrawer({ type: "activity" });
  };
  const back = () => {
    if (panel.type === "context" || panel.type === "invite" || panel.type === "evolution")
      setDrawer({ type: "info" });
    else if (panel.type === "report" && !group) setDrawer({ type: "default" });
    else if (["report", "member", "conclusion"].includes(panel.type)) setDrawer({ type: "goal" });
    else closePanel();
  };
  const beginCreate = (seed?: CreateDraft) => {
    if (seed) {
      if (creation.directory) void api.chooseGroupDirectory(creation.directory.selectionId, true).catch(() => undefined);
      setCreation(seed);
    }
    go("create");
  };
  const update = (patch: Partial<Draft>, key = scope) =>
    setDrafts((prior) => ({ ...prior, [key]: { ...(prior[key] ?? emptyDraft), ...patch } }));
  const nextRequest = (key: string, payload: unknown) => {
    const fingerprint = JSON.stringify(payload);
    const prior = requestIds.current.get(key);
    if (prior?.data === fingerprint) return prior.key;
    const id = randomUuid();
    requestIds.current.set(key, { data: fingerprint, key: id });
    return id;
  };
  const clearRequest = (key: string) => requestIds.current.delete(key);
  const refresh = async () => {
    refreshWork((id) => id + 1);
    return reload();
  };
  const deleted = (room: ChatGroup, task?: DeskTask) => {
    // Only project a committed write. The next read supersedes every pre-delete request.
    const currentData = lastRead.current;
    if (currentData) {
      const { next, scopes, goals } = afterDeletion(currentData, room, task);
      lastRead.current = next;
      setData(next);
      setVisited(previous => new Map([...previous].filter(([id]) => !goals.has(id))));
      setWindows(previous => new Map([...previous].filter(([key]) => !scopes.has(key))));
      setTurnErrors(previous => new Map([...previous].filter(([key]) => !scopes.has(key))));
      setSelected(previous => {
        const id = room.workbenchId;
        if (task && previous[id] !== task.key) return previous;
        return Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id));
      });
      for (const key of scopes) {
        offsets.current.delete(key);
        requestIds.current.delete(key);
      }
      setDrafts(previous => {
        const updated = Object.fromEntries(Object.entries(previous).filter(([key]) => !scopes.has(key)));
        if (!task && updated.home?.to === room.workbenchId) {
          updated.home = { ...updated.home };
          delete updated.home.to;
        }
        return updated;
      });
      setDrawer(previous => previous.type === "report" && scopes.has(previous.task.key) ? { type: "default" } : previous);
    } else {
      setInitialGroups(previous => previous.filter(item => item.workbenchId !== room.workbenchId || !!task));
    }
    void reload();
  };
  const submit = async (key: string, body: Omit<ChatCommand, "requestId">) => {
    const requestId = nextRequest(key, body);
    if (key === "home") {
      const files = draftStore.read().home?.files.flatMap(file => "attachmentId" in file ? [file.filename] : []) ?? [];
      setPendingHome({ requestId, createdAt: new Date().toISOString(), input: body.text, files });
    }
    try {
      const result = await api.sendChat({ ...body, requestId });
      clearRequest(key);
      await refresh();
      return result;
    } finally {
      if (key === "home") setPendingHome(undefined);
    }
  };
  const onError = (reason: unknown) => {
    setError(chatFailure(reason));
    if (reason instanceof ApiError && (reason.code.includes("stale") || reason.code === "workbench_not_found")) void refresh();
  };
  const openTask = (task: DeskTask) => open(task.group, task);
  const waitHome =
    data?.chat.messages.filter((message) => {
      if ((message.kind !== "ask" && message.kind !== "choose") || message.answered) return false;
      if (!message.fromGroup) return true;
      if (!groups.some((room) => room.workbenchId === message.fromGroup && !room.archived)) return false;
      return (
        !message.fromGoal ||
        active.some((item) => item.goal?.goalId === message.fromGoal && item.group.workbenchId === message.fromGroup)
      );
    }) ?? [];
  const unassigned = data?.feed.unassignedActions ?? [];
  const waitTasks = active.filter((task) => task.state === "wait");
  const pendingCount = waitTasks.length + waitHome.length + unassigned.length + (data?.feed.workbenchChanges?.length ?? 0);
  const jump = (id: string, owner?: DeskTask) => {
    const source = waitHome.find((message) => message.requestId === id);
    if (owner) openTask(owner);
    else if (source?.fromGroup)
      open({ workbenchId: source.fromGroup, archived: false }, source.fromGoal ? "goal:" + source.fromGoal : undefined);
    else home();
    setLocate({ id });
  };
  const members = data?.snapshot.partners ?? [];
  return {
    api,
    progress,
    reportFiles,
    data,
    busy,
    sending,
    pendingHome: scope === "home" ? pendingHome : undefined,
    stillHere,
    offline,
    error,
    setError,
    onError,
    turnError: turnErrors.get(scope),
    clearTurnError: () => setTurnErrors(previous => {
      if (!previous.has(scope)) return previous;
      const next = new Map(previous);
      next.delete(scope);
      return next;
    }),
    onTurnError: (reason: unknown, submitted: Draft) => {
      const restored = draftStore.read()[scope] === submitted;
      const failure = { message: chatFailure(reason), ...(!restored ? { draft: submitted.text } : {}) };
      setTurnErrors(previous => new Map(previous).set(scope, failure));
      if (reason instanceof ApiError && (reason.code.includes("stale") || reason.code === "workbench_not_found")) void refresh();
    },
    refresh,
    reload,
    replyState,
    makeTemporary,
    deleted,
    configured,
    readyForCreation,
    locale,
    page,
    go,
    home,
    open,
    openTask,
    groups,
    group,
    current,
    active,
    available,
    all,
    waitHome,
    waitTasks,
    unassigned,
    pendingCount,
    jump,
    locate,
    setLocate,
    members,
    get draft() { return draftStore.read()[scope] ?? emptyDraft; },
    get drafts() { return draftStore.read(); },
    subscribeDraft: draftStore.subscribe,
    cardLimit: scoped?.cards ?? cards,
    loadingEarlier: !!scoped?.cards && scoped.cards < cards && taskId !== offlineTask,
    loadEarlier: () => {
      if (taskId && taskId === offlineTask && (scoped?.cards ?? cards) < cards) refreshWork(id => id + 1);
      else setWindows(previous => new Map(previous).set(scope, cards + CHAT_CARD_PAGE));
    },
    scope,
    update,
    setDrafts,
    nextRequest,
    clearRequest,
    foldTimes,
    folded,
    setFolded,
    wide,
    width,
    input,
    stream,
    offsets,
    focusInput,
    railSearch,
    panel,
    panelOpen,
    closePanel,
    back,
    expandActivity,
    setDrawer,
    proposedRooms,
    suggestRoom,
    creation,
    setCreation,
    beginCreate,
    responses,
    setResponses,
    submit,
    order,
    sortable,
    mailTarget,
    setMailTarget,
    mailSources,
    setMailSources,
    modal,
    setModal,
    menu,
    setMenu,
    railOpen,
    showRail,
    direct,
    snapshot,
    setSnapshot,
    setDirectGroup,
    scoped,
    workOffline: !!taskId && taskId === offlineTask,
    tasksArchived,
    setTasksArchived,
    scheduleTarget,
    setScheduleTarget,
  };
}

export type Desk = ReturnType<typeof useDesktopController>;
export const DesktopContext = createContext<Desk | null>(null);
export function useDesk() {
  const value = useContext(DesktopContext);
  if (!value) throw new Error("Desktop chat provider required");
  return value;
}

export async function manageChatTarget(
  desk: Desk,
  target: Omit<PendingTarget, "trigger">,
  action: Exclude<ChatManagement["action"], "members">,
  name?: string,
  profile?: GroupProfileChange,
) {
  const { api, refresh } = desk;
  const { group, task } = target;
  const conversation = task?.conversation?.conversationId;
  if (conversation) {
    if (action === "rename") await api.renameConversation(conversation, name ?? "");
    if (action === "delete") await api.deleteConversation(conversation);
    if (action === "restore") await api.restoreConversation(conversation);
    if (action === "archive") await api.archiveConversation(conversation);
  } else
    await api.manageChat({
      action,
      workbenchId: group.workbenchId,
      ...(task?.goal ? { goalId: task.goal.goalId } : {}),
      ...(name ? { name } : {}),
      ...profile,
    });
  if ((action === "archive" || action === "delete") && desk.stillHere() && desk.group?.workbenchId === group.workbenchId) {
    if (!task) desk.home();
    else if (task.key === desk.current?.key) desk.setDrawer({ type: "default" });
  }
  if (action === "delete") return desk.deleted(group, task);
  return refresh();
}
