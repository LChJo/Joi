import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { createGoalEvidenceFixture } from "../support/goal-evidence-fixture.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";
import { SqliteJoiHarnessRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-harness-repository.js";
import { SqliteWorkspaceLeaseManager } from "../../src/main/infrastructure/persistence/sqlite-workspace-lease-manager.js";
import { SqliteJoiLeaderStore } from "../../src/main/infrastructure/persistence/sqlite-joi-leader-store.js";
import { createJoiLeaderTools } from "../../src/main/infrastructure/pi/joi-leader-tools.js";

it("restores goal decisions and ready work, executes a scoped leader check once, and delivers direction at a partner boundary", async () => {
  const f = await createRuntimeFixture();
  onTestFinished(() => f.close());
  const root = await mkdtemp(path.join(os.tmpdir(), "joi-leader-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  // The leader's default CC Safety Net guard must read an isolated policy, not the host's.
  vi.stubEnv("CC_SAFETY_NET_HOME", path.join(root, "safety"));
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const { workbenchId } = await f.workbenchRegistry.create({
    name: "Test",
    personaSummary: "Test leader",
    projectLabel: "test",
    scopeSummary: "Development",
  });
  const at = f.clock.now().toISOString();
  const goal = "test-goal";
  const partner = await f.partners.add({
    capabilities: [],
    displayName: "Local worker",
    kind: "local-pi",
    skills: [],
    tools: [],
  });
  f.database.transaction((db) => {
    db.prepare(
      "INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES (?,?,?,'CONSUMED',?,?,?)",
    ).run(goal, goal, "Working software", workbenchId, at, at);
    db.prepare(
      "INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES ('turn',?,?,'s','RUNNING',?,?)",
    ).run(goal, workbenchId, at, at);
    db.prepare(
      "INSERT INTO workbench_workspace_bindings(workbench_id,workspace_ref,kind,status,display_name,created_at,updated_at) VALUES (?,?,'BOUND','READY','Test',?,?) ON CONFLICT(workbench_id) DO UPDATE SET kind='BOUND',status='READY'",
    ).run(workbenchId, "workbench_workspace:" + workbenchId, at, at);
    for (const [id, status] of [
      ["waiting", "WAITING"],
      ["ready", "PLANNED"],
      ["dependent", "PLANNED"],
    ] as const) {
      db.prepare(
        "INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES (?,?,?,?,'{}','READ',?,?,?)",
      ).run(id, workbenchId, goal, id, status, at, at);
    }
    db.prepare(
      "INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at) VALUES ('plan','turn','{}','[]',?)",
    ).run(at);
    db.prepare(
      "INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES ('active',?,?,'Deliver','{}','READ','RUNNING',?,?)",
    ).run(workbenchId, goal, at, at);
    db.prepare(
      "INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,status,created_at,updated_at) VALUES ('attempt','plan','active',?,1,'dispatch','RUNNING',?,?)",
    ).run(partner.partnerRevisionId, at, at);
    db.prepare(
      "INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at) VALUES ('run','attempt','dispatch',?,'active',?,'LOCAL_PI','local:worker','RUNNING',?,?)",
    ).run(workbenchId, partner.partnerRevisionId, at, at);
    db.prepare("INSERT INTO work_dependencies VALUES ('dependent','waiting')").run();
  });
  const map = new SqliteJoiHarnessRepository(f.database);
  await map.createMap({ workbenchId, goalInputId: goal, now: at });
  await map.nameDestination({ goalInputId: goal, turnId: "turn", destination: "Installed application runs" });
  await map.recordDecision({ goalInputId: goal, turnId: "turn", kind: "APPROACH", summary: "Unblock installation first" });
  const store = new SqliteJoiLeaderStore(f.database, f.clock);
  expect(store.context(workbenchId, goal)).toContain('"ready":[{"id":"ready","title":"ready"}]');
  expect(store.context("wrong", goal)).toBe("");
  const { tools, close } = createJoiLeaderTools(store, {
    workbenchId,
    goalId: goal,
    turnId: "turn",
  });
  onTestFinished(close);
  const scope = { workbenchId, goalId: goal, turnId: "turn" };
  const queued = store.direct(scope, "active", "Check installation", "correction");
  expect(queued.status).toBe("QUEUED");
  expect(store.observeDirection("wrong", "active")).toBeUndefined();
  expect(store.observeDirection("dispatch", "active")).toEqual({
    revision: queued.revision,
    instructions: "Check installation",
  });
  expect(store.direct(scope, "active", "Check installation", "correction").status).toBe("OBSERVED");
  expect(store.context(workbenchId, goal)).toContain("OBSERVED");
  store.direct(scope, "active", "First revision", "first");
  store.direct(scope, "active", "Latest revision", "latest");
  expect(store.direct(scope, "active", "First revision", "first").status).toBe("SUPERSEDED");
  expect(store.observeDirection("dispatch", "active")?.instructions).toBe("Latest revision");
  expect(() => store.direct({ ...scope, goalId: "wrong" }, "active", "Wrong goal", "other")).toThrow();
  expect(tools.map((tool) => tool.name)).toEqual(
    expect.arrayContaining(["bash", "read", "web_search", "browser_navigate", "browser_snapshot"]),
  );
  const write = tools.find((t) => t.name === "write");
  assert(write);
  await expect(write.execute("call1", { path: "probe.txt", content: "unbound" })).rejects.toThrow(/workspace/i);
  f.database.transaction((db) =>
    db
      .prepare("INSERT OR REPLACE INTO workbench_workspace_roots VALUES (?,?,?,?)")
      .run("workbench_workspace:" + workbenchId, root, at, at),
  );
  const leases = new SqliteWorkspaceLeaseManager({ database: f.database, clock: f.clock });
  const partnerLease = await leases.acquire({
    workId: "active",
    workspaceRef: "workbench_workspace:" + workbenchId,
    accessMode: "READ",
  });
  assert(partnerLease);
  await expect(write.execute("call1", { path: "probe.txt", content: "early" })).rejects.toThrow(/holds this workspace/);
  await leases.release("active", partnerLease.generation);
  await write.execute("call1", { path: "probe.txt", content: "verified" });
  expect(await readFile(path.join(root, "probe.txt"), "utf8")).toBe("verified");
  await expect(write.execute("call1", { path: "probe.txt", content: "replayed" })).rejects.toThrow();
  // Workspace write confinement is removed: an outward path now writes under the safety net.
  const escapePath = path.join(root, "..", "joi-leader-escape.txt");
  await write.execute("outside", { path: escapePath, content: "allowed" });
  expect(await readFile(escapePath, "utf8")).toBe("allowed");
  await rm(escapePath, { force: true });
  // A write that fails inside the claimed operation still settles as FAILED_OR_UNKNOWN.
  await expect(write.execute("eisdir", { path: root, content: "x" })).rejects.toThrow();
  // The leader's default CC Safety Net guard blocks a destructive shell command before execution.
  const bash = tools.find((t) => t.name === "bash");
  assert(bash);
  await expect(bash.execute("destructive", { command: "git reset --hard" })).rejects.toMatchObject({ code: "joi_tool_safety_blocked" });
  expect(await readFile(path.join(root, "probe.txt"), "utf8")).toBe("verified");
  f.database.transaction(db => {
    db.prepare("INSERT INTO joi_goal_requirements VALUES (?,?,1,0)").run(goal, workbenchId);
    db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES (?,1,'[]')").run(goal);
    db.prepare("UPDATE joi_turns SET requirements_revision=1 WHERE turn_id='turn'").run();
  });
  store.direct(scope, "active", "Before correction", "queued-before-correction");
  const acquire = store.leases.acquire.bind(store.leases);
  vi.spyOn(store.leases, "acquire").mockImplementationOnce(async claim => {
    const lease = await acquire(claim);
    f.database.transaction(db => {
      const correction = "Stop writing to the workspace.";
      db.prepare("INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars,read_offset) VALUES (?,1,'USER',?,?,0)")
        .run(goal, correction, correction.length);
    });
    return lease;
  });
  await expect(write.execute("while-acquiring", { path: "probe.txt", content: "late" })).rejects.toMatchObject({ code: "goal_requirements_pending" });
  for (const code of ["goal_requirements_pending", "goal_requirements_stale"]) {
    await expect(write.execute(code, { path: "probe.txt", content: "late" })).rejects.toMatchObject({ code });
    expect(() => store.direct(scope, "active", "Stale direction", code)).toThrow(expect.objectContaining({ code }));
    expect(store.observeDirection("dispatch", "active")).toBeUndefined();
    if (code === "goal_requirements_pending") f.database.transaction(db => {
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES (?,2,'[]')").run(goal);
      db.prepare("UPDATE joi_goal_requirements SET revision=2,processed_source_revision=1 WHERE goal_input_id=?").run(goal);
      db.prepare("UPDATE joi_turns SET leader_request_requirements_revision=1,requirements_revision=2 WHERE turn_id='turn'").run();
    });
  }
  expect(await readFile(path.join(root, "probe.txt"), "utf8")).toBe("verified");
  f.database.transaction((db) => db.prepare("UPDATE joi_goal_liveness SET user_paused=1 WHERE goal_input_id=?").run(goal));
  await expect(write.execute("paused", { path: "probe.txt", content: "late" })).rejects.toThrow();
  expect(store.context(workbenchId, goal)).toContain("FAILED_OR_UNKNOWN");
  expect(store.observeDirection("dispatch", "active")).toBeUndefined();
  const restored = new SqliteJoiLeaderStore(f.database, f.clock).context(workbenchId, goal);
  expect(restored).toContain("Working software");
  expect(restored).toContain("Installed application runs");
  expect(restored).toContain("Unblock installation first");
});

it.each(["retire", "wait", "steer"] as const)("settles a failed branch inspection with a durable receipt: %s", async mode => {
  const f = await createGoalEvidenceFixture([{ status: "FAILED" }, {}]);
  onTestFinished(() => f.close());
  f.database.transaction((db) => {
    db.exec(
      "DELETE FROM joi_goal_result_members; UPDATE joi_goal_result_sets SET revision=0; UPDATE work_items SET status='RUNNING' WHERE work_id='work-2'; UPDATE joi_turns SET status='COMPLETED' WHERE turn_id='synthesis-turn'; UPDATE joi_inbox_messages SET status='CONSUMED' WHERE input_id LIKE 'joi_result_input:%'",
    );
  });
  const event = {
    workbenchId: f.workbenchId,
    eventId: "partner_result:run-1:FAILED",
    workId: "work-1",
    resultId: "result-1",
    status: "FAILED",
    summary: "Synthetic gap",
  };
  await f.inbox.enqueuePartnerResult(event);
  await f.inbox.enqueuePartnerResult(event);
  const pending = () =>
    f.database.transaction((db) =>
      db
        .prepare(
          "SELECT input_id FROM joi_inbox_messages WHERE goal_input_id='goal' AND input_id LIKE 'joi_stability:branch:%' AND status='PENDING'",
        )
        .all(),
    );
  expect(pending()).toHaveLength(1);
  const inspectionId = String(pending()[0]?.input_id);
  const intent = () => f.database.transaction(db => db.prepare("SELECT epoch,kind,status,fact_signature,receipt_kind,receipt_reference FROM joi_goal_intents WHERE input_id=?").get(inspectionId));
  expect(intent()).toMatchObject({ kind: "INSPECT", status: "PENDING", epoch: 1 });
  expect(intent()?.fact_signature).toMatch(/^v2:/u);
  expect(await f.inbox.loadInput(String(pending()[0]?.input_id))).toMatchObject({ goalInputId: "goal", status: "PENDING" });
  if (mode !== "retire") {
    const now = f.clock.now().toISOString();
    f.database.transaction(db => {
      db.exec("UPDATE dispatch_attempts SET status='RUNNING' WHERE work_id='work-2'; UPDATE partner_runs SET status='RUNNING' WHERE work_id='work-2'");
      db.prepare(`INSERT INTO partner_run_supervision(dispatch_attempt_id,state,last_progress_at,last_activity_at,output_bytes,updated_at)
        SELECT dispatch_attempt_id,'RUNNING',?,?,0,? FROM dispatch_attempts WHERE work_id='work-2'`).run(now,now,now);
    });
    await f.inbox.createTurn({ workbenchId:f.workbenchId, inputId:inspectionId, turnId:"inspection", sessionId:"inspection-session", createdAt:now });
    if (mode === "steer") new SqliteJoiLeaderStore(f.database,f.clock).direct({
      workbenchId:f.workbenchId, goalId:"goal", turnId:"inspection",
    }, "work-2", "Finish the independent deliverable", "inspection:direction");
    await f.inbox.completeInput(inspectionId,"inspection");
    expect(intent()).toMatchObject({ status:"COMPLETED",receipt_kind:mode === "wait" ? "WAIT_CONFIRMED" : "ACTION_COMMITTED", receipt_reference:mode === "wait" ? "run-2" : "inspection:direction" });
    return;
  }
  f.database.transaction((db) => db.prepare("UPDATE work_items SET status='COMPLETED' WHERE work_id='work-2'").run());
  await f.inbox.enqueuePartnerResult({
    ...event,
    eventId: "partner_result:run-2:COMPLETED",
    workId: "work-2",
    resultId: "result-2",
    status: "COMPLETED",
  });
  expect(pending()).toEqual([]);
  expect(intent()).toMatchObject({ receipt_kind: "SUPERSEDED" });
});

it("CAP-02 permits deterministic research validation in scoped inspection without exposing execution actions", async () => {
  const f=await createGoalEvidenceFixture([{}]);
  onTestFinished(()=>f.close());
  const scoped=createJoiLeaderTools(new SqliteJoiLeaderStore(f.database,f.clock),{workbenchId:f.workbenchId,goalId:"goal",turnId:"synthesis-turn"},true);
  onTestFinished(scoped.close);
  const names=scoped.tools.map(tool=>tool.name);
  expect(names).toEqual(expect.arrayContaining(["financial_calculate","research_audit","read"]));
  for(const name of ["bash","write","edit","work_steer","web_search","fetch_content"])expect(names).not.toContain(name);
});

it("keeps concurrently fetched web pages private to each leader turn", async () => {
  const f = await createGoalEvidenceFixture([{}]);
  onTestFinished(() => f.close());
  const now = f.clock.now().toISOString();
  await f.inbox.create({ inputId:"second-goal", idempotencyKey:"second-goal", workbenchId:f.workbenchId, body:"Independent goal", status:"PENDING", createdAt:now, updatedAt:now });
  await f.inbox.createTurn({ inputId:"second-goal", workbenchId:f.workbenchId, turnId:"second-turn", sessionId:"second-session", createdAt:now });
  vi.stubGlobal("fetch", (url: URL) => Promise.resolve(new Response("content for " + url.pathname, { headers: { "content-type": "text/plain" } })));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const store = new SqliteJoiLeaderStore(f.database,f.clock);
  const turns = [{goalId:"goal",turnId:"synthesis-turn"}, {goalId:"second-goal",turnId:"second-turn"}].map(scope => {
    const scoped = createJoiLeaderTools(store, { workbenchId:f.workbenchId, ...scope });
    onTestFinished(scoped.close);
    return (name: string) => {
      const tool = scoped.tools.find(candidate => candidate.name === name);
      assert(tool);
      return tool;
    };
  });
  const ids = await Promise.all(turns.map(async (tool, i) => {
    const fetched = await tool("fetch_content").execute("fetch", { url: "https://93.184.216.34/page-" + String(i) });
    return (fetched.details as { responseId: string }).responseId;
  }));
  for (const [i, tool] of turns.entries()) {
    const page = await tool("get_search_content").execute("own", { responseId: ids[i], offset: 12 });
    expect(JSON.stringify(page.content)).toContain("page-" + String(i));
    const foreign = await tool("get_search_content").execute("foreign", { responseId: ids[1-i] });
    expect(foreign).toMatchObject({ isError: true });
  }
});
