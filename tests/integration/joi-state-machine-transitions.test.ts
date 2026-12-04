import { createRuntimeFixture, type RuntimeFixture } from '../support/runtime-fixture';
import { SqliteJoiInboxRepository } from '../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository';
import { SqliteGoalLivenessStore } from '../../src/main/infrastructure/persistence/sqlite-goal-liveness-store';
import { GoalLivenessComponent } from '../../src/main/application/actors/components/goal-liveness-component';
import { SqliteJoiTaskReader } from '../../src/main/infrastructure/persistence/sqlite-joi-task-reader';
import { SqliteJoiHarnessRepository } from '../../src/main/infrastructure/persistence/sqlite-joi-harness-repository';
import { LocalDispatchCapacityController } from '../../src/main/application/work/local-dispatch-capacity';
import { SqliteJoiHomeFeedRepository } from '../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository';
import { JoiTurnActivityReporter } from '../../src/main/application/joi/joi-turn-activity-reporter';
import { SqliteWorkspaceLeaseManager } from '../../src/main/infrastructure/persistence/sqlite-workspace-lease-manager';

async function seed(f: RuntimeFixture, id: string, healthy=false, accessMode: 'READ'|'WRITE'='READ') {
  const wb=await f.workbenchRegistry.create({name:'Synthetic',personaSummary:'Synthetic',projectLabel:'Synthetic',scopeSummary:'Synthetic'});
  const now=f.clock.now().toISOString(), inbox=new SqliteJoiInboxRepository(f.database,f.clock);
  await inbox.create({inputId:id,idempotencyKey:id,body:'Synthetic',status:'PENDING',workbenchId:wb.workbenchId,createdAt:now,updatedAt:now});
  if (healthy) {
    await inbox.createTurn({inputId:id,turnId:id+'-seed',sessionId:id+'-seed',workbenchId:wb.workbenchId,createdAt:now});
    const partner=await f.partners.add({displayName:'Synthetic',kind:'local-pi',capabilities:[],skills:[],tools:[]});
    f.database.transaction(db=>{
      db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES (?,?,?,'Synthetic','{}',?,'RUNNING',?,?)`).run(id+'-work',wb.workbenchId,id,accessMode,now,now);
      db.prepare(`INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at) VALUES (?,?,'{}','{}',?)`).run(id+'-plan',id+'-seed',now);
      db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
        VALUES (?,?,?,?,1,?,'RUNNING',?,?)`).run(id+'-attempt',id+'-plan',id+'-work',partner.partnerRevisionId,id+'-action',now,now);
      db.prepare(`INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'LOCAL_PI',?,'RUNNING',?,?)`).run(id+'-run',id+'-attempt',id+'-action',wb.workbenchId,id+'-work',partner.partnerRevisionId,id+'-external',now,now);
      db.prepare(`INSERT INTO partner_run_supervision(dispatch_attempt_id,state,last_progress_at,last_activity_at,output_bytes,updated_at)
        VALUES (?,'RUNNING',?,?,0,?)`).run(id+'-attempt',now,now,now);
    });
    await inbox.completeInput(id,id+'-seed');
  } else f.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(id));
  return {wb,inbox};
}
function tick(f: RuntimeFixture, store=new SqliteGoalLivenessStore(f.database)) {
  return new GoalLivenessComponent({store,gate:{hasReadySource:()=>Promise.resolve(true)}}).update({now:f.clock.now(),clock:f.clock,tickId:1});
}

