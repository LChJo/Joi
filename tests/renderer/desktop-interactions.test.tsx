// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useHorizontalSelection, useTabPan } from "../../src/renderer/useHorizontalSelection";
import { SplitHandle } from "../../src/renderer/SplitHandle";
import { CardActionsMenu } from "../../src/renderer/CardActionsMenu";
import { MailEditor, MailDownloads } from "../../src/renderer/MailAttachments";
import { useTheme } from "../../src/renderer/useTheme";
import { SafeMarkdown } from "../../src/renderer/SafeMarkdown";
import { ConsoleApp } from "../../src/renderer/Console";
import { fixture, goal, group } from "./desktop-fixture";

function Strip({ selected, choose }: { selected?: string; choose: () => void }) {
  const ref = useHorizontalSelection<HTMLDivElement>(selected, 2);
  return (
    <div ref={ref} role="tablist" {...useTabPan()}>
      {["one", "two"].map((key) => (
        <button key={key} role="tab" aria-selected={selected === key} onClick={choose}>
          {key}
        </button>
      ))}
    </div>
  );
}
const pointer = { button: 0, pointerId: 5, pointerType: "mouse", clientX: 120, isPrimary: true };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function observer() {
  const resize = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        resize.mockImplementation(cb);
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  return { resize, disconnect };
}
afterEach(() => vi.unstubAllGlobals());

describe("J23 CHAT-49 overflowing tasks", () => {
  it("pans from the label or empty strip, suppressing only the click after dragging", () => {
    const choose = vi.fn();
    render(<Strip choose={choose} />);
    const bar = screen.getByRole("tablist");
    const tab = screen.getByText("one");
    const captureTab = vi.fn(),
      captureBar = vi.fn();
    tab.setPointerCapture = captureTab;
    bar.setPointerCapture = captureBar;
    fireEvent.pointerDown(tab, pointer);
    Object.defineProperties(bar, { scrollWidth: { value: 700 }, clientWidth: { value: 350 } });
    for (const other of [{ pointerType: "touch" }, { isPrimary: false }, { button: 2 }, { altKey: true }])
      fireEvent.pointerDown(tab, { ...pointer, ...other });
    expect(captureTab).not.toHaveBeenCalled();
    fireEvent.pointerDown(tab, pointer);
    expect(captureTab).toHaveBeenCalledWith(5);
    fireEvent.pointerMove(bar, { ...pointer, clientX: 118 });
    fireEvent.pointerMove(bar, { ...pointer, pointerId: 4, clientX: 40 });
    expect(bar.scrollLeft).toBe(0);
    fireEvent.pointerMove(bar, { ...pointer, clientX: 80 });
    fireEvent.pointerMove(bar, { ...pointer, clientX: 50 });
    expect(bar.scrollLeft).toBe(70);
    fireEvent.pointerUp(bar, { ...pointer, pointerId: 4 });
    expect(bar.dataset.panning).toBe("true");
    fireEvent.pointerUp(bar, pointer);
    expect(bar.dataset.panning).toBeUndefined();
    fireEvent.click(tab, { detail: 1 });
    expect(choose).not.toHaveBeenCalled();
    fireEvent.click(tab, { detail: 0 });
    expect(choose).toHaveBeenCalledOnce();
    fireEvent.pointerDown(bar, pointer);
    expect(captureBar).toHaveBeenCalledWith(5);
    fireEvent.pointerCancel(bar, pointer);
    fireEvent.pointerMove(bar, { ...pointer, clientX: 100 });
    expect(bar.scrollLeft).toBe(70);
  });
  it("reveals either clipped edge on resize and resets an empty selection", () => {
    const { resize, disconnect } = observer();
    const choose = vi.fn();
    const ui = render(<Strip choose={choose} selected="one" />);
    const bar = screen.getByRole("tablist");
    bar.getBoundingClientRect = () => new DOMRect(100, 0, 300, 30);
    const tab = screen.getByText("one");
    tab.getBoundingClientRect = () => new DOMRect(370, 0, 90, 30);
    resize();
    expect(bar.scrollLeft).toBe(60);
    tab.getBoundingClientRect = () => new DOMRect(80, 0, 90, 30);
    resize();
    expect(bar.scrollLeft).toBe(40);
    ui.rerender(<Strip choose={choose} />);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(bar.scrollLeft).toBe(0);
  });
  it("navigates search results with the keyboard and dismisses without changing tasks", async () => {
    const { api, goals } = fixture();
    goals.push(...Array.from({ length: 12 }, (_, i) => goal("extra-" + String(i), "Review " + String(i))));
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: group.name }));
    const current = screen.getByRole("tab", { selected: true });
    click("切换任务");
    const input = screen.getByRole("searchbox", { name: "搜索任务" });
    fireEvent.change(input, { target: { value: "missing" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "review" } });
    const options = screen.getAllByRole("option");
    const first = options[0],
      last = options.at(-1);
    if (!first || !last) throw Error("Missing tasks");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Home" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "End" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Home" });
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByRole("button", { name: "切换任务" })).toHaveFocus();
    click("切换任务");
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(current).toHaveAttribute("aria-selected", "true");
  });
});

