/* The fake async ports intentionally return immediate promises. */
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { describe, expect, it, vi } from "vitest";

import { AutomationService } from "../../src/main/application/automation/automation-service";
import type { AutomationRecord, AutomationStore } from "../../src/main/application/ports/automation";
import { DomainError } from "../../src/main/domain/errors";
import { createRoutine } from "../../src/main/domain/automation/routine";

const NOW = new Date("2026-01-01T00:00:00.000Z");

function record(options: { complete?: boolean; optional?: boolean; blocked?: boolean } = {}): AutomationRecord {
  const routine = createRoutine({
    createdAt: NOW.toISOString(),
    ...(options.optional ? { from: "2026-01-01", lastRunAt: "2026-01-01T01:00:00.000Z", pendingTriggerAt: "2026-01-01T02:00:00.000Z", preferredPartnerId: "partner_1", to: "2026-12-31" } : {}),
    frequency: { at: "2026-01-02T00:00:00.000Z", kind: "once" },
    name: "Routine",
    prompt: options.optional ? "Prompt" : "P",
    routineId: "routine_1",
    workbenchId: "workbench_1",
  });
  return {
    ...routine,
    ...(options.optional ? { createIdempotencyKey: "create-key", nextRunAt: "2026-01-02T00:00:00.000Z" } : {}),
    runs: options.complete ? [{
      completedAt: "2026-01-01T03:00:00.000Z", inputId: "input_1", occurrenceAt: "2026-01-01T03:00:00.000Z", queuedAt: "2026-01-01T02:00:00.000Z",
      reasonCode: options.blocked ? "workbench_unavailable" : "reason", result: options.blocked ? "BLOCKED" : "COMPLETED", runId: "run_1", mergeCount: 2,
      status: options.blocked ? "BLOCKED" : "COMPLETED", triggeredAt: "2026-01-01T02:00:00.000Z",
    }] : [],
  };
}

function dependencies(store: Partial<AutomationStore>, options: {
  workspaceStatus?: string | null;
  workbench?: boolean;
  partnerStatus?: string;
} = {}) {
  return {
    clock: { now: () => new Date(NOW) },
    ids: { next: (kind: string) => `${kind}_generated` },
    store: store as AutomationStore,
    workbenches: {
      getWorkbench: vi.fn(async () => options.workbench === false ? null : ({ workbenchId: "workbench_1" } as never)),
      listSummaries: vi.fn(async () => []),
    },
    ...(options.workspaceStatus === null ? { workspaces: { getWorkspace: vi.fn(async () => null) } } : options.workspaceStatus === undefined ? {} : { workspaces: { getWorkspace: vi.fn(async () => ({ status: options.workspaceStatus })) } }),
    ...(options.partnerStatus === undefined ? {} : { partners: { inspect: vi.fn(async () => ({ status: options.partnerStatus } as never)) } }),
  } as ConstructorParameters<typeof AutomationService>[0];
}

function input(overrides: Partial<Parameters<AutomationService["create"]>[0]> = {}) {
  return {
    frequency: { at: "2026-01-02T00:00:00.000Z", kind: "once" as const },
    name: "New routine", prompt: "Do this", workbenchId: "workbench_1", ...overrides,
  };
}

