import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";
import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";

const target = "飞书页面 A";
const requirement = { id: "publish", kind: "DELIVERABLE", scope: "SCOPED", mandatory: true,
  text: "将本轮修订稿写入飞书页面 A", deliveryTarget: target, source: { sourceRevision: 1, start: 0, end: 12 } };
const draft = { version: 1 as const, claims: [{ statement: "修订稿已交付", requirementIds: ["publish"], resultIds: ["result-1"] }],
  unresolved: [], conflicts: [] };

async function deliveryFixture(receiptTarget?: string) {
  const handoff = { version: 1 as const, conclusion: "修订稿", requirementIds: ["publish"], evidenceResultIds: [],
    artifactRefs: ["local-draft.md"], unresolved: [], conflicts: [],
    ...(receiptTarget === undefined ? {} : { deliveryReceipts: [{ requirementId: "publish", target: receiptTarget, reference: "doc-A/revision-42" }] }) };
  const f = await createGoalEvidenceFixture([{ handoff }]);
  f.database.transaction(db => {
    db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(f.workbenchId);
    db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify([requirement]));
    db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["publish"]';
      UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn'`);
    db.prepare("UPDATE joi_inbox_messages SET requirements_revision=1 WHERE input_id=?").run(f.inputId);
  });
  await new WorkResultService(f.repository, new SqliteGoalEvidenceRepository(f.database)).read({
    goalInputId: "goal", workbenchId: f.workbenchId, resultId: "result-1", receipt: { turnId: "synthesis-turn", toolCallId: "read" },
  });
  return f;
}

it.each([undefined, "飞书页面 B"])("does not publish final history without a receipt for the requested destination (%s)", async receiptTarget => {
  const f = await deliveryFixture(receiptTarget);
  try {
    const summary = "已交付 Markdown 文件。飞书页面尚未写回。";
    await expect(f.inbox.completeInput(f.inputId, "synthesis-turn", { outcome: "RESULT_SYNTHESIZED", synthesisState: draft, completionSummary: summary }))
      .rejects.toMatchObject({ code: "goal_synthesis_coverage_incomplete", issues: { missingRequirementIds: ["publish"] } });
    const harness = new SqliteJoiHarnessRepository(f.database);
    const now = f.clock.now().toISOString();
    await harness.createMap({ goalInputId: "goal", workbenchId: f.workbenchId, now });
    const state = { ...draft, unresolved: [{ description: "核对目标页面并写回修订稿", requirementIds: ["publish"], resultIds: ["result-1"] }] };
    await expect(f.inbox.completeInput(f.inputId, "synthesis-turn", { outcome: "RESULT_CONTINUE", synthesisState: state, completionSummary: summary }))
      .resolves.toMatchObject({ disposition: "CONTINUE" });
    expect(f.database.transaction(db => db.prepare("SELECT result_id FROM joi_goal_result_history").all())).toEqual([]);
    expect(await harness.listReviewDigests()).toContainEqual(expect.objectContaining({ goalInputId: "goal", continuationRequested: true }));
  } finally { await f.close(); }
});

it("accepts scoped target confirmation and still refuses an unscoped material gap", async () => {
  const f = await deliveryFixture(target);
  try {
    const state = { ...draft, unresolved: [{ description: "A required attachment is missing", requirementIds: [], resultIds: [] }] };
    await expect(f.inbox.validateSynthesisState(f.inputId, state, "RESULT_SYNTHESIZED"))
      .rejects.toMatchObject({ code: "goal_synthesis_coverage_incomplete", issues: { unscopedGapCount: 1 } });
    await expect(f.inbox.completeInput(f.inputId, "synthesis-turn", { outcome: "RESULT_SYNTHESIZED", synthesisState: draft, completionSummary: "修订稿已写回并核对。" }))
      .resolves.toMatchObject({ disposition: "COMPLETED" });
  } finally { await f.close(); }
});

it("cannot settle a later execution with the preceding execution's delivery receipt", async () => {
  const f = await deliveryFixture(target);
  try {
    f.database.transaction(db => db.prepare("UPDATE partner_runs SET created_at='2000-01-01' WHERE run_id='run-1'").run());
    await expect(f.inbox.validateSynthesisState(f.inputId, draft, "RESULT_SYNTHESIZED"))
      .rejects.toMatchObject({ issues: { missingDeliveryRequirementIds: ["publish"] } });
  } finally { await f.close(); }
});

it("does not turn a retired requirement's gap into a current unscoped gap during text-only recovery", async () => {
  const f = await deliveryFixture(target);
  try {
    const prior = { ...draft, source: "MODEL", resultRevision: 1, requirementsRevision: 0,
      claims: draft.claims.map(claim => ({ ...claim, verification: "VERIFIED" })),
      unresolved: [{ description: "Delivery to the superseded destination", requirementIds: ["retired"], resultIds: [] }] };
    const now = f.clock.now().toISOString();
    f.database.transaction(db => db.prepare(`INSERT INTO joi_goal_outcomes
      (input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,updated_at,synthesis_state_json)
      VALUES ('goal',1,0,'CONTINUE','Earlier state',?,?,?)`).run(now, now, JSON.stringify(prior)));
    await expect(f.inbox.validateSynthesisState(f.inputId, undefined, "RESULT_SYNTHESIZED")).resolves.toBeUndefined();
  } finally { await f.close(); }
});
