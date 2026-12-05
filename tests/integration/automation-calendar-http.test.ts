import { describe, expect, it } from "vitest";

import { AutomationService } from "../../src/main/application/automation/automation-service";
import { SqliteAutomationStore } from "../../src/main/infrastructure/persistence/sqlite-automation-store";
import { createApiHandler } from "../../src/main/interfaces/http/api-handler";
import { startRuntimeListeners } from "../../src/main/interfaces/http/runtime-listeners";
import type { AutomationDto, AutomationPreviewDto } from "../../src/shared/automation";
import { createRuntimeFixture } from "../support/runtime-fixture";

describe("AC-63-CAL authoritative HTTP preview and persistence", () => {
  it("authenticates previews without side effects and round-trips a calendar through duplicate and restarted claims", async () => {
    const fixture = await createRuntimeFixture();
    const store = new SqliteAutomationStore(fixture.database);
    const automation = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
    const listeners = await startRuntimeListeners({ handler: createApiHandler({ ...fixture, automation }), loopbackPort: 0 });
    try {
      const url = `${listeners.loopback.url}/api/v1/automations`;
      const plan = { frequency: { kind: "calendar", unit: "day", daySchedule: { kind: "window", start: "08:00", end: "18:00", everyMinutes: 120 } } };
      expect((await fetch(`${url}/preview`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(plan) })).status).toBe(401);
      const nonce = await fixture.auth.issueDesktopBootstrap();
      const authenticated = await fetch(`${listeners.loopback.url}/api/v1/auth/bootstrap`, { method: "POST", headers: { "content-type": "application/json", origin: "null" }, body: JSON.stringify({ nonce: nonce.nonce }) });
      const cookie = authenticated.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("Expected disposable desktop authentication");
      const grant = await authenticated.json() as { csrfToken: string };
      const headers = { "content-type": "application/json", cookie, origin: "null", "x-csrf-token": grant.csrfToken };
      const businessCounts = () => fixture.database.transaction(db => ["joi_automations", "joi_automation_runs", "joi_inbox_messages", "outbox"].map(table => db.prepare(`SELECT count(*) AS count FROM ${table}`).get()));
      const before = businessCounts();
      const response = await fetch(`${url}/preview`, { method: "POST", headers, body: JSON.stringify(plan) });
      expect(response.status).toBe(200);
      const preview = await response.json() as AutomationPreviewDto;
      expect(preview).toMatchObject({ status: "READY", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, frequency: plan.frequency });
      expect(preview.occurrences).toHaveLength(5);
      expect(preview).not.toHaveProperty("prompt");
      expect(businessCounts()).toEqual(before);
      const withoutCsrf = await fetch(`${url}/preview`, { method: "POST", headers: { "content-type": "application/json", cookie, origin: "null" }, body: JSON.stringify(plan) });
      expect(withoutCsrf.status).toBe(403);
      const malformed = await fetch(`${url}/preview`, { method: "POST", headers, body: JSON.stringify({ frequency: { ...plan.frequency, daySchedule: { kind: "times", times: [] } } }) });
      expect(malformed.status).toBe(400);

      const workbench = await fixture.workbenchRegistry.create({ name: "Calendar WB", personaSummary: "Synthetic", projectLabel: "Calendar", scopeSummary: "Synthetic calendar" });
      fixture.database.transaction(db => db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(workbench.workbenchId));
      const create = await fetch(url, { method: "POST", headers: { ...headers, "idempotency-key": "calendar-create" }, body: JSON.stringify({ ...plan, name: "Calendar check", prompt: "Synthetic instruction", workbenchId: workbench.workbenchId }) });
      expect(create.status).toBe(201);
      const saved = await create.json() as AutomationDto;
      expect(saved.frequency).toEqual(plan.frequency);
      expect(saved.nextRunAt).toBe(preview.occurrences[0]?.at);
      const legacyOverwrite = await fetch(`${url}/${saved.routineId}`, { method: "PATCH", headers: { ...headers, "idempotency-key": "outdated-editor" }, body: JSON.stringify({ frequency: { kind: "cycle", unit: "day", localTime: "09:00" } }) });
      expect(legacyOverwrite.status).toBe(400);
      expect(await legacyOverwrite.json()).toMatchObject({ code: "routine_schedule_upgrade_required" });
      expect((await store.get(saved.routineId))?.frequency).toEqual(plan.frequency);
      const lastDue = preview.occurrences[2]?.at;
      if (lastDue === undefined) throw new Error("Expected three preview occurrences");
      fixture.clock.advance(new Date(lastDue).getTime() - fixture.clock.now().getTime());
      const claim = () => new SqliteAutomationStore(fixture.database).claimDue({ now: fixture.clock.now().toISOString(), timezone: preview.timezone });
      expect(await claim()).toHaveLength(1);
      expect(await claim()).toHaveLength(0);
      const loaded = await new SqliteAutomationStore(fixture.database).get(saved.routineId);
      expect(loaded).toMatchObject({ frequency: plan.frequency, nextRunAt: preview.occurrences[3]?.at, runs: [{ mergeCount: 2, occurrenceAt: lastDue, status: "PENDING" }] });
      expect(fixture.database.transaction(db => db.prepare("SELECT count(*) AS count FROM joi_inbox_messages WHERE automation_routine_id=?").get(saved.routineId))).toEqual({ count: 1 });
    } finally { await listeners.close(); await fixture.close(); }
  });
});
