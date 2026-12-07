import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

const NOW = "2026-11-02T00:00:00.000Z";
const LATER = "2026-11-02T00:01:00.000Z";

async function setup() {
  const fixture = await createRuntimeFixture();
  fixture.database.transaction((db) => {
    db.prepare(`INSERT INTO workbenches (workbench_id,name,persona_revision_id,persona_summary,scope_summary,
      project_label,memory_namespace_id,status,created_at,updated_at) VALUES ('wb','Fixture','p','private persona','scope','project','m','ACTIVE',?,?)`).run(NOW, NOW);
    for (const id of ["goal", "other"]) {
      db.prepare(`INSERT INTO joi_inbox_messages (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
        VALUES (?,?,?,'CONSUMED','wb',?,?)`).run(id, id, "Fixture goal", NOW, NOW);
      db.prepare(`INSERT INTO joi_harness_maps (goal_input_id,workbench_id,status,revision,reviewed_revision,created_at,updated_at)
        VALUES (?,'wb','ACTIVE',1,0,?,?)`).run(id, NOW, NOW);
    }
  });
  const addTurn = (inputId: string, goalId: string, status: string, index = 0) => fixture.database.transaction((db) => {
    db.prepare(`INSERT OR IGNORE INTO joi_inbox_messages
      (input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
      VALUES (?,?,'token=private-payload','CONSUMED','wb',?,?,?)`).run(inputId, inputId, goalId, NOW, LATER);
    db.prepare(`INSERT INTO joi_turns (turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
      VALUES (?,?,'wb','private-session',?,?,?)`).run(`turn-${inputId}-${String(index)}`, inputId, status, NOW, LATER);
  });
  return { fixture, addTurn, repository: new SqliteJoiHomeFeedRepository(fixture.database) };
}

