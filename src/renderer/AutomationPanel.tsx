import { PencilSimpleIcon,TrashIcon } from "@phosphor-icons/react";
import type { ChatGroup } from "../shared/desktop-chat";
import {Blank,GroupFace} from "./ChatIdentity";
import { currentLocale, noticeMessage, t, useI18n, useNotice } from "./i18n";
import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";

import type { AutomationDto, AutomationPreviewDto, UpdateAutomationInput } from "../shared/automation";
import type { JoiHomeFeedDto, WorkbenchDto } from "../shared/joi";
import { ApiError, type DigitalLifeApi } from "./api";
import { AutomationScheduleEditor } from "./AutomationScheduleEditor";
import { buildSchedule, scheduleDraft, scheduleSummary } from "./automation-schedule";
import { goalTabTitle, scheduleGoals, taskList, type DeskData, type ScheduleGoal } from "./desktop-tasks";
import { applyHistoryOrder } from "./useConversationHistoryOrder";

// Recent runs are history, not the Routine's current state: keep them folded so
// the list stays scannable, and let the summary carry the latest outcome.
function AutomationRuns({ item, onOpenJoi }: { item: AutomationDto; onOpenJoi: (() => void) | undefined }) {
  useI18n();
  const recent = item.runs.slice(-10);
  const latest = recent.at(-1);
  if (latest === undefined) return null;
  return <details className="automation-runs">
    <summary><span>{t("automation.activity")}</span><small>{String(recent.length)}  {t("automation.runsLast")} {latest.status}</small></summary>
    {recent.map((run) => <small key={run.runId}>{run.status} · {new Date(run.occurrenceAt).toLocaleString(currentLocale())}  {t("automation.merged")} {run.mergeCount}{run.reasonCode === undefined ? "" : ` · ${run.reasonCode}`}{run.inputId === undefined || onOpenJoi === undefined ? null : <button className="button quiet automation-goal-link" onClick={onOpenJoi} type="button">{t("automation.viewJoiGoal")}</button>}</small>)}
  </details>;
}

function formText(form: FormData, key: string, fallback = ""): string {
  const value = form.get(key);
  return typeof value === "string" ? value : fallback;
}

function continuationGoalId(item: AutomationDto): string {
  return item.target.kind === "GOAL_CONTINUATION" ? item.target.goalId : "";
}

