import type { UserQuestionDto } from "./user-questions.js";

/** Fixed task input remains independent of the interface locale. */
export const REVIEW_RETRY_TEXT = "沿用已保存的回答，重试评审。";
export const GOAL_CONTINUATION_STALLED_PROMPT = "自动补充仍未获得新证据。你可以补充线索或调整本次范围。";
export const GOAL_RECENT_AGENT_LIMIT = 100;

export const MODEL_SOURCE_KINDS = [
  "kimi",
  "glm",
  "qwen",
  "doubao",
  "minimax",
  "deepseek",
  "codex",
  "antigravity",
  "generic-openai",
] as const;

export type ModelSourceKindDto = (typeof MODEL_SOURCE_KINDS)[number];
export const MODEL_SOURCE_ACCESS_MODES = ["api", "coding-plan", "token-plan", "custom"] as const;
export type ModelSourceAccessModeDto = (typeof MODEL_SOURCE_ACCESS_MODES)[number];
export const MODEL_SOURCE_PROTOCOLS = ["openai", "anthropic", "google"] as const;
export type ModelSourceProtocolDto = (typeof MODEL_SOURCE_PROTOCOLS)[number];
/** Ordered least-to-most, mirroring pi-ai's own thinking ladder with `minimal` left out. The
 *  order is also the order the settings page renders, so the array must stay sorted. */
