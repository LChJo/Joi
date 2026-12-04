import type { JoiInternalToolName } from "../../domain/work/joi-tool-policy.js";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { GoalPartnerInspectionStore, GoalPartnerInspectionQuery } from "../../application/ports/goal-liveness.js";

export function goalInspectionTools(input: { store: GoalPartnerInspectionStore; goalInputId: string; workbenchId: string; turnId?: string; reviewEnabled?: boolean; reconcileEnabled?: boolean }): AgentTool[] {
  return [{ name: "work_inspect_goal" satisfies JoiInternalToolName,label: "Inspect goal execution",description: "Inspect this goal's current authoritative partner attempts, data/progress times, tools, output bytes, stop acknowledgement, quarantine, failure side effects, verification and dependency counts. Workspace waits include their age, conflicting queue position, bounded blocker identities and progress times without physical roots. Follow nextCursor. Use mode DEPENDENCIES with a workId to page all predecessors. A pending outbox or heartbeat alone does not prove progress. Confirm a resource wait only from its actual progressing blocker; preserve the existing Work, attempt and external effects. Check safe independent work without replaying waits or UNKNOWN side effects, releasing an active lease or broadening workspace permissions.",
    parameters: Type.Object({ mode: Type.Optional(Type.Union([Type.Literal("WORK"),Type.Literal("DEPENDENCIES")])),workId: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Integer({ minimum: 1,maximum: 50 })),cursor: Type.Optional(Type.String()) }),
    execute: async (_id,raw) => {
      const args=raw as Omit<GoalPartnerInspectionQuery,"goalInputId" | "workbenchId">;
      const page=await input.store.inspectPartners({ goalInputId: input.goalInputId,workbenchId: input.workbenchId,
        ...(input.turnId===undefined ? {} : {turnId:input.turnId}),
        ...(args.mode===undefined ? {} : { mode: args.mode }),...(args.workId===undefined ? {} : { workId: args.workId }),
        ...(args.limit===undefined ? {} : { limit: args.limit }),...(args.cursor===undefined ? {} : { cursor: args.cursor }) });
      return { content: [{ type: "text" as const,text: JSON.stringify(page) }],details: {} };
    } },...(!input.reconcileEnabled||input.store.recheckCoverage===undefined||input.turnId===undefined ? [] : [{
      name:"goal_recheck_coverage" satisfies JoiInternalToolName,label:"Schedule fresh coverage synthesis",
      description:"Only in a current goal reconciliation Turn after inspecting the failed coverage obligation and existing evidence. If the existing evidence can resolve goal_synthesis_coverage_incomplete, schedule one fresh synthesis judgment for exactly these versions. It does not replay a partner, grant permissions or mark the goal completed. If the judgment is exhausted, decide on a concrete verified gap or a real user question instead.",
      parameters:Type.Object({resultRevision:Type.Integer({minimum:1}),requirementsRevision:Type.Integer({minimum:0})}),
      execute:async (_id:string,raw:unknown)=>{
        const args=raw as {resultRevision:number;requirementsRevision:number};
        const receipt=await input.store.recheckCoverage?.({...args,goalInputId:input.goalInputId,workbenchId:input.workbenchId,turnId:input.turnId ?? "",now:new Date().toISOString()});
        return {content:[{type:"text" as const,text:JSON.stringify(receipt)}],details:{}};
      }
    }]),...(!input.reviewEnabled||input.store.reviewInterjections===undefined||input.turnId===undefined ? [] : [{
      name:'goal_review_interjections' satisfies JoiInternalToolName,label:'Record interjection inspection',description:'Only in the claimed interjection inspection or authorized goal-resume Turn: after work_inspect_goal and reading every trusted source through the returned cutoff, reread every source in the firstSourceRevision to cutoff range even if previously classified, use goal_update_requirements, then record the decision against that exact batch and current requirements revision. Never interrupt a running Work for an interjection. If newer messages arrived, end after recording this batch.',
      parameters:Type.Object({cutoffSourceRevision:Type.Integer({minimum:1}),requirementsRevision:Type.Integer({minimum:0}),disposition:Type.Union([Type.Literal('WAIT'),Type.Literal('REFRESH_PLAN'),Type.Literal('SUPPLEMENT'),Type.Literal('NO_CHANGE'),Type.Literal('USER_DECISION')]),rationale:Type.String({minLength:1,maxLength:2000})}),
      execute:async (_id:string,raw:unknown)=>{
        const args=raw as {cutoffSourceRevision:number;requirementsRevision:number;disposition:string;rationale:string};
        const receipt=await input.store.reviewInterjections?.({...args,goalInputId:input.goalInputId,workbenchId:input.workbenchId,turnId:input.turnId ?? '',now:new Date().toISOString()});
        return {content:[{type:'text' as const,text:JSON.stringify(receipt)}],details:{}};
      }
    }])];
}
