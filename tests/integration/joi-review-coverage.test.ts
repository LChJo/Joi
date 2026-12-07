import { goalInspectionTools } from "../../src/main/infrastructure/pi/joi-goal-inspection-tools.js";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component.js";
import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";
import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import { SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { openRuntimeDatabase } from "../../src/main/infrastructure/persistence/runtime-database.js";
import path from "node:path";
import { constants } from "node:sqlite";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime.js";
import { SqlitePiReasoningSessionStore } from "../../src/main/infrastructure/persistence/sqlite-pi-reasoning-session-store.js";
import { selectJoiReasoningToolsForInput } from "../../src/main/infrastructure/pi/joi-reasoning-tools.js";
import { createModelSource } from "../../src/main/domain/model-sources/model-source.js";
import { SqliteModelSourceRepository } from "../../src/main/infrastructure/persistence/sqlite-model-source-repository.js";
import { JoiTaskComponent } from "../../src/main/application/actors/components/joi-task-component.js";

it("projects prior validated mandatory coverage from receipts without reopening unchanged evidence bodies", async () => {
  const fixture = await createGoalEvidenceFixture([{}, {}]);
  try {
    const now = fixture.clock.now().toISOString();
    const requirements = ["report", "appendix"].map(id => ({ id, kind: "DELIVERABLE", mandatory: true, scope: "SCOPED", text: id, source: { sourceRevision: 1, start: 0, end: 1 } }));
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(fixture.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify(requirements));
      db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["report"]' WHERE run_id='run-1';
        UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["appendix"]' WHERE run_id='run-2';
        UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn';`);
      db.prepare("UPDATE joi_inbox_messages SET requirements_revision=1 WHERE input_id=?").run(fixture.inputId);
      const prior = { version: 1, source: "MODEL", resultRevision: 1, requirementsRevision: 1,
        claims: [{ statement: "Prior report", requirementIds: ["report"], resultIds: ["result-1"], verification: "VERIFIED" }],
        unresolved: [{ description: "Appendix missing", requirementIds: ["appendix"], resultIds: [] }], conflicts: [] };
      db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,updated_at,synthesis_state_json)
        VALUES ('goal',1,1,'CONTINUE','Prior decision',?,?,?)`).run(now, now, JSON.stringify(prior));
    });
    const results = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
    expect((await fixture.inbox.loadInput(fixture.inputId))?.synthesisContext).toMatchObject({ priorCoverage: { mandatoryCount: 2, verifiedCount: 0, remainingRequirementIds: ["report", "appendix"] } });
    await results.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-1", receipt: { turnId: "synthesis-turn", toolCallId: "read-report" } });
    fixture.database.transaction(db => db.setAuthorizer((action, table, column) =>
      action === constants.SQLITE_READ && (table === "work_result_bodies" || table === "work_results" && ["summary", "handoff_json"].includes(column ?? ""))
        ? constants.SQLITE_DENY : constants.SQLITE_OK));
    try {
      expect((await fixture.inbox.loadInput(fixture.inputId))?.synthesisContext).toMatchObject({ priorCoverage: { mandatoryCount: 2, verifiedCount: 1, remainingRequirementIds: ["appendix"] } });
    } finally { fixture.database.transaction(db => db.setAuthorizer(null)); }
    fixture.database.transaction(db => db.exec("UPDATE work_results SET is_authoritative=0 WHERE result_id='result-1'"));
    expect((await fixture.inbox.loadInput(fixture.inputId))?.synthesisContext).toMatchObject({ priorCoverage: { mandatoryCount: 2, verifiedCount: 0, remainingRequirementIds: ["report", "appendix"] } });
  } finally { await fixture.close(); }
});

it("reuses unchanged requirement evidence alongside new evidence and reports the remaining gaps privately", async () => {
  const fixture = await createGoalEvidenceFixture([{}, {}, { verification: "FAILED" }]);
  try {
    const { workbenchId } = fixture;
    const report = { id: "report", kind: "DELIVERABLE", mandatory: true, scope: "SCOPED",
      text: "Deliver the report", source: { sourceRevision: 1, start: 0, end: 1 } };
    const oldAudit = { ...report, id: "audit", text: "List the old audit checks" };
    const audit = { ...oldAudit, text: "Run the new audit checks", source: { ...report.source, sourceRevision: 2 } };
    const appendix = { ...audit, id: "appendix", text: "Deliver the appendix" };
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,2,0)").run(workbenchId);
      const snapshot = db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',?,?)");
      snapshot.run(1, JSON.stringify([report, oldAudit]));
      snapshot.run(2, JSON.stringify([report, audit, appendix, { ...report, id: "brevity", mandatory: false, kind: "PREFERENCE", text: "Prefer a concise report" }]));
      db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["report","audit"]' WHERE run_id='run-1';
        UPDATE partner_runs SET requirements_revision=2,requirement_ids_json='["audit","appendix"]' WHERE run_id='run-2';
        UPDATE partner_runs SET requirements_revision=2,requirement_ids_json='["report"]' WHERE run_id='run-3';
        UPDATE joi_turns SET requirements_revision=2 WHERE turn_id='synthesis-turn';`);
      db.prepare("UPDATE joi_inbox_messages SET requirements_revision=2 WHERE input_id=?").run(fixture.inputId);
    });
    const results = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
    const read = (resultId: string) => results.read({ goalInputId: "goal", workbenchId, resultId,
      receipt: { turnId: "synthesis-turn", toolCallId: resultId } });
    await read("result-1");
    const claim = { statement: "PRIVATE_SYNTHESIS_TEXT", requirementIds: ["report", "audit", "appendix"],
      resultIds: ["result-1", "result-2", "result-3"] };
    const synthesisState = { version: 1 as const, claims: [claim], unresolved: [], conflicts: [] };
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, synthesisState, "RESULT_SYNTHESIZED")).rejects.toMatchObject({
      code: "goal_synthesis_coverage_incomplete",
      issues: {
        missingRequirementIds: ["audit", "appendix"],
        citations: [
          { resultId: "result-1", reason: "REQUIREMENT_CHANGED", requirementIds: ["audit"] },
          { resultId: "result-2", reason: "MISSING_READ_RECEIPT" },
          { resultId: "result-3", reason: "INELIGIBLE_RESULT" },
        ],
      },
    });
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, { ...synthesisState,
      claims: [{ ...claim, requirementIds: ["audit"], resultIds: ["result-1"] }] }, "RESULT_SYNTHESIZED"))
      .rejects.toMatchObject({ issues: { missingRequirementIds: ["report", "audit", "appendix"] } });
    await read("result-2");
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, synthesisState, "RESULT_CONTINUE")).rejects.toMatchObject({ code: "goal_synthesis_state_invalid" });
    await expect(fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", {
      outcome: "RESULT_CONTINUE", completionSummary: "No remaining gaps.", synthesisState,
    })).rejects.toMatchObject({ code: "goal_synthesis_state_invalid" });
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, undefined, "RESULT_CONTINUE")).resolves.toBeUndefined();
    const optionalReview = { description: "An additional independent review could increase confidence", requirementIds: ["report"], resultIds: [] };
    const advisory = { ...optionalReview, advisory: true as const };
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, { ...synthesisState, unresolved: [advisory] }, "RESULT_SYNTHESIZED")).resolves.toBeUndefined();
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, { ...synthesisState, unresolved: [optionalReview] }, "RESULT_SYNTHESIZED"))
      .rejects.toMatchObject({ code: "goal_synthesis_coverage_incomplete" });
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, { ...synthesisState, claims: [], unresolved: [advisory] }, "RESULT_SYNTHESIZED"))
      .rejects.toMatchObject({ code: "goal_synthesis_coverage_incomplete" });
    await expect(fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", {
      outcome: "RESULT_CONTINUE", completionSummary: "Only an optional review remains.",
      synthesisState: { ...synthesisState, unresolved: [advisory] },
    })).rejects.toMatchObject({ code: "goal_synthesis_state_invalid" });
    const internalCriteria = { ...synthesisState,
      unresolved: [{ description: "Internal word limit not met", requirementIds: ["brevity"], resultIds: [] }],
      conflicts: [{ description: "Reviewer used an additional internal numeric whitelist", requirementIds: [], resultIds: ["result-2"] }],
    };
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, internalCriteria, "RESULT_CONTINUE")).rejects.toMatchObject({ code: "goal_synthesis_state_invalid" });
    await expect(fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", {
      outcome: "RESULT_CONTINUE", completionSummary: "Only internal criteria remain.", synthesisState: internalCriteria,
    })).rejects.toMatchObject({ code: "goal_synthesis_state_invalid" });
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, internalCriteria, "RESULT_SYNTHESIZED")).resolves.toBeUndefined();
    await expect(fixture.inbox.validateSynthesisState(fixture.inputId, { ...internalCriteria, unresolved: [...internalCriteria.unresolved, optionalReview] }, "RESULT_CONTINUE")).resolves.toBeUndefined();
    await expect(fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", {
      outcome: "RESULT_SYNTHESIZED", completionSummary: "Existing report and new checks delivered.",
      synthesisState: { ...synthesisState, conflicts: [{ description: "Conflicting report review",
        requirementIds: ["report"], resultIds: ["result-3"],
        resolution: { rationale: "Use the verified report.", resultIds: ["result-1"] } }] },
    })).resolves.toMatchObject({ disposition: "COMPLETED" });
  } finally { await fixture.close(); }
});

