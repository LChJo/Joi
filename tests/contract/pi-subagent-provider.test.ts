import { getExternalJobProvider, validateExternalJobResult } from "pi-subagents/external-job-provider";
import { resolveSubagentCapabilityCeiling } from "pi-subagents/capability-ceiling";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createJoiSubagentTools } from "../../src/main/infrastructure/pi/joi-subagent-tools.js";
import { createPartnerRevision } from "../../src/main/domain/partners/partner.js";
import type { ConversationChild, ConversationChildInput, ConversationSubagentPort } from "../../src/main/application/ports/conversation-subagents.js";

it("CHAT-22 binds the package provider and capability ceiling to the actual Pi session and preserves terminal identity", async () => {
  const parentTurnId = "synthetic-parent";
  const input = { parentTurnId, revision: createPartnerRevision({ capabilities: [], createdAt: "2026-11-19T00:00:00Z", displayName: "Synthetic", kind: "local-pi", partnerId: "p", partnerRevisionId: "r", registryRevision: 1, skills: [], tools: [] }),
    request: { actionId: parentTurnId, workId: parentTurnId, workbenchId: "wb", contextSnapshotId: "snapshot", taskProjection: "Synthetic", conversationId: "chat" },
    sourcePin: { turnId: parentTurnId, modelId: "m", modelRevisionId: "mr", sourceId: "s", sourceRevisionId: "sr" } };
  let child: ConversationChild = { ...input, callId: "call", task: "Inspect", childId: "child", status: "QUEUED" };
  const start = vi.fn((value: ConversationChildInput) => { child = { ...child, ...value };return Promise.resolve(child); });
  const port: ConversationSubagentPort = {
    start, list: () => Promise.resolve([child]), cancel: () => Promise.resolve(), settle: () => Promise.resolve([child]),
  };
  const root = await mkdtemp(path.join(tmpdir(), "joi-child-results-"));
  const tools = createJoiSubagentTools(port, input, ["read"], undefined, root);
  try {
    tools.bindSession("synthetic-sdk-session", process.cwd());
    expect(resolveSubagentCapabilityCeiling("synthetic-sdk-session")).toMatchObject({ allowedTools: ["read"], allowedAgents: ["joi-worker"], denyExtensions: true });
    expect(resolveSubagentCapabilityCeiling(parentTurnId)).toBeUndefined();
    const provider = getExternalJobProvider(`joi-${parentTurnId}`);
    if (provider === undefined) throw new Error("Expected registered provider");
    const job = { prompt: "Inspect", promptDigest: "digest", cwd: process.cwd(), runId: "call", stepIndex: 0, agent: "joi-worker", options: {}, sessionId: "synthetic-sdk-session" };
    await expect(provider.start({ ...job, sessionId: "another" })).rejects.toMatchObject({ code: "subagent_session_mismatch" });
    await expect(provider.start({ ...job, cwd: "foreign-workspace" })).rejects.toMatchObject({ code: "subagent_session_mismatch" });
    await expect(provider.start({ ...job, agent: "another" })).rejects.toMatchObject({ code: "subagent_session_mismatch" });
    expect(start).not.toHaveBeenCalled();
    expect(await provider.start(job)).toEqual({ providerJobId: "child", state: "queued" });
    expect(start).toHaveBeenCalledWith({ ...input, callId: "call", task: "Inspect" });
    child = { ...child, status: "COMPLETED", body: "Complete result" };
    expect(validateExternalJobResult(provider.name, await provider.result("child"))).toEqual({ providerJobId: "child", state: "completed", output: "Complete result" });
    const artifacts = [{ name: "report.md", size: 12, artifactRef: "workspace:reports/report.md" }];
    child = { ...child, artifacts };
    expect(validateExternalJobResult(provider.name, await provider.result("child")).output).toContain("workspace:reports/report.md");
    const body = "x".repeat(1024 * 1024 + 1);
    child = { ...child, body };
    const large = validateExternalJobResult(provider.name, await provider.result("child"));
    expect(large.output).toBeUndefined();
    expect(large.artifactPath).toBeDefined();
    if (large.artifactPath === undefined) throw new Error("Expected private result artifact");
    expect(path.dirname(large.artifactPath)).toBe(root);
    expect(JSON.parse(await readFile(large.artifactPath,"utf8"))).toEqual({ body, artifacts });
    const status = tools.tools.find(tool => tool.name === "subagent_status");
    if (status === undefined) throw new Error("Expected scoped child status tool");
    const result = await status.execute("read-result", { childId: "child" });
    expect(JSON.stringify(result)).toContain("workspace:reports/report.md");
    expect(JSON.stringify(result)).not.toContain(root);
    child = { ...child, status: "INTERRUPTED" };
    expect(await provider.reattach("child")).toMatchObject({ providerJobId: "child", state: "failed", failureCode: "subagent_interrupted" });
    expect(start).toHaveBeenCalledTimes(1);
  } finally { await tools.close(false);await rm(root,{ recursive: true,force: true }); }
  expect(getExternalJobProvider(`joi-${parentTurnId}`)).toBeUndefined();
  expect(resolveSubagentCapabilityCeiling("synthetic-sdk-session")).toBeUndefined();
});
