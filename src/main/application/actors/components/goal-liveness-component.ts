import type { ActorComponent, ActorTickContext } from "../../ports/actor-runtime.js";
import type { GoalCheckCandidate, GoalCheckDecision, GoalLivenessStore } from "../../ports/goal-liveness.js";
import type { ModelSourceGate } from "../../ports/joi-task.js";
import { goalRequiresCheck, transitionGoalControl } from "../../../domain/work/goal-control-transition.js";
import { emitRuntimeDiagnostic,runtimeDiagnosticErrorCode } from "../../ports/runtime-diagnostics.js";

export function decideGoalCheck(candidate: GoalCheckCandidate, ready: boolean, now: string): GoalCheckDecision {
  return transitionGoalControl(candidate, { kind: "CHECK_DUE", sourceReady: ready, now });
}

/** Due checks persist intents; only JoiTaskComponent may start a reasoning Turn. */
export class GoalLivenessComponent implements ActorComponent {
  readonly componentName = "goal-liveness";
  constructor(private readonly dependencies: { store: GoalLivenessStore; gate: ModelSourceGate; batchSize?: number }) {}
  async update(ctx: ActorTickContext): Promise<void> {
    const now = ctx.now.toISOString();
    const candidates = await this.dependencies.store.listDue({ now, limit: this.dependencies.batchSize ?? 25 });
    if (candidates.length === 0) return;
    for (const identity of candidates) {
      try {
        const candidate = await this.dependencies.store.loadCandidate(identity, now);
        if (candidate === undefined) continue;
        const ready = goalRequiresCheck(candidate.facts) && await this.dependencies.gate.hasReadySource();
        const decision=decideGoalCheck(candidate,ready,now);
        const changed=await this.dependencies.store.applyCheck({ candidate, decision, now });
        emitRuntimeDiagnostic(ctx.diagnostics,"joi.goal.check_completed",{ goalInputId: identity.goalInputId,noProgressCount: decision.noProgressCount,paused: decision.pausedReason!==undefined,changed });
      } catch (error: unknown) {
        emitRuntimeDiagnostic(ctx.diagnostics,"joi.goal.check_failed",{ goalInputId: identity.goalInputId,errorCode: runtimeDiagnosticErrorCode(error) });
        // Each goal has its own durable inspection budget; unrelated goals still run.
        try { await this.dependencies.store.failCheck(identity, { now, reasonCode: "goal_inspection_failed" }); }
        catch { /* The unchanged due obligation is retried on the next actor tick. */ }
      }
    }
  }
}
