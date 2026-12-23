// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { SafeMarkdown } from "../../src/renderer/SafeMarkdown";
import { configureLocale } from "../../src/renderer/i18n";

const body = [
  "| # | 标题 | 工作项 ID | 日期 | 链接 |",
  "| --- | --- | ---: | --- | --- |",
  "| 1 | **季度总结** | 123456789 | 2026-12-31 | [查看](https://example.test/item) |",
  "| 2 | 复核 | 123456790 | 2027-01-01 | [不安全](javascript:void) |",
].join("\n");

beforeEach(() => configureLocale({ preference: "zh-CN" }));
afterEach(() => { vi.restoreAllMocks(); });

it("J22 preserves a compact semantic table without extra controls when it fits", () => {
  render(<SafeMarkdown>{body}</SafeMarkdown>);
  const table = screen.getByRole("table");
  expect(table.closest(".md-table-scroll")).toBeTruthy();
  expect(within(table).getAllByRole("columnheader")).toHaveLength(5);
  expect(within(table).getByText("季度总结").tagName).toBe("STRONG");
  expect(within(table).getByRole("cell", { name: "123456789" })).toHaveStyle("text-align: right");
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getAllByRole("link")).toHaveLength(1);
});

it("J22 enlarges wide tables without widening prose, restores focus and keeps the original GFM links", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1320);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(350);
  render(<SafeMarkdown>{"段落开头\n\n" + body + "\n\n段落结尾"}</SafeMarkdown>);
  const region = screen.getByRole("region", { name: "2 行 · 5 列" });
  expect(region).toHaveAttribute("tabindex","0");
  expect(region).not.toHaveTextContent("段落结尾");
  const expand = screen.getByRole("button", { name: "放大表格" });
  expand.focus();
  fireEvent.click(expand);
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("cell", { name: "2027-01-01" })).toBeVisible();
  expect(within(dialog).getAllByRole("link")).toHaveLength(1);
  expect(within(dialog).getByRole("link")).toHaveAttribute("href", "https://example.test/item");
  fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(expand).toHaveFocus();
});

it("J22 reads a single row as labeled fields on narrow displays without throwing away cells", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1320);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(350);
  render(<SafeMarkdown>{body}</SafeMarkdown>);
  fireEvent.click(screen.getByRole("button", { name: "逐条查看" }));
  const rows = screen.getByRole("list");
  expect(within(rows).getAllByRole("listitem")).toHaveLength(2);
  expect(rows.querySelector("summary")).toHaveTextContent("季度总结");
  const second = rows.querySelectorAll("summary")[1];
  if (!second) throw new Error("Missing second row");
  fireEvent.click(second);
  expect(within(rows).getByText("123456790")).toBeVisible();
  expect(within(rows).getByText("2027-01-01")).toBeVisible();
  expect(within(rows).getByText("不安全").closest("a")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "表格视图" }));
  expect(screen.getByRole("table")).toBeVisible();
});

it("J22 scrolls just the wide grid using mouse buttons, only while there are more columns", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1320);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(350);
  render(<SafeMarkdown>{body}</SafeMarkdown>);
  const region = screen.getByRole("region");
  const next = screen.getByRole("button", { name: "向右查看更多列" });
  const previous = screen.getByRole("button", { name: "向左查看更多列" });
  expect(previous).toBeDisabled();
  fireEvent.click(next);
  expect(region.scrollLeft).toBeGreaterThan(0);
  fireEvent.scroll(region);
  expect(previous).toBeEnabled();
  fireEvent.click(previous);
  expect(region.scrollLeft).toBe(0);
  region.scrollLeft = 970;
  fireEvent.scroll(region);
  expect(next).toBeDisabled();
});

it("J22 preserves a frozen first column, horizontal offset and bottom position in expanded view", () => {
  vi.spyOn(HTMLElement.prototype,"scrollWidth","get").mockReturnValue(1100);
  vi.spyOn(HTMLElement.prototype,"clientWidth","get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype,"scrollHeight","get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype,"clientHeight","get").mockReturnValue(350);
  vi.spyOn(HTMLElement.prototype,"offsetWidth","get").mockReturnValue(64);
  vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockReturnValue(new DOMRect(0,0,60,30));
  render(<SafeMarkdown>{body}</SafeMarkdown>);
  const box=screen.getByRole("region");
  expect(box).toHaveAttribute("data-pinned","true");
  fireEvent.click(screen.getByRole("button",{name:"向右查看更多列"}));
  expect(box.scrollLeft).toBe(Math.floor((400-64)*0.85));
  box.scrollTop=450;
  fireEvent.scroll(box);
  const expand=screen.getByRole("button",{name:"放大表格"});
  fireEvent.click(expand);
  const dialog=screen.getByRole("dialog");
  const enlarged=within(dialog).getByRole("region");
  expect(enlarged.scrollTop).toBe(800);
  expect(enlarged.scrollLeft).toBe(box.scrollLeft);
  fireEvent.keyDown(dialog,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"逐条查看"}));
  const row=screen.getByRole("list").querySelectorAll("summary")[1];
  if(!row)throw Error("Missing row");
  fireEvent.click(row);
  fireEvent.click(expand);
  fireEvent.click(screen.getByRole("dialog"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(row.parentElement).toHaveAttribute("open");
});

it("J22 shows numbered fallback labels for an empty record and preserves a non-numeric lead",()=>{
  vi.spyOn(HTMLElement.prototype,"scrollWidth","get").mockReturnValue(1010);
  vi.spyOn(HTMLElement.prototype,"clientWidth","get").mockReturnValue(300);
  render(<SafeMarkdown>{"| |日期|\n|---|---|\n| | |\n|清单|周五|"}</SafeMarkdown>);
  fireEvent.click(screen.getByRole("button",{name:"逐条查看"}));
  const rows=screen.getByRole("list");
  const captions=rows.querySelectorAll("summary");
  expect(captions[0]?.textContent).toContain("1");
  expect(captions[1]).toHaveTextContent("清单");
  expect(rows.querySelector("dt")?.textContent).toContain("1");
});
