import { describe, expect, it } from "vitest";

import { buildSchedule, scheduleDraft, scheduleSummary, type ScheduleDraft } from "../../src/renderer/automation-schedule";
import { t } from "../../src/renderer/i18n";
import type { AutomationDto, AutomationFrequency } from "../../src/shared/automation";

const createdAt = "2026-12-01T00:00:00.000Z";
function saved(frequency: AutomationFrequency, bounds: Pick<AutomationDto, "from" | "to"> = {}): AutomationDto {
  return { createdAt, enabled: true, frequency, lifecycle: "ACTIVE", name: "Synthetic", promptConfigured: true,
    routineId: "routine", runs: [], target: { kind: "NEW_GOAL" }, workbenchId: "workbench", ...bounds };
}

describe("AC-63-CAL schedule draft compatibility", () => {
  it.each([30, 120])("restores a saved %i-minute window without changing its duration", everyMinutes => {
    const frequency: AutomationFrequency = { kind: "calendar", unit: "month", daysOfMonth: [1, 15],
      daySchedule: { kind: "window", start: "08:00", end: "18:00", everyMinutes } };
    const draft = scheduleDraft(saved(frequency));
    expect(draft).toMatchObject({ dayMode: "window", intervalUnit: everyMinutes % 60 === 0 ? "hours" : "minutes",
      every: everyMinutes % 60 === 0 ? String(everyMinutes / 60) : String(everyMinutes) });
    expect(buildSchedule(draft, createdAt)).toEqual({ errors: [], input: { frequency, createdAt } });
  });

  it.each(["2026-12-07T09:00:00.000Z", "2026-12-07T09:00+08:00"])("preserves a saved absolute one-time instant and its date bounds", at => {
    const frequency: AutomationFrequency = { kind: "once", at };
    const bounds = { from: "2026-12-01", to: "2026-12-31" };
    const draft = scheduleDraft(saved(frequency, bounds));
    expect(buildSchedule(draft)).toEqual({ errors: [], input: { frequency, ...bounds } });
    expect(buildSchedule({ ...draft, at: "2026-12-07T09:00", onceFrom: "", onceTo: "" }).input).toEqual({
      frequency: { kind: "once", at: "1970-01-01T00:00:00.000Z" }, localAt: "2026-12-07T09:00",
    });
  });

  it.each([undefined, "2026-12-07T09:00:00.000Z"])("preserves RRULE start %s without inventing a new anchor", dtStart => {
    const frequency: AutomationFrequency = { kind: "rrule", rule: "FREQ=DAILY", ...(dtStart === undefined ? {} : { dtStart }) };
    expect(buildSchedule(scheduleDraft(saved(frequency)))).toEqual({ errors: [], input: { frequency } });
  });

  it("preserves the explicit interval anchor and rejects an invalid interval", () => {
    const frequency: AutomationFrequency = { kind: "interval", hours: 2, anchorAt: "2026-12-02T05:00:00.000Z" };
    const draft = scheduleDraft(saved(frequency));
    expect(buildSchedule(draft)).toEqual({ errors: [], input: { frequency } });
    expect(buildSchedule({ ...draft, anchorAt: "" }).input?.frequency).toEqual({ kind: "interval", hours: 2 });
    for (const hours of ["NaN", "0"]) expect(buildSchedule({ ...draft, hours }).errors).toEqual([{ field: "hours", message: t("automation.intervalInvalid") }]);
  });

  it("rejects incomplete dates, time windows and recurrence inputs without a submission payload", () => {
    const draft = scheduleDraft();
    const cases: (readonly [ScheduleDraft, string])[] = [
      [{ ...draft, unit: "week" as const }, "daysOfWeek"],
      [{ ...draft, unit: "month" as const }, "daysOfMonth"],
      [{ ...draft, dayMode: "times" as const, times: [{ id: 0, value: "" }] }, "time-0"],
      [{ ...draft, dayMode: "window" as const, start: "", end: "" }, "start"],
      ...["0", "2.5", "9007199254740991"].map(every => [{ ...draft, dayMode: "window" as const, every }, "every"] as const),
      [{ ...draft, dayMode: "window" as const, every: "4", intervalUnit: "minutes" as const }, "every"],
      [{ ...draft, mode: "once" as const, at: "not a date" }, "at"],
      [{ ...draft, mode: "rrule" as const, rule: " " }, "rule"],
      [{ ...draft, from: "2026-12-31", to: "2026-12-01" }, "to"],
    ];
    for (const [invalid, field] of cases) {
      const built = buildSchedule(invalid);
      expect(built.input).toBeUndefined();
      expect(built.errors).toContainEqual(expect.objectContaining({ field }));
    }
  });

  it("does not submit schedules produced by a newer, unsupported client", () => {
    const frequency = { kind: "future" } as unknown as AutomationFrequency;
    const draft = scheduleDraft(saved(frequency));
    expect(draft.mode).toBe("unsupported");
    expect(buildSchedule(draft)).toEqual({ errors: [{ field: "mode", message: t("automation.upgradeRequired") }] });
    expect(scheduleSummary(frequency)).toBe(t("automation.upgradeRequired"));
  });
});
