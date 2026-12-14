import type { DatabaseSync } from "node:sqlite";
import { DomainError } from "../../domain/errors.js";
import { parseWorkHandoff } from "../../domain/work/work-handoff.js";
import { sameGoalRequirement, type GoalRequirement, type GoalRequirements } from "../../domain/work/goal-requirements.js";
import { GoalSynthesisCoverageError, goalGapFocus, hasNewMandatoryDelivery, hasRepeatedSynthesisGaps, parseGoalSynthesisDraft, synthesisFogIds, type GoalGapFocus, type GoalSynthesisCoverageIssues, type GoalSynthesisDraft, type GoalSynthesisState } from "../../domain/work/goal-synthesis-state.js";
import { loadGoalRequirements } from "./sqlite-goal-requirements.js";

/** Compare adjacent committed layers within a scheduled occurrence, including explicit retries. */
export function loadGoalGapFocus(db: DatabaseSync, goalId: string, workbenchId: string, reviewRevision?: number): GoalGapFocus | undefined {
  const row = db.prepare(`WITH cycle AS (SELECT MAX(queued_at) AS occurrence FROM joi_automation_runs WHERE input_id=?)
    SELECT o.result_revision,o.requirements_revision,o.synthesis_state_json,
      COALESCE(l.no_progress_count,0) AS no_progress,cycle.occurrence
    FROM joi_goal_outcomes o JOIN joi_goal_result_sets s ON s.original_input_id=o.input_id
    JOIN joi_inbox_messages g ON g.input_id=o.input_id CROSS JOIN cycle
    JOIN joi_goal_requirements q ON q.goal_input_id=o.input_id AND q.workbench_id=? AND q.revision=o.requirements_revision
    LEFT JOIN joi_goal_liveness l ON l.goal_input_id=o.input_id
    WHERE o.input_id=? AND s.revision=o.result_revision AND s.synthesized_revision=s.revision
      AND (o.disposition IN ('CONTINUE','BLOCKED') OR (o.disposition='ACCEPTED_WITH_GAPS' AND g.reopened_at>o.completed_at))
      AND o.completed_at>=COALESCE(cycle.occurrence,'')`).get(goalId,workbenchId,goalId);
  if (!row || reviewRevision !== undefined && reviewRevision !== row.result_revision) return undefined;
  const current = readStoredSynthesisState(row.synthesis_state_json);
  if (!current || current.resultRevision !== row.result_revision || current.requirementsRevision !== row.requirements_revision) return undefined;
  const contract = loadGoalRequirements(db,goalId,workbenchId);
  if (contract?.status !== "READY") return undefined;
  const prior = db.prepare(`SELECT result_revision,disposition,synthesis_state_json FROM joi_goal_outcome_history
    WHERE goal_input_id=? AND result_revision<? AND completed_at>=? ORDER BY result_revision DESC LIMIT 1`)
    .get(goalId,current.resultRevision,row.occurrence ?? "");
  const previous = prior?.disposition === "CONTINUE" || prior?.disposition === "BLOCKED" || prior?.disposition === "ACCEPTED_WITH_GAPS"
    ? readStoredSynthesisState(prior.synthesis_state_json) : undefined;
  const scopes = db.prepare(`SELECT p.requirements_revision,p.requirement_ids_json FROM joi_goal_result_members m
    JOIN partner_result_events e ON e.event_id=m.event_id JOIN partner_runs p ON p.run_id=e.run_id
    JOIN work_items w ON w.work_id=p.work_id AND w.input_id=m.original_input_id
    WHERE m.original_input_id=? AND m.revision>? AND m.revision<=? AND p.created_at>=?`)
    .all(goalId,prior?.result_revision ?? current.resultRevision-1,current.resultRevision,row.occurrence ?? "");
  const selections = scopes.map(run => run.requirements_revision === current.requirementsRevision
    ? resultRequirementIds(run.requirement_ids_json) : undefined);
  const latestScope = selections.length > 0 && selections.every(selection => selection !== undefined)
    ? new Set(selections.flat()) : undefined;
  return goalGapFocus(current, previous?.resultRevision === prior?.result_revision ? previous : undefined,
    contract.requirements, latestScope, Number(row.no_progress));
}

