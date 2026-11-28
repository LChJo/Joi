import type { DatabaseSync } from "node:sqlite";

/** Expressions are repository-owned SQL references, never request values. */
export function workRecoveryHighWaterSql(workId: string, goalId: string): string {
  const prefix = `('work_recovery:' || ${workId} || ':')`;
  const ordinal = `substr(recovery.idempotency_key,length(${prefix})+1)`;
  return `MAX(
    COALESCE((SELECT MAX(attempt_no) FROM work_recovery_attempts WHERE source_work_id=${workId}),0),
    (SELECT COUNT(*) FROM work_recovery_attempts WHERE source_work_id=${workId}),
    COALESCE((SELECT MAX(CASE WHEN ${ordinal}<>'' AND ${ordinal} NOT GLOB '*[^0-9]*'
      THEN CAST(${ordinal} AS INTEGER) ELSE 2 END) FROM joi_inbox_messages recovery
      WHERE recovery.goal_input_id=${goalId}
        AND substr(recovery.idempotency_key,1,length(${prefix}))=${prefix}),0)
  )`;
}

/** A verified supplemental chain closes its inherited source contract, not new goal requirements. */
export function unresolvedWorkFailureSql(workId: string, goalId: string): string {
  return `NOT EXISTS (WITH RECURSIVE chain(work_id,depth) AS (
    SELECT replacement_work_id,1 FROM work_recovery_attempts WHERE source_work_id=${workId}
    UNION ALL SELECT a.replacement_work_id,c.depth+1 FROM chain c
      JOIN work_recovery_attempts a ON a.source_work_id=c.work_id WHERE c.depth<8
    ) SELECT 1 FROM chain c JOIN work_items replacement ON replacement.work_id=c.work_id
      JOIN work_results r ON r.work_id=replacement.work_id AND r.is_authoritative=1 AND r.status='COMPLETED'
      JOIN work_result_verifications v ON v.result_id=r.result_id AND v.status='PASSED'
      WHERE replacement.input_id=${goalId} AND replacement.status='COMPLETED')`;
}

/** A bound recovery Turn consumes its allocated ordinal; unrelated Turns cannot reuse it. */
export function nextWorkRecoveryOrdinal(db: DatabaseSync, workId: string, turnId?: string): number {
  const row = db.prepare(`SELECT ${workRecoveryHighWaterSql("w.work_id","w.input_id")} AS high_water,
    COALESCE((SELECT MAX(a.attempt_no) FROM work_recovery_attempts a WHERE a.source_work_id=w.work_id),0) AS committed,
    (SELECT i.idempotency_key FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id=t.input_id
      WHERE t.turn_id=? AND t.status='RUNNING' AND i.goal_input_id=w.input_id
        AND substr(i.idempotency_key,1,length('work_recovery:' || w.work_id || ':'))='work_recovery:' || w.work_id || ':') AS allocated
    FROM work_items w WHERE w.work_id=?`).get(turnId ?? null,workId);
  if (row===undefined) return 3;
  const highWater=Number(row.high_water);
  const prefix=`work_recovery:${workId}:`;
  const suffix=typeof row.allocated==='string' ? row.allocated.slice(prefix.length) : '';
  const allocated=/^[1-2]$/u.test(suffix) ? Number(suffix) : 0;
  return allocated>Number(row.committed) && allocated===highWater ? allocated : highWater+1;
}
