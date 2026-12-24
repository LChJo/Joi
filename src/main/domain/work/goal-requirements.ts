import { DomainError } from "../errors.js";

/** A correction identifies the violated source rule without returning the cited text. */
export class RequirementSourceError extends DomainError {
  constructor(readonly issue: "INVALID_SPAN" | "QUOTE_MISMATCH" | "AMBIGUOUS_QUOTE" | "UNREAD_SOURCE" | "NEW_CORRECTION_REQUIRED", message: string) {
    super("goal_requirements_source_invalid", message);
  }
}

export interface RequirementSource {
  sourceRevision: number;
  start: number;
  end: number;
}

export interface GoalRequirement {
  /** User-requested destination whose delivered state needs confirmation. */
  deliveryTarget?: string;
  /** The acceptance authority extracted from the same trusted source as this requirement. */
  acceptanceReview?: "SYNTHESIS" | "INDEPENDENT_REVIEW" | "USER_APPROVAL";
  id: string;
  kind: "OBJECTIVE" | "DELIVERABLE" | "CONSTRAINT" | "PREFERENCE";
  mandatory: boolean;
  scope: "GLOBAL" | "SCOPED";
  lifetime?: "EXECUTION";
  text: string;
  source: RequirementSource;
  explicitUserCorrection?: true;
}

export interface GoalRequirements {
  goalInputId: string;
  workbenchId: string;
  revision: number;
  sourceRevision: number;
  processedSourceRevision: number;
  status: "DIRTY" | "READY";
  requirements: GoalRequirement[];
  latestRoutineSourceRevision?: number;
  executionPrompt?: string;
  nextUnreadSource?: { sourceRevision: number; offset: number; totalChars: number };
}

export interface RequirementsUpdate {
  goalInputId: string;
  workbenchId: string;
  expectedRevision: number;
  processedSourceRevision: number;
  upserts: (GoalRequirement & { historyKind?: "LESSON"; goalImpact?: "FINAL_ACCEPTANCE" | "CONTINUING_RULE" | "CONTINUING_PREFERENCE" })[];
  retirements: { id: string; summary?: string; source: RequirementSource; explicitUserCorrection?: true }[];
  delegatedActions?: RequirementSource[];
  withdrawDelegations?: { action: RequirementSource; source: RequirementSource; explicitUserCorrection: boolean }[];
  expiredExecutionRepairs?: { id: string; source: RequirementSource; explicitOccurrenceScope: boolean }[];
}

export function sameGoalRequirement(left: GoalRequirement, right: GoalRequirement): boolean {
  return left.text === right.text && left.kind === right.kind && left.mandatory === right.mandatory && left.scope === right.scope
    && left.lifetime === right.lifetime && left.acceptanceReview === right.acceptanceReview && left.deliveryTarget === right.deliveryTarget;
}

export function requiresWorkBackedAcceptance(requirements: readonly GoalRequirement[]): boolean {
  return requirements.some(item => item.mandatory && (item.deliveryTarget !== undefined
    || item.acceptanceReview === "INDEPENDENT_REVIEW" || item.acceptanceReview === "USER_APPROVAL"));
}

export function assertCurrentRequirements(contract: GoalRequirements, expectedRevision?: number): void {
  if (contract.status !== "READY" || contract.processedSourceRevision !== contract.sourceRevision) {
    throw new DomainError("goal_requirements_pending", "Process the new user inputs first.");
  }
  if (expectedRevision !== contract.revision) throw new DomainError("goal_requirements_stale", "Read the current requirements and refresh the task.");
}

export function hasOnlyInitialRequirementSource(contract: GoalRequirements): boolean {
  return contract.revision === 0 && contract.sourceRevision === 1 && contract.processedSourceRevision === 0;
}

