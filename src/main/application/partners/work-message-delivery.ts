import type { ConversationSteeringHandler, ConversationSteeringSession } from "../ports/partner-instances.js";

export interface WorkMessageOutbox {
  open(actionId: string, workId: string): string | undefined;
  claim(runId: string): { turnId: string; text: string } | undefined;
  acknowledge(runId: string, turnId: string, received: boolean): void;
}

/** A Work can consume a targeted supplement only while its own SDK session is attached.
 * An unconfirmed offer remains an input for Joi's normal review, never a replay. */
export class WorkMessageDelivery {
  readonly #listeners = new Map<string, () => void>();
  constructor(private readonly outbox: WorkMessageOutbox) {}

  notify(runId: string) {
    this.#listeners.get(runId)?.();
  }

  session(actionId: string, workId: string): ConversationSteeringSession {
    return { connect: (handler) => this.#connect(actionId, workId, handler) };
  }

  #connect(actionId: string, workId: string, handler: ConversationSteeringHandler) {
    let runId: string | undefined;
    try {
      runId = this.outbox.open(actionId, workId);
    } catch {
      return () => Promise.resolve();
    }
    if (!runId) return () => Promise.resolve();
    const run = runId;
    let draining: Promise<void> | undefined;
    let requested = false;
    const drain = async () => {
      while (this.#listeners.get(run) === notify) {
        requested = false;
        const message = this.outbox.claim(run);
        if (!message) break;
        const outcome = await handler(message).catch(() => "UNKNOWN");
        this.outbox.acknowledge(run, message.turnId, outcome === "DELIVERED");
        if (outcome !== "DELIVERED") break;
      }
    };
    const notify = () => {
      requested = true;
      draining ??= drain()
        .catch(() => undefined)
        .finally(() => {
          draining = undefined;
          if (requested && this.#listeners.get(run) === notify) notify();
        });
    };
    this.#listeners.set(run, notify);
    notify();
    return async () => {
      if (this.#listeners.get(run) === notify) this.#listeners.delete(run);
      await draining;
    };
  }
}
