import { updateActorSafely } from "./component-helpers.js";
import type { Actor, ActorTickContext } from "../ports/actor-runtime.js";
import { emitRuntimeDiagnostic,type RuntimeDiagnostics } from "../ports/runtime-diagnostics.js";
import type { Clock } from "../ports/runtime-store.js";

/**
 * Single root tick: one loop traverses joi → workbench → agent in order every pass.
 * Reentrancy-guarded like the outbox dispatcher; actors never own timers.
 */
export class ActorTree {
  #inFlight: Promise<void> | null = null;
  #tickId = 0;
  #diagnosticWindow: { startAt: number; firstTickId: number; count: number; totalDurationMs: number; maxMs: number; slowCount: number } | undefined;

  constructor(private readonly dependencies: {
    clock: Clock;
    diagnostics?: RuntimeDiagnostics;
    roots: readonly Actor[];
  }) {}

  tick(now: Date): Promise<void> {
    if (this.#inFlight !== null) return this.#inFlight;
    const chained = this.#tick(now).finally(() => {
      if (this.#inFlight === chained) this.#inFlight = null;
    });
    this.#inFlight = chained;
    return chained;
  }

  async #tick(now: Date): Promise<void> {
    this.#tickId += 1;
    const startedAt=performance.now();
    const previous = this.#diagnosticWindow;
    const opensWindow = previous === undefined || now.getTime() < previous.startAt || now.getTime() - previous.startAt >= 60_000;
    if (opensWindow) {
      if (previous !== undefined) {
        emitRuntimeDiagnostic(this.dependencies.diagnostics,"joi.actor.tick_window",{ count: previous.count, firstTickId: previous.firstTickId,
          lastTickId: this.#tickId - 1, totalDurationMs: previous.totalDurationMs, maxMs: previous.maxMs, slowCount: previous.slowCount });
      }
      this.#diagnosticWindow = { startAt: now.getTime(), firstTickId: this.#tickId, count: 0, totalDurationMs: 0, maxMs: 0, slowCount: 0 };
      emitRuntimeDiagnostic(this.dependencies.diagnostics,"joi.actor.tick_started",{ tickId: this.#tickId });
    }
    const ctx: ActorTickContext = {
      clock: this.dependencies.clock,
      ...(this.dependencies.diagnostics === undefined ? {} : { diagnostics: this.dependencies.diagnostics }),
      now,
      monotonicNow: performance.now(),
      tickId: this.#tickId,
    };
    for (const root of this.dependencies.roots) {
      await updateActorSafely(ctx, root);
    }
    const durationMs = Math.max(0,performance.now()-startedAt);
    const window = this.#diagnosticWindow;
    if (window !== undefined) {
      window.count++;
      window.totalDurationMs += durationMs;
      window.maxMs = Math.max(window.maxMs, durationMs);
      if (durationMs >= 1000) window.slowCount++;
    }
    if (opensWindow || durationMs >= 1000) emitRuntimeDiagnostic(this.dependencies.diagnostics,"joi.actor.tick_completed",{ tickId: this.#tickId,durationMs });
  }
}
