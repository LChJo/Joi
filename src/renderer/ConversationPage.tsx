import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowUpIcon, FolderIcon, GearSixIcon, GitForkIcon, ListIcon, NetworkIcon, PaperclipIcon, PlusIcon, PuzzlePieceIcon, RobotIcon, SidebarSimpleIcon, SparkleIcon, StopIcon, XIcon, QuestionIcon, CopyIcon, CheckIcon } from "@phosphor-icons/react";
import { ApiError, type DigitalLifeApi } from "./api";
import { t, useI18n } from "./i18n";
import { randomUuid } from "./random-uuid";
import { MessageImages } from "./MessageImage";
import { MessagePaths } from "./MessagePath";
import { SafeMarkdown } from "./SafeMarkdown";
import { ConversationWorkspace } from "./ConversationWorkspace";
import { ConversationOutput } from "./ConversationOutput";
import { ConversationHistoryRow } from "./ConversationHistoryRow";
import { DeleteConversationDialog, RenameConversationDialog } from "./ConversationDialogs";
import { submitComposerOnEnter } from "./composer-keyboard";
import { useConversationLists } from "./useConversationLists";
import { applyHistoryOrder, useConversationHistoryOrder } from "./useConversationHistoryOrder";
import { CONVERSATION_PI_EXTENSIONS,DEFAULT_CONVERSATION_PI_EXTENSIONS,currentConversationPiExtensions,visibleConversationTurns,type ConversationDto,type ConversationInheritanceDto,type ConversationPiExtension,type ConversationSummaryDto,type ConversationTurnStatus,type SendConversationInput } from "../shared/conversations";
import type { JoiAttachmentDto, ModelSourceDto, PartnerDto } from "../shared/joi";
import "./conversations.css";

type Picker = "workbench" | "network" | "partner" | "skills" | "extensions" | "attachments" | "inheritance" | "help" | null;
interface Draft { id: string; workbenchId: string; text: string; partnerId: string; networkId: string; skills: string[]; attachments: JoiAttachmentDto[]; started?: boolean;subagentsEnabled?: boolean;piExtensions?: ConversationPiExtension[]; }
const extensionLabels = { get "agent-browser"() { return t("desk.browserTool"); },"cc-safety-net": "CC Safety Net" };
const drafts = new WeakMap<DigitalLifeApi, Map<string,Draft>>();
function mergeConversationSnapshot(previous: ConversationDto, next: ConversationDto): ConversationDto {
  const latest = new Set(next.turns.map(turn => turn.turnId));
  const snapshot = { ...next,turns: [...previous.turns.filter(turn => !latest.has(turn.turnId)),...next.turns] };
  if (previous.historyCursor === undefined) delete snapshot.historyCursor;
  else snapshot.historyCursor = previous.historyCursor;
  return snapshot;
}
function statusText(status: ConversationTurnStatus) {
  return status === "QUEUED" ? t("chat.queued") : status === "RUNNING" ? t("chat.running") : status === "FAILED" ? t("chat.failed") : status === "STOPPED" ? t("chat.stopped") : status === "INTERRUPTED" ? t("chat.interrupted") : t("chat.completed");
}
function failureText(code: string) {
  if (code === "conversation_cleanup_timed_out") return t("chat.failureCleanup");
  if (code === "partner_tool_timed_out" || code === "partner_tool_not_allowed") return t("chat.failureTool");
  if (code.includes("timed_out") || code === "timeout") return t("chat.failureTimeout");
  if (code === "connection_error" || code === "connect" || code === "rate_limited" || code === "server_error") return t("chat.failureNetwork");
  if (["auth_forbidden","invalid_api_key","http_401","http_403","model_access_forbidden","region_forbidden"].includes(code)) return t("chat.failureAuthentication");
  if (code === "context_too_large" || code === "model_context_budget_exhausted") return t("chat.failureCapacity");
  if (code === "conversation_persistence_failed" || code === "conversation_session_invalid") return t("chat.failureStorage");
  if (code === "conversation_interrupted" || code.startsWith("partner_worker_")) return t("chat.failureInterrupted");
  if (["invalid_model","invalid_request","unsupported_parameter","workspace_write_forbidden"].includes(code)) return t("chat.failureConfiguration");
  return t("chat.error");
}
function PickerButton({ name,label,children,icon,open,onToggle,disabled = false }: {
  name: string;label: ReactNode;children: ReactNode;icon: ReactNode;open: boolean;onToggle: () => void;disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (event: PointerEvent) => { if (event.target instanceof Node && !ref.current?.contains(event.target)) onToggle(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { onToggle(); ref.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown",click); document.addEventListener("keydown",key);
    return () => { document.removeEventListener("pointerdown",click); document.removeEventListener("keydown",key); };
  },[open,onToggle]);
  return <div className="chat-picker" ref={ref}><button aria-label={name} aria-expanded={open} aria-haspopup="dialog" disabled={disabled} onClick={onToggle} type="button">{icon}<span>{label}</span></button>
    {open ? <div aria-label={name} className="chat-popover" role="dialog"><strong>{name}</strong>{children}</div> : null}</div>;
}

function WorkspaceResizeHandle({ layout,historyOpen,enabled }: { layout: RefObject<HTMLDivElement | null>;historyOpen: boolean;enabled: boolean }) {
  const [size,setSize] = useState({ width: 322,min: 280,max: 720 });
  const width = useRef(322);
  const gesture = useRef<{ pointerId: number;x: number;width: number } | null>(null);
  useEffect(() => {
    const root = layout.current;if (root === null) return;
    const update = () => {
      const room = root.getBoundingClientRect().width;
      const desktop = window.innerWidth > 1180;
      const history = desktop && historyOpen ? root.querySelector(".conversation-history")?.getBoundingClientRect().width ?? 0 : 0;
      const max = Math.max(180,Math.min(720,room - (desktop ? history + 360 : 32)));
      const min = Math.min(280,max),next = Math.max(min,Math.min(max,width.current));
      width.current = next;root.style.setProperty("--chat-workspace-width",`${String(next)}px`);
      setSize(current => current.width === next && current.min === min && current.max === max ? current : { width: next,min,max });
    };
    update();window.addEventListener("resize",update);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);observer?.observe(root);
    return () => { observer?.disconnect();window.removeEventListener("resize",update);root.classList.remove("is-resizing"); };
  },[layout,historyOpen]);
  useEffect(() => { if (!enabled) { gesture.current = null;layout.current?.classList.remove("is-resizing"); } },[enabled,layout]);
  const applyWidth = (value: number) => {
    const next = Math.max(size.min,Math.min(size.max,Math.round(value)));width.current = next;
    layout.current?.style.setProperty("--chat-workspace-width",`${String(next)}px`);
    setSize(current => ({ ...current,width: next }));
  };
  return <div aria-controls="conversation-workspace" aria-label={t("chat.resizeWorkspace")} aria-orientation="vertical" aria-valuemax={size.max} aria-valuemin={size.min} aria-valuenow={size.width} className="chat-workspace-resizer" hidden={!enabled} role="separator" tabIndex={enabled ? 0 : -1}
    onDoubleClick={() => applyWidth(322)}
    onKeyDown={event => { const next = event.key === "ArrowLeft" ? size.width + 20 : event.key === "ArrowRight" ? size.width - 20 : event.key === "Home" ? size.min : event.key === "End" ? size.max : null;if (next !== null) { event.preventDefault();applyWidth(next); } }}
    onPointerDown={event => { if (event.button !== 0) return;event.preventDefault();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);gesture.current = { pointerId: event.pointerId,x: event.clientX,width: width.current };layout.current?.classList.add("is-resizing"); }}
    onPointerMove={event => { const active = gesture.current;if (active?.pointerId === event.pointerId) applyWidth(active.width + active.x - event.clientX); }}
    onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);gesture.current = null;layout.current?.classList.remove("is-resizing"); }}
    onPointerCancel={() => { gesture.current = null;layout.current?.classList.remove("is-resizing"); }}
    onLostPointerCapture={() => { gesture.current = null;layout.current?.classList.remove("is-resizing"); }} />;
}

