import { JoiInboxService } from "../../src/main/application/joi/joi-inbox-service.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { createApiHandler } from "../../src/main/interfaces/http/api-handler.js";
import { startRuntimeListeners } from "../../src/main/interfaces/http/runtime-listeners.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

it("requires a session and returns only the original goal's safe detail, with paging validation and 404s", async () => {
  const fixture = await createRuntimeFixture();
  const joiInbox = new JoiInboxService({ clock: fixture.clock, ids: fixture.ids, repository: new SqliteJoiInboxRepository(fixture.database, fixture.clock) });
  const listeners = await startRuntimeListeners({ handler: createApiHandler({ ...fixture, joiInbox }), loopbackPort: 0 });
  try {
    const now = fixture.clock.now().toISOString();
    const wb = await fixture.workbenchRegistry.create({ name: "HTTP", personaSummary: "test", projectLabel: "test", scopeSummary: "test" });
    fixture.database.transaction((db) => {
      const insert = db.prepare(`INSERT INTO joi_inbox_messages
        (input_id,idempotency_key,body,status,goal_input_id,created_at,updated_at) VALUES (?,?,?,'PENDING',?,?,?)`);
      insert.run("goal with space", "original", `${"Long fixture title ".repeat(15)}last requirement api_key=synthetic-private`, null, now, now);
      insert.run("child", "child", "child private message", "goal with space", now, now);
      db.prepare("INSERT INTO joi_goal_requirements(goal_input_id, workbench_id, revision, processed_source_revision) VALUES ('goal with space',?,1,2)").run(wb.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal with space',1,'[]')").run();
      db.prepare("INSERT INTO joi_goal_requirement_changes VALUES ('goal with space',1,1,'batch',2,'ADDITION','Inspect selected rows')").run();
    });
    const url = `${listeners.loopback.url}/api/v1/joi/goals/goal%20with%20space/detail`;
    expect((await fetch(url)).status).toBe(401);
    const bootstrap = await fixture.auth.issueDesktopBootstrap();
    const session = await fetch(`${listeners.loopback.url}/api/v1/auth/bootstrap`, {
      method: "POST", headers: { "content-type": "application/json", origin: "null" }, body: JSON.stringify({ nonce: bootstrap.nonce }),
    });
    const cookie = session.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    const headers = { cookie };
    const response = await fetch(url, { headers });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("last requirement api_key=[redacted]");
    expect(body).not.toContain("synthetic-private");
    expect(body).not.toContain("child private message");
    const move = url.replace(/detail$/u, "history/1/execution");
    expect((await fetch(move, { method: "POST" })).status).toBe(401);
    const { csrfToken } = await session.json() as { csrfToken: string };
    const responseToMove = await fetch(move, { method: "POST", headers: { ...headers, origin: "null", "x-csrf-token": csrfToken } });
    expect(responseToMove.status).toBe(200);
    const after = await (await fetch(`${url}?view=summary`, { headers })).json() as { fullTitle: string; replyHistory: unknown[] };
    expect(after.fullTitle).not.toContain("Inspect selected rows");
    expect(after.replyHistory).toEqual([{ sequence: 1, kind: "ADDITION", placement: "EXECUTION", text: "Inspect selected rows" }]);
    for (const query of ["offset=-1", "offset=0.5", "offset=NaN", "limit=101", "limit=0", "view=invalid"]) {
      expect((await fetch(`${url}?${query}`, { headers })).status).toBe(400);
    }
    for (const id of ["missing", "child"]) expect((await fetch(`${listeners.loopback.url}/api/v1/joi/goals/${id}/detail`, { headers })).status).toBe(404);
  } finally { await listeners.close(); await fixture.close(); }
});