it("REV-04 refuses to publish a completed synthesis with an omitted mandatory requirement", async () => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements (goal_input_id,workbench_id,revision,processed_source_revision) VALUES ('goal',?,1,0)").run(fixture.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots (goal_input_id,revision,requirements_json) VALUES ('goal',1,?)")
        .run(JSON.stringify(["report","appendix"].map(id => ({ id,kind: "DELIVERABLE",mandatory: true,scope: "SCOPED",
          text: id,source: { sourceRevision: 1,start: 0,end: 1 } }))));
      db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["report"]';
        UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn';`);
      db.prepare("UPDATE joi_inbox_messages SET requirements_revision=1 WHERE input_id=?").run(fixture.inputId);
    });
    await expect(fixture.inbox.completeInput(fixture.inputId,"synthesis-turn",{
      outcome: "RESULT_SYNTHESIZED",completionSummary: "The report is present.",
      synthesisState: { version: 1,claims: [{ statement: "Report delivered",requirementIds: ["report"],resultIds: ["result-1"] }],unresolved: [],conflicts: [] },
    })).rejects.toMatchObject({ code: "goal_synthesis_coverage_incomplete" });
    expect(fixture.database.transaction(db => db.prepare("SELECT disposition FROM joi_goal_outcomes WHERE input_id='goal'").get())).toBeUndefined();
  } finally { await fixture.close(); }
});

