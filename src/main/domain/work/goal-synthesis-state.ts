import { DomainError } from "../errors.js";
import type { GoalRequirement } from "./goal-requirements.js";

export type GoalSynthesisOutcome = "RESULT_SYNTHESIZED" | "RESULT_CONTINUE" | "RESULT_BLOCKED";

export function isGoalSynthesisOutcome(outcome: unknown): outcome is GoalSynthesisOutcome {
  return outcome === "RESULT_SYNTHESIZED" || outcome === "RESULT_CONTINUE" || outcome === "RESULT_BLOCKED";
}

export interface GoalSynthesisClaim { fogId?: string; fogIds?: string[]; statement: string; requirementIds: string[]; resultIds: string[] }
export interface GoalSynthesisGap { fogId?: string; fogIds?: string[]; description: string; requirementIds: string[]; resultIds: string[]; advisory?: true }
/** One evidence assessment may resolve several related questions without duplicating the claim. */
export function synthesisFogIds(item: Pick<GoalSynthesisClaim, "fogId" | "fogIds">): readonly string[] {
  return item.fogIds ?? (item.fogId === undefined ? [] : [item.fogId]);
}
export interface GoalSynthesisConflict {
  description: string;
  resultIds: string[];
  requirementIds?: string[];
  resolution?: { rationale: string; resultIds: string[] };
}
export interface GoalSynthesisDraft {
  version: 1;
  claims: GoalSynthesisClaim[];
  unresolved: GoalSynthesisGap[];
  conflicts: GoalSynthesisConflict[];
}
export interface GoalSynthesisState extends Omit<GoalSynthesisDraft, "claims"> {
  claims: (GoalSynthesisClaim & { verification: "VERIFIED" | "UNVERIFIED" })[];
  resultRevision: number;
  requirementsRevision: number;
  source: "MODEL" | "LEGACY";
  /** Host-verified progress in this committed evidence revision; never supplied by a synthesis draft. */
  continuationProgress?: true;
}

type RequirementImportance = Pick<GoalRequirement, "id" | "mandatory">;

/** Private planning guidance. A scope match alone is never evidence of completion. */
export interface GoalGapFocus {
  resultRevision: number;
  requirementsRevision: number;
  requirementIds: string[];
  repeatedIds: string[];
  outsideLatestScope: string[];
  noProgressCount: number;
}

export function goalGapFocus(current: GoalSynthesisState, previous: GoalSynthesisState | undefined,
  requirements: readonly RequirementImportance[], latestScope: ReadonlySet<string> | undefined, noProgressCount: number): GoalGapFocus | undefined {
  if (current.source !== "MODEL") return undefined;
  const mandatory = new Set(requirements.filter(item => item.mandatory).map(item => item.id));
  const ids = (state: GoalSynthesisState) => new Set(materialSynthesisGaps(state, requirements)
    .flatMap(item => item.requirementIds ?? []).filter(id => mandatory.has(id)));
  const earlier = previous?.source === "MODEL" && previous.requirementsRevision === current.requirementsRevision
    && previous.resultRevision < current.resultRevision ? ids(previous) : new Set<string>();
  const all = [...ids(current)];
  if (!all.length) return undefined;
  const requirementIds = all.sort((a,b) => Number(earlier.has(b)) - Number(earlier.has(a))).slice(0,24);
  return { resultRevision: current.resultRevision, requirementsRevision: current.requirementsRevision,
    requirementIds, repeatedIds: requirementIds.filter(id => earlier.has(id)), noProgressCount,
    outsideLatestScope: latestScope === undefined ? [] : requirementIds.filter(id => !latestScope.has(id)) };
}

function materialSynthesisGaps(draft: GoalSynthesisDraft, requirements?: readonly RequirementImportance[]) {
  const optional = new Set(requirements?.filter(requirement => !requirement.mandatory).map(requirement => requirement.id));
  return [
    ...draft.unresolved.filter(gap => gap.advisory !== true
      && (gap.requirementIds.length === 0 || gap.requirementIds.some(id => !optional.has(id))))
      .map(gap => ({ ...gap, kind: "gap", requirementIds: gap.requirementIds.filter(id => !optional.has(id)) })),
    ...draft.conflicts.filter(conflict => conflict.resolution === undefined
      && (conflict.requirementIds === undefined || conflict.requirementIds.some(id => !optional.has(id))))
      .map(conflict => ({ ...conflict, kind: "conflict", requirementIds: conflict.requirementIds?.filter(id => !optional.has(id)) })),
  ];
}

