// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConsoleApp } from "../../src/renderer/Console";
import { fixture, group, now } from "./desktop-fixture";

it("J02 AC-57 exports only the open home reply and dismisses the menu before the reader", async () => {
  const { api, data } = fixture();
  const body = "## 计划\n\n**第一项**\n\n" + "详细内容".repeat(20) + "\n\n末尾  \n";
  data.messages.push(
    { kind: "reply", requestId: "one", input: "问题", createdAt: now, reply: body },
    { kind: "reply", requestId: "two", input: "", createdAt: now, reply: "其他内容".repeat(20) },
  );
  const copy = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  const digest = vi.fn().mockResolvedValue(new Uint8Array([42]).buffer);
  Object.defineProperty(globalThis.crypto, "subtle", { configurable: true, value: { digest } });
  const request = vi.spyOn(api, "request").mockResolvedValue({ status: "completed", count: 1, exportId: "done" });
  render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { description: /第一项/u }));
  const reader = within(screen.getByRole("complementary", { name: "详情" }));
  const toggle = reader.getByRole("button", { name: "导出全文" });
  fireEvent.click(toggle);
  expect(reader.getAllByRole("menuitem").map(item => item.textContent)).toEqual(["复制全文", "导出 MD", "导出 PDF", "导出 PNG"]);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(reader.queryByRole("menu")).toBeNull();
  expect(toggle).toHaveFocus();
  fireEvent.click(toggle);
  fireEvent.click(reader.getByRole("region"));
  expect(reader.queryByRole("menu")).toBeNull();
  fireEvent.click(toggle);
  fireEvent.click(reader.getByRole("menuitem", { name: "复制全文" }));
  await reader.findByText("已复制全文");
  expect(copy).toHaveBeenCalledExactlyOnceWith(body);
  for (const format of ["md", "pdf", "png"]) {
    fireEvent.click(toggle);
    fireEvent.click(reader.getByRole("menuitem", { name: "导出 " + format.toUpperCase() }));
    await waitFor(() => expect(reader.getByRole("status")).toHaveTextContent("已保存 1 个文件"));
    expect(digest).toHaveBeenLastCalledWith("SHA-256", new TextEncoder().encode(body));
    const idempotencyKey = request.mock.calls.at(-1)?.[1]?.body?.idempotencyKey;
    expect(idempotencyKey).toEqual(expect.any(String));
    expect(request).toHaveBeenLastCalledWith("/api/v1/result-exports", {
      method: "POST", body: { replyRequestId: "one", format, digest: "2a", idempotencyKey },
    });
  }
  fireEvent.click(screen.getByRole("button", { description: /其他内容/u }));
  expect(reader.queryByRole("status")).toBeNull();
  expect(reader.queryByRole("button", { name: "打开" })).toBeNull();
});

it("J02 J19 previews a long home answer and opens its formatted text without leaving the conversation", async () => {
  const { api, data } = fixture();
  data.messages.push({
    kind: "reply", requestId: "long", createdAt: now, input: "如何交换数据？",
    reply: "**标准输入**用来接收数据。" + "每行传递一个对象。".repeat(10) + "最后一行。\n\n## 示例\n\n[格式说明](https://example.test/format)",
  });
  render(<ConsoleApp api={api} />);
  expect((await screen.findByText("如何交换数据？")).closest(".mine")).toBeInTheDocument();
  const card = screen.getByRole("button", { name: "查看全文" });
  expect(card.closest(".home-turn")).toBeInTheDocument();
  expect(card).toHaveAccessibleDescription(/标准输入用来接收数据/u);
  expect(card.querySelector("time")).toHaveAttribute("datetime", now);
  expect(card.querySelector("strong, a, h2")).toBeNull();
  expect(screen.queryByText(/最后一行/u)).toBeNull();
  expect(screen.queryByRole("link", { name: "格式说明" })).toBeNull();

  const composer = screen.getByRole("textbox", { name: "输入消息" });
  fireEvent.change(composer, { target: { value: "继续问" } });
  card.focus();
  fireEvent.click(card);
  expect(card).toHaveAccessibleName("收起");
  expect(card).toHaveAttribute("aria-expanded", "true");
  const reader = within(screen.getByRole("complementary", { name: "详情" }));
  expect(reader.getByRole("region", { name: "Joi · 回答" })).toHaveFocus();
  expect(reader.getByText("标准输入").tagName).toBe("STRONG");
  expect(reader.getByText(/最后一行/u)).toBeVisible();
  expect(reader.getByRole("heading", { name: "示例" })).toBeVisible();
  expect(reader.getByRole("link", { name: "格式说明" })).toHaveAttribute("href", "https://example.test/format");
  fireEvent.click(reader.getByRole("button", { name: "关闭" }));
  expect(screen.queryByText(/最后一行/u)).toBeNull();
  expect(composer).toHaveValue("继续问");
  expect(card).toHaveFocus();
  expect(card).toHaveAttribute("aria-expanded", "false");
});

