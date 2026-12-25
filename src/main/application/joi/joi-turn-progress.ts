import type { JoiTurnProgressDto, JoiTurnProgressSnapshotDto } from "../../../shared/joi.js";
import { isJoiDisplayToolName } from "../../domain/work/joi-tool-policy.js";
import type { PrimaryReasoningEvent, ReasoningActivity } from "../ports/primary-reasoning-runtime.js";
import type { Clock } from "../ports/runtime-store.js";

/** This projection never grants ownership, renews supervision or replays an action. */
export class JoiTurnProgress {
  readonly #items = new Map<string, JoiTurnProgressDto>();
  readonly #listeners = new Set<() => void>();
  #revision = 0;

  constructor(private readonly clock: Clock, private readonly visible?: (goals: string[]) => Set<string>) {}

  snapshot(): JoiTurnProgressSnapshotDto {
    const visible = this.#items.size ? this.visible?.([...this.#items.keys()]) : undefined;
    return {
      revision: this.#revision,
      observedAt: this.clock.now().getTime(),
      items: [...this.#items.values()].filter(item => !visible || visible.has(item.goalId)).map(item => ({ ...item })),
    };
  }

  waitForChange(after: string, signal: AbortSignal): Promise<void> {
    if (after !== String(this.#revision) || signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => {
        this.#listeners.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      this.#listeners.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  #publish(): void {
    this.#revision++;
    for (const done of this.#listeners) done();
  }

  open(goalId: string, turnId: string, signal?: AbortSignal) {
    const now = () => this.clock.now().getTime();
    const startedAt = now();
    const item: JoiTurnProgressDto = { goalId, turnId, startedAt, phaseStartedAt: startedAt, lastDataAt: startedAt, phase: "PREPARING" };
    const calls = new Map<string, { name: string; at: number }>();
    this.#items.set(goalId, item);
    this.#publish();
    let publishedAt = startedAt;
    const owned = () => this.#items.get(goalId) === item;
    const phase = (next: JoiTurnProgressDto["phase"], call?: { name: string; at: number }) => {
      if (!owned() || item.phase === "STOPPING") return;
      const at = now();
      item.phase = next;
      item.phaseStartedAt = call?.at ?? at;
      if (next !== "STOPPING") item.lastDataAt = at;
      if (call && isJoiDisplayToolName(call.name)) item.tool = call.name;
      else delete item.tool;
      publishedAt = at;
      this.#publish();
    };
    const stopping = () => phase("STOPPING");
    if (signal?.aborted) stopping();
    else signal?.addEventListener("abort", stopping, { once: true });
    return {
      request: () => {
        calls.clear();
        phase("MODEL");
      },
      event: (event: PrimaryReasoningEvent) => {
        if (!owned() || event.turnId !== turnId || item.phase === "STOPPING") return;
        if (event.type === "tool_started") {
          const call = { name: event.toolName, at: now() };
          calls.set(event.toolCallId, call);
          phase("TOOL", call);
        } else if (event.type === "tool_finished" && calls.delete(event.toolCallId)) {
          const current = [...calls.values()].at(-1);
          if (current) phase("TOOL", current);
          else phase(event.toolName === "turn_complete" && !event.isError ? "FINALIZING" : "MODEL");
        } else if (event.type === "final_output" && !calls.size) phase("FINALIZING");
      },
      observe: (activity: ReasoningActivity) => {
        if (!owned() || item.phase === "STOPPING" || activity.kind === "LIFECYCLE") return;
        if (activity.kind === "DATA" && activity.bytes === 0) return;
        if (item.phase === "MODEL" && activity.kind === "DATA") return phase("THINKING");
        item.lastDataAt = now();
        // A text stream can deliver many small deltas per frame. Only the clock display
        // needs sampling; phase changes and tool boundaries always publish immediately.
        if (item.lastDataAt - publishedAt >= 1000) {
          publishedAt = item.lastDataAt;
          this.#publish();
        }
      },
      close: () => {
        signal?.removeEventListener("abort", stopping);
        if (!owned()) return;
        this.#items.delete(goalId);
        this.#publish();
      },
    };
  }
}
