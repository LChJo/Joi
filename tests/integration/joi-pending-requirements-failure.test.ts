import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, getCurrentSystemPrompt } from "@joi-pi/pi-ai";
import { Type } from "typebox";
import { DomainError } from "../../src/main/domain/errors.js";
import { withGoalRequirementsTools } from "../../src/main/infrastructure/pi/joi-requirements-tools.js";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import { WorkOrchestrationService } from "../../src/main/application/work/work-orchestration-service.js";
import { SqliteWorkPlanRepository } from "../../src/main/infrastructure/persistence/sqlite-work-plan-repository.js";
import { createJoiReasoningTools } from "../../src/main/infrastructure/pi/joi-reasoning-tools.js";
import { JsonLineRuntimeDiagnostics } from "../../src/main/infrastructure/runtime/json-line-runtime-diagnostics.js";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime.js";
import { appendGoalRequirementSource, SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture.js";

async function seed(fixture: RuntimeFixture, reply?: string, largeHistory = false) {
  const wb = await fixture.workbenchRegistry.create({ name: "Evidence", personaSummary: "Careful", projectLabel: "Test", scopeSummary: "Test" });
  const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
  const now = fixture.clock.now().toISOString();
  const rules = largeHistory ? Array.from({ length: 125 }, (_, i) => "必须核对约束 " + String(i) + " 的证据。") : [];
  const body = ["Return evidence.", ...rules].join("\n");
  await inbox.create({ inputId: "goal", idempotencyKey: "goal", body, status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
  await inbox.createTurn({ inputId: "goal", turnId: "history", sessionId: "history", workbenchId: wb.workbenchId, createdAt: now });
  await inbox.recordTurnProgress("history", { formalOutputStarted: true, sideEffectStarted: true });
  await inbox.completeInput("goal", "history");
  const requirements = new SqliteGoalRequirementsRepository(fixture.database);
  await requirements.ensure({ goalInputId: "goal", workbenchId: wb.workbenchId });
  await requirements.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 });
  await requirements.update({ goalInputId: "goal", workbenchId: wb.workbenchId, expectedRevision: 0, processedSourceRevision: 1,
    upserts: [{ id: "objective", text: "Return evidence.", kind: "OBJECTIVE", scope: "GLOBAL", mandatory: true, source: { sourceRevision: 1, start: 0, end: 16 } },
      ...rules.map((text, i) => ({ id: "rule-" + String(i), text, kind: "CONSTRAINT" as const, scope: "GLOBAL" as const,
        mandatory: true, source: { sourceRevision: 1, start: body.indexOf(text), end: body.indexOf(text) + text.length } }))],
    retirements: [] });
  fixture.database.transaction(db => {
    db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      VALUES ('work',?,'goal','Evidence','{}','READ','COMPLETED',?,?)`).run(wb.workbenchId, now, now);
    if (largeHistory) {
      const insert = db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        SELECT ?,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at FROM work_items WHERE work_id='work'`);
      for (let id = 1; id < 59; id++) insert.run("work-" + String(id));
    }
    db.prepare(`INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,synthesized_requirements_revision,updated_at)
      VALUES ('goal',1,1,1,?)`).run(now);
    db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,requirements_revision,disposition,completion_summary,completed_at,updated_at)
      VALUES ('goal',1,1,'COMPLETED','Established evidence',?,?)`).run(now, now);
    if (!reply) appendGoalRequirementSource(db, "goal", "Check new evidence.", "ROUTINE", "routine-execution");
  });
  fixture.clock.advance(1_000);
  if (reply) await inbox.retry("goal", { text: reply, requestId: "next" });
  else fixture.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='PENDING' WHERE input_id='goal'").run());
  await inbox.createTurn({ inputId: "goal", turnId: "failed", sessionId: "current", workbenchId: wb.workbenchId, createdAt: fixture.clock.now().toISOString() });
  return { inbox, wb, requirements };
}

describe("failed requirement processing with historical results", () => {
  it.each([false, true])("RUN-02 compresses 126 rules, retains 59 completed items and dispatches one fresh repeat on the first model response (group file=%s)", async groupFile => {
    const fixture = await createRuntimeFixture();
    try {
      const { inbox, wb, requirements } = await seed(fixture, "再做一轮", true);
      if (groupFile) vi.spyOn(fixture.workbenches, "getWorkbench").mockResolvedValue({ ...wb, profileAttachments: [
        { attachmentId: "guide", filename: "guide.md", mimeType: "text/markdown", size: 5, createdAt: wb.createdAt },
      ] });
      await inbox.recordTurnProgress("failed", { formalOutputStarted: true, sideEffectStarted: true });
      await inbox.failTurn("goal", "failed", { reasonCode: "joi_turn_outcome_uncommitted" });
      fixture.clock.advance(1000);
      await inbox.retry("goal", {});
      const partner = await fixture.partners.add({ capabilities: ["read"], displayName: "Reader", kind: "local-pi", skills: [], tools: ["read"] });
      const work = new WorkOrchestrationService({ clock: fixture.clock, ids: fixture.ids, partners: fixture.partners,
        requirements, repository: new SqliteWorkPlanRepository(fixture.database), policy: { evaluate: () => Promise.resolve({ allowed: true }) } });
      const faux = fauxProvider({ provider: "repeat-dispatch" });
      const plan = { requirementsRevision: 1, repeatOwnerKey: "read", work: [{ key: "read", partnerId: partner.partnerId,
        title: "Check again", instructions: "Return the current evidence.", acceptanceChecks: [{ kind: "BODY_PRESENT" }],
        executionNeeds: [], accessMode: "READ" }] };
      let requests = 0;
      let prompt = "";
      faux.setResponses([context => {
        requests++;
        prompt = getCurrentSystemPrompt(context.messages);
        return fauxAssistantMessage([fauxToolCall("work_dispatch", plan)], { stopReason: "toolUse" });
      }, ...Array.from({ length: 3 }, () => () => {
        requests++;
        return fauxAssistantMessage([fauxText("No new plan")]);
      })]);
      const models = createModels(); models.setProvider(faux.provider);
      const runtime = new PiReasoningRuntime({ model: faux.getModel(), models, thinkingLevel: "off",
        sessionStore: { load: () => Promise.resolve(null), save: () => Promise.resolve() },
        tools: turn => createJoiReasoningTools({
          workbenchId: wb.workbenchId, inputId: turn.inputId, turnId: turn.turnId, requirements,
          ...(turn.repeatSource ? { repeatSource: turn.repeatSource } : {}),
          work, partners: fixture.partners, instances: fixture.instances, memory: fixture.memory,
          workbenches: fixture.workbenches, workbenchWorkspaces: fixture.workbenchWorkspaces, skills: fixture.skills,
          directoryPicker: () => Promise.resolve(null), models: { list: () => Promise.resolve([]) },
          results: { read: ({ resultId }) => Promise.resolve({ resultId, content: "unused" }) },
          workbenchChanges: { suggestArchive: () => Promise.reject(Error("unused")), suggestMerge: () => Promise.reject(Error("unused")) },
          clarifications: inbox,
        }),
      });
      const events: string[] = [];
      const diagnostics = new JsonLineRuntimeDiagnostics({ clock: fixture.clock, write: line => { events.push(line); } });
      const coordinator = new JoiCoordinator({ clock: fixture.clock, ids: fixture.ids, runtime, workbenches: fixture.workbenches, requirements, diagnostics,
        attachments: { read: () => Promise.resolve({ bytes: new TextEncoder().encode("Guide"), filename: "guide.md", mimeType: "text/markdown" }) },
        store: {
          hasCommittedDispatch: (turnId, planId) => inbox.hasCommittedDispatch(turnId, planId),
          loadInput: id => inbox.loadInput(id),
          createTurn: turn => inbox.createTurn({ inputId: turn.inputId, turnId: turn.turnId, workbenchId: turn.workbenchId,
            sessionId: turn.sessionId, createdAt: turn.createdAt }),
          recordTurnProgress: (id, progress) => inbox.recordTurnProgress(id, progress),
          completeInput: (id, turnId, completion) => inbox.completeInput(id, turnId, completion),
          failTurn: (...args) => inbox.failTurn(...args),
          requireClarification: (id, reason, text) => inbox.requireClarification(id, reason, text),
        },
        router: { decide: () => Promise.reject(Error("bound goal")) },
        sources: { selectInitial: turnId => Promise.resolve({ turnId, modelId: "fake", modelRevisionId: "fake", sourceId: "fake", sourceRevisionId: "fake" }) },
      });
      await coordinator.handle("goal");
      await coordinator.handle("goal");
      expect(requests).toBe(1);
      const compact = events.filter(line => line.includes("joi.requirements.compaction"));
      expect(compact).toHaveLength(1);
      const stats = JSON.parse(compact[0] ?? "{}") as { inputChars: number; outputChars: number; requirementCount: number };
      expect(stats.requirementCount).toBe(126);
      expect(stats.inputChars).toBeGreaterThan(16_000);
      expect(stats.outputChars).toBeLessThan(8_000);
      expect(compact.join("")).not.toMatch(/再做一轮|必须核对|Established evidence|rule-124/u);
      expect(prompt).toContain("repeatOwnerKey");
      expect(prompt).toContain("Policies (zero-based)");
      expect(prompt).toContain("必须核对约束 124 的证据。");
      expect(prompt).not.toContain("omittedRequirements=");
      expect(prompt).toContain("Established evidence");
      expect(prompt).not.toContain("再做一轮");
      expect(await requirements.load("goal")).toMatchObject({ status: "READY", revision: 1, processedSourceRevision: 2 });
      const counts = fixture.database.transaction(db => db.prepare(`SELECT
        (SELECT count(*) FROM work_items WHERE status='COMPLETED') AS completed,
        (SELECT count(*) FROM outbox WHERE kind='partner.dispatch') AS sent,
        (SELECT count(*) FROM joi_goal_reply_work WHERE source_revision=2 AND work_id IS NOT NULL) AS owners,
        (SELECT count(*) FROM joi_goal_requirement_changes WHERE source_revision=2) AS durable`).get());
      expect(counts).toEqual({ completed: 59, sent: 1, owners: 1, durable: 0 });
    } finally { await fixture.close(); }
  });

  it("RUN-02 rechecks the current source and leaves both replies intact when new instructions arrive", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { wb, requirements } = await seed(fixture, "再做一轮");
      const scope = { goalInputId: "goal", workbenchId: wb.workbenchId, turnId: "failed" };
      const input = { ...scope, requirementsRevision: 1, sourceRevision: 2, text: "再做一轮" };
      expect(await requirements.presentContinuationSource({ ...input, text: "其他输入" })).toBeUndefined();
      expect(await requirements.presentContinuationSource({ ...input, turnId: "history" })).toBeUndefined();
      const receipt = await requirements.presentContinuationSource(input);
      if (!receipt) throw new Error("Expected an exact reply receipt");
      const accept = { ...scope, expectedRevision: 1, processedSourceRevision: 2, repeat: true as const,
        upserts: [], retirements: [], delegatedActions: [receipt.source] };
      await expect(requirements.update({ ...accept, delegatedActions: [{ ...receipt.source, end: 2 }] }))
        .rejects.toMatchObject({ code: "goal_requirements_source_invalid" });
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", "请只检查标题"));
      await expect(requirements.update(accept)).rejects.toMatchObject({ code: "goal_requirements_stale" });
      expect(await requirements.load("goal")).toMatchObject({ revision: 1, processedSourceRevision: 1, sourceRevision: 3 });
      expect(await requirements.presentContinuationSource(input)).toBeUndefined();
      expect(fixture.database.transaction(db => db.prepare("SELECT 1 FROM joi_goal_reply_work").get())).toBeUndefined();
    } finally { await fixture.close(); }
  });

  it("RUN-02 preserves a changed permission as a new revision and invalidates the offered repeat", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const text = "以后仅检查标题";
      const { wb, requirements } = await seed(fixture, text);
      const scope = { goalInputId: "goal", workbenchId: wb.workbenchId, turnId: "failed" };
      const receipt = await requirements.presentContinuationSource({ ...scope, text, requirementsRevision: 1, sourceRevision: 2 });
      if (!receipt) throw new Error("Missing receipt");
      const saved = await requirements.update({ ...scope, expectedRevision: 1, processedSourceRevision: 2,
        upserts: [{ id: "scope", kind: "CONSTRAINT", text, scope: "GLOBAL", mandatory: true,
          goalImpact: "CONTINUING_RULE", source: receipt.source }], retirements: [], requireReplyImpact: true });
      expect(saved).toMatchObject({ status: "READY", revision: 2, requirements: [{ id: "objective" }, { id: "scope", text }] });
      await expect(requirements.update({ ...scope, expectedRevision: 1, processedSourceRevision: 2, upserts: [], retirements: [],
        delegatedActions: [receipt.source], repeat: true })).rejects.toMatchObject({ code: "goal_requirements_stale" });
    } finally { await fixture.close(); }
  });

  it.each(["targeted", "running"] as const)("RUN-02 leaves a %s continuation to the regular path", async state => {
    const fixture = await createRuntimeFixture();
    try {
      const { wb, requirements } = await seed(fixture, "再做一轮");
      const partner = await fixture.partners.add({ capabilities: [], displayName: "Reader", kind: "local-pi", skills: [], tools: [] });
      fixture.database.transaction(db => {
        if (state === "targeted") db.prepare("UPDATE desktop_continuations SET partner_id=? WHERE goal_id='goal'").run(partner.partnerId);
        else db.prepare("UPDATE work_items SET status='RUNNING' WHERE work_id='work'").run();
      });
      expect(await requirements.presentContinuationSource({ goalInputId: "goal", workbenchId: wb.workbenchId,
        turnId: "failed", text: "再做一轮", requirementsRevision: 1, sourceRevision: 2 })).toBeUndefined();
      expect((await requirements.load("goal"))?.nextUnreadSource).toMatchObject({ sourceRevision: 2, offset: 0 });
    } finally { await fixture.close(); }
  });

  it("RUN-02 keeps a multi-page user reply on the normal paged path", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const text = "补充".repeat(2500);
      const { wb, requirements } = await seed(fixture, text);
      const scope = { goalInputId: "goal", workbenchId: wb.workbenchId, turnId: "failed" };
      expect(await requirements.presentContinuationSource({ ...scope, text, requirementsRevision: 1, sourceRevision: 2 })).toBeUndefined();
      expect((await requirements.load("goal"))?.nextUnreadSource).toMatchObject({ sourceRevision: 2, offset: 0 });
      expect((await requirements.readSource({ ...scope, sourceRevision: 2, offset: 0 })).nextOffset).toBeDefined();
    } finally { await fixture.close(); }
  });

  it("RUN-02 reuses one unassigned repeat span after a rejected plan and never passes shortcut arguments downstream", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { wb, requirements } = await seed(fixture, "再做一轮");
      const scope = { goalInputId: "goal", workbenchId: wb.workbenchId, turnId: "failed" };
      const repeatSource = await requirements.presentContinuationSource({ ...scope, text: "再做一轮", requirementsRevision: 1, sourceRevision: 2 });
      if (!repeatSource) throw new Error("Missing receipt");
      const work = new WorkOrchestrationService({ clock: fixture.clock, ids: fixture.ids, partners: fixture.partners,
        requirements, repository: new SqliteWorkPlanRepository(fixture.database), policy: { evaluate: () => Promise.resolve({ allowed: true }) } });
      const execute = vi.fn().mockRejectedValueOnce(new DomainError("work_instructions_invalid", "Check brief."))
        .mockResolvedValue({ details: {}, content: [{ type: "text", text: "accepted" }] });
      const tool = { name: "work_dispatch", label: "Dispatch", description: "", parameters: Type.Object({}), execute };
      const options = { ...scope, requirements, work, inputId: "goal" };
      const [dispatch] = withGoalRequirementsTools([tool], { ...options, repeatSource });
      const [normal] = withGoalRequirementsTools([tool], options);
      if (!dispatch || !normal) throw new Error("Missing dispatch");
      const args = { requirementsRevision: 1, repeatOwnerKey: "owner", work: [{ key: "owner" }] };
      await dispatch.execute("first", args);
      expect(execute).toHaveBeenCalledTimes(1);
      await normal.execute("forged", args);
      expect(execute).toHaveBeenCalledTimes(1);
      await dispatch.execute("retry", args);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute.mock.calls[1]?.[1]).toEqual({ requirementsRevision: 1,
        work: [{ key: "owner", replyActionSources: [repeatSource.source] }] });
      expect((await requirements.readSource({ ...scope, sourceRevision: 2, offset: 0 })).assignedWork)
        .toEqual([{ start: 0, end: 4, workId: null, status: "UNASSIGNED" }]);
    } finally { await fixture.close(); }
  });

  it.each(["joi_turn_outcome_uncommitted", "goal_requirements_pending", "goal_requirements_capacity_exceeded",
    "goal_requirements_user_correction_required", "goal_requirements_source_invalid", "goal_requirements_reply_impact"])(
    "RUN-02 retries an unhandled desktop continuation after %s with its original input exactly once", async reasonCode => {
    const fixture = await createRuntimeFixture();
    try {
      const { inbox, requirements, wb } = await seed(fixture, "再做一轮");
      await inbox.recordTurnProgress("failed", { formalOutputStarted: true, sideEffectStarted: true });
      await inbox.failTurn("goal", "failed", { reasonCode });
      expect(await inbox.retry("goal", {})).toMatchObject({ status: "PENDING" });
      expect((await inbox.loadInput("goal"))?.continuationPrompt).toBe("再做一轮");
      expect(await requirements.load("goal", wb.workbenchId)).toMatchObject({ sourceRevision: 2, revision: 1 });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM work_items").all())).toEqual([{ status: "COMPLETED" }]);
    } finally { await fixture.close(); }
  });

  it.each(["assigned", "withdrawn", "handled"] as const)("RUN-02 does not restore a %s desktop operation", async state => {
    const fixture = await createRuntimeFixture();
    try {
      const { inbox } = await seed(fixture, "再做一轮");
      await inbox.recordTurnProgress("failed", { formalOutputStarted: true, sideEffectStarted: true });
      await inbox.failTurn("goal", "failed", { reasonCode: "joi_turn_outcome_uncommitted" });
      fixture.database.transaction(db => {
        if (state === "handled") db.exec("UPDATE joi_goal_requirement_sources SET handled_once=1 WHERE source_revision=2");
        else db.prepare("INSERT INTO joi_goal_reply_work(goal_input_id,source_revision,start_offset,end_offset,work_id,withdrawn) VALUES('goal',2,0,4,?,?)")
          .run(state === "assigned" ? "work" : null, state === "withdrawn" ? 1 : 0);
      });
      expect(await inbox.retry("goal", {})).toMatchObject({ status: "PENDING" });
      expect((await inbox.loadInput("goal"))?.continuationPrompt).not.toBe("再做一轮");
    } finally { await fixture.close(); }
  });

  it("records an idempotent failure receipt and explicitly retries against the retained evidence", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { inbox, requirements, wb } = await seed(fixture);
      await inbox.failTurn("goal", "failed", { reasonCode: "joi_turn_outcome_uncommitted" });
      const failedAt = fixture.clock.now().toISOString();
      expect((await inbox.list()).find(row => row.inputId === "goal")).toMatchObject({ status: "CONSUMED", failedAt, failureCount: 1, failureReasonCode: "joi_turn_outcome_uncommitted" });
      expect((await fixture.joiHomeFeed.load()).goals[0]).toMatchObject({ status: "FAILED", failure: { attempts: 1 }, work: { completed: 1 } });
      fixture.clock.advance(1_000);
      await inbox.failTurn("goal", "failed", { reasonCode: "joi_turn_outcome_uncommitted" });
      expect((await inbox.list()).find(row => row.inputId === "goal")).toMatchObject({ failedAt, failureCount: 1 });
      expect(await inbox.retry("goal", {})).toMatchObject({ status: "PENDING" });
      expect((await inbox.list()).find(row => row.inputId === "goal")?.failedAt).toBeUndefined();
      expect((await fixture.joiHomeFeed.load()).goals[0]?.status).toBe("ARRANGING");
      await expect(requirements.assertReady("goal", 1)).rejects.toMatchObject({ code: "goal_requirements_pending" });
      expect(await requirements.load("goal", wb.workbenchId)).toMatchObject({ revision: 1, processedSourceRevision: 1 });
      expect(fixture.database.transaction(db => db.prepare("SELECT completion_summary FROM joi_goal_outcomes WHERE input_id='goal'").get())?.completion_summary).toBe("Established evidence");
    } finally { await fixture.close(); }
  });

  it.each(["stopped", "live-turn", "queued-child", "live-work", "question", "ready"] as const)("projects historical %s state without replaying execution", async state => {
    const fixture = await createRuntimeFixture();
    try {
      const { inbox, wb, requirements } = await seed(fixture);
      fixture.database.transaction(db => db.prepare("UPDATE joi_turns SET status='FAILED' WHERE turn_id='failed'").run());
      if(state!=="live-turn")fixture.database.transaction(db=>db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id='goal'").run());
      if (state === "live-turn") await inbox.createTurn({ inputId: "goal", turnId: "live", sessionId: "live", workbenchId: wb.workbenchId, createdAt: fixture.clock.now().toISOString() });
      if (state === "queued-child") fixture.database.transaction(db => db.prepare(`INSERT INTO joi_inbox_messages
        (input_id,idempotency_key,body,goal_input_id,status,workbench_id,created_at,updated_at)
        VALUES ('child','child','Process requirements','goal','PENDING',?,?,?)`).run(wb.workbenchId, fixture.clock.now().toISOString(), fixture.clock.now().toISOString()));
      if (state === "live-work") fixture.database.transaction(db => db.prepare("UPDATE work_items SET status='RUNNING' WHERE work_id='work'").run());
      if (state === "question") await inbox.requireClarification("goal", "question_required", "Which evidence?");
      if (state === "ready") {
        await requirements.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 2, offset: 0 });
        await requirements.update({ goalInputId: "goal", workbenchId: wb.workbenchId, expectedRevision: 1, processedSourceRevision: 2, upserts: [], retirements: [] });
      }
      const before = fixture.database.transaction(db => db.prepare("SELECT total_changes() AS n").get())?.n;
      const goal = (await fixture.joiHomeFeed.load()).goals[0];
      expect(goal?.status).toBe(state === "stopped" ? "FAILED" : state === "live-work" ? "RUNNING" : state === "question" ? "NEEDS_ATTENTION" : state === "ready" ? "COMPLETED" : "FINALIZING");
      if (state === "stopped") expect(goal?.failure).toMatchObject({ reasonCode: "joi_task_turn_failed" });
      expect(fixture.database.transaction(db => db.prepare("SELECT total_changes() AS n").get())?.n).toBe(before);
      expect((await inbox.list()).find(row => row.inputId === "goal")?.failedAt).toBeUndefined();
      if (state !== "stopped") {
        await inbox.failTurn("goal", "failed", { reasonCode: "joi_turn_outcome_uncommitted" });
        expect((await inbox.list()).find(row => row.inputId === "goal")?.failedAt).toBeUndefined();
      }
    } finally { await fixture.close(); }
  });
});