it.each(["CONSUMED","ROUTED"])("rechecks an active legacy synthesis (%s), surfaces failure after restart and retries only coverage", async goalStatus => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    const { workbenchId } = fixture;
    const now = fixture.clock.now().toISOString();
    const harness = new SqliteJoiHarnessRepository(fixture.database);
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements (goal_input_id,workbench_id,revision,processed_source_revision) VALUES ('goal',?,1,0)").run(workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots (goal_input_id,revision,requirements_json) VALUES ('goal',1,?)")
        .run(JSON.stringify([{ id: "report",kind: "DELIVERABLE",mandatory: true,scope: "SCOPED",text: "Deliver report",
          source: { sourceRevision: 1,start: 0,end: 1 } }]));
      db.prepare("UPDATE joi_goal_result_sets SET synthesized_revision=1,synthesized_requirements_revision=1 WHERE original_input_id='goal'").run();
      db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn'").run();
      db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(fixture.inputId);
      db.prepare("UPDATE joi_inbox_messages SET status=? WHERE input_id='goal'").run(goalStatus);
      db.prepare("UPDATE partner_runs SET requirements_revision=1,requirement_ids_json=?").run('["report"]');
      db.prepare(`INSERT INTO joi_goal_outcomes (input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,updated_at)
        VALUES ('goal',1,1,'COMPLETED','Legacy conclusion',?,?)`).run(now,now);
      db.prepare(`INSERT INTO joi_goal_outcome_history (goal_input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at)
        VALUES ('goal',1,1,'COMPLETED','Legacy conclusion',?)`).run(now);
    });
    await harness.createMap({ goalInputId: "goal",workbenchId,now });
    await harness.synchronizeWorkPaths({ now });
    const [digest] = await harness.listReviewDigests();
    if (digest === undefined) throw new Error("Expected a goal awaiting review");
    expect(await harness.enqueueReview({ digest,now })).toBeNull();
    expect(await harness.enqueueReview({ digest,now })).toBeNull();
    const scheduled = fixture.database.transaction(db => ({
      inputs: db.prepare("SELECT input_id FROM joi_inbox_messages WHERE goal_input_id='goal' AND status='PENDING'").all(),
      dispatches: db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get()?.n,
    }));
    expect(scheduled.inputs).toEqual([{ input_id: "joi_result_input:goal:goal:r1:q1:coverage" }]);
    expect(scheduled.dispatches).toBe(1);
    const coverageId = "joi_result_input:goal:goal:r1:q1:coverage";
    fixture.database.transaction(db => {
      db.prepare(`UPDATE joi_inbox_messages SET status='CONSUMED',failed_at=?,failure_reason_code='goal_synthesis_coverage_incomplete'
        WHERE input_id=?`).run(now,coverageId);
    });
    const restored = await openRuntimeDatabase({ databasePath: path.join(fixture.root,"runtime.sqlite"),migrationsDirectory: path.resolve("resources/migrations") });
    try {
      const feed = new SqliteJoiHomeFeedRepository(restored);
      expect((await feed.load(new Date(now))).goals.find(goal => goal.goalId === "goal")).toMatchObject({ status: "FAILED" });
      expect((await feed.loadGoalDetail("goal", {}))?.harness?.progress?.state).toBe("FAILED");
    } finally { restored.close(); }
    expect((await fixture.inbox.retry("goal",{}))?.status).toBe("CONSUMED");
    expect((await fixture.inbox.loadInput(coverageId))?.status).toBe("PENDING");
    await fixture.inbox.createTurn({ inputId: coverageId,turnId: "retry-coverage",workbenchId,createdAt: now,sessionId: "coverage-session",requirementsRevision: 1 });
    const evidence = new WorkResultService(fixture.repository,new SqliteGoalEvidenceRepository(fixture.database));
    await evidence.read({ goalInputId: "goal",workbenchId,resultId: "result-1",receipt: { turnId: "retry-coverage",toolCallId: "read" } });
    const completion = { outcome: "RESULT_SYNTHESIZED" as const,completionSummary: "Rechecked delivery.",
      synthesisState: { version: 1 as const,claims: [{ statement: "Report delivered",requirementIds: ["report"],resultIds: ["result-1"] }],unresolved: [],conflicts: [] } };
    await expect(fixture.inbox.completeInput(coverageId,"retry-coverage",completion)).resolves.toMatchObject({ goalOutcomePersisted: true });
    await expect(fixture.inbox.completeInput(coverageId,"retry-coverage",completion)).resolves.toMatchObject({ goalOutcomePersisted: false });
    expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get())?.n).toBe(1);
  } finally { await fixture.close(); }
});