/** Additional verification is not a reason for another automatic evidence layer. */
export function assertMaterialContinuationDraft(draft: GoalSynthesisDraft | undefined, requirements?: readonly RequirementImportance[]): void {
  if (draft !== undefined && materialSynthesisGaps(draft, requirements).length === 0) {
    throw new DomainError("goal_synthesis_state_invalid", "No material gap is declared. Submit RESULT_SYNTHESIZED with verified coverage, or identify a material gap.");
  }
}

type SupportsResult = (resultId: string, requirementIds: ReadonlySet<string> | undefined) => boolean;

export function hasNewMandatoryDelivery(previous: GoalSynthesisState, current: GoalSynthesisState,
  requirements: readonly RequirementImportance[], supportsCurrent: SupportsResult, supportsPrevious: SupportsResult): boolean {
  if (current.source !== "MODEL" || previous.requirementsRevision !== current.requirementsRevision) return false;
  const delivered = (state: GoalSynthesisState, id: string, supports: SupportsResult) => {
    const scope = new Set([id]);
    return state.claims.some(claim => claim.verification === "VERIFIED" && claim.requirementIds.includes(id)
      && claim.resultIds.some(result => supports(result, scope)));
  };
  return requirements.some(item => item.mandatory && delivered(current, item.id, supportsCurrent) && !delivered(previous, item.id, supportsPrevious));
}

/** A repeat must have the same gaps and no newly verified evidence in their scope. */
export function hasRepeatedSynthesisGaps(
  previous: GoalSynthesisState,
  current: GoalSynthesisState,
  supportsGap: SupportsResult,
  requirements?: readonly RequirementImportance[],
  firstDelivery = hasNewMandatoryDelivery(previous, current, requirements ?? [], supportsGap, supportsGap),
): boolean {
  if (previous.requirementsRevision !== current.requirementsRevision || previous.resultRevision >= current.resultRevision) return false;
  const gaps = (state: GoalSynthesisState) => materialSynthesisGaps(state, requirements);
  // Scoped gaps have a stable requirement identity; unscoped gaps still need matching descriptions.
  const signatures = (items: ReturnType<typeof gaps>) => [...new Set(items.flatMap(({ kind, description, requirementIds }) =>
    requirementIds !== undefined && requirementIds.length > 0 ? requirementIds.map(id => JSON.stringify([kind, id]))
      : [JSON.stringify([kind, description.trim().replace(/\s+/gu, " ")])]))].sort();
  const currentGaps = gaps(current);
  if (currentGaps.length === 0 || JSON.stringify(signatures(currentGaps)) !== JSON.stringify(signatures(gaps(previous)))) return false;
  const gapScope = currentGaps.some(item => (item.requirementIds?.length ?? 0) === 0)
    ? undefined : new Set(currentGaps.flatMap(item => item.requirementIds ?? []));
  const evidence = (state: GoalSynthesisState) => state.claims
    .filter(claim => claim.verification === "VERIFIED"
      && (gapScope === undefined || claim.requirementIds.some(id => gapScope.has(id))))
    .flatMap(claim => claim.resultIds.filter(id => supportsGap(id, gapScope)));
  if (firstDelivery) return false;
  const previousEvidence = new Set(evidence(previous));
  return evidence(current).every(id => previousEvidence.has(id));
}

export interface GoalSynthesisCoverageIssues {
  requirementsStatus: "READY" | "DIRTY" | "STALE";
  missingRequirementIds: string[];
  missingDeliveryRequirementIds?: string[];
  unscopedGapCount?: number;
  unresolvedRequirementIds: string[];
  blockingConflicts: { index: number; requirementIds: string[]; reason: "MISSING_RESOLUTION" | "UNSUPPORTED_RESOLUTION" }[];
  citations: (
    | { resultId: string; reason: "INELIGIBLE_RESULT" | "MISSING_READ_RECEIPT" }
    | { resultId: string; reason: "REQUIREMENT_CHANGED"; requirementIds: string[] }
  )[];
  truncated: boolean;
}

