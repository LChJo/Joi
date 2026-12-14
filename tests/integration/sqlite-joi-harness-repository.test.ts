import { constants as sqlite, DatabaseSync } from "node:sqlite";
import path from "node:path";
import { DomainError } from "../../src/main/domain/errors";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository";
import { SqliteJoiHomeFeedRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-home-feed-repository";
import { SqliteWorkPlanRepository } from "../../src/main/infrastructure/persistence/sqlite-work-plan-repository";
import { WorkOrchestrationService } from "../../src/main/application/work/work-orchestration-service";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store";
import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component";
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture";
import { enqueueHistoricalMemory, SqliteHistoricalMemoryStore } from "../../src/main/infrastructure/persistence/sqlite-historical-memory-store";
import { historicalMemoryTools } from "../../src/main/infrastructure/pi/pi-historical-memory-tools";
import { HistoricalMemoryService } from "../../src/main/application/joi/historical-memory-service";
import { HISTORICAL_MEMORY_KIND } from "../../src/main/application/ports/historical-memory";
import { loadGoalCheckCandidate } from "../../src/main/infrastructure/persistence/sqlite-goal-lifecycle";

const NOW = "2026-08-06T10:00:00.000Z";

async function completeHistorySource(fixture: RuntimeFixture, inputId: string, body: string, workbenchId?: string) {
  const seeded = seedGoal(fixture,{ goalInputId: inputId,status: "CONSUMED",
    ...(workbenchId === undefined ? {} : { workbenchId }) });
  fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET body=? WHERE input_id=?").run(body,inputId));
  await settleHistoryGoal(fixture, inputId, seeded.workbenchId, body);
  const source = fixture.database.transaction(db => db.prepare("SELECT source_id FROM historical_memory_sources WHERE subject_id=?").get(inputId));
  return { ...seeded,sourceId: String(source?.source_id) };
}

async function settleHistoryGoal(fixture: RuntimeFixture, goalInputId: string, workbenchId: string, body: string,
  disposition: "COMPLETED" | "ACCEPTED_WITH_GAPS" = "COMPLETED") {
  await publishHistoryGoal(fixture,goalInputId,workbenchId,body,disposition);
  const harness = new SqliteJoiHarnessRepository(fixture.database);
  expect(await harness.recordCompletionFeedback({ goalInputId,workbenchId,entry: body,now: fixture.clock.now().toISOString() })).toBe(true);
}

async function publishHistoryGoal(fixture: RuntimeFixture, goalInputId: string, workbenchId: string, body: string,
  disposition: "COMPLETED" | "ACCEPTED_WITH_GAPS") {
  const harness = new SqliteJoiHarnessRepository(fixture.database);
  const now = fixture.clock.now().toISOString();
  await harness.createMap({ goalInputId, workbenchId, now });
  seedCompletedLayer(fixture, goalInputId, 1, disposition);
  fixture.database.transaction(db => {
    db.prepare("UPDATE joi_inbox_messages SET created_at=? WHERE input_id=?").run(now,goalInputId);
    db.prepare("UPDATE joi_goal_outcomes SET completion_summary=?,completed_at=?,updated_at=? WHERE input_id=?")
      .run(body,now,now,goalInputId);
  });
  forceMapCleared(fixture, goalInputId);
}

function historyJob(sourceId: string, scope: "joi" | "workbench") {
  return { kind: HISTORICAL_MEMORY_KIND,outboxId: `${sourceId}:${scope}`,payload: { sourceId,scope },
    availableAt: NOW,createdAt: NOW,attemptCount: 1,status: "CLAIMED" as const };
}

it("KN-01 organizes a completed goal from its sealed facts without reading the original text", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const source = await completeHistorySource(fixture,"sealed-answer","global preference[verbosity]: concise");
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const memory = new HistoricalMemoryService(history,{
      organize: update => Promise.resolve([{ section: "conclusions",text: update.facts.conclusion ?? "" }]),
    });
    fixture.database.transaction(db => db.setAuthorizer((action,table,column) =>
      action === sqlite.SQLITE_READ && ((table === "joi_inbox_messages" && column === "body")
        || (table === "joi_current_goal_outcomes" && column === "completion_summary")) ? sqlite.SQLITE_DENY : sqlite.SQLITE_OK));
    try {
      await memory.handle(historyJob(source.sourceId,"joi"));
      await memory.handle(historyJob(source.sourceId,"workbench"));
      expect(history.entries("joi","local")).toContainEqual(expect.objectContaining({ section: "preferences",text: "concise" }));
      expect(history.entries("workbench",source.workbenchId)).toContainEqual(expect.objectContaining({
        section: "conclusions",text: "global preference[verbosity]: concise",
      }));
    } finally { fixture.database.transaction(db => db.setAuthorizer(null)); }
  } finally { await fixture.close(); }
});

it.each(["complete", "partial", "unavailable"] as const)("HIST-01 preserves old facts and the full new fact when compaction is %s", async outcome => {
  const fixture = await createRuntimeFixture();
  try {
    const old = await completeHistorySource(fixture,"old-facts","First conclusion");
    const next = await completeHistorySource(fixture,"new-facts","Next conclusion",old.workbenchId);
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const previous = history.loadUpdate(old.sourceId,"workbench");
    if (previous === null) throw new Error("Missing previous source");
    const longText = "OLD_START " + "𠮷".repeat(19_000);
    const newText = "NEW_START " + "新".repeat(2000) + " NEW_END";
    expect(history.commit(previous,[{ section: "conclusions",text: longText,source: old.sourceId }])).toBe(true);
    const compact = vi.fn((_update: unknown,entries: readonly { text: string }[]) => {
      expect(entries.map(entry => entry.text)).toEqual([longText]);
      if (outcome === "unavailable") return Promise.reject(new Error("model unavailable"));
      return Promise.resolve(outcome === "partial" ? new Map() : new Map([[0,"Old verified conclusion"]]));
    });
    const service = new HistoricalMemoryService(history,{
      organize: () => Promise.resolve([{ section: "conclusions",text: newText }]),
      compact,
    });
    await service.handle(historyJob(next.sourceId,"workbench"));
    expect(compact).toHaveBeenCalledTimes(1);
    expect(history.entries("workbench",old.workbenchId).filter(entry => entry.section === "conclusions")).toEqual([
      { section: "conclusions",text: newText,source: next.sourceId },
      expect.objectContaining({ section: "conclusions",text: outcome === "complete" ? "Old verified conclusion" : longText,source: old.sourceId }),
    ]);
    fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET reopened_at=? WHERE input_id='old-facts'").run(NOW));
    expect(history.entries("workbench",old.workbenchId).filter(entry => entry.section === "conclusions"))
      .toEqual([{ section: "conclusions",text: newText,source: next.sourceId }]);
  } finally { await fixture.close(); }
});

it("HIST-04 rejects malformed jobs and ignores a settlement that is already unavailable", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const organize = vi.fn().mockResolvedValue([]);
    const service = new HistoricalMemoryService(history, { organize });
    const validShape = historyJob("missing", "workbench");
    await expect(service.handle({ ...validShape, kind: "other" })).rejects.toThrow("historical_memory_job_invalid");
    await expect(service.handle({ ...validShape, payload: { scope: "workbench" } })).rejects.toThrow("historical_memory_job_invalid");
    await expect(service.handle({ ...validShape, payload: { sourceId: "missing", scope: "other" } })).rejects.toThrow("historical_memory_job_invalid");
    await expect(service.handle(validShape)).resolves.toBeUndefined();
    expect(organize).not.toHaveBeenCalled();
  } finally { await fixture.close(); }
});

it.each([false, true])("HIST-01/04 keeps short history uncompressed and checks source freshness at commit (reopened: %s)", async reopened => {
  const fixture = await createRuntimeFixture();
  try {
    const source = await completeHistorySource(fixture, "small-source", "Short conclusion");
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const decision = Promise.withResolvers<{ section: "conclusions"; text: string }[]>();
    const organize = vi.fn().mockReturnValue(decision.promise);
    const compact = vi.fn().mockResolvedValue(new Map());
    const emit = vi.fn();
    const service = new HistoricalMemoryService(history, { organize, compact }, { emit });
    const pending = service.handle(historyJob(source.sourceId, "workbench"));
    expect(organize).toHaveBeenCalledOnce();
    if (reopened) {
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET reopened_at=? WHERE input_id='small-source'").run(NOW));
    }
    decision.resolve([{ section: "conclusions", text: "Short conclusion" }]);
    await pending;
    expect(compact).not.toHaveBeenCalled();
    expect(history.entries("workbench", source.workbenchId).some(entry => entry.section === "conclusions")).toBe(!reopened);
    expect(emit).toHaveBeenCalledTimes(reopened ? 0 : 1);
  } finally { await fixture.close(); }
});

it("HIST-04 does not change the source of a previously retained fact", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const first = await completeHistorySource(fixture,"first","First conclusion");
    const second = await completeHistorySource(fixture,"second","Second conclusion",first.workbenchId);
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const service = new HistoricalMemoryService(history,{ organize: update => Promise.resolve([
      ...update.entries.filter(entry => entry.section === "conclusions").map(entry => ({ section: entry.section,text: entry.text })),
      { section: "conclusions",text: update.facts.conclusion ?? "" },
    ]) });
    await service.handle(historyJob(first.sourceId,"workbench"));
    await service.handle(historyJob(second.sourceId,"workbench"));
    fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET reopened_at=? WHERE input_id='first'").run(NOW));
    expect(history.entries("workbench",first.workbenchId).filter(entry => entry.section === "conclusions"))
      .toEqual([{ section: "conclusions",text: "Second conclusion",source: second.sourceId }]);
  } finally { await fixture.close(); }
});

it.each([false,true])("HIST-04 never reapplies an older keyed preference after a correction (source invalidated: %s)", async invalidated => {
  const fixture = await createRuntimeFixture();
  try {
    const old = await completeHistorySource(fixture,"earlier","global preference[verbosity]: detailed");
    fixture.clock.advance(1);
    const latest = await completeHistorySource(fixture,"correction","global preference[verbosity]: concise");
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    await new HistoricalMemoryService(history,{ organize: () => Promise.resolve([]) }).handle(historyJob(latest.sourceId,"joi"));
    if (invalidated) {
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET reopened_at=? WHERE input_id='correction'").run(NOW));
    }
    await new HistoricalMemoryService(new SqliteHistoricalMemoryStore(fixture.database),{ organize: () => Promise.resolve([]) })
      .handle(historyJob(old.sourceId,"joi"));
    expect(history.entries("joi","local").map(entry => entry.text)).toEqual(invalidated ? [] : ["concise"]);
  } finally { await fixture.close(); }
});

it("HIST-02/04/07 indexes completed Workbench conclusions and scopes reads to their owner", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const goalInputId = "memory-goal";
    const { workbenchId } = seedGoal(fixture,{ goalInputId,status: "CONSUMED" });
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const sources = () => fixture.database.transaction(db => db.prepare("SELECT source_id FROM historical_memory_sources").all());
    expect(sources()).toHaveLength(0);
    await settleHistoryGoal(fixture, goalInputId, workbenchId, "Verified conclusion");
    expect(sources()).toHaveLength(1);
    const sourceId = String(sources()[0]?.source_id);
    const update = history.loadUpdate(sourceId,"workbench");
    if (update?.index === undefined) throw new Error("Missing evidence index");
    history.commit(update,[update.index]);
    history.commit(update,[update.index]);
    expect(history.entries("workbench",workbenchId)).toEqual([update.index]);
    expect(history.readEvidence(workbenchId,sourceId,0,4)).toEqual({ text: "goal",total: 9 });
    expect(history.readEvidence(workbenchId,sourceId,0,8,"conclusion")).toEqual({ text: "Verified",total: 19 });
    const bareSource = sourceId.replace(/^history:/u,"");
    expect(history.readEvidence(workbenchId,bareSource,0,8,"conclusion")).toEqual({ text: "Verified",total: 19 });
    expect(history.readEvidence("unrelated",sourceId,0,4)).toBeNull();
    expect(history.readEvidence("unrelated",bareSource,0,4)).toBeNull();
    fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET reopened_at=? WHERE input_id=?").run("2099-01-01T00:00:00.000Z",goalInputId));
    expect(history.readEvidence(workbenchId,sourceId,0,4)).toBeNull();
    expect(history.readEvidence(workbenchId,bareSource,0,4)).toBeNull();
    expect(history.entries("workbench",workbenchId)).toEqual([]);
  } finally { await fixture.close(); }
});

it("HIST-07 lists the newest published Workbench conclusion before background history is organized", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const old = await completeHistorySource(fixture,"older-report","Older conclusion");
    const { workbenchId } = old;
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    await new HistoricalMemoryService(history,{ organize: () => Promise.resolve([]) }).handle(historyJob(old.sourceId,"workbench"));
    fixture.clock.advance(60_000);

    const goalInputId = "newest-report";
    seedGoal(fixture,{ goalInputId,status: "CONSUMED",workbenchId });
    fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET body=? WHERE input_id=?").run("飞书待办汇总",goalInputId));
    await publishHistoryGoal(fixture,goalInputId,workbenchId,"Published but not yet indexed","ACCEPTED_WITH_GAPS");
    const feed = new SqliteJoiHomeFeedRepository(fixture.database);
    const published = (await feed.listGoalResults(goalInputId))?.items[0];
    const prior = (await feed.listGoalResults("older-report"))?.items[0];
    if (published === undefined || prior === undefined) throw new Error("Missing published goal result");

    const [tool] = historicalMemoryTools(history,workbenchId,false);
    if (tool === undefined) throw new Error("Missing Workbench history tool");
    const first = (await tool.execute("list",{})).content[0];
    expect(first?.type).toBe("text");
    if (first?.type !== "text") throw new Error("Missing tool result text");
    expect(JSON.parse(first.text)).toMatchObject({ sources: [
      { source: `result:${published.resultId}`,title: "飞书待办汇总",completedAt: published.completedAt,status: "COMPLETED_WITH_GAPS" },
      { source: `result:${prior.resultId}`,status: "COMPLETED",completedAt: prior.completedAt },
    ] });
    expect(first.text).not.toContain("Published but not yet indexed");
    const page = await tool.execute("read",{ source: `result:${published.resultId}`,part: "conclusion" });
    expect(page.content).toEqual([{ type: "text",text: JSON.stringify({ text: "Published but not yet indexed",nextOffset: null }) }]);
  } finally { await fixture.close(); }
});

it("HIST-04/07 bounds published result pages and revokes access to reopened goals and other Workbenches", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const older = await completeHistorySource(fixture,"older","Earlier conclusion");
    fixture.clock.advance(60_000);
    await completeHistorySource(fixture,"newer","Newer conclusion",older.workbenchId);
    const other = await completeHistorySource(fixture,"other","Other Workbench conclusion");
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const first = history.listPublishedResults(older.workbenchId,1);
    expect(first?.items.map(item => item.title)).toEqual(["Newer conclusion"]);
    if (first?.nextCursor === undefined) throw new Error("Missing next result cursor");
    const cursor = first.nextCursor;
    const second = history.listPublishedResults(older.workbenchId,1,cursor);
    expect(second?.items.map(item => item.title)).toEqual(["Earlier conclusion"]);
    expect(second?.nextCursor).toBeUndefined();
    expect(history.listPublishedResults(other.workbenchId,1,cursor)).toBeNull();
    const reference = `result:${cursor}`;
    expect(history.readEvidence(other.workbenchId,reference,0,20,"conclusion")).toBeNull();
    expect(history.readEvidence(older.workbenchId,reference,0,20,"input")?.text).toBe("Newer conclusion");
    fixture.clock.advance(60_000);
    fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET reopened_at=? WHERE input_id='newer'")
      .run(fixture.clock.now().toISOString()));
    const [tool] = historicalMemoryTools(history,older.workbenchId,false);
    if (tool === undefined) throw new Error("Missing Workbench history tool");
    const stale = await tool.execute("list",{ cursor });
    expect(stale.content).toEqual([{ type: "text",text: JSON.stringify({ code: "workbench_history_cursor_unavailable" }) }]);
    expect(history.readEvidence(older.workbenchId,reference,0,20,"conclusion")).toBeNull();
    expect(history.listPublishedResults(older.workbenchId,1)?.items.map(item => item.title)).toEqual(["Earlier conclusion"]);
  } finally { await fixture.close(); }
});

it.each(["published", "legacy"] as const)("HIST-07 lets ordinary chat page a finished report by its %s Workbench reference", async reference => {
  const fixture = await createRuntimeFixture();
  try {
    const body = "周报第12期\n" + "𠮷".repeat(12_360) + "\n全文结尾";
    const inputId = "completed-weekly-report";
    const { workbenchId } = seedGoal(fixture,{ goalInputId: inputId,status: "CONSUMED" });
    await settleHistoryGoal(fixture,inputId,workbenchId,body,"ACCEPTED_WITH_GAPS");
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const stored = fixture.database.transaction(db => {
      db.prepare("UPDATE joi_harness_maps SET destination=? WHERE goal_input_id=?").run("周报第12期",inputId);
      return db.prepare("SELECT source_id FROM historical_memory_sources WHERE subject_id=?").get(inputId);
    });
    const source = String(stored?.source_id);
    const update = history.loadUpdate(source,"workbench");
    if (update?.index === undefined) throw new Error("Missing Workbench source");
    expect(update.index.text).toContain("goal accepted with gaps · 周报第12期");
    expect(history.commit(update,[update.index])).toBe(true);
    const published = (await new SqliteJoiHomeFeedRepository(fixture.database).listGoalResults(inputId))?.items[0];
    if (published === undefined) throw new Error("Missing published goal result");
    const [tool] = historicalMemoryTools(history,workbenchId,false);
    if (tool === undefined) throw new Error("Missing Workbench history tool");
    const selectedSource = reference === "published" ? `result:${published.resultId}` : source;
    const characters = Array.from(body);
    for (const offset of [0,4000,8000,12_000]) {
      const nextOffset = offset + 4000 < characters.length ? offset + 4000 : null;
      const result = await tool.execute("read",{ source: selectedSource,part: "conclusion",offset });
      expect(result.content).toEqual([{ type: "text",text: JSON.stringify({ text: characters.slice(offset,offset + 4000).join(""),nextOffset }) }]);
    }
  } finally { await fixture.close(); }
});

it("HIST-07 reads the history index and evidence while another SQLite connection holds a write transaction", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const source = await completeHistorySource(fixture,"history-reader","消息🗂️总结");
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    const update = history.loadUpdate(source.sourceId,"workbench");
    if (update?.index === undefined) throw new Error("Missing evidence index");
    expect(history.commit(update,[update.index])).toBe(true);
    fixture.database.transaction(db => db.exec("PRAGMA busy_timeout = 0"));

    const writer = new DatabaseSync(path.join(fixture.root,"runtime.sqlite"));
    try {
      writer.exec("BEGIN IMMEDIATE");
      writer.prepare("UPDATE joi_inbox_messages SET dismissed_at=? WHERE input_id='history-reader'").run(NOW);
      expect(history.entries("workbench",source.workbenchId)).toEqual([update.index]);
      expect(history.readEvidence(source.workbenchId,source.sourceId,2,2,"conclusion"))
        .toEqual({ text: "🗂️",total: 6 });
      writer.exec("COMMIT");
      expect(history.readEvidence(source.workbenchId,source.sourceId,0,4)).toBeNull();
      expect(history.entries("workbench",source.workbenchId)).toEqual([]);
    } finally { writer.close(); }
  } finally { await fixture.close(); }
});

it("HIST-03 verifies eligible experience from different Workbenches against one Partner revision", async () => {
  const fixture = await createRuntimeFixture();
  try {
    const partner = await fixture.partners.add({ displayName: "History",kind: "local-pi",capabilities: [],skills: [],tools: [] });
    const history = new SqliteHistoricalMemoryStore(fixture.database);
    for (const goalInputId of ["history-a","history-b"]) {
      const { workbenchId } = seedGoal(fixture,{ goalInputId,turn: true });
      seedCompletedWorkWithResult(fixture,{ goalInputId,workId: goalInputId,absorbed: false,partnerRevisionId: partner.partnerRevisionId });
      const sourceId = fixture.database.transaction(db => {
        const subjectId = `result-${goalInputId}`;
        db.prepare("INSERT INTO work_result_verifications (result_id,status,created_at) VALUES (?,'PASSED',?)").run(subjectId,NOW);
        enqueueHistoricalMemory(db,{ workbenchId,kind: "partner",subjectId,now: NOW });
        enqueueHistoricalMemory(db,{ workbenchId,kind: "partner",subjectId,now: NOW });
        expect(db.prepare("SELECT source_id FROM historical_memory_sources WHERE subject_id=?").all(subjectId)).toHaveLength(1);
        return String(db.prepare("SELECT source_id FROM historical_memory_sources WHERE subject_id=?").get(subjectId)?.source_id);
      });
      const update = history.loadUpdate(sourceId,"partner");
      if (update === null) throw new Error("Missing Partner update");
      expect(update.ownerId).toBe(partner.partnerId);
      expect(history.commit(update,[{ section: "verification",text: `Verified method ${goalInputId}`,source: sourceId }])).toBe(true);
      expect(history.commit(update,[])).toBe(false);
      expect(history.entries("workbench",workbenchId)).toEqual([]);
    }
    expect(history.entries("partner",partner.partnerId)).toHaveLength(2);
    const revisions = fixture.database.transaction(db => db.prepare("SELECT partner_revision_id FROM partner_revisions WHERE partner_id=?").all(partner.partnerId));
    expect(revisions).toHaveLength(1);
  } finally { await fixture.close(); }
});

