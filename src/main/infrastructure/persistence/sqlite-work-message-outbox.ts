import type { DatabaseSync } from "node:sqlite";
import type { WorkMessageOutbox } from "../../application/partners/work-message-delivery.js";
import type { Clock } from "../../application/ports/runtime-store.js";

const active = `FROM desktop_interjection_targets t
  JOIN joi_goal_interjections j USING(interjection_id)
  JOIN partner_runs r ON r.run_id=t.run_id AND r.work_id=t.work_id
  JOIN partner_revisions p ON p.partner_revision_id=r.partner_revision_id AND p.partner_id=t.partner_id
  JOIN work_items w ON w.work_id=t.work_id AND w.input_id=j.goal_input_id AND w.workbench_id=r.workbench_id
  JOIN joi_goal_liveness l ON l.goal_input_id=w.input_id AND l.epoch=j.accepted_epoch
  JOIN joi_inbox_messages g ON g.input_id=w.input_id AND g.workbench_id=w.workbench_id
  JOIN joi_goal_requirement_sources s ON s.goal_input_id=j.goal_input_id AND s.source_revision=j.source_revision
  WHERE t.run_id=? AND r.status='RUNNING' AND r.kind='LOCAL_PI' AND w.status='RUNNING'
    AND g.canceled_at IS NULL AND g.failed_at IS NULL AND g.dismissed_at IS NULL AND g.archived_at IS NULL
    AND l.user_paused=0 AND l.paused_reason IS NULL
    AND NOT EXISTS(SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id=w.input_id AND gate.status<>'OPEN')`;

/** desktop_interjection_targets is the transactional outbox for the local Pi session.
 * Consume the row before crossing the SDK boundary, never infer delivery from that claim. */
export class SqliteWorkMessageOutbox implements WorkMessageOutbox {
  constructor(
    private readonly database: { transaction<T>(operation: (db: DatabaseSync) => T): T },
    private readonly clock: Clock,
  ) {}
  open(actionId: string, workId: string) {
    return this.database.transaction((db) => {
      const row = db
        .prepare("SELECT run_id FROM partner_runs WHERE action_id=? AND work_id=? AND kind='LOCAL_PI' AND status='RUNNING'")
        .get(actionId, workId);
      return typeof row?.run_id === "string" ? row.run_id : undefined;
    });
  }
  claim(runId: string) {
    return this.database.transaction((db) => {
      const row = db
        .prepare(
          `SELECT t.interjection_id,s.body ${active} AND j.reviewed_at IS NULL AND t.delivery='RECORDED'
        ORDER BY j.source_revision LIMIT 1`,
        )
        .get(runId);
      if (!row) return;
      db.prepare(
        "UPDATE desktop_interjection_targets SET delivery='OFFERED' WHERE interjection_id=? AND delivery='RECORDED'",
      ).run(String(row.interjection_id));
      return { turnId: String(row.interjection_id), text: String(row.body) };
    });
  }
  acknowledge(runId: string, turnId: string, received: boolean) {
    this.database.transaction((db) => {
      const accepted = received && db.prepare(`SELECT 1 ${active} AND t.interjection_id=?`).get(runId, turnId);
      db.prepare(
        `UPDATE desktop_interjection_targets SET delivery=?,received_at=?
        WHERE run_id=? AND interjection_id=? AND delivery='OFFERED'`,
      ).run(accepted ? "RECEIVED" : "UNCONFIRMED", accepted ? this.clock.now().toISOString() : null, runId, turnId);
    });
  }
}
