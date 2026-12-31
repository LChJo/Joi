import { createServer, type Server } from "node:http";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JoiAttachmentService } from "../../src/main/infrastructure/artifacts/joi-attachment-service.js";
import { FeishuService } from "../../src/main/application/remote/feishu-service.js";
import { SqliteFeishu } from "../../src/main/infrastructure/persistence/sqlite-feishu.js";
import { LetterService } from "../../src/main/application/remote/letter-service.js";
import { SqliteLetters } from "../../src/main/infrastructure/persistence/sqlite-letters.js";
import { SqliteMailbox } from "../../src/main/infrastructure/persistence/sqlite-mailbox.js";
import { createApiHandler, type ApiDependencies } from "../../src/main/interfaces/http/api-handler.js";
import { createStaticRendererHandler } from "../../src/main/interfaces/http/static-renderer-handler.js";
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture.js";

describe("J33, J35–J36 /write and letter HTTP", () => {
  let fixture: RuntimeFixture, server: Server, root: string, url: string, letters: LetterService;
  let secret: string, key: string, desktop: boolean;
  let feishu: FeishuService;
  let joiAttachments: JoiAttachmentService;
  const verify = vi.fn();
  const copy = vi.fn<(encrypted: Uint8Array) => Promise<void>>().mockResolvedValue(undefined);
  const call = (
    path: string,
    options: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {},
    credential = secret,
  ) =>
    fetch(url + "/api/v1/letters" + path, {
      ...options,
      headers: { authorization: "Bearer " + credential, ...options.headers },
    });
  const send = (data: Record<string, unknown> = {}, credential = secret) =>
    call(
      "",
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "same-id" },
        body: JSON.stringify({ subject: "Hello", body: "Test request", recipient: { kind: "joi" }, ...data }),
      },
      credential,
    );
  beforeEach(async () => {
    fixture = await createRuntimeFixture();
    root = await mkdtemp(join(tmpdir(), "write-"));
    await writeFile(join(root, "index.html"), "ordinary");
    await writeFile(join(root, "write.html"), "compose");
    const { clock, database, ids } = fixture;
    joiAttachments = new JoiAttachmentService({ clock, database, ids, rootDirectory: join(fixture.root, "artifacts") });
    const store = new SqliteLetters(fixture.database, fixture.clock, {
      isAvailable: () => true,
      encrypt: (value: string) => Promise.resolve(Buffer.from(value).reverse()),
      decrypt: vi.fn(),
    }, joiAttachments);
    copy.mockClear();
    letters = new LetterService(store, fixture.clock, undefined, copy);
    const issued = await store.issue({ name: "A" });
    secret = issued.secret;
    key = issued.key.id;
    desktop = true;
    feishu = new FeishuService(
      new SqliteFeishu(fixture.database, fixture.clock, store),
      {
        release: vi.fn(),
        authorize: (_signal, progress) => {
          progress({ stage: "app", url: "https://open.feishu.cn/page/cli?user_code=test" });
          return Promise.resolve({
            identity: "Remote",
            principal: "hidden-union",
            bot: { profile: "hidden-profile", name: "Web bot", app: "cli_web", openId: "ou_web" },
          });
        },
        profiles: () => Promise.resolve(["local-profile"]),
        inspect: (profile) => Promise.resolve({ profile, name: "Weekly bot", app: "cli_weekly", openId: "ou_weekly" }),
        connect: (_bot, channel) => {
          channel.status("ready");
          return () => undefined;
        },
        mentions: vi.fn(),
        forwarded: vi.fn(),
        deliver: vi.fn(),
      },
      fixture.clock,
    );
    const handler = createStaticRendererHandler(
      createApiHandler({
        letters,
        joiAttachments,
        feishu,
        auth: { authenticate: () => Promise.resolve({ kind: desktop ? "desktop" : "lan" }), verifyWrite: verify },
      } as unknown as ApiDependencies),
      root,
    );
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("listener");
    url = "http://127.0.0.1:" + String(addr.port);
  });
  afterEach(async () => {
    feishu.stop();
    letters.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  });

  it("J33 renews a dedicated 48 hour writing session and isolates logout and old tabs", async () => {
    const start = () => call("/session", { method: "POST", headers: { "x-joi-writer": "start" } });
    const login = await start();
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/Max-Age=172800/iu);
    expect(cookie).toMatch(/HttpOnly/iu);
    expect(cookie).toMatch(/SameSite=Strict/iu);
    expect(cookie).not.toContain(secret);
    const { id, tail } = (await login.json()) as { id: string; tail: string };
    expect(tail).toBe(secret.slice(-4));
    const headers = { cookie: cookie.split(";")[0] ?? "", "x-joi-writer": id };
    const sendSession = (path: string, h: Record<string, string> = headers) =>
      fetch(url + "/api/v1/letters" + path, {
        headers: h,
        method: path ? "POST" : "GET",
      });
    expect((await sendSession("", { cookie: headers.cookie })).status).toBe(401);
    expect((await sendSession("", { ...headers, "x-joi-writer": "wrong" })).status).toBe(401);
    fixture.clock.advance(47 * 3600000);
    const renewal = await sendSession("/session");
    expect(renewal.headers.get("set-cookie")).toMatch(/Max-Age=172800/iu);
    fixture.clock.advance(47 * 3600000);
    expect((await sendSession("")).status).toBe(200);
    expect((await sendSession("/logout")).status).toBe(204);
    expect((await sendSession("")).status).toBe(401);
    expect((await call("")).status).toBe(200);
    for (const reason of ["timeout", "disable", "revoke"]) {
      const login = await start();
      const session = {
        cookie: login.headers.get("set-cookie")?.split(";")[0] ?? "",
        "x-joi-writer": ((await login.json()) as { id: string }).id,
      };
      if (reason === "timeout") fixture.clock.advance(48 * 3600000);
      else if (reason === "disable") {
        letters.store.change(key, "disable");
        letters.store.change(key, "enable");
      } else letters.store.change(key, "revoke");
      expect((await sendSession("/session", session)).status).toBe(401);
    }
  });

  it("expires the open browser stream on logout and rejects the previous key after rotation", async () => {
    const start = async () => {
      const login = await call("/session", {
        method: "POST",
        headers: { "x-joi-writer": "start", origin: "https://writer.test" },
      });
      expect(login.headers.get("set-cookie")).toContain("Secure");
      return {
        cookie: login.headers.get("set-cookie")?.split(";")[0] ?? "",
        "x-joi-writer": ((await login.json()) as { id: string }).id,
      };
    };
    const headers = await start();
    const reader = (await fetch(url + "/api/v1/letters/updates", { headers })).body?.getReader();
    expect((await reader?.read())?.done).toBe(false);
    await fetch(url + "/api/v1/letters/logout", { method: "POST", headers });
    expect((await reader?.read())?.done).toBe(true);
    const second = await start();
    await letters.manage({ action: "rotate", id: key });
    expect((await fetch(url + "/api/v1/letters", { headers: second })).status).toBe(401);
  });

  it("serves a dedicated page, refuses cookies and unknown fields, and isolates reads", async () => {
    expect(await (await fetch(url + "/write")).text()).toBe("compose");
    expect((await fetch(url + "/write/")).url).toBe(url + "/write");
    expect(await (await fetch(url + "/")).text()).toBe("ordinary");
    expect((await fetch(url + "/api/v1/letters", { headers: { cookie: "session=demo" } })).status).toBe(401);
    expect((await call("/recipients", {}, "wrong")).status).toBe(401);
    expect((await call("/recipients")).status).toBe(200);
    expect((await call("?keyId=other")).status).toBe(400);
    for (const extra of [
      { from: "joi" },
      { replyTo: "id" },
      { recipient: { kind: "group", id: "joi" } },
      { notify: "arbitrary" },
      { goalId: "id" },
      { webhook: "https://example.org/" },
    ])
      expect((await send(extra)).status).toBe(400);
    expect((await send({ notify: "webhook" })).status).toBe(409);
    const response = await send();
    expect(response.status).toBe(202);
    const receipt = (await response.json()) as { id: string };
    expect(await (await send()).json()).toEqual(receipt);
    expect((await send({ body: "Conflict" })).status).toBe(409);
    const peer = await letters.store.issue({ name: "B" });
    expect((await call("/" + receipt.id, {}, peer.secret)).status).toBe(404);
    expect((await call("/" + receipt.id + "/read", { method: "POST" }, peer.secret)).status).toBe(404);
    expect(await (await call("", {}, peer.secret)).json()).toEqual([]);
    expect(await (await call("/" + receipt.id)).json()).toMatchObject({ subject: "Hello", body: "Test request" });
  });
  it("accepts exactly 8 MiB per letter, scopes downloads by receipt and key and deduplicates retries", async () => {
    const large = 8 * 1024 * 1024 - 3;
    const note = { filename: "简报.txt", mimeType: "text/plain", bytes: "YWJj" };
    const data = { attachments: [note, { filename: "photo.bin", bytes: Buffer.alloc(large, 32).toString("base64") }] };
    const response = await send(data);
    expect(response.status).toBe(202);
    const receipt = await response.json() as { id: string };
    expect(await (await send(data)).json()).toEqual(receipt);
    const original = "/" + receipt.id;
    const meta = await (await call(original)).json() as { attachments: unknown[] };
    expect(meta.attachments).toEqual([{ filename: "简报.txt", size: 3 }, { filename: "photo.bin", size: large }]);
    expect((await send({ attachments: [{ ...note, bytes: "ZGVm" }, data.attachments[1]] })).status).toBe(409);
    const files = fixture.database.transaction(db => db.prepare("SELECT count(*) AS n FROM joi_attachments").get());
    expect(files?.n).toBe(2);
    const path = original + "/attachments/0";
    const download = await call(path);
    expect(download.headers.get("content-type")).toBe("application/octet-stream");
    expect(download.headers.get("content-disposition")).toContain(encodeURIComponent("简报.txt"));
    expect(download.headers.get("cache-control")).toContain("no-store");
    expect(await download.text()).toBe("abc");
    expect((await (await call(original + "/attachments/1")).arrayBuffer()).byteLength).toBe(large);
    expect((await call(original + "/attachments/2")).status).toBe(404);
    expect((await call(path, {}, (await letters.store.issue({ name: "B" })).secret)).status).toBe(404);
    letters.store.change(key, "revoke");
    expect((await call(path)).status).toBe(401);
  });
  it("rejects invalid or excessive uploaded bytes without reserving a request ID or writing files", async () => {
    const file = { filename: "one", bytes: "eA==" };
    for (const data of [
      { attachmentIds: ["private"] }, { attachments: "text" }, { attachments: [{ ...file, attachmentId: "private" }] },
      { attachments: [{ ...file, filename: "../bad" }] }, { attachments: [{ ...file, bytes: "bad!" }] },
    ]) expect((await send(data)).status).toBe(400);
    const tooBig = { attachments: [file, { filename: "two", bytes: Buffer.alloc(8 * 1024 * 1024).toString("base64") }] };
    expect((await send(tooBig)).status).toBe(413);
    expect(await (await call("")).json()).toEqual([]);
    expect(fixture.database.transaction(db => db.prepare("SELECT count(*) AS n FROM joi_attachments").get())?.n).toBe(0);
    expect((await send({ attachments: [file] })).status).toBe(202);
  });
  it("cleans up staged files when the key is disabled during upload, and races retries atomically", async () => {
    const prepare = joiAttachments.prepare.bind(joiAttachments);
    vi.spyOn(joiAttachments, "prepare").mockImplementationOnce(async (file) => {
      const staged = await prepare(file);
      letters.store.change(key, "disable");
      return staged;
    });
    const request = { attachments: [{ filename: "one.txt", bytes: "eA==" }] };
    expect((await send(request)).status).toBe(401);
    const directory = join(fixture.root, "artifacts", "joi-attachments");
    expect(await readdir(directory)).toEqual([]);
    letters.store.change(key, "enable");
    const [first, second] = await Promise.all([send(request), send(request)]);
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual(await second.json());
    expect(await readdir(directory)).toHaveLength(1);
    expect(await (await call("")).json()).toHaveLength(1);
  });
  it("provides immediate heartbeats, stable terminal results and unread acknowledgement", async () => {
    const { id } = (await (await send()).json()) as { id: string };
    const stream = await call("/" + id + "/events");
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    if (!stream.body) throw Error("Missing stream");
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain("event: heartbeat");
    fixture.clock.advance(15000);
    letters.tick();
    expect((await reader.read()).value).toContain("queued");
    new SqliteMailbox(fixture.database).answer(id, "Result", fixture.clock.now().toISOString());
    letters.tick();
    const final = (await reader.read()).value;
    expect(final).toContain("event: reply");
    expect(final).toContain("Result");
    expect((await reader.read()).done).toBe(true);
    expect(await (await call("/" + id + "/events")).text()).toEqual(final);
    expect((await call("/" + id + "/read", { method: "POST" })).ok).toBe(true);
    expect(await (await call("")).json()).toMatchObject([{ unread: false, state: "replied" }]);
  });
  it("J37 retains the selected recipient through authorization, confirms the route, and removes one grant", async () => {
    desktop = false;
    const post = (data: unknown) => call("/feishu", { method: "POST", body: JSON.stringify(data) });
    const recipient = { kind: "joi" };
    expect((await post({ action: "request", recipient, principal: "other" })).status).toBe(400);
    expect((await post({ action: "request", recipient })).ok).toBe(true);
    const setup = (await (await call("/feishu")).json()) as { bots: { id: string }[] };
    const id = setup.bots[0]?.id;
    expect(setup).toMatchObject({
      setupRecipient: recipient,
      connection: { stage: "confirm", id },
      bots: [{ authorizedBy: "Remote", status: "available" }],
    });
    expect(JSON.stringify(setup)).not.toMatch(/hidden-|cli_web|ou_web/);
    expect((await post({ action: "recheck", id, scopes: ["im:message"] })).status).toBe(400);
    expect((await post({ action: "recheck", id: "unknown" })).status).toBe(409);
    expect(await (await post({ action: "recheck", id })).json()).toMatchObject({
      setupRecipient: recipient,
      connection: { stage: "confirm", id },
    });
    expect((await post({ action: "bind", id, recipient, expectedRecipient: null, replaceId: "stale" })).status).toBe(
      409,
    );
    expect(await (await post({ action: "bind", id, recipient, expectedRecipient: null })).json()).toMatchObject({
      bots: [{ recipient, status: "ready" }],
    });
    expect((await post({ action: "remove", id, profiles: ["local-profile"] })).status).toBe(400);
    expect((await post({ action: "remove", id, expectedRecipient: null })).status).toBe(409);
    expect((await post({ action: "unbind", id, expectedRecipient: null })).status).toBe(409);
    expect((await post({ action: "unbind", id, expectedRecipient: recipient })).ok).toBe(true);
    expect((await post({ action: "remove", id, expectedRecipient: recipient })).status).toBe(409);
    expect(await (await post({ action: "remove", id, expectedRecipient: null })).json()).toMatchObject({ bots: [] });
  });
  it("J37 allows full web onboarding but keeps local profile selection desktop-only", async () => {
    const admin = url + "/api/v1/remote/letter-keys/feishu";
    const write = (data: unknown) => call("/feishu", { method: "POST", body: JSON.stringify(data) });
    expect((await write({ action: "request", profiles: ["local-profile"] })).status).toBe(400);
    desktop = false;
    expect((await write({ action: "request" })).ok).toBe(true);
    const web = (await (await call("/feishu")).json()) as { bots: { id: string }[] };
    expect(web).toMatchObject({ identity: "Remote", bots: [{ name: "Web bot" }] });
    expect(JSON.stringify(web)).not.toMatch(/hidden-|cli_web|ou_web/);
    expect(await (await write({ action: "bind", id: web.bots[0]?.id, recipient: { kind: "joi" } })).json()).toMatchObject({
      bots: [{ status: "ready" }],
    });
    expect((await write({ action: "disconnect" })).ok).toBe(true);
    expect((await fetch(admin)).status).toBe(403);
    expect((await write({ action: "approve", profiles: ["local-profile"] })).status).toBe(400);
    desktop = true;
    expect(await (await fetch(admin)).json()).toMatchObject({
      profiles: ["local-profile"],
      accounts: [],
    });
    expect(await (await fetch(url + "/api/v1/remote/letter-keys")).json()).not.toMatchObject([{ requested: true }]);
    const allowed = await fetch(admin, {
      method: "POST",
      body: JSON.stringify({ keyId: key, identity: "Team", profiles: ["local-profile"] }),
    });
    expect(allowed.status).toBe(200);
    const grants = (await (await call("/feishu")).json()) as { bots: { id: string }[] };
    expect(JSON.stringify(grants)).not.toContain("local-profile");
    const id = grants.bots[0]?.id;
    expect(await (await write({ id, action: "bind", recipient: { kind: "joi" } })).json()).toMatchObject({
      bots: [{ status: "ready" }],
    });
    expect((await write({ action: "unbind", id })).ok).toBe(true);
  });

  it("J35 copies only through the desktop capability without disclosing the key over HTTP", async () => {
    const request = () => fetch(url + "/api/v1/remote/letter-keys", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "copy", id: key }),
    });
    desktop = false;
    expect((await request()).status).toBe(403);
    expect(copy).not.toHaveBeenCalled();
    desktop = true;
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    const encrypted = copy.mock.calls[0]?.[0];
    expect(encrypted && Buffer.from(encrypted).equals(Buffer.from(secret).reverse())).toBe(true);
    expect(letters.store.authenticate(secret)).toBe(key);
    letters.store.change(key, "revoke");
    expect((await request()).ok).toBe(false);
    expect(copy).toHaveBeenCalledTimes(1);
  });
  it("protects desktop key administration and closes the per-key stream on revocation", async () => {
    const admin = url + "/api/v1/remote/letter-keys";
    desktop = false;
    expect((await fetch(admin)).status).toBe(403);
    desktop = true;
    expect(await (await fetch(admin)).text()).not.toContain(secret);
    const stream = await call("/updates");
    if (!stream.body) throw Error("Missing stream");
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain("snapshot");
    await send();
    expect((await reader.read()).value).toContain("Hello");
    const revoke = await fetch(admin, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "revoke", id: key }),
    });
    expect(revoke.ok).toBe(true);
    expect(verify).toHaveBeenCalled();
    expect((await reader.read()).done).toBe(true);
    expect((await call("")).status).toBe(401);
  });
});
