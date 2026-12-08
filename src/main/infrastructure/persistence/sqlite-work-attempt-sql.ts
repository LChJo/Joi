/**
 * Repository-owned SQL fragments for a Work's latest attempt and its bounded recovery chains.
 * Arguments are column references chosen by the repository, never request values.
 */

/** The latest persisted attempt of a Work; equal timestamps resolve by insertion order. */
export function latestAttemptSql(workIdColumn: string, column: "action_id" | "dispatch_attempt_id" | "rowid"): string {
  return `(SELECT latest.${column} FROM dispatch_attempts latest WHERE latest.work_id=${workIdColumn}
    ORDER BY latest.created_at DESC,latest.rowid DESC LIMIT 1)`;
}

/** Replacement Works a source Work produced through bounded recovery, as a leading CTE named `chain`. */
export function replacementChainCte(sourceWorkIdColumn: string): string {
  return `WITH RECURSIVE chain(work_id,depth) AS (
    SELECT replacement_work_id,1 FROM work_recovery_attempts WHERE source_work_id=${sourceWorkIdColumn}
    UNION ALL SELECT a.replacement_work_id,c.depth+1 FROM chain c
      JOIN work_recovery_attempts a ON a.source_work_id=c.work_id WHERE c.depth<8
  )`;
}

/** Source Works a replacement Work descends from through bounded recovery, as a leading CTE named `sources`. */
export function sourceChainCte(replacementWorkIdColumn: string): string {
  return `WITH RECURSIVE sources(work_id,depth) AS (
    SELECT source_work_id,1 FROM work_recovery_attempts WHERE replacement_work_id=${replacementWorkIdColumn}
    UNION ALL SELECT a.source_work_id,s.depth+1 FROM sources s
      JOIN work_recovery_attempts a ON a.replacement_work_id=s.work_id WHERE s.depth<8
  )`;
}