export function readStoredSynthesisState(value: unknown): GoalSynthesisState | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const stored = JSON.parse(value) as GoalSynthesisState;
    const draft = parseGoalSynthesisDraft({ version: stored.version,
      claims: stored.claims.map(({ verification: _verification, ...claim }) => claim),
      unresolved: stored.unresolved, conflicts: stored.conflicts });
    if (draft === undefined || !Number.isSafeInteger(stored.resultRevision) || !Number.isSafeInteger(stored.requirementsRevision)
      || !["MODEL", "LEGACY"].includes(stored.source)) return undefined;
    return { ...draft, resultRevision: stored.resultRevision, requirementsRevision: stored.requirementsRevision, source: stored.source,
      ...(stored.continuationProgress === true ? { continuationProgress: true as const } : {}),
      claims: draft.claims.map((claim, index) => ({ ...claim, verification: stored.claims[index]?.verification === "VERIFIED" ? "VERIFIED" : "UNVERIFIED" })) };
  } catch { return undefined; }
}

interface GoalSynthesisInput {
  goalInputId: string; workbenchId: string; resultRevision: number; requirementsRevision: number; draft?: GoalSynthesisDraft; requireCoverage?: boolean;
  progressAfterRevision?: number;
}

export function buildGoalSynthesisState(connection: DatabaseSync, input: GoalSynthesisInput): GoalSynthesisState {
  return assessGoalSynthesis(connection, input).state;
}

