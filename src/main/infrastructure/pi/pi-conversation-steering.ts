import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ConversationSteeringHandler, ConversationSteeringOutcome } from "../../application/ports/partner-instances.js";

interface PendingSteering {
  turnId: string;
  originalText: string;
  text: string;
  resolve: (outcome: ConversationSteeringOutcome) => void;
  enqueue: Promise<void>;
}

/** The SDK queue is not a receipt. Only a canonical user message proves delivery. */
export class PiConversationSteering {
  #pending: PendingSteering | undefined;
  #closed = false;

  constructor(private readonly session: AgentSession, private readonly firstEntry: number, private readonly onDelivered: (turnId: string,text: string) => void, private readonly signal?: AbortSignal) {}

  readonly offer: ConversationSteeringHandler = async ({ turnId, text }) => {
    if (this.#closed || this.signal?.aborted === true || !this.session.isStreaming || this.#pending !== undefined) return "DEFERRED";
    const receipt = Promise.withResolvers<ConversationSteeringOutcome>();
    const pending: PendingSteering = { turnId,originalText: text,text: `[Supplemental user message ${turnId}]\n${text}`, resolve: receipt.resolve, enqueue: Promise.resolve() };
    this.#pending = pending;
    pending.enqueue = this.session.steer(pending.text).then(disposition => {
      if (disposition !== "queued") this.#settle(pending,"UNKNOWN");
    }).catch(() => this.#settle(pending,"UNKNOWN"));
    return receipt.promise;
  };

  reconcile(): void {
    const pending = this.#pending;
    if (pending === undefined) return;
    const seen = this.session.sessionManager.getEntries().slice(this.firstEntry).some(entry => entry.type === "message" && entry.message.role === "user"
      && (typeof entry.message.content === "string" ? entry.message.content === pending.text
        : entry.message.content.some(block => block.type === "text" && block.text === pending.text)));
    if (seen) {
      this.onDelivered(pending.turnId,pending.originalText);
      this.#settle(pending,"DELIVERED");
    }
  }

  async finish(successfullySettled: boolean): Promise<void> {
    this.#closed = true;
    await this.#pending?.enqueue;
    this.reconcile();
    const pending = this.#pending;
    if (pending !== undefined) this.#settle(pending,successfullySettled ? "DEFERRED" : "UNKNOWN");
  }

  #settle(pending: PendingSteering,outcome: ConversationSteeringOutcome): void {
    if (this.#pending !== pending) return;
    this.#pending = undefined;
    pending.resolve(outcome);
  }
}
