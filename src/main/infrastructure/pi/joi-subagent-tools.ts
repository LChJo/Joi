import type { AgentTool } from "@joi-pi/pi-agent-core";
import { Type } from "typebox";
import type { ConversationChild,ConversationChildInput,ConversationSubagentPort } from "../../application/ports/conversation-subagents.js";
import { DomainError } from "../../domain/errors.js";
import { builtInAgents } from "./joi-sdk-builtins.js";
import { isPiQuestionShutdown } from "./pi-user-question-ui.js";

function state(status: ConversationChild["status"]) {
  return status === "QUEUED" ? "queued" : status === "RUNNING" ? "running" : status === "COMPLETED" ? "completed" : status === "CANCELED" ? "stopped" : "failed";
}

function handle(child: ConversationChild) {
  return { providerJobId: child.childId,state: state(child.status),
    ...(child.status === "INTERRUPTED" ? { failureCode: "subagent_interrupted",failureMessage: "Child execution was interrupted. Its effects are not safe to replay automatically." } : {}),
    ...(child.status === "FAILED" ? { failureCode: "subagent_execution_failed",failureMessage: "Child execution did not complete." } : {}),
  };
}

// The SDK's CLI executor spawns a process. Desktop children use the same roles in
// the parent's durable execution context, with no project or user role discovery.
export function createJoiSubagentTools(port: ConversationSubagentPort, input: Omit<ConversationChildInput, "callId" | "task">, allowedTools: readonly string[], signal?: AbortSignal) {
  const parent = input.parentTurnId;
  let closed = false;
  const own = async (id: string) => {
    const child = (await port.list(parent)).find(child => child.parentTurnId === parent && child.childId === id);
    if (child === undefined) throw new DomainError("subagent_not_found", "Child does not belong to this conversation turn.");
    return child;
  };
  const abort = () => { if (!isPiQuestionShutdown(signal)) void port.cancel(parent); };
  signal?.addEventListener("abort", abort, { once: true });
  const tools: AgentTool[] = [
    {
      name: "subagent", label: "Delegate",
      description: "Delegate a task with the current model, workspace and permissions. Default agent is worker. Do not replay interrupted tasks. "
        + builtInAgents.map(role => `${role.name}: ${role.description}`).join(". "),
      parameters: Type.Object({
        task: Type.String({ minLength: 1, maxLength: 64000 }),
        agent: Type.Optional(Type.Union(builtInAgents.map(role => Type.Literal(role.name)))),
      }),
      execute: async (callId, raw) => {
        if (closed) throw new DomainError("subagent_session_mismatch", "This Pi session is closed.");
        signal?.throwIfAborted();
        const { agent = "worker", task } = raw as { agent?: string; task: string };
        const role = builtInAgents.find(candidate => candidate.name === agent);
        if (!role) throw new DomainError("subagent_unknown_agent", "Choose a built-in SDK agent.");
        const tools = allowedTools.filter(name => role.tools === undefined || role.tools.includes(name));
        const requiredContext = [input.request.requiredContext, `SDK subagent role: ${role.name}\n${role.systemPrompt}`].filter(Boolean).join("\n\n");
        const child = await port.start({
          ...input, callId, task,
          revision: { ...input.revision, toolPolicyMode: "CUSTOM", tools },
          request: { ...input.request, requiredContext },
        });
        if (child.status === "QUEUED" || child.status === "RUNNING") await port.settle(parent);
        const durable = await own(child.childId);
        const receipt = { ...handle(durable), output: durable.body, artifacts: durable.artifacts?.length ? durable.artifacts : undefined };
        return { content: [{ type: "text", text: JSON.stringify(receipt) }], details: {} };
      },
    },
    { name: "subagent_status",label: "Child status",description: "Read child status and full completed results for this parent turn.",parameters: Type.Object({ childId: Type.Optional(Type.String()) }),
      execute: async (_id,raw) => {
        const id = (raw as { childId?: string }).childId;
        const result = id === undefined ? await port.list(parent) : [await own(id)];
        return { content: [{ type: "text",text: JSON.stringify(result.map(({ childId,status,body,artifacts }) => ({ childId,status,body,artifacts }))) }],details: {} };
      } },
    { name: "subagent_cancel",label: "Cancel child",description: "Cancel a child owned by this parent turn.",parameters: Type.Object({ childId: Type.String() }),execute: async (_id,raw) => {
      const id = (raw as { childId: string }).childId;await own(id);await port.cancel(parent,id);
      return { content: [{ type: "text",text: "Child cancellation requested. Wait for settlement before concluding." }],details: {} };
    } },
  ];
  return { tools,
    close: async (cancel: boolean) => {
      closed = true;
      try {
        try { if (cancel && !isPiQuestionShutdown(signal)) await port.cancel(parent); }
        finally { await port.settle(parent); }
      } finally { signal?.removeEventListener("abort", abort); }
    },
  };
}
