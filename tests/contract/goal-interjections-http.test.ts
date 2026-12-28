import { createRuntimeFixture } from '../support/runtime-fixture.js';
import { JoiInboxService } from '../../src/main/application/joi/joi-inbox-service.js';
import { SqliteJoiInboxRepository } from '../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js';
import { createApiHandler } from '../../src/main/interfaces/http/api-handler.js';
import { startRuntimeListeners } from '../../src/main/interfaces/http/runtime-listeners.js';
import type { GoalInterjectionReceiptDto, GoalInterjectionsPageDto, JoiHomeFeedDto } from '../../src/shared/joi.js';

it('GI-01/02/10 uses authenticated, idempotent goal-scoped HTTP intake and bounded history',async()=>{
  const fixture=await createRuntimeFixture();
  const repository=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
  const inbox=new JoiInboxService({clock:fixture.clock,ids:fixture.ids,repository});
  const listeners=await startRuntimeListeners({handler:createApiHandler({...fixture,joiInbox:inbox}),loopbackPort:0});
  try{
    const wb=await fixture.workbenchRegistry.create({name:'Synthetic',personaSummary:'Synthetic',projectLabel:'Synthetic',scopeSummary:'Synthetic'});
    const goal=await inbox.accept({idempotencyKey:'original',text:'Synthetic goal',workbenchId:wb.workbenchId});
    const bootstrap=await fixture.auth.issueDesktopBootstrap();
    const auth=await fetch(`${listeners.loopback.url}/api/v1/auth/bootstrap`,{body:JSON.stringify({nonce:bootstrap.nonce}),headers:{'content-type':'application/json',origin:'null'},method:'POST'});
    const cookie=auth.headers.get('set-cookie')?.split(';',1)[0]??'';
    const {csrfToken}=await auth.json() as {csrfToken:string};
    const headers={'content-type':'application/json',cookie,origin:'null','x-csrf-token':csrfToken};
    const path=`${listeners.loopback.url}/api/v1/joi/goals/${goal.inputId}/interjections`;
    const send=(text:string,key:string)=>fetch(path,{method:'POST',headers:{...headers,'idempotency-key':key},body:JSON.stringify({text})});
    expect((await fetch(path,{method:'POST',headers:{'content-type':'application/json','idempotency-key':'unauth'},body:JSON.stringify({text:'Test'})})).ok).toBe(false);
    expect((await send('   ','empty')).status).toBe(400);
    const accepted=await send('First note','key1');expect(accepted.status).toBe(202);
    const first=await accepted.json() as GoalInterjectionReceiptDto;
    expect(await (await send('First note','key1')).json()).toEqual(first);
    expect((await send('Changed','key1')).status).toBe(409);
    expect((await send('Second note','key2')).status).toBe(202);
    const history=await (await fetch(`${path}?limit=1`,{headers})).json() as GoalInterjectionsPageDto;
    expect(history.items).toHaveLength(1);expect(history.items[0]?.text).toBe('Second note');
    expect((await (await fetch(`${path}?cursor=${history.nextCursor??''}`,{headers})).json() as GoalInterjectionsPageDto).items[0]?.text).toBe('First note');
    const feed=await (await fetch(`${listeners.loopback.url}/api/v1/joi/home-feed`,{headers})).json() as JoiHomeFeedDto;
    expect(feed.goals.find(card=>card.goalId===goal.inputId)).toMatchObject({canInterject:true,pendingInterjectionCount:2});
    const detailPath=`${listeners.loopback.url}/api/v1/joi/goals/${goal.inputId}/detail?view=summary`;
    expect(await (await fetch(detailPath,{headers})).json()).toMatchObject({canInterject:true,pendingInterjectionCount:2});
    fixture.database.transaction(db=>db.prepare("UPDATE workbenches SET status='ARCHIVED' WHERE workbench_id=?").run(wb.workbenchId));
    const inactiveFeed=await (await fetch(`${listeners.loopback.url}/api/v1/joi/home-feed`,{headers})).json() as JoiHomeFeedDto;
    expect(inactiveFeed.goals.find(card=>card.goalId===goal.inputId)).toMatchObject({canInterject:false,pendingInterjectionCount:2});
    expect(await (await fetch(detailPath,{headers})).json()).toMatchObject({canInterject:false,pendingInterjectionCount:2});
    expect((await send('Inactive bench','inactive')).status).toBe(409);
    fixture.database.transaction(db=>db.prepare("UPDATE workbenches SET status='ACTIVE' WHERE workbench_id=?").run(wb.workbenchId));
    await inbox.cancel({inputId:goal.inputId});
    expect((await send('Late note','key3')).status).toBe(409);
    expect((await (await fetch(path,{headers})).json() as GoalInterjectionsPageDto).items[0]?.status).toBe('UNREVIEWED');
    fixture.database.transaction(db => {
      db.prepare("UPDATE joi_goal_requirement_sources SET handled_once=1 WHERE goal_input_id=? AND source_revision=?")
        .run(goal.inputId, first.sourceRevision);
      db.prepare("INSERT INTO joi_goal_requirements VALUES (?,?,1,3)").run(goal.inputId, wb.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_changes VALUES (?,1,1,'rule',3,'ADDITION','Review both')").run(goal.inputId);
    });
    const page = await (await fetch(path, { headers })).json() as GoalInterjectionsPageDto;
    expect(page.items[1]?.text).toBe("First note");
    expect(page.items[1]?.requirements).toBeUndefined();
    expect(page.items[0]?.requirements).toEqual([{ kind: "ADDITION", sequence: 1, placement: "REQUIREMENT", text: "Review both" }]);
    expect((await send("First note", "key1")).status).toBe(202);
    expect((await send("Different", "key1")).status).toBe(409);
  }finally{await listeners.close();await fixture.close();}
});
