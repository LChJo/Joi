import { onTestFinished } from "vitest";
import { JoiInboxService } from "../../src/main/application/joi/joi-inbox-service.js";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import { UserQuestionService } from "../../src/main/application/joi/user-question-service.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { SqliteUserQuestionStore } from "../../src/main/infrastructure/persistence/sqlite-user-question-store.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";
import { SqlitePartnerDispatchDelivery } from "../../src/main/infrastructure/a2a/partner-dispatch-delivery-adapter.js";
import { SqliteWorkResultRepository } from "../../src/main/infrastructure/persistence/sqlite-work-result-repository.js";
import { SqliteWorkbenchContextRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-context-repository.js";
import { SqlitePartnerRegistryRepository } from "../../src/main/infrastructure/persistence/sqlite-partner-registry-repository.js";
import { WorkOrchestrationService } from "../../src/main/application/work/work-orchestration-service.js";
import { SqliteWorkPlanRepository } from "../../src/main/infrastructure/persistence/sqlite-work-plan-repository.js";
import { SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { createWorkResult } from "../../src/main/domain/work/work-result.js";
import { createModelSource } from "../../src/main/domain/model-sources/model-source.js";
import type { PrimaryReasoningRuntime } from "../../src/main/application/ports/primary-reasoning-runtime.js";
import { SqliteModelSourceRepository } from "../../src/main/infrastructure/persistence/sqlite-model-source-repository.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader.js";
import { transitionGoalControl } from "../../src/main/domain/work/goal-control-transition.js";

async function setup() {
  const fixture = await createRuntimeFixture();
  const repository = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
  const inbox = new JoiInboxService({ clock: fixture.clock, ids: fixture.ids, repository });
  const store = new SqliteUserQuestionStore(fixture.database);
  const questions = new UserQuestionService({ store, clock: fixture.clock,
    onAnswered: async question => { await repository.applyAnsweredGoalQuestion(question.questionId); } });
  const workbench = await fixture.workbenchRegistry.create({ name: "目标队列", personaSummary: "persona", projectLabel: "joi", scopeSummary: "队列" });
  const partner = await fixture.partners.add({ capabilities: [], displayName: "测试搭档", kind: "local-pi", skills: [], tools: [] });
  const goal = await inbox.accept({ idempotencyKey: "goal-queue", text: "分别处理两份工作", workbenchId: workbench.workbenchId });
  const now = fixture.clock.now().toISOString();
  fixture.database.transaction(db => {
    db.prepare(`INSERT INTO joi_turns (turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
      VALUES ('goal-turn',?,?,'session','COMPLETED',?,?)`).run(goal.inputId,workbench.workbenchId,now,now);
    db.prepare(`INSERT INTO dispatch_plans (dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at)
      VALUES ('goal-plan','goal-turn','{}','[]',?)`).run(now);
    for (const id of ["a","b"]) {
      db.prepare(`INSERT INTO work_items (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES (?,?,?,?,'{}','READ','WAITING',?,?)`).run(`work-${id}`,workbench.workbenchId,goal.inputId,id,now,now);
      db.prepare(`INSERT INTO dispatch_attempts (dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
        VALUES (?,'goal-plan',?,?,1,?,'WAITING_INPUT',?,?)`).run(`attempt-${id}`,`work-${id}`,partner.partnerRevisionId,`dispatch-${id}`,now,now);
      db.prepare(`INSERT INTO partner_runs (run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'LOCAL_PI',?,'WAITING_INPUT',?,?)`).run(`run-${id}`,`attempt-${id}`,`dispatch-${id}`,workbench.workbenchId,`work-${id}`,partner.partnerRevisionId,`local:${id}`,now,now);
    }
  });
  const ask = (id: string) => repository.requireClarification(goal.inputId,"question_required",`问题 ${id}？`,{
    actionId: `action-${id}`,kind: "PARTNER_QUESTION",runId: `run-${id}`,workId: `work-${id}`,
  });
  const list = () => store.list({ kind: "GOAL",id: goal.inputId });
  const resumes = () => fixture.database.transaction(db => db.prepare("SELECT input_id,body,status FROM joi_inbox_messages WHERE goal_input_id=? AND input_id LIKE 'joi_goal_resume:goal:%'").all(goal.inputId));
  return { fixture,repository,inbox,store,questions,workbench,goal,ask,list,resumes };
}

it("GOV-04 reuses the real answer to an identical rule conflict, including a denial, only within its scope", async () => {
  const s = await setup();
  onTestFinished(async () => { s.questions.close(); await s.fixture.close(); });
  const prompt = { question: "Allow the other session's edit of app.ts in refs/heads/main?", toolCallId: "first" };
  const ask = (question: string, toolCallId: string) =>
    s.repository.askProjectRuleDecision(s.goal.inputId, { question, toolCallId });
  expect(await ask(prompt.question, "first")).toBeNull();
  expect(await ask(prompt.question, "second")).toBeNull();
  const queue = await s.list();
  expect(queue).toHaveLength(1);
  const [item] = queue;
  if (!item) throw new Error("Missing conflict question");
  await s.questions.answer(item.scope, item.questionId, { version: item.version, text: "Keep the session restriction." });
  const revision = await ask(prompt.question, "third");
  expect(revision).toEqual(expect.any(Number));
  expect(await s.list()).toHaveLength(1);
  expect(await ask(prompt.question.replace("main", "release"), "fourth")).toBeNull();
  expect(await s.list()).toHaveLength(2);
});

async function setupAnsweredDependency(currentSnapshot = false) {
  const s = await setup();
  onTestFinished(async () => { s.questions.close(); await s.fixture.close(); });
  const { database, clock } = s.fixture;
  const workbenchId = s.workbench.workbenchId;
  const goal = s.goal.inputId;
  const now = clock.now().toISOString();
  await s.ask("a");
  const [question] = await s.list();
  if (!question) throw new Error("Missing partner question");
  await s.questions.answer(question.scope,question.questionId,{ version:question.version,text:"Use the existing report." });
  const resume = String(s.resumes()[0]?.input_id);
  await s.repository.createTurn({ inputId:resume,turnId:"answer-review",sessionId:"review",workbenchId,createdAt:now });
  await s.repository.resumeGoal({ inputId:resume,turnId:"answer-review" });
  database.transaction(db => {
    db.prepare("UPDATE work_items SET status='PLANNED' WHERE work_id='work-b'").run();
    db.prepare("INSERT INTO work_dependencies(work_id,depends_on_work_id) VALUES ('work-b','work-a')").run();
    db.prepare("INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES (?,?,20,?)")
      .run(goal,currentSnapshot ? 21 : 26,now);
    db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,result_revision,created_at,updated_at)
      VALUES (?,'old-synthesis','Synthetic','PENDING',?,?,21,?,?)`).run(`joi_result_input:goal:${goal}:r21:q0`,workbenchId,goal,now,now);
    db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES ('independent',?,?,'Independent work','{}','READ','COMPLETED',?,?)`).run(workbenchId,goal,now,now);
    db.prepare(`INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at)
      VALUES ('independent-plan','answer-review','{}','[]',?)`).run(now);
    db.prepare(`INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
      SELECT 'independent-attempt','independent-plan','independent',partner_revision_id,1,'independent-action','COMPLETED',?,?
      FROM dispatch_attempts WHERE dispatch_attempt_id='attempt-b'`).run(now,now);
  });
  const reviews = () => database.transaction(db => db.prepare(`SELECT i.input_id FROM joi_inbox_messages i
    JOIN joi_goal_intents t ON t.input_id=i.input_id WHERE t.goal_input_id=? AND t.kind='RECONCILE' AND i.status='PENDING'`).all(goal));
  const finishAnswer = () => s.repository.finalizeInput(resume,"answer-review");
  const plans = new SqliteWorkPlanRepository(database);
  const resumeWork = (beforeCommit?: () => Promise<unknown>) => {
    const work = new WorkOrchestrationService({ clock,ids:s.fixture.ids,partners:s.fixture.partners,repository:plans,
      reassignment:plans,goalGate:plans,policy:{ evaluate:async () => { await beforeCommit?.(); return { allowed:true }; } } });
    return work.resume({ actionId:"action-a",workId:"work-a",workbenchId,turnId:"reconcile",instructions:"Continue using the existing report." });
  };
  const claimReview = async () => {
    expect(reviews()).toHaveLength(1);
    const reviewId = String(reviews()[0]?.input_id);
    const restarted = new SqliteJoiInboxRepository(database,clock);
    const review = await restarted.loadInput(reviewId);
    expect(review?.body).toContain("action-a");
    expect(review?.body).toContain("work-a");
    expect(review?.body).toContain("Use the existing report.");
    expect(review?.body).toContain('"answerSource":"USER"');
    await restarted.createTurn({ inputId:reviewId,turnId:"reconcile",sessionId:"reconcile",workbenchId,createdAt:clock.now().toISOString() });
    return () => restarted.finalizeInput(reviewId,"reconcile");
  };
  return { ...s, database,clock,workbenchId,goalId:goal,now,resume,reviews,plans,finishAnswer,claimReview,resumeWork };
}