describe("AutomationService", () => {
  it("previews the current draft with the host timezone without touching persistence or IDs", () => {
    const deps = dependencies({});
    const ids = vi.spyOn(deps.ids, "next");
    const lookup = vi.spyOn(deps.workbenches, "getWorkbench");
    const service = new AutomationService(deps);
    const preview = service.preview({ frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["14:00", "08:00"] } } });
    expect(preview).toMatchObject({ calculatedAt: NOW.toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, status: "READY" });
    expect(preview.occurrences).toHaveLength(5);
    expect(preview.frequency).toMatchObject({ daySchedule: { times: ["08:00", "14:00"] } });
    expect(ids).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    expect(preview).not.toHaveProperty("prompt");
  });

  it("distinguishes finite empty plans from a bounded search and preserves legacy interval anchors", () => {
    const service = new AutomationService(dependencies({}));
    expect(service.preview({ frequency: { kind: "once", at: "2025-12-31T00:00:00.000Z" } })).toMatchObject({ status: "EMPTY", occurrences: [] });
    expect(service.preview({ frequency: { kind: "rrule", rule: "FREQ=YEARLY;INTERVAL=100;BYMONTH=2;BYMONTHDAY=30" } }).status).toBe("LIMIT");
    expect(service.preview({ frequency: { kind: "interval", hours: 2, anchorAt: "2026-01-01T00:15:00.000Z" }, createdAt: "2025-12-01T00:00:00.000Z" }).occurrences[0]?.at).toBe("2026-01-01T00:15:00.000Z");
  });

  it("keeps an overdue persisted occurrence during content edits and schedules changed calendar rules strictly after now", async () => {
    const current: AutomationRecord = { ...record(), frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["17:00"] } }, nextRunAt: "2025-12-31T08:00:00.000Z" };
    const update = vi.fn(async (_routineId: string, _patch: Parameters<AutomationStore["update"]>[1], _key?: string) => current);
    const service = new AutomationService(dependencies({ get: vi.fn(async () => current), update }));
    await service.update(current.routineId, { name: "Renamed" });
    expect(update).toHaveBeenLastCalledWith(current.routineId, expect.objectContaining({ nextRunAt: current.nextRunAt }), undefined);
    const localNow = new Intl.DateTimeFormat("sv-SE", { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(NOW);
    await service.update(current.routineId, { frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: [localNow] } } });
    const nextAt = update.mock.calls.at(-1)?.[1]?.nextRunAt;
    expect(new Date(nextAt ?? "").getTime()).toBeGreaterThan(NOW.getTime());
  });

  it("rejects a new empty calendar while permitting content edits to an expired one", async () => {
    const store: Partial<AutomationStore> = { countActive: vi.fn(async () => 0), create: vi.fn(async value => value) };
    const service = new AutomationService(dependencies(store));
    await expect(service.create(input({ frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["08:00"] } }, to: "2025-12-31" }))).rejects.toMatchObject({ code: "routine_no_future_occurrence" });
    const expired: AutomationRecord = { ...record(), frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["08:00"] } }, to: "2025-12-31" };
    await expect(new AutomationService(dependencies({ get: vi.fn(async () => expired), update: vi.fn(async () => expired) })).update(expired.routineId, { name: "History" })).resolves.toMatchObject({ lifecycle: "EXPIRED" });
  });

  it("requires calendar-aware clients to explicitly change a calendar to a legacy schedule", async () => {
    const current: AutomationRecord = { ...record(), frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "times", times: ["08:00", "10:00"] } } };
    const service = new AutomationService(dependencies({ get: vi.fn(async () => current), update: vi.fn(async () => current) }));
    await expect(service.update(current.routineId, { frequency: { kind: "cycle", unit: "day", localTime: "09:00" } })).rejects.toMatchObject({ code: "routine_schedule_upgrade_required" });
    await expect(service.update(current.routineId, { frequency: { kind: "interval", hours: 1 }, scheduleVersion: 2 })).resolves.toMatchObject({ routineId: current.routineId });
  });

  it("resolves local one-time input in the host timezone through the preview calculator", () => {
    const result = new AutomationService(dependencies({})).preview({ frequency: { kind: "once", at: "2000-01-01T00:00:00.000Z" }, localAt: "2027-06-01T09:15" });
    expect(result.status).toBe("READY");
    expect(result.occurrences).toHaveLength(1);
    expect(result.occurrences[0]?.localTime).toContain("2027-06-01 09:15");
    expect(result.frequency).toMatchObject({ at: result.occurrences[0]?.at });
  });

  it("resolves a local RRULE start and limits the preview to inclusive dates", () => {
    const result = new AutomationService(dependencies({})).preview({
      frequency: { kind: "rrule", rule: "FREQ=DAILY" }, localDtStart: "2027-06-01T09:15",
      from: "2027-06-02", to: "2027-06-03",
    });
    expect(result.status).toBe("READY");
    expect(result.occurrences.map(item => item.localTime.slice(0, 16))).toEqual(["2027-06-02 09:15", "2027-06-03 09:15"]);
    expect(result.frequency).toMatchObject({ kind: "rrule", dtStart: expect.any(String) });
  });

  it("does not retarget an active routine, but resolves the new goal Workbench when idle", async () => {
    const current = record();
    const hasLiveRun = vi.fn(async () => true);
    const update = vi.fn(async (_id: string, _patch: Parameters<AutomationStore["update"]>[1]) => current);
    const inspectGoal = vi.fn(async () => ({ goalId: "new-goal", state: "COMPLETED" as const, workbenchId: "workbench_2" }));
    const service = new AutomationService(dependencies({ get: vi.fn(async () => current), hasLiveRun, update, inspectGoal }));
    const target = { kind: "GOAL_CONTINUATION" as const, goalId: "new-goal" };
    await expect(service.update(current.routineId, { target })).rejects.toMatchObject({ code: "routine_target_busy" });
    expect(update).not.toHaveBeenCalled();
    hasLiveRun.mockResolvedValueOnce(false);
    await service.update(current.routineId, { target });
    expect(update).toHaveBeenCalledWith(current.routineId, expect.objectContaining({ target, workbenchId: "workbench_2" }), undefined);
  });

  it("projects safe list and detail DTOs without prompt text", async () => {
    const full = record({ complete: true, optional: true, blocked: true });
    const minimal = record();
    const store: Partial<AutomationStore> = { get: vi.fn(async () => full), list: vi.fn(async () => [full, minimal]) };
    const service = new AutomationService(dependencies(store));
    const list = await service.list();
    expect(list[0]).toMatchObject({ lifecycle: "BLOCKED", promptConfigured: true, target: { kind: "NEW_GOAL" }, runs: [{ completedAt: "2026-01-01T03:00:00.000Z" }] });
    expect(list[0]).not.toHaveProperty("prompt");
    expect((await service.get(" routine_1 ")).routineId).toBe("routine_1");
    await expect(service.get(" ")).rejects.toMatchObject({ code: "routine_id_invalid" });
    (store.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    await expect(service.get("missing")).rejects.toMatchObject({ code: "routine_not_found" });
  });

  it("derives a continuation Workbench from its live goal and rejects unavailable targets", async () => {
    const current = record();
    const inspectGoal = vi.fn(async () => ({ goalId: "goal_1", state: "COMPLETED" as const, workbenchId: "workbench_1" }));
    const store: Partial<AutomationStore> = {
      countActive: vi.fn(async () => 0),
      create: vi.fn(async (value) => value),
      inspectGoal,
    };
    const service = new AutomationService(dependencies(store));
    const created = await service.create({
      frequency: { at: "2026-01-02T00:00:00.000Z", kind: "once" }, name: "Continue", prompt: "继续检查",
      target: { goalId: "goal_1", kind: "GOAL_CONTINUATION" },
    } as never);
    expect(created).toMatchObject({ target: { goalId: "goal_1", kind: "GOAL_CONTINUATION" }, workbenchId: "workbench_1" });
    expect(store.create).toHaveBeenCalledWith(expect.objectContaining({ target: { goalId: "goal_1", kind: "GOAL_CONTINUATION" }, workbenchId: "workbench_1" }));
    inspectGoal.mockResolvedValueOnce(null as never);
    await expect(service.create({ frequency: current.frequency, name: "Missing", prompt: "继续", target: { goalId: "missing", kind: "GOAL_CONTINUATION" } } as never)).rejects.toMatchObject({ code: "routine_goal_invalid" });
  });

  it("validates create idempotency, Workbench readiness, partner preference and the limit", async () => {
    const existing = record({ optional: true });
    const replayStore: Partial<AutomationStore> = { countActive: vi.fn(async () => 0), getByCreateIdempotencyKey: vi.fn(async () => existing) };
    const replay = new AutomationService(dependencies(replayStore));
    expect((await replay.create(input(), " create-key ")).routineId).toBe(existing.routineId);
    await expect(replay.create(input(), " ")).rejects.toMatchObject({ code: "idempotency_key_invalid" });
    await expect(replay.create(input(), "x".repeat(241))).rejects.toMatchObject({ code: "idempotency_key_invalid" });

    const limitStore: Partial<AutomationStore> = { countActive: vi.fn(async () => 30) };
    await expect(new AutomationService(dependencies(limitStore)).create(input())).rejects.toMatchObject({ code: "routine_limit_reached" });
    const invalidWorkbench = new AutomationService(dependencies({ countActive: vi.fn(async () => 0) }, { workbench: false }));
    await expect(invalidWorkbench.create(input())).rejects.toMatchObject({ code: "routine_workbench_invalid" });
    const provisioning = new AutomationService(dependencies({ countActive: vi.fn(async () => 0) }, { workspaceStatus: "PROVISIONING" }));
    await expect(provisioning.create(input())).rejects.toMatchObject({ code: "routine_workbench_unavailable" });
    const missingWorkspace = new AutomationService(dependencies({ countActive: vi.fn(async () => 0) }, { workspaceStatus: null }));
    await expect(missingWorkspace.create(input())).rejects.toMatchObject({ code: "routine_workbench_unavailable" });
  });

  it("creates a routine, including optional fields, and checks partner state", async () => {
    const store: Partial<AutomationStore> = { countActive: vi.fn(async () => 0), create: vi.fn(async (value) => ({ ...value, routineId: value.routineId, runs: [] })) };
    const service = new AutomationService(dependencies(store, { workspaceStatus: "READY", partnerStatus: "ACTIVE" }));
    const result = await service.create(input({ from: "2026-01-01", preferredPartnerId: "partner_1", to: "2026-12-31" }), "key");
    expect(result).toMatchObject({ name: "New routine", promptConfigured: true });
    expect(store.create).toHaveBeenCalledWith(expect.objectContaining({ createIdempotencyKey: "key", from: "2026-01-01", preferredPartnerId: "partner_1", to: "2026-12-31" }));
    const noPartnerService = new AutomationService(dependencies({ countActive: vi.fn(async () => 0) }));
    await expect(noPartnerService.create(input({ preferredPartnerId: "partner_1" }))).rejects.toMatchObject({ code: "routine_partner_invalid" });
    const inactive = new AutomationService(dependencies({ countActive: vi.fn(async () => 0) }, { partnerStatus: "DISABLED" }));
    await expect(inactive.create(input({ preferredPartnerId: "partner_1" }))).rejects.toMatchObject({ code: "routine_partner_invalid" });
  });

  it("updates, toggles and deletes with safe mutation behavior", async () => {
    const current = record({ optional: true });
    const store: Partial<AutomationStore> = {
      get: vi.fn(async () => current),
      update: vi.fn(async () => current),
      softDelete: vi.fn(async () => current),
    };
    const service = new AutomationService(dependencies(store, { workspaceStatus: "READY", partnerStatus: "ACTIVE" }));
    const updated = await service.update("routine_1", {
      enabled: false, from: null, frequency: { kind: "interval", hours: 1 }, name: "Changed", preferredPartnerId: null,
      prompt: "New prompt", to: null, workbenchId: "workbench_1",
    }, "update-key");
    expect(updated.routineId).toBe("routine_1");
    expect(store.update).toHaveBeenCalledWith("routine_1", expect.objectContaining({ enabled: false, from: null, preferredPartnerId: null, to: null }), "update-key");
    await service.setEnabled("routine_1", true);
    await service.delete("routine_1", "delete-key");
    expect(store.softDelete).toHaveBeenCalledWith("routine_1", expect.any(String), "delete-key");
    (store.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    await expect(service.update("routine_1", {})).rejects.toMatchObject({ code: "routine_not_found" });
    (store.softDelete as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    await expect(service.delete("routine_1")).rejects.toMatchObject({ code: "routine_not_found" });
    await expect(service.update("routine_1", {}, " ")).rejects.toMatchObject({ code: "idempotency_key_invalid" });
  });

  it("protects prompt reveal and immediate execution behind validation", async () => {
    const current = record({ optional: true });
    const store: Partial<AutomationStore> = {
      get: vi.fn(async () => current),
      revealPrompt: vi.fn(async () => ({ prompt: "secret" })),
      runNow: vi.fn(async () => ({ inputId: "input", routineId: "routine_1", runId: "run" })),
    };
    const service = new AutomationService(dependencies(store));
    expect(await service.revealPrompt("routine_1")).toEqual({ prompt: "secret" });
    expect(await service.promptForExecution("routine_1")).toEqual({ prompt: "Prompt" });
    await expect(service.runNow("routine_1", " ")).rejects.toMatchObject({ code: "idempotency_key_invalid" });
    await expect(service.runNow("routine_1", "x".repeat(241))).rejects.toMatchObject({ code: "idempotency_key_invalid" });
    await expect(service.runNow("routine_1", "key")).resolves.toMatchObject({ routineId: "routine_1" });
    (store.revealPrompt as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    await expect(service.revealPrompt("routine_1")).rejects.toMatchObject({ code: "routine_not_found" });
    (store.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    await expect(service.promptForExecution("routine_1")).resolves.toBeNull();
    (store.runNow as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    await expect(service.runNow("routine_1", "key-2")).rejects.toMatchObject({ code: "routine_not_found" });
    await expect(service.runNow(" ", "key")).rejects.toBeInstanceOf(DomainError);
  });
});
