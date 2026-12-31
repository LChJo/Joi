import { LarkLetters, type CliRunner } from "../../src/main/infrastructure/remote/lark-letters.js";
import type { FeishuDelivery } from "../../src/main/application/ports/feishu.js";

describe("J38–J40 lark-cli binding", () => {
  const bot = {
    id: "bot",
    keyId: "key",
    binding: "binding",
    name: "Assistant",
    app: "cli_one",
    profile: "profile-A",
    openId: "ou_one",
    target: "joi",
  };
  const item: FeishuDelivery = {
    bot,
    nonce: "b53442be-b613-4b1e-9517-df50cc8a251a",
    origin: "om_1",
    inThread: true,
    state: "queued",
    subject: "Check weekly report",
    recipient: "Joi",
    version: 0,
    expanded: false,
    textOnly: false,
  };
  const run = vi.fn<CliRunner["run"]>();
  const listen = vi.fn<CliRunner["listen"]>();
  const interact = vi.fn<CliRunner["interact"]>();
  const transport = new LarkLetters({ run, listen, interact });
  const letter = { ...item, chat: "oc_chat", inThread: false, subject: "hi", receipt: "M-example" };
  const lastMessage = () => {
    const [args, data] = run.mock.calls.at(-1) ?? [];
    if (!args || !data) throw Error("Missing Feishu message");
    const payload = JSON.parse(data) as { content: string; uuid?: string };
    return { args, payload, content: JSON.parse(payload.content) as unknown };
  };
  beforeEach(() => {
    listen.mockReset().mockReturnValue(() => undefined);
    run.mockReset().mockImplementation((args) => {
      if (args.includes("list")) return Promise.resolve([{ name: bot.profile, appId: bot.app }]);
      if (args.includes("/open-apis/bot/v3/info"))
        return Promise.resolve({ ok: true, data: { bot: { open_id: bot.openId, app_name: bot.name } } });
      return Promise.resolve({ ok: true, data: { message_id: "om_2" } });
    });
  });

  it("J38 reads only the requested forward's children, including rich text and nested replies", async () => {
    const child = (id: string, type: string, content: unknown, parent = "om_1") => ({
      message_id: id, upper_message_id: parent, msg_type: type, body: { content: JSON.stringify(content) },
      sender: { id: "ou_" + id },
    });
    run.mockResolvedValueOnce([{ name: bot.profile, appId: bot.app }])
      .mockResolvedValueOnce({ data: { bot: { open_id: bot.openId } } })
      .mockResolvedValueOnce({ data: { items: [
        { msg_type: "merge_forward", message_id: "om_1" },
        { ...child("a", "text", { text: "@_user_1 版本？" }), mentions: [{ key: "@_user_1", name: "小明" }] },
        child("b", "merge_forward", {}),
        child("c", "post", { title: "版本信息", content: [[{ tag: "text", text: "2.0.19" }, { tag: "img", image_key: "secret" }]] }, "b"),
        { ...child("d", "text", { text: "deleted" }), deleted: true },
        child("e", "text", { text: "unrelated" }, "other"),
      ] } });
    const body = await transport.forwarded(bot, "om_1", new AbortController().signal);
    expect(run.mock.calls.at(-1)?.[0]).toEqual(["--profile", bot.profile, "api", "GET", "/open-apis/im/v1/messages/om_1", "--as", "bot"]);
    expect(body).toMatch(/@小明 版本？.*版本信息.*2\.0\.19.*图片/su);
    expect(body).not.toMatch(/secret|deleted|unrelated|ou_|Merged forward/u);
  });
  it("J37 exposes only the two official verification URLs and pins subsequent commands to a fresh bot", async () => {
    const notify = vi.fn<(state: unknown) => void>();
    let profile = "";
    interact.mockImplementation((args, signal, line) => {
      signal.throwIfAborted();
      if (args.includes("init")) {
        profile = args[args.indexOf("--name") + 1] ?? "";
        line("https://open.feishu.cn.evil.example/page/cli?user_code=no");
        line("  https://open.feishu.cn/page/cli?user_code=abc&lpv=1");
      } else {
        expect(args).toContain(profile);
        expect(args).toContain("--recommend");
        expect(args).not.toContain("--device-code");
        line(
          JSON.stringify({
            event: "device_authorization",
            verification_uri_complete: "https://accounts.feishu.cn/activate?user_code=xyz",
            device_code: "private",
          }),
        );
      }
      return Promise.resolve();
    });
    run.mockImplementation((args) => {
      expect(args).toContain(profile);
      if (args.includes("list")) return Promise.resolve([{ name: profile, appId: "cli_demo" }]);
      if (args.includes("/open-apis/authen/v1/user_info"))
        return Promise.resolve({ data: { union_id: "on_one", tenant_key: "tenant", name: "Lin" } });
      return Promise.resolve({ data: { bot: { open_id: "ou_demo", app_name: "Studio" } } });
    });
    const grant = await transport.authorize(new AbortController().signal, notify);
    expect(grant).toMatchObject({ identity: "Lin", bot: { profile, name: "Studio" } });
    expect(profile).toMatch(/^joi_web_/);
    expect(notify.mock.calls.map((c) => c[0])).toEqual([
      { stage: "app", url: "https://open.feishu.cn/page/cli?user_code=abc&lpv=1" },
      { stage: "user", url: "https://accounts.feishu.cn/activate?user_code=xyz" },
      { stage: "checking", check: "identity" },
      { stage: "checking", check: "profile" },
      { stage: "checking", check: "bot" },
    ]);
  });
  it("J40 detaches a temporary profile without clearing the credentials of an app still in use", async () => {
    const profile = "joi_web_" + "a".repeat(32);
    const detach = vi.fn().mockResolvedValue(undefined);
    interact.mockReset().mockResolvedValue(undefined);
    const isolated = new LarkLetters({ run, listen, interact, detach }, (app) => (app === bot.app ? "app" : "unused"));
    run.mockResolvedValueOnce([{ name: profile, appId: bot.app }]);
    isolated.release(profile);
    await vi.waitFor(() => expect(detach).toHaveBeenCalledWith(profile));
    expect(interact).not.toHaveBeenCalled();
    run.mockResolvedValueOnce([{ name: profile, appId: "cli_unused" }]);
    isolated.release(profile);
    await vi.waitFor(() => expect(interact.mock.calls[0]?.[0]).toEqual(["--profile", profile, "config", "remove"]));
    const active = new LarkLetters({ run, listen, interact, detach }, () => "profile");
    run.mockResolvedValueOnce([{ name: profile, appId: bot.app }]);
    active.release(profile);
    run.mockRejectedValueOnce(new Error("profile unavailable"));
    isolated.release(profile);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(interact).toHaveBeenCalledOnce();
    expect(detach).toHaveBeenCalledTimes(1);
  });
  it("J37 preserves basic login if the CLI cannot initiate recommended scopes", async () => {
    const profile = "joi_web_" + "b".repeat(32);
    interact.mockReset().mockImplementation((args, _signal, line) => {
      if (args.includes("--recommend")) return Promise.reject(new Error("unsupported"));
      line(
        JSON.stringify({
          event: "device_authorization",
          verification_uri_complete: "https://accounts.feishu.cn/activate?user_code=example",
        }),
      );
      return Promise.resolve();
    });
    run.mockImplementation((args) => {
      if (args.includes("list")) return Promise.resolve([{ name: profile, appId: bot.app }]);
      if (args.includes("/open-apis/authen/v1/user_info"))
        return Promise.resolve({ data: { name: "Name", open_id: "ou_user" } });
      return Promise.resolve({ data: { bot: { open_id: bot.openId } } });
    });
    const result = await transport.authorize(new AbortController().signal, vi.fn(), { profile, created: vi.fn() });
    expect(result.bot.profile).toBe(profile);
    expect(interact).toHaveBeenCalledTimes(2);
    expect(interact.mock.calls[1]?.[0]).toContain("contact:user.base:readonly");
    expect(interact.mock.calls[1]?.[0]).not.toContain("--recommend");
    expect(interact.mock.calls.flatMap(([args]) => args)).not.toContain("init");
  });
  it("J37 refuses untrusted authorization links and clears only the temporary web profile", async () => {
    const notify = vi.fn();
    interact.mockReset().mockImplementation((args, _signal, line) => {
      if (args.includes("init")) line("https://open.feishu.cn/page/cli?user_code=test");
      if (args.includes("login"))
        line(
          JSON.stringify({
            event: "device_authorization",
            verification_uri_complete: "https://accounts.feishu.cn.evil.example/login",
          }),
        );
      return Promise.resolve();
    });
    await expect(transport.authorize(new AbortController().signal, notify)).rejects.toMatchObject({
      code: "letter_profile_missing",
    });
    expect(notify).toHaveBeenCalledTimes(1);
    const first = interact.mock.calls[0]?.[0];
    expect(interact.mock.calls[2]?.[0]).toEqual(["--profile", first?.at(-1), "config", "remove"]);
    transport.release("local");
    expect(interact).toHaveBeenCalledTimes(3);
  });
  it("J37 reads the raw top-level bot without requiring application directory access", async () => {
    run.mockImplementation((args) => {
      if (args.includes("list")) return Promise.resolve([{ name: bot.profile, appId: bot.app }]);
      if (!args.includes("/open-apis/bot/v3/info")) return Promise.reject(new Error("permission denied"));
      return Promise.resolve(
        args[args.indexOf("--format") + 1] === "ndjson"
          ? { code: 0, bot: { open_id: bot.openId, app_name: bot.name } }
          : { ok: true, data: {} },
      );
    });
    expect(await transport.inspect(bot.profile)).toMatchObject({ openId: bot.openId, name: bot.name });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]?.[0]).toEqual(expect.arrayContaining(["--profile", bot.profile, "--as", "bot"]));
  });
  it("J37 checks application metadata if the bot endpoint rejects a request or returns an invalid ID", async () => {
    for (const response of [{ code: 999, bot: { open_id: "ou_ignore" } }, { bot: { open_id: "cli_app" } }]) {
      run
        .mockResolvedValueOnce([{ name: bot.profile, appId: bot.app }])
        .mockResolvedValueOnce(response)
        .mockResolvedValueOnce({ data: { app: { app_name: bot.name, bot_info: { open_id: bot.openId } } } });
      expect(await transport.inspect(bot.profile)).toMatchObject({ openId: bot.openId, name: bot.name });
    }
  });
  it("pins both consumers to the selected profile, waits for readiness and tears down both subscriptions", async () => {
    expect(await transport.profiles()).toEqual([bot.profile]);
    expect(await transport.inspect(bot.profile)).toMatchObject({ app: bot.app, name: bot.name, openId: bot.openId });
    const channel = { receive: vi.fn(), status: vi.fn() };
    const stop = transport.connect(bot, channel);
    await vi.waitFor(() => expect(listen).toHaveBeenCalledTimes(2));
    for (const call of listen.mock.calls) {
      expect(call[0]).toEqual(expect.arrayContaining(["--profile", bot.profile, "event", "consume", "--as", "bot"]));
      call[1].ready();
    }
    expect(channel.status).toHaveBeenLastCalledWith("ready");
    stop();
    expect(run.mock.calls.flatMap((call) => call[0])).not.toContain("use");
  });
  it("J37 checks tenant grants separately from user grants on the live version", async () => {
    run.mockResolvedValueOnce({
      data: {
        items: [
          { status: 0 },
          {
            status: 1,
            publish_time: "1",
            event_infos: [{ event_type: "im.message.receive_v1" }],
            scopes: [
              { scope: "im:message.p2p_msg:readonly", token_types: ["tenant"] },
              { scope: "im:message:send_as_bot", token_types: ["user"] },
            ],
          },
        ],
      },
    });
    run.mockResolvedValueOnce({
      data: { app: { callback_info: { subscribed_callbacks: ["url.preview.get", "card.action.trigger"] } } },
    });
    const checks = await transport.check(bot);
    expect(checks).toMatchObject({
      published: true,
      direct: true,
      group: false,
      send: false,
      cards: false,
      messages: true,
      cardEvent: true,
    });
    const url = new URL(checks.scopeApplyUrl ?? "");
    expect(url.origin + url.pathname).toBe("https://open.feishu.cn/page/scope-apply");
    expect([...url.searchParams]).toEqual([
      ["clientID", bot.app],
      ["scopes", "im:message.group_at_msg:readonly,im:message:send_as_bot,im:message:readonly"],
    ]);
    expect(run.mock.calls[0]?.[0]).toContain("/open-apis/application/v6/applications/cli_one/app_versions");
    expect(run.mock.calls[1]?.[0]).toEqual([
      "--profile",
      bot.profile,
      "api",
      "GET",
      "/open-apis/application/v6/applications/cli_one",
      "--params",
      JSON.stringify({ lang: "zh_cn" }),
      "--as",
      "bot",
    ]);
    run.mockRejectedValueOnce(new Error("metadata unavailable"));
    expect(await transport.check(bot)).toEqual({});
  });
  it("J37 requests only missing app scopes, respecting broader grants and separate subscriptions", async () => {
    const live = (scopes: unknown[]) => ({
      items: [{ status: 1, publish_time: "1", event_infos: [], scopes }],
    });
    const tenant = (scope: string) => ({ scope, token_types: ["tenant"] });
    const grants = ["im:message.p2p_msg:readonly", "im:message.group_msg", "im:message"].map(tenant);
    const callbacks = { app: { callback_info: { subscribed_callbacks: [] } } };
    run.mockResolvedValueOnce(live(grants)).mockResolvedValueOnce(callbacks);
    const checks = await transport.check(bot);
    expect(checks).toMatchObject({ cards: false, messages: false, cardEvent: false });
    expect(new URL(checks.scopeApplyUrl ?? "").searchParams.get("scopes")).toBe("im:message:readonly");
    run.mockResolvedValueOnce(live([...grants, tenant("im:message:readonly")])).mockResolvedValueOnce(callbacks);
    expect((await transport.check(bot)).scopeApplyUrl).toBeUndefined();
    run.mockResolvedValueOnce(live(grants)).mockRejectedValueOnce(new Error("lark_app_auth_failed"));
    expect((await transport.check(bot)).scopeApplyUrl).toBeUndefined();
    run.mockResolvedValueOnce(live([...grants, { scope: "im:message:readonly" }])).mockResolvedValueOnce(callbacks);
    expect((await transport.check(bot)).scopeApplyUrl).toBeUndefined();
  });
  it("J37 only marks card callbacks missing when the app reports a list without them", async () => {
    const live = { items: [{ status: 1, publish_time: "1", event_infos: [{ event_type: "card.action.trigger" }] }] };
    for (const subscribed_callbacks of [[], ["url.preview.get"]]) {
      run.mockResolvedValueOnce(live).mockResolvedValueOnce({ app: { callback_info: { subscribed_callbacks } } });
      expect(await transport.check(bot)).toEqual({ published: true, messages: false, cardEvent: false });
    }
    for (const response of [
      { app: {} },
      { app: { callback_info: { subscribed_callbacks: null } } },
      { app: { callback_info: { subscribed_callbacks: [{}] } } },
      { code: 999 },
    ]) {
      run.mockResolvedValueOnce(live).mockResolvedValueOnce(response);
      expect(await transport.check(bot)).toEqual({ published: true, messages: false });
    }
  });
  it("J37 keeps the verified half of a partial Feishu check without assuming other permissions", async () => {
    const live = { items: [{ status: 1, publish_time: "1", event_infos: [{ event_type: "im.message.receive_v1" }] }] };
    run.mockResolvedValueOnce(live).mockRejectedValueOnce(new Error("metadata unavailable"));
    expect(await transport.check(bot)).toEqual({ published: true, messages: true });
    run.mockRejectedValueOnce(new Error("metadata unavailable")).mockResolvedValueOnce({
      app: { callback_info: { subscribed_callbacks: ["card.action.trigger"] } },
    });
    expect(await transport.check(bot)).toEqual({ cardEvent: true });
  });
  it("J37 distinguishes rejected app authentication from unknown bot permissions", async () => {
    run.mockRejectedValueOnce(new Error("lark_app_auth_failed"));
    expect(await transport.check(bot)).toEqual({ authFailed: true });
  });
  it("J39 retries only the failed card listener and ignores stale callbacks", async () => {
    const status = vi.fn(),
      receive = vi.fn(),
      stopMessage = vi.fn();
    listen.mockReturnValueOnce(stopMessage);
    const stop = transport.connect(bot, { status, receive });
    await vi.waitFor(() => expect(listen).toHaveBeenCalledTimes(2));
    vi.useFakeTimers();
    try {
      listen.mock.calls[0]?.[1].ready();
      listen.mock.calls[1]?.[1].exit();
      expect(status).toHaveBeenLastCalledWith("text");
      await vi.advanceTimersByTimeAsync(120001);
      expect(listen).toHaveBeenCalledTimes(3);
      expect(listen.mock.calls[2]?.[0]).toContain("card.action.trigger");
      expect(stopMessage).not.toHaveBeenCalled();
      listen.mock.calls[2]?.[1].ready();
      listen.mock.calls[1]?.[1].exit();
      expect(status).toHaveBeenLastCalledWith("ready");
      listen.mock.calls[2]?.[1].exit();
      stop();
      await vi.advanceTimersByTimeAsync(120001);
      expect(listen).toHaveBeenCalledTimes(3);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
  it("J39 quotes the user's original message on both the compact acknowledgement and the final answer", async () => {
    const signal = new AbortController().signal;
    const message = { ...letter, textOnly: true };
    const ack = await transport.deliver(message, signal);
    const first = lastMessage();
    expect(first.content).toEqual({ text: "已送达" });
    const reply = "你好！👋\n\n第二行保留原样。";
    await transport.deliver({ ...message, cardId: ack, state: "replied", reply }, signal);
    const last = lastMessage();
    expect(last.content).toEqual({ text: reply });
    for (const { args, payload } of [first, last]) {
      expect(args).toContain("/open-apis/im/v1/messages/om_1/reply");
      expect(args).not.toContain("--params");
      expect(payload).toMatchObject({ msg_type: "text", reply_in_thread: false });
      expect(payload).not.toHaveProperty("receive_id");
    }
    expect(first.payload.uuid).toBe(item.nonce);
    expect(last.payload.uuid).not.toBe(first.payload.uuid);
  });
  it("J39 keeps the original thread and useful failure notices without a receipt", async () => {
    const signal = new AbortController().signal;
    const message = { ...letter, textOnly: true, inThread: true };
    await transport.deliver(message, signal);
    expect(lastMessage().args).toContain("/open-apis/im/v1/messages/om_1/reply");
    expect(lastMessage().payload).toMatchObject({ reply_in_thread: true });
    expect(lastMessage().content).toEqual({ text: "已送达" });
    await transport.deliver({ ...message, state: "failed", cardId: "om_ack" }, signal);
    expect(lastMessage().content).toEqual({ text: "未完成" });
  });
  it("J39 keeps callback controls on compact cards without echoing the subject or receipt", async () => {
    const signal = new AbortController().signal;
    const cardId = await transport.deliver(letter, signal);
    expect(lastMessage().args).toContain("/open-apis/im/v1/messages/om_1/reply");
    expect(lastMessage().payload).toMatchObject({ msg_type: "interactive", reply_in_thread: false });
    expect(lastMessage().payload).not.toHaveProperty("receive_id");
    expect(lastMessage().content).toMatchObject({ header: { title: { content: "已送达" } } });
    expect(lastMessage().payload.content).toContain("刷新状态");
    expect(lastMessage().payload.content).not.toContain("收件人");
    expect(lastMessage().payload.content).not.toContain(letter.receipt);
    await transport.deliver({ ...letter, cardId, state: "processing", handler: "小组" }, signal);
    expect(lastMessage().payload.content).toContain("由小组处理，Joi 回信");
    expect(lastMessage().payload.content).not.toContain(letter.receipt);
    const result = { ...letter, cardId, state: "replied" as const, reply: "完整回答" };
    for (const expanded of [false, true]) {
      await transport.deliver({ ...result, expanded }, signal);
      const { args, payload, content } = lastMessage();
      expect(args).toContain("PATCH");
      expect(args).toContain("/open-apis/im/v1/messages/" + cardId);
      expect(content).not.toHaveProperty("header");
      expect(payload.content).not.toContain(letter.receipt);
      expect(payload.content).not.toContain("已回信");
      expect(payload.content).toContain(item.nonce);
      expect(payload.content).toContain(expanded ? "收起回信" : "查看回信");
      expect(payload.content.includes(result.reply)).toBe(expanded);
    }
  });
  it("J39 sends native Markdown on a direct reply and updates it in place without exposing a collapsed body", async () => {
    const signal = new AbortController().signal;
    const reply = [
      "## 处理结果",
      "",
      "**已修复** • [详情](https://example.org/issue/27)",
      "",
      "- `a < b`",
      "- 复测通过",
      "",
      "> 可以发布",
      "",
      "| 项目 | 状态 |",
      "| --- | --- |",
      "| 登录 | 完成 |",
      "",
      "```ts",
      "const a = 1;",
      "```",
    ].join("\n");
    const answer = { ...letter, state: "replied" as const, reply, expanded: true };
    const cardId = await transport.deliver(answer, signal);
    expect(lastMessage().args).toContain("/open-apis/im/v1/messages/om_1/reply");
    const rendered = {
      schema: "2.0",
      body: {
        elements: [
          { tag: "markdown", content: reply },
          { tag: "button", type: "default", text: { content: "收起回信" } },
        ],
      },
    };
    expect(lastMessage().content).toMatchObject(rendered);
    await transport.deliver({ ...answer, cardId, expanded: false }, signal);
    expect(lastMessage().content).toMatchObject({
      body: { elements: [{ tag: "button", text: { content: "查看回信" } }] },
    });
    await transport.deliver({ ...answer, cardId }, signal);
    expect(lastMessage().args).toContain("PATCH");
    expect(lastMessage().content).toMatchObject(rendered);
    await transport.deliver({ ...answer, textOnly: true }, signal);
    expect(lastMessage().content).toEqual({ text: reply });
  });
  it("J39 treats Feishu mention markup as text while preserving Markdown and comparisons", async () => {
    const reply = "**示例** <at id=all></at> 和 <AT email='someone@example.org'></AT>，x < y > z";
    await transport.deliver({ ...letter, state: "replied", reply, expanded: true }, new AbortController().signal);
    const raw = lastMessage().payload.content;
    expect(raw).not.toMatch(/<\/?at\b/iu);
    expect(raw).toContain("id=all");
    expect(raw).toContain("**示例**");
    expect(raw).toContain("x < y > z");
  });
  it("J39 keeps empty lines in long code blocks and accounts for JSON escaping when paging a single line", async () => {
    const signal = new AbortController().signal;
    const source = '\n\nconst note = "ok";\n' + '例子🙂\\"'.repeat(3600);
    const answer = { ...letter, cardId: "om_card", state: "replied" as const, expanded: true };
    await transport.deliver({ ...answer, reply: "```js\n" + source + "\n```" }, signal);
    expect(lastMessage().payload.content).toContain("```js\\n\\n\\nconst note");
    const reply = '🙂中\\"'.repeat(8000);
    const chunks: string[] = [];
    for (let page = 0; page < 6; page++) {
      await transport.deliver({ ...answer, reply, page }, signal);
      const { payload, content } = lastMessage();
      expect(Buffer.byteLength(payload.content)).toBeLessThanOrEqual(30000);
      const body = (content as { body: { elements: [{ content: string }] } }).body;
      chunks.push(body.elements[0].content);
      if (!payload.content.includes("下一页")) break;
    }
    expect(chunks.join("") === reply).toBe(true);
  });
  it("J39 keeps additional tables readable after Feishu's fourth table per Markdown component", async () => {
    const signal = new AbortController().signal;
    const reply = Array.from(
      { length: 5 },
      (_, i) => "编号 | 项目\n:--- | ---:\n" + String(i + 1) + " | 第" + String(i + 1) + "组",
    ).join("\n\n");
    const answer = { ...letter, cardId: "om_card", state: "replied" as const, expanded: true, reply };
    await transport.deliver(answer, signal);
    expect(lastMessage().payload.content).toContain("第4组");
    expect(lastMessage().payload.content).not.toContain("第5组");
    expect(lastMessage().payload.content).toContain("下一页");
    await transport.deliver({ ...answer, page: 1 }, signal);
    expect(lastMessage().payload.content).toContain("第5组");
    expect(lastMessage().payload.content).toContain("上一页");
  });
  it("J39 preserves fenced code and table headers across original-card pages within the JSON limit", async () => {
    const signal = new AbortController().signal;
    const start = "```typescript\n";
    const header = "| 值 | 含义 |\n| --- | --- |\n";
    for (const [prefix, line, suffix] of [
      [start, 'const answer = "中文🙂\\\\";\n', "```"],
      [header, "| 42 | 结果🙂 |\n", ""],
    ] as const) {
      const rows = line.repeat(3000);
      const answer = {
        ...letter,
        cardId: "om_card",
        state: "replied" as const,
        expanded: true,
        reply: prefix + rows + suffix,
      };
      const all: string[] = [];
      for (let page = 0; page < 10; page++) {
        await transport.deliver({ ...answer, page }, signal);
        const { payload, content } = lastMessage();
        expect(Buffer.byteLength(payload.content)).toBeLessThanOrEqual(30000);
        const { body } = content as { body: { elements: { tag: string; content: string }[] } };
        const first = body.elements[0];
        expect(first?.tag).toBe("markdown");
        const text = first?.content ?? "";
        expect(text.startsWith(prefix)).toBe(true);
        expect(text.trimEnd().endsWith(suffix)).toBe(true);
        all.push(
          text
            .slice(prefix.length)
            .trimEnd()
            .slice(0, suffix ? -suffix.length : undefined)
            .trimEnd(),
        );
        if (!payload.content.includes("下一页")) break;
      }
      expect(all.length).toBeGreaterThan(1);
      expect(all.join("\n") === rows.trimEnd()).toBe(true);
    }
  });
  it("passes messages via stdin and uses a stable reply UUID and the original card for updates", async () => {
    const signal = new AbortController().signal;
    expect(await transport.deliver(item, signal)).toBe("om_2");
    const last = run.mock.calls.at(-1);
    if (!last?.[1]) throw Error("Missing reply");
    const [args, data] = last;
    expect(args).toEqual(
      expect.arrayContaining([
        "--profile",
        bot.profile,
        "POST",
        "/open-apis/im/v1/messages/om_1/reply",
        "--as",
        "bot",
        "--data",
        "-",
      ]),
    );
    expect(args.join(" ")).not.toContain(item.subject);
    const first = JSON.parse(data) as { uuid: string; content: string; reply_in_thread: boolean };
    expect(first.reply_in_thread).toBe(true);
    expect(first.content).toContain("刷新状态");
    await transport.deliver(item, signal);
    expect(JSON.parse(run.mock.calls.at(-1)?.[1] ?? "") as unknown).toMatchObject({ uuid: first.uuid });
    await transport.deliver({ ...item, state: "replied", cardId: "om_2", reply: "Public answer", expanded: true }, signal);
    expect(run.mock.calls.at(-1)?.[0]).toContain("PATCH");
    expect(run.mock.calls.at(-1)?.[0]).toContain("/open-apis/im/v1/messages/om_2");
    expect(run.mock.calls.at(-1)?.[1]).toContain("Public answer");
  });
  it("updates a recovered card after an uncertain acknowledgement without posting a duplicate", async () => {
    const signal = new AbortController().signal;
    run.mockImplementation((args) => {
      if (args.includes("list")) return Promise.resolve([{ name: bot.profile, appId: bot.app }]);
      if (args.includes("/open-apis/bot/v3/info"))
        return Promise.resolve({ ok: true, data: { bot: { open_id: bot.openId, app_name: bot.name } } });
      if (args.includes("GET") && args.includes("/open-apis/im/v1/messages"))
        return Promise.resolve({
          data: {
            items: [
              {
                message_id: "om_bogus",
                sender: { id: "ou_someone" },
                parent_id: item.origin,
                body: { content: item.receipt },
              },
              {
                message_id: "om_saved",
                sender: { id: bot.app },
                parent_id: item.origin,
                body: { content: "回执 · M-1234" },
              },
            ],
          },
        });
      return Promise.resolve({ ok: true, data: { message_id: "om_duplicate" } });
    });
    expect(
      await transport.deliver({ ...item, chat: "oc_1", receipt: "M-1234", attemptAt: new Date().toISOString() }, signal),
    ).toBe("om_saved");
    expect(run.mock.calls.flatMap((c) => c[0])).not.toContain("POST");
    expect(run.mock.calls.at(-1)?.[0]).toContain("/open-apis/im/v1/messages/om_saved");
  });
  it("J39 correlates identical acknowledgements by original message, chat and bot even after UUID expiry", async () => {
    const signal = new AbortController().signal;
    const at = Date.now() - 7200000;
    const message = { ...letter, textOnly: true, attemptAt: new Date(at).toISOString() };
    const row = {
      message_id: "om_ack",
      parent_id: message.origin,
      chat_id: message.chat,
      sender: { id: bot.app },
      msg_type: "text",
      body: { content: JSON.stringify({ text: "已送达" }) },
      create_time: String(at + 10),
    };
    run.mockImplementation((args) => {
      if (args.includes("list")) return Promise.resolve([{ name: bot.profile, appId: bot.app }]);
      if (args.includes("/open-apis/bot/v3/info")) return Promise.resolve({ data: { bot: { open_id: bot.openId } } });
      if (args.includes("GET"))
        return Promise.resolve({
          data: {
            items: [
              { ...row, message_id: "om_other", sender: { id: "ou_other" } },
              { ...row, message_id: "om_standalone", parent_id: undefined },
              { ...row, message_id: "om_elsewhere", chat_id: "oc_elsewhere" },
              { ...row, message_id: "om_thread", parent_id: "om_other" },
              row,
            ],
          },
        });
      return Promise.resolve({ data: { message_id: "om_new" } });
    });
    expect(await transport.deliver(message, signal)).toBe("om_ack");
    expect(run.mock.calls.some(([args]) => args.includes("POST"))).toBe(false);
    const result = { ...message, cardId: "om_ack", state: "replied" as const, reply: "已送达" };
    expect(await transport.deliver(result, signal)).toBe("om_new");
    const concurrent = { ...message, nonce: "second", origin: "om_new_origin" };
    expect(await transport.deliver(concurrent, signal)).toBe("om_new");
    expect(lastMessage().args).toContain("/open-apis/im/v1/messages/om_new_origin/reply");
    expect(lastMessage().payload.uuid).toBe(concurrent.nonce);
  });
  it("recovers a text result after losing the final acknowledgement even when a receipt was sent before", async () => {
    const signal = new AbortController().signal;
    const message = {
      ...item,
      chat: "oc_1",
      receipt: "M-key",
      cardId: "om_ack",
      state: "replied" as const,
      textOnly: true,
      reply: "回答".repeat(32000),
    };
    await transport.deliver(message, signal);
    const posts = run.mock.calls
      .filter((call) => call[0].includes("POST"))
      .map((call) => JSON.parse(call[1] ?? "") as { content: string; uuid: string });
    expect(posts.length).toBeGreaterThan(1);
    const rows = posts.map((post, index) => ({
      message_id: "om_delivered_" + String(index),
      parent_id: item.origin,
      sender: { id: item.bot.app },
      body: { content: post.content },
      msg_type: "text",
    }));
    const retry = { ...message, attemptAt: new Date(Date.now() - 7200000).toISOString() };
    const history = [rows[0]];
    run.mockClear().mockImplementation((args) => {
      if (args.includes("list")) return Promise.resolve([{ name: bot.profile, appId: bot.app }]);
      if (args.includes("/open-apis/bot/v3/info"))
        return Promise.resolve({ ok: true, data: { bot: { open_id: bot.openId } } });
      if (args.includes("GET")) return Promise.resolve({ data: { items: history } });
      return Promise.resolve({ data: { message_id: "om_new" } });
    });
    await transport.deliver(retry, signal);
    const sent = run.mock.calls.filter((call) => call[0].includes("POST"));
    expect(sent).toHaveLength(posts.length - 1);
    expect((JSON.parse(sent[0]?.[1] ?? "") as { uuid: string }).uuid).toBe(posts[1]?.uuid);
    history.push(...rows.slice(1));
    run.mockClear();
    await transport.deliver(retry, signal);
    expect(run.mock.calls.some((call) => call[0].includes("POST"))).toBe(false);
  });
  it("keeps an oversized reply readable on the original card through paging", async () => {
    const signal = new AbortController().signal;
    const reply = "开头" + "中文正文".repeat(4000) + "结尾";
    const long = { ...item, receipt: "M-x", cardId: "om_2", reply, state: "replied" as const, expanded: true };
    await transport.deliver(long, signal);
    const content = () => (JSON.parse(run.mock.calls.at(-1)?.[1] ?? "") as { content: string }).content;
    expect(content()).toContain("开头");
    expect(content()).toContain("下一页");
    expect(Buffer.byteLength(content())).toBeLessThanOrEqual(30000);
    await transport.deliver({ ...long, page: 100 }, signal);
    expect(content()).toContain("结尾");
    expect(content()).toContain("上一页");
    expect(content()).not.toContain("下一页");
  });
  it("pins the approved bot ID even if the CLI profile keeps the same application ID", async () => {
    run.mockImplementation((args) =>
      Promise.resolve(
        args.includes("list")
          ? [{ name: bot.profile, appId: bot.app }]
          : { ok: true, data: { bot: { open_id: "ou_changed" }, message_id: "om_incorrect" } },
      ),
    );
    await expect(transport.deliver(item, new AbortController().signal)).rejects.toThrow();
    expect(run.mock.calls.flatMap((call) => call[0])).not.toContain("POST");
  });
  it("does not send through a renamed or reassigned profile", async () => {
    run.mockResolvedValue([{ name: bot.profile, appId: "cli_changed" }]);
    await expect(transport.deliver(item, new AbortController().signal)).rejects.toThrow();
    expect(run.mock.calls.flatMap((call) => call[0])).not.toContain("POST");
  });
});