/** References are scoped to the committed evidence version; model statements cannot grant acceptance. */
export function assessGoalSynthesis(connection: DatabaseSync, input: GoalSynthesisInput, previousContinuation?: GoalSynthesisState) {
  const contract = loadGoalRequirements(connection, input.goalInputId);
  const knownRequirements = new Set(contract?.requirements.map(requirement => requirement.id) ?? []);
  const previous = input.draft === undefined ? readStoredSynthesisState(connection.prepare("SELECT synthesis_state_json FROM joi_goal_outcomes WHERE input_id=?")
    .get(input.goalInputId)?.synthesis_state_json) : undefined;
  const fallback: GoalSynthesisDraft = previous === undefined ? { version: 1, claims: [], unresolved: [], conflicts: [] } : {
    version: 1,
    claims: previous.claims.map(({ statement, resultIds, requirementIds }) => ({ statement, resultIds, requirementIds: requirementIds.filter(id => knownRequirements.has(id)) })),
    unresolved: previous.unresolved.flatMap(({ fogId: _fogId, fogIds: _fogIds, ...gap }) => {
      const requirementIds = gap.requirementIds.filter(id => knownRequirements.has(id));
      return gap.requirementIds.length === 0 || requirementIds.length > 0 ? [{ ...gap, requirementIds }] : [];
    }),
    conflicts: previous.conflicts.map(conflict => conflict.requirementIds === undefined ? conflict
      : { ...conflict, requirementIds: conflict.requirementIds.filter(id => knownRequirements.has(id)) }),
  };
  const draft = input.draft === undefined ? fallback : parseGoalSynthesisDraft(input.draft);
  if (draft === undefined) throw new DomainError("goal_synthesis_state_invalid", "The private synthesis state is invalid.");
  for (const item of [...draft.claims, ...draft.unresolved, ...draft.conflicts]) {
    if (item.requirementIds?.some(id => !knownRequirements.has(id))) throw new DomainError("goal_synthesis_reference_invalid", "Synthesis references an unknown requirement.");
  }
  const evidence = verifySynthesisResults(connection, input, draft, contract);
  const state: GoalSynthesisState = { ...draft, source: input.draft === undefined ? "LEGACY" : "MODEL", resultRevision: input.resultRevision,
    requirementsRevision: input.requirementsRevision,
    claims: draft.claims.map(claim => {
      const usable = claim.resultIds.flatMap(id => {
        const result = evidence.get(id);
        return result?.eligible === true ? [result] : [];
      });
      const verified = usable.length > 0 && claim.requirementIds.every(id => usable.some(result => result.requirementIds.has(id)));
      return { ...claim, verification: verified ? "VERIFIED" : "UNVERIFIED" };
    }),
  };
  const seenFog = new Set<string>();
  for (const item of [...draft.claims, ...draft.unresolved]) {
    const fogIds = synthesisFogIds(item);
    if (fogIds.length === 0) continue;
    const advisory = "description" in item;
    const hasScope = item.requirementIds.length > 0 && item.requirementIds.every(id =>
      item.resultIds.some(resultId => evidence.get(resultId)?.requirementIds.has(id)));
    if (!hasScope || !item.resultIds.every(id => evidence.get(id)?.eligible)
      || (advisory && (item.advisory !== true || item.requirementIds.some(id => contract?.requirements.some(r => r.id === id && r.mandatory))))
      || !hasCompleteGoalEvidenceReads(connection, { ...input, resultIds: item.resultIds })) {
      throw new DomainError("goal_synthesis_reference_invalid", "Link each active fog once to fully read, verified evidence for its requirement scope. Advisory fog requires optional scope.");
    }
    const readFog = connection.prepare(`SELECT requirement_ids_json FROM joi_harness_fog
      WHERE goal_input_id=? AND fog_id=? AND status='ACTIVE'`);
    for (const fogId of fogIds) {
      const bound = resultRequirementIds(readFog.get(input.goalInputId, fogId)?.requirement_ids_json);
      if (bound === undefined || bound.some(id => knownRequirements.has(id) && !item.requirementIds.includes(id))
        || (bound.length > 0 && !bound.some(id => item.requirementIds.includes(id))) || seenFog.has(fogId)) {
        throw new DomainError("goal_synthesis_reference_invalid", "Link each active fog once to fully read, verified evidence for its requirement scope.");
      }
      seenFog.add(fogId);
    }
  }
  if (input.requireCoverage === true) assertGoalSynthesisCoverage(connection, contract, state, evidence);
  const convergenceReadIds = previousContinuation === undefined && input.progressAfterRevision === undefined ? new Set<string>()
    : validResultReadIds(connection, input.goalInputId, state, new Set(state.claims.flatMap(claim => claim.resultIds)));
  const supports = (results: Map<string, ResultEvidence>, reads: Set<string>) =>
    (id: string, scope: ReadonlySet<string> | undefined) => {
      const result = results.get(id);
      return reads.has(id) && result?.eligible === true && (scope === undefined || [...result.requirementIds].some(item => scope.has(item)));
    };
  const supportsCurrent = supports(evidence, convergenceReadIds);
  let firstDelivery = false;
  let repeatedGaps = false;
  if (previousContinuation?.requirementsRevision === state.requirementsRevision
    && previousContinuation.resultRevision < state.resultRevision) {
    const requirements = contract?.status === "READY" && contract.revision === state.requirementsRevision ? contract.requirements : [];
    if (requirements.some(item => item.mandatory) && state.claims.length > 0) {
      const priorEvidence = verifySynthesisResults(connection, { ...input, resultRevision: previousContinuation.resultRevision },
        { ...previousContinuation, unresolved: [], conflicts: [] }, contract, true);
      const priorReads = validResultReadIds(connection, input.goalInputId, previousContinuation, new Set(priorEvidence.keys()));
      firstDelivery = hasNewMandatoryDelivery(previousContinuation, state, requirements, supportsCurrent, supports(priorEvidence, priorReads));
    }
    repeatedGaps = hasRepeatedSynthesisGaps(previousContinuation, state, supportsCurrent, requirements, firstDelivery);
  }
  if (!repeatedGaps && state.source === "MODEL" && input.progressAfterRevision !== undefined && input.progressAfterRevision < state.resultRevision) {
    const mandatory = new Set(contract?.requirements.filter(requirement => requirement.mandatory).map(requirement => requirement.id) ?? []);
    const candidates = new Set(state.claims.filter(claim => claim.verification === "VERIFIED").flatMap(claim => claim.resultIds.filter(id => {
      const result = evidence.get(id);
      return convergenceReadIds.has(id) && result?.eligible === true
        && (mandatory.size === 0 || claim.requirementIds.some(requirementId => mandatory.has(requirementId) && result.requirementIds.has(requirementId)));
    })));
    if (firstDelivery || candidates.size > 0 && connection.prepare(`SELECT 1 FROM joi_goal_result_members member
      JOIN partner_result_events event ON event.event_id=member.event_id
      JOIN work_results result ON result.run_id=event.run_id AND result.status=event.status
      WHERE member.original_input_id=? AND member.revision>? AND member.revision<=?
        AND result.result_id IN (SELECT value FROM json_each(?)) LIMIT 1`)
      .get(input.goalInputId, input.progressAfterRevision, input.resultRevision, JSON.stringify([...candidates])) !== undefined) {
      state.continuationProgress = true;
    }
  }
  return { state, repeatedGaps };
}

