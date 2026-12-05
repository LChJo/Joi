import { describe, expect, it } from "vitest";

import { createRoutine, nextRoutineOccurrence, type RoutineFrequency } from "../../src/main/domain/automation/routine";

const base = { createdAt: "2026-12-06T00:00:00.000Z", name: "Calendar", prompt: "Synthetic check", routineId: "calendar", workbenchId: "wb" };
const times = { kind: "times", times: ["14:00", "08:00", "10:00", "08:00"] } as const;

function sequence(frequency: RoutineFrequency, count: number, after = "2026-12-07T00:00:00.000Z", timezone = "UTC", bounds: { from?: string; to?: string } = {}) {
  const routine = createRoutine({ ...base, ...bounds, frequency });
  const result: string[] = [];
  let cursor = new Date(after);
  for (let i = 0; i < count; i += 1) {
    const next = nextRoutineOccurrence(routine, cursor, timezone);
    if (next === undefined) break;
    result.push(next.toISOString());
    cursor = next;
  }
  return result;
}

describe("AC-63-CAL calendar frequency", () => {
  it.each(["day", "week", "month"] as const)("normalizes multiple exact times for %s without a cross product", unit => {
    const frequency: RoutineFrequency = { kind: "calendar", unit, daySchedule: { ...times, times: [...times.times] },
      ...(unit === "week" ? { daysOfWeek: [2, 0, 1] } : {}), ...(unit === "month" ? { daysOfMonth: [7, 15] } : {}) };
    expect(createRoutine({ ...base, frequency }).frequency).toMatchObject({ daySchedule: { times: ["08:00", "10:00", "14:00"] } });
    expect(sequence(frequency, 3)).toEqual(["2026-12-07T08:00:00.000Z", "2026-12-07T10:00:00.000Z", "2026-12-07T14:00:00.000Z"]);
  });

  it("generates exactly nine weekly points and returns to Monday", () => {
    const points = sequence({ kind: "calendar", unit: "week", daysOfWeek: [0, 1, 2], daySchedule: { kind: "times", times: ["08:00", "10:00", "14:00"] } }, 10);
    expect(points[8]).toBe("2026-12-09T14:00:00.000Z");
    expect(points[9]).toBe("2026-12-14T08:00:00.000Z");
  });

  it.each(["day", "week", "month"] as const)("resets a %s window from its daily start and includes only aligned endpoints", unit => {
    const frequency: RoutineFrequency = { kind: "calendar", unit, daySchedule: { kind: "window", start: "08:00", end: "18:00", everyMinutes: 120 },
      ...(unit === "week" ? { daysOfWeek: [0, 1, 2, 3] } : {}), ...(unit === "month" ? { daysOfMonth: [7, 15] } : {}) };
    expect(sequence(frequency, 6).map(at => at.slice(11, 16))).toEqual(["08:00", "10:00", "12:00", "14:00", "16:00", "18:00"]);
    const fourHours = { ...frequency, daySchedule: { kind: "window" as const, start: "08:00", end: "18:00", everyMinutes: 240 } };
    expect(sequence(fourHours, 3).map(at => at.slice(11, 16))).toEqual(["08:00", "12:00", "16:00"]);
  });

  it("resets weekly windows after four selected days and monthly windows after each selected date", () => {
    const daySchedule = { kind: "window" as const, start: "08:00", end: "18:00", everyMinutes: 120 };
    expect(sequence({ kind: "calendar", unit: "week", daysOfWeek: [0, 1, 2, 3], daySchedule }, 25)[24]).toBe("2026-12-14T08:00:00.000Z");
    const monthly = sequence({ kind: "calendar", unit: "month", daysOfMonth: [1, 15], daySchedule }, 13, "2026-12-01T00:00:00.000Z");
    expect(monthly[11]).toBe("2026-12-15T18:00:00.000Z");
    expect(monthly[12]).toBe("2027-01-01T08:00:00.000Z");
    expect(sequence({ kind: "calendar", unit: "month", daysOfMonth: [31], daySchedule }, 1, "2027-02-01T00:00:00.000Z")[0]).toBe("2027-03-31T08:00:00.000Z");
  });

  it("uses inclusive date bounds, strict future minutes and permits one point for a long interval", () => {
    const frequency: RoutineFrequency = { kind: "calendar", unit: "day", daySchedule: { kind: "window", start: "08:00", end: "18:00", everyMinutes: 1440 } };
    expect(sequence(frequency, 2, "2026-12-06T00:00:00.000Z", "UTC", { from: "2026-12-07", to: "2026-12-07" })).toEqual(["2026-12-07T08:00:00.000Z"]);
    expect(sequence(frequency, 1, "2026-12-07T08:00:00.000Z")[0]).toBe("2026-12-08T08:00:00.000Z");
    expect(sequence({ kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["08:00", "08:01"] } }, 2)).toHaveLength(2);
    expect(sequence({ kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["00:00"] } }, 1, "2026-12-06T23:00:00.000Z", "UTC", { from: "2026-12-07" })).toEqual(["2026-12-07T00:00:00.000Z"]);
    expect(sequence({ kind: "interval", hours: 5 }, 1, "2026-12-07T00:00:00.000Z", "UTC", { from: "2026-12-10" })).toEqual(["2026-12-10T04:00:00.000Z"]);
  });

  it("skips missing DST slots and chooses the earlier repeated minute", () => {
    const frequency: RoutineFrequency = { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["01:30", "02:30", "03:30"] } };
    expect(sequence(frequency, 3, "2026-03-08T05:00:00.000Z", "America/New_York")).toEqual(["2026-03-08T06:30:00.000Z", "2026-03-08T07:30:00.000Z", "2026-03-09T05:30:00.000Z"]);
    expect(sequence(frequency, 2, "2026-11-01T05:30:00.000Z", "America/New_York")).toEqual(["2026-11-01T07:30:00.000Z", "2026-11-01T08:30:00.000Z"]);
    expect(sequence({ kind: "calendar", unit: "day", daySchedule: { kind: "window", start: "01:00", end: "04:00", everyMinutes: 30 } }, 5, "2026-03-08T05:00:00.000Z", "America/New_York")).toEqual(["2026-03-08T06:00:00.000Z", "2026-03-08T06:30:00.000Z", "2026-03-08T07:00:00.000Z", "2026-03-08T07:30:00.000Z", "2026-03-08T08:00:00.000Z"]);
  });

  it("chooses the earlier repeated time in positive-offset and half-hour DST zones", () => {
    const frequency: RoutineFrequency = { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["02:30"] } };
    expect(sequence(frequency, 1, "2026-10-24T23:00:00.000Z", "Europe/Berlin")).toEqual(["2026-10-25T00:30:00.000Z"]);
    expect(sequence({ ...frequency, daySchedule: { kind: "times", times: ["01:45"] } }, 1, "2026-04-04T13:00:00.000Z", "Australia/Lord_Howe")).toEqual(["2026-04-04T14:45:00.000Z"]);
  });

  it.each([
    { unit: "day", daySchedule: { kind: "times", times: [] } },
    { unit: "day", daySchedule: { kind: "times", times: ["24:00"] } },
    { unit: "week", daysOfWeek: [], daySchedule: { kind: "times", times: ["09:00"] } },
    { unit: "week", daySchedule: { kind: "times", times: ["09:00"] } },
    { unit: "month", daysOfMonth: [32], daySchedule: { kind: "times", times: ["09:00"] } },
    { unit: "day", daysOfWeek: [0], daySchedule: { kind: "times", times: ["09:00"] } },
    ...[0, 4, 5.5, NaN, Infinity].map(everyMinutes => ({ unit: "day", daySchedule: { kind: "window", start: "08:00", end: "18:00", everyMinutes } })),
    ...["08:00", "02:00"].map(end => ({ unit: "day", daySchedule: { kind: "window", start: "08:00", end, everyMinutes: 30 } })),
    { unit: "day", daySchedule: { kind: "unknown" } },
  ])("rejects malformed calendar selection %#", frequency => {
    expect(() => createRoutine({ ...base, frequency: { kind: "calendar", ...frequency } as RoutineFrequency })).toThrow();
  });
});
