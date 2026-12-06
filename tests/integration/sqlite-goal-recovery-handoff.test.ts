import { JoiInboxService } from "../../src/main/application/joi/joi-inbox-service.js";
import { UserQuestionService } from "../../src/main/application/joi/user-question-service.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { SqliteUserQuestionStore } from "../../src/main/infrastructure/persistence/sqlite-user-question-store.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

const delivery = "Run the prepared script locally.\n\n```powershell\n.\\switch.ps1\n```\nReport the verification output.";

async function setup(mode: "handoff" | "contract" | "live-work" | "other-input" | "nonblocked" | "other-owner" | "inferred" | "stale-outcome" | "legacy") {
  const f = await createRuntimeFixture();
  onTestFinished(() => f.close());
  const repo = new SqliteJoiInboxRepository(f.database, f.clock);
  const inbox = new JoiInboxService({repository:repo,clock:f.clock,ids:f.ids});
  const questions = new UserQuestionService({store:new SqliteUserQuestionStore(f.database),clock:f.clock,
    onAnswered:async q => { await repo.applyAnsweredGoalQuestion(q.questionId); }});
  onTestFinished(() => questions.close());
  const wb = await f.workbenchRegistry.create({name:"Fixture",personaSummary:"fixture",projectLabel:"fixture",scopeSummary:"fixture"});
  const goal = await inbox.accept({text:"Complete the local installation",idempotencyKey:"handoff-fixture",workbenchId:wb.workbenchId});
  const requirements = new SqliteGoalRequirementsRepository(f.database);
  const scope = {goalInputId:goal.inputId,workbenchId:wb.workbenchId};
  if (mode==="contract") {
    await requirements.ensure(scope);
    const source=await requirements.readSource({...scope,sourceRevision:1,offset:0});
    await requirements.update({...scope,expectedRevision:0,processedSourceRevision:1,retirements:[],upserts:[
      {id:"install",text:source.text,kind:"OBJECTIVE",scope:"GLOBAL",mandatory:true,source:{sourceRevision:1,start:0,end:source.text.length}},
    ]});
  }
  const now=f.clock.now().toISOString();
  const owner=mode==="other-owner" ? "other-review" : "joi_stability:blocked-next-step:"+goal.inputId+":e1:n1";
  f.database.transaction(db=>{
    db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(goal.inputId);
    db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS' WHERE goal_input_id=?").run(goal.inputId);
    db.prepare("INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES('initial',?,? ,'initial-session','COMPLETED',?,?)").run(goal.inputId,wb.workbenchId,now,now);
    db.prepare("INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES('done',?,?, 'Prepare switch','{}','READ',?,?,?)").run(wb.workbenchId,goal.inputId,mode==="live-work"?"RUNNING":"COMPLETED",now,now);
    db.prepare("INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES(?,1,1,?)").run(goal.inputId,now);
    db.prepare("INSERT INTO joi_goal_outcomes(input_id,result_revision,completion_summary,completed_at,updated_at,disposition) VALUES(?,1,'Installation remains',?,?,?)").run(goal.inputId,mode==="stale-outcome"?"2000-01-01T00:00:00.000Z":now,now,mode==="nonblocked"?"CONTINUE":"BLOCKED");
    if(mode==="contract") db.prepare("UPDATE joi_goal_outcomes SET requirements_revision=1 WHERE input_id=?").run(goal.inputId);
    db.prepare("INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at) VALUES(?,?,'Reconcile gap','PENDING',?,?,?,?)").run(owner,owner,wb.workbenchId,goal.inputId,now,now);
    if (mode!=="legacy") db.prepare("INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,receipt_kind,created_at,completed_at) VALUES(?,?,?,1,'RECONCILE','','COMPLETED','USER_GATE_CREATED',?,?)").run(owner,owner,goal.inputId,now,now);
    if(mode==="other-input") db.prepare("INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at) VALUES('independent','independent','Independent next action','PENDING',?,?,?,?)").run(wb.workbenchId,goal.inputId,now,now);
  });
  await repo.requireClarification(owner,"question_required","Send the prepared instructions?",undefined,undefined,{question:"Send the prepared instructions?",options:[{id:"send",label:"Send instructions",recommended:true}]});
  const q=(await questions.list({kind:"GOAL",id:goal.inputId}))[0];
  if (!q) throw new Error("Missing active question");
  await questions.answer(q.scope,q.questionId,{version:q.version,selectedOptionIds:["send"]});
  const resume="joi_goal_resume:goal:"+goal.inputId+":v"+String(q.version);
  await repo.createTurn({inputId:resume,turnId:"resume-turn",sessionId:"resume-session",workbenchId:wb.workbenchId,createdAt:now,...(mode==="contract"?{requirementsRevision:1}:{})});
  if (mode==="contract") {
    await requirements.readSource({...scope,sourceRevision:2,offset:0,turnId:"resume-turn"});
    await requirements.update({...scope,expectedRevision:1,processedSourceRevision:2,upserts:[],retirements:[],turnId:"resume-turn"});
    await repo.resumeGoal({inputId:resume,turnId:"resume-turn",requirementsRevision:1});
  } else {
    await repo.resumeGoal({inputId:resume,turnId:"resume-turn"});
    // A legacy recovery can consume a one-off reply without changing its contract.
    f.database.transaction(db=>db.prepare("UPDATE joi_goal_requirement_sources SET handling_input_id=? WHERE goal_input_id=? AND source_key=?").run(resume,goal.inputId,"question:"+q.questionId));
  }
  await repo.finalizeInput(resume,"resume-turn",{outcome:"DIRECT_ANSWER",completionSummary:delivery,committedByTool:mode!=="inferred"});
  const feed=new SqliteJoiHomeFeedRepository(f.database);
  return {f,repo,inbox,goal,owner,resume,q,questions,feed,wb};
}