it('reconciles an unwitnessed pending dispatch, preserves its epoch, and releases an ineligible FIFO reservation',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {inbox}=await seed(f,'fifo-head',true,'WRITE');await seed(f,'fifo-tail',true,'WRITE');
    const now=f.clock.now().toISOString();
    f.database.transaction(db=>{
      db.prepare("UPDATE work_items SET status='PLANNED' WHERE input_id='fifo-head'").run();
      db.prepare("DELETE FROM partner_run_supervision WHERE dispatch_attempt_id='fifo-head-attempt'").run();
      db.prepare("DELETE FROM partner_runs WHERE dispatch_attempt_id='fifo-head-attempt'").run();
      db.prepare(`INSERT INTO outbox(outbox_id,kind,payload_json,status,available_at,created_at) VALUES ('head-outbox','dispatch','{}','PENDING',?,?)`).run(now,now);
      db.prepare("UPDATE dispatch_attempts SET status='PENDING',outbox_id='head-outbox' WHERE dispatch_attempt_id='fifo-head-attempt'").run();
      db.prepare(`INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,wait_reason,updated_at) VALUES ('fifo-head-attempt','READ_QUEUED',1,'WORKSPACE_WRITE',?)`).run(now);
      db.prepare(`INSERT INTO workspace_write_waiters(work_id,workspace_ref,root_key,generation,access_mode) VALUES ('fifo-head-work','synthetic-root','synthetic-root',1,'WRITE')`).run();
    });
    const store=new SqliteGoalLivenessStore(f.database);
    const gate=vi.fn(()=>Promise.resolve(true));
    for(let i=0;i<5;i++){f.clock.advance(180_000);await new GoalLivenessComponent({store,gate:{hasReadySource:gate}}).update({now:f.clock.now(),clock:f.clock,tickId:i});}
    expect(await store.load('fifo-head',f.clock.now().toISOString())).toMatchObject({policyClass:'EXPLORING',executionState:'QUEUED',noProgressCount:0});
    expect(gate).toHaveBeenCalledTimes(1);
    expect(f.database.transaction(db=>db.prepare("SELECT kind,status FROM joi_goal_intents WHERE goal_input_id='fifo-head'").all()))
      .toEqual([{kind:'RECONCILE',status:'PENDING'}]);
    expect(f.database.transaction(db=>db.prepare("SELECT dispatch_attempt_id,outbox_id,status FROM dispatch_attempts WHERE work_id='fifo-head-work'").all()))
      .toEqual([{dispatch_attempt_id:'fifo-head-attempt',outbox_id:'head-outbox',status:'PENDING'}]);
    f.database.transaction(db=>db.prepare("UPDATE joi_goal_liveness SET paused_reason='goal_queue_stalled',next_check_at=NULL WHERE goal_input_id='fifo-head'").run());
    const leases=new SqliteWorkspaceLeaseManager({database:f.database,clock:f.clock});
    const lease=await leases.acquire({workId:'fifo-tail-work',workspaceRef:'synthetic-root',accessMode:'WRITE',queue:true});
    expect(lease).not.toBeNull();
    expect(f.database.transaction(db=>db.prepare("SELECT COUNT(*) n FROM workspace_write_waiters WHERE work_id='fifo-head-work'").get())).toEqual({n:0});
    expect(await inbox.retry('fifo-head',{})).toMatchObject({status:'CONSUMED'});
    expect(f.database.transaction(db=>db.prepare("SELECT epoch,paused_reason FROM joi_goal_liveness WHERE goal_input_id='fifo-head'").get())).toEqual({epoch:1,paused_reason:null});
    expect(f.database.transaction(db=>db.prepare("SELECT status FROM outbox WHERE outbox_id='head-outbox'").get())).toEqual({status:'PENDING'});
  }finally{await f.close();}
});

it('persists a 10000-event real SQLite supervision stream with at most two writes and accurate observation times',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb,inbox}=await seed(f,'activity-burst');
    f.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='PENDING' WHERE input_id='activity-burst'").run());
    await inbox.createTurn({inputId:'activity-burst',turnId:'activity-turn',sessionId:'activity-session',workbenchId:wb.workbenchId,createdAt:f.clock.now().toISOString()});
    let writes=0;
    const reporter=new JoiTurnActivityReporter({clock:f.clock,monotonicNow:()=>0,onError:()=>{throw new Error('Activity write failed');},persist:sample=>{writes++;return inbox.recordTurnActivity('activity-turn',sample);}});
    reporter.observe({kind:'LIFECYCLE',bytes:0});
    f.clock.advance(50);
    for(let i=0;i<9999;i++)reporter.observe({kind:'DATA',bytes:1});
    const lastDataAt=f.clock.now().toISOString();
    f.clock.advance(500);
    await reporter.close();
    expect(writes).toBe(2);
    expect(f.database.transaction(db=>db.prepare("SELECT event_sequence,last_data_at,updated_at FROM joi_main_turn_supervision WHERE turn_id='activity-turn'").get()))
      .toMatchObject({event_sequence:10000,last_data_at:lastDataAt,updated_at:f.clock.now().toISOString()});
    await inbox.completeInput('activity-burst','activity-turn');
  } finally {await f.close();}
});

