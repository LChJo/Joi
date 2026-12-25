import type { WorkbenchSummary } from "./workbench-context.js";
import type { WorkbenchProposalDto } from "../../../shared/joi.js";
import type { SourceFailureKind } from "../../domain/model-sources/model-source.js";
import type { GoalGapFocus, GoalSynthesisDraft, GoalSynthesisOutcome } from "../../domain/work/goal-synthesis-state.js";
import type { GoalEvidenceChangesQuery } from "./goal-evidence.js";
import type { JoiTurnRetryState } from "./joi-task.js";
import type { UserQuestionPrompt } from "../../../shared/user-questions.js";
import type { JoiInboxRecord } from "./joi-inbox.js";
import type { GoalIntentKind } from "../../domain/work/goal-lifecycle.js";

/** Private persisted evidence for one goal; never a display or diagnostics projection. */
export interface JoiGoalContext {
  originalRequest: string;
  destination?: string;
  completion?: { summary: string; disposition: string };
  previousDirectTurn?: { turnId: string; sessionId: string; completedAt: string; queryHints?: string[] };
  decisions: { kind: string; summary: string; detail: string }[];
  fogNotes: string[];
  totalResults?: number;
  previousWork?: { resultId: string; workId: string; title: string; partnerId: string }[];
  results: {
    artifactCount: number;
    artifacts: unknown[];
    body: string;
    resultId: string;
    title: string;
    workId: string;
  }[];
}

export interface JoiPendingInput {
  previousDataStall?: true;
  gapFocus?: GoalGapFocus;
  pendingReplySources?: number[];
  goalEpoch?: number;
  intent?: { kind: GoalIntentKind; epoch: number };
  retryState?: JoiTurnRetryState;
  /** Per-version private background; it never becomes a persisted user message. */
  synthesisContext?: {
    originalRequest: string;
    resultRevision: number;
    requirementsRevision: number;
    previous?: { disposition: string; stateRef: string };
    changesRead: Omit<GoalEvidenceChangesQuery, "goalInputId" | "workbenchId" | "cursor">;
    totalChanges: number;
    totalResults: number;
    gapCount: number;
    /** Revalidated prior requirement coverage; not a current completion decision. */
    priorCoverage?: { mandatoryCount: number; verifiedCount: number; remainingCount: number; remainingRequirementIds: string[]; unscopedGapCount: number };
  };
  requirementsRevision?: number;
  automationRoutineId?: string;
  automationExecutionId?: string;
  automationExecutionPrompt?: string;
  attachments?: { attachmentId: string; filename: string; mimeType: string; size: number }[];
  workbenchId?: string;
  body: string;
  continuationPrompt?: string;
  goalContext?: JoiGoalContext;
  goalInputId?: string;
  inputId: string;
  resultRevision?: number;
  resolvedAction?: { actionId: string; decision: "RESUME"; workId: string };
  partnerQuestionReview?: { actionId: string; workId: string };
  status: "CLARIFICATION_REQUIRED" | "CONSUMED" | "PENDING" | "ROUTED";
}

export type JoiCompletionOutcome = "DIRECT_ANSWER" | "TEAM_READY" | GoalSynthesisOutcome;

export interface JoiInputCompletion {
  /** Private canonical message establishing the delivered output. */
  finalDelivery?: { messageId: string };
  synthesisState?: GoalSynthesisDraft;
  completionSummary: string;
  outcome: JoiCompletionOutcome;
  /** The model explicitly committed this outcome with turn_complete. */
  committedByTool?: boolean;
}

export interface JoiCoordinatorStore {
  deferInterjectionTurn?(inputId:string,turnId:string):Promise<boolean>;
  consumeObsoletePartnerAnswerReview?(inputId: string): Promise<boolean>;
  finalizeInput?(inputId: string, turnId: string, completion?: JoiInputCompletion): Promise<unknown>;
  deferObsoleteSynthesis?(inputId: string, turnId?: string): Promise<boolean>;
  validateSynthesisState?(inputId: string, draft: GoalSynthesisDraft | undefined, outcome: GoalSynthesisOutcome): Promise<void>;
  completeResolvedAction?(input: { actionId: string; inputId: string; turnId: string }): Promise<void>;
  /** Match the receipt to this turn, or check for any plan before correcting a rejected dispatch. */
  hasCommittedDispatch?(turnId: string, planId?: string): Promise<boolean>;
  completeInput(inputId: string, turnId: string, completion?: JoiInputCompletion): Promise<unknown>;
  createTurn(input: {
    selectionReason?: string;
    expectedGoalEpoch?: number;
    workbenchId: string;
    createdAt: string;
    inputId: string;
    modelRevisionId?: string;
    /** The requirements revision this turn starts from; a tool-less turn ends against it. */
    requirementsRevision?: number;
    sessionId: string;
    sessionGeneration?: number;
    sourceRevisionId?: string;
    turnId: string;
  }): Promise<void>;
  failTurn?(inputId: string, turnId: string, failure?: {
    reasonCode: string;
    /** Every mutating call settled with trusted proof that durable submission never began. */
    replaySafe?: boolean;
    /** Settled review calls contain only lookups, internal map facts or proven pre-execution rejections. */
    reviewReplaySafe?: boolean;
  }): Promise<void>;
  loadInput(inputId: string): Promise<JoiPendingInput | null>;
  reviewFiles?(goalId:string,turnId:string): Promise<NonNullable<JoiPendingInput["attachments"]>>;
  recordTurnProgress?(turnId: string, progress: { formalOutputStarted: boolean; sideEffectStarted: boolean }): Promise<void>;
  recordTurnActivity?(turnId: string, activity: { sequence: number; kind: "DATA" | "TOOL_PROGRESS" | "LIFECYCLE"; bytes: number; observedAt?: string; semanticObservedAt?: string }): Promise<void>;
  askProjectRuleDecision?(inputId: string, question: UserQuestionPrompt & { toolCallId: string }): Promise<number | null>;
  requireClarification(inputId: string, reasonCode: string, prompt?: string, action?: {
    actionId: string;
    kind: "PARTNER_QUESTION";
    runId: string;
    workId: string;
  }, proposal?: WorkbenchProposalDto, question?: UserQuestionPrompt & { toolCallId?: string }): Promise<void>;
  /** Apply an already-persisted queue answer; safe to retry after a failed callback. */
  applyAnsweredGoalQuestion?(questionId: string): Promise<JoiInboxRecord | null>;
  resumeGoal?(input: { inputId: string; turnId: string; requirementsRevision?: number }): Promise<{ status: "OPEN" }>;
  updateTurnSource?(turnId: string, sourceRevisionId: string, modelRevisionId: string, reason?: string): Promise<void>;
}

export interface ReasoningFailureClassifier {
  classify(error: unknown): SourceFailureKind | null;
}

export interface WorkbenchRoutingRuntime {
  /**
   * `route` selects a clear unique scope match, asks for selection, or proposes a draft.
   * `abstract` only proposes a durable context; creating it requires user confirmation.
   */
  decide(input: {
    workbenches: WorkbenchSummary[];
    input: string;
    mode?: "abstract" | "route";
    repair: boolean;
  }): Promise<unknown>;
}
