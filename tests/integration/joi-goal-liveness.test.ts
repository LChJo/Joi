import { constants } from "node:sqlite";
import { createRuntimeFixture } from "../support/runtime-fixture";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store";
import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader";
import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";
import { createWorkResult } from "../../src/main/domain/work/work-result.js";

describe("durable goal liveness", () => {
  it("reuses the observation statement while reading fresh facts on every goal and round", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const now = fixture.clock.now().toISOString();
      const prepare = fixture.database.transaction(db => {
        const insert = db.prepare("INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,created_at,updated_at) VALUES (?,?,'fixture','CONSUMED',?,?)");
        for (const id of ["first", "second"]) insert.run(id, id, now, now);
        return vi.spyOn(db, "prepare");
      });
      try {
        const store = new SqliteGoalLivenessStore(fixture.database);
        const initial = await store.load("first", now);
        expect(initial?.policyClass).not.toBe("PAUSED");
        fixture.database.transaction(db => db.prepare("UPDATE joi_goal_liveness SET user_paused=1 WHERE goal_input_id='first'").run());
        expect((await store.load("first", now))?.policyClass).toBe("PAUSED");
        expect((await store.load("second", now))?.policyClass).toEqual(initial?.policyClass);
        expect(prepare.mock.calls.filter(([sql]) => sql.includes("gate.status AS gate_status"))).toHaveLength(1);
      } finally { prepare.mockRestore(); }
    } finally { await fixture.close(); }
  });

  it("updates business progress at authoritative Work settlement without waiting for inspection", async () => {
    const fixture = await createGoalEvidenceFixture([{}]);
    try {
      const settledAt = fixture.clock.now().toISOString();
      const liveness = new SqliteGoalLivenessStore(fixture.database);
      expect(await liveness.load("goal", settledAt)).toMatchObject({ lastBusinessProgressAt: settledAt });
      const row = fixture.database.transaction(db => db.prepare("SELECT partner_revision_id FROM partner_runs WHERE run_id='run-1'").get());
      fixture.clock.advance(60_000);
      await fixture.repository.record(createWorkResult({ actionId: "action-1", workId: "work-1", runId: "run-1", resultId: "duplicate-result", workbenchId: fixture.workbenchId,
        partnerRevisionId: String(row?.partner_revision_id), body: "Non-authoritative terminal report", createdAt: fixture.clock.now().toISOString(), isLate: false,
        artifacts: [], status: "FAILED", verification: { status: "FAILED" } }));
      expect(await liveness.load("goal", fixture.clock.now().toISOString())).toMatchObject({ lastBusinessProgressAt: settledAt });
      await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { outcome: "RESULT_SYNTHESIZED", completionSummary: "Synthetic final answer" });
      expect(await liveness.load("goal", fixture.clock.now().toISOString())).toMatchObject({ lastBusinessProgressAt: fixture.clock.now().toISOString() });
    } finally { await fixture.close(); }
  });
  it.each([true,false])("counts a queued-Work brief update only when it has an effect (effective=%s)", async effective => {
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
      fixture.database.transaction(db => db.prepare("INSERT INTO joi_work_brief_updates(action_id,work_id,effective) VALUES ('brief-turn:update','brief-work',?)").run(effective ? 1 : 0));
      await inbox.completeInput("brief-check","brief-turn",{ outcome: "DIRECT_ANSWER",completionSummary: "Updated the queued work",committedByTool: true });
      expect(fixture.database.transaction(db => db.prepare("SELECT receipt_kind,receipt_reference FROM joi_goal_intents WHERE input_id='brief-check'").get()))
        .toMatchObject(effective ? { receipt_kind: "ACTION_COMMITTED",receipt_reference: "brief-turn:update" } : {receipt_kind:"NO_ACTION"});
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
      expect(await store.load("clock-goal",fixture.clock.now().toISOString())).toMatchObject({ noProgressCount: 0 });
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
      expect(await store.load("settled-goal",now)).toMatchObject({ policyClass:"FINISHED" });
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
          VALUES ('settled-check','settled-check','Synthetic','PENDING',?,'settled-goal',?,?)`).run(wb.workbenchId,now,now);
        db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
          VALUES ('settled-check','settled-check','settled-goal',1,'RECONCILE',?,'PENDING',?)`).run('',now);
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
      expect(await store.load("unbounded",fixture.clock.now().toISOString())).toMatchObject({ policyClass: "DISPATCHING",noProgressCount:0 });
      expect(fixture.database.transaction(db=>db.prepare("SELECT turn_retry_at FROM joi_inbox_messages WHERE input_id='unbounded'").get())).toEqual({turn_retry_at:null});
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
      expect(await store.load('batch-0000')).toMatchObject({ policyClass: "EXPLORING",noProgressCount:0 });
      expect(fixture.database.transaction(db=>db.prepare("SELECT check_failure_count FROM joi_goal_liveness WHERE goal_input_id='batch-0000'").get())).toEqual({check_failure_count:3});
    } finally { await fixture.close(); }
  });

  it("records an inspection failure even when evidence coverage cannot be read", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const now = fixture.clock.now().toISOString();
      fixture.database.transaction(db => db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,created_at,updated_at)
        VALUES ('failed-inspection','failed-inspection','Synthetic','CONSUMED',?,?)`).run(now,now));
      const store = new SqliteGoalLivenessStore(fixture.database);
      fixture.clock.advance(180_000);
      const checkedAt = fixture.clock.now().toISOString();
      const identity = (await store.listDue({now:checkedAt,limit:25}))[0];
      if (identity === undefined) throw new Error("Missing due check");
      fixture.database.transaction(db => db.setAuthorizer((action,table) =>
        action === constants.SQLITE_READ && table === "joi_goal_evidence_reads" ? constants.SQLITE_DENY : constants.SQLITE_OK));
      try {
        await expect(store.loadCandidate(identity,checkedAt)).rejects.toThrow();
        await store.failCheck(identity,{now:checkedAt,reasonCode:"goal_inspection_failed"});
        await store.failCheck(identity,{now:checkedAt,reasonCode:"goal_inspection_failed"});
      } finally { fixture.database.transaction(db => db.setAuthorizer(null)); }
      expect(fixture.database.transaction(db => db.prepare(`SELECT check_failure_count,no_progress_count,check_version,next_check_at
        FROM joi_goal_liveness WHERE goal_input_id='failed-inspection'`).get())).toMatchObject({
        check_failure_count:1,no_progress_count:0,check_version:identity.checkVersion+1,
        next_check_at:new Date(Date.parse(checkedAt)+180_000).toISOString(),
      });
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

  it("records a settled no-action recovery attempt without declaring the goal complete", async () => {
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
      await inbox.completeInput(pending.inputId,"typed-intent-turn",{ outcome: "DIRECT_ANSWER",completionSummary: "Still investigating",committedByTool: true });
      expect(await inbox.loadInput(pending.inputId)).toMatchObject({ status: "CONSUMED" });
      expect(fixture.database.transaction(db=>db.prepare("SELECT receipt_kind FROM joi_goal_intents WHERE input_id=?").get(pending.inputId))).toEqual({receipt_kind:'NO_ACTION'});
      expect(await store.load('typed-intent-goal',fixture.clock.now().toISOString())).toMatchObject({policyClass:'EXPLORING',noProgressCount:1});
    } finally { await fixture.close(); }
  });

  it("checks an idle goal at three minutes and counts only completed recovery attempts across reconstruction", async () => {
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
      expect(await store.load("liveness-goal")).toMatchObject({ policyClass: "EXPLORING", executionState: "QUEUED", noProgressCount: 0 });
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      expect((await feed.load(fixture.clock.now())).goals[0]?.lifecycle).toMatchObject({ policyClass: "EXPLORING", executionState: "QUEUED" });
      expect((await feed.loadGoalDetail("liveness-goal", {}))?.harness?.progress?.lifecycle)
        .toMatchObject({ policyClass: "EXPLORING", executionState: "QUEUED" });
      fixture.clock.advance(180_000);
      await tick();
      fixture.clock.advance(180_000);
      await tick();
      expect(await store.load("liveness-goal")).toMatchObject({ policyClass: "EXPLORING", executionState:"QUEUED",noProgressCount:0 });
      for(let attempt=1;attempt<=3;attempt++){
        const pending=fixture.database.transaction(db=>db.prepare("SELECT input_id FROM joi_goal_intents WHERE goal_input_id='liveness-goal' AND status='PENDING'").get());
        if(typeof pending?.input_id!=='string')throw new Error('Missing actual recovery');
        const turnId=`recovery-${String(attempt)}`;
        await inbox.createTurn({ inputId:pending.input_id,turnId,sessionId:turnId,workbenchId:wb.workbenchId,createdAt:fixture.clock.now().toISOString() });
        fixture.clock.advance(180_000);await tick();
        expect((await store.load('liveness-goal'))?.nextCheckAt).toBeUndefined();
        await inbox.completeInput(pending.input_id,turnId);
        expect((await store.load('liveness-goal'))?.noProgressCount).toBe(attempt);
        fixture.clock.advance(180_000);await tick();
      }
      expect(await store.load('liveness-goal')).toMatchObject({policyClass:'FINISHED',homeStatus:'FAILED',noProgressCount:3});
    } finally { await fixture.close(); }
  });

  it("reclaims an intent after a transient failure but consumes an effective no-action attempt exactly once", async () => {
    const fixture=await createRuntimeFixture();
    try {
      const now=fixture.clock.now().toISOString();
      const wb=await fixture.workbenchRegistry.create({name:"Synthetic",personaSummary:"Synthetic",projectLabel:"Synthetic",scopeSummary:"Synthetic"});
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await inbox.create({inputId:"transient-recovery",idempotencyKey:"transient-recovery",body:"Synthetic",status:"CONSUMED",workbenchId:wb.workbenchId,createdAt:now,updatedAt:now});
      const store=new SqliteGoalLivenessStore(fixture.database);
      fixture.clock.advance(180_000);
      const component=new GoalLivenessComponent({store,gate:{hasReadySource:()=>Promise.resolve(true)}});
      await component.update({clock:fixture.clock,now:fixture.clock.now(),tickId:1});
      const pending=fixture.database.transaction(db=>db.prepare("SELECT input_id FROM joi_goal_intents WHERE goal_input_id='transient-recovery'").get());
      if(typeof pending?.input_id!=='string')throw new Error("Missing recovery input");
      const inputId=pending.input_id;
      const claim=(turnId:string)=>inbox.createTurn({inputId,turnId,sessionId:turnId,workbenchId:wb.workbenchId,createdAt:fixture.clock.now().toISOString()});
      await claim("transient-first");
      await inbox.failTurn(pending.input_id,"transient-first",{reasonCode:"joi_task_turn_interrupted"});
      expect((await store.load("transient-recovery"))?.noProgressCount).toBe(0);
      expect(await inbox.loadInput(pending.input_id)).toMatchObject({status:"PENDING"});
      fixture.clock.advance(1000);await claim("effective-second");
      await inbox.failTurn(pending.input_id,"effective-second",{reasonCode:"joi_turn_outcome_uncommitted"});
      expect((await store.load("transient-recovery"))?.noProgressCount).toBe(1);
      expect(await inbox.loadInput(pending.input_id)).toMatchObject({status:"CONSUMED"});
      await inbox.failTurn(pending.input_id,"effective-second",{reasonCode:"joi_turn_outcome_uncommitted"});
      expect((await store.load("transient-recovery"))?.noProgressCount).toBe(1);
    }finally{await fixture.close();}
  });
});
