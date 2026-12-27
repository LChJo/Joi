// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { conclusionPreview } from "../../src/shared/desktop-chat";
import { ConsoleApp } from "../../src/renderer/Console";
import { SafeMarkdown } from "../../src/renderer/SafeMarkdown";
import { UserQuestionCard } from "../../src/renderer/UserQuestionCard";
import { fixture, goal, now } from "./desktop-fixture";
import type { UserQuestionDto } from "../../src/shared/user-questions";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const label = "发到「技术支持」oc_" + "0123456789abcdef".repeat(4) + "（用你的身份发送）";
const question: UserQuestionDto = {
  scope: { kind: "GOAL", id: "a" }, kind: "QUESTION", ownerId: "a", questionId: "qr",
  version: 9, sourceName: "小墨", question: "请扫码\n\n![登录码](<images/sign in.png>)",
  status: "ACTIVE", options: [{ id: "target", label, recommended: true, description: "oc_" + "c".repeat(96) }],
  allowCustom: true, multiSelect: false, defaultAnswer: "", defaultOptionIds: [], delivery: "PENDING", createdAt: now,
};

it("J28b shows labels instead of image bytes in truncated summaries and queued questions", () => {
  const prompt = "请扫码 ![登录码](" + png + ")";
  expect(conclusionPreview(prompt.slice(0, -10))).toBe("请扫码 登录码");
  const { container } = render(<UserQuestionCard compact question={{ ...question, status: "QUEUED", question: prompt }} onAnswer={vi.fn()} />);
  expect(screen.getByRole("article", { name: "请扫码 登录码" })).toBeVisible();
  expect(container.textContent).not.toContain("base64");
  fireEvent.click(screen.getByText("请扫码 登录码"));
  expect(screen.getByRole("img", { name: "登录码" })).toBeVisible();
});

it("J28b displays report thumbnails on the home receipt under the report owner", async () => {
  const { api, data } = fixture();
  const show = vi.spyOn(api, "previewMessageImage").mockResolvedValue({ dataUrl: png });
  data.reports.push({ goalId: "a", resultId: "r1", status: "COMPLETED", completedAt: now, version: 1,
    summary: "报告", previewImages: [{ alt: "数据图", path: "charts/data.png" }] });
  render(<ConsoleApp api={api} />);
  expect(await screen.findByRole("img", { name: "数据图" })).toBeVisible();
  expect(show).toHaveBeenCalledWith("weekly", { source: "GOAL", sourceId: "a", path: "charts/data.png" });
});

it("J28b displays an embedded raster and enlarges it, without putting the payload into previews or URLs", async () => {
  const body = "登录\n\n![扫码](" + png + ")";
  const { container, rerender } = render(<SafeMarkdown>{body}</SafeMarkdown>);
  const image = screen.getByRole("img", { name: "扫码" });
  expect(image).toHaveAttribute("src", png);
  expect(container.textContent).not.toContain("base64");
  fireEvent.click(image);
  expect(await screen.findByRole("dialog")).toBeVisible();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  rerender(<SafeMarkdown preview>{body}</SafeMarkdown>);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("扫码");
  expect(container.textContent).not.toContain("base64");
});

it("J28b preserves labels for broken and disallowed images and never enables executable links", () => {
  const bad = ["file:///C:/tmp/secret.png", "https://example.invalid/tracker.png", "//example.invalid/x.jpg",
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", "data:image/png;base64,PHN2Zz4=", "javascript:alert(1)",
    "../secret.png", "unscoped.png"];
  const { container, rerender } = render(<SafeMarkdown>{bad.map((src, i) => `![alt${String(i)}](${src})`).join("\n\n")
    + "\n\n[bad](" + png + ")\n\n<img src=x onerror=alert(1)>"}</SafeMarkdown>);
  expect(container.querySelector("img, a, svg")).toBeNull();
  bad.forEach((_, i) => expect(container.textContent).toContain("alt" + String(i)));
  rerender(<SafeMarkdown>{"![失效的图片](" + png + ")"}</SafeMarkdown>);
  fireEvent.error(screen.getByRole("img"));
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("失效的图片");
});