export const THINKING_EFFORTS = ["off", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingEffort = (typeof THINKING_EFFORTS)[number];
export const THINKING_EFFORT_LABELS: Record<ThinkingEffort, string> = {
  off: "关闭",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
};
export const MODEL_SOURCE_CHOICES = [
  { kind: "kimi", label: "Kimi", options: [
    { accessMode: "api", description: "开放平台按量计费", label: "开放平台 API", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
    ] },
    { accessMode: "coding-plan", description: "Kimi 会员编程权益", label: "Kimi Code", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
  ] },
  { kind: "glm", label: "GLM", options: [
    { accessMode: "api", description: "智谱开放平台按量计费", label: "开放平台 API", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
    ] },
    { accessMode: "coding-plan", description: "GLM 编程订阅套餐", label: "GLM Coding Plan", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
  ] },
  { kind: "qwen", label: "Qwen", options: [
    { accessMode: "api", description: "阿里云百炼按量计费", label: "百炼 API", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
    { accessMode: "coding-plan", description: "百炼编程订阅套餐", label: "百炼 Coding Plan", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
    { accessMode: "token-plan", description: "百炼 Credits 订阅套餐", label: "百炼 Token Plan", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
  ] },
  { kind: "doubao", label: "Doubao", options: [
    { accessMode: "api", description: "火山方舟按量计费", label: "方舟 API", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
    ] },
    { accessMode: "coding-plan", description: "火山方舟编程订阅套餐", label: "方舟 Coding Plan", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
  ] },
  { kind: "minimax", label: "MiniMax", options: [
    { accessMode: "api", description: "开放平台按量计费", label: "开放平台 API", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
    { accessMode: "coding-plan", description: "MiniMax 订阅额度", label: "MiniMax Token Plan", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
  ] },
  { kind: "deepseek", label: "DeepSeek", options: [
    { accessMode: "api", description: "DeepSeek 开放平台按量计费", label: "DeepSeek API", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
    ] },
  ] },
  { kind: "generic-openai", label: "通用平台", options: [
    { accessMode: "custom", description: "自定义兼容接口", label: "自定义接口", protocols: [
      { description: "OpenAI Responses", label: "OpenAI-compatible", protocol: "openai" },
      { description: "Anthropic Messages", label: "Anthropic-compatible", protocol: "anthropic" },
    ] },
  ] },
] as const satisfies readonly {
  kind: ModelSourceKindDto;
  label: string;
  options: readonly {
    accessMode: ModelSourceAccessModeDto;
    description: string;
    label: string;
    protocols: readonly { description: string; label: string; protocol: ModelSourceProtocolDto }[];
  }[];
}[];
export type ModelSourceStatusDto = "DRAFT" | "VALIDATING" | "READY" | "DEGRADED" | "NEEDS_AUTH" | "DISABLED";

export type CodexLoginMethod = "browser" | "device_code";
export type CodexLoginState =
  | { status: "starting" | "validating" | "canceled" | "expired" }
  | { status: "browser"; url: string; acceptsCallback: boolean }
  | { status: "device_code"; url: string; userCode: string }
  | { status: "completed"; source: ModelSourceDto }
  /** Bounded reason for the failure; only sources that report diagnostics carry it. */
  | { status: "failed"; reasonCode?: string };
export type CodexLoginDto = { attemptId: string } & CodexLoginState;
export interface CodexAccountDto {
  expiresAt: string;
  maskedAccount?: string;
  plan?: string;
  /** Granted subscription scopes as short names; absent for sources that do not report them. */
  scopes?: string[];
}

/** One sanitized stage of a subscription sign-in attempt; stage and reason codes are bounded ASCII. */
export interface AntigravityLoginStageDto {
  stage: string;
  outcome: "ok" | "fallback" | "failed" | "skipped";
  reasonCode?: string;
  at: string;
  latencyMs: number;
}

export interface AntigravityLoginDiagnosticsDto {
  provider: string;
  attemptId?: string;
  startedAt: string;
  finishedAt?: string;
  outcome: "in_progress" | "completed" | "failed" | "canceled" | "expired";
  stages: AntigravityLoginStageDto[];
  /** Only ever the masked form of the account email. */
  accountEmail?: string;
  grantedScopes?: string[];
  missingScopes?: string[];
  clientSource?: "builtin" | "env";
}

export interface AntigravityRevocationDto {
  kind: "antigravity";
  trigger: "reconnect" | "delete";
  outcome: "revoked" | "already_invalid" | "failed" | "skipped";
  reasonCode?: string;
  at: string;
}

export interface AntigravityDiagnosticsDto {
  login?: AntigravityLoginDiagnosticsDto;
  revocations: AntigravityRevocationDto[];
}

export interface WorkbenchDto {
  workbenchId: string;
  name: string;
  scopeSummary: string;
  updatedAt: string;
}

export interface WorkbenchWorkspaceDto {
  displayName: string;
  failureReasonCode?: string;
  kind: "BOUND" | "MANAGED";
  status: "FAILED" | "PROVISIONING" | "READY";
}

export interface WorkbenchDetailDto {
  activeWork: WorkItemDto[];
  workbenchId: string;
  instances: {
    engine: PartnerEngineDto;
    instanceId: string;
    lastUsedAt: string;
    partnerId: string;
    partnerName: string;
    sessionPolicy: "EPHEMERAL" | "RESIDENT";
    status: "BUSY" | "IDLE";
  }[];
  name: string;
  personaRevisionId: string;
  projectLabel: string;
  recentOutcomes: {
    completedAt: string;
    goalId: string;
    resultRevision: number;
    status: "COMPLETED" | "COMPLETED_WITH_GAPS" | "FAILED" | "CANCELED";
    summary: string;
    title: string;
  }[];
  recentResults: {
    createdAt: string;
    isLate: boolean;
    partnerRevisionId: string;
    resultId: string;
    status: "COMPLETED" | "FAILED" | "WAITING_INPUT" | "WAITING_AUTH" | "UNKNOWN";
    summary: string;
    workId: string;
  }[];
  responsibility: string;
  updatedAt: string;
  workspace: WorkbenchWorkspaceDto;
}

export interface WorkbenchChangeRequestDto {
  createdAt: string;
  kind: "ARCHIVE" | "MERGE";
  reason: string;
  requestId: string;
  sourceWorkbenchId: string;
  status: "PENDING" | "CONFIRMED" | "REJECTED";
  targetWorkbenchId?: string;
}

export const PARTNER_ENGINES = ["claude-code", "codex", "pi-core"] as const;
export type PartnerEngineDto = (typeof PARTNER_ENGINES)[number];
export type ToolPolicyModeDto = "ALL" | "CUSTOM";
export interface CodexPermissionsDto {
  approvalPolicy: "never";
  networkAccessEnabled: boolean;
  sandboxMode: "read-only" | "workspace-write";
  webSearchMode: "disabled" | "cached" | "live";
}

export interface PartnerKnowledgeDocDto {
  bytes: number;
  createdAt: string;
  docId: string;
  filename: string;
  sha256: string;
}

export interface PartnerConfigurationDto {
  reasonCodes: string[];
  status: "ACTION_REQUIRED";
}

export interface PartnerDto {
  capabilities: string[];
  codexPermissions?: CodexPermissionsDto;
  configuration?: PartnerConfigurationDto;
  createdBy: "joi" | "user";
  description?: string;
  displayName: string;
  engine: PartnerEngineDto;
  engineModelId?: string;
  inFlightCount: number;
  kind: "local-pi" | "a2a";
  knowledgeDocCount: number;
  lifecyclePolicy: "DRAIN";
  modelIdOverride?: string;
  modelSourceId?: string;
  partnerId: string;
  partnerRevisionId: string;
  promptConfigured?: boolean;
  registryRevision: number;
  skills: string[];
  status: "ACTIVE" | "DISABLED" | "DELETED";
  toolPolicyMode?: ToolPolicyModeDto;
  tools: string[];
}

export interface PartnerPromptDto {
  prompt: string | null;
}

export interface PartnerModelTestDto {
  modelId?: string;
  partnerId: string;
  reasonCode?: string;
  sourceDisplayName?: string;
  sourceId?: string;
  status: "FAILED" | "READY";
  /** Absent when the state was derived from the pinned source alone and nothing has been tested. */
  testedAt?: string;
}

export interface ModelSourceDto {
  /** Available to the desktop model network settings. */
  codexAccount?: CodexAccountDto;
  anthropicAuthMode?: "bearer";
  accessMode: ModelSourceAccessModeDto;
  activeModel: {
    capability: "release-tested" | "custom-unverified-tools";
    /** Percent of the route's window at which the session is compacted; absent means joi's default. */
    compactionThresholdPercent?: number;
    contextWindow?: number;
    /** What the route will actually accept. `contextWindow`/`maxOutputTokens` are what the user
     *  configured; this is what the request is sized to — a provider that rejected an oversized
     *  request states its real limit, and joi holds the route to that until the process restarts. */
    effective?: { contextWindow: number; maxOutputTokens: number };
    id: string;
    maxOutputTokens?: number;
    revisionId: string;
    /** Absent means joi falls back to its endpoint allowlist (always-on hosts get "low", others "off"). */
    thinkingEffort?: ThinkingEffort;
  };
  activeSourceRevisionId: string;
  baseUrl?: string;
  credential: { configured: boolean; version: number };
  displayName: string;
  kind: ModelSourceKindDto;
  lastError?: string;
  lastValidatedAt?: string;
  order: number;
  primary: boolean;
  protocol: ModelSourceProtocolDto;
  reasonCode?: string;
  sourceId: string;
  status: ModelSourceStatusDto;
}

export interface WorkItemDto {
  executionPhase?: LocalExecutionPhaseDto;
  waitReason?: ExecutionWaitReasonDto;
  workbenchId: string;
  status: "PLANNED" | "READY" | "RUNNING" | "WAITING" | "COMPLETED" | "FAILED" | "CANCELED";
  title: string;
  workId: string;
}

export interface JoiRuntimeDto {
  configured: boolean;
  status: "NOT_CONFIGURED" | "READY" | "DEGRADED" | "NEEDS_ATTENTION";
  modelHealth?: { ready: number; recovering: number; unavailable: number };
}

export interface JoiSnapshotDto {
  workbenchChanges: WorkbenchChangeRequestDto[];
  workbenches: WorkbenchDto[];
  modelSources: ModelSourceDto[];
  partners: PartnerDto[];
  runtime: JoiRuntimeDto;
  work: WorkItemDto[];
}

export interface WorkbenchProposalDto {
  name: string;
  projectLabel: string;
  scopeSummary: string;
}

export interface WorkbenchBindingDto {
  bindInputId: string;
  questionId: string;
  questionVersion: number;
  idempotencyKey: string;
}

export interface JoiAcceptedMessageDto {
  questions?: UserQuestionDto[];
  workbenchProposal?: WorkbenchProposalDto;
  acceptedAt: string;
  workbenchId?: string;
  canceled?: boolean;
  clarificationPrompt?: string;
  clarificationReasonCode?: string;
  failure?: JoiGoalFailureDto;
  inputId: string;
  questionId?: string;
  questionVersion?: number;
  status: "CLARIFICATION_REQUIRED" | "CONSUMED" | "PENDING" | "ROUTED";
  textPreview?: string;
}

export interface JoiAttachmentDto {
  attachmentId: string;
  createdAt: string;
  filename: string;
  mimeType: string;
  size: number;
}

export interface JoiActivityDto {
  activityId: string;
  workbenchId?: string;
  kind: "MESSAGE" | "TURN" | "WORK" | "PARTNER_RESULT";
  occurredAt: string;
  status: string;
  workId?: string;
}

export type JoiGoalStatusDto = "ARRANGING" | "ARRANGED" | "RUNNING" | "REVIEWING" | "EXTENDING" | "NEEDS_ATTENTION" | "FINALIZING" | "COMPLETED" | "COMPLETED_WITH_GAPS" | "FAILED" | "CANCELED";

export type JoiFailureSuggestedActionDto = "CHECK_MODEL_SOURCE" | "RESTART_OR_UPDATE" | "RETRY_OR_EXPORT_DIAGNOSTICS";

export interface JoiGoalFailureDto {
  attempts: number;
  executionStarted: boolean;
  /** The failed turn started an action and has no receipt establishing safe replay. */
  replaySafetyUnknown?: true;
  reasonCode: string;
  suggestedAction: JoiFailureSuggestedActionDto;
}

export interface JoiGoalHarnessDto {
  currentLayer: number;
  decisionCount: number;
  destination?: string;
  fogCount: number;
  mapStatus: "ACTIVE" | "CLEARED";
  openPathCount: number;
  reviewedRevision: number;
  revision: number;
  topFogNote?: string;
  topPaths: { pathId: string; status: "CLOSED" | "OPEN" | "OUT_OF_SCOPE"; title: string }[];
}

export interface JoiGoalMapPathDto {
  pathId: string;
  layer: number;
  title: string;
  status: "CLOSED" | "OPEN" | "OUT_OF_SCOPE";
  workId?: string;
  workStatus?: "PLANNED" | "READY" | "RUNNING" | "WAITING" | "COMPLETED" | "FAILED" | "CANCELED";
  workspaceWait?: WorkspaceWaitDto;
  resolvedDecisionId?: string;
}

export interface JoiGoalMapDetailDto {
  progress?: JoiGoalProgressDto;
  destination?: string;
  mapStatus: "ACTIVE" | "CLEARED";
  revision: number;
  detailRevision?: number;
  pathOrderRevision?: number;
  currentLayer: number;
  pathCount: number;
  decisionCount: number;
  fogCount: number;
  paths: JoiGoalMapPathDto[];
  decisions: {
    decisionId: string;
    kind: "APPROACH" | "SCOPE" | "OUT_OF_SCOPE" | "WORKBENCH_REFINE";
    summary: string;
    detail: string;
    createdAt: string;
  }[];
  fog: {
    fogId: string;
    note: string;
    status: "ACTIVE" | "GRADUATED" | "ADVISORY" | "RESOLVED" | "OUT_OF_SCOPE";
    graduatedPathId?: string;
  }[];
}

export type JoiGoalProgressStageDto = "PLANNING" | "FINALIZING" | "REVIEWING" | "RECOVERING";

export interface JoiGoalLifecycleDto {
  version: 1;
  policyClass: "WAITING_PARTNERS" | "DISPATCHING" | "ORGANIZING" | "RECOVERING" | "EXPLORING" | "WAITING_USER" | "PAUSED" | "FINISHED";
  detailedState: string;
  executionState: "EXECUTING" | "QUEUED" | "SCHEDULED" | "STOPPING" | "STOP_UNCONFIRMED" | "NONE";
  enteredAt: string;
  observedAt: string;
  reasonCode?: string;
  nextCheckAt?: string;
  idleSince?: string;
  nextActionAt?: string;
  lastDataAt?: string;
  lastBusinessProgressAt?: string;
  ownerTurnId?: string;
  noProgressCount: number;
  noProgressLimit: number;
  stage?: JoiGoalProgressStageDto;
}

export interface JoiGoalPartnerInspectionDto {
  workId: string;
  status: string;
  accessMode: string;
  attemptId?: string;
  partnerRevisionId?: string;
  partnerId?: string;
  runId?: string;
  runStatus?: string;
  startedAt?: string;
  ownerHeartbeatAt?: string;
  executionPhase?: LocalExecutionPhaseDto;
  waitReason?: ExecutionWaitReasonDto;
  workspaceWait?: WorkspaceWaitDto;
  generation?: number;
  supervisionAvailable: boolean;
  supervision?: {
    state: "RUNNING" | "STOPPING" | "STOP_UNCONFIRMED";
    lastProgressAt: string;
    lastActivityAt: string;
    outputBytes: number;
    toolName?: string;
    toolStartedAt?: string;
    stopRequestedAt?: string;
    reasonCode?: string;
  };
  quarantined: boolean;
  failure?: { phase: string; reasonCode: string; retryable: boolean; sideEffectState: "NONE" | "OBSERVED" | "UNKNOWN"; routeLimitLearned: boolean };
  verification?: { resultId: string; status: "PASSED" | "FAILED" | "NOT_REQUIRED"; artifactCount: number };
  dependencies: { total: number; completed: number; failed: number; waiting: number };
  recovery?: { sourceWorkId: string; ordinal: number };
}

export interface JoiGoalInspectionPageDto {
  interjectionBatch?: { cutoffSourceRevision: number; firstSourceRevision: number };
  version: 1;
  observedAt: string;
  snapshotVersion: string;
  epoch: number;
  lifecycle: JoiGoalLifecycleDto;
  items: JoiGoalPartnerInspectionDto[];
  dependencies?: { workId: string; status: string }[];
  nextCursor?: string;
  capacity: { state: "UNAVAILABLE" } | { state: "AVAILABLE"; globalLimit: number; globalUsed: number; globalAvailable: number;
    perPartnerLimit: number; partners: Record<string,{ used: number; available: number }> };
}

export interface JoiGoalTurnProgressDto {
  turnId: string;
  stage: JoiGoalProgressStageDto;
  status: "PENDING" | "RUNNING" | "WAITING" | "COMPLETED" | "FAILED" | "ABORTED";
  startedAt: string;
  updatedAt: string;
  failureReasonCode?: "goal_independent_review_assignment_invalid" | "goal_requirements_reply_unassigned";
  summary?: JoiGoalTurnWorkSummaryDto;
}

/** Actual durable facts attributed to a turn, not its private reasoning or tool transcript. */
export interface JoiGoalTurnWorkSummaryDto {
  plannedWork: number;
  dispatchAttempts: number;
  evidenceReads: number;
  decisions: number;
  directions: number;
  fogDispositions: number;
  workTitles: string[];
  decisionSummaries: string[];
  outcome?: "DIRECT_ANSWER" | "TEAM_READY" | "RESULT_SYNTHESIZED" | "RESULT_CONTINUE" | "RESULT_BLOCKED";
}

export interface JoiGoalTurnPage { cursor?: string; limit?: number; }
export interface JoiGoalTurnPageDto { items: JoiGoalTurnProgressDto[]; nextCursor?: string; }

/** Safe execution facts only; private reasoning and tool bodies never enter this projection. */
export interface JoiGoalProgressDto {
  lifecycle?: JoiGoalLifecycleDto;
  workspaceWaits?: (WorkspaceWaitDto & { workId: string })[];
  workspaceWaitsComplete?: boolean;
  recoveryBlock?: { workId: string; reason: "STOPPING" | "STOP_UNCONFIRMED" | "ACTIVE_WORK" };
  state: "QUEUED" | "RUNNING" | "WAITING_PARTNERS" | "WAITING_USER" | "RECOVERING" | "IDLE" | "COMPLETED" | "FAILED" | "CANCELED";
  stage?: JoiGoalProgressStageDto;
  startedAt: string;
  updatedAt: string;
  turnCount: number;
  reviewCount: number;
  work: JoiGoalWorkDto;
  recentTurns: JoiGoalTurnProgressDto[];
}

/** Each map collection is paged with the same offset and limit, independently of the feed. */
export interface GoalReplyHistoryEntry {
  sequence: number;
  kind: "ADDITION" | "REVISION" | "LESSON";
  text: string;
  placement: "REQUIREMENT" | "EXECUTION";
}

export interface JoiGoalDetailDto {
  canInterject?: boolean;
  pendingInterjectionCount?: number;
  interjectionCount?: number;
  interjectionReviewing?: boolean;
  replyHistory?: GoalReplyHistoryEntry[];
  leaderModel?: { name:string; model:string; changeReason?:string };
  goalId: string;
  fullTitle: string;
  harness?: JoiGoalMapDetailDto;
  nextOffset?: number;
}

export interface JoiGoalDetailPage {
  offset?: number;
  limit?: number;
  view?: "summary" | "map";
}

export interface JoiGoalWorkDto {
  executing?: number;
  resourceWaiting?: number;
  waitingReasons?: ExecutionWaitReasonDto[];
  active: number;
  completed: number;
  failed: number;
  /**
   * How many of `failed` a recovery chain has superseded by finishing a replacement Work.
   * Optional so a caller that only needs the counts can omit a fact it does not project.
   */
  failedResolved?: number;
  total: number;
}

export interface JoiGoalCardBaseDto {
  canInterject?: boolean;
  pendingInterjectionCount?: number;
  interjectionCount?: number;
  interjectionReviewing?: boolean;
  requirementHistory?: string[];
  executionHistory?: string[];
  lifecycle?: JoiGoalLifecycleDto;
  agentCount: number;
  questions?: UserQuestionDto[];
  artifacts?: WorkbenchArtifactDto[];
  artifactCount?: number;
  artifactNextCursor?: string;
  workbench: { workbenchId: string; name: string; projectLabel?: string };
  /**
   * Whether the user may file this card away. `canDelete` cannot stand in for it: removal also
   * demands a finalized outcome, and a failed card that never reached one is exactly the card a
   * user wants out of the feed — archiving is reversible, so it can be offered there.
   */
  canArchive?: boolean;
  canDelete: boolean;
  completedAt?: string;
  /** Set while the card lives in the archived list instead of the home feed. */
  archivedAt?: string;
  completionSummary?: string;
  resultId?: string;
  failure?: JoiGoalFailureDto;
  /** Durable synthesis scheduling facts; an active reasoning turn has no recovery notice. */
  recovery?: { phase: "WAITING_RETRY"; attempts: number; retryAt: string } | { phase: "QUEUED"; attempts: number };
  goalId: string;
  harness?: JoiGoalHarnessDto;
  title: string;
  updatedAt: string;
  work: JoiGoalWorkDto;
}

export interface GoalSupplementOptions {
  attachmentIds?: string[];
  whenPaused?: boolean;
}

export interface JoiRetryOptions {
  attachmentIds?: string[];
  text?:string;
  requestId?:string;
  partnerId?:string;
}

export interface InterjectionTarget {
  partnerId: string;
  workId?: string;
  runId?: string;
}

export interface GoalInterjectionReceiptDto {
  files?: string[];
  deferred?: boolean;
  target?: InterjectionTarget;
  receivedAt?: string;
  interjectionId: string;
  goalId: string;
  sourceRevision: number;
  acceptedAt: string;
  status: "PENDING" | "REVIEWING" | "REVIEWED" | "UNREVIEWED";
  reviewedAt?: string;
}

export interface GoalInterjectionsPageDto {
  items: (GoalInterjectionReceiptDto & { text: string; requirements?: GoalReplyHistoryEntry[] })[];
  nextCursor?: string;
}

export type JoiGoalCardDto = JoiGoalCardBaseDto & (
  | { clarification: { autoContinueAt?: string; prompt?: string; questionId?: string; questionVersion?: number; reasonCode: string }; status: "NEEDS_ATTENTION" }
  | { clarification?: never; status: Exclude<JoiGoalStatusDto, "NEEDS_ATTENTION"> }
);

export type JoiThinkingStageDto = "ROUTING" | "PLANNING" | "DISPATCHING" | "RUNNING" | "WAITING" | "FINALIZING" | "REVIEWING" | "EXTENDING";

export interface JoiThinkingItemDto {
  agentCount: number;
  expiresAt?: string;
  goalId: string;
  phase: "queued" | "progressing" | "settled";
  stage: JoiThinkingStageDto;
  startedAt: string;
  turnId: string;
  work: JoiGoalWorkDto;
}

/** Ephemeral observations in host milliseconds. Never carries command arguments or output. */
export interface JoiTurnProgressDto {
  goalId: string;
  turnId: string;
  phase: "PREPARING" | "MODEL" | "THINKING" | "TOOL" | "FINALIZING" | "STOPPING";
  tool?: string;
  startedAt: number;
  phaseStartedAt: number;
  lastDataAt: number;
}

export interface JoiTurnProgressSnapshotDto {
  revision: number;
  observedAt: number;
  items: JoiTurnProgressDto[];
}

export interface JoiHomeFeedDto {
  /**
   * Every goal card, archived ones included: a card carries `archivedAt` when the user filed it
   * away, and the clients partition the list from there.
   *
   * Filtering in SQL instead would mean a second run of the feed's projection query for a list
   * nobody polls — and archived cards would still have to travel here for the archive screen and
   * for `RemoteHomeQueryService.goal()` to open one. The payload is what it was before archiving
   * existed, since these cards used to sit in this list until they were removed.
   */
  goals: JoiGoalCardDto[];
  thinking: JoiThinkingItemDto[];
  unassignedActions: JoiAcceptedMessageDto[];
  /**
   * Pending workbench confirmations ride along with the feed so the home screen polls one endpoint.
   * Absent on transports that do not carry them.
   */
  workbenchChanges?: WorkbenchChangeRequestDto[];
}

export type WorkbenchAgentStatusDto = "IDLE" | "RUNNING" | "WAITING" | "COMPLETED" | "FAILED" | "CANCELED" | "UNKNOWN";
export type LocalExecutionPhaseDto = "READ_QUEUED" | "READ_RUNNING" | "WRITE_QUEUED" | "WRITE_RUNNING";
export type ExecutionWaitReasonDto = "CAPACITY" | "WORKSPACE_READ" | "WORKSPACE_WRITE";

export interface WorkspaceWaitDto {
  reason: "WORKSPACE_READ" | "WORKSPACE_WRITE";
  waitingSince: string;
  queuePosition?: number;
  lastProgressAt?: string;
  blockerCount: number;
  blockers: { workId: string; title?: string; kind: "LEASE" | "QUEUE" | "QUARANTINE"; lastProgressAt?: string }[];
}

export interface WorkbenchAgentCardDto {
  supervision?: {
    state: "RUNNING" | "STOPPING" | "STOP_UNCONFIRMED";
    lastProgressAt: string;
    lastActivityAt: string;
    outputBytes: number;
    toolName?: string;
    toolStartedAt?: string;
    stopRequestedAt?: string;
    reasonCode?: string;
  };
  questionContinuation?: "QUEUED" | "CONTINUED";
  /** A retained deliverable whose acceptance could not be established; execution status is unchanged. */
  resultAssessment?: "INSUFFICIENT";
  executionPhase?: LocalExecutionPhaseDto;
  waitReason?: ExecutionWaitReasonDto;
  agentId: string;
  workbenchId: string;
  canDelete: boolean;
  createdAt: string;
  engine: PartnerEngineDto;
  lastActivityAt: string;
  /** Recorded model identity for the selected goal-scoped execution, when available. */
  modelSourceName?: string;
  modelId?: string;
  partnerId: string;
  partnerName: string;
  sessionPolicy: "EPHEMERAL" | "RESIDENT";
  status: WorkbenchAgentStatusDto;
  transport: "A2A" | "LOCAL";
}

export interface WorkbenchArtifactDto {
  artifactId?: string;
  /** Number of changed files represented by a folder row; its identity opens the source file's parent. */
  fileCount?: number;
  /**
   * POSIX relative directory used for folder grouping in the renderer.
   * - FILE: dirname of the workspace-relative path; undefined for workspace-root
   *   files and for non-workspace refs (e.g. "work_result_artifact:").
   * - DIRECTORY: the directory's own workspace-relative path (undefined when unknown).
   */
  directory?: string;
  kind: "DIRECTORY" | "FILE";
  mimeType: string;
  name: string;
  size: number;
}

export interface AgentConversationEntryDto {
  artifact?: WorkbenchArtifactDto;
  createdAt: string;
  entryId: string;
  kind: "MARKDOWN" | "TOOL_CALL" | "TOOL_RESULT" | "ARTIFACT" | "ERROR";
  role: "USER" | "AGENT" | "TOOL" | "SYSTEM";
  sequence: number;
  text?: string;
  /** Identity of a supplemental user turn delivered within this execution. */
  steeringTurnId?: string;
  /** Opaque link to the private tool body; never a payload, so it stays safe on this surface. */
  toolCallId?: string;
  toolName?: string;
  /** Safe lifecycle fact, independent of the private tool result body. */
  toolState?: "started" | "completed" | "failed";
  /** True only when the private output has been stored and can be requested locally. */
  toolTraceAvailable?: boolean;
}

/**
 * Private per-call tool body for local debugging (AC-61). Read on demand only, never part
 * of the conversation projection, the home feed, diagnostics, SSE or the remote surface.
 */
export interface WorkbenchToolTraceDto {
  command: string;
  isError: boolean;
  result: string;
  toolCallId: string;
  toolName: string;
  truncated: boolean;
}

export interface AgentConversationMessagesDto {
  items: AgentConversationEntryDto[];
  nextCursor?: string;
}

export interface AgentConversationPageDto extends AgentConversationMessagesDto {
  agent: WorkbenchAgentCardDto;
}
