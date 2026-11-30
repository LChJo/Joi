import { DomainError } from "../errors.js";
import type { StatisticsSnapshot, UsageRecord } from "./usage-types.js";
import type { StatisticsDto, StatisticsQuery, StatisticsWorkbenchRow, TokenUsage, UsagePurpose, UsageTotals } from "../../../shared/statistics.js";

export const USAGE_PURPOSES: readonly UsagePurpose[] = ["orchestration", "routing", "partner", "evolution", "summary", "probe", "cache_warming"];
const DAY = 86_400_000;
const validDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export function validateStatisticsQuery(value: Record<string, unknown>): StatisticsQuery {
  const invalid = () => new DomainError("statistics_query_invalid", "Statistics filters are invalid.");
  if (!validDay(value.from) || !validDay(value.to) || value.to < value.from || (Date.parse(value.to) - Date.parse(value.from)) / DAY >= 366) throw invalid();
  if (typeof value.timeZone !== "string" || value.timeZone.length > 100) throw invalid();
  try { new Intl.DateTimeFormat("en", { timeZone: value.timeZone }).format(0); } catch { throw invalid(); }
  if (value.purpose !== undefined && !USAGE_PURPOSES.includes(value.purpose as UsagePurpose)) throw invalid();
  for (const key of ["workbenchId", "modelKey"]) if (value[key] !== undefined && (typeof value[key] !== "string" || value[key].length === 0 || value[key].length > 1000)) throw invalid();
  return { from: value.from, to: value.to, timeZone: value.timeZone,
    ...(value.workbenchId === undefined ? {} : { workbenchId: value.workbenchId as string }),
    ...(value.modelKey === undefined ? {} : { modelKey: value.modelKey as string }),
    ...(value.purpose === undefined ? {} : { purpose: value.purpose as UsagePurpose }) };
}
export function validateTokenUsage(value: unknown): TokenUsage | null {
  if (value === null || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!count(v.input) || !count(v.output) || !Number.isSafeInteger(v.input + v.output)) return null;
  if ([v.cacheRead, v.cacheWrite, v.reasoning].some((n) => n !== null && !count(n))) return null;
  if ((v.cacheRead as number | null ?? 0) + (v.cacheWrite as number | null ?? 0) > v.input || (v.reasoning as number | null ?? 0) > v.output) return null;
  return { input: v.input, output: v.output, cacheRead: v.cacheRead as number | null, cacheWrite: v.cacheWrite as number | null, reasoning: v.reasoning as number | null };
}
export const emptyUsageTotals = (): UsageTotals => ({ input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cacheKnownRecords: 0, reasoningKnownRecords: 0, records: 0, knownRecords: 0, unknownRecords: 0, failedRecords: 0 });
function add(total: UsageTotals, status: UsageRecord["status"], tokens: TokenUsage | null): void {
  total.records++;
  if (status === "failed") total.failedRecords++;
  if (tokens === null) { total.unknownRecords++; return; }
  total.knownRecords++;
  total.input += tokens.input; total.output += tokens.output; total.total += tokens.input + tokens.output;
  total.cacheRead += tokens.cacheRead ?? 0; total.cacheWrite += tokens.cacheWrite ?? 0; total.reasoning += tokens.reasoning ?? 0;
  if (tokens.cacheRead !== null || tokens.cacheWrite !== null) total.cacheKnownRecords++;
  if (tokens.reasoning !== null) total.reasoningKnownRecords++;
}
export function usageModelKey(record: UsageRecord): string {
  return [record.engine, record.sourceId ?? record.engine, record.modelId ?? "unknown"].map(encodeURIComponent).join("|");
}
export function aggregateStatistics(snapshot: StatisticsSnapshot, query: StatisticsQuery, now: string, collectionDegraded: boolean): StatisticsDto {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: query.timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const partsAt = (ms: number) => Object.fromEntries(formatter.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const local = (at: string) => {
    const parts = partsAt(Date.parse(at));
    return { date: `${parts.year ?? ""}-${parts.month ?? ""}-${parts.day ?? ""}`, hour: Number(parts.hour) };
  };
  const offsetAt = (ms: number) => {
    // formatToParts reports whole seconds; probe at second-aligned instants so the
    // millisecond remainder of an instant never masquerades as an offset change.
    const base = Math.floor(ms / 1000) * 1000;
    const p = partsAt(base);
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - base;
  };
  const inRange = (date: string) => date >= query.from && date <= query.to;
  // One timezone probe per UTC hour instead of per record: while the offset is constant across
  // the hour, local date/hour follow by integer arithmetic. DST transition hours (and any hour
  // whose offset differs at its ends) fall back to exact per-record conversion, so fractional
  // offsets and repeated/skipped hours bucket identically to formatToParts on every record.
  const hourOffsets = new Map<number, number | null>();
  const dayStrings = new Map<number, string>();
  const dayString = (index: number) => { let date = dayStrings.get(index); if (date === undefined) { date = new Date(index * DAY).toISOString().slice(0, 10); dayStrings.set(index, date); } return date; };
  const bucket = (at: string) => {
    const instant = Date.parse(at);
    const key = Math.floor(instant / 3_600_000);
    let offset = hourOffsets.get(key);
    if (offset === undefined) {
      const start = key * 3_600_000;
      const first = offsetAt(start);
      offset = first === offsetAt(start + 3_599_999) ? first : null;
      hourOffsets.set(key, offset);
    }
    const ms = offset === null ? -1 : instant + offset;
    if (ms < 0) { const l = local(at); return { date: l.date, hour: l.hour, weekday: (new Date(`${l.date}T00:00:00Z`).getUTCDay() + 6) % 7 }; }
    const dayIndex = Math.floor(ms / DAY);
    return { date: dayString(dayIndex), hour: Math.floor((ms % DAY) / 3_600_000), weekday: (dayIndex + 3) % 7 };
  };
  const options = new Map<string, StatisticsDto["filters"]["models"][number]>();
  const scoped: { record: UsageRecord; date: string; hour: number; weekday: number; modelKey: string }[] = [];
  for (const record of snapshot.records) {
    const at = bucket(record.at);
    if (!inRange(at.date)) continue;
    const modelKey = usageModelKey(record);
    options.set(modelKey, { modelKey, modelId: record.modelId ?? "未报告模型", sourceName: record.sourceName ?? record.engine, engine: record.engine });
    scoped.push({ record, date: at.date, hour: at.hour, weekday: at.weekday, modelKey });
  }
  const records = scoped.filter((s) => (query.workbenchId === undefined || (s.record.workbenchId ?? "unassigned") === query.workbenchId)
    && (query.modelKey === undefined || s.modelKey === query.modelKey) && (query.purpose === undefined || s.record.purpose === query.purpose));
  const workbenchNames = new Map(snapshot.workbenches.map((w) => [w.workbenchId, w]));
  const workbench = (id: string) => workbenchNames.get(id) ?? { workbenchId: id, name: id === "unassigned" ? "全局 / 未归属" : "已归档工作台", archived: id !== "unassigned" };
  const overview = { ...emptyUsageTotals(), completedGoals: 0 };
  const daily = new Map<string, UsageTotals & { date: string }>();
  for (let at = Date.parse(query.from); at <= Date.parse(query.to); at += DAY) { const date = new Date(at).toISOString().slice(0, 10); daily.set(date, { ...emptyUsageTotals(), date }); }
  const hourly = Array.from({ length: 168 }, (_, i) => ({ ...emptyUsageTotals(), weekday: Math.floor(i / 24), hour: i % 24 }));
  const models = new Map<string, StatisticsDto["models"][number]>();
  const workbenches = new Map<string, StatisticsWorkbenchRow>();
  const purposes = new Map<UsagePurpose, StatisticsDto["purposes"][number]>();
  const goals = new Map<string, StatisticsDto["goals"][number]>();
  const facts = new Map(snapshot.goals.map((g) => [g.goalId, g]));
  const getWorkbench = (id: string) => {
    let row = workbenches.get(id);
    if (row === undefined) { row = { ...emptyUsageTotals(), ...workbench(id), completedGoals: 0, failedGoals: 0, waitingGoals: 0 }; workbenches.set(id, row); }
    return row;
  };
  for (const { record, date, hour, weekday, modelKey } of records) {
    const tokens = validateTokenUsage(record.tokens);
    const day = daily.get(date);
    const slot = hourly[weekday * 24 + hour];
    add(overview, record.status, tokens);
    if (day !== undefined) add(day, record.status, tokens);
    if (slot !== undefined) add(slot, record.status, tokens);
    let model = models.get(modelKey);
    if (model === undefined) { model = { ...emptyUsageTotals(), modelKey, modelId: record.modelId ?? "未报告模型", sourceName: record.sourceName ?? record.engine, engine: record.engine }; models.set(modelKey, model); }
    add(model, record.status, tokens);
    add(getWorkbench(record.workbenchId ?? "unassigned"), record.status, tokens);
    let purpose = purposes.get(record.purpose);
    if (purpose === undefined) { purpose = { ...emptyUsageTotals(), purpose: record.purpose }; purposes.set(record.purpose, purpose); }
    add(purpose, record.status, tokens);
    if (record.goalId !== undefined) {
      let goal = goals.get(record.goalId);
      const fact = facts.get(record.goalId);
      if (goal === undefined) { goal = { ...emptyUsageTotals(), goalId: record.goalId, title: fact?.title ?? "已归档目标", status: fact?.status ?? "running", workbenchId: record.workbenchId ?? "unassigned", workbenchName: workbench(record.workbenchId ?? "unassigned").name }; goals.set(record.goalId, goal); }
      add(goal, record.status, tokens);
    }
  }
  const seen = new Set<string>();
  for (const fact of snapshot.goals) {
    if (seen.has(fact.goalId) || (query.workbenchId !== undefined && fact.workbenchId !== query.workbenchId)
      || ((query.modelKey !== undefined || query.purpose !== undefined) && !goals.has(fact.goalId))) continue;
    seen.add(fact.goalId);
    if (fact.status === "completed" && fact.completedAt !== null && inRange(local(fact.completedAt).date) && fact.completedAt >= snapshot.collectedSince) { overview.completedGoals++; getWorkbench(fact.workbenchId).completedGoals++; }
    if (goals.has(fact.goalId) && fact.status === "failed") getWorkbench(fact.workbenchId).failedGoals++;
    if (goals.has(fact.goalId) && fact.status === "waiting") getWorkbench(fact.workbenchId).waitingGoals++;
  }
  const byTotal = <T extends UsageTotals>(rows: Iterable<T>): T[] => [...rows].sort((a, b) => b.total - a.total);
  return { query, collectedSince: snapshot.collectedSince, updatedAt: now, collectionDegraded, overview,
    daily: [...daily.values()], hourly, models: byTotal(models.values()), workbenches: byTotal(workbenches.values()), purposes: byTotal(purposes.values()), goals: byTotal(goals.values()).slice(0, 10),
    filters: { models: [...options.values()], workbenches: [...new Map([...snapshot.workbenches, ...scoped.map((s) => workbench(s.record.workbenchId ?? "unassigned"))].map((w) => [w.workbenchId, w])).values()] } };
}
