import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { PartnerRegistryService } from "../../src/main/application/partners/partner-registry-service.js";
import { WorkOrchestrationService } from "../../src/main/application/work/work-orchestration-service.js";
import { createWorkResult } from "../../src/main/domain/work/work-result.js";
import { SqlitePartnerDispatchClaims } from "../../src/main/infrastructure/a2a/partner-dispatch-delivery-adapter.js";
import { SqlitePartnerRegistryRepository } from "../../src/main/infrastructure/persistence/sqlite-partner-registry-repository.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteWorkPlanRepository } from "../../src/main/infrastructure/persistence/sqlite-work-plan-repository.js";
import { SqliteWorkResultRepository } from "../../src/main/infrastructure/persistence/sqlite-work-result-repository.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { loadGoalCheckCandidate } from "../../src/main/infrastructure/persistence/sqlite-goal-lifecycle.js";
import { transitionGoalControl } from "../../src/main/domain/work/goal-control-transition.js";
import { TestClock, TestIds } from "../support/runtime-fixture.js";
import { openRuntimeDatabaseFixture } from "../support/runtime-database-fixture.js";

const NOW = "2026-09-04T10:00:00.000Z";

async function openFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "joi-dependency-gate-"));
  const database = await openRuntimeDatabaseFixture(path.join(root, "runtime.sqlite"));
  const clock = new TestClock();
  const ids = new TestIds();
  const partners = new PartnerRegistryService({ clock, ids, repository: new SqlitePartnerRegistryRepository(database) });
  const partner = await partners.add({ capabilities: [], displayName: "Local", kind: "local-pi", skills: [], tools: [] });
  database.transaction((connection) => {
    connection.prepare(`INSERT INTO workbenches
      (workbench_id, name, persona_revision_id, persona_summary, scope_summary, project_label, memory_namespace_id, status, created_at, updated_at)
      VALUES ('workbench_1', 'A', 'persona_1', 'summary', 'scope', 'project', 'memory_namespace_1', 'ACTIVE', ?, ?)`).run(NOW, NOW);
    connection.prepare(`INSERT INTO joi_inbox_messages (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
      VALUES ('input_1', 'idem_1', 'body', 'ROUTED', 'workbench_1', ?, ?)`).run(NOW, NOW);
    connection.prepare(`INSERT INTO joi_turns (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
      VALUES ('turn_1', 'input_1', 'workbench_1', 'joi_session:workbench_1', 'RUNNING', ?, ?)`).run(NOW, NOW);
    connection.prepare(`INSERT INTO dispatch_plans (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
      VALUES ('plan_1', 'turn_1', '{}', '{}', ?)`).run(NOW);
  });
  return { clock, database, ids, partner, partners, partnerRevisionId: partner.partnerRevisionId, root };
}

function seedWork(
  connection: DatabaseSync,
  input: { dependsOn?: string[]; intent?: unknown; partnerRevisionId: string; run?: boolean; status: string; workId: string },
): void {
  connection.prepare(`INSERT INTO work_items
    (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
    VALUES (?, 'workbench_1', 'input_1', ?, ?, 'READ', ?, ?, ?)`).run(
    input.workId, input.workId, JSON.stringify(input.intent ?? {}), input.status, NOW, NOW,
  );
  const outboxId = `outbox_${input.workId}`;
  const actionId = `action_${input.workId}`;
  const attemptId = `attempt_${input.workId}`;
  connection.prepare(`INSERT INTO outbox (outbox_id, kind, payload_json, status, attempt_count, available_at, created_at)
    VALUES (?, 'partner.dispatch', ?, 'PENDING', 0, ?, ?)`).run(
    outboxId, JSON.stringify({ actionId, dispatchAttemptId: attemptId, workId: input.workId }), NOW, NOW,
  );
  connection.prepare(`INSERT INTO dispatch_attempts
    (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at, outbox_id)
    VALUES (?, 'plan_1', ?, ?, 1, ?, 'PENDING', ?, ?, ?)`).run(
    attemptId, input.workId, input.partnerRevisionId, actionId, NOW, NOW, outboxId,
  );
  for (const dependsOn of input.dependsOn ?? []) {
    connection.prepare("INSERT INTO work_dependencies (work_id, depends_on_work_id) VALUES (?, ?)").run(input.workId, dependsOn);
  }
  if (input.run === true) {
    connection.prepare(`INSERT INTO partner_runs
      (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind, external_run_id, status, created_at, updated_at)
      VALUES (?, ?, ?, 'workbench_1', ?, ?, 'LOCAL_PI', ?, 'RUNNING', ?, ?)`).run(
      `run_${input.workId}`, attemptId, actionId, input.workId, input.partnerRevisionId, `local:${input.workId}`, NOW, NOW,
    );
  }
}

