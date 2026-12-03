// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LeaderModelOrder } from "../../src/renderer/LeaderModelOrder";

it("saves the explicit primary and fallback in order without changing the global model list", async () => {
  const updateSettings = vi.fn().mockResolvedValue({ joiModelSources: ["a", "b"] });
  render(
    <LeaderModelOrder
      api={{ updateSettings }}
      saved={["a"]}
      sources={[
        { sourceId: "a", displayName: "A", activeModel: { id: "alpha" } },
        { sourceId: "b", displayName: "B", activeModel: { id: "beta" } },
      ]}
    />,
  );
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "b" } });
  fireEvent.click(screen.getByRole("button", { name: /保存|Save/i }));
  await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ joiModelSources: ["a", "b"] }));
});
