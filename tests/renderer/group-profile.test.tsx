// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConsoleApp } from "../../src/renderer/Console";
import { ApiError } from "../../src/renderer/api";
import { fixture, group, now } from "./desktop-fixture";

const original = { attachmentId: "old", filename: "guide.md", mimeType: "text/markdown", size: 300, createdAt: now };
const replacement = { ...original, attachmentId: "new", filename: "guide.txt", mimeType: "text/plain" };

async function openEditor() {
  const { api, data } = fixture();
  data.groups[0] = { ...group, profileAttachments: [original] };
  const save = vi.spyOn(api, "manageChat").mockResolvedValue(undefined);
  const upload = vi.spyOn(api, "uploadJoiAttachment").mockResolvedValue(replacement);
  render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: group.name }));
  fireEvent.click(screen.getByRole("button", { name: "群资料" }));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  return { save, upload, editor: within(screen.getByRole("dialog")) };
}

function selectFile(...names: string[]) {
  const picker = screen.getByRole("dialog").querySelector("input[type=file]");
  if (!picker) throw new Error("Missing group attachment picker");
  fireEvent.change(picker, { target: { files: names.map(name => new File(["reference"], name, { type: "text/plain" })) } });
}

it("J27 keeps valid text in a mixed selection and waits for uploads before saving", async () => {
  const { editor, save, upload } = await openEditor();
  expect(editor.getByRole("heading", { name: "附件" })).toBeVisible();
  upload.mockRejectedValueOnce(new ApiError("group_attachment_invalid", "Invalid file", 400));
  fireEvent.click(editor.getByRole("button", { name: "添加附件" }));
  selectFile("bad.txt", "guide.txt");
  const submit = editor.getByRole("button", { name: "保存" });
  expect(submit).toBeDisabled();
  expect(await editor.findByRole("alert")).toHaveTextContent("UTF-8");
  expect(editor.getByText("guide.txt")).toBeVisible();
  expect(editor.getByText("guide.md")).toBeVisible();
  fireEvent.click(submit);
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    action: "rename", workbenchId: group.workbenchId, name: group.name, profileAttachmentIds: ["old", "new"],
  }));
});

it("J27 allows clearing the description and keeps the file list when saving only text", async () => {
  const { editor, save } = await openEditor();
  const scope = editor.getByRole("textbox", { name: "群资料" });
  const submit = editor.getByRole("button", { name: "保存" });
  fireEvent.change(scope, { target: { value: "a".repeat(1001) } });
  expect(submit).toBeDisabled();
  fireEvent.change(scope, { target: { value: "" } });
  fireEvent.click(submit);
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    action: "rename", workbenchId: group.workbenchId, name: group.name, scopeSummary: "",
  }));
});

it("J27 edits the group name and description and stores a replacement before saving the group", async () => {
  const { editor, save, upload } = await openEditor();
  const name = editor.getByRole("textbox", { name: "群名称" });
  const description = editor.getByRole("textbox", { name: "群资料" });
  expect(name).toHaveValue(group.name);
  expect(description).toHaveValue(group.scopeSummary);
  fireEvent.change(name, { target: { value: "周刊" } });
  fireEvent.change(description, { target: { value: "每周发布\n例会纪要" } });
  fireEvent.click(editor.getByRole("button", { name: "更新 guide.md" }));
  selectFile("guide.txt");
  expect(upload).toHaveBeenCalledOnce();
  expect(await editor.findByText("guide.txt")).toBeVisible();
  expect(editor.queryByText("guide.md")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(editor.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    action: "rename", workbenchId: group.workbenchId, name: "周刊", scopeSummary: "每周发布\n例会纪要", profileAttachmentIds: ["new"],
  }));
});

it("J27 preserves the existing file on update failure, supports removal and cancels changes", async () => {
  const { editor, save, upload } = await openEditor();
  upload.mockRejectedValueOnce(new Error("failed upload"));
  fireEvent.click(editor.getByRole("button", { name: "更新 guide.md" }));
  selectFile("fail.txt");
  expect(await editor.findByRole("alert")).toBeVisible();
  expect(editor.getByText("guide.md")).toBeVisible();
  fireEvent.click(editor.getByRole("button", { name: "删除 guide.md" }));
  expect(editor.queryByText("guide.md")).toBeNull();
  fireEvent.click(editor.getByRole("button", { name: "取消" }));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByText("guide.md")).toBeVisible();
});

it("J27 saves an explicit empty file list from the group menu and leaves unrelated fields untouched", async () => {
  const { editor, save } = await openEditor();
  fireEvent.click(editor.getByRole("button", { name: "取消" }));
  fireEvent.click(within(screen.getByRole("complementary", { name: "聊天" })).getByRole("button", { name: "灵感周刊的更多操作" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "删除 guide.md" }));
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    action: "rename", workbenchId: group.workbenchId, name: group.name, profileAttachmentIds: [],
  }));
});
