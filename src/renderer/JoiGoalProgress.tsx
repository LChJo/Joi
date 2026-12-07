import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CaretDownIcon, ClockIcon, PulseIcon, XIcon } from "@phosphor-icons/react";
import type { JoiGoalProgressDto, JoiGoalTurnPageDto, JoiGoalTurnProgressDto, JoiGoalTurnWorkSummaryDto } from "../shared/joi.js";
import { t, useI18n } from "./i18n.js";
import { goalLifecycleLabel, goalLifecycleExecutionLabel, goalLifecycleNotice } from "./goal-lifecycle-presentation.js";
import { WorkspaceWait } from "./WorkspaceWait.js";

const STATE_KEYS = {
  QUEUED: "home.joiProgressQueued", RUNNING: "home.joiProgressRunning", WAITING_PARTNERS: "home.joiProgressPartners",
  WAITING_USER: "home.joiProgressUser", RECOVERING: "home.joiProgressRecovering", IDLE: "home.joiProgressIdle",
  COMPLETED: "home.joiProgressCompleted", FAILED: "home.joiProgressFailed", CANCELED: "home.joiProgressCanceled",
} as const;
const HINT_KEYS = {
  QUEUED: "home.joiProgressQueuedHint", RUNNING: "home.joiProgressRunningHint", WAITING_PARTNERS: "home.joiProgressPartnersHint",
  WAITING_USER: "home.joiProgressUserHint", RECOVERING: "home.joiProgressRecoveringHint", IDLE: "home.joiProgressIdleHint",
  COMPLETED: "home.joiProgressCompletedHint", FAILED: "home.joiProgressFailedHint", CANCELED: "home.joiProgressCanceledHint",
} as const;
const STAGE_KEYS = {
  PLANNING: "home.joiProgressPlanning", FINALIZING: "home.joiProgressFinalizing",
  REVIEWING: "home.joiProgressReviewing", RECOVERING: "home.joiProgressRecovery",
} as const;
const TURN_KEYS = {
  PENDING: "home.joiProgressQueued", RUNNING: "home.joiProgressRunning", WAITING: "home.joiProgressTurnWaiting",
  COMPLETED: "home.joiProgressTurnCompleted", FAILED: "home.joiProgressTurnFailed", ABORTED: "home.joiProgressTurnAborted",
} as const;

function duration(start: string, end: number): string {
  const seconds = Math.max(0, Math.floor((end - Date.parse(start)) / 1_000));
  if (!Number.isFinite(seconds)) return "—";
  if (seconds < 60) return t("home.joiProgressSeconds", { value: String(seconds) });
  if (seconds < 3_600) return t("home.joiProgressMinutes", { value: String(Math.floor(seconds / 60)) });
  return t("home.joiProgressHours", { value: String(Math.floor(seconds / 3_600)), minutes: String(Math.floor(seconds / 60) % 60) });
}

export function JoiGoalProgress({ progress, failed, busy, onRetry, onLoadTurns }: {
  progress?: JoiGoalProgressDto; failed: boolean; busy: boolean; onRetry?: (() => void) | undefined;
  onLoadTurns?: ((cursor?: string) => Promise<JoiGoalTurnPageDto>) | undefined;
}) {
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const opener = trigger.current;
    close.current?.focus();
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.current?.contains(event.target)) close.current?.focus();
    };
    document.addEventListener("focusin", focus);
    return () => {
      document.removeEventListener("focusin", focus);
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);
  const time = (value: string) => Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value)) : "—";
  return <>
    <button ref={trigger} className="button ghost joi-progress-open" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <PulseIcon aria-hidden size={16} />{t("home.joiProgressOpen")}
    </button>
    {open ? createPortal(<div className="joi-progress-backdrop" onClick={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) setOpen(false); }}>
      <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} className="joi-progress-dialog" onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); }
        if (event.key === "Tab") {
          const focusable = Array.from(dialog.current?.querySelectorAll<HTMLElement>("*") ?? [])
            .filter(element=>element.matches("button:not(:disabled),[tabindex='0']"));
          const first = focusable[0]; const last = focusable.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}>
        <header className="joi-progress-header"><h2 id={titleId}><PulseIcon aria-hidden size={20} />{t("home.joiProgressTitle")}</h2>
          <button ref={close} className="icon-button" type="button" aria-label={t("home.joiProgressClose")} onClick={() => setOpen(false)}><XIcon aria-hidden size={18} /></button>
        </header>
        <div className="joi-progress-body" tabIndex={0} role="region" aria-label={t("home.joiProgressTitle")}>
          {progress === undefined ? <p className="plain-empty">{t("home.joiProgressUnavailable")}</p> : <ProgressFacts progress={progress} time={time} onLoadTurns={onLoadTurns} />}
          {failed ? <p className="joi-detail-load-notice" role="alert">{t("home.joiProgressRefreshFailed")} <button className="button ghost" type="button" disabled={busy} onClick={onRetry}>{t("common.retry")}</button></p> : null}
        </div>
      </section>
    </div>, document.body) : null}
  </>;
}