it('never adopts standalone legacy result notifications as recurring user goals or exposes their synthetic child queues',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb,inbox}=await seed(f,'joi_result_input:legacy-notification');
    const now=f.clock.now().toISOString();
    f.database.transaction(db=>{
      db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
        VALUES ('joi_stability:ghost','ghost','Synthetic','PENDING',?,'joi_result_input:legacy-notification',?,?)`).run(wb.workbenchId,now,now);
      db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
        VALUES ('joi_stability:ghost','joi_stability:ghost','joi_result_input:legacy-notification',1,'RECONCILE','synthetic','PENDING',?)`).run(now);
    });
    f.clock.advance(180_000);
    const store=new SqliteGoalLivenessStore(f.database);
    expect(await store.listDue({now:f.clock.now().toISOString(),limit:25})).toEqual([]);
    const reader=new SqliteJoiTaskReader({database:f.database,failTurn:(id,turn)=>inbox.failTurn(id,turn),park:async(id,failure)=>{await inbox.park(id,failure);}});
    expect(await reader.listPendingInputs()).toEqual([]);
    await expect(inbox.createTurn({inputId:'joi_stability:ghost',turnId:'ghost-turn',sessionId:'ghost-session',workbenchId:wb.workbenchId,createdAt:now})).rejects.toMatchObject({code:'joi_turn_fenced'});
    const feed=await new SqliteJoiHomeFeedRepository(f.database).load(f.clock.now());
    expect(feed.thinking).toEqual([]);
    // The original internal bookkeeping input still has a normal one-shot admission path.
    f.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='PENDING' WHERE input_id='joi_result_input:legacy-notification'").run());
    await expect(inbox.createTurn({inputId:'joi_result_input:legacy-notification',turnId:'one-shot',sessionId:'one-shot',workbenchId:wb.workbenchId,createdAt:now})).resolves.toBeUndefined();
  } finally {await f.close();}
});

it('makes a reactivated archived goal visible and suppresses its duplicate anonymous queue row',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {inbox}=await seed(f,'archived-reconcile');
    expect(await inbox.archive('archived-reconcile')).not.toBeNull();
    f.clock.advance(180_000);await tick(f);
    const feed=await new SqliteJoiHomeFeedRepository(f.database).load(f.clock.now());
    const card=feed.goals.find(goal=>goal.goalId==='archived-reconcile');
    expect(card?.archivedAt).toBeUndefined();
    expect(card?.lifecycle).toMatchObject({policyClass:'EXPLORING',executionState:'QUEUED'});
    expect(feed.thinking.some(row=>row.goalId==='archived-reconcile')).toBe(false);
  } finally {await f.close();}
});

it('does not represent an obsolete typed intent as a queued owner',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb}=await seed(f,'obsolete-queue');const now=f.clock.now().toISOString();
    f.database.transaction(db=>{
      db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
        VALUES ('old-queue','old-queue','Synthetic','PENDING',?,'obsolete-queue',?,?)`).run(wb.workbenchId,now,now);
      db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
        VALUES ('old-queue','old-queue','obsolete-queue',1,'RECONCILE','old','PENDING',?)`).run(now);
      db.prepare("UPDATE joi_goal_liveness SET epoch=2,authority='LIVENESS' WHERE goal_input_id='obsolete-queue'").run();
    });
    const feed=await new SqliteJoiHomeFeedRepository(f.database).load(f.clock.now());
    expect(feed.goals.find(goal=>goal.goalId==='obsolete-queue')?.lifecycle).toMatchObject({policyClass:'EXPLORING',executionState:'SCHEDULED'});
    expect(feed.thinking.some(row=>row.goalId==='obsolete-queue')).toBe(false);
  } finally {await f.close();}
});

