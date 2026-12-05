/** Review identity includes the explicit review recovery epoch, independently of the evidence revision. */
export function harnessReviewInputId(goalInputId: string, resultRevision: number, requirementsRevision?: number, recoveryEpoch?: string): string {
  return `joi_harness_review:goal:${goalInputId}:r${String(resultRevision)}${requirementsRevision === undefined ? "" : `:q${String(requirementsRevision)}`}${recoveryEpoch === undefined ? "" : `:resume:${recoveryEpoch}`}`;
}

export function harnessReviewResultRevision(inputId: string, goalInputId: string): number | undefined {
  const prefix = `joi_harness_review:goal:${goalInputId}:r`;
  if (!inputId.startsWith(prefix)) return undefined;
  const match = /^(0|[1-9]\d*)(?::q\d+)?(?::resume:.+)?$/u.exec(inputId.slice(prefix.length));
  const revision = Number(match?.[1]);
  return Number.isSafeInteger(revision) ? revision : undefined;
}

/** Expressions are repository-owned SQL identifiers, never request parameters. */
export function harnessReviewInputIdSql(goalExpression: string, resultRevisionExpression: string): string {
  return `'joi_harness_review:goal:' || ${goalExpression} || ':r' || ${resultRevisionExpression}
    || COALESCE((SELECT ':q' || revision FROM joi_goal_requirements WHERE goal_input_id = ${goalExpression}), '')
    || COALESCE((SELECT ':resume:' || review_recovery_epoch FROM joi_harness_maps WHERE goal_input_id = ${goalExpression}), '')`;
}

/** Shared scan and settlement predicate, with m = map and rs = result set. */
export const REVIEW_UNSEEN_SQL = `(rs.revision > m.reviewed_revision OR (m.review_recovery_epoch IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM joi_inbox_messages epoch_review
    WHERE epoch_review.input_id = ${harnessReviewInputIdSql("m.goal_input_id", "rs.revision")})))`;
