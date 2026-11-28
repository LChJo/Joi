import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { GoalPartnerInspectionStore, GoalPartnerInspectionQuery } from "../../application/ports/goal-liveness.js";

export function goalInspectionTools(input: { store: GoalPartnerInspectionStore; goalInputId: string; workbenchId: string }): AgentTool[] {
  return [{ name: "work_inspect_goal",label: "Inspect goal execution",description: "Inspect this goal's current authoritative partner attempts, data/progress times, tools, output bytes, stop acknowledgement, quarantine, failure side effects, verification and dependency counts. Follow nextCursor. Use mode DEPENDENCIES with a workId to page all predecessors. Unavailable observations are explicit; heartbeats alone do not prove progress. Check for safe independent work or missing deliverables without replaying resource waits or UNKNOWN side effects.",
    parameters: Type.Object({ mode: Type.Optional(Type.Union([Type.Literal("WORK"),Type.Literal("DEPENDENCIES")])),workId: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Integer({ minimum: 1,maximum: 50 })),cursor: Type.Optional(Type.String()) }),
    execute: async (_id,raw) => {
      const args=raw as Omit<GoalPartnerInspectionQuery,"goalInputId" | "workbenchId">;
      const page=await input.store.inspectPartners({ goalInputId: input.goalInputId,workbenchId: input.workbenchId,
        ...(args.mode===undefined ? {} : { mode: args.mode }),...(args.workId===undefined ? {} : { workId: args.workId }),
        ...(args.limit===undefined ? {} : { limit: args.limit }),...(args.cursor===undefined ? {} : { cursor: args.cursor }) });
      return { content: [{ type: "text" as const,text: JSON.stringify(page) }],details: {} };
    } }];
}
