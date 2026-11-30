import { SqliteUsageStore } from "../../src/main/infrastructure/persistence/sqlite-usage-store";
import { StatisticsService } from "../../src/main/application/statistics/statistics-service";
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { PiSessionUsage } from "../../src/main/infrastructure/pi/pi-session-usage.js";
import { PiNativeSessionStore } from "../../src/main/infrastructure/pi/pi-native-session-store.js";
import path from "node:path";

describe("numeric usage ledger", () => {
  let fixture: RuntimeFixture;
  let store: SqliteUsageStore;
  let service: StatisticsService;
  const now = "2026-09-22T00:00:00.000Z";
  const query = { from: "2026-09-22", to: "2026-09-22", timeZone: "UTC" };
  beforeEach(async () => { fixture = await createRuntimeFixture(); store = new SqliteUsageStore(fixture.database, () => now); service = new StatisticsService({ store, now: () => now, id: () => fixture.ids.next("usage") }); });
  afterEach(async () => { await fixture.close(); });
  it("PI-SESSION-13/15 replays a canonical usage identity without charging twice", () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const usage = service.begin({ engine: "pi", purpose: "partner", workId: "work" }, { id: "pi:session:entry" });
      usage.record({ key: "usage", tokens: { input: 12, output: 3, cacheRead: 2, cacheWrite: 0, reasoning: null } });
      usage.finish("completed");
    }
    expect(service.query(query).overview).toMatchObject({ total: 15, records: 1 });
  });
  it("PI-SESSION-13/15 repairs an interrupted canonical fact without moving its original date", () => {
    const original = "2026-09-20T00:00:00.000Z";
    const usage = service.begin({ engine: "pi", purpose: "partner" }, { id: "pi:durable", at: original });
    service.recover();
    const replay = service.begin({ engine: "pi", purpose: "partner" }, { id: usage.id, at: original });
    replay.record({ key: "usage", tokens: { input: 12, output: 3, cacheRead: 2, cacheWrite: 0, reasoning: null } }); replay.finish("completed");
    expect(service.query({ ...query, from: "2026-09-20", to: "2026-09-20" }).overview).toMatchObject({ total: 15, records: 1 });
    expect(service.query(query).overview.records).toBe(0);
    expect(store.snapshot(original, now).records[0]?.status).toBe("completed");
  });
  it("PI-SESSION-15 retries a failed numeric observation from canonical history", () => {
    const manager = SessionManager.inMemory();
    manager.appendCustomEntry("joi.usage_context", { engine: "pi", purpose: "partner" });
    manager.appendMessage({ ...fauxAssistantMessage("Answer"), usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    const collector = new PiSessionUsage(service), fault = vi.spyOn(store, "observe").mockImplementationOnce(() => { throw new Error("temporary failure"); });
    collector.reconcile(manager); fault.mockRestore(); collector.reconcile(manager); collector.reconcile(manager);
    const records = store.snapshot("2000-01-01", "2100-01-01").records;
    expect(records).toHaveLength(1); expect(records[0]).toMatchObject({ status: "completed", tokens: { input: 10, output: 2 } });
    expect(service.query(query).collectionDegraded).toBe(true);
  });
  it("PI-SESSION-15 rebuilds acknowledged native usage after the statistics ledger is restored independently",async () => {
    const directory = path.join(fixture.root,"pi-sessions");
    const native = await new PiNativeSessionStore(directory).open({ identity: ["partner","wb","p","i"],cwd: fixture.root });
    native.manager.appendCustomEntry("joi.usage_context",{ engine: "pi",purpose: "partner" });
    native.manager.appendMessage({ ...fauxAssistantMessage("Answer"),usage: { input: 10,output: 2,cacheRead: 0,cacheWrite: 0,totalTokens: 12,cost: { input: 0,output: 0,cacheRead: 0,cacheWrite: 0,total: 0 } } });
    const observe = vi.spyOn(store,"observe");
    await new PiNativeSessionStore(directory).reconcileUsage(service);
    const records = store.snapshot("2000-01-01","2100-01-01").records;
    expect(records).toHaveLength(1);expect(records[0]?.tokens).toMatchObject({ input: 10,output: 2 });
    await new PiNativeSessionStore(directory).reconcileUsage(service);expect(observe).toHaveBeenCalledTimes(1);
    fixture.database.transaction(db => { db.exec("DELETE FROM usage_observations");db.exec("DELETE FROM usage_invocations"); });
    await new PiNativeSessionStore(directory).reconcileUsage(service);
    expect(store.snapshot("2000-01-01","2100-01-01").records).toEqual(records);
    expect(observe).toHaveBeenCalledTimes(2);
  });
  it("persists cumulative per-model snapshots without duplicate totals, and recovers unknown interruptions", () => {
    const session = service.begin({ engine: "claude-code", purpose: "partner", modelId: "first" });
    expect(service.query(query).overview).toMatchObject({ records: 1, unknownRecords: 1 });
    const tokens = { input: 100, output: 20, cacheRead: 40, cacheWrite: 10, reasoning: null };
    session.record({ key: "first", modelId: "first", tokens });
    session.record({ key: "first", modelId: "first", tokens: { ...tokens, input: 110 } });
    session.record({ key: "second", modelId: "second", tokens });
    session.finish("failed");
    expect(service.query(query).overview).toMatchObject({ total: 250, records: 2, unknownRecords: 0, failedRecords: 2 });
    service.begin({ engine: "a2a", purpose: "partner" });
    service.recover();
    expect(service.query(query).overview).toMatchObject({ total: 250, records: 3, unknownRecords: 1 });
    expect(new SqliteUsageStore(fixture.database, () => "2027-01-01T00:00:00Z").snapshot(now, "2026-09-23T00:00:00Z").collectedSince).toBe(now);
    expect(JSON.stringify(service.query(query))).not.toContain("tokens_json");
  });
  it("scopes snapshot rows by observation time and keeps observation-less invocations on start time", () => {
    const tokens = { input: 5, output: 1, cacheRead: null, cacheWrite: null, reasoning: null };
    store.begin("obs-late", { engine: "pi", purpose: "partner" }, "2026-09-20T00:00:00.000Z");
    store.observe("obs-late", { key: "u", tokens }, "2026-09-22T01:00:00.000Z");
    store.finish("obs-late", "completed");
    store.begin("obs-early", { engine: "pi", purpose: "partner" }, "2026-09-22T00:00:00.000Z");
    store.observe("obs-early", { key: "u", tokens: { ...tokens, input: 7 } }, "2026-09-20T01:00:00.000Z");
    store.finish("obs-early", "completed");
    store.begin("no-obs", { engine: "pi", purpose: "partner" }, "2026-09-22T02:00:00.000Z");
    expect(service.query(query).overview).toMatchObject({ records: 2, total: 6, unknownRecords: 1 });
    const ids = store.snapshot("2026-09-22T00:00:00.000Z", "2026-09-23T00:00:00.000Z").records.map((r) => r.invocationId).sort();
    expect(ids).toEqual(["no-obs", "obs-late"]);
  });
  it("reuses the aggregated snapshot while the ledger watermark is unchanged", () => {
    const session = service.begin({ engine: "pi", purpose: "partner" });
    session.record({ key: "u", tokens: { input: 10, output: 2, cacheRead: null, cacheWrite: null, reasoning: null } });
    session.finish("completed");
    const snapshotSpy = vi.spyOn(store, "snapshot");
    const first = service.query(query);
    const second = service.query(query);
    expect(snapshotSpy).toHaveBeenCalledTimes(1);
    expect(second.overview).toEqual(first.overview);
    const running = service.begin({ engine: "pi", purpose: "partner" });
    expect(service.query(query).overview.records).toBe(2);
    expect(snapshotSpy).toHaveBeenCalledTimes(2);
    running.finish("failed");
    expect(service.query(query).overview).toMatchObject({ records: 2, failedRecords: 1 });
    expect(snapshotSpy).toHaveBeenCalledTimes(3);
    const late = service.begin({ engine: "pi", purpose: "partner" });
    late.record({ key: "u", tokens: { input: 1, output: 0, cacheRead: null, cacheWrite: null, reasoning: null } });
    late.finish("completed");
    expect(service.query(query).overview).toMatchObject({ records: 3, total: 13 });
    expect(snapshotSpy).toHaveBeenCalledTimes(4);
  });
  it("invalidates the cached projection when a stable observation is replaced or interrupted status is resolved", () => {
    const session = service.begin({ engine: "pi", purpose: "partner" });
    const tokens = { input: 10, output: 2, cacheRead: null, cacheWrite: null, reasoning: null };
    session.record({ key: "u", tokens });
    expect(service.query(query).overview.total).toBe(12);
    session.record({ key: "u", tokens: { ...tokens, input: 20 } });
    expect(service.query(query).overview).toMatchObject({ total: 22, records: 1 });
    service.recover();
    expect(service.query(query).overview.failedRecords).toBe(0);
    session.finish("failed");
    expect(service.query(query).overview).toMatchObject({ total: 22, records: 1, failedRecords: 1 });
  });
  it("invalidates only related goal projection facts and follows requirement currency", () => {
    fixture.database.transaction(db => {
      db.prepare(`INSERT INTO workbenches (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
        VALUES ('wb','Old name','p','','','','m','ACTIVE',?,?)`).run(now, now);
      db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
        VALUES ('goal','goal','private input','CONSUMED','wb',?,?)`).run(now, now);
      db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,disposition,completion_summary,completed_at,updated_at,requirements_revision)
        VALUES ('goal',1,'COMPLETED','private summary',?,?,0)`).run(now, now);
      db.prepare(`INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES ('goal',1,1,?)`).run(now);
      db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal','wb',0,0)").run();
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',0,'[]')").run();
    });
    service.begin({ engine: "pi", purpose: "partner", workbenchId: "wb", goalId: "goal" }).finish("completed");
    expect(service.query(query).overview.completedGoals).toBe(1);
    const initial = store.watermark();
    fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET body='unrelated private input' WHERE input_id='goal'").run());
    expect(store.watermark()).toBe(initial);
    fixture.database.transaction(db => db.prepare("UPDATE workbenches SET name='New name' WHERE workbench_id='wb'").run());
    expect(service.query(query).workbenches.find(row => row.workbenchId === "wb")?.name).toBe("New name");
    fixture.database.transaction(db => db.prepare(`INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars) VALUES ('goal',1,'USER','new rule',8)`).run());
    expect(service.query(query).overview.completedGoals).toBe(0);
    fixture.database.transaction(db => db.prepare("UPDATE joi_goal_requirements SET processed_source_revision=1 WHERE goal_input_id='goal'").run());
    expect(service.query(query).overview.completedGoals).toBe(1);
  });
  it("isolates storage faults from execution but exposes degradation", () => {
    vi.spyOn(store, "begin").mockImplementationOnce(() => { throw new Error("private path"); });
    const session = service.begin({ engine: "pi", purpose: "orchestration" });
    expect(() => session.record({ key: "m", tokens: null })).not.toThrow();
    expect(() => session.finish("failed")).not.toThrow();
    expect(service.query(query).collectionDegraded).toBe(true);
    expect(JSON.stringify(service.query(query))).not.toContain("private");
    const restored = new StatisticsService({ store, now: () => now, id: () => "restored" });
    expect(restored.query(query).collectionDegraded).toBe(true);
  });
  it("derives goal ownership, preserves archived workbenches and counts completed goals once", () => {
    fixture.database.transaction((db) => {
      for (const id of ["a", "b"]) db.prepare(`INSERT INTO workbenches (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at) VALUES (?,?,'p','private persona','','',?,'ACTIVE',?,?)`).run(id, `Workbench ${id}`, id, now, now);
      for (const id of ["g", "waiting", "failed"]) db.prepare(`INSERT INTO joi_inbox_messages (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES (?,?,'private body','CONSUMED','a',?,?)`).run(id, id, now, now);
      db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,disposition,completion_summary,completed_at,updated_at) VALUES ('g',1,'COMPLETED','private summary',?,?)`).run(now, now);
      db.prepare(`INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES ('g',1,1,?)`).run(now);
      db.prepare(`UPDATE joi_inbox_messages SET status = 'CLARIFICATION_REQUIRED' WHERE input_id = 'waiting'`).run();
      db.prepare(`UPDATE joi_inbox_messages SET failed_at = ? WHERE input_id = 'failed'`).run(now);
      db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES ('t','g','a','s','COMPLETED',?,?)`).run(now, now);
      db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES('w','a','g','private work','{}','READ','COMPLETED',?,?)`).run(now, now);
    });
    for (const goalId of ["g", "g", "waiting", "failed"]) {
      const session = service.begin({ engine: "pi", purpose: "partner", workbenchId: "a", goalId });
      session.record({ key: "1", tokens: { input: 20, output: 10, cacheRead: null, cacheWrite: null, reasoning: null } }); session.finish("completed");
    }
    service.begin({ engine: "codex", purpose: "partner", workId: "w" }).finish("completed");
    service.begin({ engine: "pi", purpose: "partner", workbenchId: "b", goalId: "g" }).finish("completed");
    const before = service.query(query);
    expect(before.overview).toMatchObject({ total: 120, completedGoals: 1 });
    expect(before.workbenches.find((w) => w.workbenchId === "a")).toMatchObject({ completedGoals: 1, waitingGoals: 1, failedGoals: 1 });
    expect(before.goals.find((g) => g.goalId === "g")?.records).toBe(3);
    expect(JSON.stringify(before)).not.toContain("private");
    fixture.database.transaction((db) => db.prepare("UPDATE workbenches SET status = 'ARCHIVED' WHERE workbench_id = 'a'").run());
    expect(service.query(query).workbenches.find((w) => w.workbenchId === "a")?.archived).toBe(true);
    expect(service.query({ ...query, workbenchId: "b" }).goals).toEqual([]);
  });
  it("does not count a completed result layer as a finished goal while review or continuation is active", () => {
    fixture.database.transaction((db) => {
      db.prepare(`INSERT INTO workbenches (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at) VALUES ('a','A','p','','','','m','ACTIVE',?,?)`).run(now, now);
      db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES ('g','g','private','CONSUMED','a',?,?)`).run(now, now);
      db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,disposition,completion_summary,completed_at,updated_at) VALUES ('g',1,'COMPLETED','private',?,?)`).run(now, now);
      db.prepare(`INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,updated_at) VALUES ('g',1,1,?)`).run(now);
      db.prepare(`INSERT INTO joi_harness_maps(goal_input_id,workbench_id,destination,status,created_at,updated_at) VALUES ('g','a','Review me','ACTIVE',?,?)`).run(now, now);
    });
    service.begin({ engine: "pi", purpose: "orchestration", workbenchId: "a", goalId: "g" }).finish("completed");
    expect(service.query(query).overview.completedGoals).toBe(0);
    expect(service.query(query).goals[0]?.status).toBe("running");
    fixture.database.transaction((db) => db.prepare("UPDATE joi_harness_maps SET status='CLEARED'").run());
    expect(service.query(query).overview.completedGoals).toBe(1);
    fixture.database.transaction((db) => db.prepare("UPDATE joi_goal_outcomes SET disposition='CONTINUE'").run());
    expect(service.query(query).overview.completedGoals).toBe(0);
  });
  it("keeps measured consumption if a late failure supplies no usage, and rejects invalid counts", () => {
    const session = service.begin({ engine: "pi", purpose: "probe" });
    session.record({ key: "response", tokens: { input: 4, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: null } });
    session.record({ key: "response", tokens: null });
    session.finish("canceled"); session.finish("completed");
    expect(service.query(query).overview.total).toBe(6);
    expect(store.snapshot(now, "2026-09-23T00:00:00.000Z").records[0]?.status).toBe("canceled");
    const invalid = service.begin({ engine: "pi", purpose: "probe" });
    invalid.record({ key: "response", tokens: { input: -1, output: 2, cacheRead: null, cacheWrite: null, reasoning: null } }); invalid.finish("failed");
    expect(service.query(query).overview).toMatchObject({ total: 6, unknownRecords: 1 });
  });
  it("preserves the captured source label when the SDK reports its provider name", () => {
    const session = service.begin({ engine: "pi", purpose: "orchestration", sourceId: "source-a", sourceName: "研究来源", modelId: "model-a" });
    session.record({ key: "result", sourceId: "source-a", sourceName: "provider", tokens: { input: 4, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: null } });
    session.finish("completed");
    expect(service.query(query).models[0]?.sourceName).toBe("研究来源");
  });
});
