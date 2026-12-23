import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { enqueueGoalResultSynthesis } from "../../src/main/infrastructure/persistence/sqlite-goal-result-synthesis.js";
import { harnessReviewInputId } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-review-identity.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { decideGoalCheck } from "../../src/main/application/actors/components/goal-liveness-component.js";
import { queryGoalLifecycle } from "../../src/main/infrastructure/persistence/sqlite-goal-lifecycle.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

describe("goal-level result synthesis", () => {
  it.each(["RESULT_SYNTHESIZED", "RESULT_CONTINUE"] as const)("gives explicit same-revision reassessment a fresh review epoch: %s", async outcome => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "Synthetic", personaSummary: "Synthetic", projectLabel: "Synthetic", scopeSummary: "Synthetic" });
      const now = fixture.clock.now().toISOString();
      const previous = new Date(fixture.clock.now().getTime() - 60_000).toISOString();
      const goal = "goal-recurring-check";
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at,reopened_at)
          VALUES (?,?,'Check for changes; if none, finish without further action','CONSUMED',?,?,?,?)`).run(goal,goal,wb.workbenchId,previous,now,now);
        db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
          VALUES ('previous-turn',?,?,'previous-session','COMPLETED',?,?)`).run(goal,wb.workbenchId,previous,previous);
        db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES ('verified-check',?,?,'Check','{}','READ','COMPLETED',?,?)`).run(wb.workbenchId,goal,previous,previous);
        db.prepare(`INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES (?,1,1,?)`).run(goal,previous);
        db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,disposition,completion_summary,completed_at,updated_at)
          VALUES (?,1,'CONTINUE','Earlier gap',?,?)`).run(goal,previous,previous);
        db.prepare(`INSERT INTO joi_goal_outcome_history(goal_input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at)
          VALUES (?,1,0,'CONTINUE','Earlier gap',?)`).run(goal,previous);
      });
      const harness = new SqliteJoiHarnessRepository(fixture.database);
      await harness.createMap({ workbenchId: wb.workbenchId, goalInputId: goal, now: previous });
      fixture.database.transaction(db => {
        db.prepare(`UPDATE joi_harness_maps SET reviewed_revision=1,review_recovery_epoch=?,continuation_used=1 WHERE goal_input_id=?`).run(previous,goal);
        const reviewId = harnessReviewInputId(goal,1,undefined,previous);
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
          VALUES (?,?,'Earlier review','CONSUMED',?,?,?,?)`).run(reviewId,reviewId,wb.workbenchId,goal,previous,previous);
      });
      const inputId = fixture.database.transaction(db => enqueueGoalResultSynthesis(db,goal,wb.workbenchId,now));
      if (inputId === null) throw new Error("Expected explicit reassessment input");
      const inbox = new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      await inbox.createTurn({ inputId,workbenchId:wb.workbenchId,turnId:"reassessment",sessionId:"reassessment",createdAt:now });
      await inbox.completeInput(inputId,"reassessment",{ outcome,completionSummary:outcome === "RESULT_SYNTHESIZED" ? "Verified no new changes; no further action is required." : "A material check remains." });
      expect(fixture.database.transaction(db=>db.prepare("SELECT review_recovery_epoch,continuation_used FROM joi_harness_maps WHERE goal_input_id=?").get(goal)))
        .toEqual({ review_recovery_epoch:now,continuation_used:1 });
      const digests = await harness.listReviewDigests();
      expect(digests).toEqual([expect.objectContaining({ goalInputId:goal, resultRevision:1, recoveryEpoch:now })]);
      if (outcome === "RESULT_SYNTHESIZED") {
        const digest = digests[0];
        if (digest === undefined) throw new Error("Expected completion review");
        await harness.synchronizeWorkPaths({now});
        const reviewId = await harness.enqueueReview({digest,now});
        if (reviewId === null) throw new Error("Expected completion review input");
        await inbox.createTurn({inputId:reviewId,workbenchId:wb.workbenchId,turnId:"final-review",sessionId:"final-review",createdAt:now});
        expect(await harness.clearMap({goalInputId:goal,turnId:"final-review"})).toBe(true);
        await inbox.completeInput(reviewId,"final-review");
        expect(fixture.database.transaction(db=>queryGoalLifecycle(db,goal,now))).toMatchObject({policyClass:"FINISHED",homeStatus:"COMPLETED",executionState:"NONE"});
        expect(await harness.listReviewDigests()).toEqual([]);
      }
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE input_id=?").get(goal))).toEqual({n:1});
    } finally { await fixture.close(); }
  });

  it("rejects a completed disposition without verified completed Work but allows an explicit blocked outcome", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "研究", personaSummary: "persona", projectLabel: "诊断", scopeSummary: "分析" });
      const now = fixture.clock.now().toISOString();
      const synthesisInputId = "joi_result_input:goal:goal-all-failed";
      fixture.database.transaction((connection) => {
        connection.prepare(`INSERT INTO joi_inbox_messages
          (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
          VALUES ('goal-all-failed', 'key-all-failed', '给出可靠结论', 'CONSUMED', ?, ?, ?)`).run(workbench.workbenchId, now, now);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-original-failed', 'goal-all-failed', ?, 'session-original-failed', 'COMPLETED', ?, ?)`).run(workbench.workbenchId, now, now);
        connection.prepare(`INSERT INTO work_items
          (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          VALUES ('work-all-failed', ?, 'goal-all-failed', '关键分析', '{}', 'READ', 'FAILED', ?, ?)`).run(workbench.workbenchId, now, now);
        connection.prepare(`INSERT INTO joi_goal_result_sets
          (original_input_id, revision, synthesized_revision, synthetic_input_id, updated_at)
          VALUES ('goal-all-failed', 1, 0, ?, ?)`).run(synthesisInputId, now);
        connection.prepare(`INSERT INTO joi_inbox_messages
          (input_id, idempotency_key, body, status, workbench_id, goal_input_id, result_revision, created_at, updated_at)
          VALUES (?, 'key-synthesis-all-failed', 'synthesize', 'ROUTED', ?, 'goal-all-failed', 1, ?, ?)`).run(
          synthesisInputId, workbench.workbenchId, now, now,
        );
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-synthesis-all-failed', ?, ?, 'session-synthesis-all-failed', 'RUNNING', ?, ?)`).run(
          synthesisInputId, workbench.workbenchId, now, now,
        );
      });
      const inbox = new SqliteJoiInboxRepository(fixture.database);

      await expect(inbox.completeInput(synthesisInputId, "turn-synthesis-all-failed", {
        completionSummary: "无法可靠完成。",
        outcome: "RESULT_SYNTHESIZED",
      })).rejects.toMatchObject({ code: "joi_goal_synthesis_without_completed_work" });
      await expect(inbox.completeInput(synthesisInputId, "turn-synthesis-all-failed", {
        completionSummary: "关键分析没有得到可靠结果。",
        outcome: "RESULT_BLOCKED",
      })).resolves.toMatchObject({ disposition: "BLOCKED", goalOutcomePersisted: true });
    } finally {
      await fixture.close();
    }
  });

  it.each([false,true])("J20 batches results and settles the final assignment through the correct review path (pending note %s)", async pendingNote => {
    const fixture = await createRuntimeFixture();
    try {
      const workbench = await fixture.workbenchRegistry.create({ name: "研究", personaSummary: "persona", projectLabel: "股票", scopeSummary: "分析" });
      const partner = await fixture.partners.add({ capabilities: [], displayName: "分析搭档", kind: "local-pi", skills: [], tools: [] });
      const now = "2026-08-05T09:00:00.000Z";
      fixture.database.transaction((connection) => {
        connection.prepare(`INSERT INTO joi_inbox_messages
          (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
          VALUES ('goal-stock', 'idem-stock', '分析这只股票', 'CONSUMED', ?, ?, ?)`).run(workbench.workbenchId, now, now);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-stock', 'goal-stock', ?, 'joi_session:stock', 'COMPLETED', ?, ?)`).run(workbench.workbenchId, now, now);
        for (const index of [1, 2]) {
          connection.prepare(`INSERT INTO dispatch_plans
            (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
            VALUES (?, 'turn-stock', ?, '[]', ?)`).run(`plan-${String(index)}`, JSON.stringify({ workIds: [`work-${String(index)}`] }), now);
          connection.prepare(`INSERT INTO work_items
            (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
            VALUES (?, ?, 'goal-stock', ?, '{}', 'READ', ?, ?, ?)`)
            .run(`work-${String(index)}`, workbench.workbenchId, `工作 ${String(index)}`, index === 1 ? "COMPLETED" : "RUNNING", now, now);
          connection.prepare(`INSERT INTO dispatch_attempts
            (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`)
            .run(`attempt-${String(index)}`, `plan-${String(index)}`, `work-${String(index)}`, partner.partnerRevisionId,
              `action-${String(index)}`, index === 1 ? "COMPLETED" : "RUNNING", now, now);
          connection.prepare(`INSERT INTO partner_runs
            (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind,
             external_run_id, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'LOCAL_PI', ?, ?, ?, ?)`)
            .run(`run-${String(index)}`, `attempt-${String(index)}`, `action-${String(index)}`, workbench.workbenchId,
              `work-${String(index)}`, partner.partnerRevisionId, `local:${String(index)}`,
              index === 1 ? "COMPLETED" : "RUNNING", now, now);
        }
      });
      const insertResult = (index: number, createdAt: string) => fixture.database.transaction((connection) => {
        connection.prepare(`INSERT INTO work_result_bodies (body_ref, body, created_at) VALUES (?, 'PRIVATE RAW RESULT', ?)`)
          .run(`body-${String(index)}`, createdAt);
        connection.prepare(`INSERT INTO work_results
          (result_id, run_id, action_id, workbench_id, work_id, partner_revision_id, status, summary, body_ref,
           artifacts_json, is_late, is_authoritative, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 'COMPLETED', ?, ?, '[]', 0, 1, ?)`)
          .run(`result-${String(index)}`, `run-${String(index)}`, `action-${String(index)}`, workbench.workbenchId,
            `work-${String(index)}`, partner.partnerRevisionId, `摘要 ${String(index)}`, `body-${String(index)}`, createdAt);
        connection.prepare(`INSERT INTO work_result_verifications (result_id, status, created_at)
          VALUES (?, 'NOT_REQUIRED', ?)`).run(`result-${String(index)}`, createdAt);
        connection.prepare(`INSERT INTO partner_result_events
          (event_id, run_id, workbench_id, work_id, partner_revision_id, status, created_at)
          VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?)`)
          .run(`event-${String(index)}`, `run-${String(index)}`, workbench.workbenchId, `work-${String(index)}`, partner.partnerRevisionId, createdAt);
      });
      const inbox = new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      const nextCheck=()=>fixture.database.transaction(db=>db.prepare("SELECT next_check_at FROM joi_goal_liveness WHERE goal_input_id='goal-stock'").get()?.next_check_at);
      const later=new Date(fixture.clock.now().getTime()+160000).toISOString();
      const defer=()=>fixture.database.transaction(db=>db.prepare("UPDATE joi_goal_liveness SET next_check_at=? WHERE goal_input_id='goal-stock'").run(later));
      if(pendingNote) {
        await inbox.interject({goalInputId:"goal-stock",idempotencyKey:"keep",interjectionId:"keep",text:"保留引用。"});
        defer();
      }
      insertResult(1, now);
      await expect(inbox.enqueuePartnerResult({
        workbenchId: workbench.workbenchId, eventId: "event-1", resultId: "result-1", status: "COMPLETED", summary: "摘要 1", workId: "work-1",
      })).resolves.toBeNull();

      if(pendingNote)expect(nextCheck()).toBe(later);
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE work_items SET status = 'COMPLETED' WHERE work_id = 'work-2'").run();
        connection.prepare("UPDATE dispatch_attempts SET status = 'COMPLETED' WHERE dispatch_attempt_id = 'attempt-2'").run();
        connection.prepare("UPDATE partner_runs SET status = 'COMPLETED' WHERE run_id = 'run-2'").run();
      });
      insertResult(2, "2026-08-05T09:01:00.000Z");
      const synthesisInputId = await inbox.enqueuePartnerResult({
        workbenchId: workbench.workbenchId, eventId: "event-2", resultId: "result-2", status: "COMPLETED", summary: "摘要 2", workId: "work-2",
      });
      if(pendingNote){
        expect(synthesisInputId).toBeNull();
        expect(nextCheck()).toBe(fixture.clock.now().toISOString());
        const current=fixture.clock.now().toISOString();
        fixture.database.transaction(db=>db.prepare("UPDATE joi_goal_liveness SET idle_since=? WHERE goal_input_id='goal-stock'").run(current));
        const liveness=new SqliteGoalLivenessStore(fixture.database);
        const identity=(await liveness.listDue({now:current,limit:1}))[0];
        const candidate=identity && await liveness.loadCandidate(identity,current);
        if (!candidate) throw new Error("Missing scheduled result review");
        expect(decideGoalCheck(candidate,true,current).intent).toBe("INSPECT");
        expect((await inbox.listInterjections("goal-stock")).items[0]?.status).toBe("PENDING");
        defer();
        await inbox.enqueuePartnerResult({workbenchId:workbench.workbenchId,eventId:"event-2",resultId:"result-2",status:"COMPLETED",summary:"摘要 2",workId:"work-2"});
        expect(nextCheck()).toBe(later);
        return;
      }
      expect(synthesisInputId).toBe("joi_result_input:goal:goal-stock");
      expect(await inbox.loadInput(synthesisInputId ?? "missing")).toMatchObject({
        goalInputId: "goal-stock", resultRevision: 2, status: "PENDING",
      });
      const synthesisBody = (await inbox.loadInput(synthesisInputId ?? "missing"))?.body ?? "";
      expect(synthesisBody).not.toContain("result-1");
      expect(synthesisBody).not.toContain("result-2");
      expect(synthesisBody).not.toContain("PRIVATE RAW RESULT");
      // The acceptance verdict is part of the evidence line, and the guidance no longer
      // treats every COMPLETED result as verified.
      expect(synthesisBody).toContain("verification=NOT_REQUIRED");
      expect(synthesisBody).toContain("verification=PASSED are verified evidence");
      expect(synthesisBody).toContain("A verified empty result is a successful result");
      expect(synthesisBody).not.toContain("Treat COMPLETED results as verified evidence");

      const before = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date("2026-08-05T09:01:01.000Z"));
      expect(before.goals[0]).toMatchObject({ canDelete: false, goalId: "goal-stock", status: "FINALIZING" });
      expect(before.thinking).toEqual(expect.arrayContaining([
        expect.objectContaining({ goalId: "goal-stock", phase: "queued" }),
      ]));

      fixture.database.transaction((connection) => {
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-synthesis', ?, ?, ?, 'RUNNING', ?, ?)`)
          .run(synthesisInputId, workbench.workbenchId, `joi_synthesis_session:${workbench.workbenchId}`,
            "2026-08-05T09:01:02.000Z", "2026-08-05T09:01:02.000Z");
        connection.prepare("UPDATE joi_inbox_messages SET status = 'ROUTED' WHERE input_id = ?").run(synthesisInputId);
      });
      // A recovery tool may have reopened the same Work while this result turn was running.
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE work_items SET status = 'RUNNING' WHERE work_id = 'work-2'").run();
      });
      await expect(inbox.completeInput(synthesisInputId ?? "missing", "turn-synthesis", {
        completionSummary: "旧失败已处理，正在重派。",
        outcome: "RESULT_SYNTHESIZED",
      })).resolves.toMatchObject({ goalOutcomePersisted: false });
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT COUNT(*) AS count FROM joi_goal_outcomes WHERE input_id = 'goal-stock'",
      ).get())).toEqual({ count: 0 });
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT synthesized_revision FROM joi_goal_result_sets WHERE original_input_id = 'goal-stock'",
      ).get())).toEqual({ synthesized_revision: 0 });

      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE work_items SET status = 'COMPLETED' WHERE work_id = 'work-2'").run();
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-synthesis-continue', ?, ?, ?, 'RUNNING', ?, ?)`).run(
          synthesisInputId, workbench.workbenchId, `joi_synthesis_session:${workbench.workbenchId}`,
          "2026-08-05T09:01:02.500Z", "2026-08-05T09:01:02.500Z",
        );
        connection.prepare("UPDATE joi_inbox_messages SET status = 'ROUTED' WHERE input_id = ?").run(synthesisInputId);
      });
      await inbox.completeInput(synthesisInputId ?? "missing", "turn-synthesis-continue", {
        completionSummary: "横评维度已建立，但近七天来源仍需补齐。",
        outcome: "RESULT_CONTINUE",
      });
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT disposition, completion_summary FROM joi_goal_outcomes WHERE input_id = 'goal-stock'",
      ).get())).toEqual({
        completion_summary: "横评维度已建立，但近七天来源仍需补齐。",
        disposition: "CONTINUE",
      });
      expect(fixture.database.transaction(connection => connection.prepare(
        "SELECT completion_summary FROM joi_goal_outcome_history WHERE goal_input_id = 'goal-stock' AND result_revision = 2",
      ).get())).toEqual({ completion_summary: "横评维度已建立，但近七天来源仍需补齐。" });

      expect(await inbox.retry("goal-stock", {})).toMatchObject({ status: "CONSUMED" });
      const resumedInputId = String(fixture.database.transaction(connection => connection.prepare(
        "SELECT synthetic_input_id FROM joi_goal_result_sets WHERE original_input_id='goal-stock'",
      ).get())?.synthetic_input_id);
      expect(resumedInputId).not.toBe(synthesisInputId);
      await inbox.createTurn({ inputId: resumedInputId, workbenchId: workbench.workbenchId, turnId: "turn-synthesis-final",
        sessionId: `joi_synthesis_session:${workbench.workbenchId}`, createdAt: new Date().toISOString() });
      await inbox.completeInput(resumedInputId, "turn-synthesis-final", {
        completionSummary: "两项分析均已完成，结论已汇总。",
        outcome: "RESULT_SYNTHESIZED",
      });

      const after = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date("2026-08-05T09:01:03.000Z"));
      expect(after.goals[0]).toMatchObject({
        canDelete: true, completionSummary: "两项分析均已完成，结论已汇总。", goalId: "goal-stock", status: "COMPLETED",
      });
      await expect(inbox.enqueuePartnerResult({
        workbenchId: workbench.workbenchId, eventId: "event-2", resultId: "result-2", status: "COMPLETED", summary: "摘要 2", workId: "work-2",
      })).resolves.toBeNull();
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT revision, synthesized_revision FROM joi_goal_result_sets WHERE original_input_id = 'goal-stock'",
      ).get())).toEqual({ revision: 2, synthesized_revision: 2 });
      await expect(inbox.dismiss("goal-stock")).resolves.toMatchObject({ inputId: "goal-stock" });
    } finally {
      await fixture.close();
    }
  });
});
