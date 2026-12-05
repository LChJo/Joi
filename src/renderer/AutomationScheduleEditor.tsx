import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import type { AutomationDto, AutomationPreviewDto, AutomationPreviewInput } from "../shared/automation";
import { ApiError, type DigitalLifeApi } from "./api";
import { automationWeekdays, buildSchedule, scheduleSummary, type ScheduleDraft } from "./automation-schedule";
import { currentLocale, t, useI18n } from "./i18n";

const CONTEXT_PLAN: AutomationPreviewInput = { frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["09:00"] } } };

function localDateTime(value: string, timezone: string | undefined): string {
  if (value === "" || value.length === 16) return value;
  if (timezone === undefined) return "";
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

export function AutomationScheduleEditor({ api, draft, onChange, onDirty, onPreview, item }: {
  api: DigitalLifeApi;
  draft: ScheduleDraft;
  onChange: Dispatch<SetStateAction<ScheduleDraft>>;
  onDirty: () => void;
  onPreview: Dispatch<SetStateAction<{ key: string; value: AutomationPreviewDto } | null>>;
  item: AutomationDto | undefined;
}) {
  useI18n();
  const root = useRef<HTMLDivElement>(null);
  const focusField = useRef<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [unitNotice, setUnitNotice] = useState(false);
  const [host, setHost] = useState<{ timezone: string; hostDate: string } | null>(null);
  const [response, setResponse] = useState<{ key: string; value?: AutomationPreviewDto; error?: string } | null>(null);
  const built = buildSchedule(draft, item?.createdAt);
  const requestKey = JSON.stringify(built.input ?? CONTEXT_PLAN);
  const preview = response?.key === requestKey && built.input !== undefined ? response.value : undefined;
  const previewError = response?.key === requestKey ? response.error : undefined;
  const loading = response?.key !== requestKey;
  const change = <K extends keyof ScheduleDraft>(key: K, value: ScheduleDraft[K]) => { onDirty(); onChange(current => ({ ...current, [key]: value })); };
  const errorFor = (field: string) => built.errors.find(error => error.field === field)?.message;
  const errorProps = (field: string) => ({ "data-schedule-field": field, "aria-invalid": errorFor(field) !== undefined, "aria-describedby": errorFor(field) === undefined ? undefined : `schedule-error-${field}` });
  const fieldError = (field: string) => errorFor(field) === undefined ? null : <p className="schedule-error" id={`schedule-error-${field}`}>{errorFor(field)}</p>;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => {
      setResponse(null);
      void api.previewAutomation(JSON.parse(requestKey) as AutomationPreviewInput, controller.signal).then(value => {
        if (!active) return;
        setHost({ timezone: value.timezone, hostDate: value.hostDate });
        onChange(current => {
          if (current.daysOfWeek !== null && current.daysOfMonth !== null) return current;
          const date = new Date(`${value.hostDate}T12:00:00Z`);
          return { ...current, daysOfWeek: current.daysOfWeek ?? [(date.getUTCDay() + 6) % 7], daysOfMonth: current.daysOfMonth ?? [date.getUTCDate()] };
        });
        setResponse({ key: requestKey, value });
        onPreview({ key: requestKey, value });
      }).catch((error: unknown) => {
        if (active) setResponse({ key: requestKey, error: error instanceof ApiError && (error.status === 404 || error.status === 501) ? t("automation.upgradeRequired") : error instanceof ApiError && error.status === 400 ? error.displayMessage : t("automation.previewFailed") });
      });
    }, 200);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [api, requestKey, retry, onChange, onPreview]);

  useEffect(() => {
    if (focusField.current === null) return;
    const input = root.current?.querySelector<HTMLInputElement>(`[data-schedule-field="${focusField.current}"]`);
    input?.focus();
    focusField.current = null;
  });

  const addTime = () => {
    const id = Math.max(...draft.times.map(time => time.id)) + 1;
    focusField.current = `time-${String(id)}`;
    change("times", [...draft.times, { id, value: draft.times.at(-1)?.value ?? "09:00" }]);
  };
  const removeTime = (index: number) => {
    const adjacent = draft.times[index + 1] ?? draft.times[index - 1];
    focusField.current = adjacent === undefined ? null : `time-${String(adjacent.id)}`;
    change("times", draft.times.filter((_, timeIndex) => timeIndex !== index));
  };
  const selectDay = (field: "daysOfWeek" | "daysOfMonth", day: number) => {
    const values = draft[field] ?? [];
    change(field, values.includes(day) ? values.filter(value => value !== day) : [...values, day].sort((a, b) => a - b));
  };
  const setIntervalUnit = (unit: "minutes" | "hours") => {
    const minutes = Number(draft.every) * (draft.intervalUnit === "hours" ? 60 : 1);
    const value = unit === "minutes" ? minutes : minutes / 60;
    if (!Number.isInteger(value)) { setUnitNotice(true); return; }
    setUnitNotice(false);
    onDirty();
    onChange(current => ({ ...current, every: String(value), intervalUnit: unit }));
  };
  const minutes = Number(draft.every) * (draft.intervalUnit === "hours" ? 60 : 1);
  const startMinutes = Number(draft.start.slice(0, 2)) * 60 + Number(draft.start.slice(3));
  const endMinutes = Number(draft.end.slice(0, 2)) * 60 + Number(draft.end.slice(3));
  const count = Math.floor((endMinutes - startMinutes) / minutes) + 1;
  const last = startMinutes + (count - 1) * minutes;
  const lastTime = `${String(Math.floor(last / 60)).padStart(2, "0")}:${String(last % 60).padStart(2, "0")}`;
  const calendar = draft.mode === "calendar";

  return <div className="automation-schedule" ref={root}>
    <section aria-label={t("automation.schedule")} className="automation-form-section">
      <h2>{t("automation.schedule")}</h2>
      <fieldset className="schedule-choice"><legend>{t("automation.executionMode")}</legend>
        <label><input checked={calendar} name="scheduleMode" onChange={() => change("mode", "calendar")} type="radio" />{t("automation.scheduled")}</label>
        <label><input checked={draft.mode === "once"} name="scheduleMode" onChange={() => change("mode", "once")} type="radio" />{t("automation.single")}</label>
      </fieldset>
      {calendar ? <>
        <fieldset className="schedule-choice"><legend>{t("automation.dateCycle")}</legend>
          {(["day", "week", "month"] as const).map((unit, index) => <label key={unit}><input checked={draft.unit === unit} name="cycleUnit" onChange={() => change("unit", unit)} type="radio" />{[t("automation.daily"), t("automation.weekly"), t("automation.monthly")][index]}</label>)}
        </fieldset>
        {draft.unit === "week" ? <div>
          <fieldset className="schedule-days" {...errorProps("daysOfWeek")}><legend>{t("automation.executionDates")}</legend>
            {automationWeekdays().map((day, index) => <label key={day}><input checked={draft.daysOfWeek?.includes(index) ?? false} onChange={() => selectDay("daysOfWeek", index)} type="checkbox" />{day}</label>)}
          </fieldset>
          <div className="schedule-shortcuts"><button className="button quiet" onClick={() => change("daysOfWeek", [0, 1, 2, 3, 4])} type="button">{t("automation.weekdaysShortcut")}</button><button className="button quiet" onClick={() => change("daysOfWeek", [0, 1, 2, 3, 4, 5, 6])} type="button">{t("automation.everyDayShortcut")}</button><button className="button quiet" onClick={() => change("daysOfWeek", [])} type="button">{t("automation.clearWeekdays")}</button></div>
          {fieldError("daysOfWeek")}
        </div> : null}
        {draft.unit === "month" ? <div>
          <fieldset className="schedule-monthdays" {...errorProps("daysOfMonth")}><legend>{t("automation.monthDates")}</legend>
            {Array.from({ length: 31 }, (_, index) => index + 1).map(day => <label key={day}><input aria-label={t("automation.monthDayLabel", { p0: String(day) })} checked={draft.daysOfMonth?.includes(day) ?? false} onChange={() => selectDay("daysOfMonth", day)} type="checkbox" /><span>{day}</span></label>)}
          </fieldset>
          <div className="schedule-shortcuts"><button className="button quiet" onClick={() => change("daysOfMonth", [])} type="button">{t("automation.clearMonthdays")}</button></div>
          {(draft.daysOfMonth ?? []).some(day => day >= 29) ? <p className="field-hint">{t("automation.shortMonth")}</p> : null}
          {fieldError("daysOfMonth")}
        </div> : null}
        <fieldset className="schedule-choice"><legend>{t("automation.dayMode")}</legend>
          <label><input checked={draft.dayMode === "times"} name="dayMode" onChange={() => change("dayMode", "times")} type="radio" />{t("automation.exactTimes")}</label>
          <label><input checked={draft.dayMode === "window"} name="dayMode" onChange={() => change("dayMode", "window")} type="radio" />{t("automation.windowInterval")}</label>
        </fieldset>
        {draft.dayMode === "times" ? <div className="schedule-times">
          {draft.times.map((time, index) => <div key={time.id}>
            <div className="schedule-time-row"><label>{t("automation.timeNumber", { p0: String(index + 1) })}<input {...errorProps(`time-${String(time.id)}`)} onChange={event => change("times", draft.times.map(row => row.id === time.id ? { ...row, value: event.target.value } : row))} required step="60" type="time" value={time.value} /></label>
              <button aria-label={t("automation.removeTime", { p0: String(index + 1), p1: time.value })} className="button quiet" disabled={draft.times.length === 1} onClick={() => removeTime(index)} title={draft.times.length === 1 ? t("automation.keepOneTime") : undefined} type="button">{t("common.remove")}</button></div>
            {fieldError(`time-${String(time.id)}`)}
          </div>)}
          <button className="button ghost" onClick={addTime} type="button">{t("automation.addTime")}</button>
        </div> : <div className="schedule-window">
          <div className="schedule-pair"><label>{t("automation.windowStart")}<input {...errorProps("start")} onChange={event => change("start", event.target.value)} required type="time" value={draft.start} /></label><label>{t("automation.windowEnd")}<input {...errorProps("end")} onChange={event => change("end", event.target.value)} required type="time" value={draft.end} /></label></div>
          {fieldError("start")}{fieldError("end")}
          <div className="schedule-pair"><label>{t("automation.everyValue")}<input {...errorProps("every")} min="1" onChange={event => change("every", event.target.value)} required step="1" type="number" value={draft.every} /></label><label>{t("automation.intervalUnit")}<select onChange={event => setIntervalUnit(event.target.value as "minutes" | "hours")} value={draft.intervalUnit}><option value="minutes">{t("automation.minutesUnit")}</option><option value="hours">{t("automation.hoursUnit")}</option></select></label></div>
          {fieldError("every")}
          {unitNotice ? <p className="field-hint" role="status">{t("automation.keepMinutes")}</p> : null}
          <p className="field-hint">{t("automation.resetsDaily")}</p>
          {built.errors.length === 0 ? <p className="field-hint">{t("automation.windowCount", { p0: String(count), p1: lastTime })}</p> : null}
        </div>}
      </> : null}
      {draft.mode === "once" ? <label>{t("automation.runAt")}<input {...errorProps("at")} disabled={host === null} name="at" onChange={event => change("at", event.target.value)} required type="datetime-local" value={localDateTime(draft.at, host?.timezone)} /></label> : null}
      <details className="schedule-advanced" key={draft.mode === "interval" || draft.mode === "rrule" ? "advanced" : "standard"} open={draft.mode === "interval" || draft.mode === "rrule"}>
        <summary>{t("automation.advanced")}</summary>
        <fieldset className="schedule-choice"><legend>{t("automation.frequency")}</legend><label><input checked={draft.mode === "interval"} name="scheduleMode" onChange={() => change("mode", "interval")} type="radio" />{t("automation.continuous")}</label><label><input checked={draft.mode === "rrule"} name="scheduleMode" onChange={() => change("mode", "rrule")} type="radio" />RRULE</label></fieldset>
        {draft.mode === "interval" ? <><p className="field-hint">{t("automation.continuousHint")}</p><label>{t("automation.intervalInHours")}<input {...errorProps("hours")} min={5 / 60} name="hours" onChange={event => change("hours", event.target.value)} required step="any" type="number" value={draft.hours} /></label>{fieldError("hours")}{draft.anchorAt === "" ? null : <p className="field-hint">{t("automation.anchor")}: {draft.anchorAt}</p>}</> : null}
        {draft.mode === "rrule" ? <><p className="field-hint">{t("automation.rruleHint")}</p><label>RRULE<input {...errorProps("rule")} name="rule" onChange={event => change("rule", event.target.value)} required value={draft.rule} /></label><label>{t("automation.rruleStart")}<input disabled={host === null} name="dtStart" onChange={event => change("dtStart", event.target.value)} type="datetime-local" value={localDateTime(draft.dtStart, host?.timezone)} /></label>{fieldError("rule")}</> : null}
      </details>
      {draft.mode === "unsupported" ? <p className="schedule-error">{t("automation.upgradeRequired")}</p> : null}
    </section>
    <section aria-label={t("automation.validity")} className="automation-form-section">
      <h2>{t("automation.validity")}</h2>
      {draft.mode !== "once" ? <div className="schedule-pair"><label>{t("automation.startDate")}<input name="from" onChange={event => change("from", event.target.value)} type="date" value={draft.from} /></label><label>{t("automation.endDate")}<input {...errorProps("to")} name="to" onChange={event => change("to", event.target.value)} type="date" value={draft.to} /></label></div> : null}
      {fieldError("to")}
      <p className="schedule-timezone">{host === null ? t("automation.timezonePending") : t("automation.hostTimezone", { p0: host.timezone })}</p>
      <div className="automation-preview" aria-label={t("automation.nextRunPreview")}>
        <h3>{t("automation.planSummary")}</h3>
        <p>{built.input === undefined ? t("automation.previewIncomplete") : scheduleSummary(built.input.frequency)}</p>
        {item !== undefined && !item.enabled ? <p>{t("automation.previewPaused")}</p> : null}
        {item?.lifecycle === "EXPIRED" ? <p>{t("automation.previewExpired")}</p> : null}
        <h3>{t("automation.futureFive")}</h3>
        <p className="schedule-preview-status" role="status">{built.input === undefined ? t("automation.previewIncomplete") : previewError ?? (loading ? t("automation.previewUpdating") : preview?.status === "EMPTY" ? t("automation.previewEmpty") : preview?.status === "LIMIT" ? t("automation.previewLimit") : "")}</p>
        {preview === undefined ? null : <ol>{preview.occurrences.map((occurrence, index) => {
          const label = new Intl.DateTimeFormat(currentLocale(), { timeZone: preview.timezone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" }).format(new Date(occurrence.at));
          return <li key={occurrence.at}><time dateTime={occurrence.at}>{index === 0 ? t("automation.nextValue", { p0: label }) : label}</time></li>;
        })}</ol>}
        {previewError === undefined ? null : <button className="button quiet" onClick={() => setRetry(current => current + 1)} type="button">{t("automation.retryPreview")}</button>}
      </div>
      <p className="field-hint">{t("automation.previewQueue")}</p>
      <details className="schedule-timezone-details"><summary>{t("automation.timezoneRules")}</summary><p className="field-hint">{t("automation.timezoneChanges")}</p></details>
    </section>
  </div>;
}
