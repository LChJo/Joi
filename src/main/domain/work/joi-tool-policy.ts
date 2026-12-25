export type JoiToolPhase = "PLANNING" | "SYNTHESIS" | "COVERAGE" | "CORRECTION";
export type JoiToolEffect = "OBSERVATION" | "IDEMPOTENT" | "ACTION";

export interface JoiToolCapability {
  effect: JoiToolEffect;
  synthesis?: true;
  compactSynthesis?: true;
  coverage?: true;
  correction?: true;
  outcome?: true;
  reviewFact?: true;
  requirements?: "VERSIONED" | "SCOPED";
  sequential?: true;
}

const observe = { effect: "OBSERVATION" } as const;
const evidence = { ...observe, synthesis: true, coverage: true, correction: true } as const;
const settlementEvidence = { ...evidence, compactSynthesis: true } as const;
const synthesisObserve = { ...observe, synthesis: true } as const;
const action = { effect: "ACTION" } as const;
const outcome = { ...action, outcome: true } as const;
const synthesisAction = { ...action, synthesis: true } as const;
const synthesisOutcome = { ...outcome, synthesis: true } as const;
const reviewFact = { ...action, reviewFact: true } as const;
const internalDecision = { effect: "IDEMPOTENT", outcome: true } as const;
const versioned = { requirements: "VERSIONED" } as const;
const scoped = { requirements: "SCOPED" } as const;

/** Internal reasoning capabilities; projection does not grant handler or resource access. */
export const JOI_INTERNAL_CAPABILITIES = {
  context_read_history: settlementEvidence,
  workbench_read_history: settlementEvidence,
  goal_read_inputs: { ...settlementEvidence, ...scoped },
  goal_update_requirements: { effect: "IDEMPOTENT", synthesis: true, coverage: true, ...scoped },
  work_list_goal: settlementEvidence,
  work_read_brief: settlementEvidence,
  work_update_brief: { ...synthesisOutcome, ...versioned },
  work_inspect_goal: evidence,
  goal_review_interjections: internalDecision,
  goal_recheck_coverage: internalDecision,
  workbench_list_summaries: observe,
  workbench_bind_workspace: action,
  workbench_suggest_merge: outcome,
  workbench_suggest_archive: outcome,
  model_list_sources: synthesisObserve,
  partner_list_skills: synthesisObserve,
  joi_read_skill: settlementEvidence,
  partner_list_available: synthesisObserve,
  partner_inspect_revision: synthesisObserve,
  partner_create: action,
  partner_set_model: synthesisAction,
  partner_set_skills: action,
  partner_set_tools: synthesisAction,
  partner_create_instance: action,
  partner_list_instances: synthesisObserve,
  partner_dispose_instance: action,
  work_dispatch: { ...outcome, ...versioned, sequential: true },
  work_supplement: { ...synthesisOutcome, ...versioned },
  work_read_result: settlementEvidence,
  work_read_evidence: settlementEvidence,
  attachment_read: settlementEvidence,
  work_cancel: { ...synthesisOutcome, ...scoped },
  work_reassign: { ...synthesisOutcome, ...versioned },
  work_resume: { ...synthesisOutcome, ...versioned },
  schedule_plan: outcome,
  create_automation: outcome,
  list_automations: observe,
  get_automation: observe,
  update_automation: outcome,
  delete_automation: outcome,
  run_automation_now: outcome,
  goal_resume: { ...outcome, ...versioned },
  user_ask: { ...outcome, sequential: true },
  turn_complete: { ...outcome, ...versioned, synthesis: true, compactSynthesis: true, coverage: true, correction: true, sequential: true },
  harness_name_destination: reviewFact,
  harness_chart_path: reviewFact,
  harness_record_decision: reviewFact,
  harness_note_fog: reviewFact,
} as const satisfies Record<string, JoiToolCapability>;

export type JoiInternalToolName = keyof typeof JOI_INTERNAL_CAPABILITIES;

export function isJoiInternalToolName(name: string): name is JoiInternalToolName {
  return Object.hasOwn(JOI_INTERNAL_CAPABILITIES, name);
}

const displayTools = new Set(["bash", "edit", "find", "git_read", "grep", "ls", "read", "write", "web_search", "fetch_content"]);

/** Only fixed tool identifiers may leave a private tool trace as method or progress labels. */
export function isJoiDisplayToolName(name: string): boolean {
  return displayTools.has(name) || isJoiInternalToolName(name);
}

// Names are advisory. A returned shell call cannot establish scope, delivery or coverage.
const queryLabels = ["lark-cli im +chat-search", "lark-cli im +chat-messages-list", "lark-cli im +threads-messages-list"];

export function safeJoiQueryHints(value: unknown): string[] {
  return Array.isArray(value) ? queryLabels.filter(label => value.includes(label)) : [];
}

// Scoped host tools still require factory provenance. Only known local observations
// can be projected into an evidence-only turn; external or unknown effects stay actions.
const leaderCapabilities: Readonly<Record<string, JoiToolCapability>> = {
  read: evidence,
  ls: evidence,
  find: evidence,
  grep: evidence,
  git_read: evidence,
  financial_calculate: evidence,
  research_audit: evidence,
  work_steer: outcome,
};

export function joiToolCapability(name: string): JoiToolCapability {
  if (isJoiInternalToolName(name)) return JOI_INTERNAL_CAPABILITIES[name];
  // The hasOwn guard rejects prototype keys; the fallback only satisfies noUncheckedIndexedAccess.
  return Object.hasOwn(leaderCapabilities, name) ? leaderCapabilities[name] ?? action : action;
}

export function joiToolAllowedInPhase(name: string, phase: JoiToolPhase): boolean {
  const policy = joiToolCapability(name);
  return phase === "PLANNING" || (phase === "SYNTHESIS" ? policy.synthesis === true
    : phase === "COVERAGE" ? policy.coverage === true : policy.correction === true);
}

export function joiToolPhaseForInput(inputId: string): JoiToolPhase {
  if (inputId.startsWith("joi_result_input:goal:")) return inputId.endsWith(":coverage") ? "COVERAGE" : "SYNTHESIS";
  return inputId.startsWith("joi_recovery:goal:") ? "SYNTHESIS" : "PLANNING";
}

export function joiLeaderInspectionOnly(inputId: string): boolean {
  return joiToolPhaseForInput(inputId) !== "PLANNING"
    || inputId.startsWith("joi_harness_review:goal:")
    || inputId.startsWith("joi_stability:interjections:") || inputId.startsWith("joi_stability:blocked-next-step:");
}
