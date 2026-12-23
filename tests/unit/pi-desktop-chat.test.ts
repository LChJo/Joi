import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@joi-pi/pi-ai";
import { PiDesktopChat } from "../../src/main/infrastructure/pi/pi-desktop-chat.js";
import { DomainError } from "../../src/main/domain/errors.js";

describe("J14, J15, J24 desktop Joi decisions", () => {
  const input = { message: "Create an editorial group", intent: "CREATE" as const, groups: [], members: [], history: [] };
  const pin = { turnId: "t", modelId: "m", modelRevisionId: "mr", sourceId: "primary", sourceRevisionId: "sr" };
  it("uses the same creation tool for conversation and dedicated calls and tries the backup", async () => {
    const provider = fauxProvider({ provider: "desktop-creation" });
    const models = createModels();
    models.setProvider(provider.provider);
    const responses = vi
      .spyOn(models, "completeSimple")
      .mockRejectedValueOnce({ status: 503 })
      .mockResolvedValue(
        fauxAssistantMessage(
          [fauxToolCall("create_group", { groupTitle: "Editorial", scope: "Write posts", partnerIds: ["a"] })],
          { stopReason: "toolUse" },
        ),
      );
    const fallback = vi.fn().mockResolvedValue({ ...pin, sourceId: "backup" });
    const runtime = new PiDesktopChat({
      sources: { selectInitial: () => Promise.resolve(pin), selectFallback: fallback },
      resolver: { resolve: () => Promise.resolve({ model: provider.getModel(), models, thinkingLevel: "off" }) },
    });
    for (const intent of ["CREATE", "AUTO"] as const) {
      expect(await runtime.decide({ ...input, intent })).toMatchObject({
        kind: "createGroup",
        groupTitle: "Editorial",
        partnerIds: ["a"],
      });
    }
    expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ currentSourceId: "primary", sideEffectStarted: false }));
    expect(responses.mock.calls.every((call) => call[1].tools?.some((tool) => tool.name === "create_group"))).toBe(true);
    expect(responses.mock.calls[0]?.[1].tools).toHaveLength(1);
  });
  it("J02 keeps independent deliverable excerpts from the structured routing response", async () => {
    const provider = fauxProvider({ provider: "desktop-deliveries" });
    const models = createModels();
    models.setProvider(provider.provider);
    const parts = [
      { taskTitle: "Cover", excerpt: "Draw the cover" },
      { taskTitle: "Draft", excerpt: "Write the story" },
    ];
    vi.spyOn(models, "completeSimple").mockResolvedValue(
      fauxAssistantMessage([fauxToolCall("start_task", { workbenchId: "weekly", taskTitle: "Weekly", deliverables: parts })], {
        stopReason: "toolUse",
      }),
    );
    const runtime = new PiDesktopChat({
      sources: { selectInitial: () => Promise.resolve(pin), selectFallback: () => Promise.resolve(null) },
      resolver: { resolve: () => Promise.resolve({ model: provider.getModel(), models, thinkingLevel: "off" }) },
    });
    expect(
      await runtime.decide({ ...input, intent: "AUTO", message: "Deliver separately: Draw the cover, Write the story" }),
    ).toMatchObject({ kind: "task", deliverables: parts });
  });
  it("distinguishes absent sources from a malformed model response", async () => {
    const provider = fauxProvider({ provider: "desktop-malformed" });
    const models = createModels();
    models.setProvider(provider.provider);
    vi.spyOn(models, "completeSimple").mockResolvedValue(fauxAssistantMessage([]));
    const initial = vi
      .fn()
      .mockRejectedValueOnce(new DomainError("model_source_not_ready", "Unavailable"))
      .mockResolvedValue(pin);
    const runtime = new PiDesktopChat({
      sources: { selectInitial: initial, selectFallback: () => Promise.resolve(null) },
      resolver: { resolve: () => Promise.resolve({ model: provider.getModel(), models, thinkingLevel: "off" }) },
    });
    expect(await runtime.decide(input)).toBeNull();
    await expect(runtime.decide(input)).rejects.toMatchObject({ code: "chat_invalid_proposal" });
  });
});
