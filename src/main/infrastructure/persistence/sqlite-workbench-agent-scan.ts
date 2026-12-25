/* SQLite is synchronous by design; this adapter keeps the async port shape. */
/* eslint-disable @typescript-eslint/require-await */
import type { DatabaseSync } from "node:sqlite";

import type {
  WorkbenchAgentScan,
  WorkbenchPartnerKey,
  WorkbenchUnsynthesizedResult,
} from "../../application/ports/workbench-agent-scan.js";
import { UNSYNTHESIZED_PARTNER_RESULT_SQL } from "./sqlite-joi-runnable.js";

interface TransactionalDatabase {
  transaction<T>(operation: (database: DatabaseSync) => T, mode?: "deferred"): T;
}

type Row = Record<string, unknown>;

function textValue(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error("workbench_agent_scan_row_invalid");
  return value;
}

const TERMINAL_RUN_STATUSES = "('COMPLETED', 'FAILED', 'WAITING_INPUT', 'WAITING_AUTH', 'UNKNOWN')";

export class SqliteWorkbenchAgentScan implements WorkbenchAgentScan {
  constructor(private readonly database: TransactionalDatabase) {}

  revision(): string | undefined {
    // data_version observes commits from other connections. total_changes covers
    // this writer, including trigger writes and harmless misses after rollback.
    try {
      const row = this.database.transaction(db => db.prepare(
        "SELECT total_changes() AS writes, data_version FROM pragma_data_version",
      ).get(), "deferred");
      if (row && typeof row.writes === "number" && typeof row.data_version === "number") {
        return `${String(row.writes)}/${String(row.data_version)}`;
      }
    } catch { /* Without a revision the actor performs its normal scan. */ }
    return undefined;
  }

  async listPartnerKeys(workbenchId: string): Promise<WorkbenchPartnerKey[]> {
    return (this.database.transaction((connection) => connection.prepare(`
      SELECT partner_id FROM (
        SELECT rev.partner_id AS partner_id
          FROM dispatch_attempts a
          CROSS JOIN work_items w ON w.work_id = a.work_id
          JOIN partner_revisions rev ON rev.partner_revision_id = a.partner_revision_id
         WHERE w.workbench_id = ? AND a.status NOT IN ${TERMINAL_RUN_STATUSES}
        UNION
        SELECT i.partner_id FROM partner_instances i
         WHERE i.workbench_id = ? AND i.status <> 'DISPOSED'
        UNION
        SELECT rev2.partner_id
          FROM partner_runs pr
          JOIN partner_revisions rev2 ON rev2.partner_revision_id = pr.partner_revision_id
         WHERE pr.workbench_id = ? AND pr.status NOT IN ${TERMINAL_RUN_STATUSES}
      ) ORDER BY partner_id`).all(workbenchId, workbenchId, workbenchId)) as Row[])
      .map((row) => ({ partnerId: textValue(row, "partner_id") }));
  }

  async listUnsynthesizedResults(workbenchId: string): Promise<WorkbenchUnsynthesizedResult[]> {
    // The gate predicate here must stay identical to the one `enqueuePartnerResult` refuses on.
    // That method deliberately leaves a paused goal's result unclaimed so a later tick can still
    // reconsider it, which means a scan that offered it anyway would offer it on every tick
    // forever. Excluding it on both sides keeps the pair convergent: the result is reconsidered
    // as soon as the gate opens, and never before.
    return (this.database.transaction((connection) => connection.prepare(`
      SELECT r.result_id, r.work_id, r.status, r.summary, e.event_id,
             rev.partner_id, w.title, pr.kind, pr.action_id, r.instance_id,
             (SELECT invocation_id FROM invocations WHERE message_id = pr.action_id) AS invocation_id
        FROM work_results r
        JOIN partner_result_events e ON e.run_id = r.run_id AND e.status = r.status
        JOIN work_items w ON w.work_id = r.work_id
        JOIN partner_runs pr ON pr.run_id = r.run_id
        JOIN partner_revisions rev ON rev.partner_revision_id = pr.partner_revision_id
       WHERE r.workbench_id = ? AND ${UNSYNTHESIZED_PARTNER_RESULT_SQL}
         AND NOT EXISTS (SELECT 1 FROM joi_goal_execution_gates g
                          WHERE g.goal_input_id = w.input_id AND g.status <> 'OPEN')
       ORDER BY r.created_at, r.result_id LIMIT 50`).all(workbenchId)) as Row[])
      .map((row) => {
        const kind = textValue(row, "kind");
        const actionId = textValue(row, "action_id");
        const instanceId = typeof row.instance_id === "string" ? row.instance_id : null;
        const invocationId = typeof row.invocation_id === "string" ? row.invocation_id : null;
        const sessionDataSource = kind === "LOCAL_PI"
          ? (instanceId === null ? `local_pi:${actionId}` : `partner_instance_messages:${instanceId}`)
          : (invocationId === null ? `a2a:${actionId}` : `a2a_invocations:${invocationId}`);
        return {
          workbenchId,
          eventId: textValue(row, "event_id"),
          partnerId: textValue(row, "partner_id"),
          resultId: textValue(row, "result_id"),
          sessionDataSource,
          status: textValue(row, "status"),
          summary: typeof row.summary === "string" ? row.summary : "",
          title: textValue(row, "title"),
          workId: textValue(row, "work_id"),
        };
      });
  }
}
