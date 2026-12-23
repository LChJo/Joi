import { decideGoalClaim, settleGoalInspection, transitionGoalControl, type GoalClaimSnapshot, type GoalControlEvent, type GoalControlSnapshot } from "../../src/main/domain/work/goal-control-transition";

const now="2026-11-28T00:00:00.000Z";
const snapshot=(): GoalControlSnapshot => ({ facts:{observedAt:now,enteredAt:now,detailedState:"IDLE",activeWorkCount:0},
  budgets:{noProgress:0,inspectionFailures:0},businessChanged:false,healthyExecution:false,legitimateBackoff:false,
  hasPendingInput:false,needsInspection:false });

it.each([{terminal:"SUCCESS" as const},{terminal:"GAPS" as const},{canceled:true},{userPaused:true},{waitingUser:true},{pausedReason:"goal_no_progress"}])("keeps static business gates closed for both check events: %j",gate=>{
  const state=snapshot();state.facts={...state.facts,...gate};state.budgets={noProgress:2,inspectionFailures:2};
  const events:GoalControlEvent[]=[{kind:"CHECK_DUE",now,sourceReady:false},{kind:"CHECK_FAILED",now}];
  for(const event of events)expect(transitionGoalControl(state,event)).toEqual({kind:"QUIESCENT",noProgressCount:2,inspectionFailureCount:2});
});

it("retries inspection failures independently and resets only that budget after a successful observation",()=>{
  const state=snapshot();state.budgets.noProgress=1;
  for(let i=1;i<=2;i++){
    const next=transitionGoalControl(state,{kind:"CHECK_FAILED",now});
    expect(next).toMatchObject({noProgressCount:1,inspectionFailureCount:i,nextCheckAt:expect.any(String) as unknown});
    state.budgets.inspectionFailures=next.inspectionFailureCount;
  }
  const checked=transitionGoalControl(state,{kind:"CHECK_DUE",now,sourceReady:true});
  expect(checked).toMatchObject({noProgressCount:1,inspectionFailureCount:0,intent:"RECONCILE"});
  state.budgets={noProgress:checked.noProgressCount,inspectionFailures:checked.inspectionFailureCount};
  expect(transitionGoalControl(state,{kind:"CHECK_DUE",now,sourceReady:true})).toMatchObject({kind:"SCHEDULE",noProgressCount:1,inspectionFailureCount:0});
});

it("never spends recovery attempts or calls a model for a known ordinary queue or running owner",()=>{
  for(const state of [
    {...snapshot(),hasPendingInput:true},
    {...snapshot(),healthyExecution:true,needsInspection:true},
    {...snapshot(),legitimateBackoff:true},
    {...snapshot(),facts:{...snapshot().facts,main:{intent:"PLAN" as const,state:"EXECUTING" as const}}},
  ]){
    state.budgets.noProgress=2;
    const decision=transitionGoalControl(state,{kind:"CHECK_DUE",now,sourceReady:true});
    expect(decision.noProgressCount).toBe(2);
    expect(decision.intent).toBeUndefined();
    expect(decision.pausedReason).toBeUndefined();
  }
});

it("does not spend a recovery attempt on a temporarily unavailable model or repeated inspection errors",()=>{
  const state=snapshot();state.budgets={noProgress:2,inspectionFailures:3};
  expect(transitionGoalControl(state,{kind:"CHECK_DUE",now,sourceReady:false})).toMatchObject({kind:"SCHEDULE",noProgressCount:2});
  expect(transitionGoalControl(state,{kind:"CHECK_FAILED",now})).toMatchObject({kind:"SCHEDULE",noProgressCount:2,inspectionFailureCount:4});
});

