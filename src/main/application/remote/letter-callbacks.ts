import type { LetterCallback, LetterOutbox } from "../ports/letters.js";
import type { Clock } from "../ports/runtime-store.js";
import { HEARTBEAT_MS } from "./letter-service.js";

export class LetterCallbacks {
  readonly #sending = new Map<string, { key: string; controller: AbortController }>();
  #stopped = false;
  constructor(
    private readonly outbox: LetterOutbox,
    private readonly transport: LetterCallback,
    private readonly clock: Clock,
  ) {}
  async tick() {
    if (this.#stopped) return;
    const now = this.clock.now();
    await Promise.all(
      this.outbox.due(now.toISOString()).map(async (ticket) => {
        if (this.#sending.has(ticket.id)) return;
        const controller = new AbortController();
        this.#sending.set(ticket.id, { key: ticket.keyId, controller });
        let terminal = ticket.terminal,
          success = false;
        try {
          const delivery = await this.outbox.prepare(ticket, now.getTime());
          if (!delivery || controller.signal.aborted) return;
          terminal = delivery.event.type !== "heartbeat";
          await this.transport.send(delivery, controller.signal);
          success = true;
        } catch {
          // Delivery failures only advance the outbox retry, never the mail job.
        } finally {
          this.#sending.delete(ticket.id);
          if (!controller.signal.aborted) {
            const next = new Date(this.clock.now().getTime() + HEARTBEAT_MS).toISOString();
            this.outbox.settle(ticket, terminal, success, next);
          }
        }
      }),
    );
  }
  cancel(key: string) {
    for (const flight of this.#sending.values()) if (flight.key === key) flight.controller.abort();
  }
  stop() {
    this.#stopped = true;
    for (const flight of this.#sending.values()) flight.controller.abort();
  }
}