it("J28b shows an image in native confirmation prompts while retaining the real input controls", () => {
  render(<UserQuestionCard question={{...question, kind: "CONFIRM", explicitApproval: true, question: "扫码\n![确认图片](" + png + ")"}} onAnswer={vi.fn()} />);
  expect(screen.getByRole("img", { name: "确认图片" })).toHaveAttribute("src", png);
  expect(screen.getByRole("radio")).toBeEnabled();
});

it("J28b retains an image from the current work while a plain follow-up choice is open", async () => {
  const { api, goals, chatTask } = fixture();
  const initial = await api.chatTask("a");
  const work = initial.assignments[0];
  if (!work) throw Error("Missing test work");
  const show = vi.spyOn(api, "previewMessageImage").mockResolvedValue({ dataUrl: png });
  chatTask.mockResolvedValue({
    ...initial,
    assignments: [{ ...work, latest: ["![扫码](code.png)", "请确认"], status: "WAITING_INPUT", pendingQuestion: { id: "qr", version: 9 } }],
  });
  goals[0] = { ...goal("a", "采访提纲"), status: "NEEDS_ATTENTION", clarification: { reasonCode: "question_required" },
    questions: [{ ...question, question: "是否已扫码？" }] };
  render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  expect(await screen.findByRole("img", { name: "扫码" })).toBeVisible();
  expect(show).toHaveBeenCalledTimes(1);
});

it("J28a J28b resolves a running partner's image in the correct work and preserves long choice ids on submission", async () => {
  const { api, goals, chatTask } = fixture();
  const initial = await api.chatTask("a");
  const work = initial.assignments[0];
  if (!work) throw Error("Missing test work");
  const show = vi.spyOn(api, "previewMessageImage").mockResolvedValue({ dataUrl: png });
  const answer = vi.spyOn(api, "answerQuestion").mockImplementation(() => new Promise(() => undefined));
  chatTask.mockResolvedValue({
    ...initial,
    assignments: [{ ...work, workId: "work-a", latest: [question.question], status: "WAITING_INPUT", pendingQuestion: { id: "qr", version: 9 } }],
  });
  goals[0] = { ...goal("a", "采访提纲"), status: "NEEDS_ATTENTION", clarification: { reasonCode: "question_required" },
    questions: [question] };
  render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  const img = await screen.findByRole("img", { name: "登录码" });
  expect(show).toHaveBeenCalledTimes(1);
  expect(img.closest(".agent-progress")).toHaveAttribute("data-job", "work-a");
  expect(show).toHaveBeenCalledWith("weekly", { source: "WORK", sourceId: "work-a", path: "images/sign in.png" });
  const choice = screen.getByRole("button", { name: /技术支持/u });
  expect(choice).toHaveTextContent(label);
  fireEvent.click(choice);
  expect(choice).toHaveAttribute("aria-pressed","true");
  expect(answer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "回答并继续" }));
  expect(answer).toHaveBeenCalledWith({kind:"GOAL",id:"a"}, "qr", {version:9,selectedOptionIds:["target"]});
});

it("J28b displays images alongside a live preview and doesn't reuse a stale response across assignments", async () => {
  const { api, chatTask } = fixture();
  const initial = await api.chatTask("a");
  const work = initial.assignments[0];
  if (!work) throw Error("Missing test work");
  let finish!: (v: {dataUrl:string}) => void;
  const show = vi.spyOn(api, "previewMessageImage").mockImplementation((_id, ref) =>
    ref.sourceId === "first" ? new Promise(resolve => { finish = resolve; }) : Promise.reject(Error("unavailable")));
  const latest = ["![扫码](qr.png)", "![外部](https://example.invalid/client.png)"];
  chatTask.mockResolvedValue({ ...initial, assignments: ["first", "second"].map(workId => ({
    ...work, workId, status: "RUNNING", latest,
  })) });
  const {container} = render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  await waitFor(() => expect(show).toHaveBeenCalledTimes(2));
  await act(async () => { finish({dataUrl: png}); await Promise.resolve(); });
  expect(container.querySelector('[data-job="first"] img[alt="扫码"]')).not.toBeNull();
  expect(container.querySelector('[data-job="second"] img[alt="扫码"]')).toBeNull();
  expect(container.querySelector('img[src^="http"]')).toBeNull();
});
