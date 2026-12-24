import { PencilSimpleIcon,TrashIcon } from "@phosphor-icons/react";
import type { ChatGroup } from "../shared/desktop-chat";
import {Blank,GroupFace} from "./ChatIdentity";
import { currentLocale, noticeMessage, t, useI18n, useNotice } from "./i18n";
import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";

import type { AutomationDto, AutomationPreviewDto, CreateAutomationInput, UpdateAutomationInput } from "../shared/automation";
import type { JoiGoalCardDto, PartnerDto, WorkbenchDto } from "../shared/joi";
import { ApiError, type DigitalLifeApi } from "./api";
import { AutomationScheduleEditor } from "./AutomationScheduleEditor";
import { buildSchedule, scheduleDraft, scheduleSummary } from "./automation-schedule";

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

export function AutomationPanel({ api, initialGoalId, initialGroup, onOpenJoi, groupList, goalList }: {
  api: DigitalLifeApi;
  groupList?: ChatGroup[];
  goalList?: JoiGoalCardDto[] | undefined;
  initialGroup?: ChatGroup;
  initialGoalId?: string;
  onOpenJoi?: () => void;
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
  const [partners, setPartners] = useState<PartnerDto[]>();
  const [groupChoice, chooseGroup] = useState<string>();
  const [partnerChoice, choosePartner] = useState<string>();
  const [loadedGoals, setLoadedGoals] = useState<JoiGoalCardDto[]>();
  const goalsReady = goalList !== undefined || loadedGoals !== undefined;
  const goals = useMemo(() => goalList ?? loadedGoals ?? [], [goalList, loadedGoals]);
  const goalTitles = useMemo(() => new Map(goals.map(goal => [goal.goalId, goal.title])), [goals]);
  const groupsById = useMemo(() => new Map(groupList?.map(group => [group.workbenchId, group])), [groupList]);
  const [selected, setSelected] = useState<string | null>(null);
  const [targetKind, setTargetKind] = useState<"NEW_GOAL" | "GOAL_CONTINUATION">(
    initialGoalId === undefined ? "NEW_GOAL" : "GOAL_CONTINUATION",
  );
  const [targetGoalId, setTargetGoalId] = useState(initialGoalId ?? "");
  const [schedule, setSchedule] = useState(() => scheduleDraft());
  const [schedulePreview, setSchedulePreview] = useState<{ key: string; value: AutomationPreviewDto } | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<(() => void) | null>(null);
  const [editorOpener, setEditorOpener] = useState<HTMLElement | null>(null);
  const [formOpen, setFormOpen] = useState(initialGroup !== undefined || initialGoalId !== undefined);
  const [groupPreset, setGroupPreset] = useState(initialGroup);
  const destinations = groupPreset
    ? [groupPreset, ...(workbenches ?? []).filter(item => item.workbenchId !== groupPreset.workbenchId)]
    : workbenches ?? [];
  const [notice, setNotice] = useNotice();
  const [prompt, setPrompt] = useState<Record<string, string>>({});
  const selectedItem = items.find((item) => item.routineId === selected);
  const destinationId = groupChoice ?? selectedItem?.workbenchId ?? destinations[0]?.workbenchId ?? "";
  const preferredId = partnerChoice ?? selectedItem?.preferredPartnerId ?? "";
  const selectedBusy = selectedItem?.runs.some((run) => run.status === "PENDING" || run.status === "RUNNING" || run.status === "BLOCKED") ?? false;

  const openNewEditor = () => {
    setGroupPreset(undefined);
    chooseGroup(undefined);
    choosePartner(undefined);
    setEditorOpener(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setDirty(false);
    setSelected(null);
    setTargetKind("NEW_GOAL");
    setTargetGoalId("");
    setSchedule(scheduleDraft());
    setSchedulePreview(null);
    setFormOpen(true);
  };

  const closeEditor = () => {
    setFormOpen(false);
    setSelected(null);
    setDirty(false);
    setPendingSwitch(null);
    setTimeout(() => editorOpener?.focus(), 0);
  };

  const openExistingEditor = (item: AutomationDto) => {
    setGroupPreset(undefined);
    chooseGroup(undefined);
    choosePartner(undefined);
    setEditorOpener(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setDirty(false);
    setSchedule(scheduleDraft(item));
    setSchedulePreview(null);
    setTargetKind(item.target.kind);
    setTargetGoalId(continuationGoalId(item));
    setSelected(item.routineId);
    setFormOpen(true);
  };

  const requestEditor = (action: () => void) => {
    if (saving) return;
    if (formOpen && dirty) { setPendingSwitch(() => action); return; }
    action();
  };

  const revealPrompt = async (item: AutomationDto) => {
    try {
      const value = await api.revealAutomationPrompt(item.routineId);
      setPrompt((current) => ({ ...current, [item.routineId]: value.prompt }));
      openExistingEditor(item);
      setNotice(noticeMessage("automation.thePromptIsNowVisibleInTheEditor"));
    } catch { setNotice(noticeMessage("automation.thePromptCouldNotBeLoaded")); }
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
      api.listPartners().then(available => {
        if (version === revision.current) setPartners(available.items.filter(partner => partner.status === "ACTIVE"));
      }),
      needsGoals && api.joiHomeFeed().then(feed => {
        if (version === revision.current) setLoadedGoals(feed.goals);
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
    if (saving) return;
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
    const partnerId = formText(form, "preferredPartnerId");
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
      const target = targetKind === "GOAL_CONTINUATION"
        ? { goalId: targetGoalId, kind: "GOAL_CONTINUATION" as const }
        : { kind: "NEW_GOAL" as const };
      if (selected === null) {
        const create: CreateAutomationInput = target.kind === "GOAL_CONTINUATION"
          ? { ...common, prompt: promptValue, target }
          : { ...common, prompt: promptValue, target, workbenchId: formText(form, "workbenchId"), ...(partnerId === "" ? {} : { preferredPartnerId: partnerId }) };
        await api.createAutomation(create);
      }
      else {
        const update: UpdateAutomationInput = {
          scheduleVersion: 2,
          ...common,
          from: built.input.from ?? null,
          to: built.input.to ?? null,
          target,
          ...(promptValue === "" ? {} : { prompt: promptValue }),
          ...(target.kind === "GOAL_CONTINUATION" ? {} : {
            preferredPartnerId: partnerId === "" ? null : partnerId,
            workbenchId: formText(form, "workbenchId"),
          }),
        };
        await api.updateAutomation(selected, update);
      }
      setFormOpen(false);
      setSelected(null);
      setDirty(false);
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
    try { await api.runAutomationNow(item.routineId); await load(); setNotice(item.target.kind === "GOAL_CONTINUATION" ? noticeMessage("automation.triggeredItWillWaitUntilTheCurrentTaskFinishes") : noticeMessage("automation.addedToTheJoiGoalQueue")); }
    catch { setNotice(noticeMessage("automation.scheduledTaskCouldNotBeStarted")); }
  };
  const remove = async (item: AutomationDto) => {
    if (!window.confirm(t("automation.deletingWillNotCancelInputsAlreadyInTheJoi"))) return;
    try { await api.deleteAutomation(item.routineId); await load(); }
    catch { setNotice(noticeMessage("automation.scheduledTaskCouldNotBeDeleted")); }
  };

  const editor = formOpen ? <form className="automation-editor" key={selected ?? "new"} aria-busy={saving} onChange={() => setDirty(true)} onSubmit={(event) => void save(event)}>
      <fieldset className="automation-editor-fields" disabled={saving}>
      <section aria-label={t("automation.taskContent")} className="automation-form-section automation-task-content">
      <h2>{t("automation.taskContent")}</h2>
      <label>{t("automation.taskType")}<select disabled={selectedBusy} name="targetKind" onChange={(event) => setTargetKind(event.target.value as "NEW_GOAL" | "GOAL_CONTINUATION")} value={targetKind}><option value="NEW_GOAL">{t("automation.createANewTask")}</option><option value="GOAL_CONTINUATION">{t("automation.continueAnExistingTask")}</option></select></label>
      {targetKind === "GOAL_CONTINUATION" ? <>
        <label>{t("automation.linkedTask")}
          <select disabled={selectedBusy} name="targetGoalId" onChange={event => setTargetGoalId(event.target.value)} required value={targetGoalId}>
            <option value="">{t("automation.chooseATaskCard")}</option>
            {targetGoalId && !goalsReady && <option value={targetGoalId}>{t(readFailed ? "desk.unknown" : "desk.loading")}</option>}
            {goals.map(goal => <option key={goal.goalId} value={goal.goalId}>{goal.title}</option>)}
          </select>
        </label>
        <p className="field-hint">{t("automation.runningTasksContinueAfterTheyFinishMissedTriggersAre")}</p>
      </> : null}
      <label>{t("automation.name")}<input defaultValue={selectedItem?.name ?? ""} name="name" required /></label>
      <label>{targetKind === "GOAL_CONTINUATION" ? t("automation.continuationInstructions") : t("automation.prompt")}<textarea defaultValue={selected === null ? "" : prompt[selected] ?? ""} name="prompt" placeholder={selected === null ? (targetKind === "GOAL_CONTINUATION" ? t("automation.whatShouldJoiDoNextWithThisTaskWhen") : t("automation.whatShouldThisTaskDoWhenTheTimeComes")) : t("automation.leaveBlankToKeepTheSavedPrompt")} required={selected === null} /></label>
      {targetKind === "NEW_GOAL" ? <>
        <label>{groupList ? t("desk.groups") : "Workbench"}
          <select value={destinationId} onChange={event => chooseGroup(event.target.value)} name="workbenchId" required>
            {destinationId && !destinations.some(item => item.workbenchId === destinationId) && (
              <option value={destinationId}>{groupsById.get(destinationId)?.name ?? t(workbenches || readFailed ? "desk.unknown" : "desk.loading")}</option>
            )}
            {destinations.map(workbench => <option key={workbench.workbenchId} value={workbench.workbenchId}>
              {groupsById.get(workbench.workbenchId)?.name ?? workbench.name}
            </option>)}
          </select>
        </label>
        <label>{t("automation.preferredPartner")}
          <select value={preferredId} onChange={event => choosePartner(event.target.value)} name="preferredPartnerId">
            <option value="">{t("automation.useTheCurrentJoiPolicy")}</option>
            {preferredId && !partners?.some(item => item.partnerId === preferredId) && (
              <option value={preferredId}>{t(partners ? "desk.removedMember" : readFailed ? "desk.unknown" : "desk.loading")}</option>
            )}
            {partners?.map(partner => <option key={partner.partnerId} value={partner.partnerId}>{partner.displayName}</option>)}
          </select>
        </label>
        {groupList && <p className="field-hint">{t("automation.newGroupTaskHint")}</p>}
      </> : null}
      </section>
      <AutomationScheduleEditor api={api} draft={schedule} item={selectedItem} onChange={setSchedule} onDirty={() => setDirty(true)} onPreview={setSchedulePreview} />
      <div className="row-actions"><button className="button primary" disabled={saving || schedule.mode === "unsupported"} type="submit">{saving ? t("automation.savePending") : t("common.save")}</button><button className="button ghost" disabled={saving} onClick={closeEditor} type="button">{t("common.cancel")}</button></div>
      </fieldset>
    </form> : null;

  const groups = [
    { key: "enabled", title: t("home.running"), items: items.filter((item) => item.enabled) },
    { key: "paused", title: t("status.paused"), items: items.filter((item) => !item.enabled) },
  ];

  if(groupList){
    return <section className="page page-section desk-routines">
      <h1>{t("common.scheduledTasks")}</h1>
      <div className="line"><h2 className="grow">{t("desk.runsLocally")}</h2>
        <button type="button" className="pill primary" onClick={()=>requestEditor(openNewEditor)}>{t("automation.newScheduledTask")}</button>
      </div>
      {notice && <div className="notice" role="status">{notice}</div>}
      {readFailed && <div className="notice" role="alert">{t("automation.couldNotLoadScheduledTasks")}
        <button type="button" className="pill" onClick={read}>{t("desk.retry")}</button>
      </div>}
      {pendingSwitch && <div className="notice" role="alert"><p>{t("automation.unsavedChanges")}</p><div className="actions">
        <button className="pill" onClick={()=>setPendingSwitch(null)} type="button">{t("automation.continueEditing")}</button>
        <button className="pill danger" onClick={()=>{const next=pendingSwitch;setPendingSwitch(null);next();}} type="button">{t("automation.discardChanges")}</button>
      </div></div>}
      {formOpen && <div className="desk-native desk-editor">{editor}</div>}
      {!listReady && !formOpen && !readFailed && <p role="status">{t("desk.loading")}</p>}
      {listReady && !items.length && !formOpen && <Blank title={t("automation.noScheduledTasksYet")} hint={t("desk.scheduleHint")} />}
      {groups.flatMap(bucket=>bucket.items).map(item=>{
        const group=groupsById.get(item.workbenchId);
        const open=expanded===item.routineId;
        const context=item.target.kind==="NEW_GOAL" ? t("automation.createANewTask") : t("automation.continueValue",{p0:goalTitles.get(continuationGoalId(item))??t(goalsReady?"automation.removedTask":readFailed?"automation.continueAnExistingTask":"desk.loading")});
        return <article className="scheduled-item" key={item.routineId}>
          <div className="line">
            <button type="button" className="row grow" aria-expanded={open} title={t("desk.reviewTask")} onClick={()=>expand(open?"":item.routineId)}>
              <GroupFace ids={group?.partnerIds??[]} size={36}/><span className="grow"><strong>{item.name}</strong><small>
                {[group?.name,scheduleSummary(item.frequency),context].filter(Boolean).join(" · ")}
              </small></span>
            </button>
            <button type="button" className="pill" onClick={()=>void toggle(item)}>{item.enabled?t("common.pause"):t("common.resume")}</button>
            <button type="button" className="icon" aria-expanded={formOpen && selected===item.routineId} title={t("common.edit")} aria-label={t("common.edit")} onClick={()=>requestEditor(()=>openExistingEditor(item))}><PencilSimpleIcon/></button>
            <button type="button" className="icon" title={t("common.delete")} aria-label={t("common.delete")} onClick={()=>void remove(item)}><TrashIcon/></button>
          </div>
          {open&&<div className="run-more">
            <p>{item.promptConfigured ? t("automation.promptConfigured") : t("automation.promptMissing")} · {item.nextRunAt ? t("automation.nextValue",{p0:new Date(item.nextRunAt).toLocaleString(currentLocale())}) : t("automation.noNextRun")}</p>
            <div className="actions">
              <button type="button" className="pill" onClick={()=>requestEditor(()=>void revealPrompt(item))}>{t("automation.viewPrompt")}</button>
              <button type="button" className="pill" onClick={()=>void runNow(item)}>{t("common.runNow")}</button>
            </div>
            <div className="desk-native"><AutomationRuns item={item} onOpenJoi={onOpenJoi}/></div>
          </div>}
        </article>;
      })}
    </section>;
  }
  return <section className="page-section automation-page">
    <header className="page-title-row"><div><p className="eyebrow">{t("automation.keepWorkMoving")}</p><h1>{t("common.scheduledTasks")}</h1><p>{t("automation.startANewTaskOnScheduleOrContinueAn")}</p></div><button className="button primary" onClick={() => requestEditor(openNewEditor)} type="button">{t("automation.newScheduledTask")}</button></header>
    {notice === null ? null : <div className="inline-notice info" role="status">{notice}</div>}
    {pendingSwitch === null ? null : <div className="inline-notice info" role="alert"><p>{t("automation.unsavedChanges")}</p><div className="row-actions"><button className="button quiet" onClick={() => setPendingSwitch(null)} type="button">{t("automation.continueEditing")}</button><button className="button danger" onClick={() => { const next = pendingSwitch; setPendingSwitch(null); next(); }} type="button">{t("automation.discardChanges")}</button></div></div>}
    {selected === null ? editor : null}
    <div className="automation-list">{items.length === 0 ? <p className="empty-line">{t("automation.noScheduledTasksYet")}</p> : groups.filter((group) => group.items.length > 0).map((group) => <section aria-label={group.title} className="automation-group" key={group.key}>
      <h2>{group.title}</h2>
      {group.items.map((item) => <article className="automation-row" key={item.routineId}>
        {selected === item.routineId ? editor : null}
        <div className="automation-row-info"><strong>{item.name}</strong><small>{item.target.kind === "NEW_GOAL" ? t("automation.createANewTask") : t("automation.continueValue", { p0: (goalTitles.get(continuationGoalId(item)) ?? t("automation.removedTask")) })} · {item.lifecycle} · {item.nextRunAt === undefined ? t("automation.noNextRun") : t("automation.nextValue", { p0: new Date(item.nextRunAt).toLocaleString(currentLocale()) })}</small><p className="automation-plan-summary">{scheduleSummary(item.frequency)}</p><span>{item.promptConfigured ? t("automation.promptConfigured") : t("automation.promptMissing")}</span><AutomationRuns item={item} onOpenJoi={onOpenJoi} /></div>
        <div className="row-actions"><button className="button quiet" onClick={() => requestEditor(() => void revealPrompt(item))} type="button">{t("automation.viewPrompt")}</button><button aria-expanded={formOpen && selected === item.routineId} className="button quiet" onClick={() => requestEditor(() => openExistingEditor(item))} type="button">{t("common.edit")}</button><button className="button quiet" onClick={() => void toggle(item)} type="button">{item.enabled ? t("common.pause") : t("common.resume")}</button><button className="button quiet" onClick={() => void runNow(item)} type="button">{t("common.runNow")}</button><button className="button danger" onClick={() => void remove(item)} type="button">{t("common.delete")}</button></div>
      </article>)}
    </section>)}</div>
  </section>;
}
