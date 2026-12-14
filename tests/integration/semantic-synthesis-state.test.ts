import { assessGoalSynthesis } from "../../src/main/infrastructure/persistence/sqlite-goal-synthesis-state.js";
import path from "node:path";
import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";
import { SqliteAutomationStore } from "../../src/main/infrastructure/persistence/sqlite-automation-store.js";
import { AutomationService } from "../../src/main/application/automation/automation-service.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { Type } from "typebox";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, getCurrentTools, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import { JoiHarnessComponent } from "../../src/main/application/actors/components/joi-harness-component.js";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime.js";
import { PiNativeSessionStore } from "../../src/main/infrastructure/pi/pi-native-session-store.js";
import { SqlitePiReasoningSessionStore } from "../../src/main/infrastructure/persistence/sqlite-pi-reasoning-session-store.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { GOAL_CONTINUATION_STALLED_PROMPT } from "../../src/shared/joi.js";
import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { enqueueGoalResultSynthesis } from "../../src/main/infrastructure/persistence/sqlite-goal-result-synthesis.js";

const handoff = { version: 1 as const, conclusion: "SEMANTIC_CONCLUSION", requirementIds: [], evidenceResultIds: [], artifactRefs: [],
  unresolved: ["MIDDLE_GAP"], conflicts: ["CONFLICT_REQUIRES_REVIEW"] };
const state = { version: 1 as const,
  claims: [{ statement: "The first finding is supported", requirementIds: [], resultIds: ["result-1"] },
    { statement: "A failed run is not accepted evidence", requirementIds: [], resultIds: ["result-2"] }],
  unresolved: [{ description: "MIDDLE_GAP", requirementIds: [], resultIds: ["result-2"] }],
  conflicts: [{ description: "CONFLICT_REQUIRES_REVIEW", resultIds: ["result-1", "result-2"] }] };

