import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { MessageChannel, Worker } from "node:worker_threads";
import { WorkerHomeFeedRepository } from "../../src/main/infrastructure/persistence/worker-home-feed-repository";
import { WorkerRpc } from "../../src/main/infrastructure/runtime/worker-rpc";
import { DomainError } from "../../src/main/domain/errors";
import { compileWorkerFixture } from "../support/compile-worker-fixture";
import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture";
import { createRuntimeFixture } from "../support/runtime-fixture.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteWorkbenchAgentRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-agent-repository.js";
import { WorkbenchAgentService } from "../../src/main/application/partners/workbench-agent-service.js";
import { JoiHomeFeedService } from "../../src/main/application/joi/joi-home-feed-service.js";
import { JoiTurnActivityReporter } from "../../src/main/application/joi/joi-turn-activity-reporter.js";
import { createApiHandler } from "../../src/main/interfaces/http/api-handler.js";
import { startRuntimeListeners } from "../../src/main/interfaces/http/runtime-listeners.js";
import type { JoiGoalDetailDto, WorkbenchAgentCardDto } from "../../src/shared/joi.js";
import { openRuntimeDatabaseFixture } from "../support/runtime-database-fixture.js";
import type { GoalHttpSample } from "../support/runtime-http-sampler.js";

const LARGE_GOAL_SIZE = 1_001;
const MAP_LAYERS = 128;
const HISTORY_SIZE = 50_000;

async function seedLargeGoal(fixture: Awaited<ReturnType<typeof createRuntimeFixture>>) {
  const bench = await fixture.workbenchRegistry.create({ name: "Fixture", personaSummary: "fixture", projectLabel: "fixture", scopeSummary: "fixture" });
  const partner = await fixture.partners.add({ capabilities: [], displayName: "Fixture", kind: "local-pi", skills: [], tools: [] });
  const now = fixture.clock.now().toISOString();
  const newer = new Date(fixture.clock.now().getTime() + 1_000).toISOString();
  const benchId = bench.workbenchId;
  fixture.database.transaction(db => {
    for (const goal of ["target", "history"]) {
      db.prepare(`INSERT INTO joi_inbox_messages (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
        VALUES (?,?,'Fixture','CONSUMED',?,?,?)`).run(goal, goal, benchId, now, now);
      db.prepare(`INSERT INTO joi_turns (turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
        VALUES (?,?,?,?,'COMPLETED',?,?)`).run(`turn-${goal}`, goal, benchId, `session-${goal}`, now, now);
      db.prepare(`INSERT INTO dispatch_plans (dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at)
        VALUES (?,?,'{}','{}',?)`).run(`plan-${goal}`, `turn-${goal}`, now);
    }
    db.prepare(`INSERT INTO joi_harness_maps (goal_input_id,workbench_id,created_at,updated_at) VALUES ('target',?,?,?)`).run(benchId, now, now);
    db.exec("CREATE TEMP TABLE agent_fixture (seq INTEGER PRIMARY KEY, id TEXT NOT NULL, goal TEXT NOT NULL, stamp TEXT NOT NULL)");
    db.prepare(`INSERT INTO agent_fixture WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n < ?)
      SELECT n,printf('%05d',n),CASE WHEN n<=? THEN 'target' ELSE 'history' END,CASE WHEN n<=? THEN ? ELSE ? END FROM sequence`)
      .run(LARGE_GOAL_SIZE + HISTORY_SIZE, LARGE_GOAL_SIZE, LARGE_GOAL_SIZE, now, newer);
    db.prepare(`INSERT INTO work_items (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
      SELECT 'work-'||id,?,goal,'Fixture','{}','READ','COMPLETED',stamp,stamp FROM agent_fixture`).run(benchId);
    db.prepare(`INSERT INTO partner_instances (instance_id,workbench_id,partner_id,partner_revision_id,session_policy,status,created_at,last_used_at)
      SELECT 'agent-'||id,?,?,?,'EPHEMERAL','DISPOSED',stamp,stamp FROM agent_fixture`).run(benchId, partner.partnerId, partner.partnerRevisionId);
    db.prepare(`INSERT INTO workbench_agent_sessions (agent_id,workbench_id,partner_id,partner_revision_id,backing_kind,backing_id,session_policy,created_at)
      SELECT 'agent-'||id,?,?,?,'LOCAL_INSTANCE','agent-'||id,'EPHEMERAL',stamp FROM agent_fixture`).run(benchId, partner.partnerId, partner.partnerRevisionId);
    db.prepare(`INSERT INTO dispatch_attempts (dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,instance_id,status,created_at,updated_at)
      SELECT 'attempt-'||id,'plan-'||goal,'work-'||id,?,1,'action-'||id,'agent-'||id,'COMPLETED',stamp,stamp FROM agent_fixture`).run(partner.partnerRevisionId);
    db.prepare(`INSERT INTO partner_runs (run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
      SELECT 'run-'||id,'attempt-'||id,'action-'||id,?,'work-'||id,?,'LOCAL_PI','external-'||id,'COMPLETED',stamp,stamp FROM agent_fixture`)
      .run(benchId, partner.partnerRevisionId);
    db.exec(`INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,status,work_id,created_at,updated_at)
      SELECT 'path-'||id,goal,seq%${String(MAP_LAYERS)}+1,'Fixture','CLOSED','work-'||id,stamp,stamp FROM agent_fixture WHERE goal='target';
      DROP TABLE agent_fixture;`);
  });
  return benchId;
}

