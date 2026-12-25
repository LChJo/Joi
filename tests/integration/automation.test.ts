import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

import { AutomationService } from "../../src/main/application/automation/automation-service";
import { SqliteAutomationStore } from "../../src/main/infrastructure/persistence/sqlite-automation-store";
import { SqliteDesktopChat } from "../../src/main/infrastructure/persistence/sqlite-desktop-chat";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository";
import { queryPublishedWorkbenchResults } from "../../src/main/infrastructure/persistence/sqlite-goal-result-history";
import { appendGoalRequirementSource, SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository";
import { createRuntimeFixture } from "../support/runtime-fixture";

function insertGoal(fixture: Awaited<ReturnType<typeof createRuntimeFixture>>, input: {
  canceled?: boolean;
  failed?: boolean;
  inputId: string;
  status: "CONSUMED" | "PENDING";
  workbenchId: string;
}) {
  const now = fixture.clock.now().toISOString();
  fixture.database.transaction((connection) => connection.prepare(`INSERT INTO joi_inbox_messages
    (input_id, idempotency_key, body, status, workbench_id, canceled_at, failed_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    input.inputId, `key:${input.inputId}`, `Goal ${input.inputId}`, input.status, input.workbenchId,
    input.canceled ? now : null, input.failed ? now : null, now, now,
  ));
}

describe("Routine persistence", () => {
  it.each(["manual", "scheduled", "recovered"] as const)("AC-63 preserves the original Routine title for a %s new goal", async (mode) => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Routine WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const name = "每日消息待办整理";
      const prompt = "提取消息中的待办事项";
      const title = `${name}：${prompt}`;
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 }, name, prompt, workbenchId: workbench.workbenchId });
      const ready = () => fixture.database.transaction(db => db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(workbench.workbenchId));
      const claim = () => store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      if (mode !== "recovered") ready();
      const trigger = mode === "manual" ? await store.runNow({ routineId: routine.routineId, inputId: "manual-goal", idempotencyKey: "manual", now: fixture.clock.now().toISOString() }) : await (async () => {
        fixture.clock.advance(60 * 60 * 1_000);
        if (mode === "recovered") { expect(await claim()).toEqual([]); ready(); }
        return (await claim())[0];
      })();
      const goalId = trigger?.inputId;
      if (goalId === undefined) throw new Error("Missing scheduled goal");
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      const chat = new SqliteDesktopChat(fixture.database);
      const assertTitle = async () => {
        expect(chat.task(goalId).original).toBe(title);
        expect(chat.read().goals.find(item => item.goalId === goalId)?.routine).toEqual({ name });
        expect((await feed.load(fixture.clock.now())).goals.find(goal => goal.goalId === goalId)?.title).toBe(title);
        expect(await feed.loadGoalDetail(goalId, {})).toMatchObject({ fullTitle: title });
      };
      await assertTitle();
      expect(fixture.database.transaction(db => db.prepare("SELECT body FROM joi_inbox_messages WHERE input_id=?").get(goalId)?.body))
        .toBe("Execute Routine once. routineId=" + routine.routineId);
      await service.update(routine.routineId, { name: "Renamed Routine", prompt: "Updated instruction" });
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET body=body || ?, automation_routine_id=NULL WHERE input_id=?")
        .run("\n[超时自动推荐，非人工回答或授权] source=TIMEOUT_DEFAULT", goalId));
      await assertTitle();
      await service.delete(routine.routineId);
      await assertTitle();
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_goal_result_history (result_id,goal_input_id,source_key,completed_at,status,body)
          VALUES ('published-result',?,'synthetic-result',?,'COMPLETED','Synthetic conclusion')`).run(goalId, fixture.clock.now().toISOString());
        expect(queryPublishedWorkbenchResults(db, workbench.workbenchId, 10)?.items[0]?.title).toBe(title);
      });
    } finally { await fixture.close(); }
  });

  it("AC-63 retargets an independent schedule and reuses the selected input on the next tick", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { workbenchId } = await fixture.workbenchRegistry.create({
        name: "Editorial", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope",
      });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const schedule = await service.create({
        frequency: { kind: "interval", hours: 1 }, name: "Weekly", prompt: "Check", workbenchId,
      });
      insertGoal(fixture, { inputId: "chosen", failed: true, status: "CONSUMED", workbenchId });
      fixture.database.transaction(db => db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(workbenchId));
      fixture.database.transaction(db => db.prepare("UPDATE joi_automations SET preferred_partner_id=? WHERE routine_id=?")
        .run("retired_partner", schedule.routineId));
      const edited = await service.update(schedule.routineId, { prompt: "Recheck" });
      expect(edited).toMatchObject({ target: { kind: "NEW_GOAL" }, preferredPartnerId: "retired_partner" });
      const target = { kind: "GOAL_CONTINUATION", goalId: "chosen" } as const;
      expect(await service.update(schedule.routineId, { target })).toMatchObject({ target, enabled: schedule.enabled });
      expect(await store.get(schedule.routineId)).not.toHaveProperty("preferredPartnerId");
      expect(await store.runNow({
        routineId: schedule.routineId, inputId: "unused", idempotencyKey: "linked", now: fixture.clock.now().toISOString(),
      })).toMatchObject({ inputId: "chosen" });
    } finally { await fixture.close(); }
  });

  it("AC-63 repairs legacy Routine goal titles without changing ordinary goals or their input bodies", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Legacy Routine WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Original Routine", prompt: "Check synthetic work", workbenchId: workbench.workbenchId });
      const now = fixture.clock.now().toISOString();
      const run = await store.runNow({ routineId: routine.routineId, inputId: "legacy-automation", idempotencyKey: "legacy-run", now });
      if (run === null) throw new Error("Missing legacy run");
      fixture.database.transaction(db => appendGoalRequirementSource(db, "legacy-automation", "Check synthetic work", "ROUTINE", run.runId));
      await store.runNow({ routineId: routine.routineId, inputId: "legacy-unstarted", idempotencyKey: "legacy-unstarted", now });
      await service.update(routine.routineId, { prompt: "Updated instruction" });
      insertGoal(fixture, { inputId: "ordinary-goal", failed: true, status: "CONSUMED", workbenchId: workbench.workbenchId });
      fixture.database.transaction(db => db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(workbench.workbenchId));
      const continuation = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Continuation Routine", prompt: "Continue", target: { kind: "GOAL_CONTINUATION", goalId: "ordinary-goal" } });
      expect(await store.runNow({ routineId: continuation.routineId, inputId: "unused", idempotencyKey: "continue", now })).toMatchObject({ inputId: "ordinary-goal" });
      await service.delete(routine.routineId);
      const migration = await readFile("resources/migrations/129_automation_goal_titles.sql", "utf8");
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_inbox_messages SET body=body || ?, automation_routine_id=NULL WHERE input_id='legacy-automation'")
          .run("\n[超时自动推荐，非人工回答或授权] source=TIMEOUT_DEFAULT");
        const bodies = () => db.prepare("SELECT input_id,body FROM joi_inbox_messages ORDER BY input_id").all();
        const before = bodies();
        db.exec("ALTER TABLE joi_inbox_messages DROP COLUMN automation_goal_title");
        db.exec(migration);
        expect(bodies()).toEqual(before);
        expect(db.prepare("SELECT input_id,automation_goal_title FROM joi_inbox_messages WHERE input_id IN ('legacy-automation','legacy-unstarted','ordinary-goal') ORDER BY input_id").all()).toEqual([
          { input_id: "legacy-automation", automation_goal_title: "Original Routine：Check synthetic work" },
          { input_id: "legacy-unstarted", automation_goal_title: "Original Routine：Updated instruction" },
          { input_id: "ordinary-goal", automation_goal_title: null },
        ]);
      });
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      const chat = new SqliteDesktopChat(fixture.database);
      expect(chat.task("legacy-automation").original).toBe("Original Routine：Check synthetic work");
      expect(chat.read().goals.find(item => item.goalId === "legacy-automation")?.routine).toEqual({ name: "Original Routine" });
      expect(chat.task("ordinary-goal").original).toBe("Goal ordinary-goal");
      expect(chat.read().goals.find(item => item.goalId === "ordinary-goal")?.routine).toBeUndefined();
      expect(await feed.loadGoalDetail("legacy-automation", {})).toMatchObject({ fullTitle: "Original Routine：Check synthetic work" });
      expect(await feed.loadGoalDetail("ordinary-goal", {})).toMatchObject({ fullTitle: "Goal ordinary-goal" });
    } finally { await fixture.close(); }
  });

  it("AC-63 keeps internal triggers out of incomplete legacy chat records without rewriting user text", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { workbenchId } = await fixture.workbenchRegistry.create({ name: "Projection", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      const body = "Execute Routine once. routineId=routine_legacy";
      for (const inputId of ["missing-snapshot", "ordinary"]) {
        insertGoal(fixture, { inputId, workbenchId, status: "PENDING" });
      }
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_inbox_messages SET body=? WHERE input_id IN ('missing-snapshot','ordinary')").run(body);
        db.prepare("UPDATE joi_inbox_messages SET idempotency_key='automation:legacy:run-now:fixture' WHERE input_id='missing-snapshot'").run();
      });
      const chat = new SqliteDesktopChat(fixture.database);
      const goals = chat.read().goals;
      expect(chat.task("missing-snapshot").original).toBe("");
      expect(goals.find(item => item.goalId === "missing-snapshot")?.routine).toEqual({});
      expect(chat.task("ordinary").original).toBe(body);
      expect(goals.find(item => item.goalId === "ordinary")?.routine).toBeUndefined();
    } finally { await fixture.close(); }
  });

  it("KN-04 projects the 200 newest Routine run records", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Run history", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 },name: "Scan history",prompt: "Scan",workbenchId: workbench.workbenchId });
      fixture.database.transaction(db => {
        const insert = db.prepare(`INSERT INTO joi_automation_runs
          (run_id,routine_id,occurrence_at,idempotency_key,triggered_at,queued_at,completed_at,status,result,execution_sequence)
          VALUES (?,?,?,?,?,?,?,'COMPLETED','COMPLETED',?)`);
        for (let sequence = 1; sequence <= 201; sequence += 1) {
          const timestamp = new Date(fixture.clock.now().getTime() + sequence * 1000).toISOString();
          const id = `history-run-${String(sequence)}`;
          insert.run(id,routine.routineId,timestamp,id,timestamp,timestamp,timestamp,sequence);
        }
      });
      const loaded = await store.get(routine.routineId);
      expect(loaded?.runs.map(run => run.executionSequence)).toEqual(Array.from({ length: 200 }, (_, index) => 201 - index));
    } finally { await fixture.close(); }
  });

  it("KN-04 sequences admitted executions per Routine and reuses the number on retry", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Run order", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      const store = new SqliteAutomationStore(fixture.database);
      const inbox = new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const create = (name: string) => service.create({ frequency: { kind: "interval", hours: 1 },name,prompt: "Scan",workbenchId: workbench.workbenchId });
      const first = await create("First");
      const second = await create("Second");
      const now = () => fixture.clock.now().toISOString();
      const queue = (routineId: string,inputId: string) => store.runNow({ routineId,inputId,idempotencyKey: inputId,now: now() });
      const start = (inputId: string,turnId: string) => inbox.createTurn({ workbenchId: workbench.workbenchId,inputId,turnId,
        sessionId: `session-${turnId}`,createdAt: now() });
      const sequence = async (routineId: string,inputId: string) =>
        (await store.get(routineId))?.runs.find(run => run.inputId === inputId)?.executionSequence;

      await queue(first.routineId,"first-run");
      await queue(second.routineId,"second-run");
      expect(await sequence(first.routineId,"first-run")).toBeUndefined();
      expect(await sequence(second.routineId,"second-run")).toBeUndefined();
      await start("first-run","first-attempt");
      expect(await sequence(first.routineId,"first-run")).toBe(1);
      await inbox.failTurn("first-run","first-attempt",{ reasonCode: "model_source_unavailable",replaySafe: true });
      await start("first-run","second-attempt");
      expect(await sequence(first.routineId,"first-run")).toBe(1);
      await inbox.completeInput("first-run","second-attempt",{ outcome: "DIRECT_ANSWER",completionSummary: "Scan completed" });
      fixture.clock.advance(1000);
      await queue(first.routineId,"later-run");
      await start("later-run","later-attempt");
      await start("second-run","other-attempt");
      expect(await sequence(first.routineId,"later-run")).toBe(2);
      expect(await sequence(second.routineId,"second-run")).toBe(1);
    } finally { await fixture.close(); }
  });

  // AC-63: recovery checks must not manufacture new occurrence/run facts.
  it.each(["active", "canceled", "workspace"] as const)("does not write on unchanged %s continuation ticks, but merges new occurrences", async (state) => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Tick WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      insertGoal(fixture, { canceled: state === "canceled", inputId: "goal-ticks", status: state === "active" ? "PENDING" : "CONSUMED", workbenchId: workbench.workbenchId });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Ticks", prompt: "Continue", target: { goalId: "goal-ticks", kind: "GOAL_CONTINUATION" } } as never);
      const tick = () => store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      const changes = () => fixture.database.transaction((connection) => connection.prepare("SELECT total_changes() AS count").get() as { count: number }).count;
      fixture.clock.advance(60 * 60 * 1_000);
      expect(await tick()).toEqual([]);
      const blocked = await store.get(routine.routineId);
      const before = changes();
      for (let i = 0; i < 3; i += 1) {
        fixture.clock.advance(1_000);
        expect(await tick()).toEqual([]);
        expect(await store.get(routine.routineId)).toEqual(blocked);
      }
      expect(changes()).toBe(before);

      fixture.clock.advance(60 * 60 * 1_000 - 3_000);
      expect(await tick()).toEqual([]);
      const merged = await store.get(routine.routineId);
      expect(merged?.runs).toHaveLength(1);
      expect(merged?.runs[0]).toMatchObject({ runId: blocked?.runs[0]?.runId, mergeCount: 1, triggeredAt: fixture.clock.now().toISOString(), occurrenceAt: fixture.clock.now().toISOString() });
      expect(merged?.nextRunAt).not.toBe(blocked?.nextRunAt);
      const afterMerge = changes();
      fixture.clock.advance(1_000);
      expect(await tick()).toEqual([]);
      expect(changes()).toBe(afterMerge);
    } finally {
      await fixture.close();
    }
  });

  it("records cancellation once without changing the blocked trigger time", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Cancel WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      insertGoal(fixture, { inputId: "goal-cancel-ticks", status: "PENDING", workbenchId: workbench.workbenchId });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Cancel", prompt: "Continue", target: { goalId: "goal-cancel-ticks", kind: "GOAL_CONTINUATION" } } as never);
      const tick = () => store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      fixture.clock.advance(60 * 60 * 1_000);
      await tick();
      const blocked = (await store.get(routine.routineId))?.runs[0];
      fixture.clock.advance(1_000);
      fixture.database.transaction((connection) => connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED', canceled_at = ? WHERE input_id = 'goal-cancel-ticks'").run(fixture.clock.now().toISOString()));
      expect(await tick()).toEqual([]);
      expect((await store.get(routine.routineId))?.runs[0]).toEqual({ ...blocked, reasonCode: "goal_canceled" });
      const before = fixture.database.transaction((connection) => connection.prepare("SELECT total_changes() AS count").get());
      for (let i = 0; i < 3; i += 1) {
        fixture.clock.advance(1_000);
        expect(await tick()).toEqual([]);
      }
      expect(fixture.database.transaction((connection) => connection.prepare("SELECT total_changes() AS count").get())).toEqual(before);
    } finally {
      await fixture.close();
    }
  });

  it.each(["interval", "once"] as const)("preserves the %s trigger fact through a changed block reason and delayed recovery", async (kind) => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Recover WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      insertGoal(fixture, { inputId: "goal-recover-ticks", status: "PENDING", workbenchId: workbench.workbenchId });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const frequency = kind === "interval" ? { kind, hours: 1 } : { kind, at: new Date(fixture.clock.now().getTime() + 60 * 60 * 1_000).toISOString() };
      const routine = await service.create({ frequency, name: "Recover", prompt: "Continue", target: { goalId: "goal-recover-ticks", kind: "GOAL_CONTINUATION" } } as never);
      const tick = () => store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      fixture.clock.advance(60 * 60 * 1_000);
      await tick();
      const blocked = await store.get(routine.routineId);
      const schedulingFact = () => fixture.database.transaction((connection) => connection.prepare("SELECT pending_trigger_at, next_run_at, last_run_at, updated_at FROM joi_automations WHERE routine_id = ?").get(routine.routineId));
      const scheduleBefore = schedulingFact();
      fixture.clock.advance(1_000);
      fixture.database.transaction((connection) => connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = 'goal-recover-ticks'").run());
      expect(await tick()).toEqual([]);
      expect((await store.get(routine.routineId))?.runs[0]).toEqual({ ...blocked?.runs[0], reasonCode: "workbench_unavailable" });
      fixture.clock.advance(1_000);
      fixture.database.transaction((connection) => connection.prepare("UPDATE workbench_workspace_bindings SET status = 'READY' WHERE workbench_id = ?").run(workbench.workbenchId));
      expect(await tick()).toEqual([{ inputId: "goal-recover-ticks", routineId: routine.routineId, runId: blocked?.runs[0]?.runId }]);
      const recovered = await store.get(routine.routineId);
      expect(recovered?.runs[0]).toMatchObject({ status: "PENDING", mergeCount: 0, triggeredAt: blocked?.runs[0]?.triggeredAt, occurrenceAt: blocked?.runs[0]?.occurrenceAt, queuedAt: fixture.clock.now().toISOString() });
      expect(recovered?.nextRunAt).toBe(blocked?.nextRunAt);
      expect(schedulingFact()).toEqual(scheduleBefore);
      const before = fixture.database.transaction((connection) => connection.prepare("SELECT total_changes() AS count").get());
      fixture.clock.advance(1_000);
      expect(await tick()).toEqual([]);
      expect(fixture.database.transaction((connection) => connection.prepare("SELECT total_changes() AS count").get())).toEqual(before);
    } finally {
      await fixture.close();
    }
  });

  it("atomically claims a due occurrence into the ordinary Joi inbox", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Routine WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      fixture.database.transaction((connection) => connection.prepare("UPDATE workbench_workspace_bindings SET status = 'READY' WHERE workbench_id = ?").run(workbench.workbenchId));
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const created = await service.create({
        frequency: { kind: "interval", hours: 1 }, name: "Hourly", prompt: "Check open work", workbenchId: workbench.workbenchId,
      });
      fixture.clock.advance(60 * 60 * 1_000);
      const triggers = await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      expect(triggers).toHaveLength(1);
      const trigger = triggers[0];
      if (trigger === undefined) throw new Error("automation_trigger_missing");
      if (trigger.inputId === undefined) throw new Error("automation_input_missing");
      const triggerInputId = trigger.inputId;
      const inbox = fixture.database.transaction((connection) => {
        const row: unknown = connection.prepare("SELECT status, automation_routine_id, idempotency_key FROM joi_inbox_messages WHERE input_id = ?").get(triggerInputId);
        return row as Record<string, unknown>;
      });
      expect(inbox.automation_routine_id).toBe(created.routineId);
      expect(inbox.status).toBe("PENDING");
      expect(typeof inbox.idempotency_key).toBe("string");
      if (typeof inbox.idempotency_key === "string") expect(inbox.idempotency_key).toContain(`automation:${created.routineId}:`);
      const second = await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      expect(second).toHaveLength(0);
    } finally {
      await fixture.close();
    }
  });

  it("keeps one blocked fact while a Workbench is provisioning and recovers it", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Blocked WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Blocked", prompt: "Check", workbenchId: workbench.workbenchId });
      fixture.clock.advance(60 * 60 * 1_000);
      expect(await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" })).toHaveLength(0);
      const blocked = await store.get(routine.routineId);
      expect(blocked?.runs[0]?.status).toBe("BLOCKED");
      fixture.database.transaction((connection) => connection.prepare("UPDATE workbench_workspace_bindings SET status = 'READY' WHERE workbench_id = ?").run(workbench.workbenchId));
      const recovered = await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      expect(recovered).toHaveLength(1);
      expect((await store.get(routine.routineId))?.runs[0]?.status).toBe("PENDING");
    } finally {
      await fixture.close();
    }
  });

  it("replays update and delete mutations by idempotency key", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Mutation WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      fixture.database.transaction((connection) => connection.prepare("UPDATE workbench_workspace_bindings SET status = 'READY' WHERE workbench_id = ?").run(workbench.workbenchId));
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Original", prompt: "Check", workbenchId: workbench.workbenchId }, "create-key");

      const firstUpdate = await service.update(routine.routineId, { name: "Updated" }, "update-key");
      const replayedUpdate = await service.update(routine.routineId, { name: "Different retry payload" }, "update-key");
      expect(firstUpdate.name).toBe("Updated");
      expect(replayedUpdate.name).toBe("Updated");
      expect(fixture.database.transaction((connection) => connection.prepare("SELECT COUNT(*) AS count FROM joi_automation_mutations WHERE idempotency_key = ?").get("update-key") as { count: number }).count).toBe(1);

      await service.runNow(routine.routineId, "run-key");
      await service.delete(routine.routineId, "delete-key");
      await expect(service.delete(routine.routineId, "delete-key")).resolves.toBeUndefined();
      await expect(service.runNow(routine.routineId, "run-key")).resolves.toMatchObject({ lifecycle: "DELETED" });
      await expect(service.update(routine.routineId, { name: "different retry payload" }, "update-key")).resolves.toMatchObject({ lifecycle: "DELETED", name: "Updated" });
      expect((await store.get(routine.routineId))?.routineId).toBeUndefined();
      expect((await store.get(routine.routineId, true))?.enabled).toBe(false);
    } finally {
      await fixture.close();
    }
  });

  it.each([
    { allowance: 12, granted: 0, expectedGranted: 2, windowDaysOld: 0 },
    { allowance: 10, granted: 24, expectedGranted: 24, windowDaysOld: 0 },
    { allowance: 12, granted: 24, expectedGranted: 2, windowDaysOld: 1 },
  ])("continues the same goal with allowance $allowance after $granted prior grants", async ({
    allowance, granted, expectedGranted, windowDaysOld,
  }) => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Continuation WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      fixture.database.transaction((connection) => connection.prepare("UPDATE workbench_workspace_bindings SET status = 'READY' WHERE workbench_id = ?").run(workbench.workbenchId));
      insertGoal(fixture, { inputId: "goal-completed", status: "CONSUMED", workbenchId: workbench.workbenchId });
      insertGoal(fixture, { failed: true, inputId: "goal-failed", status: "CONSUMED", workbenchId: workbench.workbenchId });
      const completedAt = fixture.clock.now().toISOString();
      fixture.database.transaction((connection) => {
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-completed', 'goal-completed', ?, 'session-completed', 'COMPLETED', ?, ?)`).run(
          workbench.workbenchId, completedAt, completedAt,
        );
        connection.prepare(`INSERT INTO joi_turn_completions
          (input_id, turn_id, outcome_kind, completion_summary, completed_at, updated_at)
          VALUES ('goal-completed', 'turn-completed', 'DIRECT_ANSWER', 'previous completion', ?, ?)`).run(completedAt, completedAt);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-failed', 'goal-failed', ?, 'session-failed', 'FAILED', ?, ?)`).run(
          workbench.workbenchId, completedAt, completedAt,
        );
        const windowAt = new Date(fixture.clock.now().getTime() - windowDaysOld * 24 * 60 * 60 * 1_000).toISOString();
        connection.prepare(`INSERT INTO joi_harness_maps
          (goal_input_id, workbench_id, destination, status, continuation_used, continuation_allowance,
           scheduled_continuation_window_at, scheduled_continuation_granted, created_at, updated_at)
          VALUES ('goal-completed', ?, 'Scheduled scan', 'CLEARED', 10, 10, ?, ?, ?, ?)`)
          .run(workbench.workbenchId, windowAt, granted, completedAt, completedAt);
      });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const completedRoutine = await service.create({
        frequency: { kind: "interval", hours: 1 }, name: "Continue completed", prompt: "继续核对下一批结果",
        target: { goalId: "goal-completed", kind: "GOAL_CONTINUATION" },
      } as never);
      const failedRoutine = await service.create({
        frequency: { kind: "interval", hours: 1 }, name: "Retry failed", prompt: "修复后继续",
        target: { goalId: "goal-failed", kind: "GOAL_CONTINUATION" },
      } as never);

      expect(completedRoutine).toMatchObject({ target: { goalId: "goal-completed", kind: "GOAL_CONTINUATION" }, workbenchId: workbench.workbenchId });
      fixture.clock.advance(60 * 60 * 1_000);
      const triggers = await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      expect(triggers.map((trigger) => trigger.inputId).sort()).toEqual(["goal-completed", "goal-failed"]);
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      expect((await inbox.loadInput("goal-completed"))?.goalContext?.previousDirectTurn).toEqual({
        turnId: "turn-completed", sessionId: "session-completed", completedAt,
      });
      expect((await inbox.loadInput("goal-failed"))?.goalContext?.previousDirectTurn).toBeUndefined();
      const goals = fixture.database.transaction((connection) => connection.prepare(`SELECT input_id, status, automation_routine_id, failed_at
        FROM joi_inbox_messages WHERE input_id IN ('goal-completed', 'goal-failed') ORDER BY input_id`).all() as Record<string, unknown>[]);
      expect(goals).toEqual([
        expect.objectContaining({ automation_routine_id: completedRoutine.routineId, failed_at: null, input_id: "goal-completed", status: "PENDING" }),
        expect.objectContaining({ automation_routine_id: failedRoutine.routineId, failed_at: null, input_id: "goal-failed", status: "PENDING" }),
      ]);
      expect(fixture.database.transaction((connection) => connection.prepare("SELECT COUNT(*) AS count FROM joi_inbox_messages").get() as { count: number }).count).toBe(2);
      expect((await store.get(completedRoutine.routineId))?.runs[0]?.status).toBe("PENDING");
      expect((await store.get(failedRoutine.routineId))?.runs[0]?.status).toBe("PENDING");
      expect(fixture.database.transaction((db) => db.prepare(
        "SELECT status, continuation_used, continuation_allowance, scheduled_continuation_granted FROM joi_harness_maps WHERE goal_input_id='goal-completed'",
      ).get())).toEqual({ status: "ACTIVE", continuation_used: 10, continuation_allowance: allowance, scheduled_continuation_granted: expectedGranted });
      expect(await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" })).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("expires only explicitly execution-scoped requirements and bounds the new cycle budget", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "Cycle", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      insertGoal(fixture, { inputId: "cycle", status: "CONSUMED", workbenchId: wb.workbenchId });
      const now = fixture.clock.now().toISOString();
      const persistent = { id: "persistent", kind: "OBJECTIVE", text: "Deliver report", mandatory: true, scope: "GLOBAL", source: { sourceRevision: 1, start: 0, end: 1 } };
      const temporary = { ...persistent, id: "temporary", text: "Check this occurrence", lifetime: "EXECUTION" };
      fixture.database.transaction(db => {
        db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(wb.workbenchId);
        db.prepare("INSERT INTO joi_goal_requirements VALUES ('cycle',?,1,0)").run(wb.workbenchId);
        db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('cycle',1,?)").run(JSON.stringify([persistent, temporary]));
        db.prepare(`INSERT INTO joi_harness_maps (goal_input_id,workbench_id,destination,status,continuation_used,continuation_allowance,created_at,updated_at)
          VALUES ('cycle',?,'scan','CLEARED',10,20,?,?)`).run(wb.workbenchId, now, now);
      });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Cycle", prompt: "Repeat", target: { kind: "GOAL_CONTINUATION", goalId: "cycle" } });
      fixture.clock.advance(60 * 60 * 1000);
      const [trigger] = await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      if (trigger === undefined) throw new Error("Expected scheduled occurrence");
      expect((await new SqliteJoiInboxRepository(fixture.database, fixture.clock).loadInput("cycle"))?.automationExecutionPrompt).toBe("Repeat");
      fixture.database.transaction(db => appendGoalRequirementSource(db, "cycle", "Current occurrence correction"));
      const contract = await new SqliteGoalRequirementsRepository(fixture.database).ensure({ goalInputId: "cycle", workbenchId: wb.workbenchId, executionKey: trigger.runId, executionPrompt: "Repeat" });
      expect(contract).toMatchObject({ latestRoutineSourceRevision: 2, sourceRevision: 3 });
      expect(fixture.database.transaction(db => db.prepare("SELECT kind,source_revision FROM joi_goal_requirement_sources WHERE goal_input_id='cycle' ORDER BY source_revision").all())).toEqual([
        { kind: "LEGACY", source_revision: 1 }, { kind: "ROUTINE", source_revision: 2 }, { kind: "USER", source_revision: 3 },
      ]);
      const snapshot = fixture.database.transaction(db => db.prepare(`SELECT r.revision,s.requirements_json FROM joi_goal_requirements r JOIN joi_goal_requirement_snapshots s
        ON s.goal_input_id=r.goal_input_id AND s.revision=r.revision WHERE r.goal_input_id='cycle'`).get());
      expect(snapshot).toMatchObject({ revision: 2, requirements_json: JSON.stringify([persistent]) });
      expect(fixture.database.transaction(db => db.prepare("SELECT continuation_used,continuation_allowance,scheduled_continuation_granted FROM joi_harness_maps WHERE goal_input_id='cycle'").get()))
        .toEqual({ continuation_used: 10, continuation_allowance: 12, scheduled_continuation_granted: 2 });
      expect(await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" })).toEqual([]);
    } finally { await fixture.close(); }
  });

  it("does not complete a continuation occurrence when only its planning turn is consumed", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "Cycle settlement", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      insertGoal(fixture, { inputId: "settle", status: "CONSUMED", workbenchId: wb.workbenchId });
      const now = fixture.clock.now().toISOString();
      fixture.database.transaction(db => {
        db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(wb.workbenchId);
        db.prepare(`INSERT INTO joi_harness_maps (goal_input_id,workbench_id,destination,status,created_at,updated_at)
          VALUES ('settle',?,'scan','CLEARED',?,?)`).run(wb.workbenchId, now, now);
      });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Cycle settlement", prompt: "Repeat", target: { kind: "GOAL_CONTINUATION", goalId: "settle" } });
      fixture.clock.advance(60 * 60 * 1000);
      const [trigger] = await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" });
      if (trigger === undefined) throw new Error("Expected scheduled run");
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await inbox.createTurn({ inputId: "settle", turnId: "cycle-turn", sessionId: "cycle-session", workbenchId: wb.workbenchId, createdAt: fixture.clock.now().toISOString() });
      await inbox.completeInput("settle", "cycle-turn");
      expect((await store.get(routine.routineId))?.runs[0]?.status).toBe("RUNNING");
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CLARIFICATION_REQUIRED' WHERE input_id='settle'").run());
      expect((await store.get(routine.routineId))?.runs[0]?.status).toBe("BLOCKED");
      fixture.clock.advance(60 * 60 * 1000);
      expect(await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" })).toEqual([]);
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id='settle'").run();
        db.prepare("UPDATE joi_harness_maps SET status='CLEARED' WHERE goal_input_id='settle'").run();
      });
      expect(await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" })).toHaveLength(1);
      const oldRun = (await store.get(routine.routineId))?.runs.find(run => run.runId === trigger.runId);
      expect(oldRun?.status).toBe("COMPLETED");
    } finally { await fixture.close(); }
  });

  it("waits for an unfinished goal, merges missed occurrences and never resumes a canceled goal", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Waiting WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      fixture.database.transaction((connection) => connection.prepare("UPDATE workbench_workspace_bindings SET status = 'READY' WHERE workbench_id = ?").run(workbench.workbenchId));
      insertGoal(fixture, { inputId: "goal-running", status: "PENDING", workbenchId: workbench.workbenchId });
      insertGoal(fixture, { canceled: true, inputId: "goal-canceled", status: "CONSUMED", workbenchId: workbench.workbenchId });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      const waiting = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Wait", prompt: "继续", target: { goalId: "goal-running", kind: "GOAL_CONTINUATION" } } as never);
      await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Canceled", prompt: "不要自动恢复取消", target: { goalId: "goal-canceled", kind: "GOAL_CONTINUATION" } } as never);

      fixture.clock.advance(3 * 60 * 60 * 1_000);
      expect(await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" })).toEqual([]);
      const blocked = await store.get(waiting.routineId);
      expect(blocked?.runs[0]).toMatchObject({ mergeCount: 2, reasonCode: "goal_not_finished", status: "BLOCKED" });
      fixture.database.transaction((connection) => connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = 'goal-running'").run());
      expect(await store.claimDue({ now: fixture.clock.now().toISOString(), timezone: "UTC" })).toEqual([
        expect.objectContaining({ inputId: "goal-running", routineId: waiting.routineId }),
      ]);
      const canceled = fixture.database.transaction((connection) => connection.prepare("SELECT status, canceled_at FROM joi_inbox_messages WHERE input_id = 'goal-canceled'").get() as Record<string, unknown>);
      expect(canceled.status).toBe("CONSUMED");
      expect(typeof canceled.canceled_at).toBe("string");
    } finally {
      await fixture.close();
    }
  });

  it("soft-deletes every continuation routine when its completed goal card is removed", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "Removal WB", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      fixture.database.transaction((connection) => connection.prepare("UPDATE workbench_workspace_bindings SET status = 'READY' WHERE workbench_id = ?").run(workbench.workbenchId));
      insertGoal(fixture, { inputId: "goal-remove", status: "CONSUMED", workbenchId: workbench.workbenchId });
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ clock: fixture.clock, ids: fixture.ids, store, workbenches: fixture.workbenches });
      await service.create({ frequency: { kind: "interval", hours: 1 }, name: "One", prompt: "一", target: { goalId: "goal-remove", kind: "GOAL_CONTINUATION" } } as never);
      await service.create({ frequency: { kind: "interval", hours: 2 }, name: "Two", prompt: "二", target: { goalId: "goal-remove", kind: "GOAL_CONTINUATION" } } as never);

      expect(await new SqliteJoiInboxRepository(fixture.database, fixture.clock).dismiss("goal-remove")).not.toBeNull();
      expect(await store.list()).toEqual([]);
      expect((await store.list(true)).filter((routine) => routine.deletedAt !== undefined)).toHaveLength(2);
    } finally {
      await fixture.close();
    }
  });

  it.each(["manual", "scheduled", "recovered"] as const)("AC-63 binds the default target once on %s admission and resumes the same task after a restart", async mode => {
    const fixture = await createRuntimeFixture();
    try {
      const { database, clock, ids, workbenches } = fixture;
      const { workbenchId } = await fixture.workbenchRegistry.create({ name: "Empty group", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      const store = new SqliteAutomationStore(database);
      const service = new AutomationService({ clock, ids, store, workbenches });
      const target = { kind: "DEFAULT_CONTINUATION" } as const;
      const request = { workbenchId, target, frequency: { kind: "interval" as const, hours: 1 }, name: "跟进", prompt: "首次核对" };
      const { routineId } = await service.create(request, "default");
      const read = () => new SqliteAutomationStore(database).get(routineId);
      const count = () => database.transaction(db => db.prepare("SELECT count(*) AS n FROM joi_inbox_messages WHERE workbench_id = ?").get(workbenchId)?.n);
      const ready = () => database.transaction(db => db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(workbenchId));
      const claim = () => new SqliteAutomationStore(database).claimDue({ now: clock.now().toISOString(), timezone: "UTC" });
      expect((await read())?.target).toEqual(target);
      expect(count()).toBe(0);
      if (mode !== "recovered") ready();
      if (mode === "manual") {
        await service.runNow(routineId, "first");
        await service.runNow(routineId, "first");
      } else {
        clock.advance(60 * 60 * 1_000);
        if (mode === "recovered") {
          expect(await claim()).toEqual([]);
          expect((await read())?.target).toEqual(target);
          expect(count()).toBe(0);
          ready();
        }
        expect(await claim()).toHaveLength(1);
      }
      const saved = await read();
      if (!saved) throw new Error("Missing saved schedule");
      const first = saved.runs[0];
      const goalId = first?.inputId;
      if (!goalId) throw new Error("Missing bound goal");
      const bound = { kind: "GOAL_CONTINUATION", goalId };
      expect(saved.target).toEqual(bound);
      expect(saved.runs).toHaveLength(1);
      expect((await service.create(request, "default")).target).toEqual(bound);
      expect(count()).toBe(1);
      expect(new SqliteDesktopChat(database).task(goalId).original).toBe("跟进：首次核对");
      await service.update(routineId, { prompt: "后续核对" });
      const contract = await new SqliteGoalRequirementsRepository(database).ensure({
        goalInputId: goalId, workbenchId, executionKey: first.runId, executionPrompt: "后续核对",
      });
      expect(contract.executionPrompt).toBe("首次核对");
      expect(contract.sourceRevision).toBe(1);
      clock.advance(2 * 60 * 60 * 1_000);
      expect(await claim()).toEqual([]);
      expect((await read())?.runs[0]).toMatchObject({ status: "BLOCKED", reasonCode: "goal_not_finished", mergeCount: 1 });
      database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(goalId));
      expect(await claim()).toEqual([expect.objectContaining({ inputId: goalId, routineId })]);
      expect(await claim()).toEqual([]);
      expect((await read())?.target).toEqual(bound);
      expect(count()).toBe(1);
      expect(database.transaction(db => db.prepare("SELECT kind,body FROM joi_goal_requirement_sources WHERE goal_input_id=? ORDER BY source_revision").all(goalId)))
        .toEqual([{ kind: "ROUTINE", body: "首次核对" }, { kind: "ROUTINE", body: "后续核对" }]);
    } finally { await fixture.close(); }
  });

  it("AC-63 acknowledges a second manual trigger while the bound goal is active without opening another task", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { database, clock, ids, workbenches } = fixture;
      const { workbenchId } = await fixture.workbenchRegistry.create({ name: "Group", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      database.transaction(db => db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(workbenchId));
      const store = new SqliteAutomationStore(database);
      const service = new AutomationService({ clock, ids, store, workbenches });
      const { routineId } = await service.create({ workbenchId, frequency: { kind: "interval", hours: 1 }, name: "跟进", prompt: "提醒",
        target: { kind: "DEFAULT_CONTINUATION" } });
      const first = await service.runNow(routineId, "first");
      const waiting = await service.runNow(routineId, "wait");
      expect(waiting.target).toEqual(first.target);
      expect(waiting.runs).toContainEqual(expect.objectContaining({ status: "BLOCKED", reasonCode: "goal_not_finished" }));
      expect((await service.runNow(routineId, "wait")).runs).toHaveLength(2);
      expect(database.transaction(db => db.prepare("SELECT count(*) AS n FROM joi_inbox_messages WHERE workbench_id=?").get(workbenchId)?.n)).toBe(1);
    } finally { await fixture.close(); }
  });

  it("AC-63 rolls back a failed first binding, preserves it across a stale edit and keeps legacy schedules independent", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { database, clock, ids, workbenches } = fixture;
      const { workbenchId } = await fixture.workbenchRegistry.create({ name: "Group", personaSummary: "summary", projectLabel: "project", scopeSummary: "scope" });
      const store = new SqliteAutomationStore(database);
      const service = new AutomationService({ clock, ids, store, workbenches });
      const plan = { workbenchId, frequency: { kind: "interval" as const, hours: 1 }, name: "跟进", prompt: "提醒" };
      const target = { kind: "DEFAULT_CONTINUATION" } as const;
      const { routineId } = await service.create({ ...plan, target });
      database.transaction(db => {
        db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(workbenchId);
        db.exec(`CREATE TEMP TRIGGER fail_binding BEFORE UPDATE OF target_goal_input_id ON joi_automations
          WHEN NEW.target_goal_input_id IS NOT NULL BEGIN SELECT RAISE(ABORT, 'test_binding_failure'); END`);
      });
      await expect(service.runNow(routineId, "once")).rejects.toThrow(/test_binding_failure/u);
      expect(await service.get(routineId)).toMatchObject({ target, runs: [] });
      database.transaction(db => {
        expect(db.prepare("SELECT count(*) AS n FROM joi_inbox_messages WHERE workbench_id=?").get(workbenchId)?.n).toBe(0);
        db.exec("DROP TRIGGER fail_binding");
      });
      const first = await service.runNow(routineId, "once");
      expect(first.target.kind).toBe("GOAL_CONTINUATION");
      const goalId = first.runs[0]?.inputId;
      if (!goalId) throw new Error("Missing first goal");
      database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(goalId));
      await store.claimDue({ now: clock.now().toISOString(), timezone: "UTC" });
      await service.update(routineId, { name: "已更新", target, workbenchId });
      expect((await service.runNow(routineId, "again")).target).toEqual(first.target);
      expect((await service.get(routineId)).runs.map(run => run.inputId)).toEqual([goalId, goalId]);
      const existing = await service.create(plan);
      await service.runNow(existing.routineId, "first");
      const legacy = await service.runNow(existing.routineId, "second");
      expect(legacy.target).toEqual({ kind: "NEW_GOAL" });
      expect(legacy.enabled).toBe(true);
      expect(new Set(legacy.runs.map(run => run.inputId)).size).toBe(2);
    } finally { await fixture.close(); }
  });
});
