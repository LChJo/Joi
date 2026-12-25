// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { WriterApp } from "../../src/renderer/WriterApp";
import { LetterSettings } from "../../src/renderer/LetterSettings";
import { DigitalLifeApi } from "../../src/renderer/api";

describe("J33–40 write-only service", () => {
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const asUrl = (input: RequestInfo | URL) =>
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const request = vi.fn<typeof fetch>();
  let posts: { body: unknown; requestId: string | null }[] = [];
  let detail: Record<string, unknown>;
  let grants = false;
  const feishuResponses: Response[] = [];
  beforeEach(() => {
    localStorage.clear();
    feishuResponses.length = 0;
    detail = {};
    posts = [];
    grants = false;
    request.mockReset().mockImplementation((input, options) => {
      const path = asUrl(input);
      const headers = new Headers(options?.headers);
      if (
        path.endsWith("/session") &&
        (headers.get("authorization") === "Bearer sample" || headers.get("x-joi-writer") === "tab-session")
      )
        return Promise.resolve(json({ id: "tab-session", tail: "mple" }));
      if (headers.get("x-joi-writer") !== "tab-session") return Promise.resolve(json({}, 401));
      const response = () => {
        if (path.endsWith("/recipients"))
          return json([
            { kind: "joi", name: "Joi" },
            { kind: "group", id: "weekly", name: "灵感周刊" },
          ]);
        if (path.endsWith("/updates"))
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("event: snapshot\ndata: []\n\n"));
              },
            }),
          );
        if (path.endsWith("/feishu")) {
          const next = feishuResponses.shift();
          if (next) return next;
          if (options?.method === "POST") {
            const body = JSON.parse(typeof options.body === "string" ? options.body : "{}") as {
              recipient: { id: string };
            };
            grants = body.recipient.id === "weekly";
          }
          return json({
            identity: "Studio",
            requested: false,
            bots: [
              {
                name: "Weekly bot",
                id: "one",
                status: grants ? "ready" : "available",
                ...(grants ? { recipient: { kind: "group", id: "weekly" } } : {}),
              },
            ],
          });
        }
        if (options?.method === "POST" && path.endsWith("/letters")) {
          posts.push({
            body: JSON.parse(typeof options.body === "string" ? options.body : "{}") as unknown,
            requestId: headers.get("idempotency-key"),
          });
          return json({ id: "M-1", state: "queued" }, 202);
        }
        if (path.endsWith("/M-1"))
          return json({
            id: "M-1",
            recipient: { kind: "group", id: "weekly" },
            recipientName: "灵感周刊",
            subject: "Title",
            body: "Check",
            state: "processing",
            ...detail,
          });
        return json([]);
      };
      return Promise.resolve(response());
    });
    vi.stubGlobal("fetch", request);
  });
  afterEach(() => vi.unstubAllGlobals());
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const enter = async () => {
    render(<WriterApp />);
    fireEvent.change(screen.getByLabelText("写信密钥"), { target: { value: "sample" } });
    press("进入写信页");
    await screen.findByRole("heading", { name: "新邮件" });
  };
  it("J33 discards a stale tab on account changes, and restores only the saved session on pageshow", async () => {
    await enter();
    const { writerMarker } = await import("../../src/renderer/letter-client");
    fireEvent(window, new Event("pagehide"));
    expect(screen.getByLabelText("写信密钥")).toHaveValue("");
    fireEvent(window, new Event("pageshow"));
    await screen.findByLabelText("主题");
    fireEvent(window, new StorageEvent("storage", { key: writerMarker, newValue: "tab-session" }));
    expect(screen.getByLabelText("主题")).toBeEnabled();
    localStorage.setItem(writerMarker, "replacement");
    fireEvent(window, new StorageEvent("storage", { key: writerMarker, newValue: "replacement" }));
    expect(screen.getByLabelText("写信密钥")).toHaveValue("");
    fireEvent(window, new Event("pageshow"));
    expect(await screen.findByRole("alert")).toHaveTextContent("密钥无效");
    expect(localStorage.getItem(writerMarker)).toBeNull();
  });
  it("J33 keeps the restore marker through outages but clears it when access is revoked", async () => {
    localStorage.setItem("joi.writer.id", "tab-session");
    request.mockRejectedValueOnce(new Error("offline"));
    render(<WriterApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法连接");
    expect(localStorage.getItem("joi.writer.id")).toBe("tab-session");
    fireEvent(window, new Event("pageshow"));
    await screen.findByLabelText("主题");
    request.mockResolvedValueOnce(json({}, 401));
    press("Joi");
    expect(await screen.findByRole("alert")).toHaveTextContent("密钥无效");
    expect(localStorage.getItem("joi.writer.id")).toBeNull();
  });
  it("J33 ignores a delayed restore when a different key replaces the browser session", async () => {
    localStorage.setItem("joi.writer.id", "tab-session");
    request.mockImplementationOnce(() => {
      localStorage.setItem("joi.writer.id", "other");
      return Promise.resolve(json({ id: "tab-session" }));
    });
    render(<WriterApp />);
    await screen.findByLabelText("写信密钥");
    expect(request).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("joi.writer.id")).toBe("other");
  });
  it("J34 keeps mobile drafts when switching to recent Feishu mail and marking a reply read", async () => {
    const query = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", () => query);
    const original = request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    const row = {
      id: "M-1",
      subject: "Reply A",
      recipient: { kind: "group", id: "weekly" },
      recipientName: "灵感周刊",
      source: "feishu",
      sourceBot: "Bot A",
      acceptedAt: new Date().toISOString(),
      state: "replied",
      unread: true,
    };
    detail = { ...row, handler: "Support", reply: "**resolved**" };
    const rows = [
      row,
      ...Array.from({ length: 99 }, (_, i) => ({
        ...row,
        id: "M-X" + String(i),
        subject: "Other " + String(i),
        recipient: { kind: "joi" },
        recipientName: "Joi",
        source: "web",
        acceptedAt: "2024-01-01",
        unread: false,
        state: i ? "failed" : "queued",
      })),
    ];
    request.mockImplementation((input, init) =>
      asUrl(input).endsWith("/updates")
        ? Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(
                    new TextEncoder().encode(
                      "event: snapshot\ndata: " + JSON.stringify(rows) + "\n\nevent: heartbeat\n\n",
                    ),
                  );
                },
              }),
            ),
          )
        : original(input, init),
    );
    await enter();
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "local draft" } });
    press("新建邮件");
    press("邮件1");
    expect(screen.getByText(/仅显示最近 100 封/)).toBeInTheDocument();
    expect(screen.getByText("1 封进行中")).toBeInTheDocument();
    expect(screen.getByText("新回信")).toBeInTheDocument();
    press("关闭");
    press("邮件1");
    fireEvent.click(screen.getByText("Reply A"));
    expect(await screen.findByText("resolved")).toBeInTheDocument();
    expect(screen.getByText(/承办群 · Support/)).toBeInTheDocument();
    expect(request.mock.calls.some(([url]) => asUrl(url).endsWith("/M-1/read"))).toBe(true);
    fireEvent(document, new Event("visibilitychange"));
    query.matches = false;
    act(() => {
      query.dispatchEvent(new Event("change"));
    });
    press("未命名邮件");
    expect(screen.getByLabelText("正文")).toHaveValue("local draft");
  });
  it("J34 looks up old receipts, distinguishes invalid IDs from service errors and retries", async () => {
    await enter();
    press("新建邮件");
    press("Joi");
    fireEvent.change(screen.getByLabelText("搜索群聊"), { target: { value: "unknown" } });
    expect(screen.getByText("未找到匹配的群聊")).toBeVisible();
    fireEvent.click(screen.getByRole("dialog"), { clientX: 10 });
    press("凭回执查收");
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    const lookup = (id: string) => {
      press("凭回执查收");
      expect(screen.getByRole("button", { name: "查收回信" })).toBeDisabled();
      fireEvent.change(screen.getByLabelText("回执编号"), { target: { value: id } });
      press("查收回信");
    };
    lookup("../bad");
    expect(await screen.findByRole("alert")).toHaveTextContent("没有找到这封信");
    request.mockResolvedValueOnce(json({}, 503));
    lookup(" M-1 ");
    await screen.findByText(/暂时无法连接/);
    detail = { state: "failed", recipient: { kind: "joi" }, recipientName: "Joi", acceptedAt: "bad" };
    press("重试");
    expect(await screen.findByText(/这封信未能完成/)).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    const writeText = vi.fn().mockRejectedValueOnce(new Error("blocked")).mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    press("复制");
    fireEvent.click(await screen.findByText("请选中文字手动复制"));
    await screen.findByText("已复制");
    expect(writeText).toHaveBeenLastCalledWith("M-1");
  });
  it.each([
    [413, "8 MB"],
    [422, "无法读取附件"],
    [404, "重新选择收件人"],
  ] as const)("J34 makes a rejected %i draft editable", async (status, message) => {
    await enter();
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Title" } });
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "Check" } });
    request.mockResolvedValueOnce(json({}, status));
    press("发送");
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "Fixed" } });
    expect(screen.queryByRole("alert")).toBeNull();
    press("发送");
    await screen.findByText("M-1");
    expect(posts[0]?.body).toMatchObject({ body: "Fixed" });
  });
  const key = {
    id: "team",
    name: "Team",
    tail: "test",
    active: true,
    copyReady: true,
    createdAt: "2025-01-01",
    usedAt: "2025-02-01",
    webhook: "https://example.org/hook",
    failedHooks: 2,
  };
  it.each([
    ["停止投递", "stop"],
    ["撤销", "revoke"],
    ["更换密钥", "rotate"],
    ["停用", "disable"],
    ["启用", "enable"],
    ["重试回调", "retry"],
  ])("J35 scopes %s to the expanded key", async (label, action) => {
    const api = new DigitalLifeApi("", true);
    vi.spyOn(api, "letterKeys").mockResolvedValue([{ ...key, active: action !== "enable" }]);
    const manage = vi.spyOn(api, "manageLetterKey").mockResolvedValue({});
    render(<LetterSettings api={api} />);
    await screen.findByText("Team");
    press("管理");
    expect(screen.getByText("2 封回调待重试")).toBeVisible();
    press(label);
    if (["stop", "revoke", "rotate"].includes(action)) {
      expect(manage).not.toHaveBeenCalled();
      press("取消");
      press("管理");
      press(label);
      press("确认");
    }
    await waitFor(() => expect(manage).toHaveBeenCalledWith({ id: key.id, action }));
    await screen.findByText("管理");
  });
  it("J35 recovers from list, copy and webhook failures and reveals the new signing key only once", async () => {
    const api = new DigitalLifeApi("", true);
    vi.spyOn(api, "letterKeys").mockRejectedValueOnce(new Error()).mockResolvedValue([key]);
    const update = vi
      .spyOn(api, "manageLetterKey")
      .mockRejectedValueOnce(new Error())
      .mockRejectedValueOnce(new Error())
      .mockResolvedValue({ signingKey: "new-signature" });
    render(<LetterSettings api={api} />);
    fireEvent.click(await screen.findByText("重试"));
    await screen.findByText("Team");
    press("复制密钥");
    expect(await screen.findByRole("alert")).toHaveTextContent("未能复制密钥");
    press("管理");
    press("收起");
    press("管理");
    press("回调设置");
    const field = screen.getByLabelText(/HTTPS 回调地址/);
    expect(field).toHaveValue(key.webhook);
    fireEvent.change(field, { target: { value: "https://example.org/new" } });
    press("保存");
    await screen.findByText(/操作未完成/);
    expect(field).toHaveValue("https://example.org/new");
    press("保存");
    await screen.findByText("new-signature");
    expect(update).toHaveBeenLastCalledWith({ action: "webhook", id: key.id, webhook: "https://example.org/new" });
    press("完成");
    expect(screen.queryByText("new-signature")).toBeNull();
  });
  const feishuCommands = () =>
    request.mock.calls.flatMap(([url, init]) =>
      asUrl(url).endsWith("/feishu") && typeof init?.body === "string" ? [JSON.parse(init.body) as unknown] : [],
    );
  it("J37 lets a user fix unavailable recipients and confirms before detaching the bot", async () => {
    await enter();
    const account = {
      identity: "Studio",
      managed: true,
      requested: false,
      bots: [
        {
          id: "b",
          name: "News",
          status: "error",
          pendingRetry: true,
          recipientUnavailable: true,
          recipient: { kind: "group", id: "gone" },
          checks: { published: false },
        },
      ],
    };
    feishuResponses.push(json(account), json({ ...account, bots: [] }));
    press("绑定飞书");
    await screen.findByText(/原收件群已归档/);
    expect(screen.getByText(/回传失败/)).toBeVisible();
    expect(screen.getByText(/还没有已发布/)).toBeInTheDocument();
    press("编辑");
    expect(screen.getByRole("button", { name: "确认绑定" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("邮件收件人"), { target: { value: "joi" } });
    expect(screen.getByRole("button", { name: "确认绑定" })).toBeEnabled();
    press("取消");
    press("编辑");
    press("解除绑定");
    expect(feishuCommands()).toEqual([]);
    press("取消");
    press("解除绑定");
    press("确认");
    await screen.findByText("暂无已绑定的机器人");
    expect(feishuCommands()).toEqual([{ action: "unbind", id: "b" }]);
  });
  it.each([
    ["更换身份", "replace"],
    ["断开身份", "disconnect"],
  ])("J37 confirms %s and handles server refusal", async (label, action) => {
    await enter();
    feishuResponses.push(json({}, 503), json({ identity: "Studio", bots: [] }), json({}, 409));
    press("绑定飞书");
    await screen.findByRole("alert");
    press("刷新");
    await screen.findByText("Studio");
    press(label);
    press("确认");
    expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法更新");
    expect(feishuCommands()).toEqual([{ action }]);
    press("取消");
    expect(screen.getByText("Studio")).toBeVisible();
  });
  it("J37 resumes an existing application and cancels while checking the identity", async () => {
    await enter();
    const stage = (stage: string) => json({ bots: [], connection: { stage, reason: "user", resume: true } });
    feishuResponses.push(stage("error"), stage("starting"), stage("verifying"), json({ bots: [] }));
    press("绑定飞书");
    await screen.findByText("配置已有应用");
    press("继续授权已有应用");
    await screen.findByText(/正在获取飞书授权链接/);
    press("刷新");
    await screen.findByText(/正在核对身份/);
    press("取消连接");
    await screen.findByText("连接飞书");
    expect(feishuCommands()).toEqual([{ action: "request" }, { action: "cancel" }]);
  });
  it("J37 rechecks bot permissions without changing the recipient and starts a second authorization", async () => {
    await enter();
    const account = {
      identity: "Studio",
      managed: true,
      bots: [{ id: "bot", name: "News", recipient: { kind: "joi" }, status: "error" }],
    };
    feishuResponses.push(
      json(account),
      json({ ...account, bots: [{ ...account.bots[0], status: "ready", checks: { published: true } }] }),
      json({ ...account, connection: { stage: "starting" } }),
    );
    press("绑定飞书");
    await screen.findByText(/暂时无法核实/);
    press("重新检测");
    await screen.findByText("已连接");
    expect(screen.getAllByText("未核实").length).toBeGreaterThan(0);
    press("添加飞书机器人");
    await screen.findByText(/正在获取飞书授权链接/);
    expect(feishuCommands()).toEqual([{ action: "retry", id: "bot" }, { action: "request" }]);
  });
  it("J34 reconnects a broken inbox stream without dropping the current draft", async () => {
    const original = request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    let calls = 0;
    request.mockImplementation((input, init) =>
      asUrl(input).endsWith("/updates") && ++calls === 1 ? Promise.resolve(new Response(null)) : original(input, init),
    );
    await enter();
    await screen.findByText(/连接已断开/);
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Resume" } });
    press("重试");
    await screen.findByText("发出的邮件会出现在这里。");
    expect(calls).toBe(2);
    expect(screen.getByLabelText("主题")).toHaveValue("Resume");
  });
  it("J33 restores a browser session after closing and forgets it on logout", async () => {
    const page = render(<WriterApp />);
    fireEvent.change(screen.getByLabelText("写信密钥"), { target: { value: "sample" } });
    press("进入写信页");
    await screen.findByRole("heading", { name: "新邮件" });
    expect(JSON.stringify(localStorage)).not.toContain("sample");
    page.unmount();
    const restored = render(<WriterApp />);
    await screen.findByRole("heading", { name: "新邮件" });
    expect(request.mock.calls.filter(([url]) => asUrl(url).endsWith("/session"))).toHaveLength(2);
    press("退出");
    expect(request.mock.calls.some(([url]) => asUrl(url).endsWith("/logout"))).toBe(true);
    restored.unmount();
    render(<WriterApp />);
    expect(screen.getByLabelText("写信密钥")).toHaveValue("");
  });
  it("J37 names missing bot permissions while preserving text replies", async () => {
    await enter();
    feishuResponses.push(
      json({
        identity: "Studio",
        managed: true,
        requested: false,
        bots: [
          {
            id: "b",
            name: "Helper",
            recipient: { kind: "joi" },
            status: "text",
            checks: {
              published: true,
              group: true,
              direct: true,
              send: true,
              messages: true,
              cardEvent: false,
              cards: false,
            },
          },
        ],
      }),
    );
    press("绑定飞书");
    expect(await screen.findByText("im:message:readonly")).toBeVisible();
    expect(screen.getByText("card.action.trigger")).toBeVisible();
    expect(screen.getByRole("link", { name: "前往飞书配置" })).toHaveAttribute("href", "https://open.feishu.cn/app");
    expect(screen.getByText(/文字回信/u)).toBeVisible();
  });
  it("supports selecting a group, background sending, draft recovery and logout without key persistence", async () => {
    await enter();
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Later" } });
    press("新建邮件");
    expect(screen.getByLabelText("主题")).toHaveValue("");
    press("Joi");
    fireEvent.click(screen.getByRole("button", { name: /灵感周刊/u }));
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Title" } });
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "Check" } });
    press("发送");
    await screen.findByText("M-1");
    expect(posts[0]?.body).toEqual({ recipient: { kind: "group", id: "weekly" }, subject: "Title", body: "Check" });
    expect(posts[0]?.requestId).toBeTruthy();
    press("Later");
    expect(screen.getByLabelText("主题")).toHaveValue("Later");
    press("退出");
    expect(screen.queryByText("Later")).not.toBeInTheDocument();
    expect(screen.getByLabelText("写信密钥")).toHaveValue("");
    expect(JSON.stringify(localStorage)).not.toContain("sample");
    expect(
      request.mock.calls.every(([url, init]) => !asUrl(url).includes("sample") && init?.credentials === "same-origin"),
    ).toBe(true);
  });
  it("renders safe Markdown in the original and reply and downloads only via the authenticated receipt", async () => {
    detail = {
      state: "replied",
      body: "**原信**",
      reply:
        "## 根因\n\n**结果** 和 `代码`\n\n1. 修复\n2. 验收\n\n[网站](https://example.org) ![图](https://example.org/pixel) <script>alert(1)</script>",
      attachments: [{ filename: "note.txt", size: 3 }],
    };
    await enter();
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Title" } });
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "Check" } });
    press("发送");
    const heading = await screen.findByRole("heading", { name: "根因" });
    expect(heading.tagName).toBe("H2");
    expect(screen.getByText("结果").tagName).toBe("STRONG");
    expect(screen.getByText("代码").tagName).toBe("CODE");
    expect(screen.getByText("修复").tagName).toBe("LI");
    expect(screen.getByRole("link", { name: "网站" })).toHaveAttribute("rel", "noreferrer");
    expect(heading.parentElement?.querySelector("script,img")).toBeNull();
    expect(screen.getByText("原信").tagName).toBe("STRONG");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const make = vi.fn(() => "blob:mail");
    class TestURL extends URL {
      static override createObjectURL = make;
      static override revokeObjectURL = vi.fn();
    }
    vi.stubGlobal("URL", TestURL);
    try {
      press("下载 note.txt");
      await waitFor(() => expect(click).toHaveBeenCalled());
      expect(
        request.mock.calls.some(
          ([url, init]) =>
            asUrl(url).endsWith("/M-1/attachments/0") &&
            new Headers(init?.headers).get("x-joi-writer") === "tab-session" &&
            init?.credentials === "same-origin",
        ),
      ).toBe(true);
    } finally {
      click.mockRestore();
    }
  });
  it("keeps pasted files per draft and rejects an oversized batch without losing the accepted files", async () => {
    await enter();
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Later" } });
    const paste = (file: File) => fireEvent.paste(screen.getByLabelText("正文"), { clipboardData: { files: [file] } });
    paste(new File(["abc"], "note.txt", { type: "text/plain" }));
    expect(screen.getByText("note.txt")).toBeVisible();
    press("新建邮件");
    expect(screen.queryByText("note.txt")).toBeNull();
    press("Later");
    expect(screen.getByText("note.txt")).toBeVisible();
    paste(new File([new Uint8Array(8 * 1024 * 1024)], "large.bin"));
    expect(screen.getByRole("alert")).toHaveTextContent("8 MB");
    expect(screen.queryByText("large.bin")).toBeNull();
    fireEvent.drop(screen.getByLabelText("正文"), { dataTransfer: { files: [new File(["d"], "extra.txt")] } });
    press("移除 extra.txt");
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "Read" } });
    press("发送");
    await screen.findByText("M-1");
    expect(posts[0]?.body).toMatchObject({
      body: "Read", attachments: [{ filename: "note.txt", mimeType: "text/plain", bytes: "YWJj" }],
    });
  });
  it("keeps the selected file locked across a lost send acknowledgement and retries with identical bytes", async () => {
    await enter();
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Title" } });
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "Check" } });
    fireEvent.change(screen.getByLabelText("添加附件"), {
      target: { files: [new File(["data"], "picked.txt", { type: "text/plain" })] },
    });
    request.mockRejectedValueOnce(new Error("lost acknowledgement"));
    press("发送");
    await screen.findByRole("button", { name: "确认发送结果" });
    expect(screen.getByRole("button", { name: "移除 picked.txt" })).toBeDisabled();
    press("确认发送结果");
    await screen.findByText("M-1");
    const sends = request.mock.calls.filter(([url, init]) => asUrl(url).endsWith("/letters") && init?.method === "POST");
    expect(sends).toHaveLength(2);
    expect(sends[0]?.[1]?.body).toBe(sends[1]?.[1]?.body);
    expect(posts[0]?.requestId).toBe(new Headers(sends[0]?.[1]?.headers).get("idempotency-key"));
  });
  it("uses the same request ID on uncertain delivery and retains the unsent text", async () => {
    await enter();
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Title" } });
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "Check" } });
    request.mockRejectedValueOnce(new Error("lost acknowledgement"));
    press("发送");
    await screen.findByRole("button", { name: "确认发送结果" });
    expect(screen.getByLabelText("正文")).toHaveValue("Check");
    const original = request.mock.calls.find(([url, init]) => asUrl(url).endsWith("/letters") && init?.method === "POST");
    press("确认发送结果");
    await screen.findByText("M-1");
    expect(posts[0]?.requestId).toBe(new Headers(original?.[1]?.headers).get("idempotency-key"));
  });
  it.each([["identity", "未能读取飞书身份"], ["profile", "未找到本次授权的飞书应用"], ["bot", "未能读取机器人信息"]])(
    "J37 explains a failed %s check and keeps reconnect available", async (reason, hint) => {
      await enter();
      feishuResponses.push(json({ requested: false, bots: [], connection: { stage: "error", reason } }));
      press("绑定飞书");
      expect(await screen.findByRole("alert")).toHaveTextContent(hint);
      expect(screen.getByRole("button", { name: "连接飞书" })).toBeEnabled();
    },
  );
  it("J37 authorizes in the browser, then binds to Joi without a desktop grant", async () => {
    await enter();
    feishuResponses.push(json({ requested: true, bots: [] }));
    press("绑定飞书");
    const connect = await screen.findByRole("button", { name: "连接飞书" });
    expect(screen.queryByText(/桌面端/)).toBeNull();
    feishuResponses.push(
      json({
        requested: true,
        bots: [],
        connection: { stage: "app", url: "https://open.feishu.cn/page/cli?user_code=sample" },
      }),
    );
    fireEvent.click(connect);
    expect(await screen.findByRole("link", { name: "前往飞书配置机器人" })).toHaveAttribute("target", "_blank");
    feishuResponses.push(
      json({
        requested: true,
        bots: [],
        connection: { stage: "user", url: "https://accounts.feishu.cn/activate?user_code=sample" },
      }),
    );
    press("刷新");
    expect(await screen.findByRole("link", { name: "授权飞书身份" })).toHaveAttribute("rel", "noopener noreferrer");
    press("刷新");
    await screen.findByText("Studio");
    press("绑定机器人");
    press("确认绑定");
    await waitFor(() =>
      expect(
        request.mock.calls.some(
          ([url, init]) =>
            asUrl(url).endsWith("/feishu") && typeof init?.body === "string" && init.body.includes('"kind":"joi"'),
        ),
      ).toBe(true),
    );
  });
  it("binds a granted bot from the writing header and leaves the draft intact", async () => {
    await enter();
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "Unsent" } });
    press("绑定飞书");
    await screen.findByText("Studio");
    press("绑定机器人");
    fireEvent.change(screen.getByLabelText("邮件收件人"), { target: { value: "weekly" } });
    press("确认绑定");
    await waitFor(() => expect(grants).toBe(true));
    expect(await within(screen.getByRole("dialog")).findByText("灵感周刊")).toBeInTheDocument();
    press("关闭");
    expect(screen.getByLabelText("主题")).toHaveValue("Unsent");
  });
  it("J35 copies a saved key through the desktop and leaves Feishu setup on the web", async () => {
    const api = new DigitalLifeApi("", true);
    vi.spyOn(api, "letterKeys").mockResolvedValue([
      { id: "team", name: "Team", tail: "S123", active: true, createdAt: "2025-12-12", failedHooks: 0, copyReady: true },
    ]);
    const copy = vi.spyOn(api, "manageLetterKey").mockResolvedValue({});
    const discover = vi.spyOn(api, "feishuAdmin");
    render(<LetterSettings api={api} />);
    await screen.findByText("Team");
    press("复制密钥");
    await screen.findByText("已复制");
    expect(copy).toHaveBeenCalledWith({ action: "copy", id: "team" });
    press("管理");
    expect(screen.queryByText("飞书授权")).toBeNull();
    expect(discover).not.toHaveBeenCalled();
    expect(screen.getByText("回调设置")).toBeVisible();
  });
  it("J35 explains how to enable copying for existing keys without rotating them", async () => {
    const api = new DigitalLifeApi("", true);
    vi.spyOn(api, "letterKeys").mockResolvedValue([
      { id: "original", name: "Old", tail: "S123", active: true, createdAt: "2025-12-12", failedHooks: 0 },
    ]);
    const change = vi.spyOn(api, "manageLetterKey");
    render(<LetterSettings api={api} />);
    await screen.findByText("Old");
    press("复制密钥");
    expect(await screen.findByText(/用原密钥/u)).toBeVisible();
    expect(change).not.toHaveBeenCalled();
  });
  it("creates a credential from desktop and hides the one-time display after dismissal", async () => {
    const api = new DigitalLifeApi("", true);
    const list = vi.spyOn(api, "letterKeys").mockResolvedValue([]);
    const create = vi.spyOn(api, "manageLetterKey").mockResolvedValue({ secret: "fake-once" });
    render(<LetterSettings api={api} url="http://127.0.0.1/write" />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    press("新建密钥");
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "Team" } });
    press("创建密钥");
    await screen.findByText("fake-once");
    expect(create).toHaveBeenCalledWith({ action: "create", name: "Team" });
    press("完成");
    await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(screen.queryByText("fake-once")).not.toBeInTheDocument();
  });
});