interface ResultEvidence {
  eligible: boolean;
  requirementIds: Set<string>;
  changedRequirementIds: Set<string>;
}

function readRequirementScopes(connection: DatabaseSync, goalInputId: string, current: GoalRequirements | null, oldRevisions: Set<number>) {
  const scopes = new Map<number, Set<string>>();
  if (current === null || oldRevisions.size === 0) return scopes;
  const currentById = new Map(current.requirements.map(requirement => [requirement.id, requirement]));
  const snapshots = connection.prepare(`SELECT revision,requirements_json FROM joi_goal_requirement_snapshots
    WHERE goal_input_id=? AND json_valid(requirements_json) AND revision IN (SELECT value FROM json_each(?))`)
    .all(goalInputId, JSON.stringify([...oldRevisions]));
  for (const snapshot of snapshots) {
    const unchanged = new Set<string>();
    const previousRequirements: unknown = JSON.parse(String(snapshot.requirements_json));
    if (!Array.isArray(previousRequirements)) continue;
    for (const previous of previousRequirements as (GoalRequirement | null)[]) {
      if (previous === null) continue;
      const active = currentById.get(previous.id);
      // The original source span distinguishes a continuously active requirement from a retired or replaced one.
      if (active !== undefined && sameGoalRequirement(previous, active)
        && previous.source.sourceRevision === active.source.sourceRevision
        && previous.source.start === active.source.start && previous.source.end === active.source.end) unchanged.add(active.id);
    }
    scopes.set(Number(snapshot.revision), unchanged);
  }
  return scopes;
}

function resultRequirementIds(value: unknown): string[] | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const ids: unknown = JSON.parse(value);
    if (Array.isArray(ids) && ids.every((id: unknown) => typeof id === "string")) return ids;
  } catch { /* An unknown execution scope cannot prove requirement coverage. */ }
  return undefined;
}

