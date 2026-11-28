import { createRuntimeFixture } from "../support/runtime-fixture";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store";
import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader";

describe("durable goal liveness", () => {
  it("accepts a committed queued-Work brief update as an inspection action", async () => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      const wb=await fixture.workbenchRegistry.create({ name: "Synthetic",personaSummary: "Synthetic",projectLabel: "Synthetic",scopeSummary: "Synthetic" });
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await inbox.create({ inputId: "brief-goal",idempotencyKey: "brief-goal",body: "Synthetic",status: "PENDING",workbenchId: wb.workbenchId,createdAt: now,updatedAt: now });
      await inbox.createTurn({ inputId: "brief-goal",turnId: "brief-initial",sessionId: "brief-initial",workbenchId: wb.workbenchId,createdAt: now });
      fixture.database.transaction(db => db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES ('brief-work',?,'brief-goal','Synthetic','{}','READ','READY',?,?)`).run(wb.workbenchId,now,now));
      await inbox.completeInput("brief-goal","brief-initial");
      const baseline=await new SqliteGoalLivenessStore(fixture.database).loadCandidate({ goalInputId: "brief-goal",epoch: 1,checkVersion: 0 },now);
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
          VALUES ('brief-check','brief-check','Synthetic','PENDING',?,'brief-goal',?,?)`).run(wb.workbenchId,now,now);
        db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
          VALUES ('brief-check','brief-check','brief-goal',1,'INSPECT',?,'PENDING',?)`).run(baseline?.businessSignature ?? '',now);
      });
      await inbox.createTurn({ inputId: "brief-check",turnId: "brief-turn",sessionId: "brief-turn",workbenchId: wb.workbenchId,createdAt: now });
      fixture.database.transaction(db => db.prepare("INSERT INTO joi_work_brief_updates(action_id,work_id) VALUES ('brief-turn:update','brief-work')").run());
      await inbox.completeInput("brief-check","brief-turn",{ outcome: "DIRECT_ANSWER",completionSummary: "Updated the queued work",committedByTool: true });
      expect(fixture.database.transaction(db => db.prepare("SELECT receipt_kind,receipt_reference FROM joi_goal_intents WHERE input_id='brief-check'").get()))
        .toMatchObject({ receipt_kind: "ACTION_COMMITTED",receipt_reference: "brief-turn:update" });
    } finally { await fixture.close(); }
  });
  it("retries a durable finalization after reconstruction without invoking reasoning or releasing a second controller", async () => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      const wb=await fixture.workbenchRegistry.create({ name: "Synthetic",personaSummary: "Synthetic",projectLabel: "Synthetic",scopeSummary: "Synthetic" });
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await inbox.create({ inputId: "finalize-goal",idempotencyKey: "finalize-goal",body: "Synthetic",status: "PENDING",workbenchId: wb.workbenchId,createdAt: now,updatedAt: now });
      await inbox.createTurn({ inputId: "finalize-goal",turnId: "finalize-turn",sessionId: "finalize-turn",workbenchId: wb.workbenchId,createdAt: now });
      vi.spyOn(inbox,"completeInput").mockRejectedValueOnce(Object.assign(new Error("Synthetic lock"),{ code: "SQLITE_BUSY" }));
      await expect(inbox.finalizeInput("finalize-goal","finalize-turn",{ outcome: "DIRECT_ANSWER",completionSummary: "Synthetic completed answer",committedByTool: true }))
        .rejects.toMatchObject({ code: "joi_turn_finalization_pending" });
      const restarted=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await restarted.recoverOnBoot();
      await expect(restarted.createTurn({ inputId: "finalize-goal",turnId: "forbidden",sessionId: "forbidden",workbenchId: wb.workbenchId,createdAt: now }))
        .rejects.toMatchObject({ code: "joi_goal_owner_busy" });
      await restarted.reconcileFinalizations();
      expect((await restarted.loadInput("finalize-goal"))?.status).toBe("CONSUMED");
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_turn_finalizations WHERE turn_id='finalize-turn'").get()))
        .toMatchObject({ status: "COMPLETED" });
      await restarted.reconcileFinalizations();
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS count FROM joi_turn_completions WHERE input_id='finalize-goal'").get()?.count)).toBe(1);
    } finally { await fixture.close(); }
  });
  it("reconciles deadlines after a backward clock jump and coalesces missed cycles after sleep", async () => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      fixture.database.transaction(db => db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,created_at,updated_at)
        VALUES ('clock-goal','clock-goal','Synthetic','CONSUMED',?,?)`).run(now,now));
      const store=new SqliteGoalLivenessStore(fixture.database);
      fixture.clock.advance(-3_600_000);
      expect(await store.listDue({ now: fixture.clock.now().toISOString(),limit: 25 })).toHaveLength(1);
      const tick=() => new GoalLivenessComponent({ store,gate: { hasReadySource: () => Promise.resolve(false) } })
        .update({ now: fixture.clock.now(),clock: fixture.clock,tickId: 1 });
      await tick();
      expect(await store.listDue({ now: fixture.clock.now().toISOString(),limit: 25 })).toEqual([]);
      fixture.clock.advance(86_400_000);
      await tick();
      expect(await store.listDue({ now: fixture.clock.now().toISOString(),limit: 25 })).toEqual([]);
      expect(await store.load("clock-goal",fixture.clock.now().toISOString())).toMatchObject({ noProgressCount: 2 });
    } finally { await fixture.close(); }
  });
  it("recognizes an already verified goal settlement without treating the inspection controller as unfinished work", async () => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      const wb=await fixture.workbenchRegistry.create({ name: "Synthetic",personaSummary: "Synthetic",projectLabel: "Synthetic",scopeSummary: "Synthetic" });
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await inbox.create({ inputId: "settled-goal",idempotencyKey: "settled-goal",body: "Synthetic",status: "PENDING",workbenchId: wb.workbenchId,createdAt: now,updatedAt: now });
      await inbox.createTurn({ inputId: "settled-goal",turnId: "settled-first",sessionId: "settled-first",workbenchId: wb.workbenchId,createdAt: now });
      await inbox.completeInput("settled-goal","settled-first",{ outcome: "DIRECT_ANSWER",completionSummary: "Synthetic answer",committedByTool: true });
      const store=new SqliteGoalLivenessStore(fixture.database);
      const baseline=await store.loadCandidate({ goalInputId: "settled-goal",epoch: 1,checkVersion: 0 },now);
      expect(baseline?.facts).toMatchObject({ terminal: "SUCCESS" });
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
          VALUES ('settled-check','settled-check','Synthetic','PENDING',?,'settled-goal',?,?)`).run(wb.workbenchId,now,now);
        db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
          VALUES ('settled-check','settled-check','settled-goal',1,'RECONCILE',?,'PENDING',?)`).run(baseline?.businessSignature ?? '',now);
      });
      await inbox.createTurn({ inputId: "settled-check",turnId: "settled-current",sessionId: "settled-current",workbenchId: wb.workbenchId,createdAt: now });
      await inbox.completeInput("settled-check","settled-current",{ outcome: "DIRECT_ANSWER",completionSummary: "Verified the committed answer",committedByTool: true });
      expect(fixture.database.transaction(db => db.prepare("SELECT receipt_kind FROM joi_goal_intents WHERE input_id='settled-check'").get()))
        .toMatchObject({ receipt_kind: "GOAL_SETTLED" });
    } finally { await fixture.close(); }
  });
  it("does not let an unbounded retry deadline exempt an ownerless goal forever", async () => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      fixture.database.transaction(db => db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,turn_retry_at,created_at,updated_at)
        VALUES ('unbounded','unbounded','Synthetic','PENDING','2099-01-01T00:00:00.000Z',?,?)`).run(now,now));
      const store=new SqliteGoalLivenessStore(fixture.database);
      for (let i=0;i<3;i++) {
        fixture.clock.advance(180_000);
        await new GoalLivenessComponent({ store,gate: { hasReadySource: () => Promise.resolve(true) } })
          .update({ now: fixture.clock.now(),clock: fixture.clock,tickId: i });
      }
      expect(await store.load("unbounded",fixture.clock.now().toISOString())).toMatchObject({ policyClass: "PAUSED",reasonCode: "goal_queue_stalled" });
    } finally { await fixture.close(); }
  });
  it.each([10,100,1000])("bounds inspection failures independently and drains %i due goals fairly", async size => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      const wb=await fixture.workbenchRegistry.create({ name: "Synthetic",personaSummary: "Synthetic",projectLabel: "Synthetic",scopeSummary: "Synthetic" });
      fixture.database.transaction(db => {
        const insert=db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES (?,?,'PRIVATE_SENTINEL','CONSUMED',?,?,?)`);
        for (let i=0;i<size;i++) insert.run(`batch-${String(i).padStart(4,'0')}`,`batch-${String(i).padStart(4,'0')}`,wb.workbenchId,now,now);
      });
      const store=new SqliteGoalLivenessStore(fixture.database);
      fixture.clock.advance(180_000);
      const seen=new Set<string>();
      for (let batch=0;batch<Math.ceil(size/25);batch++) {
        const due=await store.listDue({ now: fixture.clock.now().toISOString(),limit: 25 });
        expect(due).toHaveLength(Math.min(25,size-batch*25));
        expect(JSON.stringify(due)).not.toContain('PRIVATE_SENTINEL');
        for (const identity of due) {
          seen.add(identity.goalInputId);
          await store.failCheck(identity,{ now: fixture.clock.now().toISOString(),reasonCode: "goal_inspection_failed" });
        }
      }
      expect(seen.size).toBe(size);
      expect(await store.listDue({ now: fixture.clock.now().toISOString(),limit: 25 })).toEqual([]);
      for (let count=0;count<2;count++) {
        fixture.clock.advance(180_000);
        const identity=await store.loadCandidate({ goalInputId: "batch-0000",epoch: 1,checkVersion: count+1 },fixture.clock.now().toISOString());
        if (identity===undefined) throw new Error("Missing due check");
        await store.failCheck(identity,{ now: fixture.clock.now().toISOString(),reasonCode: "goal_inspection_failed" });
      }
      expect(await store.load('batch-0000')).toMatchObject({ policyClass: "PAUSED",reasonCode: "goal_inspection_failed" });
    } finally { await fixture.close(); }
  });

  it("admits one current controller per goal and ignores settled historical waiting turns", async () => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      const wb=await fixture.workbenchRegistry.create({ name: "Synthetic",personaSummary: "Synthetic",projectLabel: "Synthetic",scopeSummary: "Synthetic" });
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await inbox.create({ inputId: "owner-goal",idempotencyKey: "owner-goal",body: "Synthetic",status: "PENDING",workbenchId: wb.workbenchId,createdAt: now,updatedAt: now });
      const turn=(id: string) => inbox.createTurn({ inputId: "owner-goal",turnId: id,sessionId: id,workbenchId: wb.workbenchId,createdAt: now });
      await turn("owner-first");
      await expect(turn("owner-second")).rejects.toMatchObject({ code: "joi_goal_owner_busy" });
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_turns SET status='WAITING' WHERE turn_id='owner-first'").run();
        db.prepare("UPDATE joi_main_turn_supervision SET state='SETTLED' WHERE turn_id='owner-first'").run();
        db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id='owner-goal'").run();
      });
      expect((await new SqliteGoalLivenessStore(fixture.database).load("owner-goal"))?.ownerTurnId).toBeUndefined();
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='PENDING' WHERE input_id='owner-goal'").run());
      await turn("owner-second");
    } finally { await fixture.close(); }
  });

  it("persists live data timestamps, rejects empty data and keeps stopping facts across reader reconstruction", async () => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      const wb=await fixture.workbenchRegistry.create({ name: "Synthetic",personaSummary: "Synthetic",projectLabel: "Synthetic",scopeSummary: "Synthetic" });
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await inbox.create({ inputId: "main-supervised",idempotencyKey: "main-supervised",body: "Synthetic",status: "PENDING",workbenchId: wb.workbenchId,createdAt: now,updatedAt: now });
      await inbox.createTurn({ inputId: "main-supervised",turnId: "main-supervised-turn",sessionId: "main-supervised-session",workbenchId: wb.workbenchId,createdAt: now });
      const reader=() => new SqliteJoiTaskReader({ database: fixture.database,failTurn: (id,turn) => inbox.failTurn(id,turn),park: async (id,failure) => { await inbox.park(id,failure); } });
      fixture.clock.advance(1000);
      await inbox.recordTurnActivity("main-supervised-turn",{ sequence: 1,kind: "DATA",bytes: 12 });
      const lastDataAt=fixture.clock.now().toISOString();
      fixture.clock.advance(1000);
      await inbox.recordTurnActivity("main-supervised-turn",{ sequence: 2,kind: "DATA",bytes: 0 });
      expect(await reader().loadTurnSupervision("main-supervised")).toMatchObject({ lastDataAt,eventSequence: 1 });
      await reader().requestTurnStop("main-supervised","main-supervised-turn",{ state: "STOPPING",at: fixture.clock.now().toISOString(),reasonCode: "main_turn_data_stalled" });
      fixture.clock.advance(30_000);
      await reader().requestTurnStop("main-supervised","main-supervised-turn",{ state: "STOP_UNCONFIRMED",at: fixture.clock.now().toISOString(),reasonCode: "main_turn_stop_unconfirmed" });
      await inbox.recordTurnActivity("main-supervised-turn",{ sequence: 3,kind: "DATA",bytes: 40 });
      expect(await reader().loadTurnSupervision("main-supervised")).toMatchObject({ state: "STOP_UNCONFIRMED",lastDataAt,eventSequence: 1 });
      await expect(inbox.completeInput("main-supervised","main-supervised-turn"))
        .rejects.toMatchObject({ code: "joi_turn_fenced" });
      await reader().confirmTurnStopped("main-supervised","main-supervised-turn");
      expect(await reader().loadTurnSupervision("main-supervised")).toBeUndefined();
    } finally { await fixture.close(); }
  });

  it("rejects prose-only completion for a typed state-reconciliation intent", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      const wb=await fixture.workbenchRegistry.create({ name: "Synthetic",personaSummary: "Synthetic",projectLabel: "Synthetic",scopeSummary: "Synthetic" });
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await inbox.create({ inputId: "typed-intent-goal",idempotencyKey: "typed-intent-goal",body: "Synthetic",status: "CONSUMED",workbenchId: wb.workbenchId,createdAt: now,updatedAt: now });
      const store=new SqliteGoalLivenessStore(fixture.database);
      fixture.clock.advance(180_000);
      await new GoalLivenessComponent({ store,gate: { hasReadySource: () => Promise.resolve(true) } }).update({ clock: fixture.clock,now: fixture.clock.now(),tickId: 1 });
      const reader=new SqliteJoiTaskReader({ database: fixture.database,failTurn: (id,turn) => inbox.failTurn(id,turn),park: async (id,failure) => { await inbox.park(id,failure); } });
      const pending=(await reader.listPendingInputs())[0];
      if (pending===undefined) throw new Error("Missing reconciliation intent");
      await inbox.createTurn({ inputId: pending.inputId,turnId: "typed-intent-turn",sessionId: "typed-intent-session",workbenchId: wb.workbenchId,createdAt: fixture.clock.now().toISOString() });
      await expect(inbox.completeInput(pending.inputId,"typed-intent-turn",{ outcome: "DIRECT_ANSWER",completionSummary: "Still investigating",committedByTool: true }))
        .rejects.toMatchObject({ code: "joi_intent_postcondition_missing" });
      expect(await inbox.loadInput(pending.inputId)).toMatchObject({ status: "ROUTED" });
    } finally { await fixture.close(); }
  });

  it("checks an ownerless goal at three minutes and pauses repeated queue starvation across reconstruction", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const now = fixture.clock.now().toISOString();
      const wb = await fixture.workbenchRegistry.create({ name: "Synthetic", personaSummary: "Synthetic", projectLabel: "Synthetic", scopeSummary: "Synthetic" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await inbox.create({ inputId: "liveness-goal", idempotencyKey: "liveness-goal", body: "Synthetic goal", status: "CONSUMED",
        workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      await new SqliteJoiHarnessRepository(fixture.database).createMap({ goalInputId: "liveness-goal", workbenchId: wb.workbenchId, now });
      const store = new SqliteGoalLivenessStore(fixture.database);
      const tick = async () => {
        const component = new GoalLivenessComponent({ store: new SqliteGoalLivenessStore(fixture.database), gate: { hasReadySource: () => Promise.resolve(true) } });
        await component.update({ now: fixture.clock.now(), clock: fixture.clock, tickId: 1 });
      };
      fixture.clock.advance(179_000);
      await tick();
      expect((await store.load("liveness-goal"))?.noProgressCount).toBe(0);
      fixture.clock.advance(1_000);
      await tick();
      expect(await store.load("liveness-goal")).toMatchObject({ policyClass: "EXPLORING", executionState: "QUEUED", noProgressCount: 1 });
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      expect((await feed.load(fixture.clock.now())).goals[0]?.lifecycle).toMatchObject({ policyClass: "EXPLORING", executionState: "QUEUED" });
      expect((await feed.loadGoalDetail("liveness-goal", {}))?.harness?.progress?.lifecycle)
        .toMatchObject({ policyClass: "EXPLORING", executionState: "QUEUED" });
      fixture.clock.advance(180_000);
      await tick();
      fixture.clock.advance(180_000);
      await tick();
      expect(await store.load("liveness-goal")).toMatchObject({ policyClass: "PAUSED", noProgressCount: 3, reasonCode: "goal_queue_stalled" });
      expect(await inbox.retry("liveness-goal", { text: "Continue the remaining goal" })).toMatchObject({ status: "PENDING" });
      expect(await store.load("liveness-goal")).toMatchObject({ policyClass: "DISPATCHING", noProgressCount: 0 });
    } finally { await fixture.close(); }
  });
});
