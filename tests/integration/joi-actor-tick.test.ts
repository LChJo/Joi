/* eslint-disable @typescript-eslint/require-await */
import { DatabaseSync } from "node:sqlite";

import { ActorTree } from "../../src/main/application/actors/actor-tree";
import { WorkbenchActor } from "../../src/main/application/actors/workbench-actor";
import { JoiActor } from "../../src/main/application/actors/joi-actor";
import { JoiWorkbenchComponent } from "../../src/main/application/actors/components/joi-workbench-component";
import { JoiHarnessComponent } from "../../src/main/application/actors/components/joi-harness-component";
import { JoiTaskComponent } from "../../src/main/application/actors/components/joi-task-component";
import type { HarnessReviewDigest, HarnessReviewRecoveryCandidate } from "../../src/main/application/ports/joi-harness";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader";
import { watchJoiInputs } from "../../src/main/infrastructure/persistence/sqlite-joi-input-wake";

const NOW = "2026-08-05T10:00:00.000Z";
const OLD = "2026-08-05T09:40:00.000Z";

function makeDatabase(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE workbenches (workbench_id TEXT PRIMARY KEY, status TEXT NOT NULL);
    INSERT INTO workbenches VALUES ('workbench_h', 'ACTIVE');
    CREATE TABLE joi_inbox_messages (
      input_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL,
      workbench_id TEXT,
      goal_input_id TEXT,
      result_revision INTEGER,
      requirements_revision INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      canceled_at TEXT,
      dismissed_at TEXT,
      failed_at TEXT,
      clarification_prompt TEXT,
      clarification_reason_code TEXT,
      reopened_at TEXT,
      turn_failure_count INTEGER NOT NULL DEFAULT 0,
      turn_failed_at TEXT,
      turn_failure_reason_code TEXT,
      turn_retry_at TEXT,
      session_generation INTEGER NOT NULL DEFAULT 0,
      turn_retry_epoch INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE joi_turns (
      turn_id TEXT PRIMARY KEY,
      input_id TEXT NOT NULL,
      status TEXT NOT NULL,
      formal_output_started INTEGER NOT NULL DEFAULT 0,
      side_effect_started INTEGER NOT NULL DEFAULT 0,
      failure_replay_safe INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE joi_user_action_requests (
      action_id TEXT PRIMARY KEY,
      input_id TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE joi_goal_interjections (goal_input_id TEXT NOT NULL, reviewed_at TEXT);
    CREATE TABLE joi_goal_interjection_reviews (
      turn_id TEXT PRIMARY KEY, goal_input_id TEXT, disposition TEXT, canceled_work_id TEXT, reviewed_at TEXT
    );
    CREATE TABLE joi_goal_execution_gates (
      goal_input_id TEXT PRIMARY KEY,
      question_id TEXT NOT NULL,
      question_version INTEGER NOT NULL,
      status TEXT NOT NULL,
      resume_input_id TEXT,
      answered_at TEXT
    );
    CREATE TABLE joi_goal_result_sets (original_input_id TEXT PRIMARY KEY, revision INTEGER, synthetic_input_id TEXT);
    CREATE TABLE joi_goal_requirements (goal_input_id TEXT PRIMARY KEY, revision INTEGER);
    CREATE TABLE joi_goal_liveness(goal_input_id TEXT PRIMARY KEY,epoch INTEGER,paused_reason TEXT,user_paused INTEGER);
    CREATE TABLE joi_goal_intents(input_id TEXT PRIMARY KEY,goal_input_id TEXT,epoch INTEGER,kind TEXT,fact_signature TEXT,receipt_kind TEXT);
    CREATE TABLE joi_main_turn_supervision(turn_id TEXT PRIMARY KEY,input_id TEXT,goal_input_id TEXT,epoch INTEGER,state TEXT,
      last_data_at TEXT,event_sequence INTEGER,stop_requested_at TEXT,updated_at TEXT,reason_code TEXT);
    CREATE TABLE joi_turn_finalizations(turn_id TEXT PRIMARY KEY,goal_input_id TEXT,epoch INTEGER,status TEXT);
    CREATE TABLE partner_result_events (work_id TEXT, run_id TEXT, status TEXT, event_id TEXT PRIMARY KEY);
    CREATE TABLE work_results (run_id TEXT, status TEXT, is_authoritative INTEGER, is_late INTEGER);
    CREATE TABLE joi_goal_result_members (event_id TEXT PRIMARY KEY);
    CREATE TABLE work_items (
      work_id TEXT PRIMARY KEY,
      workbench_id TEXT,
      input_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT,
      updated_at TEXT
    );
  `);
  return database;
}

function insertInput(database: DatabaseSync, inputId: string, status: string, createdAt: string): void {
  database.prepare(`INSERT INTO joi_inbox_messages
    (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?)`).run(inputId, `key_${inputId}`, "goal", status, createdAt, createdAt);
}

function insertTurn(database: DatabaseSync, turnId: string, inputId: string, status: string, updatedAt: string): void {
  database.prepare(`INSERT INTO joi_turns
    (turn_id, input_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(turnId, inputId, status, updatedAt, updatedAt);
}

describe("joi actor tick over persisted facts", () => {
  it("wakes the same input owner on commit and reopen without starting maintenance or replaying a busy goal", async () => {
    const database = makeDatabase();
    const wrapper = { transaction: <T,>(operation: (connection: DatabaseSync) => T): T => operation(database) };
    const clock = { now: () => new Date(NOW) };
    const maintenance = vi.fn(async () => []);
    const finish = Promise.withResolvers<undefined>();
    const handle = vi.fn(() => finish.promise);
    const background = vi.fn(() => []);
    const task = new JoiTaskComponent({
      driver: { handle }, gate: { hasReadySource: async () => true },
      inbox: new SqliteJoiTaskReader({
        database: wrapper, failTurn: async () => undefined, park: async () => undefined,
        background: { pending: background, canceled: () => false },
        reconcileFinalizations: async () => { await maintenance(); },
      }),
    });
    const started: Record<string, unknown>[] = [];
    const tree = new ActorTree({ clock, diagnostics: { emit(event, fields) {
      if (event === "joi.task.input_started") started.push(fields);
    } }, roots: [new JoiActor({
      workbenchComponent: new JoiWorkbenchComponent({ workbenches: { listSummaries: maintenance } }),
      components: [task], createChild: workbenchId => new WorkbenchActor({ workbenchId }),
    })] });
    const onWake = vi.fn(() => tree.wakeInputs());
    const onError = vi.fn();
    const stop = watchJoiInputs(wrapper, onWake, onError);
    const flush = async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
      await Promise.all(onWake.mock.results.map(result => result.value as Promise<void>));
    };
    try {
      database.exec("BEGIN");
      insertInput(database, "rolled_back", "PENDING", NOW);
      database.exec("ROLLBACK");
      await flush();
      expect(onWake).not.toHaveBeenCalled();
      insertInput(database, "primary", "PENDING", new Date(Date.parse(NOW) - 86_400_000).toISOString());
      expect(handle).not.toHaveBeenCalled();
      await flush();
      expect(handle).toHaveBeenCalledTimes(1);
      await tree.wakeInputs();
      expect(handle).toHaveBeenCalledTimes(1);
      database.exec("UPDATE joi_inbox_messages SET status='CONSUMED'");
      finish.resolve(undefined);
      await flush();
      await tree.wakeInputs();
      expect(background).not.toHaveBeenCalled();
      database.prepare("UPDATE joi_inbox_messages SET status='PENDING',reopened_at=?").run(new Date(Date.parse(NOW) - 35).toISOString());
      await flush();
      expect(handle).toHaveBeenCalledTimes(2);
      expect(started).toEqual([
        { inputId: "primary", queueAgeMs: 86_400_000, wake: true },
        { inputId: "primary", queueAgeMs: 35, wake: true },
      ]);
      expect(maintenance).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      insertInput(database, "later", "PENDING", NOW);
      stop();
      await flush();
      expect(onWake).toHaveBeenCalledTimes(2);
    } finally { stop(); database.close(); }
  });

  it("drives independent goal syntheses from the same workbench on one tick", async () => {
    const database = makeDatabase();
    try {
      const wrapper = { transaction: <T,>(operation: (connection: DatabaseSync) => T): T => operation(database) };
      for (const goalId of ["first", "second"]) {
        insertInput(database, goalId, "CONSUMED", OLD);
        const inputId = `joi_result_input:goal:${goalId}:r1:q1`;
        insertInput(database, inputId, "PENDING", OLD);
        database.prepare("UPDATE joi_inbox_messages SET goal_input_id=?, result_revision=1, workbench_id='workbench_h' WHERE input_id=?")
          .run(goalId, inputId);
      }
      insertInput(database, "ordinary", "PENDING", NOW);
      const started: string[] = [];
      const finish: (() => void)[] = [];
      const clock = { now: () => new Date(NOW) };
      const task = new JoiTaskComponent({
        driver: { handle: inputId => new Promise(resolve => { started.push(inputId); finish.push(resolve); }) },
        gate: { hasReadySource: async () => true },
        inbox: new SqliteJoiTaskReader({ database: wrapper, failTurn: vi.fn(), park: vi.fn() }),
      });
      await task.update({ clock, now: clock.now(), tickId: 1 });
      for (const settle of finish) settle();
      expect(started).toHaveLength(3);
      expect(started).toEqual(expect.arrayContaining(["ordinary", "joi_result_input:goal:first:r1:q1", "joi_result_input:goal:second:r1:q1"]));
    } finally { database.close(); }
  });

  it("drives pending inputs and recovers orphaned turns from the DB", async () => {
    const database = makeDatabase();
    const wrapper = { transaction: <T,>(operation: (connection: DatabaseSync) => T): T => operation(database) };
    const inboxRepository = new SqliteJoiInboxRepository(wrapper,{now:()=>new Date(NOW)});
    insertInput(database, "input_a", "PENDING", NOW);
    insertInput(database, "input_old", "ROUTED", OLD);
    insertTurn(database, "turn_old", "input_old", "RUNNING", OLD);

    const handled: string[] = [];
    const tree = new ActorTree({
      clock: { now: () => new Date(NOW) },
      roots: [new JoiActor({
        workbenchComponent: new JoiWorkbenchComponent({ workbenches: { listSummaries: async () => [] } }),
        components: [new JoiTaskComponent({
          driver: { handle: async (inputId) => {
            handled.push(inputId);
            database.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(inputId);
          } },
          gate: { hasReadySource: async () => true },
          inbox: new SqliteJoiTaskReader({
            database: wrapper,
            failTurn: (inputId, turnId) => inboxRepository.failTurn(inputId, turnId),
            park: async (inputId, failure) => { await inboxRepository.park(inputId, failure); },
          }),
        })],
        createChild: (workbenchId) => new WorkbenchActor({ workbenchId }),
      })],
    });

    await tree.tick(new Date(NOW));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handled).toEqual(["input_a"]);
    const orphan = database.prepare("SELECT status FROM joi_turns WHERE turn_id = 'turn_old'").get() as { status: string };
    expect(orphan.status).toBe("FAILED");
    const repended = database.prepare("SELECT status FROM joi_inbox_messages WHERE input_id = 'input_old'").get() as { status: string };
    expect(repended.status).toBe("PENDING");

    await tree.tick(new Date(NOW));
    expect(handled).toEqual(["input_a"]);
    await tree.tick(new Date(Date.parse(NOW)+30_000));
    expect(handled).toEqual(["input_a", "input_old"]);
  });

  it("consumes a harness review input through the same serial slot it was posted into", async () => {
    const database = makeDatabase();
    const wrapper = { transaction: <T,>(operation: (connection: DatabaseSync) => T): T => operation(database) };
    const inboxRepository = new SqliteJoiInboxRepository(wrapper);
    insertInput(database, "input_goal", "PENDING", NOW);

    const digest: HarnessReviewDigest = {
      workbenchId: "workbench_h",
      goalInputId: "input_goal",
      resultRevision: 1,
    };
    let digestPending = true;
    const handled: string[] = [];
    const tree = new ActorTree({
      clock: { now: () => new Date(NOW) },
      roots: [new JoiActor({
        workbenchComponent: new JoiWorkbenchComponent({ workbenches: { listSummaries: async () => [] } }),
        components: [
          new JoiTaskComponent({
            driver: {
              handle: async (inputId) => {
                handled.push(inputId);
                // Mirror the coordinator: a handled input leaves PENDING.
                database.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(inputId);
              },
            },
            gate: { hasReadySource: async () => true },
            inbox: new SqliteJoiTaskReader({
              database: wrapper,
              failTurn: (inputId, turnId) => inboxRepository.failTurn(inputId, turnId),
              park: async (inputId, failure) => { await inboxRepository.park(inputId, failure); },
            }),
          }),
          new JoiHarnessComponent({
            reviewEnabled: true,
            scan: {
              listFeedbackTargets: async () => [],
              listGoalsWithoutMap: async () => [],
              listReviewDigests: async () => (digestPending ? [digest] : []),
              listReviewRecoveries: async () => [],
              listTrivialMapCandidates: async () => [],
              loadGoalProjections: async () => [],
            },
            writer: {
              clearTrivialMap: async () => false,
              createMap: async () => false,
              enqueueReview: async (input) => {
                digestPending = false;
                const inputId = `joi_harness_review:goal:${input.digest.goalInputId}:r${String(input.digest.resultRevision)}`;
                database.prepare(`INSERT OR IGNORE INTO joi_inbox_messages
                  (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
                  VALUES (?, ?, 'review', 'PENDING', ?, ?, ?)`)
                  .run(inputId, `key_${inputId}`, input.digest.workbenchId, input.now, input.now);
                return inputId;
              },
              recordCompletionFeedback: async () => false,
              reconcileReview: async () => null,
              synchronizeWorkPaths: async () => ({ closed: 0, created: 0 }),
            },
          }),
        ],
        createChild: (workbenchId) => new WorkbenchActor({ workbenchId }),
      })],
    });

    await tree.tick(new Date(NOW));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handled).toEqual(["input_goal"]);
    // Second pass: the slot is free again and the posted review row is the only PENDING left.
    await tree.tick(new Date(NOW));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handled).toEqual(["input_goal", "joi_harness_review:goal:input_goal:r1"]);
  });

  it("closes the routes a finished review left open, in the tick that finds them", async () => {
    const database = makeDatabase();
    const wrapper = { transaction: <T,>(operation: (connection: DatabaseSync) => T): T => operation(database) };
    const inboxRepository = new SqliteJoiInboxRepository(wrapper);
    insertInput(database, "input_goal", "PENDING", NOW);

    const closed: string[] = [];
    const tree = new ActorTree({
      clock: { now: () => new Date(NOW) },
      roots: [new JoiActor({
        workbenchComponent: new JoiWorkbenchComponent({ workbenches: { listSummaries: async () => [] } }),
        components: [
          new JoiTaskComponent({
            driver: { handle: async () => undefined },
            gate: { hasReadySource: async () => true },
            inbox: new SqliteJoiTaskReader({
              database: wrapper,
              failTurn: (inputId, turnId) => inboxRepository.failTurn(inputId, turnId),
              park: async (inputId, failure) => { await inboxRepository.park(inputId, failure); },
            }),
          }),
          new JoiHarnessComponent({
            reviewEnabled: true,
            scan: {
              listFeedbackTargets: async () => [],
              listFinishedGoalsWithOpenPaths: async () => [
                { goalInputId: "input_finished", openPaths: 2, workbenchId: "workbench_h" },
              ],
              listGoalsWithoutMap: async () => [],
              listReviewDigests: async () => [],
              listReviewRecoveries: async () => [],
              listTrivialMapCandidates: async () => [],
              loadGoalProjections: async () => [],
            },
            writer: {
              clearTrivialMap: async () => false,
              closeFinishedGoalPaths: async (input) => {
                closed.push(input.seed.goalInputId);
                return input.seed.openPaths;
              },
              createMap: async () => false,
              enqueueReview: async () => null,
              reconcileReview: async () => null,
              recordCompletionFeedback: async () => false,
              synchronizeWorkPaths: async () => ({ closed: 0, created: 0 }),
            },
          }),
        ],
        createChild: (workbenchId) => new WorkbenchActor({ workbenchId }),
      })],
    });

    await tree.tick(new Date(NOW));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Wired into the tick ahead of the review scan, so the routes are gone by the time the
    // close-out predicates are read in the same pass.
    expect(closed).toEqual(["input_finished"]);
  });

  it("reconciles a stale review from the root actor tick exactly once", async () => {
    const database = makeDatabase();
    const wrapper = { transaction: <T,>(operation: (connection: DatabaseSync) => T): T => operation(database) };
    const candidate: HarnessReviewRecoveryCandidate = {
      action: "REQUEUE",
      digest: {
        workbenchId: "workbench_h",
        goalInputId: "input_goal",
        resultRevision: 1,
      },
      reasonCode: "review_turn_failed_without_side_effect",
    };
    let pending = true;
    let reconciled = 0;
    const tree = new ActorTree({
      clock: { now: () => new Date(NOW) },
      roots: [new JoiActor({
        workbenchComponent: new JoiWorkbenchComponent({ workbenches: { listSummaries: async () => [] } }),
        components: [
          new JoiTaskComponent({
            driver: { handle: async () => undefined },
            gate: { hasReadySource: async () => true },
            inbox: new SqliteJoiTaskReader({
              database: wrapper,
              failTurn: async () => undefined,
              park: async () => undefined,
            }),
          }),
          new JoiHarnessComponent({
            reviewEnabled: true,
            scan: {
              listFeedbackTargets: async () => [],
              listGoalsWithoutMap: async () => [],
              listReviewDigests: async () => [],
              listReviewRecoveries: async () => pending ? [candidate] : [],
              listTrivialMapCandidates: async () => [],
              loadGoalProjections: async () => [],
            },
            writer: {
              clearTrivialMap: async () => false,
              createMap: async () => false,
              enqueueReview: async () => null,
              reconcileReview: async () => {
                pending = false;
                reconciled += 1;
                return { action: "REQUEUED" as const, inputId: "joi_harness_review:goal:input_goal:r1" };
              },
              recordCompletionFeedback: async () => false,
              synchronizeWorkPaths: async () => ({ closed: 0, created: 0 }),
            },
          }),
        ],
        createChild: (workbenchId) => new WorkbenchActor({ workbenchId }),
      })],
    });

    await tree.tick(new Date(NOW));
    await tree.tick(new Date(new Date(NOW).getTime() + 10_000));
    expect(reconciled).toBe(1);
  });
});
