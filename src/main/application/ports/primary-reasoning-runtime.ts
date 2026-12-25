import type { GoalSynthesisDraft } from "../../domain/work/goal-synthesis-state.js";
import type { JoiCompletionOutcome } from "./joi-coordinator.js";
import type { GoalRepeatSource, PresentedRequirements } from "./goal-requirements.js";
import type { SummaryRetryState } from "./summary-state.js";
import type { PartnerSessionState } from "./partner-instances.js";

export type JoiReasoningOutcome = JoiCompletionOutcome | "MAP_CLEARED";
export type ReasoningRepair = "requirements" | "tool-capability" | "tool-call-markup" | "missing-outcome" | "empty-completion" | "synthesis-state" | "synthesis-disposition";
export interface ReasoningActivity { kind: "DATA" | "TOOL_PROGRESS" | "LIFECYCLE"; bytes: number }

export type PrimaryReasoningEvent =
  | { type: "turn_started"; turnId: string }
  | { type: "text_delta"; delta: string; turnId: string }
  | { type: "final_output"; text: string; messageId?: string; turnId: string }
  | { type: "thinking_delta"; delta: string; turnId: string }
  | { type: "tool_started"; toolCallId: string; toolName: string; turnId: string }
  | { type: "tool_finished"; isError: boolean; outcome?: JoiReasoningOutcome; synthesisState?: GoalSynthesisDraft; synthesisCorrectionExhausted?: true; synthesisCoverageExhausted?: true; reasonCode?: string; replaySafeRejection?: true;
      dispatchRetryRequired?: true; dispatchPlanId?: string; toolCallId: string; toolName: string; turnId: string }
  | { type: "turn_finished"; turnId: string };

export interface StartReasoningTurnInput {
  repeatSource?: GoalRepeatSource;
  workbenchId: string;
  /** Attachment ids bound to this input; scopes tools like attachment_read. */
  attachmentIds?: readonly string[];
  /** Original goal input when this turn serves a derived input (synthesis / harness review). */
  goalInputId?: string;
  /** Image attachments delivered as multimodal parts alongside the prompt. */
  images?: readonly { data: string; mimeType: string }[];
  inputId: string;
  /** A business turn owns its execution history, including any in-turn repairs. */
  executionScope?: "turn";
  modelId: string;
  modelRevisionId: string;
  onEvent?: (event: PrimaryReasoningEvent) => void;
  /** Live SDK facts only; restored transcript events do not renew supervision. */
  onActivity?: (activity: ReasoningActivity) => void;
  prompt: string;
  /** Current user reply, provided only to the model request during this business turn. */
  privateReplyPrompt?: string;
  /** Identifies a bounded repair request within the same business turn. */
  repair?: ReasoningRepair;
  /** Limit a current, ready settlement pass to its evidence readers and outcome tool. */
  compactSynthesis?: true;
  /** Refreshed private reference data for this request, excluded from the durable transcript. */
  backgroundContext?: string;
  /** Richer bounded alternatives, ordered from smaller to larger; selected only with spare capacity. */
  backgroundContextVariants?: readonly string[];
  /** Mandatory goal context, refreshed after tools and never saved in the transcript. */
  requiredContext?: string;
  refreshRequiredContext?: () => Promise<string>;
  presentedRequirements?: PresentedRequirements;
  sessionId: string;
  sourceId: string;
  sourceRevisionId: string;
  systemPrompt: string;
  /** Selected skill metadata and its scoped read instructions. */
  skillContext?: string;
  turnId: string;
}

export interface JoiReasoningSessionSnapshot {
  /** Private method labels. Never include arguments, results or coverage claims. */
  queryHints?: string[];
  piSession?: PartnerSessionState["piSession"];
  piNativeSession?: PartnerSessionState["piNativeSession"];
  summaryRetry?: SummaryRetryState | undefined;
  workbenchId: string;
  /** Immutable private source messages replaced by checkpoints, available only to this session's history tool. */
  archivedMessages?: unknown[];
  compaction?: {
    softPending?: boolean;
    compactedMessages: number;
    count: number;
    lastCompactedAt: string;
    summary: string;
    /** Private archive interval covered by this checkpoint; never a business completion marker. */
    coverage?: {
      checkpointId: string;
      coveredFrom: number;
      coveredTo: number;
      transcriptId: string;
    };
  } | undefined;
  messages: unknown[];
  modelRevisionId: string;
  sessionId: string;
  sourceRevisionId: string;
  systemPrompt: string;
  updatedAt: string;
}

export interface ReasoningSessionStore {
  load(sessionId: string): Promise<JoiReasoningSessionSnapshot | null>;
  listPriorTurnIds?(scope: { sessionId: string; workbenchId: string; turnId: string }): Promise<string[]>;
  save(snapshot: JoiReasoningSessionSnapshot): Promise<void>;
}

export interface PrimaryReasoningRuntime {
  abort(sessionId: string): void;
  followUp(sessionId: string, text: string): void;
  isRunning(sessionId: string): boolean;
  restore(sessionId: string): Promise<boolean>;
  /**
   * Drops this Turn's transcript from the session, for a Turn that failed after `startTurn`
   * returned. Resolves false when nothing was rolled back — an unknown session, a stream still
   * running, or a Turn that never marked a rollback point — so the caller can report it.
   */
  rollbackTurn(sessionId: string, turnId: string): Promise<boolean>;
  startTurn(input: StartReasoningTurnInput): Promise<void>;
  steer(sessionId: string, text: string): void;
  waitForIdle(sessionId: string): Promise<void>;
}