interface GoalSeedOptions {
  workbenchId?: string;
  goalInputId: string;
  status?: string;
  turn?: boolean;
  /**
   * Turn status override; defaults to COMPLETED. A live status is what a goal looks like while
   * the orchestrator still owns it, which is a different shape from a Turn that already ended.
   */
  turnStatus?: string;
  /**
   * Committed answer summary. Writes the `joi_turn_completions` row that a real direct answer
   * leaves behind — the row the card reads its summary from. A Turn that ends on bare prose
   * without calling `turn_complete` leaves no such row, and that is not a direct answer.
   */
  directAnswer?: string;
}

function seedGoal(fixture: RuntimeFixture, options: GoalSeedOptions): { workbenchId: string } {
  const workbenchId = options.workbenchId ?? `workbench-${options.goalInputId}`;
  fixture.database.transaction((connection) => {
    connection.prepare(`INSERT OR IGNORE INTO workbenches
      (workbench_id, name, persona_revision_id, persona_summary, scope_summary, project_label,
       memory_namespace_id, status, created_at, updated_at)
      VALUES (?, 'A', ?, 'summary', 'scope', 'project', ?, 'ACTIVE', ?, ?)`)
      .run(workbenchId, `persona-${workbenchId}`, `memory-${workbenchId}`, NOW, NOW);
    connection.prepare(`INSERT INTO joi_inbox_messages
      (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
      VALUES (?, ?, 'goal body', ?, ?, ?, ?)`)
      .run(options.goalInputId, `key-${options.goalInputId}`, options.status ?? "ROUTED", workbenchId, NOW, NOW);
    if (options.turn === true) {
      const turnId = `turn-${options.goalInputId}`;
      connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(turnId, options.goalInputId, workbenchId, `session-${options.goalInputId}`, options.turnStatus ?? "COMPLETED", NOW, NOW);
      if (options.directAnswer !== undefined) {
        connection.prepare(`INSERT INTO joi_turn_completions
          (input_id, turn_id, outcome_kind, completion_summary, completed_at, updated_at)
          VALUES (?, ?, 'DIRECT_ANSWER', ?, ?, ?)`)
          .run(options.goalInputId, turnId, options.directAnswer, NOW, NOW);
      }
    }
  });
  return { workbenchId };
}

function seedCompletedLayer(
  fixture: RuntimeFixture,
  goalInputId: string,
  revision: number,
  disposition: "BLOCKED" | "COMPLETED" | "CONTINUE" | "ACCEPTED_WITH_GAPS" = "COMPLETED",
): void {
  fixture.database.transaction((connection) => {
    connection.prepare(`INSERT INTO joi_goal_result_sets
      (original_input_id, revision, synthesized_revision, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(original_input_id) DO UPDATE SET revision = excluded.revision,
        synthesized_revision = excluded.synthesized_revision, updated_at = excluded.updated_at`)
      .run(goalInputId, revision, revision, NOW);
    connection.prepare(`INSERT INTO joi_goal_outcomes
      (input_id, result_revision, completion_summary, completed_at, updated_at, disposition)
      VALUES (?, ?, '一层完成', ?, ?, ?)
      ON CONFLICT(input_id) DO UPDATE SET result_revision = excluded.result_revision,
        completion_summary = excluded.completion_summary, updated_at = excluded.updated_at,
        disposition = excluded.disposition`)
      .run(goalInputId, revision, NOW, NOW, disposition);
  });
}

function forceMapCleared(fixture: RuntimeFixture, goalInputId: string): void {
  fixture.database.transaction((connection) => connection.prepare(`UPDATE joi_harness_maps
    SET status = 'CLEARED', cleared_at = ?, updated_at = ? WHERE goal_input_id = ?`)
    .run(NOW, NOW, goalInputId));
}

/**
 * A Work turns terminal a few milliseconds before `enqueuePartnerResult` puts its result into the
 * goal's result set. `absorbed: false` models the gap: the authoritative result and its event exist,
 * but the member row that would make the close-out see them has not been written yet.
 */
function seedCompletedWorkWithResult(fixture: RuntimeFixture, options: {
  absorbed: boolean;
  goalInputId: string;
  partnerRevisionId: string;
  workId: string;
}): void {
  const workbenchId = `workbench-${options.goalInputId}`;
  fixture.database.transaction((connection) => {
    connection.prepare(`INSERT INTO dispatch_plans
      (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
      VALUES (?, ?, '{}', '[]', ?)`).run(`plan-${options.workId}`, `turn-${options.goalInputId}`, NOW);
    connection.prepare(`INSERT INTO work_items
      (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
      VALUES (?, ?, ?, '关键分析', '{}', 'READ', 'COMPLETED', ?, ?)`)
      .run(options.workId, workbenchId, options.goalInputId, NOW, NOW);
    connection.prepare(`INSERT INTO dispatch_attempts
      (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision,
       action_id, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, 'COMPLETED', ?, ?)`)
      .run(`attempt-${options.workId}`, `plan-${options.workId}`, options.workId,
        options.partnerRevisionId, `action-${options.workId}`, NOW, NOW);
    connection.prepare(`INSERT INTO partner_runs
      (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind,
       external_run_id, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'LOCAL_PI', ?, 'COMPLETED', ?, ?)`)
      .run(`run-${options.workId}`, `attempt-${options.workId}`, `action-${options.workId}`,
        workbenchId, options.workId, options.partnerRevisionId, `local:${options.workId}`, NOW, NOW);
    connection.prepare(`INSERT INTO work_result_bodies (body_ref, body, created_at) VALUES (?, 'RAW', ?)`)
      .run(`body-${options.workId}`, NOW);
    connection.prepare(`INSERT INTO work_results
      (result_id, run_id, action_id, workbench_id, work_id, partner_revision_id, status, summary,
       body_ref, artifacts_json, is_late, is_authoritative, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'COMPLETED', '摘要', ?, '[]', 0, 1, ?)`)
      .run(`result-${options.workId}`, `run-${options.workId}`, `action-${options.workId}`,
        workbenchId, options.workId, options.partnerRevisionId, `body-${options.workId}`, NOW);
    connection.prepare(`INSERT INTO partner_result_events
      (event_id, run_id, workbench_id, work_id, partner_revision_id, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?)`)
      .run(`event-${options.workId}`, `run-${options.workId}`, workbenchId,
        options.workId, options.partnerRevisionId, NOW);
    if (options.absorbed) {
      connection.prepare(`INSERT INTO joi_goal_result_members (original_input_id, event_id, revision)
        VALUES (?, ?, 1)`).run(options.goalInputId, `event-${options.workId}`);
    }
  });
}

function harnessSnapshot(fixture: RuntimeFixture, goalInputId: string): Record<string, unknown> {
  return fixture.database.transaction((connection) => connection.prepare(
    `SELECT status, cleared_at, reviewed_revision, feedback_recorded_at FROM joi_harness_maps
      WHERE goal_input_id = ?`).get(goalInputId)) as Record<string, unknown>;
}

function seedHistoricalWorkResult(fixture: RuntimeFixture, options: {
  isLate: number;
  status: "WAITING_INPUT" | "WAITING_AUTH" | "COMPLETED";
  workId: string;
}): void {
  const { isLate, status, workId } = options;
  const attemptId = `historical-attempt-${workId}`;
  const actionId = `historical-action-${workId}`;
  const runId = `historical-run-${workId}`;
  const resultId = `historical-result-${workId}`;
  fixture.database.transaction((connection) => {
    connection.prepare(`INSERT INTO dispatch_attempts
      (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision,
       action_id, status, created_at, updated_at)
      SELECT ?, dispatch_plan_id, work_id, partner_revision_id, registry_revision, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ',created_at,'-1 second'), updated_at
        FROM dispatch_attempts WHERE dispatch_attempt_id = ?`)
      .run(attemptId, actionId, status, `attempt-${workId}`);
    connection.prepare(`INSERT INTO partner_runs
      (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind,
       external_run_id, status, created_at, updated_at)
      SELECT ?, ?, ?, workbench_id, work_id, partner_revision_id, kind, ?, ?, created_at, updated_at
        FROM partner_runs WHERE run_id = ?`)
      .run(runId, attemptId, actionId, `local:${runId}`, status, `run-${workId}`);
    connection.prepare(`INSERT INTO work_results
      (result_id, run_id, action_id, workbench_id, work_id, partner_revision_id, status, summary,
       body_ref, artifacts_json, is_late, is_authoritative, created_at)
      SELECT ?, ?, ?, workbench_id, work_id, partner_revision_id, ?, '', body_ref, '[]', ?, 1, created_at
        FROM work_results WHERE result_id = ?`)
      .run(resultId, runId, actionId, status, isLate, `result-${workId}`);
    connection.prepare(`INSERT INTO partner_result_events
      (event_id, run_id, workbench_id, work_id, partner_revision_id, status, created_at)
      SELECT ?, run_id, workbench_id, work_id, partner_revision_id, status, created_at
        FROM work_results WHERE result_id = ?`)
      .run(`historical-event-${workId}`, resultId);
  });
}

async function seedQuarantinedReview(fixture: RuntimeFixture, repository: SqliteJoiHarnessRepository, gate: "missing" | "open" | "waiting") {
  const goalInputId = "goal-explicit-review-recovery";
  fixture.clock.advance(Date.parse(NOW) - fixture.clock.now().getTime());
  const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
  await repository.createMap({ workbenchId, goalInputId, now: NOW });
  seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
  const partner = await fixture.partners.add({ capabilities: [], displayName: "Saved evidence", kind: "local-pi", skills: [], tools: [] });
  seedCompletedWorkWithResult(fixture, { absorbed: true, goalInputId, partnerRevisionId: partner.partnerRevisionId, workId: "saved-work" });
  fixture.database.transaction((db) => {
    if (gate === "open") {
      db.prepare("INSERT INTO joi_goal_execution_gates (goal_input_id, question_id, question_version, status, reason_code, created_at, updated_at) VALUES (?, 'old-question', 3, 'OPEN', 'question_required', ?, ?)")
        .run(goalInputId, NOW, NOW);
      db.prepare("INSERT INTO joi_inbox_messages (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at) VALUES (?, 'old-resume', 'saved answer', 'CONSUMED', ?, ?, ?, ?)")
        .run("joi_goal_resume:goal:" + goalInputId + ":v3", workbenchId, goalInputId, NOW, NOW);
    }
  });
  await repository.synchronizeWorkPaths({ now: NOW });
  const [digest] = await repository.listReviewDigests();
  if (digest === undefined) throw new Error("review digest missing");
  const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
  if (reviewInputId === null) throw new Error("review input missing");
  fixture.database.transaction((db) => {
    db.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
    db.prepare("INSERT INTO joi_turns (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at) VALUES ('historical-review', ?, ?, 'historical-review', 'FAILED', 1, ?, ?)")
      .run(reviewInputId, workbenchId, NOW, NOW);
  });
  const [candidate] = await repository.listReviewRecoveries();
  if (candidate === undefined) throw new Error("recovery candidate missing");
  expect(await repository.reconcileReview({ candidate, now: NOW })).toEqual({ action: "QUARANTINED" });
  if (gate !== "waiting") fixture.database.transaction((db) => {
    if (gate === "missing") db.prepare("DELETE FROM joi_goal_execution_gates WHERE goal_input_id = ?").run(goalInputId);
    else db.prepare("UPDATE joi_goal_execution_gates SET question_id = 'old-question', question_version = 3, status = 'OPEN', reason_code = 'question_required' WHERE goal_input_id = ?").run(goalInputId);
  });
  const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
  const goal = feed.goals.find((item) => item.goalId === goalInputId);
  const question = goal?.status === "NEEDS_ATTENTION" ? goal.clarification : undefined;
  if (typeof question?.questionId !== "string" || typeof question.questionVersion !== "number") throw new Error("recovery question missing");
  return { candidate, goalInputId, reviewInputId, workbenchId, question: { questionId: question.questionId, questionVersion: question.questionVersion } };
}