it.each(["valid","missing","withdrawn","recovered","undelivered","repeated-undelivered"])("applies the real coverage gate to a %s plain-text synthesis", async evidenceStatus => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    const { workbenchId } = fixture;
    const now = fixture.clock.now().toISOString();
    const missingDelivery = evidenceStatus.endsWith("undelivered");
    const draft = { version: 1,claims: [{ statement: "Report delivered",requirementIds: ["report"],resultIds: ["result-1"],verification: "VERIFIED" }],
      unresolved: [],conflicts: [],resultRevision: 1,requirementsRevision: 1,source: "MODEL" };
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,1)").run(workbenchId);
      db.prepare(`INSERT INTO joi_goal_requirement_sources (goal_input_id,source_revision,kind,body,body_chars,read_offset)
        VALUES ('goal',1,'USER','Deliver the report',18,18)`).run();
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify([
        { id: "report",kind: "DELIVERABLE",mandatory: true,scope: "SCOPED",text: "Deliver the report",source: { sourceRevision: 1,start: 0,end: 1 },
          ...(missingDelivery ? { deliveryTarget: "Feishu document A" } : {}) },
      ]));
      db.prepare("UPDATE partner_runs SET requirements_revision=1,requirement_ids_json=?").run('["report"]');
      db.prepare("UPDATE joi_inbox_messages SET requirements_revision=1 WHERE input_id=?").run(fixture.inputId);
      db.prepare(`INSERT INTO joi_goal_outcomes (input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,updated_at,synthesis_state_json)
        VALUES ('goal',1,1,'CONTINUE','Uncommitted coverage',?,?,?)`).run(now,now,JSON.stringify(draft));
    });
    const results = new WorkResultService(fixture.repository,new SqliteGoalEvidenceRepository(fixture.database));
    if (evidenceStatus === "valid" || evidenceStatus === "withdrawn" || missingDelivery) {
      await results.read({ goalInputId: "goal",workbenchId,resultId: "result-1",receipt: { turnId: "synthesis-turn",toolCallId: "prior-read" } });
    }
    fixture.database.transaction(db => {
      db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn'").run();
      if (evidenceStatus === "withdrawn") db.prepare("UPDATE work_result_verifications SET status='FAILED' WHERE result_id='result-1'").run();
    });
    const coordinator = new JoiCoordinator({
      clock: fixture.clock,ids: fixture.ids,workbenches: fixture.workbenches,
      store: {
        loadInput: id => fixture.inbox.loadInput(id),
        createTurn: ({ inputId,turnId,workbenchId,sessionId,createdAt,requirementsRevision }) =>
          fixture.inbox.createTurn({ inputId,turnId,workbenchId,sessionId,createdAt,
            ...(requirementsRevision === undefined ? {} : { requirementsRevision }) }),
        validateSynthesisState: (id,state,outcome) => fixture.inbox.validateSynthesisState(id,state,outcome),
        completeInput: (id,turnId,completion) => fixture.inbox.completeInput(id,turnId,completion),
        failTurn: (id,turnId,failure) => fixture.inbox.failTurn(id,turnId,failure),
        requireClarification: (id,reason) => fixture.inbox.requireClarification(id,reason),
      },
      requirements: new SqliteGoalRequirementsRepository(fixture.database),
      sources: { selectInitial: turnId => Promise.resolve({ turnId,modelId: "fake",modelRevisionId: "fake-r",sourceId: "fake",sourceRevisionId: "fake-r" }) },
      router: { decide: () => Promise.reject(new Error("Pre-bound workbench")) },
      runtime: {
        abort: () => undefined,followUp: () => undefined,steer: () => undefined,isRunning: () => false,
        restore: () => Promise.resolve(false),rollbackTurn: () => Promise.resolve(true),waitForIdle: () => Promise.resolve(),
        startTurn: async turn => {
          expect(turn.compactSynthesis === true).toBe(evidenceStatus !== "withdrawn" && turn.repair === undefined);
          if (evidenceStatus === "recovered" && turn.repair === "synthesis-disposition") {
            await results.read({ goalInputId: "goal",workbenchId,resultId: "result-1",receipt: { turnId: turn.turnId,toolCallId: "recovery-read" } });
          }
          const delta = missingDelivery
            ? evidenceStatus === "undelivered" && turn.repair === "synthesis-disposition"
              ? "[joi synthesis outcome=RESULT_CONTINUE]\nInspect the requested document and publish the existing draft if it is missing."
              : "[joi synthesis outcome=RESULT_SYNTHESIZED]\n修订稿已完成。飞书页面尚未写回，本次交付为 Markdown 文件。"
            : evidenceStatus === "missing" && turn.repair === "synthesis-disposition"
            ? "[joi synthesis outcome=RESULT_CONTINUE]\nThe report exists. The next review can read and verify it."
            : "[joi synthesis outcome=RESULT_SYNTHESIZED]\nComplete report.";
          turn.onEvent?.({ type: "text_delta",turnId: turn.turnId,delta });
          turn.onEvent?.({ type: "turn_finished",turnId: turn.turnId });
        },
      },
    });
    await coordinator.handle(fixture.inputId);
    const outcome = fixture.database.transaction(db => db.prepare("SELECT disposition,completion_summary FROM joi_goal_outcomes WHERE input_id='goal'").get());
    const covered = evidenceStatus === "valid" || evidenceStatus === "recovered";
    const continuing = evidenceStatus === "missing" || missingDelivery;
    expect(outcome?.disposition).toBe(covered ? "COMPLETED" : continuing ? "CONTINUE" : "BLOCKED");
    if (evidenceStatus === "repeated-undelivered") {
      expect(fixture.database.transaction(db => db.prepare(`SELECT json_extract(synthesis_state_json,
        '$.unresolved[0].requirementIds[0]') AS id FROM joi_goal_outcomes WHERE input_id='goal'`).get()?.id)).toBe("report");
    }
    if (!covered) expect(outcome?.completion_summary).not.toBe("Complete report.");
    expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get())?.n).toBe(1);
    if (continuing) {
      const harness = new SqliteJoiHarnessRepository(fixture.database);
      await harness.createMap({ goalInputId: "goal", workbenchId, now });
      const [digest] = await harness.listReviewDigests();
      if (digest === undefined) throw new Error("Expected a continuation awaiting review");
      await expect(harness.enqueueReview({ digest, now })).resolves.toMatch(/^joi_harness_review:/u);
      expect((await harness.listReviewDigests())).toEqual([]);
    }
  } finally { await fixture.close(); }
});