function verifySynthesisResults(connection: DatabaseSync, input: {
  goalInputId: string; workbenchId: string; resultRevision: number; requirementsRevision: number;
}, draft: GoalSynthesisDraft, contract: GoalRequirements | null, allowMissingReferences = false): Map<string, ResultEvidence> {
  const ids = new Set([...draft.claims, ...draft.unresolved, ...draft.conflicts].flatMap(item => item.resultIds));
  const deliveryTargets = new Map(contract?.requirements.filter(r => r.deliveryTarget !== undefined).map(r => [r.id, r.deliveryTarget]));
  // Ordinary coverage reads only identifier and verification metadata.
  const handoffColumn = deliveryTargets.size === 0 ? "NULL" : `CASE WHEN r.handoff_status='PROVIDED' AND run.created_at >=
    (SELECT COALESCE(g.reopened_at,g.created_at) FROM joi_inbox_messages g WHERE g.input_id=w.input_id) THEN r.handoff_json END`;
  for (const conflict of draft.conflicts) for (const id of conflict.resolution?.resultIds ?? []) ids.add(id);
  const rows = ids.size === 0 ? [] : connection.prepare(`WITH requested AS (SELECT value AS result_id FROM json_each(?))
      SELECT r.result_id AS resultId,r.status,r.is_late,r.is_authoritative,COALESCE(v.status,'UNVERIFIED') AS verification,
      run.requirements_revision,run.requirement_ids_json,${handoffColumn} AS delivery_handoff,
      (w.status='COMPLETED' AND r.action_id=(SELECT action_id FROM dispatch_attempts a WHERE a.work_id=w.work_id ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1)) AS eligible
      FROM requested JOIN work_results r ON r.result_id=requested.result_id JOIN work_items w ON w.work_id=r.work_id
      JOIN partner_runs run ON run.run_id=r.run_id
      LEFT JOIN work_result_verifications v ON v.result_id=r.result_id
      WHERE w.input_id=? AND w.workbench_id=? AND r.workbench_id=? AND EXISTS (
        SELECT 1 FROM joi_goal_result_members m JOIN partner_result_events e ON e.event_id=m.event_id
        WHERE m.original_input_id=? AND m.revision<=? AND e.run_id=r.run_id AND e.status=r.status
      )`).all(JSON.stringify([...ids]), input.goalInputId, input.workbenchId, input.workbenchId, input.goalInputId, input.resultRevision);
  if (!allowMissingReferences && rows.length !== ids.size) throw new DomainError("goal_synthesis_reference_invalid", "Synthesis references evidence outside its goal or version.");
  const oldRevisions = new Set(rows.map(row => Number(row.requirements_revision ?? 0))
    .filter(revision => revision > 0 && revision < input.requirementsRevision));
  const unchanged = readRequirementScopes(connection, input.goalInputId,
    contract?.revision === input.requirementsRevision ? contract : null, oldRevisions);
  return new Map(rows.map(row => {
    const requirementIds = new Set<string>();
    const changedRequirementIds = new Set<string>();
    let eligible = false;
    if (row.status === "COMPLETED" && row.verification === "PASSED" && row.is_late === 0 && row.is_authoritative === 1 && row.eligible === 1) {
      const revision = Number(row.requirements_revision ?? 0);
      const scope = resultRequirementIds(row.requirement_ids_json);
      if (revision === input.requirementsRevision) {
        eligible = scope !== undefined || revision === 0;
        for (const id of scope ?? []) requirementIds.add(id);
      } else if (revision < input.requirementsRevision) {
        for (const id of scope ?? []) {
          (unchanged.get(revision)?.has(id) === true ? requirementIds : changedRequirementIds).add(id);
        }
        eligible = requirementIds.size > 0;
      }
    }
    if (deliveryTargets.size > 0) {
      let handoff: unknown;
      if (typeof row.delivery_handoff === "string") {
        try { handoff = JSON.parse(row.delivery_handoff) as unknown; } catch { /* A damaged handoff proves no delivery. */ }
      }
      const parsed = parseWorkHandoff(handoff);
      const receipts = parsed.status === "PROVIDED" ? parsed.handoff.deliveryReceipts : undefined;
      for (const id of requirementIds) {
        const target = deliveryTargets.get(id);
        if (target !== undefined && !receipts?.some(receipt => receipt.requirementId === id && receipt.target === target)) requirementIds.delete(id);
      }
    }
    return [String(row.resultId), { eligible, requirementIds, changedRequirementIds }];
  }));
}

