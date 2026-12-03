// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LeaderModelOrder } from "../../src/renderer/LeaderModelOrder";

const sources = [
  { sourceId: "a", displayName: "A", activeModel: { id: "alpha" } },
  { sourceId: "b", displayName: "B", activeModel: { id: "beta" } },
];

it("defaults to the configured order and hides editing until expanded", () => {
  const updateSettings = vi.fn();
  render(<LeaderModelOrder api={{ updateSettings }} saved={[]} sources={sources} />);
  const disclosure = screen.getByRole("button", { name: /跟随配置顺序|Follow configured order/i });
  expect(disclosure).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  fireEvent.click(disclosure);
  expect(disclosure).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("combobox")).toBeInTheDocument();
  fireEvent.click(disclosure);
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(updateSettings).not.toHaveBeenCalled();
});

it("saves the explicit primary and fallback in order without changing the global model list", async () => {
  const updateSettings = vi.fn().mockResolvedValue({ joiModelSources: ["a", "b"] });
  render(
    <LeaderModelOrder
      api={{ updateSettings }}
      saved={["a"]}
      sources={sources}
    />,
  );
  const disclosure = screen.getByRole("button", { name: /自定义顺序|Custom order/i });
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  fireEvent.click(disclosure);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "b" } });
  fireEvent.click(screen.getByRole("button", { name: /保存|Save/i }));
  await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ joiModelSources: ["a", "b"] }));
});

it("restores the configured order only when the change is saved", async () => {
  const updateSettings = vi.fn().mockResolvedValue({ joiModelSources: [] });
  const onSaved = vi.fn();
  render(<LeaderModelOrder api={{ updateSettings }} saved={["b", "a"]} sources={sources} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", { name: /自定义顺序|Custom order/i }));
  fireEvent.click(screen.getByRole("button", { name: /恢复跟随配置顺序|Restore configured order/i }));
  expect(updateSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /保存模型顺序|Save model order/i }));
  await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ joiModelSources: [] }));
  expect(onSaved).toHaveBeenCalledWith([]);
});

it("preserves an unsaved independent order when saving fails", async () => {
  const updateSettings = vi.fn().mockRejectedValue(new Error("save failed"));
  const onSaved = vi.fn();
  render(<LeaderModelOrder api={{ updateSettings }} saved={[]} sources={sources} onSaved={onSaved} />);
  const disclosure = screen.getByRole("button", { name: /跟随配置顺序|Follow configured order/i });
  fireEvent.click(disclosure);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "b" } });
  fireEvent.click(screen.getByRole("button", { name: /保存模型顺序|Save model order/i }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(updateSettings).toHaveBeenCalledWith({ joiModelSources: ["b"] });
  expect(disclosure).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("B · beta")).toBeInTheDocument();
  expect(onSaved).not.toHaveBeenCalled();
});