describe("semantic incremental synthesis state", () => {
  it("RUN-04 separates a repeated scoped obligation from unrelated evidence and advisory gaps", async () => {
    const f = await createGoalEvidenceFixture([{}, {}]);
    try {
      const now = f.clock.now().toISOString();
      const reviewId = "joi_harness_review:goal:goal:r2:q1";
      const draft = (resultRevision: number) => JSON.stringify({ version: 1, source: "MODEL", resultRevision,
        requirementsRevision: 1, claims: [], conflicts: [], unresolved: [
          { description: "Check target", requirementIds: ["target"], resultIds: [] },
          { description: "Extra", requirementIds: ["extra"], resultIds: [], advisory: true },
        ] });
      f.database.transaction(db => {
        db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(f.workbenchId);
        db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify(["target","extra"].map(id =>
          ({ id, kind: "CONSTRAINT", mandatory: id === "target", scope: "SCOPED", text: id, source: { sourceRevision: 1, start: 0, end: 1 } }))));
        db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["extra"]';
          UPDATE joi_goal_result_sets SET synthesized_revision=revision,synthesized_requirements_revision=1;
          UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn';
          UPDATE joi_inbox_messages SET status='CONSUMED';`);
        db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,requirements_revision,completion_summary,disposition,completed_at,updated_at,synthesis_state_json)
          VALUES ('goal',2,1,'summary','CONTINUE',?,?,?)`).run(now, now, draft(2));
        db.prepare(`INSERT OR REPLACE INTO joi_goal_outcome_history(goal_input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,synthesis_state_json)
          VALUES ('goal',1,1,'CONTINUE','summary',?,?)`).run(now, draft(1));
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,goal_input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
          VALUES (?,'goal','review','review','PENDING',?,?,?)`).run(reviewId, f.workbenchId, now, now);
      });
      const focus = { resultRevision: 2, requirementsRevision: 1, requirementIds: ["target"],
        repeatedIds: ["target"], outsideLatestScope: ["target"] };
      expect(await f.inbox.loadInput(reviewId)).toMatchObject({ gapFocus: focus });
      f.database.transaction(db => {
        db.exec("UPDATE joi_goal_outcomes SET disposition='ACCEPTED_WITH_GAPS'");
        db.prepare("UPDATE joi_inbox_messages SET reopened_at=?,status='PENDING' WHERE input_id='goal'")
          .run(new Date(Date.parse(now) + 1000).toISOString());
      });
      expect(await f.inbox.loadInput("goal")).toMatchObject({ gapFocus: focus });
      f.database.transaction(db => {
        db.exec("UPDATE joi_goal_outcomes SET disposition='CONTINUE'");
        db.exec("UPDATE joi_inbox_messages SET reopened_at=NULL,status='CONSUMED' WHERE input_id='goal'");
      });
      f.database.transaction(db => db.exec(`UPDATE partner_runs SET requirement_ids_json='["target"]'`));
      expect(await f.inbox.loadInput(reviewId)).toMatchObject({ gapFocus: { ...focus, outsideLatestScope: [] } });
      f.database.transaction(db => db.exec("UPDATE joi_goal_result_sets SET revision=3"));
      expect(await f.inbox.loadInput(reviewId)).not.toHaveProperty("gapFocus");
      const service = new AutomationService({ clock: f.clock, ids: f.ids, store: new SqliteAutomationStore(f.database), workbenches: f.workbenches });
      const routine = await service.create({ frequency: { kind: "interval", hours: 1 }, name: "Recurring", prompt: "Check", workbenchId: f.workbenchId });
      const later = new Date(Date.parse(now) + 3600_000).toISOString();
      f.database.transaction(db => {
        db.exec("UPDATE joi_goal_result_sets SET revision=2");
        db.prepare(`INSERT INTO joi_automation_runs(run_id,routine_id,input_id,occurrence_at,idempotency_key,triggered_at,queued_at,status,result,execution_sequence)
          VALUES ('run',?,'goal',?,'run-key',?,?,'RUNNING','RUNNING',1)`).run(routine.routineId,later,later,later);
      });
      expect(await f.inbox.loadInput(reviewId)).not.toHaveProperty("gapFocus");
    } finally { await f.close(); }
  });

  it("keeps four verified planned stages moving without charging any continuation round", async () => {
    const fixture = await createGoalEvidenceFixture([{}, {}, {}, {}]);
    const now = fixture.clock.now().toISOString();
    const harness = new SqliteJoiHarnessRepository(fixture.database);
    try {
      await harness.createMap({ goalInputId: "goal", workbenchId: fixture.workbenchId, now });
      fixture.database.transaction(db => {
        db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(fixture.workbenchId);
        db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify([{ id: "deliver", kind: "DELIVERABLE", mandatory: true, scope: "SCOPED", text: "Implement all planned stages", source: { sourceRevision: 1, start: 0, end: 1 } }]));
        db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["deliver"]';
          UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn';
          UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id LIKE 'joi_result_input:%';`);
      });
      const read = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
      for (let revision = 1; revision <= 4; revision++) {
        const inputId = fixture.database.transaction(db => {
          db.prepare("UPDATE joi_goal_result_sets SET revision=? WHERE original_input_id='goal'").run(revision);
          return enqueueGoalResultSynthesis(db, "goal", fixture.workbenchId, now);
        });
        assert(inputId !== null);
        const turnId = `stage-${String(revision)}`;
        await fixture.inbox.createTurn({ inputId, turnId, sessionId: "stages", workbenchId: fixture.workbenchId, createdAt: now, requirementsRevision: 1 });
        const resultId = `result-${String(revision)}`;
        await read.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId, receipt: { turnId, toolCallId: `read-${String(revision)}` } });
        await fixture.inbox.completeInput(inputId, turnId, { outcome: "RESULT_CONTINUE", completionSummary: `Stage ${String(revision)} delivered`, synthesisState: {
          version: 1, claims: [{ statement: "The verified implementation progressed", requirementIds: ["deliver"], resultIds: [resultId] }],
          unresolved: [{ description: "Implement remaining stages", requirementIds: ["deliver"], resultIds: [] }], conflicts: [],
        } });
        const [digest] = await harness.listReviewDigests();
        assert(digest !== undefined);
        expect(await harness.listContinuationDecisionSeeds()).toEqual([]);
        const reviewId = await harness.enqueueReview({ digest, now });
        assert(reviewId !== null);
        expect(await harness.enqueueReview({ digest, now })).toBeNull();
        expect(fixture.database.transaction(db => db.prepare("SELECT continuation_used,continuation_allowance FROM joi_harness_maps WHERE goal_input_id='goal'").get())).toEqual({ continuation_used: 0, continuation_allowance: 2 });
        fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(reviewId));
      }
    } finally { await fixture.close(); }
  });
  it.each(["VERIFIED", "UNREAD", "FAILED", "ALREADY_SEEN"] as const)("does not exhaust continuation on newly verified business progress: %s", async kind => {
    const fixture = await createGoalEvidenceFixture([{}, { status: kind === "FAILED" ? "FAILED" : "COMPLETED" }]);
    const now = fixture.clock.now().toISOString();
    const harness = new SqliteJoiHarnessRepository(fixture.database);
    try {
      await harness.createMap({ goalInputId: "goal", workbenchId: fixture.workbenchId, now });
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_harness_maps SET reviewed_revision=1,continuation_used=2,continuation_allowance=2 WHERE goal_input_id='goal'").run();
        db.prepare(`INSERT INTO joi_goal_outcomes (input_id,result_revision,disposition,completion_summary,completed_at,updated_at,synthesis_state_json)
          VALUES ('goal',1,'CONTINUE','First stage complete',?,?,?)`).run(now, now, JSON.stringify({ version: 1, resultRevision: 1, requirementsRevision: 0, source: "MODEL",
            claims: [{ statement: "Stage one delivered", requirementIds: [], resultIds: ["result-1"], verification: "VERIFIED" }],
            unresolved: [{ description: "Implement remaining stages", requirementIds: [], resultIds: [] }], conflicts: [] }));
      });
      const read = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
      await read.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-1", receipt: { turnId: "synthesis-turn", toolCallId: "old" } });
      if (kind === "VERIFIED" || kind === "FAILED") await read.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-2", receipt: { turnId: "synthesis-turn", toolCallId: "new" } });
      await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { outcome: "RESULT_CONTINUE", completionSummary: "Continue implementation",
        synthesisState: { version: 1, claims: [{ statement: "Stages delivered", requirementIds: [], resultIds: kind === "ALREADY_SEEN" ? ["result-1"] : ["result-1", "result-2"] }],
          unresolved: [{ description: "Implement the next planned stage", requirementIds: [], resultIds: [] }], conflicts: [] } });
      const reviews = await harness.listReviewDigests();
      if (kind === "VERIFIED") {
        expect(reviews).toHaveLength(1);
        expect(await harness.listContinuationDecisionSeeds()).toEqual([]);
        const digest = reviews[0];
        assert(digest !== undefined);
        expect(await harness.enqueueReview({ digest, now })).not.toBeNull();
        expect(await harness.enqueueReview({ digest, now })).toBeNull();
        expect(fixture.database.transaction(db => db.prepare("SELECT continuation_used,continuation_allowance FROM joi_harness_maps WHERE goal_input_id='goal'").get())).toEqual({ continuation_used: 2, continuation_allowance: 4 });
      } else {
        expect(reviews).toEqual([]);
        expect(await harness.listContinuationDecisionSeeds()).toHaveLength(1);
      }
    } finally { await fixture.close(); }
  });
  it.each(["mandatory", "optional"] as const)("requires current mandatory evidence for progress across a requirement revision: %s", async kind => {
    const fixture = await createGoalEvidenceFixture([{}, {}]);
    const now = fixture.clock.now().toISOString();
    const harness = new SqliteJoiHarnessRepository(fixture.database);
    try {
      await harness.createMap({ goalInputId: "goal", workbenchId: fixture.workbenchId, now });
      const requirements = ["report", "appendix", "format"].map(id => ({ id, kind: "DELIVERABLE", mandatory: id !== "format", scope: "SCOPED", text: id, source: { sourceRevision: 1, start: 0, end: 1 } }));
      const currentScope = kind === "mandatory" ? "report" : "format";
      fixture.database.transaction(db => {
        db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,2,0)").run(fixture.workbenchId);
        for (const revision of [1, 2]) db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',?,?)").run(revision, JSON.stringify(requirements));
        db.prepare("UPDATE partner_runs SET requirements_revision=2,requirement_ids_json=? WHERE run_id='run-2'").run(JSON.stringify([currentScope]));
        db.prepare("UPDATE joi_turns SET requirements_revision=2 WHERE turn_id='synthesis-turn'").run();
        db.prepare("UPDATE joi_inbox_messages SET requirements_revision=2 WHERE input_id=?").run(fixture.inputId);
        db.prepare("UPDATE joi_harness_maps SET reviewed_revision=0,continuation_used=2,continuation_allowance=2 WHERE goal_input_id='goal'").run();
        db.prepare(`INSERT INTO joi_goal_outcomes (input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,updated_at,synthesis_state_json)
          VALUES ('goal',1,1,'CONTINUE','Prior stage',?,?,?)`).run(now, now, JSON.stringify({ version: 1, resultRevision: 1, requirementsRevision: 1, source: "MODEL", claims: [],
          unresolved: [{ description: "Report missing", requirementIds: ["report"], resultIds: [] }], conflicts: [] }));
      });
      const read = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
      await read.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-2", receipt: { turnId: "synthesis-turn", toolCallId: "read-new" } });
      await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { outcome: "RESULT_CONTINUE", completionSummary: "Continue remaining mandatory stages", synthesisState: {
        version: 1, claims: [{ statement: "New result verified", requirementIds: [currentScope], resultIds: ["result-2"] }],
        unresolved: [{ description: "Appendix missing", requirementIds: ["appendix"], resultIds: [] }], conflicts: [],
      } });
      expect(await harness.listReviewDigests()).toHaveLength(kind === "mandatory" ? 1 : 0);
      expect(await harness.listContinuationDecisionSeeds()).toHaveLength(kind === "mandatory" ? 0 : 1);
    } finally { await fixture.close(); }
  });
  it.each([
    { changed: false, extra: "NONE", pauses: true },
    { changed: false, extra: "FAILED", pauses: true },
    { changed: false, extra: "COMPLETED", pauses: false },
    { changed: false, extra: "COMPLETED_UNREAD", pauses: true },
    { changed: true, extra: "NONE", pauses: false },
  ] as const)("pauses early only for a repeated gap (gap changed: $changed, new result: $extra)", async ({ changed, extra, pauses }) => {
    const fixture = await createGoalEvidenceFixture([{}, { status: extra === "FAILED" ? "FAILED" : "COMPLETED" }]);
    const now = fixture.clock.now().toISOString();
    const harness = new SqliteJoiHarnessRepository(fixture.database);
    const previousGap = { description: "The upstream log is missing", requirementIds: [], resultIds: [] };
    const confirmed = { statement: "The local log is available", requirementIds: [], resultIds: ["result-1"] };
    try {
      await harness.createMap({ goalInputId: "goal", workbenchId: fixture.workbenchId, now });
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_harness_maps SET reviewed_revision=1,continuation_used=1 WHERE goal_input_id='goal'").run();
        db.prepare(`INSERT INTO joi_goal_outcomes
        (input_id,result_revision,disposition,completion_summary,completed_at,updated_at,synthesis_state_json)
        VALUES ('goal',1,'CONTINUE','One gap remains',?,?,?)`).run(now, now, JSON.stringify({
          version: 1, claims: [{ ...confirmed, verification: "VERIFIED" }], unresolved: [previousGap], conflicts: [],
          resultRevision: 1, requirementsRevision: 0, source: "MODEL",
        }));
      });
      const read = new WorkResultService(fixture.repository, new SqliteGoalEvidenceRepository(fixture.database));
      await read.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-1", receipt: { turnId: "synthesis-turn", toolCallId: "prior-evidence" } });
      if (extra === "COMPLETED") await read.read({ goalInputId: "goal", workbenchId: fixture.workbenchId, resultId: "result-2", receipt: { turnId: "synthesis-turn", toolCallId: "new-evidence" } });
      await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", {
        outcome: "RESULT_CONTINUE", completionSummary: "One gap remains",
        synthesisState: { version: 1, claims: [extra === "NONE" ? confirmed : { ...confirmed, resultIds: ["result-1", "result-2"] }],
          conflicts: [], unresolved: [changed
          ? { ...previousGap, description: "Verify the new reproduction" } : previousGap] },
      });
      const reviews = await harness.listReviewDigests();
      const decisions = await harness.listContinuationDecisionSeeds();
      expect(reviews).toHaveLength(pauses ? 0 : 1);
      expect(decisions).toHaveLength(pauses ? 1 : 0);
      if (decisions[0] !== undefined) {
        await expect(harness.requestContinuationDecision({ seed: decisions[0], now })).resolves.toBe(true);
        await expect(harness.requestContinuationDecision({ seed: decisions[0], now })).resolves.toBe(false);
        expect((await fixture.joiHomeFeed.load()).goals[0]).toMatchObject({
          status: "NEEDS_ATTENTION", clarification: { reasonCode: "goal_continuation_required", prompt: GOAL_CONTINUATION_STALLED_PROMPT },
        });
      }
    } finally { await fixture.close(); }
  });

  it.each([
    ["goal_synthesis_coverage_incomplete", false],
    ["goal_synthesis_reference_invalid", false],
    ["goal_synthesis_coverage_incomplete", true],
    ["goal_synthesis_reference_invalid", true],
  ] as const)("recovers from %s with restricted tools (fallback=%s)", async (reasonCode, useFallback) => {
    const fixture = await createGoalEvidenceFixture([{}]);
    const faux = fauxProvider({ provider: "synthesis-disposition-flow" });
    const models = createModels();
    models.setProvider(faux.provider);
    const normalCompletion = () => fauxAssistantMessage([fauxToolCall("turn_complete", { outcome: "RESULT_SYNTHESIZED" })], { stopReason: "toolUse" });
    const outcome = reasonCode === "goal_synthesis_coverage_incomplete" ? "RESULT_CONTINUE" : "RESULT_SYNTHESIZED";
    const summary = outcome === "RESULT_CONTINUE"
      ? "The existing report is useful. Verify the missing appendix next." : "The verified report is ready.";
    const dispositionTools: string[][] = [];
    const finish: FauxResponseFactory = context => {
      dispositionTools.push(getCurrentTools(context.messages).map(tool => tool.name));
      return fauxAssistantMessage([fauxText(summary), fauxToolCall("turn_complete", { outcome, finalOutput: summary })], { stopReason: "toolUse" });
    };
    faux.setResponses([
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name)).toContain("work_supplement");
        return normalCompletion();
      },
      normalCompletion,
      useFallback ? () => fauxAssistantMessage([fauxText("Draft without a conclusion.")]) : finish,
    ]);
    let rejected = 0;
    const sessionStore = new SqlitePiReasoningSessionStore(fixture.database);
    const tools: ConstructorParameters<typeof PiReasoningRuntime>[0]["tools"] = [
        { name: "turn_complete", label: "Complete", description: "Complete", parameters: Type.Object({ outcome: Type.String(), finalOutput: Type.Optional(Type.String()) }),
          execute: (_id, args) => {
            const { outcome: decision, finalOutput } = args as { outcome: string; finalOutput?: string };
            if (rejected === 2) return Promise.resolve({ content: [{ type: "text" as const, text: JSON.stringify({ outcome: decision, finalOutput }) }],
              details: {}, terminate: true });
            const exhausted = ++rejected === 2;
            return Promise.resolve({ content: [{ type: "text" as const, text: JSON.stringify({ reasonCode, status: exhausted ? "FAILED" : "RETRY_REQUIRED" }) }],
              details: { reasonCode, correctionExhausted: exhausted, synthesisCoverageExhausted: reasonCode === "goal_synthesis_coverage_incomplete" },
              isError: true, terminate: exhausted });
          } },
        { name: "work_supplement", label: "Supplement", description: "Supplement", parameters: Type.Object({}),
          execute: () => Promise.reject(new Error("The disposition pass must never dispatch work.")) },
    ];
    const runtimeOptions = { thinkingLevel: "off" as const, sessionStore, tools,
      ...(useFallback ? { nativeSessions: new PiNativeSessionStore(path.join(fixture.root, "native")) } : {}) };
    const runtime = new PiReasoningRuntime({ ...runtimeOptions, model: faux.getModel(), models });
    const backup = fauxProvider({ provider: "synthesis-disposition-fallback" });
    const backupModels = createModels();
    backupModels.setProvider(backup.provider);
    backup.setResponses(useFallback ? [finish] : []);
    const backupRuntime = new PiReasoningRuntime({ ...runtimeOptions, model: backup.getModel(), models: backupModels });
    const start = runtime.startTurn.bind(runtime);
    vi.spyOn(runtime, "startTurn").mockImplementation(turn => turn.sourceId === "backup" ? backupRuntime.startTurn(turn) : start(turn));
    try {
      fixture.database.transaction(db => db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn'").run());
      const harness = new SqliteJoiHarnessRepository(fixture.database);
      const now = fixture.clock.now().toISOString();
      await harness.createMap({ goalInputId: "goal", workbenchId: fixture.workbenchId, now });
      await harness.synchronizeWorkPaths({ now });
      const coordinator = new JoiCoordinator({ clock: fixture.clock, ids: fixture.ids, runtime, workbenches: fixture.workbenches,
        router: { decide: () => Promise.reject(new Error("bound goal")) },
        sources: {
          selectInitial: turnId => Promise.resolve({ turnId, modelId: "fake", modelRevisionId: "fake", sourceId: "fake", sourceRevisionId: "fake" }),
          selectFallback: ({ currentSourceId, turnId }) => Promise.resolve(useFallback && currentSourceId === "fake"
            ? { turnId, modelId: "backup", modelRevisionId: "backup", sourceId: "backup", sourceRevisionId: "backup" } : null),
        },
        store: { loadInput: id => fixture.inbox.loadInput(id),
          createTurn: ({ inputId, turnId, sessionId, workbenchId, createdAt }) =>
            fixture.inbox.createTurn({ inputId, turnId, sessionId, workbenchId, createdAt }),
          completeInput: (id, turnId, completion) => fixture.inbox.completeInput(id, turnId, completion),
          requireClarification: (id, reason) => fixture.inbox.requireClarification(id, reason) } });
      await coordinator.handle(fixture.inputId);
      expect(dispositionTools).toEqual([["turn_complete", "context_read_history"]]);
      expect(rejected).toBe(2);
      expect(faux.getPendingResponseCount()).toBe(0);
      expect(backup.getPendingResponseCount()).toBe(0);
      const saved = fixture.database.transaction(db => db.prepare("SELECT disposition,completion_summary FROM joi_goal_outcomes WHERE input_id='goal'").get());
      expect(saved).toMatchObject({ disposition: outcome === "RESULT_CONTINUE" ? "CONTINUE" : "COMPLETED", completion_summary: summary });
      const traversal = new JoiHarnessComponent({ reviewEnabled: true, scan: harness, writer: harness, scanEveryMillis: 0 });
      await traversal.update({ clock: fixture.clock, now: fixture.clock.now(), tickId: 1 });
      const reviews = () => fixture.database.transaction(db => db.prepare(
        "SELECT input_id FROM joi_inbox_messages WHERE goal_input_id='goal' AND input_id LIKE 'joi_harness_review:goal:%'",
      ).all());
      expect(reviews()).toHaveLength(1);
      const reviewId = reviews()[0]?.input_id;
      assert(typeof reviewId === "string");
      if (outcome === "RESULT_SYNTHESIZED") {
        await fixture.inbox.createTurn({ inputId: reviewId, turnId: "review", workbenchId: fixture.workbenchId, sessionId: "review", createdAt: now });
        await fixture.inbox.completeInput(reviewId, "review");
        expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_harness_maps WHERE goal_input_id='goal'").get())).toMatchObject({ status: "CLEARED" });
        expect((await fixture.joiHomeFeed.load()).goals[0]).toMatchObject({ status: "COMPLETED", completionSummary: summary });
      }
      await traversal.update({ clock: fixture.clock, now: fixture.clock.now(), tickId: 2 });
      expect(reviews()).toHaveLength(1);
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts").get())).toMatchObject({ n: 1 });
    } finally { await fixture.close(); }
  });

  it.each([false, true])("commits validated private state through real Pi without publishing it (correction=%s)", async correction => {
    const fixture = await createGoalEvidenceFixture([{ handoff }, { handoff }]);
    const faux = fauxProvider({ provider: "synthesis-state-flow" });
    const models = createModels(); models.setProvider(faux.provider);
    let modelCalls = 0;
    const observed: unknown[] = [];
    const response = () => {
      modelCalls++;
      return fauxAssistantMessage([fauxText("The deliverable preserves the unresolved conflict."),
        fauxToolCall("turn_complete", { outcome: "RESULT_CONTINUE", finalOutput: "The deliverable preserves the unresolved conflict." })], { stopReason: "toolUse" });
    };
    faux.setResponses([response, response]);
    const runtime = new PiReasoningRuntime({ model: faux.getModel(), models, thinkingLevel: "off",
      sessionStore: new SqlitePiReasoningSessionStore(fixture.database),
      tools: () => [{ name: "turn_complete", label: "Complete", description: "Complete", parameters: Type.Object({ outcome: Type.String(), finalOutput: Type.String() }),
        execute: (_id, args) => Promise.resolve({ content: [{ type: "text" as const, text: JSON.stringify({ outcome: "RESULT_CONTINUE", status: "COMMITTED", finalOutput: (args as { finalOutput: string }).finalOutput }) }],
          details: { synthesisState: correction && modelCalls === 1
            ? { ...state, claims: [{ statement: "PRIVATE_REJECTED_CLAIM", requirementIds: [], resultIds: ["invented-result"] }] } : state }, terminate: true }) }] });
    try {
      fixture.database.transaction(db => db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn'").run());
      const coordinator = new JoiCoordinator({ clock: fixture.clock, ids: fixture.ids, runtime, workbenches: fixture.workbenches,
        diagnostics: { emit: (event, fields) => { observed.push({ event, fields }); } },
        events: { emit: (_event, _id, payload) => { observed.push(payload); return Promise.resolve(); } },
        router: { decide: () => Promise.reject(new Error("bound goal")) },
        sources: { selectInitial: turnId => Promise.resolve({ turnId, modelId: "fake", modelRevisionId: "fake", sourceId: "fake", sourceRevisionId: "fake" }) },
        store: {
          loadInput: id => fixture.inbox.loadInput(id),
          createTurn: input => fixture.inbox.createTurn({ inputId: input.inputId, turnId: input.turnId, sessionId: input.sessionId,
            workbenchId: input.workbenchId, createdAt: input.createdAt }),
          completeInput: (id, turnId, completion) => fixture.inbox.completeInput(id, turnId, completion),
          validateSynthesisState: (id, draft, outcome) => fixture.inbox.validateSynthesisState(id, draft, outcome),
          requireClarification: (id, reason) => fixture.inbox.requireClarification(id, reason),
        } });
      await coordinator.handle(fixture.inputId);
      expect(modelCalls).toBe(correction ? 2 : 1);
      const saved = fixture.database.transaction(db => db.prepare("SELECT synthesis_state_json,completion_summary FROM joi_goal_outcomes WHERE input_id='goal'").get());
      expect(String(saved?.synthesis_state_json)).toContain("CONFLICT_REQUIRES_REVIEW");
      expect(String(saved?.synthesis_state_json)).toContain("MIDDLE_GAP");
      expect(saved?.completion_summary).toBe("The deliverable preserves the unresolved conflict.");
      expect(JSON.stringify(observed)).not.toMatch(/MIDDLE_GAP|CONFLICT_REQUIRES_REVIEW|SEMANTIC_CONCLUSION|PRIVATE_REJECTED_CLAIM/u);
    } finally { await fixture.close(); }
  });
  it("retrieves a revised private state when an explicit review preserves the visible conclusion", async () => {
    const fixture = await createGoalEvidenceFixture([{ handoff }]);
    try {
      const base = { version: 1, source: "MODEL", resultRevision: 1, requirementsRevision: 0, claims: [], conflicts: [], unresolved: [] };
      const revised = { ...base, unresolved: [{ description: "UPDATED_PRIVATE_GAP", requirementIds: [], resultIds: ["result-1"] }] };
      const now = fixture.clock.now().toISOString();
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_goal_outcome_history(goal_input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,synthesis_state_json)
          VALUES ('goal',1,0,'CONTINUE','Same visible conclusion',?,?)`).run(now, JSON.stringify(base));
        db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,updated_at,synthesis_state_json)
          VALUES ('goal',1,0,'CONTINUE','Same visible conclusion',?,?,?)`).run(now, now, JSON.stringify(revised));
      });
      expect((await fixture.inbox.loadInput(fixture.inputId))?.synthesisContext?.previous?.stateRef).toBe("r1:q0:current");
      const repository = new SqliteGoalEvidenceRepository(fixture.database);
      const page = await repository.readState({ goalInputId: "goal", workbenchId: fixture.workbenchId, outcomeId: "r1:q0:current" });
      expect(page.content).toContain("UPDATED_PRIVATE_GAP");
      const metadata = await repository.index({ goalInputId: "goal", workbenchId: fixture.workbenchId });
      expect(metadata.content).not.toContain("UPDATED_PRIVATE_GAP");
    } finally { await fixture.close(); }
  });
  it("persists semantic handoff privately and commits evidence-linked state with authoritative verification", async () => {
    const fixture = await createGoalEvidenceFixture([{ handoff }, { handoff, status: "FAILED", verification: "FAILED" }]);
    try {
      const row = fixture.database.transaction(db => db.prepare("SELECT handoff_json,summary FROM work_results WHERE result_id='result-1'").get());
      expect(String(row?.handoff_json)).toContain("SEMANTIC_CONCLUSION");
      expect(String(row?.summary)).not.toContain("SEMANTIC_CONCLUSION");
      const loaded = await fixture.inbox.loadInput(fixture.inputId);
      expect(JSON.stringify(loaded?.synthesisContext)).not.toContain("SEMANTIC_CONCLUSION");
      const page = await new SqliteGoalEvidenceRepository(fixture.database).readHandoff({ goalInputId: "goal",workbenchId: fixture.workbenchId,resultId: "result-1" });
      expect(page.content).toContain("SEMANTIC_CONCLUSION");
      await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { completionSummary: "The deliverable preserves the unresolved conflict.",
        outcome: "RESULT_CONTINUE", synthesisState: state });
      const saved = fixture.database.transaction(db => db.prepare("SELECT synthesis_state_json FROM joi_goal_outcomes WHERE input_id='goal'").get());
      const parsed = JSON.parse(String(saved?.synthesis_state_json)) as { resultRevision: number; requirementsRevision: number; claims: { verification: string }[]; conflicts: unknown[]; unresolved: unknown[] };
      expect(parsed.resultRevision).toBe(2);
      expect(parsed.requirementsRevision).toBe(0);
      expect(parsed.claims.map(claim => claim.verification)).toEqual(["VERIFIED", "UNVERIFIED"]);
      expect(parsed.conflicts).toEqual(state.conflicts);
      expect(parsed.unresolved).toEqual(state.unresolved);
      const archived = fixture.database.transaction(db => db.prepare("SELECT synthesis_state_json FROM joi_goal_outcome_history WHERE goal_input_id='goal'").get());
      expect(archived?.synthesis_state_json).toBe(saved?.synthesis_state_json);
      await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { completionSummary: "DUPLICATE_OVERWRITE", outcome: "RESULT_CONTINUE", synthesisState: { ...state, claims: [] } });
      expect(fixture.database.transaction(db => db.prepare("SELECT completion_summary FROM joi_goal_outcomes WHERE input_id='goal'").get())?.completion_summary).not.toContain("DUPLICATE_OVERWRITE");
    } finally { await fixture.close(); }
  });

  it("rejects invented evidence before committing an outcome", async () => {
    const fixture = await createGoalEvidenceFixture([{ handoff }]);
    try {
      await expect(fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { completionSummary: "Do not publish this", outcome: "RESULT_SYNTHESIZED",
        synthesisState: { ...state, claims: [{ statement: "Invented reference", requirementIds: [], resultIds: ["foreign-result"] }] } }))
        .rejects.toMatchObject({ code: "goal_synthesis_reference_invalid" });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_goal_outcomes").get())?.n).toBe(0);
    } finally { await fixture.close(); }
  });
});

