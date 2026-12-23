import type { Page } from "@playwright/test";
import type { ServerResponse } from "node:http";
export type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; name: string; input: Record<string, unknown>; id: string };

export function startReply(response: ServerResponse, sequence: number, blocks: Block[]) {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (event: Record<string, unknown>) =>
    response.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
  send({
    type: "message_start",
    message: {
      id: `synthetic-message-${String(sequence)}`,
      type: "message",
      role: "assistant",
      model: "synthetic-joi",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 0 },
    },
  });
  for (const [index, block] of blocks.entries()) {
    send({
      type: "content_block_start",
      index,
      content_block:
        block.type === "text" ? { type: "text", text: "" } : { type: "tool_use", id: block.id, name: block.name, input: {} },
    });
    send({
      type: "content_block_delta",
      index,
      delta:
        block.type === "text"
          ? { type: "text_delta", text: block.text }
          : { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
    });
    send({ type: "content_block_stop", index });
  }
  return () => {
    send({
      type: "message_delta",
      delta: { stop_reason: blocks.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    });
    send({ type: "message_stop" });
    response.end();
  };
}

export function reply(response: ServerResponse, sequence: number, blocks: Block[]) {
  startReply(response, sequence, blocks)();
}

export async function configure(page: Page, baseUrl: string) {
  const evidence = await connectModel(page, baseUrl, true);
  if (!evidence) throw new Error("missing_evidence_fixture");
  return evidence;
}

export async function connectModel(page: Page, baseUrl: string, withEvidence = false) {
  return page.evaluate(
    async ({ url, seedEvidence }) => {
      const bridge = window.digitalLifeDesktop;
      if (bridge === undefined) throw new Error("desktop_bridge_missing");
      const grant = await bridge.createBootstrapNonce();
      const origin = (await bridge.getRuntimeInfo()).apiOrigin;
      const bootstrap = await fetch(`${origin}/api/v1/auth/bootstrap`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: grant.nonce }),
      });
      if (!bootstrap.ok) throw new Error("bootstrap_failed");
      const { csrfToken } = (await bootstrap.json()) as { csrfToken: string };
      const post = async (route: string, body: object) => {
        const response = await fetch(`${origin}/api/v1${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`setup_failed:${route}:${String(response.status)}`);
        return response.status === 204 ? undefined : (response.json() as Promise<unknown>);
      };
      await post("/auth/setup", { password: "Disposable delivery check password" });
      const source = (await post("/model-sources", {
        kind: "generic-openai",
        protocol: "anthropic",
        accessMode: "custom",
        displayName: "Synthetic delivery model",
        modelId: "synthetic-joi",
        baseUrl: url,
        apiKey: "disposable-fixture-key",
        thinkingEffort: "off",
      })) as { sourceId: string };
      const validated = (await post(`/model-sources/${source.sourceId}/validate`, {})) as { status: string; reasonCode?: string };
      if (validated.status !== "READY") throw new Error(`model_validation_failed:${validated.reasonCode ?? "unknown"}`);
      if (!seedEvidence) return;
      const workbench = (await post("/workbenches", {
        name: "Synthetic delivery",
        personaSummary: "Return the confirmed result",
        projectLabel: "Synthetic checks",
        scopeSummary: "Disposable local verification",
      })) as { workbenchId: string };
      const partner = (await post("/partners", {
        kind: "local-pi",
        displayName: "Synthetic evidence partner",
        capabilities: [],
        skills: [],
        tools: [],
      })) as { partnerRevisionId: string };
      return { workbenchId: workbench.workbenchId, partnerRevisionId: partner.partnerRevisionId };
    },
    { url: baseUrl, seedEvidence: withEvidence },
  );
}
