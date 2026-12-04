import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

async function queuedGoal() {
  const fixture = await createRuntimeFixture();
  const wb = await fixture.workbenchRegistry.create({ name: "Synthetic", personaSummary: "Synthetic", projectLabel: "Synthetic", scopeSummary: "Synthetic" });
  const partner = await fixture.partners.add({ capabilities: [], displayName: "Synthetic", kind: "local-pi", skills: [], tools: [] });
  const now = fixture.clock.now().toISOString();
  const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
  await inbox.create({ inputId: "queue-goal", idempotencyKey: "queue-goal", body: "Synthetic", status: "CONSUMED", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
  fixture.database.transaction(db => {
    db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
      VALUES ('queue-turn','queue-goal',?,'synthetic','COMPLETED',?,?)`).run(wb.workbenchId, now, now);
    db.prepare(`INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at)
      VALUES ('queue-plan','queue-turn','{}','[]',?)`).run(now);
    db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES ('queued',?,'queue-goal','Synthetic','{}','WRITE','PLANNED',?,?)`).run(wb.workbenchId, now, now);
    db.prepare(`INSERT INTO outbox(outbox_id,kind,payload_json,status,attempt_count,available_at,created_at)
      VALUES ('queue-outbox','partner.dispatch','{}','PENDING',0,?,?)`).run(now, now);
    db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,outbox_id,status,created_at,updated_at,scheduling_version)
      VALUES ('queue-attempt','queue-plan','queued',?,1,'queue-action','queue-outbox','PENDING',?,?,2)`).run(partner.partnerRevisionId, now, now);
    db.prepare(`INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,wait_reason,updated_at)
      VALUES ('queue-attempt','WRITE_QUEUED',1,'WORKSPACE_WRITE',?)`).run(now);
    db.prepare(`INSERT INTO workspace_write_waiters(work_id,workspace_ref,root_key,generation,access_mode)
      VALUES ('queued','synthetic','synthetic',1,'WRITE')`).run();
  });
  const store = new SqliteGoalLivenessStore(fixture.database);
  const tick = () => new GoalLivenessComponent({ store, gate: { hasReadySource: () => Promise.resolve(true) } })
    .update({ clock: fixture.clock, now: fixture.clock.now(), tickId: 1 });
  return { ...fixture, inbox, store, tick, workbenchId: wb.workbenchId, partnerId: partner.partnerId, partnerRevisionId: partner.partnerRevisionId };
}

async function addWriter(fixture: Awaited<ReturnType<typeof queuedGoal>>, rootKey: string) {
  const now = fixture.clock.now().toISOString();
  await fixture.inbox.create({ inputId: "writer-goal", idempotencyKey: "writer-goal", body: "PRIVATE_OTHER_GOAL", status: "CONSUMED", workbenchId: fixture.workbenchId, createdAt: now, updatedAt: now });
  fixture.database.transaction(db => {
    db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
      VALUES ('writer-turn','writer-goal',?,'synthetic','COMPLETED',?,?)`).run(fixture.workbenchId, now, now);
    db.prepare(`INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at)
      VALUES ('writer-plan','writer-turn','{}','[]',?)`).run(now);
    db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES ('writer',?,'writer-goal','Synthetic writer','{}','WRITE','RUNNING',?,?)`).run(fixture.workbenchId, now, now);
    db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
      VALUES ('writer-attempt','writer-plan','writer',?,1,'writer-action','RUNNING',?,?)`).run(fixture.partnerRevisionId, now, now);
    db.prepare(`INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
      VALUES ('writer-run','writer-attempt','writer-action',?,'writer',?,'LOCAL_PI','synthetic','RUNNING',?,?)`).run(fixture.workbenchId, fixture.partnerRevisionId, now, now);
    db.prepare(`INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,updated_at)
      VALUES ('writer-attempt','WRITE_RUNNING',1,?)`).run(now);
    db.prepare(`INSERT INTO partner_run_supervision(dispatch_attempt_id,state,last_progress_at,last_activity_at,output_bytes,updated_at)
      VALUES ('writer-attempt','RUNNING',?,?,1,?)`).run(now, now, now);
    db.prepare(`INSERT INTO workspace_leases(workspace_ref,work_id,access_mode,lease_owner,generation,expires_at,root_key)
      VALUES ('synthetic','writer','WRITE','synthetic',1,?,?)`).run(new Date(fixture.clock.now().getTime() + 600_000).toISOString(), rootKey);
  });
}

