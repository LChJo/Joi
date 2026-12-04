import type { GoalLifecycleDecision } from "../../domain/work/goal-lifecycle.js";
import type { GoalControlSnapshot, GoalControlTransition } from "../../domain/work/goal-control-transition.js";
import type { JoiGoalInspectionPageDto } from "../../../shared/joi.js";

export interface GoalCheckIdentity {
  goalInputId: string;
  epoch: number;
  checkVersion: number;
}

export interface GoalCheckCandidate extends GoalCheckIdentity, GoalControlSnapshot {
  factSignature: string;
  businessSignature: string;
  partnerHealthyExecution?: boolean;
  invalidRetryInputId?: string;
}

export type GoalCheckDecision = GoalControlTransition;

export interface GoalLivenessStore {
  listDue(input: { now: string; limit: number }): Promise<GoalCheckIdentity[]>;
  loadCandidate(identity: GoalCheckIdentity, now: string): Promise<GoalCheckCandidate | undefined>;
  failCheck(identity: GoalCheckIdentity, failure: { now: string; reasonCode: string }): Promise<void>;
  applyCheck(input: { candidate: GoalCheckCandidate; decision: GoalCheckDecision; now: string }): Promise<boolean>;
  load(goalInputId: string, now?: string): Promise<GoalLifecycleDecision | undefined>;
}

export interface GoalPartnerInspectionQuery {
  goalInputId: string;
  workbenchId: string;
  turnId?: string;
  limit?: number;
  cursor?: string;
  workId?: string;
  mode?: "WORK" | "DEPENDENCIES";
}

export interface GoalPartnerInspectionStore {
  inspectPartners(input: GoalPartnerInspectionQuery): Promise<JoiGoalInspectionPageDto>;
  recheckCoverage?(input: { goalInputId: string; workbenchId: string; turnId: string; resultRevision: number; requirementsRevision: number; now: string }): Promise<{ status: "QUEUED"; inputId: string }>;
  reviewInterjections?(input: { goalInputId:string;workbenchId:string;turnId:string;cutoffSourceRevision:number;requirementsRevision:number;disposition:string;rationale:string;now:string }): Promise<{status:string;cutoffSourceRevision:number;requirementsRevision:number;pendingAfterBatch?:boolean}>;
}

export interface GoalInspectionCapacityReader {
  inspectCapacity(partnerIds: readonly string[]): JoiGoalInspectionPageDto["capacity"];
}