it.each(["optional","resolved"])("keeps a %s conflict visible without blocking covered mandatory requirements", async kind => {
  const fixture = await createGoalEvidenceFixture([{},{}]);
  try {
    const { workbenchId } = fixture;
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify(
        ["report","format"].map(id => ({ id,kind: "DELIVERABLE",mandatory: id === "report",scope: "SCOPED",
          text: id,source: { sourceRevision: 1,start: 0,end: 1 } }))));
      db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["report"]' WHERE run_id='run-1';
        UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["format"]' WHERE run_id='run-2';
        UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn';`);
      db.prepare("UPDATE joi_inbox_messages SET requirements_revision=1 WHERE input_id=?").run(fixture.inputId);
    });
    const results = new WorkResultService(fixture.repository,new SqliteGoalEvidenceRepository(fixture.database));
    await results.read({ goalInputId: "goal",workbenchId,resultId: "result-1",receipt: { turnId: "synthesis-turn",toolCallId: "read-1" } });
    await results.read({ goalInputId: "goal",workbenchId,resultId: "result-2",receipt: { turnId: "synthesis-turn",toolCallId: "read-2" } });
    const claim = { statement: "Report and format were checked.",requirementIds: ["report","format"],resultIds: ["result-1","result-2"] };
    const submit = (requirementIds: string[],resolution?: { rationale: string; resultIds: string[] }) =>
      fixture.inbox.completeInput(fixture.inputId,"synthesis-turn",{
        outcome: "RESULT_SYNTHESIZED",completionSummary: "The report is present.",
        synthesisState: { version: 1,claims: [claim],unresolved: [],conflicts: [
          { description: "Two formats were reported.",resultIds: ["result-1"],requirementIds,...(resolution === undefined ? {} : { resolution }) },
        ] },
      });
    await expect(submit(["report"])).rejects.toMatchObject({ code: "goal_synthesis_coverage_incomplete" });
    await expect(submit(["report"],{ rationale: "Different output verified.",resultIds: ["unknown"] })).rejects.toMatchObject({ code: "goal_synthesis_reference_invalid" });
    await expect(submit(["report"],{ rationale: "Only the optional format was checked.",resultIds: ["result-2"] }))
      .rejects.toMatchObject({ code: "goal_synthesis_coverage_incomplete" });
    const disposition = kind === "optional" ? submit(["format"])
      : submit(["report"],{ rationale: "The accepted report verifies the final format.",resultIds: ["result-1"] });
    await expect(disposition).resolves.toMatchObject({ disposition: "COMPLETED" });
    expect(String(fixture.database.transaction(db => db.prepare("SELECT synthesis_state_json FROM joi_goal_outcomes WHERE input_id='goal'").get())?.synthesis_state_json))
      .toContain("Two formats were reported.");
  } finally { await fixture.close(); }
});

it("REV-05 reuses a durable read for clearance and rejects a subsequently invalidated result", async () => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    const { workbenchId } = fixture;
    const now = fixture.clock.now().toISOString();
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements (goal_input_id,workbench_id,revision,processed_source_revision) VALUES ('goal',?,1,0)").run(workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots (goal_input_id,revision,requirements_json) VALUES ('goal',1,?)")
        .run(JSON.stringify([{ id: "report",kind: "DELIVERABLE",mandatory: true,scope: "SCOPED",
          text: "Deliver a report",source: { sourceRevision: 1,start: 0,end: 1 } }]));
      db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["report"]';
        UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn';`);
      db.prepare("UPDATE joi_inbox_messages SET requirements_revision=1 WHERE input_id=?").run(fixture.inputId);
    });
    const completion = { outcome: "RESULT_SYNTHESIZED" as const,completionSummary: "The synthetic report is present.",
      synthesisState: { version: 1 as const,claims: [{ statement: "Report delivered",requirementIds: ["report"],resultIds: ["result-1"] }],
        unresolved: [],conflicts: [] } };
    await expect(fixture.inbox.completeInput(fixture.inputId,"synthesis-turn",completion))
      .rejects.toMatchObject({ code: "goal_synthesis_coverage_incomplete" });
    const results = new WorkResultService(fixture.repository,new SqliteGoalEvidenceRepository(fixture.database));
    await results.read({ goalInputId: "goal",workbenchId,resultId: "result-1",receipt: { turnId: "synthesis-turn",toolCallId: "read-1" } });
    await results.read({ goalInputId: "goal",workbenchId,resultId: "result-1",receipt: { turnId: "synthesis-turn",toolCallId: "read-1" } });
    const recoveredReader = new WorkResultService(fixture.repository,new SqliteGoalEvidenceRepository(fixture.database));
    const { entries,total } = await recoveredReader.readRoadmap({ goalInputId: "goal",workbenchId,section: "reads",resultId: "result-1" });
    expect(total).toBe(1);
    expect(entries[0]).toMatchObject({ resultId: "result-1",start: 0 });
    await expect(fixture.inbox.completeInput(fixture.inputId,"synthesis-turn",completion)).resolves.toMatchObject({ disposition: "COMPLETED" });
    const harness = new SqliteJoiHarnessRepository(fixture.database);
    await harness.createMap({ goalInputId: "goal",workbenchId,now });
    await harness.synchronizeWorkPaths({ now });
    const [digest] = await harness.listReviewDigests();
    if (digest === undefined) throw new Error("Expected review digest");
    const inputId = await harness.enqueueReview({ digest,now });
    if (inputId === null) throw new Error("Expected review");
    await fixture.inbox.createTurn({ inputId,turnId: "review",workbenchId,createdAt: now,sessionId: "review-session",requirementsRevision: 1 });
    fixture.database.transaction(db => db.prepare("UPDATE work_result_verifications SET status='FAILED' WHERE result_id='result-1'").run());
    expect(await harness.clearMap({ goalInputId: "goal",turnId: "review" })).toBe(false);
    fixture.database.transaction(db => db.prepare("UPDATE work_result_verifications SET status='PASSED' WHERE result_id='result-1'").run());
    expect(await harness.clearMap({ goalInputId: "goal",turnId: "review" })).toBe(true);
  } finally { await fixture.close(); }
});

