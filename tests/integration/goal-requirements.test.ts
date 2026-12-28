import { createRuntimeFixture } from "../support/runtime-fixture.js";
import { SqliteJoiLeaderStore } from "../../src/main/infrastructure/persistence/sqlite-joi-leader-store.js";
import { JoiInboxService } from "../../src/main/application/joi/joi-inbox-service.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { appendGoalRequirementSource, SqliteGoalRequirementsRepository } from "../../src/main/infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { Type } from "typebox";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall, getCurrentSystemPrompt } from "@joi-pi/pi-ai";
import { JoiCoordinator } from "../../src/main/application/joi/joi-coordinator.js";
import { PiReasoningRuntime } from "../../src/main/infrastructure/pi/pi-reasoning-runtime.js";
import { withGoalRequirementsTools } from "../../src/main/infrastructure/pi/joi-requirements-tools.js";
import type { JoiReasoningSessionSnapshot } from "../../src/main/application/ports/primary-reasoning-runtime.js";

import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { SqliteDesktopChat } from "../../src/main/infrastructure/persistence/sqlite-desktop-chat.js";

describe("goal reply history", () => {
  it("RUN-02 recovers an invalid citation without replacing a ready contract or replaying a command", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "Plan", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      const scope = { goalInputId: "goal", workbenchId: wb.workbenchId };
      const now = fixture.clock.now().toISOString();
      await inbox.create({ inputId: "goal", idempotencyKey: "goal", body: "Check Check", status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      await store.ensure(scope);
      await store.readSource({ ...scope, sourceRevision: 1, offset: 0 });
      const item = { id: "check", kind: "OBJECTIVE" as const, scope: "GLOBAL" as const, mandatory: true, text: "Check", source: { sourceRevision: 1, start: 0, end: 5 } };
      await store.update({ ...scope, expectedRevision: 0, processedSourceRevision: 1, upserts: [item], retirements: [] });
      await inbox.createTurn({ inputId: "goal", turnId: "plan", sessionId: "session", workbenchId: wb.workbenchId, createdAt: now, requirementsRevision: 1 });
      const update = withGoalRequirementsTools([], { ...scope, requirements: store, turnId: "plan",
        work: { listForGoal: () => Promise.resolve([]), readBrief: () => Promise.resolve(null), refreshBrief: () => Promise.resolve() },
      }).find(tool => tool.name === "goal_update_requirements");
      if (!update) throw new Error("Missing update tool");
      const args = { expectedRevision: 1, processedSourceRevision: 1, retirements: [],
        upserts: [{ ...item, source: { sourceRevision: 1, quote: "not a citation" } }] };
      const reply = await update.execute("invalid", args);
      const first = reply.content[0];
      if (first?.type !== "text") throw new Error("Missing correction");
      expect(JSON.parse(first.text)).toMatchObject({ status: "RETRY_REQUIRED", reasonCode: "goal_requirements_source_invalid",
        correction: { kind: "CHECK_SOURCE", issue: "QUOTE_MISMATCH", requirementsRevision: 1, canReuseCurrent: true } });
      expect(first.text).not.toContain("not a citation");
      const duplicate = await update.execute("again", { ...args, upserts: [{ ...item, source: { sourceRevision: 1, quote: "Check" } }] });
      expect(duplicate).toMatchObject({ terminate: true });
      const last = duplicate.content[0];
      if (last?.type !== "text") throw new Error("Missing correction");
      expect(JSON.parse(last.text)).toMatchObject({ status: "FAILED", correction: { issue: "AMBIGUOUS_QUOTE" } });
      expect(await store.resolveSource({ ...scope, sourceRevision: 1, quote: "Check", start: 6 })).toMatchObject({ start: 6, end: 11 });
      expect((await store.load("goal", wb.workbenchId))?.requirements).toEqual([item]);
    } finally { await fixture.close(); }
  });
  it.each([false, true])("moves a confirmed history entry without replaying it (closed=%s)", async closed => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "History", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      const scope = { goalInputId: "goal", workbenchId: wb.workbenchId };
      const now = fixture.clock.now().toISOString();
      await inbox.create({ inputId: "goal", idempotencyKey: "goal", body: "Final table", status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      await store.ensure(scope);
      const item = { id: "report", kind: "DELIVERABLE" as const, scope: "GLOBAL" as const, mandatory: true, text: "Final table", source: { sourceRevision: 1, start: 0, end: 11 } };
      await store.readSource({ ...scope, sourceRevision: 1, offset: 0 });
      await store.update({ ...scope, expectedRevision: 0, processedSourceRevision: 1, upserts: [item], retirements: [] });
      fixture.database.transaction(db => appendGoalRequirementSource(db, "goal", "Close these cases"));
      await store.readSource({ ...scope, sourceRevision: 2, offset: 0 });
      await store.update({ ...scope, expectedRevision: 1, processedSourceRevision: 2, upserts: [{ ...item, id: "batch", text: "Close these cases", source: { ...item.source, sourceRevision: 2 } }], retirements: [] });
      if (closed) fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED',canceled_at=? WHERE input_id='goal'").run(now));
      await inbox.moveReplyToExecution("goal", 1);
      await inbox.moveReplyToExecution("goal", 1);
      expect(await inbox.readDisplayText("goal")).toBe("Final table");
      expect(await feed.loadGoalDetail("goal", { view: "summary" })).toMatchObject({ replyHistory: [{ sequence: 1, text: "Close these cases", placement: "EXECUTION" }] });
      expect((await store.load("goal"))?.revision).toBe(closed ? 2 : 3);
      if (closed) {
        expect(fixture.database.transaction(db => db.prepare("SELECT count(*) AS n FROM joi_turns").get()?.n)).toBe(0);
        await store.ensure(scope);
        expect((await store.load("goal"))?.revision).toBe(2);
        expect(await inbox.retry("goal", { text: "Continue the report" })).not.toBeNull();
        await store.ensure(scope);
      }
      expect((await store.load("goal"))?.requirements.map(r => r.id)).toEqual(["report"]);
      expect(fixture.database.transaction(db => db.prepare("SELECT json_array_length(requirements_json) AS n FROM joi_goal_requirement_snapshots WHERE goal_input_id='goal' AND revision=2").get()?.n)).toBe(2);
    } finally { await fixture.close(); }
  });
  it("processes a one-off once and numbers only substantive model summaries across corrections and retries", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "History", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      const scope = { goalInputId: "goal", workbenchId: wb.workbenchId };
      const now = fixture.clock.now().toISOString();
      await inbox.create({ inputId: "goal", idempotencyKey: "goal", body: "审查变更", status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      await store.ensure(scope);
      const read = (sourceRevision: number) => store.readSource({ ...scope, sourceRevision, offset: 0 });
      const rule = (id: string, text: string, sourceRevision: number) => ({ id, text, kind: "CONSTRAINT" as const, scope: "GLOBAL" as const,
        mandatory: true, source: { sourceRevision, start: 0, end: 2 } });
      await read(1);
      await store.update({ ...scope, expectedRevision: 0, processedSourceRevision: 1, upserts: [rule("scope","审查变更",1)], retirements: [] });
      const reply = async (text: string, revision: number) => {
        fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id='goal'").run());
        await inbox.retry("goal", { text, requestId: "reply-" + String(revision) });
        expect((await read(revision)).text).toBe(text);
        expect(await inbox.readDisplayText("goal")).not.toContain(text);
      };
      await reply("请你接着查一下这次的结果",2);
      await inbox.createTurn({ inputId:"goal", workbenchId:wb.workbenchId, sessionId:"s", turnId:"once", createdAt:now });
      await store.update({ ...scope, turnId:"once", expectedRevision:1, processedSourceRevision:2, upserts:[], retirements:[] });
      expect((await inbox.loadInput("goal"))?.pendingReplySources).toEqual([2]);
      await inbox.failTurn("goal","once");
      const retried = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      expect((await retried.loadInput("goal"))?.pendingReplySources).toEqual([2]);
      expect((await read(2)).text).toContain("接着查一下");
      await retried.createTurn({ inputId:"goal", workbenchId:wb.workbenchId, sessionId:"s", turnId:"retry-once", createdAt:now });
      await store.checkpointTurn("goal","retry-once",1);
      await retried.completeInput("goal","retry-once",{ outcome:"DIRECT_ANSWER", committedByTool:true, completionSummary:"已检查" });
      expect((await read(2)).text).toBe("");
      expect((await inbox.loadInput("goal"))?.continuationPrompt).not.toContain("这次的结果");
      const chat = new SqliteDesktopChat(fixture.database);
      const once = "请你接着查一下这次的结果";
      expect(chat.task("goal").continuations).toMatchObject([{ id: "2", text: once }]);
      await retried.retry("goal", { text: once, requestId: "reply-2" });
      await expect(retried.retry("goal", { text: "不同指令", requestId: "reply-2" })).rejects.toMatchObject({ code: "chat_request_conflict" });
      expect((await retried.loadInput("goal"))?.pendingReplySources).toBeUndefined();
      const mixedReply = "每次提交前做单测；本次再检查结果";
      await reply(mixedReply,3);
      await inbox.createTurn({ inputId:"goal", workbenchId:wb.workbenchId, sessionId:"s", turnId:"mixed", createdAt:now });
      await store.update({ ...scope, turnId:"mixed", expectedRevision:1, processedSourceRevision:3, upserts:[rule("check","提交前运行单测",3)], retirements:[] });
      await inbox.failTurn("goal","mixed");
      expect((await retried.loadInput("goal"))?.pendingReplySources).toEqual([3]);
      expect((await read(3)).text).toBe(mixedReply);
      await retried.createTurn({ inputId:"goal", workbenchId:wb.workbenchId, sessionId:"s", turnId:"retry-mixed", createdAt:now });
      await store.checkpointTurn("goal","retry-mixed",2);
      await retried.completeInput("goal","retry-mixed",{ outcome:"DIRECT_ANSWER", committedByTool:true, completionSummary:"已检查" });
      expect((await retried.loadInput("goal"))?.pendingReplySources).toBeUndefined();
      expect((await read(3)).text).toBe(mixedReply);
      expect((await retried.loadInput("goal"))?.continuationPrompt).not.toContain(mixedReply);
      await reply("改一下，上面说的单测现在要求全量测试",4);
      await store.update({ ...scope, expectedRevision:2, processedSourceRevision:4, upserts:[{ ...rule("check","提交前运行全量测试",4), explicitUserCorrection:true }], retirements:[] });
      await reply("以后要吸取教训，先核对编号再评论",5);
      await store.update({ ...scope, expectedRevision:3, processedSourceRevision:5, upserts:[{ ...rule("lesson","评论前核对编号",5), historyKind:"LESSON" }], retirements:[] });
      await reply("再提醒一次，评论前先核对编号",6);
      await store.update({ ...scope, expectedRevision:4, processedSourceRevision:6, upserts:[rule("repeat","评论前核对编号",6)], retirements:[] });
      const history = ["补充1：提交前运行单测","修订2：提交前运行全量测试","教训3：评论前核对编号"];
      const display = ["审查变更",history.join("\n")].join("\n\n");
      expect(await inbox.readDisplayText("goal")).toBe(display);
      expect((await feed.loadGoalDetail("goal", {view:"summary"}))?.fullTitle).toBe(display);
      expect((await feed.load(fixture.clock.now())).goals[0]).toMatchObject({title:"审查变更",requirementHistory:history});
      expect((await store.load("goal"))?.requirements.map(r => r.text)).toEqual(["审查变更","提交前运行全量测试","评论前核对编号"]);
      const rounds = chat.task("goal").continuations;
      expect(rounds).toMatchObject([
        { id: "2", text: once },
        { id: "3", text: mixedReply, requirements: [{ sequence: 1, kind: "ADDITION", placement: "REQUIREMENT", text: "提交前运行单测" }] },
        { id: "4", requirements: [{ sequence: 2, kind: "REVISION" }] },
        { id: "5", requirements: [{ sequence: 3, kind: "LESSON" }] },
        { id: "6" },
      ]);
      expect(rounds?.[0]?.requirements).toBeUndefined();
      expect(rounds?.[4]?.requirements).toBeUndefined();
      await inbox.moveReplyToExecution("goal", 2);
      expect(chat.task("goal", 3)).toMatchObject({ hasEarlier: true, continuations: [
        { id: "4", requirements: [{ sequence: 2, placement: "EXECUTION" }] },
        { id: "5", requirements: [{ sequence: 3, placement: "REQUIREMENT" }] },
        { id: "6" },
      ] });
    } finally { await fixture.close(); }
  });
});

