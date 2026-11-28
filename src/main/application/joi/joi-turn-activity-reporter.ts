import type { ReasoningActivity } from "../ports/primary-reasoning-runtime.js";
import type { Clock } from "../ports/runtime-store.js";

export interface TurnActivitySample extends ReasoningActivity {
  sequence: number;
  observedAt: string;
  semanticObservedAt?: string;
}

const ACTIVITY_WRITE_INTERVAL_MILLIS = 1_000;

/** Coalesces observations only; execution and outcome writes retain their own authority. */
export class JoiTurnActivityReporter {
  #sequence = 0;
  #pending: TurnActivitySample | undefined;
  #inFlight: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #nextWrite = 0;
  #closed = false;
  #writes = 0;
  #failures = 0;

  constructor(private readonly dependencies: {
    clock: Clock;
    persist: (sample: TurnActivitySample) => Promise<void>;
    onError: () => void;
    monotonicNow?: () => number;
  }) {}

  observe(activity: ReasoningActivity): void {
    if (this.#closed || (activity.kind === "DATA" && activity.bytes === 0)) return;
    const observedAt=this.dependencies.clock.now().toISOString();
    const semanticObservedAt=activity.kind === "LIFECYCLE" ? observedAt : this.#pending?.semanticObservedAt;
    this.#pending={ ...activity, sequence: ++this.#sequence,observedAt,
      ...(semanticObservedAt===undefined ? {} : {semanticObservedAt}) };
    this.#schedule();
  }

  #now(): number { return this.dependencies.monotonicNow?.() ?? performance.now(); }

  #schedule(): void {
    if (this.#closed || this.#pending===undefined || this.#timer!==undefined || this.#inFlight!==undefined) return;
    const delay=Math.max(0,this.#nextWrite-this.#now());
    if (delay===0) { this.#write(); return; }
    this.#timer=setTimeout(()=>{ this.#timer=undefined;this.#write(); },delay);
  }

  #write(): void {
    const sample=this.#pending;
    if (sample===undefined || this.#inFlight!==undefined) return;
    this.#pending=undefined;
    this.#nextWrite=this.#now()+ACTIVITY_WRITE_INTERVAL_MILLIS;
    this.#writes++;
    const write=Promise.resolve().then(()=>this.dependencies.persist(sample)).catch(()=>{this.#failures++;this.dependencies.onError();}).finally(()=>{
      this.#inFlight=undefined;this.#schedule();
    });
    this.#inFlight=write;
  }

  async close(): Promise<void> {
    this.#closed=true;
    if(this.#timer!==undefined){clearTimeout(this.#timer);this.#timer=undefined;}
    await this.#inFlight;
    this.#write();
    await this.#inFlight;
  }

  stats(): { observations: number; writes: number; failures: number } {
    return {observations:this.#sequence,writes:this.#writes,failures:this.#failures};
  }
}
