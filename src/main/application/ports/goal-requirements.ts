import type { GoalRequirements, RequirementsUpdate, RequirementSource } from "../../domain/work/goal-requirements.js";

export const GOAL_SOURCE_PAGE_CHARS = 4_000;

/** The immutable version facts included in the current model request, scoped to its owning turn. */
export type PresentedRequirements = () => Readonly<Pick<GoalRequirements,
  "goalInputId" | "workbenchId" | "revision" | "sourceRevision" | "processedSourceRevision" | "status" | "latestRoutineSourceRevision"
>> | null;

/** An exact, unhandled desktop reply presented in full to the active planning turn. */
export interface GoalRepeatSource {
  requirementsRevision: number;
  source: RequirementSource;
}

export interface GoalReplyWorkReference {
  start: number;
  end: number;
  workId: string | null;
  status: string;
}

export interface GoalRequirementsRepository {
  /** A complete original request already in the turn can serve as its own first source page. */
  presentInitialSource?(input: { goalInputId: string; workbenchId: string; turnId: string; text: string }): Promise<boolean>;
  presentContinuationSource?(input: { goalInputId: string; workbenchId: string; turnId: string; text: string; requirementsRevision: number; sourceRevision: number }): Promise<GoalRepeatSource | undefined>;
  ensure(input: { goalInputId: string; workbenchId: string; executionPrompt?: string; executionKey?: string }): Promise<GoalRequirements>;
  /** A model request binds the revision it receives for subsequent leader operations. */
  load(goalInputId: string, workbenchId?: string, requestingTurnId?: string): Promise<GoalRequirements | null>;
  readSource(input: { goalInputId: string; workbenchId: string; sourceRevision: number; offset: number; turnId?: string }): Promise<{ text: string; sourceRevision: number; nextOffset?: number; totalChars: number; assignedWork?: GoalReplyWorkReference[]; interjection?: {acceptedEpoch:number;currentEpoch:number} }>;
  resolveSource(input: { goalInputId: string; workbenchId: string; sourceRevision: number; quote: string; start?: number }): Promise<RequirementSource>;
  update(input: RequirementsUpdate & { turnId?: string; requireReplyImpact?: boolean; repeat?: true }): Promise<GoalRequirements>;
  assertReady(goalInputId: string, expectedRevision?: number): Promise<GoalRequirements | null>;
  checkpointTurn(goalInputId: string, turnId: string, expectedRevision: number): Promise<void>;
}
