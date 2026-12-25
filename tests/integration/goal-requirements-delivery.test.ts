/* Deterministic fakes fulfill async application ports without external effects. */
/* eslint-disable @typescript-eslint/require-await */
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture.js";
import type { PresentedRequirements } from "../../src/main/application/ports/goal-requirements.js";
import { DomainError } from "../../src/main/domain/errors.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { appendGoalRequirementSource, SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { SqliteWorkPlanRepository } from "../../src/main/infrastructure/persistence/sqlite-work-plan-repository.js";
import { WorkOrchestrationService } from "../../src/main/application/work/work-orchestration-service.js";
import { WorkbenchContextAssembler } from "../../src/main/application/joi/workbench-context-assembler.js";
import { SqliteWorkbenchContextRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-context-repository.js";
import { SqlitePartnerRegistryRepository } from "../../src/main/infrastructure/persistence/sqlite-partner-registry-repository.js";
import { SqliteWorkspaceLeaseManager } from "../../src/main/infrastructure/persistence/sqlite-workspace-lease-manager.js";
import { SqliteWorkResultRepository } from "../../src/main/infrastructure/persistence/sqlite-work-result-repository.js";
import { SqliteGoalEvidenceRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { WorkResultService } from "../../src/main/application/work/work-result-service.js";
import { SqlitePartnerDispatchDelivery } from "../../src/main/infrastructure/a2a/partner-dispatch-delivery-adapter.js";
import type { PartnerRunRequest } from "../../src/main/application/ports/partner-execution.js";
import { enqueueGoalResultSynthesis } from "../../src/main/infrastructure/persistence/sqlite-goal-result-synthesis.js";
import { AgentDispatchComponent } from "../../src/main/application/actors/components/agent-dispatch-component.js";
import { withGoalRequirementsTools } from "../../src/main/infrastructure/pi/joi-requirements-tools.js";
import { createJoiReasoningTools } from "../../src/main/infrastructure/pi/joi-reasoning-tools.js";
import { wrapPartnerRunFailure } from "../../src/main/application/partners/partner-run-failure.js";

async function setup(fixture: RuntimeFixture, kind: "local-pi" | "a2a" = "local-pi", selection?: "scoped" | "all") {
  const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
  await fixture.workbenchWorkspaces.bindExisting(wb.workbenchId, fixture.root);
  const partner = await fixture.partners.add({ kind, displayName: "test", capabilities: [], skills: [], tools: [] });
  if (kind === "a2a") {
    const connection = await fixture.agents.createShell({ name: "fake remote", cardUrl: "https://fixture.invalid/card" });
    fixture.database.transaction(db => {
      db.prepare("UPDATE partners SET legacy_agent_connection_id = NULL WHERE legacy_agent_connection_id = ?").run(connection.agentConnectionId);
      db.prepare("UPDATE partners SET legacy_agent_connection_id = ? WHERE partner_id = ?").run(connection.agentConnectionId, partner.partnerId);
    });
  }
  const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
  const now = fixture.clock.now().toISOString();
  const localRule = selection === undefined ? "Unrelated personal background." : "Read the prior report before writing.";
  await inbox.create({ inputId: "goal", idempotencyKey: "goal", body: `Only reply to today's conversations. ${localRule}`, status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
  const requirements = new SqliteGoalRequirementsRepository(fixture.database);
  await requirements.ensure({ goalInputId: "goal", workbenchId: wb.workbenchId });
  await requirements.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 });
  await requirements.update({ goalInputId: "goal", workbenchId: wb.workbenchId, expectedRevision: 0, processedSourceRevision: 1, upserts: [
    { id: "day", text: "Only reply to today's conversations.", kind: "CONSTRAINT", mandatory: true, scope: "GLOBAL", source: { sourceRevision: 1, start: 0, end: 36 } },
    { id: "local", text: localRule, kind: selection === undefined ? "PREFERENCE" : "CONSTRAINT", mandatory: selection !== undefined, scope: "SCOPED", source: { sourceRevision: 1, start: 37, end: 37 + localRule.length } },
  ], retirements: [] });
  await inbox.createTurn({ inputId: "goal", turnId: "turn", sessionId: "session", workbenchId: wb.workbenchId, createdAt: now,requirementsRevision:1 });
  const repo = new SqliteWorkPlanRepository(fixture.database);
  const work = new WorkOrchestrationService({ clock: fixture.clock, ids: fixture.ids, requirements, repository: repo, reassignment: repo, recovery: repo, goalGate: repo,
    partners: fixture.partners, policy: { evaluate: async () => ({ allowed: true }) } });
  const item = { key: "run", title: "reply", partnerId: partner.partnerId, accessMode: kind === "a2a" ? "NONE" as const : "READ" as const,
    instructions: "Reply to the assigned conversation.", acceptanceChecks: [{ kind: "BODY_PRESENT" as const }], executionNeeds: [] };
  function dispatchTool(presentedRequirements?: PresentedRequirements) {
    const tool = createJoiReasoningTools({ workbenchId: wb.workbenchId, inputId: "goal", turnId: "turn", work,
      ...(presentedRequirements === undefined ? {} : { requirements, presentedRequirements }),
      partners: fixture.partners, instances: fixture.instances, memory: fixture.memory, workbenches: fixture.workbenches,
      workbenchWorkspaces: fixture.workbenchWorkspaces, directoryPicker: async () => null, skills: fixture.skills,
      models: { list: async () => [] }, results: { read: async ({ resultId }) => ({ resultId, content: "unused" }) },
      workbenchChanges: { suggestArchive: async () => { throw new Error("unused"); }, suggestMerge: async () => { throw new Error("unused"); } }, clarifications: inbox,
    }).find(candidate => candidate.name === "work_dispatch");
    if (tool === undefined) throw new Error("Missing dispatch tool");
    return tool;
  }
  let waves: string[][];
  if (selection === undefined) {
    waves = (await work.plan({ requirementsRevision: 1, inputId: "goal", turnId: "turn", workbenchId: wb.workbenchId, dependencies: [], work: [item] })).waves;
  } else {
    const tool = dispatchTool();
    const result = await tool.execute("dispatch", { requirementsRevision: 1, work: [{ ...item,
      ...(selection === "scoped" ? { requirementIds: ["local"] } : { allRequirements: true }) }] });
    const content = result.content[0];
    if (content?.type !== "text") throw new Error("Missing dispatch receipt");
    waves = (JSON.parse(content.text) as { waves: string[][] }).waves;
  }
  const workId = waves[0]?.[0];
  if (workId === undefined) throw new Error("fixture work missing");
  const outbox = fixture.database.transaction(db => db.prepare("SELECT outbox_id, payload_json FROM outbox WHERE kind = 'partner.dispatch' ORDER BY created_at LIMIT 1").get());
  if (outbox === undefined) throw new Error("fixture outbox missing");
  const claim = { outboxId: String(outbox.outbox_id), payload: JSON.parse(String(outbox.payload_json)) as { actionId: string; dispatchAttemptId: string; workId: string },
    kind: "partner.dispatch", status: "CLAIMED" as const, attemptCount: 0, availableAt: now, createdAt: now };
  return { wb, inbox, requirements, work, repo, workId, claim, item, dispatchTool };
}

function queueControllerInput(fixture: RuntimeFixture, workbenchId: string, inputId: string): void {
  const now=fixture.clock.now().toISOString();
  fixture.database.transaction(db=>db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
    VALUES (?,?,'Synthetic','PENDING',?,'goal',?,?)`).run(inputId,inputId,workbenchId,now,now));
}

function delivery(fixture: RuntimeFixture, capture: (text: string, request?: PartnerRunRequest) => void | Promise<void>, afterContext?: () => Promise<void>) {
  const contexts = new SqliteWorkbenchContextRepository(fixture.database);
  const assembler = new WorkbenchContextAssembler({ workbenches: fixture.workbenches, clock: fixture.clock, ids: fixture.ids, projections: contexts, snapshots: contexts });
  return new SqlitePartnerDispatchDelivery({ clock: fixture.clock, database: fixture.database, contexts,
    contextAssembler: { assemble: async input => { const result = await assembler.assemble(input); await afterContext?.(); return result; } },
    partners: new SqlitePartnerRegistryRepository(fixture.database), leases: new SqliteWorkspaceLeaseManager({ clock: fixture.clock, database: fixture.database }),
    results: new SqliteWorkResultRepository(fixture.database), verifier: { verify: async () => ({ status: "PASSED" }) },
    instances: { dispatch: async input => { await capture(input.request.taskProjection, input.request); return { actionId: input.request.actionId, workId: input.request.workId, status: "COMPLETED", body: "Done", artifacts: [], externalRunId: "fake" }; } },
    gateway: { recover: async () => { throw new Error("fixture must not recover"); }, startWithResult: async input => { await capture(input.parts.filter(p => p.kind === "text").map(p => "text" in p ? p.text : "").join("\n")); throw new Error("fixture remote capture"); } },
  });
}

describe("requirements dispatch and start gates", () => {
  it('GI-05 lets an already admitted local Work settle authoritatively when an interjection arrives during execution',async()=>{
    const fixture=await createRuntimeFixture();
    try{
      const ctx=await setup(fixture);
      await ctx.inbox.completeInput('goal','turn');
      const dispatch=vi.fn(async()=>{
        await ctx.inbox.interject({goalInputId:'goal',interjectionId:'active',idempotencyKey:'active',text:'Additional acceptance'});
        expect(fixture.database.transaction(db=>db.prepare('SELECT status FROM partner_runs WHERE work_id=?').get(ctx.workId))).toMatchObject({status:'RUNNING'});
      });
      await delivery(fixture,dispatch).handle(ctx.claim);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(fixture.database.transaction(db=>db.prepare('SELECT status,is_authoritative,is_late FROM work_results WHERE work_id=?').get(ctx.workId))).toMatchObject({status:'COMPLETED',is_authoritative:1,is_late:0});
      await expect(ctx.requirements.assertReady('goal',1)).rejects.toMatchObject({code:'goal_requirements_pending'});
    } finally{await fixture.close();}
  });
  it.each(['local-pi','a2a'] as const)('GI-06 fences %s admission when an interjection arrives after context preparation',async kind=>{
    const fixture=await createRuntimeFixture();
    try{
      const ctx=await setup(fixture,kind);
      await ctx.inbox.completeInput('goal','turn');
      const execute=vi.fn();
      const handler=delivery(fixture,execute,async()=>{await ctx.inbox.interject({goalInputId:'goal',interjectionId:'before-start',idempotencyKey:'before-start',text:'New acceptance'});});
      await expect(handler.handle(ctx.claim)).rejects.toMatchObject({code:'goal_requirements_pending'});
      expect(execute).not.toHaveBeenCalled();
      expect(fixture.database.transaction(db=>db.prepare('SELECT COUNT(*) AS n FROM partner_runs WHERE work_id=?').get(ctx.workId)?.n)).toBe(0);
    } finally{await fixture.close();}
  });
  it("allows a newer explicit correction to withdraw an unassigned batch without dispatch", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const scope = { goalInputId: "goal", workbenchId: ctx.wb.workbenchId, turnId: "turn" };
      const source = { sourceRevision: 2, start: 0, end: 10 };
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", "Close case A"));
      await ctx.requirements.readSource({ ...scope, sourceRevision: 2, offset: 0 });
      await ctx.requirements.update({ ...scope, expectedRevision: 1, processedSourceRevision: 2, upserts: [], retirements: [], delegatedActions: [source] });
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", "Leave case A open"));
      await ctx.requirements.readSource({ ...scope, sourceRevision: 3, offset: 0 });
      await ctx.requirements.update({ ...scope, expectedRevision: 1, processedSourceRevision: 3, upserts: [], retirements: [],
        withdrawDelegations: [{ action: source, source: { sourceRevision: 3, start: 0, end: 17 }, explicitUserCorrection: true }] });
      expect(await ctx.requirements.readSource({ ...scope, sourceRevision: 2, offset: 0 })).toMatchObject({ assignedWork: [{ status: "CANCELED" }] });
    } finally { await fixture.close(); }
  });

  it("keeps scheduled triggers out of user reply ownership and binds an omitted revision to the reviewed contract", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const scope = { goalInputId: "goal", workbenchId: ctx.wb.workbenchId, turnId: "turn" };
      const prompt = "Check for new conversations.";
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", prompt, "ROUTINE", "synthetic-run"));
      let shown = await ctx.requirements.load("goal");
      const tools = withGoalRequirementsTools([ctx.dispatchTool()], { ...scope, requirements: ctx.requirements,
        work: ctx.work, presentedRequirements: () => shown });
      const update = tools.find(tool => tool.name === "goal_update_requirements");
      const dispatch = tools.find(tool => tool.name === "work_dispatch");
      if (!update || !dispatch) throw Error("Missing planning tools");
      await ctx.requirements.readSource({ ...scope, sourceRevision: 2, offset: 0 });
      const ack = await update.execute("scheduled", { expectedRevision: 1, processedSourceRevision: 2,
        upserts: [], retirements: [], delegatedActions: [{ sourceRevision: 2, quote: prompt }] });
      expect(ack.content[0]).toMatchObject({ text: expect.stringContaining('"status":"READY"') as unknown });
      shown = await ctx.requirements.load("goal");
      expect(shown).toMatchObject({ status: "READY", revision: 1, processedSourceRevision: 2 });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_goal_reply_work").get()?.n)).toBe(0);
      await dispatch.execute("scheduled-work", { work: [{ ...ctx.item, key: "current" }] });
      expect(await ctx.work.listForGoal("goal", ctx.wb.workbenchId)).toHaveLength(2);
    } finally { await fixture.close(); }
  });

  it.each(["planning", "before-write", "same-contract", "unknown-commit"] as const)("handles a %s race through the production dispatch wrapper", async phase => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const scope = { goalInputId: "goal", workbenchId: ctx.wb.workbenchId, turnId: "turn" };
      let shown = await ctx.requirements.load("goal");
      const dispatch = ctx.dispatchTool(() => shown);
      const append = () => fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", "Check again."));
      const merge = async () => {
        await ctx.requirements.readSource({ ...scope, sourceRevision: 2, offset: 0 });
        await ctx.requirements.update({ ...scope, expectedRevision: 1, processedSourceRevision: 2, upserts: [], retirements: [] });
      };
      const count = () => fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind='partner.dispatch'").get()?.n);
      if (phase === "planning") {
        const plan = ctx.work.plan.bind(ctx.work);
        vi.spyOn(ctx.work, "plan").mockImplementationOnce(input => { append(); return plan(input); });
      } else {
        const commit = ctx.repo.commit.bind(ctx.repo);
        vi.spyOn(ctx.repo, "commit").mockImplementationOnce(async plan => {
          if (phase === "unknown-commit") {
            await commit(plan);
            append();
            throw new DomainError("goal_requirements_stale", "Unverified submission");
          }
          append();
          if (phase === "same-contract") await merge();
          return commit(plan);
        });
      }
      const args = { work: [{ ...ctx.item, key: "current" }] };
      const first = await dispatch.execute("attempt", args);
      if (phase === "unknown-commit") {
        expect(first).toMatchObject({ terminate: true, isError: true });
        expect(first.details).not.toHaveProperty("replaySafeRejection");
        expect(count()).toBe(2);
        return;
      }
      expect(first).not.toHaveProperty("terminate");
      expect(first.content[0]).toMatchObject({ text: expect.stringContaining('"status":"RETRY_REQUIRED"') as unknown });
      expect(count()).toBe(1);
      if (phase !== "same-contract") await merge();
      shown = await ctx.requirements.load("goal");
      const second = await dispatch.execute("reviewed", args);
      expect(second.details).toHaveProperty("dispatchPlanId");
      expect(count()).toBe(2);
    } finally { await fixture.close(); }
  });

  it("retains the committed dispatch receipt if an input arrives immediately after the outbox commit", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const shown = await ctx.requirements.load("goal");
      const plan = ctx.work.plan.bind(ctx.work);
      vi.spyOn(ctx.work, "plan").mockImplementationOnce(async input => {
        const committed = await plan(input);
        fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", "Also verify the evidence."));
        return committed;
      });
      const [dispatch] = withGoalRequirementsTools([ctx.dispatchTool()], { goalInputId: "goal", workbenchId: ctx.wb.workbenchId,
        turnId: "turn", requirements: ctx.requirements, work: ctx.work, presentedRequirements: () => shown });
      if (!dispatch) throw Error("Missing dispatch");
      const receipt = await dispatch.execute("durable", { requirementsRevision: 1, work: [{ ...ctx.item, key: "durable" }] });
      expect(receipt.details).toMatchObject({ dispatchPlanId: expect.any(String) as unknown });
      expect(receipt).toHaveProperty("terminate", true);
      expect((await ctx.requirements.load("goal"))?.status).toBe("DIRTY");
      expect(await ctx.work.listForGoal("goal", ctx.wb.workbenchId)).toHaveLength(2);
    } finally { await fixture.close(); }
  });

  it("replans on every genuine input change, even if the requirement revision stays unchanged, without replaying work", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const scope = { goalInputId: "goal", workbenchId: ctx.wb.workbenchId, turnId: "turn" };
      let shown = await ctx.requirements.load("goal");
      const [dispatch] = withGoalRequirementsTools([ctx.dispatchTool()], { ...scope, requirements: ctx.requirements,
        work: ctx.work, presentedRequirements: () => shown });
      if (!dispatch) throw Error("Missing dispatch");
      const count = () => fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind='partner.dispatch'").get()?.n);
      const args = { work: [{ ...ctx.item, key: "current" }] };
      for (const sourceRevision of [2, 3, 4]) {
        const text = "Include the new receipt.";
        fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", text));
        await ctx.requirements.readSource({ ...scope, sourceRevision, offset: 0 });
        const next = await ctx.requirements.update({ ...scope, expectedRevision: shown?.revision ?? 0,
          processedSourceRevision: sourceRevision, upserts: sourceRevision === 3 ? [{
            id: "receipt", text, kind: "DELIVERABLE", scope: "GLOBAL", mandatory: true,
            source: { sourceRevision, start: 0, end: text.length }, goalImpact: "FINAL_ACCEPTANCE",
          }] : [], retirements: [] });
        const response = await dispatch.execute("changed-" + String(sourceRevision), { ...args, requirementsRevision: shown?.revision });
        expect(response).not.toHaveProperty("terminate");
        expect(response.content[0]).toMatchObject({ text: expect.stringContaining('"status":"RETRY_REQUIRED"') as unknown });
        expect(count()).toBe(1);
        shown = next;
      }
      await dispatch.execute("reviewed", args);
      expect(count()).toBe(2);
    } finally { await fixture.close(); }
  });

  it("RUN-02 accepts a large contract and dispatches a one-time reply without expanding its revision", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const scope = { goalInputId: "goal", workbenchId: ctx.wb.workbenchId };
      const rule = "只读，保留全部来源。".repeat(2000);
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", rule));
      for (let offset = 0; offset < rule.length;) {
        const page = await ctx.requirements.readSource({ ...scope, sourceRevision: 2, offset, turnId: "turn" });
        offset = page.nextOffset ?? page.totalChars;
      }
      const long = await ctx.requirements.update({ ...scope, expectedRevision: 1, processedSourceRevision: 2, turnId: "turn",
        upserts: [{ id: "safety", kind: "CONSTRAINT", mandatory: true, scope: "GLOBAL", text: rule,
          source: { sourceRevision: 2, start: 0, end: rule.length }, goalImpact: "CONTINUING_RULE" }], retirements: [] });
      expect(long.status).toBe("READY");
      const text = "再做一轮";
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", text));
      await ctx.requirements.readSource({ ...scope, sourceRevision: 3, offset: 0, turnId: "turn" });
      const source = { sourceRevision: 3, start: 0, end: text.length };
      const tools = withGoalRequirementsTools([ctx.dispatchTool()], { ...scope, turnId: "turn", requirements: ctx.requirements, work: ctx.work });
      const update = tools.find(tool => tool.name === "goal_update_requirements");
      const dispatch = tools.find(tool => tool.name === "work_dispatch");
      if (!update || !dispatch) throw Error("No planning tools");
      const base = { expectedRevision: long.revision, processedSourceRevision: 3, retirements: [] };
      const saved = await update.execute("once", { ...base, upserts: [], delegatedActions: [source] });
      const result = saved.content[0];
      if (result?.type !== "text") throw Error("No revision");
      expect(JSON.parse(result.text)).toMatchObject({ status: "READY", revision: long.revision });
      expect((await ctx.requirements.load("goal"))?.requirements).toEqual(long.requirements);
      const assigned = { ...ctx.item, key: "another", replyActionSources: [source] };
      await dispatch.execute("next", { requirementsRevision: long.revision, work: [assigned] });
      const owners = await ctx.requirements.readSource({ ...scope, sourceRevision: 3, offset: 0, turnId: "turn" });
      expect(owners.assignedWork).toHaveLength(1);
      expect(owners.assignedWork?.[0]?.workId).toBeTruthy();
      expect(owners.assignedWork?.[0]?.workId).not.toBe(ctx.workId);
    } finally { await fixture.close(); }
  });

  it("binds a mixed reply's batch once while retaining only the final report in the goal", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const scope = { goalInputId: "goal", workbenchId: ctx.wb.workbenchId };
      const operation = "Handle only cases A and B. Read their state before any retry.";
      const report = "Deliver a final table of all cases.";
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", operation + " " + report));
      await ctx.requirements.readSource({ ...scope, sourceRevision: 2, offset: 0, turnId: "turn" });
      const source = { sourceRevision: 2, start: 0, end: operation.length };
      const update = withGoalRequirementsTools([], { ...scope, turnId: "turn", requirements: ctx.requirements, work: ctx.work })
        .find(tool => tool.name === "goal_update_requirements");
      if (!update) throw new Error("Missing requirements tool");
      const receipt = (raw: unknown) => update.execute("update", raw);
      const base = { expectedRevision: 1, processedSourceRevision: 2, retirements: [] };
      const batch = { id: "batch", text: operation, kind: "OBJECTIVE", mandatory: true, scope: "GLOBAL", source };
      const rejected = (await receipt({ ...base, upserts: [batch] })).content[0];
      expect(rejected?.type === "text" && rejected.text).toContain("goal_requirements_reply_impact");
      const final = { ...batch, id: "final", text: report, kind: "DELIVERABLE", goalImpact: "FINAL_ACCEPTANCE",
        source: { sourceRevision: 2, start: operation.length + 1, end: operation.length + 1 + report.length } };
      await receipt({ ...base, upserts: [final], delegatedActions: [source] });
      const display = await ctx.inbox.readDisplayText("goal");
      expect(display).toContain(report);
      expect(display).not.toContain(operation);
      const plan = { inputId: "goal", turnId: "turn", workbenchId: ctx.wb.workbenchId, requirementsRevision: 2, dependencies: [] };
      const assigned = { ...ctx.item, key: "batch", instructions: operation, replyActionSources: [source] };
      await expect(ctx.work.plan({ ...plan, work: [ctx.item] })).rejects.toMatchObject({ code: "goal_requirements_reply_unassigned" });
      await ctx.work.refreshBrief({ ...scope, workId: ctx.workId, turnId: "turn", actionId: "refresh", requirementsRevision: 2, instructions: ctx.item.instructions });
      const dispatch = withGoalRequirementsTools([ctx.dispatchTool()], { ...scope, turnId: "turn", requirements: ctx.requirements, work: ctx.work })[0];
      if (!dispatch) throw new Error("Missing dispatch tool");
      const content = (await dispatch.execute("mixed-dispatch", { requirementsRevision: 2, work: [assigned, { ...ctx.item, key: "report", instructions: report }] })).content[0];
      if (content?.type !== "text") throw new Error("Missing dispatch receipt");
      const result = JSON.parse(content.text) as { waves: string[][] };
      const owner = result.waves.flat().find(id => id !== ctx.workId && fixture.database.transaction(db =>
        db.prepare("SELECT 1 FROM joi_goal_reply_work WHERE work_id=?").get(id)));
      expect(owner).toBeTruthy();
      for (const id of result.waves.flat()) {
        const claim = fixture.database.transaction(db => db.prepare("SELECT outbox_id,payload_json FROM outbox WHERE kind='partner.dispatch' AND json_extract(payload_json,'$.workId')=?").get(id));
        if (!claim) throw new Error("Missing dispatch claim");
        let context = "";
        await delivery(fixture, (text, request) => { context = [text, request?.requiredContext].join("\n"); }).handle({ ...ctx.claim, outboxId: String(claim.outbox_id), payload: JSON.parse(String(claim.payload_json)) as typeof ctx.claim.payload });
        expect(context).toContain(report);
        expect(context.includes(operation)).toBe(id === owner);
        expect(context.includes("verify each target")).toBe(id === owner);
      }
      const before = fixture.database.transaction(db => db.prepare("SELECT count(*) AS n FROM work_items").get());
      await expect(ctx.work.plan({ ...plan, work: [assigned] })).rejects.toMatchObject({ code: "goal_requirements_reply_already_assigned" });
      expect(fixture.database.transaction(db => db.prepare("SELECT count(*) AS n FROM work_items").get())).toEqual(before);
      const restored = await new SqliteGoalRequirementsRepository(fixture.database).readSource({ ...scope, sourceRevision: 2, offset: 0 });
      expect(restored).toMatchObject({ assignedWork: [{ workId: owner, status: "COMPLETED", start: 0, end: operation.length }] });
    } finally { await fixture.close(); }
  });
  it.each(["NONE", "OBSERVED", "UNKNOWN"] as const)("only reassigns an interrupted stream with proven safe side effects: %s", async sideEffectState => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const alternative = await fixture.partners.add({ kind: "local-pi", displayName: "alternative", capabilities: [], skills: [], tools: [] });
      await delivery(fixture, () => { throw wrapPartnerRunFailure({ code: "upstream_stream_interrupted" }, { phase: "MODEL", sideEffectState }); }).handle(ctx.claim);
      const failure = fixture.database.transaction(db => db.prepare("SELECT reason_code,retryable,side_effect_state FROM work_result_failure_facts").get());
      expect(failure).toEqual({ reason_code: "upstream_stream_interrupted", retryable: sideEffectState === "NONE" ? 1 : 0, side_effect_state: sideEffectState });
      const reassign = { workbenchId: ctx.wb.workbenchId, workId: ctx.workId, turnId: "turn", partnerId: alternative.partnerId, requirementsRevision: 1, instructions: "Continue the assigned Work.", allRequirements: true };
      if (sideEffectState === "NONE") {
        await expect(ctx.work.reassign(reassign)).resolves.toMatchObject({ workId: ctx.workId });
        const third = await fixture.partners.add({ kind: "local-pi", displayName: "second alternative", capabilities: [], skills: [], tools: [] });
        await expect(ctx.work.reassign({ ...reassign, partnerId: third.partnerId })).rejects.toMatchObject({ code: "work_recovery_conflict" });
      }
      else await expect(ctx.work.reassign(reassign)).rejects.toMatchObject({ code: "work_reassign_failure_unsafe" });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM work_recovery_attempts WHERE source_work_id=?").get(ctx.workId))?.n).toBe(sideEffectState === "NONE" ? 1 : 0);
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts WHERE work_id=?").get(ctx.workId))?.n).toBe(sideEffectState === "NONE" ? 2 : 1);
    } finally { await fixture.close(); }
  });
  it("uses the persisted allocated recovery ordinal and cannot schedule a third interrupted Work attempt", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const alternative = await fixture.partners.add({ kind: "local-pi", displayName: "alternative", capabilities: [], skills: [], tools: [] });
      await delivery(fixture, () => { throw wrapPartnerRunFailure({ code: "upstream_stream_interrupted" }, { phase: "MODEL", sideEffectState: "NONE" }); }).handle(ctx.claim);
      await ctx.inbox.completeInput("goal", "turn");
      const now = fixture.clock.now().toISOString();
      fixture.database.transaction(db => {
        for (const round of [1, 2]) db.prepare(`INSERT INTO joi_inbox_messages
          (input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
          VALUES (?,?,'Synthetic recovery',?,?,'goal',?,?)`).run(`recovery-${String(round)}`, `work_recovery:${ctx.workId}:${String(round)}`, round === 1 ? "CONSUMED" : "PENDING", ctx.wb.workbenchId, now, now);
      });
      await ctx.inbox.createTurn({ inputId: "recovery-2", turnId: "recovery-turn", sessionId: "recovery-session", workbenchId: ctx.wb.workbenchId, createdAt: now, requirementsRevision: 1 });
      const reassign = { workbenchId: ctx.wb.workbenchId, workId: ctx.workId, turnId: "recovery-turn", partnerId: alternative.partnerId, requirementsRevision: 1, instructions: "Continue the assigned Work.", allRequirements: true };
      await expect(ctx.work.reassign(reassign)).resolves.toMatchObject({ workId: ctx.workId });
      expect(fixture.database.transaction(db => db.prepare("SELECT attempt_no FROM work_recovery_attempts WHERE source_work_id=?").get(ctx.workId))?.attempt_no).toBe(2);
      const reopened = new SqliteWorkPlanRepository(fixture.database);
      expect(await reopened.countRecoveryAttempts(ctx.workId, "recovery-turn")).toBe(2);
      await expect(ctx.work.reassign(reassign)).rejects.toMatchObject({ code: "work_recovery_exhausted" });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts WHERE work_id=?").get(ctx.workId))?.n).toBe(2);
    } finally { await fixture.close(); }
  });
  it.each(["scoped", "all"] as const)("closes a goal using %s requirement coverage from the actual dispatch tool through partner delivery and synthesis", async selection => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture, "local-pi", selection);
      await ctx.inbox.completeInput("goal", "turn");
      let context = "";
      await delivery(fixture, (text, request) => { context = [text, request?.requiredContext].join("\n"); }).handle(ctx.claim);
      expect(context).toContain("Read the prior report before writing.");
      const event = fixture.database.transaction(db => db.prepare("SELECT e.event_id, r.result_id FROM partner_result_events e JOIN work_results r ON r.run_id=e.run_id").get());
      const resultId = String(event?.result_id);
      const synthesis = await ctx.inbox.enqueuePartnerResult({ workbenchId: ctx.wb.workbenchId, workId: ctx.workId, eventId: String(event?.event_id), status: "COMPLETED", resultId, summary: "Done" });
      if (synthesis === null) throw new Error("Missing synthesis input");
      await ctx.inbox.createTurn({ inputId: synthesis, turnId: "synth", sessionId: "synth", workbenchId: ctx.wb.workbenchId, createdAt: fixture.clock.now().toISOString() });
      await ctx.requirements.checkpointTurn("goal", "synth", 1);
      const results = new WorkResultService(new SqliteWorkResultRepository(fixture.database), new SqliteGoalEvidenceRepository(fixture.database));
      await results.read({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, resultId, receipt: { turnId: "synth", toolCallId: "read" } });
      await expect(ctx.inbox.completeInput(synthesis, "synth", { outcome: "RESULT_SYNTHESIZED", completionSummary: "Both requirements satisfied.",
        synthesisState: { version: 1, claims: [{ statement: "Completed under both requirements", requirementIds: ["day", "local"], resultIds: [resultId] }], unresolved: [], conflicts: [] },
      })).resolves.toMatchObject({ disposition: "COMPLETED" });
    } finally { await fixture.close(); }
  });

  it("wakes the same pending dispatch when its brief is refreshed, without replaying a duplicate update", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const deferred = new Date(fixture.clock.now().getTime() + 60 * 60_000).toISOString();
      fixture.database.transaction(db => db.prepare("UPDATE outbox SET available_at = ? WHERE outbox_id = ?").run(deferred, ctx.claim.outboxId));
      const update = { goalInputId: "goal", workbenchId: ctx.wb.workbenchId, workId: ctx.workId, turnId: "turn", actionId: "wake-brief",
        instructions: "Apply the current requirements.", requirementsRevision: 1 };
      await ctx.work.refreshBrief(update);
      const refreshed = fixture.database.transaction(db => db.prepare("SELECT status, available_at FROM outbox WHERE outbox_id = ?").get(ctx.claim.outboxId));
      expect(refreshed).toMatchObject({ status: "PENDING", available_at: fixture.clock.now().toISOString() });
      fixture.database.transaction(db => db.prepare("UPDATE outbox SET available_at = ? WHERE outbox_id = ?").run(deferred, ctx.claim.outboxId));
      await ctx.work.refreshBrief({ ...update, instructions: "Duplicate update" });
      expect(fixture.database.transaction(db => db.prepare("SELECT available_at FROM outbox WHERE outbox_id = ?").get(ctx.claim.outboxId))?.available_at).toBe(deferred);
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind = 'partner.dispatch'").get())?.n).toBe(1);
      await ctx.work.refreshBrief({ ...update, actionId: "unchanged-brief" });
      expect(fixture.database.transaction(db=>db.prepare("SELECT effective FROM joi_work_brief_updates WHERE action_id='unchanged-brief'").get())).toEqual({effective:0});
      expect(fixture.database.transaction(db=>db.prepare("SELECT effective FROM joi_work_brief_updates WHERE action_id='wake-brief'").get())).toEqual({effective:1});
    } finally { await fixture.close(); }
  });

  it("keeps requirement waits outside the persisted preparation attempt budget", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", "New user restriction"));
      const handler = delivery(fixture, () => { throw new Error("must not execute"); });
      const component = new AgentDispatchComponent({ workbenchId: ctx.wb.workbenchId, partnerId: "fixture", owner: "requirements-test",
        claims: { listClaimable: async () => [{ attemptCount: 0, dispatchAttemptId: ctx.claim.payload.dispatchAttemptId, outboxId: ctx.claim.outboxId,
          kind: "LOCAL_PI", payloadJson: JSON.stringify(ctx.claim.payload) }], listOrphanRuns: async () => [] },
        delivery: handler, outbox: fixture.database.store });
      await component.update({ now: fixture.clock.now(), clock: fixture.clock, tickId: 1 });
      const row = fixture.database.transaction(db => db.prepare("SELECT status, attempt_count, available_at FROM outbox WHERE outbox_id = ?").get(ctx.claim.outboxId));
      expect(row).toMatchObject({ status: "PENDING", attempt_count: 0,
        available_at: new Date(fixture.clock.now().getTime() + 5000).toISOString() });
    } finally { await fixture.close(); }
  });

  it.each(["complete", "fail", "no-disposition", "preflight"] as const)("retires a routed synthesis superseded by new results when its turn ends with %s", async ending => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      await ctx.inbox.completeInput("goal","turn");
      await delivery(fixture, () => undefined).handle(ctx.claim);
      const event = fixture.database.transaction(db => db.prepare("SELECT e.event_id, r.result_id FROM partner_result_events e JOIN work_results r ON r.run_id = e.run_id LIMIT 1").get());
      const first = await ctx.inbox.enqueuePartnerResult({ workbenchId: ctx.wb.workbenchId, workId: ctx.workId, eventId: String(event?.event_id), status: "COMPLETED", resultId: String(event?.result_id), summary: "Done" });
      if (first === null) throw new Error("fixture synthesis missing");
      await ctx.inbox.createTurn({ inputId: first, turnId: "synthesis-old", sessionId: "synth", workbenchId: ctx.wb.workbenchId,
        createdAt: fixture.clock.now().toISOString(), requirementsRevision: 1 });
      const second = fixture.database.transaction(db => {
        db.prepare("UPDATE joi_goal_result_sets SET revision = revision + 1 WHERE original_input_id = 'goal'").run();
        return enqueueGoalResultSynthesis(db, "goal", ctx.wb.workbenchId, fixture.clock.now().toISOString());
      });
      if (second === null) throw new Error("fixture replacement synthesis missing");
      if (ending === "preflight") {
        await expect(ctx.inbox.deferObsoleteSynthesis(first, "synthesis-old")).resolves.toBe(true);
        expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_turns WHERE turn_id = 'synthesis-old'").get())?.status).toBe("ABORTED");
      } else if (ending === "fail") await ctx.inbox.failTurn(first, "synthesis-old");
      else await ctx.inbox.completeInput(first, "synthesis-old", ending === "no-disposition" ? undefined
        : { outcome: "RESULT_SYNTHESIZED", completionSummary: "Outdated answer", committedByTool: true });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_inbox_messages WHERE input_id = ?").get(first))?.status).toBe("CONSUMED");
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_inbox_messages WHERE input_id = ?").get(second))?.status).toBe("PENDING");
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_goal_outcomes WHERE input_id = 'goal'").get())?.n).toBe(0);
    } finally { await fixture.close(); }
  });

  it("pins current requirements through reassignment, idempotent resume and supplemental recovery", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const partner = await fixture.partners.add({ kind: "local-pi", displayName: "alternative", capabilities: [], skills: [], tools: [] });
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET status = 'READY' WHERE work_id = ?").run(ctx.workId));
      const reassign = { workbenchId: ctx.wb.workbenchId, workId: ctx.workId, turnId: "turn", partnerId: partner.partnerId, requirementsRevision: 1, instructions: "Continue only the assigned Work.", requirementIds: ["local"], allRequirements: true };
      await expect(ctx.work.reassign({ ...reassign, requirementsRevision: 0 })).rejects.toMatchObject({ code: "goal_requirements_stale" });
      await ctx.work.reassign(reassign);
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET status = 'WAITING' WHERE work_id = ?").run(ctx.workId));
      const resume = { workbenchId: ctx.wb.workbenchId, workId: ctx.workId, turnId: "turn-resume", actionId: "stable-resume", requirementsRevision: 1, instructions: "Apply the relevant user answer." };
      await ctx.inbox.completeInput("goal","turn");
      queueControllerInput(fixture,ctx.wb.workbenchId,"resume-input");
      await ctx.inbox.createTurn({ inputId: "resume-input", turnId: "turn-resume", workbenchId: ctx.wb.workbenchId, sessionId: "resume", createdAt: fixture.clock.now().toISOString() });
      const first = await ctx.work.resume(resume);
      expect(await ctx.work.resume({ ...resume, instructions: "Duplicate must not replace" })).toEqual(first);
      expect((await ctx.work.readBrief("goal", ctx.wb.workbenchId, ctx.workId))?.instructions).toBe(resume.instructions);
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET status = 'FAILED' WHERE work_id = ?").run(ctx.workId));
      await ctx.work.supplement({ sourceWorkId: ctx.workId, workbenchId: ctx.wb.workbenchId, turnId: "turn-resume", partnerId: partner.partnerId, accessMode: "READ", requirementsRevision: 1, title: "Close the remaining gap", instructions: "Close the remaining evidence gap.", requirementIds: ["local"] });
      expect((await ctx.work.listForGoal("goal", ctx.wb.workbenchId)).every(work => work.requirementsRevision === 1)).toBe(true);
      expect(await ctx.work.readBrief("different-goal", ctx.wb.workbenchId, ctx.workId)).toBeNull();
    } finally { await fixture.close(); }
  });
  it.each(["local-pi", "a2a"] as const)("automatically carries global mandatory requirements in the actual %s request", async kind => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture, kind);
      let text = "";
      let required = "";
      await delivery(fixture, (value, request) => { text = value; required = request?.requiredContext ?? ""; }).handle(ctx.claim);
      expect(text + required).toContain("Only reply to today's conversations.");
      expect(text).toContain("Reply to the assigned conversation.");
      expect(text + required).not.toContain("Unrelated personal background.");
      expect(text).not.toContain("Original user request");
      expect((text + required).split("Only reply to today's conversations.")).toHaveLength(2);
      expect(text + required).toContain("sourceRevision");
    } finally { await fixture.close(); }
  });

  it("GOV-05 carries the requested Git stage through planning and checks execution capability without starting a write", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const tool = ctx.dispatchTool();
      const scoped = { ...ctx.item, key: "inspect-push", repositoryStage: "PUSH", requirementIds: ["day"] };
      const result = await tool.execute("plan-readback", { requirementsRevision: 1, work: [scoped] });
      const content = result.content[0];
      assert(content?.type === "text");
      const id = (JSON.parse(content.text) as {waves:string[][]}).waves[0]?.[0];
      assert(typeof id === "string");
      const record = fixture.database.transaction(db=>db.prepare("SELECT outbox_id,payload_json FROM outbox WHERE kind='partner.dispatch' AND json_extract(payload_json,'$.workId')=?").get(id));
      assert(record);
      let task = "";
      await delivery(fixture, value => {task=value;}).handle({ ...ctx.claim,outboxId:String(record.outbox_id),payload:JSON.parse(String(record.payload_json)) as typeof ctx.claim.payload });
      expect(task).toContain("PUSH");
      expect(task).toContain("observation only");
      expect(task).not.toContain("Push the changes");
    } finally { await fixture.close(); }
  });

  it("holds stale queued Work, refreshes it without replacing its outbox and keeps running snapshots immutable", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const text = "Only reply to yesterday's conversations.";
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", text));
      const handler = delivery(fixture, () => undefined);
      await expect(handler.prepare({ ...ctx.claim, kind: "LOCAL_PI", payloadJson: JSON.stringify(ctx.claim.payload), dispatchAttemptId: ctx.claim.payload.dispatchAttemptId })).rejects.toMatchObject({ code: "goal_requirements_pending" });
      await ctx.requirements.readSource({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, sourceRevision: 2, offset: 0 });
      await ctx.requirements.update({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, expectedRevision: 1, processedSourceRevision: 2, retirements: [],
        upserts: [{ id: "day", kind: "CONSTRAINT", scope: "GLOBAL", mandatory: true, text, explicitUserCorrection: true, source: { sourceRevision: 2, start: 0, end: text.length } }] });
      await expect(handler.handle(ctx.claim)).rejects.toMatchObject({ code: "goal_requirements_stale" });
      const update = { goalInputId: "goal", workbenchId: ctx.wb.workbenchId, workId: ctx.workId, turnId: "turn", actionId: "refresh", instructions: "Perform the bounded reply.", requirementsRevision: 2 };
      await expect(ctx.work.refreshBrief({ ...update,actionId: "access-conflict",executionNeeds: ["FILE_WRITE"] })).rejects.toMatchObject({ code: "work_execution_access_conflict" });
      await ctx.work.refreshBrief({ ...update,executionNeeds: [] });
      expect(await ctx.work.readBrief("goal",ctx.wb.workbenchId,ctx.workId)).toMatchObject({ accessMode: "READ",executionNeeds: [] });
      await ctx.work.refreshBrief({ ...update, instructions: "Duplicate must not overwrite" });
      expect((await ctx.work.listForGoal("goal", ctx.wb.workbenchId))[0]).toMatchObject({ requirementsRevision: 2 });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind = 'partner.dispatch'").get())?.n).toBe(1);
      let actual = "";
      await delivery(fixture, (value, request) => { actual = [value, request?.requiredContext].join("\n"); }).handle(ctx.claim);
      expect(actual).toContain("yesterday");
      expect(actual).not.toContain("Duplicate must not overwrite");
      await expect(ctx.work.refreshBrief({ ...update, actionId: "late" })).rejects.toMatchObject({ code: "work_brief_update_not_allowed" });
    } finally { await fixture.close(); }
  });

  it("rechecks freshness after asynchronous context preparation before persisting a start", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      const handler = delivery(fixture, () => { throw new Error("must not execute"); }, async () => {
        fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", "Additional user restriction"));
      });
      await expect(handler.handle(ctx.claim)).rejects.toMatchObject({ code: "goal_requirements_pending" });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM partner_runs").get())?.n).toBe(0);
    } finally { await fixture.close(); }
  });

  it("refreshes an unstarted continuation while preserving the historical run's requirements snapshot", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO partner_runs (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id,
          kind, external_run_id, status, created_at, updated_at, requirements_revision, requirements_context)
          SELECT 'historical', a.dispatch_attempt_id, a.action_id, w.workbench_id, w.work_id, a.partner_revision_id,
            'LOCAL_PI', 'fake-old', 'WAITING_INPUT', w.created_at, w.updated_at, 1, 'IMMUTABLE_OLD_REQUIREMENTS'
          FROM dispatch_attempts a JOIN work_items w ON w.work_id = a.work_id WHERE w.work_id = ?`).run(ctx.workId);
        db.prepare("UPDATE work_items SET status = 'WAITING' WHERE work_id = ?").run(ctx.workId);
      });
      await ctx.inbox.completeInput("goal","turn");
      queueControllerInput(fixture,ctx.wb.workbenchId,"continuation-input");
      await ctx.inbox.createTurn({ inputId: "continuation-input", turnId: "continuation", workbenchId: ctx.wb.workbenchId, sessionId: "continue", createdAt: fixture.clock.now().toISOString() });
      await ctx.work.resume({ workbenchId: ctx.wb.workbenchId, workId: ctx.workId, turnId: "continuation", instructions: "Continue the existing Work.", requirementsRevision: 1 });
      await ctx.work.refreshBrief({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, workId: ctx.workId, turnId: "continuation", actionId: "refresh-continuation", instructions: "Refined instructions for the unstarted continuation.", requirementsRevision: 1 });
      expect((await ctx.work.readBrief("goal", ctx.wb.workbenchId, ctx.workId))?.instructions).toContain("Refined instructions");
      expect(fixture.database.transaction(db => db.prepare("SELECT requirements_context FROM partner_runs WHERE run_id = 'historical'").get())?.requirements_context).toBe("IMMUTABLE_OLD_REQUIREMENTS");
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM partner_runs").get())?.n).toBe(1);
    } finally { await fixture.close(); }
  });

  it("invalidates old outcomes and schedules synthesis when only requirements change", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      await ctx.inbox.completeInput("goal","turn");
      await delivery(fixture, () => undefined).handle(ctx.claim);
      const event = fixture.database.transaction(db => db.prepare("SELECT e.event_id, r.result_id FROM partner_result_events e JOIN work_results r ON r.run_id = e.run_id LIMIT 1").get());
      const resultId = String(event?.result_id);
      const first = await ctx.inbox.enqueuePartnerResult({ workbenchId: ctx.wb.workbenchId, workId: ctx.workId, eventId: String(event?.event_id), status: "COMPLETED", resultId, summary: "Done" });
      expect(first).toContain(":r1:q1");
      await ctx.inbox.createTurn({ inputId: String(first), turnId: "synthesis-1", sessionId: "synth", workbenchId: ctx.wb.workbenchId, createdAt: fixture.clock.now().toISOString() });
      await ctx.requirements.checkpointTurn("goal", "synthesis-1", 1);
      const results = new WorkResultService(new SqliteWorkResultRepository(fixture.database), new SqliteGoalEvidenceRepository(fixture.database));
      await results.read({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, resultId,
        receipt: { turnId: "synthesis-1", toolCallId: "read-day-result" } });
      await ctx.inbox.completeInput(String(first), "synthesis-1", {
        outcome: "RESULT_SYNTHESIZED", completionSummary: "First answer", committedByTool: true,
        synthesisState: { version: 1, claims: [{ statement: "Work completed under the day constraint", requirementIds: ["day"], resultIds: [resultId] }], unresolved: [], conflicts: [] },
      });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_current_goal_outcomes").get())?.n).toBe(1);
      const text = "Use a different delivery format.";
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", text));
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_current_goal_outcomes").get())?.n).toBe(0);
      await ctx.requirements.readSource({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, sourceRevision: 2, offset: 0 });
      await ctx.requirements.update({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, expectedRevision: 1, processedSourceRevision: 2, retirements: [],
        upserts: [{ id: "format", text, kind: "DELIVERABLE", mandatory: true, scope: "GLOBAL", source: { sourceRevision: 2, start: 0, end: text.length } }] });
      const queued = fixture.database.transaction(db => db.prepare("SELECT input_id, status FROM joi_inbox_messages WHERE goal_input_id = 'goal' AND result_revision = 1 AND requirements_revision = 2").get());
      expect(queued).toMatchObject({ input_id: "joi_result_input:goal:goal:r1:q2", status: "PENDING" });
      await expect(ctx.inbox.createTurn({ inputId: String(first), turnId: "stale-synthesis", sessionId: "synth", workbenchId: ctx.wb.workbenchId, createdAt: fixture.clock.now().toISOString() })).rejects.toMatchObject({code:"joi_turn_fenced"});
      expect(fixture.database.transaction(db => db.prepare("SELECT requirements_revision, completion_summary FROM joi_goal_outcomes WHERE input_id = 'goal'").get()))
        .toMatchObject({ requirements_revision: 1, completion_summary: "First answer" });
    } finally { await fixture.close(); }
  });

  it("retires a superseded synthesis input so only the current requirements run", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const ctx = await setup(fixture);
      await delivery(fixture, () => undefined).handle(ctx.claim);
      const event = fixture.database.transaction(db => db.prepare("SELECT e.event_id, r.result_id FROM partner_result_events e JOIN work_results r ON r.run_id = e.run_id LIMIT 1").get());
      const first = await ctx.inbox.enqueuePartnerResult({ workbenchId: ctx.wb.workbenchId, workId: ctx.workId, eventId: String(event?.event_id), status: "COMPLETED", resultId: String(event?.result_id), summary: "Done" });
      expect(first).toContain(":r1:q1");
      const text = "Use a different delivery format.";
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", text));
      await ctx.requirements.readSource({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, sourceRevision: 2, offset: 0 });
      await ctx.requirements.update({ goalInputId: "goal", workbenchId: ctx.wb.workbenchId, expectedRevision: 1, processedSourceRevision: 2, retirements: [],
        upserts: [{ id: "format", text, kind: "DELIVERABLE", mandatory: true, scope: "GLOBAL", source: { sourceRevision: 2, start: 0, end: text.length } }] });
      // The superseded input carries requirements the goal no longer runs under. Left PENDING, the
      // scheduler picks it up and runs a second synthesis against the stale contract.
      const superseded = fixture.database.transaction(db => db.prepare("SELECT status FROM joi_inbox_messages WHERE input_id = ?").get(String(first))) as { status?: unknown } | undefined;
      expect(superseded?.status).not.toBe("PENDING");
      const current = fixture.database.transaction(db => db.prepare("SELECT status FROM joi_inbox_messages WHERE input_id = ?").get("joi_result_input:goal:goal:r1:q2")) as { status?: unknown } | undefined;
      expect(current?.status).toBe("PENDING");
    } finally { await fixture.close(); }
  });
});
