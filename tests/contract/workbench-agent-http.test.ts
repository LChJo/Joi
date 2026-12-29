import { bindWorkspaceRoot } from "../../src/main/infrastructure/persistence/sqlite-workbench-workspace-repository.js";
import { link, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { normalizeAgentConversationEntries } from "../../src/main/application/partners/agent-conversation-presentation.js";
import { createApiHandler } from "../../src/main/interfaces/http/api-handler.js";
import { startRuntimeListeners } from "../../src/main/interfaces/http/runtime-listeners.js";
import { SqliteWorkbenchAgentRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-agent-repository.js";
import type { AgentConversationPageDto, WorkbenchAgentCardDto, WorkbenchToolTraceDto, JoiHomeFeedDto } from "../../src/shared/joi.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

function cookieFrom(response: Response): string {
  const value = response.headers.get("set-cookie");
  if (value === null) throw new Error("missing session cookie");
  return value.split(";", 1)[0] ?? "";
}

describe("Workbench Agent HTTP API", () => {
  it("lists the home projection and safe Agent conversations with terminal delete guards", async () => {
    const fixture = await createRuntimeFixture();
    const workbench = await fixture.workbenchRegistry.create({ name: "工程", personaSummary: "persona", projectLabel: "joi", scopeSummary: "首页" });
    const partner = await fixture.partners.add({ capabilities: [], displayName: "实现搭档", kind: "local-pi", skills: [], tools: [] });
    const resident = await fixture.instances.ensure({ workbenchId: workbench.workbenchId, partnerId: partner.partnerId, sessionPolicy: "RESIDENT" });
    const ephemeral = await fixture.instances.ensure({ workbenchId: workbench.workbenchId, partnerId: partner.partnerId, sessionPolicy: "EPHEMERAL" });
    fixture.database.transaction((connection) => connection.prepare(
      "UPDATE partner_instances SET status = 'DISPOSED', disposed_at = ?, disposal_reason = 'ephemeral_completed' WHERE instance_id = ?",
    ).run(fixture.clock.now().toISOString(), ephemeral.instanceId));
    const repository = new SqliteWorkbenchAgentRepository(fixture.database);
    await repository.append(ephemeral.instanceId, normalizeAgentConversationEntries({
      agentId: ephemeral.instanceId, runId: "run-http", startedAt: fixture.clock.now().toISOString(),
    }, [{ kind: "MARKDOWN", role: "AGENT", text: "完成 /home/private/nested/deep/result.md Bearer abcdefghijklmnop" }]));
    const openArtifact = vi.fn(() => Promise.resolve({ opened: true as const }));
    const workbenchAgents = {
      conversation: fixture.workbenchAgents.conversation.bind(fixture.workbenchAgents),
      conversationMessages: fixture.workbenchAgents.conversationMessages.bind(fixture.workbenchAgents),
      dismiss: fixture.workbenchAgents.dismiss.bind(fixture.workbenchAgents),
      list: fixture.workbenchAgents.list.bind(fixture.workbenchAgents),
      openArtifact,
      previewMessageImage: fixture.workbenchAgents.previewMessageImage.bind(fixture.workbenchAgents),
      revealToolTrace: fixture.workbenchAgents.revealToolTrace.bind(fixture.workbenchAgents),
    };
    const listeners = await startRuntimeListeners({ handler: createApiHandler({ ...fixture, workbenchAgents }), loopbackPort: 0 });
    try {
      const bootstrap = await fixture.auth.issueDesktopBootstrap();
      const authenticated = await fetch(`${listeners.loopback.url}/api/v1/auth/bootstrap`, {
        body: JSON.stringify({ nonce: bootstrap.nonce }), headers: { "content-type": "application/json", origin: "null" }, method: "POST",
      });
      const { csrfToken } = await authenticated.json() as { csrfToken: string };
      const headers = { cookie: cookieFrom(authenticated), origin: "null" };
      const writeHeaders = { ...headers, "content-type": "application/json", "x-csrf-token": csrfToken };

      const feed = await fetch(`${listeners.loopback.url}/api/v1/joi/home-feed`, { headers });
      expect(feed.status).toBe(200);
      expect(await feed.json() as JoiHomeFeedDto).toMatchObject({ goals: [], thinking: [], unassignedActions: [] });

      const agents = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/agents`, { headers });
      expect(agents.status).toBe(200);
      expect((await agents.json() as { items: WorkbenchAgentCardDto[] }).items).toHaveLength(2);

      const conversation = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/agents/${encodeURIComponent(ephemeral.instanceId)}/conversation`, { headers });
      expect(conversation.status).toBe(200);
      const page = await conversation.json() as AgentConversationPageDto;
      expect(page.items[0]?.text).toBe("完成 /home/private/nested/deep/result.md Bearer [redacted]");

      await repository.append(ephemeral.instanceId, normalizeAgentConversationEntries({
        agentId: ephemeral.instanceId, runId: "run-newer", startedAt: fixture.clock.now().toISOString(),
      }, [{ kind: "MARKDOWN", role: "AGENT", text: "newest" }]));
      const endpoint = `${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/agents/${encodeURIComponent(ephemeral.instanceId)}/conversation`;
      const scopedMessages = await (await fetch(`${endpoint}?view=messages&latest=true&runId=run-http`, { headers })).json() as AgentConversationPageDto;
      expect(scopedMessages.items.map(item => item.entryId)).toEqual(page.items.map(item => item.entryId));
      const scopedLive = await (await fetch(`${endpoint}?latest=true&runId=run-newer`, { headers })).json() as AgentConversationPageDto;
      expect(scopedLive.items.map(item => item.text)).toEqual(["newest"]);
      expect(scopedLive.nextCursor).toBeUndefined();
      const latest = await (await fetch(`${endpoint}?latest=true&limit=1`, { headers })).json() as AgentConversationPageDto;
      expect(latest.items.map(item => item.text)).toEqual(["newest"]);
      const older = await (await fetch(`${endpoint}?latest=true&limit=1&cursor=${encodeURIComponent(latest.nextCursor ?? "")}`, { headers })).json() as AgentConversationPageDto;
      expect(older.items[0]?.entryId).toBe(page.items[0]?.entryId);
      expect(older.nextCursor).toBeUndefined();
      const messages = await fetch(`${endpoint}?view=messages&latest=true&limit=1`, { headers });
      expect(messages.status).toBe(200);
      expect(await messages.json()).toEqual({ items: latest.items, nextCursor: latest.nextCursor });
      const earlierMessages = await fetch(`${endpoint}?view=messages&latest=true&limit=1&cursor=${encodeURIComponent(latest.nextCursor ?? "")}`, { headers });
      expect(await earlierMessages.json()).toEqual({ items: older.items });
      expect((await fetch(`${endpoint}?view=messages&latest=true&cursor=invalid`, { headers })).status).toBe(400);
      expect((await fetch(`${endpoint}?view=messages&latest=true&goalId=unrelated`, { headers })).status).toBe(404);
      expect((await fetch(`${endpoint}?view=messages`)).status).toBe(401);
      const foreignEndpoint = endpoint.replace(`/workbenches/${encodeURIComponent(workbench.workbenchId)}/`, "/workbenches/another-workbench/");
      expect((await fetch(`${foreignEndpoint}?view=messages`, { headers })).status).toBe(404);
      expect((await fetch(`${endpoint}?latest=true&cursor=invalid`, { headers })).status).toBe(400);
      expect((await fetch(`${endpoint}?latest=true&goalId=unrelated`, { headers })).status).toBe(404);

      const opened = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/artifacts/${encodeURIComponent("entry-artifact")}/open`, {
        body: JSON.stringify({ mode: "OPEN", source: "AGENT", sourceId: ephemeral.instanceId }), headers: writeHeaders, method: "POST",
      });
      expect(opened.status).toBe(200);
      expect(await opened.json()).toEqual({ opened: true });
      expect(openArtifact).toHaveBeenCalledWith({
        artifactId: "entry-artifact", mode: "OPEN", source: "AGENT", sourceId: ephemeral.instanceId, workbenchId: workbench.workbenchId,
      });
      const folderOpened = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/artifacts/${encodeURIComponent("entry-artifact")}/open`, {
        body: JSON.stringify({ mode: "OPEN_FOLDER", source: "AGENT", sourceId: ephemeral.instanceId }), headers: writeHeaders, method: "POST",
      });
      expect(folderOpened.status).toBe(200);
      expect(openArtifact).toHaveBeenLastCalledWith({
        artifactId: "entry-artifact", mode: "OPEN_FOLDER", source: "AGENT", sourceId: ephemeral.instanceId, workbenchId: workbench.workbenchId,
      });

      const invalidMode = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/artifacts/${encodeURIComponent("entry-artifact")}/open`, {
        body: JSON.stringify({ mode: "DELETE", source: "AGENT", sourceId: ephemeral.instanceId }), headers: writeHeaders, method: "POST",
      });
      expect(invalidMode.status).toBe(400);

      await fetch(`${listeners.loopback.url}/api/v1/auth/setup`, {
        body: JSON.stringify({ password: "correct horse battery staple" }), headers: writeHeaders, method: "POST",
      });
      const login = await fetch(`${listeners.loopback.url}/api/v1/auth/login`, {
        body: JSON.stringify({ password: "correct horse battery staple" }),
        headers: { "content-type": "application/json", origin: listeners.loopback.url }, method: "POST",
      });
      const lanGrant = await login.json() as { csrfToken: string };
      const lanHeaders = {
        "content-type": "application/json", cookie: cookieFrom(login), origin: listeners.loopback.url, "x-csrf-token": lanGrant.csrfToken,
      };
      for (const view of ["", "?view=messages"]) {
        const lanPage = await (await fetch(endpoint + view, { headers: lanHeaders })).json() as AgentConversationPageDto;
        expect(lanPage.items[0]?.text).toBe("完成 /…/nested/deep/result.md Bearer [redacted]");
      }
      const lanDenied = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/artifacts/${encodeURIComponent("entry-artifact")}/open`, {
        body: JSON.stringify({ mode: "OPEN", source: "AGENT", sourceId: ephemeral.instanceId }), headers: lanHeaders, method: "POST",
      });
      expect(lanDenied.status).toBe(403);
      expect(await lanDenied.json()).toMatchObject({ code: "desktop_required" });
      const callsBeforeFolderAttempt = openArtifact.mock.calls.length;
      const lanFolderDenied = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/artifacts/${encodeURIComponent("entry-artifact")}/open`, {
        body: JSON.stringify({ mode: "OPEN_FOLDER", source: "AGENT", sourceId: ephemeral.instanceId }), headers: lanHeaders, method: "POST",
      });
      expect(lanFolderDenied.status).toBe(403);
      expect(openArtifact.mock.calls).toHaveLength(callsBeforeFolderAttempt);

      const denied = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/agents/${encodeURIComponent(resident.instanceId)}`, { headers: writeHeaders, method: "DELETE" });
      expect(denied.status).toBe(409);
      expect(await denied.json()).toMatchObject({ code: "workbench_agent_resident_delete_forbidden" });

      const removed = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/agents/${encodeURIComponent(ephemeral.instanceId)}`, { headers: writeHeaders, method: "DELETE" });
      expect(removed.status).toBe(204);
      expect((await fetch(`${endpoint}?view=messages`, { headers })).status).toBe(404);
    } finally {
      await listeners.close();
      await fixture.close();
    }
  });

  it("J28b previews only verified raster files within the selected work, even while a question is waiting", async () => {
    const fixture = await createRuntimeFixture();
    const { workbenchId } = await fixture.workbenchRegistry.create({ name: "Studio", personaSummary: "persona", projectLabel: "joi", scopeSummary: "design" });
    const root = join(fixture.root, "work");
    await mkdir(join(root, "images"), {recursive:true});
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const filename = "images/sign in.png";
    await writeFile(join(root, filename), Buffer.from(png, "base64"));
    await writeFile(join(fixture.root, "outside.png"), Buffer.from(png, "base64"));
    const groupRoot = join(fixture.root, "group");
    await mkdir(groupRoot);
    await writeFile(join(groupRoot, "question.png"), Buffer.from(png, "base64"));
    await symlink(groupRoot, join(root, "alias"), "junction");
    await link(join(fixture.root, "outside.png"), join(root, "hardlink.png"));
    await writeFile(join(root, "fake.png"), "<svg onload='bad'/>");
    fixture.database.transaction(db => {
      bindWorkspaceRoot(db, { workbenchId, displayName: "Images", rootPath: groupRoot, updatedAt: "now" });
      db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
        VALUES ('goal','unique','body','ROUTED',?,'now','now')`).run(workbenchId);
      db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
        VALUES ('turn','goal',?,'session','RUNNING','now','now')`).run(workbenchId);
      db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES ('active',?,'goal','question','{}','WRITE','WAITING','now','now')`).run(workbenchId);
      db.prepare(`INSERT INTO work_run_directories(work_id,workbench_id,kind,root_path,status,created_at)
        VALUES ('active',?,'MANAGED',?,'READY','now')`).run(workbenchId,root);
    });
    const listeners = await startRuntimeListeners({ handler: createApiHandler(fixture), loopbackPort: 0 });
    try {
      const url = listeners.loopback.url;
      const bootstrap = await fixture.auth.issueDesktopBootstrap();
      const authenticated = await fetch(url + "/api/v1/auth/bootstrap", {
        body: JSON.stringify({ nonce: bootstrap.nonce }), headers: { "content-type": "application/json", origin: "null" }, method: "POST",
      });
      const { csrfToken } = await authenticated.json() as { csrfToken: string };
      const headers = { cookie: cookieFrom(authenticated), origin: "null", "content-type": "application/json", "x-csrf-token": csrfToken };
      const read = (path: string, wb = workbenchId, sourceId = "active", creds = headers, source = "WORK") =>
        fetch(`${url}/api/v1/workbenches/${wb}/message-images/preview`, {
          method: "POST", headers: creds, body: JSON.stringify({source,sourceId,path}),
        });
      const result = await read(filename);
      expect(result.status).toBe(200);
      expect(result.headers.get("cache-control")).toBe("no-store");
      expect(await result.json()).toEqual({dataUrl: "data:image/png;base64," + png});
      for (const path of ["hardlink.png", "alias/question.png", "../outside.png", "images/../../outside.png", "file:///outside.png", "fake.png", "gone.jpg", "C:/private.png", "foo.svg", "https://example.invalid/qr.png"]) {
        const res = await read(path);
        expect(res.ok).toBe(false);
        expect(await res.text()).not.toContain(fixture.root);
      }
      expect((await read("question.png", workbenchId, "goal", headers, "GOAL")).ok).toBe(true);
      expect((await read("question.png", workbenchId, "missing", headers, "GOAL")).ok).toBe(false);
      expect((await read("question.png", "wrong", "goal", headers, "GOAL")).ok).toBe(false);
      expect((await read(filename, "wrong")).ok).toBe(false);
      expect((await read(filename, workbenchId, "missing")).ok).toBe(false);
      await fetch(url + "/api/v1/auth/setup", {body:JSON.stringify({password:"correct horse battery staple"}),headers,method:"POST"});
      const session = await fetch(url + "/api/v1/auth/login", {
        method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({password:"correct horse battery staple"}),
      });
      const grant = await session.json() as {csrfToken:string};
      expect((await read(filename,workbenchId,"active", { ...headers,cookie:cookieFrom(session),origin:url,"x-csrf-token":grant.csrfToken })).status).toBe(403);
    } finally {
      await listeners.close();
      await fixture.close();
    }
  });

  it("keeps tool bodies off the conversation and returns them only through the desktop reveal", async () => {
    const fixture = await createRuntimeFixture();
    const workbench = await fixture.workbenchRegistry.create({ name: "工程", personaSummary: "persona", projectLabel: "joi", scopeSummary: "调试" });
    const partner = await fixture.partners.add({ capabilities: [], displayName: "实现搭档", kind: "local-pi", skills: [], tools: [] });
    const instance = await fixture.instances.ensure({ workbenchId: workbench.workbenchId, partnerId: partner.partnerId, sessionPolicy: "RESIDENT" });
    const repository = new SqliteWorkbenchAgentRepository(fixture.database);
    const runId = "run-trace-http";
    await repository.replaceRun(instance.instanceId, runId, normalizeAgentConversationEntries({
      agentId: instance.instanceId, runId, startedAt: fixture.clock.now().toISOString(),
    }, [
      { kind: "TOOL_CALL", role: "TOOL", text: "npm test", toolCallId: "toolu_http", toolName: "bash" },
      { kind: "TOOL_RESULT", role: "TOOL", text: "执行完成", toolCallId: "toolu_http", toolName: "bash" },
    ]));
    await repository.appendToolTrace({
      agentId: instance.instanceId, createdAt: fixture.clock.now().toISOString(), runId,
      trace: { command: "cd /home/private/repo && npm test", isError: false, result: "42 passing", toolCallId: "toolu_http", toolName: "bash", truncated: false },
    });
    const workbenchAgents = {
      conversation: fixture.workbenchAgents.conversation.bind(fixture.workbenchAgents),
      conversationMessages: fixture.workbenchAgents.conversationMessages.bind(fixture.workbenchAgents),
      dismiss: fixture.workbenchAgents.dismiss.bind(fixture.workbenchAgents),
      list: fixture.workbenchAgents.list.bind(fixture.workbenchAgents),
      openArtifact: vi.fn(() => Promise.resolve({ opened: true as const })),
      previewMessageImage: fixture.workbenchAgents.previewMessageImage.bind(fixture.workbenchAgents),
      revealToolTrace: fixture.workbenchAgents.revealToolTrace.bind(fixture.workbenchAgents),
    };
    const listeners = await startRuntimeListeners({ handler: createApiHandler({ ...fixture, workbenchAgents }), loopbackPort: 0 });
    try {
      const bootstrap = await fixture.auth.issueDesktopBootstrap();
      const authenticated = await fetch(`${listeners.loopback.url}/api/v1/auth/bootstrap`, {
        body: JSON.stringify({ nonce: bootstrap.nonce }), headers: { "content-type": "application/json", origin: "null" }, method: "POST",
      });
      const { csrfToken } = await authenticated.json() as { csrfToken: string };
      const headers = { cookie: cookieFrom(authenticated), origin: "null" };
      const writeHeaders = { ...headers, "content-type": "application/json", "x-csrf-token": csrfToken };
      const base = `${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent(workbench.workbenchId)}/agents/${encodeURIComponent(instance.instanceId)}`;

      // The shared projection carries the summary and the opaque id, never the body.
      const page = await (await fetch(`${base}/conversation`, { headers })).json() as AgentConversationPageDto;
      expect(page.items[0]).toMatchObject({ kind: "TOOL_CALL", text: "npm test", toolCallId: "toolu_http" });
      expect(JSON.stringify(page)).not.toMatch(/\/home\/private|42 passing/u);

      const reveal = await fetch(`${base}/tool-traces/toolu_http/reveal`, { headers: writeHeaders, method: "POST" });
      expect(reveal.status).toBe(200);
      expect(reveal.headers.get("cache-control")).toBe("no-store");
      const revealed = await reveal.json() as WorkbenchToolTraceDto;
      expect(revealed.command).toContain("/home/private/repo");
      expect(revealed).toMatchObject({ isError: false, result: "42 passing", toolCallId: "toolu_http", toolName: "bash", truncated: false });

      expect((await fetch(`${base}/tool-traces/toolu_missing/reveal`, { headers: writeHeaders, method: "POST" })).status).toBe(404);
      const foreign = await fetch(`${listeners.loopback.url}/api/v1/workbenches/${encodeURIComponent("workbench_elsewhere")}/agents/${encodeURIComponent(instance.instanceId)}/tool-traces/toolu_http/reveal`, { headers: writeHeaders, method: "POST" });
      expect(foreign.status).toBe(404);

      await fetch(`${listeners.loopback.url}/api/v1/auth/setup`, {
        body: JSON.stringify({ password: "correct horse battery staple" }), headers: writeHeaders, method: "POST",
      });
      const login = await fetch(`${listeners.loopback.url}/api/v1/auth/login`, {
        body: JSON.stringify({ password: "correct horse battery staple" }),
        headers: { "content-type": "application/json", origin: listeners.loopback.url }, method: "POST",
      });
      const lanGrant = await login.json() as { csrfToken: string };
      const lanDenied = await fetch(`${base}/tool-traces/toolu_http/reveal`, {
        headers: { "content-type": "application/json", cookie: cookieFrom(login), origin: listeners.loopback.url, "x-csrf-token": lanGrant.csrfToken },
        method: "POST",
      });
      expect(lanDenied.status).toBe(403);
      expect(await lanDenied.json()).toMatchObject({ code: "desktop_required" });
    } finally {
      await listeners.close();
      await fixture.close();
    }
  });
});
