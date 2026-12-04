import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

const NOW = "2026-10-19T00:00:00.000Z";

describe("goal detail projection (AC-37/44/48)", () => {
  it("pages only the newest 100 populated layers and permanently retires older layers from the desktop map", async () => {
    const fixture = await createGoalEvidenceFixture([{}]);
    try {
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_harness_maps (goal_input_id,workbench_id,status,created_at,updated_at)
          VALUES ('goal',?,'ACTIVE',?,?)`).run(fixture.workbenchId, NOW, NOW);
        db.prepare(`WITH RECURSIVE layers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM layers WHERE n<1050)
          INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,status,created_at,updated_at)
          SELECT 'path-'||n,'goal',n,'Synthetic path','CLOSED',?,? FROM layers`).run(NOW, NOW);
        db.prepare(`INSERT INTO joi_harness_fog (fog_id,goal_input_id,note,status,graduated_path_id,created_at,updated_at)
          VALUES ('fog','goal','Synthetic fog','GRADUATED','path-951',?,?)`).run(NOW, NOW);
      });
      const desktop = new SqliteJoiHomeFeedRepository(fixture.database);
      const first = await desktop.loadGoalDetail("goal", {});
      const second = await desktop.loadGoalDetail("goal", { view: "map", offset: 50 });
      expect(first?.harness).toMatchObject({ currentLayer: 1050, pathCount: 100, fog: [{ graduatedPathId: "path-951" }] });
      expect(first?.nextOffset).toBe(50);
      expect(second?.nextOffset).toBeUndefined();
      expect([...(first?.harness?.paths ?? []), ...(second?.harness?.paths ?? [])].map(path => path.layer))
        .toEqual(Array.from({ length: 100 }, (_, index) => 1050 - index));

      fixture.database.transaction(db => db.prepare(`INSERT INTO joi_harness_paths
        (path_id,goal_input_id,layer,title,status,created_at,updated_at)
        VALUES ('latest','goal',1051,'New layer','OPEN',?,?)`).run(NOW, NOW));
      const summary = await desktop.loadGoalDetail("goal", { view: "summary" });
      expect(summary?.harness).toMatchObject({ currentLayer: 1051, pathCount: 100 });
      expect(summary?.harness?.pathOrderRevision).not.toBe(first?.harness?.pathOrderRevision);
      const latest = await desktop.loadGoalDetail("goal", {});
      expect(latest?.harness?.fog).toEqual([{ fogId: "fog", note: "Synthetic fog", status: "GRADUATED" }]);
      expect((await desktop.loadGoalDetail("goal", { offset: 99 }))?.harness?.paths.map(path => path.layer)).toEqual([952]);

      // Moving a path to a populated layer must not bring an older layer back.
      fixture.database.transaction(db => db.prepare("UPDATE joi_harness_paths SET layer=1050 WHERE path_id='latest'").run());
      const reopened = await new SqliteJoiHomeFeedRepository(fixture.database).loadGoalDetail("goal", { offset: 99 });
      expect(reopened?.harness?.paths.map(path => path.layer)).toEqual([952]);
      fixture.database.transaction(db => db.prepare("UPDATE joi_harness_paths SET layer=2000 WHERE path_id='latest'").run());
      const sparse = await desktop.loadGoalDetail("goal", { limit: 100 });
      expect(sparse?.harness?.paths.map(path => path.layer)).toEqual([2000, ...Array.from({ length: 99 }, (_, index) => 1050 - index)]);
      expect(sparse?.nextOffset).toBeUndefined();

      const evidence = new SqliteGoalEvidenceRepository(fixture.database);
      await expect(evidence.readRoadmap({ goalInputId: "goal", workbenchId: fixture.workbenchId, layer: 951 }))
        .resolves.toMatchObject({ counts: { paths: 1051 }, entries: [{ pathId: "path-951", layer: 951 }] });
    } finally { await fixture.close(); }
  });

  it("returns a complete safe title and all distinct paths across bounded pages with real work states", async () => {
    const fixture = await createRuntimeFixture();
    try {
      fixture.database.transaction((db) => {
        db.prepare(`INSERT INTO workbenches (workbench_id,name,persona_revision_id,persona_summary,scope_summary,
          project_label,memory_namespace_id,status,created_at,updated_at)
          VALUES ('wb','Fixture','persona','summary','scope','project','memory','ACTIVE',?,?)`).run(NOW, NOW);
        const insert = db.prepare(`INSERT INTO joi_inbox_messages
          (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES (?,?,?,'ROUTED','wb',?,?)`);
        insert.run("goal", "goal", `${"完整目标".repeat(80)}\n最后一条要求 token=synthetic-secret C:\\private\\hidden\\project\\docs\\result.md`, NOW, NOW);
        insert.run("other", "other", "other private goal", NOW, NOW);
        for (const id of ["goal", "other"]) db.prepare(`INSERT INTO joi_harness_maps
          (goal_input_id,workbench_id,status,revision,reviewed_revision,created_at,updated_at)
          VALUES (?,'wb','ACTIVE',7,2,?,?)`).run(id, NOW, NOW);
        db.prepare(`INSERT INTO joi_turns (turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
          VALUES ('turn','goal','wb','session','COMPLETED',?,?)`).run(NOW, NOW);
        db.prepare(`INSERT INTO work_items (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES ('failed-work','wb','goal','work','{}','READ','FAILED',?,?)`).run(NOW, NOW);
        for (let i = 0; i < 7; i++) db.prepare(`INSERT INTO joi_harness_paths
          (path_id,goal_input_id,layer,title,status,work_id,created_at,updated_at)
          VALUES (?,'goal',?,?,'CLOSED',?,?,?)`).run(`path-${String(i)}`, i < 3 ? 1 : 2,
            `同名路径${"说明".repeat(50)}`, i === 6 ? "failed-work" : null, NOW, NOW);
        db.prepare(`INSERT INTO joi_harness_decisions (decision_id,goal_input_id,kind,summary,detail,created_at)
          VALUES ('decision','goal','APPROACH','已决定','cookie=synthetic-cookie',?)`).run(NOW);
        db.prepare("UPDATE joi_harness_paths SET resolved_decision_id='decision' WHERE path_id='path-6'").run();
        db.prepare(`INSERT INTO joi_harness_fog (fog_id,goal_input_id,note,status,graduated_path_id,created_at,updated_at)
          VALUES ('fog','goal','待验证内容','GRADUATED','path-6',?,?)`).run(NOW, NOW);
        db.prepare(`INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,status,created_at,updated_at)
          VALUES ('foreign-path','other',1,'foreign private title','OPEN',?,?)`).run(NOW, NOW);
      });
      const repository = new SqliteJoiHomeFeedRepository(fixture.database);
      const first = await repository.loadGoalDetail("goal", { offset: 0, limit: 3 });
      expect(first?.fullTitle).toContain("最后一条要求 token=[redacted]");
      expect(first?.fullTitle).toContain("C:\\…\\project\\docs\\result.md");
      expect(first?.harness).toMatchObject({ currentLayer: 2, pathCount: 7, decisionCount: 1, fogCount: 1 });
      expect(first?.harness?.decisions[0]).toMatchObject({ decisionId: "decision", detail: "cookie=[redacted]" });
      expect(first?.harness?.fog[0]).toMatchObject({ status: "GRADUATED", graduatedPathId: "path-6" });
      const summary = await repository.loadGoalDetail("goal", { view: "summary" });
      expect(summary?.harness).toMatchObject({ pathCount: 7, paths: [], decisions: [], fog: [], progress: { work: { failed: 1 } } });
      const mapPage = await repository.loadGoalDetail("goal", { view: "map", offset: 0, limit: 3 });
      expect(mapPage?.harness?.paths).toEqual(first?.harness?.paths);
      expect(mapPage?.harness?.progress).toBeUndefined();
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET status='RUNNING' WHERE work_id='failed-work'").run());
      const changed = await repository.loadGoalDetail("goal", { view: "summary" });
      expect(changed?.harness?.revision).toBe(summary?.harness?.revision);
      expect(changed?.harness?.detailRevision).not.toBe(summary?.harness?.detailRevision);
      expect(changed?.harness?.pathOrderRevision).toBe(summary?.harness?.pathOrderRevision);
      fixture.database.transaction(db => db.prepare("UPDATE joi_harness_paths SET layer=3 WHERE path_id='path-0'").run());
      const reordered = await repository.loadGoalDetail("goal", { view: "summary" });
      expect(reordered?.harness?.pathOrderRevision).not.toBe(changed?.harness?.pathOrderRevision);
      fixture.database.transaction(db => db.prepare("UPDATE joi_harness_paths SET layer=1 WHERE path_id='path-0'").run());
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET status='FAILED' WHERE work_id='failed-work'").run());
      const middle = await repository.loadGoalDetail("goal", { offset: 3, limit: 3 });
      const last = await repository.loadGoalDetail("goal", { offset: 6, limit: 3 });
      const paths = [...(first?.harness?.paths ?? []), ...(middle?.harness?.paths ?? []), ...(last?.harness?.paths ?? [])];
      expect(paths).toHaveLength(7);
      expect(new Set(paths.map((p) => p.pathId)).size).toBe(7);
      expect(paths.find((p) => p.pathId === "path-6")).toMatchObject({ layer: 2, status: "CLOSED", workStatus: "FAILED", resolvedDecisionId: "decision" });
      expect(paths[0]?.title.length).toBeGreaterThan(80);
      expect(first?.nextOffset).toBe(3);
      expect(last?.nextOffset).toBeUndefined();
      const serialized = JSON.stringify([first, middle, last]);
      for (const secret of ["synthetic-secret", "synthetic-cookie", "foreign private title", "other private goal"]) expect(serialized).not.toContain(secret);
      expect(await repository.loadGoalDetail("missing", {})).toBeNull();
      fixture.database.transaction((db) => db.prepare("UPDATE joi_inbox_messages SET dismissed_at=? WHERE input_id='goal'").run(NOW));
      expect(await repository.loadGoalDetail("goal", {})).toBeNull();
    } finally { await fixture.close(); }
  });

  it("reads an unmapped goal without inventing a map and rejects invalid paging", async () => {
    const fixture = await createRuntimeFixture();
    try {
      fixture.database.transaction((db) => db.prepare(`INSERT INTO joi_inbox_messages
        (input_id,idempotency_key,body,status,created_at,updated_at) VALUES ('plain','plain','A complete goal','PENDING',?,?)`).run(NOW, NOW));
      const repository = new SqliteJoiHomeFeedRepository(fixture.database);
      expect(await repository.loadGoalDetail("plain", {})).toEqual({ goalId: "plain", fullTitle: "A complete goal", canInterject: false, pendingInterjectionCount: 0, interjectionCount: 0, interjectionReviewing: false });
      for (const options of [{ offset: -1 }, { offset: 0.5 }, { limit: 0 }, { limit: 101 }, { offset: Infinity }]) {
        await expect(repository.loadGoalDetail("plain", options)).rejects.toMatchObject({ code: "goal_detail_page_invalid" });
      }
    } finally { await fixture.close(); }
  });
});
