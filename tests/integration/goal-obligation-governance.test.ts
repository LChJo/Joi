import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { readGoalClosureFacts } from "../../src/main/infrastructure/persistence/sqlite-goal-closure-facts.js";
import {
  assertHistoricalWriteNotReplayed,
  unresolvedWorkFailureSql,
} from "../../src/main/infrastructure/persistence/sqlite-work-recovery-state.js";
import { SqliteWorkbenchAgentRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-agent-repository.js";

it("GOV-01 retires only superseded host reviews without an execution owner on synthesis", async () => {
  const f = await createGoalEvidenceFixture([{}, {}]);
  try {
    const now = f.clock.now().toISOString();
    const prefix = "joi_harness_review:goal:goal:r";
    f.database.transaction((db) => {
      for (const [id, key] of [
        [prefix + "1", "harness_review_goal:goal:1"],
        [prefix + "1:q1", "harness_review_goal:goal:1:q1"],
        [prefix + "2", "harness_review_goal:goal:2"],
        ["user-message", "actual-user"],
      ] as const) {
        db.prepare(
          "INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,goal_input_id,workbench_id,created_at,updated_at) VALUES (?,?,'fixture','ROUTED','goal',?,?,?)",
        ).run(id, key, f.workbenchId, now, now);
      }
      db.prepare(
        "INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES ('live',?,?,'other','WAITING',?,?)",
      ).run(prefix + "1:q1", f.workbenchId, now, now);
    });
    await f.inbox.completeInput(f.inputId, "synthesis-turn", {
      outcome: "RESULT_SYNTHESIZED",
      completionSummary: "done",
    });
    const status = (id: string) =>
      f.database.transaction(
        (db) => db.prepare("SELECT status FROM joi_inbox_messages WHERE input_id=?").get(id)?.status,
      );
    expect(status(prefix + "1")).toBe("CONSUMED");
    expect(
      f.database.transaction(
        (db) =>
          db.prepare("SELECT result_revision FROM joi_superseded_review_receipts WHERE input_id=?").get(prefix + "1")
            ?.result_revision,
      ),
    ).toBe(2);
    for (const id of [prefix + "1:q1", prefix + "2", "user-message"]) expect(status(id)).toBe("ROUTED");
  } finally {
    await f.close();
  }
});

it("GOV-02 admits scoped fog disposition only with current read evidence, and expires it on new results", async () => {
  const f = await createGoalEvidenceFixture([{}]);
  try {
    const now = f.clock.now().toISOString();
    const harness = new SqliteJoiHarnessRepository(f.database);
    await harness.createMap({ goalInputId: "goal", workbenchId: f.workbenchId, now });
    await harness.synchronizeWorkPaths({ now });
    const { fogId } = await harness.noteFog({
      goalInputId: "goal",
      note: "Is the component installed?",
      turnId: "synthesis-turn",
    });
    const optional = await harness.noteFog({
      goalInputId: "goal",
      note: "Optional formatting improvement",
      turnId: "synthesis-turn",
    });
    const related = await harness.noteFog({
      goalInputId: "goal",
      note: "Does the installed component exist at its expected target?",
      turnId: "synthesis-turn",
    });
    const req = {
      id: "component",
      kind: "DELIVERABLE",
      scope: "GLOBAL",
      mandatory: true,
      text: "component installed",
      source: { sourceRevision: 1, start: 0, end: 9 },
    };
    f.database.transaction((db) => {
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(f.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(
        JSON.stringify([req, { ...req, id: "format", mandatory: false }]),
      );
      db.prepare(
        'UPDATE partner_runs SET requirements_revision=1,requirement_ids_json=\'["component","format"]\'',
      ).run();
      db.prepare("UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn'").run();
      db.prepare("UPDATE joi_inbox_messages SET requirements_revision=1 WHERE input_id=?").run(f.inputId);
    });
    const completion = {
      outcome: "RESULT_SYNTHESIZED" as const,
      completionSummary: "Verified installation",
      synthesisState: {
        version: 1 as const,
        claims: [{ statement: "Installation verified", requirementIds: ["component"], resultIds: ["result-1"], fogId }],
        unresolved: [
          {
            description: "Optional formatting",
            requirementIds: ["format"],
            resultIds: ["result-1"],
            advisory: true as const,
            fogId: optional.fogId,
          },
        ],
        conflicts: [],
      },
    };
    await expect(f.inbox.completeInput(f.inputId, "synthesis-turn", completion)).rejects.toMatchObject({
      code: "goal_synthesis_reference_invalid",
    });
    const reader = new WorkResultService(f.repository, new SqliteGoalEvidenceRepository(f.database));
    await reader.read({
      goalInputId: "goal",
      workbenchId: f.workbenchId,
      resultId: "result-1",
      receipt: { turnId: "synthesis-turn", toolCallId: "read" },
    });
    const [gap] = completion.synthesisState.unresolved;
    if (!gap) throw new Error("Missing optional fog fixture");
    for (const invalid of [{ requirementIds: ["component"] }, { fogId: "unknown" }, { fogId }]) {
      await expect(
        f.inbox.completeInput(f.inputId, "synthesis-turn", {
          ...completion,
          synthesisState: { ...completion.synthesisState, unresolved: [{ ...gap, ...invalid }] },
        }),
      ).rejects.toMatchObject({ code: "goal_synthesis_reference_invalid" });
    }
    const grouped = {
      ...completion,
      synthesisState: {
        ...completion.synthesisState,
        claims: [{ statement: "Installation verified", requirementIds: ["component"], resultIds: ["result-1"], fogIds: [fogId, related.fogId] }],
      },
    };
    const [groupedClaim] = grouped.synthesisState.claims;
    if (!groupedClaim) throw new Error("Missing grouped fog claim");
    await expect(f.inbox.completeInput(f.inputId, "synthesis-turn", {
      ...grouped, synthesisState: { ...grouped.synthesisState,
        claims: [{ ...groupedClaim, fogIds: [fogId, "unknown"] }] },
    })).rejects.toMatchObject({ code: "goal_synthesis_reference_invalid" });
    await expect(f.inbox.completeInput(f.inputId, "synthesis-turn", {
      ...grouped, synthesisState: { ...grouped.synthesisState,
        claims: [{ ...groupedClaim, fogIds: [fogId, fogId] }] },
    })).rejects.toMatchObject({ code: "goal_synthesis_state_invalid" });
    await expect(f.inbox.completeInput(f.inputId, "synthesis-turn", {
      ...grouped, synthesisState: { ...grouped.synthesisState,
        claims: [groupedClaim, { ...groupedClaim, fogIds: [related.fogId] }] },
    })).rejects.toMatchObject({ code: "goal_synthesis_reference_invalid" });
    await f.inbox.completeInput(f.inputId, "synthesis-turn", grouped);
    const routes = () => f.database.transaction((db) => readGoalClosureFacts(db, "goal").openRoutes);
    expect(routes()).toBe(false);
    expect(f.database.transaction(db => db.prepare("SELECT status FROM joi_current_fog WHERE fog_id=?").get(related.fogId)?.status)).toBe("RESOLVED");
    expect(
      f.database.transaction(
        (db) => db.prepare("SELECT status FROM joi_current_fog WHERE fog_id=?").get(optional.fogId)?.status,
      ),
    ).toBe("ADVISORY");
    f.database.transaction((db) => db.prepare("UPDATE joi_goal_result_sets SET revision=2").run());
    expect(routes()).toBe(true);
  } finally {
    await f.close();
  }
});

it("GOV-03 isolates terminal unknown effects only for an explicitly retired occurrence scope", async () => {
  const f = await createGoalEvidenceFixture([{}]);
  try {
    const req = {
      id: "old",
      kind: "DELIVERABLE",
      scope: "SCOPED",
      lifetime: "EXECUTION",
      mandatory: true,
      text: "prior occurrence",
      source: { sourceRevision: 1, start: 0, end: 5 },
    };
    f.database.transaction((db) => {
      db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE goal_input_id='goal'").run();
      db.prepare("UPDATE joi_turns SET status='COMPLETED'").run();
      db.prepare("UPDATE work_items SET access_mode='WRITE'").run();
      db.prepare(
        "UPDATE partner_runs SET status='UNKNOWN',requirements_revision=1,requirement_ids_json='[\"old\"]'",
      ).run();
      db.prepare("UPDATE joi_inbox_messages SET reopened_at='2099-01-01T00:00:00Z' WHERE input_id='goal'").run();
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,2,0)").run(f.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?),('goal',2,?)").run(
        JSON.stringify([req]),
        JSON.stringify([req]),
      );
    });
    const pending = () => f.database.transaction((db) => readGoalClosureFacts(db, "goal").pending);
    expect(pending()).toBe(true);
    f.database.transaction((db) =>
      db.prepare("UPDATE joi_goal_requirement_snapshots SET requirements_json='[]' WHERE revision=2").run(),
    );
    expect(pending()).toBe(false);
    f.database.transaction((db) => {
      db.prepare("UPDATE work_items SET status='FAILED'").run();
      expect(() => assertHistoricalWriteNotReplayed(db, "work-1")).toThrow(/unknown effect/);
      expect(
        db
          .prepare(`SELECT ${unresolvedWorkFailureSql("w.work_id", "w.input_id")} AS unresolved FROM work_items w`)
          .get()?.unresolved,
      ).toBe(0);
      expect(db.prepare("SELECT status FROM partner_runs").get()?.status).toBe("UNKNOWN");
      db.prepare("UPDATE partner_runs SET requirement_ids_json=NULL").run();
    });
    expect(pending()).toBe(true);
  } finally {
    await f.close();
  }
});

