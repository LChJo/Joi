import path from "node:path";
import { openRuntimeDatabaseFixture } from "../support/runtime-database-fixture";
import { createModelSource } from "../../src/main/domain/model-sources/model-source";
import { SqliteModelSourceRepository } from "../../src/main/infrastructure/persistence/sqlite-model-source-repository";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@joi-pi/pi-ai";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime";
import { withGoalRequirementsTools } from "../../src/main/infrastructure/pi/joi-requirements-tools";
import type { JoiReasoningSessionSnapshot } from "../../src/main/application/ports/primary-reasoning-runtime";
import { createRuntimeFixture } from "../support/runtime-fixture";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store";
import { SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository";
import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component";
import { goalInspectionTools } from '../../src/main/infrastructure/pi/joi-goal-inspection-tools';
import { SqliteWorkPlanRepository } from '../../src/main/infrastructure/persistence/sqlite-work-plan-repository';

import { JoiAttachmentService } from "../../src/main/infrastructure/artifacts/joi-attachment-service.js";

it("GI-02/03/04/06 accepts ordered idempotent interjections and schedules one inspection without touching the running Work", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const wb = await fixture.workbenchRegistry.create({ name: "Synthetic", personaSummary: "Synthetic", projectLabel: "Synthetic", scopeSummary: "Synthetic" });
    const now = fixture.clock.now().toISOString(), goal = "interjection-goal";
    const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
    const liveness = new SqliteGoalLivenessStore(fixture.database);
    const requirements = new SqliteGoalRequirementsRepository(fixture.database);
    await inbox.create({ inputId: goal, idempotencyKey: goal, body: "Verify fixture", status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
    await inbox.createTurn({ inputId: goal, turnId: "initial", sessionId: "initial", workbenchId: wb.workbenchId, createdAt: now });
    fixture.database.transaction(db => db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES ('active-work',?,?,'Synthetic','{}','READ','RUNNING',?,?)`).run(wb.workbenchId,goal,now,now));
    await inbox.completeInput(goal,"initial");
    const first = await inbox.interject({ goalInputId: goal, interjectionId: "one", idempotencyKey: "key-one", text: "Check tests" });
    const storage=new JoiAttachmentService({clock:fixture.clock,database:fixture.database,ids:fixture.ids,rootDirectory:path.join(fixture.root,"artifacts")});
    const upload=(filename:string)=>storage.upload({filename,mimeType:"text/plain",bytes:new TextEncoder().encode("Synthetic input.")});
    const file=await upload("before.txt");
    const later=await upload("later.txt");
    const second = await inbox.interject({attachmentIds:[file.attachmentId],goalInputId: goal, interjectionId: "two", idempotencyKey: "key-two", text: "No release" });
    expect(first.sourceRevision).toBeLessThan(second.sourceRevision);
    expect(await inbox.interject({ goalInputId: goal, interjectionId: "duplicate", idempotencyKey: "key-one", text: "Check tests" })).toEqual(first);
    await expect(inbox.interject({ goalInputId: goal, interjectionId: "duplicate", idempotencyKey: "key-one", text: "Different" })).rejects.toMatchObject({ code: "goal_interjection_idempotency_conflict" });
    expect((await inbox.listInterjections(goal)).items.map(x=>x.text)).toEqual(["No release","Check tests"]);
    const reopened=await openRuntimeDatabaseFixture(path.join(fixture.root,"runtime.sqlite"));
    try {
      expect((await new SqliteJoiInboxRepository(reopened,fixture.clock).listInterjections(goal)).items.map(x=>[x.text,x.status])).toEqual([["No release","PENDING"],["Check tests","PENDING"]]);
    } finally {reopened.close();}
    await expect(requirements.assertReady(goal)).rejects.toMatchObject({ code: "goal_requirements_pending" });
    expect(fixture.database.transaction(db=>db.prepare("SELECT status FROM work_items WHERE work_id='active-work'").get())).toMatchObject({ status: "RUNNING" });
    expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id=?").get(goal)?.n)).toBe(0);
    fixture.clock.advance(180_000);
    await new GoalLivenessComponent({store:liveness,gate:{hasReadySource:()=>Promise.resolve(false)}}).update({now:fixture.clock.now(),clock:fixture.clock,tickId:1});
    expect(fixture.database.transaction(db=>db.prepare('SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id=?').get(goal)?.n)).toBe(0);
    fixture.clock.advance(180_000);
    const tick = () => new GoalLivenessComponent({ store: liveness, gate: { hasReadySource: () => Promise.resolve(true) } }).update({ now: fixture.clock.now(), clock: fixture.clock, tickId: 1 });
    await tick(); await tick();
    expect(fixture.database.transaction(db=>db.prepare("SELECT kind FROM joi_goal_intents WHERE goal_input_id=?").all(goal))).toEqual([{ kind: "INSPECT" }]);
    expect(fixture.database.transaction(db=>db.prepare("SELECT status FROM work_items WHERE work_id='active-work'").get())).toMatchObject({ status: "RUNNING" });

    const intent=String(fixture.database.transaction(db=>db.prepare('SELECT input_id FROM joi_goal_intents WHERE goal_input_id=?').get(goal)?.input_id));
    const contract=await requirements.ensure({goalInputId:goal,workbenchId:wb.workbenchId});
    await inbox.createTurn({inputId:intent,turnId:'inspection',sessionId:'inspection',workbenchId:wb.workbenchId,createdAt:fixture.clock.now().toISOString(),requirementsRevision:contract.revision});
    const third=await inbox.interject({goalInputId:goal,interjectionId:'three',idempotencyKey:'key-three',text:'New check',attachmentIds:[later.attachmentId]});
    expect(await inbox.reviewFiles(goal,"inspection")).toMatchObject([{attachmentId:file.attachmentId,filename:"before.txt"}]);
    expect(await inbox.reviewFiles("other-goal","inspection")).toEqual([]);
    const page=await liveness.inspectPartners({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection'});
    expect(page.interjectionBatch?.cutoffSourceRevision).toBe(second.sourceRevision);
    await expect(liveness.reviewInterjections({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection',cutoffSourceRevision:second.sourceRevision,requirementsRevision:0,disposition:'WAIT',rationale:'Wait for ongoing Work',now:fixture.clock.now().toISOString()})).rejects.toMatchObject({code:'goal_interjection_review_invalid'});
    for(let sourceRevision=1;sourceRevision<=second.sourceRevision;sourceRevision++)await requirements.readSource({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection',sourceRevision,offset:0});
    const updated=await requirements.update({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection',expectedRevision:contract.revision,processedSourceRevision:second.sourceRevision,
      upserts:[{id:'objective',kind:'OBJECTIVE',text:'Verify fixture',mandatory:true,scope:'GLOBAL',source:{sourceRevision:1,start:0,end:'Verify fixture'.length}},
        {id:'test',kind:'DELIVERABLE',text:'Check tests',mandatory:true,scope:'GLOBAL',source:{sourceRevision:first.sourceRevision,start:0,end:'Check tests'.length}},
        {id:'release',kind:'CONSTRAINT',text:'No release',mandatory:true,scope:'GLOBAL',source:{sourceRevision:second.sourceRevision,start:0,end:'No release'.length}}],retirements:[]});
    const tool=goalInspectionTools({store:liveness,goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection',reviewEnabled:true}).find(t=>t.name==='goal_review_interjections');
    expect(tool).toBeDefined();
    const reviewed=await tool?.execute('review',{cutoffSourceRevision:second.sourceRevision,requirementsRevision:updated.revision,disposition:'WAIT',rationale:'Wait for ongoing Work'});
    expect(reviewed?.content[0]?.type==='text' ? reviewed.content[0].text : '').toContain('"pendingAfterBatch":true');
    expect((await inbox.listInterjections(goal)).items.map(x=>[x.sourceRevision,x.status])).toEqual([[third.sourceRevision,'PENDING'],[second.sourceRevision,'REVIEWED'],[first.sourceRevision,'REVIEWED']]);
    await expect(requirements.assertReady(goal,updated.revision)).rejects.toMatchObject({code:'goal_requirements_pending'});
    fixture.database.transaction(db=>db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES ('queued-work',?,?,'Queued','{}','READ','READY',?,?)`).run(wb.workbenchId,goal,now,now));
    const plans=new SqliteWorkPlanRepository(fixture.database);
    await expect(plans.cancel('queued-work',fixture.clock.now().toISOString(),'inspection')).rejects.toMatchObject({code:'goal_interjection_cancel_forbidden'});
    await inbox.completeInput(intent,'inspection');
    fixture.clock.advance(180_000);await tick();
    expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id=?").get(goal)?.n)).toBe(2);
    const next=String(fixture.database.transaction(db=>db.prepare("SELECT input_id FROM joi_goal_intents WHERE goal_input_id=? AND status='PENDING'").get(goal)?.input_id));
    await inbox.createTurn({inputId:next,turnId:'inspection-next',sessionId:'inspection-next',workbenchId:wb.workbenchId,createdAt:fixture.clock.now().toISOString(),requirementsRevision:updated.revision});
    await expect(plans.cancel('queued-work',now,'inspection-next')).rejects.toMatchObject({code:'goal_interjection_cancel_forbidden'});
    await liveness.inspectPartners({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection-next'});
    await requirements.readSource({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection-next',sourceRevision:third.sourceRevision,offset:0});
    const finalContract=await requirements.update({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection-next',expectedRevision:updated.revision,processedSourceRevision:third.sourceRevision,upserts:[],retirements:[]});
    expect(finalContract.revision).toBe(updated.revision);
    await liveness.reviewInterjections({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'inspection-next',cutoffSourceRevision:third.sourceRevision,requirementsRevision:finalContract.revision,disposition:'REFRESH_PLAN',rationale:'Remove unnecessary queued work',now:fixture.clock.now().toISOString()});
    await expect(plans.cancel('active-work',now,'inspection-next')).rejects.toMatchObject({code:'goal_interjection_cancel_forbidden'});
    expect(await plans.cancel('queued-work',now,'inspection-next')).toMatchObject({canceled:true});
    await inbox.completeInput(next,'inspection-next');
    const ready=await requirements.assertReady(goal,finalContract.revision);
    expect(ready?.status).toBe('READY');
    expect(ready?.requirements.map(x=>x.text)).toContain('No release');
    expect(ready?.requirements.map(x=>x.text)).toContain('Check tests');
    expect((await inbox.listInterjections(goal)).items.every(x=>x.status==='REVIEWED')).toBe(true);
  } finally { await fixture.close(); }
});

it('GI-04/08 fences a live Joi owner from acknowledging or publishing an old direct settlement',async()=>{
  const fixture=await createRuntimeFixture();
  try{
    const wb=await fixture.workbenchRegistry.create({name:'Synthetic',personaSummary:'Synthetic',projectLabel:'Synthetic',scopeSummary:'Synthetic'});
    const now=fixture.clock.now().toISOString(),goal='old-owner-goal';
    const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock),requirements=new SqliteGoalRequirementsRepository(fixture.database);
    await inbox.create({inputId:goal,idempotencyKey:goal,body:'Initial goal',status:'PENDING',workbenchId:wb.workbenchId,createdAt:now,updatedAt:now});
    const contract=await requirements.ensure({goalInputId:goal,workbenchId:wb.workbenchId});
    await inbox.createTurn({inputId:goal,turnId:'old',sessionId:'old',workbenchId:wb.workbenchId,createdAt:now,requirementsRevision:contract.revision});
    const note=await inbox.interject({goalInputId:goal,interjectionId:'old-race',idempotencyKey:'old-race',text:'New acceptance condition'});
    await expect(requirements.update({goalInputId:goal,workbenchId:wb.workbenchId,turnId:'old',expectedRevision:0,processedSourceRevision:note.sourceRevision,upserts:[],retirements:[]})).rejects.toMatchObject({code:'goal_interjection_pending'});
    await inbox.completeInput(goal,'old',{outcome:'DIRECT_ANSWER',completionSummary:'Old answer must not be published',committedByTool:true});
    expect(fixture.database.transaction(db=>db.prepare('SELECT COUNT(*) AS n FROM joi_turn_completions WHERE input_id=?').get(goal)?.n)).toBe(0);
    expect((await new SqliteJoiInboxRepository(fixture.database,fixture.clock).listInterjections(goal)).items[0]?.status).toBe('PENDING');
    expect((await new SqliteGoalLivenessStore(fixture.database).load(goal,now))?.policyClass).not.toBe('FINISHED');
    expect(fixture.database.transaction(db=>db.prepare('SELECT turn_failure_count FROM joi_inbox_messages WHERE input_id=?').get(goal)?.turn_failure_count)).toBe(0);
  }finally{await fixture.close();}
});

it.each(["WAIT","SUPPLEMENT"] as const)("GI-03/07 processes a real coordinator and Pi inspection (%s) with a durable decision", async (disposition) => {
  const fixture = await createRuntimeFixture();
  try {
    const wb = await fixture.workbenchRegistry.create({ name: "Synthetic", personaSummary: "Synthetic", projectLabel: "Synthetic", scopeSummary: "Synthetic" });
    const now = fixture.clock.now().toISOString(), goal = "coordinator-interjection";
    const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
    const requirements = new SqliteGoalRequirementsRepository(fixture.database);
    const liveness = new SqliteGoalLivenessStore(fixture.database);
    await inbox.create({ inputId: goal, idempotencyKey: goal, body: "Verify fixture", status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
    await inbox.createTurn({inputId:goal,turnId:"initial",sessionId:"initial",workbenchId:wb.workbenchId,createdAt:now});
    fixture.database.transaction(db=>db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES ('active-work',?,?,'Synthetic','{}','READ','RUNNING',?,?)`).run(wb.workbenchId,goal,now,now));
    await inbox.completeInput(goal,"initial");
    const note = await inbox.interject({goalInputId:goal,interjectionId:"note",idempotencyKey:"note",text:"No release"});
    fixture.clock.advance(180_000);
    await new GoalLivenessComponent({store:liveness,gate:{hasReadySource:()=>Promise.resolve(true)}}).update({now:fixture.clock.now(),clock:fixture.clock,tickId:1});
    const intent = String(fixture.database.transaction(db=>db.prepare("SELECT input_id FROM joi_goal_intents WHERE goal_input_id=?").get(goal)?.input_id));
    fixture.database.transaction(db=>db.prepare("INSERT INTO model_source_credentials(provider_id,credential_type,encrypted_blob,credential_version,updated_at) VALUES ('fake-credential','api_key',?,1,?)").run(new Uint8Array([1]),now));
    await new SqliteModelSourceRepository(fixture.database).create({local:false,order:0,primary:true,
      source:{...createModelSource({createdAt:now,credentialRef:"fake-credential",credentialVersion:1,displayName:"Synthetic",kind:"deepseek",modelCapability:"release-tested",modelId:"fake",modelRevisionId:"fake-model",sourceId:"fake",sourceRevisionId:"fake-revision"}),status:"READY"},
    });
    const faux = fauxProvider({provider:"interjection-inspection"});
    const call = (name:string,args:Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name,args)],{stopReason:"toolUse"});
    faux.setResponses([
      call("work_inspect_goal",{}),
      call("goal_read_inputs",{sourceRevision:1,offset:0}),
      call("goal_read_inputs",{sourceRevision:note.sourceRevision,offset:0}),
      call("goal_update_requirements",{expectedRevision:0,processedSourceRevision:note.sourceRevision,retirements:[],upserts:[
        {id:"objective",kind:"OBJECTIVE",scope:"GLOBAL",mandatory:true,text:"Verify fixture",source:{sourceRevision:1,quote:"Verify fixture"}},
        {id:"release",kind:"CONSTRAINT",scope:"GLOBAL",mandatory:true,text:"No release",goalImpact:"CONTINUING_RULE",source:{sourceRevision:note.sourceRevision,quote:"No release"}},
      ]}),
      call("goal_review_interjections",{cutoffSourceRevision:note.sourceRevision,requirementsRevision:1,disposition,rationale:"Wait for running work, then verify under the new restriction."}),
      fauxAssistantMessage([fauxText("Inspection recorded.")]),
    ]);
    const models=createModels();models.setProvider(faux.provider);
    const snapshots=new Map<string,JoiReasoningSessionSnapshot>();
    const runtime=new PiReasoningRuntime({model:{...faux.getModel(),contextWindow:200000},models,thinkingLevel:"off",
      sessionStore:{load:id=>Promise.resolve(snapshots.get(id)??null),save:next=>{snapshots.set(next.sessionId,structuredClone(next));return Promise.resolve();}},
      tools:turn=>withGoalRequirementsTools(goalInspectionTools({store:liveness,goalInputId:goal,workbenchId:wb.workbenchId,turnId:turn.turnId,reviewEnabled:true}),{
        requirements,goalInputId:goal,workbenchId:wb.workbenchId,turnId:turn.turnId,interjectionInspection:true,
        work:{listForGoal:()=>Promise.resolve([]),readBrief:()=>Promise.resolve(null),refreshBrief:()=>Promise.resolve()},
      }),
    });
    const coordinator=new JoiCoordinator({requirements,clock:fixture.clock,ids:fixture.ids,runtime,workbenches:fixture.workbenches,
      store:inbox,router:{decide:()=>Promise.reject(new Error("bound goal"))},
      sources:{selectInitial:turnId=>Promise.resolve({turnId,modelId:"fake",modelRevisionId:"fake-model",sourceId:"fake",sourceRevisionId:"fake-revision"})},
    });
    if(disposition==="SUPPLEMENT") {
      await expect(coordinator.handle(intent)).rejects.toMatchObject({code:"goal_interjection_review_invalid"});
      expect((await inbox.listInterjections(goal)).items[0]?.status).toBe("PENDING");
      expect(fixture.database.transaction(db=>db.prepare("SELECT status FROM work_items WHERE work_id='active-work'").get())).toMatchObject({status:"RUNNING"});
      return;
    }
    await coordinator.handle(intent);
    expect((await inbox.listInterjections(goal)).items[0]?.status).toBe("REVIEWED");
    const ready=await requirements.assertReady(goal,1);
    expect(ready?.revision).toBe(1);
    expect(ready?.requirements.map(x=>x.text)).toContain("No release");
    expect(fixture.database.transaction(db=>db.prepare("SELECT work_id,status FROM work_items WHERE input_id=?").all(goal))).toEqual([{work_id:"active-work",status:"RUNNING"}]);
    expect(fixture.database.transaction(db=>db.prepare("SELECT status,receipt_kind FROM joi_goal_intents WHERE input_id=?").get(intent))).toMatchObject({status:"COMPLETED",receipt_kind:"WAIT_CONFIRMED"});
    expect(fixture.database.transaction(db=>db.prepare("SELECT turn_failure_count FROM joi_inbox_messages WHERE input_id=?").get(intent)?.turn_failure_count)).toBe(0);
  } finally { await fixture.close(); }
});
