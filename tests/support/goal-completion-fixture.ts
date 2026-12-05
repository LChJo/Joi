import { JoiHarnessComponent } from "../../src/main/application/actors/components/joi-harness-component.js";
import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { createGoalEvidenceFixture } from "./goal-evidence-fixture.js";

export async function setup(review: string | undefined = "SYNTHESIS", delivery = true, committed = true,
  results: Parameters<typeof createGoalEvidenceFixture>[0] = [{}]) {
  const fixture = await createGoalEvidenceFixture(results);
  const now = fixture.clock.now().toISOString();
  const harness = new SqliteJoiHarnessRepository(fixture.database);
  await harness.createMap({ goalInputId: "goal", workbenchId: fixture.workbenchId, now });
  await harness.synchronizeWorkPaths({ now });
  fixture.database.transaction(db => {
    db.prepare("INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars,read_offset) VALUES ('goal',1,'USER','Check the current scope',23,23)").run();
    db.prepare("INSERT INTO joi_goal_requirements(goal_input_id,workbench_id,revision,processed_source_revision) VALUES ('goal',?,1,1)").run(fixture.workbenchId);
    db.prepare("INSERT INTO joi_goal_requirement_snapshots(goal_input_id,revision,requirements_json) VALUES ('goal',1,?)").run(JSON.stringify([
      { id: "finding", kind: "DELIVERABLE", mandatory: true, scope: "SCOPED", text: "Check the current scope",
        source: { sourceRevision: 1, start: 0, end: 23 }, acceptanceReview: review },
    ]));
    db.exec("UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='[\"finding\"]'; UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn'; UPDATE joi_inbox_messages SET requirements_revision=1 WHERE input_id LIKE 'joi_result_input:%'; UPDATE joi_goal_liveness SET authority='LIVENESS' WHERE goal_input_id='goal';");
  });
  const reads = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
  for (let index = 1; index <= results.length; index++) await reads.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: `result-${String(index)}`, receipt: { turnId: "synthesis-turn", toolCallId: index === 1 ? "read-result" : `read-result-${String(index)}` } });
  if (committed) await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { outcome: "RESULT_SYNTHESIZED",
    completionSummary: "The current scope has been checked. No follow-up is needed.",
    ...(delivery ? { finalDelivery: { messageId: "canonical-final-message" } } : {}),
    synthesisState: { version: 1, claims: [{ statement: "The current required scope is verified.", requirementIds: ["finding"], resultIds: ["result-1"] }], unresolved: [], conflicts: [] },
  });
  return { ...fixture, harness, now };
}

export async function tick(fixture: Awaited<ReturnType<typeof setup>>, harness = fixture.harness) {
  const actor = new JoiHarnessComponent({ scan: harness, writer: harness, reviewEnabled: true, scanEveryMillis: 0 });
  await actor.update({ clock: fixture.clock, now: fixture.clock.now(), tickId: 1 });
}

export function facts(fixture: Awaited<ReturnType<typeof setup>>) {
  return fixture.database.transaction(db => ({
    map: db.prepare("SELECT status,reviewed_revision,reviewed_requirements_revision,continuation_used FROM joi_harness_maps WHERE goal_input_id='goal'").get(),
    reviews: db.prepare("SELECT COUNT(*) AS count FROM joi_inbox_messages WHERE input_id LIKE 'joi_harness_review:%'").get()?.count,
    work: db.prepare("SELECT COUNT(*) AS count FROM work_items WHERE input_id='goal'").get()?.count,
  }));
}
