import type { IncomingFeishu, PendingFeishu } from "../ports/feishu.js";

export const forwardWaitMs = 1000;

// A direct reply can start a topic on the forwarded message. Adjacency alone cannot cross topics.
function matchesForward(forward: IncomingFeishu, note: IncomingFeishu) {
  const reference = note.parentId ?? note.rootId;
  if (reference && reference !== forward.origin) return false;
  if (forward.threadId !== note.threadId && (forward.threadId || !reference)) return false;
  if (!forward.messageMs || !note.messageMs) return !!reference;
  if (reference) return Math.abs(note.messageMs - forward.messageMs) < forwardWaitMs;
  return note.messageMs >= forward.messageMs && Math.floor(note.messageMs / 1000) === Math.floor(forward.messageMs / 1000);
}

export function pairForward(next: PendingFeishu, waiting: PendingFeishu): PendingFeishu | undefined {
  if (!!next.forwardId === !!waiting.forwardId) return;
  const forward = next.forwardId ? next.input : waiting.input;
  const note = next.forwardId ? waiting.input : next.input;
  return matchesForward(forward, note) ? { input: note, forwardId: forward.origin } : undefined;
}
