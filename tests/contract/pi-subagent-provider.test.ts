import { createJoiSubagentTools } from "../../src/main/infrastructure/pi/joi-subagent-tools.js";
import { createPartnerRevision } from "../../src/main/domain/partners/partner.js";
import type { ConversationChild, ConversationChildInput, ConversationSubagentPort } from "../../src/main/application/ports/conversation-subagents.js";

it("CHAT-22 runs SDK roles under the parent tool policy and preserves durable results and ownership", async () => {
  const parentTurnId = "synthetic-parent";
  const input = { parentTurnId, revision: createPartnerRevision({ capabilities: [], createdAt: "2026-11-19T00:00:00Z", displayName: "Synthetic", kind: "local-pi", partnerId: "p", partnerRevisionId: "r", registryRevision: 1, skills: [], tools: [] }),
    request: { actionId: parentTurnId, workId: parentTurnId, workbenchId: "wb", contextSnapshotId: "snapshot", taskProjection: "Synthetic", conversationId: "chat" },
    sourcePin: { turnId: parentTurnId, modelId: "m", modelRevisionId: "mr", sourceId: "s", sourceRevisionId: "sr" } };
  let child: ConversationChild = { ...input, callId: "call", task: "Inspect", childId: "child", status: "COMPLETED", body: "x".repeat(1024 * 1024 + 1),
    artifacts: [{ name: "report.md", size: 12, artifactRef: "workspace:reports/report.md" }] };
  const start = vi.fn((value: ConversationChildInput) => { child = { ...child, ...value };return Promise.resolve(child); });
  const port: ConversationSubagentPort = {
    start, list: () => Promise.resolve([child]), cancel: () => Promise.resolve(), settle: () => Promise.resolve([child]),
  };

  const cancel = vi.spyOn(port, "cancel");
  const binding = createJoiSubagentTools(port, input, ["read", "write"]);
  const [delegate, status, stop] = binding.tools;
  if (!delegate || !status || !stop) throw new Error("Expected child tools");
  await expect(delegate.execute("foreign", { agent: "foreign", task: "Inspect" })).rejects.toMatchObject({ code: "subagent_unknown_agent" });
  expect(start).not.toHaveBeenCalled();
  const result = await delegate.execute("call", { agent: "planner", task: "Inspect" });
  expect(child.revision).toMatchObject({ toolPolicyMode: "CUSTOM", tools: ["read"] });
  expect(child.sourcePin).toEqual(input.sourcePin);
  expect(child.request.requiredContext).toMatch(/planner/i);
  expect(result.content).toEqual([{ type: "text", text: JSON.stringify({ providerJobId: "child", state: "completed", output: child.body, artifacts: child.artifacts }) }]);
  const persisted = await status.execute("read-result", { childId: "child" });
  expect(persisted.content).toEqual([{ type: "text", text: JSON.stringify([{ childId: "child", status: "COMPLETED", body: child.body, artifacts: child.artifacts }]) }]);
  await expect(stop.execute("stop", { childId: "foreign" })).rejects.toMatchObject({ code: "subagent_not_found" });
  expect(cancel).not.toHaveBeenCalled();
  await stop.execute("stop", { childId: "child" });
  expect(cancel).toHaveBeenCalledWith(parentTurnId, "child");
  child = { ...child, status: "INTERRUPTED" };
  expect(JSON.stringify((await status.execute("read-again", {})).content)).toContain("INTERRUPTED");
  expect(start).toHaveBeenCalledOnce();
  await binding.close(false);
  await expect(delegate.execute("closed", { task: "Inspect" })).rejects.toMatchObject({ code: "subagent_session_mismatch" });
});