function ProgressFacts({ progress, time, onLoadTurns }: { progress: JoiGoalProgressDto; time: (value: string) => string;
  onLoadTurns?: ((cursor?: string) => Promise<JoiGoalTurnPageDto>) | undefined }) {
  useI18n();
  const [now, setNow] = useState(() => Date.now());
  const [history,setHistory]=useState<JoiGoalTurnPageDto | null>(null);
  const [historyBusy,setHistoryBusy]=useState(false);
  const [historyFailed,setHistoryFailed]=useState(false);
  const historyInFlight=useRef(false);
  const historyHeading=useRef<HTMLHeadingElement>(null);
  const historyLoaded=history!==null;
  useEffect(()=>{if(historyLoaded)historyHeading.current?.focus();},[historyLoaded]);
  const loadHistory=async()=>{
    if (onLoadTurns===undefined || historyInFlight.current) return;
    historyInFlight.current=true;setHistoryBusy(true);setHistoryFailed(false);
    try {
      const page=await onLoadTurns(history?.nextCursor);
      setHistory(current=>({ items:[...new Map([...(current?.items ?? []),...page.items].map(turn=>[turn.turnId,turn])).values()],
        ...(page.nextCursor===undefined?{}:{nextCursor:page.nextCursor}) }));
    } catch {setHistoryFailed(true);}
    finally {historyInFlight.current=false;setHistoryBusy(false);}
  };
  const recentIds=new Set(progress.recentTurns.map(turn=>turn.turnId));
  const turns=[...progress.recentTurns,...(history?.items.filter(turn=>!recentIds.has(turn.turnId)) ?? [])];
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  const live = progress.recentTurns.find((turn) => ["RUNNING", "WAITING", "PENDING"].includes(turn.status));
  const lifecycle=progress.lifecycle;
  const terminal = lifecycle===undefined ? ["COMPLETED", "FAILED", "CANCELED"].includes(progress.state) : ["FINISHED","PAUSED"].includes(lifecycle.policyClass);
  const stage=lifecycle===undefined ? progress.stage : lifecycle.stage;
  const executionLabel=lifecycle===undefined ? undefined : goalLifecycleExecutionLabel(lifecycle);
  const lifecycleNotice=lifecycle===undefined ? undefined : goalLifecycleNotice(lifecycle);
  const end = terminal ? Date.parse(progress.updatedAt) : now;
  return <>
    <div className={`joi-progress-current ${progress.state.toLowerCase()}`}>
      <span className="joi-progress-state">{lifecycle===undefined ? t(progress.recoveryBlock?.reason === "STOP_UNCONFIRMED" ? "home.supervisionUnconfirmed" : STATE_KEYS[progress.state]) : goalLifecycleLabel(lifecycle)}</span>
      {stage === undefined ? null : <h3>{t(STAGE_KEYS[stage])}</h3>}
      {executionLabel===undefined ? null : <p>{executionLabel}</p>}
      {lifecycleNotice===undefined ? null : <p role="status">{lifecycleNotice}</p>}
      {lifecycle!==undefined ? null : progress.recoveryBlock === undefined ? <p>{t(HINT_KEYS[progress.state])}</p> : <p role="status">{t(progress.recoveryBlock.reason === "STOP_UNCONFIRMED" ? "home.recoveryStopUnconfirmed"
        : progress.recoveryBlock.reason === "STOPPING" ? "home.recoveryStopping" : "home.recoveryActive")}</p>}
      <small><ClockIcon aria-hidden size={14} />{live !== undefined && !terminal && (lifecycle===undefined || lifecycle.executionState==='EXECUTING' && lifecycle.ownerTurnId!==undefined)
        ? t("home.joiProgressCurrentElapsed", { duration: duration(live.startedAt, now) })
        : t("home.joiProgressElapsed", { duration: duration(progress.startedAt, end) })}</small>
    </div>
    <dl className="joi-progress-times">
      <div><dt>{t("home.joiProgressUpdated")}</dt><dd><time dateTime={progress.updatedAt}>{time(progress.updatedAt)}</time></dd></div>
      <div><dt>{t("home.joiProgressStarted")}</dt><dd><time dateTime={progress.startedAt}>{time(progress.startedAt)}</time></dd></div>
      {lifecycle===undefined ? null : <>
        <div><dt>{t("home.lifecycleObserved")}</dt><dd><time dateTime={lifecycle.observedAt}>{time(lifecycle.observedAt)}</time></dd></div>
        {lifecycle.ownerTurnId!==undefined || lifecycle.nextCheckAt===undefined ? null : <div><dt>{t("home.lifecycleNextCheck")}</dt><dd><time dateTime={lifecycle.nextCheckAt}>{time(lifecycle.nextCheckAt)}</time></dd></div>}
        {lifecycle.nextActionAt===undefined ? null : <div><dt>{t("home.lifecycleNextAction")}</dt><dd><time dateTime={lifecycle.nextActionAt}>{time(lifecycle.nextActionAt)}</time></dd></div>}
        {lifecycle.lastDataAt===undefined ? null : <div><dt>{t("home.lifecycleLastData")}</dt><dd><time dateTime={lifecycle.lastDataAt}>{time(lifecycle.lastDataAt)}</time></dd></div>}
        {lifecycle.lastBusinessProgressAt===undefined ? null : <div><dt>{t("home.lifecycleLastBusiness")}</dt><dd><time dateTime={lifecycle.lastBusinessProgressAt}>{time(lifecycle.lastBusinessProgressAt)}</time></dd></div>}
      </>}
    </dl>
    {lifecycle!==undefined && now-Date.parse(lifecycle.observedAt)>15_000 ? <p role="status">{t("home.lifecycleSnapshotStale")}</p> : null}
    {lifecycle===undefined || lifecycle.noProgressCount===0 || lifecycle.policyClass==='FINISHED' || lifecycle.policyClass==='WAITING_USER' ? null : <p>{t("home.lifecycleNoProgress",{ count: lifecycle.noProgressCount,limit: lifecycle.noProgressLimit })}</p>}
    {!terminal && now - Date.parse(progress.updatedAt) >= 60_000 ? <p className="joi-progress-quiet">{t("home.joiProgressQuiet", { duration: duration(progress.updatedAt, now) })}</p> : null}
    <div className="joi-progress-counts"><p>{t("home.joiProgressCounts", { turns: String(progress.turnCount), reviews: String(progress.reviewCount) })}</p>
      <p>{t("home.joiProgressWork", { completed: String(progress.work.completed), active: String(progress.work.active), failed: String(progress.work.failed), total: String(progress.work.total) })}</p></div>
    {progress.workspaceWaits?.map(wait => <p key={wait.workId}><WorkspaceWait wait={wait} detailed /></p>)}
    <section className="joi-progress-history" aria-label={t(history===null?"home.joiProgressRecent":"home.joiProgressHistoryTitle")}>
      <div className="joi-progress-history-heading">
        <h3 ref={historyHeading} tabIndex={-1}>{t(history===null?"home.joiProgressRecent":"home.joiProgressHistoryTitle")}</h3>
        {onLoadTurns!==undefined && history===null && progress.turnCount>progress.recentTurns.length ? <button className="button ghost" disabled={historyBusy} type="button" onClick={()=>void loadHistory()}>{historyBusy?t("home.loading"):historyFailed?t("common.retry"):t("home.joiProgressAllTurns")}</button>:null}
      </div>
      <p>{history===null?t("home.joiProgressRecentLimit"):t("home.joiProgressHistoryCount",{loaded:String(turns.length),total:String(progress.turnCount)})}</p>
      {historyFailed && history===null?<p role="alert">{t("home.joiProgressHistoryFailed")}</p>:null}
      {turns.length === 0 ? <p className="plain-empty">{t("home.joiProgressNoTurns")}</p> : <ol>
        {turns.map((turn) => <ProgressTurn key={turn.turnId} turn={turn} now={now} time={time} />)}
      </ol>}
      {onLoadTurns!==undefined && history?.nextCursor!==undefined ? <div className="joi-progress-history-actions">
        {historyFailed?<p role="alert">{t("home.joiProgressHistoryFailed")}</p>:null}
        <button className="button ghost" disabled={historyBusy} type="button" onClick={()=>void loadHistory()}>{historyBusy?t("home.loading"):historyFailed?t("common.retry"):t("home.joiProgressLoadMoreTurns")}</button>
      </div>:null}
    </section>
  </>;
}

