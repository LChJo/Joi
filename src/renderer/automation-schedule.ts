import type { AutomationDto, AutomationFrequency, AutomationPreviewInput } from "../shared/automation";
import { currentLocale, t } from "./i18n";

export interface ScheduleDraft {
  mode: "calendar" | "interval" | "once" | "rrule" | "unsupported";
  unit: "day" | "week" | "month";
  dayMode: "times" | "window";
  daysOfWeek: number[] | null;
  daysOfMonth: number[] | null;
  times: { id: number; value: string }[];
  start: string;
  end: string;
  every: string;
  intervalUnit: "minutes" | "hours";
  hours: string;
  anchorAt: string;
  at: string;
  rule: string;
  dtStart: string;
  from: string;
  to: string;
  onceFrom: string;
  onceTo: string;
}

export function scheduleDraft(item?: AutomationDto): ScheduleDraft {
  const frequency = item?.frequency;
  const calendar = frequency?.kind === "calendar" || frequency?.kind === "cycle" ? frequency : undefined;
  const daySchedule = frequency?.kind === "calendar" ? frequency.daySchedule : undefined;
  const window = daySchedule?.kind === "window" ? daySchedule : undefined;
  const times = daySchedule?.kind === "times" ? daySchedule.times : frequency?.kind === "cycle" ? [frequency.localTime] : ["09:00"];
  const modes = ["calendar", "cycle", "interval", "once", "rrule"];
  return {
    mode: frequency === undefined || calendar !== undefined ? "calendar" : modes.includes(frequency.kind) ? frequency.kind as ScheduleDraft["mode"] : "unsupported",
    unit: calendar?.unit ?? "day", dayMode: window === undefined ? "times" : "window",
    daysOfWeek: calendar?.daysOfWeek ?? null, daysOfMonth: calendar?.daysOfMonth ?? null,
    times: times.map((value, id) => ({ id, value })), start: window?.start ?? "08:00", end: window?.end ?? "18:00",
    every: String(window === undefined ? 2 : window.everyMinutes % 60 === 0 ? window.everyMinutes / 60 : window.everyMinutes),
    intervalUnit: window === undefined || window.everyMinutes % 60 === 0 ? "hours" : "minutes",
    hours: frequency?.kind === "interval" ? String(frequency.hours) : "1", anchorAt: frequency?.kind === "interval" ? frequency.anchorAt ?? item?.createdAt ?? "" : "",
    at: frequency?.kind === "once" ? frequency.at : "", rule: frequency?.kind === "rrule" ? frequency.rule : "", dtStart: frequency?.kind === "rrule" ? frequency.dtStart ?? "" : "",
    from: item?.from ?? "", to: item?.to ?? "",
    onceFrom: frequency?.kind === "once" ? item?.from ?? "" : "", onceTo: frequency?.kind === "once" ? item?.to ?? "" : "",
  };
}

export interface ScheduleError { field: string; message: string }
const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);