describe("queued goal progress witnesses (AC-46/53/64/67)", () => {
  it("reconciles a workspace queue without a progressing blocker while preserving the original dispatch", async () => {
    const fixture = await queuedGoal();
    try {
      fixture.clock.advance(33 * 60_000);
      await fixture.tick();
      expect(await fixture.store.load("queue-goal", fixture.clock.now().toISOString()))
        .toMatchObject({ policyClass: "EXPLORING", executionState: "QUEUED", noProgressCount: 0 });
      fixture.clock.advance(180_000);
      await fixture.tick();
      const page = await fixture.store.inspectPartners({ goalInputId: "queue-goal", workbenchId: fixture.workbenchId });
      expect(page.items).toMatchObject([{ workId: "queued", status: "PLANNED", attemptId: "queue-attempt" }]);
      expect(fixture.database.transaction(db => db.prepare("SELECT status,attempt_count FROM outbox WHERE outbox_id='queue-outbox'").get()))
        .toMatchObject({ status: "PENDING", attempt_count: 0 });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id='queue-goal'").get()?.n)).toBe(1);
    } finally { await fixture.close(); }
  });

  it.each([
    { label: "equal roots", waiter: "synthetic", holder: "synthetic", generation: 1 },
    { label: "overlapping roots", waiter: "c:\\synthetic\\shared\\logs", holder: "c:\\synthetic\\shared", generation: 1 },
    { label: "write continuation", waiter: "synthetic", holder: "synthetic", generation: 2 },
    { label: "a later lease generation on a fresh attempt", waiter: "synthetic", holder: "synthetic", generation: 3 },
  ])("keeps a progressing cross-goal writer wait healthy: $label", async ({ waiter, holder, generation }) => {
    const fixture = await queuedGoal();
    try {
      fixture.database.transaction(db => {
        db.prepare("UPDATE workspace_write_waiters SET root_key=?,generation=? WHERE work_id='queued'").run(waiter, generation);
        if (generation > 1) db.prepare("INSERT INTO workspace_lease_generations(work_id,generation) VALUES ('queued',?)").run(generation - 1);
        if (generation === 2) db.prepare("UPDATE local_work_execution SET checkpoint_ref='synthetic-checkpoint' WHERE dispatch_attempt_id='queue-attempt'").run();
      });
      fixture.clock.advance(33 * 60_000);
      await addWriter(fixture, holder);
      await fixture.tick();
      expect(await fixture.store.load("queue-goal", fixture.clock.now().toISOString()))
        .toMatchObject({ policyClass: "WAITING_PARTNERS", noProgressCount: 0 });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id='queue-goal'").get()?.n)).toBe(0);
    } finally { await fixture.close(); }
  });

  it("projects the actual blocker and waiting age to inspection and the goal map without exposing roots or another goal body", async () => {
    const fixture = await queuedGoal();
    try {
      const waitingSince = fixture.clock.now().toISOString();
      fixture.clock.advance(180_000);
      await addWriter(fixture, "c:\\private\\shared");
      const lastProgressAt = fixture.clock.now().toISOString();
      fixture.database.transaction(db => {
        db.prepare("UPDATE workspace_write_waiters SET root_key='c:\\private\\shared' WHERE work_id='queued'").run();
        db.prepare("UPDATE workspace_leases SET expires_at='2099-01-01T00:00:00.000Z'").run();
        db.prepare(`INSERT INTO joi_harness_maps(goal_input_id,workbench_id,status,created_at,updated_at)
          VALUES ('queue-goal',?,'ACTIVE',?,?)`).run(fixture.workbenchId, waitingSince, waitingSince);
        db.prepare(`INSERT INTO joi_harness_paths(path_id,goal_input_id,layer,title,status,work_id,created_at,updated_at)
          VALUES ('queued-path','queue-goal',1,'Synthetic','OPEN','queued',?,?)`).run(waitingSince, waitingSince);
      });
      const expected = { reason: "WORKSPACE_WRITE", waitingSince, lastProgressAt, queuePosition: 1, blockerCount: 1,
        blockers: [{ workId: "writer", title: "Synthetic writer", kind: "LEASE", lastProgressAt }] };
      const inspection = await fixture.store.inspectPartners({ goalInputId: "queue-goal", workbenchId: fixture.workbenchId });
      expect(inspection.items[0]).toMatchObject({ workspaceWait: expected });
      const detail = await new SqliteJoiHomeFeedRepository(fixture.database).loadGoalDetail("queue-goal", {});
      expect(detail?.harness?.paths[0]).toMatchObject({ workspaceWait: expected });
      expect(detail?.harness?.progress).toMatchObject({ workspaceWaitsComplete: true, workspaceWaits: [{ workId: "queued", ...expected }] });
      for (const value of [inspection, detail]) {
        expect(JSON.stringify(value)).not.toContain("private");
        expect(JSON.stringify(value)).not.toContain("PRIVATE_OTHER_GOAL");
      }
      fixture.database.transaction(db => {
        const work = db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          SELECT ?,workbench_id,input_id,'Queued','{}','WRITE','PLANNED',created_at,updated_at FROM work_items WHERE work_id='queued'`);
        const attempt = db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
          VALUES (?,'queue-plan',?,?,1,?,'PENDING',?,?)`);
        const execution = db.prepare("INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,wait_reason,updated_at) VALUES (?,'WRITE_QUEUED',1,'WORKSPACE_WRITE',?)");
        for (let i = 0; i < 20; i++) {
          const id = `extra-${String(i)}`;
          work.run(id);
          attempt.run(id, id, fixture.partnerRevisionId, id, waitingSince, waitingSince);
          execution.run(id, waitingSince);
        }
      });
      const summary = (await new SqliteJoiHomeFeedRepository(fixture.database).loadGoalDetail("queue-goal", { view: "summary" }))?.harness?.progress;
      expect(summary).toMatchObject({ workspaceWaitsComplete: false });
      expect(summary?.workspaceWaits).toHaveLength(20);
    } finally { await fixture.close(); }
  });

  it("does not let an unrelated healthy sibling hide a queued Work that cannot progress", async () => {
    const fixture = await queuedGoal();
    try {
      fixture.clock.advance(33 * 60_000);
      await addWriter(fixture, "unrelated-root");
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET input_id='queue-goal' WHERE work_id='writer'").run());
      await fixture.tick();
      expect(await fixture.store.load("queue-goal", fixture.clock.now().toISOString()))
        .toMatchObject({ policyClass: "EXPLORING", executionState: "QUEUED", noProgressCount: 0 });
    } finally { await fixture.close(); }
  });

  it("exhausts only settled ineffective reconciliations and preserves queued work for continuation", async () => {
    const fixture = await queuedGoal();
    try {
      fixture.clock.advance(33 * 60_000);
      await fixture.tick();
      for (let attempt = 1; attempt <= 3; attempt++) {
        const pending = fixture.database.transaction(db => db.prepare("SELECT input_id FROM joi_goal_intents WHERE goal_input_id='queue-goal' AND status='PENDING'").get());
        if (typeof pending?.input_id !== "string") throw new Error("Synthetic reconciliation was not queued");
        const turnId = `reconcile-${String(attempt)}`;
        await fixture.inbox.createTurn({ inputId: pending.input_id, turnId, sessionId: turnId, workbenchId: fixture.workbenchId, createdAt: fixture.clock.now().toISOString() });
        await fixture.inbox.completeInput(pending.input_id, turnId);
        expect(await fixture.store.load("queue-goal", fixture.clock.now().toISOString())).toMatchObject({ noProgressCount: attempt });
        fixture.clock.advance(180_000);
        await fixture.tick();
      }
      expect(await fixture.store.load("queue-goal", fixture.clock.now().toISOString()))
        .toMatchObject({ policyClass: "PAUSED", reasonCode: "goal_recovery_exhausted" });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM work_items WHERE work_id='queued'").get())).toMatchObject({ status: "PLANNED" });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts WHERE work_id='queued'").get()?.n)).toBe(1);
      expect(await fixture.inbox.retry("queue-goal", {})).not.toBeNull();
      expect(await fixture.store.load("queue-goal", fixture.clock.now().toISOString()))
        .toMatchObject({ policyClass: "WAITING_PARTNERS", noProgressCount: 0 });
      expect(fixture.database.transaction(db => db.prepare("SELECT outbox_id FROM dispatch_attempts WHERE work_id='queued'").get()))
        .toMatchObject({ outbox_id: "queue-outbox" });
    } finally { await fixture.close(); }
  });

  it("recognizes the actual CAPACITY wait reason only while the matching capacity is full and progressing", async () => {
    const fixture = await queuedGoal();
    try {
      fixture.clock.advance(33 * 60_000);
      await addWriter(fixture, "separate-root");
      fixture.database.transaction(db => {
        db.prepare("UPDATE local_work_execution SET wait_reason='CAPACITY' WHERE dispatch_attempt_id='queue-attempt'").run();
        db.prepare("DELETE FROM workspace_write_waiters WHERE work_id='queued'").run();
      });
      let full = true;
      const store = new SqliteGoalLivenessStore(fixture.database, { inspectCapacity: () => ({ state: "AVAILABLE", globalLimit: 8, globalUsed: 1, globalAvailable: 7,
        perPartnerLimit: 1, partners: { [fixture.partnerId]: { used: full ? 1 : 0, available: full ? 0 : 1 } } }) });
      const tick = () => new GoalLivenessComponent({ store, gate: { hasReadySource: () => Promise.resolve(true) } })
        .update({ clock: fixture.clock, now: fixture.clock.now(), tickId: 1 });
      await tick();
      expect(await store.load("queue-goal", fixture.clock.now().toISOString())).toMatchObject({ policyClass: "WAITING_PARTNERS", noProgressCount: 0 });
      full = false;
      fixture.clock.advance(180_000);
      await tick();
      expect(await store.load("queue-goal", fixture.clock.now().toISOString())).toMatchObject({ policyClass: "EXPLORING", noProgressCount: 0 });
    } finally { await fixture.close(); }
  });

  it.each(["CAPACITY", "local_dispatch_global_capacity", "local_dispatch_partner_capacity"].flatMap(reason =>
    [true, false].map(stale => ({ reason, stale }))))("requires the full partner's progress under both capacity limits ($reason, stale=$stale)", async ({ reason, stale }) => {
    const fixture = await queuedGoal();
    try {
      await addWriter(fixture, "old-root");
      fixture.clock.advance(33 * 60_000);
      const other = await fixture.partners.add({ capabilities: [], displayName: "Other synthetic", kind: "local-pi", skills: [], tools: [] });
      const now = fixture.clock.now().toISOString();
      fixture.database.transaction(db => {
        db.prepare("UPDATE local_work_execution SET wait_reason=? WHERE dispatch_attempt_id='queue-attempt'").run(reason);
        db.prepare("DELETE FROM workspace_write_waiters WHERE work_id='queued'").run();
        db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          SELECT 'other-writer',workbench_id,input_id,title,intent_json,access_mode,status,?,? FROM work_items WHERE work_id='writer'`).run(now, now);
        db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
          VALUES ('other-attempt','writer-plan','other-writer',?,1,'other-action','RUNNING',?,?)`).run(other.partnerRevisionId, now, now);
        db.prepare(`INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
          VALUES ('other-run','other-attempt','other-action',?,'other-writer',?,'LOCAL_PI','synthetic','RUNNING',?,?)`).run(fixture.workbenchId, other.partnerRevisionId, now, now);
        db.prepare("INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,updated_at) VALUES ('other-attempt','WRITE_RUNNING',1,?)").run(now);
        db.prepare("INSERT INTO partner_run_supervision(dispatch_attempt_id,state,last_progress_at,last_activity_at,output_bytes,updated_at) VALUES ('other-attempt','RUNNING',?,?,1,?)").run(now, now, now);
        if (!stale) db.prepare("UPDATE partner_run_supervision SET last_progress_at=? WHERE dispatch_attempt_id='writer-attempt'").run(now);
      });
      const store = new SqliteGoalLivenessStore(fixture.database, { inspectCapacity: () => ({ state: "AVAILABLE", globalLimit: 2, globalUsed: 2, globalAvailable: 0,
        perPartnerLimit: 1, partners: { [fixture.partnerId]: { used: 1, available: 0 } } }) });
      await new GoalLivenessComponent({ store, gate: { hasReadySource: () => Promise.resolve(true) } })
        .update({ clock: fixture.clock, now: fixture.clock.now(), tickId: 1 });
      expect(await store.load("queue-goal", now)).toMatchObject({ policyClass: stale ? "EXPLORING" : "WAITING_PARTNERS" });
    } finally { await fixture.close(); }
  });

  it("keeps an hour of healthy writer waiting free of recovery models and budget consumption", async () => {
    const fixture = await queuedGoal();
    try {
      await addWriter(fixture, "synthetic");
      for (let check = 0; check < 20; check++) {
        fixture.clock.advance(180_000);
        const now = fixture.clock.now().toISOString();
        fixture.database.transaction(db => {
          db.prepare("UPDATE partner_run_supervision SET last_progress_at=?,last_activity_at=? WHERE dispatch_attempt_id='writer-attempt'").run(now, now);
          db.prepare("UPDATE workspace_leases SET expires_at=? WHERE work_id='writer'").run(new Date(fixture.clock.now().getTime() + 600_000).toISOString());
        });
        await fixture.tick();
        expect(await fixture.store.load("queue-goal", now)).toMatchObject({ policyClass: "WAITING_PARTNERS", noProgressCount: 0 });
      }
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id='queue-goal'").get()?.n)).toBe(0);
    } finally { await fixture.close(); }
  });

  it.each(["sibling", "quarantine", "stale generation", "expired lease"])("does not borrow progress from a %s", async condition => {
    const fixture = await queuedGoal();
    try {
      fixture.clock.advance(33 * 60_000);
      await addWriter(fixture, condition === "sibling" ? "c:\\synthetic\\src" : "c:\\synthetic\\logs");
      fixture.database.transaction(db => {
        db.prepare("UPDATE workspace_write_waiters SET root_key='c:\\synthetic\\logs' WHERE work_id='queued'").run();
        if (condition === "quarantine") db.prepare("INSERT INTO partner_run_quarantines(dispatch_attempt_id,work_id,root_key,created_at) VALUES ('writer-attempt','writer','c:\\synthetic',?)").run(fixture.clock.now().toISOString());
        if (condition === "stale generation") db.prepare("INSERT INTO workspace_lease_generations(work_id,generation) VALUES ('queued',2)").run();
        if (condition === "expired lease") db.prepare("UPDATE workspace_leases SET expires_at=? WHERE work_id='writer'").run(new Date(fixture.clock.now().getTime() - 1).toISOString());
      });
      await fixture.tick();
      expect(await fixture.store.load("queue-goal", fixture.clock.now().toISOString())).toMatchObject({ policyClass: "EXPLORING", noProgressCount: 0 });
    } finally { await fixture.close(); }
  });

  it.each([
    { owner: "pending", healthy: true },
    { owner: "missing", healthy: false },
    { owner: "delivered", healthy: false },
    { owner: "failed", healthy: false },
    { owner: "superseded", healthy: false },
    { owner: "running", healthy: true },
    { owner: "stopping", healthy: false },
    { owner: "unconfirmed", healthy: false },
  ])("requires a current FIFO owner to inherit sibling reader progress ($owner)", async ({ owner, healthy }) => {
    const fixture = await queuedGoal();
    try {
      fixture.clock.advance(33 * 60_000);
      await addWriter(fixture, "c:\\synthetic\\b");
      const now = fixture.clock.now().toISOString();
      fixture.database.transaction(db => {
        db.prepare("UPDATE work_items SET access_mode='READ' WHERE work_id IN ('queued','writer')").run();
        db.prepare("UPDATE workspace_leases SET access_mode='READ' WHERE work_id='writer'").run();
        db.prepare("UPDATE local_work_execution SET phase='READ_RUNNING' WHERE dispatch_attempt_id='writer-attempt'").run();
        db.prepare("UPDATE local_work_execution SET phase='READ_QUEUED',wait_reason='WORKSPACE_READ' WHERE dispatch_attempt_id='queue-attempt'").run();
        db.prepare("UPDATE workspace_write_waiters SET sequence=3,root_key='c:\\synthetic\\a',access_mode='READ' WHERE work_id='queued'").run();
        db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES ('head',?,'writer-goal','Earlier writer','{}','WRITE','PLANNED',?,?)`).run(fixture.workbenchId, now, now);
        if (owner !== "missing") {
          db.prepare(`INSERT INTO outbox(outbox_id,kind,payload_json,status,available_at,created_at) VALUES ('head-outbox','partner.dispatch','{}','PENDING',?,?)`).run(now, now);
          db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,outbox_id,status,created_at,updated_at)
            VALUES ('head-attempt','writer-plan','head',?,1,'head-action','head-outbox','PENDING',?,?)`).run(fixture.partnerRevisionId, now, now);
          db.prepare("INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,wait_reason,updated_at) VALUES ('head-attempt','WRITE_QUEUED',1,'WORKSPACE_WRITE',?)").run(now);
          if (owner !== "pending") db.prepare("UPDATE outbox SET status='DONE' WHERE outbox_id='head-outbox'").run();
          if (owner === "failed") db.prepare("UPDATE dispatch_attempts SET status='FAILED' WHERE dispatch_attempt_id='head-attempt'").run();
          if (owner === "superseded") db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
            VALUES ('head-new-attempt','writer-plan','head',?,1,'head-new-action','PENDING',?,?)`).run(fixture.partnerRevisionId, now, now);
          if (["running", "stopping", "unconfirmed"].includes(owner)) {
            db.prepare("UPDATE work_items SET status='RUNNING' WHERE work_id='head'").run();
            db.prepare("UPDATE dispatch_attempts SET status='RUNNING' WHERE dispatch_attempt_id='head-attempt'").run();
            db.prepare(`INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
              VALUES ('head-run','head-attempt','head-action',?,'head',?,'LOCAL_PI','synthetic','RUNNING',?,?)`).run(fixture.workbenchId, fixture.partnerRevisionId, now, now);
            db.prepare(`INSERT INTO partner_run_supervision(dispatch_attempt_id,state,last_progress_at,last_activity_at,output_bytes,updated_at)
              VALUES ('head-attempt',?,?,?,1,?)`).run(owner === "running" ? "RUNNING" : owner === "stopping" ? "STOPPING" : "STOP_UNCONFIRMED", now, now, now);
          }
        }
        db.prepare("INSERT INTO workspace_write_waiters(sequence,work_id,workspace_ref,root_key,generation,access_mode) VALUES (2,'head','synthetic','c:\\synthetic',1,'WRITE')").run();
      });
      await fixture.tick();
      expect(await fixture.store.load("queue-goal", now)).toMatchObject({ policyClass: healthy ? "WAITING_PARTNERS" : "EXPLORING", noProgressCount: 0 });
      fixture.database.transaction(db => db.prepare("UPDATE workspace_leases SET expires_at='2099-01-01T00:00:00.000Z' WHERE work_id='writer'").run());
      const page = await fixture.store.inspectPartners({ goalInputId: "queue-goal", workbenchId: fixture.workbenchId });
      expect(page.items[0]).toMatchObject({ workspaceWait: { queuePosition: 2, blockers: [{ workId: "head", kind: "QUEUE", ...(healthy ? { lastProgressAt: now } : {}) }] } });
      if (!healthy) {
        expect(page.items[0]?.workspaceWait?.lastProgressAt).toBeUndefined();
        expect(page.items[0]?.workspaceWait?.blockers[0]?.lastProgressAt).toBeUndefined();
      }
    } finally { await fixture.close(); }
  });

  it("bounds a goal inspection when many unrelated workspaces have queued writers", async () => {
    const fixture = await queuedGoal();
    try {
      await addWriter(fixture, "synthetic");
      fixture.database.transaction(db => {
        db.prepare("UPDATE workspace_leases SET expires_at='2099-01-01T00:00:00.000Z' WHERE work_id='writer'").run();
        const work = db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          SELECT ? ,workbench_id,input_id,'Independent','{}','WRITE','PLANNED',created_at,updated_at FROM work_items WHERE work_id='writer'`);
        const queue = db.prepare("INSERT INTO workspace_write_waiters(work_id,workspace_ref,root_key,generation,access_mode) VALUES (?,'independent',?,1,'WRITE')");
        for (let i = 0; i < 1_000; i++) {
          work.run(`independent-${String(i)}`);
          queue.run(`independent-${String(i)}`, `c:\\independent\\workspace-${String(i)}`);
        }
      });
      const started = performance.now();
      const inspection = await fixture.store.inspectPartners({ goalInputId: "queue-goal", workbenchId: fixture.workbenchId });
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(inspection.items).toHaveLength(1);
      expect(inspection.items[0]).toMatchObject({ workspaceWait: { blockerCount: 1 } });
    } finally { await fixture.close(); }
  }, 15_000);
});
