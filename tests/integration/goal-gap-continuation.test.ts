import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { finalizeGoalWithAvailableEvidence } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-finalization.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";

async function blockedGoal() {
  const fixture = await createGoalEvidenceFixture([{}, { status: "FAILED", verification: "FAILED" }]);
  const now = fixture.clock.now().toISOString();
  await new SqliteJoiHarnessRepository(fixture.database).createMap({ goalInputId: "goal", workbenchId: fixture.workbenchId, now });
  await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { outcome: "RESULT_BLOCKED", completionSummary: "Synthetic remaining installation gap" });
  fixture.database.transaction(db => {
    for (const ordinal of [1, 2]) db.prepare(`INSERT INTO joi_inbox_messages
      (input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
      VALUES (?,?,'Synthetic prior recovery','CONSUMED',?,'goal',?,?)`)
      .run(`allocated-${String(ordinal)}`, `work_recovery:work-2:${String(ordinal)}`, fixture.workbenchId, now, now);
  });
  const tick = async () => {
    fixture.clock.advance(180_001);
    const store = new SqliteGoalLivenessStore(fixture.database);
    await new GoalLivenessComponent({ store, gate: { hasReadySource: () => Promise.resolve(true) } })
      .update({ clock: fixture.clock, now: fixture.clock.now(), tickId: 1 });
    return store;
  };
  const settle = async (turnId: string) => {
    const pending = fixture.database.transaction(db => db.prepare(`SELECT input_id FROM joi_inbox_messages
      WHERE goal_input_id='goal' AND status='PENDING' AND input_id LIKE 'joi_stability:%'`).get());
    if (typeof pending?.input_id !== "string") throw new Error("Missing gap reconciliation");
    await fixture.inbox.createTurn({ inputId: pending.input_id, turnId, sessionId: turnId, workbenchId: fixture.workbenchId, createdAt: fixture.clock.now().toISOString() });
    await fixture.inbox.completeInput(pending.input_id, turnId, { outcome: "DIRECT_ANSWER", completionSummary: "Synthetic unchanged gap", committedByTool: true });
  };
  return { ...fixture, tick, settle };
}

describe("explicit continuation with remaining gaps", () => {
  it("reconciles current gaps despite exhausted historical Work ordinals", async () => {
    const fixture = await blockedGoal();
    try {
      const store = await fixture.tick();
      expect(fixture.database.transaction(db => db.prepare("SELECT disposition FROM joi_goal_outcomes WHERE input_id='goal'").get()))
        .toEqual({ disposition: "BLOCKED" });
      expect(fixture.database.transaction(db => db.prepare("SELECT kind,status FROM joi_goal_intents WHERE goal_input_id='goal'").get()))
        .toMatchObject({ kind: "RECONCILE", status: "PENDING" });
      expect(await store.load("goal", fixture.clock.now().toISOString())).toMatchObject({ noProgressCount: 0 });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM work_recovery_attempts").get()?.n)).toBe(0);
    } finally { await fixture.close(); }
  });

  it("cannot automatically accept old deliverables while mandatory gaps remain", async () => {
    const fixture = await blockedGoal();
    try {
      const finalized = fixture.database.transaction(db => finalizeGoalWithAvailableEvidence(db, "goal", fixture.clock.now().toISOString()));
      expect(finalized).toBe(false);
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_harness_maps WHERE goal_input_id='goal'").get()))
        .toEqual({ status: "ACTIVE" });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_goal_result_history WHERE goal_input_id='goal'").get()?.n)).toBe(0);
    } finally { await fixture.close(); }
  });

  it("queues a planning turn for explicit continuation rather than repeating the same synthesis", async () => {
    const fixture = await blockedGoal();
    try {
      fixture.clock.advance(1000);
      expect(await fixture.inbox.retry("goal", {})).toMatchObject({ inputId: "goal", status: "PENDING" });
      expect(fixture.database.transaction(db => db.prepare("SELECT epoch,no_progress_count FROM joi_goal_liveness WHERE goal_input_id='goal'").get()))
        .toMatchObject({ epoch: 2, no_progress_count: 0 });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_inbox_messages WHERE idempotency_key LIKE 'work_recovery:work-2:%'").get()?.n)).toBe(2);
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_inbox_messages WHERE goal_input_id='goal' AND status='PENDING'").get()?.n)).toBe(0);
    } finally { await fixture.close(); }
  });

  it.each(["CONTINUE", "ACCEPT_CURRENT"] as const)("asks after three ineffective reconciliations and honors %s explicitly", async choice => {
    const fixture = await blockedGoal();
    try {
      for (let index = 1; index <= 3; index++) {
        await fixture.tick();
        await fixture.settle(`gap-check-${String(index)}`);
      }
      await fixture.tick();
      const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(fixture.clock.now());
      expect(feed.goals.find(goal => goal.goalId === "goal")).toMatchObject({ status: "NEEDS_ATTENTION" });
      const gate = fixture.database.transaction(db => db.prepare("SELECT status,reason_code,question_id,question_version FROM joi_goal_execution_gates WHERE goal_input_id='goal'").get());
      expect(gate)
        .toMatchObject({ status: "WAITING_INPUT", reason_code: "goal_continuation_recovery_exhausted" });
      if (typeof gate?.question_id !== "string" || typeof gate.question_version !== "number") throw new Error("Missing versioned gap question");
      const answer = { actionChoice: choice, expectedQuestionId: gate.question_id, expectedQuestionVersion: gate.question_version };
      fixture.clock.advance(31 * 60_000);
      expect(await new SqliteJoiHarnessRepository(fixture.database).continueDueDecisions({ now: fixture.clock.now().toISOString() })).toEqual([]);
      expect(await fixture.inbox.clarify("goal", { ...answer, expectedQuestionVersion: gate.question_version - 1 })).toBeNull();
      expect(await fixture.inbox.clarify("goal", answer))
        .toMatchObject({ status: choice === "CONTINUE" ? "PENDING" : "CONSUMED" });
      expect(fixture.database.transaction(db => db.prepare("SELECT disposition FROM joi_goal_outcomes WHERE input_id='goal'").get()))
        .toEqual({ disposition: choice === "CONTINUE" ? "BLOCKED" : "ACCEPTED_WITH_GAPS" });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_goal_result_history WHERE goal_input_id='goal'").all()))
        .toEqual(choice === "CONTINUE" ? [] : [{ status: "COMPLETED_WITH_GAPS" }]);
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM work_recovery_attempts").get()?.n)).toBe(0);
      await expect(fixture.inbox.clarify("goal", answer)).resolves.toBeNull();
    } finally { await fixture.close(); }
  });
});