function ProgressTurn({ turn, now, time }: { turn: JoiGoalTurnProgressDto; now: number; time: (value: string) => string }) {
  const active = ["PENDING", "RUNNING", "WAITING"].includes(turn.status);
  const [expanded,setExpanded]=useState(false);
  const id=useId();
  return <li className={`joi-progress-turn ${turn.status.toLowerCase()}`}>
    <div className="joi-progress-turn-heading"><strong>{t(STAGE_KEYS[turn.stage])}</strong><span>{t(TURN_KEYS[turn.status])}</span></div>
    <small><time dateTime={turn.startedAt}>{time(turn.startedAt)}</time><span>{duration(turn.startedAt, active ? now : Date.parse(turn.updatedAt))}</span></small>
    {turn.status === "FAILED" && turn.failureReasonCode === "goal_independent_review_assignment_invalid" ? <p className="joi-progress-turn-failure">{t("home.joiProgressIndependentReviewInvalid")}</p> : null}
    {turn.status === "FAILED" && turn.failureReasonCode === "goal_requirements_reply_unassigned" ? <p className="joi-progress-turn-failure">{t("home.joiProgressReplyUnassigned")}</p> : null}
    <button type="button" className="joi-progress-summary-toggle" aria-expanded={expanded} aria-controls={id} onClick={()=>setExpanded(value=>!value)}>
      <CaretDownIcon aria-hidden size={14}/>{t(expanded?"home.joiProgressHideTurnSummary":"home.joiProgressViewTurnSummary")}
    </button>
    {expanded?<section className="joi-progress-turn-summary" id={id} aria-label={t("home.joiProgressTurnSummary")}>
      {turn.summary===undefined?<p>{t("home.joiProgressTurnSummaryUnavailable")}</p>:<TurnSummary summary={turn.summary}/>}
    </section>:null}
  </li>;
}