it('admits a current controller after a legacy settled waiting turn without supervision',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb,inbox}=await seed(f,'legacy-wait');const now=f.clock.now().toISOString();
    f.database.transaction(db=>{
      db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
        VALUES ('old-wait','legacy-wait',?,'old-session','WAITING',?,?)`).run(wb.workbenchId,now,now);
      db.prepare("DELETE FROM joi_main_turn_supervision WHERE turn_id='old-wait'").run();
      db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
        VALUES ('new-wait','new-wait','Synthetic','PENDING',?,'legacy-wait',?,?)`).run(wb.workbenchId,now,now);
    });
    await expect(inbox.createTurn({inputId:'new-wait',turnId:'new-owner',sessionId:'new-session',workbenchId:wb.workbenchId,createdAt:now})).resolves.toBeUndefined();
  } finally {await f.close();}
});

it('rejects a missing execution owner instead of treating it as current',async()=>{
  const f=await createRuntimeFixture();
  try {
    await expect(new SqliteJoiInboxRepository(f.database,f.clock).assertTurnActive('missing-owner'))
      .rejects.toMatchObject({code:'joi_turn_fenced'});
  } finally {await f.close();}
});

it('binds an ordinary input claim to the epoch captured before asynchronous preparation',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb,inbox}=await seed(f,'ordinary-epoch');
    const input=await inbox.loadInput('ordinary-epoch');
    await new SqliteJoiHarnessRepository(f.database).createMap({goalInputId:'ordinary-epoch',workbenchId:wb.workbenchId,now:f.clock.now().toISOString()});
    await inbox.cancel('ordinary-epoch');
    await inbox.retry('ordinary-epoch',{text:'Synthetic continuation'});
    await expect(inbox.createTurn({inputId:'ordinary-epoch',turnId:'old-ordinary-claim',sessionId:'old-ordinary-claim',
      workbenchId:wb.workbenchId,createdAt:f.clock.now().toISOString(),expectedGoalEpoch:input?.goalEpoch ?? 0}))
      .rejects.toMatchObject({code:'joi_turn_fenced'});
  } finally {await f.close();}
});

it('review: retains material partner changes observed while the main controller is busy',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb,inbox}=await seed(f,'coalesce',true);
    f.clock.advance(180_000);await tick(f);
    const now=f.clock.now().toISOString();
    f.database.transaction(db=>db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
      VALUES ('coalesce-plan','coalesce-plan','Synthetic','PENDING',?,'coalesce',?,?)`).run(wb.workbenchId,now,now));
    await inbox.createTurn({inputId:'coalesce-plan',turnId:'busy-main',sessionId:'busy-main',workbenchId:wb.workbenchId,createdAt:now});
    f.database.transaction(db=>db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES ('new-failure',?,'coalesce','Synthetic','{}','READ','FAILED',?,?)`).run(wb.workbenchId,now,now));
    f.clock.advance(180_000);await tick(f);
    expect((await new SqliteGoalLivenessStore(f.database).load('coalesce',f.clock.now().toISOString()))?.nextCheckAt).toBeUndefined();
    await inbox.completeInput('coalesce-plan','busy-main');
    f.clock.advance(180_000);await tick(f);
    const intents=f.database.transaction(db=>db.prepare("SELECT COUNT(*) AS count FROM joi_goal_intents WHERE goal_input_id='coalesce' AND kind='INSPECT'").get());
    expect(intents?.count).toBe(0);
  } finally {await f.close();}
});

