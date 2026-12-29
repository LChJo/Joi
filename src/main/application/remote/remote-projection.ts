import { sanitizeAgentConversationText } from "../partners/agent-conversation-presentation.js";

/** A remote read must leave shared desktop snapshots and stored message bodies intact. */
export function remoteProjection(value: unknown): unknown {
  if (typeof value === "string") return sanitizeAgentConversationText(value);
  if (Array.isArray(value)) return value.map(remoteProjection);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remoteProjection(item)]));
  }
  return value;
}
