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
        const proposed=decideGoalCheck(candidate,true,now);
        const decision=proposed.intent!==undefined && proposed.intent!=="FINALIZE" && goalRequiresCheck(candidate.facts)
          && !await this.dependencies.gate.hasReadySource() ? decideGoalCheck(candidate,false,now) : proposed;
        const changed=await this.dependencies.store.applyCheck({ candidate, decision, now });
        emitRuntimeDiagnostic(ctx.diagnostics,"joi.goal.check_completed",{ goalInputId: identity.goalInputId,noProgressCount: decision.noProgressCount,paused: decision.kind==="PAUSE",changed,businessChanged: changed && candidate.businessChanged,plannedIntent: decision.kind==='REQUEST_CONTINUATION' ? decision.kind : decision.intent ?? 'NONE',knownNextStep: candidate.hasKnownNextStep ?? false,
          ...(candidate.blockedNextStep===undefined ? {} : {blockedNextStepReason:candidate.blockedNextStep.reasonCode}) });
      } catch (error: unknown) {
        emitRuntimeDiagnostic(ctx.diagnostics,"joi.goal.check_failed",{ goalInputId: identity.goalInputId,errorCode: runtimeDiagnosticErrorCode(error) });
        // Failed fact checks retain their own retry deadline; unrelated goals still run.
        try { await this.dependencies.store.failCheck(identity, { now, reasonCode: "goal_inspection_failed" }); }
        catch { /* The unchanged due obligation is retried on the next actor tick. */ }
      }
    }
  }
}
