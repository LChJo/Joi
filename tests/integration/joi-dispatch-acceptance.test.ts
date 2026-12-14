import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import { WorkOrchestrationService } from "../../src/main/application/work/work-orchestration-service.js";
import type { JoiReasoningSessionSnapshot } from "../../src/main/application/ports/primary-reasoning-runtime.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { SqliteWorkPlanRepository } from "../../src/main/infrastructure/persistence/sqlite-work-plan-repository.js";
import { createJoiReasoningTools } from "../../src/main/infrastructure/pi/joi-reasoning-tools.js";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

describe("dispatch parameter recovery through the Pi SDK", () => {
  it.each([["corrected", "source"], ["exhausted", "source"], ["corrected", "missing"], ["repeated", "missing"], ["corrected", "empty"], ["repeated", "empty"], ["corrected", "partner-id"], ["repeated", "partner-id"], ["create", "partner-id"], ["template-exhausted", "partner-id"], ["exhausted", "partner-id"], ["corrected", "access"], ["repeated", "access"]] as const)("converges a %s %s dispatch without replaying the goal", async (scenario, checks) => {
    const fixture = await createRuntimeFixture();
    try {
      const creating = scenario === "create" || scenario === "template-exhausted";
      const workbench = await fixture.workbenchRegistry.create({ name: "Evidence", personaSummary: "Careful", projectLabel: "Test", scopeSummary: "Test" });
      const partner = await fixture.partners.add({ capabilities: ["read"], displayName: "Reader", kind: "local-pi", skills: [], tools: checks === "access" ? ["read","bash"] : ["read"] });
      if (creating) await fixture.partners.disable(partner.partnerId);
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const harness = new SqliteJoiHarnessRepository(fixture.database);
      const now = fixture.clock.now().toISOString();
      await inbox.create({ inputId: "goal-acceptance", idempotencyKey: "goal-acceptance", body: "Read references and return evidence.",
        workbenchId: workbench.workbenchId, status: "PENDING", createdAt: now, updatedAt: now });
      if (checks === "source") {
        fixture.clock.advance(60_000);
        fixture.database.transaction(db => {
          db.prepare("INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES ('goal-acceptance',1,1,?)").run(now);
          db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,disposition,completion_summary,completed_at,updated_at)
            VALUES ('goal-acceptance',1,'COMPLETED','Previous result',?,?)`).run(now,now);
          db.prepare("UPDATE joi_inbox_messages SET reopened_at=? WHERE input_id='goal-acceptance'").run(fixture.clock.now().toISOString());
        });
      }
      const work = new WorkOrchestrationService({ clock: fixture.clock, ids: fixture.ids, partners: fixture.partners,
        repository: new SqliteWorkPlanRepository(fixture.database), policy: { evaluate: () => Promise.resolve({ allowed: true }) } });
      const request = { executionNeeds: checks === "access" ? ["SHELL"] : [], accessMode: "READ", key: "read", partnerId: partner.partnerId, title: "Read references", instructions: "Return evidence from references.",
        ...(checks === "access" ? { acceptanceChecks: [{ kind: "BODY_PRESENT" }] } : checks === "empty" ? { acceptanceChecks: [] } : {}) };
      const valid = { ...request, ...(checks === "access" ? { accessMode: "WRITE" } : {}), acceptanceChecks: [{ kind: "BODY_PRESENT" }] };
      const failureCode = checks === "access" ? "work_execution_access_conflict" : "work_acceptance_checks_required";
      const invalid = checks === "source" ? { ...valid, replyActionSources: [{ sourceRevision: 2, start: 0, end: 4 }] }
        : checks === "partner-id" ? { ...valid, partnerId: `${partner.partnerId}d` } : request;
      const plan = (candidate: typeof request | typeof valid) => checks === "partner-id" && !creating
        ? [{ ...valid, key: "known" }, candidate] : [candidate];
      const expectedWorkCount = checks === "partner-id" ? 2 : 1;
      const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
      const faux = fauxProvider({ provider: `dispatch-acceptance-${scenario}` });
      let requests = 0;
      faux.setResponses([
        call("harness_name_destination", { destination: "Return reference evidence" }),
        call("harness_note_fog", { note: "Read references before selecting a date range." }),
        call("work_dispatch", { work: plan(invalid) }),
        ...(checks === "source" ? [fauxAssistantMessage([fauxText("Planning only.")])] : []),
        ...(checks === "partner-id" ? [call("partner_list_available", {})] : []),
        scenario === "corrected" ? fauxAssistantMessage([
          fauxToolCall("work_dispatch", { work: plan(valid) }),
          fauxToolCall("work_dispatch", { work: [{ ...valid, key: "unreached" }] }),
        ], { stopReason: "toolUse" }) : checks === "source" ? fauxAssistantMessage([fauxText("Still planning.")]) : call("work_dispatch", { work: plan(invalid) }),
        ...(scenario === "exhausted" ? [call("work_dispatch", { work: plan(invalid) })] : []),
        ...(creating ? [call("partner_create", {
          displayName: "Reviewer", description: "Review evidence", prompt: "Only for this project: read D:\\example\\reference.md.", tools: ["read"],
        }), call("partner_create", {
          displayName: "Reviewer", description: "Review evidence", prompt: scenario === "template-exhausted" ? "Only for this project." : "Verify the evidence and return findings.", tools: ["read"],
        })] : []),
        ...(scenario === "repeated" && checks === "partner-id" ? [call("work_dispatch", { work: plan(valid) })] : []),
        fauxAssistantMessage([fauxText("Queued.")]),
      ].map((response, index, responses) => context => {
        requests++;
        if (checks === "partner-id" && index === 3) {
          const rejected = context.messages.at(-1);
          if (rejected?.role !== "toolResult") throw new Error("Missing dispatch rejection");
          const content = rejected.content.find(item => item.type === "text");
          expect(JSON.parse(content?.text ?? "{}")).toMatchObject({
            status: "RETRY_REQUIRED", workKey: "read",
            candidates: creating ? [] : [{ partnerId: partner.partnerId }],
          });
        }
        if (creating && index === responses.length - 2) {
          const rejected = context.messages.at(-1);
          if (rejected?.role !== "toolResult" || rejected.toolName !== "partner_create") throw new Error("Missing template rejection");
          expect(JSON.parse(rejected.content.find(item => item.type === "text")?.text ?? "{}")).toMatchObject({
            status: "RETRY_REQUIRED", reasonCode: "partner_template_work_specific",
          });
        }
        if (scenario === "create" && index === responses.length - 1) {
          const result = context.messages.at(-1);
          if (result?.role !== "toolResult" || result.toolName !== "partner_create") throw new Error("Missing partner creation result");
          const content = result.content.find(item => item.type === "text");
          const created = JSON.parse(content?.text ?? "{}") as { partnerId: string };
          return call("work_dispatch", { work: [{ ...valid, partnerId: created.partnerId }] });
        }
        return response;
      }));
      const models = createModels(); models.setProvider(faux.provider);
      const snapshots = new Map<string, JoiReasoningSessionSnapshot>();
      const runtime = new PiReasoningRuntime({ model: faux.getModel(), models, thinkingLevel: "off",
        sessionStore: { load: id => Promise.resolve(snapshots.get(id) ?? null),
          save: next => { snapshots.set(next.sessionId, structuredClone(next)); return Promise.resolve(); } },
        tools: turn => createJoiReasoningTools({
          workbenchId: workbench.workbenchId, inputId: turn.inputId, turnId: turn.turnId,
          work, harness, partners: fixture.partners, instances: fixture.instances, memory: fixture.memory,
          workbenches: fixture.workbenches, workbenchWorkspaces: fixture.workbenchWorkspaces,
          directoryPicker: () => Promise.resolve(null), skills: fixture.skills,
          models: { list: () => Promise.resolve([]) },
          results: { read: ({ resultId }) => Promise.resolve({ resultId, content: "unused" }) },
          workbenchChanges: { suggestArchive: () => Promise.reject(new Error("unused")), suggestMerge: () => Promise.reject(new Error("unused")) },
          clarifications: inbox,
        }),
      });
      const complete = vi.spyOn(inbox, "completeInput");
      const coordinator = new JoiCoordinator({ clock: fixture.clock, ids: fixture.ids, runtime, workbenches: fixture.workbenches,
        store: {
          hasCommittedDispatch: (turnId, planId) => inbox.hasCommittedDispatch(turnId, planId),
          loadInput: id => inbox.loadInput(id),
          createTurn: turn => inbox.createTurn({ inputId: turn.inputId, turnId: turn.turnId, workbenchId: turn.workbenchId,
            sessionId: turn.sessionId, createdAt: turn.createdAt }),
          recordTurnProgress: (id, progress) => inbox.recordTurnProgress(id, progress),
          completeInput: (id, turnId, completion) => inbox.completeInput(id, turnId, completion),
          failTurn: (...args) => inbox.failTurn(...args),
          requireClarification: (id, reason, prompt) => inbox.requireClarification(id, reason, prompt),
        },
        router: { decide: () => Promise.reject(new Error("bound goal")) },
        sources: { selectInitial: turnId => Promise.resolve({ turnId, modelId: "fake", modelRevisionId: "fake", sourceId: "fake", sourceRevisionId: "fake" }) },
      });
      const counts = () => fixture.database.transaction(connection => ({
        work: (connection.prepare("SELECT COUNT(*) AS n FROM work_items WHERE input_id = 'goal-acceptance'").get() as { n: number }).n,
        dispatch: (connection.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind = 'partner.dispatch'").get() as { n: number }).n,
        fog: (connection.prepare("SELECT COUNT(*) AS n FROM joi_harness_fog WHERE goal_input_id = 'goal-acceptance'").get() as { n: number }).n,
      }));

      if (checks === "source") {
        if (scenario === "corrected") {
          await coordinator.handle("goal-acceptance");
          expect(complete).toHaveBeenCalledOnce();
          expect(counts()).toEqual({ work: 1, dispatch: 1, fog: 1 });
        } else {
          await expect(coordinator.handle("goal-acceptance")).rejects.toMatchObject({ code: "goal_requirements_source_invalid" });
          expect(complete).not.toHaveBeenCalled();
          expect(counts()).toEqual({ work: 0, dispatch: 0, fog: 1 });
        }
        expect(requests).toBe(5);
        const plans = fixture.database.transaction(db => db.prepare("SELECT turn_id,dispatch_plan_id FROM dispatch_plans").all());
        expect(plans).toHaveLength(scenario === "corrected" ? 1 : 0);
        for (const plan of plans) {
          expect(await inbox.hasCommittedDispatch(String(plan.turn_id))).toBe(true);
          expect(await inbox.hasCommittedDispatch("other-turn", String(plan.dispatch_plan_id))).toBe(false);
          expect(await inbox.hasCommittedDispatch(String(plan.turn_id), "other-plan")).toBe(false);
        }
      } else if (scenario === "corrected") {
        await coordinator.handle("goal-acceptance");
        expect(requests).toBe(checks === "partner-id" ? 5 : 4);
        expect(counts()).toEqual({ work: expectedWorkCount, dispatch: expectedWorkCount, fog: 1 });
        expect((await inbox.list()).find(row => row.inputId === "goal-acceptance")?.failureReasonCode).toBeUndefined();
      } else if (scenario === "exhausted") {
        await expect(coordinator.handle("goal-acceptance")).rejects.toMatchObject({ code: "partner_not_found" });
        expect(counts()).toEqual({ work: 0, dispatch: 0, fog: 1 });
        expect((await fixture.joiHomeFeed.load()).goals.find(goal => goal.goalId === "goal-acceptance"))
          .toMatchObject({ status: "FAILED", failure: { reasonCode: "partner_not_found" } });
      } else if (scenario === "template-exhausted") {
        await expect(coordinator.handle("goal-acceptance")).rejects.toMatchObject({ code: "partner_template_work_specific" });
        expect(requests).toBe(7);
        expect((await fixture.partners.list()).filter(item => item.createdBy === "joi")).toEqual([]);
        expect(counts()).toEqual({ work: 0, dispatch: 0, fog: 1 });
        expect((await fixture.joiHomeFeed.load()).goals.find(goal => goal.goalId === "goal-acceptance"))
          .toMatchObject({ status: "FAILED", failure: { reasonCode: "partner_template_work_specific" } });
      } else if (scenario === "create") {
        await coordinator.handle("goal-acceptance");
        const partners = await fixture.partners.list();
        expect(partners.filter(item => item.status === "ACTIVE")).toEqual([
          expect.objectContaining({ displayName: "Reviewer", createdBy: "joi" }),
        ]);
        expect(partners.filter(item => item.createdBy === "joi")).toHaveLength(1);
        const reviewer = partners.find(item => item.createdBy === "joi");
        if (reviewer === undefined) throw new Error("Missing Reviewer");
        expect(await fixture.partners.revealPrompt(reviewer.partnerId)).toEqual({ prompt: "Verify the evidence and return findings." });
        expect(counts()).toEqual({ work: 1, dispatch: 1, fog: 1 });
        expect(await inbox.loadInput("goal-acceptance")).toMatchObject({ status: "CONSUMED" });
      } else if (checks === "partner-id") {
        await expect(coordinator.handle("goal-acceptance")).resolves.toBeUndefined();
        expect(requests).toBe(6);
        expect(counts()).toEqual({ work: 2, dispatch: 2, fog: 1 });
        expect(await inbox.loadInput("goal-acceptance")).toMatchObject({ status: "CONSUMED" });
      } else {
        await expect(coordinator.handle("goal-acceptance")).rejects.toMatchObject({ code: failureCode });
        expect(requests).toBe(4);
        expect(counts()).toEqual({ work: 0, dispatch: 0, fog: 1 });
        expect(await inbox.loadInput("goal-acceptance")).toMatchObject({ status: "CONSUMED" });
        expect((await fixture.joiHomeFeed.load()).goals.find(goal => goal.goalId === "goal-acceptance"))
          .toMatchObject({ status: "FAILED", failure: { attempts: 1, executionStarted: false, reasonCode: failureCode } });

        expect(await inbox.retry("goal-acceptance", {})).toMatchObject({ status: "PENDING" });
        faux.setResponses([call("work_dispatch", { work: [request] }), call("work_dispatch", { work: [valid] }), fauxAssistantMessage([fauxText("Queued.")])]);
        await coordinator.handle("goal-acceptance");
        expect(counts()).toEqual({ work: 1, dispatch: 1, fog: 1 });
        expect(await inbox.retry("goal-acceptance", {})).toBeNull();
      }
    } finally {
      await fixture.close();
    }
  });
});
