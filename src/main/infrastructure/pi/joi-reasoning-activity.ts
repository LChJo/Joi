import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ReasoningActivity } from "../../application/ports/primary-reasoning-runtime.js";

const LIFECYCLE = new Set(["agent_start", "agent_end", "agent_settled", "turn_start", "turn_end", "message_start", "message_end",
  "tool_execution_start", "tool_execution_end", "compaction_start", "compaction_end", "auto_retry_start", "auto_retry_end",
  "summarization_retry_scheduled", "summarization_retry_attempt_start", "summarization_retry_finished"]);

export function joiReasoningActivity(event: AgentSessionEvent): ReasoningActivity | undefined {
  if (event.type === "message_update") {
    const part = event.assistantMessageEvent;
    if (["text_delta", "thinking_delta", "toolcall_delta"].includes(part.type) && "delta" in part && typeof part.delta === "string" && part.delta.length > 0) {
      return { kind: "DATA", bytes: new TextEncoder().encode(part.delta).length };
    }
    return undefined;
  }
  if (event.type === "tool_execution_update") return { kind: "TOOL_PROGRESS", bytes: 0 };
  return LIFECYCLE.has(event.type) ? { kind: "LIFECYCLE", bytes: 0 } : undefined;
}