it.each(["runtime","runtime-invalid-tool","recheck","exhaust","recheck-exhausted","park","missing-review","rejected-review","rejected-review-unknown-effects"] as const)("ACT-STAB-15 hands an ownerless exhausted coverage review to Joi instead of waiting (%s)", async mode => {
  const fixture = await createGoalEvidenceFixture([{}]);
  try {
    const now = fixture.clock.now().toISOString(), { workbenchId } = fixture;
    const harness = new SqliteJoiHarnessRepository(fixture.database);
    const liveness = new SqliteGoalLivenessStore(fixture.database);
    fixture.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements (goal_input_id,workbench_id,revision,processed_source_revision) VALUES ('goal',?,1,0)").run(workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify([{ id:"report",kind:"DELIVERABLE",mandatory:true,scope:"SCOPED",text:"Deliver report",source:{sourceRevision:1,start:0,end:1} }]));
      db.prepare("UPDATE joi_goal_result_sets SET synthesized_revision=1,synthesized_requirements_revision=1 WHERE original_input_id='goal'").run();
      db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn'").run();
      db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(fixture.inputId);
      db.prepare("UPDATE partner_runs SET requirements_revision=1,requirement_ids_json=?").run('["report"]');
      db.prepare(`INSERT INTO joi_goal_outcomes (input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,updated_at)
        VALUES ('goal',1,1,'COMPLETED','Synthetic incomplete evidence',?,?)`).run(now,now);
      db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS',next_check_at=? WHERE goal_input_id='goal'").run(now);
    });
    await harness.createMap({goalInputId:"goal",workbenchId,now});
    await harness.synchronizeWorkPaths({now});
    const [digest] = await harness.listReviewDigests();
    assert(digest);
    if (mode==="missing-review") {
      fixture.clock.advance(180_000);
      await new GoalLivenessComponent({store:liveness,gate:{hasReadySource:()=>Promise.resolve(true)}}).update({now:fixture.clock.now(),clock:fixture.clock,tickId:1});
      const id=String(fixture.database.transaction(db=>db.prepare("SELECT input_id FROM joi_inbox_messages WHERE goal_input_id='goal' AND status='PENDING'").get()?.input_id));
      expect(id).toMatch(/:coverage$/u);
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id='goal'").get()?.n)).toBe(0);
      return;
    }
    expect(await harness.enqueueReview({digest,now})).toBeNull();
    const coverageId="joi_result_input:goal:goal:r1:q1:coverage";
    const tick=(ready:boolean)=>new GoalLivenessComponent({store:liveness,gate:{hasReadySource:()=>Promise.resolve(ready)}}).update({now:fixture.clock.now(),clock:fixture.clock,tickId:1});
    fixture.clock.advance(180_000);
    await tick(true);
    expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id='goal'").get()?.n)).toBe(0);
    fixture.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(coverageId));
    expect(await harness.enqueueReview({digest,now:fixture.clock.now().toISOString()})).toBeNull();
    expect(fixture.database.transaction(db=>db.prepare("SELECT failure_reason_code FROM joi_inbox_messages WHERE input_id=?").get(coverageId))).toMatchObject({failure_reason_code:"goal_synthesis_coverage_incomplete"});
    fixture.clock.advance(180_000);
    await tick(false);
    expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM joi_goal_intents WHERE goal_input_id='goal'").get()?.n)).toBe(0);
    fixture.clock.advance(180_000);
    await tick(true);await tick(true);
    const reader=new SqliteJoiTaskReader({database:fixture.database,failTurn:(id,turn)=>fixture.inbox.failTurn(id,turn),park:async(id,failure)=>{await fixture.inbox.park(id,failure);}});
    const pending=await reader.listPendingInputs();
    expect(pending).toHaveLength(1);
    const recovery=pending[0];assert(recovery);
    const input=await fixture.inbox.loadInput(recovery.inputId);
    expect(input?.body).toContain("goal_synthesis_coverage_incomplete");
    expect(fixture.database.transaction(db=>db.prepare("SELECT kind,status FROM joi_goal_intents WHERE input_id=?").get(recovery.inputId))).toMatchObject({kind:"RECONCILE",status:"PENDING"});
    expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get()?.n)).toBe(1);
    if(mode==="runtime" || mode==="runtime-invalid-tool") {
      fixture.database.transaction(db=>{
        db.prepare("INSERT INTO model_source_credentials(provider_id,credential_type,encrypted_blob,credential_version,updated_at) VALUES ('fake-credential','api_key',?,1,?)").run(new Uint8Array([1]),now);
        db.prepare("INSERT INTO joi_goal_requirement_sources (goal_input_id,source_revision,kind,body,body_chars,read_offset) VALUES ('goal',1,'USER','Deliver report',14,14)").run();
        db.prepare("UPDATE joi_goal_requirements SET processed_source_revision=1 WHERE goal_input_id='goal'").run();
      });
      await new SqliteModelSourceRepository(fixture.database).create({local:false,order:0,primary:true,
        source:{...createModelSource({createdAt:now,credentialRef:"fake-credential",credentialVersion:1,displayName:"Synthetic",kind:"deepseek",modelCapability:"release-tested",modelId:"fake",modelRevisionId:"fake-model",sourceId:"fake",sourceRevisionId:"fake-revision"}),status:"READY"},
      });
      const faux=fauxProvider({provider:"coverage-reconciliation"});
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("work_inspect_goal",{})],{stopReason:"toolUse"}),
        fauxAssistantMessage([fauxToolCall("goal_recheck_coverage",{resultRevision:1,requirementsRevision:1})],{stopReason:"toolUse"}),
        fauxAssistantMessage([fauxText("Scheduled evidence recheck.")]),
      ]);
      const models=createModels();models.setProvider(faux.provider);
      let invalidRegistration=mode==="runtime-invalid-tool";
      const runtime=new PiReasoningRuntime({model:{...faux.getModel(),contextWindow:200000},models,thinkingLevel:"off",
        sessionStore:new SqlitePiReasoningSessionStore(fixture.database),
        tools:turn=>selectJoiReasoningToolsForInput(goalInspectionTools({store:liveness,goalInputId:turn.goalInputId ?? turn.inputId,workbenchId:turn.workbenchId,turnId:turn.turnId,
          reconcileEnabled:turn.inputId.startsWith("joi_stability:blocked-next-step:")}).map(tool=>invalidRegistration && tool.name==="goal_recheck_coverage"
            ? {...tool,name:"unregistered_test_tool"} : tool),turn.inputId),
      });
      const coordinator=new JoiCoordinator({requirements:new SqliteGoalRequirementsRepository(fixture.database),clock:fixture.clock,ids:fixture.ids,runtime,workbenches:fixture.workbenches,
        store:fixture.inbox,router:{decide:()=>Promise.reject(new Error("bound goal"))},
        sources:{selectInitial:turnId=>Promise.resolve({turnId,modelId:"fake",modelRevisionId:"fake-model",sourceId:"fake",sourceRevisionId:"fake-revision"})},
      });
      if(mode==="runtime-invalid-tool") {
        const calls:string[]=[];
        let handled:Promise<void>|undefined;
        const actor=new JoiTaskComponent({driver:{handle:(id,signal)=>{
          calls.push(id);handled=coordinator.handle(id,signal);return handled;
        }},gate:{hasReadySource:()=>Promise.resolve(true)},inbox:reader});
        const step=()=>actor.update({now:fixture.clock.now(),clock:fixture.clock,tickId:1});
        await step();
        await expect(handled).rejects.toMatchObject({code:"unsafe_reasoning_tool"});
        fixture.clock.advance(1000);await step();
        fixture.clock.advance(180_000);await tick(true);await step();
        expect(calls).toEqual([recovery.inputId]);
        expect(await reader.listPendingInputs()).toEqual([]);
        expect(await liveness.load("goal",fixture.clock.now().toISOString())).toMatchObject({policyClass:"PAUSED",reasonCode:"goal_recovery_exhausted"});
        expect(fixture.database.transaction(db=>db.prepare("SELECT failure_count,failure_reason_code FROM joi_inbox_messages WHERE input_id=?").get(recovery.inputId))).toMatchObject({failure_count:1,failure_reason_code:"unsafe_reasoning_tool"});
        invalidRegistration=false;
        await fixture.inbox.retry("goal",{});
        fixture.clock.advance(180_000);await tick(true);
        const resumed=(await reader.listPendingInputs())[0];assert(resumed);
        expect(resumed.inputId).not.toBe(recovery.inputId);
        await coordinator.handle(resumed.inputId);
        expect((await reader.listPendingInputs()).map(item=>item.inputId)).toEqual([expect.stringMatching(/:judgment:e\d+:coverage$/u)]);
        expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get()?.n)).toBe(1);
        return;
      }
      await coordinator.handle(recovery.inputId);
      const fresh=await reader.listPendingInputs();
      expect(fresh.map(item=>item.inputId)).toEqual([expect.stringMatching(/:judgment:e\d+:coverage$/u)]);
      expect((await fixture.inbox.loadInput(recovery.inputId))?.status).toBe("CONSUMED");
      expect(fixture.database.transaction(db=>db.prepare("SELECT turn_failure_count FROM joi_inbox_messages WHERE input_id=?").get(recovery.inputId))).toMatchObject({turn_failure_count:0});
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get()?.n)).toBe(1);
      return;
    }
    await fixture.inbox.createTurn({inputId:recovery.inputId,turnId:"reconcile",workbenchId,createdAt:fixture.clock.now().toISOString(),sessionId:"reconcile",requirementsRevision:1});
    if (mode==="rejected-review" || mode==="rejected-review-unknown-effects") {
      for (let attempt=1;attempt<=3;attempt++) {
        const input=attempt===1?recovery:(await reader.listPendingInputs())[0];assert(input);
        const turnId=attempt===1?"reconcile":"rejected-review-"+String(attempt);
        if(attempt!==1)await fixture.inbox.createTurn({inputId:input.inputId,turnId,workbenchId,createdAt:fixture.clock.now().toISOString(),sessionId:turnId,requirementsRevision:1});
        if(mode==="rejected-review-unknown-effects")fixture.database.transaction(db=>db.prepare("UPDATE joi_turns SET side_effect_started=1 WHERE turn_id=?").run(turnId));
        await fixture.inbox.failTurn(input.inputId,turnId,{reasonCode:"goal_independent_review_assignment_invalid",replaySafe:mode==="rejected-review"});
        await fixture.inbox.failTurn(input.inputId,turnId,{reasonCode:"goal_independent_review_assignment_invalid",replaySafe:mode==="rejected-review"});
        expect(await liveness.load("goal",fixture.clock.now().toISOString())).toMatchObject({noProgressCount:attempt});
        expect((await fixture.inbox.loadInput(input.inputId))?.status).toBe("CONSUMED");
        fixture.clock.advance(180_000);await tick(true);
      }
      expect(await liveness.load("goal",fixture.clock.now().toISOString())).toMatchObject({policyClass:"PAUSED",reasonCode:"goal_recovery_exhausted",noProgressCount:3});
      expect(await reader.listPendingInputs()).toEqual([]);
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get()?.n)).toBe(1);
      return;
    }
    if (mode==="park") {
      await fixture.inbox.failTurn(recovery.inputId,"reconcile",{reasonCode:"source_configuration"});
      await fixture.inbox.park(recovery.inputId,{reasonCode:"source_configuration",failureCount:1});
      fixture.clock.advance(180_000);await tick(true);
      expect(await liveness.load("goal",fixture.clock.now().toISOString())).toMatchObject({policyClass:"PAUSED",reasonCode:"goal_recovery_exhausted"});
      expect(await reader.listPendingInputs()).toEqual([]);
      return;
    }
    if (mode==="recheck" || mode==="recheck-exhausted") {
      const tool=goalInspectionTools({store:liveness,goalInputId:"goal",workbenchId,turnId:"reconcile",reconcileEnabled:true}).find(item=>item.name==="goal_recheck_coverage");
      assert(tool);
      await expect(tool.execute("stale",{resultRevision:2,requirementsRevision:1})).rejects.toMatchObject({code:"goal_recheck_coverage_unavailable"});
      const receipt=await tool.execute("recheck",{resultRevision:1,requirementsRevision:1});
      expect(receipt.content[0]?.type==="text" ? receipt.content[0].text : "").toContain("QUEUED");
      await tool.execute("duplicate",{resultRevision:1,requirementsRevision:1});
      await fixture.inbox.completeInput(recovery.inputId,"reconcile");
      const fresh=(await reader.listPendingInputs())[0];assert(fresh);
      expect(fresh.inputId).not.toBe(coverageId);
      expect(fresh.inputId).toMatch(/:coverage$/u);
      expect(await reader.listPendingInputs()).toHaveLength(1);
      if (mode==="recheck-exhausted") {
        fixture.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(fresh.inputId));
        expect(await harness.enqueueReview({digest,now:fixture.clock.now().toISOString()})).toBeNull();
        expect(fixture.database.transaction(db=>db.prepare("SELECT failure_reason_code FROM joi_inbox_messages WHERE input_id=?").get(fresh.inputId))).toMatchObject({failure_reason_code:"goal_synthesis_coverage_incomplete"});
        fixture.clock.advance(180_000);await tick(true);
        const next=(await reader.listPendingInputs())[0];assert(next);
        await fixture.inbox.createTurn({inputId:next.inputId,turnId:"second-reconcile",workbenchId,createdAt:fixture.clock.now().toISOString(),sessionId:"second",requirementsRevision:1});
        const again=goalInspectionTools({store:liveness,goalInputId:"goal",workbenchId,turnId:"second-reconcile",reconcileEnabled:true}).find(item=>item.name==="goal_recheck_coverage");assert(again);
        await expect(again.execute("again",{resultRevision:1,requirementsRevision:1})).rejects.toMatchObject({code:"goal_recheck_coverage_exhausted"});
        return;
      }
      await fixture.inbox.createTurn({inputId:fresh.inputId,turnId:"new-coverage",workbenchId,createdAt:fixture.clock.now().toISOString(),sessionId:"new-coverage",requirementsRevision:1});
      const evidence=new WorkResultService(fixture.repository,new SqliteGoalEvidenceRepository(fixture.database));
      await evidence.read({goalInputId:"goal",workbenchId,resultId:"result-1",receipt:{turnId:"new-coverage",toolCallId:"evidence"}});
      await expect(fixture.inbox.completeInput(fresh.inputId,"new-coverage",{outcome:"RESULT_SYNTHESIZED",completionSummary:"Verified existing evidence",synthesisState:{version:1,claims:[{statement:"Report delivered",requirementIds:["report"],resultIds:["result-1"]}],unresolved:[],conflicts:[]}})).resolves.toMatchObject({goalOutcomePersisted:true});
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get()?.n)).toBe(1);
      return;
    }
    await fixture.inbox.completeInput(recovery.inputId,"reconcile",{outcome:"DIRECT_ANSWER",completionSummary:"No durable action",committedByTool:true});
    expect(fixture.database.transaction(db=>db.prepare("SELECT receipt_kind FROM joi_goal_intents WHERE input_id=?").get(recovery.inputId))).toMatchObject({receipt_kind:"NO_ACTION"});
    for (let attempt=2;attempt<=3;attempt++) {
      fixture.clock.advance(180_000);await tick(true);
      const next=(await reader.listPendingInputs())[0];assert(next);
      const turnId="reconcile-"+String(attempt);
      await fixture.inbox.createTurn({inputId:next.inputId,turnId,workbenchId,createdAt:fixture.clock.now().toISOString(),sessionId:turnId,requirementsRevision:1});
      await fixture.inbox.completeInput(next.inputId,turnId,{outcome:"DIRECT_ANSWER",completionSummary:"No durable action",committedByTool:true});
    }
    fixture.clock.advance(180_000);await tick(true);
    expect(await liveness.load("goal",fixture.clock.now().toISOString())).toMatchObject({policyClass:"PAUSED",reasonCode:"goal_recovery_exhausted",noProgressCount:3});
    expect(await reader.listPendingInputs()).toEqual([]);
    expect(fixture.database.transaction(db=>db.prepare("SELECT status FROM joi_harness_maps WHERE goal_input_id='goal'").get())).toMatchObject({status:"ACTIVE"});
  } finally { await fixture.close(); }
});
