import type { AgentTool } from "@earendil-works/pi-agent-core";
import { createHash } from "node:crypto";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import path from "node:path";
import { Type } from "typebox";
import { getExternalJobProvider,registerExternalJobProvider,validateExternalJobHandle,validateExternalJobResult,type ExternalJobHandle,type ExternalJobProvider,type ExternalJobState } from "pi-subagents/external-job-provider";
import { registerSubagentCapabilityCeiling,type SubagentCapabilityCeilingHandle } from "pi-subagents/capability-ceiling";
import type { ConversationChild,ConversationChildInput,ConversationSubagentPort } from "../../application/ports/conversation-subagents.js";
import { DomainError } from "../../domain/errors.js";
import { summaryCandidateKey } from "./pi-compaction.js";
import { isPiQuestionShutdown } from "./pi-user-question-ui.js";

function state(status: ConversationChild["status"]): ExternalJobState {
  return status === "QUEUED" ? "queued" : status === "RUNNING" ? "running" : status === "COMPLETED" ? "completed" : status === "CANCELED" ? "stopped" : "failed";
}

function handle(child: ConversationChild): ExternalJobHandle {
  return { providerJobId: child.childId,state: state(child.status),
    ...(child.status === "INTERRUPTED" ? { failureCode: "subagent_interrupted",failureMessage: "Child execution was interrupted. Its effects are not safe to replay automatically." } : {}),
    ...(child.status === "FAILED" ? { failureCode: "subagent_execution_failed",failureMessage: "Child execution did not complete." } : {}),
  };
}

const INLINE_RESULT_LIMIT = 1024 * 1024;

async function privateResultArtifact(root: string,child: ConversationChild): Promise<string> {
  const content = JSON.stringify({ body: child.body ?? "",artifacts: child.artifacts ?? [] });
  const key = createHash("sha256").update(JSON.stringify([child.parentTurnId,child.childId,content])).digest("hex");
  const directory = path.resolve(root);
  const file = path.join(directory,`${key}.json`);
  try {
    await mkdir(directory,{ recursive: true,mode: 0o700 });
    try { await writeFile(file,content,{ flag: "wx",mode: 0o600,encoding: "utf8" }); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST") || await readFile(file,"utf8") !== content) throw error;
    }
  } catch {
    throw new DomainError("subagent_result_artifact_unavailable","The private child result artifact is unavailable. The durable result remains available.");
  }
  return file;
}

/** The bundled package's external-job protocol runs through Joi's durable, permission-bound host. */
export function createJoiSubagentTools(port: ConversationSubagentPort,input: Omit<ConversationChildInput,"callId" | "task">,allowedTools: string[],signal?: AbortSignal,privateResultsDirectory?: string) {
  const parent = input.parentTurnId;
  let binding: { sessionId: string;cwd: string } | undefined;
  let ceiling: SubagentCapabilityCeilingHandle | undefined;
  let unregister: (() => void) | undefined;
  const own = async (id: string) => {
    const child = (await port.list(parent)).find(child => child.childId === id);
    if (child === undefined) throw new DomainError("subagent_not_found","Child does not belong to this conversation turn.");
    return child;
  };
  const provider: ExternalJobProvider = {
    name: `joi-${parent}`,
    start: async job => {
      if (binding === undefined || (job.sessionId !== undefined && job.sessionId !== binding.sessionId) || path.resolve(job.cwd) !== binding.cwd || job.agent !== "joi-worker" || job.stepIndex !== 0 || Object.keys(job.options).length !== 0)
        throw new DomainError("subagent_session_mismatch","Child delegation does not match its bound Pi session and capabilities.");
      return validateExternalJobHandle(provider.name,handle(await port.start({ ...input,callId: job.runId,task: job.prompt })));
    },
    status: async id => validateExternalJobHandle(provider.name,handle(await own(id))),
    result: async id => {
      const child = await own(id);
      const body = child.body ?? "";
      const output = (child.artifacts?.length ?? 0) > 0 ? `${body}\n\nWorkspace artifacts:\n${JSON.stringify(child.artifacts)}`.trim() : body.trim();
      if (output.length > INLINE_RESULT_LIMIT || output.includes("\0")) {
        if (privateResultsDirectory === undefined) throw new DomainError("subagent_result_artifact_unavailable","The private child result directory is unavailable. The durable result remains available.");
        return validateExternalJobResult(provider.name,{ ...handle(child),artifactPath: await privateResultArtifact(privateResultsDirectory,child) });
      }
      return validateExternalJobResult(provider.name,{ ...handle(child),...(output === "" ? {} : { output }) });
    },
    reattach: async id => validateExternalJobHandle(provider.name,handle(await own(id))),
  };
  const abort = () => { if (!isPiQuestionShutdown(signal)) void port.cancel(parent); };
  signal?.addEventListener("abort",abort,{ once: true });
  const tools: AgentTool[] = [
    { name: "subagent",label: "Delegate",description: "Start a Pi child with your current model, workspace and permission ceiling. Children are durable; wait for their results before concluding. Do not replay an interrupted child automatically.",
      parameters: Type.Object({ task: Type.String({ minLength: 1,maxLength: 64000 }) }),execute: async (id,raw) => {
        const task = (raw as { task: string }).task;
        const registered = getExternalJobProvider(provider.name);
        if (registered !== provider || binding === undefined) throw new DomainError("subagent_session_mismatch","Child delegation is not bound to the current Pi session.");
        const child = await registered.start({ prompt: task,promptDigest: summaryCandidateKey(task),cwd: binding.cwd,sessionId: binding.sessionId,runId: id,stepIndex: 0,agent: "joi-worker",options: {} });
        if (child.state === "queued" || child.state === "running") await port.settle(parent);
        const durable = await own(child.providerJobId);
        const completed = await Promise.resolve(registered.result(child.providerJobId)).catch((error: unknown) => {
          if (error instanceof DomainError && error.code === "subagent_result_artifact_unavailable") return handle(durable);
          throw error;
        });
        const receipt = { ...handle(durable),...("output" in completed ? { output: completed.output } : {}) };
        return { content: [{ type: "text",text: JSON.stringify({ ...receipt,...(durable.body === undefined ? {} : { output: durable.body }),...((durable.artifacts?.length ?? 0) === 0 ? {} : { artifacts: durable.artifacts }) }) }],details: {} };
      } },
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
  const delivered = new Set<string>();
  return { tools,
    bindSession: (sessionId: string,cwd: string) => {
      if (binding !== undefined) throw new DomainError("subagent_session_mismatch","Child delegation already has a bound Pi session.");
      ceiling = registerSubagentCapabilityCeiling({ sessionId,source: "joi-host",ceiling: { allowedTools,allowedAgents: ["joi-worker"],denyExtensions: true } });
      unregister = registerExternalJobProvider(provider);
      binding = { sessionId,cwd: path.resolve(cwd) };
    },
    collect: async () => (await port.settle(parent)).filter(child => !delivered.has(child.childId)).map(child => {
      delivered.add(child.childId);return { childId: child.childId,status: child.status,...(child.body === undefined ? {} : { body: child.body }) };
    }),
    close: async (cancel: boolean) => {
      try {
        try { if (cancel && !isPiQuestionShutdown(signal)) await port.cancel(parent); }
        finally { await port.settle(parent); }
      } finally { signal?.removeEventListener("abort",abort);binding = undefined;unregister?.();ceiling?.dispose(); }
    },
  };
}
