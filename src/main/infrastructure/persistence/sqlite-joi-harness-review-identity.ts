import type { DatabaseSync } from "node:sqlite";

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

/** Only host-generated evidence reviews can be superseded by a newer synthesis. */
export function retireSupersededReviews(db: DatabaseSync, goalId: string, now: string): void {
  const current = db.prepare(`SELECT rs.revision, q.revision AS requirements_revision,m.review_recovery_epoch
    FROM joi_goal_result_sets rs LEFT JOIN joi_goal_requirements q ON q.goal_input_id=rs.original_input_id
    LEFT JOIN joi_harness_maps m ON m.goal_input_id=rs.original_input_id
    JOIN joi_current_goal_outcomes o ON o.input_id=rs.original_input_id AND o.result_revision=rs.revision
    JOIN joi_inbox_messages g ON g.input_id=rs.original_input_id AND o.completed_at>=COALESCE(g.reopened_at,g.created_at)
    WHERE rs.original_input_id=?`).get(goalId);
  if (!current) return;
  const prefix = `joi_harness_review:goal:${goalId}:r`;
  const candidates = db.prepare(`SELECT i.input_id,i.idempotency_key FROM joi_inbox_messages i
    WHERE i.goal_input_id=? AND i.status IN ('PENDING','ROUTED') AND substr(i.input_id,1,length(?))=?
      AND i.failed_at IS NULL AND i.canceled_at IS NULL AND i.dismissed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM joi_turns t LEFT JOIN joi_main_turn_supervision s USING(turn_id)
        WHERE t.input_id=i.input_id AND (t.status IN ('PENDING','RUNNING','WAITING') OR s.state IN ('RUNNING','STOPPING','STOP_UNCONFIRMED')))
      AND NOT EXISTS (SELECT 1 FROM joi_turns t JOIN joi_turn_finalizations f USING(turn_id)
        WHERE t.input_id=i.input_id AND f.status='PENDING')
      AND NOT EXISTS (SELECT 1 FROM joi_goal_execution_gates g WHERE g.goal_input_id=i.goal_input_id AND g.resume_input_id=i.input_id AND g.status<>'OPEN')`)
    .all(goalId, prefix, prefix);
  for (const row of candidates) {
    const id = String(row.input_id);
    const suffix = id.slice(prefix.length);
    const match = /^(0|[1-9]\d*)(?::q(0|[1-9]\d*))?(?::resume:(.+))?$/u.exec(suffix);
    if (!match || row.idempotency_key !== `harness_review_goal:${goalId}:${suffix}`) continue;
    const version = Number(match[1]);
    const req = Number(match[2] ?? 0);
    const currentReq = Number(current.requirements_revision ?? 0);
    if (version < Number(current.revision) || version === current.revision && (req < currentReq
      || req === currentReq && typeof current.review_recovery_epoch === "string" && match[3] !== current.review_recovery_epoch)) {
      db.prepare(`INSERT OR IGNORE INTO joi_superseded_review_receipts
        (input_id,result_revision,requirements_revision,review_epoch,retired_at) VALUES (?,?,?,?,?)`)
        .run(id, Number(current.revision), currentReq, current.review_recovery_epoch ?? null, now);
      db.prepare("UPDATE joi_inbox_messages SET status='CONSUMED',updated_at=? WHERE input_id=?").run(now, id);
    }
  }
}
