import type { NativeAgentEvent } from "../../application/ports/native-agent-events.js";
import type { PartnerExecutionContext } from "../../application/ports/partner-instances.js";
import type { PartnerRunOutput } from "../../application/ports/partner-execution.js";
import { retainPartnerRunConversation } from "../../application/partners/partner-run-failure.js";
import type { AgentConversationDraft } from "../../application/partners/agent-conversation-presentation.js";
import { toolCallCommand, toolCallResultBody } from "../../application/partners/tool-trace-presentation.js";
import { collectChangedWorkspaceArtifacts, type WorkspaceSnapshot } from "../workspace/workspace-output-artifacts.js";

export function publishNativeProgress(onProgress: PartnerExecutionContext["onProgress"]): void {
  try { onProgress?.(); }
  catch { /* Progress observation cannot change the execution outcome. */ }
}

/** Private tool bodies never enter the safe event projection, even when storage is unavailable. */
export async function publishNativeToolTrace(onTrace: PartnerExecutionContext["onToolTrace"], input: {
  toolCallId: string; toolName: string; arguments: unknown; result: unknown; isError: boolean;
}): Promise<void> {
  if (onTrace === undefined) return;
  const command = toolCallCommand(input.toolName.toLowerCase(), input.arguments);
  const result = toolCallResultBody(input.result);
  try {
    await onTrace({ toolCallId: input.toolCallId, toolName: input.toolName, command: command.body, result: result.body,
      isError: input.isError, truncated: command.truncated || result.truncated });
  } catch { /* Debug storage cannot change the execution outcome. */ }
}

/** A failed native turn may have written deliverables; its failure remains authoritative. */
export async function preserveNativeRunFailure(error: unknown, input: {
  workspacePath: string | undefined; before: WorkspaceSnapshot; conversation: () => AgentConversationDraft[];
  emit: (event: NativeAgentEvent) => Promise<void>;
}): Promise<Error> {
  let partialArtifacts: PartnerRunOutput["artifacts"] = [];
  try { partialArtifacts = await collectChangedWorkspaceArtifacts(input.workspacePath, input.before); }
  catch { /* An unreadable output directory must not replace the execution failure. */ }
  for (const artifact of partialArtifacts) await input.emit({ type: "artifact", artifact: { ...artifact, mimeType: artifact.mimeType ?? "application/octet-stream" } });
  const failure = Object.assign(error instanceof Error ? error : new Error("native_run_failed"), { partialArtifacts });
  retainPartnerRunConversation(failure, input.conversation());
  return failure;
}
