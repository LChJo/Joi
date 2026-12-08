import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";

it("shows current delivery scope and explicit acceptance authority before historical details", async () => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    const scope = { goalInputId: "goal", workbenchId: fixture.workbenchId };
    const source = { sourceRevision: 1, start: 0, end: 4 };
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(fixture.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify([
        ...Array.from({ length: 12 }, (_, i) => ({ id: `constraint-${String(i)}`, kind: "CONSTRAINT", mandatory: true, scope: "GLOBAL", text: "Constraint", source })),
        { id: "windows", kind: "OBJECTIVE", mandatory: true, scope: "SCOPED", text: "Windows only", source, acceptanceReview: "SYNTHESIS" },
        { id: "delivery", kind: "DELIVERABLE", mandatory: true, scope: "SCOPED", text: "Delivery", source, acceptanceReview: "USER_APPROVAL" },
        { id: "optional", kind: "PREFERENCE", mandatory: false, scope: "GLOBAL", text: "Optional", source },
      ]));
    });
    const evidence = new SqliteGoalEvidenceRepository(fixture.database);
    const page = await evidence.readRoadmap({ ...scope, section: "requirements" });
    expect(page.entries[0]).toMatchObject({ requirementId: "windows", acceptanceReview: "SYNTHESIS", scope: "SCOPED" });
    expect(page.entries[1]).toMatchObject({ requirementId: "delivery", acceptanceReview: "USER_APPROVAL", scope: "SCOPED" });
    expect(page.focus).toMatchObject({ mandatoryRequirements: 14, optionalRequirements: 1, humanApprovalRequirements: 1, independentReviewRequirements: 0, openPaths: 0, activeFog: 0 });
  } finally { await fixture.close(); }
});

it("finds old active routes before completed layers and retired fog", async () => {
  const f = await createGoalEvidenceFixture([{}]);
  try {
    const now = f.clock.now().toISOString();
    f.database.transaction(db => {
      db.prepare("INSERT INTO joi_harness_maps (goal_input_id,workbench_id,status,revision,created_at,updated_at) VALUES ('goal',?,'ACTIVE',1,?,?)")
        .run(f.workbenchId, now, now);
      const path = db.prepare("INSERT INTO joi_harness_paths (path_id,goal_input_id,title,layer,status,created_at,updated_at) VALUES (?,'goal','path',?,?,?,?)");
      const fog = db.prepare("INSERT INTO joi_harness_fog (fog_id,goal_input_id,note,status,created_at,updated_at) VALUES (?,'goal','fog',?,?,?)");
      path.run("old-open", 1, "OPEN", now, now);
      fog.run("old-active", "ACTIVE", now, now);
      const later = new Date(Date.parse(now) + 60_000).toISOString();
      for (let i = 2; i < 14; i++) {
        path.run(`closed-${String(i)}`, i, "CLOSED", later, later);
        fog.run(`graduated-${String(i)}`, "GRADUATED", later, later);
      }
    });
    const reader = new SqliteGoalEvidenceRepository(f.database);
    const scope = { goalInputId: "goal", workbenchId: f.workbenchId };
    const paths = await reader.readRoadmap({ ...scope, section: "paths" });
    expect(paths.focus).toMatchObject({ openPaths: 1, activeFog: 1 });
    expect(paths.entries[0]).toMatchObject({ pathId: "old-open" });
    expect((await reader.readRoadmap({ ...scope, section: "fog" })).entries[0]).toMatchObject({ fogId: "old-active" });
  } finally { await f.close(); }
});

it("rejects a current conclusion cursor after a replacement at the same revisions", async () => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    const evidence = new SqliteGoalEvidenceRepository(fixture.database);
    const scope = { goalInputId: "goal",workbenchId: fixture.workbenchId,outcomeId: "r1:q0:current" };
    const now = fixture.clock.now().toISOString();
    fixture.database.transaction(db => db.prepare(`INSERT INTO joi_goal_outcomes
      (input_id,result_revision,disposition,completion_summary,completed_at,updated_at,completion_key)
      VALUES ('goal',1,'CONTINUE',?,?,?,'first')`).run("😀".repeat(8000),now,now));
    const first = await evidence.readConclusion(scope);
    if (first.nextCursor === undefined) throw new Error("Missing conclusion cursor.");
    const cursor = first.nextCursor;
    fixture.database.transaction(db => db.prepare("UPDATE joi_goal_outcomes SET completion_summary='Updated',completion_key='second' WHERE input_id='goal'").run());
    await expect(evidence.readConclusion({ ...scope,cursor })).rejects.toMatchObject({ code: "work_result_cursor_invalid" });
    expect((await evidence.readConclusion(scope)).content).toBe("Updated");
  } finally { await fixture.close(); }
});

