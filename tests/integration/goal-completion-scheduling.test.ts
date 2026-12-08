import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { finalizeGoalWithAvailableEvidence } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-finalization.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { SqliteAutomationStore } from "../../src/main/infrastructure/persistence/sqlite-automation-store.js";
import { AutomationService } from "../../src/main/application/automation/automation-service.js";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime.js";
import { SqlitePiReasoningSessionStore } from "../../src/main/infrastructure/persistence/sqlite-pi-reasoning-session-store.js";
import { SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { setup, tick, facts } from "../support/goal-completion-fixture.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component.js";

describe("CLOSE-03–11 obligation-driven completion scheduling", () => {
  it("CLOSE-17: a stopped historical UNKNOWN run and accumulated fog need at most the current valid review", async () => {
    const fixture=await setup("SYNTHESIS",true,true,[{},{}]);
    try {
      fixture.database.transaction(db=>{
        db.exec("UPDATE partner_runs SET status='UNKNOWN' WHERE run_id='run-2'; UPDATE dispatch_attempts SET status='UNKNOWN' WHERE dispatch_attempt_id='attempt-2'; UPDATE work_items SET status='FAILED',access_mode='WRITE' WHERE work_id='work-2'; UPDATE work_results SET status='UNKNOWN' WHERE result_id='result-2'; UPDATE partner_result_events SET status='UNKNOWN' WHERE run_id='run-2';");
        const addFog = db.prepare("INSERT INTO joi_harness_fog(fog_id,goal_input_id,note,status,created_at,updated_at) VALUES (?,'goal','Historical exploratory question','ACTIVE',?,?)");
        for (let i = 0; i < 28; i++) addFog.run(`historical-fog-${String(i)}`, fixture.now, fixture.now);
      });
      await tick(fixture);
      expect(facts(fixture).reviews).toBe(1);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(fixture.database.transaction(db=>db.prepare("SELECT action FROM joi_goal_completion_decisions WHERE goal_input_id='goal'").get()?.action)).toBe("REVIEW");
      const review=fixture.database.transaction(db=>db.prepare("SELECT input_id FROM joi_inbox_messages WHERE goal_input_id='goal' AND input_id LIKE 'joi_harness_review:%' AND status='PENDING'").get()?.input_id);
      assert(typeof review==="string");
      await fixture.inbox.createTurn({inputId:review,turnId:"historical-review",workbenchId:fixture.workbenchId,createdAt:fixture.now,sessionId:"historical-review",requirementsRevision:1});
      expect(await fixture.harness.clearMap({goalInputId:"goal",turnId:"historical-review"})).toBe(true);
      expect(fixture.database.transaction(db=>db.prepare("SELECT status FROM partner_runs WHERE run_id='run-2'").get()?.status)).toBe("UNKNOWN");
      expect(facts(fixture).work).toBe(2);
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM joi_harness_fog WHERE goal_input_id='goal'").get()?.n)).toBe(28);
      await fixture.inbox.completeInput(review,"historical-review");
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("CLEARED");
      expect(facts(fixture).reviews).toBe(1);
    } finally { await fixture.close(); }
  });
  it("CLOSE-13: continuing a previously exhausted UNKNOWN history resumes the same goal without model reconciliation",async()=>{
    const fixture=await setup("SYNTHESIS",true,true,[{},{}]);
    try{
      fixture.database.transaction(db=>db.exec("UPDATE partner_runs SET status='UNKNOWN' WHERE run_id='run-2'; UPDATE dispatch_attempts SET status='UNKNOWN' WHERE dispatch_attempt_id='attempt-2'; UPDATE work_items SET status='FAILED',access_mode='WRITE' WHERE work_id='work-2'; UPDATE work_results SET status='UNKNOWN' WHERE result_id='result-2'; UPDATE partner_result_events SET status='UNKNOWN' WHERE run_id='run-2'; UPDATE joi_goal_liveness SET paused_reason='goal_recovery_exhausted',no_progress_count=3 WHERE goal_input_id='goal';"));
      expect(await fixture.inbox.retry("goal",{})).not.toBeNull();
      fixture.clock.advance(180_000);
      const store=new SqliteGoalLivenessStore(fixture.database);
      const component=new GoalLivenessComponent({store,gate:{hasReadySource:()=>Promise.resolve(false)}});
      await component.update({now:fixture.clock.now(),clock:fixture.clock,tickId:1});
      await tick(fixture);
      expect(facts(fixture).reviews).toBe(1);
      expect(facts(fixture).work).toBe(2);
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) n FROM joi_goal_intents WHERE goal_input_id='goal'").get()?.n)).toBe(0);
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) n FROM user_questions WHERE scope_id='goal'").get()?.n)).toBe(0);
    }finally{await fixture.close();}
  });
  it.each(["orphan-gate","completed-main-stop","terminal-partner-stop"] as const)("CLOSE-18: ignores unwitnessed %s without weakening valid completion",async kind=>{
    const fixture=await setup();
    try{
      fixture.database.transaction(db=>{
        if(kind==="orphan-gate")db.prepare("INSERT INTO joi_goal_execution_gates(goal_input_id,question_id,question_version,status,reason_code,created_at,updated_at) VALUES ('goal','orphan',1,'WAITING_INPUT','question_required',?,?)").run(fixture.now,fixture.now);
        if(kind==="completed-main-stop")db.prepare("UPDATE joi_main_turn_supervision SET state='STOP_UNCONFIRMED' WHERE turn_id='synthesis-turn'").run();
        if(kind==="terminal-partner-stop")db.prepare(`INSERT INTO partner_run_supervision(dispatch_attempt_id,state,last_progress_at,last_activity_at,output_bytes,updated_at)
          VALUES ('attempt-1','STOP_UNCONFIRMED',?,?,0,?)`).run(fixture.now,fixture.now,fixture.now);
      });
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("CLEARED");
      expect(facts(fixture).reviews).toBe(0);
      if(kind==="orphan-gate")expect(fixture.database.transaction(db=>db.prepare("SELECT status FROM joi_goal_execution_gates WHERE goal_input_id='goal'").get()?.status)).toBe("OPEN");
    }finally{await fixture.close();}
  });
  it("CLOSE-17: current evidence lost to UNKNOWN schedules fresh coverage instead of closing or waiting",async()=>{
    const fixture=await setup();
    try{
      fixture.database.transaction(db=>db.exec("UPDATE partner_runs SET status='UNKNOWN' WHERE run_id='run-1'; UPDATE dispatch_attempts SET status='UNKNOWN' WHERE dispatch_attempt_id='attempt-1'; UPDATE work_items SET status='FAILED',access_mode='WRITE' WHERE work_id='work-1'; UPDATE work_results SET status='UNKNOWN' WHERE result_id='result-1'; UPDATE partner_result_events SET status='UNKNOWN' WHERE run_id='run-1';"));
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) n FROM joi_inbox_messages WHERE input_id LIKE '%:coverage' AND status='PENDING'").get()?.n)).toBe(1);
    }finally{await fixture.close();}
  });
  it.each([false, true])("runs Pi, evidence reads, durable finalization and closure through the actual coordinator (empty final=%s)", async empty => {
    const fixture = await setup("SYNTHESIS", true, false);
    try {
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn'").run();
        db.prepare("UPDATE joi_main_turn_supervision SET state='SETTLED' WHERE turn_id='synthesis-turn'").run();
      });
      const draft = { version: 1 as const, claims: [{ statement: "The current scope is checked.", requirementIds: ["finding"], resultIds: ["result-1"] }], unresolved: [], conflicts: [] };
      const provider = fauxProvider({ provider: "completion-chain" });
      provider.setResponses([
        fauxAssistantMessage([fauxText("I will inspect the evidence."), fauxToolCall("work_read_evidence", {})], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxToolCall("turn_complete", {})], { stopReason: "toolUse" }),
        fauxAssistantMessage(empty ? [] : [fauxText("The current scope is verified; no follow-up is required.")]),
        ...(empty ? [fauxAssistantMessage([fauxText("The current scope is verified; no follow-up is required.")])] : []),
      ]);
      const models = createModels(); models.setProvider(provider.provider);
      const results = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
      const runtime = new PiReasoningRuntime({ model: provider.getModel(), models, thinkingLevel: "off",
        sessionStore: new SqlitePiReasoningSessionStore(fixture.database), tools: turn => [
          { name: "work_read_evidence", label: "Evidence", description: "Read current result", parameters: Type.Object({}),
            execute: async toolCallId => ({ content: [{ type: "text" as const, text: JSON.stringify(await results.read({
              goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-1", receipt: { turnId: turn.turnId, toolCallId },
            })) }], details: {} }) },
          { name: "turn_complete", label: "Complete", description: "Validate current synthesis", parameters: Type.Object({}), execute: async () => {
            await fixture.inbox.validateSynthesisState(fixture.inputId, draft, "RESULT_SYNTHESIZED");
            return { content: [{ type: "text" as const, text: JSON.stringify({ outcome: "RESULT_SYNTHESIZED", status: "VALIDATED" }) }], details: { synthesisState: draft } };
          } },
        ] });
      const coordinator = new JoiCoordinator({ clock: fixture.clock, ids: fixture.ids, runtime, workbenches: fixture.workbenches,
        requirements: new SqliteGoalRequirementsRepository(fixture.database), router: { decide: () => Promise.reject(new Error("Synthetic bound goal")) },
        sources: { selectInitial: turnId => Promise.resolve({ turnId, sourceId: "synthetic", sourceRevisionId: "synthetic", modelId: "synthetic", modelRevisionId: "synthetic" }) },
        store: { loadInput: id => fixture.inbox.loadInput(id),
          createTurn: input => fixture.inbox.createTurn({ inputId: input.inputId, turnId: input.turnId, sessionId: input.sessionId,
            workbenchId: input.workbenchId, createdAt: input.createdAt, ...(input.requirementsRevision === undefined ? {} : { requirementsRevision: input.requirementsRevision }) }),
          finalizeInput: (id, turnId, completion) => fixture.inbox.finalizeInput(id, turnId, completion),
          completeInput: (id, turnId, completion) => fixture.inbox.completeInput(id, turnId, completion),
          requireClarification: (id, reason) => fixture.inbox.requireClarification(id, reason) },
      });
      await coordinator.handle(fixture.inputId);
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS count FROM joi_goal_delivery_receipts WHERE goal_input_id='goal'").get()?.count)).toBe(1);
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("CLEARED");
      expect(facts(fixture).reviews).toBe(0);
      expect(facts(fixture).work).toBe(1);
      expect(provider.getPendingResponseCount()).toBe(0);
    } finally { await fixture.close(); }
  });
  it.each(["SYNTHESIS", "INDEPENDENT_REVIEW", "USER_APPROVAL"])("cannot bypass %s review through idle-goal finalization", async review => {
    const fixture = await setup(review);
    try {
      const finalized = fixture.database.transaction(db => finalizeGoalWithAvailableEvidence(db, "goal", fixture.now));
      expect(finalized).toBe(false);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
    } finally { await fixture.close(); }
  });
  it("settles verified current read-only delivery without another model review, including repeated ticks", async () => {
    const fixture = await setup();
    try {
      await tick(fixture);
      expect(facts(fixture)).toEqual({ map: { status: "CLEARED", reviewed_revision: 1, reviewed_requirements_revision: 1, continuation_used: 0 }, reviews: 0, work: 1 });
      await tick(fixture, new SqliteJoiHarnessRepository(fixture.database));
      expect(facts(fixture).reviews).toBe(0);
      expect(facts(fixture).work).toBe(1);
    } finally { await fixture.close(); }
  });

  it("automatically settles eligible candidates without a mode option", async () => {
    const fixture = await setup();
    try {
      await tick(fixture, new SqliteJoiHarnessRepository(fixture.database));
      expect(facts(fixture).map?.status).toBe("CLEARED");
      expect(facts(fixture).reviews).toBe(0);
      expect(fixture.database.transaction(db => db.prepare("SELECT mode,candidate,action FROM joi_goal_completion_decisions WHERE goal_input_id='goal'").get()))
        .toEqual({ mode: "enforce", candidate: "FINALIZE", action: "FINALIZED" });
    } finally { await fixture.close(); }
  });

  it("waits for an active user execution gate", async () => {
    const fixture = await setup();
    try {
      await fixture.inbox.requireClarification("goal","question_required","A real pending question");
      await tick(fixture, new SqliteJoiHarnessRepository(fixture.database));
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(facts(fixture).reviews).toBe(0);
      expect(fixture.database.transaction(db => db.prepare("SELECT mode,candidate,action FROM joi_goal_completion_decisions WHERE goal_input_id='goal'").get()))
        .toEqual({ mode: "enforce", candidate: "WAIT", action: "WAIT" });
    } finally { await fixture.close(); }
  });

  it("rolls back completion when durable decision persistence fails", async () => {
    const fixture = await setup();
    try {
      const [digest] = await fixture.harness.listReviewDigests();
      assert(digest !== undefined);
      fixture.database.transaction(db => db.exec(`CREATE TEMP TRIGGER reject_completion_decision BEFORE INSERT ON joi_goal_completion_decisions
        BEGIN SELECT RAISE(ABORT,'synthetic decision failure'); END;`));
      await expect(fixture.harness.settleCompletion({ digest, now: fixture.now })).rejects.toThrow("synthetic decision failure");
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(facts(fixture).reviews).toBe(0);
    } finally { await fixture.close(); }
  });

  it("does not let a full batch of waiting goals starve another ready goal", async () => {
    const fixture = await setup();
    try {
      fixture.database.transaction(db => {
        for (let index = 0; index < 10; index++) {
          const id = `waiting-${String(index)}`;
          db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at,clarification_reason_code)
            VALUES (?,?,'Synthetic awaiting acceptance','CLARIFICATION_REQUIRED',?,'2020-01-01','2020-01-01','question_required')`).run(id, id, fixture.workbenchId);
          db.prepare("INSERT INTO joi_harness_maps(goal_input_id,workbench_id,status,created_at,updated_at) VALUES (?,?,'ACTIVE','2020-01-01','2020-01-01')").run(id, fixture.workbenchId);
          db.prepare("INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES (?,1,1,'2020-01-01')").run(id);
          db.prepare("INSERT INTO joi_goal_outcomes(input_id,result_revision,disposition,completion_summary,completed_at,updated_at) VALUES (?,1,'COMPLETED','Synthetic saved result','2020-01-01','2020-01-01')").run(id);
        }
      });
      await tick(fixture);
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("CLEARED");
      expect(facts(fixture).reviews).toBe(0);
    } finally { await fixture.close(); }
  });

  it.each(["SYNTHESIS", "INDEPENDENT_REVIEW"])("publishes consistent home and detail lifecycle for %s", async review => {
    const fixture = await setup(review);
    try {
      await tick(fixture);
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      const home = (await feed.load(fixture.clock.now())).goals.find(item => item.goalId === "goal");
      const detail = await feed.loadGoalDetail("goal", { view: "summary" });
      const expected = review === "SYNTHESIS" ? "FINISHED" : "ORGANIZING";
      expect(home?.lifecycle?.policyClass).toBe(expected);
      expect(detail?.harness?.progress?.lifecycle?.policyClass).toBe(expected);
      expect(home?.status === "COMPLETED").toBe(review === "SYNTHESIS");
    } finally { await fixture.close(); }
  });

  it("recovers occurrence settlement from durable closure and requires fresh evidence for the next occurrence", async () => {
    const fixture = await setup();
    try {
      const store = new SqliteAutomationStore(fixture.database);
      const service = new AutomationService({ store, clock: fixture.clock, ids: fixture.ids, workbenches: fixture.workbenches });
      const routine = await service.create({ name: "Recurring verification", prompt: "Check this execution scope",
        frequency: { kind: "interval", hours: 1 }, target: { kind: "GOAL_CONTINUATION", goalId: "goal" } });
      fixture.database.transaction(db => {
        db.prepare("UPDATE workbench_workspace_bindings SET status='READY' WHERE workbench_id=?").run(fixture.workbenchId);
        db.prepare(`INSERT INTO joi_automation_runs(run_id,routine_id,occurrence_at,input_id,idempotency_key,triggered_at,queued_at,status,result)
          VALUES ('current-occurrence',?,?,'goal','current-occurrence',?,?,'RUNNING','RUNNING')`).run(routine.routineId, fixture.now, fixture.now, fixture.now);
      });
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("CLEARED");
      const restarted = new SqliteAutomationStore(fixture.database);
      await restarted.claimDue({ now: fixture.now, timezone: "UTC" });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_automation_runs WHERE run_id='current-occurrence'").get()?.status)).toBe("COMPLETED");
      fixture.clock.advance(1000);
      const next = await restarted.runNow({ routineId: routine.routineId, idempotencyKey: "next-occurrence", inputId: "unused", now: fixture.clock.now().toISOString() });
      expect(next?.inputId).toBe("goal");
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      const decision = await fixture.harness.settleCompletion({ digest: { goalInputId: "goal", workbenchId: fixture.workbenchId, resultRevision: 1 }, now: fixture.clock.now().toISOString() });
      expect(decision.action).toBe("WAIT");
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_automation_runs WHERE run_id='current-occurrence'").get()?.status)).toBe("COMPLETED");
      expect(facts(fixture).work).toBe(1);
    } finally { await fixture.close(); }
  });

  it.each([undefined, "INDEPENDENT_REVIEW", "USER_APPROVAL", "UNKNOWN"])("keeps required or unknown review policy %s on the review path", async review => {
    const fixture = await setup(review);
    try {
      // An absent legacy policy must stay absent rather than inheriting a default.
      if (review === undefined) fixture.database.transaction(db => {
        const row = db.prepare("SELECT requirements_json FROM joi_goal_requirement_snapshots WHERE goal_input_id='goal' AND revision=1").get();
        const items = JSON.parse(String(row?.requirements_json)) as Record<string, unknown>[];
        for (const item of items) delete item.acceptanceReview;
        db.prepare("UPDATE joi_goal_requirement_snapshots SET requirements_json=? WHERE goal_input_id='goal' AND revision=1").run(JSON.stringify(items));
      });
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(facts(fixture).reviews).toBe(1);
    } finally { await fixture.close(); }
  });

  it("requires a canonical final-delivery receipt instead of a nonempty outcome summary", async () => {
    const fixture = await setup("SYNTHESIS", false);
    try { await tick(fixture); expect(facts(fixture).reviews).toBe(1); }
    finally { await fixture.close(); }
  });

  it.each(["OPEN_PATH", "FOG", "WRITE", "STALE_EVIDENCE", "NO_REQUIREMENTS", "MATERIAL_GAP"] as const)("retains model judgment for %s", async kind => {
    const fixture = await setup();
    try {
      fixture.database.transaction(db => {
        if (kind === "OPEN_PATH") db.prepare("INSERT INTO joi_harness_paths(path_id,goal_input_id,layer,title,status,created_at,updated_at) VALUES ('judgment','goal',1,'Unresolved route','OPEN',?,?)").run(fixture.now, fixture.now);
        if (kind === "FOG") db.prepare("INSERT INTO joi_harness_fog(fog_id,goal_input_id,note,status,created_at,updated_at) VALUES ('fog','goal','Needs judgment','ACTIVE',?,?)").run(fixture.now, fixture.now);
        if (kind === "WRITE") db.prepare("UPDATE work_items SET access_mode='WRITE' WHERE input_id='goal'").run();
        if (kind === "STALE_EVIDENCE") db.prepare("UPDATE partner_runs SET created_at='2020-01-01T00:00:00.000Z' WHERE run_id='run-1'").run();
        if (kind === "NO_REQUIREMENTS") db.prepare("UPDATE joi_goal_requirement_snapshots SET requirements_json='[]' WHERE goal_input_id='goal' AND revision=1").run();
        if (kind === "MATERIAL_GAP") {
          const row = db.prepare("SELECT synthesis_state_json FROM joi_goal_outcomes WHERE input_id='goal'").get();
          const state = JSON.parse(String(row?.synthesis_state_json)) as { unresolved: unknown[] };
          state.unresolved.push({ description: "Unscoped material gap", requirementIds: [], resultIds: [] });
          db.prepare("UPDATE joi_goal_outcomes SET synthesis_state_json=? WHERE input_id='goal'").run(JSON.stringify(state));
        }
      });
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      if (kind === "MATERIAL_GAP") {
        expect(fixture.database.transaction(db => db.prepare(`SELECT COUNT(*) AS n FROM joi_inbox_messages
          WHERE goal_input_id='goal' AND input_id LIKE '%:coverage' AND status='PENDING'`).get()?.n)).toBe(1);
      } else expect(facts(fixture).reviews).toBe(1);
    } finally { await fixture.close(); }
  });

  it("rechecks the current evidence and user gate after scanning a completion candidate", async () => {
    const fixture = await setup();
    try {
      const [digest] = await fixture.harness.listReviewDigests();
      assert(digest !== undefined);
      fixture.database.transaction(db => db.prepare("UPDATE joi_goal_result_sets SET revision=2 WHERE original_input_id='goal'").run());
      expect((await fixture.harness.settleCompletion({ digest, now: fixture.now })).action).toBe("WAIT");
      await fixture.harness.enqueueReview({ digest, now: fixture.now });
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(facts(fixture).reviews).toBe(0);
    } finally { await fixture.close(); }
  });

  it("does not settle a stale scan digest after another review has claimed the revision", async () => {
    const fixture = await setup();
    try {
      const [digest] = await fixture.harness.listReviewDigests();
      assert(digest !== undefined);
      fixture.database.transaction(db => db.prepare("UPDATE joi_harness_maps SET reviewed_revision=1,reviewed_requirements_revision=1 WHERE goal_input_id='goal'").run());
      expect((await fixture.harness.settleCompletion({ digest, now: fixture.now })).action).toBe("WAIT");
      expect(facts(fixture).map?.status).toBe("ACTIVE");
    } finally { await fixture.close(); }
  });

  it.each(["GATE", "PAUSED", "PENDING_FINALIZATION", "STOP_UNCONFIRMED", "PARTNER_UNCONFIRMED", "UNKNOWN_RUN", "NEW_SOURCE"] as const)("does not finalize through %s", async kind => {
    const fixture = await setup();
    try {
      if(kind==="GATE")await fixture.inbox.requireClarification("goal","question_required","A real pending question");
      fixture.database.transaction(db => {
        if (kind === "PAUSED") db.prepare("UPDATE joi_goal_liveness SET user_paused=1 WHERE goal_input_id='goal'").run();
        if (kind === "STOP_UNCONFIRMED") {
          db.prepare("UPDATE joi_turns SET status='FAILED' WHERE turn_id='synthesis-turn'").run();
          db.prepare("UPDATE joi_main_turn_supervision SET state='STOP_UNCONFIRMED' WHERE turn_id='synthesis-turn'").run();
        }
        if (kind === "PARTNER_UNCONFIRMED") db.prepare(`INSERT INTO partner_run_quarantines(dispatch_attempt_id,work_id,root_key,created_at)
          VALUES ('attempt-1','work-1','synthetic-workspace',?)`).run(fixture.now);
        if (kind === "UNKNOWN_RUN") db.prepare("UPDATE partner_runs SET status='UNKNOWN' WHERE run_id='run-1'").run();
        if (kind === "PENDING_FINALIZATION") db.prepare(`INSERT INTO joi_turn_finalizations(turn_id,input_id,goal_input_id,epoch,completion_json,status,next_retry_at,created_at,updated_at)
          SELECT 'synthesis-turn',?,'goal',epoch,'null','PENDING',?,?,? FROM joi_goal_liveness WHERE goal_input_id='goal'`).run(fixture.inputId, fixture.now, fixture.now, fixture.now);
        if (kind === "NEW_SOURCE") db.prepare("INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars) VALUES ('goal',2,'USER','Additional requirement',22)").run();
      });
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(facts(fixture).work).toBe(1);
    } finally { await fixture.close(); }
  });

  it("requires current readable coverage and does not treat passing nonempty evidence as sufficient", async () => {
    const fixture = await setup();
    try {
      fixture.database.transaction(db => db.prepare("DELETE FROM joi_goal_evidence_reads WHERE result_id='result-1'").run());
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(facts(fixture).work).toBe(1);
    } finally { await fixture.close(); }
  });

  it("does not reuse final delivery after a new goal epoch or occurrence", async () => {
    const fixture = await setup();
    try {
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_goal_liveness SET epoch=epoch+1 WHERE goal_input_id='goal'").run();
      });
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(facts(fixture).reviews).toBe(1);
    } finally { await fixture.close(); }
  });

  it("rolls back the decision with failed map settlement and resumes without repeating business execution", async () => {
    const fixture = await setup();
    try {
      fixture.database.transaction(db => db.exec(`CREATE TEMP TRIGGER reject_goal_closure BEFORE UPDATE OF status ON joi_harness_maps
        WHEN NEW.status='CLEARED' BEGIN SELECT RAISE(ABORT,'synthetic settlement failure'); END;`));
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS count FROM joi_goal_completion_decisions WHERE action='FINALIZED'").get()?.count)).toBe(0);
      fixture.database.transaction(db => db.exec("DROP TRIGGER reject_goal_closure"));
      await tick(fixture, new SqliteJoiHarnessRepository(fixture.database));
      expect(facts(fixture).map?.status).toBe("CLEARED");
      expect(facts(fixture).reviews).toBe(0);
      expect(facts(fixture).work).toBe(1);
    } finally { await fixture.close(); }
  });
});