describe("SqliteJoiHarnessRepository", () => {
  let fixture: RuntimeFixture;
  let repository: SqliteJoiHarnessRepository;

  beforeEach(async () => {
    fixture = await createRuntimeFixture();
    repository = new SqliteJoiHarnessRepository(fixture.database);
  });

  afterEach(async () => {
    await fixture.close();
  });

  it.each(["CONTINUE", "ACCEPT_CURRENT"] as const)("asks the user to extend or accept an exhausted continuation (%s), preserving the current result without calling a model", async choice => {
    const goalInputId = "goal-partial-settlement";
    const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
    await repository.createMap({ workbenchId, goalInputId, now: NOW });
    seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
    const partner = await fixture.partners.add({ capabilities: [], displayName: "Synthetic", kind: "local-pi", skills: [], tools: [] });
    seedCompletedWorkWithResult(fixture, { absorbed: true, goalInputId, partnerRevisionId: partner.partnerRevisionId, workId: "partial-delivery" });
    await repository.synchronizeWorkPaths({ now: NOW });
    fixture.database.transaction(db => {
      db.prepare("UPDATE joi_harness_maps SET continuation_used=continuation_allowance WHERE goal_input_id=?").run(goalInputId);
      db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS' WHERE goal_input_id=?").run(goalInputId);
    });
    const store = new SqliteGoalLivenessStore(fixture.database);
    const hasReadySource = vi.fn(() => Promise.resolve(false));
    await new GoalLivenessComponent({ store, gate: { hasReadySource } }).update({ clock: fixture.clock, now: new Date(Date.parse(NOW)+180_000), tickId: 1 });
    expect(hasReadySource).not.toHaveBeenCalled();
    expect(fixture.database.transaction(db => db.prepare("SELECT disposition,completion_summary FROM joi_current_goal_outcomes WHERE input_id=?").get(goalInputId)))
      .toMatchObject({ disposition: "CONTINUE", completion_summary: "一层完成" });
    expect(harnessSnapshot(fixture, goalInputId)).toMatchObject({ status: "ACTIVE" });
    const seed = (await repository.listContinuationDecisionSeeds())[0];
    if (seed === undefined) throw new Error("Continuation decision missing");
    expect(seed).toMatchObject({ goalInputId, resultRevision: 1 });
    const now = new Date(Date.parse(NOW)+180_000).toISOString();
    await expect(repository.requestContinuationDecision({ now, seed })).resolves.toBe(true);
    await expect(repository.requestContinuationDecision({ now, seed })).resolves.toBe(false);
    expect(await store.load(goalInputId, now)).toMatchObject({ policyClass: "WAITING_USER" });
    expect(fixture.database.transaction(db => db.prepare("SELECT kind,status FROM joi_user_action_requests WHERE input_id=?").get(goalInputId)))
      .toEqual({ kind: "GOAL_CONTINUATION", status: "OPEN" });
    const question = fixture.database.transaction(db => db.prepare("SELECT question_id,question_version FROM joi_goal_execution_gates WHERE goal_input_id=?").get(goalInputId));
    if (typeof question?.question_id !== "string" || typeof question.question_version !== "number") throw new Error("Continuation question missing");
    expect(await new SqliteJoiInboxRepository(fixture.database, fixture.clock).clarify(goalInputId, {
      actionChoice: choice, expectedQuestionId: question.question_id, expectedQuestionVersion: question.question_version,
    })).not.toBeNull();
    expect(fixture.database.transaction(db => db.prepare("SELECT disposition FROM joi_current_goal_outcomes WHERE input_id=?").get(goalInputId)))
      .toEqual({ disposition: choice === "CONTINUE" ? "CONTINUE" : "ACCEPTED_WITH_GAPS" });
    if (choice === "CONTINUE") expect(await repository.listReviewDigests()).toEqual([expect.objectContaining({ goalInputId })]);
    else expect(await store.load(goalInputId, now)).toMatchObject({ policyClass: "FINISHED", detailedState: "COMPLETED_WITH_GAPS" });
  });

  it("preserves a blocked partial delivery for the user's decision after effective recovery is exhausted", async () => {
    const goalInputId = "goal-blocked-partial-settlement";
    const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
    await repository.createMap({ workbenchId, goalInputId, now: NOW });
    seedCompletedLayer(fixture, goalInputId, 1, "BLOCKED");
    const partner = await fixture.partners.add({ capabilities: [], displayName: "Synthetic", kind: "local-pi", skills: [], tools: [] });
    seedCompletedWorkWithResult(fixture, { absorbed: true, goalInputId, partnerRevisionId: partner.partnerRevisionId, workId: "blocked-partial-delivery" });
    await repository.synchronizeWorkPaths({ now: NOW });
    fixture.database.transaction(db => db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS',no_progress_count=3 WHERE goal_input_id=?").run(goalInputId));
    const store = new SqliteGoalLivenessStore(fixture.database);
    const hasReadySource = vi.fn(() => Promise.resolve(false));
    const now = new Date(Date.parse(NOW)+180_000);
    await new GoalLivenessComponent({ store, gate: { hasReadySource } }).update({ clock: fixture.clock, now, tickId: 1 });
    expect(hasReadySource).not.toHaveBeenCalled();
    expect(await store.load(goalInputId, now.toISOString())).toMatchObject({ policyClass: "WAITING_USER", detailedState: "NEEDS_SUPPLEMENT" });
    expect(fixture.database.transaction(db => db.prepare("SELECT disposition FROM joi_goal_outcomes WHERE input_id=?").get(goalInputId)))
      .toEqual({ disposition: "BLOCKED" });
    expect(await repository.listContinuationDecisionSeeds()).toEqual([]);
  });

  it("asks a continuation decision after effective recovery is exhausted on CONTINUE even with allowance remaining", async () => {
    const goalInputId = "goal-recovery-continuation-decision";
    const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
    await repository.createMap({ workbenchId, goalInputId, now: NOW });
    seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
    fixture.database.transaction(db => {
      db.prepare("UPDATE joi_harness_maps SET reviewed_revision=1 WHERE goal_input_id=?").run(goalInputId);
      db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS',no_progress_count=3 WHERE goal_input_id=?").run(goalInputId);
    });
    const store = new SqliteGoalLivenessStore(fixture.database);
    const hasReadySource = vi.fn(() => Promise.resolve(false));
    const now = new Date(Date.parse(NOW)+180_000);
    await new GoalLivenessComponent({ store, gate: { hasReadySource } }).update({ clock: fixture.clock, now, tickId: 1 });
    expect(hasReadySource).not.toHaveBeenCalled();
    expect(await store.load(goalInputId, now.toISOString())).toMatchObject({ policyClass: "WAITING_USER", detailedState: "NEEDS_SUPPLEMENT" });
    const question = fixture.database.transaction(db => db.prepare("SELECT question_id,question_version FROM joi_goal_execution_gates WHERE goal_input_id=?").get(goalInputId));
    if (typeof question?.question_id !== "string" || typeof question.question_version !== "number") throw new Error("Continuation question missing");
    expect(await new SqliteJoiInboxRepository(fixture.database, fixture.clock).clarify(goalInputId, {
      actionChoice: "CONTINUE", expectedQuestionId: question.question_id, expectedQuestionVersion: question.question_version,
    })).not.toBeNull();
    expect(await store.load(goalInputId, now.toISOString())).toMatchObject({ noProgressCount: 0 });
    expect(await repository.listContinuationDecisionSeeds()).toEqual([]);
  });

  describe("adoption scan and map creation", () => {
    it("lists goals with dispatched Work and no map, skipping system inputs and canceled goals", async () => {
      seedGoal(fixture, { goalInputId: "goal-adopt", turn: true });
      seedGoal(fixture, { goalInputId: "goal-no-turn" });
      seedGoal(fixture, { goalInputId: "goal-canceled", status: "CONSUMED", turn: true });
      fixture.database.transaction((connection) => {
        connection.prepare(`UPDATE joi_inbox_messages SET canceled_at = ? WHERE input_id = 'goal-canceled'`).run(NOW);
        connection.prepare(`INSERT INTO joi_inbox_messages
          (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at)
          VALUES ('joi_result_input:goal:goal-adopt', 'key-synthetic', 'synthesis', 'CONSUMED', 'workbench-goal-adopt', 'goal-adopt', ?, ?)`)
          .run(NOW, NOW);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-synthetic', 'joi_result_input:goal:goal-adopt', 'workbench-goal-adopt', 's', 'COMPLETED', ?, ?)`)
          .run(NOW, NOW);
        const insertWork = connection.prepare(`INSERT INTO work_items
          (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          VALUES (?, ?, ?, 'Fixture Work', '{}', 'READ', 'COMPLETED', ?, ?)`);
        insertWork.run("work-adopt", "workbench-goal-adopt", "goal-adopt", NOW, NOW);
        insertWork.run("work-canceled", "workbench-goal-canceled", "goal-canceled", NOW, NOW);
        insertWork.run("work-synthetic", "workbench-goal-adopt", "joi_result_input:goal:goal-adopt", NOW, NOW);
      });
      expect(await repository.listGoalsWithoutMap()).toEqual([
        { workbenchId: "workbench-goal-adopt", goalInputId: "goal-adopt" },
      ]);
    });

    it("waits for dispatched Work on the original goal after clarification", async () => {
      seedGoal(fixture, { goalInputId: "goal-gated" });
      seedGoal(fixture, { goalInputId: "goal-resumed", turn: true });
      await new SqliteJoiInboxRepository(fixture.database, fixture.clock)
        .requireClarification("goal-gated", "workbench_selection_invalid");
      fixture.database.transaction((connection) => {
        for (const [inputId, turnId] of [
          ["joi_goal_resume:goal:goal-resumed:v1", "turn-resume"],
          ["joi_recovery:goal:goal-resumed:work:work-1", "turn-recovery"],
        ] as const) {
          connection.prepare(`INSERT INTO joi_inbox_messages
            (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at)
            VALUES (?, ?, 'continuation body', 'CONSUMED', 'workbench-goal-resumed', 'goal-resumed', ?, ?)`)
            .run(inputId, `key-${turnId}`, NOW, NOW);
          connection.prepare(`INSERT INTO joi_turns
            (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
            VALUES (?, ?, 'workbench-goal-resumed', 'session-continuation', 'COMPLETED', ?, ?)`)
            .run(turnId, inputId, NOW, NOW);
        }
      });

      expect(await repository.listGoalsWithoutMap()).toEqual([]);
      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-resumed', 'workbench-goal-resumed', 'goal-resumed', 'Fixture Work', '{}', 'READ', 'PLANNED', ?, ?)`)
        .run(NOW, NOW));
      expect(await repository.listGoalsWithoutMap()).toEqual([
        { workbenchId: "workbench-goal-resumed", goalInputId: "goal-resumed" },
      ]);
    });

    it("creates a map exactly once", async () => {
      seedGoal(fixture, { goalInputId: "goal-once", turn: true });
      expect(await repository.createMap({ workbenchId: "workbench-goal-once", goalInputId: "goal-once", now: NOW })).toBe(true);
      expect(await repository.createMap({ workbenchId: "workbench-goal-once", goalInputId: "goal-once", now: NOW })).toBe(false);
      expect(await repository.listGoalsWithoutMap()).toEqual([]);
    });
  });

  describe("home feed goal status", () => {
    it("keeps a direct-answer goal completed but reports a failed arrangement Turn as FAILED", async () => {
      // Mirrors the observed incident: one Turn consumed the inbox row with a text answer,
      // then the Turn that actually tried to dispatch died. The card must not keep claiming
      // attainment for a goal that stopped with no Work and no outcome. The control case is a
      // real answer, so it carries the turn completion a committed answer always leaves behind.
      const answered = seedGoal(fixture, {
        goalInputId: "goal-answered", status: "CONSUMED", turn: true, directAnswer: "已直接回答。",
      });
      await repository.createMap({ workbenchId: answered.workbenchId, goalInputId: "goal-answered", now: NOW });
      const stalled = seedGoal(fixture, { goalInputId: "goal-stalled", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId: stalled.workbenchId, goalInputId: "goal-stalled", now: NOW });
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_turns SET status = 'FAILED' WHERE turn_id = 'turn-goal-stalled'",
      ).run());

      const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      const statusOf = (goalId: string) => feed.goals.find((goal) => goal.goalId === goalId)?.status;
      expect(statusOf("goal-answered")).toBe("COMPLETED");
      expect(statusOf("goal-stalled")).toBe("FAILED");
    });

    it("reports a consumed goal that produced nothing as FAILED, and one mid-flight as ARRANGING", async () => {
      // The observed shape: a gate pauses the first dispatch, the user answers, and the resumed
      // Turn ends on prose that claims the Work "is already queued" without ever dispatching it.
      // Nothing is produced, so nothing may read as attained.
      seedGoal(fixture, { goalInputId: "goal-empty", status: "CONSUMED", turn: true });
      // Before that Turn ends it owns no Work at all, so no Work-derived branch speaks for it.
      // Calling it attained here is what put "已完成" on a card joi was still working on.
      seedGoal(fixture, { goalInputId: "goal-inflight", status: "CONSUMED", turn: true, turnStatus: "RUNNING" });

      const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      const statusOf = (goalId: string) => feed.goals.find((goal) => goal.goalId === goalId)?.status;
      expect(statusOf("goal-empty")).toBe("FAILED");
      expect(statusOf("goal-inflight")).toBe("ARRANGING");
    });

    it("reports a CONTINUE outcome on a closed map as completed, not as an unresolvable review", async () => {
      // A CONTINUE outcome is one evidence layer, and the card projects review while a live map
      // lets the harness adopt that layer. On a CLEARED map nothing can ever adopt it, so the same
      // projection strands the card behind a badge that can never resolve.
      const closed = seedGoal(fixture, { goalInputId: "goal-continue-closed", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId: closed.workbenchId, goalInputId: "goal-continue-closed", now: NOW });
      seedCompletedLayer(fixture, "goal-continue-closed", 1, "CONTINUE");
      forceMapCleared(fixture, "goal-continue-closed");
      const live = seedGoal(fixture, { goalInputId: "goal-continue-live", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId: live.workbenchId, goalInputId: "goal-continue-live", now: NOW });
      seedCompletedLayer(fixture, "goal-continue-live", 1, "CONTINUE");

      const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      const statusOf = (goalId: string) => feed.goals.find((goal) => goal.goalId === goalId)?.status;
      expect(statusOf("goal-continue-closed")).toBe("COMPLETED");
      expect(statusOf("goal-continue-live")).toBe("REVIEWING");
    });
  });

  describe("close-out race with in-flight results", () => {
    it.each([
      ["FAILED", "CONTINUE", "scan"],
      ["FAILED", "CONTINUE", "write-recheck"],
      ["UNKNOWN", "CONTINUE", "scan"],
      ["UNKNOWN", "CONTINUE", "write-recheck"],
      ["FAILED", "COMPLETED", "scan"],
      ["FAILED", "COMPLETED", "write-recheck"],
      ["UNKNOWN", "COMPLETED", "scan"],
      ["UNKNOWN", "COMPLETED", "write-recheck"],
    ] as const)("waits for unabsorbed %s results with outcome=%s during %s", async (status, disposition, stage) => {
      const goalInputId = "goal-pending-terminal-result";
      const workId = "work-pending-terminal-result";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, disposition);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('settled-terminal-review', ?, ?, 'terminal-review', 'COMPLETED', 1, ?, ?)`)
          .run(reviewInputId, workbenchId, NOW, NOW);
      });
      const [candidate] = await repository.listReviewRecoveries();
      expect(candidate?.action).toBe(disposition === "COMPLETED" ? "AUTO_CLEAR" : "QUARANTINE");
      if (candidate === undefined) throw new Error("review recovery missing");
      const partner = await fixture.partners.add({
        capabilities: [], displayName: "分析搭档", kind: "local-pi", skills: [], tools: [],
      });
      seedCompletedWorkWithResult(fixture, { absorbed: false, goalInputId, partnerRevisionId: partner.partnerRevisionId, workId });
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE work_items SET status = 'FAILED' WHERE work_id = ?").run(workId);
        connection.prepare("UPDATE partner_runs SET status = ? WHERE work_id = ?").run(status, workId);
        connection.prepare("UPDATE work_results SET status = ? WHERE work_id = ?").run(status, workId);
        connection.prepare("UPDATE partner_result_events SET status = ? WHERE work_id = ?").run(status, workId);
      });
      await repository.synchronizeWorkPaths({ now: NOW });
      if (stage === "scan") expect(await repository.listReviewRecoveries()).toEqual([]);
      else expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();

      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const synthesisId = await inbox.enqueuePartnerResult({
        workbenchId, eventId: `event-${workId}`, resultId: `result-${workId}`, status, summary: "失败结果", workId,
      });
      expect(synthesisId).not.toBeNull();
      expect(fixture.database.transaction((connection) => connection.prepare(`SELECT revision, synthesized_revision
        FROM joi_goal_result_sets WHERE original_input_id = ?`).get(goalInputId)))
        .toEqual({ revision: 2, synthesized_revision: 1 });
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT status FROM work_items WHERE work_id = ?").get(workId))).toEqual({ status: "FAILED" });
      expect(await repository.listReviewRecoveries()).toEqual([]);
    });

    it("withholds AUTO_CLEAR until the result set has absorbed every completed result", async () => {
      // The incident: a Work turned COMPLETED, the close-out read the still-stale result set as
      // "facts complete" and cleared the map, and the synthesis landing 16ms later published a
      // revision the map had already outrun. Both arms pin the same facts and differ only in
      // whether the member row exists yet.
      const partner = await fixture.partners.add({
        capabilities: [], displayName: "分析搭档", kind: "local-pi", skills: [], tools: [],
      });
      // Both arms pin identical close-out facts — every Work terminal, the revision synthesized
      // and reviewed, the outcome COMPLETED — and differ only in whether the member row that
      // proves the result was absorbed exists yet.
      for (const goalInputId of ["goal-inflight", "goal-absorbed"]) {
        seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
        await repository.createMap({ workbenchId: `workbench-${goalInputId}`, goalInputId, now: NOW });
        seedCompletedLayer(fixture, goalInputId, 1);
        const [digest] = await repository.listReviewDigests();
        if (digest === undefined) throw new Error("review digest missing");
        const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
        if (reviewInputId === null) throw new Error("review input missing");
        fixture.database.transaction((connection) => {
          connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
          connection.prepare(`INSERT INTO joi_turns
            (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'COMPLETED', 1, ?, ?)`).run(
            `turn-${goalInputId}-review`, reviewInputId, `workbench-${goalInputId}`,
            `session-${goalInputId}-review`, NOW, NOW,
          );
        });
      }
      seedCompletedWorkWithResult(fixture, {
        absorbed: false, goalInputId: "goal-inflight", partnerRevisionId: partner.partnerRevisionId, workId: "work-inflight",
      });
      seedCompletedWorkWithResult(fixture, {
        absorbed: true, goalInputId: "goal-absorbed", partnerRevisionId: partner.partnerRevisionId, workId: "work-absorbed",
      });
      // A terminal Work with no path of its own is an unresolved fact in its own right, which
      // would quarantine the candidate for an unrelated reason and hide what this arm tests.
      await repository.synchronizeWorkPaths({ now: NOW });

      const candidates = await repository.listReviewRecoveries();
      expect(candidates.map((candidate) => candidate.digest.goalInputId)).toEqual(["goal-absorbed"]);
      expect(candidates[0]).toMatchObject({ action: "AUTO_CLEAR", reasonCode: "review_facts_complete" });

      seedCompletedWorkWithResult(fixture, {
        absorbed: false, goalInputId: "goal-absorbed", partnerRevisionId: partner.partnerRevisionId, workId: "work-arrived-after-scan",
      });
      await repository.synchronizeWorkPaths({ now: NOW });
      const candidate = candidates[0];
      if (candidate === undefined) throw new Error("review recovery missing");
      expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();
      expect(harnessSnapshot(fixture, "goal-absorbed")).toMatchObject({ status: "ACTIVE" });
    });

    it.each([
      ["WAITING_INPUT", 0, "scan"],
      ["WAITING_INPUT", 0, "write-recheck"],
      ["WAITING_AUTH", 0, "scan"],
      ["WAITING_AUTH", 0, "write-recheck"],
      ["COMPLETED", 1, "scan"],
      ["COMPLETED", 1, "write-recheck"],
    ] as const)("ignores historical %s results with isLate=%i during %s", async (status, isLate, stage) => {
      const goalInputId = "goal-review-history";
      const workId = "work-review-history";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      const partner = await fixture.partners.add({
        capabilities: [], displayName: "分析搭档", kind: "local-pi", skills: [], tools: [],
      });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1);
      const digest = (await repository.listReviewDigests())[0];
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, review_replay_safe, created_at, updated_at)
          VALUES ('review-history-failed', ?, ?, 'review-history-session', 'FAILED', 1, 1, ?, ?)`)
          .run(reviewInputId, workbenchId, NOW, NOW);
      });
      seedCompletedWorkWithResult(fixture, {
        absorbed: true, goalInputId, partnerRevisionId: partner.partnerRevisionId, workId,
      });
      await repository.synchronizeWorkPaths({ now: NOW });
      const scannedCandidate = (await repository.listReviewRecoveries())[0];
      expect(scannedCandidate).toMatchObject({ action: "AUTO_CLEAR", reasonCode: "review_facts_complete" });

      seedHistoricalWorkResult(fixture, { isLate, status, workId });
      const candidate = stage === "scan" ? (await repository.listReviewRecoveries())[0] : scannedCandidate;
      expect(candidate).toMatchObject({ action: "AUTO_CLEAR", reasonCode: "review_facts_complete" });
      if (candidate === undefined) throw new Error("review recovery missing");
      expect(await repository.reconcileReview({ candidate, now: NOW })).toEqual({ action: "AUTO_CLEARED" });
      const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      expect(feed.goals.find((goal) => goal.goalId === goalInputId)).toMatchObject({ status: "COMPLETED" });
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT COUNT(*) AS count FROM joi_goal_result_members WHERE original_input_id = ?").get(goalInputId)))
        .toEqual({ count: 1 });
      expect(await repository.listReviewRecoveries()).toEqual([]);
      expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();
    });

    it("re-opens a map that was closed while a newer layer was still arriving", async () => {
      seedGoal(fixture, { goalInputId: "goal-reopen", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-reopen", goalInputId: "goal-reopen", now: NOW });
      // The close-out ran against revision 1 and cleared the map; the synthesis that landed right
      // after published revision 2, which no scan can adopt while the map stays CLEARED.
      seedCompletedLayer(fixture, "goal-reopen", 2);
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_harness_maps SET reviewed_revision = 1 WHERE goal_input_id = 'goal-reopen'",
      ).run());
      forceMapCleared(fixture, "goal-reopen");

      const seeds = await repository.listUnreviewedClearedMaps();
      expect(seeds).toEqual([{ goalInputId: "goal-reopen", resultRevision: 2, workbenchId: "workbench-goal-reopen" }]);
      const seed = seeds[0];
      if (seed === undefined) throw new Error("unreviewed cleared map missing");
      expect(await repository.reopenUnreviewedMap({ now: NOW, seed })).toBe(true);
      expect(harnessSnapshot(fixture, "goal-reopen")).toMatchObject({
        cleared_at: null, feedback_recorded_at: null, reviewed_revision: 1, status: "ACTIVE",
      });
      // The point of re-opening: the ordinary review scan reaches the layer it outran.
      expect((await repository.listReviewDigests()).map((digest) => digest.resultRevision)).toEqual([2]);
      // Re-opening is one-way — the map is ACTIVE now, so the scan must not offer it again.
      expect(await repository.listUnreviewedClearedMaps()).toEqual([]);
      expect(await repository.reopenUnreviewedMap({ now: NOW, seed })).toBe(false);
    });

    it("leaves a map that closed on its own revision alone", async () => {
      const settled = seedGoal(fixture, { goalInputId: "goal-settled", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId: settled.workbenchId, goalInputId: "goal-settled", now: NOW });
      seedCompletedLayer(fixture, "goal-settled", 1);
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_harness_maps SET reviewed_revision = 1 WHERE goal_input_id = 'goal-settled'",
      ).run());
      forceMapCleared(fixture, "goal-settled");
      // A goal the user revoked mid-layer must not be re-opened either.
      const revoked = seedGoal(fixture, { goalInputId: "goal-revoked", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId: revoked.workbenchId, goalInputId: "goal-revoked", now: NOW });
      seedCompletedLayer(fixture, "goal-revoked", 2);
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_harness_maps SET reviewed_revision = 1 WHERE goal_input_id = 'goal-revoked'",
      ).run());
      forceMapCleared(fixture, "goal-revoked");
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_inbox_messages SET canceled_at = ? WHERE input_id = 'goal-revoked'",
      ).run(NOW));

      expect(await repository.listUnreviewedClearedMaps()).toEqual([]);
    });
  });

  describe("routes a finished review leaves open", () => {
    const REVIEW = "joi_harness_review:goal:goal-finished-paths:r1";

    /** A goal whose review ran to its end, with one route the work moved past still open. */
    async function seedFinishedGoalWithOpenRoute(): Promise<void> {
      seedGoal(fixture, { goalInputId: "goal-finished-paths", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-finished-paths", goalInputId: "goal-finished-paths", now: NOW });
      seedCompletedLayer(fixture, "goal-finished-paths", 1);
      fixture.database.transaction((connection) => {
        // The review's input row being CONSUMED is the only proof it finished: `reviewed_revision`
        // advances when the review is queued, not when it ends.
        connection.prepare(`INSERT INTO joi_inbox_messages
          (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at)
          VALUES (?, 'key-finished-review', 'review', 'CONSUMED', 'workbench-goal-finished-paths', 'goal-finished-paths', ?, ?)`)
          .run(REVIEW, NOW, NOW);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-finished-review', ?, 'workbench-goal-finished-paths', 'session-review', 'COMPLETED', ?, ?)`)
          .run(REVIEW, NOW, NOW);
        connection.prepare("UPDATE joi_harness_maps SET reviewed_revision = 1 WHERE goal_input_id = 'goal-finished-paths'").run();
        connection.prepare(`INSERT INTO joi_harness_paths
          (path_id, goal_input_id, layer, title, status, created_at, updated_at)
          VALUES ('stale-route', 'goal-finished-paths', 1, '被工作越过的路线', 'OPEN', ?, ?)`).run(NOW, NOW);
      });
    }

    it("closes a route no later review would ever come back for", async () => {
      await seedFinishedGoalWithOpenRoute();

      const seeds = await repository.listFinishedGoalsWithOpenPaths();
      expect(seeds).toEqual([{
        goalInputId: "goal-finished-paths",
        openPaths: 1,
        workbenchId: "workbench-goal-finished-paths",
      }]);
      const seed = seeds[0];
      if (seed === undefined) throw new Error("finished goal seed missing");
      expect(await repository.closeFinishedGoalPaths({ now: NOW, seed })).toBe(1);

      // Closing the route is what lets the ordinary close-out read the facts as complete — the
      // predicate wanted every path closed, and no review would ever have come back to close it.
      expect((await repository.listReviewRecoveries()).map((candidate) => candidate.digest.goalInputId))
        .toContain("goal-finished-paths");
      // Idempotent, and there is nothing left for a second pass to close.
      expect(await repository.closeFinishedGoalPaths({ now: NOW, seed })).toBe(0);
    });

    it("leaves a goal alone once it has work running again", async () => {
      await seedFinishedGoalWithOpenRoute();
      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-running', 'workbench-goal-finished-paths', 'goal-finished-paths', '又在跑了', '{}', 'READ', 'RUNNING', ?, ?)`)
        .run(NOW, NOW));

      // A goal that is running again keeps its routes: the scan skips it, and the write re-reads
      // the same facts before touching anything.
      expect(await repository.listFinishedGoalsWithOpenPaths()).toEqual([]);
      expect(await repository.closeFinishedGoalPaths({
        now: NOW,
        seed: { goalInputId: "goal-finished-paths", openPaths: 1, workbenchId: "workbench-goal-finished-paths" },
      })).toBe(0);
    });
  });

  describe("completion feedback", () => {
    it("appends one entry to the workbench task summary exactly once per cleared map", async () => {
      seedGoal(fixture, { goalInputId: "goal-feedback", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-feedback", goalInputId: "goal-feedback", now: NOW });
      forceMapCleared(fixture, "goal-feedback");
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id='goal-feedback'").run());
      expect(await repository.listFeedbackTargets()).toEqual([{
        workbenchId: "workbench-goal-feedback",
        completionSummary: "",
        destination: null,
        goalInputId: "goal-feedback",
      }]);
      expect(await repository.recordCompletionFeedback({
        workbenchId: "workbench-goal-feedback", entry: "[2026-08-06] 「目标」达成：收尾", goalInputId: "goal-feedback", now: NOW,
      })).toBe(true);
      expect(await repository.recordCompletionFeedback({
        workbenchId: "workbench-goal-feedback", entry: "重复写入", goalInputId: "goal-feedback", now: NOW,
      })).toBe(false);
      const summary = fixture.database.transaction((connection) => connection.prepare(
        "SELECT task_summary FROM workbenches WHERE workbench_id = 'workbench-goal-feedback'",
      ).get()) as { task_summary: string };
      expect(summary.task_summary).toBe("[2026-08-06] 「目标」达成：收尾");
      expect(await repository.listFeedbackTargets()).toEqual([]);
    });

    it("keeps only the trailing 2000 characters of the task summary", async () => {
      seedGoal(fixture, { goalInputId: "goal-trim", turn: true });
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE workbenches SET task_summary = ? WHERE workbench_id = 'workbench-goal-trim'",
      ).run("A".repeat(2_500)));
      await repository.createMap({ workbenchId: "workbench-goal-trim", goalInputId: "goal-trim", now: NOW });
      forceMapCleared(fixture, "goal-trim");
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id='goal-trim'").run());
      await repository.recordCompletionFeedback({
        workbenchId: "workbench-goal-trim", entry: "TAIL", goalInputId: "goal-trim", now: NOW,
      });
      const summary = fixture.database.transaction((connection) => connection.prepare(
        "SELECT task_summary FROM workbenches WHERE workbench_id = 'workbench-goal-trim'",
      ).get()) as { task_summary: string };
      expect(summary.task_summary).toHaveLength(2_000);
      expect(summary.task_summary.endsWith("TAIL")).toBe(true);
    });

    it("marks accepted incomplete evidence so feedback cannot claim full attainment", async () => {
      seedGoal(fixture, { goalInputId: "goal-feedback-gaps", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-feedback-gaps", goalInputId: "goal-feedback-gaps", now: NOW });
      seedCompletedLayer(fixture, "goal-feedback-gaps", 1, "ACCEPTED_WITH_GAPS");
      forceMapCleared(fixture, "goal-feedback-gaps");
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id='goal-feedback-gaps'").run());

      expect(await repository.listFeedbackTargets()).toEqual([{
        acceptedWithGaps: true,
        workbenchId: "workbench-goal-feedback-gaps",
        completionSummary: "一层完成",
        destination: null,
        goalInputId: "goal-feedback-gaps",
      }]);
    });
  });

  describe("trivial map garbage collection", () => {
    it("clears empty maps of consumed goals and skips maps with content", async () => {
      seedGoal(fixture, { goalInputId: "goal-trivial", status: "CONSUMED", turn: true });
      seedGoal(fixture, { goalInputId: "goal-named", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-trivial", goalInputId: "goal-trivial", now: NOW });
      await repository.createMap({ workbenchId: "workbench-goal-named", goalInputId: "goal-named", now: NOW });
      await repository.nameDestination({ destination: "有名字的地图", goalInputId: "goal-named", turnId: "turn-goal-named" });
      expect(await repository.listTrivialMapCandidates()).toEqual([{ goalInputId: "goal-trivial" }]);
      expect(await repository.clearTrivialMap({ goalInputId: "goal-trivial", now: NOW })).toBe(true);
      expect(await repository.clearTrivialMap({ goalInputId: "goal-trivial", now: NOW })).toBe(false);
      // Trivially cleared maps never enter the feedback queue.
      expect(await repository.listFeedbackTargets()).toEqual([]);
    });
  });

  describe("reasoning-side writes", () => {
    it("auto-creates the map on first write and rejects oversized destinations", async () => {
      seedGoal(fixture, { goalInputId: "goal-dest", turn: true });
      await expect(repository.nameDestination({
        destination: "x".repeat(241), goalInputId: "goal-dest", turnId: "turn-goal-dest",
      })).rejects.toMatchObject({ code: "harness_destination_invalid" });
      const named = await repository.nameDestination({
        destination: "分析股票 688141", goalInputId: "goal-dest", turnId: "turn-goal-dest",
      });
      expect(named).toEqual({ destination: "分析股票 688141", revision: 1 });
      expect(await repository.listGoalsWithoutMap()).toEqual([]);
    });

    it("charts and closes paths, rejecting work from other goals", async () => {
      seedGoal(fixture, { goalInputId: "goal-path", turn: true });
      seedGoal(fixture, { goalInputId: "goal-other", turn: true });
      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-other', 'workbench-goal-other', 'goal-other', 'other work', '{}', 'READ', 'COMPLETED', ?, ?)`)
        .run(NOW, NOW));
      const opened = await repository.chartPath({
        goalInputId: "goal-path",
        open: { layer: 1, title: "先收集资料" },
        turnId: "turn-goal-path",
      });
      expect(opened.status).toBe("OPEN");
      await expect(repository.chartPath({
        goalInputId: "goal-path",
        open: { layer: 1, title: "跨 goal 的 work", workId: "work-other" },
        turnId: "turn-goal-path",
      })).rejects.toMatchObject({ code: "harness_path_invalid" });
      await expect(repository.chartPath({
        goalInputId: "goal-path",
        open: { layer: Number.MAX_SAFE_INTEGER + 1, title: "层数越界" },
        turnId: "turn-goal-path",
      })).rejects.toMatchObject({ code: "harness_path_invalid" });
      const closed = await repository.chartPath({
        close: { pathId: opened.pathId, status: "CLOSED" },
        goalInputId: "goal-path",
        turnId: "turn-goal-path",
      });
      expect(closed.status).toBe("CLOSED");
      await expect(repository.chartPath({
        close: { pathId: opened.pathId, status: "CLOSED" },
        goalInputId: "goal-path",
        turnId: "turn-goal-path",
      })).rejects.toMatchObject({ code: "harness_path_invalid" });
    });

    it("records decisions and optionally closes a path", async () => {
      seedGoal(fixture, { goalInputId: "goal-decision", turn: true });
      const opened = await repository.chartPath({
        goalInputId: "goal-decision",
        open: { layer: 1, title: "待决策路径" },
        turnId: "turn-goal-decision",
      });
      const recorded = await repository.recordDecision({
        closePathId: opened.pathId,
        detail: "细节",
        goalInputId: "goal-decision",
        kind: "APPROACH",
        summary: "采用轻量方案",
        turnId: "turn-goal-decision",
      });
      expect(recorded.decisionId).toBeTypeOf("string");
      const projection = await repository.loadGoalProjections();
      expect(projection).toHaveLength(1);
      expect(projection[0]).toMatchObject({
        decisionCount: 1,
        goalInputId: "goal-decision",
        openPathCount: 0,
        topPaths: [{ pathId: opened.pathId, status: "CLOSED", title: "待决策路径" }],
      });
      await expect(repository.recordDecision({
        goalInputId: "goal-decision", kind: "BOGUS" as never, summary: "非法类型", turnId: "turn-goal-decision",
      })).rejects.toMatchObject({ code: "harness_decision_invalid" });
    });

    it("notes fog and graduates it into an open path exactly once", async () => {
      seedGoal(fixture, { goalInputId: "goal-fog", turn: true });
      const noted = await repository.noteFog({ goalInputId: "goal-fog", note: "数据源还不明确", turnId: "turn-goal-fog" });
      const graduated = await repository.graduateFog({
        fogId: noted.fogId,
        goalInputId: "goal-fog",
        layer: 2,
        title: "确认数据源",
        turnId: "turn-goal-fog",
      });
      expect(graduated.pathId).toBeTypeOf("string");
      await expect(repository.graduateFog({
        fogId: noted.fogId, goalInputId: "goal-fog", layer: 2, title: "重复晋升", turnId: "turn-goal-fog",
      })).rejects.toMatchObject({ code: "harness_fog_invalid" });
      const projection = await repository.loadGoalProjections();
      expect(projection[0]).toMatchObject({ currentLayer: 2, fogCount: 0, openPathCount: 1 });
    });

    it("continues a reopened goal beyond layer 32 and keeps the earlier paths", async () => {
      const goalInputId = "goal-deep-followup";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      const turnId = `turn-${goalInputId}`;
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      const old = await repository.chartPath({ goalInputId, turnId, open: { layer: 32, title: "Previous layer" } });
      await repository.chartPath({ goalInputId, turnId, close: { pathId: old.pathId, status: "CLOSED" } });
      forceMapCleared(fixture, goalInputId);
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await expect(inbox.retry(goalInputId, { text: "Verify the newest evidence" })).resolves.toMatchObject({ status: "PENDING" });
      const next = await repository.chartPath({ goalInputId, turnId, open: { layer: 33, title: "Follow-up path" } });
      const { fogId } = await repository.noteFog({ goalInputId, turnId, note: "One unknown" });
      const graduated = await repository.graduateFog({ fogId, goalInputId, turnId, title: "Investigate alongside the open path" });
      await repository.chartPath({ goalInputId, turnId, close: { pathId: next.pathId, status: "CLOSED" } });
      await repository.chartPath({ goalInputId, turnId, close: { pathId: graduated.pathId, status: "CLOSED" } });
      const laterFog = await repository.noteFog({ goalInputId, turnId, note: "Later unknown" });
      await repository.graduateFog({ fogId: laterFog.fogId, goalInputId, turnId, title: "Investigate after settlement" });
      const detail = await new SqliteJoiHomeFeedRepository(fixture.database).loadGoalDetail(goalInputId, { offset: 0, limit: 10 });
      expect(detail?.harness).toMatchObject({ currentLayer: 34, pathCount: 4 });
      expect(detail?.harness?.paths.map(path => path.layer)).toEqual([34, 33, 33, 32]);
      expect(detail?.harness?.paths.at(-1)).toMatchObject({ pathId: old.pathId, status: "CLOSED" });
    });

    it("refuses map writes once the map is cleared", async () => {
      seedGoal(fixture, { goalInputId: "goal-cleared", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-cleared", goalInputId: "goal-cleared", now: NOW });
      forceMapCleared(fixture, "goal-cleared");
      await expect(repository.noteFog({
        goalInputId: "goal-cleared", note: "清空后不应再记录", turnId: "turn-goal-cleared",
      })).rejects.toBeInstanceOf(DomainError);
    });
  });

  describe("review enqueue gates", () => {
    it("REV-01 starts a review without replaying the result digest or a legacy queued body", async () => {
      const goalInputId = "goal-review-latest-evidence";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 10);
      const partner = await fixture.partners.add({ capabilities: [], displayName: "Evidence", kind: "local-pi", skills: [], tools: [] });
      for (let revision = 1; revision <= 10; revision += 1) {
        const workId = `evidence-${String(revision).padStart(2, "0")}`;
        seedCompletedWorkWithResult(fixture, { absorbed: true, goalInputId, partnerRevisionId: partner.partnerRevisionId, workId });
        fixture.database.transaction((db) => {
          db.prepare("UPDATE joi_goal_result_members SET revision = ? WHERE original_input_id = ? AND event_id = ?")
            .run(revision, goalInputId, `event-${workId}`);
          db.prepare("UPDATE work_results SET summary = ? WHERE result_id = ?")
            .run(revision === 10 ? "已补齐关键缺口" : "已有证据", `result-${workId}`);
        });
      }
      const otherGoalInputId = "goal-other-evidence";
      seedGoal(fixture, { goalInputId: otherGoalInputId, status: "CONSUMED", turn: true });
      seedCompletedLayer(fixture, otherGoalInputId, 1);
      seedCompletedWorkWithResult(fixture, { absorbed: true, goalInputId: otherGoalInputId, partnerRevisionId: partner.partnerRevisionId, workId: "other-evidence" });

      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const inputId = await repository.enqueueReview({ digest, now: NOW });
      const review = fixture.database.transaction((db) => db.prepare("SELECT body FROM joi_inbox_messages WHERE input_id = ?").get(inputId)) as { body: string };
      expect(review.body).toContain("roadmap");
      expect(review.body).not.toContain("已补齐关键缺口");
      fixture.database.transaction(db => db.prepare("UPDATE joi_inbox_messages SET body=? WHERE input_id=?")
        .run("LEGACY_REVIEW_REPORT ".repeat(50_000),inputId));
      const inbox = new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      const input = await inbox.loadInput(inputId ?? "");
      expect(input?.body).not.toContain("LEGACY_REVIEW_REPORT");
      expect(input?.body).toContain("resultRevision=10");
      expect(input?.goalContext).toBeUndefined();
      expect(input?.resultRevision).toBeUndefined();
    });

    it("posts exactly one review input per completed result layer", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review", now: NOW });
      seedCompletedLayer(fixture, "goal-review", 1);
      const digests = await repository.listReviewDigests();
      expect(digests).toHaveLength(1);
      const firstDigest = digests[0];
      if (firstDigest === undefined) throw new Error("review digest missing");
      expect(firstDigest).toMatchObject({
        workbenchId,
        goalInputId: "goal-review",
        resultRevision: 1,
      });
      const inputId = await repository.enqueueReview({ digest: firstDigest, now: NOW });
      expect(inputId).toBe("joi_harness_review:goal:goal-review:r1");
      const reader = new SqliteJoiTaskReader({ database: fixture.database, failTurn: () => Promise.resolve(), park: () => Promise.resolve() });
      expect(await reader.listPendingInputs()).toContainEqual(expect.objectContaining({ inputId, review: true, goalInputId: "goal-review" }));
      expect(await repository.listReviewRecoveries()).toEqual([]);
      const row = fixture.database.transaction((connection) => connection.prepare(`
        SELECT status, workbench_id, goal_input_id, result_revision, idempotency_key
          FROM joi_inbox_messages WHERE input_id = ?`).get(inputId)) as Record<string, unknown>;
      expect(row).toEqual({
        workbench_id: workbenchId,
        goal_input_id: "goal-review",
        idempotency_key: "harness_review_goal:goal-review:1",
        result_revision: null,
        status: "PENDING",
      });
      // The watermark advanced: neither the scan nor a replayed enqueue posts a second row.
      expect(await repository.listReviewDigests()).toEqual([]);
      expect(await repository.enqueueReview({ digest: firstDigest, now: NOW })).toBeNull();
      const count = fixture.database.transaction((connection) => connection.prepare(`
        SELECT COUNT(*) AS n FROM joi_inbox_messages WHERE input_id LIKE 'joi_harness_review:%'`)
        .get()) as { n: number };
      expect(count.n).toBe(1);
    });

    it("does not post reviews while work is active, synthesis lags, or the outcome is missing", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-gates", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-gates", now: NOW });
      // No result set at all.
      expect(await repository.listReviewDigests()).toEqual([]);
      // Result set exists but synthesis lags behind.
      fixture.database.transaction((connection) => connection.prepare(`
        INSERT INTO joi_goal_result_sets (original_input_id, revision, synthesized_revision, updated_at)
        VALUES ('goal-gates', 2, 1, ?)`).run(NOW));
      expect(await repository.listReviewDigests()).toEqual([]);
      // Synthesis caught up but no outcome row yet.
      fixture.database.transaction((connection) => connection.prepare(`
        UPDATE joi_goal_result_sets SET synthesized_revision = 2 WHERE original_input_id = 'goal-gates'`).run());
      expect(await repository.listReviewDigests()).toEqual([]);
      seedCompletedLayer(fixture, "goal-gates", 2);
      expect(await repository.listReviewDigests()).toHaveLength(1);
      // Active work blocks the review again.
      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-active', ?, 'goal-gates', 'active', '{}', 'READ', 'RUNNING', ?, ?)`)
        .run(workbenchId, NOW, NOW));
      expect(await repository.listReviewDigests()).toEqual([]);
    });

    it("does not post a harness review for a blocked synthesis outcome", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-blocked", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-blocked", now: NOW });
      seedCompletedLayer(fixture, "goal-blocked", 1);
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_goal_outcomes SET disposition = 'BLOCKED' WHERE input_id = 'goal-blocked'",
      ).run());

      expect(await repository.listReviewDigests()).toEqual([]);
    });

    it("automatically reviews two continuation layers then requests a goal-level decision", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-continue", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-continue", now: NOW });
      const manualPath = await repository.chartPath({ goalInputId: "goal-continue", turnId: "turn-goal-continue",
        open: { layer: 96, title: "User follow-up" } });
      await repository.chartPath({ goalInputId: "goal-continue", turnId: "turn-goal-continue",
        close: { pathId: manualPath.pathId, status: "CLOSED" } });

      for (const layer of [1, 2, 3]) {
        if (layer > 1) {
          fixture.database.transaction((connection) => connection.prepare(`INSERT INTO joi_harness_paths
            (path_id, goal_input_id, layer, title, status, created_at, updated_at)
            VALUES (?, 'goal-continue', ?, '补充证据', 'CLOSED', ?, ?)`)
            .run(`path-continue-${String(layer)}`, layer, NOW, NOW));
        }
        seedCompletedLayer(fixture, "goal-continue", layer, "CONTINUE");
        const digests = await repository.listReviewDigests();
        if (layer <= 2) {
          expect(digests).toHaveLength(1);
          const digest = digests[0];
          if (digest === undefined) throw new Error("expected continuation review digest");
          await expect(repository.enqueueReview({ digest, now: NOW })).resolves.not.toBeNull();
          await expect(repository.enqueueReview({ digest, now: NOW })).resolves.toBeNull();
        } else {
          expect(digests).toEqual([]);
        }
      }

      const decisions = await repository.listContinuationDecisionSeeds();
      expect(decisions).toEqual([{
        goalInputId: "goal-continue",
        resultRevision: 3,
        workbenchId,
      }]);
      const decision = decisions[0];
      if (decision === undefined) throw new Error("expected continuation decision seed");
      await expect(repository.requestContinuationDecision({ now: NOW, seed: decision })).resolves.toBe(true);
      await expect(repository.requestContinuationDecision({ now: NOW, seed: decision })).resolves.toBe(false);
      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0])
        .toMatchObject({
          clarification: {
            reasonCode: "goal_continuation_required",
            prompt: "当前结果仍有内容需要补充或核实。自动补充已达到本次上限，joi 已暂停，等待你决定是否继续。",
          },
          goalId: "goal-continue",
          status: "NEEDS_ATTENTION",
        });
      expect(fixture.database.transaction((connection) => connection.prepare(`SELECT kind, result_revision, status
        FROM joi_user_action_requests WHERE input_id = 'goal-continue'`).get())).toEqual({
        kind: "GOAL_CONTINUATION",
        result_revision: 3,
        status: "OPEN",
      });
    });

    it("automatically continues an expired ordinary decision exactly once, but never a supplement-needed gate", async () => {
      const goalInputId = "goal-timed-continuation";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
      fixture.database.transaction(connection => connection.prepare(`UPDATE joi_harness_maps
        SET continuation_used=2,reviewed_revision=1 WHERE goal_input_id=?`).run(goalInputId));
      const seed = { goalInputId, workbenchId, resultRevision: 1 };
      expect(await repository.requestContinuationDecision({ now: NOW, seed })).toBe(true);
      const deadline = "2026-08-06T10:30:00.000Z";
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      expect((await feed.load(new Date(NOW))).goals[0]).toMatchObject({ clarification: { autoContinueAt: deadline } });
      expect(await repository.continueDueDecisions({ now: "2026-08-06T10:29:59.999Z" })).toEqual([]);
      fixture.database.transaction(connection => connection.prepare(`UPDATE joi_goal_execution_gates
        SET reason_code='goal_continuation_recovery_exhausted' WHERE goal_input_id=?`).run(goalInputId));
      expect((await feed.load(new Date(deadline))).goals[0]?.clarification).not.toHaveProperty("autoContinueAt");
      expect(await repository.continueDueDecisions({ now: deadline })).toEqual([]);
      fixture.database.transaction(connection => connection.prepare(`UPDATE joi_goal_execution_gates
        SET reason_code='goal_continuation_required' WHERE goal_input_id=?`).run(goalInputId));
      fixture.database.transaction(connection => connection.prepare(`UPDATE joi_goal_liveness SET no_progress_count=2 WHERE goal_input_id=?`).run(goalInputId));
      const restarted = new SqliteJoiHarnessRepository(fixture.database);
      expect(await restarted.continueDueDecisions({ now: deadline })).toEqual([goalInputId]);
      expect(await restarted.continueDueDecisions({ now: deadline })).toEqual([]);
      expect(fixture.database.transaction(connection => connection.prepare(`SELECT no_progress_count FROM joi_goal_liveness WHERE goal_input_id=?`).get(goalInputId)?.no_progress_count)).toBe(2);
      const digests = await repository.listReviewDigests();
      expect(digests).toHaveLength(1);
      const digest = digests[0];
      if (digest === undefined) throw new Error("Continuation review missing");
      expect(digest).toMatchObject({ goalInputId, continuationRequested: true });
      expect(typeof digest.recoveryEpoch).toBe("string");
      expect(fixture.database.transaction(connection => connection.prepare(`SELECT continuation_allowance, continuation_used
        FROM joi_harness_maps WHERE goal_input_id=?`).get(goalInputId))).toEqual({ continuation_allowance: 4, continuation_used: 2 });
      expect(await repository.enqueueReview({ digest, now: deadline })).not.toBeNull();
      expect(await repository.enqueueReview({ digest, now: deadline })).toBeNull();
    });

    it.each(["ACCEPT_CURRENT", "CANCEL", "RECOVERY_EXHAUSTED"] as const)("does not auto-continue after %s", async choice => {
      const goalInputId = "goal-continuation-manual-wins";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
      fixture.database.transaction(connection => {
        connection.prepare("UPDATE joi_harness_maps SET continuation_used=2 WHERE goal_input_id=?").run(goalInputId);
        if (choice === "RECOVERY_EXHAUSTED") connection.prepare("UPDATE joi_goal_liveness SET no_progress_count=3 WHERE goal_input_id=?").run(goalInputId);
      });
      expect(await repository.requestContinuationDecision({ now: NOW, seed: { goalInputId, workbenchId, resultRevision: 1 } })).toBe(true);
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      if (choice === "CANCEL") expect(await inbox.cancel(goalInputId)).not.toBeNull();
      else if (choice === "ACCEPT_CURRENT") expect(await inbox.clarify(goalInputId, { actionChoice: choice,
        expectedQuestionId: `goal_question:${goalInputId}:v1`, expectedQuestionVersion: 1 })).not.toBeNull();
      else expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0]?.clarification).not.toHaveProperty("autoContinueAt");
      expect(await repository.continueDueDecisions({ now: "2026-08-06T11:00:00.000Z" })).toEqual([]);
    });

    it("re-raises a continuation decision when an applied grant left the goal exhausted", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-continue-reraise", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-continue-reraise", now: NOW });
      fixture.database.transaction(connection => connection.prepare(
        "UPDATE joi_harness_maps SET continuation_used=2 WHERE goal_input_id='goal-continue-reraise'",
      ).run());
      seedCompletedLayer(fixture, "goal-continue-reraise", 3, "CONTINUE");
      const decisions = await repository.listContinuationDecisionSeeds();
      const decision = decisions[0];
      if (decision === undefined) throw new Error("expected continuation decision seed");
      await expect(repository.requestContinuationDecision({ now: NOW, seed: decision })).resolves.toBe(true);

      // An exhausted goal can ask again after a resolved decision for the same revision.
      fixture.database.transaction((connection) => {
        connection.prepare(`UPDATE joi_user_action_requests SET status = 'APPLIED', decision = 'CONTINUE'
          WHERE input_id = 'goal-continue-reraise' AND status = 'OPEN'`).run();
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', clarification_reason_code = NULL,
          clarification_prompt = NULL WHERE input_id = 'goal-continue-reraise'`).run();
      });

      const again = await repository.listContinuationDecisionSeeds();
      expect(again).toEqual([decision]);
      await expect(repository.requestContinuationDecision({ now: NOW, seed: decision })).resolves.toBe(true);
      expect(fixture.database.transaction((connection) => connection.prepare(`SELECT action_id, status
        FROM joi_user_action_requests WHERE input_id = 'goal-continue-reraise' ORDER BY action_id`).all())).toEqual([
        { action_id: "joi_action:goal_continuation:goal-continue-reraise:r3:s1", status: "APPLIED" },
        { action_id: "joi_action:goal_continuation:goal-continue-reraise:r3:s2", status: "OPEN" },
      ]);
      expect(fixture.database.transaction((connection) => connection.prepare(`SELECT status, clarification_reason_code
        FROM joi_inbox_messages WHERE input_id = 'goal-continue-reraise'`).get())).toEqual({
        clarification_reason_code: "goal_continuation_required",
        status: "CLARIFICATION_REQUIRED",
      });
    });

    it("does not overwrite an unrelated user clarification with automatic continuation", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-continue-guard", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-continue-guard", now: NOW });
      seedCompletedLayer(fixture, "goal-continue-guard", 1, "CONTINUE");
      fixture.database.transaction((connection) => connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'CLARIFICATION_REQUIRED', clarification_reason_code = 'question_required',
            clarification_prompt = '先确认范围' WHERE input_id = 'goal-continue-guard'`).run());

      expect(await repository.listReviewDigests()).toEqual([]);
      fixture.database.transaction((connection) => {
        const insertPath = connection.prepare(`INSERT INTO joi_harness_paths
          (path_id, goal_input_id, layer, title, status, created_at, updated_at)
          VALUES (?, 'goal-continue-guard', ?, '补充证据', 'CLOSED', ?, ?)`);
        insertPath.run("path-continue-guard-2", 2, NOW, NOW);
        insertPath.run("path-continue-guard-3", 3, NOW, NOW);
      });
      seedCompletedLayer(fixture, "goal-continue-guard", 3, "CONTINUE");
      expect(await repository.listContinuationDecisionSeeds()).toEqual([]);
      expect(fixture.database.transaction((connection) => connection.prepare(`SELECT status, clarification_reason_code
        FROM joi_inbox_messages WHERE input_id = 'goal-continue-guard'`).get())).toEqual({
        clarification_reason_code: "question_required",
        status: "CLARIFICATION_REQUIRED",
      });
    });

    it.each([
      { duplicate:false, waiting:false, rewrite:false, failed:false, receipt:"EVIDENCE_ADVANCED", count:0 },
      { duplicate:true, waiting:false, rewrite:false, failed:false, receipt:"NO_ACTION", count:3 },
      { duplicate:false, waiting:true, rewrite:false, failed:false, receipt:"EVIDENCE_ADVANCED", count:0 },
      { duplicate:true, waiting:true, rewrite:false, failed:false, receipt:"WAIT_CONFIRMED", count:2 },
      { duplicate:true, waiting:false, rewrite:true, failed:false, receipt:"NO_ACTION", count:3 },
      { duplicate:false, waiting:false, rewrite:false, failed:true, receipt:"EVIDENCE_ADVANCED", count:0 },
    ])("counts only effective progress in recovery ($receipt, waiting=$waiting, rewrite=$rewrite, failed=$failed)", async ({duplicate,waiting,rewrite,failed,receipt,count}) => {
      const goalInputId="goal-intent-evidence";
      const { workbenchId }=seedGoal(fixture,{ goalInputId,status: "CONSUMED",turn: true });
      await repository.createMap({ workbenchId,goalInputId,now: NOW });
      seedCompletedLayer(fixture,goalInputId,1,"BLOCKED");
      const partner=await fixture.partners.add({ capabilities: [],displayName: "Reader",kind: "local-pi",skills: [],tools: [] });
      seedCompletedWorkWithResult(fixture,{ absorbed: true,goalInputId,partnerRevisionId: partner.partnerRevisionId,workId: "intent-evidence" });
      const read=(turnId: string,callId: string) => fixture.database.transaction(db => db.prepare(`INSERT INTO joi_goal_evidence_reads
        (turn_id,tool_call_id,goal_input_id,result_revision,requirements_revision,result_id,source_ref,start_offset,end_offset)
        VALUES (?,?,?,1,0,'result-intent-evidence','body-intent-evidence',0,3)`).run(turnId,callId,goalInputId));
      if (duplicate) read(`turn-${goalInputId}`,"previous-read");
      if (waiting) fixture.database.transaction(db=>db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
        VALUES ('other-pending','other-pending','Synthetic','PENDING',?,?,?,?)`).run(workbenchId,goalInputId,NOW,NOW));
      const baseline=fixture.database.transaction(db => loadGoalCheckCandidate(db,goalInputId,NOW));
      if (baseline===undefined) throw new Error("Missing goal snapshot");
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_goal_liveness SET no_progress_count=2,recovery_signature=?,business_signature=? WHERE goal_input_id=?").run(baseline.businessSignature,baseline.businessSignature,goalInputId);
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
          VALUES ('evidence-intent','evidence-intent','Inspect','PENDING',?,?,?,?)`).run(workbenchId,goalInputId,NOW,NOW);
        db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
          VALUES ('evidence-intent','evidence-intent',?,1,'RECONCILE',?,'PENDING',?)`).run(goalInputId,baseline.businessSignature,NOW);
      });
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      fixture.database.transaction(db => db.setAuthorizer((action,table,column) => action===sqlite.SQLITE_READ
        && (table==='work_result_bodies' || table==='work_results' && ['summary','handoff_json'].includes(column ?? '')) ? sqlite.SQLITE_DENY : sqlite.SQLITE_OK));
      try {
        expect(await inbox.loadInput("evidence-intent")).not.toHaveProperty("goalContext");
      } finally { fixture.database.transaction(db => db.setAuthorizer(null)); }
      await inbox.createTurn({ inputId: "evidence-intent",turnId: "evidence-turn",sessionId: "evidence-session",workbenchId,createdAt: NOW });
      read("evidence-turn","current-read");
      if (rewrite) fixture.database.transaction(db=>db.prepare("UPDATE joi_goal_outcomes SET completed_at=?,updated_at=? WHERE input_id=?").run(new Date(Date.parse(NOW)+1000).toISOString(),NOW,goalInputId));
      if (failed) await inbox.failTurn("evidence-intent","evidence-turn",{ reasonCode:"joi_turn_outcome_uncommitted" });
      else {
        await inbox.completeInput("evidence-intent","evidence-turn");
        expect(await inbox.loadInput("evidence-intent")).toMatchObject({ status: "CONSUMED" });
      }
      expect(fixture.database.transaction(db=>db.prepare("SELECT receipt_kind FROM joi_goal_intents WHERE input_id='evidence-intent'").get()?.receipt_kind))
        .toBe(receipt);
      expect(fixture.database.transaction(db=>db.prepare("SELECT no_progress_count FROM joi_goal_liveness WHERE goal_input_id=?").get(goalInputId)?.no_progress_count)).toBe(count);
      if (!duplicate && !waiting && !failed) {
        const current=fixture.database.transaction(db=>loadGoalCheckCandidate(db,goalInputId,NOW));
        if (current===undefined) throw new Error("Missing goal snapshot after progress");
        fixture.database.transaction(db=>{
          db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
            VALUES ('next-evidence-intent','next-evidence-intent','Synthetic','PENDING',?,?,?,?)`).run(workbenchId,goalInputId,NOW,NOW);
          db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
            VALUES ('next-evidence-intent','next-evidence-intent',?,1,'RECONCILE',?,'PENDING',?)`).run(goalInputId,current.businessSignature,NOW);
        });
        await inbox.createTurn({ inputId:"next-evidence-intent",turnId:"next-evidence-turn",sessionId:"next-evidence-session",workbenchId,createdAt:NOW });
        await inbox.completeInput("next-evidence-intent","next-evidence-turn");
        expect(fixture.database.transaction(db=>db.prepare("SELECT no_progress_count FROM joi_goal_liveness WHERE goal_input_id=?").get(goalInputId)?.no_progress_count)).toBe(1);
      }
    });

    it("shows current planning before stale historical results after an explicit continuation", async () => {
      const goalInputId = "goal-live-planning";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "ROUTED", turn: true, turnStatus: "RUNNING" });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "BLOCKED");
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_inbox_messages SET reopened_at='2026-08-06T10:01:00.000Z' WHERE input_id=?").run(goalInputId);
        db.prepare("UPDATE joi_turns SET created_at='2026-08-06T10:01:00.000Z' WHERE input_id=?").run(goalInputId);
      });

      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date("2026-08-06T10:01:01.000Z"))).goals[0])
        .toMatchObject({ goalId: goalInputId, status: "ARRANGING" });
    });

    it.each(["PASSED", "NOT_REQUIRED"] as const)("checks %s supplemental verification before selecting an old failure", async verification => {
      const goalInputId = "goal-resolved-recovery";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "BLOCKED");
      const partner = await fixture.partners.add({ capabilities: [], displayName: "Reader", kind: "local-pi", skills: [], tools: [] });
      seedCompletedWorkWithResult(fixture, { absorbed: true, goalInputId, partnerRevisionId: partner.partnerRevisionId, workId: "verified-supplement" });
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO work_items
          (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES ('failed-resolved',?,?,'remaining evidence','{}','READ','FAILED',?,?)`).run(workbenchId,goalInputId,NOW,NOW);
        db.prepare(`INSERT INTO work_recovery_attempts
          (recovery_id,source_work_id,replacement_work_id,attempt_no,strategy,status,created_at,updated_at)
          VALUES ('resolved-chain','failed-resolved','verified-supplement',1,'SUPPLEMENT','COMPLETED',?,?)`).run(NOW,NOW);
        db.prepare(`INSERT INTO work_result_verifications(result_id,status,created_at)
          VALUES ('result-verified-supplement',?,?)`).run(verification,NOW);
      });

      const candidates = await repository.listWorkRecoverySeeds();
      expect(candidates).toHaveLength(verification === "PASSED" ? 0 : 1);
    });

    it.each([undefined, "DIRECT_ANSWER"] as const)("records a no-action receipt without falsely settling the goal with %s", async outcome => {
      const goalInputId = "goal-recovery-postcondition";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "BLOCKED");
      fixture.database.transaction(db => db.prepare(`INSERT INTO work_items
        (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES ('failed-postcondition',?,?,'remaining evidence','{}','READ','FAILED',?,?)`).run(workbenchId,goalInputId,NOW,NOW));
      const seed = (await repository.listWorkRecoverySeeds())[0];
      if (seed === undefined) throw new Error("Missing recovery seed");
      const inputId = await repository.enqueueWorkRecovery({ now: NOW, seed });
      if (inputId === null) throw new Error("Missing recovery input");
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await inbox.createTurn({ inputId, turnId: "postcondition-turn", sessionId: "postcondition-session", workbenchId, createdAt: NOW });

      await inbox.completeInput(inputId, "postcondition-turn", outcome === undefined ? undefined : {
        outcome, completionSummary: "The recovery needs further work.", committedByTool: true,
      });
      expect(await inbox.loadInput(inputId)).toMatchObject({ status: "CONSUMED" });
      expect(fixture.database.transaction(db=>db.prepare("SELECT receipt_kind FROM joi_goal_intents WHERE input_id=?").get(inputId)?.receipt_kind)).toBe('NO_ACTION');
      expect(fixture.database.transaction(db=>db.prepare("SELECT disposition FROM joi_goal_outcomes WHERE input_id=?").get(goalInputId)?.disposition)).toBe('BLOCKED');
    });

    it("exhausts an already consumed second recovery ordinal even when only one input remains", async () => {
      const goalInputId = "goal-recovery-high-water";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "BLOCKED");
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO work_items
          (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES ('failed-high-water',?,?,'remaining evidence','{}','READ','FAILED',?,?)`).run(workbenchId,goalInputId,NOW,NOW);
        db.prepare(`INSERT INTO joi_inbox_messages
          (input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
          VALUES ('recovery-high-water','work_recovery:failed-high-water:2','recover','CONSUMED',?,?,?,?)`)
          .run(workbenchId,goalInputId,NOW,NOW);
      });

      expect(await repository.listWorkRecoverySeeds()).toEqual([]);
      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0])
        .toMatchObject({ goalId: goalInputId, status: "FAILED" });
      expect(await repository.enqueueWorkRecovery({ now: NOW, seed: {
        attemptNo: 2, goalInputId, sourceWorkId: "failed-high-water", workbenchId,
      } })).toBeNull();
    });

    it("queues a dedicated recovery turn and clears an internal dispatch clarification", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-self-heal", status: "CLARIFICATION_REQUIRED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-self-heal", now: NOW });
      seedCompletedLayer(fixture, "goal-self-heal", 1);
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_goal_outcomes SET disposition = 'BLOCKED' WHERE input_id = 'goal-self-heal'").run();
        connection.prepare(`UPDATE joi_inbox_messages SET clarification_reason_code = 'workspace_permission_required',
          clarification_prompt = 'permission required' WHERE input_id = 'goal-self-heal'`).run();
        connection.prepare(`INSERT INTO work_items
          (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          VALUES ('work-self-heal', ?, 'goal-self-heal', 'missing report', '{}', 'READ', 'FAILED', ?, ?)`)
          .run(workbenchId, NOW, NOW);
      });

      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0])
        .toMatchObject({ goalId: "goal-self-heal", status: "NEEDS_ATTENTION" });
      fixture.database.transaction((connection) => connection.prepare(`UPDATE joi_inbox_messages
        SET clarification_reason_code = 'work_dispatch_failed', clarification_prompt = 'internal failure'
        WHERE input_id = 'goal-self-heal'`).run());

      const [seed] = await repository.listWorkRecoverySeeds();
      expect(seed).toEqual({ attemptNo: 1, goalInputId: "goal-self-heal", sourceWorkId: "work-self-heal", workbenchId });
      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0])
        .toMatchObject({ canDelete: false, goalId: "goal-self-heal", status: "EXTENDING" });
      if (seed === undefined) throw new Error("recovery seed missing");
      const recoveryInputId = await repository.enqueueWorkRecovery({ now: NOW, seed });
      expect(recoveryInputId).toBe("joi_recovery:goal:goal-self-heal:work:work-self-heal:a1");
      expect(await repository.listWorkRecoverySeeds()).toEqual([]);
      expect(fixture.database.transaction((connection) => connection.prepare(`SELECT status, clarification_reason_code
        FROM joi_inbox_messages WHERE input_id = 'goal-self-heal'`).get())).toEqual({
        clarification_reason_code: null,
        status: "CONSUMED",
      });
      expect(fixture.database.transaction((connection) => connection.prepare(`SELECT goal_input_id, status
        FROM joi_inbox_messages WHERE input_id = ?`).get(recoveryInputId))).toEqual({ goal_input_id: "goal-self-heal", status: "PENDING" });
      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0])
        .toMatchObject({ canDelete: false, goalId: "goal-self-heal", status: "EXTENDING" });

      fixture.database.transaction((connection) => connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'CONSUMED', failed_at = ? WHERE input_id = ?`).run(NOW, recoveryInputId));
      const [secondSeed] = await repository.listWorkRecoverySeeds();
      expect(secondSeed).toMatchObject({ attemptNo: 2, goalInputId: "goal-self-heal", sourceWorkId: "work-self-heal" });
      if (secondSeed === undefined) throw new Error("second recovery seed missing");
      const secondRecoveryInputId = await repository.enqueueWorkRecovery({ now: NOW, seed: secondSeed });
      expect(secondRecoveryInputId).toBe("joi_recovery:goal:goal-self-heal:work:work-self-heal:a2");
      fixture.database.transaction((connection) => connection.prepare(`UPDATE joi_inbox_messages
        SET status = 'CONSUMED', failed_at = ? WHERE input_id = ?`).run(NOW, secondRecoveryInputId));
      expect(await repository.listWorkRecoverySeeds()).toEqual([]);
      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0])
        .toMatchObject({ goalId: "goal-self-heal", status: "FAILED" });
    });

    it("does not report a BLOCKED outcome as settled failure while a replacement work still runs", async () => {
      // The shape a review-arranged recovery leaves behind: the latest outcome reads BLOCKED, but
      // the replacement Work answering it is already RUNNING. The card must read supplementary
      // execution here — FAILED would hold until the Work ends while the progress line next to it
      // still counts it as in progress.
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-blocked-extending", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-blocked-extending", now: NOW });
      seedCompletedLayer(fixture, "goal-blocked-extending", 1, "BLOCKED");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_harness_maps SET reviewed_revision = 1 WHERE goal_input_id = 'goal-blocked-extending'").run();
        connection.prepare(`INSERT INTO work_items
          (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          VALUES ('work-blocked-extending', ?, 'goal-blocked-extending', 'replacement audit', '{}', 'READ', 'RUNNING', ?, ?)`)
          .run(workbenchId, NOW, NOW);
      });

      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0])
        .toMatchObject({ canDelete: false, goalId: "goal-blocked-extending", status: "EXTENDING" });

      // Once the replacement settles without overturning the block, the failure is the truth.
      fixture.database.transaction((connection) => connection.prepare(`UPDATE work_items
        SET status = 'COMPLETED', updated_at = ? WHERE work_id = 'work-blocked-extending'`).run(NOW));
      expect((await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).goals[0])
        .toMatchObject({ goalId: "goal-blocked-extending", status: "FAILED" });
    });

    it("does not let historical review recovery quarantine a goal owned by work recovery", async () => {
      const goalInputId = "goal-recovery-owns-blocked";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_goal_outcomes SET disposition = 'BLOCKED' WHERE input_id = ?").run(goalInputId);
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', failed_at = ?,
          failure_reason_code = 'legacy_scheduler_failure', failure_count = 8 WHERE input_id = ?`).run(NOW, reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('turn-recovery-owned-review', ?, ?, 'review-recovery-owned', 'COMPLETED', 1, ?, ?)`).run(
          reviewInputId, workbenchId, NOW, NOW,
        );
        connection.prepare(`INSERT INTO work_items
          (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          VALUES ('work-recovery-owned', ?, ?, 'missing artifact', '{}', 'WRITE', 'FAILED', ?, ?)`).run(
          workbenchId, goalInputId, NOW, NOW,
        );
      });

      expect(await repository.listReviewRecoveries()).toHaveLength(1);
      const [seed] = await repository.listWorkRecoverySeeds();
      if (seed === undefined) throw new Error("work recovery seed missing");
      expect(await repository.enqueueWorkRecovery({ now: NOW, seed })).not.toBeNull();
      expect(await repository.listReviewRecoveries()).toEqual([]);
    });

    it("requeues a consumed review once when its history proves no side effect started", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-recovery", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-recovery", now: NOW });
      seedCompletedLayer(fixture, "goal-review-recovery", 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_goal_outcomes SET disposition = 'BLOCKED' WHERE input_id = 'goal-review-recovery'").run();
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', failed_at = ?,
          failure_reason_code = 'legacy_scheduler_failure', failure_count = 8 WHERE input_id = ?`).run(NOW, reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('turn-review-recovery', ?, ?, 'review-recovery', 'FAILED', 0, ?, ?)`).run(reviewInputId, workbenchId, NOW, NOW);
      });

      const candidates = await repository.listReviewRecoveries();
      expect(candidates).toHaveLength(1);
      const candidate = candidates[0];
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      expect(candidate).toMatchObject({ action: "REQUEUE", reasonCode: "review_turn_failed_without_side_effect" });
      const result = await repository.reconcileReview({ candidate, now: NOW });
      expect(result).toEqual({ action: "REQUEUED", inputId: reviewInputId });
      expect(fixture.database.transaction((connection) => connection.prepare(`
        SELECT status, failed_at, failure_reason_code, failure_count FROM joi_inbox_messages WHERE input_id = ?`)
        .get(reviewInputId))).toEqual({ failure_count: null, failure_reason_code: null, failed_at: null, status: "PENDING" });
      expect(await repository.listReviewRecoveries()).toEqual([]);
    });

    it("requeues a review whose turn completed without any side effect, then quarantines a repeat", async () => {
      // A review truncated by its output budget ends COMPLETED with zero tool calls:
      // no work completion ever re-arms the goal and disposition stays CONTINUE, so
      // without this arm the goal idles forever behind an ACTIVE map.
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-wasted", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-wasted", now: NOW });
      seedCompletedLayer(fixture, "goal-review-wasted", 1, "CONTINUE");
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED', body = 'stale body' WHERE input_id = ?").run(reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, formal_output_started, side_effect_started, created_at, updated_at)
          VALUES ('turn-review-wasted', ?, ?, 'review-wasted', 'COMPLETED', 0, 0, ?, ?)`).run(reviewInputId, workbenchId, NOW, NOW);
      });

      const candidates = await repository.listReviewRecoveries();
      expect(candidates).toHaveLength(1);
      const candidate = candidates[0];
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      expect(candidate).toMatchObject({ action: "REQUEUE", reasonCode: "review_completed_without_side_effect" });
      const result = await repository.reconcileReview({ candidate, now: NOW });
      expect(result).toEqual({ action: "REQUEUED", inputId: reviewInputId });
      const requeued = fixture.database.transaction((connection) => connection.prepare(
        "SELECT status, body FROM joi_inbox_messages WHERE input_id = ?").get(reviewInputId)) as { body: string; status: string };
      expect(requeued.status).toBe("PENDING");
      // The replay must not reuse the prompt the wasted turn choked on.
      expect(requeued.body).not.toBe("stale body");
      expect(requeued.body).toContain("goalInputId=goal-review-wasted");
      expect(await repository.listReviewRecoveries()).toEqual([]);

      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, formal_output_started, side_effect_started, created_at, updated_at)
          VALUES ('turn-review-wasted-2', ?, ?, 'review-wasted-2', 'COMPLETED', 0, 0, ?, ?)`).run(reviewInputId, workbenchId, NOW, NOW);
      });
      const [second] = await repository.listReviewRecoveries();
      expect(second).toMatchObject({ action: "QUARANTINE", reasonCode: "review_repeatedly_completed_without_side_effect" });
      if (second === undefined) throw new Error("second review recovery candidate missing");
      expect(await repository.reconcileReview({ candidate: second, now: NOW })).toEqual({ action: "QUARANTINED" });
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT status, clarification_reason_code FROM joi_inbox_messages WHERE input_id = 'goal-review-wasted'").get()))
        .toMatchObject({ clarification_reason_code: "harness_review_unrecoverable", status: "CLARIFICATION_REQUIRED" });
      expect(await repository.listReviewRecoveries()).toEqual([]);
    });

    it.each(["internal", "dispatch-rejection"] as const)("rechecks a settled %s review once and then stops automatic retries", async kind => {
      const goalInputId = "goal-internal-review";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const failReview = async (turnId: string) => {
        await inbox.createTurn({ workbenchId, createdAt: NOW, inputId: reviewInputId, sessionId: "internal-review", turnId });
        await inbox.recordTurnProgress(turnId, { formalOutputStarted: true, sideEffectStarted: true });
        const failure = kind === "internal" ? { reasonCode: "joi_turn_outcome_uncommitted", reviewReplaySafe: true }
          : { reasonCode: "tool_execution_error", reviewReplaySafe: true, replaySafe: true };
        await inbox.failTurn(reviewInputId, turnId, failure);
      };
      await failReview("internal-1");
      const [first] = await repository.listReviewRecoveries();
      expect(first).toMatchObject({ action: "REQUEUE", reasonCode: "review_turn_failed_without_side_effect" });
      if (first === undefined) throw new Error("first candidate missing");
      expect(await repository.reconcileReview({ candidate: first, now: NOW })).toEqual({ action: "REQUEUED", inputId: reviewInputId });
      await failReview("internal-2");
      const [second] = await repository.listReviewRecoveries();
      expect(second).toMatchObject({ action: "QUARANTINE", reasonCode: "review_retry_exhausted" });
      if (second === undefined) throw new Error("second candidate missing");
      expect(await repository.reconcileReview({ candidate: second, now: NOW })).toEqual({ action: "QUARANTINED" });
      expect(await repository.listReviewRecoveries()).toEqual([]);
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS count FROM work_items WHERE input_id = ?").get(goalInputId)))
        .toEqual({ count: 0 });
    });

    it.each([false, true])("pauses a completed continuation review with an internal decision and open path=%s", async (openPath) => {
      const goalInputId = "goal-review-no-next-layer";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
      const partner = await fixture.partners.add({ capabilities: [], displayName: "Saved evidence", kind: "local-pi", skills: [], tools: [] });
      seedCompletedWorkWithResult(fixture, { absorbed: true, goalInputId, partnerRevisionId: partner.partnerRevisionId, workId: "saved-evidence" });
      await repository.synchronizeWorkPaths({ now: NOW });
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((db) => {
        db.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
        db.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('settled-review', ?, ?, 'settled-review', 'COMPLETED', 1, ?, ?)`)
          .run(reviewInputId, workbenchId, NOW, NOW);
      });
      await repository.recordDecision({ goalInputId, kind: "APPROACH", summary: "已有成果保留，仍需核对一项", turnId: "settled-review" });
      if (openPath) await repository.chartPath({ goalInputId, open: { layer: 2, title: "待核对路径" }, turnId: "settled-review" });

      const [candidate] = await repository.listReviewRecoveries();
      expect(candidate).toMatchObject({ action: "QUARANTINE", reasonCode: "review_side_effect_unknown" });
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      fixture.database.transaction((db) => db.prepare("UPDATE joi_turns SET status = 'RUNNING' WHERE turn_id = 'settled-review'").run());
      expect(await repository.listReviewRecoveries()).toEqual([]);
      expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();
      fixture.database.transaction((db) => db.prepare("UPDATE joi_turns SET status = 'COMPLETED' WHERE turn_id = 'settled-review'").run());
      expect(await repository.reconcileReview({ candidate, now: NOW })).toEqual({ action: "QUARANTINED" });
      expect(await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).toMatchObject({
        goals: [expect.objectContaining({ goalId: goalInputId, status: "NEEDS_ATTENTION" })],
      });
      const snapshot = () => fixture.database.transaction((db) => ({
        question: db.prepare("SELECT question_id, question_version, status FROM joi_goal_execution_gates WHERE goal_input_id = ?").get(goalInputId),
        works: db.prepare("SELECT work_id, status FROM work_items WHERE input_id = ?").all(goalInputId),
        results: db.prepare("SELECT result_id FROM work_results WHERE work_id = 'saved-evidence'").all(),
        review: db.prepare("SELECT status FROM joi_inbox_messages WHERE input_id = ?").get(reviewInputId),
      }));
      const paused = snapshot();
      expect(paused).toMatchObject({
        question: { question_version: 1, status: "WAITING_INPUT" },
        works: [{ work_id: "saved-evidence", status: "COMPLETED" }],
        results: [{ result_id: "result-saved-evidence" }],
        review: { status: "CONSUMED" },
      });
      repository = new SqliteJoiHarnessRepository(fixture.database);
      expect(await repository.listReviewRecoveries()).toEqual([]);
      expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();
      expect(snapshot()).toEqual(paused);
    });

    it("quarantines a consumed review when a historical side effect is present", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-unsafe", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-unsafe", now: NOW });
      seedCompletedLayer(fixture, "goal-review-unsafe", 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_goal_outcomes SET disposition = 'BLOCKED' WHERE input_id = 'goal-review-unsafe'").run();
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', failed_at = ?,
          failure_reason_code = 'legacy_scheduler_failure', failure_count = 8 WHERE input_id = ?`).run(NOW, reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('turn-review-unsafe', ?, ?, 'review-unsafe', 'COMPLETED', 1, ?, ?)`).run(reviewInputId, workbenchId, NOW, NOW);
      });

      const candidates = await repository.listReviewRecoveries();
      expect(candidates).toHaveLength(1);
      const candidate = candidates[0];
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      expect(candidate).toMatchObject({ action: "QUARANTINE", reasonCode: "review_side_effect_unknown" });
      const result = await repository.reconcileReview({ candidate, now: NOW });
      expect(result).toEqual({ action: "QUARANTINED" });
      expect(fixture.database.transaction((connection) => connection.prepare(`
        SELECT status, clarification_reason_code, clarification_prompt FROM joi_inbox_messages WHERE input_id = 'goal-review-unsafe'`)
        .get())).toMatchObject({ clarification_reason_code: "harness_review_unrecoverable", status: "CLARIFICATION_REQUIRED" });
      expect(await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW))).toMatchObject({
        goals: [expect.objectContaining({ goalId: "goal-review-unsafe", status: "NEEDS_ATTENTION" })],
      });
      expect(await repository.listReviewRecoveries()).toEqual([]);
    });

    it("keeps interrupted review effects unproven and rejects a retry whose budget changed", async () => {
      const goalInputId = "goal-review-proof-race";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review missing");
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await inbox.createTurn({ workbenchId, createdAt: NOW, inputId: reviewInputId, sessionId: "proof-race", turnId: "proof-live" });
      await inbox.recordTurnProgress("proof-live", { formalOutputStarted: true, sideEffectStarted: true });
      expect(fixture.database.transaction(db => db.prepare("SELECT review_replay_safe FROM joi_turns WHERE turn_id = 'proof-live'").get()))
        .toEqual({ review_replay_safe: null });
      const failure = { reasonCode: "joi_turn_outcome_uncommitted", reviewReplaySafe: true };
      await inbox.failTurn(reviewInputId, "proof-live", failure);
      const [candidate] = await repository.listReviewRecoveries();
      expect(candidate?.action).toBe("REQUEUE");
      if (candidate === undefined) throw new Error("candidate missing");
      fixture.database.transaction(db => db.prepare(`INSERT INTO joi_turns
        (turn_id,input_id,workbench_id,session_id,status,side_effect_started,created_at,updated_at)
        VALUES ('proof-second',?,?,'proof-race','FAILED',0,?,?)`).run(reviewInputId, workbenchId, NOW, NOW));
      expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();
      expect((await repository.listReviewRecoveries())[0]).toMatchObject({ action: "QUARANTINE", reasonCode: "review_retry_exhausted" });
    });

    it("auto-clears a quarantined review when terminal Work facts prove the goal is complete", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-auto-clear", status: "CLARIFICATION_REQUIRED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-auto-clear", now: NOW });
      seedCompletedLayer(fixture, "goal-review-auto-clear", 1);
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_goal_outcomes SET disposition = 'COMPLETED' WHERE input_id = 'goal-review-auto-clear'",
      ).run());
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CLARIFICATION_REQUIRED',
          clarification_reason_code = 'harness_review_unrecoverable', clarification_prompt = '历史评审记录无法安全恢复。' WHERE input_id = 'goal-review-auto-clear'`).run();
        // A stale scheduler may leave the derived review row pending even though
        // its Turn has already ended; completed facts must still converge it.
        connection.prepare("UPDATE joi_inbox_messages SET status = 'PENDING' WHERE input_id = ?").run(reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('turn-review-auto-clear', ?, ?, 'review-auto-clear', 'COMPLETED', 1, ?, ?)`).run(reviewInputId, workbenchId, NOW, NOW);
      });

      const candidate = (await repository.listReviewRecoveries())[0];
      expect(candidate).toMatchObject({ action: "AUTO_CLEAR", reasonCode: "review_facts_complete" });
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      expect(await repository.reconcileReview({ candidate, now: NOW })).toEqual({ action: "AUTO_CLEARED" });
      expect(fixture.database.transaction((connection) => connection.prepare(`
        SELECT status FROM joi_harness_maps WHERE goal_input_id = 'goal-review-auto-clear'`).get())).toEqual({ status: "CLEARED" });
      expect(fixture.database.transaction((connection) => connection.prepare(`
        SELECT status, clarification_reason_code FROM joi_inbox_messages WHERE input_id = 'goal-review-auto-clear'`).get())).toEqual({
        clarification_reason_code: null,
        status: "CONSUMED",
      });
    });

    it("stops reconciling an already cleared review without touching the goal inbox again", async () => {
      const LATER = "2026-08-06T11:00:00.000Z";
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-zombie", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-zombie", now: NOW });
      seedCompletedLayer(fixture, "goal-review-zombie", 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CONSUMED', failed_at = ?,
          failure_reason_code = 'legacy_scheduler_failure', failure_count = 8 WHERE input_id = ?`).run(NOW, reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('turn-review-zombie', ?, ?, 'review-zombie', 'FAILED', 0, ?, ?)`).run(reviewInputId, workbenchId, NOW, NOW);
      });

      const candidates = await repository.listReviewRecoveries();
      expect(candidates).toHaveLength(1);
      const candidate = candidates[0];
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      expect(candidate).toMatchObject({ action: "AUTO_CLEAR", reasonCode: "review_facts_complete" });
      expect(await repository.reconcileReview({ candidate, now: LATER })).toEqual({ action: "AUTO_CLEARED" });
      // The goal row was already clean CONSUMED: clearing the review must not bump its
      // updated_at, or every actor tick re-sorts the completed goal to the top of the home feed.
      const goalUpdatedAt = () => fixture.database.transaction((connection) => connection.prepare(
        "SELECT updated_at FROM joi_inbox_messages WHERE input_id = 'goal-review-zombie'").get()) as { updated_at: string };
      expect(goalUpdatedAt()).toEqual({ updated_at: NOW });
      expect(await repository.listReviewRecoveries()).toEqual([]);
      // A stale candidate kept from an earlier tick converges to a no-op instead of re-touching rows.
      expect(await repository.reconcileReview({ candidate, now: LATER })).toBeNull();
      expect(goalUpdatedAt()).toEqual({ updated_at: NOW });
    });

    it("removes a stale historical clarification after the map was already cleared", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-stale-clarification", status: "CLARIFICATION_REQUIRED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-stale-clarification", now: NOW });
      seedCompletedLayer(fixture, "goal-review-stale-clarification", 1);
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_goal_outcomes SET disposition = 'COMPLETED' WHERE input_id = 'goal-review-stale-clarification'",
      ).run());
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_harness_maps SET reviewed_revision = 1 WHERE goal_input_id = 'goal-review-stale-clarification'",
      ).run());
      forceMapCleared(fixture, "goal-review-stale-clarification");
      fixture.database.transaction((connection) => connection.prepare(`UPDATE joi_inbox_messages
        SET clarification_reason_code = 'harness_review_unrecoverable', clarification_prompt = '历史评审记录无法安全恢复。'
        WHERE input_id = 'goal-review-stale-clarification'`).run());

      const candidate = (await repository.listReviewRecoveries())[0];
      expect(candidate).toMatchObject({ action: "AUTO_CLEAR", reasonCode: "review_facts_complete" });
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      expect(await repository.reconcileReview({ candidate, now: NOW })).toEqual({ action: "AUTO_CLEARED" });
      expect(fixture.database.transaction((connection) => connection.prepare(`
        SELECT status, clarification_reason_code FROM joi_inbox_messages WHERE input_id = 'goal-review-stale-clarification'`).get())).toEqual({
        clarification_reason_code: null,
        status: "CONSUMED",
      });
    });

    it("closes a completed review after delayed Work path synchronization without replaying it", async () => {
      const goalInputId = "goal-review-sync-race";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      for (let index = 0; index < 15; index++) {
        const workId = `work-review-sync-${String(index)}`;
        fixture.database.transaction((connection) => connection.prepare(`INSERT INTO work_items
          (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          VALUES (?, ?, ?, '检查证据', '{}', 'READ', ?, ?, ?)`)
          .run(workId, workbenchId, goalInputId, index < 12 ? "COMPLETED" : "FAILED", NOW, NOW));
        await repository.chartPath({ goalInputId, open: { layer: 1, title: "待同步路径", workId }, turnId: `turn-${goalInputId}` });
      }
      // The persisted route snapshot is still open while all linked Work is already terminal.
      fixture.database.transaction(db => db.prepare("UPDATE joi_harness_paths SET status='OPEN' WHERE goal_input_id=?").run(goalInputId));
      seedCompletedLayer(fixture, goalInputId, 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await inbox.createTurn({ inputId: reviewInputId, turnId: "turn-sync-review", workbenchId, sessionId: "review-sync", createdAt: NOW });
      await inbox.completeInput(reviewInputId, "turn-sync-review");
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      expect((await feed.load(new Date(NOW))).goals[0]).toMatchObject({
        status: "REVIEWING", work: { completed: 12, failed: 3, total: 15, active: 0 },
      });
      await repository.synchronizeWorkPaths({ now: NOW });

      const [candidate] = await repository.listReviewRecoveries();
      expect(candidate).toMatchObject({ action: "AUTO_CLEAR", reasonCode: "review_facts_complete" });
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      expect(await repository.reconcileReview({ candidate, now: NOW })).toEqual({ action: "AUTO_CLEARED" });
      expect((await feed.load(new Date(NOW))).goals[0]).toMatchObject({ status: "COMPLETED", completionSummary: "一层完成" });
      expect(await repository.listReviewRecoveries()).toEqual([]);
      expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT status, (SELECT COUNT(*) FROM joi_turns WHERE input_id = ?) AS turns FROM joi_inbox_messages WHERE input_id = ?",
      ).get(reviewInputId, reviewInputId))).toEqual({ status: "CONSUMED", turns: 1 });
    });

    it("auto-clears rather than quarantines a normally consumed review with complete facts", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-normal", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-normal", now: NOW });
      seedCompletedLayer(fixture, "goal-review-normal", 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('turn-review-normal', ?, ?, 'review-normal', 'COMPLETED', 0, ?, ?)`).run(reviewInputId, workbenchId, NOW, NOW);
      });

      expect(await repository.listReviewRecoveries()).toEqual([expect.objectContaining({
        action: "AUTO_CLEAR", reasonCode: "review_facts_complete",
      })]);
    });

    // "continue" is deliberately absent: a wasted review over a CONTINUE outcome with
    // converged facts is the dead zone the recovery scan must requeue, covered below.
    it.each([
      "live-review", "active-work", "open-path", "missing-path", "blocked",
      "waiting-gate", "reviewing-gate", "canceled", "new-revision",
    ])("does not auto-close completed review when %s appears, including after scanning", async (blocker) => {
      const goalInputId = "goal-review-recheck";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
          VALUES ('turn-review-recheck', ?, ?, 'review-recheck', 'COMPLETED', ?, ?)`)
          .run(reviewInputId, workbenchId, NOW, NOW);
      });
      const [candidate] = await repository.listReviewRecoveries();
      expect(candidate).toMatchObject({ action: "AUTO_CLEAR" });
      if (candidate === undefined) throw new Error("review recovery candidate missing");

      fixture.database.transaction((connection) => {
        if (blocker === "live-review") connection.prepare("UPDATE joi_turns SET status = 'RUNNING' WHERE turn_id = 'turn-review-recheck'").run();
        if (blocker === "active-work" || blocker === "missing-path") connection.prepare(`INSERT INTO work_items
          (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          VALUES ('work-review-recheck', ?, ?, '新证据', '{}', 'READ', ?, ?, ?)`)
          .run(workbenchId, goalInputId, blocker === "active-work" ? "READY" : "COMPLETED", NOW, NOW);
        if (blocker === "blocked") connection.prepare("UPDATE joi_goal_outcomes SET disposition = 'BLOCKED' WHERE input_id = ?")
          .run(goalInputId);
        if (blocker === "waiting-gate" || blocker === "reviewing-gate") connection.prepare(`INSERT INTO joi_goal_execution_gates
          (goal_input_id, question_id, question_version, status, reason_code, created_at, updated_at)
          VALUES (?, 'question-recheck', 1, ?, 'question_required', ?, ?)`)
          .run(goalInputId, blocker === "waiting-gate" ? "WAITING_INPUT" : "REVIEWING", NOW, NOW);
        if (blocker === "canceled") connection.prepare("UPDATE joi_inbox_messages SET canceled_at = ? WHERE input_id = ?").run(NOW, goalInputId);
      });
      if (blocker === "new-revision") seedCompletedLayer(fixture, goalInputId, 2);
      if (blocker === "open-path") await repository.chartPath({
        goalInputId, open: { layer: 1, title: "未完成验证" }, turnId: "turn-review-recheck",
      });
      expect(await repository.listReviewRecoveries()).toEqual([]);
      expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();
      expect((await repository.loadGoalProjections())[0]?.mapStatus).toBe("ACTIVE");
    });

    it("closes a quarantined historical review only after the user confirms and gates pass", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-history-close", status: "CLARIFICATION_REQUIRED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-history-close", now: NOW });
      seedCompletedLayer(fixture, "goal-review-history-close", 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => {
        connection.prepare(`UPDATE joi_inbox_messages SET status = 'CLARIFICATION_REQUIRED',
          clarification_reason_code = 'harness_review_unrecoverable', clarification_prompt = '确认' WHERE input_id = 'goal-review-history-close'`).run();
        connection.prepare("UPDATE joi_inbox_messages SET status = 'CONSUMED' WHERE input_id = ?").run(reviewInputId);
        connection.prepare(`INSERT INTO joi_turns
          (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at)
          VALUES ('turn-review-history-close', ?, ?, 'review-history-close', 'COMPLETED', 1, ?, ?)`).run(reviewInputId, workbenchId, NOW, NOW);
      });

      const inboxRepository = new SqliteJoiInboxRepository(fixture.database);
      const closed = await inboxRepository.closeHistoricalReview("goal-review-history-close");
      expect(closed).toMatchObject({ inputId: "goal-review-history-close", status: "CONSUMED" });
      expect(fixture.database.transaction((connection) => connection.prepare(`
        SELECT status FROM joi_harness_maps WHERE goal_input_id = 'goal-review-history-close'`).get())).toEqual({ status: "CLEARED" });
      expect(await inboxRepository.closeHistoricalReview("goal-review-history-close")).toBeNull();
    });

    it("quarantines an active map whose canonical review row is missing", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-missing", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-missing", now: NOW });
      seedCompletedLayer(fixture, "goal-review-missing", 1);
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_goal_outcomes SET disposition = 'BLOCKED' WHERE input_id = 'goal-review-missing'",
      ).run());
      fixture.database.transaction((connection) => connection.prepare(`UPDATE joi_harness_maps
        SET reviewed_revision = 1 WHERE goal_input_id = 'goal-review-missing'`).run());

      const candidates = await repository.listReviewRecoveries();
      expect(candidates).toHaveLength(1);
      const candidate = candidates[0];
      if (candidate === undefined) throw new Error("review recovery candidate missing");
      expect(candidate).toMatchObject({ action: "QUARANTINE", reasonCode: "review_row_missing" });
      await expect(repository.reconcileReview({ candidate, now: NOW })).resolves.toEqual({ action: "QUARANTINED" });
    });
  });

  describe("explicit historical review recovery", () => {
    it("does not schedule a fresh review solely because a legacy goal was reopened", async () => {
      const goalInputId = "legacy-reopened-goal";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ goalInputId, workbenchId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1, "CONTINUE");
      fixture.database.transaction((db) => {
        db.prepare("UPDATE joi_inbox_messages SET reopened_at = ? WHERE input_id = ?").run(NOW, goalInputId);
        db.prepare("UPDATE joi_harness_maps SET reviewed_revision = 1 WHERE goal_input_id = ?").run(goalInputId);
        const reviewId = "joi_harness_review:goal:" + goalInputId + ":r1";
        db.prepare("INSERT INTO joi_inbox_messages (input_id, idempotency_key, body, status, goal_input_id, workbench_id, created_at, updated_at) VALUES (?, 'legacy-review', 'saved review', 'CONSUMED', ?, ?, ?, ?)").run(reviewId, goalInputId, workbenchId, NOW, NOW);
        db.prepare("INSERT INTO joi_turns (turn_id, input_id, workbench_id, session_id, status, side_effect_started, created_at, updated_at) VALUES ('legacy-review', ?, ?, 'legacy-review', 'FAILED', 1, ?, ?)").run(reviewId, workbenchId, NOW, NOW);
      });
      expect(await repository.listReviewDigests()).toEqual([]);
      expect(await repository.listReviewRecoveries()).toEqual([expect.objectContaining({ action: "QUARANTINE", reasonCode: "review_side_effect_unknown" })]);
    });

    it.each((["missing", "open", "waiting"] as const).flatMap((gate) =>
      (["RESULT_CONTINUE", "RESULT_SYNTHESIZED"] as const).map((outcome) => ({ gate, outcome })),
    ))("rechecks saved evidence with a $gate gate and $outcome without replaying the historical review", async ({ gate, outcome }) => {
      const { candidate, goalInputId, reviewInputId, workbenchId, question } = await seedQuarantinedReview(fixture, repository, gate);
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      const patch = { actionChoice: "RESUME" as const, expectedQuestionId: question.questionId, expectedQuestionVersion: question.questionVersion };
      expect(await inbox.clarify(goalInputId, patch)).toMatchObject({ inputId: goalInputId, status: "ROUTED", body: "goal body" });
      const recovered = fixture.database.transaction((db) => db.prepare("SELECT question_version, status, resume_input_id FROM joi_goal_execution_gates WHERE goal_input_id = ?").get(goalInputId)) as { question_version: number; resume_input_id: string; status: string };
      expect(recovered).toMatchObject({ question_version: gate === "open" ? 4 : 1, status: "REVIEWING" });
      expect(await new SqliteJoiInboxRepository(fixture.database, fixture.clock).clarify(goalInputId, patch)).toBeNull();
      const recovery = await inbox.loadInput(recovered.resume_input_id);
      expect(recovery?.body).toContain("Do not replay");
      await inbox.createTurn({ inputId: recovered.resume_input_id, workbenchId, sessionId: "explicit-recovery", turnId: "explicit-recovery", createdAt: NOW });
      await expect(inbox.completeInput(recovered.resume_input_id, "explicit-recovery")).rejects.toMatchObject({ code: "goal_resume_required" });
      await inbox.resumeGoal({ inputId: recovered.resume_input_id, turnId: "explicit-recovery" });
      await inbox.completeInput(recovered.resume_input_id, "explicit-recovery");
      const synthesis = fixture.database.transaction((db) => db.prepare("SELECT input_id FROM joi_inbox_messages WHERE goal_input_id = ? AND input_id LIKE 'joi_result_input:%' AND status = 'PENDING'").get(goalInputId)) as { input_id: string } | undefined;
      expect(synthesis).toBeDefined();
      if (synthesis === undefined) throw new Error("fresh synthesis missing");
      await inbox.createTurn({ inputId: synthesis.input_id, workbenchId, sessionId: "fresh-synthesis", turnId: "fresh-synthesis", createdAt: NOW });
      await inbox.completeInput(synthesis.input_id, "fresh-synthesis", { outcome, completionSummary: "Current evidence assessment." });
      expect(await repository.reconcileReview({ candidate, now: NOW })).toBeNull();
      expect(await repository.enqueueReview({ digest: candidate.digest, now: NOW })).toBeNull();
      const [freshDigest] = await repository.listReviewDigests();
      expect(freshDigest).toMatchObject({ goalInputId, resultRevision: 1 });
      if (freshDigest === undefined) throw new Error("fresh review missing");
      const freshReviewId = await repository.enqueueReview({ digest: freshDigest, now: NOW });
      expect(freshReviewId).not.toBeNull();
      expect(freshReviewId).not.toBe(reviewInputId);
      expect(await repository.listReviewDigests()).toEqual([]);
      expect(await repository.listReviewRecoveries()).toEqual([]);
      if (outcome === "RESULT_SYNTHESIZED") {
        if (freshReviewId === null) throw new Error("fresh review missing");
        await inbox.createTurn({ inputId: freshReviewId, workbenchId, sessionId: "fresh-review", turnId: "fresh-review", createdAt: NOW });
        expect(await repository.clearMap({ goalInputId, turnId: "historical-review" })).toBe(false);
        await inbox.completeInput(freshReviewId, "fresh-review");
        expect((await repository.loadGoalProjections())[0]?.mapStatus).toBe("CLEARED");
      }
      expect(await inbox.loadInput(reviewInputId)).toMatchObject({ status: "CONSUMED" });
      expect(fixture.database.transaction((db) => db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE input_id = ?").get(goalInputId))).toEqual({ n: 1 });
      expect(fixture.database.transaction((db) => db.prepare("SELECT COUNT(*) AS n FROM dispatch_attempts WHERE work_id = 'saved-work'").get())).toEqual({ n: 1 });
      expect(fixture.database.transaction((db) => db.prepare("SELECT body FROM work_result_bodies WHERE body_ref = 'body-saved-work'").get())).toEqual({ body: "RAW" });
      expect(fixture.database.transaction((db) => db.prepare("SELECT status, side_effect_started FROM joi_turns WHERE turn_id = 'historical-review'").get())).toEqual({ status: "FAILED", side_effect_started: 1 });
    });

    it("preserves supplements once across reconstruction and rejects the answered recovery card", async () => {
      const { goalInputId, question } = await seedQuarantinedReview(fixture, repository, "open");
      const patch = { text: "Only fill the evidence gap.", expectedQuestionId: question.questionId, expectedQuestionVersion: question.questionVersion };
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      expect(await inbox.clarify(goalInputId, patch)).toMatchObject({ status: "ROUTED", body: "goal body" });
      expect(await new SqliteJoiInboxRepository(fixture.database, fixture.clock).clarify(goalInputId, patch)).toBeNull();
      expect(fixture.database.transaction((db) => db.prepare("SELECT kind,body FROM joi_goal_requirement_sources WHERE goal_input_id = ? ORDER BY source_revision").all(goalInputId)))
        .toEqual([{ kind: "LEGACY", body: "goal body" }, { kind: "USER", body: "Only fill the evidence gap." }]);
    });

    it("keeps a consumed legacy recovery input immutable when its gate is missing", async () => {
      const { goalInputId, workbenchId, question } = await seedQuarantinedReview(fixture, repository, "missing");
      const oldResumeId = "joi_goal_resume:goal:" + goalInputId + ":v1";
      fixture.database.transaction((db) => db.prepare("INSERT INTO joi_inbox_messages (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at) VALUES (?, 'consumed-legacy-resume', 'saved answer', 'CONSUMED', ?, ?, ?, ?)").run(oldResumeId, workbenchId, goalInputId, NOW, NOW));
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      expect(await inbox.clarify(goalInputId, { actionChoice: "RESUME", expectedQuestionId: question.questionId, expectedQuestionVersion: question.questionVersion })).toMatchObject({ status: "ROUTED" });
      expect(await inbox.loadInput(oldResumeId)).toMatchObject({ status: "CONSUMED", body: "saved answer" });
      expect((await inbox.loadInput("joi_goal_resume:goal:" + goalInputId + ":v2"))?.body).toContain("Do not replay");
    });

    it("rechecks evidence after an interrupted historical recovery is retried", async () => {
      const { goalInputId, workbenchId, question } = await seedQuarantinedReview(fixture, repository, "waiting");
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      await inbox.clarify(goalInputId, { actionChoice: "RESUME", expectedQuestionId: question.questionId, expectedQuestionVersion: question.questionVersion });
      const resumeId = "joi_goal_resume:goal:" + goalInputId + ":v1";
      await inbox.createTurn({ inputId: resumeId, workbenchId, sessionId: "interrupted", turnId: "interrupted", createdAt: NOW });
      await inbox.recordTurnProgress("interrupted", { formalOutputStarted: false, sideEffectStarted: true });
      await inbox.failTurn(resumeId, "interrupted");
      await inbox.recoverInterruptedGoalReviews();
      const interrupted = (await inbox.list()).find((item) => item.inputId === goalInputId);
      expect(interrupted?.clarificationReasonCode).toBe("goal_review_interrupted");
      if (interrupted?.questionId === undefined || interrupted.questionVersion === undefined) throw new Error("retry question missing");
      await inbox.clarify(goalInputId, { text: "Keep the saved answers and retry the review.", expectedQuestionId: interrupted.questionId, expectedQuestionVersion: interrupted.questionVersion });
      const retryId = "joi_goal_resume:goal:" + goalInputId + ":v" + String(interrupted.questionVersion);
      await inbox.createTurn({ inputId: retryId, workbenchId, sessionId: "retry", turnId: "retry", createdAt: NOW });
      await inbox.resumeGoal({ inputId: retryId, turnId: "retry" });
      await inbox.completeInput(retryId, "retry");
      expect(fixture.database.transaction((db) => db.prepare("SELECT COUNT(*) AS n FROM joi_inbox_messages WHERE goal_input_id = ? AND input_id LIKE 'joi_result_input:%' AND status = 'PENDING'").get(goalInputId))).toEqual({ n: 1 });
    });

    it.each(["canceled", "dismissed", "active-work", "live-turn", "pending-child", "waiting-question", "reviewing-gate", "stale-version", "wrong-action"])("refuses a historical recovery with %s without changing the saved goal", async (blocker) => {
      const { goalInputId, workbenchId, question } = await seedQuarantinedReview(fixture, repository, "open");
      fixture.database.transaction((db) => {
        if (blocker === "canceled") db.prepare("UPDATE joi_inbox_messages SET canceled_at = ? WHERE input_id = ?").run(NOW, goalInputId);
        if (blocker === "dismissed") db.prepare("UPDATE joi_inbox_messages SET dismissed_at = ? WHERE input_id = ?").run(NOW, goalInputId);
        if (blocker === "active-work") db.prepare("UPDATE work_items SET status = 'RUNNING' WHERE work_id = 'saved-work'").run();
        if (blocker === "live-turn") db.prepare("UPDATE joi_turns SET status = 'RUNNING' WHERE turn_id = 'historical-review'").run();
        if (blocker === "pending-child") db.prepare("INSERT INTO joi_inbox_messages (input_id, idempotency_key, body, status, goal_input_id, workbench_id, created_at, updated_at) VALUES ('other-child', 'other-child', 'other request', 'PENDING', ?, ?, ?, ?)").run(goalInputId, workbenchId, NOW, NOW);
        if (blocker === "waiting-question" || blocker === "reviewing-gate") db.prepare("UPDATE joi_goal_execution_gates SET status = ? WHERE goal_input_id = ?").run(blocker === "waiting-question" ? "WAITING_INPUT" : "REVIEWING", goalInputId);
      });
      const before = fixture.database.transaction((db) => db.prepare("SELECT * FROM joi_inbox_messages ORDER BY input_id").all());
      const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
      expect(await inbox.clarify(goalInputId, { actionChoice: blocker === "wrong-action" ? "ACCEPT_CURRENT" : "RESUME", expectedQuestionId: question.questionId, expectedQuestionVersion: question.questionVersion + (blocker === "stale-version" ? 1 : 0) })).toBeNull();
      expect(fixture.database.transaction((db) => db.prepare("SELECT * FROM joi_inbox_messages ORDER BY input_id").all())).toEqual(before);
    });
  });

  describe("wayfinder-driven goal lifecycle", () => {
    it("keeps dispatched roadmap layers across synchronization while layer 22 is open", async () => {
      const goalInputId = "goal-cross-layer";
      const { workbenchId } = seedGoal(fixture, { goalInputId, turn: true, turnStatus: "RUNNING" });
      const turnId = `turn-${goalInputId}`;
      const partner = await fixture.partners.add({ displayName: "Reader", kind: "local-pi", capabilities: [], skills: [], tools: [] });
      const service = new WorkOrchestrationService({ clock: fixture.clock, ids: fixture.ids, partners: fixture.partners,
        repository: new SqliteWorkPlanRepository(fixture.database), policy: { evaluate: () => Promise.resolve({ allowed: true }) } });
      const work = { acceptanceChecks: [{ kind: "BODY_PRESENT" as const }], accessMode: "READ" as const,
        instructions: "Check the assigned output.", partnerId: partner.partnerId };
      const plan = { inputId: goalInputId, workbenchId, turnId, dependencies: [] };
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      fixture.database.transaction(db => db.prepare(`INSERT INTO joi_harness_paths
        (path_id, goal_input_id, layer, title, status, created_at, updated_at)
        VALUES ('prior-path', ?, 22, 'Old branch', 'OPEN', ?, ?)`).run(goalInputId,NOW,NOW));
      fixture.clock.advance(Date.parse(NOW) - fixture.clock.now().getTime() + 1_000);
      await service.plan({ ...plan, work: [
        { ...work, key: "later", title: "第28层：标题仅为描述", layer: 31 },
        { ...work, key: "peer", title: "Same batch" },
        { ...work, key: "earlier", title: "Independent branch", layer: 23 },
        { ...work, key: "related", title: "Related branch", layer: 23 },
      ] });
      const now = fixture.clock.now().toISOString();
      await expect(repository.synchronizeWorkPaths({ now })).resolves.toEqual({ created: 4, closed: 0 });
      await expect(repository.synchronizeWorkPaths({ now })).resolves.toEqual({ created: 0, closed: 0 });
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      const map = (await feed.loadGoalDetail(goalInputId, { offset: 0, limit: 10 }))?.harness;
      expect(map).toMatchObject({ currentLayer: 31, pathCount: 5 });
      expect(Object.fromEntries(map?.paths.map(path => [path.title, path.layer]) ?? [])).toEqual({
        "Old branch": 22, "第28层：标题仅为描述": 31, "Same batch": 23, "Independent branch": 23, "Related branch": 23,
      });
      expect(map?.paths).toContainEqual(expect.objectContaining({ pathId: "prior-path", status: "OPEN" }));
      await expect(service.plan({ ...plan, work: [{ ...work, key: "invalid", title: "Invalid", layer: 1.5 }] }))
        .rejects.toMatchObject({ code: "harness_path_invalid" });
    });

    it.each(["review", "follow-up", "bound review", "open layer"])("automatically groups deep %s Work in the next layer without replaying old review depth", async (origin) => {
      const goalInputId = "goal-deep-review";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      const legacyPathAt = "2026-08-06T10:00:01.000Z";
      const nextTurnAt = "2026-08-06T10:00:02.000Z";
      const workCreatedAt = "2026-08-06T10:00:03.000Z";
      const turnId = origin === "bound review" || origin === "open layer" ? "deep-review-turn" : null;
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      fixture.database.transaction(db => {
        const review = db.prepare(`INSERT INTO joi_inbox_messages
          (input_id,idempotency_key,body,status,goal_input_id,workbench_id,created_at,updated_at)
          VALUES (?,?,'Review','CONSUMED',?,?,?,?)`);
        for (let index = 1; index <= 40; index += 1) {
          const id = `joi_harness_review:goal:${goalInputId}:r${String(index)}`;
          review.run(id,id,goalInputId,workbenchId,NOW,NOW);
        }
        if (origin !== "follow-up") {
          const nextReview = `joi_harness_review:goal:${goalInputId}:r41`;
          review.run(nextReview,nextReview,goalInputId,workbenchId,nextTurnAt,nextTurnAt);
          if (turnId !== null) db.prepare(`INSERT INTO joi_turns
            (turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
            VALUES (?,?,?,'deep-review-session','COMPLETED',?,?)`).run(turnId,nextReview,workbenchId,nextTurnAt,nextTurnAt);
        }
        db.prepare(`INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,status,created_at,updated_at)
          VALUES ('legacy-path',?,32,'Prior path',?,?,?)`).run(goalInputId,origin === "open layer" ? "OPEN" : "CLOSED",legacyPathAt,legacyPathAt);
      });
      if (origin === "follow-up") {
        fixture.clock.advance(Date.parse(nextTurnAt) - fixture.clock.now().getTime());
        const inbox = new SqliteJoiInboxRepository(fixture.database, fixture.clock);
        await expect(inbox.retry(goalInputId, { text: "Check the latest evidence" })).resolves.toMatchObject({ status: "PENDING" });
      }
      fixture.database.transaction(db => {
        const work = db.prepare(`INSERT INTO work_items
          (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at,planned_by_turn_id)
          VALUES (?,?,?,?,'{}','READ','READY',?,?,?)`);
        work.run("deep-work-a",workbenchId,goalInputId,"deep-work-a",workCreatedAt,workCreatedAt,turnId);
      });
      await expect(repository.synchronizeWorkPaths({ now: workCreatedAt })).resolves.toEqual({ closed: 0, created: 1 });
      const secondWorkAt = "2026-08-06T10:00:05.000Z";
      if (turnId !== null) fixture.database.transaction(db => db.prepare(`INSERT INTO joi_harness_paths
        (path_id,goal_input_id,layer,title,status,created_at,updated_at)
        VALUES ('intervening-path',?,34,'Separate reasoning','CLOSED','2026-08-06T10:00:04.000Z','2026-08-06T10:00:04.000Z')`).run(goalInputId));
      fixture.database.transaction(db => db.prepare(`INSERT INTO work_items
        (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at,planned_by_turn_id)
        VALUES ('deep-work-b',?,?,'deep-work-b','{}','READ','READY',?,?,?)`)
        .run(workbenchId,goalInputId,secondWorkAt,secondWorkAt,turnId));
      await expect(repository.synchronizeWorkPaths({ now: secondWorkAt })).resolves.toEqual({ closed: 0, created: 1 });
      await expect(repository.synchronizeWorkPaths({ now: secondWorkAt })).resolves.toEqual({ closed: 0, created: 0 });
      const rows = fixture.database.transaction(db => db.prepare(
        "SELECT path_id AS pathId,layer FROM joi_harness_paths WHERE goal_input_id=? ORDER BY layer,path_id",
      ).all(goalInputId));
      expect(rows).toEqual([
        { pathId: "legacy-path", layer: 32 },
        { pathId: "harness_path:work:deep-work-a", layer: 33 },
        { pathId: "harness_path:work:deep-work-b", layer: 33 },
        ...(turnId === null ? [] : [{ pathId: "intervening-path", layer: 34 }]),
      ]);
    });

    async function seedPathWork(status: "RUNNING" | "FAILED" = "RUNNING") {
      const goalInputId = "goal-canonical-path";
      const { workbenchId } = seedGoal(fixture, { goalInputId, turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      fixture.database.transaction(db => db.prepare(`INSERT INTO work_items
        (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES ('canonical-work',?,?,'Work title','{}','READ',?,?,?)`).run(workbenchId, goalInputId, status, NOW, NOW));
      return { goalInputId, workId: "canonical-work", turnId: `turn-${goalInputId}` };
    }

    it("reuses the synchronized Work path when the planner charts a different title", async () => {
      const goal = await seedPathWork();
      await repository.synchronizeWorkPaths({ now: NOW });
      const first = await repository.chartPath({ ...goal, open: { layer: 1, title: "Planner title", workId: goal.workId } });
      const again = await repository.chartPath({ ...goal, open: { layer: 1, title: "Planner title", workId: goal.workId } });
      expect(first.pathId).toBe(`harness_path:work:${goal.workId}`);
      expect(again).toEqual(first);
      const rows = fixture.database.transaction(db => db.prepare("SELECT path_id,title FROM joi_harness_paths WHERE work_id=?").all(goal.workId));
      expect(rows).toEqual([{ path_id: first.pathId, title: "Planner title" }]);
    });

    it("charts a terminal Work as closed and reuses a planner-first path during synchronization", async () => {
      const goal = await seedPathWork("FAILED");
      const first = await repository.chartPath({ ...goal, open: { layer: 1, title: "Failure evidence", workId: goal.workId } });
      expect(first.status).toBe("CLOSED");
      await expect(repository.synchronizeWorkPaths({ now: NOW })).resolves.toEqual({ closed: 0, created: 0 });
      expect((await repository.chartPath({ ...goal, open: { layer: 1, title: "Failure evidence", workId: goal.workId } })).pathId).toBe(first.pathId);
    });

    it.each(["READY", "RUNNING", "WAITING"])("reopens a closed Work path when recovery makes the Work %s", async (status) => {
      const goal = await seedPathWork("FAILED");
      await repository.synchronizeWorkPaths({ now: NOW });
      const recoveredAt = "2026-08-06T10:01:00.000Z";
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET status=?,updated_at=? WHERE work_id=?").run(status, recoveredAt, goal.workId));
      await repository.synchronizeWorkPaths({ now: recoveredAt });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_harness_paths WHERE work_id=?").get(goal.workId)))
        .toEqual({ status: "OPEN" });
      expect((await repository.loadGoalProjections())[0]?.openPathCount).toBe(1);
      const snapshot = fixture.database.transaction(db => db.prepare("SELECT * FROM joi_harness_paths WHERE work_id=?").all(goal.workId));
      await repository.synchronizeWorkPaths({ now: "2026-08-06T10:02:00.000Z" });
      expect(fixture.database.transaction(db => db.prepare("SELECT * FROM joi_harness_paths WHERE work_id=?").all(goal.workId))).toEqual(snapshot);
    });

    it("preserves a decision-closed path during Work recovery", async () => {
      const goal = await seedPathWork();
      await repository.synchronizeWorkPaths({ now: NOW });
      await repository.recordDecision({ ...goal, kind: "SCOPE", summary: "Explicitly settled scope",
        closePathId: `harness_path:work:${goal.workId}` });
      fixture.database.transaction(db => db.prepare("UPDATE work_items SET status='RUNNING',updated_at='2099-01-01T00:00:00.000Z' WHERE work_id=?").run(goal.workId));
      await repository.synchronizeWorkPaths({ now: "2099-01-01T00:01:00.000Z" });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_harness_paths WHERE work_id=?").get(goal.workId)))
        .toEqual({ status: "CLOSED" });
    });

    it("preserves excluded paths and cleared maps during Work recovery", async () => {
      const goal = await seedPathWork("FAILED");
      await repository.synchronizeWorkPaths({ now: NOW });
      fixture.database.transaction(db => {
        db.prepare("UPDATE joi_harness_paths SET status='OUT_OF_SCOPE' WHERE work_id=?").run(goal.workId);
        db.prepare("UPDATE work_items SET status='RUNNING',updated_at='2026-08-06T10:01:00.000Z' WHERE work_id=?").run(goal.workId);
      });
      await repository.synchronizeWorkPaths({ now: "2026-08-06T10:02:00.000Z" });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_harness_paths WHERE work_id=?").get(goal.workId)))
        .toEqual({ status: "OUT_OF_SCOPE" });
      fixture.database.transaction(db => db.prepare("UPDATE joi_harness_paths SET status='CLOSED' WHERE work_id=?").run(goal.workId));
      forceMapCleared(fixture, goal.goalInputId);
      await repository.synchronizeWorkPaths({ now: "2026-08-06T10:03:00.000Z" });
      expect(fixture.database.transaction(db => db.prepare("SELECT status FROM joi_harness_paths WHERE work_id=?").get(goal.workId)))
        .toEqual({ status: "CLOSED" });
    });

    it("projects legacy duplicate Work links once before pagination without deleting history", async () => {
      const goal = await seedPathWork();
      await repository.synchronizeWorkPaths({ now: NOW });
      fixture.database.transaction(db => {
        db.prepare(`INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,status,work_id,created_at,updated_at)
          VALUES ('planner-path',?,1,'Planner title','OPEN',?,'2026-08-06T10:00:01.000Z',?)`).run(goal.goalInputId, goal.workId, NOW);
        for (const pathId of ["unlinked-a", "unlinked-b"]) db.prepare(`INSERT INTO joi_harness_paths
          (path_id,goal_input_id,layer,title,status,created_at,updated_at) VALUES (?, ?, 1,'Same title','OPEN',?,?)`)
          .run(pathId, goal.goalInputId, NOW, NOW);
      });
      const feed = new SqliteJoiHomeFeedRepository(fixture.database);
      const first = await feed.loadGoalDetail(goal.goalInputId, { offset: 0, limit: 2 });
      const second = await feed.loadGoalDetail(goal.goalInputId, { offset: 2, limit: 2 });
      expect(first?.harness?.pathCount).toBe(3);
      expect(first?.nextOffset).toBe(2);
      expect(second?.nextOffset).toBeUndefined();
      const paths = [...(first?.harness?.paths ?? []), ...(second?.harness?.paths ?? [])];
      expect(paths.map(path => path.pathId)).toEqual(["planner-path", "unlinked-b", "unlinked-a"]);
      const projection = (await repository.loadGoalProjections())[0];
      expect(projection?.openPathCount).toBe(3);
      expect(projection?.topPaths.some(path => path.title === "Work title")).toBe(false);
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM joi_harness_paths WHERE goal_input_id=?").get(goal.goalInputId)))
        .toEqual({ n: 4 });
    });

    it("does not automatically review an internal result notification with a historical map", async () => {
      const goalInputId = "joi_result_input:legacy-map";
      const { workbenchId } = seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId, now: NOW });
      seedCompletedLayer(fixture, goalInputId, 1);
      expect(await repository.listReviewDigests()).toEqual([]);
      const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      expect(feed.goals).toEqual([]);
      expect(feed.thinking).toEqual([]);
    });

    it("projects a synthesized active map as review instead of a terminal goal", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-review-state", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-review-state", now: NOW });
      seedCompletedLayer(fixture, "goal-review-state", 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      await repository.enqueueReview({ digest, now: NOW });

      let feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      expect(feed.goals[0]).toMatchObject({ canDelete: false, goalId: "goal-review-state", status: "REVIEWING" });
      expect(feed.goals[0]?.completionSummary).toBeUndefined();
      expect(feed.thinking).toEqual([expect.objectContaining({
        goalId: "goal-review-state", stage: "REVIEWING",
      })]);

      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-review-extension', ?, 'goal-review-state', '补充验证', '{}', 'READ', 'PLANNED', ?, ?)`)
        .run(workbenchId, NOW, NOW));
      feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      expect(feed.goals[0]).toMatchObject({ canDelete: false, goalId: "goal-review-state", status: "EXTENDING" });
      expect(feed.thinking).toEqual([expect.objectContaining({
        goalId: "goal-review-state", stage: "EXTENDING",
      })]);
    });

    it("synchronizes goal Work into deterministic path facts and closes paths from Work truth", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-path-sync", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-path-sync", now: NOW });
      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-path-sync', ?, 'goal-path-sync', '核对证据', '{}', 'READ', 'RUNNING', ?, ?)`)
        .run(workbenchId, NOW, NOW));

      const synchronizer = repository as unknown as {
        synchronizeWorkPaths(input: { now: string }): Promise<{ closed: number; created: number }>;
      };
      await expect(synchronizer.synchronizeWorkPaths({ now: NOW })).resolves.toEqual({ closed: 0, created: 1 });
      expect((await repository.loadGoalProjections())[0]).toMatchObject({
        currentLayer: 1,
        openPathCount: 1,
        topPaths: [expect.objectContaining({ status: "OPEN", title: "核对证据" })],
      });

      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE work_items SET status = 'COMPLETED', updated_at = ? WHERE work_id = 'work-path-sync'",
      ).run(NOW));
      await expect(synchronizer.synchronizeWorkPaths({ now: NOW })).resolves.toEqual({ closed: 1, created: 0 });
      expect((await repository.loadGoalProjections())[0]).toMatchObject({ openPathCount: 0 });
    });

    it("clears a map only from its active review turn after all mechanical gates pass", async () => {
      const { workbenchId } = seedGoal(fixture, { goalInputId: "goal-clear-gates", status: "CONSUMED", turn: true });
      await repository.createMap({ workbenchId, goalInputId: "goal-clear-gates", now: NOW });
      seedCompletedLayer(fixture, "goal-clear-gates", 1);
      const [digest] = await repository.listReviewDigests();
      if (digest === undefined) throw new Error("review digest missing");
      const reviewInputId = await repository.enqueueReview({ digest, now: NOW });
      if (reviewInputId === null) throw new Error("review input missing");
      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
        VALUES ('turn-review-clear', ?, ?, 'review-session', 'RUNNING', ?, ?)`)
        .run(reviewInputId, workbenchId, NOW, NOW));

      expect(await repository.clearMap({ goalInputId: "goal-clear-gates", turnId: "turn-goal-clear-gates" })).toBe(false);
      seedCompletedLayer(fixture, "goal-clear-gates", 2);
      const [nextDigest] = await repository.listReviewDigests();
      if (nextDigest === undefined) throw new Error("next review digest missing");
      const nextReviewInputId = await repository.enqueueReview({ digest: nextDigest, now: NOW });
      if (nextReviewInputId === null) throw new Error("next review input missing");
      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
        VALUES ('turn-review-clear-current', ?, ?, 'review-session-current', 'RUNNING', ?, ?)`)
        .run(nextReviewInputId, workbenchId, NOW, NOW));
      expect(await repository.clearMap({ goalInputId: "goal-clear-gates", turnId: "turn-review-clear" })).toBe(false);
      const path = await repository.chartPath({
        goalInputId: "goal-clear-gates", open: { layer: 1, title: "仍未闭合" }, turnId: "turn-review-clear-current",
      });
      expect(await repository.clearMap({ goalInputId: "goal-clear-gates", turnId: "turn-review-clear-current" })).toBe(false);
      await repository.chartPath({
        close: { pathId: path.pathId, status: "CLOSED" }, goalInputId: "goal-clear-gates", turnId: "turn-review-clear-current",
      });
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_goal_outcomes SET disposition = 'CONTINUE' WHERE input_id = 'goal-clear-gates'",
      ).run());
      expect(await repository.clearMap({ goalInputId: "goal-clear-gates", turnId: "turn-review-clear-current" })).toBe(false);
      fixture.database.transaction((connection) => connection.prepare(
        "UPDATE joi_goal_outcomes SET disposition = 'COMPLETED' WHERE input_id = 'goal-clear-gates'",
      ).run());
      expect(await repository.clearMap({ goalInputId: "goal-clear-gates", turnId: "turn-review-clear-current" })).toBe(false);
      fixture.database.transaction(connection => {
        connection.prepare("UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='turn-review-clear'").run();
        connection.prepare("UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id=?").run(reviewInputId);
      });
      expect(await repository.clearMap({ goalInputId: "goal-clear-gates", turnId: "turn-review-clear-current" })).toBe(true);
      expect(await repository.clearMap({ goalInputId: "goal-clear-gates", turnId: "turn-review-clear-current" })).toBe(false);
      const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      expect(feed.goals[0]).toMatchObject({ canDelete: true, status: "COMPLETED" });
      expect(feed.goals[0]?.completionSummary).toBe("一层完成");
    });
  });

  describe("home feed merge", () => {
    it("merges the harness projection into goal cards and hides review inputs", async () => {
      seedGoal(fixture, { goalInputId: "goal-feed", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-feed", goalInputId: "goal-feed", now: NOW });
      await repository.nameDestination({ destination: "目的地", goalInputId: "goal-feed", turnId: "turn-goal-feed" });
      await repository.chartPath({ goalInputId: "goal-feed", open: { layer: 1, title: "路径" }, turnId: "turn-goal-feed" });
      fixture.database.transaction((connection) => connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, workbench_id, goal_input_id, created_at, updated_at)
        VALUES ('joi_harness_review:goal:goal-feed:r1', 'key-review', 'review', 'PENDING', 'workbench-goal-feed', 'goal-feed', ?, ?)`)
        .run(NOW, NOW));
      const feed = await new SqliteJoiHomeFeedRepository(fixture.database).load(new Date(NOW));
      expect(feed.goals.map((goal) => goal.goalId)).toEqual(["goal-feed"]);
      const harnessDto = feed.goals[0]?.harness;
      expect(harnessDto).toMatchObject({
        currentLayer: 1,
        decisionCount: 0,
        destination: "目的地",
        mapStatus: "ACTIVE",
        openPathCount: 1,
      });
      expect(harnessDto?.topPaths.map((topPath) => ({ status: topPath.status, title: topPath.title })))
        .toEqual([{ status: "OPEN", title: "路径" }]);
      expect(harnessDto?.topPaths.every((topPath) => typeof topPath.pathId === "string" && topPath.pathId.length > 0)).toBe(true);
    });
  });

  describe("goal projections", () => {
    it("projects destination, counts, fog and top paths for the home feed", async () => {
      seedGoal(fixture, { goalInputId: "goal-projection", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-projection", goalInputId: "goal-projection", now: NOW });
      await repository.nameDestination({ destination: "目的地", goalInputId: "goal-projection", turnId: "turn-goal-projection" });
      await repository.chartPath({ goalInputId: "goal-projection", open: { layer: 1, title: "路径一" }, turnId: "turn-goal-projection" });
      await repository.chartPath({ goalInputId: "goal-projection", open: { layer: 2, title: "路径二" }, turnId: "turn-goal-projection" });
      await repository.noteFog({ goalInputId: "goal-projection", note: "雾区一条", turnId: "turn-goal-projection" });
      const projections = await repository.loadGoalProjections();
      expect(projections).toHaveLength(1);
      const projection = projections[0];
      if (projection === undefined) throw new Error("projection missing");
      expect(projection).toMatchObject({
        currentLayer: 2,
        decisionCount: 0,
        destination: "目的地",
        fogCount: 1,
        goalInputId: "goal-projection",
        mapStatus: "ACTIVE",
        openPathCount: 2,
        revision: 4,
        topFogNote: "雾区一条",
      });
      expect(projection.topPaths.map((topPath) => ({ status: topPath.status, title: topPath.title }))).toEqual([
        { status: "OPEN", title: "路径二" },
        { status: "OPEN", title: "路径一" },
      ]);
      expect(projection.topPaths.every((topPath) => typeof topPath.pathId === "string" && topPath.pathId.length > 0)).toBe(true);
    });

    it("shows a re-charted same-title path once, keeping the deepest layer", async () => {
      seedGoal(fixture, { goalInputId: "goal-dedup", turn: true });
      await repository.createMap({ workbenchId: "workbench-goal-dedup", goalInputId: "goal-dedup", now: NOW });
      await repository.nameDestination({ destination: "目的地", goalInputId: "goal-dedup", turnId: "turn-goal-dedup" });
      await repository.chartPath({ goalInputId: "goal-dedup", open: { layer: 1, title: "同一路径" }, turnId: "turn-goal-dedup" });
      const deepest = await repository.chartPath({ goalInputId: "goal-dedup", open: { layer: 2, title: "同一路径" }, turnId: "turn-goal-dedup" });
      const other = await repository.chartPath({ goalInputId: "goal-dedup", open: { layer: 2, title: "另一条" }, turnId: "turn-goal-dedup" });
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_harness_paths SET created_at = ? WHERE goal_input_id = ?").run(NOW, "goal-dedup");
        connection.prepare("UPDATE joi_harness_paths SET path_id = 'z-deepest' WHERE path_id = ?").run(deepest.pathId);
        connection.prepare("UPDATE joi_harness_paths SET path_id = 'a-other' WHERE path_id = ?").run(other.pathId);
      });
      const projection = (await repository.loadGoalProjections()).find((candidate) => candidate.goalInputId === "goal-dedup");
      if (projection === undefined) throw new Error("projection missing");
      expect(projection.topPaths).toEqual([
        { pathId: "z-deepest", status: "OPEN", title: "同一路径" },
        { pathId: "a-other", status: "OPEN", title: "另一条" },
      ]);
    });
  });

  describe("stalled synthesis recovery", () => {
    it("finds and re-drives a synthesis that no other scan can reach", async () => {
      const goalInputId = "goal-stalled-synthesis";
      seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      seedCompletedLayer(fixture, goalInputId, 3);
      const staleAt = "2026-08-06T09:00:00.000Z";
      fixture.database.transaction((connection) => {
        // A later revision landed after the goal's synthesis had already run and been consumed, so
        // review and continuation both skip it — nothing else would ever revisit the goal.
        connection.prepare("UPDATE joi_goal_result_sets SET revision = 4, updated_at = ? WHERE original_input_id = ?").run(NOW, goalInputId);
        connection.prepare(`INSERT INTO joi_inbox_messages
          (input_id, idempotency_key, body, status, result_revision, goal_input_id, created_at, updated_at)
          VALUES (?, 'key-synth-stalled', 'synthesize', 'CONSUMED', 3, ?, ?, ?)`)
          .run(`joi_result_input:goal:${goalInputId}`, goalInputId, staleAt, staleAt);
        // Enqueueing always records which input is the current synthesis for the result set; the
        // scans follow that pointer rather than re-deriving the id themselves.
        connection.prepare("UPDATE joi_goal_result_sets SET synthetic_input_id = ? WHERE original_input_id = ?")
          .run(`joi_result_input:goal:${goalInputId}`, goalInputId);
      });

      const stalled = await repository.listStalledSyntheses({ now: NOW });
      expect(stalled).toEqual([{ goalInputId, resultRevision: 4 }]);

      const [seed] = stalled;
      if (seed === undefined) throw new Error("expected a stalled synthesis seed");
      await expect(repository.redriveSynthesis({ now: NOW, seed })).resolves.toBe(true);
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT status, result_revision FROM joi_inbox_messages WHERE input_id = ?")
        .get(`joi_result_input:goal:${goalInputId}`)))
        .toEqual({ result_revision: 4, status: "PENDING" });

      // A pending input belongs to the scheduler and is excluded from orphan recovery.
      await expect(repository.listStalledSyntheses({ now: NOW })).resolves.toEqual([]);
    });

    it("leaves a goal alone while it is still waiting on the user or its Work", async () => {
      const goalInputId = "goal-stalled-guarded";
      seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      seedCompletedLayer(fixture, goalInputId, 3);
      const staleAt = "2026-08-06T09:00:00.000Z";
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_goal_result_sets SET revision = 4, updated_at = ? WHERE original_input_id = ?").run(NOW, goalInputId);
        connection.prepare(`INSERT INTO joi_inbox_messages
          (input_id, idempotency_key, body, status, result_revision, goal_input_id, created_at, updated_at)
          VALUES (?, 'key-synth-guarded', 'synthesize', 'CONSUMED', 3, ?, ?, ?)`)
          .run(`joi_result_input:goal:${goalInputId}`, goalInputId, staleAt, staleAt);
        connection.prepare(`INSERT INTO work_items
          (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
          VALUES ('work-still-running', ?, ?, '还在跑', '{}', 'READ', 'RUNNING', ?, ?)`)
          .run(`workbench-${goalInputId}`, goalInputId, NOW, NOW);
      });

      await expect(repository.listStalledSyntheses({ now: NOW })).resolves.toEqual([]);
    });

    it("finds and re-drives a stalled synthesis whose input carries the requirements revision", async () => {
      const goalInputId = "goal-stalled-versioned";
      seedGoal(fixture, { goalInputId, status: "CONSUMED", turn: true });
      seedCompletedLayer(fixture, goalInputId, 3);
      const staleAt = "2026-08-06T09:00:00.000Z";
      fixture.database.transaction((connection) => {
        connection.prepare("UPDATE joi_goal_result_sets SET revision = 4, updated_at = ? WHERE original_input_id = ?").run(NOW, goalInputId);
        // A goal that has a requirements contract stamps its synthesis input with the result and
        // requirements revisions, so this is the only id shape production ever writes.
        connection.prepare(`INSERT INTO joi_inbox_messages
          (input_id, idempotency_key, body, status, result_revision, goal_input_id, created_at, updated_at)
          VALUES (?, 'key-synth-versioned', 'synthesize', 'CONSUMED', 3, ?, ?, ?)`)
          .run(`joi_result_input:goal:${goalInputId}:r3:q1`, goalInputId, staleAt, staleAt);
        connection.prepare("UPDATE joi_goal_result_sets SET synthetic_input_id = ? WHERE original_input_id = ?")
          .run(`joi_result_input:goal:${goalInputId}:r3:q1`, goalInputId);
      });

      const stalled = await repository.listStalledSyntheses({ now: NOW });
      expect(stalled).toEqual([{ goalInputId, resultRevision: 4 }]);

      const [seed] = stalled;
      if (seed === undefined) throw new Error("expected a stalled synthesis seed");
      await expect(repository.redriveSynthesis({ now: NOW, seed })).resolves.toBe(true);
      expect(fixture.database.transaction((connection) => connection.prepare(
        "SELECT status, result_revision FROM joi_inbox_messages WHERE input_id = ?")
        .get(`joi_result_input:goal:${goalInputId}:r3:q1`)))
        .toEqual({ result_revision: 4, status: "PENDING" });
    });
  });
});
