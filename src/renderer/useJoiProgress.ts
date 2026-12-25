import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { JoiTurnProgressDto, JoiTurnProgressSnapshotDto } from "../shared/joi";
import type { DigitalLifeApi } from "./api";
import { retainIfEqual } from "./desktop-cache";

export interface LiveTurn {
  turn: JoiTurnProgressDto;
  receivedAt: number;
  elapsedMs: number;
}

// The transcript only needs to reconcile a turn opening or closing. A changing
// tool or last-data time invalidates the bubble for that goal alone.
export class TurnStore {
  constructor(readonly api: DigitalLifeApi) {}
  #live = new Map<string, LiveTurn>();
  #goals = new Set<string>();
  readonly #listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  readonly goals = () => this.#goals;
  read(goalId?: string) { return goalId ? this.#live.get(goalId) : undefined; }

  update(snapshot?: JoiTurnProgressSnapshotDto) {
    const now = Date.now();
    const observedAt = snapshot?.observedAt ?? now;
    const next = new Map<string, LiveTurn>();
    for (const turn of snapshot?.items ?? []) {
      const prev = this.#live.get(turn.goalId);
      const unchanged = retainIfEqual(prev?.turn, turn) === prev?.turn;
      next.set(turn.goalId, unchanged ? prev : { turn, receivedAt: now, elapsedMs: observedAt - turn.phaseStartedAt });
    }
    if (next.size === this.#live.size && [...next].every(([id, item]) => this.#live.get(id) === item)) return false;
    const changed = next.size !== this.#live.size ||
      [...next].some(([id, item]) => item.turn.turnId !== this.#live.get(id)?.turn.turnId);
    this.#live = next;
    if (changed) this.#goals = new Set(next.keys());
    for (const listener of this.#listeners) listener();
    return changed;
  }
}

export function useJoiProgress(api: DigitalLifeApi, reload: () => Promise<unknown>) {
  const progress = useMemo(() => new TurnStore(api), [api]);
  const liveGoals = useSyncExternalStore(progress.subscribe, progress.goals);
  useEffect(() => {
    let stop: (() => void) | undefined;
    const watch = () => {
      if (document.hidden) {
        stop?.();
        stop = undefined;
        progress.update();
      } else if (!stop) {
        let first = true;
        stop = progress.api.watchJoiProgress(snapshot => {
          if (progress.update(snapshot) && !first) void reload();
          first = false;
        }, () => progress.update());
      }
    };
    watch();
    document.addEventListener("visibilitychange", watch);
    return () => { document.removeEventListener("visibilitychange", watch); stop?.(); };
  }, [progress, reload]);
  return { progress, liveGoals };
}

export function useLiveTurn(progress: TurnStore, goalId?: string) {
  return useSyncExternalStore(progress.subscribe, () => progress.read(goalId));
}