describe("GHD goal recovery handoff",()=>{
  it("publishes the direct delivery on an actionable nonterminal wait and resumes only on explicit evidence",async()=>{
    const s=await setup("handoff");
    const card=(await s.feed.load(s.f.clock.now())).goals.find(g=>g.goalId===s.goal.inputId);
    expect(card).toMatchObject({status:"NEEDS_ATTENTION",clarification:{reasonCode:"goal_handoff_result_required",prompt:expect.stringContaining(delivery) as unknown}});
    expect(await s.repo.loadInput(s.owner)).toMatchObject({status:"CONSUMED"});
    expect(await s.repo.loadInput(s.resume)).toMatchObject({status:"CONSUMED"});
    expect((await s.feed.listGoalResults(s.goal.inputId))?.items).toEqual([]);
    expect(s.f.database.transaction(db=>db.prepare("SELECT disposition FROM joi_goal_outcomes WHERE input_id=?").get(s.goal.inputId))).toEqual({disposition:"BLOCKED"});
    s.f.clock.advance(60*60_000);
    expect(await s.questions.expire()).toEqual([]);
    const store=new SqliteGoalLivenessStore(s.f.database);
    expect(await store.listDue({now:s.f.clock.now().toISOString(),limit:25})).toEqual([]);
    const reader=new SqliteJoiTaskReader({database:s.f.database,failTurn:(id,turn)=>s.repo.failTurn(id,turn),park:async(id,failure)=>{await s.repo.park(id,failure);}});
    expect(await reader.listPendingInputs()).toEqual([]);
    const saved=(await s.inbox.list()).find(g=>g.inputId===s.goal.inputId);
    if (!saved?.questionId || saved.questionVersion===undefined) throw new Error("Missing handoff gate");
    expect(saved).toMatchObject({status:"CLARIFICATION_REQUIRED",clarificationReasonCode:"goal_handoff_result_required"});
    await expect(s.inbox.clarify({inputId:s.goal.inputId,questionId:s.q.questionId,questionVersion:s.q.version,text:"stale"})).rejects.toMatchObject({code:"joi_clarification_unavailable"});
    await expect(s.inbox.clarify({inputId:s.goal.inputId,questionId:saved.questionId,questionVersion:saved.questionVersion,workbenchId:s.wb.workbenchId})).rejects.toMatchObject({code:"joi_clarification_unavailable"});
    const answer={inputId:s.goal.inputId,questionId:saved.questionId,questionVersion:saved.questionVersion,text:"Script reported success; verify installed executable."};
    await s.inbox.clarify(answer);
    const next=await s.repo.loadInput("joi_goal_resume:goal:"+s.goal.inputId+":v"+String(saved.questionVersion));
    expect(next).toMatchObject({status:"PENDING",body:expect.stringContaining(delivery) as unknown});
    expect(next?.body).toContain(answer.text);
    await expect(s.inbox.clarify(answer)).rejects.toMatchObject({code:"joi_clarification_unavailable"});
    const nextId="joi_goal_resume:goal:"+s.goal.inputId+":v"+String(saved.questionVersion);
    expect((await reader.listPendingInputs()).map(i=>i.inputId)).toEqual([nextId]);
    const now=s.f.clock.now().toISOString();
    await s.repo.createTurn({inputId:nextId,turnId:"verification-turn",sessionId:"verification-session",workbenchId:s.wb.workbenchId,createdAt:now});
    await s.repo.resumeGoal({inputId:nextId,turnId:"verification-turn"});
    await s.repo.finalizeInput(nextId,"verification-turn",{outcome:"DIRECT_ANSWER",committedByTool:true,completionSummary:"Verification still needs the actual executable version."});
    expect((await s.feed.load(s.f.clock.now())).goals[0]).toMatchObject({status:"NEEDS_ATTENTION",clarification:{reasonCode:"goal_handoff_result_required",prompt:expect.stringContaining("Verification still needs the actual executable version.") as unknown}});
  });
  it("recovers an interrupted finalization without reissuing the handoff and permits cancellation",async()=>{
    const s=await setup("handoff");
    const before=(await s.inbox.list()).find(g=>g.inputId===s.goal.inputId);
    s.f.database.transaction(db=>db.prepare("UPDATE joi_turn_finalizations SET status='PENDING' WHERE turn_id='resume-turn'").run());
    await s.repo.reconcileFinalizations();
    const after=(await s.inbox.list()).find(g=>g.inputId===s.goal.inputId);
    expect(after).toEqual(before);
    expect(s.f.database.transaction(db=>db.prepare("SELECT status FROM joi_turn_finalizations WHERE turn_id='resume-turn'").get())).toEqual({status:"COMPLETED"});
    await s.inbox.cancel({inputId:s.goal.inputId});
    expect((await s.feed.load(s.f.clock.now())).goals[0]?.status).toBe("CANCELED");
    expect(await s.repo.loadInput(s.owner)).toMatchObject({status:"CONSUMED"});
  });
  it("keeps a handoff delivery after real requirement processing prunes the consumed choice",async()=>{
    const s=await setup("contract");
    expect((await s.feed.load(s.f.clock.now())).goals[0]).toMatchObject({status:"NEEDS_ATTENTION",clarification:{reasonCode:"goal_handoff_result_required",prompt:expect.stringContaining(delivery) as unknown}});
    expect(s.f.database.transaction(db=>db.prepare("SELECT handled_once,retain_source,body_chars FROM joi_goal_requirement_sources WHERE goal_input_id=? AND source_revision=2").get(s.goal.inputId))).toEqual({handled_once:1,retain_source:0,body_chars:0});
  });
  it.each(["live-work","other-input","nonblocked","other-owner","inferred","stale-outcome","legacy"] as const)("preserves existing recovery when handoff eligibility is not proven: %s",async mode=>{
    const s=await setup(mode);
    expect((await s.inbox.list()).find(g=>g.inputId===s.goal.inputId)?.clarificationReasonCode).not.toBe("goal_handoff_result_required");
    expect(await s.repo.loadInput(s.owner)).toMatchObject({status:"PENDING"});
  });
});
