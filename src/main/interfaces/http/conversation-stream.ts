import type { ConversationUpdateDto } from "../../../shared/conversations.js";
import { HttpError,messageProjection,sessionToken } from "./http-core.js";
import type { RouteContext } from "./route-types.js";

export async function streamConversation(ctx: RouteContext,id: string): Promise<void> {
  const service = ctx.dependencies.conversations;
  if (service?.subscribe === undefined) throw new HttpError("conversation_unavailable","Conversation streaming is unavailable.",503);
  const { response } = ctx;
  let closed = false,ready = false,blocked = false;
  const pending = new Map<string,ConversationUpdateDto>();
  const active = new Set<string>();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let unsubscribe: () => void = () => undefined;
  const cleanup = () => {
    if (closed) return;
    closed = true;unsubscribe();if (heartbeat !== undefined) clearInterval(heartbeat);
    response.off("drain",drain);
  };
  const end = () => { cleanup();response.end(); };
  const canWrite = () => !blocked && !closed;
  const remember = (update: ConversationUpdateDto) => {
    if (update.turn.status === "QUEUED" || update.turn.status === "RUNNING") active.add(update.turn.turnId);
    else active.delete(update.turn.turnId);
  };
  const write = (update: ConversationUpdateDto) => {
    blocked = !response.write(`event: conversation\ndata: ${JSON.stringify(messageProjection(ctx, update))}\n\n`);
    if (active.size === 0 && pending.size === 0) end();
  };
  const send = (update: ConversationUpdateDto) => {
    if (closed) return;
    if (ready) remember(update);
    if (!ready || blocked) {
      pending.set(update.turn.turnId,update);
      if (pending.size > 50) {
        const oldestTerminal = [...pending].find(([,item]) => item.turn.status !== "QUEUED" && item.turn.status !== "RUNNING");
        if (oldestTerminal !== undefined) pending.delete(oldestTerminal[0]);
      }
      return;
    }
    write(update);
  };
  function drain() {
    blocked = false;
    for (const [turnId,next] of pending) { pending.delete(turnId);write(next);if (!canWrite()) break; }
  }
  response.once("close",cleanup);response.on("drain",drain);
  try {
    unsubscribe = service.subscribe(id,send);
    const initial = await service.get(id),turn = initial.turns.find(item => item.status === "RUNNING") ?? initial.turns.at(-1);
    for (const item of initial.turns) if (item.status === "QUEUED" || item.status === "RUNNING") active.add(item.turnId);
    if (response.destroyed) return;
    response.writeHead(200,{ "cache-control": "no-store","content-type": "text/event-stream; charset=utf-8",connection: "keep-alive","x-accel-buffering": "no" });
    response.flushHeaders();response.socket?.setNoDelay(true);ready = true;
    for (const update of pending.values()) remember(update);
    if (pending.size > 0) drain();
    else if (turn !== undefined) send({ conversationId: id,turn,...(initial.context === undefined ? {} : { context: initial.context }) });
    else { end();return; }
    if (response.writableEnded) return;
    let checking = false;
    heartbeat = setInterval(() => {
      if (closed || checking) return;
      checking = true;
      void ctx.dependencies.auth.authenticate(sessionToken(ctx.request)).then(() => {
        if (!closed && !blocked) blocked = !response.write(": heartbeat\n\n");
      }).catch(end).finally(() => { checking = false; });
    },15_000);
    heartbeat.unref();
  } catch (error) { cleanup();throw error; }
}
