import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture.js";
import { FeishuService } from "../../src/main/application/remote/feishu-service.js";
import type { BotConnection, FeishuTransport } from "../../src/main/application/ports/feishu.js";
import { LarkLetters, type CliRunner } from "../../src/main/infrastructure/remote/lark-letters.js";
import { SqliteFeishu } from "../../src/main/infrastructure/persistence/sqlite-feishu.js";
import { SqliteLetters } from "../../src/main/infrastructure/persistence/sqlite-letters.js";
import { SqliteMailbox } from "../../src/main/infrastructure/persistence/sqlite-mailbox.js";

describe("J37–J40 Feishu deliveries", () => {
  let fixture: RuntimeFixture, letters: SqliteLetters, bots: SqliteFeishu, service: FeishuService;
  let a: string, b: string, bot: string;
  const events = new Map<string, BotConnection>();
  const deliver = vi.fn<FeishuTransport["deliver"]>();
  const hydrate = vi.fn<FeishuTransport["mentions"]>();
  const inspect = vi.fn<FeishuTransport["inspect"]>();
  const authorize = vi.fn<FeishuTransport["authorize"]>();
  const release = vi.fn();
  const transport: FeishuTransport = {
    release,
    authorize,
    profiles: () => Promise.resolve(["writer", "team", "another"]),
    inspect,
    deliver,
    mentions: hydrate,
    connect: (source, channel) => {
      events.set(source.profile, channel);
      channel.status("ready");
      return () => events.delete(source.profile);
    },
  };
  const dm = {
    type: "im.message.receive_v1",
    message_id: "om_source",
    sender_type: "user",
    sender_id: "ou_author",
    chat_type: "p2p",
    chat_id: "oc_chat",
    message_type: "text",
    content: "Check the cover",
  };
  const receive = async (payload: unknown, profile = "writer") => {
    const connection = events.get(profile);
    if (!connection) throw Error("missing consumer");
    await connection.receive(payload);
    await service.tick();
  };
  const bind = async (id: string, profile: string) => {
    await service.approve(id, profile + " team", [profile]);
    const entry = service.view(id).bots[0];
    if (!entry) throw Error("missing bot");
    service.command(id, { action: "bind", id: entry.id, recipient: { kind: "joi" } });
    await service.tick();
    return entry.id;
  };
  beforeEach(async () => {
    events.clear();
    release.mockClear();
    authorize.mockReset().mockImplementation(async (signal, progress) => {
      progress({ stage: "app", url: "https://open.feishu.cn/page/cli?user_code=test" });
      signal.throwIfAborted();
      return { identity: "Guest", principal: "union_A", bot: await inspect("remote") };
    });
    inspect
      .mockReset()
      .mockImplementation((profile) =>
        Promise.resolve({ profile, name: profile + " bot", app: "cli_" + profile, openId: "ou_" + profile }),
      );
    deliver.mockReset().mockResolvedValue("om_card");
    hydrate.mockReset().mockResolvedValue([]);
    fixture = await createRuntimeFixture();
    const { database, clock } = fixture;
    letters = new SqliteLetters(database, clock, { isAvailable: () => false, encrypt: vi.fn(), decrypt: vi.fn() });
    bots = new SqliteFeishu(database, clock, letters);
    service = new FeishuService(bots, transport, clock);
    a = (await letters.issue({ name: "A" })).key.id;
    b = (await letters.issue({ name: "B" })).key.id;
    bot = await bind(a, "writer");
  });
  afterEach(async () => {
    service.stop();
    await fixture.close();
  });

  it("J37 checks the new app before choosing a recipient without blocking binding", async () => {
    const check = vi.fn(({ profile }: { profile: string }) =>
      Promise.resolve({ published: true, send: profile === "writer" }),
    );
    const web = new FeishuService(bots, { ...transport, check }, fixture.clock);
    try {
      web.command(b, { action: "request" });
      await vi.waitFor(() => expect(web.view(b).bots[0]?.checks).toEqual({ published: true, send: false }));
      expect(web.view(a).bots[0]?.checks).toEqual({ published: true, send: true });
    } finally {
      web.stop();
    }
  });

  it("J39 avoids blocking other replies when looking up a mention fails", async () => {
    hydrate.mockRejectedValueOnce(new Error("permission"));
    await receive({ ...dm, chat_type: "group", content: "@bot hello" });
    await receive({ ...dm, message_id: "om_direct" });
    expect(deliver).toHaveBeenCalled();
  });
  it("J39 leaves a working message subscription intact while cards are unavailable", () => {
    const initial = events.get("writer");
    initial?.status("text");
    fixture.clock.advance(120001);
    service.reconcile();
    expect(events.get("writer")).toBe(initial);
  });
  it("J37 resumes the same app after a failed grant and drops it on explicit cancellation", async () => {
    authorize.mockImplementation((_signal, progress, setup) => {
      setup?.created("profile-for-B");
      progress({ stage: "checking", check: "bot" });
      return Promise.reject(new Error("failed"));
    });
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).connection).toMatchObject({ stage: "error", resume: true }));
    service.command(b, { action: "request" });
    expect(authorize.mock.calls[1]?.[2]?.profile).toBe("profile-for-B");
    service.command(b, { action: "cancel" });
    expect(release).toHaveBeenCalledWith("profile-for-B");
  });
  it("J37–J40 carries a web grant into real subscriptions and the original key's inbox after restart", async () => {
    service.stop();
    let profile = "";
    let incoming: ((event: unknown) => void) | undefined;
    const cli: CliRunner = {
      interact: (args, _signal, line) => {
        if (args.includes("init")) {
          profile = args[args.indexOf("--name") + 1] ?? "";
          line("https://open.feishu.cn/page/cli?user_code=sample");
        } else if (args.includes("login")) {
          line(
            JSON.stringify({
              event: "device_authorization",
              verification_uri_complete: "https://accounts.feishu.cn/activate?user_code=sample",
            }),
          );
        }
        return Promise.resolve();
      },
      run: (args) => {
        if (args.includes("list"))
          return Promise.resolve([
            { name: profile, appId: "cli_web" },
            { name: "writer", appId: "cli_writer" },
          ]);
        if (args.includes("/open-apis/authen/v1/user_info"))
          return Promise.resolve({ data: { name: "Remote", union_id: "one" } });
        if (args.includes("/open-apis/bot/v3/info"))
          return Promise.resolve({
            data: { bot: { open_id: args.includes("writer") ? "ou_writer" : "ou_web", app_name: "Web" } },
          });
        return Promise.resolve({ data: { message_id: "om_card" } });
      },
      listen: (args, channel) => {
        if (args.includes(profile) && args.includes(dm.type)) incoming = channel.event;
        channel.ready();
        return () => undefined;
      },
    };
    service = new FeishuService(bots, new LarkLetters(cli), fixture.clock);
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).identity).toBe("Remote"));
    const id = service.view(b).bots[0]?.id;
    if (!id) throw Error("Missing bot");
    service.command(b, { action: "bind", id, recipient: { kind: "joi" } });
    service.stop();
    service = new FeishuService(bots, new LarkLetters(cli), fixture.clock);
    service.reconcile();
    await vi.waitFor(() => expect(service.view(b).bots[0]?.status).toBe("ready"));
    incoming?.(dm);
    await service.tick();
    expect(letters.recent(b)).toHaveLength(1);
    expect(letters.recent(a)).toHaveLength(0);
  });

  it("J37/J40 self-service is isolated, appends only for the same identity and swaps only after successful authorization", async () => {
    service.command(b, { action: "request" });
    expect(service.view(b).connection?.stage).toBe("app");
    expect(service.view(a).connection).toBeUndefined();
    await vi.waitFor(() =>
      expect(service.view(b)).toMatchObject({ identity: "Guest", requested: false, bots: [{ name: "remote bot" }] }),
    );
    const first = service.view(b).bots[0]?.id;
    if (!first) throw Error("Missing bot");
    service.command(b, { action: "bind", id: first, recipient: { kind: "joi" } });
    authorize.mockResolvedValueOnce({ identity: "Guest", principal: "union_A", bot: await inspect("second") });
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).bots).toHaveLength(2));
    authorize.mockResolvedValueOnce({ identity: "Guest", principal: "union_B", bot: await inspect("third") });
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).connection?.stage).toBe("error"));
    expect(service.view(b).bots[0]?.recipient).toEqual({ kind: "joi" });
    authorize.mockResolvedValueOnce({ identity: "Other", principal: "union_B", bot: await inspect("third") });
    service.command(b, { action: "replace" });
    await vi.waitFor(() => expect(service.view(b).identity).toBe("Other"));
    expect(service.view(b).bots).toHaveLength(1);
    expect(events.has("remote")).toBe(false);
    expect(events.has("writer")).toBe(true);
  });
  it.each(["identity", "profile", "bot"] as const)("J37 reports a failed %s check only to the requesting key", async check => {
    authorize.mockImplementationOnce((_signal, progress) => {
      progress({ stage: "checking", check });
      return Promise.reject(new Error("private CLI output"));
    });
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).connection).toEqual({ stage: "error", reason: check }));
    expect(service.view(a).connection).toBeUndefined();
    expect(service.view(a).bots).toHaveLength(1);
  });
  it("J40 retires managed credentials on revocation without touching the owner's local profiles", async () => {
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).identity).toBe("Guest"));
    service.stop();
    service = new FeishuService(bots, transport, fixture.clock);
    letters.change(b, "revoke");
    service.reconcile(b);
    service.command(a, { action: "disconnect" });
    expect(release.mock.calls).toEqual([["remote"]]);
  });
  it.each(["cancel", "disconnect", "disabled", "stop"])(
    "J40 ignores late browser authorization after %s",
    async (action) => {
      let finish: () => void = () => undefined;
      const delay = new Promise<void>((resolve) => {
        finish = resolve;
      });
      authorize.mockImplementationOnce(async () => {
        await delay;
        return { identity: "Late", principal: "remote", bot: await inspect("remote") };
      });
      service.command(a, { action: "replace" });
      const signal = authorize.mock.calls[0]?.[0];
      if (action === "disabled") service.reconcile(a);
      else if (action === "stop") service.stop();
      else service.command(a, { action: action === "disconnect" ? "disconnect" : "cancel" });
      finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(signal?.aborted).toBe(true);
      expect(service.view(a).identity).toBe(action === "disconnect" ? undefined : "writer team");
    },
  );
  it("J37/J40 exposes only granted bot names and supports independent profiles and multiple bots", async () => {
    service.command(b, { action: "request" });
    expect(service.view(b)).toMatchObject({ requested: true, bots: [] });
    await expect(service.approve(b, "collision", ["writer"])).rejects.toThrow();
    expect(() => service.command(b, { action: "bind", id: bot, recipient: { kind: "joi" } })).toThrow();
    await bind(b, "another");
    await service.approve(a, "editorial", ["writer", "team"]);
    expect(service.view(a).bots).toHaveLength(2);
    expect(service.view(b).bots).toHaveLength(1);
    expect(JSON.stringify(service.view(a))).not.toContain("cli_writer");
    expect(JSON.stringify(service.view(a))).not.toContain("ou_writer");
    await receive(dm, "another");
    await receive(dm);
    expect(letters.recent(b)).toHaveLength(1);
    expect(letters.recent(a)).toHaveLength(1);
    expect(letters.recent(b)[0]?.id).not.toBe(letters.recent(a)[0]?.id);
  });
  it("J40 ignores late profile verification after cancellation or a newer grant for the same key", async () => {
    let finish: () => void = () => undefined;
    const delay = new Promise<void>((resolve) => {
      finish = resolve;
    });
    inspect.mockImplementationOnce(async (profile) => {
      await delay;
      return { profile, app: "cli_team", openId: "ou_team", name: "team bot" };
    });
    const grant = service.approve(a, "Late", ["team"]);
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledWith("team"));
    service.command(a, { action: "disconnect" });
    await bind(b, "another");
    finish();
    await expect(grant).rejects.toMatchObject({ code: "letter_binding_conflict" });
    expect(service.view(a).bots).toHaveLength(0);
    expect(service.view(b).bots).toHaveLength(1);
    await bind(a, "writer");
    expect(service.view(a).identity).toBe("writer team");
  });
  it("J38 only handles human direct messages and structured group mentions, deduplicated across restarts", async () => {
    const group = { ...dm, chat_type: "group", content: "@writer bot Check status" };
    for (const data of [
      group,
      { ...group, mentions: [{ id: "ou_other" }] },
      { ...dm, sender_type: "bot" },
      { ...dm, sender_id: "ou_writer" },
    ])
      await receive(data);
    expect(letters.recent(a)).toEqual([]);
    const hit = { ...group, mentions: [{ id: "ou_writer", key: "@_user_1", name: "writer bot" }] };
    await receive(hit);
    await receive({ ...hit, event_id: "replay" });
    const id = letters.recent(a)[0]?.id ?? "";
    expect(letters.read(a, id)).toMatchObject({ body: "Check status", source: "feishu", sourceBot: "writer bot" });
    expect(deliver).toHaveBeenCalledTimes(1);
    service.stop();
    service = new FeishuService(bots, transport, fixture.clock);
    await service.tick();
    await receive(hit);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(letters.recent(a)).toHaveLength(1);
    hydrate.mockResolvedValueOnce([{ id: "ou_writer", name: "writer bot", key: "@_user_1" }]);
    await receive({ ...group, message_id: "om_next" });
    expect(letters.recent(a)).toHaveLength(2);
  });
  it("J39 replies in the original chat and updates the original card, without accepting another request", async () => {
    await receive(dm);
    const initial = deliver.mock.calls[0]?.[0];
    if (!initial) throw Error("Missing delivery");
    expect(initial).toMatchObject({ origin: "om_source", state: "queued", bot: { profile: "writer" } });
    const id = letters.recent(a)[0]?.id ?? "";
    new SqliteMailbox(fixture.database).answer(id, "Public result", fixture.clock.now().toISOString());
    await service.tick();
    expect(deliver.mock.calls[1]?.[0]).toMatchObject({ cardId: "om_card", state: "replied", expanded: false });
    const click = {
      type: "card.action.trigger",
      operator_id: "ou_author",
      chat_id: "oc_chat",
      message_id: "om_card",
      action_value: JSON.stringify({ action: "show", nonce: initial.nonce }),
      event_id: "evt_1",
    };
    await receive({ ...click, operator_id: "ou_bystander" });
    await receive({ ...click, chat_id: "oc_unrelated" });
    expect(deliver).toHaveBeenCalledTimes(2);
    await receive(click);
    await receive(click);
    expect(deliver).toHaveBeenCalledTimes(3);
    expect(deliver.mock.calls[2]?.[0]).toMatchObject({ cardId: "om_card", expanded: true, reply: "Public result" });
    expect(letters.recent(a)).toHaveLength(1);
  });
  it("J39 records the sending attempt before I/O and recovers the original binding after an interruption", async () => {
    const connection = events.get("writer");
    if (!connection) throw Error("No connection");
    await connection.receive(dm);
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    deliver.mockImplementationOnce(async () => {
      await blocked;
      return "om_early";
    });
    const work = service.tick();
    service.stop();
    release();
    await work;
    service = new FeishuService(bots, transport, fixture.clock);
    await service.tick();
    expect(deliver.mock.calls[1]?.[0]).toMatchObject({ attemptAt: fixture.clock.now().toISOString(), chat: dm.chat_id });
    expect(letters.recent(a)).toHaveLength(1);
  });
  it("J38 scopes the message ID by tenant and preserves a quoted group mention in the actual body", async () => {
    const mention = { id: "ou_writer", key: "@_user_1", name: "writer bot" };
    await receive({
      ...dm,
      tenant_key: "south",
      chat_type: "group",
      mentions: [mention],
      content: "@_user_1 @writer bot 确认发布时间",
    });
    await receive({ ...dm, tenant_key: "north" });
    const recent = letters.recent(a);
    expect(recent).toHaveLength(2);
    expect(recent.map((item) => item.subject)).toContain("@writer bot 确认发布时间");
    expect(JSON.stringify(recent)).not.toContain("south");
  });
  it("J38 acknowledges a removed target once in the source chat and keeps the bot available for retargeting", async () => {
    const { workbenchId: id } = await fixture.workbenchRegistry.create({
      name: "Editorial",
      personaSummary: "summary",
      projectLabel: "project",
      scopeSummary: "scope",
    });
    service.command(a, { action: "bind", id: bot, recipient: { kind: "group", id } });
    fixture.database.transaction((db) =>
      db.prepare("UPDATE workbenches SET status='ARCHIVED' WHERE workbench_id=?").run(id),
    );
    await receive(dm);
    await receive(dm);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]?.[0]).toMatchObject({ origin: dm.message_id, state: "unavailable", textOnly: true });
    expect(letters.recent(a)).toHaveLength(0);
    expect(service.view(a).bots[0]?.status).toBe("ready");
    service.command(a, { action: "bind", id: bot, recipient: { kind: "joi" } });
    await receive({ ...dm, message_id: "om_new" });
    expect(letters.recent(a)).toHaveLength(1);
  });
  it("J38 keeps similarly named mentions and ignores unrelated malformed card actions without dropping the listener", async () => {
    await receive({
      ...dm,
      chat_type: "group",
      mentions: [{ id: "ou_writer", key: "@_user_1", name: "writer bot" }],
      content: "@_user_12 请确认 @_user_1",
    });
    expect(letters.recent(a)[0]?.subject).toBe("@_user_12 请确认");
    await receive({ ...dm, type: "card.action.trigger", action_value: "not json" });
    expect(service.view(a).bots[0]?.status).toBe("ready");
  });
  it("J40 invalidates open consumers and pending deliveries on disconnect, rebind and key revocation", async () => {
    deliver.mockRejectedValueOnce(new Error("offline"));
    await receive(dm);
    const connection = events.get("writer");
    if (!connection) throw Error("Missing consumer");
    service.command(a, { action: "disconnect" });
    await connection.receive({ ...dm, message_id: "om_late" });
    fixture.clock.advance(120000);
    await service.tick();
    expect(letters.recent(a)).toHaveLength(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    await bind(b, "writer");
    await receive(dm);
    expect(letters.recent(b)).toHaveLength(0);
    letters.change(b, "revoke");
    await service.tick();
    expect(events.has("writer")).toBe(false);
  });
});