export function AutomationPanel({ api, initialGoalId, initialGroupId, onOpenJoi, groupList, goalList, taskOrder, fallbackData, onGoalBound }: {
  api: DigitalLifeApi;
  groupList?: ChatGroup[];
  goalList?: ScheduleGoal[] | undefined;
  taskOrder?: Record<string, string[]>;
  fallbackData?: DeskData | null;
  initialGroupId?: string;
  initialGoalId?: string;
  onOpenJoi?: () => void;
  onGoalBound?: () => void;
}) {
  useI18n();
  const desktop = groupList !== undefined;
  const [expanded,expand]=useState("");
  const [items, setItems] = useState<AutomationDto[]>([]);
  const [listReady, setListReady] = useState(false);
  const needsGoals = goalList === undefined;
  const [readFailed, setReadFailed] = useState(false);
  const revision = useRef<symbol | null>(null);
  const listRevision = useRef<symbol | null>(null);
  const [workbenches, setWorkbenches] = useState<WorkbenchDto[]>();
  const [groupChoice, chooseGroup] = useState(initialGroupId);
  const [loadedFeed, setLoadedFeed] = useState<JoiHomeFeedDto>();
  const goalsReady = goalList !== undefined || loadedFeed !== undefined;
  const goals = useMemo(() => {
    if (goalList) return goalList;
    if (!loadedFeed) return [];
    if (fallbackData) return scheduleGoals(taskList({ ...fallbackData, feed: loadedFeed }));
    return loadedFeed.goals.filter(goal => !goal.archivedAt).map(goal => ({
      goalId: goal.goalId, workbench: goal.workbench,
      title: goalTabTitle(goal),
    }));
  }, [goalList, loadedFeed, fallbackData]);
  const goalTitles = useMemo(() => new Map(goals.map(goal => [goal.goalId, goal.title])), [goals]);
  const groupsById = useMemo(() => new Map(groupList?.map(group => [group.workbenchId, group])), [groupList]);
  const [selected, setSelected] = useState<string | null>(null);
  const [goalChoice, setTargetGoalId] = useState(initialGoalId);
  const [schedule, setSchedule] = useState(() => scheduleDraft());
  const [schedulePreview, setSchedulePreview] = useState<{ key: string; value: AutomationPreviewDto } | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<{ routineId?: string } | null>(null);
  const [editorOpener, setEditorOpener] = useState<HTMLElement | null>(null);
  const [formOpen, setFormOpen] = useState(initialGoalId !== undefined);
  const [editorKey, setEditorKey] = useState(0);
  const scrollToEditor = useCallback((form: HTMLFormElement | null) => {
    if (editorKey > 0) form?.scrollIntoView({ block: "start" });
  }, [editorKey]);
  const destinations = groupList?.length ? groupList.filter(group => !group.archived) : workbenches ?? [];
  const [notice, setNotice] = useNotice();
  const [prompt, setPrompt] = useState<string | null | undefined>("");
  const promptRequest = useRef<symbol | null>(null);
  const selectedItem = items.find((item) => item.routineId === selected);
  // Only an untouched independent schedule can retain its original target.
  const keepIndependent = selectedItem?.target.kind === "NEW_GOAL" && goalChoice === undefined;
  const targetGoalId = goalChoice ?? (selectedItem ? continuationGoalId(selectedItem) : "");
  const destinationId = groupChoice ?? selectedItem?.workbenchId ?? goals.find(goal => goal.goalId === targetGoalId)?.workbench.workbenchId ?? "";
  const choices = applyHistoryOrder(
    goals.filter(goal => goal.workbench.workbenchId === destinationId),
    taskOrder?.[destinationId], goal => "goal:" + goal.goalId, "first",
  );
  const defaultAvailable = goalsReady && !!destinationId && (
    (choices.length === 0 && !targetGoalId) ||
    (selectedItem?.target.kind === "DEFAULT_CONTINUATION" && destinationId === selectedItem.workbenchId)
  );
  const useDefault = defaultAvailable && !targetGoalId && !keepIndependent;
  const hasGoal = choices.some(goal => goal.goalId === targetGoalId);
  const targetReady = !!destinationId && (keepIndependent || useDefault || hasGoal || (
    selectedItem?.target.kind === "GOAL_CONTINUATION" && selectedItem.target.goalId === targetGoalId
  ));
  const selectedBusy = selectedItem?.runs.some((run) => run.status === "PENDING" || run.status === "RUNNING" || run.status === "BLOCKED") ?? false;

  const readPrompt = async (routineId: string) => {
    const request = Symbol();
    promptRequest.current = request;
    setPrompt(undefined);
    try {
      const result = await api.revealAutomationPrompt(routineId);
      if (promptRequest.current === request) setPrompt(result.prompt);
    } catch {
      if (promptRequest.current === request) setPrompt(null);
    }
  };

  const closeEditor = () => {
    promptRequest.current = null;
    setPrompt("");
    setFormOpen(false);
    setSelected(null);
    setDirty(false);
    setPendingSwitch(null);
    setTimeout(() => editorOpener?.focus(), 0);
  };

  const openEditor = (item?: AutomationDto) => {
    promptRequest.current = null;
    if (item?.promptConfigured) void readPrompt(item.routineId);
    else setPrompt("");
    setEditorKey(key => key + 1);
    chooseGroup(undefined);
    setEditorOpener(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setDirty(false);
    setSchedule(scheduleDraft(item));
    setSchedulePreview(null);
    setTargetGoalId(undefined);
    setSelected(item?.routineId ?? null);
    setFormOpen(true);
  };

  const requestEditor = (item?: AutomationDto) => {
    if (saving) return;
    if (formOpen && dirty) { setPendingSwitch(item ? { routineId: item.routineId } : {}); return; }
    openEditor(item);
  };

  const discardChanges = () => {
    if (!pendingSwitch) return;
    setPendingSwitch(null);
    const item = items.find(entry => entry.routineId === pendingSwitch.routineId);
    if (pendingSwitch.routineId && !item) closeEditor();
    else openEditor(item);
  };

  const load = useCallback(async () => {
    const version = Symbol();
    listRevision.current = version;
    try {
      const routines = await api.listAutomations();
      if (version !== listRevision.current) return;
      setItems(routines.items);
      setListReady(true);
    } catch (error) {
      if (version !== listRevision.current) return;
      if (!desktop) throw error;
      setReadFailed(true);
    }
  }, [api, desktop]);

  // A scheduled first run can bind while this editor is open. The desktop feed signals a new task.
  const previousGoals = useRef<ReadonlyMap<string, string> | undefined>(undefined);
  useEffect(() => {
    const previous = previousGoals.current;
    previousGoals.current = goalTitles;
    if (!previous || previous === goalTitles || !goalList) return;
    const pending = new Set(items.filter(item => item.target.kind === "DEFAULT_CONTINUATION").map(item => item.workbenchId));
    if (pending.size && goalList.some(goal => !previous.has(goal.goalId) && pending.has(goal.workbench.workbenchId))) void load();
  }, [goalList, goalTitles, items, load]);

  const read = useCallback(() => {
    const version = Symbol();
    revision.current = version;
    setReadFailed(false);
    // The list can be read and operated independently of slow editor lookups.
    void Promise.all([
      load(),
      api.listWorkbenches().then(contexts => {
        if (version === revision.current) setWorkbenches(contexts.items);
      }),
      needsGoals && api.joiHomeFeed().then(feed => {
        if (version === revision.current) setLoadedFeed(feed);
      }),
    ]).catch(() => {
      if (version !== revision.current) return;
      setReadFailed(true);
      if (!desktop) setNotice(noticeMessage("automation.couldNotLoadScheduledTasks"));
    });
  }, [api, desktop, load, needsGoals, setNotice]);
  useEffect(() => {
    const timer = setTimeout(read, 0);
    return () => { clearTimeout(timer); revision.current = null; listRevision.current = null; };
  }, [read]);

  const save = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !targetReady || (selected !== null && !selectedItem)) return;
    const built = buildSchedule(schedule, selectedItem?.createdAt);
    if (built.input === undefined) {
      event.currentTarget.querySelector<HTMLElement>(`[data-schedule-field="${built.errors[0]?.field ?? "mode"}"]`)?.focus();
      return;
    }
    const initialPlan = selectedItem === undefined ? undefined : buildSchedule(scheduleDraft(selectedItem), selectedItem.createdAt).input;
    if (schedulePreview?.key === JSON.stringify(built.input) && schedulePreview.value.status === "EMPTY" && JSON.stringify(built.input) !== JSON.stringify(initialPlan)) {
      setNotice(noticeMessage("automation.previewEmpty"));
      return;
    }
    const form = new FormData(event.currentTarget);
    const promptValue = formText(form, "prompt");
    setSaving(true);
    try {
      const needsResolution = built.input.localAt !== undefined || built.input.localDtStart !== undefined;
      let frequency = needsResolution ? (await api.previewAutomation(built.input)).frequency : built.input.frequency;
      const old = selectedItem?.frequency;
      if (old?.kind === "cycle" && frequency.kind === "calendar" && frequency.unit === old.unit && frequency.daySchedule.kind === "times"
        && frequency.daySchedule.times.length === 1 && frequency.daySchedule.times[0] === old.localTime
        && JSON.stringify(frequency.daysOfWeek) === JSON.stringify(old.daysOfWeek) && JSON.stringify(frequency.daysOfMonth) === JSON.stringify(old.daysOfMonth)) frequency = old;
      const common = {
        frequency,
        name: formText(form, "name"),
        ...(built.input.from === undefined ? {} : { from: built.input.from }),
        ...(built.input.to === undefined ? {} : { to: built.input.to }),
      };
      const continuation = useDefault
        ? { target: { kind: "DEFAULT_CONTINUATION" as const }, workbenchId: destinationId }
        : { target: { kind: "GOAL_CONTINUATION" as const, goalId: targetGoalId } };
      if (selected === null) {
        await api.createAutomation({ ...common, prompt: promptValue, ...continuation });
      } else {
        const update: UpdateAutomationInput = {
          scheduleVersion: 2,
          ...common,
          from: built.input.from ?? null,
          to: built.input.to ?? null,
          ...(promptValue && promptValue !== prompt ? { prompt: promptValue } : {}),
          ...(keepIndependent ? {} : continuation),
        };
        await api.updateAutomation(selected, update);
      }
      closeEditor();
      await load();
      setNotice(noticeMessage("automation.scheduledTaskSaved"));
    } catch (error) {
      setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("automation.scheduledTaskCouldNotBeSaved"));
    } finally { setSaving(false); }
  };

  const toggle = async (item: AutomationDto) => {
    try { await api.updateAutomation(item.routineId, { enabled: !item.enabled }); await load(); }
    catch { setNotice(noticeMessage("automation.scheduledTaskStatusCouldNotBeUpdated")); }
  };
  const runNow = async (item: AutomationDto) => {
    try {
      const updated = await api.runAutomationNow(item.routineId);
      if (item.target.kind === "DEFAULT_CONTINUATION" && updated.target.kind === "GOAL_CONTINUATION") {
        setItems(current => current.map(entry => entry.routineId === item.routineId ? updated : entry));
        if (needsGoals) read();
        else onGoalBound?.();
      } else await load();
      setNotice(item.target.kind === "GOAL_CONTINUATION" ? noticeMessage("automation.triggeredItWillWaitUntilTheCurrentTaskFinishes") : noticeMessage("automation.addedToTheJoiGoalQueue"));
    }
    catch { setNotice(noticeMessage("automation.scheduledTaskCouldNotBeStarted")); }
  };
  const remove = async (item: AutomationDto) => {
    if (!window.confirm(t("automation.deletingWillNotCancelInputsAlreadyInTheJoi"))) return;
    try { await api.deleteAutomation(item.routineId); if (item.routineId === selected) closeEditor(); await load(); }
    catch { setNotice(noticeMessage("automation.scheduledTaskCouldNotBeDeleted")); }
  };

  const editor = formOpen ? <form className="automation-editor" ref={scrollToEditor} key={editorKey} aria-busy={saving} onChange={() => setDirty(true)} onSubmit={(event) => void save(event)}>
      <fieldset className="automation-editor-fields" disabled={saving}>
      <section aria-label={t("automation.taskContent")} className="automation-form-section automation-task-content">
      <h2>{t("automation.taskContent")}</h2>
      <label>{t("desk.groups")}
        <select value={destinationId} name="workbenchId" required disabled={selectedBusy}
          onChange={event => { chooseGroup(event.target.value); setTargetGoalId(""); }}>
          <option value="" disabled>{t("desk.choose")}</option>
          {destinationId && !destinations.some(item => item.workbenchId === destinationId) && (
            <option value={destinationId}>{groupsById.get(destinationId)?.name ?? t(workbenches || readFailed ? "desk.unknown" : "desk.loading")}</option>
          )}
          {destinations.map(group => <option key={group.workbenchId} value={group.workbenchId}>{group.name}</option>)}
        </select>
      </label>
      <label>{t("automation.linkedTask")}
        <select name="targetGoalId" value={keepIndependent && defaultAvailable ? "unlinked" : targetGoalId}
          required={!defaultAvailable && !keepIndependent}
          disabled={selectedBusy || !destinationId || !goalsReady || (useDefault && choices.length === 0)}
          onChange={event => setTargetGoalId(event.target.value)}>
          {keepIndependent && <option value={defaultAvailable ? "unlinked" : ""} disabled hidden>{t("automation.unlinked")}</option>}
          {(!keepIndependent || defaultAvailable) && <option value="" disabled={!defaultAvailable}>{t(!destinationId ? "automation.chooseGroupFirst"
            : !goalsReady ? (readFailed ? "desk.unknown" : "desk.loading")
            : defaultAvailable ? "automation.defaultTask" : "automation.chooseATaskCard")}</option>}
          {targetGoalId && !hasGoal && <option value={targetGoalId}>{t(goalsReady ? "automation.removedTask" : readFailed ? "desk.unknown" : "desk.loading")}</option>}
          {choices.map(goal => <option key={goal.goalId} value={goal.goalId}>{goal.title}</option>)}
        </select>
      </label>
      {workbenches && !destinations.length && !destinationId && <p className="field-hint">{t("automation.noGroups")}</p>}
      {keepIndependent && <p className="field-hint">{t(selectedBusy ? "automation.linkAfterRun" : "automation.unlinkedHint")}</p>}
      {useDefault && <p className="field-hint">{t("automation.defaultTaskHint")}</p>}
      {targetGoalId && <p className="field-hint">{t("automation.runningTasksContinueAfterTheyFinishMissedTriggersAre")}</p>}
      <label>{t("automation.name")}<input defaultValue={selectedItem?.name ?? ""} name="name" required /></label>
      <label>{t(keepIndependent ? "automation.prompt" : "automation.continuationInstructions")}
        <textarea key={prompt == null ? "pending" : "ready"} disabled={prompt == null} aria-busy={prompt === undefined}
          defaultValue={prompt ?? ""} name="prompt" required={prompt != null}
          placeholder={prompt === undefined ? t("desk.loading") : prompt === null ? "" :
            t(keepIndependent ? "automation.whatShouldThisTaskDoWhenTheTimeComes" : "automation.whatShouldJoiDoNextWithThisTaskWhen")} />
      </label>
      {prompt === null && selected && <p role="alert" className="field-hint">
        {t("automation.thePromptCouldNotBeLoaded")}
        <button type="button" className="button quiet" onClick={() => void readPrompt(selected)}>{t("desk.retry")}</button>
      </p>}
      </section>
      <AutomationScheduleEditor api={api} draft={schedule} item={selectedItem} onChange={setSchedule} onDirty={() => setDirty(true)} onPreview={setSchedulePreview} />
      <div className="row-actions"><button className="button primary" disabled={saving || !targetReady || schedule.mode === "unsupported"} type="submit">{saving ? t("automation.savePending") : t("common.save")}</button><button className="button ghost" disabled={saving} onClick={closeEditor} type="button">{t("common.cancel")}</button></div>
      </fieldset>
    </form> : null;

  const targetSummary = (item: AutomationDto) => {
    if (item.target.kind === "NEW_GOAL") return t("automation.unlinked");
    if (item.target.kind === "DEFAULT_CONTINUATION") return t("automation.firstRunPending");
    const title = goalTitles.get(item.target.goalId);
    if (title) return t("automation.continueValue", { p0: title });
    return t(goalsReady || readFailed ? "automation.continueAnExistingTask" : "desk.loading");
  };

  const groups = [
    { key: "enabled", title: t("home.running"), items: items.filter((item) => item.enabled) },
    { key: "paused", title: t("status.paused"), items: items.filter((item) => !item.enabled) },
  ];

  if(groupList){
    return <section className="page page-section desk-routines">
      <h1>{t("common.scheduledTasks")}</h1>
      <div className="line"><h2 className="grow">{t("desk.runsLocally")}</h2>
        <button type="button" className="pill primary" onClick={()=>requestEditor()}>{t("automation.newScheduledTask")}</button>
      </div>
      {notice && <div className="notice" role="status">{notice}</div>}
      {readFailed && <div className="notice" role="alert">{t("automation.couldNotLoadScheduledTasks")}
        <button type="button" className="pill" onClick={read}>{t("desk.retry")}</button>
      </div>}
      {pendingSwitch && <div className="notice" role="alert"><p>{t("automation.unsavedChanges")}</p><div className="actions">
        <button className="pill" onClick={()=>setPendingSwitch(null)} type="button">{t("automation.continueEditing")}</button>
        <button className="pill danger" onClick={discardChanges} type="button">{t("automation.discardChanges")}</button>
      </div></div>}
      {formOpen && <div className="desk-native desk-editor">{editor}</div>}
      {!listReady && !formOpen && !readFailed && <p role="status">{t("desk.loading")}</p>}
      {listReady && !items.length && !formOpen && <Blank title={t("automation.noScheduledTasksYet")} hint={t("desk.scheduleHint")} />}
      {groups.flatMap(bucket=>bucket.items).map(item=>{
        const group=groupsById.get(item.workbenchId);
        const open=expanded===item.routineId;
        return <article className="scheduled-item" key={item.routineId}>
          <div className="line">
            <button type="button" className="row grow" aria-expanded={open} title={t("desk.reviewTask")} onClick={()=>expand(open?"":item.routineId)}>
              <GroupFace ids={group?.partnerIds??[]} size={36}/><span className="grow"><strong>{item.name}</strong><small>
                {[group?.name,scheduleSummary(item.frequency),targetSummary(item)].filter(Boolean).join(" · ")}
              </small></span>
            </button>
            <button type="button" className="pill" onClick={()=>void toggle(item)}>{item.enabled?t("common.pause"):t("common.resume")}</button>
            <button type="button" className="icon" aria-expanded={formOpen && selected===item.routineId} title={t("common.edit")} aria-label={t("common.edit")} onClick={()=>requestEditor(item)}><PencilSimpleIcon/></button>
            <button type="button" className="icon" title={t("common.delete")} aria-label={t("common.delete")} onClick={()=>void remove(item)}><TrashIcon/></button>
          </div>
          {open&&<div className="run-more">
            <p>{item.promptConfigured ? t("automation.promptConfigured") : t("automation.promptMissing")} · {item.nextRunAt ? t("automation.nextValue",{p0:new Date(item.nextRunAt).toLocaleString(currentLocale())}) : t("automation.noNextRun")}</p>
            <div className="actions">
              <button type="button" className="pill" onClick={()=>void runNow(item)}>{t("common.runNow")}</button>
            </div>
            <div className="desk-native"><AutomationRuns item={item} onOpenJoi={onOpenJoi}/></div>
          </div>}
        </article>;
      })}
    </section>;
  }
  return <section className="page-section automation-page">
    <header className="page-title-row"><div><p className="eyebrow">{t("automation.keepWorkMoving")}</p><h1>{t("common.scheduledTasks")}</h1><p>{t("automation.scheduleIntro")}</p></div><button className="button primary" onClick={() => requestEditor()} type="button">{t("automation.newScheduledTask")}</button></header>
    {notice === null ? null : <div className="inline-notice info" role="status">{notice}</div>}
    {pendingSwitch === null ? null : <div className="inline-notice info" role="alert"><p>{t("automation.unsavedChanges")}</p><div className="row-actions"><button className="button quiet" onClick={() => setPendingSwitch(null)} type="button">{t("automation.continueEditing")}</button><button className="button danger" onClick={discardChanges} type="button">{t("automation.discardChanges")}</button></div></div>}
    {selected === null ? editor : null}
    <div className="automation-list">{items.length === 0 ? <p className="empty-line">{t("automation.noScheduledTasksYet")}</p> : groups.filter((group) => group.items.length > 0).map((group) => <section aria-label={group.title} className="automation-group" key={group.key}>
      <h2>{group.title}</h2>
      {group.items.map((item) => <article className="automation-row" key={item.routineId}>
        {selected === item.routineId ? editor : null}
        <div className="automation-row-info"><strong>{item.name}</strong><small>{targetSummary(item)} · {item.lifecycle} · {item.nextRunAt === undefined ? t("automation.noNextRun") : t("automation.nextValue", { p0: new Date(item.nextRunAt).toLocaleString(currentLocale()) })}</small><p className="automation-plan-summary">{scheduleSummary(item.frequency)}</p><span>{item.promptConfigured ? t("automation.promptConfigured") : t("automation.promptMissing")}</span><AutomationRuns item={item} onOpenJoi={onOpenJoi} /></div>
        <div className="row-actions"><button aria-expanded={formOpen && selected === item.routineId} className="button quiet" onClick={() => requestEditor(item)} type="button">{t("common.edit")}</button><button className="button quiet" onClick={() => void toggle(item)} type="button">{item.enabled ? t("common.pause") : t("common.resume")}</button><button className="button quiet" onClick={() => void runNow(item)} type="button">{t("common.runNow")}</button><button className="button danger" onClick={() => void remove(item)} type="button">{t("common.delete")}</button></div>
      </article>)}
    </section>)}</div>
  </section>;
}
