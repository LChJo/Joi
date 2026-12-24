// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ConsoleApp } from "../../src/renderer/Console";
import { fixture } from "./desktop-fixture";

it("J17 J19 groups one dispatch by partner and keeps the full assignments behind a single disclosure", async () => {
  const { api, chatTask } = fixture();
  const task = await chatTask("a");
  const job = task.assignments[0];
  if (!job) throw Error("Missing assignment");
  const long = "核对反馈 topic_129ab1513d56314445「上传失败」和附件，检查后给出排查建议";
  const next = "核对反馈 topic_789ca092183734ed49「导出失败」和附件，检查后给出排查建议";
  chatTask.mockResolvedValue({
    ...task,
    assignments: [
      { ...job, title: long, latest: [], phase: "WORKSPACE_QUEUED" },
      { ...job, workId: "b", title: next },
      { ...job, workId: "c", name: "小绘", partnerId: "cover", title: "搭配插图" },
      { ...job, workId: "d", name: "小播", partnerId: "publish", title: "挑选时段" },
    ],
  });
  render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "灵感周刊" }));
  fireEvent.click(await screen.findByRole("tab", { name: /采访提纲/u }));
  await screen.findByText("Original a");
  const card = screen.getByRole("article", { name: "本次任务分工" });
  const dispatch = within(card);
  expect(card.closest(".group-turn")).toHaveTextContent("Joi");
  expect(dispatch.getAllByText("小墨")).toHaveLength(1);
  expect(card).toHaveTextContent("上传失败");
  expect(card).toHaveTextContent("导出失败");
  expect(card).toHaveTextContent("小绘");
  expect(card).not.toHaveTextContent("topic_");
  const queued = document.querySelector(".agent-progress");
  expect(queued?.querySelector("strong")).toHaveTextContent("上传失败");
  expect(queued?.querySelector("strong")).not.toHaveTextContent("topic_");
  expect(queued?.querySelector(".work-summary")).toBeNull();
  const toggle = dispatch.getByRole("button", { name: "查看明细", expanded: false });
  fireEvent.click(toggle);
  expect(card).toHaveTextContent(long);
  expect(card).toHaveTextContent(next);
  expect(card).toHaveTextContent("小播");
  fireEvent.click(dispatch.getByRole("button", { name: "收起", expanded: true }));
  expect(card).not.toHaveTextContent("topic_");
  expect(document.querySelectorAll(".agent-progress")).toHaveLength(4);
});