describe("accessible desktop controls", () => {
  it("tracks system color changes and restores desktop motion preferences", () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => media);
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key),
      setItem: (key: string, value: string) => data.set(key, value),
    });
    const first = renderHook(useTheme);
    act(() => {
      first.result.current.choose("system");
      first.result.current.chooseMotion("off");
    });
    expect(first.result.current.dark).toBe(false);
    first.unmount();
    const { result } = renderHook(useTheme);
    expect(result.current).toMatchObject({ value: "system", motion: "off" });
    act(() => {
      media.matches = true;
      media.dispatchEvent(new Event("change"));
    });
    expect(result.current.dark).toBe(true);
    act(() => result.current.choose("light"));
    expect(result.current.dark).toBe(false);
  });
  it("allows local display adjustments without storage access", () => {
    vi.stubGlobal("localStorage", undefined);
    const { result } = renderHook(useTheme);
    expect(result.current).toMatchObject({ value: "light", motion: "system" });
    act(() => {
      result.current.choose("dark");
      result.current.chooseMotion("on");
    });
    expect(result.current).toMatchObject({ dark: true, motion: "on" });
  });
  it.each([
    ["drawer", -1],
    ["rail", 1],
  ] as const)("resizes the %s with primary pointer capture and keyboard", (panel, sign) => {
    const change = vi.fn();
    render(<SplitHandle panel={panel} value={350} min={250} max={600} change={change} />);
    const bar = screen.getByRole("separator");
    const capture = vi.fn(),
      release = vi.fn();
    bar.setPointerCapture = capture;
    bar.releasePointerCapture = release;
    bar.hasPointerCapture = (id) => id === 5;
    fireEvent.pointerDown(bar, { ...pointer, button: 1 });
    fireEvent.pointerMove(bar, pointer);
    expect(capture).not.toHaveBeenCalled();
    fireEvent.pointerDown(bar, pointer);
    expect(bar).toHaveClass("dragging");
    fireEvent.pointerMove(bar, { ...pointer, pointerId: 7 });
    expect(change).not.toHaveBeenCalled();
    fireEvent.pointerMove(bar, { ...pointer, clientX: 155 });
    expect(change).toHaveBeenCalledWith(350 + 35 * sign);
    fireEvent.pointerCancel(bar, pointer);
    fireEvent.lostPointerCapture(bar, { ...pointer, pointerId: 7 });
    expect(release).toHaveBeenCalledOnce();
    expect(bar).not.toHaveClass("dragging");
    fireEvent.keyDown(bar, { key: "Home" });
    fireEvent.keyDown(bar, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(bar, { key: "ArrowLeft" });
    fireEvent.keyDown(bar, { key: "End" });
    fireEvent.keyDown(bar, { key: "Tab" });
    fireEvent.doubleClick(bar);
    expect(change.mock.calls.slice(1)).toEqual([[250], [350 + 40 * sign], [350 - 12 * sign], [600], []]);
  });
  it("wraps keyboard focus, skips disabled actions and returns focus on escape", () => {
    const run = vi.fn();
    render(
      <CardActionsMenu
        label="source"
        disabled={false}
        items={[
          { label: "edit", run },
          { label: "blocked", disabled: true, run },
          { label: "remove", danger: true, run },
        ]}
      />,
    );
    const trigger = screen.getByRole("button");
    fireEvent.keyDown(trigger, { key: "Tab" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByText("edit")).toHaveFocus();
    for (const [key, label] of [
      ["ArrowUp", "remove"],
      ["ArrowDown", "edit"],
      ["End", "remove"],
      ["Home", "edit"],
      ["Space", "edit"],
    ] as const) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key });
      expect(screen.getByText(label)).toHaveFocus();
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.blur(screen.getByText("edit"), { relatedTarget: document.body });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
describe("J29 and J34 mail contents", () => {
  it("preserves text paste, accepts clipboard file items and recovers after a failed upload", async () => {
    const add = vi.fn().mockRejectedValueOnce(new Error("failed"));
    const remove = vi.fn();
    const files = [
      { filename: "a", size: 1536 },
      { filename: "b", size: 1048576 },
    ];
    const editor = (disabled: boolean) => (
      <MailEditor add={add} remove={remove} disabled={disabled} files={files}>
        <textarea />
      </MailEditor>
    );
    const ui = render(editor(false));
    const field = screen.getByRole("textbox");
    expect(screen.getByText("1.5 KB")).toBeVisible();
    expect(screen.getByText("1 MB")).toBeVisible();
    const picker = vi.spyOn(screen.getByLabelText("添加附件"), "click");
    click("添加附件");
    expect(picker).toHaveBeenCalledOnce();
    const text = { types: ["text/plain"], items: [{ kind: "string" }] };
    expect(fireEvent.paste(field, { clipboardData: text })).toBe(true);
    expect(fireEvent.dragOver(field, { dataTransfer: text })).toBe(true);
    expect(fireEvent.drop(field, { dataTransfer: {} })).toBe(true);
    const file = new File(["item"], "item.txt");
    const dataTransfer = { types: ["Files"], items: [{ kind: "file", getAsFile: () => file }], dropEffect: "" };
    fireEvent.dragOver(field, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("copy");
    expect(screen.getByRole("status")).toHaveTextContent("松开即可添加附件");
    fireEvent.dragLeave(field);
    expect(screen.getByRole("status")).toHaveTextContent("/ 8 MB");
    fireEvent.paste(field, { clipboardData: dataTransfer });
    expect(await screen.findByRole("alert")).toHaveTextContent("无法读取附件");
    expect(add).toHaveBeenCalledWith([file]);
    click("移除 b");
    expect(remove).toHaveBeenCalledWith(1);
    expect(screen.queryByRole("alert")).toBeNull();
    ui.rerender(editor(true));
    fireEvent.dragOver(field, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("none");
    fireEvent.drop(field, { dataTransfer });
    expect(add).toHaveBeenCalledOnce();
  });
  it("exposes failed downloads without preventing a retry", async () => {
    const load = vi.fn().mockRejectedValue(new Error());
    render(<MailDownloads files={[{ filename: "file", size: 2000 }]} load={load} />);
    click("下载 file");
    expect(await screen.findByText(/附件下载失败/)).toBeVisible();
    click("下载 file");
    await screen.findByText(/附件下载失败/);
    expect(load.mock.calls).toEqual([[0], [0]]);
  });
  it("preserves empty column and row labels while allowing narrow tables to page both ways", () => {
    const { resize } = observer();
    render(<SafeMarkdown>{"|#||\n|---|---|\n|1|**alpha**|\n| | |\n|beta|two|"}</SafeMarkdown>);
    const table = screen.getByRole("table");
    const box = table.parentElement,
      column = table.querySelector("th");
    if (!box || !column) throw Error("Missing table header");
    Object.defineProperties(box, {
      clientWidth: { value: 300 },
      scrollWidth: { value: 555 },
      clientHeight: { value: 100 },
      scrollHeight: { value: 400 },
    });
    Object.defineProperty(column, "offsetWidth", { value: 50 });
    act(() => {
      resize();
    });
    expect(box.dataset.pinned).toBe("true");
    click("向右查看更多列");
    expect(box.scrollLeft).toBe(212);
    fireEvent.scroll(box);
    click("向左查看更多列");
    expect(box.scrollLeft).toBe(0);
    click("逐条查看");
    expect(screen.getByText("第 2 条")).toBeInTheDocument();
    expect(screen.getAllByText("第 2 列")).toHaveLength(3);
    fireEvent.click(screen.getByText("alpha", { selector: "summary span" }));
    click("放大表格");
    expect(screen.getByRole("dialog")).toHaveTextContent("alpha");
  });
});