export class GoalSynthesisCoverageError extends DomainError {
  constructor(public readonly issues: GoalSynthesisCoverageIssues) {
    super("goal_synthesis_coverage_incomplete", "Read and link eligible evidence for each mandatory requirement, or report the remaining gaps.");
  }
}

const references = { type: "array", maxItems: 128, items: { type: "string", minLength: 1, maxLength: 256 } } as const;
const fogId = { type: "string", minLength: 1, maxLength: 256 } as const;
const fogIds = { type: "array", minItems: 1, maxItems: 128, uniqueItems: true, items: fogId } as const;
const description = { type: "string", minLength: 1, maxLength: 2000 } as const;
export const GOAL_SYNTHESIS_STATE_SCHEMA = { type: "object", additionalProperties: false,
  required: ["version", "claims", "unresolved", "conflicts"], properties: {
    version: { type: "integer", enum: [1] },
    claims: { type: "array", maxItems: 128, items: { type: "object", additionalProperties: false,
      required: ["statement", "requirementIds", "resultIds"], properties: { fogId, fogIds, statement: description, requirementIds: references, resultIds: references } } },
    unresolved: { type: "array", maxItems: 64, items: { type: "object", additionalProperties: false,
      required: ["description", "requirementIds", "resultIds"], properties: { fogId, fogIds, description: description, requirementIds: references, resultIds: references, advisory: { type: "boolean", const: true } } } },
    conflicts: { type: "array", maxItems: 64, items: { type: "object", additionalProperties: false,
      required: ["description", "resultIds"], properties: {
        description, resultIds: references, requirementIds: references,
        resolution: { type: "object", additionalProperties: false, required: ["rationale", "resultIds"],
          properties: { rationale: description, resultIds: { ...references, minItems: 1 } } },
      } } },
  },
} as const;

function refs(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 128 && value.every((id: unknown) => typeof id === "string" && id.trim() !== "" && id.length <= 256);
}
function row(value: unknown, text: string, withRequirements: boolean): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const { fogId: linkedFog, fogIds: linkedFogs, ...item } = value as Record<string, unknown>;
  if (linkedFog !== undefined && (!withRequirements || typeof linkedFog !== "string" || !linkedFog.trim() || linkedFog.length > 256)) return false;
  if (linkedFogs !== undefined && (!withRequirements || linkedFog !== undefined || !refs(linkedFogs)
    || linkedFogs.length === 0 || new Set(linkedFogs).size !== linkedFogs.length)) return false;
  const keys = withRequirements ? [text, "requirementIds", "resultIds"] : [text, "resultIds"];
  return Object.keys(item).length === keys.length && Object.keys(item).every(key => keys.includes(key))
    && typeof item[text] === "string" && item[text].trim() !== "" && item[text].length <= 2000
    && refs(item.resultIds) && (!withRequirements || refs(item.requirementIds));
}

function conflict(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const { requirementIds, resolution, ...base } = value as Record<string, unknown>;
  if (!row(base, "description", false) || (requirementIds !== undefined && !refs(requirementIds))) return false;
  if (resolution === undefined) return true;
  return row(resolution, "rationale", false) && (resolution as { resultIds: string[] }).resultIds.length > 0;
}

function gap(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const { advisory, ...base } = value as Record<string, unknown>;
  return (advisory === undefined || advisory === true) && row(base, "description", true);
}

/** Validates semantic state only; evidence identity and acceptance are runtime facts. */
export function parseGoalSynthesisDraft(value: unknown): GoalSynthesisDraft | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const data = value as Record<string, unknown>;
  if (data.version !== 1 || Object.keys(data).length !== 4 || Object.keys(data).some(key => !["version", "claims", "unresolved", "conflicts"].includes(key))
    || !Array.isArray(data.claims) || data.claims.length > 128 || !data.claims.every(item => row(item, "statement", true))
    || !Array.isArray(data.unresolved) || data.unresolved.length > 64 || !data.unresolved.every(gap)
    || !Array.isArray(data.conflicts) || data.conflicts.length > 64 || !data.conflicts.every(conflict)
    || JSON.stringify(value).length > 60_000) return undefined;
  return JSON.parse(JSON.stringify(value)) as GoalSynthesisDraft;
}
