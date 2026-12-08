import type { DatabaseSync } from "node:sqlite";
import { nextWorkRecoveryOrdinal } from "./sqlite-work-recovery-state.js";
import { latestAttemptSql, replacementChainCte, sourceChainCte } from "./sqlite-work-attempt-sql.js";

/** A queued successor whose interrupted predecessor admits no further bounded recovery. */
export const UNRECOVERABLE_DEPENDENCY_REASON = "dependency_interrupted_unrecoverable";

const CANCELLABLE_STATUSES = ["PLANNED", "READY", "RUNNING", "WAITING"] as const;

/** A failed predecessor still requires reconciliation while its latest attempt was interrupted with unresolved effects. */
export function interruptedDependencySql(workIdColumn: string): string {
  return `EXISTS (SELECT 1 FROM work_results result JOIN work_result_failure_facts f USING(result_id)
    WHERE result.work_id=${workIdColumn} AND result.is_authoritative=1 AND result.is_late=0
      AND result.status IN ('FAILED','UNKNOWN') AND f.phase='RECOVERY' AND f.side_effect_state<>'NONE'
      AND result.action_id=${latestAttemptSql(workIdColumn, "action_id")})`;
}

/** Existing verified recovery also supplies dependencies attached by a later plan. */
export function findVerifiedDependencyRecovery(connection: DatabaseSync, sourceWorkId: string): { workId: string; actionId: string } | undefined {
  const row = connection.prepare(`${replacementChainCte("?")} SELECT replacement.work_id,result.action_id FROM chain c
    JOIN work_items replacement ON replacement.work_id=c.work_id AND replacement.status='COMPLETED'
    JOIN work_items source ON source.work_id=? AND source.input_id=replacement.input_id AND source.workbench_id=replacement.workbench_id
    JOIN dispatch_attempts a ON a.work_id=replacement.work_id AND a.rowid=${latestAttemptSql("replacement.work_id", "rowid")}
    JOIN work_results result ON result.action_id=a.action_id AND result.work_id=replacement.work_id AND result.status='COMPLETED'
      AND result.is_authoritative=1 AND result.is_late=0
    JOIN work_result_verifications v ON v.result_id=result.result_id AND v.status='PASSED'
    ORDER BY result.created_at DESC,result.rowid DESC LIMIT 1`).get(sourceWorkId, sourceWorkId);
  return typeof row?.work_id === "string" && typeof row.action_id === "string" ? { workId: row.work_id, actionId: row.action_id } : undefined;
}

/**
 * Only a verified supplement may substitute for an interrupted dependency, not its unknown run.
 * The caller guarantees that `actionId` recorded a current, non-late, verified result of `workId`.
 */
export function reconnectInterruptedDependencies(connection: DatabaseSync, workId: string, actionId: string): void {
  if (connection.prepare("SELECT 1 FROM work_recovery_attempts WHERE replacement_work_id=? LIMIT 1").get(workId) === undefined) return;
  if (connection.prepare(`SELECT 1 FROM dispatch_attempts a WHERE a.work_id=? AND a.action_id=?
    AND a.rowid=${latestAttemptSql("a.work_id", "rowid")}`).get(workId, actionId) === undefined) return;
  const edges = connection.prepare(`${sourceChainCte("?")} SELECT DISTINCT d.work_id,d.depends_on_work_id FROM sources s
    JOIN work_items source ON source.work_id=s.work_id AND source.status='FAILED'
    JOIN work_items replacement ON replacement.work_id=? AND replacement.input_id=source.input_id AND replacement.workbench_id=source.workbench_id
    JOIN joi_inbox_messages goal ON goal.input_id=source.input_id AND goal.canceled_at IS NULL AND goal.dismissed_at IS NULL AND goal.failed_at IS NULL
    JOIN work_dependencies d ON d.depends_on_work_id=source.work_id
    JOIN work_items successor ON successor.work_id=d.work_id AND successor.input_id=source.input_id AND successor.workbench_id=source.workbench_id
    WHERE ${interruptedDependencySql("source.work_id")} AND successor.status IN ('PLANNED','READY')
      AND successor.work_id<>replacement.work_id
      AND NOT EXISTS (SELECT 1 FROM partner_runs r WHERE r.work_id=successor.work_id)`).all(workId, workId);
  for (const edge of edges) {
    connection.prepare("INSERT OR IGNORE INTO work_dependencies(work_id,depends_on_work_id) VALUES (?,?)").run(edge.work_id as string, workId);
    connection.prepare("DELETE FROM work_dependencies WHERE work_id=? AND depends_on_work_id=?").run(edge.work_id as string, edge.depends_on_work_id as string);
  }
}