describe("effective goal requirements", () => {
  it("AC-46/53 credits only the full initial prompt of its live turn, without accepting any requirement", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "Lookup", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      const now = fixture.clock.now().toISOString();
      for (const [id, body] of [["short", "检查我的飞书待办"], ["long", "A".repeat(4001)], ["changed", "检查待办"]] as const) {
        const scope = { goalInputId: id, workbenchId: wb.workbenchId };
        await inbox.create({ inputId: id, idempotencyKey: id, body, status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
        await store.ensure(scope);
        fixture.database.transaction(db => {
          db.prepare("INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES (?,?,?,?,'RUNNING',?,?)")
            .run(id, id, wb.workbenchId, id, now, now);
          if (id === "changed") appendGoalRequirementSource(db, id, "补充要求", "USER");
        });
        const present = (text: string, turnId: string = id) => store.presentInitialSource({ ...scope, turnId, text });
        expect(await present(body.slice(1))).toBe(false);
        expect(await present(body, "other")).toBe(false);
        expect((await store.load(id))?.nextUnreadSource?.offset).toBe(0);
        expect(await present(body)).toBe(id === "short");
        const current = await store.load(id);
        expect(current).toMatchObject({ status: "DIRTY", revision: 0, processedSourceRevision: 0, requirements: [] });
        if (id !== "short") {
          expect(current?.nextUnreadSource?.offset).toBe(0);
          continue;
        }
        expect(current?.nextUnreadSource).toBeUndefined();
        await expect(store.assertReady(id, 0)).rejects.toMatchObject({ code: "goal_requirements_pending" });
        const source = await store.resolveSource({ ...scope, sourceRevision: 1, quote: body });
        const ready = await store.update({ ...scope, turnId: id, expectedRevision: 0, processedSourceRevision: 1, retirements: [],
          upserts: [{ id: "items", kind: "DELIVERABLE", mandatory: true, scope: "GLOBAL", acceptanceReview: "SYNTHESIS", text: body, source }] });
        expect(ready).toMatchObject({ status: "READY", revision: 1 });
        expect(await present(body)).toBe(false);
      }
    } finally { await fixture.close(); }
  });

  it("does not reactivate delayed extraction of a previous occurrence's temporary correction", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "Weekly", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      const durable = "Write a weekly report.";
      const expired = "Correct edition 11's date this time.";
      const current = "For this edition, verify the new date.";
      const now = fixture.clock.now().toISOString();
      await inbox.create({ inputId: "goal", idempotencyKey: "goal", body: `${durable} ${expired}`, status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      await store.ensure({ goalInputId: "goal", workbenchId: wb.workbenchId });
      expect((await store.ensure({ goalInputId: "goal", workbenchId: wb.workbenchId, executionKey: "next-occurrence", executionPrompt: current })).latestRoutineSourceRevision).toBe(2);
      for (const sourceRevision of [1, 2]) await store.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision, offset: 0 });
      const saved = await store.update({ goalInputId: "goal", workbenchId: wb.workbenchId, expectedRevision: 0, processedSourceRevision: 2, retirements: [], upserts: [
        { id: "report", kind: "OBJECTIVE", text: durable, mandatory: true, scope: "GLOBAL", source: { sourceRevision: 1, start: 0, end: durable.length } },
        { id: "old-date", kind: "CONSTRAINT", text: expired, mandatory: true, scope: "GLOBAL", lifetime: "EXECUTION", source: { sourceRevision: 1, start: durable.length + 1, end: durable.length + 1 + expired.length } },
        { id: "new-date", kind: "CONSTRAINT", text: current, mandatory: true, scope: "GLOBAL", lifetime: "EXECUTION", source: { sourceRevision: 2, start: 0, end: current.length } },
      ] });
      expect(saved.status).toBe("READY");
      expect(saved.requirements.map(requirement => requirement.id)).toEqual(["report", "new-date"]);
      expect((await store.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 })).text).toContain(expired);
    } finally { await fixture.close(); }
  });

  it("repairs an explicitly occurrence-limited historical requirement from its original source without changing durable rules", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "Weekly", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      const durable = "Write a weekly report.";
      const correction = "Fix edition 11 only.";
      const prefix = `${durable} ${"x".repeat(3990 - durable.length - 2)} `;
      const now = fixture.clock.now().toISOString();
      await inbox.create({ inputId: "goal", idempotencyKey: "goal", body: `${prefix}${correction}`, status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      await store.ensure({ goalInputId: "goal", workbenchId: wb.workbenchId });
      await store.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 });
      await store.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 4000 });
      const ruleSource = { sourceRevision: 1, start: 0, end: durable.length };
      const correctionSource = { sourceRevision: 1, start: prefix.length, end: prefix.length + correction.length };
      const initial = await store.update({ goalInputId: "goal", workbenchId: wb.workbenchId, expectedRevision: 0, processedSourceRevision: 1, retirements: [], upserts: [
        { id: "report", kind: "OBJECTIVE", text: durable, mandatory: true, scope: "GLOBAL", source: ruleSource },
        { id: "old-date", kind: "CONSTRAINT", text: correction, mandatory: true, scope: "GLOBAL", source: correctionSource },
      ] });
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES ('prior-turn','goal',?,'prior-session','RUNNING',?,?)`).run(wb.workbenchId, now, now);
      });
      for (const offset of [0, 4000]) await store.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 1, offset, turnId: "prior-turn" });
      fixture.database.transaction(db => db.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='prior-turn'").run());
      const repair = { goalInputId: "goal", workbenchId: wb.workbenchId, expectedRevision: 1, processedSourceRevision: 1, upserts: [], retirements: [],
        expiredExecutionRepairs: [{ id: "old-date", source: correctionSource, explicitOccurrenceScope: true as const }] };
      await expect(store.update(repair)).rejects.toMatchObject({ code: "goal_requirements_source_invalid" });
      await store.ensure({ goalInputId: "goal", workbenchId: wb.workbenchId, executionKey: "next-occurrence", executionPrompt: "Repeat weekly." });
      await store.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 2, offset: 0 });
      const current = { ...repair, processedSourceRevision: 2 };
      await expect(store.update({ ...current, expiredExecutionRepairs: [{ id: "old-date", source: ruleSource, explicitOccurrenceScope: true }] })).rejects.toMatchObject({ code: "goal_requirements_source_invalid" });
      await expect(store.update({ ...current, expiredExecutionRepairs: [{ id: "old-date", source: correctionSource, explicitOccurrenceScope: false }] })).rejects.toMatchObject({ code: "goal_requirements_source_invalid" });
      await inbox.createTurn({ inputId: "goal", turnId: "test-turn", sessionId: "test-session", workbenchId: wb.workbenchId, createdAt: now, requirementsRevision: 1 });
      await expect(store.update({ ...current, turnId: "prior-turn" })).rejects.toMatchObject({ code: "goal_requirements_scope_invalid" });
      const tools = withGoalRequirementsTools([], { requirements: store, goalInputId: "goal", workbenchId: wb.workbenchId, turnId: "test-turn",
        work: { listForGoal: () => Promise.resolve([]), readBrief: () => Promise.resolve(null), refreshBrief: () => Promise.resolve() },
      });
      const tool = tools.find(candidate => candidate.name === "goal_update_requirements");
      const read = tools.find(candidate => candidate.name === "goal_read_inputs");
      if (tool === undefined || read === undefined) throw new Error("Missing requirements tool");
      const args = { expectedRevision: 1, processedSourceRevision: 2, upserts: [], retirements: [],
        expiredExecutionRepairs: [{ id: "old-date", source: { sourceRevision: 1, quote: correction }, explicitOccurrenceScope: true }] };
      const rejected = await tool.execute("repair-without-reread", args);
      const rejection = rejected.content[0];
      if (rejection?.type !== "text") throw new Error("Missing rejection receipt");
      expect(rejection.text).toContain("goal_requirements_repair_source_unread");
      expect((await store.load("goal", wb.workbenchId))?.revision).toBe(1);
      await read.execute("read-prefix", { sourceRevision: 1, offset: 0 });
      const partial = { ...current, turnId: "test-turn" };
      await expect(store.update(partial)).rejects.toMatchObject({ code: "goal_requirements_repair_source_unread" });
      await read.execute("read-suffix", { sourceRevision: 1, offset: 4000 });
      const receipt = await tool.execute("repair", args);
      const content = receipt.content[0];
      if (content?.type !== "text") throw new Error("Missing requirements receipt");
      expect(content.text).toContain('"revision":2');
      const saved = await store.load("goal", wb.workbenchId);
      expect(saved?.requirements.map(requirement => requirement.id)).toEqual(["report"]);
      expect(fixture.database.transaction(db => db.prepare("SELECT requirements_json FROM joi_goal_requirement_snapshots WHERE goal_input_id='goal' AND revision=1").get())?.requirements_json).toBe(JSON.stringify(initial.requirements));
      expect(fixture.database.transaction(db => db.prepare(`SELECT turn_id,requirements_revision,source_revision,start_offset,end_offset FROM joi_goal_requirement_scope_repairs WHERE goal_input_id='goal' AND requirement_id='old-date'`).get())).toEqual({
        turn_id: "test-turn", requirements_revision: 2, source_revision: 1, start_offset: correctionSource.start, end_offset: correctionSource.end,
      });
    } finally { await fixture.close(); }
  });

  it("extracts and refreshes requirements through real Pi tool calls and keeps full contracts out of persisted tool receipts", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const rule = "Only reply to the current day's conversations.";
      const body = `${"x".repeat(6000)}${rule}${"y".repeat(6000)}`;
      await inbox.create({ inputId: "goal", idempotencyKey: "goal", body, status: "PENDING", workbenchId: wb.workbenchId, createdAt: fixture.clock.now().toISOString(), updatedAt: fixture.clock.now().toISOString() });
      const requirements = new SqliteGoalRequirementsRepository(fixture.database);
      const faux = fauxProvider({ provider: "effective-requirement-flow" });
      const requests: string[] = [];
      const observedRequests: unknown[] = [];
      const call = (name: string, args: Parameters<typeof fauxToolCall>[1], answer = "") => fauxAssistantMessage([...(answer === "" ? [] : [fauxText(answer)]), fauxToolCall(name, args)], { stopReason: "toolUse" });
      faux.setResponses([
        ...[0, 4000, 8000, 12000].map(offset => call("goal_read_inputs", { sourceRevision: 1, offset })),
        call("goal_update_requirements", { expectedRevision: 0, processedSourceRevision: 1, retirements: [], upserts: [{ id: "day", kind: "CONSTRAINT", scope: "GLOBAL", mandatory: true, text: rule, source: { sourceRevision: 1, quote: rule } }] }),
        call("turn_complete", { outcome: "DIRECT_ANSWER", requirementsRevision: 1 }, "Requirements established."),
        fauxAssistantMessage([fauxText("Requirements established.")]),
        call("goal_read_inputs", { sourceRevision: 2, offset: 0 }),
        call("goal_update_requirements", { expectedRevision: 1, processedSourceRevision: 2, upserts: [], retirements: [] }),
        call("turn_complete", { outcome: "DIRECT_ANSWER", requirementsRevision: 1 }, "Requirements retained."),
        fauxAssistantMessage([fauxText("Requirements retained.")]),
      ].map(message => async context => {
        observedRequests.push(structuredClone(context.messages));
        const prompt = getCurrentSystemPrompt(context.messages);
        if (requests.length === 5) {
          const turn = turns[0];
          assert(turn);
          await new SqliteJoiLeaderStore(fixture.database,fixture.clock).execute(
            { workbenchId:wb.workbenchId,goalId:"goal",turnId:turn.turnId }, "proof","web_search",{}, "NONE",undefined,undefined,
            () => Promise.resolve(),
          );
        }
        requests.push(prompt);
        return message;
      }));
      const models = createModels(); models.setProvider(faux.provider);
      const snapshots = new Map<string, JoiReasoningSessionSnapshot>();
      const turns: { sessionId: string; turnId: string }[] = [];
      const runtime = new PiReasoningRuntime({ model: { ...faux.getModel(), contextWindow: 200000 }, models, thinkingLevel: "off",
        sessionStore: { load: id => Promise.resolve(snapshots.get(id) ?? null), save: next => { snapshots.set(next.sessionId, structuredClone(next)); return Promise.resolve(); } },
        tools: turn => withGoalRequirementsTools([{ name: "turn_complete", label: "Complete", description: "Complete", parameters: Type.Object({ outcome: Type.String() }),
          execute: (_id, raw) => Promise.resolve({ content: [{ type: "text", text: JSON.stringify({ outcome: (raw as { outcome: string }).outcome, status: "COMMITTED" }) }], details: {} }) }], {
          requirements, goalInputId: "goal", workbenchId: wb.workbenchId, turnId: turn.turnId,
          work: { listForGoal: () => Promise.resolve([]), readBrief: () => Promise.resolve(null), refreshBrief: () => Promise.resolve() },
        }),
      });
      const coordinator = new JoiCoordinator({ requirements, clock: fixture.clock, ids: fixture.ids, runtime, workbenches: fixture.workbenches,
        store: { loadInput: id => inbox.loadInput(id),
          createTurn: ({ inputId, turnId, sessionId, workbenchId, createdAt, requirementsRevision }) => {
            turns.push({ sessionId, turnId });
            return inbox.createTurn({ inputId, turnId, sessionId, workbenchId, createdAt,
              ...(requirementsRevision === undefined ? {} : { requirementsRevision }) });
          },
          completeInput: (id, turnId, completion) => inbox.completeInput(id, turnId, completion),
          requireClarification: (id, reason, prompt) => inbox.requireClarification(id, reason, prompt),
          failTurn: (id, turnId) => inbox.failTurn(id, turnId),
        },
        router: { decide: () => Promise.reject(new Error("bound goal")) },
        sources: { selectInitial: turnId => Promise.resolve({ turnId, modelId: "fake", modelRevisionId: "fake", sourceId: "fake", sourceRevisionId: "fake" }) },
      });
      await coordinator.handle("goal");
      const rules = Array.from({ length: 32 }, (_, i) => ({
        id: "rule-" + String(i), kind: i === 31 ? "DELIVERABLE" : "CONSTRAINT",
        text: "Required " + String(i) + " " + "x".repeat(305),
      }));
      const stored = await requirements.load("goal", wb.workbenchId);
      assert(stored?.requirements[0]);
      const template = stored.requirements[0];
      fixture.database.transaction(db => db.prepare("UPDATE joi_goal_requirement_snapshots SET requirements_json=? WHERE goal_input_id='goal' AND revision=1")
        .run(JSON.stringify([template, ...rules.map(item => ({ ...template, ...item })), { ...template, id: "optional", mandatory: false, text: "Optional background example" }])));
      const nextRequest = requests.length;
      await inbox.retry("goal", { text: "Add another greeting without changing the boundaries." });
      await coordinator.handle("goal");
      expect((await requirements.load("goal", wb.workbenchId))?.requirements[0]?.text).toBe(rule);
      expect(requests.at(-1)).toContain("requirementsRevision=1");
      expect(requests.at(-1)).toContain(rule);
      for (const item of rules) expect(requests[nextRequest]).toContain(item.text);
      expect(requests[nextRequest]).not.toContain("Optional background example");
      expect(turns).toHaveLength(2);
      const sessionKeys = turns.map(({ sessionId, turnId }) => JSON.stringify([sessionId, turnId]));
      expect([...snapshots.keys()]).toEqual(sessionKeys);
      expect(JSON.stringify(snapshots.get(sessionKeys[1] ?? ""))).not.toContain("Add another greeting without changing the boundaries.");
      expect(JSON.stringify(observedRequests.at(-1))).toContain("Add another greeting without changing the boundaries.");
      for (const snapshot of snapshots.values()) {
        expect(JSON.stringify(snapshot)).not.toContain("Effective user requirements (user scope");
        const receipts = snapshot.messages.filter(message => {
          const { role, toolName } = message as { role?: string; toolName?: string };
          return role === "toolResult" && toolName === "goal_update_requirements";
        });
        expect(receipts).toHaveLength(1);
        expect(JSON.stringify(receipts)).toContain("requirementCount");
        expect(JSON.stringify(receipts)).not.toContain(rule);
      }
    } finally { await fixture.close(); }
  });
  it("can checkpoint requirements from a source page while execution stays blocked until the entire source is read", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const repo = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const text = `No external writes. ${"😀".repeat(6000)}`;
      await repo.create({ inputId: "long", idempotencyKey: "long", body: text, status: "PENDING", workbenchId: wb.workbenchId, createdAt: fixture.clock.now().toISOString(), updatedAt: fixture.clock.now().toISOString() });
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      await store.ensure({ goalInputId: "long", workbenchId: wb.workbenchId });
      await store.readSource({ goalInputId: "long", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 });
      const partial = await store.update({ goalInputId: "long", workbenchId: wb.workbenchId, expectedRevision: 0, processedSourceRevision: 0,
        upserts: [{ id: "writes", kind: "CONSTRAINT", scope: "GLOBAL", mandatory: true, text: "No external writes.", source: { sourceRevision: 1, start: 0, end: 19 } }], retirements: [] });
      expect(partial.status).toBe("DIRTY");
      await expect(store.assertReady("long", 1)).rejects.toMatchObject({ code: "goal_requirements_pending" });
      await expect(store.update({ goalInputId: "long", workbenchId: wb.workbenchId, expectedRevision: 1, processedSourceRevision: 1, upserts: [], retirements: [] })).rejects.toMatchObject({ code: "goal_requirements_sources_unread" });
      for (let offset = 4000; offset < text.length; offset += 4000) await store.readSource({ goalInputId: "long", workbenchId: wb.workbenchId, sourceRevision: 1, offset });
      expect((await store.update({ goalInputId: "long", workbenchId: wb.workbenchId, expectedRevision: 1, processedSourceRevision: 1, upserts: [], retirements: [] })).status).toBe("READY");
    } finally { await fixture.close(); }
  });
  it("reads the middle of long input, retains constraints across unrelated continuations and rejects stale versions", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new JoiInboxService({ clock: fixture.clock, ids: fixture.ids, repository: new SqliteJoiInboxRepository(fixture.database, fixture.clock) });
      const rule = "Only reply to conversations from the current day.";
      const text = `${"x".repeat(6000)}${rule}${"y".repeat(6000)}`;
      const goal = await inbox.accept({ text, idempotencyKey: "goal", workbenchId: wb.workbenchId });
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      await store.ensure({ goalInputId: goal.inputId, workbenchId: wb.workbenchId });
      await expect(store.update({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, expectedRevision: 0, processedSourceRevision: 1, upserts: [], retirements: [] })).rejects.toMatchObject({ code: "goal_requirements_sources_unread" });
      let all = "";
      let offset = 0;
      do {
        const page = await store.readSource({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, sourceRevision: 1, offset });
        all += page.text;
        offset = page.nextOffset ?? text.length;
      } while (offset < text.length);
      expect(all).toBe(text);
      const source = { sourceRevision: 1, start: 6000, end: 6000 + rule.length };
      await store.update({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, expectedRevision: 0, processedSourceRevision: 1, upserts: [{ id: "day", kind: "CONSTRAINT", scope: "GLOBAL", mandatory: true, text: rule, source }], retirements: [] });
      for (let index = 0; index < 10; index++) {
        fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(goal.inputId));
        await inbox.retry({ inputId: goal.inputId, text: `continue ${String(index)}` });
        const current = await store.load(goal.inputId, wb.workbenchId);
        expect(current?.status).toBe("DIRTY");
        await expect(store.assertReady(goal.inputId, 1)).rejects.toMatchObject({ code: "goal_requirements_pending" });
        await store.readSource({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, sourceRevision: index + 2, offset: 0 });
        const next = await store.update({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, expectedRevision: 1, processedSourceRevision: index + 2, upserts: [], retirements: [] });
        expect(next.revision).toBe(1);
        expect(next.requirements[0]?.text).toBe(rule);
      }
      await expect(store.assertReady(goal.inputId, 0)).rejects.toMatchObject({ code: "goal_requirements_stale" });
      expect((await store.load(goal.inputId, wb.workbenchId))?.requirements).toHaveLength(1);
      const scheduled = await store.ensure({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, executionKey: "execution-1", executionPrompt: "Continue within the existing boundaries." });
      expect(scheduled.status).toBe("DIRTY");
      await store.ensure({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, executionKey: "execution-1", executionPrompt: "Edited after execution began" });
      expect((await store.readSource({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, sourceRevision: 12, offset: 0 })).text).toBe("Continue within the existing boundaries.");
      await store.update({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, expectedRevision: 1, processedSourceRevision: 12, upserts: [], retirements: [] });
      const another = await store.ensure({ goalInputId: goal.inputId, workbenchId: wb.workbenchId, executionKey: "execution-2", executionPrompt: "Next scheduled continuation" });
      expect(another.sourceRevision).toBe(13);
      expect(another.requirements[0]?.text).toBe(rule);
    } finally { await fixture.close(); }
  });

  it("migrates legacy input only on ensure, respects goal isolation and freezes the actual Routine prompt", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const repo = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await repo.create({ inputId: "legacy", idempotencyKey: "legacy", body: "original [用户补充] literal text", status: "PENDING", workbenchId: wb.workbenchId, createdAt: fixture.clock.now().toISOString(), updatedAt: fixture.clock.now().toISOString() });
      fixture.database.transaction(db => db.prepare("DELETE FROM joi_goal_requirement_sources WHERE goal_input_id = 'legacy'").run());
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      expect(await store.load("legacy", wb.workbenchId)).toBeNull();
      await store.ensure({ goalInputId: "legacy", workbenchId: wb.workbenchId });
      expect((await store.readSource({ goalInputId: "legacy", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 })).text).toBe("original [用户补充] literal text");
      await expect(store.load("legacy", "other-workbench")).rejects.toMatchObject({ code: "goal_requirements_scope_invalid" });
      await repo.create({ inputId: "routine", idempotencyKey: "routine", body: "Execute Routine once", automationRoutineId: "routine-id", status: "PENDING", workbenchId: wb.workbenchId, createdAt: fixture.clock.now().toISOString(), updatedAt: fixture.clock.now().toISOString() });
      await store.ensure({ goalInputId: "routine", workbenchId: wb.workbenchId, executionPrompt: "actual scheduled requirements" });
      await store.ensure({ goalInputId: "routine", workbenchId: wb.workbenchId, executionPrompt: "later edit" });
      expect((await store.readSource({ goalInputId: "routine", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 })).text).toBe("actual scheduled requirements");
    } finally { await fixture.close(); }
  });

  it("never ends a source page on half of a surrogate pair", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const repo = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const now = fixture.clock.now().toISOString();
      // The emoji straddles the first page's 4,000-code-unit boundary exactly.
      const text = `${"a".repeat(3999)}😀${"b".repeat(100)}`;
      await repo.create({ inputId: "split", idempotencyKey: "split", body: text, status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      await store.ensure({ goalInputId: "split", workbenchId: wb.workbenchId });
      const page = await store.readSource({ goalInputId: "split", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 });
      expect(page.nextOffset).toBeDefined();
      // A page ending mid-pair hands the model a lone surrogate it can never quote back, so the
      // citation it returns fails to resolve against the source it was just shown.
      expect(/[\uD800-\uDBFF]$/u.test(page.text)).toBe(false);
    } finally { await fixture.close(); }
  });

  it("freezes the Routine prompt per execution instead of returning the newest one", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const repo = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const now = fixture.clock.now().toISOString();
      await repo.create({ inputId: "routine", idempotencyKey: "routine", body: "Run the Routine.", status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      const store = new SqliteGoalRequirementsRepository(fixture.database);
      const first = await store.ensure({ goalInputId: "routine", workbenchId: wb.workbenchId, executionPrompt: "first run prompt", executionKey: "exec-1" });
      expect(first.executionPrompt).toBe("first run prompt");
      await store.ensure({ goalInputId: "routine", workbenchId: wb.workbenchId, executionPrompt: "second run prompt", executionKey: "exec-2" });
      // Re-running the earlier execution has to use the prompt that execution froze; handing it the
      // newest one runs the goal under instructions it was never scheduled with.
      const replay = await store.ensure({ goalInputId: "routine", workbenchId: wb.workbenchId, executionPrompt: "first run prompt", executionKey: "exec-1" });
      expect(replay.executionPrompt).toBe("first run prompt");
    } finally { await fixture.close(); }
  });

  it("follows a goal to its new workbench instead of failing every later turn", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const first = await fixture.workbenchRegistry.create({ name: "first", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const second = await fixture.workbenchRegistry.create({ name: "second", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const now = fixture.clock.now().toISOString();
      await inbox.create({ inputId: "goal", idempotencyKey: "goal", body: "Track the incident.", status: "PENDING", workbenchId: first.workbenchId, createdAt: now, updatedAt: now });
      const requirements = new SqliteGoalRequirementsRepository(fixture.database);
      await requirements.ensure({ goalInputId: "goal", workbenchId: first.workbenchId });
      // Moving a goal to another workbench is a supported recovery — the clarify flow does exactly
      // this when the original workbench was archived — so its contract has to move with it.
      fixture.database.transaction((db) => db.prepare("UPDATE joi_inbox_messages SET workbench_id = ? WHERE input_id = 'goal'").run(second.workbenchId));
      const moved = await requirements.ensure({ goalInputId: "goal", workbenchId: second.workbenchId });
      expect(moved.workbenchId).toBe(second.workbenchId);
      expect((await requirements.load("goal", second.workbenchId))?.requirements).toEqual([]);
    } finally { await fixture.close(); }
  });

  it("keeps a legacy goal's completed outcome visible when its contract initializes", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const now = fixture.clock.now().toISOString();
      await inbox.create({ inputId: "legacy", idempotencyKey: "legacy", body: "Old goal", status: "CONSUMED", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      // A goal that finished before requirements existed has no trusted-source row: the upgrade
      // back-fills one at its next turn. Drop the row accepting the input just created.
      fixture.database.transaction((db) => db.prepare("DELETE FROM joi_goal_requirement_sources WHERE goal_input_id = 'legacy'").run());
      // It carries an outcome from that earlier era, stamped with no requirements revision.
      fixture.database.transaction((db) => db.prepare(`INSERT INTO joi_goal_outcomes
        (input_id, result_revision, disposition, completion_summary, completed_at, updated_at, requirements_revision)
        VALUES ('legacy', 1, 'COMPLETED', 'Old answer', ?, ?, NULL)`).run(now, now));
      const visible = () => fixture.database.transaction((db) => db.prepare(
        "SELECT COUNT(*) AS n FROM joi_current_goal_outcomes WHERE input_id = 'legacy'").get()) as { n?: unknown } | undefined;
      expect(visible()?.n).toBe(1);
      // The goal's first turn after the upgrade initializes its contract. Initializing is bookkeeping,
      // not a requirement change, so the completed answer must stay visible rather than disappear.
      const requirements = new SqliteGoalRequirementsRepository(fixture.database);
      await requirements.ensure({ goalInputId: "legacy", workbenchId: wb.workbenchId });
      expect(visible()?.n).toBe(1);
    } finally { await fixture.close(); }
  });

  it("completes a settled goal turn that called no tool instead of failing its requirements check", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const wb = await fixture.workbenchRegistry.create({ name: "test", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const now = fixture.clock.now().toISOString();
      const body = "Summarize the incident.";
      await inbox.create({ inputId: "goal", idempotencyKey: "goal", body, status: "PENDING", workbenchId: wb.workbenchId, createdAt: now, updatedAt: now });
      const requirements = new SqliteGoalRequirementsRepository(fixture.database);
      // Settle the contract the way a model turn does, so the turn below opens on requirements that
      // already reflect every user input — nothing is pending against it.
      const contract = await requirements.ensure({ goalInputId: "goal", workbenchId: wb.workbenchId });
      await requirements.readSource({ goalInputId: "goal", workbenchId: wb.workbenchId, sourceRevision: 1, offset: 0 });
      const ready = await requirements.update({ goalInputId: "goal", workbenchId: wb.workbenchId, expectedRevision: contract.revision, processedSourceRevision: 1,
        upserts: [{ id: "objective", kind: "OBJECTIVE", scope: "GLOBAL", mandatory: true, text: body, source: { sourceRevision: 1, start: 0, end: body.length } }], retirements: [] });
      expect(ready.status).toBe("READY");
      const faux = fauxProvider({ provider: "tool-less-turn" });
      // The model answers in prose without calling a single tool — a supported ending that has no
      // versioned tool through which to checkpoint a requirements revision.
      faux.setResponses([fauxAssistantMessage([fauxText("A retry loop caused it.")])]);
      const models = createModels(); models.setProvider(faux.provider);
      const runtime = new PiReasoningRuntime({ model: { ...faux.getModel(), contextWindow: 200000 }, models, thinkingLevel: "off",
        sessionStore: { load: () => Promise.resolve(null), save: () => Promise.resolve() },
        tools: turn => withGoalRequirementsTools([], { requirements, goalInputId: "goal", workbenchId: wb.workbenchId, turnId: turn.turnId,
          work: { listForGoal: () => Promise.resolve([]), readBrief: () => Promise.resolve(null), refreshBrief: () => Promise.resolve() } }),
      });
      const coordinator = new JoiCoordinator({ requirements, clock: fixture.clock, ids: fixture.ids, runtime, workbenches: fixture.workbenches,
        store: { loadInput: id => inbox.loadInput(id),
          createTurn: input => inbox.createTurn({ inputId: input.inputId, turnId: input.turnId, sessionId: input.sessionId, workbenchId: input.workbenchId, createdAt: input.createdAt,
            ...(input.requirementsRevision === undefined ? {} : { requirementsRevision: input.requirementsRevision }) }),
          completeInput: (id, turnId, completion) => inbox.completeInput(id, turnId, completion),
          requireClarification: (id, reason, prompt) => inbox.requireClarification(id, reason, prompt),
          failTurn: (id, turnId) => inbox.failTurn(id, turnId),
        },
        router: { decide: () => Promise.reject(new Error("bound goal")) },
        sources: { selectInitial: turnId => Promise.resolve({ turnId, modelId: "fake", modelRevisionId: "fake", sourceId: "fake", sourceRevisionId: "fake" }) },
      });
      await coordinator.handle("goal");
      const turn = fixture.database.transaction((db) => db.prepare("SELECT status FROM joi_turns WHERE input_id = ?").get("goal")) as { status?: unknown } | undefined;
      expect(turn?.status).toBe("COMPLETED");
    } finally { await fixture.close(); }
  });
});