function validResultReadIds(connection: DatabaseSync, goalInputId: string, state: GoalSynthesisState, claimResultIds: ReadonlySet<string>): Set<string> {
  const readRows = claimResultIds.size === 0 ? [] : connection.prepare(`SELECT DISTINCT e.result_id FROM json_each(?) requested
    JOIN joi_goal_evidence_reads e ON e.result_id=requested.value
    JOIN work_results r ON r.result_id=e.result_id AND r.body_ref=e.source_ref
    WHERE e.goal_input_id=? AND e.requirements_revision=? AND e.result_revision<=?`)
    .all(JSON.stringify([...claimResultIds]), goalInputId, state.requirementsRevision, state.resultRevision);
  return new Set(readRows.map(row => String(row.result_id)));
}

/** Automatic acceptance requires contiguous coverage of the current immutable stored body, not merely a read receipt. */
export function hasCompleteGoalEvidenceReads(connection: DatabaseSync, input: {
  goalInputId: string; resultRevision: number; requirementsRevision: number; resultIds: readonly string[];
}): boolean {
  const ids = [...new Set(input.resultIds)];
  if (ids.length === 0) return false;
  const bodies = connection.prepare(`SELECT r.result_id,LENGTH(b.body) AS body_length
    FROM work_results r JOIN work_items w ON w.work_id=r.work_id JOIN work_result_bodies b ON b.body_ref=r.body_ref
    WHERE w.input_id=? AND r.result_id IN (SELECT value FROM json_each(?))`).all(input.goalInputId, JSON.stringify(ids));
  if (bodies.length !== ids.length) return false;
  const ranges = connection.prepare(`SELECT e.result_id,e.start_offset,e.end_offset FROM joi_goal_evidence_reads e
    JOIN work_results r ON r.result_id=e.result_id AND r.body_ref=e.source_ref
    WHERE e.goal_input_id=? AND e.requirements_revision=? AND e.result_revision<=?
      AND e.result_id IN (SELECT value FROM json_each(?)) ORDER BY e.result_id,e.start_offset,e.end_offset`)
    .all(input.goalInputId, input.requirementsRevision, input.resultRevision, JSON.stringify(ids));
  const covered = new Map<string, number>();
  for (const range of ranges) {
    const id = String(range.result_id), end = covered.get(id) ?? 0;
    if (Number(range.start_offset) > end) continue;
    covered.set(id, Math.max(end, Number(range.end_offset)));
  }
  return bodies.every(body => Number(body.body_length) > 0 && covered.get(String(body.result_id)) === Number(body.body_length));
}