it("J02 keeps brief answers inline and switches the reader between distinct home answers", async () => {
  vi.stubGlobal("innerWidth", 1440);
  try {
    const { api, data } = fixture();
    const base = { kind: "reply" as const, createdAt: now, input: "" };
    data.messages.push(
      { ...base, requestId: "brief", reply: "今天是**周一**。" },
      { ...base, requestId: "list", reply: "- 第一步\n- 第二步\n- 第三步" },
      { ...base, requestId: "paragraph", reply: "很长的单段回答".repeat(18) },
    );
    render(<ConsoleApp api={api} />);
    expect((await screen.findByText("周一")).closest(".home-turn .bubble")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "查看全文" })).toHaveLength(2);
    expect(screen.queryByRole("listitem")).toBeNull();
    const list = screen.getByRole("button", { description: /第一步/u });
    const paragraph = screen.getByRole("button", { description: /很长的单段回答/u });
    fireEvent.click(list);
    expect(screen.getByText("第三步").closest("li")).toBeVisible();
    paragraph.focus();
    fireEvent.click(paragraph);
    expect(list).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("第三步")).toBeNull();
    expect(screen.getByText("很长的单段回答".repeat(18))).toBeVisible();
    const back = screen.getByRole("button", { name: "返回" });
    back.focus();
    fireEvent.click(back);
    expect(paragraph).toHaveFocus();
    expect(screen.getByRole("heading", { name: "全部动态" })).toBeVisible();
    fireEvent.click(list);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "全部动态" })).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("J02 keeps up to 60 characters on two lines inline and bounds the next answer's preview", async () => {
  const { api, data } = fixture();
  const brief = "简".repeat(29) + "\n" + "短".repeat(30);
  const long = "长".repeat(47) + "🌱" + "文".repeat(13);
  data.messages.push(
    { kind: "reply", requestId: "short", input: "", createdAt: now, reply: "\n" + brief + "\n" },
    { kind: "reply", requestId: "long", input: "", createdAt: now, reply: long },
  );
  render(<ConsoleApp api={api} />);
  const card = await screen.findByRole("button", { name: "查看全文" });
  expect(screen.getByText(brief.replace("\n", " ")).closest(".home-turn .bubble")).toBeVisible();
  expect(card).toHaveAccessibleDescription("长".repeat(47) + "…");
  fireEvent.click(card);
  expect(screen.getByText(long)).toBeVisible();
  fireEvent.click(card);
  expect(screen.queryByText(long)).toBeNull();
});

it("J02 leaves home questions and group answers in their own message formats", async () => {
  const { api, data } = fixture();
  const question = "请确认交付的文件名。".repeat(9);
  const answer = "这是群聊里的回答。".repeat(9);
  data.messages.push(
    { kind: "ask", requestId: "ask", input: "确认文件", createdAt: now, reply: question, answered: true },
    { kind: "reply", requestId: "group", input: "群里问", createdAt: now, reply: answer, fromGroup: group.workbenchId, fromGoal: "a" },
  );
  render(<ConsoleApp api={api} />);
  expect((await screen.findByText(question)).closest(".home-turn .bubble")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: group.name }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  expect((await screen.findByText(answer)).closest(".group-turn .bubble")).toBeVisible();
  expect(screen.queryByRole("button", { name: "查看全文" })).toBeNull();
});
