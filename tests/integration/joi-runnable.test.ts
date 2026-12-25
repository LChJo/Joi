import { DatabaseSync } from "node:sqlite";

import { SqliteEvolutionStore } from "../../src/main/infrastructure/persistence/sqlite-evolution-store";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader";

describe("foreground runnable facts and evolution idle", () => {
  let connection: DatabaseSync;
  let store: SqliteEvolutionStore;
  let reader: SqliteJoiTaskReader;
  beforeEach(() => {
    connection = new DatabaseSync(":memory:");
    connection.exec(`
      CREATE TABLE workbenches (workbench_id TEXT PRIMARY KEY, status TEXT);
      CREATE TABLE joi_inbox_messages (input_id TEXT PRIMARY KEY, status TEXT, workbench_id TEXT,
        goal_input_id TEXT, result_revision INTEGER, requirements_revision INTEGER, canceled_at TEXT, dismissed_at TEXT, failed_at TEXT, created_at TEXT, reopened_at TEXT,
        turn_failure_count INTEGER NOT NULL DEFAULT 0,turn_failed_at TEXT,turn_failure_reason_code TEXT,
        turn_retry_at TEXT,session_generation INTEGER NOT NULL DEFAULT 0,turn_retry_epoch INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE joi_goal_interjections (goal_input_id TEXT NOT NULL, reviewed_at TEXT);
    CREATE TABLE joi_goal_execution_gates (goal_input_id TEXT, status TEXT, resume_input_id TEXT, answered_at TEXT);
      CREATE TABLE joi_goal_result_sets (original_input_id TEXT PRIMARY KEY, revision INTEGER, synthetic_input_id TEXT);
      CREATE TABLE joi_goal_requirements (goal_input_id TEXT PRIMARY KEY, revision INTEGER);
      CREATE TABLE partner_result_events (work_id TEXT, run_id TEXT, status TEXT, event_id TEXT PRIMARY KEY);
      CREATE TABLE work_results (run_id TEXT, status TEXT, is_authoritative INTEGER, is_late INTEGER);
      CREATE TABLE joi_goal_result_members (event_id TEXT PRIMARY KEY);
      CREATE TABLE joi_user_action_requests (action_id TEXT, input_id TEXT, work_id TEXT, status TEXT);
      CREATE TABLE joi_turns (turn_id TEXT, input_id TEXT, status TEXT);
      CREATE TABLE joi_goal_liveness (goal_input_id TEXT PRIMARY KEY, epoch INTEGER, paused_reason TEXT, user_paused INTEGER);
      CREATE TABLE joi_goal_intents (input_id TEXT PRIMARY KEY, goal_input_id TEXT, epoch INTEGER);
      CREATE TABLE joi_main_turn_supervision (goal_input_id TEXT, state TEXT);
      CREATE TABLE joi_turn_finalizations (goal_input_id TEXT, status TEXT);
      CREATE TABLE work_items (work_id TEXT, input_id TEXT, workbench_id TEXT, status TEXT);
      INSERT INTO workbenches VALUES ('bench','ACTIVE');
      INSERT INTO joi_inbox_messages(input_id,status,workbench_id,created_at) VALUES ('goal','CONSUMED','bench','0');
      INSERT INTO joi_inbox_messages(input_id,status,workbench_id,goal_input_id,created_at) VALUES ('child','PENDING','bench','goal','1');
    `);
    const database = { transaction: <T>(operation: (db: DatabaseSync) => T) => operation(connection) };
    store = new SqliteEvolutionStore(database);
    reader = new SqliteJoiTaskReader({ database, failTurn: () => Promise.resolve(), park: () => Promise.resolve(),
      background: { pending: () => [{ inputId: "evolution:test", createdAt: "2" }], canceled: () => false } });
  });
  afterEach(() => connection.close());

  it.each(["canceled_at", "dismissed_at", "failed_at"])("excludes children of a goal with %s from both scheduling decisions", async (column) => {
    connection.exec(`UPDATE joi_inbox_messages SET ${column} = 'now' WHERE input_id = 'goal'`);
    expect(await reader.listPendingInputs()).toEqual([{ inputId: "evolution:test", createdAt: "2" }]);
    expect(store.idle()).toBe(true);
  });
  it("gives a valid foreground child priority over background work", async () => {
    expect(await reader.listPendingInputs()).toEqual([{ inputId: "child", goalInputId: "goal", createdAt: "1", requiresModelSource: true,
      retryState:{failureCount:0,sessionGeneration:0,epoch:0,queued:true} }]);
    expect(store.idle()).toBe(false);
  });
  it("includes bound syntheses even when the older ordinary queue exceeds its scan window", async () => {
    connection.exec(`WITH RECURSIVE backlog(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM backlog WHERE n<51)
      INSERT INTO joi_inbox_messages(input_id,status,workbench_id,created_at)
      SELECT 'ordinary-' || n,'PENDING','bench','1' FROM backlog;
      INSERT INTO joi_inbox_messages(input_id,status,workbench_id,goal_input_id,result_revision,created_at)
      VALUES ('joi_result_input:goal:goal','PENDING','bench','goal',1,'2');`);
    const pending = await reader.listPendingInputs();
    expect(pending).toHaveLength(51);
    expect(pending.at(-1)).toMatchObject({ inputId: "joi_result_input:goal:goal", goalInputId: "goal", synthesis: true });
  });
  it("holds synthesis while Work is active and schedules only the current snapshot after Work settles", async () => {
    connection.exec(`INSERT INTO work_items VALUES ('work','goal','bench','READY');
      INSERT INTO joi_goal_result_sets VALUES ('goal',2,'joi_result_input:goal:goal:r2:q0');
      INSERT INTO joi_inbox_messages(input_id,status,workbench_id,goal_input_id,result_revision,created_at)
      VALUES ('joi_result_input:goal:goal:r1:q0','PENDING','bench','goal',1,'2'),
        ('joi_result_input:goal:goal:r2:q0','PENDING','bench','goal',2,'3');`);
    expect((await reader.listPendingInputs()).map(row => row.inputId)).toEqual(["child"]);
    connection.exec(`UPDATE work_items SET status = 'COMPLETED';
      INSERT INTO partner_result_events VALUES ('work','run','COMPLETED','latest');
      INSERT INTO work_results VALUES ('run','COMPLETED',1,0);`);
    expect((await reader.listPendingInputs()).map(row => row.inputId)).toEqual(["child"]);
    connection.exec("INSERT INTO joi_goal_result_members VALUES ('latest')");
    expect((await reader.listPendingInputs()).map(row => row.inputId)).toEqual(["child", "joi_result_input:goal:goal:r2:q0"]);
  });
  it("excludes archived workbench inputs and queued Work", async () => {
    connection.exec("INSERT INTO work_items VALUES ('work','goal','bench','READY'); UPDATE workbenches SET status = 'ARCHIVED'");
    expect(await reader.listPendingInputs()).toEqual([{ inputId: "evolution:test", createdAt: "2" }]);
    expect(store.idle()).toBe(true);
  });
  it("excludes a canceled input even when its goal remains open", async () => {
    connection.exec("UPDATE joi_inbox_messages SET canceled_at = 'now' WHERE input_id = 'child'");
    expect(await reader.listPendingInputs()).toEqual([{ inputId: "evolution:test", createdAt: "2" }]);
    expect(store.idle()).toBe(true);
  });
  it.each(["WAITING_INPUT", "REVIEWING"])("treats %s gates consistently and leaves the designated review runnable", async (status) => {
    connection.prepare("INSERT INTO joi_goal_execution_gates VALUES ('goal',?,'review',NULL)").run(status);
    expect(await reader.listPendingInputs()).toEqual([{ inputId: "evolution:test", createdAt: "2" }]);
    expect(store.idle()).toBe(true);
    if (status === "REVIEWING") {
      connection.exec("UPDATE joi_goal_execution_gates SET resume_input_id = 'child'");
      expect((await reader.listPendingInputs())[0]?.inputId).toBe("child");
      expect(store.idle()).toBe(false);
    }
  });
  it("blocks a reviewing gate without a designated resume input", async () => {
    connection.exec("INSERT INTO joi_goal_execution_gates VALUES ('goal','REVIEWING',NULL,NULL)");
    expect(await reader.listPendingInputs()).toEqual([{ inputId: "evolution:test", createdAt: "2" }]);
    expect(store.idle()).toBe(true);
  });
  it("allows unassigned foreground inputs to run", async () => {
    connection.exec("UPDATE joi_inbox_messages SET workbench_id = NULL WHERE input_id = 'child'");
    expect((await reader.listPendingInputs())[0]?.inputId).toBe("child");
    expect(store.idle()).toBe(false);
  });
  it.each(["PLANNED", "READY", "RUNNING", "WAITING"])("keeps %s Work ahead of evolution", (status) => {
    connection.exec("UPDATE joi_inbox_messages SET status = 'CONSUMED'");
    connection.prepare("INSERT INTO work_items VALUES ('work','goal','bench',?)").run(status);
    expect(store.idle()).toBe(false);
  });
  it.each(["PLANNED", "READY"])("lets %s Work behind a user-input gate yield to evolution", (status) => {
    connection.exec("UPDATE joi_inbox_messages SET status = 'CONSUMED'; INSERT INTO joi_goal_execution_gates VALUES ('goal','WAITING_INPUT',NULL,NULL)");
    connection.prepare("INSERT INTO work_items VALUES ('work','goal','bench',?)").run(status);
    expect(store.idle()).toBe(true);
    connection.exec("UPDATE joi_goal_execution_gates SET status = 'OPEN'");
    expect(store.idle()).toBe(false);
  });
  it("lets explicit user waits yield, but preserves unknown waits and resolved actions", () => {
    connection.exec(`UPDATE joi_inbox_messages SET status = 'CONSUMED';
      INSERT INTO work_items VALUES ('work','goal','bench','WAITING');
      INSERT INTO joi_user_action_requests VALUES ('action','goal','other-work','OPEN');`);
    expect(store.idle()).toBe(false);
    connection.exec("UPDATE joi_user_action_requests SET work_id = 'work'");
    expect(store.idle()).toBe(true);
    connection.exec("UPDATE joi_user_action_requests SET status = 'RESOLVED'");
    expect(store.idle()).toBe(false);
  });
  it("keeps an in-flight turn ahead of evolution even when its input is canceled", () => {
    connection.exec(`UPDATE joi_inbox_messages SET canceled_at = 'now';
      INSERT INTO joi_turns VALUES ('turn','child','RUNNING')`);
    expect(store.idle()).toBe(false);
  });
  it("does not ignore running Work when its goal is canceled", () => {
    connection.exec(`UPDATE joi_inbox_messages SET canceled_at = 'now';
      INSERT INTO work_items VALUES ('work','goal','bench','RUNNING')`);
    expect(store.idle()).toBe(false);
  });
});