function collectMandatoryCoverage(connection: DatabaseSync, contract: GoalRequirements, state: GoalSynthesisState,
  evidence: Map<string, ResultEvidence>) {
  const mandatory = contract.requirements.filter(requirement => requirement.mandatory).map(requirement => requirement.id);
  const required = new Set(mandatory);
  const claimResultIds = new Set(state.claims.flatMap(claim => claim.resultIds).filter(id => evidence.get(id)?.eligible === true));
  const readIds = validResultReadIds(connection, contract.goalInputId, state, claimResultIds);
  const support = new Map<string, Set<string>>();
  const relevantCitations = new Map<string, Set<string>>();
  for (const claim of state.claims) {
    const claimedRequirements = claim.requirementIds.filter(id => required.has(id));
    if (claimedRequirements.length === 0) continue;
    for (const resultId of claim.resultIds) {
      const relevant = relevantCitations.get(resultId) ?? new Set<string>();
      for (const id of claimedRequirements) {
        relevant.add(id);
        if (!readIds.has(resultId) || evidence.get(resultId)?.requirementIds.has(id) !== true) continue;
        const supportingResults = support.get(id) ?? new Set<string>();
        supportingResults.add(resultId);
        support.set(id, supportingResults);
      }
      relevantCitations.set(resultId, relevant);
    }
  }
  const blockingConflicts: GoalSynthesisCoverageIssues["blockingConflicts"] = [];
  for (const [index, conflict] of state.conflicts.entries()) {
    const affected = conflict.requirementIds?.filter(id => required.has(id)) ?? mandatory;
    if (affected.length === 0) continue;
    const resolvedWith = conflict.resolution?.resultIds;
    if (resolvedWith === undefined) blockingConflicts.push({ index, requirementIds: affected, reason: "MISSING_RESOLUTION" });
    else if (affected.some(id => !resolvedWith.some(resultId => support.get(id)?.has(resultId) === true))
      || resolvedWith.some(resultId => !affected.some(id => support.get(id)?.has(resultId) === true))) {
      blockingConflicts.push({ index, requirementIds: affected, reason: "UNSUPPORTED_RESOLUTION" });
    }
  }
  // Advisory observations cannot replace missing evidence or resolve conflicts.
  const gaps = new Set(state.unresolved.filter(gap => gap.advisory !== true).flatMap(gap => gap.requirementIds));
  const missingRequirementIds = mandatory.filter(id => !support.has(id));
  const unresolvedRequirementIds = mandatory.filter(id => gaps.has(id));
  return { mandatory, missingRequirementIds, unresolvedRequirementIds, blockingConflicts, relevantCitations, readIds };
}

/** Revalidate prior coverage from authoritative metadata and durable read receipts, without reading result bodies. */
export function priorGoalSynthesisCoverage(connection: DatabaseSync, input: GoalSynthesisInput, stored: GoalSynthesisState) {
  const contract = loadGoalRequirements(connection, input.goalInputId);
  if (contract?.status !== "READY" || contract.revision !== input.requirementsRevision
    || stored.requirementsRevision !== input.requirementsRevision || stored.resultRevision > input.resultRevision) return undefined;
  try {
    const evidence = verifySynthesisResults(connection, input, stored, contract);
    const { mandatory, missingRequirementIds, unresolvedRequirementIds, blockingConflicts } = collectMandatoryCoverage(connection, contract, { ...stored, resultRevision: input.resultRevision }, evidence);
    const remaining = new Set([...missingRequirementIds, ...unresolvedRequirementIds, ...blockingConflicts.flatMap(conflict => conflict.requirementIds)]);
    const remainingRequirementIds = mandatory.filter(id => remaining.has(id));
    const unscopedGapCount = stored.unresolved.filter(gap => gap.advisory !== true && gap.requirementIds.length === 0).length;
    return { mandatoryCount: mandatory.length, verifiedCount: mandatory.length - remainingRequirementIds.length,
      remainingCount: remainingRequirementIds.length, remainingRequirementIds: remainingRequirementIds.slice(0, 24), unscopedGapCount };
  } catch (error) {
    if (error instanceof DomainError && error.code === "goal_synthesis_reference_invalid") return undefined;
    throw error;
  }
}

