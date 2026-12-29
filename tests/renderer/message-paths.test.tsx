// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MessageImages } from "../../src/renderer/MessageImage";
import { SafeMarkdown } from "../../src/renderer/SafeMarkdown";
import { DigitalLifeApi } from "../../src/renderer/api";

const file = "C:\\Users\\Test User\\workspaces\\abc\\AIMana与Codex差别.md";
const body = "- **保存位置**：当前工作区根目录 `AIMana与Codex差别.md`（完整路径：`" + file + "`）。";

it("opens the complete inline path with the current desktop workspace, even when reusing cached Markdown", async () => {
  const api = new DigitalLifeApi("http://localhost", true);
  const open = vi.spyOn(api, "openConversationFile").mockResolvedValue({ opened: true });
  const message = (workbenchId: string) => <MessageImages api={api} workbenchId={workbenchId} source="GOAL" sourceId="g">
    <SafeMarkdown>{body}</SafeMarkdown>
  </MessageImages>;
  const { container, rerender } = render(message("first"));
  expect(container.textContent).toContain("（完整路径：" + file + "）。");
  expect(open).not.toHaveBeenCalled();
  const link = screen.getByRole("link", { name: file });
  expect(link).not.toHaveAttribute("href");
  fireEvent.click(link);
  expect(open).toHaveBeenCalledWith("first", file, "OPEN");
  rerender(message("second"));
  open.mockRejectedValueOnce(new Error("unavailable"));
  fireEvent.contextMenu(screen.getByRole("link", { name: file }));
  expect(open).toHaveBeenLastCalledWith("second", file, "REVEAL");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(container.textContent).toContain(file);
  rerender(<SafeMarkdown>{body}</SafeMarkdown>);
  expect(screen.queryByRole("link")).toBeNull();
  expect(container.textContent).toContain(file);
});

it("preserves punctuation, code blocks, remote links and compact previews without adding arbitrary file URLs", () => {
  const api = new DigitalLifeApi("http://localhost", true);
  const posix = "/home/author/workspaces/abc/报告.md";
  const text = "结果在 " + posix + "，另见 C:/work/docs/item.md。 [站点](https://example.com/docs/a.md)\n\n"
    + "`C:\\…\\workspaces\\abc\\旧.md` `\\\\host\\share\\item.md` [不可信](file:///etc/passwd)\n\n"
    + "```\n" + posix + "\n```";
  const { container, rerender } = render(<MessageImages api={api} workbenchId="wb" source="WORK" sourceId="w">
    <SafeMarkdown>{text}</SafeMarkdown>
  </MessageImages>);
  expect(screen.getAllByRole("link").map(link => link.textContent)).toEqual([posix, "C:/work/docs/item.md", "站点"]);
  expect(container.querySelector("pre")?.textContent.trim()).toBe(posix);
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/docs/a.md");
  rerender(<MessageImages api={api} workbenchId="wb" source="WORK" sourceId="w"><SafeMarkdown preview>{text}</SafeMarkdown></MessageImages>);
  expect(screen.queryByRole("link")).toBeNull();
  expect(container.textContent).toContain(posix + "，另见");
  const lan = new DigitalLifeApi("http://localhost", false);
  rerender(<MessageImages api={lan} workbenchId="wb" source="WORK" sourceId="w"><SafeMarkdown>{body}</SafeMarkdown></MessageImages>);
  expect(screen.queryByRole("link")).toBeNull();
});
