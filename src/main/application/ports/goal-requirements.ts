import type { GoalRequirements, RequirementsUpdate, RequirementSource } from "../../domain/work/goal-requirements.js";

/**
 * The largest effective-requirements contract a supported route can carry in one request.
 *
 * A request pays for the fixed policy prompt, the requirements and the optional background out of
 * one window. A contract bigger than the slice the request can reserve would be accepted by the
 * write path and then fail on every turn, so both paths share this ceiling rather than each
 * holding its own — a contract that can be written is a contract that can run.
 */
export const GOAL_REQUIREMENTS_MAX_CHARS = 16_000;
export const GOAL_SOURCE_PAGE_CHARS = 4_000;

export interface GoalReplyWorkReference {
  start: number;
  end: number;
  workId: string | null;
  status: string;
}

export interface GoalRequirementsRepository {
  /** A complete original request already in the turn can serve as its own first source page. */
  presentInitialSource?(input: { goalInputId: string; workbenchId: string; turnId: string; text: string }): Promise<boolean>;
  ensure(input: { goalInputId: string; workbenchId: string; executionPrompt?: string; executionKey?: string }): Promise<GoalRequirements>;
  /** A model request binds the revision it receives for subsequent leader operations. */
  load(goalInputId: string, workbenchId?: string, requestingTurnId?: string): Promise<GoalRequirements | null>;
  readSource(input: { goalInputId: string; workbenchId: string; sourceRevision: number; offset: number; turnId?: string }): Promise<{ text: string; sourceRevision: number; nextOffset?: number; totalChars: number; assignedWork?: GoalReplyWorkReference[]; interjection?: {acceptedEpoch:number;currentEpoch:number} }>;
  resolveSource(input: { goalInputId: string; workbenchId: string; sourceRevision: number; quote: string; start?: number }): Promise<RequirementSource>;
  update(input: RequirementsUpdate & { turnId?: string; requireReplyImpact?: boolean }): Promise<GoalRequirements>;
  assertReady(goalInputId: string, expectedRevision?: number): Promise<GoalRequirements | null>;
  checkpointTurn(goalInputId: string, turnId: string, expectedRevision: number): Promise<void>;
}