/** Untouched requirements remain active; every replacement needs a new trusted source. */
export function mergeGoalRequirements(current: GoalRequirements, update: RequirementsUpdate): GoalRequirement[] {
  if (update.expectedRevision !== current.revision) throw new DomainError("goal_requirements_stale", "Read the current requirements before updating them.");
  if (!Number.isInteger(update.processedSourceRevision) || update.processedSourceRevision < current.processedSourceRevision || update.processedSourceRevision > current.sourceRevision) {
    throw new DomainError("goal_requirements_pending", "Acknowledge only the sequentially processed user sources.");
  }
  const latestRoutineSourceRevision = current.latestRoutineSourceRevision ?? 0;
  const expired = (item: GoalRequirement) => item.lifetime === "EXECUTION" && item.source.sourceRevision < latestRoutineSourceRevision;
  const requirements = new Map(current.requirements.filter(item => !expired(item)).map(item => [item.id, item]));
  const touched = new Set<string>();
  for (const change of [...update.upserts, ...update.retirements]) {
    if (!change.id.trim() || change.id.length > 120 || touched.has(change.id)) throw new DomainError("goal_requirements_invalid", "Requirement identifiers must be unique and nonblank.");
    touched.add(change.id);
    const candidate = "text" in change ? change as GoalRequirement : undefined;
    if (candidate !== undefined) {
      if (!candidate.text.trim() || !["OBJECTIVE", "DELIVERABLE", "CONSTRAINT", "PREFERENCE"].includes(candidate.kind)
        || !["GLOBAL", "SCOPED"].includes(candidate.scope) || typeof candidate.mandatory !== "boolean"
        || (candidate.deliveryTarget !== undefined && (candidate.kind !== "DELIVERABLE" || typeof candidate.deliveryTarget !== "string"
          || !candidate.deliveryTarget.trim() || candidate.deliveryTarget.length > 512))
        || (candidate.lifetime !== undefined && !["EXECUTION"].includes(candidate.lifetime))
        || (candidate.acceptanceReview !== undefined && !["SYNTHESIS", "INDEPENDENT_REVIEW", "USER_APPROVAL"].includes(candidate.acceptanceReview))) {
        throw new DomainError("goal_requirements_invalid", "A requirement must have text, kind and scope.");
      }
      if (expired(candidate)) continue;
    }
    const previous = requirements.get(change.id);
    const unchanged = previous !== undefined && candidate !== undefined && sameGoalRequirement(previous, candidate);
    const laterUnprocessedSpan = change.source.sourceRevision === previous?.source.sourceRevision
      && change.source.start >= previous.source.end && change.source.sourceRevision > current.processedSourceRevision;
    if (!unchanged && (change.source.sourceRevision <= current.processedSourceRevision
      || (previous !== undefined && change.source.sourceRevision <= previous.source.sourceRevision && !laterUnprocessedSpan))) {
      throw new RequirementSourceError("NEW_CORRECTION_REQUIRED", "Replacing a requirement needs an unprocessed user correction.");
    }
    if (!unchanged && previous !== undefined && change.explicitUserCorrection !== true) {
      throw new DomainError("goal_requirements_user_correction_required", "Explicitly identify the user's correction before replacing or retiring a requirement.");
    }
    if (candidate !== undefined) {
      // Existing identifiers retain their own correction and provenance even when their texts converge.
      if (previous !== undefined || ![...requirements.values()].some(existing => sameGoalRequirement(existing, candidate))) {
        requirements.set(candidate.id, unchanged ? previous : candidate);
      }
    } else {
      if (previous === undefined) throw new DomainError("goal_requirements_invalid", "Cannot retire an unknown requirement.");
      requirements.delete(change.id);
    }
  }
  for (const repair of update.expiredExecutionRepairs ?? []) {
    const original = requirements.get(repair.id);
    if (original === undefined || touched.has(repair.id) || !repair.explicitOccurrenceScope
      || repair.source.sourceRevision >= latestRoutineSourceRevision || original.source.sourceRevision !== repair.source.sourceRevision
      || original.source.start !== repair.source.start || original.source.end !== repair.source.end) {
      throw new DomainError("goal_requirements_source_invalid", "Repair only a prior occurrence's explicitly limited requirement using its original source span.");
    }
    touched.add(repair.id);
    requirements.delete(repair.id);
  }
  return [...requirements.values()];
}

/** Soft trigger for the request representation. Stored rules and source spans remain canonical. */
export const GOAL_REQUIREMENTS_COMPACT_CHARS = 8_000;

export function validateRequirementSelection(contract: GoalRequirements, selectedIds?: readonly string[]): void {
  if (!selectedIds?.length) return;
  const available = new Set(contract.requirements.map(item => item.id));
  if (selectedIds.some(id => !available.has(id))) {
    throw new DomainError("goal_requirements_selection_invalid", "Select requirement identifiers from the current contract.");
  }
}

/** Dictionary encoding keeps each rule independent, including identical texts with distinct acceptance rights. */
function compactRequirementRows(items: readonly GoalRequirement[], includeSource: boolean) {
  const policies = new Map<string, number>();
  const rows = items.map(item => {
    const policy = JSON.stringify({ kind: item.kind, mandatory: item.mandatory, scope: item.scope,
      lifetime: item.lifetime ?? "GOAL", acceptanceReview: item.acceptanceReview ?? "UNKNOWN" });
    const index = policies.get(policy) ?? policies.size;
    policies.set(policy, index);
    return JSON.stringify([item.id, index, item.text, ...(includeSource ? [item.source] : []),
      ...(item.deliveryTarget === undefined ? [] : [item.deliveryTarget])]);
  });
  const legend = `Rows: [id, policyIndex, text${includeSource ? ", source" : ""}, deliveryTarget?]. Apply the indexed policy to each row. Policies (zero-based): [${[...policies.keys()].join(",")}]`;
  return { legend, rows };
}