it('review: keeps inspection failure budget independent from no-business-progress budget',async()=>{
  const f=await createRuntimeFixture();
  try {
    await seed(f,'budget');const store=new SqliteGoalLivenessStore(f.database);
    for(let i=0;i<2;i++){
      f.clock.advance(180_000);
      const identity=(await store.listDue({now:f.clock.now().toISOString(),limit:25}))[0];
      if(!identity)throw new Error('Missing due check');
      await store.failCheck(identity,{now:f.clock.now().toISOString(),reasonCode:'goal_inspection_failed'});
    }
    f.clock.advance(180_000);await tick(f,store);
    expect(await store.load('budget',f.clock.now().toISOString())).toMatchObject({policyClass:'EXPLORING',noProgressCount:0});
  } finally {await f.close();}
});

it('review: leaves a finished goal terminal when model-source inspection fails',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb,inbox}=await seed(f,'finished');
    f.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='PENDING' WHERE input_id='finished'").run());
    await inbox.createTurn({inputId:'finished',turnId:'finished-turn',sessionId:'finished-turn',workbenchId:wb.workbenchId,createdAt:f.clock.now().toISOString()});
    await inbox.completeInput('finished','finished-turn',{outcome:'DIRECT_ANSWER',completionSummary:'Synthetic finished answer',committedByTool:true});
    const store=new SqliteGoalLivenessStore(f.database);
    expect(await store.load('finished',f.clock.now().toISOString())).toMatchObject({policyClass:'FINISHED'});
    for(let i=0;i<3;i++){
      f.clock.advance(180_000);
      await new GoalLivenessComponent({store,gate:{hasReadySource:()=>Promise.reject(new Error('Synthetic source-read failure'))}})
        .update({now:f.clock.now(),clock:f.clock,tickId:i});
    }
    expect(await store.load('finished',f.clock.now().toISOString())).toMatchObject({policyClass:'FINISHED'});
  } finally {await f.close();}
});

it('review: fences a dequeued old intent after cancel and explicit goal continuation',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb,inbox}=await seed(f,'epoch');const now=f.clock.now().toISOString();
    await new SqliteJoiHarnessRepository(f.database).createMap({goalInputId:'epoch',workbenchId:wb.workbenchId,now});
    f.database.transaction(db=>{
      db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
        VALUES ('old-intent','old-intent','Synthetic','PENDING',?,'epoch',?,?)`).run(wb.workbenchId,now,now);
      db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
        VALUES ('old-intent','old-intent','epoch',1,'RECONCILE','synthetic','PENDING',?)`).run(now);
    });
    const reader=new SqliteJoiTaskReader({database:f.database,failTurn:(id,turn)=>inbox.failTurn(id,turn),park:async(id,failure)=>{await inbox.park(id,failure);}});
    expect((await reader.listPendingInputs()).some(i=>i.inputId==='old-intent')).toBe(true);
    await inbox.cancel('epoch');
    expect(await inbox.retry('epoch',{text:'Synthetic new request'})).not.toBeNull();
    const outcome=await inbox.createTurn({inputId:'old-intent',turnId:'stale-claim',sessionId:'stale-claim',workbenchId:wb.workbenchId,createdAt:f.clock.now().toISOString()})
      .then(async()=>{
        await inbox.assertTurnActive('stale-claim');
        const facts=f.database.transaction(db=>db.prepare(`SELECT s.epoch AS ownerEpoch,intent.epoch AS intentEpoch,i.status AS inputStatus,
          i.canceled_at IS NOT NULL AS inputCanceled FROM joi_main_turn_supervision s JOIN joi_inbox_messages i ON i.input_id=s.input_id
          JOIN joi_goal_intents intent ON intent.input_id=i.input_id WHERE s.turn_id='stale-claim'`).get());
        return {claimAccepted:true,fenceAccepted:true,...facts};
      },(error: unknown)=>({errorCode:error instanceof Error && 'code' in error ? String(error.code) : 'unknown'}));
    expect(outcome).toEqual({errorCode:'joi_turn_fenced'});
  } finally {await f.close();}
});