describe("goal question queue", () => {
  it("carries an unfinished one-time reply through another clarification and consumes it only after recovery", async () => {
    const s = await setup();
    try {
      const firstReply = "Inspect the existing report once";
      const scope = { goalInputId:s.goal.inputId, workbenchId:s.workbench.workbenchId };
      const requirements = new SqliteGoalRequirementsRepository(s.fixture.database);
      const answer = async (text: string) => {
        const active = (await s.list()).find(question => question.status === "ACTIVE");
        assert(active);
        await s.questions.answer(active.scope, active.questionId, { version:active.version, text });
        const pending = s.resumes().find(row => row.status === "PENDING");
        assert(pending);
        return String(pending.input_id);
      };
      await s.repository.requireClarification(s.goal.inputId,"question_required","Which report should I inspect?");
      const first = await answer(firstReply);
      await s.repository.createTurn({inputId:first,turnId:"review-first",workbenchId:scope.workbenchId,sessionId:"s",createdAt:s.fixture.clock.now().toISOString()});
      await requirements.ensure(scope);
      for (const sourceRevision of [1,2]) await requirements.readSource({...scope,turnId:"review-first",sourceRevision,offset:0});
      await requirements.update({...scope,turnId:"review-first",expectedRevision:0,processedSourceRevision:2,retirements:[],upserts:[
        {id:"goal",text:"Complete the review",kind:"OBJECTIVE",scope:"GLOBAL",mandatory:true,source:{sourceRevision:1,start:0,end:1}},
      ]});
      await requirements.checkpointTurn(scope.goalInputId,"review-first",1);
      await s.repository.requireClarification(first,"question_required","Which section should I inspect?");
      await s.repository.completeInput(first,"review-first");
      const second = await answer("The final section");
      expect(second).not.toBe(first);
      expect((await s.repository.loadInput(second))?.pendingReplySources).toEqual([2]);
      expect((await requirements.readSource({...scope,sourceRevision:2,offset:0})).text).toBe(firstReply);
      await s.repository.createTurn({inputId:second,turnId:"review-second",workbenchId:scope.workbenchId,sessionId:"s",createdAt:s.fixture.clock.now().toISOString()});
      await requirements.readSource({...scope,turnId:"review-second",sourceRevision:3,offset:0});
      await requirements.update({...scope,turnId:"review-second",expectedRevision:1,processedSourceRevision:3,retirements:[],upserts:[]});
      await requirements.checkpointTurn(scope.goalInputId,"review-second",1);
      await s.repository.resumeGoal({inputId:second,turnId:"review-second",requirementsRevision:1});
      await s.repository.completeInput(second,"review-second");
      expect((await s.repository.loadInput(second))?.pendingReplySources).toBeUndefined();
      expect((await s.repository.loadInput(first))?.body).not.toContain(firstReply);
      expect((await requirements.readSource({...scope,sourceRevision:2,offset:0})).text).toBe("");
      expect((await requirements.readSource({...scope,sourceRevision:3,offset:0})).text).toBe("");
    } finally {s.questions.close();await s.fixture.close();}
  });

  it.each(["before", "after"] as const)("keeps a temporary answer when its partner fails %s leader settlement, then discards it on completion", async timing => {
    const s = await setup();
    try {
      await s.ask("a");
      const [question] = await s.list();
      assert(question);
      await s.questions.answer(question.scope, question.questionId, { version:question.version, text:"Inspect this one ticket now" });
      const scope = { goalInputId:s.goal.inputId, workbenchId:s.workbench.workbenchId };
      const requirements = new SqliteGoalRequirementsRepository(s.fixture.database);
      const resumeId = String(s.resumes()[0]?.input_id);
      const turnId = "handle-once";
      await s.repository.createTurn({inputId:resumeId, turnId, workbenchId:scope.workbenchId, sessionId:"s", createdAt:s.fixture.clock.now().toISOString()});
      await requirements.ensure(scope);
      for (const sourceRevision of [1,2]) await requirements.readSource({...scope,turnId,sourceRevision,offset:0});
      await requirements.update({...scope,turnId,expectedRevision:0,processedSourceRevision:2,retirements:[],upserts:[
        {id:"goal",text:"Complete the review",kind:"OBJECTIVE",scope:"GLOBAL",mandatory:true,source:{sourceRevision:1,start:0,end:1}},
      ]});
      await requirements.checkpointTurn(scope.goalInputId,turnId,1);
      await s.repository.resumeGoal({inputId:resumeId,turnId,requirementsRevision:1});
      const failWork = () => s.fixture.database.transaction(db=>db.prepare("UPDATE work_items SET status='FAILED' WHERE work_id='work-a'").run());
      if (timing === "before") failWork();
      await s.repository.completeInput(resumeId,turnId);
      expect((await s.list())[0]?.answer?.text).toBe("Inspect this one ticket now");
      expect((await s.repository.loadInput(resumeId))?.body).not.toContain("Inspect this one ticket now");
      if (timing === "after") failWork();
      expect((await s.list())[0]?.answer?.text).toBe("Inspect this one ticket now");
      expect((await requirements.readSource({...scope,sourceRevision:2,offset:0})).text).toBe("Inspect this one ticket now");
      s.fixture.database.transaction(db=>db.prepare("UPDATE work_items SET status='COMPLETED' WHERE work_id='work-a'").run());
      expect((await s.list())[0]?.answer).toMatchObject({source:"USER",text:""});
      expect((await requirements.readSource({...scope,sourceRevision:2,offset:0})).text).toBe("");
      expect(await s.questions.list(question.scope)).toEqual([]);
    } finally {s.questions.close();await s.fixture.close();}
  });

  it.each(["historical", "current-snapshot", "new"] as const)("reconciles a delivered answer with a dependent, independent Work and pending synthesis (%s)", async mode => {
    const s = await setupAnsweredDependency(mode === "current-snapshot");
    if (mode === "new") await s.finishAnswer();
    else {
      s.database.transaction(db => {
        db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='answer-review'").run();
        db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(s.resume);
      });
      s.clock.advance(181_000);
      const at = s.clock.now().toISOString();
      const store = new SqliteGoalLivenessStore(s.database);
      const [identity] = await store.listDue({ now:at,limit:25 });
      if (!identity) throw new Error("Missing due check");
      const candidate = await store.loadCandidate(identity,at);
      if (!candidate) throw new Error("Missing candidate");
      const decision = transitionGoalControl(candidate,{ kind:"CHECK_DUE",now:at,sourceReady:true });
      expect(decision.intent).toBe("RECONCILE");
      const apply = () => store.applyCheck({ candidate,decision,now:at });
      expect(await Promise.all([apply(),apply()])).toEqual([true,false]);
    }
    const finishReview = await s.claimReview();
    const [attempt,overlap] = await Promise.all([s.resumeWork(),s.resumeWork()]);
    expect(overlap).toEqual(attempt);
    expect(await s.resumeWork()).toEqual(attempt);
    await finishReview();
    expect(s.reviews()).toHaveLength(0);
    expect(s.database.transaction(db => db.prepare("SELECT status,applied_at FROM joi_user_action_requests WHERE action_id='action-a'").get()))
      .toEqual({ status:"APPLIED",applied_at:s.clock.now().toISOString() });
    expect(s.database.transaction(db => db.prepare("SELECT work_id,COUNT(*) AS n FROM dispatch_attempts GROUP BY work_id ORDER BY work_id").all()))
      .toEqual([{ work_id:"independent",n:1 },{ work_id:"work-a",n:2 },{ work_id:"work-b",n:1 }]);
  });

  it("preserves precedence of a valid queued input at answer settlement", async () => {
    const s = await setupAnsweredDependency();
    s.database.transaction(db => db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
      VALUES ('queued','queued','Synthetic','PENDING',?,?,?,?)`).run(s.workbenchId,s.goalId,s.now,s.now));
    await s.finishAnswer();
    expect(s.reviews()).toHaveLength(0);
  });

  it("keeps a current synthesis queued while resumed Work is executing", async () => {
    const s = await setupAnsweredDependency(true);
    const work = new WorkOrchestrationService({ clock:s.clock,ids:s.fixture.ids,partners:s.fixture.partners,repository:s.plans,
      reassignment:s.plans,goalGate:s.plans,policy:{ evaluate:() => Promise.resolve({ allowed:true }) } });
    const attempt = await work.resume({ actionId:"action-a",workId:"work-a",workbenchId:s.workbenchId,turnId:"answer-review",instructions:"Use the existing report." });
    await s.finishAnswer();
    const store = new SqliteGoalLivenessStore(s.database);
    const reader = new SqliteJoiTaskReader({ database:s.database,failTurn:(id,turn) => s.repository.failTurn(id,turn),
      park:async (id,failure) => { await s.repository.park(id,failure); } });
    const synthesisId = `joi_result_input:goal:${s.goalId}:r21:q0`;
    expect(await store.load(s.goalId,s.now)).toMatchObject({ policyClass:"WAITING_PARTNERS",detailedState:"ARRANGED",executionState:"QUEUED" });
    expect((await reader.listPendingInputs()).some(input => input.inputId === synthesisId)).toBe(false);
    s.database.transaction(db => {
      db.prepare("UPDATE work_items SET status='RUNNING' WHERE work_id='work-a'").run();
      db.prepare("UPDATE dispatch_attempts SET status='RUNNING' WHERE dispatch_attempt_id=?").run(attempt.dispatchAttemptId);
      db.prepare(`INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
        VALUES ('resumed-run',?,?,?,'work-a',?,'LOCAL_PI','local:resumed','RUNNING',?,?)`)
        .run(attempt.dispatchAttemptId,attempt.actionId,s.workbenchId,attempt.partnerRevisionId,s.now,s.now);
    });
    s.clock.advance(181_000);
    const at = s.clock.now().toISOString();
    expect(await store.load(s.goalId,at)).toMatchObject({ policyClass:"WAITING_PARTNERS",detailedState:"RUNNING",executionState:"EXECUTING" });
    const [identity] = await store.listDue({ now:at,limit:25 });
    if (!identity) throw new Error("Missing due check");
    const candidate = await store.loadCandidate(identity,at);
    if (!candidate) throw new Error("Missing candidate");
    expect(candidate.hasPendingInput).toBe(true);
    expect(transitionGoalControl(candidate,{ kind:"CHECK_DUE",now:at,sourceReady:true }).intent).toBeUndefined();
    expect(s.reviews()).toHaveLength(0);
    expect((await reader.listPendingInputs()).some(input => input.inputId === synthesisId)).toBe(false);
    s.database.transaction(db => {
      db.prepare("UPDATE partner_runs SET status='COMPLETED' WHERE run_id='resumed-run'").run();
      db.prepare("UPDATE dispatch_attempts SET status='COMPLETED' WHERE dispatch_attempt_id=?").run(attempt.dispatchAttemptId);
      db.prepare("UPDATE work_items SET status='COMPLETED' WHERE work_id IN ('work-a','work-b')").run();
    });
    expect(await store.load(s.goalId,at)).toMatchObject({ policyClass:"ORGANIZING",detailedState:"FINALIZING",executionState:"QUEUED" });
    expect((await reader.listPendingInputs()).some(input => input.inputId === synthesisId)).toBe(true);
  });

  it("consumes a retired answer review before selecting a model", async () => {
    const s = await setupAnsweredDependency();
    await s.finishAnswer();
    const reviewId = String(s.reviews()[0]?.input_id);
    await s.plans.cancel("work-a",s.now);
    const unexpected = () => Promise.reject(new Error("Obsolete review reached reasoning"));
    const coordinator = new JoiCoordinator({ clock:s.clock,ids:s.fixture.ids,workbenches:s.fixture.workbenches,store:s.repository,
      router:{ decide:unexpected },sources:{ selectInitial:unexpected },runtime:{ startTurn:unexpected,abort:vi.fn(),followUp:vi.fn(),
        steer:vi.fn(),isRunning:()=>false,restore:unexpected,rollbackTurn:unexpected,waitForIdle:unexpected } });
    await coordinator.handle(reviewId);
    expect(s.reviews()).toHaveLength(0);
    expect((await s.repository.loadInput(reviewId))?.status).toBe("CONSUMED");
  });

  it.each(["cancel","epoch"] as const)("rejects answer resumption when %s changes before commit", async change => {
    const s = await setupAnsweredDependency();
    await s.finishAnswer();
    await s.claimReview();
    await expect(s.resumeWork(async () => {
      if (change === "cancel") await s.plans.cancel("work-a",s.now);
      else s.database.transaction(db => db.prepare("UPDATE joi_goal_liveness SET epoch=epoch+1 WHERE goal_input_id=?").run(s.goalId));
    })).rejects.toMatchObject({ code:change === "cancel" ? "work_resume_action_mismatch" : "joi_turn_fenced" });
    expect(s.database.transaction(db => db.prepare("SELECT status FROM joi_user_action_requests WHERE action_id='action-a'").get()))
      .toEqual({ status:change === "cancel" ? "CANCELED" : "RESOLVED" });
    expect(s.database.transaction(db => db.prepare("SELECT outbox_id FROM dispatch_attempts WHERE action_id='action-a'").get())).toBeUndefined();
  });

  it.each(["choice", "custom", "multiple-work"] as const)("prepares a focused partner review only for a single bound choice (%s)", async kind => {
    const s = await setup();
    try {
      if (kind !== "multiple-work") await new SqliteWorkPlanRepository(s.fixture.database).cancel("work-b", s.fixture.clock.now().toISOString());
      await s.repository.requireClarification(s.goal.inputId, "question_required", "Choose the output format", {
        actionId: "action-a", kind: "PARTNER_QUESTION", runId: "run-a", workId: "work-a",
      }, undefined, { question: "Choose the output format", options: [{ id: "short", label: "Short" }, { id: "full", label: "Full" }], allowCustom: true });
      const question = (await s.list())[0];
      if (question === undefined) throw new Error("Missing question");
      await s.questions.answer(question.scope, question.questionId, { version: question.version, selectedOptionIds: ["short"],
        ...(kind === "custom" ? { text: "Change the intended audience" } : {}) });
      const resumed = await s.repository.loadInput(String(s.resumes()[0]?.input_id));
      expect(resumed?.partnerQuestionReview).toEqual(kind === "choice" ? { actionId: "action-a", workId: "work-a" } : undefined);
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it("delivers the focused review to the first reasoning call and resumes through the versioned gate", async () => {
    const s = await setup();
    const workbenchId = s.workbench.workbenchId;
    const goalInputId = s.goal.inputId;
    const requirements = new SqliteGoalRequirementsRepository(s.fixture.database);
    const plans = new SqliteWorkPlanRepository(s.fixture.database);
    try {
      await plans.cancel("work-b", s.fixture.clock.now().toISOString());
      await requirements.ensure({ goalInputId, workbenchId });
      const source = await requirements.readSource({ goalInputId, workbenchId, sourceRevision: 1, offset: 0 });
      await requirements.update({ goalInputId, workbenchId, expectedRevision: 0, processedSourceRevision: 1, retirements: [], upserts: [
        { id: "delivery", text: source.text, kind: "OBJECTIVE", scope: "GLOBAL", mandatory: true, source: { sourceRevision: 1, start: 0, end: source.text.length } },
      ] });
      s.fixture.database.transaction(db => db.prepare("UPDATE work_items SET intent_json = ? WHERE work_id = 'work-a'")
        .run(JSON.stringify({ briefVersion: 3, requirementsRevision: 1, instructions: "Write the report in the chosen format.", acceptanceChecks: [{ kind: "BODY_PRESENT" }] })));
      await s.repository.requireClarification(goalInputId, "question_required", "Choose the output format", {
        actionId: "action-a", kind: "PARTNER_QUESTION", runId: "run-a", workId: "work-a",
      }, undefined, { question: "Choose the output format", options: [{ id: "short", label: "Short" }, { id: "full", label: "Full" }] });
      const question = (await s.list())[0];
      if (question === undefined) throw new Error("Missing question");
      await s.questions.answer(question.scope, question.questionId, { version: question.version, selectedOptionIds: ["short"] });
      const resumeId = String(s.resumes()[0]?.input_id);
      const now = s.fixture.clock.now().toISOString();
      s.fixture.database.transaction(db => db.prepare(`INSERT INTO model_source_credentials
        (provider_id, credential_type, encrypted_blob, credential_version, updated_at) VALUES ('fixture-ref','api_key',?,1,?)`)
        .run(new Uint8Array([1]), now));
      await new SqliteModelSourceRepository(s.fixture.database).create({ local: false, order: 0, primary: true,
        source: createModelSource({ createdAt: now, credentialRef: "fixture-ref", credentialVersion: 1, displayName: "Fixture",
          kind: "deepseek", modelCapability: "release-tested", modelId: "fake", modelRevisionId: "fake", sourceId: "fake", sourceRevisionId: "fake" }) });
      const work = new WorkOrchestrationService({ clock: s.fixture.clock, ids: s.fixture.ids, requirements, repository: plans, reassignment: plans,
        goalGate: plans, partners: s.fixture.partners, policy: { evaluate: () => Promise.resolve({ allowed: true }) } });
      const startTurn = vi.fn<PrimaryReasoningRuntime["startTurn"]>(async turn => {
        expect(turn.backgroundContext).toContain("Persisted partner-answer review receipts");
        expect(turn.backgroundContext).toContain("Write the report in the chosen format.");
        expect(turn.prompt).not.toContain("Persisted partner-answer review receipts");
        expect(turn.prompt).toContain("expectedRevision=1 and processedSourceRevision=2");
        await expect(s.repository.resumeGoal({ inputId: resumeId, turnId: turn.turnId, requirementsRevision: 1 })).rejects.toMatchObject({ code: "goal_requirements_pending" });
        const reviewed = await requirements.update({ goalInputId, workbenchId, expectedRevision: 1, processedSourceRevision: 2, upserts: [], retirements: [] });
        await s.repository.resumeGoal({ inputId: resumeId, turnId: turn.turnId, requirementsRevision: reviewed.revision });
        turn.onEvent?.({ type: "tool_started", toolCallId: "work-resume", toolName: "work_resume", turnId: turn.turnId });
        await work.resume({ workbenchId, turnId: turn.turnId, workId: "work-a", actionId: "action-a", requirementsRevision: reviewed.revision,
          instructions: "Write the short report in the chosen format." });
        turn.onEvent?.({ type: "tool_finished", toolCallId: "work-resume", toolName: "work_resume", turnId: turn.turnId, isError: false });
      });
      await new JoiCoordinator({ clock: s.fixture.clock, ids: s.fixture.ids, workbenches: s.fixture.workbenches, requirements, work,
        router: { decide: () => Promise.reject(new Error("Already assigned")) }, store: s.repository,
        sources: { selectInitial: turnId => Promise.resolve({ modelId: "fake", modelRevisionId: "fake", sourceId: "fake", sourceRevisionId: "fake", turnId }) },
        runtime: { startTurn, isRunning: () => false, abort: vi.fn(), followUp: vi.fn(), steer: vi.fn(),
          restore: () => Promise.resolve(false), rollbackTurn: () => Promise.resolve(false), waitForIdle: () => Promise.resolve() } }).handle(resumeId);
      expect(startTurn).toHaveBeenCalledTimes(1);
      expect((await s.repository.loadInput(resumeId))?.status).toBe("CONSUMED");
      expect(s.fixture.database.transaction(db => db.prepare("SELECT status FROM dispatch_attempts WHERE action_id = 'action-a'").get())?.status).toBe("PENDING");
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it.each(["ACTIVE","ANSWERED"] as const)("ASK-04/07 cancels a %s question for individual Work and advances the gate without fabricating an answer", async state => {
    const s = await setup();
    try {
      await s.ask("a");await s.ask("b");
      const work = new SqliteWorkPlanRepository(s.fixture.database);
      const now = s.fixture.clock.now().toISOString();
      const first = (await s.list())[0];
      if (first === undefined) throw new Error("Missing active question");
      if (state === "ANSWERED") {
        await s.store.answer(first.questionId,first.version,{ text:"Unused answer",selectedOptionIds:[],source:"USER",answeredAt:now },now);
      }
      await expect(work.cancel("work-a",now)).resolves.toMatchObject({ canceled:true });
      const queue = await s.list();
      expect(queue).toMatchObject([{ status:"CANCELED",workId:"work-a" },{ status:"ACTIVE",workId:"work-b" }]);
      expect((await s.inbox.list()).find(i => i.inputId === s.goal.inputId)?.questionId).toBe(queue[1]?.questionId);
      expect(s.fixture.database.transaction(db => db.prepare("SELECT action_id,status FROM joi_user_action_requests ORDER BY action_id").all()))
        .toEqual([{ action_id:"action-a",status:"CANCELED" },{ action_id:"action-b",status:"OPEN" }]);
      expect(s.resumes()).toHaveLength(0);
      await expect(s.questions.answer(first.scope,first.questionId,{ version:first.version,text:"Stale" })).rejects.toMatchObject({ code:"question_stale" });
      await s.questions.expire();
      await expect(work.cancel("work-b",now)).resolves.toMatchObject({ canceled:true });
      expect((await s.list()).map(q => q.status)).toEqual(["CANCELED","CANCELED"]);
      const resumes = s.resumes();
      expect(resumes).toHaveLength(1);
      expect(resumes[0]).toMatchObject({ input_id:`joi_goal_resume:goal:${s.goal.inputId}:v2`,status:"PENDING" });
      expect(resumes[0]?.body).toContain("withdrawn");
      expect((await s.inbox.list()).find(i => i.inputId === s.goal.inputId)).toMatchObject({ status:"ROUTED" });
      expect(resumes[0]?.body).not.toContain("Unused answer");
    } finally { s.questions.close();await s.fixture.close(); }
  });

  it("keeps an artifact-bearing pause and durable question through a result-write failure", async () => {
    const s = await setup();
    try {
      s.fixture.database.transaction(db => {
        db.prepare("UPDATE work_items SET status='RUNNING',intent_json=? WHERE work_id='work-a'").run(JSON.stringify({ acceptanceChecks: [{ kind: "ARTIFACT_PRESENT",name: "partial.txt" }] }));
        db.prepare("UPDATE dispatch_attempts SET status='RUNNING' WHERE dispatch_attempt_id='attempt-a'").run();
        db.prepare("UPDATE partner_runs SET status='RUNNING' WHERE run_id='run-a'").run();
        db.exec("CREATE TRIGGER fail_goal_result BEFORE INSERT ON work_results BEGIN SELECT RAISE(ABORT,'result unavailable'); END;");
      });
      const verify = vi.fn(() => Promise.resolve({ status: "PASSED" as const }));
      const never = () => Promise.reject(new Error("No model or gateway should execute"));
      const delivery = new SqlitePartnerDispatchDelivery({ database: s.fixture.database,clock: s.fixture.clock,clarifications: s.repository,
        results: new SqliteWorkResultRepository(s.fixture.database),contexts: new SqliteWorkbenchContextRepository(s.fixture.database),
        partners: new SqlitePartnerRegistryRepository(s.fixture.database),contextAssembler: { assemble: never },
        gateway: { recover: never,startWithResult: never },instances: { dispatch: never },
        leases: { acquire: () => Promise.resolve(null),release: () => Promise.resolve() },verifier: { verify },
      });
      const prepared = { actionId: "dispatch-a",attemptCount: 0,dispatchAttemptId: "attempt-a",kind: "LOCAL_PI" as const,outboxId: "test",workId: "work-a" };
      const output = { kind: "terminal" as const,status: "WAITING_INPUT" as const,body: "已完成前半部分",artifacts: [{ name: "partial.txt",size: 12 }],pendingQuestion: "选哪个配置？",
        pendingQuestionSpec: { question: "选哪个配置？",options: [{ id: "a",label: "推荐配置",recommended: true }] },
      };
      await expect(delivery.complete({ prepared,output })).rejects.toThrow("result unavailable");
      expect(verify).not.toHaveBeenCalled();
      expect(await s.list()).toHaveLength(0);
      expect(s.fixture.database.transaction(db => db.prepare("SELECT status FROM dispatch_attempts WHERE dispatch_attempt_id='attempt-a'").get())).toEqual({ status: "RUNNING" });
      s.fixture.database.transaction(db => {
        db.exec("DROP TRIGGER fail_goal_result");
        db.exec("CREATE TRIGGER fail_goal_question BEFORE INSERT ON user_questions BEGIN SELECT RAISE(ABORT,'question unavailable'); END;");
      });
      await expect(delivery.complete({ prepared,output })).rejects.toThrow("question unavailable");
      expect(s.fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS count FROM work_results").get())).toEqual({ count: 0 });
      s.fixture.database.transaction(db => db.exec("DROP TRIGGER fail_goal_question"));
      await delivery.complete({ prepared,output });
      await delivery.complete({ prepared,output });
      expect(await s.list()).toHaveLength(1);
      expect((await s.list())[0]).toMatchObject({ status: "ACTIVE",defaultOptionIds: ["a"] });
      expect(s.fixture.database.transaction(db => db.prepare("SELECT status FROM work_results WHERE run_id='run-a'").get())).toEqual({ status: "WAITING_INPUT" });
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it("keeps FIFO and one OPEN projection, then resumes once with both exact Work answers", async () => {
    const s = await setup();
    try {
      const results = new SqliteWorkResultRepository(s.fixture.database);
      const pin = s.fixture.database.transaction(db => db.prepare("SELECT partner_revision_id FROM partner_runs WHERE run_id='run-a'").get());
      if (typeof pin?.partner_revision_id !== "string") throw new Error("missing source revision");
      for (const id of ["a","b"]) await results.record(createWorkResult({
        actionId: `dispatch-${id}`, artifacts: [{ name: `partial-${id}.txt`, size: 10 }], body: `Prior progress for Work ${id}`, createdAt: s.fixture.clock.now().toISOString(),
        isLate: false, partnerRevisionId: pin.partner_revision_id, resultId: `paused-result-${id}`, runId: `run-${id}`,
        status: "WAITING_INPUT", verification: { status: "NOT_REQUIRED" }, workbenchId: s.workbench.workbenchId, workId: `work-${id}`,
      }));
      await s.ask("a"); await s.ask("b"); await s.ask("b");
      const queued = await s.list();
      expect(queued.map(q => q.status)).toEqual(["ACTIVE","QUEUED"]);
      expect(queued[1]?.expiresAt).toBeUndefined();
      expect((await s.inbox.list()).find(i => i.inputId === s.goal.inputId)?.clarificationPrompt).toBe("问题 a？");
      expect(s.fixture.database.transaction(db => db.prepare("SELECT action_id FROM joi_user_action_requests WHERE status='OPEN'").all())).toEqual([{ action_id: "action-a" }]);
      expect((await new SqliteJoiHomeFeedRepository(s.fixture.database).load(s.fixture.clock.now())).goals[0]?.questions).toHaveLength(2);
      const first = queued[0];
      if (first === undefined) throw new Error("first question missing");
      await s.inbox.clarify({ inputId: s.goal.inputId,questionId: first.questionId,questionVersion: first.version,text: "答案 A" });
      expect(s.resumes()).toEqual([]);
      expect((await s.inbox.list()).find(i => i.inputId === s.goal.inputId)).toMatchObject({ status: "CLARIFICATION_REQUIRED",clarificationPrompt: "问题 b？" });
      expect(s.fixture.database.transaction(db => db.prepare("SELECT action_id,status FROM joi_user_action_requests ORDER BY action_id").all())).toEqual([
        { action_id: "action-a",status: "RESOLVED" },{ action_id: "action-b",status: "OPEN" },
      ]);
      const second = (await s.list())[1];
      if (second === undefined) throw new Error("second question missing");
      await s.questions.answer(second.scope,second.questionId,{ version: second.version,text: "答案 B" });
      await s.repository.applyAnsweredGoalQuestion(first.questionId);
      await s.repository.applyAnsweredGoalQuestion(second.questionId);
      const resumes = s.resumes();
      expect(resumes).toHaveLength(1);
      for (const text of ["问题 a？","答案 A","action-a","work-a","问题 b？","答案 B","action-b","work-b"]) expect(resumes[0]?.body).toContain(text);
      expect((await s.list()).map(q => [q.status,q.delivery])).toEqual([["ANSWERED","DELIVERED"],["ANSWERED","DELIVERED"]]);
      expect(await s.questions.list(first.scope)).toEqual([]);
      const resumeId = String(resumes[0]?.input_id);
      await s.repository.createTurn({ inputId: resumeId,workbenchId: s.workbench.workbenchId,turnId: "resume-both",sessionId: "resume",createdAt: s.fixture.clock.now().toISOString() });
      await s.repository.resumeGoal({ inputId: resumeId,turnId: "resume-both" });
      const workRepository = new SqliteWorkPlanRepository(s.fixture.database);
      const work = new WorkOrchestrationService({ clock: s.fixture.clock,ids: s.fixture.ids,partners: s.fixture.partners,
        repository: workRepository,reassignment: workRepository,goalGate: workRepository,policy: { evaluate: () => Promise.resolve({ allowed: true }) },
      });
      for (const [id,answer] of [["a","答案 A"],["b","答案 B"]] as const) {
        const input = { workbenchId: s.workbench.workbenchId,turnId: "resume-both",workId: `work-${id}`,
          ...(id === "b" ? { actionId: "action-b" } : {}), instructions: "Continue the remaining Work using the saved answer." };
        const attempt = await work.resume(input);
        expect(attempt.actionId).toBe(`action-${id}`);
        expect(await work.resume(input)).toEqual(attempt);
        const brief = s.fixture.database.transaction(db => db.prepare("SELECT intent_json FROM work_items WHERE work_id=?").get(`work-${id}`));
        expect(brief?.intent_json).toContain(input.instructions);
        const dispatch = vi.fn<ConstructorParameters<typeof SqlitePartnerDispatchDelivery>[0]["instances"]["dispatch"]>(({ request }) =>
          Promise.resolve({ actionId: request.actionId, workId: request.workId, externalRunId: `local:${id}`, status: "COMPLETED", artifacts: [], body: "Done" }));
        const never = () => Promise.reject(new Error("Only the already-claimed local dispatch may run"));
        const delivery = new SqlitePartnerDispatchDelivery({ database: s.fixture.database, clock: s.fixture.clock,
          results, contexts: new SqliteWorkbenchContextRepository(s.fixture.database),
          partners: new SqlitePartnerRegistryRepository(s.fixture.database), contextAssembler: { assemble: never },
          gateway: { recover: never, startWithResult: never }, instances: { dispatch },
          leases: { acquire: () => Promise.resolve(null), release: () => Promise.resolve() },
        });
        await delivery.run({ actionId: attempt.actionId, attemptCount: 0, dispatchAttemptId: attempt.dispatchAttemptId,
          kind: "LOCAL_PI", outboxId: attempt.outbox.outboxId, workId: `work-${id}` });
        expect(dispatch).toHaveBeenCalledOnce();
        const continuation = dispatch.mock.calls[0]?.[0].request.questionContinuation;
        expect(continuation?.origin).toEqual({ actionId: `dispatch-${id}` });
        expect(continuation?.context).toContain(`Recorded answer:\n${answer}`);
        expect(continuation?.context).toContain("Answer receipt source: USER");
        expect(continuation?.context).toContain(`Prior progress for Work ${id}`);
        expect(continuation?.context).toContain(`partial-${id}.txt`);
        expect(continuation?.context).not.toContain(id === "a" ? "答案 B" : "答案 A");
      }
      expect(s.fixture.database.transaction(db => db.prepare("SELECT action_id,status FROM joi_user_action_requests ORDER BY action_id").all())).toEqual([
        { action_id: "action-a",status: "APPLIED" },{ action_id: "action-b",status: "APPLIED" },
      ]);
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it("rejects a stale review after a new question and recovers callback failure without another answer", async () => {
    const s = await setup();
    try {
      await s.ask("a");
      const first = (await s.list())[0];
      if (first === undefined) throw new Error("first question missing");
      // Simulates answer persisted immediately before a host/callback failure.
      await s.store.answer(first.questionId,first.version,{ text: "答案 A",selectedOptionIds: [],source: "USER",answeredAt: s.fixture.clock.now().toISOString() },s.fixture.clock.now().toISOString());
      await s.repository.applyAnsweredGoalQuestion(first.questionId);
      const oldResume = String(s.resumes()[0]?.input_id);
      await s.repository.createTurn({ workbenchId: s.workbench.workbenchId,inputId: oldResume,turnId: "review-turn",sessionId: "review",createdAt: s.fixture.clock.now().toISOString() });
      await s.ask("b");
      await expect(s.repository.resumeGoal({ inputId: oldResume,turnId: "review-turn" })).rejects.toMatchObject({ code: "goal_resume_not_allowed" });
      s.fixture.clock.advance(30 * 60_000);
      await s.questions.expire(); await s.questions.expire();
      const second = (await s.list())[1];
      if (second === undefined) throw new Error("second question missing");
      expect(second.answer?.source).toBe("TIMEOUT_DEFAULT");
      expect(s.resumes().filter(row => row.status === "PENDING")).toHaveLength(1);
      expect(s.resumes().find(row => row.status === "PENDING")?.body).toContain("TIMEOUT_DEFAULT");
      await expect(s.repository.resumeGoal({ inputId: oldResume,turnId: "review-turn" })).rejects.toMatchObject({ code: "goal_resume_not_allowed" });
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it.each(["TIMEOUT_DEFAULT", "USER_DEFAULT"] as const)("uses the same recommendation text without claiming human authorization (%s)", async source => {
    const s = await setup();
    try {
      // The recovery's saved-goal preview is capped; source warnings must survive that cap.
      s.fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET body=? WHERE input_id=?").run("原始目标".repeat(1100),s.goal.inputId));
      await s.repository.requireClarification(s.goal.inputId,"question_required","如何继续？",undefined,undefined,
        { question: "如何继续？",options: [{ id: "a",label: "使用测试环境",recommended: true }] });
      const question = (await s.list())[0];
      if (question === undefined) throw new Error("question missing");
      if (source === "TIMEOUT_DEFAULT") {
        s.fixture.clock.advance(30 * 60_000);
        await s.questions.expire();
      } else {
        await s.questions.answer(question.scope,question.questionId,{ version: question.version,useDefault: true });
      }
      await s.repository.applyAnsweredGoalQuestion(question.questionId);
      const goal = await s.repository.loadInput(s.goal.inputId);
      const supplement = "[问答补充，不构成独立授权或本人签署]\n使用测试环境";
      expect(goal?.body).not.toContain(supplement);
      expect(goal?.body).not.toContain(source);
      expect(goal?.body).not.toContain("[用户补充] 使用测试环境");
      const requirementSources = s.fixture.database.transaction(db => db.prepare(
        "SELECT body FROM joi_goal_requirement_sources WHERE goal_input_id=? ORDER BY source_revision DESC LIMIT 1").all(s.goal.inputId));
      expect(requirementSources[0]?.body).toBe(supplement);
      expect(s.resumes()).toHaveLength(1);
      expect(s.resumes()[0]?.body).toContain('"text":"使用测试环境"');
      expect(s.resumes()[0]?.body).toContain(`"source":"${source}"`);
      expect(s.resumes()[0]?.body).toContain("授权、凭据、破坏性操作、付费或发布仍需独立确认");
      expect(s.resumes()[0]?.body).not.toContain("answerSourceNotice");
      expect((await s.list())[0]?.answer).toMatchObject({ source,text: "使用测试环境",selectedOptionIds: ["a"] });
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it("cancels every goal question in SQL and JSON without timeout revival", async () => {
    const s = await setup();
    try {
      await s.ask("a"); await s.ask("b");
      await s.inbox.cancel({ inputId: s.goal.inputId });
      expect((await s.list()).map(q => q.status)).toEqual(["CANCELED","CANCELED"]);
      expect(s.fixture.database.transaction(db => db.prepare("SELECT status FROM user_questions ORDER BY sequence").all())).toEqual([{ status: "CANCELED" },{ status: "CANCELED" }]);
      s.fixture.clock.advance(31 * 60_000);
      expect(await s.questions.expire()).toEqual([]); expect(s.resumes()).toEqual([]);
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it("projects queued questions on an unassigned goal without exposing internal Work bindings", async () => {
    const s = await setup();
    try {
      const unassigned = await s.inbox.accept({ idempotencyKey: "unassigned-queue",text: "先澄清范围" });
      await s.repository.requireClarification(unassigned.inputId,"question_required","先回答第一个问题");
      await s.repository.requireClarification(unassigned.inputId,"question_required","然后回答第二个问题");
      const feed = await new SqliteJoiHomeFeedRepository(s.fixture.database).load(s.fixture.clock.now());
      const questions = feed.unassignedActions.find(action => action.inputId === unassigned.inputId)?.questions;
      expect(questions?.map(question => question.status)).toEqual(["ACTIVE","QUEUED"]);
      expect(questions?.[0]?.kind).toBe("QUESTION");
      expect(questions?.[0]).not.toHaveProperty("workId");
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it.each(["canceled","finished","superseded"])("ignores a %s partner run instead of creating an authoritative question", async state => {
    const s = await setup();
    try {
      s.fixture.database.transaction(db => {
        if (state === "canceled") db.prepare("UPDATE work_items SET status='CANCELED' WHERE work_id='work-a'").run();
        if (state === "finished") db.prepare("UPDATE partner_runs SET status='COMPLETED' WHERE run_id='run-a'").run();
        if (state === "superseded") db.prepare(`INSERT INTO dispatch_attempts
          (dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at)
          SELECT 'new-attempt',dispatch_plan_id,work_id,partner_revision_id,registry_revision,'new-action','RUNNING','2099-01-01','2099-01-01'
            FROM dispatch_attempts WHERE dispatch_attempt_id='attempt-a'`).run();
      });
      await s.ask("a"); expect(await s.list()).toEqual([]);
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it("defers activation behind an independent choice without blocking another goal", async () => {
    const s = await setup();
    try {
      await s.repository.requireClarification(s.goal.inputId,"workbench_selection_invalid","确认工作台？");
      const choice = (await s.inbox.list()).find(input => input.inputId === s.goal.inputId);
      await s.ask("a"); await s.ask("b");
      expect((await s.list()).map(question => [question.status,question.expiresAt])).toEqual([["QUEUED",undefined],["QUEUED",undefined]]);
      s.fixture.clock.advance(31 * 60_000);
      expect(await s.questions.expire()).toEqual([]);
      const other = await s.inbox.accept({ idempotencyKey: "independent-goal",text: "另一个目标" });
      await s.repository.requireClarification(other.inputId,"question_required","另一个问题？");
      expect((await s.store.list({ kind: "GOAL",id: other.inputId }))[0]?.status).toBe("ACTIVE");
      if (choice?.questionId === undefined || choice.questionVersion === undefined) throw new Error("choice missing");
      const answeredChoice = await s.inbox.clarify({ inputId: s.goal.inputId,questionId: choice.questionId,questionVersion: choice.questionVersion,workbenchId: s.workbench.workbenchId });
      expect(answeredChoice).toMatchObject({ status: "CLARIFICATION_REQUIRED",clarificationPrompt: "问题 a？" });
      const active = (await s.list())[0];
      expect(active).toMatchObject({ status: "ACTIVE",activatedAt: s.fixture.clock.now().toISOString() });
      expect(s.resumes()).toEqual([]);
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it("keeps a newer explicit decision when an older answer callback is retried", async () => {
    const s = await setup();
    try {
      await s.ask("a");
      const first = (await s.list())[0];
      if (first === undefined) throw new Error("first question missing");
      await s.store.answer(first.questionId,first.version,{ text: "答案 A",selectedOptionIds: [],source: "USER",answeredAt: s.fixture.clock.now().toISOString() },s.fixture.clock.now().toISOString());
      await s.repository.requireClarification(s.goal.inputId,"workbench_selection_invalid","确认工作台？");
      await s.repository.applyAnsweredGoalQuestion(first.questionId);
      expect((await s.inbox.list()).find(i => i.inputId === s.goal.inputId)).toMatchObject({ status: "CLARIFICATION_REQUIRED",clarificationReasonCode: "workbench_selection_invalid" });
      expect(s.resumes()).toEqual([]);
    } finally { s.questions.close(); await s.fixture.close(); }
  });

  it("imports an old active question identity before queueing the next one", async () => {
    const s = await setup();
    try {
      await s.ask("a");
      const first = (await s.list())[0];
      if (first === undefined) throw new Error("first question missing");
      s.fixture.database.transaction(db => db.prepare("DELETE FROM user_questions").run());
      s.fixture.clock.advance(60 * 60_000);
      await s.ask("b");
      const queue = await s.list();
      expect(queue.map(q => q.status)).toEqual(["ACTIVE","QUEUED"]);
      expect(queue[0]).toMatchObject({ questionId: first.questionId,version: first.version,actionId: "action-a",activatedAt: s.fixture.clock.now().toISOString() });
      expect(await s.questions.expire()).toEqual([]);
    } finally { s.questions.close(); await s.fixture.close(); }
  });
});