describe("JOI's goal-scoped progress (AC-44/48/53/67)", () => {
  it("keeps the exact safe reason on the failed turn, not a later retry", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      const inputId="joi_recovery:goal:goal:r1";
      addTurn(inputId,"goal","RUNNING",1);
      await inbox.failTurn(inputId,`turn-${inputId}-1`,{reasonCode:"goal_independent_review_assignment_invalid"});
      addTurn(inputId,"goal","RUNNING",2);
      await inbox.failTurn(inputId,`turn-${inputId}-2`,{reasonCode:"goal_requirements_reply_unassigned"});
      addTurn(inputId,"goal","RUNNING",3);
      await inbox.failTurn(inputId,`turn-${inputId}-3`,{reasonCode:"private-token-123"});
      const turns=(await repository.listGoalTurns("goal",{}))?.items ?? [];
      expect(turns.find(t=>t.turnId===`turn-${inputId}-1`)).toMatchObject({status:"FAILED",failureReasonCode:"goal_independent_review_assignment_invalid"});
      expect(turns.find(t=>t.turnId===`turn-${inputId}-2`)).toMatchObject({status:"FAILED",failureReasonCode:"goal_requirements_reply_unassigned"});
      expect(turns.find(t=>t.turnId===`turn-${inputId}-3`)).not.toHaveProperty("failureReasonCode");
      expect(JSON.stringify(turns)).not.toContain("private-token-123");
    } finally { await fixture.close(); }
  });

  it("projects each turn's attributable work and decision facts without exposing private completion data", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      addTurn("goal", "goal", "COMPLETED");
      addTurn("other", "other", "COMPLETED");
      const partner=await fixture.partners.add({capabilities:[],displayName:"Synthetic",kind:"local-pi",skills:[],tools:[]});
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO work_items (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at,planned_by_turn_id)
          VALUES ('work','wb','goal','Validate delivery','{"private":"secret-work-intent"}','READ','COMPLETED',?,?,'turn-goal-0')`).run(NOW,LATER);
        db.prepare(`INSERT INTO joi_harness_decisions (decision_id,goal_input_id,kind,summary,detail,turn_id,created_at)
          VALUES ('decision','goal','APPROACH','Check current evidence','private-decision-detail','turn-goal-0',?)`).run(NOW);
        db.prepare(`INSERT INTO joi_harness_decisions (decision_id,goal_input_id,kind,summary,detail,turn_id,created_at)
          VALUES ('other-decision','other','APPROACH','wrong-goal-decision','','turn-goal-0',?)`).run(NOW);
        db.prepare(`INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at)
          VALUES ('plan','turn-goal-0','{}','[]',?)`).run(NOW);
        db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
          VALUES ('attempt','plan','work',?,1,'action','COMPLETED',?,?)`).run(partner.partnerRevisionId,NOW,LATER);
        db.prepare(`INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
          VALUES ('run','attempt','action','wb','work',?,'LOCAL_PI','synthetic','COMPLETED',?,?)`).run(partner.partnerRevisionId,NOW,LATER);
        db.prepare(`INSERT INTO work_result_bodies(body_ref,body,created_at) VALUES ('result-body','private-result-body',?)`).run(NOW);
        db.prepare(`INSERT INTO work_results(result_id,run_id,action_id,workbench_id,work_id,partner_revision_id,status,summary,body_ref,created_at)
          VALUES ('result','run','action','wb','work',?,'COMPLETED','private-result-summary','result-body',?)`).run(partner.partnerRevisionId,NOW);
        db.prepare(`INSERT INTO joi_goal_evidence_reads(turn_id,tool_call_id,goal_input_id,result_revision,requirements_revision,result_id,source_ref,start_offset,end_offset)
          VALUES ('turn-goal-0','private-tool-call','goal',1,1,'result','result-body',0,1)`).run();
        db.prepare(`INSERT INTO joi_work_directions(action_id,run_id,instructions,issued_at,turn_id)
          VALUES ('direction','run','private-direction',?,'turn-goal-0')`).run(NOW);
        db.prepare(`INSERT INTO joi_harness_fog(fog_id,goal_input_id,note,created_at,updated_at) VALUES ('fog','goal','private-fog-note',?,?)`).run(NOW,NOW);
        db.prepare(`INSERT INTO joi_fog_dispositions(fog_id,turn_id,disposition) VALUES ('fog','turn-goal-0','RESOLVED')`).run();
        db.prepare(`INSERT INTO joi_turn_finalizations (turn_id,input_id,goal_input_id,epoch,completion_json,status,next_retry_at,created_at,updated_at)
          VALUES ('turn-goal-0','goal','goal',1,?,'COMPLETED',?,?,?)`).run(JSON.stringify({ outcome:"TEAM_READY",completionSummary:"private-finalization-body" }),LATER,NOW,LATER);
      });
      const turn=(await repository.loadGoalDetail("goal", {}))?.harness?.progress?.recentTurns[0];
      expect(turn?.summary).toMatchObject({ plannedWork:1,dispatchAttempts:1,evidenceReads:1,decisions:1,directions:1,fogDispositions:1,
        workTitles:["Validate delivery"],decisionSummaries:["Check current evidence"],outcome:"TEAM_READY" });
      expect(JSON.stringify(turn)).not.toMatch(/private-finalization-body|private-decision-detail|secret-work-intent|private-session|wrong-goal-decision|private-direction|private-fog-note|private-result-body|private-result-summary|private-tool-call/u);
      const other=(await repository.loadGoalDetail("other", {}))?.harness?.progress?.recentTurns[0];
      expect(other?.summary).toMatchObject({ plannedWork:0,decisions:0,workTitles:[],decisionSummaries:[] });
    } finally { await fixture.close(); }
  });

  it("pages all turn summaries in descending stable order and rejects a cursor from another goal", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      for(let i=0;i<25;i++) addTurn(`joi_harness_review:goal:goal:r${String(i).padStart(2,"0")}`, "goal", "COMPLETED", i);
      addTurn("other", "other", "COMPLETED");
      const first=await repository.listGoalTurns("goal",{limit:12});
      expect(first?.items).toHaveLength(12);
      expect(first?.nextCursor).toBeDefined();
      const second=await repository.listGoalTurns("goal",{limit:12,cursor:first?.nextCursor ?? ""});
      const third=await repository.listGoalTurns("goal",{limit:12,cursor:second?.nextCursor ?? ""});
      expect(new Set([...(first?.items ?? []),...(second?.items ?? []),...(third?.items ?? [])].map(x=>x.turnId)).size).toBe(25);
      expect(third?.nextCursor).toBeUndefined();
      expect(await repository.listGoalTurns("missing",{})).toBeNull();
      await expect(repository.listGoalTurns("goal",{cursor:"turn-other-0"})).rejects.toMatchObject({code:"goal_turn_page_invalid"});
      await expect(repository.listGoalTurns("goal",{limit:51})).rejects.toMatchObject({code:"goal_turn_page_invalid"});
    } finally { await fixture.close(); }
  });

  it("keeps a long-running goal's polling and history bounded and identifies inspection turns from their intent", async()=>{
    const {fixture,repository}=await setup();
    try {
      fixture.database.transaction(db=>{
        const input=db.prepare(`INSERT INTO joi_inbox_messages (input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
          VALUES (?,?,'private-fixture','CONSUMED','wb','goal',?,?)`);
        const turn=db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
          VALUES (?,?,'wb','private-session','COMPLETED',?,?)`);
        for(let i=0;i<2418;i++){
          const id=`inspection-${String(i).padStart(4,"0")}`;
          input.run(id,id,NOW,LATER); turn.run(`turn-${id}`,id,NOW,LATER);
        }
        db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
          VALUES ('inspect','inspection-2417','goal',1,'INSPECT','','COMPLETED',?)`).run(NOW);
      });
      const progress=(await repository.loadGoalDetail("goal",{}))?.harness?.progress;
      expect(progress?.turnCount).toBe(2418);
      expect(progress?.recentTurns.find(turn=>turn.turnId==="turn-inspection-2417")?.stage).toBe("RECOVERING");
      expect(progress?.recentTurns).toHaveLength(12);
      const history=await repository.listGoalTurns("goal",{});
      expect(history?.items).toHaveLength(24);
      expect(history?.nextCursor).toBe(history?.items.at(-1)?.turnId);
      expect(JSON.stringify(history)).not.toMatch(/private-fixture|private-session/u);
    }finally{await fixture.close();}
  });

  it("distinguishes a queued review from execution and includes only bounded safe turn facts", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      for (let i = 0; i < 15; i++) addTurn(`joi_harness_review:goal:goal:r${String(i + 1)}`, "goal", "COMPLETED", i);
      addTurn("joi_harness_review:goal:other:r99", "other", "RUNNING");
      fixture.database.transaction((db) => db.prepare(`INSERT INTO joi_inbox_messages
        (input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
        VALUES ('joi_harness_review:goal:goal:r16','queued','cookie=private-queued','PENDING','wb','goal',?,?)`).run(LATER, LATER));
      const progress = (await repository.loadGoalDetail("goal", {}))?.harness?.progress;
      expect(progress).toMatchObject({ state: "QUEUED", stage: "REVIEWING", turnCount: 15, reviewCount: 15, updatedAt: LATER });
      expect(progress?.recentTurns).toHaveLength(12);
      expect(progress?.recentTurns.every((turn) => turn.status === "COMPLETED")).toBe(true);
      const serialized = JSON.stringify(progress);
      for (const secret of ["private-payload", "private-session", "private persona", "private-queued", "other:r99"]) expect(serialized).not.toContain(secret);
    } finally { await fixture.close(); }
  });

  it("reports a live synthesis and updates when its turn ends without pretending the map is complete", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      addTurn("joi_result_input:goal:goal", "goal", "RUNNING");
      let progress = (await repository.loadGoalDetail("goal", {}))?.harness?.progress;
      expect(progress).toMatchObject({ state: "RUNNING", stage: "FINALIZING", recentTurns: [{ status: "RUNNING", stage: "FINALIZING", startedAt: NOW, updatedAt: LATER }] });
      fixture.database.transaction((db) => db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE input_id='joi_result_input:goal:goal'").run());
      progress = (await repository.loadGoalDetail("goal", {}))?.harness?.progress;
      expect(progress?.state).toBe("IDLE");
      expect(progress?.recentTurns[0]?.status).toBe("COMPLETED");
    } finally { await fixture.close(); }
  });

  it("shows partner waiting, user waiting and cancellation from durable facts", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      addTurn("goal", "goal", "COMPLETED");
      fixture.database.transaction((db) => db.prepare(`INSERT INTO work_items
        (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES ('work','wb','goal','private work','{}','READ','RUNNING',?,?)`).run(NOW, LATER));
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress).toMatchObject({ state: "WAITING_PARTNERS", work: { active: 1, total: 1 } });
      addTurn("goal", "goal", "WAITING", 1);
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("WAITING_PARTNERS");
      fixture.database.transaction((db) => db.prepare(`INSERT INTO joi_goal_execution_gates
        (goal_input_id,question_id,question_version,status,reason_code,created_at,updated_at)
        VALUES ('goal','q',1,'WAITING_INPUT','partner_question',?,?)`).run(NOW, LATER));
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("WAITING_USER");
      fixture.database.transaction((db) => db.prepare("UPDATE joi_inbox_messages SET canceled_at=? WHERE input_id='goal'").run(LATER));
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("CANCELED");
    } finally { await fixture.close(); }
  });

  it("reports a current blocked outcome as stopped and never completes a map whose result is uncommitted", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      addTurn("joi_result_input:goal:goal", "goal", "COMPLETED");
      fixture.database.transaction((db) => {
        db.prepare(`INSERT INTO joi_goal_result_sets (original_input_id,revision,synthesized_revision,updated_at)
          VALUES ('goal',1,1,?)`).run(LATER);
        db.prepare(`INSERT INTO joi_goal_outcomes
          (input_id,result_revision,completion_summary,completed_at,updated_at,disposition)
          VALUES ('goal',1,'private blocked result',?,?,'BLOCKED')`).run(LATER, LATER);
      });
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("FAILED");
      fixture.database.transaction((db) => {
        db.prepare("DELETE FROM joi_goal_outcomes WHERE input_id='goal'").run();
        db.prepare("UPDATE joi_harness_maps SET status='CLEARED',reviewed_revision=1 WHERE goal_input_id='goal'").run();
      });
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("IDLE");
      fixture.database.transaction((db) => {
        db.prepare(`INSERT INTO joi_goal_outcomes
          (input_id,result_revision,completion_summary,completed_at,updated_at,disposition)
          VALUES ('goal',1,'retained closed lifecycle',?,?,'CONTINUE')`).run(LATER, LATER);
        db.prepare("UPDATE joi_harness_maps SET reviewed_revision=0 WHERE goal_input_id='goal'").run();
      });
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("COMPLETED");
    } finally { await fixture.close(); }
  });

  it("shows parked current synthesis failure as stopped rather than promising automatic recovery", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      addTurn("joi_result_input:goal:goal", "goal", "FAILED");
      fixture.database.transaction((db) => {
        db.prepare(`INSERT INTO joi_goal_result_sets (original_input_id,revision,synthesized_revision,synthetic_input_id,updated_at)
          VALUES ('goal',1,0,'joi_result_input:goal:goal',?)`).run(LATER);
        db.prepare("UPDATE joi_inbox_messages SET failed_at=?,result_revision=1 WHERE input_id='joi_result_input:goal:goal'").run(LATER);
      });
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("FAILED");
      fixture.database.transaction((db) => db.prepare("UPDATE joi_goal_result_sets SET revision=2 WHERE original_input_id='goal'").run());
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("IDLE");
    } finally { await fixture.close(); }
  });

  it("does not promise automatic recovery for a failed planning turn without queued work", async () => {
    const { fixture, addTurn, repository } = await setup();
    try {
      addTurn("goal", "goal", "FAILED");
      expect((await repository.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("FAILED");
    } finally { await fixture.close(); }
  });
});
