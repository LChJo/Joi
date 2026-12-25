// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
