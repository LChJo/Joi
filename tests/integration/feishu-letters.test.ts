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
  const forwarded = vi.fn<FeishuTransport["forwarded"]>();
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
    forwarded,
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
    forwarded.mockReset().mockResolvedValue("发言人 1：版本是多少？\n发言人 2：2.0.19");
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

  it("J37 reauthorizes the same bot without replacing its binding, other recipients or pending deliveries", async () => {
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).bots).toHaveLength(1));
    const first = service.view(b).bots[0];
    if (!first) throw Error("Missing bot");
    service.command(b, { action: "bind", id: first.id, recipient: { kind: "joi" } });
    const original = bots.active().find((entry) => entry.keyId === b);
    if (!original) throw Error("Missing binding");
    authorize.mockResolvedValueOnce({
      identity: "Guest",
      principal: "union_A",
      bot: { ...(await inspect("remote")), profile: "duplicate" },
    });
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).connection).toBeUndefined());
    expect(service.view(b).bots).toEqual([expect.objectContaining({ id: first.id, recipient: { kind: "joi" } })]);
    expect(bots.active().find((entry) => entry.keyId === b)?.binding).toBe(original.binding);
    expect(events.has("writer")).toBe(true);
    expect(bots.profileUse(original.app, original.profile)).toBe("app");
    expect(bots.profileUse(original.app, "duplicate")).toBe("profile");
    expect(bots.profileUse("cli_unassigned", "unused")).toBe("unused");
    expect(events.has("duplicate")).toBe(true);
    expect(events.has("remote")).toBe(false);
    expect(release).toHaveBeenCalledWith("remote");
    await receive(dm, "duplicate");
    expect(deliver).toHaveBeenCalledOnce();
  });

  it("J40 rejects the same app on another key without disturbing its owner", async () => {
    authorize.mockResolvedValueOnce({
      identity: "Guest",
      principal: "union_A",
      bot: { ...(await inspect("writer")), profile: "copy" },
    });
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).connection).toMatchObject({ stage: "error", reason: "conflict" }));
    expect(service.view(b).bots).toHaveLength(0);
    expect(service.view(a).bots[0]?.id).toBe(bot);
    expect(events.has("writer")).toBe(true);
    expect(release).not.toHaveBeenCalledWith("writer");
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

  it("J37 rechecks only the owner's bot without reconnecting or retrying a pending delivery", async () => {
    service.stop();
    const check = vi.fn().mockResolvedValueOnce({ published: true, cards: false })
      .mockResolvedValue({ published: true, cards: true });
    service = new FeishuService(bots, { ...transport, check }, fixture.clock);
    service.reconcile();
    const connection = events.get("writer");
    deliver.mockRejectedValueOnce(new Error("offline"));
    await receive(dm);
    expect(service.view(a).bots[0]).toMatchObject({ pendingRetry: true, checks: { cards: false } });
    expect(() => service.command(b, { action: "recheck", id: bot })).toThrow();
    expect(check).toHaveBeenCalledOnce();
    service.command(a, { action: "recheck", id: bot });
    await service.tick();
    expect(service.view(a).bots[0]).toMatchObject({ pendingRetry: true, checks: { cards: true } });
    expect(check).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledOnce();
    expect(events.get("writer")).toBe(connection);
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
  it("J37 ignores a late negative check when the card listener recovers without replacing the binding", async () => {
    service.stop();
    const original = bots.active()[0];
    let finish: () => void = () => undefined;
    const pending = new Promise<{ cardEvent: boolean }>((resolve) => {
      finish = () => resolve({ cardEvent: false });
    });
    const check = vi
      .fn<NonNullable<FeishuTransport["check"]>>()
      .mockReturnValueOnce(pending)
      .mockResolvedValue({ published: true, cardEvent: true });
    service = new FeishuService(bots, { ...transport, check }, fixture.clock);
    service.reconcile();
    const connection = events.get("writer");
    if (!connection) throw Error("Missing listener");
    connection.status("text");
    connection.status("ready");
    finish();
    await vi.waitFor(() => {
      expect(service.view(a).bots[0]).toMatchObject({ status: "ready", checks: { cardEvent: true } });
    });
    expect(events.get("writer")).toBe(connection);
    expect(bots.active()[0]).toEqual(original);
    expect(release).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledTimes(2);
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
        if (args.some((arg) => arg.endsWith("/app_versions")))
          return Promise.resolve({
            data: {
              items: [
                {
                  status: 1,
                  publish_time: "1",
                  event_infos: [{ event_type: dm.type }],
                },
              ],
            },
          });
        if (args.some((arg) => arg.startsWith("/open-apis/application/v6/applications/")))
          return Promise.resolve({
            data: {
              app: {
                callback_info: {
                  subscribed_callbacks: args.includes(profile) ? ["card.action.trigger"] : [],
                },
              },
            },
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
    await vi.waitFor(() => {
      expect(service.view(b).bots[0]).toMatchObject({ status: "ready", checks: { messages: true, cardEvent: true } });
      expect(service.view(a).bots[0]?.checks).toMatchObject({ messages: true, cardEvent: false });
    });
    incoming?.(dm);
    await service.tick();
    expect(letters.recent(b)).toHaveLength(1);
    expect(letters.recent(a)).toHaveLength(0);
  });

  it("J37/J40 adds a separately authorized bot for a group without interrupting Joi or another key", async () => {
    const { workbenchId } = await fixture.workbenchRegistry.create({
      name: "Editorial",
      personaSummary: "summary",
      projectLabel: "project",
      scopeSummary: "scope",
    });
    const target = { kind: "group", id: workbenchId } as const;
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).bots[0]?.authorizedBy).toBe("Guest"));
    const first = service.view(b).bots[0]?.id;
    if (!first) throw Error("Missing Joi bot");
    service.command(b, { action: "bind", id: first, recipient: { kind: "joi" } });
    const before = events.get("remote");
    const binding = bots.active().find((item) => item.id === first)?.binding;
    authorize.mockResolvedValueOnce({ identity: "Editor", principal: "union_B", bot: await inspect("news") });
    service.command(b, { action: "request", recipient: target });
    await vi.waitFor(() => expect(service.view(b).connection?.stage).toBe("confirm"));
    const pending = service.view(b);
    const second = pending.bots[1]?.id;
    if (!second) throw Error("Missing group bot");
    expect(pending.connection).toEqual({ stage: "confirm", id: second });
    expect(pending.setupRecipient).toEqual(target);
    expect(pending.identity).toBeUndefined();
    expect(pending.bots[1]).toMatchObject({ status: "available", authorizedBy: "Editor" });
    expect(JSON.stringify(pending)).not.toMatch(/union_B|cli_news|ou_news/);
    expect(events.has("news")).toBe(false);
    expect(events.get("remote")).toBe(before);
    expect(service.view(a).setupRecipient).toBeUndefined();
    expect(() => service.command(a, { action: "remove", id: second })).toThrow();
    service.command(b, { action: "bind", id: second, recipient: target });
    expect(service.view(b).connection).toBeUndefined();
    expect(bots.active().find((item) => item.id === first)?.binding).toBe(binding);
    await receive(dm, "remote");
    await receive({ ...dm, message_id: "om_group" }, "news");
    expect(letters.recent(b).map((mail) => mail.recipient)).toEqual(expect.arrayContaining([{ kind: "joi" }, target]));
    service.stop();
    service = new FeishuService(bots, transport, fixture.clock);
    service.reconcile();
    expect(service.view(b).bots.map((item) => item.authorizedBy)).toEqual(["Guest", "Editor"]);
    const late = events.get("remote");
    const other = events.get("news");
    service.command(b, { action: "remove", id: first });
    expect(release.mock.calls).toEqual([["remote"]]);
    expect(service.view(b).identity).toBe("Editor");
    expect(events.get("news")).toBe(other);
    expect(events.has("writer")).toBe(true);
    await late?.receive({ ...dm, message_id: "om_late" });
    expect(letters.recent(b)).toHaveLength(2);
    service.command(b, { action: "remove", id: second });
    expect(service.view(b)).toEqual({ bots: [], requested: false });
  });
  it.each(["joi", "group"])("J37 reserves one %s route per writer and only replaces the expected bot", async (kind) => {
    const { workbenchId } = await fixture.workbenchRegistry.create({
      name: "Editorial",
      personaSummary: "summary",
      projectLabel: "project",
      scopeSummary: "scope",
    });
    const recipient = kind === "joi" ? ({ kind: "joi" } as const) : ({ kind: "group", id: workbenchId } as const);
    await service.approve(a, "Team", ["writer", "team"]);
    service.command(a, { action: "bind", id: bot, recipient });
    const other = await bind(b, "another");
    service.command(b, { action: "bind", id: other, recipient });
    const next = service.view(a).bots.find((entry) => !entry.recipient)?.id;
    if (!next) throw Error("No available bot");
    const original = events.get("writer");
    const independent = events.get("another");
    const swap = { action: "bind", recipient, id: next, expectedRecipient: null } as const;
    expect(() => service.command(a, swap)).toThrow();
    expect(() => service.command(a, { ...swap, replaceId: other })).toThrow();
    expect(events.get("writer")).toBe(original);
    expect(events.get("another")).toBe(independent);
    service.command(a, { ...swap, replaceId: bot });
    expect(events.has("writer")).toBe(false);
    expect(events.has("team")).toBe(true);
    expect(events.get("another")).toBe(independent);
    expect(service.view(a).bots.filter((entry) => entry.recipient)).toMatchObject([{ id: next, recipient }]);
    expect(service.view(a).bots.find((entry) => entry.id === bot)?.recipient).toBeUndefined();
    expect(() => service.command(a, { ...swap, id: bot, replaceId: other })).toThrow();
    expect(() =>
      service.command(a, { ...swap, recipient: kind === "joi" ? { kind: "group", id: workbenchId } : { kind: "joi" } }),
    ).toThrow();
    await original?.receive({ ...dm, message_id: "om_old" });
    expect(letters.recent(a)).toHaveLength(0);
    expect(release).not.toHaveBeenCalled();
  });
  it("J37 preserves the target on resume and offers a previously authorized bot after cancellation", async () => {
    const recipient = { kind: "joi" } as const;
    authorize.mockImplementationOnce((_signal, _progress, setup) => {
      setup?.created("remote");
      return Promise.reject(new Error("authorization failed"));
    });
    service.command(b, { action: "request", recipient });
    await vi.waitFor(() => expect(service.view(b).connection?.stage).toBe("error"));
    service.command(b, { action: "request" });
    await vi.waitFor(() => expect(service.view(b).connection?.stage).toBe("confirm"));
    expect(service.view(b).setupRecipient).toEqual(recipient);
    service.command(b, { action: "cancel" });
    expect(service.view(b).connection).toBeUndefined();
    expect(service.view(b).bots[0]).toMatchObject({ authorizedBy: "Guest", status: "available" });
    expect(release).not.toHaveBeenCalled();
  });
  it("J37 adds a web bot alongside a desktop grant and never retires the local profile", async () => {
    service.command(a, { action: "request", recipient: { kind: "joi" } });
    await vi.waitFor(() => expect(service.view(a).bots).toHaveLength(2));
    expect(bots.managedProfiles()).toEqual(["remote"]);
    expect(bots.accounts()[0]?.profiles).toEqual(["writer"]);
    service.command(a, { action: "disconnect" });
    expect(release.mock.calls).toEqual([["remote"]]);
  });
  it("J37/J40 different people may add distinct apps, but cannot take over an existing bot", async () => {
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
    authorize.mockResolvedValueOnce({ identity: "Guest", principal: "union_B", bot: await inspect("remote") });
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
  const bundle = { ...dm, message_type: "merge_forward", content: "[Merged forward]", create_time: "1800000000000" };
  const note = { ...dm, message_id: "om_note", content: "分析恢复方案", create_time: "1800000000100" };
  it.each([false, true])("J38 pairs a forwarded topic and its quoted instruction once, reversed=%s", async reverse => {
    const quote = { ...note, reply_to: bundle.message_id, root_id: bundle.message_id, thread_id: "omt_new" };
    await receive(reverse ? quote : bundle);
    expect(letters.recent(a)).toHaveLength(0);
    service.stop();
    service = new FeishuService(bots, transport, fixture.clock);
    await service.tick();
    await receive(reverse ? bundle : quote);
    await receive(bundle);
    await receive(quote);
    fixture.clock.advance(10000);
    await service.tick();
    expect(letters.recent(a)).toHaveLength(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]?.[0]).toMatchObject({ origin: note.message_id, inThread: true });
    expect(forwarded).toHaveBeenCalledTimes(1);
    const requests = checkConversation();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toMatch(/^分析恢复方案.*版本是多少？.*2\.0\.19/su);
    expect(requests[0]?.body).not.toContain("[Merged forward]");
    await receive({ ...dm, message_id: "om_follow", reply_to: bundle.message_id, thread_id: "omt_new", create_time: "1800000010100" });
    expect(checkConversation().find(r => r.body === dm.content)?.conversation?.[0]).toMatchObject({
      input: requests[0]?.body, relation: "parent",
    });
  });
  it("J38 only attaches one immediate unquoted note from the same sender and conversation", async () => {
    await receive(bundle);
    for (const [i, extra] of [
      { sender_id: "ou_other" }, { chat_id: "oc_other" }, { tenant_key: "elsewhere" },
      { thread_id: "omt_other" }, { reply_to: "om_unrelated" },
    ].entries()) await receive({ ...note, message_id: "om_" + String(i), content: "other", ...extra });
    await receive(note);
    await receive({ ...note, message_id: "om_next", content: "another" });
    fixture.clock.advance(10000);
    await service.tick();
    const requests = checkConversation();
    expect(requests.filter(r => r.body === "other")).toHaveLength(5);
    expect(requests.filter(r => r.body === "another")).toHaveLength(1);
    expect(requests.filter(r => r.body.includes("2.0.19")).map(r => r.body)).toEqual([expect.stringContaining(note.content)]);
    expect(requests).toHaveLength(7);
  });
  it("J38 resolves a standalone forward, leaves a late instruction separate and keeps text on lookup failure", async () => {
    await receive(bundle);
    await receive({ ...note, create_time: "1800000010000" });
    fixture.clock.advance(10000);
    await service.tick();
    expect(letters.recent(a)).toHaveLength(2);
    forwarded.mockRejectedValueOnce(Error("unavailable"));
    await receive({ ...bundle, message_id: "om_missing" });
    await receive({ ...note, message_id: "om_last", content: "check", parent_id: "om_missing" });
    const bodies = checkConversation().map(r => r.body);
    expect(bodies).toContain(note.content);
    expect(bodies).toContainEqual(expect.stringContaining("2.0.19"));
    expect(bodies).toContainEqual(expect.stringMatching(/^check.*未能读取/su));
    expect(bodies.join("")).not.toContain("[Merged forward]");
  });
  it("J38 uses the same Feishu timestamp second for adjacency and requires a direct reference across a boundary", async () => {
    await receive({ ...bundle, create_time: "1800000000999" });
    await receive({ ...note, create_time: "1800000001000" });
    await receive({ ...note, message_id: "om_missing_time", create_time: undefined, content: "No timestamp" });
    await receive({ ...note, message_id: "om_attached", reply_to: bundle.message_id, create_time: "1800000001001", content: "Attached" });
    fixture.clock.advance(10000);
    await service.tick();
    const bodies = checkConversation().map(r => r.body);
    expect(bodies).toContain(note.content);
    expect(bodies).toContain("No timestamp");
    expect(bodies.filter(body => body.includes("2.0.19"))).toEqual([expect.stringMatching(/^Attached/u)]);
  });
  it("J38 requires a real bot mention before reading a group forward", async () => {
    const group = { ...bundle, chat_type: "group" };
    await receive(group);
    await receive({ ...note, chat_type: "group", reply_to: group.message_id });
    fixture.clock.advance(10000);
    await service.tick();
    expect(forwarded).not.toHaveBeenCalled();
    expect(letters.recent(a)).toHaveLength(0);
    await receive({ ...group, message_id: "om_group" });
    await receive({
      ...note, chat_type: "group", reply_to: "om_group", content: "@_user_1 总结",
      mentions: [{ key: "@_user_1", id: "ou_writer", name: "writer bot" }],
    });
    expect(checkConversation().map(r => r.body)).toEqual([expect.stringMatching(/^总结.*2\.0\.19/su)]);
    expect(forwarded).toHaveBeenCalledTimes(1);
  });
  it("J38 never combines a later reply even if it explicitly references the pending forward", async () => {
    await receive(bundle);
    await receive({ ...note, reply_to: bundle.message_id, create_time: "1800000001000" });
    fixture.clock.advance(10000);
    await service.tick();
    const requests = checkConversation();
    expect(requests).toHaveLength(2);
    expect(requests.find(r => r.body === note.content)?.conversation?.[0]?.input).toContain("2.0.19");
  });
  it("J40 prevents a late forward lookup or replay from following a changed binding", async () => {
    let finish!: (value: string) => void;
    forwarded.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await receive(bundle);
    await events.get("writer")?.receive({ ...note, reply_to: bundle.message_id });
    const reading = service.tick();
    await service.tick();
    expect(forwarded).toHaveBeenCalledTimes(1);
    service.command(a, { action: "unbind", id: bot });
    service.command(a, { action: "bind", id: bot, recipient: { kind: "joi" } });
    finish("late");
    await reading;
    await receive(bundle);
    await receive(note);
    fixture.clock.advance(10000);
    await service.tick();
    expect(letters.recent(a)).toHaveLength(0);
    expect(deliver).not.toHaveBeenCalled();
  });
  function checkConversation() {
    fixture.clock.advance(33000);
    return new SqliteMailbox(fixture.database).check("joi", fixture.clock.now().toISOString())?.requests ?? [];
  }

  it("J38a carries only the same writer's public turns through a restart, without modifying the next message", async () => {
    await receive(dm);
    const first = letters.recent(a)[0]?.id ?? "";
    new SqliteMailbox(fixture.database).answer(first, "Draft greeting [example]", fixture.clock.now().toISOString());
    await service.tick();
    service.stop();
    service = new FeishuService(bots, transport, fixture.clock);
    await service.tick();
    await bind(b, "team");
    await receive({ ...dm, message_id: "om_other", sender_id: "ou_other", content: "Private" });
    await receive({ ...dm, message_id: "om_room", chat_id: "oc_room", content: "Another room" });
    await receive({ ...dm, message_id: "om_tenant", tenant_key: "other_tenant", content: "Another tenant" });
    await receive({ ...dm, message_id: "om_team", content: "Another writer" }, "team");
    const follow = { ...dm, message_id: "om_follow", content: "Send it to the group?" };
    await receive(follow);
    await receive(follow);
    await receive({ ...dm, message_id: "om_concurrent", content: "Keep it short" });
    const requests = checkConversation();
    const previous = { input: dm.content, reply: "Draft greeting [example]" };
    const next = requests.find(r => r.body === follow.content);
    expect(next?.conversation).toEqual([previous]);
    expect(requests.find(r => r.body === "Keep it short")?.conversation).toEqual([
      previous, { input: follow.content, pending: true },
    ]);
    expect(requests.filter(r => r.body.startsWith("Another") || r.body === "Private").some(r => r.conversation)).toBe(false);
    expect(letters.read(a, next?.id ?? "")).toMatchObject({ body: follow.content, subject: follow.content });
    expect(letters.recent(a).filter(r => r.subject === follow.content)).toHaveLength(1);
  });

  it("J38a resolves a reply card and a topic root ahead of unrelated mail, never borrowing other threads or users", async () => {
    deliver.mockImplementation(item => Promise.resolve("card_" + item.origin));
    const group = { ...dm, chat_type: "group", mentions: [{ id: "ou_writer", name: "writer bot", key: "@_user_1" }] };
    const say = (name: string, extra = {}) => receive({ ...group, message_id: name, content: "@_user_1 " + name, ...extra });
    await say("original");
    await say("later");
    await say("other_thread", { thread_id: "thread_b" });
    await say("quoted", { parent_id: "card_original", root_id: "original", thread_id: "thread_a" });
    await say("next", { parent_id: "quoted", root_id: "original", thread_id: "thread_a" });
    await say("someone", { sender_id: "ou_stranger", thread_id: "thread_a" });
    await say("explicit", { parent_id: "card_original" });
    await say("missing", { parent_id: "om_unknown" });
    await say("different", { thread_id: "thread_c" });
    const requests = checkConversation();
    const prior = (name: string) => requests.find(r => r.body === name)?.conversation;
    expect(prior("quoted")).toEqual([{ input: "original", pending: true, relation: "parent" }]);
    expect(prior("next")).toEqual([
      { input: "original", pending: true, relation: "root" },
      { input: "quoted", pending: true, relation: "parent" },
    ]);
    expect(prior("explicit")).toEqual(prior("quoted"));
    for (const name of ["someone", "missing", "different", "other_thread"]) expect(prior(name)).toBeUndefined();
  });

  it("J38a follows lark-cli reply_to back to an older card outside the ordinary context window", async () => {
    deliver.mockImplementation(item => Promise.resolve("card_" + item.origin));
    const say = (content: string, extra = {}) => receive({ ...dm, content, message_id: "om_" + content, ...extra });
    await say("intro");
    const first = letters.recent(a)[0]?.id ?? "";
    new SqliteMailbox(fixture.database).answer(first, "Welcome, everyone!", fixture.clock.now().toISOString());
    for (let n = 1; n <= 8; n++) await say("follow" + String(n));
    await say("quote", { reply_to: "card_om_intro" });
    await say("two", { root_id: "om_intro", reply_to: "om_follow1" });
    await say("missing", { reply_to: "unknown" });
    const requests = checkConversation();
    const prior = (name: string) => requests.find(r => r.body === name)?.conversation;
    expect(prior("follow8")?.map(turn => turn.input)).toEqual(["follow2", "follow3", "follow4", "follow5", "follow6", "follow7"]);
    expect(prior("quote")).toEqual([{ input: "intro", reply: "Welcome, everyone!", relation: "parent" }]);
    expect(prior("two")).toEqual([
      { input: "intro", reply: "Welcome, everyone!", relation: "root" },
      { input: "follow1", pending: true, relation: "parent" },
    ]);
    expect(prior("missing")).toBeUndefined();
  });

  it("J38a does not guess a reply when an old card reference is ambiguous", async () => {
    for (const name of ["one", "two"]) await receive({ ...dm, message_id: "om_" + name, content: name });
    await receive({ ...dm, message_id: "om_next", content: "Which?", parent_id: "om_card" });
    expect(checkConversation().find(r => r.body === "Which?")?.conversation).toBeUndefined();
  });

  it("J38a excerpts long background without truncating the new message or the draft ending", async () => {
    await receive(dm);
    const first = letters.recent(a)[0]?.id ?? "";
    const draft = "Start " + "a".repeat(30000) + " final paragraph.";
    new SqliteMailbox(fixture.database).answer(first, draft, fixture.clock.now().toISOString());
    await receive({ ...dm, message_id: "follow", content: "Use the draft." });
    const request = checkConversation().find(r => r.body === "Use the draft.");
    expect(request?.conversation?.[0]?.reply).toMatch(/^Start .*middle omitted.* final paragraph\.$/su);
    expect(JSON.stringify(request?.conversation).length).toBeLessThanOrEqual(24000);
    expect(letters.read(a, first)?.reply).toBe(draft);
  });

  it("J38a respects event order and resets context when a bot is unbound and bound again", async () => {
    await receive({ ...dm, message_id: "om_3", content: "Third", create_time: "1800000000003" });
    await receive({ ...dm, message_id: "om_1", content: "First", create_time: "1800000000001" });
    await receive({ ...dm, message_id: "om_2", content: "Second", create_time: "1800000000002" });
    service.command(a, { action: "unbind", id: bot });
    service.command(a, { action: "bind", id: bot, recipient: { kind: "joi" } });
    await service.tick();
    await receive({ ...dm, message_id: "om_4", content: "After", create_time: "1800000000004" });
    const batch = checkConversation();
    const prior = (name: string) => batch.find(r => r.body === name)?.conversation?.map(r => r.input);
    expect(prior("First")).toBeUndefined();
    expect(prior("Second")).toEqual(["First"]);
    expect(prior("Third")).toEqual(["First", "Second"]);
    expect(prior("After")).toBeUndefined();
  });

  it("J39 opens a reply that is ready before acknowledgment and keeps it open on retry", async () => {
    const connection = events.get("writer");
    if (!connection) throw Error("No connection");
    await connection.receive(dm);
    const id = letters.recent(a)[0]?.id ?? "";
    new SqliteMailbox(fixture.database).answer(id, "**Ready**", fixture.clock.now().toISOString());
    deliver.mockRejectedValueOnce(new Error("offline"));
    await service.tick();
    fixture.clock.advance(15001);
    await service.tick();
    expect(deliver).toHaveBeenCalledTimes(2);
    for (const [attempt] of deliver.mock.calls) {
      expect(attempt).toMatchObject({ origin: "om_source", state: "replied", expanded: true, reply: "**Ready**" });
      expect(attempt.nonce).toBe(deliver.mock.calls[0]?.[0].nonce);
    }
    expect(letters.recent(a)).toHaveLength(1);
  });
  it("J39 replies in the original chat and updates the original card, without accepting another request", async () => {
    await receive(dm);
    const initial = deliver.mock.calls[0]?.[0];
    if (!initial) throw Error("Missing delivery");
    expect(initial).toMatchObject({ origin: "om_source", state: "queued", bot: { profile: "writer" } });
    const id = letters.recent(a)[0]?.id ?? "";
    new SqliteMailbox(fixture.database).answer(id, "Public result", fixture.clock.now().toISOString());
    await service.tick();
    expect(deliver.mock.calls[1]?.[0]).toMatchObject({ cardId: "om_card", state: "replied", expanded: true });
    const click = (action: string, event: string, page?: number) => ({
      type: "card.action.trigger",
      operator_id: "ou_author",
      chat_id: "oc_chat",
      message_id: "om_card",
      action_value: JSON.stringify({ action, nonce: initial.nonce, page }),
      event_id: event,
    });
    await receive(click("refresh", "evt_0"));
    expect(deliver.mock.calls.at(-1)?.[0]).toMatchObject({ cardId: "om_card", expanded: true });
    const hide = click("hide", "evt_1");
    await receive({ ...hide, operator_id: "ou_bystander" });
    await receive({ ...hide, chat_id: "oc_unrelated" });
    expect(deliver).toHaveBeenCalledTimes(3);
    await receive(hide);
    await receive(hide);
    expect(deliver).toHaveBeenCalledTimes(4);
    expect(deliver.mock.calls.at(-1)?.[0]).toMatchObject({ cardId: "om_card", expanded: false });
    service.stop();
    service = new FeishuService(bots, transport, fixture.clock);
    await service.tick();
    expect(deliver).toHaveBeenCalledTimes(4);
    await receive(click("refresh", "evt_2"));
    expect(deliver.mock.calls.at(-1)?.[0]).toMatchObject({ expanded: false });
    await receive(click("show", "evt_3"));
    expect(deliver.mock.calls.at(-1)?.[0]).toMatchObject({ expanded: true, page: 0, reply: "Public result" });
    await receive(click("page", "evt_4", 1));
    await receive(click("refresh", "evt_5"));
    expect(deliver.mock.calls.at(-1)?.[0]).toMatchObject({ cardId: "om_card", expanded: true, page: 1 });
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