function workFacts(database: Awaited<ReturnType<typeof openFixture>>["database"]) {
  return database.transaction((connection) => (
    connection.prepare("SELECT work_id, status, cancel_reason FROM work_items ORDER BY work_id").all()
  )) as { cancel_reason: string | null; status: string; work_id: string }[];
}

describe("work dependency gate and failure cascade", () => {
  it("AC-67 queues review behind all implementation Work while independent Work remains dispatchable", async () => {
    const fixture = await openFixture();
    try {
      const reviewer = await fixture.partners.add({ capabilities: [], displayName: "Reviewer", kind: "local-pi", skills: [], tools: ["read"] });
      const service = new WorkOrchestrationService({
        clock: fixture.clock, ids: fixture.ids, partners: fixture.partners,
        policy: { evaluate: () => Promise.resolve({ allowed: true }) },
        repository: new SqliteWorkPlanRepository(fixture.database),
      });
      const plan = await service.plan({
        inputId: "input_1", turnId: "turn_1", workbenchId: "workbench_1",
        dependencies: [{ dependsOnKey: "implement-a", workKey: "review" }, { dependsOnKey: "implement-b", workKey: "review" }],
        work: [
          ...["implement-a", "implement-b"].map(key => ({
            key, title: key, partnerId: fixture.partner.partnerId, accessMode: "WRITE" as const,
            executionNeeds: ["FILE_WRITE" as const], instructions: "Implement the assigned change and report verification.", acceptanceChecks: [{ kind: "BODY_PRESENT" as const }],
          })),
          { key: "independent", title: "independent", partnerId: fixture.partner.partnerId, accessMode: "READ", executionNeeds: [], instructions: "Inspect unrelated reference material.", acceptanceChecks: [{ kind: "BODY_PRESENT" }] },
          { key: "review", title: "review", partnerId: reviewer.partnerId, accessMode: "READ", executionNeeds: [], instructions: "Review both completed changes and their verification evidence.", acceptanceChecks: [{ kind: "BODY_PRESENT" }] },
        ],
      });
      const rows = fixture.database.transaction(connection => connection.prepare("SELECT title, work_id FROM work_items").all()) as { title: string; work_id: string }[];
      const workIds = new Map(rows.map(row => [row.title, row.work_id]));
      const id = (title: string) => {
        const workId = workIds.get(title);
        if (workId === undefined) throw new Error("missing fixture Work");
        return workId;
      };
      expect(plan.waves).toEqual([[id("implement-a"), id("implement-b"), id("independent")], [id("review")]]);
      const claims = new SqlitePartnerDispatchClaims(fixture.database);
      const claimable = async (partnerId: string) => (await claims.listClaimable({ now: NOW, partnerId, workbenchId: "workbench_1" }))
        .map(claim => (JSON.parse(claim.payloadJson) as { workId: string }).workId);
      expect(await claimable(fixture.partner.partnerId)).toEqual(expect.arrayContaining([id("implement-a"), id("implement-b"), id("independent")]));
      expect(await claimable(reviewer.partnerId)).toEqual([]);
      const complete = (key: string) => fixture.database.transaction(connection => {
        connection.prepare("UPDATE work_items SET status = 'COMPLETED', updated_at = ? WHERE work_id = ?").run(NOW, id(key));
      });
      complete("implement-b");
      expect(await claimable(reviewer.partnerId)).toEqual([]);
      complete("implement-a");
      expect(await claimable(reviewer.partnerId)).toEqual([id("review")]);
      expect(await claimable(fixture.partner.partnerId)).toEqual([id("independent")]);
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("pauses unstarted dispatches at the goal gate but preserves a persistently started run", async () => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction((connection) => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_started" });
        connection.prepare("UPDATE outbox SET status = 'DONE' WHERE outbox_id = (SELECT outbox_id FROM dispatch_attempts WHERE work_id = 'work_started')").run();
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_queued" });
      });
      await new SqliteJoiInboxRepository(fixture.database, fixture.clock)
        .requireClarification("input_1", "question_required", "请选择验收范围");

      const claims = await new SqlitePartnerDispatchClaims(fixture.database).listClaimable({
        now: NOW,
        partnerId: fixture.partner.partnerId,
        workbenchId: "workbench_1",
      });
      expect(claims).toEqual([]);
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT status FROM partner_runs WHERE work_id = 'work_started'",
      ).get())).toEqual({ status: "RUNNING" });
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("only claims a Work once every declared predecessor has completed", async () => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction((connection) => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "PLANNED", workId: "work_a" });
        seedWork(connection, { dependsOn: ["work_a"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_b" });
        seedWork(connection, { dependsOn: ["work_b"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_c" });
      });
      const claims = new SqlitePartnerDispatchClaims(fixture.database);
      const claimable = async () => (await claims.listClaimable({ now: NOW, partnerId: fixture.partner.partnerId, workbenchId: "workbench_1" }))
        .map((claim) => (JSON.parse(claim.payloadJson) as { workId: string }).workId);

      // Only the dependency root is claimable while its successors wait.
      expect(await claimable()).toEqual(["work_a"]);

      // Completing A releases B, but C stays gated behind B.
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE work_items SET status = 'COMPLETED', updated_at = ? WHERE work_id = 'work_a'",
      ).run(NOW));
      expect(await claimable()).toEqual(["work_b"]);

      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE work_items SET status = 'COMPLETED', updated_at = ? WHERE work_id = 'work_b'",
      ).run(NOW));
      expect(await claimable()).toEqual(["work_c"]);
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("cascades a deterministic cancellation through the whole downstream closure when a Work fails", async () => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction((connection) => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_a" });
        seedWork(connection, { dependsOn: ["work_a"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_b" });
        seedWork(connection, { dependsOn: ["work_b"], partnerRevisionId: fixture.partnerRevisionId, status: "READY", workId: "work_c" });
      });
      const results = new SqliteWorkResultRepository(fixture.database);
      await results.record(createWorkResult({
        actionId: "action_work_a", artifacts: [], body: "the run failed", createdAt: NOW, isLate: false,
        partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_a", runId: "run_work_a",
        status: "FAILED", workbenchId: "workbench_1", workId: "work_a",
      }));

      expect(workFacts(fixture.database)).toEqual([
        { cancel_reason: null, status: "FAILED", work_id: "work_a" },
        { cancel_reason: "dependency_failed", status: "CANCELED", work_id: "work_b" },
        { cancel_reason: "dependency_failed", status: "CANCELED", work_id: "work_c" },
      ]);
      // No claimable residue remains for the canceled successors.
      const claims = new SqlitePartnerDispatchClaims(fixture.database);
      expect(await claims.listClaimable({ now: NOW, partnerId: fixture.partner.partnerId, workbenchId: "workbench_1" })).toEqual([]);
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it.each([
    { verification: "PASSED" as const, cancelSuccessor: false },
    { verification: "NOT_REQUIRED" as const, cancelSuccessor: false },
    { verification: "PASSED" as const, cancelSuccessor: true },
  ])("preserves the queued plan across an interrupted run ($verification, canceled=$cancelSuccessor)", async ({ verification, cancelSuccessor }) => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction(connection => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_a" });
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, dependsOn: ["work_a"], status: "PLANNED", workId: "work_b" });
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, dependsOn: ["work_b"], status: "PLANNED", workId: "work_c" });
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_independent" });
      });
      const results = new SqliteWorkResultRepository(fixture.database);
      await results.record(createWorkResult({ actionId: "action_work_a", artifacts: [], body: "Interrupted", createdAt: NOW,
        isLate: false, partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_a", runId: "run_work_a",
        status: "UNKNOWN", workbenchId: "workbench_1", workId: "work_a" }), undefined,
      { phase: "RECOVERY", reasonCode: "pi_execution_interrupted", retryable: false, sideEffectState: "UNKNOWN" });
      expect(workFacts(fixture.database).map(row => [row.work_id,row.status,row.cancel_reason])).toEqual([
        ["work_a","FAILED",null], ["work_b","PLANNED",null], ["work_c","PLANNED",null], ["work_independent","PLANNED",null],
      ]);
      const claims = new SqlitePartnerDispatchClaims(fixture.database);
      const claimable = async () => (await claims.listClaimable({ now: NOW, partnerId: fixture.partner.partnerId, workbenchId: "workbench_1" }))
        .map(claim => (JSON.parse(claim.payloadJson) as { workId: string }).workId);
      expect(await claimable()).toEqual(["work_independent"]);
      expect(fixture.database.transaction(connection => loadGoalCheckCandidate(connection,"input_1",NOW)))
        .toMatchObject({ blockedNextStep: { kind: "DISPATCH", reasonCode: "goal_interrupted_dependency_unresolved" }, stateContradiction: true });
      fixture.database.transaction(connection => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_recovery" });
        connection.prepare("UPDATE outbox SET status='DONE' WHERE outbox_id='outbox_work_recovery'").run();
        connection.prepare(`INSERT INTO work_recovery_attempts (recovery_id,source_work_id,replacement_work_id,attempt_no,strategy,status,created_at,updated_at)
          VALUES ('recovery','work_a','work_recovery',1,'SUPPLEMENT','PLANNED',?,?)`).run(NOW,NOW);
      });
      expect(await claimable()).toEqual(["work_independent"]);
      if (cancelSuccessor) await new SqliteWorkPlanRepository(fixture.database).cancel("work_b",NOW);
      await results.record(createWorkResult({ actionId: "action_work_recovery", artifacts: [], body: "Verified remaining work", createdAt: NOW,
        isLate: false, partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_recovery", runId: "run_work_recovery",
        status: "COMPLETED", verification: { status: verification }, workbenchId: "workbench_1", workId: "work_recovery" }));
      expect(await claimable()).toEqual(verification === "PASSED" && !cancelSuccessor ? ["work_b","work_independent"] : ["work_independent"]);
      expect(workFacts(fixture.database).find(row => row.work_id === "work_a")?.status).toBe("FAILED");
      expect(workFacts(fixture.database).find(row => row.work_id === "work_c")?.status).toBe(cancelSuccessor ? "CANCELED" : "PLANNED");
      if (!cancelSuccessor) {
        const latePlan = { attempts: [], briefs: [{ acceptanceChecks: [], workId: "work_late" }],
          createdAt: NOW, dependencies: [{ dependsOnWorkId: "work_a", workId: "work_late" }], dispatchPlanId: "plan_late",
          inputId: "input_1", items: [{ accessMode: "READ" as const, createdAt: NOW, status: "PLANNED" as const, title: "Late", updatedAt: NOW,
            workbenchId: "workbench_1", workId: "work_late" }], policyResults: [{ allowed: true, workId: "work_late" }], turnId: "turn_1", waves: [["work_late"]] };
        if (verification === "PASSED") {
          await new SqliteWorkPlanRepository(fixture.database).commit(latePlan);
          expect(fixture.database.transaction(connection => connection.prepare("SELECT depends_on_work_id FROM work_dependencies WHERE work_id='work_late'").get()))
            .toEqual({ depends_on_work_id: "work_recovery" });
        } else {
          // An unverified supplement cannot satisfy the interrupted predecessor, so the plan is
          // refused instead of committing a Work that no dependency gate could ever release.
          await expect(new SqliteWorkPlanRepository(fixture.database).commit(latePlan))
            .rejects.toMatchObject({ code: "work_dependency_interrupted_unresolved" });
          expect(workFacts(fixture.database).find(row => row.work_id === "work_late")).toBeUndefined();
        }
      }
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it.each([
    { failure: { phase: "RECOVERY" as const, reasonCode: "pi_execution_interrupted", retryable: false, sideEffectState: "UNKNOWN" as const }, preserved: true },
    { failure: { phase: "RECOVERY" as const, reasonCode: "pi_legacy_execution_interrupted", retryable: false, sideEffectState: "UNKNOWN" as const }, preserved: true },
    { failure: { phase: "RECOVERY" as const, reasonCode: "orphan_terminal_state_unknown", retryable: false, sideEffectState: "UNKNOWN" as const }, preserved: true },
    { failure: { phase: "RECOVERY" as const, reasonCode: "partner_run_recovery_unknown", retryable: false, sideEffectState: "OBSERVED" as const }, preserved: true },
    { failure: { phase: "RECOVERY" as const, reasonCode: "workspace_execution_interrupted", retryable: false, sideEffectState: "NONE" as const }, preserved: false },
    { failure: { phase: "RECOVERY" as const, reasonCode: "workspace_checkpoint_missing", retryable: false, sideEffectState: "NONE" as const }, preserved: false },
  ])("preserves queued successors only while the predecessor's effects are unresolved ($failure.reasonCode/$failure.sideEffectState)", async ({ failure, preserved }) => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction(connection => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_a" });
        seedWork(connection, { dependsOn: ["work_a"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_b" });
      });
      await new SqliteWorkResultRepository(fixture.database).record(createWorkResult({
        actionId: "action_work_a", artifacts: [], body: "Interrupted", createdAt: NOW, isLate: false,
        partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_a", runId: "run_work_a",
        status: "UNKNOWN", workbenchId: "workbench_1", workId: "work_a",
      }), undefined, failure);
      expect(workFacts(fixture.database).find(row => row.work_id === "work_b"))
        .toEqual(preserved ? { cancel_reason: null, status: "PLANNED", work_id: "work_b" }
          : { cancel_reason: "dependency_failed", status: "CANCELED", work_id: "work_b" });
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("cancels preserved successors once the interrupted predecessor has no admissible recovery left", async () => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction(connection => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_a" });
        seedWork(connection, { dependsOn: ["work_a"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_b" });
        seedWork(connection, { dependsOn: ["work_b"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_c" });
      });
      const results = new SqliteWorkResultRepository(fixture.database);
      await results.record(createWorkResult({ actionId: "action_work_a", artifacts: [], body: "Interrupted", createdAt: NOW,
        isLate: false, partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_a", runId: "run_work_a",
        status: "UNKNOWN", workbenchId: "workbench_1", workId: "work_a" }), undefined,
      { phase: "RECOVERY", reasonCode: "pi_execution_interrupted", retryable: false, sideEffectState: "UNKNOWN" });
      const planRecovery = (replacementWorkId: string, attemptNo: number) => fixture.database.transaction(connection => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: replacementWorkId });
        connection.prepare("UPDATE outbox SET status='DONE' WHERE outbox_id=?").run(`outbox_${replacementWorkId}`);
        connection.prepare(`INSERT INTO work_recovery_attempts (recovery_id,source_work_id,replacement_work_id,attempt_no,strategy,status,created_at,updated_at)
          VALUES (?,?,?,?,'SUPPLEMENT','PLANNED',?,?)`).run(`recovery_${replacementWorkId}`, "work_a", replacementWorkId, attemptNo, NOW, NOW);
      });
      const settle = (workId: string, status: "COMPLETED" | "FAILED") => results.record(createWorkResult({
        actionId: `action_${workId}`, artifacts: [], body: "settled", createdAt: NOW, isLate: false,
        partnerRevisionId: fixture.partnerRevisionId, resultId: `result_${workId}`, runId: `run_${workId}`,
        status, verification: { status: "NOT_REQUIRED" }, workbenchId: "workbench_1", workId,
      }));
      const runGoalCheck = async () => {
        const store = new SqliteGoalLivenessStore(fixture.database);
        const at = new Date(Date.parse(NOW) + 600_000).toISOString();
        const identity = fixture.database.transaction(connection => connection.prepare(
          "SELECT goal_input_id AS goalInputId, epoch, check_version AS checkVersion FROM joi_goal_liveness WHERE goal_input_id='input_1'",
        ).get()) as { checkVersion: number; epoch: number; goalInputId: string };
        const candidate = await store.loadCandidate(identity, at);
        if (candidate === undefined) throw new Error("missing goal check candidate");
        await store.applyCheck({ candidate, decision: transitionGoalControl(candidate, { kind: "CHECK_DUE", now: at, sourceReady: true }), now: at });
      };

      // One unverified supplement leaves a second admissible round, so the queue stays preserved.
      planRecovery("work_r1", 1);
      await settle("work_r1", "COMPLETED");
      await runGoalCheck();
      expect(workFacts(fixture.database).map(row => [row.work_id, row.status, row.cancel_reason])).toEqual([
        ["work_a", "FAILED", null], ["work_b", "PLANNED", null], ["work_c", "PLANNED", null], ["work_r1", "COMPLETED", null],
      ]);

      planRecovery("work_r2", 2);
      await settle("work_r2", "FAILED");
      await runGoalCheck();
      expect(workFacts(fixture.database).map(row => [row.work_id, row.status, row.cancel_reason])).toEqual([
        ["work_a", "FAILED", null],
        ["work_b", "CANCELED", "dependency_interrupted_unrecoverable"],
        ["work_c", "CANCELED", "dependency_interrupted_unrecoverable"],
        ["work_r1", "COMPLETED", null], ["work_r2", "FAILED", null],
      ]);
      expect(await new SqlitePartnerDispatchClaims(fixture.database)
        .listClaimable({ now: NOW, partnerId: fixture.partner.partnerId, workbenchId: "workbench_1" })).toEqual([]);
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("restores an interrupted dependency through a verified recovery chain and leaves a started successor gated", async () => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction(connection => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_a" });
        seedWork(connection, { dependsOn: ["work_a"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_b" });
        seedWork(connection, { dependsOn: ["work_a"], partnerRevisionId: fixture.partnerRevisionId, run: true, status: "PLANNED", workId: "work_started" });
      });
      const results = new SqliteWorkResultRepository(fixture.database);
      await results.record(createWorkResult({ actionId: "action_work_a", artifacts: [], body: "Interrupted", createdAt: NOW,
        isLate: false, partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_a", runId: "run_work_a",
        status: "UNKNOWN", workbenchId: "workbench_1", workId: "work_a" }), undefined,
      { phase: "RECOVERY", reasonCode: "pi_execution_interrupted", retryable: false, sideEffectState: "UNKNOWN" });
      const chain = (sourceWorkId: string, replacementWorkId: string) => fixture.database.transaction(connection => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: replacementWorkId });
        connection.prepare("UPDATE outbox SET status='DONE' WHERE outbox_id=?").run(`outbox_${replacementWorkId}`);
        connection.prepare(`INSERT INTO work_recovery_attempts (recovery_id,source_work_id,replacement_work_id,attempt_no,strategy,status,created_at,updated_at)
          VALUES (?,?,?,1,'SUPPLEMENT','PLANNED',?,?)`).run(`recovery_${replacementWorkId}`, sourceWorkId, replacementWorkId, NOW, NOW);
      });
      chain("work_a", "work_r1");
      await results.record(createWorkResult({ actionId: "action_work_r1", artifacts: [], body: "definite failure", createdAt: NOW,
        isLate: false, partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_r1", runId: "run_work_r1",
        status: "FAILED", workbenchId: "workbench_1", workId: "work_r1" }));
      chain("work_r1", "work_r2");
      await results.record(createWorkResult({ actionId: "action_work_r2", artifacts: [], body: "verified supplement", createdAt: NOW,
        isLate: false, partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_r2", runId: "run_work_r2",
        status: "COMPLETED", verification: { status: "PASSED" }, workbenchId: "workbench_1", workId: "work_r2" }));

      const dependencies = fixture.database.transaction(connection => connection.prepare(
        "SELECT work_id, depends_on_work_id FROM work_dependencies ORDER BY work_id",
      ).all()) as { depends_on_work_id: string; work_id: string }[];
      expect(dependencies).toEqual([
        { depends_on_work_id: "work_r2", work_id: "work_b" },
        { depends_on_work_id: "work_a", work_id: "work_started" },
      ]);
      const claimable = (await new SqlitePartnerDispatchClaims(fixture.database)
        .listClaimable({ now: NOW, partnerId: fixture.partner.partnerId, workbenchId: "workbench_1" }))
        .map(claim => (JSON.parse(claim.payloadJson) as { workId: string }).workId);
      expect(claimable).toEqual(["work_b"]);
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("restores the dependency chain through the production supplement path", async () => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction(connection => {
        seedWork(connection, { intent: { acceptanceChecks: [{ kind: "BODY_PRESENT" }] }, partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_a" });
        seedWork(connection, { dependsOn: ["work_a"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_b" });
      });
      const results = new SqliteWorkResultRepository(fixture.database);
      await results.record(createWorkResult({ actionId: "action_work_a", artifacts: [], body: "Interrupted", createdAt: NOW,
        isLate: false, partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_a", runId: "run_work_a",
        status: "UNKNOWN", workbenchId: "workbench_1", workId: "work_a" }), undefined,
      { phase: "RECOVERY", reasonCode: "pi_execution_interrupted", retryable: false, sideEffectState: "UNKNOWN" });
      const plans = new SqliteWorkPlanRepository(fixture.database);
      const service = new WorkOrchestrationService({
        clock: fixture.clock, ids: fixture.ids, partners: fixture.partners,
        policy: { evaluate: () => Promise.resolve({ allowed: true }) },
        recovery: plans, repository: plans,
      });
      const supplement = await service.supplement({
        acceptanceChecks: [{ kind: "BODY_PRESENT" }], accessMode: "READ",
        instructions: "Inspect the interrupted predecessor's existing effects and deliver only the remaining gap.",
        partnerId: fixture.partner.partnerId, sourceWorkId: "work_a", title: "Supplement", turnId: "turn_1", workbenchId: "workbench_1",
      });
      const replacementWorkId = supplement.waves[0]?.[0];
      if (replacementWorkId === undefined) throw new Error("missing supplemental Work");
      const attempt = fixture.database.transaction(connection => connection.prepare(
        "SELECT action_id, dispatch_attempt_id, partner_revision_id FROM dispatch_attempts WHERE work_id = ?",
      ).get(replacementWorkId)) as { action_id: string; dispatch_attempt_id: string; partner_revision_id: string };
      fixture.database.transaction(connection => connection.prepare(`INSERT INTO partner_runs
        (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind, external_run_id, status, created_at, updated_at)
        VALUES (?, ?, ?, 'workbench_1', ?, ?, 'LOCAL_PI', ?, 'RUNNING', ?, ?)`).run(
        `run_${replacementWorkId}`, attempt.dispatch_attempt_id, attempt.action_id, replacementWorkId, attempt.partner_revision_id,
        `local:${replacementWorkId}`, NOW, NOW,
      ));
      await results.record(createWorkResult({ actionId: attempt.action_id, artifacts: [], body: "verified supplement", createdAt: NOW,
        isLate: false, partnerRevisionId: attempt.partner_revision_id, resultId: `result_${replacementWorkId}`, runId: `run_${replacementWorkId}`,
        status: "COMPLETED", verification: { status: "PASSED" }, workbenchId: "workbench_1", workId: replacementWorkId }));

      const claimable = (await new SqlitePartnerDispatchClaims(fixture.database)
        .listClaimable({ now: NOW, partnerId: fixture.partner.partnerId, workbenchId: "workbench_1" }))
        .map(claim => (JSON.parse(claim.payloadJson) as { workId: string }).workId);
      expect(claimable).toEqual(["work_b"]);
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("cancels a user-canceled Work's successors with a distinct reason", async () => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction((connection) => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, status: "READY", workId: "work_a" });
        seedWork(connection, { dependsOn: ["work_a"], partnerRevisionId: fixture.partnerRevisionId, status: "PLANNED", workId: "work_b" });
      });
      const plans = new SqliteWorkPlanRepository(fixture.database);
      await expect(plans.cancel("work_a", NOW)).resolves.toEqual({ canceled: true, cascadedWorkIds: ["work_b"] });
      expect(workFacts(fixture.database)).toEqual([
        { cancel_reason: null, status: "CANCELED", work_id: "work_a" },
        { cancel_reason: "dependency_canceled", status: "CANCELED", work_id: "work_b" },
      ]);
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("cancels a new Work on arrival when it depends on an already failed predecessor", async () => {
    const fixture = await openFixture();
    try {
      fixture.database.transaction((connection) => {
        seedWork(connection, { partnerRevisionId: fixture.partnerRevisionId, run: true, status: "RUNNING", workId: "work_a" });
      });
      await new SqliteWorkResultRepository(fixture.database).record(createWorkResult({
        actionId: "action_work_a", artifacts: [], body: "the run failed", createdAt: NOW, isLate: false,
        partnerRevisionId: fixture.partnerRevisionId, resultId: "result_work_a", runId: "run_work_a",
        status: "FAILED", workbenchId: "workbench_1", workId: "work_a",
      }));

      // A later plan declares a successor against the already failed Work; the commit
      // transaction cancels it on arrival instead of leaving it unclaimable forever.
      const plans = new SqliteWorkPlanRepository(fixture.database);
      await plans.commit({
        attempts: [],
        briefs: [{ acceptanceChecks: [], workId: "work_late" }],
        createdAt: NOW,
        dependencies: [{ dependsOnWorkId: "work_a", workId: "work_late" }],
        dispatchPlanId: "plan_late",
        inputId: "input_1",
        items: [{
          accessMode: "READ", createdAt: NOW, status: "PLANNED", title: "late", updatedAt: NOW, workbenchId: "workbench_1", workId: "work_late",
        }],
        policyResults: [{ allowed: true, workId: "work_late" }],
        turnId: "turn_1",
        waves: [["work_late"]],
      });
      expect(workFacts(fixture.database).find((row) => row.work_id === "work_late")).toEqual({
        cancel_reason: "dependency_failed", status: "CANCELED", work_id: "work_late",
      });
    } finally {
      fixture.database.close();
      await rm(fixture.root, { force: true, recursive: true });
    }
  });
});