it('review: does not treat an unrelated healthy goal as progress for a stuck resource queue',async()=>{
  const f=await createRuntimeFixture();
  try {
    await seed(f,'queued',true,'WRITE');await seed(f,'unrelated',true);await seed(f,'blocker',true,'WRITE');
    f.database.transaction(db=>{
      db.prepare("DELETE FROM partner_run_supervision WHERE dispatch_attempt_id='queued-attempt'").run();
      db.prepare(`INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,wait_reason,updated_at)
        VALUES ('queued-attempt','WRITE_QUEUED',1,'WORKSPACE_WRITE',?)`).run(f.clock.now().toISOString());
      db.prepare(`INSERT INTO workspace_write_waiters(work_id,workspace_ref,root_key,generation,access_mode)
        VALUES ('queued-work','synthetic-root','synthetic-root',1,'WRITE')`).run();
      db.prepare(`INSERT INTO partner_run_quarantines(dispatch_attempt_id,work_id,root_key,created_at)
        VALUES ('blocker-attempt','blocker-work','synthetic-root',?)`).run(f.clock.now().toISOString());
      db.prepare("UPDATE partner_run_supervision SET state='STOP_UNCONFIRMED',stop_requested_at=? WHERE dispatch_attempt_id='blocker-attempt'")
        .run(f.clock.now().toISOString());
    });
    for(let i=0;i<5;i++){
      f.clock.advance(180_000);
      f.database.transaction(db=>db.prepare("UPDATE partner_run_supervision SET last_progress_at=?,last_activity_at=? WHERE dispatch_attempt_id='unrelated-attempt'")
        .run(f.clock.now().toISOString(),f.clock.now().toISOString()));
      await tick(f);
    }
    expect(await new SqliteGoalLivenessStore(f.database).load('queued',f.clock.now().toISOString())).toMatchObject({policyClass:'EXPLORING',executionState:'QUEUED',noProgressCount:0});
    expect(f.database.transaction(db=>db.prepare("SELECT kind,status FROM joi_goal_intents WHERE goal_input_id='queued'").all()))
      .toEqual([{kind:'RECONCILE',status:'PENDING'}]);
    expect(f.database.transaction(db=>db.prepare("SELECT dispatch_attempt_id,status FROM dispatch_attempts WHERE work_id='queued-work'").all()))
      .toEqual([{dispatch_attempt_id:'queued-attempt',status:'RUNNING'}]);
  } finally {await f.close();}
});