function p95(values: number[]): number {
  return values.toSorted((left, right) => left - right)[Math.ceil(values.length * 0.95) - 1] ?? 0;
}

describe("runtime Workers (AC-PERF-01)", () => {
  let directory: string;
  let readWorkerUrl: URL;
  let rpcUrl: URL;
  let samplerUrl: URL;
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "joi-worker-test-"));
    [readWorkerUrl, rpcUrl, samplerUrl] = await compileWorkerFixture(path.join(directory, "modules"), [
      "src/main/infrastructure/persistence/home-feed-read-worker.ts",
      "src/main/infrastructure/runtime/worker-rpc.ts",
      "tests/support/runtime-http-sampler.ts",
    ]) as [URL, URL, URL];
  });
  afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

  it("acknowledges closing the read database and leaves termination to its owner", async () => {
    const fixture = await createRuntimeFixture();
    const { port1, port2 } = new MessageChannel();
    const rpc = new WorkerRpc(port1);
    const worker = new Worker(readWorkerUrl, {
      workerData: { databasePath: path.join(fixture.root, "runtime.sqlite"), port: port2 },
      transferList: [port2],
    });
    try {
      const exited = once(worker, "exit");
      await expect(Promise.race([rpc.callWithTimeout("close", 2_000), exited])).resolves.toBeUndefined();
      await expect(Promise.race([exited, delay(250, "waiting for owner")])).resolves.toBe("waiting for owner");
      await expect(rpc.callWithTimeout("close", 2_000)).resolves.toBeUndefined();
    } finally {
      rpc.close();
      await worker.terminate();
      await fixture.close();
    }
  });

  describe("with a populated goal and historical Agents", () => {
    let fixture: Awaited<ReturnType<typeof createRuntimeFixture>> | undefined;
    let bench: string;

    beforeAll(async () => {
      fixture = await createRuntimeFixture();
      bench = await seedLargeGoal(fixture);
    }, 30_000);

    afterAll(async () => { await fixture?.close(); }, 30_000);

    it("serves a large goal and its history over HTTP during concurrent status writes", async () => {
      if (fixture === undefined) throw new Error("The large goal fixture is unavailable.");
      const runtime = fixture;
      runtime.database.transaction(db=>db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS' WHERE goal_input_id IN ('target','history')").run());
      const reader = new WorkerHomeFeedRepository(path.join(runtime.root, "runtime.sqlite"), readWorkerUrl);
      const listeners = await startRuntimeListeners({ loopbackPort: 0, handler: createApiHandler({
        ...runtime,
        workbenchAgents: new WorkbenchAgentService({ clock: runtime.clock, repository: new SqliteWorkbenchAgentRepository(runtime.database), listRepository: reader }),
        joiHomeFeed: new JoiHomeFeedService({ clock: runtime.clock, repository: reader }),
      }) });
      const origin = listeners.loopback.url;
      const request = (url: string, init?: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(5_000) });
      let writer: ReturnType<typeof setInterval> | undefined;
      let sampler: Worker | undefined;
      let samplerRpc: WorkerRpc | undefined;
      try {
        async function authenticate() {
          const bootstrap = await runtime.auth.issueDesktopBootstrap();
          const response = await request(`${origin}/api/v1/auth/bootstrap`, {
            method: "POST", headers: { "content-type": "application/json", origin: "null" }, body: JSON.stringify({ nonce: bootstrap.nonce }),
          });
          expect(response.status).toBe(200);
          const cookie = response.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
          return { cookie };
        }
        const clientA = await authenticate();
        const clientB = await authenticate();
        const agentsUrl = `${origin}/api/v1/workbenches/${bench}/agents?goalId=target`;
        const detailUrl = `${origin}/api/v1/joi/goals/target/detail`;
        interface AgentPage { items: WorkbenchAgentCardDto[]; nextCursor?: string }
        const readAgents = async (headers: { cookie: string }, cursor?: string, limit = 100) => {
          const url = `${agentsUrl}&limit=${String(limit)}${cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;
          const received = await request(url, { headers });
          expect(received.status).toBe(200);
          return await received.json() as AgentPage;
        };
        // A separate client event loop keeps response parsing and test assertions off the HTTP server thread.
        const { port1,port2 } = new MessageChannel();
        samplerRpc = new WorkerRpc(port1);
        sampler = new Worker(samplerUrl,{ workerData: { port: port2,agentsUrl,detailUrl,healthUrl: `${origin}/api/v1/health`,clients: [clientA,clientB] },transferList: [port2] });
        const checkSample = ({ agents,health,summary }: GoalHttpSample) => {
          expect(health.status).toBe(200);
          expect(summary).toEqual({ status: 200,pathCount: 0,totalWorks: LARGE_GOAL_SIZE });
          expect(agents.map(agent => agent.status)).toEqual([200,200]);
          expect(agents[0]?.ids).toHaveLength(100);
          expect(agents[1]?.ids).toEqual(agents[0]?.ids);
        };
        const warmup = await samplerRpc.callWithTimeout<GoalHttpSample[]>("sample",8_000,1);
        expect(warmup).toHaveLength(1);
        warmup.forEach(checkSample);
        let writes = 0;
        writer = setInterval(() => {
          runtime.database.transaction(db => db.prepare("UPDATE work_items SET status=? WHERE work_id='work-00001'")
            .run(writes++ % 2 === 0 ? "RUNNING" : "COMPLETED"));
        }, 25);
        const samples = await samplerRpc.callWithTimeout<GoalHttpSample[]>("sample",25_000,40);
        expect(samples).toHaveLength(40);
        samples.forEach(checkSample);
        const homeStarted=performance.now();
        const homes=await Promise.all([clientA,clientB].map(headers=>request(`${origin}/api/v1/joi/home-feed`,{headers})));
        for(const home of homes) {
          expect(home.status).toBe(200);
          const homeFeed=await home.json() as {goals: {goalId:string;lifecycle?:unknown}[]};
          expect(homeFeed.goals.find(goal=>goal.goalId==='target')?.lifecycle).toBeDefined();
        }
        expect(performance.now()-homeStarted).toBeLessThan(5_000);
        const agentP95 = p95(samples.flatMap(sample => sample.agents.map(agent => agent.elapsedMs)));
        const healthP95 = p95(samples.map(sample => sample.health.elapsedMs));
        console.info(`Large-goal HTTP P95: Agent page ${agentP95.toFixed(1)} ms, health ${healthP95.toFixed(1)} ms`);
        expect(agentP95, "Agent first-page HTTP p95").toBeLessThanOrEqual(500);
        expect(healthP95, "health HTTP p95").toBeLessThanOrEqual(100);
        expect(writes).toBeGreaterThan(0);

        const agents = new Set<string>();
        let cursor: string | undefined;
        do {
          const page = await readAgents(clientA, cursor, 40);
          for (const item of page.items) {
            expect(agents.has(item.agentId)).toBe(false);
            agents.add(item.agentId);
          }
          cursor = page.nextCursor;
        } while (cursor !== undefined && agents.size <= LARGE_GOAL_SIZE);
        expect(agents.size).toBe(100);

        const paths = new Set<string>();
        const layers = new Set<number>();
        let offset: number | undefined = 0;
        do {
          const response = await request(`${detailUrl}?view=map&limit=100&offset=${String(offset)}`, { headers: clientB });
          expect(response.status).toBe(200);
          const page = await response.json() as JoiGoalDetailDto;
          for (const item of page.harness?.paths ?? []) {
            expect(paths.has(item.pathId)).toBe(false);
            paths.add(item.pathId);
            layers.add(item.layer);
          }
          offset = page.nextOffset;
        } while (offset !== undefined && offset < LARGE_GOAL_SIZE);
        expect([...layers]).toEqual(Array.from({ length: 100 }, (_, index) => MAP_LAYERS - index));
        expect(paths.size).toBe(Array.from({ length: LARGE_GOAL_SIZE }, (_, index) => (index + 1) % MAP_LAYERS + 1)
          .filter(layer => layer > MAP_LAYERS - 100).length);
      } finally {
        clearInterval(writer);
        samplerRpc?.close();
        await sampler?.terminate();
        await listeners.close();
        await reader.close();
      }
    }, 30_000);
  });

  it("coalesces identical Agent page reads and sees only committed session changes", async () => {
    const fixture = await createRuntimeFixture();
    const databasePath = path.join(fixture.root, "runtime.sqlite");
    const writer = new DatabaseSync(databasePath);
    const reader = new WorkerHomeFeedRepository(databasePath, readWorkerUrl);
    try {
      const bench = await fixture.workbenchRegistry.create({ name: "Fixture", personaSummary: "fixture", projectLabel: "fixture", scopeSummary: "fixture" });
      const partner = await fixture.partners.add({ capabilities: [], displayName: "Fixture", kind: "local-pi", skills: [], tools: [] });
      const agent = await fixture.instances.ensure({ workbenchId: bench.workbenchId, partnerId: partner.partnerId, sessionPolicy: "EPHEMERAL" });
      const input = { workbenchId: bench.workbenchId, limit: 50 };
      writer.exec("BEGIN IMMEDIATE");
      writer.prepare("UPDATE workbench_agent_sessions SET dismissed_at=? WHERE agent_id=?").run(fixture.clock.now().toISOString(), agent.instanceId);
      const first = reader.listAgents(input);
      expect(reader.listAgents({ ...input })).toBe(first);
      expect((await first).items.map(item => item.agentId)).toEqual([agent.instanceId]);
      writer.exec("COMMIT");
      expect(await reader.listAgents(input)).toEqual({ items: [] });
    } finally {
      if (writer.isTransaction) writer.exec("ROLLBACK");
      await reader.close(); writer.close(); await fixture.close();
    }
  });

  it("shares an outstanding desktop overview, isolates uncommitted writes and refreshes after changes", async () => {
    const fixture = await createRuntimeFixture();
    const databasePath = path.join(fixture.root, "runtime.sqlite");
    const writer = new DatabaseSync(databasePath);
    const reader = new WorkerHomeFeedRepository(databasePath, readWorkerUrl);
    try {
      const bench = await fixture.workbenchRegistry.create({ name: "Fixture", personaSummary: "fixture", projectLabel: "fixture", scopeSummary: "fixture" });
      writer.exec("BEGIN IMMEDIATE");
      writer.prepare("UPDATE workbenches SET name='Updated' WHERE workbench_id=?").run(bench.workbenchId);
      const first = reader.loadDesktopChat();
      expect(reader.loadDesktopChat()).toBe(first);
      expect((await first).groups.find(group => group.workbenchId === bench.workbenchId)?.name).toBe("Fixture");
      const pending = reader.loadDesktopChat();
      const pendingFeed = reader.load(fixture.clock.now());
      expect(reader.load(fixture.clock.now())).toBe(pendingFeed);
      expect(pending).not.toBe(first);
      writer.exec("COMMIT");
      reader.invalidateDesktopChat();
      const fresh = reader.loadDesktopChat();
      expect(fresh).not.toBe(pending);
      const freshFeed = reader.load(fixture.clock.now());
      expect(freshFeed).not.toBe(pendingFeed);
      await pending;
      await pendingFeed;
      expect(reader.load(fixture.clock.now())).toBe(freshFeed);
      await freshFeed;
      expect((await fresh).groups.find(group => group.workbenchId === bench.workbenchId)?.name).toBe("Updated");
      await reader.close();
      const failed = reader.loadDesktopChat();
      await expect(failed).rejects.toThrow();
      const retry = reader.loadDesktopChat();
      expect(retry).not.toBe(failed);
      await expect(retry).rejects.toThrow();
    } finally {
      if (writer.isTransaction) writer.exec("ROLLBACK");
      writer.close();
      await reader.close();
      await fixture.close();
    }
  });

  it("shares an outstanding home snapshot instead of building a backlog of timed-out reads", async () => {
    const fixture = await createRuntimeFixture();
    const reader = new WorkerHomeFeedRepository(path.join(fixture.root, "runtime.sqlite"), readWorkerUrl);
    try {
      const first=reader.load(fixture.clock.now());
      expect(reader.load(new Date(fixture.clock.now().getTime()+1))).toBe(first);
      await first;
      const next=reader.load(fixture.clock.now());
      expect(next).not.toBe(first);
      await next;
    } finally { await reader.close(); await fixture.close(); }
  });

  it("reads goal-scoped turn work summaries through the production read Worker",async()=>{
    const fixture=await createRuntimeFixture();
    const reader=new WorkerHomeFeedRepository(path.join(fixture.root,"runtime.sqlite"),readWorkerUrl);
    try {
      const wb=await fixture.workbenchRegistry.create({name:"Synthetic",personaSummary:"Synthetic",projectLabel:"Synthetic",scopeSummary:"Synthetic"});
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      const now=fixture.clock.now().toISOString();
      await inbox.create({inputId:"turn-history-goal",idempotencyKey:"turn-history-goal",body:"Private fixture goal",status:"PENDING",workbenchId:wb.workbenchId,createdAt:now,updatedAt:now});
      await inbox.createTurn({inputId:"turn-history-goal",turnId:"historical-turn",sessionId:"private-session",workbenchId:wb.workbenchId,createdAt:now});
      const page=await reader.listGoalTurns("turn-history-goal",{limit:1});
      expect(page?.items).toHaveLength(1);
      expect(page?.items[0]).toMatchObject({turnId:"historical-turn",summary:{plannedWork:0,decisions:0}});
      expect(JSON.stringify(page)).not.toMatch(/Private fixture goal|private-session/u);
    }finally{await reader.close();await fixture.close();}
  });

  it("serves HTTP health and home while multiple main Turns stream through real SQLite supervision",async()=>{
    const fixture=await createRuntimeFixture();
    const reader=new WorkerHomeFeedRepository(path.join(fixture.root,"runtime.sqlite"),readWorkerUrl);
    const listeners=await startRuntimeListeners({loopbackPort:0,handler:createApiHandler({...fixture,
      joiHomeFeed:new JoiHomeFeedService({clock:fixture.clock,repository:reader})})});
    const reports:JoiTurnActivityReporter[]=[];
    let writes=0;
    try {
      const wb=await fixture.workbenchRegistry.create({name:"Synthetic",personaSummary:"Synthetic",projectLabel:"Synthetic",scopeSummary:"Synthetic"});
      const inbox=new SqliteJoiInboxRepository(fixture.database,fixture.clock);
      const now=fixture.clock.now().toISOString();
      for(let i=0;i<5;i++){
        const id=`stream-${String(i)}`,turnId=`turn-${id}`;
        await inbox.create({inputId:id,idempotencyKey:id,body:"Synthetic",status:"PENDING",workbenchId:wb.workbenchId,createdAt:now,updatedAt:now});
        await inbox.createTurn({inputId:id,turnId,sessionId:id,workbenchId:wb.workbenchId,createdAt:now});
        reports.push(new JoiTurnActivityReporter({clock:fixture.clock,onError:()=>{throw new Error("Fixture write failed");},
          persist:sample=>{writes++;return inbox.recordTurnActivity(turnId,sample);}}));
      }
      const origin=listeners.loopback.url;
      const bootstrap=await fixture.auth.issueDesktopBootstrap();
      const auth=await fetch(`${origin}/api/v1/auth/bootstrap`,{method:"POST",headers:{"content-type":"application/json",origin:"null"},body:JSON.stringify({nonce:bootstrap.nonce})});
      expect(auth.status).toBe(200);
      const cookie=auth.headers.get("set-cookie")?.split(";",1)[0]??"";
      const reads=Promise.all(["/api/v1/health","/api/v1/joi/home-feed"].map(url=>fetch(`${origin}${url}`,{headers:{cookie},signal:AbortSignal.timeout(5_000)})));
      for(let batch=0;batch<20;batch++){
        for(const reporter of reports)for(let i=0;i<500;i++)reporter.observe({kind:"DATA",bytes:1});
        await delay(0);
      }
      const responses=await reads;
      expect(responses.map(response=>response.status)).toEqual([200,200]);
      const feed=await responses[1]?.json() as {goals:unknown[]};expect(feed.goals).toHaveLength(5);
      await Promise.all(reports.map(r=>r.close()));
      expect(writes).toBeLessThanOrEqual(25);
      expect(fixture.database.transaction(db=>db.prepare("SELECT COUNT(*) AS n FROM joi_main_turn_supervision WHERE event_sequence=10000").get()?.n)).toBe(5);
    } finally {
      await Promise.all(reports.map(r=>r.close()));await listeners.close();await reader.close();await fixture.close();
    }
  },30_000);

  it("reads an unmigrated legacy question without writing, then sees its committed canonical record", async () => {
    const fixture = await createRuntimeFixture();
    const reader = new WorkerHomeFeedRepository(path.join(fixture.root, "runtime.sqlite"), readWorkerUrl);
    try {
      const bench = await fixture.workbenchRegistry.create({ name: "Fixture", personaSummary: "fixture", projectLabel: "fixture", scopeSummary: "fixture" });
      const now = fixture.clock.now();
      fixture.database.transaction(db => db.prepare(`INSERT INTO joi_inbox_messages
        (input_id,idempotency_key,body,status,workbench_id,clarification_reason_code,clarification_prompt,created_at,updated_at)
        VALUES ('legacy','legacy','Fixture','CLARIFICATION_REQUIRED',?,'question_required','Fixture question',?,?)`)
        .run(bench.workbenchId, now.toISOString(), now.toISOString()));
      const readGoal = async () => (await reader.load(now)).goals.find(goal => goal.goalId === "legacy");
      expect(await readGoal()).toMatchObject({ clarification: { questionId: "legacy_question:legacy" } });
      expect(fixture.database.transaction(db => db.prepare("SELECT COUNT(*) AS count FROM user_questions").get())).toEqual({ count: 0 });
      await new SqliteJoiInboxRepository(fixture.database, fixture.clock).recoverOnBoot();
      expect(await readGoal()).toMatchObject({ questions: [{ questionId: "legacy_question:legacy", status: "ACTIVE" }] });
    } finally { await reader.close(); await fixture.close(); }
  });

  it("keeps cached artifact previews on their committed WAL snapshot across manifest writes", async () => {
    const fixture = await createGoalEvidenceFixture([{}]);
    const manifest = (name: string) => JSON.stringify([{ artifactRef: `workspace:${name}`, name, mimeType: "text/plain", size: 1 }]);
    fixture.database.transaction(db => db.prepare("UPDATE work_results SET artifacts_json=? WHERE result_id='result-1'").run(manifest("before.txt")));
    await fixture.inbox.completeInput(fixture.inputId, "synthesis-turn", { outcome: "RESULT_SYNTHESIZED", completionSummary: "Synthetic result", committedByTool: true });
    const databasePath = path.join(fixture.root, "runtime.sqlite");
    const writer = new DatabaseSync(databasePath);
    const reader = new WorkerHomeFeedRepository(databasePath, readWorkerUrl);
    const preview = async () => (await reader.load(new Date())).goals.find(goal => goal.goalId === "goal")?.artifacts?.[0];
    try {
      expect((await reader.loadDesktopChat()).reports[0]).toMatchObject({
        hasFiles: true, contributions: [{ workResultId: "result-1" }],
      });
      expect(await preview()).toMatchObject({ artifactId: "work_result_artifact:result-1:0", name: "before.txt" });
      expect(await preview()).toMatchObject({ name: "before.txt" });
      writer.exec("BEGIN IMMEDIATE");
      writer.prepare("UPDATE work_results SET artifacts_json=? WHERE result_id='result-1'").run(manifest("within.txt"));
      expect(await preview()).toMatchObject({ name: "before.txt" });
      writer.exec("ROLLBACK");
      writer.exec("BEGIN IMMEDIATE");
      writer.prepare("UPDATE work_results SET artifacts_json=? WHERE result_id='result-1'").run(manifest("commit.txt"));
      expect(await preview()).toMatchObject({ name: "before.txt" });
      writer.exec("COMMIT");
      expect(await preview()).toMatchObject({ artifactId: "work_result_artifact:result-1:0", name: "commit.txt" });
      writer.prepare("UPDATE work_results SET is_authoritative=0 WHERE result_id='result-1'").run();
      expect(await preview()).toBeUndefined();
    } finally {
      if (writer.isTransaction) writer.exec("ROLLBACK");
      await reader.close(); writer.close(); await fixture.close();
    }
  });

  it("reads committed WAL snapshots while a writer holds an uncommitted transaction", async () => {
    const databasePath = path.join(directory, "wal.sqlite");
    const database = await openRuntimeDatabaseFixture(databasePath);
    const writer = new DatabaseSync(databasePath);
    const reader = new WorkerHomeFeedRepository(databasePath, readWorkerUrl);
    try {
      writer.exec("BEGIN IMMEDIATE");
      writer.prepare("INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,created_at,updated_at) VALUES ('goal','goal','synthetic','PENDING',?,?)")
        .run("2026-10-13T00:00:00.000Z", "2026-10-13T00:00:00.000Z");
      expect((await reader.load(new Date())).goals).toHaveLength(0);
      expect(await reader.loadGoalDetail("goal", {})).toBeNull();
      writer.exec("COMMIT");
      expect((await reader.load(new Date())).goals).toHaveLength(1);
      expect(await reader.loadGoalDetail("goal", {})).toEqual({ goalId: "goal", fullTitle: "synthetic", canInterject: false, interjectionCount: 0, interjectionReviewing: false, pendingInterjectionCount: 0 });
      writer.exec("BEGIN IMMEDIATE");
      const resultId = "a".repeat(32);
      writer.prepare(`INSERT INTO joi_goal_result_history(result_id,goal_input_id,source_key,completed_at,status,body)
        VALUES (?,'goal','synthetic-completion','2026-10-13T00:00:00.000Z','COMPLETED','# Frozen result')`).run(resultId);
      expect((await reader.listGoalResults("goal", {}))?.items).toEqual([]);
      expect(await reader.getGoalResult("goal", resultId)).toBeNull();
      writer.exec("COMMIT");
      expect((await reader.listGoalResults("goal", {}))?.items).toEqual([
        { resultId, completedAt: "2026-10-13T00:00:00.000Z", status: "COMPLETED" },
      ]);
      expect(await reader.getGoalResult("goal", resultId)).toMatchObject({ resultId, body: "# Frozen result" });
      expect(await reader.listGoalArtifacts("goal", {})).toEqual({ items: [] });
      expect(await reader.listGoalArtifacts("missing", {})).toBeNull();
      await expect(reader.listGoalArtifacts("goal", { limit: 0 })).rejects.toMatchObject({ code: "goal_artifact_page_invalid" });
      await expect(reader.listGoalResults("goal", { limit: 0 })).rejects.toMatchObject({ code: "goal_result_page_invalid" });
      const pending = reader.load(new Date());
      await reader.close();
      await expect(pending).resolves.toMatchObject({ goals: [expect.objectContaining({ goalId: "goal" })] });
      await expect(reader.load(new Date())).rejects.toThrow("runtime_worker_closed");
    } finally {
      if (writer.isTransaction) writer.exec("ROLLBACK");
      await reader.close(); writer.close(); database.close();
    }
  });

  it("keeps the caller responsive during Worker CPU work and rejects requests after a crash", async () => {
    const fixture = path.join(directory, "busy-worker.mjs");
    await writeFile(fixture, `import { workerData } from 'node:worker_threads';
      import { WorkerRpc } from ${JSON.stringify(rpcUrl.href)};
      new WorkerRpc(workerData.port, {
        busy: () => { const end = Date.now() + 200; while (Date.now() < end) {} return 'done'; },
        crash: () => process.exit(7),
      });`);
    const { port1, port2 } = new MessageChannel();
    const rpc = new WorkerRpc(port1);
    const worker = new Worker(fixture, { workerData: { port: port2 }, transferList: [port2] });
    worker.on("exit", () => rpc.close());
    let pulses = 0;
    const timer = setInterval(() => { pulses += 1; }, 10);
    try {
      expect(await rpc.call("busy")).toBe("done");
      expect(pulses).toBeGreaterThan(5);
      await expect(rpc.call("crash")).rejects.toThrow("runtime_worker_closed");
    } finally { clearInterval(timer); rpc.close(); await worker.terminate(); }
  });

  it("preserves safe domain codes and removes private error messages from the command channel", async () => {
    const { port1, port2 } = new MessageChannel();
    const client = new WorkerRpc(port1);
    const server = new WorkerRpc(port2, {
      conflict: () => { throw new DomainError("work_conflict", "private synthetic text"); },
      broken: () => { throw new Error("private synthetic path and SQL"); },
    });
    try {
      await expect(client.call("conflict")).rejects.toMatchObject({ code: "work_conflict", message: "work_conflict" });
      await expect(client.call("broken")).rejects.toThrow("runtime_worker_command_failed");
      await expect(client.call("constructor")).rejects.toThrow("runtime_worker_command_failed");
    } finally { client.close(); server.close(); }
  });

  it("REL-11 bounds a hung control request and ignores its late reply without corrupting later calls",async () => {
    const { port1,port2 } = new MessageChannel();let release: ((value: string) => void) | undefined;
    const client = new WorkerRpc(port1),server = new WorkerRpc(port2,{
      hang: () => new Promise<string>(resolve => { release = resolve; }),echo: value => value,
    });
    try {
      await expect(client.callWithTimeout("hang",25)).rejects.toMatchObject({ code: "runtime_worker_timed_out" });
      await vi.waitFor(() => expect(release).toBeDefined());release?.("PRIVATE_LATE_RESULT");
      await expect(client.call("echo","current")).resolves.toBe("current");
    } finally { client.close();server.close(); }
  });
});