it("requests supplementation only after real ineffective recovery and never when a known action can proceed",()=>{
  const state={...snapshot(),canRequestContinuation:true,budgets:{noProgress:3,inspectionFailures:0}};
  expect(transitionGoalControl(state,{kind:"CHECK_DUE",now,sourceReady:false})).toMatchObject({kind:"REQUEST_CONTINUATION",noProgressCount:3});
  expect(transitionGoalControl({...state,hasKnownNextStep:true},{kind:"CHECK_DUE",now,sourceReady:true})).toMatchObject({kind:"SCHEDULE"});
  expect(transitionGoalControl({...state,businessChanged:true},{kind:"CHECK_DUE",now,sourceReady:true})).toMatchObject({kind:"SCHEDULE",noProgressCount:0,intent:"RECONCILE"});
});
it("CLOSE-17 admits a verified host review even after prior generic recovery exhaustion",()=>{
  const state={...snapshot(),canAdmitReview:true,budgets:{noProgress:3,inspectionFailures:0}};
  expect(transitionGoalControl(state,{kind:"CHECK_DUE",now,sourceReady:false})).toMatchObject({kind:"SCHEDULE",intent:"REVIEW"});
  expect(transitionGoalControl({...state,hasPendingInput:true},{kind:"CHECK_DUE",now,sourceReady:true}).intent).toBeUndefined();
});

it("covers current claim, ownership contention and each independent fence",()=>{
  const valid:GoalClaimSnapshot={inputStatus:"PENDING",inputRevoked:false,goalRevoked:false,goalPaused:false,scopeMatches:true,workbenchActive:true,goalEpoch:2,unsettledOwner:false};
  expect(decideGoalClaim(valid)).toEqual({kind:"CLAIM"});
  expect(decideGoalClaim({...valid,inputStatus:"ROUTED",intentEpoch:2,expectedEpoch:2})).toEqual({kind:"CLAIM"});
  expect(decideGoalClaim({...valid,unsettledOwner:true})).toMatchObject({reasonCode:"joi_goal_owner_busy"});
  for(const patch of [{inputRevoked:true},{goalRevoked:true},{goalPaused:true},{scopeMatches:false},{workbenchActive:false},
    {inputStatus:"CONSUMED" as const},{inputStatus:"CLARIFICATION_REQUIRED" as const},{intentEpoch:1},{expectedEpoch:1}]) {
    expect(decideGoalClaim({...valid,...patch})).toMatchObject({reasonCode:"joi_turn_fenced"});
  }
});

it("retains a newer business signature as a real pending inspection",()=>{
  expect(settleGoalInspection({inspectedSignature:"a",currentSignature:"a"})).toEqual({inspectedSignature:"a"});
  expect(settleGoalInspection({inspectedSignature:"a",currentSignature:"b"})).toEqual({inspectedSignature:"a",pendingSignature:"b"});
});

it("routes interjections only to an available inspection without an existing owner",()=>{
  const state={...snapshot(),hasPendingInterjections:true};
  expect(transitionGoalControl(state,{kind:"CHECK_DUE",now,sourceReady:true}).intent).toBe("INSPECT");
  expect(transitionGoalControl(state,{kind:"CHECK_DUE",now,sourceReady:false}).intent).toBeUndefined();
  expect(transitionGoalControl({...state,hasQueuedInterjectionInspection:true},{kind:"CHECK_DUE",now,sourceReady:true}).intent).toBeUndefined();
  expect(transitionGoalControl({...state,facts:{...state.facts,stopState:"STOP_UNCONFIRMED"}},{kind:"CHECK_DUE",now,sourceReady:true}).intent).toBeUndefined();
});

it("J20 inspects pending inputs at a final delivery before the first periodic check", () => {
  const event={kind:"CHECK_DUE" as const,now,sourceReady:true};
  const ready={...snapshot(),idleSince:now,hasPendingInterjections:true,hasUnsynthesizedDelivery:true};
  expect(transitionGoalControl(ready,event).intent).toBe("INSPECT");
  expect(transitionGoalControl({...ready,hasUnsynthesizedDelivery:false},event).intent).toBeUndefined();
  expect(transitionGoalControl({...ready,hasPendingInterjections:false},event).intent).toBeUndefined();
  expect(transitionGoalControl({...ready,facts:{...ready.facts,activeWorkCount:1}},event).intent).toBeUndefined();
  expect(transitionGoalControl({...ready,hasQueuedInterjectionInspection:true},event).intent).toBeUndefined();
  expect(transitionGoalControl(ready,{...event,sourceReady:false}).intent).toBeUndefined();
  for(const gate of [{userPaused:true},{canceled:true},{waitingUser:true},{stopState:"STOP_UNCONFIRMED" as const},
    {main:{intent:"INSPECT" as const,state:"EXECUTING" as const,turnId:"checking"}}]) {
    expect(transitionGoalControl({...ready,facts:{...ready.facts,...gate}},event).intent).toBeUndefined();
  }
});