it.each([
  [false, "result-2"], [true, "result-2"], [false, "result-1"], [true, "result-1"],
] as const)("compares independent delivery against receipts available at the previous revision (read=%s, current=%s)", async (previouslyRead, currentId) => {
  const f = await createGoalEvidenceFixture([{}, {}]);
  try {
    const requirements = ["installer", "report"].map(id => ({ id, kind: "DELIVERABLE", mandatory: true, scope: "SCOPED", text: id, source: { sourceRevision: 1, start: 0, end: 1 } }));
    f.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal',?,1,0)").run(f.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',1,?)").run(JSON.stringify(requirements));
      db.exec(`UPDATE partner_runs SET requirements_revision=1,requirement_ids_json='["installer"]';
        UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='synthesis-turn';
        UPDATE joi_inbox_messages SET requirements_revision=1 WHERE goal_input_id='goal'`);
    });
    const read = new WorkResultService(f.repository, new SqliteGoalEvidenceRepository(f.database));
    if (previouslyRead) {
      await read.read({ goalInputId: "goal", workbenchId: f.workbenchId, resultId: "result-1", receipt: { turnId: "synthesis-turn", toolCallId: "earlier" } });
      f.database.transaction(db => db.exec("UPDATE joi_goal_evidence_reads SET result_revision=1 WHERE result_id='result-1'"));
    }
    await read.read({ goalInputId: "goal", workbenchId: f.workbenchId, resultId: currentId, receipt: { turnId: "synthesis-turn", toolCallId: "current" } });
    const claim = { statement: "Installer works", requirementIds: ["installer"], resultIds: ["result-1"] };
    const draft = { version: 1 as const, claims: [{ ...claim, resultIds: [currentId] }], unresolved: [{ description: "Report missing", requirementIds: ["report"], resultIds: [] }], conflicts: [] };
    const assessment = f.database.transaction(db => assessGoalSynthesis(db, { goalInputId: "goal", workbenchId: f.workbenchId, resultRevision: 2, requirementsRevision: 1, progressAfterRevision: 1, draft },
      { ...draft, resultRevision: 1, requirementsRevision: 1, source: "MODEL", claims: [{ ...claim, verification: "VERIFIED" }] }));
    expect(assessment.repeatedGaps).toBe(previouslyRead);
    expect(assessment.state.continuationProgress === true).toBe(!previouslyRead);
  } finally { await f.close(); }
});