export function buildSchedule(draft: ScheduleDraft, createdAt?: string): { input?: AutomationPreviewInput; errors: ScheduleError[] } {
  const errors: ScheduleError[] = [];
  const error = (field: string, message: string) => errors.push({ field, message });
  let frequency: AutomationFrequency;
  if (draft.mode === "unsupported") return { errors: [{ field: "mode", message: t("automation.upgradeRequired") }] };
  if (draft.mode === "calendar") {
    if (draft.unit === "week" && !draft.daysOfWeek?.length) error("daysOfWeek", t("automation.chooseDates"));
    if (draft.unit === "month" && !draft.daysOfMonth?.length) error("daysOfMonth", t("automation.chooseDates"));
    if (draft.dayMode === "times") {
      const seen = new Set<string>();
      for (const time of draft.times) {
        if (!validTime(time.value)) error(`time-${String(time.id)}`, t("automation.missingTime"));
        else if (seen.has(time.value)) error(`time-${String(time.id)}`, t("automation.duplicateTime"));
        seen.add(time.value);
      }
    } else {
      if (!validTime(draft.start)) error("start", t("automation.missingTime"));
      if (!validTime(draft.end) || draft.end <= draft.start) error("end", t("automation.windowInvalid"));
      const everyMinutes = Number(draft.every) * (draft.intervalUnit === "hours" ? 60 : 1);
      if (!Number.isSafeInteger(Number(draft.every)) || Number(draft.every) <= 0 || !Number.isSafeInteger(everyMinutes) || everyMinutes < 5) error("every", t("automation.intervalInvalid"));
    }
    frequency = { kind: "calendar", unit: draft.unit,
      ...(draft.unit === "week" ? { daysOfWeek: [...draft.daysOfWeek ?? []].sort((a, b) => a - b) } : {}),
      ...(draft.unit === "month" ? { daysOfMonth: [...draft.daysOfMonth ?? []].sort((a, b) => a - b) } : {}),
      daySchedule: draft.dayMode === "times" ? { kind: "times", times: draft.times.map(time => time.value).sort() }
        : { kind: "window", start: draft.start, end: draft.end, everyMinutes: Number(draft.every) * (draft.intervalUnit === "hours" ? 60 : 1) } };
  } else if (draft.mode === "interval") {
    if (!Number.isFinite(Number(draft.hours)) || Number(draft.hours) * 60 < 5) error("hours", t("automation.intervalInvalid"));
    frequency = { kind: "interval", hours: Number(draft.hours), ...(draft.anchorAt === "" ? {} : { anchorAt: draft.anchorAt }) };
  } else if (draft.mode === "once") {
    if (draft.at === "" || Number.isNaN(Date.parse(draft.at))) error("at", t("automation.previewIncomplete"));
    frequency = { kind: "once", at: draft.at.endsWith("Z") || /[+-]\d{2}:?\d{2}$/u.test(draft.at) ? draft.at : "1970-01-01T00:00:00.000Z" };
  } else {
    if (draft.rule.trim() === "") error("rule", t("automation.previewIncomplete"));
    frequency = { kind: "rrule", rule: draft.rule, ...(draft.dtStart === "" || draft.dtStart.length === 16 ? {} : { dtStart: draft.dtStart }) };
  }
  if (draft.mode !== "once" && draft.from !== "" && draft.to !== "" && draft.from > draft.to) error("to", t("automation.rangeInvalid"));
  return { errors, ...(errors.length > 0 ? {} : { input: { frequency,
    ...(draft.mode === "once" && draft.at.length === 16 ? { localAt: draft.at } : {}),
    ...(draft.mode === "rrule" && draft.dtStart.length === 16 ? { localDtStart: draft.dtStart } : {}),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(draft.mode === "once" && draft.onceFrom !== "" ? { from: draft.onceFrom } : {}), ...(draft.mode === "once" && draft.onceTo !== "" ? { to: draft.onceTo } : {}),
    ...(draft.mode !== "once" && draft.from !== "" ? { from: draft.from } : {}), ...(draft.mode !== "once" && draft.to !== "" ? { to: draft.to } : {}) } }) };
}

export function automationWeekdays(): string[] {
  return [t("common.weekdayMonday"), t("common.weekdayTuesday"), t("common.weekdayWednesday"), t("common.weekdayThursday"), t("common.weekdayFriday"), t("common.weekdaySaturday"), t("common.weekdaySunday")];
}

export function scheduleSummary(frequency: AutomationFrequency): string {
  if (!["calendar", "cycle", "interval", "once", "rrule"].includes(frequency.kind)) return t("automation.upgradeRequired");
  if (frequency.kind === "interval") return t("automation.continuousSummary", { p0: String(frequency.hours) });
  if (frequency.kind === "once") return t("automation.onceSummary", { p0: frequency.at });
  if (frequency.kind === "rrule") return t("automation.advancedSummary", { p0: frequency.rule });
  const list = (values: string[]) => new Intl.ListFormat(currentLocale(), { style: "short", type: "conjunction" }).format(values);
  const dates = frequency.unit === "day" ? t("automation.daily") : frequency.unit === "week"
    ? t("automation.weeklySummary", { p0: list((frequency.daysOfWeek ?? []).map(day => automationWeekdays()[day] ?? "")) })
    : t("automation.monthlySummary", { p0: list((frequency.daysOfMonth ?? []).map(String)) });
  if (frequency.kind === "cycle") return t("automation.exactSummary", { p0: dates, p1: frequency.localTime });
  const schedule = frequency.daySchedule;
  if (schedule.kind === "times") return t("automation.exactSummary", { p0: dates, p1: list([...schedule.times].sort()) });
  return t("automation.windowSummary", { p0: dates, p1: schedule.start, p2: schedule.end, p3: String(schedule.everyMinutes) });
}