it.each(['WORKSPACE_WRITE','local_dispatch_global_capacity','local_dispatch_partner_capacity'] as const)('keeps a verified %s wait healthy and reconciles after its blocker disappears',async reason=>{
  const f=await createRuntimeFixture();
  try {
    const {wb}=await seed(f,'waiter',true,'WRITE');await seed(f,'holder',true,'WRITE');
    const capacity=new LocalDispatchCapacityController({global:reason==='local_dispatch_global_capacity' ? 1 : 8,perPartner:1});
    const partnerId=f.database.transaction(db=>{
      if(reason==='local_dispatch_partner_capacity') db.prepare(`UPDATE dispatch_attempts SET partner_revision_id=(SELECT partner_revision_id FROM dispatch_attempts WHERE dispatch_attempt_id='holder-attempt') WHERE dispatch_attempt_id='waiter-attempt'`).run();
      db.prepare(`INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,wait_reason,updated_at) VALUES ('waiter-attempt','WRITE_QUEUED',1,?,?),('holder-attempt','WRITE_RUNNING',1,NULL,?)`).run(reason,f.clock.now().toISOString(),f.clock.now().toISOString());
      db.prepare(`INSERT INTO workspace_write_waiters(work_id,workspace_ref,root_key,generation,access_mode) VALUES ('waiter-work','synthetic','synthetic',1,'WRITE')`).run();
      db.prepare(`INSERT INTO workspace_leases(workspace_ref,work_id,root_key,access_mode,lease_owner,generation,expires_at) VALUES ('synthetic','holder-work','synthetic','WRITE','holder',1,?)`).run(new Date(f.clock.now().getTime()+3_600_000).toISOString());
      return String(db.prepare(`SELECT partner_id FROM partner_revisions WHERE partner_revision_id=(SELECT partner_revision_id FROM dispatch_attempts WHERE dispatch_attempt_id='holder-attempt')`).get()?.partner_id);
    });
    capacity.reserve({dispatchAttemptId:'holder-attempt',partnerId});
    const store=new SqliteGoalLivenessStore(f.database,capacity);
    for(let i=0;i<4;i++) { f.clock.advance(180_000);await tick(f,store); }
    expect(await store.load('waiter',f.clock.now().toISOString())).toMatchObject({policyClass:'WAITING_PARTNERS',noProgressCount:0});
    expect(f.database.transaction(db=>db.prepare("SELECT COUNT(*) AS count FROM joi_goal_intents WHERE goal_input_id='waiter'").get()?.count)).toBe(0);
    expect(f.database.transaction(db=>db.prepare("SELECT COUNT(*) AS count FROM work_items WHERE input_id='waiter'").get()?.count)).toBe(1);
    const changedAt=f.clock.now().toISOString();
    f.database.transaction(db=>db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES ('waiter-failure',?,'waiter','Synthetic','{}','READ','FAILED',?,?)`).run(wb.workbenchId,changedAt,changedAt));
    f.clock.advance(180_000);await tick(f,store);
    expect(f.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id='waiter'").get())).toEqual({n:0});
    capacity.release('holder-attempt');
    f.database.transaction(db=>db.prepare("DELETE FROM workspace_leases WHERE work_id='holder-work'").run());
    for(let i=0;i<3;i++){f.clock.advance(180_000);await tick(f,store);}
    expect(await store.load('waiter',f.clock.now().toISOString())).toMatchObject({policyClass:'EXPLORING',executionState:'QUEUED',noProgressCount:0});
    expect(f.database.transaction(db=>db.prepare("SELECT kind,status FROM joi_goal_intents WHERE goal_input_id='waiter'").all()))
      .toEqual([{kind:'RECONCILE',status:'PENDING'}]);
    expect(f.database.transaction(db=>db.prepare("SELECT dispatch_attempt_id,status FROM dispatch_attempts WHERE work_id='waiter-work'").all()))
      .toEqual([{dispatch_attempt_id:'waiter-attempt',status:'RUNNING'}]);
  } finally {await f.close();}
});

it('lightweight inspection records material changes without creating model inspection turns',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb}=await seed(f,'watermark',true);
    f.clock.advance(180_000);await tick(f);
    const first=f.database.transaction(db=>db.prepare("SELECT business_signature FROM joi_goal_liveness WHERE goal_input_id='watermark'").get()?.business_signature);
    const now=f.clock.now().toISOString();
    const addFailure=(id:string)=>f.database.transaction(db=>db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES (?,?,'watermark','Synthetic','{}','READ','FAILED',?,?)`).run(id,wb.workbenchId,now,now));
    addFailure('first-failure');f.clock.advance(180_000);await tick(f);
    const second=f.database.transaction(db=>db.prepare("SELECT business_signature FROM joi_goal_liveness WHERE goal_input_id='watermark'").get()?.business_signature);
    expect(second).not.toBe(first);
    addFailure('late-failure');
    f.clock.advance(180_000);await tick(f);
    expect(f.database.transaction(db=>db.prepare("SELECT business_signature FROM joi_goal_liveness WHERE goal_input_id='watermark'").get()?.business_signature)).not.toBe(second);
    expect(f.database.transaction(db=>db.prepare("SELECT COUNT(*) AS count FROM joi_goal_intents WHERE goal_input_id='watermark'").get()?.count)).toBe(0);
    expect(f.database.transaction(db=>db.prepare("SELECT pending_inspection_signature FROM joi_goal_liveness WHERE goal_input_id='watermark'").get()?.pending_inspection_signature)).toBeNull();
  } finally {await f.close();}
});

