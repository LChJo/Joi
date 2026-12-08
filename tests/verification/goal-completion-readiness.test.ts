import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { setup, tick, facts } from "../support/goal-completion-fixture.js";
import { SqliteUserQuestionStore } from "../../src/main/infrastructure/persistence/sqlite-user-question-store.js";
import { UserQuestionService } from "../../src/main/application/joi/user-question-service.js";
import { SqliteWorkPlanRepository } from "../../src/main/infrastructure/persistence/sqlite-work-plan-repository.js";
import { SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { WorkOrchestrationService } from "../../src/main/application/work/work-orchestration-service.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { loadGoalCheckCandidate } from "../../src/main/infrastructure/persistence/sqlite-goal-lifecycle.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

async function startReview(fixture: Awaited<ReturnType<typeof setup>>) {
  const [digest] = await fixture.harness.listReviewDigests();
  assert(digest !== undefined);
  const inputId = await fixture.harness.enqueueReview({ digest, now: fixture.now });
  assert(inputId !== null);
  await fixture.inbox.createTurn({ inputId, workbenchId: fixture.workbenchId, sessionId: "review-session", turnId: "review-turn", createdAt: fixture.now, requirementsRevision: 1 });
  return inputId;
}

describe("Experimental completion scheduling: enforce-mode release readiness", () => {
  it.each(["USER_APPROVAL", "INDEPENDENT_REVIEW"])("requires a matching %s receipt at the ordinary review clear gate", async review => {
    const fixture = await setup(review);
    try {
      const [digest] = await fixture.harness.listReviewDigests();
      assert(digest !== undefined);
      const inputId = await fixture.harness.enqueueReview({ digest, now: fixture.now });
      assert(inputId !== null);
      await fixture.inbox.createTurn({ inputId, workbenchId: fixture.workbenchId, sessionId: "review-session", turnId: "review-turn", createdAt: fixture.now, requirementsRevision: 1 });
      expect(await fixture.harness.clearMap({ goalInputId: "goal", turnId: "review-turn" })).toBe(false);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
    } finally { await fixture.close(); }
  });

  it.each(["approve", "default", "late-approve", "legacy-late-approve", "hold-resume", "stale"] as const)("uses only explicit approval bound to the current delivery (%s)", async choice => {
    const fixture = await setup("USER_APPROVAL");
    const questions = new UserQuestionService({ store: new SqliteUserQuestionStore(fixture.database), clock: fixture.clock,
      onAnswered: async question => { await fixture.inbox.applyAnsweredGoalQuestion(question.questionId); } });
    try {
      const inputId = await startReview(fixture);
      expect(await fixture.harness.clearMap({ goalInputId: "goal", turnId: "review-turn" })).toBe(false);
      const [question] = await questions.list({ kind: "GOAL", id: "goal" });
      assert(question !== undefined);
      expect(question.options.map(option => option.id)).toContain("approve");
      expect(question.defaultOptionIds).not.toContain("approve");
      await fixture.inbox.completeInput(inputId, "review-turn");
      if (choice === "stale") fixture.database.transaction(db => db.prepare("UPDATE joi_goal_outcomes SET completion_summary='Changed synthetic conclusion' WHERE input_id='goal'").run());
      if (choice === "late-approve" || choice === "legacy-late-approve") {
        if (choice === "legacy-late-approve") fixture.database.transaction(db =>
          db.prepare("UPDATE user_questions SET expires_at=? WHERE question_id=?").run(
            new Date(fixture.clock.now().getTime() + 30 * 60_000).toISOString(), question.questionId));
        expect(question.explicitApproval).toBe(true);
        expect(question.expiresAt).toBeUndefined();
        fixture.clock.advance(2 * 60 * 60_000);
        expect(await questions.expire()).toEqual([]);
        expect(await questions.list({ kind: "GOAL", id: "goal" })).toEqual([
          expect.objectContaining({ questionId: question.questionId, status: "ACTIVE", explicitApproval: true }),
        ]);
        await tick(fixture);
        expect(facts(fixture).work).toBe(1);
        expect(facts(fixture).map?.status).toBe("ACTIVE");
        await questions.answer({ kind: "GOAL", id: "goal" }, question.questionId, { version: question.version, selectedOptionIds: ["approve"] });
      } else await questions.answer({ kind: "GOAL", id: "goal" }, question.questionId, choice === "default"
        ? { version: question.version, useDefault: true } : { version: question.version, selectedOptionIds: [choice === "hold-resume" ? "hold" : "approve"] });
      if (choice === "default" || choice === "hold-resume") {
        await tick(fixture);
        expect(facts(fixture).map?.status).toBe("ACTIVE");
        if (choice === "hold-resume") {
          expect(await fixture.inbox.retry("goal", {})).not.toBeNull();
          await fixture.inbox.createTurn({ inputId, workbenchId: fixture.workbenchId, sessionId: "review-session-2", turnId: "review-turn-2", createdAt: fixture.clock.now().toISOString(), requirementsRevision: 1 });
          expect(await fixture.harness.clearMap({ goalInputId: "goal", turnId: "review-turn-2" })).toBe(false);
          const [next] = await questions.list({ kind: "GOAL", id: "goal" });
          assert(next !== undefined);
          expect(next.questionId).not.toBe(question.questionId);
          expect(next.version).toBeGreaterThan(question.version);
        }
      } else {
        await fixture.inbox.createTurn({ inputId, workbenchId: fixture.workbenchId, sessionId: "review-session-2", turnId: "review-turn-2", createdAt: fixture.now, requirementsRevision: 1 });
        expect(await fixture.harness.clearMap({ goalInputId: "goal", turnId: "review-turn-2" })).toBe(choice !== "stale");
      }
      expect(facts(fixture).map?.status).toBe(["approve", "late-approve", "legacy-late-approve"].includes(choice) ? "CLEARED" : "ACTIVE");
    } finally { await fixture.close(); }
  });

  it.each(["distinct", "same", "unassigned", "rejected"] as const)("checks actual reviewer identity, assignment and semantic verdict (%s)", async kind => {
    const fixture = await setup("INDEPENDENT_REVIEW", true, false, [{}, {}]);
    try {
      const partner = await fixture.partners.add({ capabilities: [], displayName: "Independent synthetic reviewer", kind: "local-pi", skills: [], tools: [] });
      fixture.database.transaction(db => {
        if (kind !== "same") {
          db.prepare("UPDATE dispatch_attempts SET partner_revision_id=? WHERE work_id='work-2'").run(partner.partnerRevisionId);
          db.prepare("UPDATE partner_runs SET partner_revision_id=? WHERE work_id='work-2'").run(partner.partnerRevisionId);
          db.prepare("UPDATE work_results SET partner_revision_id=? WHERE work_id='work-2'").run(partner.partnerRevisionId);
          db.prepare("UPDATE partner_result_events SET partner_revision_id=? WHERE work_id='work-2'").run(partner.partnerRevisionId);
        }
        db.prepare("UPDATE work_items SET intent_json=? WHERE work_id='work-2'").run(JSON.stringify({ independentReview: kind !== "unassigned", evidenceResultIds: ["result-1"] }));
        db.prepare("UPDATE work_results SET handoff_json=?,handoff_status='PROVIDED' WHERE result_id='result-2'").run(JSON.stringify({
          version: 1, conclusion: "Independent synthetic assessment", requirementIds: ["finding"], evidenceResultIds: ["result-1"], artifactRefs: [], unresolved: [], conflicts: [],
          reviewVerdict: kind === "rejected" ? "REJECTED" : "ACCEPTED",
        }));
      });
      await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { outcome: "RESULT_SYNTHESIZED", completionSummary: "Current scope assessed.", finalDelivery: { messageId: "canonical-final" },
        synthesisState: { version: 1, claims: [{ statement: "Current scope assessed", requirementIds: ["finding"], resultIds: ["result-1", "result-2"] }], unresolved: [], conflicts: [] } });
      const inputId = await startReview(fixture);
      expect(await fixture.harness.clearMap({ goalInputId: "goal", turnId: "review-turn" })).toBe(kind === "distinct");
      await fixture.inbox.completeInput(inputId, "review-turn");
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe(kind === "distinct" ? "CLEARED" : "ACTIVE");
    } finally { await fixture.close(); }
  });

  it("persists a scoped independent review assignment through the real Work plan, not a self-report", async () => {
    const fixture = await setup("INDEPENDENT_REVIEW");
    try {
      await startReview(fixture);
      const reviewer = await fixture.partners.add({ capabilities: [], displayName: "Scoped reviewer", kind: "local-pi", skills: [], tools: [] });
      const producer = fixture.database.transaction(db => db.prepare("SELECT rev.partner_id FROM work_results r JOIN partner_revisions rev ON rev.partner_revision_id=r.partner_revision_id WHERE r.result_id='result-1'").get()?.partner_id);
      assert(typeof producer === "string");
      const repository = new SqliteWorkPlanRepository(fixture.database);
      const work = new WorkOrchestrationService({ clock: fixture.clock, ids: fixture.ids, partners: fixture.partners, repository,
        requirements: new SqliteGoalRequirementsRepository(fixture.database), evidence: new SqliteGoalEvidenceRepository(fixture.database),
        policy: { evaluate: () => Promise.resolve({ allowed: true }) } });
      const request = { inputId: "goal", workbenchId: fixture.workbenchId, turnId: "review-turn", requirementsRevision: 1, dependencies: [],
        work: [{ key: "review", title: "Review", instructions: "Review only this scope and evidence; return a typed review verdict.", partnerId: producer,
          accessMode: "READ" as const, independentReview: true as const, requirementIds: ["finding"], evidenceResultIds: ["result-1"],
          acceptanceChecks: [{ kind: "BODY_PRESENT" as const }], executionNeeds: [] }] };
      await expect(work.plan(request)).rejects.toMatchObject({ code: "goal_independent_review_assignment_invalid" });
      expect(facts(fixture).work).toBe(1);
      const [assignment] = request.work;
      assert(assignment !== undefined);
      await work.plan({ ...request, work: [{ ...assignment, partnerId: reviewer.partnerId }] });
      expect(facts(fixture).work).toBe(2);
      const assignments = fixture.database.transaction(db => db.prepare("SELECT intent_json FROM work_items WHERE input_id='goal' AND json_extract(intent_json,'$.independentReview')=1").all());
      expect(assignments).toHaveLength(1);
      expect(JSON.parse(String(assignments[0]?.intent_json))).toMatchObject({ independentReview: true, evidenceResultIds: ["result-1"], requirementIds: ["finding"] });
    } finally { await fixture.close(); }
  });

  it("does not allow implicit ordinary-review completion to skip a human approval", async () => {
    const fixture = await setup("USER_APPROVAL");
    try {
      const review = await startReview(fixture);
      await fixture.inbox.completeInput(review, "review-turn");
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      const active = await new SqliteUserQuestionStore(fixture.database).list({ kind: "GOAL", id: "goal" });
      expect(active.some(question => question.status === "ACTIVE" && question.options.some(option => option.id === "approve"))).toBe(true);
    } finally { await fixture.close(); }
  });

  it.each(["USER_APPROVAL", "INDEPENDENT_REVIEW"])("does not let a direct completion bypass explicit %s obligations", async review => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "Synthetic", personaSummary: "fixture", projectLabel: "fixture", scopeSummary: "fixture" });
      const now = fixture.clock.now().toISOString();
      fixture.database.transaction(db => {
        db.prepare("INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES ('goal','goal','Review required','PENDING',?,?,?)").run(wb.workbenchId, now, now);
        db.prepare("INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars,read_offset) VALUES ('goal',1,'USER','Review required',15,15)").run();
        db.prepare("INSERT INTO joi_goal_requirements(goal_input_id,workbench_id,revision,processed_source_revision) VALUES ('goal',?,1,1)").run(wb.workbenchId);
        db.prepare("INSERT INTO joi_goal_requirement_snapshots(goal_input_id,revision,requirements_json) VALUES ('goal',1,?)").run(JSON.stringify([{ id: "delivery", text: "Review required", mandatory: true, kind: "DELIVERABLE", scope: "GLOBAL", acceptanceReview: review, source: { sourceRevision: 1, start: 0, end: 15 } }]));
      });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await inbox.createTurn({ inputId: "goal", workbenchId: wb.workbenchId, turnId: "direct-turn", sessionId: "direct-session", createdAt: now, requirementsRevision: 1 });
      await expect(inbox.completeInput("goal", "direct-turn", { outcome: "DIRECT_ANSWER", completionSummary: "Synthetic answer", committedByTool: true })).rejects.toMatchObject({ code: "goal_requirements_distinct_acceptance_required" });
      expect(fixture.database.transaction(db => db.prepare("SELECT 1 FROM joi_turn_completions WHERE input_id='goal'").get())).toBeUndefined();
    } finally { await fixture.close(); }
  });

  it("idle lifecycle does not demand an impossible FINALIZE while the active map retains review obligations", async () => {
    const fixture = await setup("INDEPENDENT_REVIEW");
    try {
      const review = await startReview(fixture);
      await fixture.inbox.completeInput(review, "review-turn");
      const candidate = fixture.database.transaction(db => loadGoalCheckCandidate(db, "goal", fixture.now));
      expect(candidate?.mustFinalize).not.toBe(true);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
    } finally { await fixture.close(); }
  });

  it("cannot automatically close from only the first page when the remaining page contains material uncertainty", async () => {
    const fixture = await setup("SYNTHESIS", true, false);
    try {
      fixture.database.transaction(db => {
        db.prepare("DELETE FROM joi_goal_evidence_reads WHERE goal_input_id='goal'").run();
        db.prepare("UPDATE work_result_bodies SET body=? WHERE body_ref=(SELECT body_ref FROM work_results WHERE result_id='result-1')")
          .run("Synthetic first page. ".repeat(500) + " Important scope remains unverified on the last page.");
      });
      const reads = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
      const page = await reads.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-1", receipt: { turnId: "synthesis-turn", toolCallId: "first-page" } });
      expect(page.nextCursor).toBeDefined();
      await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", {
        outcome: "RESULT_SYNTHESIZED", completionSummary: "The entire current scope is covered.", finalDelivery: { messageId: "synthetic-final" },
        synthesisState: { version: 1, claims: [{ statement: "All current scope is covered", requirementIds: ["finding"], resultIds: ["result-1"] }], unresolved: [], conflicts: [] },
      });
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      const review = fixture.database.transaction(db => db.prepare("SELECT input_id FROM joi_inbox_messages WHERE input_id LIKE 'joi_harness_review:%'").get()?.input_id);
      assert(typeof review === "string" && page.nextCursor !== undefined);
      await fixture.inbox.createTurn({ inputId: review, workbenchId: fixture.workbenchId, sessionId: "review-session", turnId: "review-turn", createdAt: fixture.now, requirementsRevision: 1 });
      expect(await fixture.harness.clearMap({ goalInputId: "goal", turnId: "review-turn" })).toBe(false);
      await reads.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-1", cursor: page.nextCursor, receipt: { turnId: "review-turn", toolCallId: "tail-page" } });
      expect(await fixture.harness.clearMap({ goalInputId: "goal", turnId: "review-turn" })).toBe(true);
    } finally { await fixture.close(); }
  });

  it("retains model review when uncited Work in the current execution performed writes", async () => {
    const fixture = await setup("SYNTHESIS", true, true, [{}, {}]);
    try {
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET access_mode='WRITE' WHERE work_id='work-2'").run());
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
      expect(facts(fixture).reviews).toBe(1);
    } finally { await fixture.close(); }
  });

  it.each(["unknown-run", "unconfirmed-stop"])("the ordinary review and recovery cannot bypass %s execution", async kind => {
    const fixture = await setup("SYNTHESIS");
    try {
      const review = await startReview(fixture);
      fixture.database.transaction(db => {
        if (kind === "unknown-run") db.prepare("UPDATE partner_runs SET status='UNKNOWN' WHERE run_id='run-1'").run();
        else db.prepare("INSERT INTO partner_run_quarantines(dispatch_attempt_id,work_id,root_key,created_at) VALUES ('attempt-1','work-1','synthetic-workspace',?)").run(fixture.now);
      });
      expect(await fixture.harness.clearMap({ goalInputId: "goal", turnId: "review-turn" })).toBe(false);
      await fixture.inbox.completeInput(review, "review-turn");
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("ACTIVE");
    } finally { await fixture.close(); }
  });

  it("does not let a full batch of gated continuation candidates starve a ready goal", async () => {
    const fixture = await setup();
    try {
      fixture.database.transaction(db => {
        for (let index = 0; index < 10; index++) {
          const id = `waiting-${String(index)}`;
          db.prepare("INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,clarification_reason_code,clarification_prompt,created_at,updated_at) VALUES (?,?,'Synthetic','CLARIFICATION_REQUIRED',?,'question_required','A pending user question','2020-01-01','2020-01-01')").run(id, id, fixture.workbenchId);
          db.prepare("INSERT INTO joi_harness_maps(goal_input_id,workbench_id,status,created_at,updated_at) VALUES (?,?,'ACTIVE','2020-01-01','2020-01-01')").run(id, fixture.workbenchId);
          db.prepare("INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES (?,1,1,'2020-01-01')").run(id);
          db.prepare("INSERT INTO joi_goal_outcomes(input_id,result_revision,disposition,completion_summary,completed_at,updated_at) VALUES (?,1,'CONTINUE','Synthetic','2020-01-01','2020-01-01')").run(id);
          db.prepare("INSERT INTO joi_goal_execution_gates(goal_input_id,question_id,question_version,status,reason_code,created_at,updated_at) VALUES (?,?,1,'WAITING_INPUT','question_required','2020-01-01','2020-01-01')").run(id, `question-${id}`);
        }
      });
      await tick(fixture);
      fixture.clock.advance(1000);
      await tick(fixture);
      expect(facts(fixture).map?.status).toBe("CLEARED");
    } finally { await fixture.close(); }
  });
});