it("classifies scope, retired turns and superseded evidence owners separately", async () => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    const evidence = new SqliteGoalEvidenceRepository(fixture.database);
    const read = { goalInputId: "goal",workbenchId: fixture.workbenchId,turnId: "synthesis-turn",
      resultId: "result-1",toolCallId: "read",start: 0,end: 10 };
    await expect(evidence.recordResultRead({ ...read,resultId: "foreign-result" })).rejects.toMatchObject({ code: "goal_evidence_not_found" });
    fixture.database.transaction(db => db.prepare("UPDATE joi_goal_result_sets SET revision=2 WHERE original_input_id='goal'").run());
    await expect(evidence.recordResultRead(read)).rejects.toMatchObject({ code: "goal_evidence_snapshot_stale" });
    fixture.database.transaction(db => db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn'").run());
    await expect(evidence.recordResultRead(read)).rejects.toMatchObject({ code: "goal_evidence_turn_inactive" });
    expect((await evidence.readRoadmap({ ...read,section: "reads" })).total).toBe(0);
  } finally { await fixture.close(); }
});

it("REV-02 follows roadmap paths, unmapped Work and Run evidence without crossing scope or mixing map revisions", async () => {
  const fixture = await createGoalEvidenceFixture(Array.from({ length: 11 }, () => ({})));
  try {
    const scope = { goalInputId: "goal",workbenchId: fixture.workbenchId };
    const now = fixture.clock.now().toISOString();
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_harness_maps (goal_input_id,workbench_id,status,revision,created_at,updated_at) VALUES ('goal',?,'ACTIVE',1,?,?)")
        .run(scope.workbenchId,now,now);
      for (let index = 1; index <= 10; index += 1) {
        db.prepare(`INSERT INTO joi_harness_paths (path_id,goal_input_id,title,layer,status,work_id,created_at,updated_at)
          VALUES (?,'goal','Same title',?,'CLOSED',?,?,?)`).run(`path-${String(index)}`,index === 10 ? 96 : 1,`work-${String(index)}`,now,now);
      }
    });
    const evidence = new WorkResultService(fixture.repository,new SqliteGoalEvidenceRepository(fixture.database));
    const first = await evidence.readRoadmap({ ...scope,section: "paths" });
    expect(first).toMatchObject({ currentLayer: 96,total: 10,counts: { paths: 10,unmapped: 1 } });
    expect(first.entries).toHaveLength(8);
    expect(first.entries[0]).toMatchObject({ pathId: "path-10", layer: 96 });
    expect(await evidence.readRoadmap({ ...scope,section: "paths",layer: 96 })).toMatchObject({
      currentLayer: 96,total: 1,entries: [{ pathId: "path-10",layer: 96 }],
    });
    expect(first.entries.find(row => row.pathId === "path-1")).toMatchObject({ workId: "work-1" });
    const cursor = first.nextCursor;
    if (cursor === undefined) throw new Error("Missing roadmap cursor");
    const next = await evidence.readRoadmap({ ...scope,section: "paths",cursor });
    expect([...first.entries,...next.entries]).toHaveLength(10);
    expect((await evidence.readRoadmap({ ...scope,section: "unmapped" })).entries)
      .toEqual([expect.objectContaining({ workId: "work-11" })]);
    expect((await evidence.readRoadmap({ ...scope,section: "runs",workId: "work-1" })).entries)
      .toEqual([expect.objectContaining({ runId: "run-1",resultId: "result-1",verification: "PASSED",isCurrentAttempt: 1 })]);
    await expect(evidence.readRoadmap({ ...scope,workbenchId: "unrelated",section: "runs",workId: "work-1" }))
      .rejects.toMatchObject({ code: "goal_evidence_not_found" });
    fixture.database.transaction(db => db.prepare("UPDATE joi_harness_paths SET layer=97 WHERE path_id='path-1'").run());
    await expect(evidence.readRoadmap({ ...scope,section: "paths",cursor }))
      .rejects.toMatchObject({ code: "goal_evidence_snapshot_stale" });
  } finally { await fixture.close(); }
});

it("prioritizes the latest layer's open path and invalidates the cursor when it settles", async () => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    const now = fixture.clock.now().toISOString();
    fixture.database.transaction(db => {
      db.prepare(`INSERT INTO joi_harness_maps (goal_input_id,workbench_id,created_at,updated_at)
        VALUES ('goal',?,?,?)`).run(fixture.workbenchId, now, now);
      const path = db.prepare(`INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,status,created_at,updated_at)
        VALUES (?,'goal',96,'Synthetic path',?,?,?)`);
      for (let index = 0; index < 8; index += 1) path.run(`closed-${String(index)}`, "CLOSED", now, now);
      path.run("open-last", "OPEN", now, now);
    });
    const evidence = new SqliteGoalEvidenceRepository(fixture.database);
    const scope = { goalInputId: "goal", workbenchId: fixture.workbenchId };
    const first = await evidence.readRoadmap(scope);
    expect(first).toMatchObject({ currentLayer: 96, currentLayerHasOpenPaths: true, total: 9 });
    expect(first.entries[0]).toMatchObject({ pathId: "open-last", status: "OPEN" });
    const cursor = first.nextCursor;
    if (cursor === undefined) throw new Error("Missing roadmap cursor");
    fixture.database.transaction(db => db.prepare("UPDATE joi_harness_paths SET status='CLOSED' WHERE path_id='open-last'").run());
    await expect(evidence.readRoadmap({ ...scope, cursor })).rejects.toMatchObject({ code: "goal_evidence_snapshot_stale" });
    await expect(evidence.readRoadmap(scope)).resolves.toMatchObject({ currentLayer: 96, currentLayerHasOpenPaths: false });
  } finally { await fixture.close(); }
});
