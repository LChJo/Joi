/** Display consumers cannot hold an SDK event callback or grow an unbounded backlog. */
export class PiObservationQueue {
  readonly #pending: { deliver: () => Promise<void>; essential: boolean }[] = [];
  #running = false;
  #closed = false;
  constructor(private readonly degraded: () => void, private readonly capacity = 256) {}

  enqueue(deliver: () => Promise<void>,essential = false): void {
    if (this.#closed) return;
    if (this.#pending.length >= this.capacity) {
      const expendable = this.#pending.findIndex(item => !item.essential);
      this.#degrade();
      if (expendable < 0 && !essential) return;
      this.#pending.splice(Math.max(0,expendable),1);
    }
    this.#pending.push({ deliver,essential });
    if (!this.#running) { this.#running = true; queueMicrotask(() => { void this.#consume(); }); }
  }

  close(): void { this.#closed = true; }

  async #consume(): Promise<void> {
    try {
      let next = this.#pending.shift();
      while (next !== undefined) {
        try { await next.deliver(); } catch { this.#degrade(); }
        next = this.#pending.shift();
      }
    } finally { this.#running = false; }
  }

  #degrade(): void { try { this.degraded(); } catch { /* Observers cannot affect the producer. */ } }
}
