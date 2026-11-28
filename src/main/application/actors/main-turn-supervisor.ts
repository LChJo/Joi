import { MAIN_TURN_DATA_SILENCE_MILLIS, MAIN_TURN_STOP_GRACE_MILLIS } from "../../domain/work/goal-lifecycle.js";
import type { JoiMainTurnSupervision } from "../ports/joi-task.js";

/** A local monotonic anchor prevents wall-clock adjustments from aging an owned execution. */
export class MainTurnSupervisor {
  #dataAnchor: number;
  #lastDataIdentity = "";
  #stopAnchor: number | undefined;

  constructor(startedAt: number) { this.#dataAnchor = startedAt; }

  observe(input: { now: number; monotonicNow: number; persisted?: JoiMainTurnSupervision; silenceMillis?: number }): { silent: boolean; stopUnconfirmed: boolean } {
    const fact = input.persisted;
    if (fact !== undefined) {
      const identity = `${fact.turnId}:${String(fact.eventSequence)}:${fact.lastDataAt}`;
      if (identity !== this.#lastDataIdentity) {
        this.#lastDataIdentity = identity;
        this.#dataAnchor = input.monotonicNow - Math.max(0, input.now - Date.parse(fact.lastDataAt));
      }
      if (fact.stopRequestedAt !== undefined && this.#stopAnchor === undefined) {
        this.#stopAnchor = input.monotonicNow - Math.max(0, input.now - Date.parse(fact.stopRequestedAt));
      }
    }
    return {
      silent: input.monotonicNow - this.#dataAnchor >= (input.silenceMillis ?? MAIN_TURN_DATA_SILENCE_MILLIS),
      stopUnconfirmed: this.#stopAnchor !== undefined && input.monotonicNow - this.#stopAnchor >= MAIN_TURN_STOP_GRACE_MILLIS,
    };
  }

  stopping(monotonicNow: number): void { this.#stopAnchor ??= monotonicNow; }
}
