import { DatabaseSync } from "node:sqlite";

import { SqliteWorkbenchAgentScan } from "../../src/main/infrastructure/persistence/sqlite-workbench-agent-scan";
import { SqliteWorkbenchAttentionReconciler } from "../../src/main/infrastructure/persistence/sqlite-workbench-attention-reconciler";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository";

const NOW = "2026-08-05T10:00:00.000Z";

function makeDatabase(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE work_items (work_id TEXT PRIMARY KEY, workbench_id TEXT, input_id TEXT, title TEXT, status TEXT);
    CREATE TABLE work_results (result_id TEXT PRIMARY KEY, run_id TEXT, work_id TEXT, workbench_id TEXT,
      status TEXT, summary TEXT, is_authoritative INTEGER, is_late INTEGER, instance_id TEXT, created_at TEXT);
    CREATE TABLE work_result_verifications (result_id TEXT PRIMARY KEY, status TEXT, reason_code TEXT, created_at TEXT);
    CREATE TABLE partner_result_events (event_id TEXT PRIMARY KEY, run_id TEXT, status TEXT);
    CREATE TABLE partner_runs (run_id TEXT PRIMARY KEY, workbench_id TEXT, work_id TEXT, status TEXT, kind TEXT,
      action_id TEXT, partner_revision_id TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE partner_revisions (partner_revision_id TEXT PRIMARY KEY, partner_id TEXT);
    CREATE TABLE partners (partner_id TEXT PRIMARY KEY);
    CREATE TABLE dispatch_attempts (dispatch_attempt_id TEXT PRIMARY KEY, work_id TEXT,
      partner_revision_id TEXT, status TEXT);
    CREATE TABLE partner_instances (instance_id TEXT PRIMARY KEY, workbench_id TEXT, partner_id TEXT, status TEXT);
    CREATE TABLE workbench_agent_sessions (agent_id TEXT PRIMARY KEY, workbench_id TEXT, partner_id TEXT, dismissed_at TEXT);
    CREATE TABLE joi_inbox_messages (input_id TEXT PRIMARY KEY, idempotency_key TEXT, body TEXT, status TEXT,
      workbench_id TEXT, created_at TEXT, updated_at TEXT, canceled_at TEXT, dismissed_at TEXT, reopened_at TEXT,
      failed_at TEXT, clarification_prompt TEXT, clarification_reason_code TEXT, goal_input_id TEXT, result_revision INTEGER, requirements_revision INTEGER);
    CREATE TABLE joi_turns (turn_id TEXT PRIMARY KEY, input_id TEXT, status TEXT);
    CREATE TABLE joi_goal_result_sets (original_input_id TEXT PRIMARY KEY, revision INTEGER,
      synthesized_revision INTEGER, synthetic_input_id TEXT, updated_at TEXT, synthesized_requirements_revision INTEGER);
    CREATE TABLE joi_goal_outcomes (input_id TEXT PRIMARY KEY, result_revision INTEGER, requirements_revision INTEGER,
      disposition TEXT, completed_at TEXT, completion_summary TEXT, updated_at TEXT);
    CREATE TABLE joi_goal_requirements(goal_input_id TEXT PRIMARY KEY, workbench_id TEXT, revision INTEGER, processed_source_revision INTEGER);
    CREATE TABLE joi_goal_requirement_snapshots(goal_input_id TEXT, revision INTEGER, requirements_json TEXT);
    CREATE TABLE joi_goal_requirement_sources(goal_input_id TEXT, source_revision INTEGER, kind TEXT, body TEXT, read_offset INTEGER, body_chars INTEGER, source_key TEXT);
    CREATE TABLE joi_goal_result_members (original_input_id TEXT, event_id TEXT, revision INTEGER,
      PRIMARY KEY (original_input_id, event_id));
    CREATE TABLE joi_goal_interjections (goal_input_id TEXT NOT NULL, reviewed_at TEXT, accepted_epoch INTEGER, on_resume INTEGER);
    CREATE TABLE joi_goal_liveness (goal_input_id TEXT PRIMARY KEY, epoch INTEGER, next_check_at TEXT,
      user_paused INTEGER, paused_reason TEXT, check_version INTEGER);
    CREATE TABLE joi_goal_execution_gates (goal_input_id TEXT PRIMARY KEY, status TEXT NOT NULL,reason_code TEXT,resume_input_id TEXT,updated_at TEXT);
    CREATE TABLE workbench_change_requests (request_id TEXT PRIMARY KEY, kind TEXT, source_workbench_id TEXT,
      target_workbench_id TEXT, reason TEXT, turn_id TEXT, status TEXT, created_at TEXT, decided_at TEXT);
    CREATE TABLE invocations (invocation_id TEXT PRIMARY KEY, message_id TEXT);
    CREATE TABLE joi_user_action_requests (action_id TEXT PRIMARY KEY, input_id TEXT, work_id TEXT, run_id TEXT,
      kind TEXT, status TEXT, reason_code TEXT, prompt TEXT, decision TEXT, created_at TEXT, updated_at TEXT,
      resolved_at TEXT, applied_at TEXT);
    CREATE TABLE user_questions (question_id TEXT PRIMARY KEY,scope_kind TEXT,scope_id TEXT,status TEXT,delivery TEXT);
    CREATE UNIQUE INDEX idx_test_user_action_open ON joi_user_action_requests(input_id) WHERE status = 'OPEN';
  `);
  return database;
}

function seed(database: DatabaseSync): void {
  database.prepare("INSERT INTO partners VALUES ('partner_1'), ('partner_2')").run();
  database.prepare("INSERT INTO partner_revisions VALUES ('rev_1', 'partner_1'), ('rev_2', 'partner_2')").run();
  database.prepare("INSERT INTO work_items VALUES ('work_1', 'workbench_1', 'input_goal', 'create file', 'COMPLETED')").run();
  database.prepare("INSERT INTO partner_runs VALUES ('run_1', 'workbench_1', 'work_1', 'COMPLETED', 'LOCAL_PI', 'action_1', 'rev_1', ?, ?)").run(NOW, NOW);
  database.prepare(`INSERT INTO work_results VALUES
    ('work_result:run_1:COMPLETED', 'run_1', 'work_1', 'workbench_1', 'COMPLETED', 'done', 1, 0, 'inst_1', ?)`).run(NOW);
  database.prepare("INSERT INTO partner_result_events VALUES ('partner_result:run_1:COMPLETED', 'run_1', 'COMPLETED')").run();
  database.prepare("INSERT INTO dispatch_attempts VALUES ('attempt_1', 'work_1', 'rev_2', 'PENDING')").run();
  database.prepare("INSERT INTO partner_instances VALUES ('inst_1', 'workbench_1', 'partner_1', 'IDLE')").run();
  database.prepare("INSERT INTO workbench_agent_sessions VALUES ('agent_1', 'workbench_1', 'partner_1', NULL)").run();
  database.prepare(`INSERT INTO joi_inbox_messages
    (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
    VALUES ('input_goal', 'key_goal', 'original goal', 'CONSUMED', 'workbench_1', ?, ?)`).run(NOW, NOW);
  database.prepare(`INSERT INTO joi_inbox_messages
    (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at, clarification_prompt, clarification_reason_code)
    VALUES ('input_c', 'key_c', 'question', 'CLARIFICATION_REQUIRED', 'workbench_1', ?, ?, 'which one?', 'question_required')`).run(NOW, NOW);
  database.prepare(`INSERT INTO workbench_change_requests VALUES
    ('req_1', 'ARCHIVE', 'workbench_1', NULL, 'stale', 'turn_1', 'PENDING', ?, NULL)`).run(NOW);
}

describe("SqliteWorkbenchAgentScan traversal sources", () => {
  it("discovers unsynthesized authoritative results and stops after enqueue", async () => {
    const database = makeDatabase();
    seed(database);
    const wrapper = { transaction: <T,>(operation: (connection: DatabaseSync) => T): T => operation(database) };
    const scan = new SqliteWorkbenchAgentScan(wrapper);

    const results = await scan.listUnsynthesizedResults("workbench_1");
    expect(results).toEqual([{
      workbenchId: "workbench_1",
      eventId: "partner_result:run_1:COMPLETED",
      partnerId: "partner_1",
      resultId: "work_result:run_1:COMPLETED",
      sessionDataSource: "partner_instance_messages:inst_1",
      status: "COMPLETED",
      summary: "done",
      title: "create file",
      workId: "work_1",
    }]);

    const inbox = new SqliteJoiInboxRepository(wrapper);
    const inputId = await inbox.enqueuePartnerResult({
      workbenchId: "workbench_1",
      eventId: results[0]?.eventId ?? "",
      resultId: results[0]?.resultId ?? "",
      status: "COMPLETED",
      summary: "done",
      workId: "work_1",
    });
    expect(inputId).toBe("joi_result_input:goal:input_goal");

    await expect(scan.listUnsynthesizedResults("workbench_1")).resolves.toEqual([]);
  });

  it("withholds a paused goal's result, then offers it again once the gate opens", async () => {
    const database = makeDatabase();
    seed(database);
    database.prepare("INSERT INTO joi_goal_execution_gates(goal_input_id,status) VALUES ('input_goal', 'WAITING_INPUT')").run();
    const scan = new SqliteWorkbenchAgentScan({ transaction: (op) => op(database) });

    // The store declines to admit a paused goal's result on purpose and leaves it unclaimed for a
    // later tick. A scan that offered it anyway would offer it on every tick forever, which is how
    // one paused goal re-enqueued the same result thousands of times.
    await expect(scan.listUnsynthesizedResults("workbench_1")).resolves.toEqual([]);

    database.prepare("UPDATE joi_goal_execution_gates SET status = 'OPEN' WHERE goal_input_id = 'input_goal'").run();
    await expect(scan.listUnsynthesizedResults("workbench_1")).resolves.toHaveLength(1);
  });

  it("unions partner keys from attempts, instances and sessions", async () => {
    const database = makeDatabase();
    seed(database);
    const scan = new SqliteWorkbenchAgentScan({ transaction: (op) => op(database) });
    await expect(scan.listPartnerKeys("workbench_1")).resolves.toEqual([
      { partnerId: "partner_1" },
      { partnerId: "partner_2" },
    ]);
  });

  it("keeps completed conversation history without retaining its scheduling actor", async () => {
    const database = makeDatabase();
    seed(database);
    database.exec("UPDATE dispatch_attempts SET status = 'COMPLETED'; UPDATE partner_instances SET status = 'DISPOSED'");
    const scan = new SqliteWorkbenchAgentScan({ transaction: (op) => op(database) });

    await expect(scan.listPartnerKeys("workbench_1")).resolves.toEqual([]);
    expect(database.prepare("SELECT COUNT(*) AS n FROM workbench_agent_sessions WHERE dismissed_at IS NULL").get())
      .toEqual({ n: 1 });
    database.close();
  });

  it("retains pending dispatch, resident idle and running recovery independently of history", async () => {
    const database = makeDatabase();
    seed(database);
    database.exec("UPDATE partner_instances SET status = 'DISPOSED'; DELETE FROM workbench_agent_sessions");
    const scan = new SqliteWorkbenchAgentScan({ transaction: (op) => op(database) });
    await expect(scan.listPartnerKeys("workbench_1")).resolves.toEqual([{ partnerId: "partner_2" }]);
    database.exec("UPDATE dispatch_attempts SET status = 'COMPLETED'; UPDATE partner_runs SET status = 'RUNNING'");
    await expect(scan.listPartnerKeys("workbench_1")).resolves.toEqual([{ partnerId: "partner_1" }]);
    database.exec("UPDATE partner_runs SET status = 'COMPLETED'; UPDATE partner_instances SET status = 'IDLE'");
    await expect(scan.listPartnerKeys("workbench_1")).resolves.toEqual([{ partnerId: "partner_1" }]);
    database.close();
  });

  it("repairs a waiting run that has no durable user action", async () => {
    const database = makeDatabase();
    seed(database);
    database.prepare("INSERT INTO work_items VALUES ('work_2', 'workbench_1', 'input_goal', 'waiting', 'WAITING')").run();
    database.prepare("INSERT INTO partner_runs VALUES ('run_2', 'workbench_1', 'work_2', 'WAITING_INPUT', 'LOCAL_PI', 'action_2', 'rev_1', ?, ?)").run(NOW, NOW);
    const reconciler = new SqliteWorkbenchAttentionReconciler({ transaction: (op) => op(database) });
    await expect(reconciler.reconcile({
      prompt: "点击继续原工作。", reasonCode: "partner_waiting_recovery_required", workbenchId: "workbench_1",
    })).resolves.toBe(1);
    expect(database.prepare("SELECT kind, status, reason_code FROM joi_user_action_requests WHERE input_id = 'input_goal'").get())
      .toEqual({ kind: "RECOVERY_DECISION", reason_code: "partner_waiting_recovery_required", status: "OPEN" });
    expect(database.prepare("SELECT status, clarification_reason_code FROM joi_inbox_messages WHERE input_id = 'input_goal'").get())
      .toEqual({ clarification_reason_code: "partner_waiting_recovery_required", status: "CLARIFICATION_REQUIRED" });
  });

  it("does not fabricate a user authorization action from a remote WAITING_AUTH status", async () => {
    const database = makeDatabase();
    seed(database);
    database.prepare("INSERT INTO work_items VALUES ('work_auth', 'workbench_1', 'input_goal', 'auth', 'WAITING')").run();
    database.prepare("INSERT INTO partner_runs VALUES ('run_auth', 'workbench_1', 'work_auth', 'WAITING_AUTH', 'A2A', 'action_auth', 'rev_1', ?, ?)").run(NOW, NOW);
    const reconciler = new SqliteWorkbenchAttentionReconciler({ transaction: (op) => op(database) });

    await expect(reconciler.reconcile({
      prompt: "点击继续原工作。", reasonCode: "partner_waiting_recovery_required", workbenchId: "workbench_1",
    })).resolves.toBe(0);
    expect(database.prepare("SELECT 1 FROM joi_user_action_requests WHERE input_id='input_goal'").get()).toBeUndefined();
    expect(database.prepare("SELECT status FROM partner_runs WHERE run_id='run_auth'").get()).toMatchObject({status:"WAITING_AUTH"});
    expect(database.prepare("SELECT status FROM work_items WHERE work_id='work_auth'").get()).toMatchObject({status:"WAITING"});
    database.close();
  });
  it("retires a legacy authorization prompt without authenticating or replaying the waiting run",async()=>{
    const database=makeDatabase();
    seed(database);
    database.prepare("INSERT INTO work_items VALUES ('work_auth','workbench_1','input_goal','auth','WAITING')").run();
    database.prepare("INSERT INTO partner_runs VALUES ('run_auth','workbench_1','work_auth','WAITING_AUTH','A2A','action_auth','rev_1',?,?)").run(NOW,NOW);
    database.exec("UPDATE joi_inbox_messages SET status='CLARIFICATION_REQUIRED',clarification_reason_code='partner_auth_required' WHERE input_id='input_goal'");
    database.prepare(`INSERT INTO joi_user_action_requests(action_id,input_id,work_id,run_id,kind,status,reason_code,prompt,created_at,updated_at)
      VALUES ('auth-action','input_goal','work_auth','run_auth','RECOVERY_DECISION','OPEN','partner_auth_required','Legacy resume prompt',?,?)`).run(NOW,NOW);
    database.prepare("INSERT INTO joi_goal_execution_gates VALUES ('input_goal','WAITING_INPUT','partner_auth_required',NULL,?)").run(NOW);
    const reconciler=new SqliteWorkbenchAttentionReconciler({transaction:op=>op(database)});
    await expect(reconciler.reconcile({prompt:"Resume",reasonCode:"partner_waiting_recovery_required",workbenchId:"workbench_1"})).resolves.toBe(1);
    expect(database.prepare("SELECT status FROM joi_user_action_requests WHERE action_id='auth-action'").get()?.status).toBe("CANCELED");
    expect(database.prepare("SELECT status FROM joi_goal_execution_gates WHERE goal_input_id='input_goal'").get()?.status).toBe("OPEN");
    expect(database.prepare("SELECT status FROM partner_runs WHERE run_id='run_auth'").get()?.status).toBe("WAITING_AUTH");
    expect(database.prepare("SELECT status FROM work_items WHERE work_id='work_auth'").get()?.status).toBe("WAITING");
    expect(database.prepare("SELECT status FROM joi_inbox_messages WHERE input_id='input_goal'").get()?.status).toBe("CONSUMED");
    database.close();
  });
});