it('discards a late check failure after the goal completes',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb,inbox}=await seed(f,'completion-race');
    f.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='PENDING' WHERE input_id='completion-race'").run());
    const store=new SqliteGoalLivenessStore(f.database);
    f.clock.advance(180_000);
    const identity=(await store.listDue({now:f.clock.now().toISOString(),limit:25}))[0];
    if(!identity)throw new Error('Missing due check');
    await inbox.createTurn({inputId:'completion-race',turnId:'completion-race-turn',sessionId:'completion-race-turn',workbenchId:wb.workbenchId,createdAt:f.clock.now().toISOString()});
    await inbox.completeInput('completion-race','completion-race-turn',{outcome:'DIRECT_ANSWER',completionSummary:'Synthetic',committedByTool:true});
    await store.failCheck(identity,{now:f.clock.now().toISOString(),reasonCode:'goal_inspection_failed'});
    expect(await store.load('completion-race',f.clock.now().toISOString())).toMatchObject({policyClass:'FINISHED',noProgressCount:0});
    f.clock.advance(180_000);await tick(f,store);
    expect(f.database.transaction(db=>db.prepare("SELECT check_failure_count,next_check_at FROM joi_goal_liveness WHERE goal_input_id='completion-race'").get())).toMatchObject({check_failure_count:0,next_check_at:null});
  } finally {await f.close();}
});

it('observes individual work transitions even when aggregate counts are unchanged',async()=>{
  const f=await createRuntimeFixture();
  try {
    const {wb}=await seed(f,'equal-counts',true);const now=f.clock.now().toISOString();
    f.database.transaction(db=>{
      const insert=db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES (?,?,'equal-counts','Synthetic','{}','READ',?,?,?)`);
      insert.run('equal-a',wb.workbenchId,'FAILED',now,now);insert.run('equal-b',wb.workbenchId,'COMPLETED',now,now);
    });
    f.clock.advance(180_000);await tick(f);
    const first=f.database.transaction(db=>db.prepare("SELECT business_signature FROM joi_goal_liveness WHERE goal_input_id='equal-counts'").get()?.business_signature);
    f.database.transaction(db=>db.exec("UPDATE work_items SET status='COMPLETED' WHERE work_id='equal-a'; UPDATE work_items SET status='FAILED' WHERE work_id='equal-b';"));
    f.clock.advance(180_000);await tick(f);
    expect(f.database.transaction(db=>db.prepare("SELECT business_signature FROM joi_goal_liveness WHERE goal_input_id='equal-counts'").get()?.business_signature)).not.toBe(first);
    expect(f.database.transaction(db=>db.prepare("SELECT COUNT(*) AS count FROM joi_goal_intents WHERE goal_input_id='equal-counts'").get()?.count)).toBe(0);
  } finally {await f.close();}
});

it('does not reset effective recovery for queue-only status changes and preserves counts when the fingerprint format changes',async()=>{
  const f=await createRuntimeFixture();
  try {
    await seed(f,'queue-watermark',true);
    const store=new SqliteGoalLivenessStore(f.database);
    f.database.transaction(db=>db.prepare("UPDATE joi_goal_liveness SET business_signature='legacy-watermark',recovery_signature='legacy-watermark',no_progress_count=2 WHERE goal_input_id='queue-watermark'").run());
    f.clock.advance(180_000);await tick(f,store);
    expect(await store.load('queue-watermark',f.clock.now().toISOString())).toMatchObject({noProgressCount:2});
    const first=f.database.transaction(db=>db.prepare("SELECT business_signature,fact_signature FROM joi_goal_liveness WHERE goal_input_id='queue-watermark'").get());
    f.database.transaction(db=>db.prepare("UPDATE work_items SET status='READY' WHERE work_id='queue-watermark-work'").run());
    f.clock.advance(180_000);await tick(f,store);
    const second=f.database.transaction(db=>db.prepare("SELECT business_signature,fact_signature FROM joi_goal_liveness WHERE goal_input_id='queue-watermark'").get());
    expect(second?.business_signature).toBe(first?.business_signature);
    expect(second?.fact_signature).not.toBe(first?.fact_signature);
    expect(await store.load('queue-watermark',f.clock.now().toISOString())).toMatchObject({noProgressCount:2});
  } finally {await f.close();}
});