const OUTCOME_KEYS = {
  DIRECT_ANSWER:"home.joiProgressOutcomeDirect",TEAM_READY:"home.joiProgressOutcomeTeamReady",RESULT_SYNTHESIZED:"home.joiProgressOutcomeSynthesized",
  RESULT_CONTINUE:"home.joiProgressOutcomeContinue",RESULT_BLOCKED:"home.joiProgressOutcomeBlocked",
} as const;

function TurnSummary({summary}: {summary:JoiGoalTurnWorkSummaryDto}) {
  const facts=[
    ["home.joiProgressSummaryPlanned",summary.plannedWork],["home.joiProgressSummaryDispatches",summary.dispatchAttempts],
    ["home.joiProgressSummaryReads",summary.evidenceReads],["home.joiProgressSummaryDecisions",summary.decisions],
    ["home.joiProgressSummaryDirections",summary.directions],["home.joiProgressSummaryFog",summary.fogDispositions],
  ] as const;
  const recorded=summary.outcome!==undefined || facts.some(([,count])=>count>0);
  return <>
    {summary.outcome===undefined?null:<p className="joi-progress-summary-outcome">{t(OUTCOME_KEYS[summary.outcome])}</p>}
    {!recorded?<p>{t("home.joiProgressTurnSummaryNoFacts")}</p>:null}
    <dl className="joi-progress-summary-counts">{facts.map(([key,count])=><div key={key}><dt>{t(key)}</dt><dd>{count}</dd></div>)}</dl>
    {summary.workTitles.length===0?null:<><h4>{t("home.joiProgressSummaryWorkExamples")}</h4><ul>{summary.workTitles.map((title,index)=><li key={`${String(index)}:${title}`}>{title}</li>)}</ul></>}
    {summary.decisionSummaries.length===0?null:<><h4>{t("home.joiProgressSummaryDecisionExamples")}</h4><ul>{summary.decisionSummaries.map((decision,index)=><li key={`${String(index)}:${decision}`}>{decision}</li>)}</ul></>}
  </>;
}