export function renderGoalRequirements(contract: GoalRequirements, selectedIds?: readonly string[], all = true, maxCharacters?: number, preserveMandatory = false): string {
  return projectGoalRequirements(contract, selectedIds, all, maxCharacters, preserveMandatory).text;
}

/** Sizes describe the lossless pass only, before optional evidence paging. */
export function projectGoalRequirements(contract: GoalRequirements, selectedIds?: readonly string[], all = true, maxCharacters?: number, preserveMandatory = false) {
  validateRequirementSelection(contract, selectedIds);
  const selected = new Set(selectedIds);
  const requirements = all ? contract.requirements : contract.requirements.filter(item =>
    (item.scope === "GLOBAL" && item.mandatory) || selected.has(item.id));
  const header = [
    "Effective user requirements (user scope; runtime permissions remain authoritative):",
    `requirementsRevision=${String(contract.revision)} sourceRevision=${String(contract.sourceRevision)} processedSourceRevision=${String(contract.processedSourceRevision)} status=${contract.status}`,
    ...(contract.latestRoutineSourceRevision === undefined ? [] : [`latestRoutineSourceRevision=${String(contract.latestRoutineSourceRevision)}`]),
    ...(contract.nextUnreadSource === undefined ? [] : [`nextUnreadSource=${JSON.stringify(contract.nextUnreadSource)}`]),
  ];
  const guidance = contract.status === "DIRTY" ? ["Before dispatch, resume or a versioned completion tool: read any unpresented pages via goal_read_inputs and merge goal_update_requirements. An explicitly offered combined dispatch can acknowledge one unchanged repeat. Preserve every unmentioned requirement. Only an explicit user correction may replace or retire one, except a source-confirmed expired occurrence repair. Read pages sequentially; checkpoint newly extracted requirements from each page while keeping processedSourceRevision unchanged until that entire source is read. Acknowledge even inputs that do not change requirements."] : [];
  const lines = requirements.map(item => ({ item, priority: item.mandatory ? item.kind === "OBJECTIVE" ? 0 : item.kind === "DELIVERABLE" ? 1 : 2 : 3,
    text: JSON.stringify({ id: item.id, kind: item.kind, mandatory: item.mandatory, scope: item.scope, lifetime: item.lifetime ?? "GOAL", acceptanceReview: item.acceptanceReview ?? "UNKNOWN", deliveryTarget: item.deliveryTarget, text: item.text, ...(selectedIds === undefined ? {} : { source: item.source }) }) }));
  lines.sort((a, b) => a.priority - b.priority);
  let rendered = [...header, ...lines.map(line => line.text), ...guidance].join("\n");
  const inputChars = characterCount(rendered);
  let compaction: { inputChars: number; outputChars: number } | undefined;
  if (inputChars >= GOAL_REQUIREMENTS_COMPACT_CHARS) {
    const { legend, rows } = compactRequirementRows(lines.map(line => line.item), selectedIds !== undefined);
    const compact = [...header, legend, ...rows, ...guidance].join("\n");
    const compactChars = characterCount(compact);
    compaction = { inputChars, outputChars: Math.min(inputChars, compactChars) };
    if (compactChars < inputChars) {
      header.push(legend);
      for (const [i, line] of lines.entries()) line.text = rows[i] ?? line.text;
      rendered = compact;
    }
  }
  if (maxCharacters === undefined || (compaction?.outputChars ?? inputChars) <= maxCharacters) return { text: rendered, compaction };
  const omission = (count: number) => `omittedRequirements=${String(count)}. Read work_read_evidence(mode=roadmap,section=requirements) to enumerate all requirements and goal_read_inputs for their complete source text.`;
  let remaining = maxCharacters - characterCount([...header, omission(lines.length), ...guidance].join("\n"));
  const included: string[] = [];
  for (const line of lines) {
    const size = characterCount(line.text) + 1;
    if (size > remaining && !(preserveMandatory && line.priority < 3)) continue;
    included.push(line.text);
    remaining -= size;
  }
  const text = [...header, ...included, ...(included.length < lines.length ? [omission(lines.length - included.length)] : []), ...guidance].join("\n");
  return { text, compaction };
}

function characterCount(text: string): number {
  let count = 0;
  for (let offset = 0; offset < text.length; count++) {
    offset += (text.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
  }
  return count;
}
