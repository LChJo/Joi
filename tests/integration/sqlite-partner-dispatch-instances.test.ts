/* eslint-disable @typescript-eslint/require-await */
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { PartnerInstanceManager } from "../../src/main/application/partners/partner-instance-manager.js";
import { WorkbenchContextAssembler } from "../../src/main/application/joi/workbench-context-assembler.js";
import { PartnerRegistryService } from "../../src/main/application/partners/partner-registry-service.js";
import { SqlitePartnerDispatchClaims, SqlitePartnerDispatchDelivery } from "../../src/main/infrastructure/a2a/partner-dispatch-delivery-adapter.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteWorkbenchAgentScan } from "../../src/main/infrastructure/persistence/sqlite-workbench-agent-scan.js";
import { SqlitePartnerInstanceRepository } from "../../src/main/infrastructure/persistence/sqlite-partner-instance-repository.js";
import { SqlitePartnerRegistryRepository } from "../../src/main/infrastructure/persistence/sqlite-partner-registry-repository.js";
import { SqliteWorkbenchContextRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-context-repository.js";
import { SqliteWorkbenchAgentRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-agent-repository.js";
import { SqliteWorkResultRepository } from "../../src/main/infrastructure/persistence/sqlite-work-result-repository.js";
import { SqliteWorkbenchManagementRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-management-repository.js";
import { createWorkResult } from "../../src/main/domain/work/work-result.js";
import { LegacyLifeStoreAdapter } from "../../src/main/infrastructure/persistence/legacy-life-store-adapter.js";
import type { RuntimeDatabase } from "../../src/main/infrastructure/persistence/runtime-database.js";
import { openRuntimeDatabaseFixture } from "../support/runtime-database-fixture.js";
import { TestClock, TestIds } from "../support/runtime-fixture.js";
import { wrapPartnerRunFailure } from "../../src/main/application/partners/partner-run-failure.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { SqliteWorkPlanRepository } from "../../src/main/infrastructure/persistence/sqlite-work-plan-repository.js";
import { SqliteWorkspaceLeaseManager } from "../../src/main/infrastructure/persistence/sqlite-workspace-lease-manager.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { goalInspectionTools } from "../../src/main/infrastructure/pi/joi-goal-inspection-tools.js";
import { LocalDispatchCapacityController } from "../../src/main/application/work/local-dispatch-capacity.js";

function seedDispatchFixture(database: RuntimeDatabase, partnerRevisionId: string): void {
  database.transaction((connection) => {
    connection.prepare(`INSERT INTO workbenches
      (workbench_id, name, persona_revision_id, persona_summary, scope_summary, project_label, memory_namespace_id, status, created_at, updated_at)
      VALUES ('workbench_1', 'A', 'persona_1', 'summary', 'scope', 'project', 'memory_namespace_1', 'ACTIVE', '2026-07-29T10:00:00.000Z', '2026-07-29T10:00:00.000Z')`).run();
    connection.prepare(`INSERT INTO joi_inbox_messages (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
      VALUES ('input_1', 'idem_1', 'body', 'ROUTED', 'workbench_1', '2026-07-29T10:00:00.000Z', '2026-07-29T10:00:00.000Z')`).run();
    connection.prepare(`INSERT INTO joi_turns (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
      VALUES ('turn_1', 'input_1', 'workbench_1', 'joi_session:workbench_1', 'RUNNING', '2026-07-29T10:00:00.000Z', '2026-07-29T10:00:00.000Z')`).run();
    connection.prepare(`INSERT INTO dispatch_plans (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
      VALUES ('plan_1', 'turn_1', '{}', '{}', '2026-07-29T10:00:00.000Z')`).run();
    connection.prepare(`INSERT INTO work_items (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
      VALUES ('work_1', 'workbench_1', 'input_1', 'the task', '{}', 'WRITE', 'READY', '2026-07-29T10:00:00.000Z', '2026-07-29T10:00:00.000Z')`).run();
    connection.prepare("INSERT INTO work_access_policies (work_id, access_mode) VALUES ('work_1', 'NONE')").run();
    connection.prepare(`INSERT INTO dispatch_attempts
      (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at)
      VALUES ('attempt_1', 'plan_1', 'work_1', ?, 1, 'action_1', 'PENDING', '2026-07-29T10:00:00.000Z', '2026-07-29T10:00:00.000Z')`).run(partnerRevisionId);
  });
}

async function openWithPartner() {
  const root = await mkdtemp(path.join(os.tmpdir(), "joi-dispatch-instances-"));
  const database = await openRuntimeDatabaseFixture(path.join(root, "runtime.sqlite"));
  const partners = new PartnerRegistryService({ clock: new TestClock(), ids: { next: (prefix) => `${prefix}_t${String(Math.random()).slice(2, 8)}` }, repository: new SqlitePartnerRegistryRepository(database) });
  const partner = await partners.add({ capabilities: [], displayName: "Local", kind: "local-pi", skills: [], tools: [] });
  seedDispatchFixture(database, partner.partnerRevisionId);
  await new SqlitePartnerInstanceRepository(database).create({
    workbenchId: "workbench_1", createdAt: "2026-07-29T10:00:00.000Z", engine: "pi-core", instanceId: "instance_9",
    partnerId: partner.partnerId, partnerRevisionId: partner.partnerRevisionId, sessionPolicy: "RESIDENT",
  });
  return { database, partner, root };
}

function makeHandler(
  database: RuntimeDatabase,
  instances: Pick<PartnerInstanceManager, "dispatch"> & Partial<Pick<PartnerInstanceManager, "validateCheckpoint" | "readSettledResult">>,
  diagnostics: { event: string; fields: Record<string, unknown> }[] = [],
  verifier?: { verify(input: unknown): Promise<{ reasonCode?: string; status: "FAILED" | "NOT_REQUIRED" | "PASSED" }> },
  publish: (event: unknown) => Promise<unknown> = async () => undefined,
  clock: TestClock = new TestClock(),
  leases: Pick<SqliteWorkspaceLeaseManager, "acquire" | "release" | "requestWrite" | "cancelWait"> = { acquire: async () => null, release: async () => undefined, requestWrite: async () => null, cancelWait: async () => undefined },
) {
  const contexts = new SqliteWorkbenchContextRepository(database);
  return new SqlitePartnerDispatchDelivery({
    agentConversations: new SqliteWorkbenchAgentRepository(database),
    clock,
    contextAssembler: new WorkbenchContextAssembler({ workbenches: new LegacyLifeStoreAdapter(database), clock: new TestClock(), ids: new TestIds(), projections: contexts, snapshots: contexts }),
    contexts,
    database,
    diagnostics: { emit: (event, fields) => { diagnostics.push({ event, fields }); } },
    gateway: { recover: async () => { throw new Error("gateway must not be used for LOCAL_PI"); }, startWithResult: async () => { throw new Error("gateway must not be used for LOCAL_PI"); } },
    instances,
    leases,
    partners: new SqlitePartnerRegistryRepository(database),
    publish,
    results: new SqliteWorkResultRepository(database),
    ...(verifier === undefined ? {} : { verifier }),
  });
}

const baseRecord = (payload: Record<string, unknown>) => ({
  attemptCount: 0,
  availableAt: "2026-07-29T10:00:00.000Z",
  createdAt: "2026-07-29T10:00:00.000Z",
  kind: "partner.dispatch",
  outboxId: "outbox_1",
  payload,
  status: "PENDING" as const,
});

describe("partner dispatch instance routing", () => {
  it("SUP-03: a stop quarantine survives expired leases and a new owner without replaying the orphan", async () => {
    const { database, root } = await openWithPartner();
    const clock = new TestClock();
    const leases = new SqliteWorkspaceLeaseManager({ database, clock });
    try {
      const handler = makeHandler(database, { dispatch: async () => { throw new Error("must not replay"); } }, [], undefined, async () => undefined, clock, leases);
      const prepared = await handler.prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "o", payloadJson: "{}" });
      if (prepared === "skipped_terminal") throw new Error("Expected prepared Work");
      const workspaceRef = "workbench_workspace:workbench_1";
      const lease = await leases.acquire({ workId: "work_1", workspaceRef, accessMode: "WRITE" });
      if (lease === null) throw new Error("Expected write lease");
      prepared.workspaceLease = lease;
      database.transaction(db => db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES ('other','workbench_1','input_1','Other','{}','WRITE','READY',?,?)`).run(clock.now().toISOString(),clock.now().toISOString()));
      await handler.superviseRun({ dispatchAttemptId: "attempt_1", state: "STOP_UNCONFIRMED", lastProgressAt: clock.now().toISOString(), lastActivityAt: clock.now().toISOString(),
        outputBytes: 0, stopRequestedAt: clock.now().toISOString(), now: clock.now().toISOString() });
      clock.advance(11 * 60_000);
      const nextOwner = new SqliteWorkspaceLeaseManager({ database, clock, owner: "new-process" });
      expect(await nextOwner.acquire({ workId: "other", workspaceRef, accessMode: "WRITE" })).toBeNull();
      await expect(handler.finalizeOrphan({ dispatchAttemptId: "attempt_1", instanceStatus: "DISPOSED", kind: "LOCAL_PI", runId: "partner_run:action_1" })).resolves.toBe("waiting");
      await handler.complete({ prepared, output: { kind: "terminal", status: "UNKNOWN", artifacts: [], body: "Stopped" } });
      expect(await nextOwner.acquire({ workId: "other", workspaceRef, accessMode: "WRITE" })).not.toBeNull();
    } finally { database.close(); await rm(root, { recursive: true, force: true }); }
  });
  it("SUP-03/05/06: persists stop supervision and exposes a goal blocker before final synthesis", async () => {
    const { database, root } = await openWithPartner();
    try {
      database.transaction(db => {
        db.prepare("UPDATE dispatch_attempts SET instance_id='instance_9' WHERE dispatch_attempt_id='attempt_1'").run();
        db.prepare(`INSERT INTO joi_harness_maps(goal_input_id,workbench_id,status,revision,reviewed_revision,created_at,updated_at)
          VALUES ('input_1','workbench_1','ACTIVE',1,0,'2026-07-29T10:00:00Z','2026-07-29T10:00:00Z')`).run();
      });
      const handler = makeHandler(database, { dispatch: async () => { throw new Error("must not replay"); } });
      const prepared = await handler.prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "o", payloadJson: "{}" });
      if (prepared === "skipped_terminal") throw new Error("Expected prepared Work");
      const observation = { dispatchAttemptId: "attempt_1", lastProgressAt: "2026-07-29T10:00:00.000Z", lastActivityAt: "2026-07-29T10:01:00.000Z",
        stopRequestedAt: "2026-07-29T10:01:00.000Z", outputBytes: 8192, toolName: "bash", toolStartedAt: "2026-07-29T10:00:00.000Z", reasonCode: "dispatch_watchdog_timed_out" };
      await handler.superviseRun({ ...observation, state: "STOP_UNCONFIRMED", now: "2026-07-29T10:01:31.000Z" });
      await handler.superviseRun({ ...observation, state: "RUNNING", now: "2026-07-29T10:01:00.000Z" });
      const page = await new SqliteWorkbenchAgentRepository(database).listAgents({ workbenchId: "workbench_1", goalId: "input_1", limit: 20 });
      expect(page.items.find(item => item.agentId === "instance_9")?.supervision).toMatchObject({ state: "STOP_UNCONFIRMED", outputBytes: 8192, toolName: "bash" });
      const goal = await new SqliteJoiHomeFeedRepository(database).loadGoalDetail("input_1", {});
      expect(goal?.harness?.progress).toMatchObject({ state: "RECOVERING", recoveryBlock: { workId: "work_1", reason: "STOP_UNCONFIRMED" } });
      expect(JSON.stringify(goal?.harness?.progress)).not.toContain("command");
      const capacity=new LocalDispatchCapacityController({ global: 2,perPartner: 1 });
      const tools=goalInspectionTools({ store: new SqliteGoalLivenessStore(database,capacity),goalInputId: "input_1",workbenchId: "workbench_1" });
      const inspect=tools.find(tool => tool.name==="work_inspect_goal");
      if (inspect===undefined) throw new Error("Missing goal inspection tool");
      const read=async () => JSON.parse((await inspect.execute("inspect",{})).content.filter(item => item.type==='text').map(item => item.text).join('')) as {
        items: { workId: string; supervision: { state: string; outputBytes: number }; failure?: { sideEffectState: string } }[];
        lifecycle: { policyClass: string }; snapshotVersion: string;
        capacity: { state: string; globalAvailable: number };
      };
      expect((await read()).capacity).toMatchObject({ state: "AVAILABLE",globalAvailable: 2 });
      expect(await read()).toMatchObject({ lifecycle: { policyClass: "RECOVERING" },snapshotVersion: expect.any(String) as unknown,
        items: [{ workId: "work_1",supervision: { state: "STOP_UNCONFIRMED",outputBytes: 8192 } }] });
      const foreign=goalInspectionTools({ store: new SqliteGoalLivenessStore(database),goalInputId: "input_1",workbenchId: "foreign" })[0];
      await expect(foreign?.execute("foreign",{})).rejects.toMatchObject({ code: "goal_inspection_scope_invalid" });
      await handler.complete({ prepared, output: { kind: "terminal", status: "UNKNOWN", body: "Stopped", artifacts: [],
        failure: { phase: "EXECUTION",reasonCode: "dispatch_watchdog_timed_out",retryable: false,sideEffectState: "UNKNOWN" } } });
      expect((await read()).items[0]?.failure).toMatchObject({ sideEffectState: "UNKNOWN" });
      expect((await new SqliteWorkbenchAgentRepository(database).listAgents({ workbenchId: "workbench_1", goalId: "input_1", limit: 20 })).items[0]?.supervision).toBeUndefined();
    } finally { database.close(); await rm(root, { recursive: true, force: true }); }
  });
  it("releases a settled lease before a failed conversation projection and preserves a newer generation on retry", async () => {
    const { database,root } = await openWithPartner();
    const clock = new TestClock(),leases = new SqliteWorkspaceLeaseManager({ database,clock });
    try {
      database.transaction(db => db.prepare("UPDATE dispatch_attempts SET instance_id='instance_9' WHERE dispatch_attempt_id='attempt_1'").run());
      const handler = makeHandler(database,{ dispatch: async () => ({ actionId: "action_1",workId: "work_1",status: "COMPLETED",externalRunId: "run",body: "Done",artifacts: [] }) },
        [],undefined,async () => undefined,clock,leases);
      const prepared = await handler.prepare({ attemptCount: 0,dispatchAttemptId: "attempt_1",outboxId: "o",payloadJson: "{}" });
      if (prepared === "skipped_terminal") throw new Error("Expected prepared Work");
      const held = await leases.acquire({ workId: "work_1",workspaceRef: "workbench_workspace:workbench_1",accessMode: "WRITE" });
      if (held === null) throw new Error("Expected lease");
      prepared.workspaceLease = held;
      database.transaction(db => db.exec(`CREATE TRIGGER fail_conversation BEFORE INSERT ON workbench_agent_conversation_entries BEGIN SELECT RAISE(ABORT,'projection unavailable'); END;`));
      await expect(handler.complete({ prepared,output: { kind: "terminal",status: "COMPLETED",body: "Done",artifacts: [] } })).rejects.toThrow("projection unavailable");
      expect(await leases.renew(held)).toBeNull();
      const newer = await leases.acquire({ workId: "work_1",workspaceRef: held.workspaceRef,accessMode: "WRITE" });
      expect(newer?.generation).toBeGreaterThan(held.generation);
      await handler.complete({ prepared,output: { kind: "terminal",status: "COMPLETED",body: "Done",artifacts: [] } });
      expect(await leases.renew(newer ?? held)).not.toBeNull();
    } finally { database.close();await rm(root,{ recursive: true,force: true }); }
  });
  it("PI-SESSION-12 commits a recovered SDK result without executing an orphaned Pi again", async () => {
    const { database, root } = await openWithPartner();
    const dispatch = vi.fn(async () => { throw new Error("The model must not run during result recovery"); });
    const readSettledResult = vi.fn(async () => ({ externalRunId: "local_pi:action_1", status: "COMPLETED" as const, output: { artifacts: [], body: "Recovered SDK delivery" } }));
    try {
      database.transaction(db => db.prepare("UPDATE dispatch_attempts SET instance_id = 'instance_9' WHERE dispatch_attempt_id = 'attempt_1'").run());
      const handler = makeHandler(database, { dispatch, readSettledResult });
      await handler.prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "prepare", payloadJson: "{}" });
      await handler.finalizeOrphan({ dispatchAttemptId: "attempt_1", instanceStatus: "IDLE", kind: "LOCAL_PI", runId: "partner_run:action_1" });
      expect(dispatch).not.toHaveBeenCalled();
      expect(readSettledResult).toHaveBeenCalledOnce();
      await expect(new SqliteWorkResultRepository(database).readBody({ workbenchId: "workbench_1", resultId: "work_result:partner_run:action_1:COMPLETED", offset: 0, limit: 1000 })).resolves.toMatchObject({ body: "Recovered SDK delivery" });
    } finally { database.close(); await rm(root, { recursive: true, force: true }); }
  });
  it("PI-SESSION-16 refuses to replay a legacy Pi tool checkpoint as a new SDK execution", async () => {
    const { database, root } = await openWithPartner();
    const clock = new TestClock();
    const dispatch = vi.fn(async () => { throw new Error("Legacy Pi tools must not replay"); });
    try {
      database.transaction(db => {
        db.prepare("UPDATE work_items SET status = 'RUNNING' WHERE work_id = 'work_1'").run();
        db.prepare("UPDATE dispatch_attempts SET status = 'RUNNING', instance_id = 'instance_9' WHERE dispatch_attempt_id = 'attempt_1'").run();
        db.prepare(`INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
          SELECT 'legacy-run',dispatch_attempt_id,action_id,'workbench_1',work_id,partner_revision_id,'LOCAL_PI','legacy','RUNNING',?,? FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'`).run(clock.now().toISOString(),clock.now().toISOString());
        db.prepare("UPDATE partner_instances SET status = 'SUSPENDED' WHERE instance_id = 'instance_9'").run();
        db.prepare(`INSERT INTO local_work_execution(dispatch_attempt_id,phase,generation,checkpoint_ref,wait_reason,updated_at)
          VALUES ('attempt_1','WRITE_QUEUED',1,'partner_instance_messages:instance_9','WORKSPACE_WRITE',?)`).run(clock.now().toISOString());
      });
      const handler = makeHandler(database, { dispatch }, [], undefined, async () => undefined, clock);
      await expect(handler.prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "legacy", payloadJson: "{}", continuationGeneration: 2 })).resolves.toBe("skipped_terminal");
      expect(dispatch).not.toHaveBeenCalled();
      expect(database.transaction(db => db.prepare("SELECT status FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'").get())).toEqual({ status: "UNKNOWN" });
    } finally { database.close(); await rm(root, { recursive: true, force: true }); }
  });
  it.each(["pi-core","codex","claude-code"] as const)("NSDK-01/PI-SESSION-08 queues an authorized %s writer and acquires WRITE before SDK startup", async engine => {
    const { database, root,partner } = await openWithPartner();
    const clock = new TestClock();
    try {
      database.transaction(db => {
        if(engine!=="pi-core")db.prepare("UPDATE partner_revisions SET engine='MANA_SDK',cli_protocol=? WHERE partner_revision_id=?").run(engine==="codex"?"CODEX":"CLAUDE",partner.partnerRevisionId);
        db.prepare("UPDATE work_access_policies SET access_mode = 'WRITE' WHERE work_id = 'work_1'").run();
        db.prepare("UPDATE workbench_workspace_bindings SET kind = 'BOUND', status = 'READY' WHERE workbench_id = 'workbench_1'").run();
        db.prepare(`INSERT INTO workbench_workspace_roots (workspace_ref, root_path, created_at, updated_at)
          SELECT workspace_ref, 'synthetic-pi-workspace', ?, ? FROM workbench_workspace_bindings WHERE workbench_id = 'workbench_1'`).run(clock.now().toISOString(), clock.now().toISOString());
        const reader = db.prepare(`INSERT INTO work_items (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES (?,'workbench_1','input_1','Read workspace','{}','READ','READY',?,?)`);
        for (const workId of ["first-reader","later-reader"]) reader.run(workId,clock.now().toISOString(),clock.now().toISOString());
      });
      const dispatch = vi.fn(async (input: Parameters<PartnerInstanceManager["dispatch"]>[0]) => {
        expect(input.request.workspaceExecution).toMatchObject({ phase: "WRITE_RUNNING", accessCeiling: "WRITE", generation: 1 });
        return { actionId: "action_1", artifacts: [], body: "Delivered", externalRunId: "run", status: "COMPLETED" as const, workId: "work_1" };
      });
      const leases = new SqliteWorkspaceLeaseManager({ database, clock });
      const workspaceRef = String(database.transaction(db => db.prepare("SELECT workspace_ref FROM workbench_workspace_bindings WHERE workbench_id = 'workbench_1'").get()?.workspace_ref));
      const handler = makeHandler(database, { dispatch }, [], undefined, async () => undefined, clock, leases);
      const claim = { attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox", payloadJson: "{}" };
      expect(await leases.acquire({ accessMode: "READ",workId: "first-reader",workspaceRef })).not.toBeNull();
      await expect(handler.prepare(claim)).rejects.toMatchObject({ code: "workspace_lease_conflict" });
      expect(dispatch).not.toHaveBeenCalled();
      expect(database.transaction(db => db.prepare("SELECT phase, wait_reason, checkpoint_ref FROM local_work_execution WHERE dispatch_attempt_id = 'attempt_1'").get())).toEqual({ phase: "WRITE_QUEUED", wait_reason: "WORKSPACE_WRITE", checkpoint_ref: null });
      expect(await leases.acquire({ accessMode: "READ",workId: "later-reader",workspaceRef })).toBeNull();
      database.transaction(db => {
        db.prepare(`INSERT INTO outbox(outbox_id,kind,payload_json,status,attempt_count,available_at,created_at)
          VALUES ('waiting-dispatch','partner.dispatch','{}','PENDING',0,?,?)`).run(new Date(clock.now().getTime() + 5_000).toISOString(),clock.now().toISOString());
        db.prepare("UPDATE dispatch_attempts SET outbox_id='waiting-dispatch' WHERE dispatch_attempt_id='attempt_1'").run();
      });
      const claims = new SqlitePartnerDispatchClaims(database);
      const scope = { workbenchId: "workbench_1",partnerId: partner.partnerId,now: clock.now().toISOString() };
      expect(await claims.listClaimable(scope)).toHaveLength(0);
      await leases.release("first-reader");
      expect(await claims.listClaimable(scope)).toHaveLength(1);
      const prepared = await handler.prepare(claim);
      if (prepared === "skipped_terminal") throw new Error("Unexpected terminal Work");
      expect(database.transaction(db => db.prepare("SELECT access_mode FROM workspace_leases WHERE work_id = 'work_1'").get())).toEqual({ access_mode: "WRITE" });
      expect(dispatch).not.toHaveBeenCalled();
      expect(await handler.run(prepared)).toMatchObject({ kind: "terminal", body: "Delivered" });
    } finally { database.close(); await rm(root, { recursive: true, force: true }); }
  });
  it.each(["CANCELED","PAUSED"])("wakes a reader immediately when the earlier writer becomes %s", async status => {
    const { database,root,partner } = await openWithPartner();
    const clock = new TestClock();
    try {
      const now = clock.now().toISOString();
      database.transaction(db => {
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
          VALUES ('paused-input','paused-input','synthetic','ROUTED','workbench_1',?,?)`).run(now,now);
        db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
          VALUES ('paused-turn','paused-input','workbench_1','paused-session','RUNNING',?,?)`).run(now,now);
        db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES ('writer','workbench_1','paused-input','Write','{}','WRITE','READY',?,?)`).run(now,now);
        db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES ('holder','workbench_1','input_1','Read','{}','READ','READY',?,?)`).run(now,now);
        db.prepare(`INSERT INTO outbox(outbox_id,kind,payload_json,status,attempt_count,available_at,created_at)
          VALUES ('waiting-reader','partner.dispatch','{}','PENDING',0,?,?)`).run(new Date(clock.now().getTime() + 5_000).toISOString(),now);
        db.prepare("UPDATE dispatch_attempts SET outbox_id='waiting-reader' WHERE dispatch_attempt_id='attempt_1'").run();
      });
      const leases = new SqliteWorkspaceLeaseManager({ database,clock });
      await leases.acquire({ accessMode: "READ",workId: "holder",workspaceRef: "shared" });
      expect(await leases.acquire({ accessMode: "WRITE",workId: "writer",workspaceRef: "shared",queue: true })).toBeNull();
      expect(await leases.acquire({ accessMode: "READ",workId: "work_1",workspaceRef: "shared",queue: true })).toBeNull();
      const claims = new SqlitePartnerDispatchClaims(database);
      const scope = { workbenchId: "workbench_1",partnerId: partner.partnerId,now };
      expect(await claims.listClaimable(scope)).toHaveLength(0);
      database.transaction(db => {
        if (status === "CANCELED") db.prepare("UPDATE work_items SET status='CANCELED' WHERE work_id='writer'").run();
        else db.prepare(`INSERT INTO joi_goal_execution_gates(goal_input_id,question_id,question_version,status,reason_code,created_at,updated_at)
          VALUES ('paused-input','synthetic-question',1,'WAITING_INPUT','user_input',?,?)`).run(now,now);
      });
      expect(database.transaction(db => db.prepare("SELECT 1 FROM workspace_write_waiters WHERE work_id='writer'").get())).toBeUndefined();
      expect(await claims.listClaimable(scope)).toHaveLength(1);
      expect(await leases.acquire({ accessMode: "READ",workId: "work_1",workspaceRef: "shared",queue: true })).not.toBeNull();
    } finally { database.close();await rm(root,{ recursive: true,force: true }); }
  });
  it("persists a semantic handoff through delivery without exposing it in result events", async () => {
    const { database, root } = await openWithPartner();
    const handoff = { version: 1 as const, conclusion: "PRIVATE_HANDOFF", requirementIds: [], evidenceResultIds: [], artifactRefs: [], unresolved: ["PRIVATE_GAP"], conflicts: [] };
    const diagnostics: { event: string; fields: Record<string, unknown> }[] = [];
    const published: unknown[] = [];
    try {
      const handler = makeHandler(database, { dispatch: async () => ({ actionId: "action_1", artifacts: [], body: "Complete user deliverable",
        handoff, handoffStatus: "PROVIDED", externalRunId: "external", status: "COMPLETED", workId: "work_1" }) }, diagnostics,
      undefined, async event => { published.push(event); });
      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", workId: "work_1" }));
      const saved = database.transaction(db => db.prepare("SELECT handoff_json,handoff_status FROM work_results").get());
      expect(saved?.handoff_status).toBe("PROVIDED");
      expect(JSON.parse(String(saved?.handoff_json))).toEqual(handoff);
      expect(diagnostics.find(event => event.event === "joi.work.handoff")?.fields).toMatchObject({ handoffStatus: "PROVIDED", workId: "work_1" });
      expect(JSON.stringify({ diagnostics, published })).not.toMatch(/PRIVATE_HANDOFF|PRIVATE_GAP/u);
    } finally { database.close(); await rm(root, { recursive: true, force: true }); }
  });
  it.each(["pi-core","codex","claude-code"] as const)("AC-WR-01/NSDK-01 starts two explicit READ %s runs before either completes", async engine => {
    const { database, root, partner } = await openWithPartner();
    const clock = new TestClock();
    const shared = path.join(root, "shared");
    await mkdir(shared);
    try {
      database.transaction(db => {
        if (engine !== "pi-core") db.prepare("UPDATE partner_revisions SET engine='MANA_SDK',cli_protocol=? WHERE partner_revision_id=?").run(engine === "codex" ? "CODEX" : "CLAUDE",partner.partnerRevisionId);
        db.prepare("UPDATE workbench_workspace_bindings SET kind = 'BOUND', status = 'READY' WHERE workbench_id = 'workbench_1'").run();
        db.prepare("INSERT INTO workbench_workspace_roots (workspace_ref, root_path, created_at, updated_at) SELECT workspace_ref, ?, ?, ? FROM workbench_workspace_bindings WHERE workbench_id = 'workbench_1'").run(shared, clock.now().toISOString(), clock.now().toISOString());
        db.prepare("UPDATE work_access_policies SET access_mode = 'READ' WHERE work_id = 'work_1'").run();
        db.prepare("INSERT INTO work_items (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at) VALUES ('work_2', 'workbench_1', 'input_1', 'analysis', '{}', 'READ', 'READY', ?, ?)").run(clock.now().toISOString(), clock.now().toISOString());
        db.prepare("INSERT INTO work_access_policies VALUES ('work_2', 'READ')").run();
        db.prepare("INSERT INTO dispatch_attempts (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at) VALUES ('attempt_2', 'plan_1', 'work_2', ?, 1, 'action_2', 'PENDING', ?, ?)").run(partner.partnerRevisionId, clock.now().toISOString(), clock.now().toISOString());
      });
      const started: string[] = [];
      const release: (() => void)[] = [];
      const handler = makeHandler(database, { dispatch: async input => {
        expect(input.request.workspaceExecution).toMatchObject({ phase: "READ_RUNNING", accessCeiling: "READ" });
        started.push(input.request.workId);
        await new Promise<void>(resolve => release.push(resolve));
        return { actionId: input.request.actionId, artifacts: [], body: "findings", externalRunId: input.request.actionId, status: "COMPLETED", workId: input.request.workId };
      } }, [], undefined, async () => undefined, clock, new SqliteWorkspaceLeaseManager({ database, clock }));
      const prepared = await Promise.all(["1", "2"].map(id => handler.prepare({ attemptCount: 0, dispatchAttemptId: `attempt_${id}`, outboxId: `outbox_${id}`, payloadJson: "{}" })));
      const running = prepared.map(item => {
        if (item === "skipped_terminal") throw new Error("unexpected_skip");
        return handler.run(item);
      });
      await vi.waitFor(() => expect(started).toHaveLength(2));
      expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM workspace_leases WHERE access_mode = 'READ'").get())).toEqual({ n: 2 });
      release.forEach(resolve => resolve());
      expect(await Promise.all(running)).toEqual([expect.objectContaining({ kind: "terminal", body: "findings" }), expect.objectContaining({ kind: "terminal", body: "findings" })]);
    } finally { database.close(); await rm(root, { recursive: true, force: true }); }
  });
  it.each(["direct", "gate-during-upgrade", "resume", "concurrent-resume", "cancel", "cancel-before-run", "cancel-during-run", "missing-checkpoint", "restart"])("AC-WR-05 preserves native CLI suspended execution through %s", async scenario => {
    const opened = await openWithPartner();
    let database = opened.database;
    const root = opened.root;
    database.transaction(db => {
      db.prepare("UPDATE partner_revisions SET engine = 'MANA_SDK', cli_protocol = 'CODEX'").run();
      db.prepare("UPDATE partner_instances SET engine = 'MANA_SDK', external_session_ref = 'native-agent:v1:codex:synthetic-native-session'").run();
    });
    const clock = new TestClock();
    try {
      database.transaction(db => {
        db.prepare("UPDATE work_access_policies SET access_mode = 'WRITE' WHERE work_id = 'work_1'").run();
        db.prepare("UPDATE workbench_workspace_bindings SET kind = 'BOUND', status = 'READY' WHERE workbench_id = 'workbench_1'").run();
        db.prepare(`INSERT INTO workbench_workspace_roots (workspace_ref, root_path, created_at, updated_at)
          SELECT workspace_ref, 'test-shared-directory', ?, ? FROM workbench_workspace_bindings WHERE workbench_id = 'workbench_1'`).run(clock.now().toISOString(), clock.now().toISOString());
      });
      const requests: unknown[] = [];
      const leases = new SqliteWorkspaceLeaseManager({ database, clock });
      if (scenario !== "direct" && scenario !== "gate-during-upgrade") {
        database.transaction(db => {
          db.prepare(`INSERT INTO work_items (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
            VALUES ('reader', 'workbench_1', 'input_1', 'reader', '{}', 'READ', 'RUNNING', ?, ?)`).run(clock.now().toISOString(), clock.now().toISOString());
        });
        const ref = database.transaction(db => db.prepare("SELECT workspace_ref FROM workbench_workspace_bindings WHERE workbench_id = 'workbench_1'").get()?.workspace_ref);
        await leases.acquire({ accessMode: "READ", workId: "reader", workspaceRef: String(ref) });
      }
      let handler = makeHandler(database, { validateCheckpoint: async () => {
        if (scenario === "gate-during-upgrade") database.transaction(db => db.prepare(`INSERT INTO joi_goal_execution_gates
          (goal_input_id, question_id, question_version, status, reason_code, created_at, updated_at)
          VALUES ('input_1', 'review', 1, 'REVIEWING', 'review_required', ?, ?)`).run(clock.now().toISOString(), clock.now().toISOString()));
        if (scenario === "direct") {
          if (prepared === "skipped_terminal") throw new Error("unexpected_skip");
          const generation = database.transaction(db => db.prepare("SELECT generation FROM workspace_leases WHERE work_id = 'work_1'").get()?.generation);
          expect(prepared.workspaceLease?.generation).toBe(generation);
        }
        return true;
      }, dispatch: async input => {
        requests.push(input);
        if (input.request.workspaceExecution?.phase === "WRITE_RUNNING") return { actionId: "action_1", artifacts: [], body: "complete", externalRunId: "same-run", instanceId: "instance_9", status: "COMPLETED", workId: "work_1" };
        if (scenario === "cancel-during-run") await new SqliteJoiInboxRepository(database).cancel("input_1");
        database.transaction(db => {
          db.prepare("UPDATE dispatch_attempts SET instance_id = 'instance_9' WHERE dispatch_attempt_id = 'attempt_1'").run();
          db.prepare("UPDATE partner_instances SET status = 'SUSPENDED' WHERE instance_id = 'instance_9'").run();
          db.prepare(`INSERT OR IGNORE INTO partner_message_projections (message_id, instance_id, sequence, message_json, created_at)
            VALUES ('checkpoint', 'instance_9', 0, '{"role":"user","content":"private"}', ?)`).run(clock.now().toISOString());
        });
        return { actionId: "action_1", artifacts: [], body: "", checkpointRef: "native-agent:v1:codex:synthetic-native-session", externalRunId: "same-run", instanceId: "instance_9", status: "SUSPENDED", workId: "work_1" };
      } }, [], undefined, async () => undefined, clock, leases);
      // Seed the durable read-stage lease of a legacy WRITE Work.
      database.transaction(db => db.prepare("UPDATE work_access_policies SET access_mode = 'READ' WHERE work_id = 'work_1'").run());
      const prepared = await handler.prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "initial", payloadJson: "{}" });
      database.transaction(db => db.prepare("UPDATE work_access_policies SET access_mode = 'WRITE' WHERE work_id = 'work_1'").run());
      if (prepared === "skipped_terminal") throw new Error("unexpected skip");
      expect(database.transaction(db => db.prepare("SELECT access_mode FROM workspace_leases WHERE work_id = 'work_1'").get())).toEqual({ access_mode: "READ" });
      if (scenario === "cancel-before-run") {
        await new SqliteJoiInboxRepository(database).cancel("input_1");
        expect(await handler.run(prepared)).toEqual({ kind: "suspended" });
        expect(requests).toHaveLength(0);
        expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM workspace_leases WHERE work_id = 'work_1'").get())).toEqual({ n: 0 });
        return;
      }
      if (scenario === "direct") {
        expect(await handler.run(prepared)).toMatchObject({ kind: "terminal", body: "complete", status: "COMPLETED" });
        expect(requests).toHaveLength(2);
        expect(prepared).toMatchObject({ executionGeneration: 2, instanceId: "instance_9" });
        expect(database.transaction(db => db.prepare("SELECT access_mode FROM workspace_leases WHERE work_id = 'work_1'").get())).toEqual({ access_mode: "WRITE" });
        expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind = 'partner.continue' AND status <> 'DONE'").get())).toEqual({ n: 0 });
        return;
      }
      expect(await handler.run(prepared)).toEqual({ kind: "suspended" });
      if (scenario === "gate-during-upgrade") {
        expect(database.transaction(db => db.prepare("SELECT phase FROM local_work_execution").get())).toEqual({ phase: "WRITE_QUEUED" });
        expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM workspace_leases").get())).toEqual({ n: 0 });
        expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM work_results").get())).toEqual({ n: 0 });
        return;
      }
      await leases.release("reader");
      database.transaction(db => db.prepare("UPDATE work_items SET status = 'COMPLETED' WHERE work_id = 'reader'").run());
      if (scenario === "cancel-during-run") {
        expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM workspace_leases").get())).toEqual({ n: 0 });
        expect(database.transaction(db => db.prepare("SELECT status FROM partner_instances WHERE instance_id = 'instance_9'").get())).toEqual({ status: "DISPOSED" });
        return;
      }
      expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM work_results").get())).toEqual({ n: 0 });
      const feed = await new SqliteJoiHomeFeedRepository(database).load(clock.now());
      expect(feed.goals[0]).toMatchObject({ status: "ARRANGED", work: { executing: 0, resourceWaiting: 1, waitingReasons: ["WORKSPACE_WRITE"] } });
      expect((await new SqliteWorkbenchManagementRepository(database).getDetail("workbench_1"))?.activeWork[0]).toMatchObject({ executionPhase: "WRITE_QUEUED", waitReason: "WORKSPACE_WRITE" });
      const agents = await new SqliteWorkbenchAgentRepository(database).listAgents({ workbenchId: "workbench_1", goalId: "input_1", limit: 10 });
      expect(agents.items[0]).toMatchObject({ status: "WAITING", executionPhase: "WRITE_QUEUED", waitReason: "WORKSPACE_WRITE", canDelete: false });
      const work = new SqliteWorkPlanRepository(database);
      for (const items of [await work.listForGoal("input_1", "workbench_1"),
        (await work.listGoalPage({ goalInputId: "input_1", workbenchId: "workbench_1" })).items]) {
        expect(items.find(item => item.workId === "work_1")).toMatchObject({ status: "RUNNING", executionPhase: "WRITE_QUEUED", waitReason: "WORKSPACE_WRITE" });
        expect(JSON.stringify(items)).not.toContain("partner_instance_messages:");
      }
      expect(JSON.stringify({ agents, feed })).not.toContain("checkpoint_ref");
      expect(JSON.stringify({ agents, feed })).not.toContain("partner_instance_messages:");
      if (scenario === "cancel") {
        expect(await new SqliteWorkPlanRepository(database).cancel("work_1", clock.now().toISOString())).toMatchObject({ canceled: true });
        expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM workspace_write_waiters").get())).toEqual({ n: 0 });
        expect(database.transaction(db => db.prepare("SELECT status FROM partner_instances WHERE instance_id = 'instance_9'").get())).toEqual({ status: "DISPOSED" });
        expect((await new SqliteWorkbenchAgentRepository(database).listAgents({ workbenchId: "workbench_1", goalId: "input_1", limit: 10 })).items[0])
          .toMatchObject({ status: "CANCELED" });
        return;
      }
      if (scenario === "restart") {
        database.close();
        database = await openRuntimeDatabaseFixture(path.join(root, "runtime.sqlite"));
        handler = makeHandler(database, { dispatch: async () => { throw new Error("unexpected_replay"); } }, [], undefined, async () => undefined,
          clock, new SqliteWorkspaceLeaseManager({ database, clock }));
        await new SqlitePartnerInstanceRepository(database).recoverCrashed(clock.now().toISOString());
        expect(database.transaction(db => db.prepare("SELECT status FROM partner_instances WHERE instance_id = 'instance_9'").get())).toEqual({ status: "SUSPENDED" });
      }
      const continuations = await new SqlitePartnerDispatchClaims(database).listClaimable({ workbenchId: "workbench_1", partnerId: (requests[0] as { revision: { partnerId: string } }).revision.partnerId, now: clock.now().toISOString() });
      expect(continuations).toHaveLength(1);
      const continuation = continuations[0];
      if (continuation === undefined) throw new Error("missing_continuation");
      if (scenario === "concurrent-resume") {
        const resumed = await Promise.all([handler.prepare(continuation), handler.prepare(continuation)]);
        expect(resumed.filter(item => item === "skipped_terminal")).toHaveLength(1);
        expect(database.transaction(db => db.prepare("SELECT access_mode FROM workspace_leases WHERE work_id = 'work_1'").get())).toEqual({ access_mode: "WRITE" });
        return;
      }
      if (scenario === "missing-checkpoint") {
        database.transaction(db => db.prepare("UPDATE partner_instances SET external_session_ref = NULL WHERE instance_id = 'instance_9'").run());
        database.transaction(db => db.prepare("DELETE FROM partner_message_projections WHERE instance_id = 'instance_9'").run());
        expect(await handler.prepare(continuation)).toBe("skipped_terminal");
        expect(database.transaction(db => db.prepare("SELECT status FROM work_items WHERE work_id = 'work_1'").get())).toEqual({ status: "FAILED" });
        expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM workspace_leases").get())).toEqual({ n: 0 });
        return;
      }
      const continued = await handler.prepare(continuation);
      if (continued === "skipped_terminal") throw new Error("continuation did not resume");
      expect(continued).toMatchObject({ actionId: prepared.actionId, dispatchAttemptId: prepared.dispatchAttemptId, instanceId: "instance_9", executionGeneration: 2 });
      expect(requests[0]).toMatchObject({ request: { workspaceExecution: { phase: "READ_RUNNING" } } });
      await handler.complete({ prepared, output: { kind: "terminal", artifacts: [], body: "obsolete", status: "COMPLETED" } });
      expect(database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM work_results").get())).toEqual({ n: 0 });
      expect(database.transaction(db => db.prepare("SELECT access_mode FROM workspace_leases").get())).toEqual({ access_mode: "WRITE" });
      expect(await handler.prepare(continuation)).toBe("skipped_terminal");
      if (scenario === "resume") {
        const agentRepository = new SqliteWorkbenchAgentRepository(database);
        expect((await agentRepository.listAgents({ workbenchId: "workbench_1", goalId: "input_1", limit: 10 })).items[0])
          .toMatchObject({ status: "RUNNING", executionPhase: "WRITE_RUNNING" });
        const output = await handler.run(continued);
        expect(output).toMatchObject({ kind: "terminal", status: "COMPLETED", body: "complete" });
        if (output.kind !== "terminal") throw new Error("resumed Work did not complete");
        await handler.complete({ prepared: continued, output });
        expect((await agentRepository.listAgents({ workbenchId: "workbench_1", goalId: "input_1", limit: 10 })).items[0])
          .toMatchObject({ status: "COMPLETED" });
        const listed = (await work.listGoalPage({ goalInputId: "input_1", workbenchId: "workbench_1" })).items.find(item => item.workId === "work_1");
        expect(listed).toMatchObject({ status: "COMPLETED" });
        expect(listed?.waitReason).toBeUndefined();
      }
    } finally { database.close(); await rm(root, { recursive: true, force: true }); }
  });
  it.each([undefined, 2])("delivers only independent instructions for a scoped Work with brief version %s", async (briefVersion) => {
    const { database, root } = await openWithPartner();
    try {
      const instructions = "只核对 T25 最终状态。只读；返回一条裁决。外部原因不提出代码降级方案。";
      database.transaction((connection) => {
        connection.prepare("UPDATE joi_inbox_messages SET body = ? WHERE input_id = 'input_1'")
          .run("原始目标\n[用户补充] 旧要求：改代码\n[用户补充] 仅审阅 T25\n[用户补充] 无关话题 T26");
        connection.prepare("UPDATE work_items SET intent_json = ? WHERE work_id = 'work_1'")
          .run(JSON.stringify({ ...(briefVersion === undefined ? {} : { briefVersion }), instructions, acceptanceChecks: [{ kind: "BODY_PRESENT" }] }));
      });
      const dispatched: string[] = [];
      const handler = makeHandler(database, { dispatch: async (input) => {
        dispatched.push(input.request.taskProjection);
        database.transaction((connection) => connection.prepare("UPDATE dispatch_attempts SET instance_id = 'instance_9' WHERE dispatch_attempt_id = 'attempt_1'").run());
        return { actionId: "action_1", artifacts: [], body: "裁决", externalRunId: "local:action_1", status: "COMPLETED", workId: "work_1" };
      } });
      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", workId: "work_1" }));
      expect(dispatched[0]).toContain(`Task instructions:\n${instructions}`);
      expect(dispatched[0]).not.toContain("[用户补充]");
      expect(dispatched[0]).not.toContain("改代码");
      expect(dispatched[0]).not.toContain("T26");
      const entries = database.transaction((connection) => connection.prepare("SELECT text FROM workbench_agent_conversation_entries WHERE role = 'USER'").all());
      expect(entries).toHaveLength(1);
      expect(entries[0]?.text).toContain(instructions);
      expect(entries[0]?.text).not.toContain("Task instructions:");
    } finally { database.close(); await rm(root, { force: true, recursive: true }); }
  });

  it.each([undefined, "", " \n ", "x".repeat(12_001)])("rejects a v2 brief with invalid instructions rather than falling back to goal history", async (instructions) => {
    const { database, root } = await openWithPartner();
    try {
      database.transaction((connection) => connection.prepare("UPDATE work_items SET intent_json = ? WHERE work_id = 'work_1'")
        .run(JSON.stringify({ briefVersion: 2, instructions, acceptanceChecks: [{ kind: "BODY_PRESENT" }] })));
      const dispatch = vi.fn(async () => { throw new Error("must not execute an invalid brief"); });
      await makeHandler(database, { dispatch }).handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", workId: "work_1" }));
      expect(dispatch).not.toHaveBeenCalled();
      expect(database.transaction((connection) => connection.prepare("SELECT status FROM work_items WHERE work_id = 'work_1'").get()))
        .toEqual({ status: "FAILED" });
    } finally { database.close(); await rm(root, { force: true, recursive: true }); }
  });

  it("rechecks a question committed during context assembly before persisting any start", async () => {
    const { database, root } = await openWithPartner();
    // eslint-disable-next-line @typescript-eslint/unbound-method -- invoked with the assembler receiver via call below.
    const original = WorkbenchContextAssembler.prototype.assemble;
    const assemble = vi.spyOn(WorkbenchContextAssembler.prototype, "assemble").mockImplementationOnce(async function (this: WorkbenchContextAssembler, input) {
      const snapshot = await original.call(this, input);
      await new SqliteJoiInboxRepository(database, new TestClock()).requireClarification("input_1", "question_required", "Confirm?");
      return snapshot;
    });
    try {
      await expect(makeHandler(database, { dispatch: async () => { throw new Error("must not run"); } })
        .prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox_1", payloadJson: "{}" }))
        .rejects.toMatchObject({ code: "goal_execution_paused" });
      expect(database.transaction((db) => db.prepare("SELECT COUNT(*) AS count FROM partner_runs").get())).toEqual({ count: 0 });
      expect(database.transaction((db) => db.prepare("SELECT status FROM work_items WHERE work_id = 'work_1'").get())).toEqual({ status: "READY" });
    } finally {
      assemble.mockRestore();
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("re-acks a persisted start after a crash even behind a closed goal gate without replay", async () => {
    const { database, partner, root } = await openWithPartner();
    try {
      const now = new TestClock().now().toISOString();
      database.transaction((db) => {
        db.prepare(`INSERT INTO outbox (outbox_id, kind, payload_json, status, attempt_count, available_at, created_at)
          VALUES ('outbox_1', 'partner.dispatch', '{}', 'PENDING', 0, ?, ?)`).run(now, now);
        db.prepare("UPDATE dispatch_attempts SET outbox_id = 'outbox_1'").run();
      });
      const handler = makeHandler(database, { dispatch: async () => { throw new Error("must not replay"); } });
      const claim = { attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox_1", payloadJson: "{}" };
      await handler.prepare(claim);
      await new SqliteJoiInboxRepository(database, new TestClock()).requireClarification("input_1", "question_required", "Confirm?");
      const home = await new SqliteJoiHomeFeedRepository(database).load(new TestClock().now());
      expect(home.goals[0]?.status).toBe("NEEDS_ATTENTION");
      const claims = await new SqlitePartnerDispatchClaims(database).listClaimable({ workbenchId: "workbench_1", partnerId: partner.partnerId, now });
      expect(claims.map((item) => item.dispatchAttemptId)).toEqual(["attempt_1"]);
      expect(await handler.prepare(claim)).toBe("skipped_terminal");
      database.transaction((db) => db.prepare("UPDATE outbox SET status = 'DONE'").run());
      expect(await new SqlitePartnerDispatchClaims(database).listOrphanRuns({ workbenchId: "workbench_1", partnerId: partner.partnerId }))
        .toEqual([{ dispatchAttemptId: "attempt_1", instanceStatus: null, kind: "LOCAL_PI", runId: "partner_run:action_1" }]);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["CANCELED", "COMPLETED", "FAILED"])("does not start when %s wins during context assembly", async (status) => {
    const { database, root } = await openWithPartner();
    // eslint-disable-next-line @typescript-eslint/unbound-method -- invoked with the assembler receiver via call below.
    const original = WorkbenchContextAssembler.prototype.assemble;
    const assemble = vi.spyOn(WorkbenchContextAssembler.prototype, "assemble").mockImplementationOnce(async function (this: WorkbenchContextAssembler, input) {
      const snapshot = await original.call(this, input);
      database.transaction((db) => db.prepare("UPDATE work_items SET status = ? WHERE work_id = 'work_1'").run(status));
      return snapshot;
    });
    try {
      expect(await makeHandler(database, { dispatch: async () => { throw new Error("must not run"); } })
        .prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox_1", payloadJson: "{}" })).toBe("skipped_terminal");
      expect(database.transaction((db) => db.prepare("SELECT COUNT(*) AS count FROM partner_runs").get())).toEqual({ count: 0 });
      expect(database.transaction((db) => db.prepare("SELECT status FROM work_items WHERE work_id = 'work_1'").get())).toEqual({ status });
    } finally {
      assemble.mockRestore();
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps an explicitly busy instance queued without creating a run", async () => {
    const { database, root } = await openWithPartner();
    try {
      await new SqlitePartnerInstanceRepository(database).setStatusBusy("instance_9", new TestClock().now().toISOString());
      await expect(makeHandler(database, { dispatch: async () => { throw new Error("must not run"); } })
        .prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox_1", payloadJson: JSON.stringify({ instanceId: "instance_9" }) }))
        .rejects.toMatchObject({ code: "partner_instance_busy" });
      expect(database.transaction((db) => db.prepare("SELECT COUNT(*) AS count FROM partner_runs").get())).toEqual({ count: 0 });
      expect(database.transaction((db) => db.prepare("SELECT status FROM work_items WHERE work_id = 'work_1'").get())).toEqual({ status: "READY" });
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not finalize or replay a persisted start on repeated preparation", async () => {
    const { database, root } = await openWithPartner();
    try {
      const handler = makeHandler(database, { dispatch: async () => { throw new Error("must not run"); } });
      const claim = { attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox_1", payloadJson: "{}" };
      expect(await handler.prepare(claim)).not.toBe("skipped_terminal");
      expect(await handler.prepare(claim)).toBe("skipped_terminal");
      expect(database.transaction((db) => db.prepare("SELECT status FROM partner_runs").all())).toEqual([{ status: "RUNNING" }]);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("persists all running states before returning a result, then advances to finalizing", async () => {
    const { database, root } = await openWithPartner();
    const entered = Promise.withResolvers<undefined>();
    const finish = Promise.withResolvers<undefined>();
    const handler = makeHandler(database, { dispatch: async () => {
      entered.resolve(undefined);
      await finish.promise;
      return { actionId: "action_1", artifacts: [], body: "done", externalRunId: "local:action_1", status: "COMPLETED", workId: "work_1" };
    } });
    let running: Promise<unknown> | undefined;
    try {
      running = handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1" }));
      await entered.promise;
      expect(database.transaction((db) => db.prepare(`SELECT w.status AS work, a.status AS attempt, r.status AS run
        FROM work_items w JOIN dispatch_attempts a ON a.work_id = w.work_id
        JOIN partner_runs r ON r.dispatch_attempt_id = a.dispatch_attempt_id WHERE w.work_id = 'work_1'`).get()))
        .toEqual({ work: "RUNNING", attempt: "RUNNING", run: "RUNNING" });
      expect((await new SqliteJoiHomeFeedRepository(database).load(new TestClock().now())).goals[0]?.status).toBe("RUNNING");
      expect(await new SqliteWorkPlanRepository(database).cancel("work_1", new TestClock().now().toISOString())).toEqual({ canceled: false, cascadedWorkIds: [] });
      finish.resolve(undefined);
      await running;
      expect((await new SqliteJoiHomeFeedRepository(database).load(new TestClock().now())).goals[0]?.status).toBe("FINALIZING");
    } finally {
      finish.resolve(undefined);
      await running;
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["PLANNED", "READY"])("projects legacy %s work from its running attempt, without mutating it", async (status) => {
    const { database, root } = await openWithPartner();
    try {
      const handler = makeHandler(database, { dispatch: async () => { throw new Error("must not run"); } });
      await handler.prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox_1", payloadJson: "{}" });
      database.transaction((db) => {
        db.prepare("UPDATE work_items SET status = ? WHERE work_id = 'work_1'").run(status);
        db.prepare("UPDATE dispatch_attempts SET status = 'PENDING'").run();
        db.prepare(`INSERT INTO work_items (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          SELECT 'queued', workbench_id, input_id, 'queued', '{}', 'READ', 'READY', created_at, updated_at FROM work_items WHERE work_id = 'work_1'`).run();
      });
      const home = new SqliteJoiHomeFeedRepository(database);
      expect((await home.load(new TestClock().now())).goals[0]).toMatchObject({ status: "RUNNING", work: { active: 2, total: 2 } });
      expect(database.transaction((db) => db.prepare("SELECT status FROM work_items WHERE work_id = 'work_1'").get())).toEqual({ status });
      // Superseded runs cannot make a replacement attempt look started.
      database.transaction((db) => db.prepare(`INSERT INTO dispatch_attempts
        (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at)
        SELECT 'attempt_new', dispatch_plan_id, work_id, partner_revision_id, registry_revision, 'action_new', 'PENDING', '2026-09-19', '2026-09-19'
        FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'`).run());
      expect((await home.load(new TestClock().now())).goals[0]?.status).toBe("ARRANGED");
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects queued-only cancellation when a legacy READY work has a running attempt", async () => {
    const { database, root } = await openWithPartner();
    try {
      await makeHandler(database, { dispatch: async () => { throw new Error("must not run"); } })
        .prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox_1", payloadJson: "{}" });
      database.transaction((db) => db.prepare("UPDATE work_items SET status = 'READY'").run());
      expect(await new SqliteWorkPlanRepository(database).cancel("work_1", new TestClock().now().toISOString()))
        .toEqual({ canceled: false, cascadedWorkIds: [] });
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("forwards Pi execution activity to the dispatch watchdog", async () => {
    const { database, root } = await openWithPartner();
    try {
      const onProgress = vi.fn();
      const handler = makeHandler(database, {
        dispatch: async (input) => {
          input.onProgress?.();
          return { actionId: "action_1", artifacts: [], body: "done", externalRunId: "local:action_1", status: "COMPLETED", workId: "work_1" };
        },
      });
      const prepared = await handler.prepare({ attemptCount: 0, dispatchAttemptId: "attempt_1", outboxId: "outbox_1", payloadJson: JSON.stringify({ actionId: "action_1", dispatchAttemptId: "attempt_1", workId: "work_1" }) });
      if (prepared === "skipped_terminal") throw new Error("unexpected terminal dispatch");
      await handler.run(prepared, { onProgress });
      expect(onProgress).toHaveBeenCalledExactlyOnceWith();
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("hands complete goal evidence to a workspace-free successor without exposing bodies in safe snapshots", async () => {
    const { database, root } = await openWithPartner();
    try {
      const body = `${"研究材料\n".repeat(200)}owner/repo https://github.com/example/project 2026-09-01 FINAL_EVIDENCE`;
      await makeHandler(database, {
        dispatch: async () => ({ actionId: "action_1", artifacts: [], body, externalRunId: "local:action_1", status: "COMPLETED", workId: "work_1" }),
      }).handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", workId: "work_1" }));
      // More than the ten-item summary window: none of the completed bodies is lost.
      for (let index = 0; index < 11; index += 1) {
        const id = `sibling_${String(index)}`;
        database.transaction((connection) => {
          connection.prepare(`INSERT INTO work_items (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
            SELECT ?, workbench_id, input_id, ?, intent_json, access_mode, status, created_at, updated_at FROM work_items WHERE work_id = 'work_1'`).run(id, id);
          connection.prepare(`INSERT INTO dispatch_attempts (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at)
            SELECT ?, dispatch_plan_id, ?, partner_revision_id, registry_revision, ?, status, created_at, updated_at FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'`).run(id, id, id);
          connection.prepare(`INSERT INTO partner_runs (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind, external_run_id, status, created_at, updated_at)
            SELECT ?, ?, ?, workbench_id, ?, partner_revision_id, kind, ?, status, created_at, updated_at FROM partner_runs WHERE action_id = 'action_1'`).run(id, id, id, id, id);
          connection.prepare(`INSERT INTO work_result_bodies (body_ref, body, created_at) VALUES (?, ?, '2026-07-29T10:00:00.000Z')`).run(id, `${"x".repeat(400)} EVIDENCE_${String(index)}_END`);
          connection.prepare(`INSERT INTO work_results (result_id, run_id, action_id, workbench_id, work_id, partner_revision_id, status, summary, body_ref, artifacts_json, is_late, is_authoritative, created_at)
            SELECT ?, ?, ?, workbench_id, ?, partner_revision_id, status, 'preview', ?, '[]', 0, 1, created_at FROM work_results WHERE action_id = 'action_1'`).run(id, id, id, id, id);
          connection.prepare(`INSERT INTO work_result_verifications (result_id, status, created_at) VALUES (?, 'PASSED', '2026-07-29T10:00:00.000Z')`).run(id);
        });
      }
      database.transaction((connection) => {
        connection.prepare(`INSERT INTO work_items (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          SELECT 'audit', workbench_id, input_id, 'Audit', '{}', 'READ', 'READY', created_at, updated_at FROM work_items WHERE work_id = 'work_1'`).run();
        connection.prepare("INSERT INTO work_access_policies (work_id, access_mode) VALUES ('audit', 'NONE')").run();
      });
      const contexts = new SqliteWorkbenchContextRepository(database);
      const snapshot = await new WorkbenchContextAssembler({ workbenches: new LegacyLifeStoreAdapter(database), clock: new TestClock(), ids: { next: () => "audit_snapshot" }, projections: contexts, snapshots: contexts })
        .assemble({ workbenchId: "workbench_1", workId: "audit" });
      const execution = await contexts.loadForExecution(snapshot.contextSnapshotId);
      expect(execution?.workspacePath).toBeUndefined();
      expect(JSON.stringify(snapshot)).not.toContain("FINAL_EVIDENCE");
      expect(JSON.stringify(execution?.sanitized)).not.toContain("FINAL_EVIDENCE");
      expect(execution?.promptSection).toContain(JSON.stringify(body));
      for (let index = 0; index < 11; index += 1) expect(execution?.promptSection).toContain(`EVIDENCE_${String(index)}_END`);

      // Resume reads the current goal evidence even when the saved summary is old.
      database.transaction((connection) => connection.prepare("UPDATE work_result_bodies SET body = ? WHERE body_ref = (SELECT body_ref FROM work_results WHERE action_id = 'action_1')").run(`${body}\nUPDATED_EVIDENCE`));
      expect((await contexts.loadForExecution(snapshot.contextSnapshotId))?.promptSection).toContain("UPDATED_EVIDENCE");

      database.transaction((connection) => connection.prepare("UPDATE work_result_verifications SET status = 'FAILED'").run());
      expect((await contexts.loadForExecution(snapshot.contextSnapshotId))?.promptSection).not.toContain("FINAL_EVIDENCE");
      database.transaction((connection) => connection.prepare("UPDATE work_result_verifications SET status = 'PASSED'").run());

      // Failed, canceled, late and conflicting results must never become accepted evidence.
      for (const status of ["FAILED", "CANCELED", "RUNNING"]) {
        database.transaction((connection) => connection.prepare("UPDATE work_items SET status = ? WHERE work_id = 'work_1'").run(status));
        expect((await contexts.loadForExecution(snapshot.contextSnapshotId))?.promptSection).not.toContain("FINAL_EVIDENCE");
      }
      database.transaction((connection) => {
        connection.prepare("UPDATE work_items SET status = 'COMPLETED' WHERE work_id = 'work_1'").run();
        connection.prepare("UPDATE work_results SET is_late = 1").run();
      });
      expect((await contexts.loadForExecution(snapshot.contextSnapshotId))?.promptSection).not.toContain("FINAL_EVIDENCE");
      database.transaction((connection) => connection.prepare("UPDATE work_results SET is_late = 0, is_authoritative = 0").run());
      expect((await contexts.loadForExecution(snapshot.contextSnapshotId))?.promptSection).not.toContain("FINAL_EVIDENCE");
      database.transaction((connection) => {
        connection.prepare("UPDATE work_results SET is_authoritative = 1").run();
        connection.prepare(`INSERT INTO joi_inbox_messages (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
          SELECT 'other_goal', 'other_key', '', status, workbench_id, created_at, updated_at FROM joi_inbox_messages WHERE input_id = 'input_1'`).run();
        connection.prepare(`INSERT INTO joi_turns (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          SELECT 'other_turn', 'other_goal', workbench_id, session_id, status, created_at, updated_at FROM joi_turns WHERE turn_id = 'turn_1'`).run();
        connection.prepare("UPDATE work_items SET input_id = 'other_goal' WHERE work_id = 'work_1'").run();
      });
      expect((await contexts.loadForExecution(snapshot.contextSnapshotId))?.promptSection).not.toContain("FINAL_EVIDENCE");
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("bounds a sibling file manifest and an oversized body so evidence cannot outgrow the model window", async () => {
    const { database, root } = await openWithPartner();
    try {
      const smallBody = "small sibling output SMALL_EVIDENCE_OK";
      await makeHandler(database, {
        dispatch: async () => ({ actionId: "action_1", artifacts: [], body: smallBody, externalRunId: "local:action_1", status: "COMPLETED", workId: "work_1" }),
      }).handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", workId: "work_1" }));
      // One verification run can touch thousands of workspace paths; only a sample may travel.
      const manifest = JSON.stringify(Array.from({ length: 5_000 }, (_, index) => ({
        artifactRef: `workspace:scratch/file-${String(index)}.js`, name: `file-${String(index)}.js`, size: 1,
      })));
      database.transaction((connection) => {
        connection.prepare(`INSERT INTO work_items (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          SELECT ?, workbench_id, input_id, ?, intent_json, access_mode, status, created_at, updated_at FROM work_items WHERE work_id = 'work_1'`).run("noisy", "Noisy verification");
        connection.prepare(`INSERT INTO dispatch_attempts (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at)
          SELECT ?, dispatch_plan_id, ?, partner_revision_id, registry_revision, ?, status, created_at, updated_at FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'`).run("noisy", "noisy", "noisy");
        connection.prepare(`INSERT INTO partner_runs (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind, external_run_id, status, created_at, updated_at)
          SELECT ?, ?, ?, workbench_id, ?, partner_revision_id, kind, ?, status, created_at, updated_at FROM partner_runs WHERE action_id = 'action_1'`).run("noisy", "noisy", "noisy", "noisy", "noisy");
        connection.prepare("INSERT INTO work_result_bodies (body_ref, body, created_at) VALUES ('noisy_body', ?, '2026-07-29T10:00:00.000Z')").run(`${"N".repeat(100_000)} NOISY_TAIL`);
        connection.prepare(`INSERT INTO work_results (result_id, run_id, action_id, workbench_id, work_id, partner_revision_id, status, summary, body_ref, artifacts_json, is_late, is_authoritative, created_at)
          SELECT ?, ?, ?, workbench_id, ?, partner_revision_id, status, 'preview', 'noisy_body', ?, 0, 1, created_at FROM work_results WHERE action_id = 'action_1'`).run("noisy", "noisy", "noisy", "noisy", manifest);
        connection.prepare("INSERT INTO work_result_verifications (result_id, status, created_at) VALUES ('noisy', 'PASSED', '2026-07-29T10:00:00.000Z')").run();
        connection.prepare(`INSERT INTO work_items (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          SELECT 'successor', workbench_id, input_id, 'Successor', '{}', 'READ', 'READY', created_at, updated_at FROM work_items WHERE work_id = 'work_1'`).run();
        connection.prepare("INSERT INTO work_access_policies (work_id, access_mode) VALUES ('successor', 'NONE')").run();
      });
      const contexts = new SqliteWorkbenchContextRepository(database);
      const snapshot = await new WorkbenchContextAssembler({ workbenches: new LegacyLifeStoreAdapter(database), clock: new TestClock(), ids: { next: () => "successor_snapshot" }, projections: contexts, snapshots: contexts })
        .assemble({ workbenchId: "workbench_1", workId: "successor" });
      const promptSection = (await contexts.loadForExecution(snapshot.contextSnapshotId))?.promptSection ?? "";

      // The section stays a bounded fragment of the model window instead of inlining every path.
      expect(promptSection.length).toBeLessThan(140_000);
      expect(promptSection).toContain('"artifactCount":5000');
      expect(promptSection).not.toContain("scratch/file-4999.js");
      expect(promptSection).toContain("omitted body section");
      expect(promptSection).toContain("NOISY_TAIL");
      // A modest sibling body is still delivered whole.
      expect(promptSection).toContain(smallBody);
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("fails a candidate completion when its private acceptance checks do not pass", async () => {
    const { database, root } = await openWithPartner();
    try {
      database.transaction((connection) => connection.prepare(
        "UPDATE work_items SET intent_json = ? WHERE work_id = 'work_1'",
      ).run(JSON.stringify({ acceptanceChecks: [{ expectedText: "hellow", kind: "FILE_CONTAINS_EXACT", relativePath: "hello.txt" }] })));
      const handler = makeHandler(database, {
        dispatch: async (input) => {
          database.transaction((connection) => connection.prepare("UPDATE dispatch_attempts SET instance_id = 'instance_9' WHERE dispatch_attempt_id = ?")
            .run(input.dispatchAttemptId ?? ""));
          return {
            actionId: "action_1", artifacts: [], body: "I wrote it", externalRunId: "local_pi:action_1",
            conversation: [{ kind: "MARKDOWN" as const, role: "AGENT" as const, text: "engine said done" }],
            status: "COMPLETED" as const, workId: "work_1",
          };
        },
      }, [], {
        verify: async () => ({ reasonCode: "verification_content_mismatch", status: "FAILED" }),
      });

      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", instanceId: "instance_9", workId: "work_1" }));

      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_items WHERE work_id = 'work_1'",
      ).get())).toEqual({ status: "FAILED" });
      expect(database.transaction((connection) => connection.prepare(
        "SELECT reason_code, status FROM work_result_verifications",
      ).get())).toEqual({ reason_code: "verification_content_mismatch", status: "FAILED" });
      const terminal = database.transaction((connection) => connection.prepare(`SELECT kind, text
        FROM workbench_agent_conversation_entries WHERE agent_id = 'instance_9' ORDER BY sequence DESC LIMIT 1`).get()) as { kind: string; text: string };
      expect(terminal).toMatchObject({ kind: "ERROR" });
      expect(terminal.text).toContain("reasonCode=verification_content_mismatch");
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("uses the returned partner body for BODY_PRESENT acceptance", async () => {
    const { database, root } = await openWithPartner();
    try {
      database.transaction((connection) => connection.prepare(
        "UPDATE work_items SET intent_json = ? WHERE work_id = 'work_1'",
      ).run(JSON.stringify({ acceptanceChecks: [{ kind: "BODY_PRESENT" }] })));
      let receivedBody: string | undefined;
      const handler = makeHandler(database, {
        dispatch: async () => ({
          actionId: "action_1", artifacts: [], body: "analysis complete", externalRunId: "local_pi:action_1",
          status: "COMPLETED" as const, workId: "work_1",
        }),
      }, [], {
        verify: async (input) => {
          receivedBody = (input as { body?: string }).body;
          return receivedBody === "analysis complete" ? { status: "PASSED" } : { reasonCode: "verification_body_missing", status: "FAILED" };
        },
      });

      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", instanceId: "instance_9", workId: "work_1" }));

      expect(receivedBody).toBe("analysis complete");
      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_items WHERE work_id = 'work_1'",
      ).get())).toEqual({ status: "COMPLETED" });
      expect(database.transaction((connection) => connection.prepare(
        "SELECT reason_code, status FROM work_result_verifications",
      ).get())).toEqual({ reason_code: null, status: "PASSED" });
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("keeps the first terminal result authoritative and archives later conflicts without changing projections", async () => {
    const { database, partner, root } = await openWithPartner();
    try {
      database.transaction((connection) => connection.prepare(`INSERT INTO partner_runs
        (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind,
         external_run_id, status, created_at, updated_at)
        VALUES ('partner_run:action_1', 'attempt_1', 'action_1', 'workbench_1', 'work_1', ?,
                'LOCAL_PI', 'local_pi:action_1', 'RUNNING', '2026-07-29T10:00:00.000Z', '2026-07-29T10:00:00.000Z')`)
        .run(partner.partnerRevisionId));
      const repository = new SqliteWorkResultRepository(database);
      const base = {
        actionId: "action_1", artifacts: [], workbenchId: "workbench_1", body: "done",
        createdAt: "2026-07-29T10:00:00.000Z", isLate: false,
        partnerRevisionId: partner.partnerRevisionId, runId: "partner_run:action_1", workId: "work_1",
      };
      const first = await repository.record(createWorkResult({
        ...base, resultId: "result_completed", status: "COMPLETED",
      }));
      const conflict = await repository.record(createWorkResult({
        ...base, body: "conflicting failure", createdAt: "2026-07-29T10:01:00.000Z",
        resultId: "result_failed", status: "FAILED",
      }));

      expect(first.isAuthoritative).toBe(true);
      expect(conflict.isAuthoritative).toBe(false);
      expect(database.transaction((connection) => connection.prepare(
        "SELECT result_id, is_authoritative FROM work_results ORDER BY created_at, result_id",
      ).all())).toEqual([
        { is_authoritative: 1, result_id: "result_completed" },
        { is_authoritative: 0, result_id: "result_failed" },
      ]);
      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_items WHERE work_id = 'work_1'",
      ).get())).toEqual({ status: "COMPLETED" });
      const projection = database.transaction((connection) => connection.prepare(
        "SELECT recent_results_json FROM workbench_task_projections WHERE workbench_id = 'workbench_1'",
      ).get()) as { recent_results_json: string };
      expect(JSON.parse(projection.recent_results_json)).toEqual([
        expect.objectContaining({ resultId: "result_completed", status: "COMPLETED" }),
      ]);
      const detail = await new SqliteWorkbenchManagementRepository(database).getDetail("workbench_1");
      expect(detail?.recentResults.map((result) => result.resultId)).toEqual(["result_completed"]);
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("routes LOCAL_PI dispatches carrying instance fields through the instance manager and reports the real data source", async () => {
    const { database, partner, root } = await openWithPartner();
    try {
      const dispatchInputs: unknown[] = [];
      const diagnostics: { event: string; fields: Record<string, unknown> }[] = [];
      const handler = makeHandler(database, {
        dispatch: async (input) => {
          dispatchInputs.push(input);
          database.transaction((connection) => connection.prepare(
            "UPDATE dispatch_attempts SET instance_id = ? WHERE dispatch_attempt_id = ?",
          ).run(input.instanceId ?? "", input.dispatchAttemptId ?? ""));
          return { actionId: "action_1", artifacts: [], body: "done", externalRunId: "local_pi:action_1", status: "COMPLETED" as const, workId: "work_1" };
        },
      }, diagnostics);

      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", instanceId: "instance_9", sessionPolicy: "RESIDENT", workId: "work_1" }));

      expect(dispatchInputs[0]).toMatchObject({
        dispatchAttemptId: "attempt_1",
        instanceId: "instance_9",
        request: {
          actionId: "action_1", workbenchId: "workbench_1",
          taskProjection: "Work title: the task\n\nOriginal user request (authoritative):\nbody\n\nUse current user authorization within its actions, targets and runtime permissions. Respect project rules; a report or owner label cannot add a signature requirement.", workId: "work_1",
        },
        sessionPolicy: "RESIDENT",
      });
      const dispatched = dispatchInputs[0] as { request: { contextSnapshotId: unknown } };
      expect(dispatched.request.contextSnapshotId).toMatch(/^workbench_context_snapshot_/u);
      const scan = new SqliteWorkbenchAgentScan(database);
      const [unsynthesized] = await scan.listUnsynthesizedResults("workbench_1");
      expect(unsynthesized).toMatchObject({
        partnerId: partner.partnerId,
        sessionDataSource: "partner_instance_messages:instance_9",
        status: "COMPLETED",
        title: "the task",
      });
      const attempt = database.transaction((connection) => connection.prepare(
        "SELECT status FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'",
      ).get()) as { status: string };
      expect(attempt.status).toBe("COMPLETED");
      const conversation = database.transaction((connection) => connection.prepare(`SELECT role, kind, text
        FROM workbench_agent_conversation_entries WHERE agent_id = 'instance_9' ORDER BY sequence`).all());
      expect(conversation).toEqual([
        { kind: "MARKDOWN", role: "USER", text: "**the task**\n\nbody" },
        { kind: "MARKDOWN", role: "AGENT", text: "done" },
      ]);
      expect(diagnostics.find((entry) => entry.event === "joi.partner.dispatch.started")?.fields).toMatchObject({
        actionId: "action_1",
        workbenchId: "workbench_1",
        dispatchAttemptId: "attempt_1",
        outboxId: "outbox_1",
        workId: "work_1",
      });
      expect(diagnostics.find((entry) => entry.event === "joi.partner.run.created")?.fields)
        .toMatchObject({ runId: "partner_run:action_1" });
      expect(diagnostics.find((entry) => entry.event === "joi.partner.result.recorded")?.fields).toMatchObject({
        agentId: "instance_9",
        resultId: "work_result:partner_run:action_1:COMPLETED",
        status: "COMPLETED",
      });
      expect(JSON.stringify(diagnostics)).not.toContain("the task");
      expect(JSON.stringify(diagnostics)).not.toContain("done");
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("replaces one live run snapshot in place and commits the terminal conversation without duplicates", async () => {
    const { database, root } = await openWithPartner();
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    try {
      let liveRows: unknown[] = [];
      let pendingRows=0;
      let builtSnapshots = 0;
      const clock = new TestClock();
      const handler = makeHandler(database, {
        dispatch: async (rawInput) => {
          const input = rawInput as typeof rawInput & {
            onConversation?: (event: { conversation: () => { kind: "MARKDOWN"; role: "AGENT" | "USER"; text: string }[]; instanceId: string }) => Promise<void>;
          };
          database.transaction((connection) => connection.prepare(
            "UPDATE dispatch_attempts SET instance_id = ? WHERE dispatch_attempt_id = ?",
          ).run("instance_9", input.dispatchAttemptId ?? ""));
          expect(input.onConversation).toBeTypeOf("function");
          const snapshot = (text: string) => () => {
            builtSnapshots += 1;
            return [
              { kind: "MARKDOWN" as const, role: "USER" as const, text: "the task" },
              { kind: "MARKDOWN" as const, role: "AGENT" as const, text },
            ];
          };
          await input.onConversation?.({ conversation: snapshot("正在生成"), instanceId: "instance_9" });
          // Inside the throttle window the snapshot must not be built at all: the copy is the
          // cost, and a discarded frame must not pay it.
          await input.onConversation?.({ conversation: snapshot("正在生成安全结论"), instanceId: "instance_9" });
          expect(builtSnapshots).toBe(1);
          // Live snapshots are throttled (display-only; #complete rewrites the authoritative
          // conversation); advance past the throttle window so the second snapshot lands.
          clock.advance(600);
          await input.onConversation?.({ conversation: snapshot("正在生成安全结论"), instanceId: "instance_9" });
          expect(builtSnapshots).toBe(2);
          await input.onConversation?.({conversation:snapshot("整理中"),instanceId:"instance_9"});
          await input.onConversation?.({conversation:snapshot("完成最后一段"),instanceId:"instance_9"});
          expect(builtSnapshots).toBe(2);
          clock.advance(550);
          await vi.advanceTimersByTimeAsync(550);
          pendingRows=builtSnapshots;
          await input.onConversation?.({conversation:snapshot("收尾"),instanceId:"instance_9"});
          liveRows = database.transaction((connection) => connection.prepare(`SELECT role, kind, text
            FROM workbench_agent_conversation_entries WHERE agent_id = 'instance_9' ORDER BY sequence`).all());
          return {
            actionId: "action_1", artifacts: [], body: "最终结论", conversation: [
              { kind: "MARKDOWN" as const, role: "USER" as const, text: "the task" },
              { kind: "MARKDOWN" as const, role: "AGENT" as const, text: "最终结论" },
            ],
            externalRunId: "local_pi:action_1", instanceId: "instance_9", status: "COMPLETED" as const, workId: "work_1",
          };
        },
      }, [], undefined, async () => undefined, clock);

      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", instanceId: "instance_9", workId: "work_1" }));

      await vi.advanceTimersByTimeAsync(550);
      expect(pendingRows).toBe(3);
      expect(builtSnapshots).toBe(3);
      expect(liveRows).toEqual([
        { kind: "MARKDOWN", role: "USER", text: "the task" },
        { kind: "MARKDOWN", role: "AGENT", text: "完成最后一段" },
      ]);
      expect(database.transaction((connection) => connection.prepare(`SELECT role, kind, text
        FROM workbench_agent_conversation_entries WHERE agent_id = 'instance_9' ORDER BY sequence`).all())).toEqual([
        { kind: "MARKDOWN", role: "USER", text: "the task" },
        { kind: "MARKDOWN", role: "AGENT", text: "最终结论" },
      ]);
    } finally {
      vi.useRealTimers();
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("records a safe FAILED result when instance preflight rejects the dispatch", async () => {
    const { database, root } = await openWithPartner();
    try {
      const diagnostics: { event: string; fields: Record<string, unknown> }[] = [];
      const handler = makeHandler(database, {
        dispatch: async () => { throw wrapPartnerRunFailure(
          Object.assign(new Error("private requested id"), { code: "partner_instance_unavailable" }),
          { phase: "EXECUTION", sideEffectState: "NONE" },
        ); },
      }, diagnostics);
      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", sessionPolicy: "EPHEMERAL", workId: "work_1" }));
      const attempt = database.transaction((connection) => connection.prepare(
        "SELECT status FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'",
      ).get()) as { status: string };
      expect(attempt.status).toBe("FAILED");
      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_items WHERE work_id = 'work_1'",
      ).get())).toEqual({ status: "FAILED" });
      expect(diagnostics.find((entry) => entry.event === "joi.partner.result.recorded")?.fields).toMatchObject({
        phase: "EXECUTION", reasonCode: "partner_instance_unavailable", retryable: false, sideEffectState: "NONE", status: "FAILED",
      });
      expect(JSON.stringify(diagnostics)).not.toContain("private requested id");
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("projects a local CLI invocation failure as a safe Agent error entry", async () => {
    const { database, root } = await openWithPartner();
    try {
      const handler = makeHandler(database, {
        dispatch: async (input) => {
          database.transaction((connection) => connection.prepare(
            "UPDATE dispatch_attempts SET instance_id = ? WHERE dispatch_attempt_id = ?",
          ).run("instance_9", input.dispatchAttemptId ?? ""));
          await input.onConversation?.({ instanceId: "instance_9", conversation: () => [
            { kind: "MARKDOWN", role: "USER", text: "original task", createdAt: "2026-07-29T10:00:00.000Z" },
            { kind: "TOOL_CALL", role: "TOOL", toolName: "read", createdAt: "2026-07-29T10:01:00.000Z" },
          ] });
          throw wrapPartnerRunFailure(
            Object.assign(new Error("PRIVATE local CLI output"), { code: "local_cli_run_failed" }),
            { phase: "ENGINE", sideEffectState: "UNKNOWN" },
          );
        },
      });

      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", instanceId: "instance_9", workId: "work_1" }));

      const rows = database.transaction((connection) => connection.prepare(`SELECT role, kind, text
        FROM workbench_agent_conversation_entries WHERE agent_id = 'instance_9' ORDER BY sequence`).all()) as { kind: string; role: string; text: string }[];
      expect(rows.at(-1)).toMatchObject({ kind: "ERROR", role: "AGENT" });
      expect(rows.at(-1)?.text).toContain("reasonCode=local_cli_run_failed");
      expect(rows[0]).toMatchObject({ role: "USER", text: "original task" });
      expect(rows[1]).toMatchObject({ role: "TOOL", kind: "TOOL_CALL" });
      expect(JSON.stringify(rows)).not.toContain("PRIVATE local CLI output");
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("salvages and verifies partial artifacts instead of replaying an unknown-side-effect run", async () => {
    const { database, root } = await openWithPartner();
    try {
      database.transaction((connection) => connection.prepare(
        "UPDATE work_items SET intent_json = ? WHERE work_id = 'work_1'",
      ).run(JSON.stringify({ acceptanceChecks: [{ kind: "FILE_EXISTS", relativePath: "report.md" }] })));
      let verifiedArtifacts: unknown;
      const handler = makeHandler(database, {
        dispatch: async () => {
          throw wrapPartnerRunFailure(
            Object.assign(new Error("PRIVATE provider body"), {
              code: "http_400",
              partialArtifacts: [{ artifactRef: "workspace:report.md", mimeType: "text/markdown", name: "report.md", size: 321 }],
            }),
            { phase: "MODEL", sideEffectState: "OBSERVED" },
          );
        },
      }, [], {
        verify: async (input) => {
          verifiedArtifacts = (input as { artifacts?: unknown }).artifacts;
          return { status: "PASSED" };
        },
      });

      await handler.handle(baseRecord({
        actionId: "action_1", dispatchAttemptId: "attempt_1", instanceId: "instance_9", workId: "work_1",
      }));

      expect(verifiedArtifacts).toEqual([
        { artifactRef: "workspace:report.md", mimeType: "text/markdown", name: "report.md", size: 321 },
      ]);
      expect(database.transaction((connection) => connection.prepare(
        "SELECT status, artifacts_json FROM work_results WHERE work_id = 'work_1'",
      ).get())).toEqual({
        artifacts_json: JSON.stringify([
          { artifactRef: "workspace:report.md", mimeType: "text/markdown", name: "report.md", size: 321 },
        ]),
        status: "COMPLETED",
      });
      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_items WHERE work_id = 'work_1'",
      ).get())).toEqual({ status: "COMPLETED" });
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("preserves pre-execution Skill failure facts and stores an actionable safe result body", async () => {
    const { database, root } = await openWithPartner();
    try {
      const handler = makeHandler(database, {
        dispatch: async () => {
          throw wrapPartnerRunFailure(
            Object.assign(new Error("PRIVATE selected path"), { code: "partner_skill_ref_invalid" }),
            { phase: "CONFIGURATION", sideEffectState: "NONE" },
          );
        },
      });
      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", sessionPolicy: "EPHEMERAL", workId: "work_1" }));

      const stored = database.transaction((connection) => connection.prepare(`SELECT b.body
        FROM work_results r JOIN work_result_bodies b ON b.body_ref = r.body_ref
        WHERE r.work_id = 'work_1'`).get()) as { body: string };
      expect(stored.body).toContain("phase=CONFIGURATION");
      expect(stored.body).toContain("reasonCode=partner_skill_ref_invalid");
      expect(stored.body).toContain("sideEffectState=NONE");
      expect(stored.body).toContain("No partner model or tool was started");
      expect(stored.body).toContain("reselect an installed Skill");
      expect(stored.body).not.toContain("PRIVATE selected path");
      expect(stored.body).not.toContain("phase=EXECUTION");
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it.each(["WAITING_INPUT", "WAITING_AUTH"] as const)("keeps %s runs actionable as waiting Work", async (status) => {
    const { database, root } = await openWithPartner();
    try {
      const handler = makeHandler(database, {
        dispatch: async () => ({
          actionId: "action_1", artifacts: [], body: "waiting", externalRunId: "local_pi:action_1",
          status, workId: "work_1",
        }),
      });
      await handler.handle(baseRecord({
        actionId: "action_1", dispatchAttemptId: "attempt_1", sessionPolicy: "EPHEMERAL", workId: "work_1",
      }));

      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_items WHERE work_id = 'work_1'",
      ).get())).toEqual({ status: "WAITING" });
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("does not replace a committed COMPLETED result with UNKNOWN when result notification fails", async () => {
    const { database, root } = await openWithPartner();
    try {
      const handler = makeHandler(database, {
        dispatch: async () => ({
          actionId: "action_1", artifacts: [], body: "done", externalRunId: "local_pi:action_1",
          status: "COMPLETED" as const, workId: "work_1",
        }),
      }, [], undefined, async () => { throw new Error("result notification failed"); });

      await expect(handler.handle(baseRecord({
        actionId: "action_1", dispatchAttemptId: "attempt_1", instanceId: "instance_9",
        sessionPolicy: "RESIDENT", workId: "work_1",
      }))).rejects.toThrow("result notification failed");

      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_results WHERE work_id = 'work_1' ORDER BY created_at, result_id",
      ).all())).toEqual([{ status: "COMPLETED" }]);
      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'",
      ).get())).toEqual({ status: "COMPLETED" });
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("recovers RUNNING instance-linked attempts through the orphan manager instead of redelivery", async () => {
    const { database, partner, root } = await openWithPartner();
    try {
      database.transaction((connection) => {
        connection.prepare(`INSERT INTO workbench_context_snapshots
          (context_snapshot_id, workbench_id, work_id, persona_revision_id, safe_context_json, memory_summary_refs_json, created_at)
          VALUES ('context_existing', 'workbench_1', 'work_1', 'persona_1', '{}', '[]', '2026-07-29T10:00:00.000Z')`).run();
        connection.prepare("UPDATE dispatch_attempts SET instance_id = 'instance_9' WHERE dispatch_attempt_id = 'attempt_1'").run();
        connection.prepare(`INSERT INTO partner_runs
          (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind, external_run_id, status, created_at, updated_at, context_snapshot_id)
          VALUES ('partner_run:action_1', 'attempt_1', 'action_1', 'workbench_1', 'work_1', ?, 'LOCAL_PI', 'local_pi:action_1', 'RUNNING', '2026-07-29T10:00:00.000Z', '2026-07-29T10:00:00.000Z', 'context_existing')`).run(partner.partnerRevisionId);
      });
      const dispatchInputs: unknown[] = [];
      const handler = makeHandler(database, {
        dispatch: async (input) => {
          dispatchInputs.push(input);
          return { actionId: "action_1", artifacts: [], body: "done", externalRunId: "local_pi:action_1", status: "COMPLETED" as const, workId: "work_1" };
        },
      });
      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", instanceId: "instance_9", sessionPolicy: "RESIDENT", workId: "work_1" }));
      expect(dispatchInputs).toHaveLength(0);
      await handler.finalizeOrphan({ dispatchAttemptId: "attempt_1", instanceStatus: "IDLE", kind: "LOCAL_PI", runId: "partner_run:action_1" });
      expect(dispatchInputs).toHaveLength(0);
      const attempt = database.transaction((connection) => connection.prepare(
        "SELECT status FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt_1'",
      ).get()) as { status: string };
      expect(attempt.status).toBe("UNKNOWN");
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("archives a late result without reopening canceled work or enqueueing it for joi integration", async () => {
    const { database, partner, root } = await openWithPartner();
    try {
      database.transaction((connection) => {
        connection.prepare(`INSERT INTO workbench_context_snapshots
          (context_snapshot_id, workbench_id, work_id, persona_revision_id, safe_context_json, memory_summary_refs_json, created_at)
          VALUES ('context_late', 'workbench_1', 'work_1', 'persona_1', '{}', '[]', '2026-07-29T10:00:00.000Z')`).run();
        connection.prepare("UPDATE work_items SET status = 'CANCELED' WHERE work_id = 'work_1'").run();
        connection.prepare("UPDATE dispatch_attempts SET instance_id = 'instance_9', status = 'RUNNING' WHERE dispatch_attempt_id = 'attempt_1'").run();
        connection.prepare(`INSERT INTO partner_runs
          (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind, external_run_id, status, created_at, updated_at, context_snapshot_id)
          VALUES ('partner_run:action_1', 'attempt_1', 'action_1', 'workbench_1', 'work_1', ?, 'LOCAL_PI', 'local_pi:action_1', 'RUNNING', '2026-07-29T10:00:00.000Z', '2026-07-29T10:00:00.000Z', 'context_late')`).run(partner.partnerRevisionId);
      });
      const handler = makeHandler(database, {
        dispatch: async () => ({ actionId: "action_1", artifacts: [], body: "late body", externalRunId: "local_pi:action_1", status: "COMPLETED" as const, workId: "work_1" }),
      });
      // The execution started before cancellation; only its result arrives now.
      // Redelivering canceled work is not a valid way to simulate a late result.
      await handler.complete({
        prepared: { actionId: "action_1", attemptCount: 0, dispatchAttemptId: "attempt_1", kind: "LOCAL_PI", outboxId: "outbox_1", workId: "work_1" },
        output: { kind: "terminal", status: "COMPLETED", artifacts: [], body: "late body" },
      });

      // Late results are non-authoritative: the workbench traversal must never fold them into synthesis.
      await expect(new SqliteWorkbenchAgentScan(database).listUnsynthesizedResults("workbench_1")).resolves.toEqual([]);
      expect(database.transaction((connection) => connection.prepare(
        "SELECT is_late, status FROM work_results WHERE work_id = 'work_1'",
      ).get())).toEqual({ is_late: 1, status: "COMPLETED" });
      expect(database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_items WHERE work_id = 'work_1'",
      ).get())).toEqual({ status: "CANCELED" });
      const projection = database.transaction((connection) => connection.prepare(
        "SELECT recent_results_json FROM workbench_task_projections WHERE workbench_id = 'workbench_1'",
      ).get()) as { recent_results_json: string };
      expect(JSON.parse(projection.recent_results_json)).toEqual([
        expect.objectContaining({ resultId: "work_result:partner_run:action_1:COMPLETED", status: "COMPLETED" }),
      ]);
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it.each(["legacy", "semantic", "invalid"])("creates an ephemeral A2A Agent card and archives %s text without raw data payloads", async mode => {
    const handoff = { version: 1, conclusion: "PRIVATE_A2A_HANDOFF", requirementIds: [], evidenceResultIds: [], artifactRefs: [], unresolved: [], conflicts: [] };
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-dispatch-a2a-agent-"));
    const database = await openRuntimeDatabaseFixture(path.join(root, "runtime.sqlite"));
    try {
      database.transaction((connection) => connection.prepare(`INSERT INTO agent_connections
        (agent_connection_id, name, card_url, status, created_at, updated_at)
        VALUES ('remote_1', '远程研究员', 'http://agent.invalid/card', 'ACTIVE', ?, ?)`)
        .run("2026-07-29T10:00:00.000Z", "2026-07-29T10:00:00.000Z"));
      const revision = database.transaction((connection) => connection.prepare(
        "SELECT active_revision_id FROM partners WHERE partner_id = 'partner_remote_1'",
      ).get()) as { active_revision_id: string };
      seedDispatchFixture(database, revision.active_revision_id);
      const effectiveRequirements = "完整有效需求：仅核对最终裁决；以 bot 身份回复；使用 Markdown；外部原因不建议代码降级。";
      database.transaction((connection) => {
        connection.prepare("UPDATE work_items SET intent_json = ? WHERE work_id = 'work_1'")
          .run(JSON.stringify({ briefVersion: 2, instructions: effectiveRequirements, acceptanceChecks: [{ kind: "BODY_PRESENT" }] }));
        connection.prepare("UPDATE joi_inbox_messages SET body = ? WHERE input_id = 'input_1'")
          .run("旧要求：使用用户身份\n[用户补充] 以 bot 身份回复\n[用户补充] 外部原因不建议代码降级");
      });
      const contexts = new SqliteWorkbenchContextRepository(database);
      const handler = new SqlitePartnerDispatchDelivery({
        agentConversations: new SqliteWorkbenchAgentRepository(database),
        clock: new TestClock(),
        contextAssembler: new WorkbenchContextAssembler({ workbenches: new LegacyLifeStoreAdapter(database), clock: new TestClock(), ids: new TestIds(), projections: contexts, snapshots: contexts }),
        contexts: { loadForExecution: async (id) => {
          const execution = await contexts.loadForExecution(id);
          return execution === null ? null : { ...execution, promptSection: `${execution.promptSection}\nPRIVATE_GOAL_EVIDENCE`, evidence: {
            inline: "PRIVATE_GOAL_EVIDENCE", selfContainedInline: "PRIVATE_GOAL_EVIDENCE FULL_REMOTE_CONCLUSION_TAIL", index: "native-input-index", files: [{ name: "result-0.txt", body: "NATIVE_ONLY_FILE_BODY" }],
          } };
        } },
        database,
        gateway: {
          recover: async () => { throw new Error("unexpected recovery"); },
          startWithResult: async (input) => {
            expect(JSON.stringify(input.parts)).toContain("PRIVATE_GOAL_EVIDENCE");
            expect(JSON.stringify(input.parts)).toContain("FULL_REMOTE_CONCLUSION_TAIL");
            expect(input.messageId).toBe("action_1");
            expect(JSON.stringify(input.parts)).not.toContain(root);
            expect(JSON.stringify(input.parts)).not.toContain("native-input-index");
            expect(JSON.stringify(input.parts)).not.toContain("NATIVE_ONLY_FILE_BODY");
            expect(JSON.stringify(input.parts)).not.toContain("Evidence index (read-only input)");
            expect(JSON.stringify(input.parts)).toContain(effectiveRequirements);
            expect(JSON.stringify(input.parts)).not.toContain("[用户补充]");
            expect(JSON.stringify(input.parts)).not.toContain("使用用户身份");
            return {
              invocation: {
                agentConnectionId: "remote_1", createdAt: "2026-07-29T10:00:00.000Z", invocationId: "invocation_remote_1",
                lastActivityAt: "2026-07-29T10:00:00.000Z", messageId: "action_1", request: { parts: [] }, sendAttempts: 1,
                status: "COMPLETED" as const, updatedAt: "2026-07-29T10:00:00.000Z",
              },
              output: { artifacts: [], parts: [{ data: "远程工作完成", kind: "text" }, { data: "PRIVATE_A2A_PAYLOAD", kind: "data" },
                ...(mode === "legacy" ? [] : [
                  { kind: "data", data: { joiWorkHandoff: { ...handoff, conclusion: "SUPERSEDED_PRIVATE_HANDOFF" } } },
                  { kind: "data", data: { joiWorkHandoff: mode === "semantic" ? handoff : { ...handoff, verification: "PASSED" } } },
                ])] },
            };
          },
        },
        instances: { dispatch: async () => { throw new Error("instance dispatch must not be used for A2A"); } },
        leases: { acquire: async () => null, release: async () => undefined },
        partners: new SqlitePartnerRegistryRepository(database),
        results: new SqliteWorkResultRepository(database),
      });
      await handler.handle(baseRecord({ actionId: "action_1", dispatchAttemptId: "attempt_1", workId: "work_1" }));

      expect(database.transaction((connection) => connection.prepare(`SELECT backing_kind, session_policy
        FROM workbench_agent_sessions WHERE workbench_id = 'workbench_1'`).get())).toEqual({ backing_kind: "A2A_RUN", session_policy: "EPHEMERAL" });
      const displayText = database.transaction((connection) => connection.prepare(`SELECT text
        FROM workbench_agent_conversation_entries ORDER BY sequence`).all()) as { text: string | null }[];
      expect(displayText.map((row) => row.text).join("\n")).toContain("远程工作完成");
      expect(displayText.map((row) => row.text).join("\n")).toContain(effectiveRequirements);
      expect(displayText.map((row) => row.text).join("\n")).not.toContain("[用户补充]");
      expect(displayText.map((row) => row.text).join("\n")).not.toContain("PRIVATE_A2A_PAYLOAD");
      expect(displayText.map((row) => row.text).join("\n")).not.toContain("PRIVATE_GOAL_EVIDENCE");
      expect(displayText.map((row) => row.text).join("\n")).not.toMatch(/PRIVATE_A2A_HANDOFF|SUPERSEDED_PRIVATE_HANDOFF/u);
      const saved = database.transaction(db => db.prepare("SELECT handoff_status,handoff_json FROM work_results").get());
      expect(saved?.handoff_status).toBe(mode === "legacy" ? "MISSING" : mode === "semantic" ? "PROVIDED" : "INVALID");
      if (mode === "semantic") expect(JSON.parse(String(saved?.handoff_json))).toEqual(handoff);
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });
});