/** A bound recovery input or an in-flight replacement can still close the interrupted predecessor. */
function admitsFurtherRecovery(connection: DatabaseSync, goalInputId: string, workId: string): boolean {
  if (connection.prepare(`${replacementChainCte("?")} SELECT 1 FROM chain c JOIN work_items replacement
    ON replacement.work_id=c.work_id WHERE replacement.status IN ('PLANNED','READY','RUNNING','WAITING') LIMIT 1`).get(workId) !== undefined) return true;
  if (nextWorkRecoveryOrdinal(connection, workId) <= 2) return true;
  const prefix = `work_recovery:${workId}:`;
  return connection.prepare(`SELECT 1 FROM joi_inbox_messages recovery LEFT JOIN joi_turns t ON t.input_id=recovery.input_id
    WHERE recovery.goal_input_id=? AND substr(recovery.idempotency_key,1,length(?))=?
      AND recovery.canceled_at IS NULL AND recovery.dismissed_at IS NULL AND recovery.failed_at IS NULL
      AND (recovery.status='PENDING' OR t.status IN ('PENDING','RUNNING','WAITING')) LIMIT 1`).get(goalInputId, prefix, prefix) !== undefined;
}

/**
 * Preserved successors cannot outlive an interrupted predecessor whose bounded recovery admits no
 * further attempt: no dependency gate could ever release them. Started successors keep running.
 */
export function reconcileInterruptedDependencies(connection: DatabaseSync, goalInputId: string, now: string): string[] {
  const sources = connection.prepare(`SELECT source.work_id FROM work_items source
    WHERE source.input_id=? AND source.status='FAILED' AND ${interruptedDependencySql("source.work_id")}
      AND EXISTS (SELECT 1 FROM work_dependencies d JOIN work_items successor ON successor.work_id=d.work_id
        WHERE d.depends_on_work_id=source.work_id AND successor.status IN ('PLANNED','READY'))`)
    .all(goalInputId) as { work_id?: unknown }[];
  const canceled: string[] = [];
  for (const source of sources.map(row => String(row.work_id))) {
    const recovery = findVerifiedDependencyRecovery(connection, source);
    if (recovery !== undefined) {
      reconnectInterruptedDependencies(connection, recovery.workId, recovery.actionId);
      continue;
    }
    if (admitsFurtherRecovery(connection, goalInputId, source)) continue;
    canceled.push(...cascadeDependencyCancellation(connection, {
      cancelReason: UNRECOVERABLE_DEPENDENCY_REASON,
      now,
      statuses: ["PLANNED", "READY"],
      workId: source,
    }));
  }
  return canceled;
}

/**
 * Deterministically cancels the downstream closure of a definitively failed or
 * canceled Work when its dependency cannot be fulfilled. Also
 * settles the canceled Works' dispatch rows so no claimable residue remains. Runs
 * inside the caller's transaction and returns the canceled work ids (bounded).
 */
export function cascadeDependencyCancellation(
  connection: DatabaseSync,
  input: { cancelReason: string; now: string; statuses?: readonly string[]; workId: string },
): string[] {
  const statuses = input.statuses ?? CANCELLABLE_STATUSES;
  const statusPlaceholders = statuses.map(() => "?").join(", ");
  const cancellable = (connection.prepare(`
    WITH RECURSIVE downstream(work_id) AS (
      SELECT work_id FROM work_dependencies WHERE depends_on_work_id = ?
      UNION
      SELECT d.work_id FROM work_dependencies d
      JOIN downstream ON downstream.work_id = d.depends_on_work_id
    )
    SELECT ds.work_id AS work_id
      FROM downstream ds
      JOIN work_items w ON w.work_id = ds.work_id
     WHERE w.status IN (${statusPlaceholders})`).all(input.workId, ...statuses) as { work_id?: unknown }[])
    .map((row) => String(row.work_id));
  if (cancellable.length === 0) return [];
  const placeholders = cancellable.map(() => "?").join(", ");
  connection.prepare(`UPDATE work_items
    SET status = 'CANCELED', cancel_reason = ?, updated_at = ?
  WHERE work_id IN (${placeholders})`).run(input.cancelReason, input.now, ...cancellable);
  connection.prepare(`UPDATE dispatch_attempts
    SET status = 'FAILED', updated_at = ?
  WHERE work_id IN (${placeholders}) AND status NOT IN ('COMPLETED', 'FAILED', 'UNKNOWN')`).run(
    input.now, ...cancellable,
  );
  connection.prepare(`UPDATE outbox SET status = 'DONE', claim_owner = NULL, claim_until = NULL
  WHERE outbox_id IN (
    SELECT a.outbox_id FROM dispatch_attempts a
    WHERE a.work_id IN (${placeholders}) AND a.outbox_id IS NOT NULL
  ) AND status IN ('PENDING', 'CLAIMED')`).run(...cancellable);
  return cancellable.slice(0, 32);
}