interface ConversationHost {
  workbenchId: string;
  conversationId?: string;
  onAccepted: (id:string)=>void;
  onSnapshot: (value:ConversationDto|null)=>void;
  onNew: ()=>void;
  onBack: ()=>void;
}
export function ConversationPage({ api,onSettings,host }: { api: DigitalLifeApi; onSettings?: () => void; host?:ConversationHost }) {
  const existingId=host?.conversationId;
  const room=host?.workbenchId;
  const cacheKey=room ? existingId ?? "new:"+room : "active";
  useI18n();
  const { workbenches,history,listsFailed,retryLists,loadHistory,updateHistory,addWorkbench } = useConversationLists(api);
  const { order: historyOrder,sortable } = useConversationHistoryOrder();
  const [networks,setNetworks] = useState<ModelSourceDto[]>([]);
  const [partners,setPartners] = useState<PartnerDto[]>([]);
  const [conversation,setConversation] = useState<ConversationDto | null>(null);
  const [draft,setDraft] = useState<Draft>(() => {
    const saved = drafts.get(api)?.get(cacheKey);
    return saved ?? { id: existingId ?? randomUuid(),workbenchId: room ?? "",started:!!existingId,text: "",partnerId: "joi-chat",networkId: "",skills: [],attachments: [],piExtensions: [...DEFAULT_CONVERSATION_PI_EXTENSIONS] };
  });
  const initial=useRef(draft);
  const onSnapshot=host?.onSnapshot;
  useEffect(()=>{onSnapshot?.(conversation);},[conversation,onSnapshot]);
  const [picker,setPicker] = useState<Picker>(null);
  const [restoring,setRestoring] = useState(draft.started === true);
  const [restoreError,setRestoreError] = useState<string | null>(null);
  const [skillCatalog,setSkillCatalog] = useState<{ engine: PartnerDto["engine"];items: { id: string; displayName: string }[] | null }>();
  const [inheritance,setInheritance] = useState<ConversationInheritanceDto | null>(null);
  const [search,setSearch] = useState("");
  const [deleting,setDeleting] = useState<ConversationSummaryDto | null>(null);
  const [renaming,setRenaming] = useState<ConversationSummaryDto | null>(null);
  const [renameError,setRenameError] = useState<string | null>(null);
  const [changing,setChanging] = useState(false);
  const [deleteError,setDeleteError] = useState<string | null>(null);
  const [notice,setNotice] = useState<string | null>(null);
  const [connectionNotice,setConnectionNotice] = useState<{ id: string;message: string } | null>(null);
  const [readEpoch,setReadEpoch] = useState(0);
  const [submitting,setSubmitting] = useState(false);
  const [stopping,setStopping] = useState(false);
  const [uploading,setUploading] = useState(false);
  const uploadInFlight = useRef(false);
  const [loadingHistory,setLoadingHistory] = useState(false);
  const [workspaceOpen,setWorkspaceOpen] = useState(false);
  const [historyOpen,setHistoryOpen] = useState(() => window.innerWidth > 720);
  const [copied,setCopied] = useState<string | null>(null);
  const [forking,setForking] = useState(false);
  const forkRequests = useRef(new Map<string,string>());
  const fileInput = useRef<HTMLInputElement>(null);
  const layout = useRef<HTMLDivElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const pendingRequest = useRef<SendConversationInput | null>(null);
  const activeId = useRef(draft.id);
  const selection = useRef(0);
  const updateRevision = useRef(0);
  const selectedRead = useRef<{ id: string; controller: AbortController } | null>(null);
  const updateCursor = useRef<{ id: string;cursor: string } | null>(null);
  const selectedPartner = partners.find(p => p.partnerId === draft.partnerId);
  const partnerReady = draft.partnerId === "joi-chat" || selectedPartner !== undefined;
  const engine = selectedPartner?.engine ?? "pi-core";
  const native = engine !== "pi-core";
  const workbenchId = draft.workbenchId === "" ? workbenches?.[0]?.workbenchId ?? "" : draft.workbenchId;
  const selectedWorkbench = workbenches?.find(w => w.workbenchId === workbenchId);
  const selectedNetwork = networks.find(n => n.sourceId === draft.networkId);
  const skillOptions = skillCatalog?.engine === engine ? skillCatalog.items : undefined;
  const busy = conversation?.turns.some(turn => turn.status === "QUEUED" || turn.status === "RUNNING") === true;
  const executionTurnId = conversation?.turns.find(turn => turn.status === "RUNNING")?.turnId
    ?? conversation?.turns.filter(turn => turn.status !== "QUEUED" && turn.steeringParentTurnId === undefined).at(-1)?.turnId;
  const workspaceVisible = api.desktop && workspaceOpen && conversation !== null;
  const conversationId = conversation?.conversationId;
  const showError = useCallback((error: unknown) => setNotice(error instanceof ApiError ? error.displayMessage : t("chat.error")),[]);
  const patchDraft = (patch: Partial<Draft>) => { pendingRequest.current = null; setDraft(value => ({ ...value,...patch })); };
  const toggle = (value: Picker) => setPicker(current => current === value ? null : value);
  const historyGroups = useMemo(() => {
    const query = search.toLocaleLowerCase();
    const groups = new Map<string, ConversationSummaryDto[]>();
    for (const item of history ?? []) {
      const group = groups.get(item.workbenchId);
      if (group === undefined) groups.set(item.workbenchId, [item]);
      else group.push(item);
    }
    return applyHistoryOrder(workbenches ?? [],historyOrder.workbenches,wb => wb.workbenchId).flatMap(wb => {
      const scope = `workbench:${wb.workbenchId}`;
      const all = applyHistoryOrder(groups.get(wb.workbenchId) ?? [],historyOrder[scope],item => item.conversationId);
      const items = all.filter(item => item.title.toLocaleLowerCase().includes(query));
      return items.length === 0 ? [] : [{ wb,scope,items,ids: all.map(item => item.conversationId),visibleIds: items.map(item => item.conversationId) }];
    });
  }, [history,historyOrder,search,workbenches]);
  const visibleWorkbenchIds = historyGroups.map(({ wb }) => wb.workbenchId);
  const workbenchIds = workbenches?.map(wb => wb.workbenchId) ?? [];
  useEffect(() => {
    let narrow = window.innerWidth <= 720;
    let wideHistory = true;
    const resize = () => {
      const next = window.innerWidth <= 720;
      if (next && !narrow) { setHistoryOpen(current => { wideHistory = current;return false; });setPicker(null); }
      if (!next && narrow) setHistoryOpen(wideHistory);
      narrow = next;
    };
    window.addEventListener("resize",resize);
    return () => window.removeEventListener("resize",resize);
  },[]);
  const restoreConversation = useCallback(async () => {
    const remembered = drafts.get(api)?.get(cacheKey) ?? initial.current;
    if (remembered.started !== true) return;
    const request = ++selection.current;
    selectedRead.current?.controller.abort();
    const controller = new AbortController();
    selectedRead.current = { id: remembered.id,controller };
    const accepted = () => !controller.signal.aborted && request === selection.current && activeId.current === remembered.id;
    const discardRemembered = () => {
      const id = randomUuid();
      drafts.get(api)?.delete(remembered.id);
      activeId.current = id;
      setDraft(d => ({ ...d,id,text: "",attachments: [],started: false }));
    };
    try {
      const value = await api.getConversation(remembered.id,{ signal: controller.signal });
      if (!accepted()) return;
      if (value.archivedAt !== undefined) discardRemembered();
      else if (value.conversationId === remembered.id && (!room || value.workbenchId===room)) {
        const config=value.turns.at(-1)?.config ?? value.initialConfig;
        if (room && config && !remembered.text && !remembered.attachments.length) {
          setDraft(old=>({...old,partnerId:config.partnerId,networkId:config.networkId,skills:config.skills,
            subagentsEnabled:config.subagentsEnabled ?? true,piExtensions:currentConversationPiExtensions(config.piExtensions)}));
        }
        setConversation(value);
      }
    } catch (error) {
      if (!accepted()) return;
      if (error instanceof ApiError && error.code === "conversation_not_found") discardRemembered();
      else setRestoreError(error instanceof ApiError ? error.displayMessage : t("chat.error"));
    } finally {
      if (!controller.signal.aborted && request === selection.current) setRestoring(false);
    }
  }, [api,cacheKey,room]);
  useEffect(() => {
    void restoreConversation();
    return () => selectedRead.current?.controller.abort();
  }, [restoreConversation]);
  useEffect(() => {
    let current = true;
    const accountFor = (error: unknown) => { if (current) showError(error); };
    void api.listModelSources().then(({ items }) => {
      if (!current) return;
      setNetworks(items);
      const defaultNetwork = items.find(item => item.status === "READY")?.sourceId;
      if (defaultNetwork !== undefined) setDraft(d => d.networkId === "" ? { ...d,networkId: defaultNetwork } : d);
    }).catch(accountFor);
    void api.listPartners().then(({ items }) => {
      if (current) setPartners(items.filter(item => item.kind === "local-pi" && item.status === "ACTIVE" && item.partnerId !== "joi-chat"));
    }).catch(accountFor);
    return () => { current = false; };
  },[api,showError]);
  useEffect(() => {
    let cache = drafts.get(api);
    if (cache === undefined) { cache = new Map(); drafts.set(api,cache); }
    const saved = { ...draft,workbenchId };
    cache.set(draft.id,saved);
    if(room && !existingId && draft.started) cache.delete(cacheKey);
    else if(!room || !existingId) cache.set(cacheKey,saved);
    activeId.current = draft.id;
  },[api,draft,workbenchId,room,existingId,cacheKey]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (onSettings !== undefined && (event.ctrlKey || event.metaKey) && event.key === ",") { event.preventDefault(); onSettings(); } };
    window.addEventListener("keydown",key);return () => window.removeEventListener("keydown",key);
  },[onSettings]);
  useEffect(() => {
    if (picker !== "skills" || !partnerReady) return;
    let current = true;
    void api.request<{ items: { id: string;displayName: string }[] }>(`/api/v1/engines/${encodeURIComponent(engine)}/skills`).then(page => {
      if (current) setSkillCatalog({ engine,items: page.items });
    }).catch((error: unknown) => {
      if (current) { setSkillCatalog({ engine,items: null }); showError(error); }
    });
    return () => { current = false; };
  },[api,engine,partnerReady,picker,showError]);
  const networkReady = selectedNetwork?.status === "READY";
  useEffect(() => {
    if (workbenchId === "" || !partnerReady || (!native && !networkReady)) return;
    let current = true;
    void api.conversationInheritance(workbenchId,draft.partnerId,native ? "native" : draft.networkId).then(value => { if (current) setInheritance(value); }).catch(() => { if (current) setInheritance(null); });
    return () => { current = false; };
  },[api,workbenchId,draft.partnerId,draft.networkId,native,networkReady,partnerReady,conversation?.turns.length]);
  useEffect(() => {
    if (conversation?.eventCursor !== undefined && updateCursor.current?.id !== conversationId) updateCursor.current = { id: conversation.conversationId,cursor: conversation.eventCursor };
  },[conversationId,conversation?.eventCursor,conversation?.conversationId]);
  useEffect(() => {
    if (conversationId === undefined || !busy) return;
    let current = true,fetching = false,pollDelay = 700,failures = 0,pollingStopped = false;
    const epoch = selection.current,controller = new AbortController();
    const accepted = () => current && selection.current === epoch && activeId.current === conversationId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      timer = undefined;if (!accepted() || fetching || pollingStopped) return;fetching = true;
      const revision = updateRevision.current;
      let delay: number | undefined = pollDelay;
      const refresh = async () => {
        const cursor = updateCursor.current?.id === conversationId ? updateCursor.current.cursor : undefined;
        if (cursor !== undefined && typeof api.conversationEvents === "function") {
          const events = await api.conversationEvents(conversationId,cursor,{ signal: controller.signal });
          if (!accepted() || revision !== updateRevision.current) return null;
          if (events.items.length === 0) { updateCursor.current = { id: conversationId,cursor: events.cursor };return null; }
        }
        const next = await api.getConversation(conversationId,{ signal: controller.signal });
        if (accepted() && revision === updateRevision.current && next.eventCursor !== undefined) updateCursor.current = { id: conversationId,cursor: next.eventCursor };
        return next;
      };
      void refresh().then(next => {
        if (!accepted() || revision !== updateRevision.current) return;
        failures = 0;
        setConnectionNotice(previous => previous?.id === conversationId ? null : previous);
        if (next !== null) {
          updateRevision.current++;
          setConversation(previous => previous?.conversationId === next.conversationId ? mergeConversationSnapshot(previous,next) : next);
          if (!next.turns.some(turn => turn.status === "QUEUED" || turn.status === "RUNNING")) {
            delay = undefined;
            void loadHistory();
          }
        }
      }).catch((error: unknown) => {
        if (!accepted() || revision !== updateRevision.current) return;
        failures++;
        delay = error instanceof ApiError && (error.status === 401 || error.status === 403) ? undefined
          : Math.min(15_000,1000 * 2 ** Math.min(failures - 1,4)) * (1 + Math.random() * 0.1);
        if (delay === undefined) { pollingStopped = true;dispose?.(); }
        const message = error instanceof ApiError ? error.displayMessage : t("chat.error");
        setConnectionNotice({ id: conversationId,message: delay === undefined ? message : message + " " + t("chat.readRecovering") });
      }).finally(() => { fetching = false;if (accepted() && !pollingStopped && delay !== undefined) timer = setTimeout(poll,failures === 0 ? pollDelay : delay); });
    };
    const dispose = api.watchConversation(conversationId,update => {
      if (!accepted() || update.conversationId !== conversationId) return;
      updateRevision.current++;failures = 0;
      setConnectionNotice(previous => previous?.id === conversationId ? null : previous);
      setConversation(previous => {
        if (previous?.conversationId !== update.conversationId) return previous;
        const exists = previous.turns.some(turn => turn.turnId === update.turn.turnId);
        const turns = previous.turns.map(turn => turn.turnId === update.turn.turnId ? update.turn
          : update.relatedTurn?.turnId === turn.turnId ? update.relatedTurn : turn);
        return { ...previous,...(update.context === undefined ? {} : { context: update.context }),
          turns: exists ? turns : [...turns,update.turn] };
      });
      if (update.turn.status !== "QUEUED" && update.turn.status !== "RUNNING") {
        void loadHistory();
      }
    },() => { pollDelay = 100;if (accepted() && !pollingStopped && failures === 0 && timer !== undefined) { clearTimeout(timer);timer = setTimeout(poll,pollDelay); } });
    if (dispose === undefined) pollDelay = 100;
    timer = setTimeout(poll,pollDelay);
    return () => { current = false;clearTimeout(timer);controller.abort();dispose?.(); };
  },[api,conversationId,busy,readEpoch,loadHistory]);
  useEffect(() => {
    const element = stream.current;
    if (!nearBottom.current || element === null) return;
    const pending = element.querySelector<HTMLElement>(".user-question-card-active");
    if (pending !== null) {
      element.scrollTop += pending.getBoundingClientRect().top - element.getBoundingClientRect().top - 16;
      nearBottom.current = false;
    } else element.scrollTop = element.scrollHeight;
  },[conversation]);
  const openConversation = (next: ConversationDto) => {
    const id = next.conversationId;
    const config = next.turns.at(-1)?.config ?? next.initialConfig;
    const saved = drafts.get(api)?.get(id);
    if (activeId.current !== id) pendingRequest.current = null;
    activeId.current = id;setConversation(next);setPicker(null);setNotice(null);setConnectionNotice(null);setRestoreError(null);nearBottom.current = true;
    if (window.innerWidth <= 720) setHistoryOpen(false);
    setDraft(saved ?? { id,workbenchId: next.workbenchId,text: "",partnerId: config?.partnerId ?? "joi-chat",networkId: config?.networkId ?? draft.networkId,skills: config?.skills ?? [],attachments: [],started: true,subagentsEnabled: config?.subagentsEnabled ?? true,piExtensions: currentConversationPiExtensions(config?.piExtensions) });
  };
  const selectConversation = async (id: string) => {
    const request = ++selection.current;
    setReadEpoch(value => value + 1);
    selectedRead.current?.controller.abort();
    const controller = new AbortController();selectedRead.current = { id,controller };
    try {
      const next = await api.getConversation(id,{ signal: controller.signal });
      if (controller.signal.aborted || request !== selection.current) return;
      if (next.archivedAt !== undefined) { await loadHistory(); return; }
      openConversation(next);
    } catch (error) { if (!controller.signal.aborted && request === selection.current) showError(error); }
    finally { if (request === selection.current) setRestoring(false); }
  };
  const forkConversation = async (sourceId: string,turnId: string) => {
    if (forking) return;
    const epoch = selection.current;
    const targetId = forkRequests.current.get(turnId) ?? randomUuid();
    forkRequests.current.set(turnId,targetId);
    setForking(true);setNotice(null);
    try {
      const next = await api.forkConversation(sourceId,turnId,targetId);
      forkRequests.current.delete(turnId);
      const { conversationId,workbenchId,title,updatedAt } = next;
      const canArchive = !next.turns.some(turn => turn.status === "QUEUED" || turn.status === "RUNNING");
      updateHistory(items => [{ conversationId,workbenchId,title,updatedAt,canArchive },...items.filter(item => item.conversationId !== conversationId)]);
      if (selection.current === epoch && activeId.current === sourceId) {
        selection.current++;selectedRead.current?.controller.abort();setWorkspaceOpen(false);openConversation(next);host?.onAccepted(next.conversationId);
      }
    } catch (error) { if (selection.current === epoch) showError(error); }
    finally { setForking(false); }
  };
  const newChat = () => {
    selection.current++;
    selectedRead.current?.controller.abort();
    const id = randomUuid();activeId.current = id;setConversation(null);setWorkspaceOpen(false);setPicker(null);setNotice(null);pendingRequest.current = null;
    setDraft({ ...draft,id,workbenchId,text: "",attachments: [],started: false });setRestoring(false);setRestoreError(null);nearBottom.current = true;
    if (window.innerWidth <= 720) setHistoryOpen(false);
  };
  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    const id = draft.id,epoch = selection.current;
    const controller = new AbortController();selectedRead.current?.controller.abort();selectedRead.current = { id,controller };
    const accepted = () => !controller.signal.aborted && activeId.current === id && selection.current === epoch;
    try {
      await api.stopConversation(id);
      if (!accepted()) return;
      const next = await api.getConversation(id,{ signal: controller.signal });
      if (accepted()) { updateRevision.current++;setConversation(previous => previous?.conversationId === next.conversationId ? mergeConversationSnapshot(previous,next) : next); }
    } catch (error) { if (accepted()) showError(error); } finally { setStopping(false); }
  };
  const changeConversation = async (item: ConversationSummaryDto,remove: boolean) => {
    if (changing) return;
    setChanging(true);setDeleteError(null);
    try {
      if (remove) await api.deleteConversation(item.conversationId);else await api.archiveConversation(item.conversationId);
      drafts.get(api)?.delete(item.conversationId);
      if (activeId.current === item.conversationId) newChat();
      else if (selectedRead.current?.id === item.conversationId) selectedRead.current.controller.abort();
      updateHistory(items => items.filter(value => value.conversationId !== item.conversationId));setDeleting(null);
      await loadHistory();
    } catch (error) { if (remove) setDeleteError(error instanceof ApiError ? error.displayMessage : t("chat.error"));else showError(error); }
    finally { setChanging(false); }
  };
  const renameConversation = async (title: string) => {
    if (renaming === null || changing) return;
    setChanging(true);setRenameError(null);
    try {
      const renamed = await api.renameConversation(renaming.conversationId,title);
      updateHistory(items => items.map(item => item.conversationId === renamed.conversationId ? { ...item,...renamed } : item));
      setConversation(current => current?.conversationId === renamed.conversationId ? { ...current,title: renamed.title,updatedAt: renamed.updatedAt } : current);
      setRenaming(null);
    } catch (error) { setRenameError(error instanceof ApiError ? error.displayMessage : t("chat.error")); }
    finally { setChanging(false); }
  };
  const quickWorkbench = async () => {
    try { const wb = await api.quickConversationWorkbench();addWorkbench(wb);patchDraft({ workbenchId: wb.workbenchId });setPicker(null); }
    catch (error) { if (!(error instanceof ApiError && error.code === "workbench_workspace_selection_canceled")) showError(error); }
  };
  const upload = async (files: FileList | readonly File[] | null) => {
    if (!api.conversationAttachments || files === null || files.length === 0 || uploadInFlight.current || submitting || draft.attachments.length >= 16) return;
    const id = draft.id;uploadInFlight.current = true;setUploading(true);
    try { const next: JoiAttachmentDto[] = [];for (const file of Array.from(files).slice(0,16 - draft.attachments.length)) next.push(await api.uploadJoiAttachment(file));
      if (activeId.current === id) { pendingRequest.current = null;setDraft(d => ({ ...d,attachments: [...d.attachments,...next] })); }
    } catch (error) { showError(error); } finally { uploadInFlight.current = false;setUploading(false);if (fileInput.current !== null) fileInput.current.value = ""; }
  };
  const canSend = !stopping && !submitting && !uploading && !restoring && (!draft.started || conversation !== null) && draft.text.trim() !== "" &&
    workbenchId !== "" && partnerReady && (native || networkReady);
  const send = async () => {
    if (!canSend) return;
    setSubmitting(true);setNotice(null);setPicker(null);
    pendingRequest.current ??= { conversationId: draft.id,workbenchId,text: draft.text,partnerId: draft.partnerId,networkId: native ? "native" : draft.networkId,
      subagentsEnabled: draft.subagentsEnabled ?? true,piExtensions: native ? [] : draft.piExtensions ?? [...DEFAULT_CONVERSATION_PI_EXTENSIONS],skills: draft.skills,attachmentIds: draft.attachments.map(a => a.attachmentId),requestId: randomUuid() };
    const revision = updateRevision.current;
    try { const next = await api.sendConversation(pendingRequest.current);if (activeId.current === next.conversationId) {
      const concurrentUpdate = revision !== updateRevision.current;updateRevision.current++;
      setConversation(previous => {
        if (previous?.conversationId !== next.conversationId) return next;
        const merged = mergeConversationSnapshot(previous,next);
        if (!concurrentUpdate) return merged;
        const currentTurns = new Map(previous.turns.map(turn => [turn.turnId,turn]));
        return { ...merged,...(previous.context === undefined ? {} : { context: previous.context }),turns: merged.turns.map(turn => currentTurns.get(turn.turnId) ?? turn) };
      });
      setDraft(d => ({ ...d,workbenchId: next.workbenchId,text: "",attachments: [],started: true }));nearBottom.current = true;
      if(!existingId) host?.onAccepted(next.conversationId);
    } pendingRequest.current = null;await loadHistory(); }
    catch (error) { showError(error); } finally { setSubmitting(false); }
  };
  const loadEarlier = async () => {
    const id = conversation?.conversationId,cursor = conversation?.historyCursor;
    if (id === undefined || cursor === undefined || loadingHistory) return;
    nearBottom.current = false;
    setLoadingHistory(true);
    try {
      const page = await api.conversationHistory(id,cursor);
      if (activeId.current === id) setConversation(previous => {
        if (previous === null) return previous;
        const value = { ...previous };delete value.historyCursor;
        return { ...value,turns: [...page.items.filter(turn => !previous.turns.some(value => value.turnId === turn.turnId)),...previous.turns],
          ...(page.nextCursor === null ? {} : { historyCursor: page.nextCursor }) };
      });
    } catch (error) { if (activeId.current === id) showError(error); } finally { setLoadingHistory(false); }
  };
  return <div className={`conversation-layout ${workspaceVisible ? "" : "workspace-hidden"} ${historyOpen && !host ? "" : "history-hidden"}`} ref={layout}>
    {deleting === null ? null : <DeleteConversationDialog busy={changing} error={deleteError} onCancel={() => setDeleting(null)} onDelete={() => void changeConversation(deleting,true)} title={deleting.title} />}
    {renaming === null ? null : <RenameConversationDialog busy={changing} error={renameError} key={renaming.conversationId} onCancel={() => setRenaming(null)} onSave={title => void renameConversation(title)} title={renaming.title} />}
    {!host && <>{historyOpen ? <button aria-hidden="true" className="chat-history-backdrop" onClick={() => setHistoryOpen(false)} tabIndex={-1} type="button" /> : null}
    <aside className="conversation-history" id="conversation-history"><header><h1>{t("chat.title")}</h1><button aria-label={t("common.close")} className="chat-history-close icon-button" onClick={() => setHistoryOpen(false)} type="button"><XIcon /></button></header>
      <button className="chat-new" onClick={newChat} type="button"><PlusIcon />{t("chat.newChat")}</button>
      <input aria-label={t("chat.search")} className="chat-search" onChange={e => setSearch(e.target.value)} placeholder={t("chat.search")} value={search} />
      <div className="chat-history-groups">{historyGroups.map(({ wb,scope,items,ids,visibleIds }) => (
        <details key={wb.workbenchId} open>
          <summary {...sortable("workbenches",wb.workbenchId,workbenchIds,visibleWorkbenchIds)}><FolderIcon /><span>{wb.name}</span><small>{items.length}</small></summary>
          {items.map(item => <ConversationHistoryRow disabled={changing || submitting} item={{ ...item,...(item.conversationId === conversationId && busy ? { canArchive: false } : {}) }} key={item.conversationId} onArchive={() => void changeConversation(item,false)} onDelete={() => { setDeleteError(null);setDeleting(item); }} onRename={() => { setRenameError(null);setRenaming(item); }} onSelect={() => void selectConversation(item.conversationId)} selected={draft.id === item.conversationId} sortProps={sortable(scope,item.conversationId,ids,visibleIds)} workbench={wb.name} />)}
        </details>
      ))}{listsFailed ? <p className="chat-empty-note" role="alert">{t("chat.error")} <button onClick={retryLists} type="button">{t("common.retry")}</button></p>
        : workbenches === undefined || history === undefined ? <p className="chat-empty-note" role="status">{t("home.loading")}</p>
          : history.length === 0 ? <p className="chat-empty-note">{t("chat.emptyHistory")}</p> : null}</div>
    </aside></>}
    <section className="conversation-center">{!host && <header className="conversation-topbar"><button aria-controls="conversation-history" aria-expanded={historyOpen} aria-label={t("chat.showHistory")} className="icon-button" onClick={() => setHistoryOpen(v => !v)} type="button"><ListIcon /></button>
      <div><strong>{conversation?.title ?? t("chat.newChat")}</strong><small>{selectedWorkbench?.name ?? t("chat.chooseWorkbench")} · {t("chat.title")}</small></div>
      <div className="chat-top-actions"><PickerButton name={t("chat.help")} label="" icon={<QuestionIcon />} open={picker === "help"} onToggle={() => toggle("help")}><p>{t("chat.helpText")}</p></PickerButton>
        {!api.desktop || conversation === null ? null : <button aria-controls="conversation-workspace" aria-expanded={workspaceVisible} aria-label={t("chat.showWorkspace")} className="icon-button" onClick={() => setWorkspaceOpen(v => !v)} type="button"><SidebarSimpleIcon /></button>}</div></header>}
      <div className={`conversation-stream ${conversation === null ? "is-empty" : ""}`} onScroll={e => { const el = e.currentTarget;nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90; }} ref={stream}>
        {conversation === null ? <div className="chat-welcome">{restoring ? <p role="status">{t("home.loading")}</p> : restoreError === null
          ? <><div className="chat-welcome-mark"><SparkleIcon weight="duotone" /></div><h2>{t("chat.emptyTitle")}</h2><p>{t("chat.emptyHint")}</p></>
          : <p role="alert">{restoreError} <button onClick={() => { setRestoring(true);setRestoreError(null);void restoreConversation(); }} type="button">{t("common.retry")}</button></p>}</div> : <div className="chat-transcript">
          {conversation.historyCursor === undefined ? null : <button disabled={loadingHistory} onClick={() => void loadEarlier()} type="button">{t("chat.loadEarlier")}</button>}
          {visibleConversationTurns(conversation.turns).map(turn => <article className="chat-turn" key={turn.turnId}>
          <div className="chat-user"><MessagePaths api={api} workbenchId={conversation.workbenchId}><SafeMarkdown>{turn.text}</SafeMarkdown></MessagePaths>{turn.config.attachmentIds.length === 0 ? null : <small><PaperclipIcon />{turn.config.attachmentIds.length}</small>}</div>
          {turn.status === "QUEUED" || turn.steeringParentTurnId !== undefined ? null : <><div className="chat-agent-heading"><span className="chat-agent-mark">j</span><strong>{turn.config.partnerName}</strong><small>{turn.config.modelName}</small></div>
          <div className="chat-output"><MessageImages api={api} workbenchId={conversation.workbenchId} source="CONVERSATION" sourceId={conversation.conversationId}><ConversationOutput entries={turn.entries} status={turn.status} {...(turn.questions === undefined ? {} : { questions: turn.questions })} {...(busy ? {} : { onResumeQuestion: async (questionId: string) => {
            const epoch = selection.current;
            const resumed = await api.resumeConversationQuestion(conversation.conversationId,questionId);
            if (selection.current === epoch && activeId.current === resumed.conversationId) {
              updateRevision.current++;
              setConversation(previous => previous?.conversationId === resumed.conversationId ? mergeConversationSnapshot(previous,resumed) : previous);
            }
            return resumed;
          } })} onAnswerQuestion={async (questionId,input) => {
            const id = conversation.conversationId;
            const epoch = selection.current;
            const isSelected = () => selection.current === epoch && activeId.current === id;
            const answer = await api.answerQuestion({ kind: "CONVERSATION",id },questionId,input);
            if (!isSelected()) return answer;
            const revision = ++updateRevision.current;
            setConversation(previous => previous?.conversationId !== id ? previous : { ...previous,turns: previous.turns.map(item => {
              if (item.turnId !== turn.turnId || item.questions === undefined) return item;
              const questions = item.questions.map(question => question.questionId === questionId && question.version === answer.version
                && question.status === "ACTIVE" && question.delivery === "PENDING" ? answer : question);
              return { ...item,questions,waitingForUser: item.status === "RUNNING"
                && questions.some(question => question.delivery === "PENDING" && (question.status === "ACTIVE" || question.status === "QUEUED")) };
            }) });
            void api.getConversation(id).then(latest => {
              if (!isSelected() || updateRevision.current !== revision) return;
              updateRevision.current++;
              if (latest.eventCursor !== undefined) updateCursor.current = { id,cursor: latest.eventCursor };
              setConversation(previous => previous?.conversationId === id ? mergeConversationSnapshot(previous,latest) : previous);
            }).catch(() => undefined);
            return answer;
          }} {...(turn.turnId !== executionTurnId ? {} : {
            ...(conversation.context === undefined || turn.entries.some(entry => entry.kind === "ACTIVITY" && entry.activity.type === "CONTEXT") ? {} : { context: conversation.context }),
            ...(conversation.children === undefined ? {} : { children: conversation.children }),
            onCancel: childId => void api.cancelConversationChild(conversation.conversationId,childId).catch(showError),
          })} /></MessageImages></div></>}
          {turn.failure === undefined ? null : <div className="chat-turn-failure" role="alert"><p>{failureText(turn.failure.reasonCode)}</p>{turn.failure.sideEffectState === "NONE" ? null : <p>{t("chat.verifyEffects")}</p>}</div>}
          <footer className={`chat-turn-footer status-${turn.status.toLowerCase()}`}><span className="chat-turn-status">{turn.status === "RUNNING" || turn.status === "QUEUED" ? <span aria-hidden="true" className="chat-turn-activity" /> : null}{turn.waitingForUser ? t("chat.questionActive") : turn.status === "COMPLETED" && turn.steeringParentTurnId !== undefined ? t("chat.steered") : statusText(turn.status)}</span>{turn.status !== "COMPLETED" && turn.config.skills.length > 0 ? <small>Skills · {turn.config.skills.length}</small> : null}
            <div className="chat-turn-actions">
              {api.conversationForks && turn.status === "COMPLETED" && turn.steeringParentTurnId === undefined ? <button aria-label={t("chat.forkConversation")} className="icon-button" disabled={forking} title={t("chat.forkConversation")} onClick={() => void forkConversation(conversation.conversationId,turn.turnId)} type="button"><GitForkIcon aria-hidden /></button> : null}
              <button aria-label={t("chat.copy")} className="icon-button" title={t("chat.copy")} onClick={() => { void navigator.clipboard.writeText(turn.entries.filter(e => e.role === "AGENT" && e.kind === "MARKDOWN").map(e => e.text ?? "").join("\n\n")).then(() => setCopied(turn.turnId)).catch(showError); }} type="button">{copied === turn.turnId ? <CheckIcon /> : <CopyIcon />}</button>
            </div></footer>
        </article>)}</div>}
      </div>
      <div className="chat-compose-area">{notice === null ? null : <div className="chat-notice" role="alert">{notice}<button aria-label={t("chat.remove")} onClick={() => setNotice(null)} type="button"><XIcon /></button></div>}
        {connectionNotice !== null && connectionNotice.id === conversationId ? <div className="chat-notice" role="alert">{connectionNotice.message}<button aria-label={t("chat.remove")} onClick={() => setConnectionNotice(null)} type="button"><XIcon /></button></div> : null}
        {conversation === null && !draft.started ? <div className="chat-context-strip">{!host && <PickerButton name={t("chat.workbench")} label={selectedWorkbench?.name ?? t("chat.chooseWorkbench")} icon={<FolderIcon />} disabled={submitting || restoring} open={picker === "workbench"} onToggle={() => toggle("workbench")}>
          <div role="listbox" aria-label={t("chat.workbench")}>{workbenches?.map(w => <button aria-selected={workbenchId === w.workbenchId} key={w.workbenchId} onClick={() => { patchDraft({ workbenchId: w.workbenchId });setPicker(null); }} role="option" type="button"><FolderIcon />{w.name}</button>)}</div>
          {api.desktop ? <><button className="chat-quick-workbench" onClick={() => void quickWorkbench()} type="button"><PlusIcon />{t("chat.quickWorkbench")}</button><p>{t("chat.quickHint")}</p></> : null}</PickerButton>}
          <PickerButton name={t("chat.inherited")} label={t("chat.inherited")} icon={<SparkleIcon />} open={picker === "inheritance"} onToggle={() => toggle("inheritance")}><p>{t("chat.inheritHint")}</p><p>{inheritance?.memoryCount ? `${t("chat.memory")} · ${String(inheritance.memoryCount)}` : t("chat.noMemory")}</p><p>{inheritance?.evolutionRevisionId ? `${t("chat.evolution")} · ${inheritance.evolutionRevisionId}` : t("chat.noEvolution")}</p></PickerButton>
        </div> : null}
        <form className="chat-composer" onSubmit={e => { e.preventDefault();void send(); }}>
          {draft.attachments.length === 0 ? null : <div className="chat-attachment-chips">{draft.attachments.map(a => <span key={a.attachmentId}><PaperclipIcon />{a.filename}<button aria-label={`${t("chat.remove")} ${a.filename}`} onClick={() => patchDraft({ attachments: draft.attachments.filter(f => f.attachmentId !== a.attachmentId) })} type="button"><XIcon /></button></span>)}</div>}
          <textarea aria-label={t("chat.message")} disabled={submitting} maxLength={64000} onChange={e => patchDraft({ text: e.target.value })} onKeyDown={submitComposerOnEnter} onPaste={e => {
            if (!api.conversationAttachments) return;
            const files = Array.from(e.clipboardData.files);
            const pasted = files.length > 0 ? files : Array.from(e.clipboardData.items).filter(item => item.kind === "file").map(item => item.getAsFile()).filter((file): file is File => file !== null);
            if (pasted.length === 0) return;
            e.preventDefault();void upload(pasted);
          }} placeholder={t("chat.placeholder")} rows={3} value={draft.text} />
          <div className="chat-composer-toolbar">{api.conversationAttachments ? <PickerButton name={t("chat.attachments")} label="" icon={<PlusIcon />} open={picker === "attachments"} onToggle={() => toggle("attachments")}><button disabled={uploading || draft.attachments.length >= 16} onClick={() => fileInput.current?.click()} type="button"><PaperclipIcon />{t("chat.addFiles")}</button>{draft.attachments.map(a => <small key={a.attachmentId}>{a.filename}</small>)}</PickerButton> : null}
            <PickerButton name={t("chat.network")} label={native ? engine : selectedNetwork?.displayName ?? t("chat.chooseNetwork")} icon={<NetworkIcon />} disabled={native} open={picker === "network"} onToggle={() => toggle("network")}><div role="listbox" aria-label={t("chat.network")}>{networks.map(n => <button aria-selected={draft.networkId === n.sourceId} disabled={n.status !== "READY"} key={n.sourceId} onClick={() => { patchDraft({ networkId: n.sourceId });setPicker(null); }} role="option" type="button"><span>{n.displayName}<small>{n.activeModel.id} · {n.status}</small></span></button>)}</div><p>{t("chat.networkHint")}</p>{onSettings === undefined ? null : <button onClick={onSettings} type="button"><GearSixIcon />{t("chat.settings")}</button>}</PickerButton>
            <PickerButton name={t("chat.partner")} label={selectedPartner?.displayName ?? (partnerReady ? "joi" : t("chat.partner"))} icon={<RobotIcon />} open={picker === "partner"} onToggle={() => toggle("partner")}><div role="listbox" aria-label={t("chat.partner")}><button aria-selected={draft.partnerId === "joi-chat"} onClick={() => { patchDraft({ partnerId: "joi-chat",skills: [] });setPicker(null); }} role="option" type="button">joi<small>Pi</small></button>{partners.map(p => <button aria-selected={draft.partnerId === p.partnerId} key={p.partnerId} onClick={() => { patchDraft({ partnerId: p.partnerId,skills: p.skills });setPicker(null); }} role="option" type="button">{p.displayName}<small>{p.engine}</small></button>)}</div></PickerButton>
            <PickerButton name={t("chat.skills")} label={<>{t("chat.skills")}{draft.skills.length > 0 ? ` · ${String(draft.skills.length)}` : ""}</>} icon={<SparkleIcon />} disabled={!partnerReady} open={picker === "skills"} onToggle={() => toggle("skills")}>
              {skillOptions === undefined ? <p role="status">{t("home.loading")}</p> : skillOptions === null ? <p>{t("chat.error")}</p> : skillOptions.length === 0 ? <p>{t("chat.noSkills")}</p> : skillOptions.map(s => <label key={s.id}><input checked={draft.skills.includes(s.id)} onChange={() => patchDraft({ skills: draft.skills.includes(s.id) ? draft.skills.filter(id => id !== s.id) : [...draft.skills,s.id] })} type="checkbox" />{s.displayName}</label>)}</PickerButton>
            {native ? null : <PickerButton name={t("chat.extensions")} label={`${t("chat.extensions")} · ${String((draft.subagentsEnabled === false ? 0 : 1) + (draft.piExtensions?.length ?? 0))}`} icon={<PuzzlePieceIcon />} open={picker === "extensions"} onToggle={() => toggle("extensions")}>
              <div className="chat-extension-list">
                <label><span>{t("chat.subagents")}</span><input aria-label={t("chat.subagents")} checked={draft.subagentsEnabled ?? true} onChange={() => patchDraft({ subagentsEnabled: !(draft.subagentsEnabled ?? true) })} role="switch" type="checkbox" /></label>
                {CONVERSATION_PI_EXTENSIONS.map(id => <label key={id}><span>{extensionLabels[id]}</span><input aria-label={extensionLabels[id]} checked={draft.piExtensions?.includes(id) ?? false} onChange={() => patchDraft({ piExtensions: CONVERSATION_PI_EXTENSIONS.filter(value => value === id ? !draft.piExtensions?.includes(id) : draft.piExtensions?.includes(value)) })} role="switch" type="checkbox" /></label>)}
              </div>
            </PickerButton>}
            {onSettings === undefined ? null : <button aria-label={t("chat.settings")} className="chat-settings-button" onClick={onSettings} title="Ctrl / ⌘ + ," type="button"><GearSixIcon /></button>}
            {host && <button className="direct-task-toggle" type="button" onClick={existingId?host.onNew:host.onBack}>
              {existingId ? <><PlusIcon/>{t("desk.newTask")}</> : t("desk.returnChat")}
            </button>}
            {busy ? <button aria-label={t("chat.stop")} className="chat-send is-stop" disabled={stopping || submitting} onClick={() => void stop()} type="button"><span aria-hidden="true" className="chat-stop-ring" /><StopIcon aria-hidden="true" weight="fill" /></button> : null}
            <button aria-label={t("chat.send")} className="chat-send" disabled={!canSend} type="submit"><ArrowUpIcon weight="bold" /></button>
          </div></form><input hidden multiple onChange={e => void upload(e.target.files)} ref={fileInput} type="file" />
        <div className="chat-composer-footnote"><span>{t("chat.shortcut")}</span>{native || networks.length === 0 ? <span>{native ? t("chat.nativeNetwork") : t("chat.noNetwork")}</span> : null}</div>
      </div>
    </section>
    <WorkspaceResizeHandle enabled={workspaceVisible} historyOpen={historyOpen} layout={layout} />
    {host || !api.desktop || conversation === null ? null : <ConversationWorkspace api={api} conversation={conversation} workbenchId={draft.workbenchId} workbenchName={selectedWorkbench?.name ?? ""} />}
  </div>;
}