it("GOV-02 retires a scoped fog only when its entire scope has left the current contract", async () => {
  const f = await createGoalEvidenceFixture([{}]);
  try {
    const harness = new SqliteJoiHarnessRepository(f.database);
    await harness.createMap({ goalInputId: "goal", workbenchId: f.workbenchId, now: f.clock.now().toISOString() });
    const old = {
      id: "old",
      kind: "OBJECTIVE",
      mandatory: true,
      scope: "SCOPED",
      text: "prior edition",
      source: { sourceRevision: 1, start: 0, end: 4 },
    };
    f.database.transaction((db) => {
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(f.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify([old]));
      db.prepare("UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn'").run();
    });
    const issue = {
      goalInputId: "goal",
      turnId: "synthesis-turn",
      note: "Check the old edition",
      requirementIds: ["old"],
    };
    const first = await harness.noteFog(issue);
    expect(await harness.noteFog(issue)).toEqual(first);
    await harness.noteFog({ ...issue, note: "Unscoped issue", requirementIds: [] });
    f.database.transaction((db) => {
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',2,'[]')").run();
      db.prepare("UPDATE joi_goal_requirements SET revision=2").run();
    });
    const page = await new SqliteGoalEvidenceRepository(f.database).readRoadmap({
      goalInputId: "goal",
      workbenchId: f.workbenchId,
      section: "fog",
    });
    expect(page.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fogId: first.fogId, status: "OUT_OF_SCOPE" }),
        expect.objectContaining({ status: "ACTIVE" }),
      ]),
    );
  } finally {
    await f.close();
  }
});

it("GOV-06 exposes grouped environment observations without tool bodies or approval requests", async () => {
  const f = await createGoalEvidenceFixture([{}]);
  try {
    const agents = new SqliteWorkbenchAgentRepository(f.database);
    for (const [toolCallId, isError] of [
      ["a", true],
      ["b", true],
      ["success", false],
    ] as const) {
      await agents.appendToolTrace({
        agentId: "fixture",
        runId: "run-1",
        createdAt: f.clock.now().toISOString(),
        trace: {
          toolCallId,
          toolName: "bash",
          isError,
          command: "private command",
          result: "spawnSync git EPERM private output",
          truncated: false,
        },
      });
    }
    const evidence = new SqliteGoalEvidenceRepository(f.database);
    const page = await evidence.readRoadmap({
      goalInputId: "goal",
      workbenchId: f.workbenchId,
      section: "runs",
      workId: "work-1",
    });
    expect(page.entries[0]).toMatchObject({ gitSpawnDenied: 2, gitRemoteUnavailable: 0 });
    expect(JSON.stringify(page)).not.toContain("private");
  } finally {
    await f.close();
  }
});