function assertGoalSynthesisCoverage(connection: DatabaseSync, contract: GoalRequirements | null, state: GoalSynthesisState,
  evidence: Map<string, ResultEvidence>): void {
  const unscopedGapCount = state.unresolved.filter(gap => gap.advisory !== true && gap.requirementIds.length === 0).length;
  if (unscopedGapCount > 0 && !contract?.requirements.some(requirement => requirement.mandatory)) {
    throw new GoalSynthesisCoverageError({ requirementsStatus: contract?.status ?? "READY", unscopedGapCount,
      missingRequirementIds: [], unresolvedRequirementIds: [], blockingConflicts: [], citations: [], truncated: false });
  }
  if (!contract?.requirements.some(requirement => requirement.mandatory)) return;
  const { missingRequirementIds, unresolvedRequirementIds, blockingConflicts, relevantCitations, readIds } = collectMandatoryCoverage(connection, contract, state, evidence);
  const requirementsStatus = contract.revision === state.requirementsRevision ? contract.status : "STALE";
  if (requirementsStatus === "READY" && missingRequirementIds.length === 0 && unresolvedRequirementIds.length === 0
    && blockingConflicts.length === 0 && unscopedGapCount === 0) return;

  const citations: GoalSynthesisCoverageIssues["citations"] = [];
  for (const [resultId, requirementIds] of relevantCitations) {
    const result = evidence.get(resultId);
    const changed = [...requirementIds].filter(id => result?.changedRequirementIds.has(id) === true);
    if (changed.length > 0) citations.push({ resultId, reason: "REQUIREMENT_CHANGED", requirementIds: changed });
    if (result?.eligible !== true && changed.length === 0) citations.push({ resultId, reason: "INELIGIBLE_RESULT" });
    else if (result?.eligible === true && !readIds.has(resultId)
      && [...requirementIds].some(id => result.requirementIds.has(id))) citations.push({ resultId, reason: "MISSING_READ_RECEIPT" });
  }
  const limit = 12;
  const perIssueLimit = 4;
  const missingDelivery = contract.requirements.filter(item => item.deliveryTarget !== undefined && missingRequirementIds.includes(item.id));
  throw new GoalSynthesisCoverageError({
    requirementsStatus,
    ...(unscopedGapCount > 0 ? { unscopedGapCount } : {}),
    ...(missingDelivery.length ? { missingDeliveryRequirementIds: missingDelivery.slice(0, limit).map(item => item.id) } : {}),
    missingRequirementIds: missingRequirementIds.slice(0, limit),
    unresolvedRequirementIds: unresolvedRequirementIds.slice(0, limit),
    blockingConflicts: blockingConflicts.slice(0, limit).map(issue => ({ ...issue, requirementIds: issue.requirementIds.slice(0, perIssueLimit) })),
    citations: citations.slice(0, limit).map(issue => issue.reason === "REQUIREMENT_CHANGED"
      ? { ...issue, requirementIds: issue.requirementIds.slice(0, perIssueLimit) } : issue),
    truncated: [missingRequirementIds, unresolvedRequirementIds, blockingConflicts, citations].some(items => items.length > limit)
      || [...blockingConflicts, ...citations].some(issue => "requirementIds" in issue && issue.requirementIds.length > perIssueLimit),
  });
}

export function hasCurrentGoalSynthesisCoverage(connection: DatabaseSync, goalInputId: string): boolean {
  const contract = loadGoalRequirements(connection,goalInputId);
  const outcome = connection.prepare(`SELECT result_revision,synthesis_state_json FROM joi_current_goal_outcomes
    WHERE input_id=? AND disposition='COMPLETED'`).get(goalInputId);
  const stored = readStoredSynthesisState(outcome?.synthesis_state_json);
  if (!contract?.requirements.some(requirement => requirement.mandatory)) {
    return !stored?.unresolved.some(gap => gap.advisory !== true && gap.requirementIds.length === 0);
  }
  if (stored === undefined || stored.resultRevision !== outcome?.result_revision || stored.requirementsRevision !== contract.revision) return false;
  const draft: GoalSynthesisDraft = {
    version: 1,claims: stored.claims.map(({ verification: _verification, fogId: _fogId, fogIds: _fogIds, ...claim }) => claim),
    unresolved: stored.unresolved.map(({ fogId: _fogId, fogIds: _fogIds, ...gap }) => gap),conflicts: stored.conflicts,
  };
  try {
    buildGoalSynthesisState(connection,{ goalInputId,workbenchId: contract.workbenchId,
      resultRevision: stored.resultRevision,requirementsRevision: contract.revision,draft,requireCoverage: true });
    return true;
  } catch (error) {
    if (error instanceof DomainError && ["goal_synthesis_coverage_incomplete","goal_synthesis_reference_invalid"].includes(error.code)) return false;
    throw error;
  }
}
