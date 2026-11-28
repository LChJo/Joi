import type { DatabaseSync } from "node:sqlite";
import type { GoalInspectionCapacityReader } from "../../application/ports/goal-liveness.js";

/** A queue inherits progress only from a live owner of the resource it awaits. */
export function goalResourceProgress(db: DatabaseSync, goalId: string, now: string, capacity?: GoalInspectionCapacityReader): string | undefined {
  const owners = db.prepare(`SELECT e.wait_reason,revision.partner_id,
      (SELECT MAX(s.last_progress_at) FROM workspace_leases lease
        JOIN work_items holder ON holder.work_id=lease.work_id AND holder.status='RUNNING'
        JOIN dispatch_attempts a ON a.work_id=holder.work_id AND a.status='RUNNING'
        JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id AND r.status='RUNNING'
        JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id AND s.state='RUNNING'
        JOIN local_work_execution running ON running.dispatch_attempt_id=a.dispatch_attempt_id AND running.phase IN ('READ_RUNNING','WRITE_RUNNING')
        WHERE lease.root_key=waiter.root_key AND lease.expires_at>? AND lease.work_id<>w.work_id
          AND (waiter.access_mode='WRITE' OR lease.access_mode='WRITE')
          AND NOT EXISTS(SELECT 1 FROM partner_run_quarantines q WHERE q.root_key=waiter.root_key)) AS workspace_progress,
      (SELECT MAX(s.last_progress_at) FROM dispatch_attempts a
        JOIN partner_revisions owner ON owner.partner_revision_id=a.partner_revision_id
        JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id AND r.status='RUNNING'
        JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id AND s.state='RUNNING'
        JOIN local_work_execution running ON running.dispatch_attempt_id=a.dispatch_attempt_id AND running.phase IN ('READ_RUNNING','WRITE_RUNNING')
        WHERE a.status='RUNNING' AND a.dispatch_attempt_id<>e.dispatch_attempt_id
          AND (e.wait_reason='local_dispatch_global_capacity' OR owner.partner_id=revision.partner_id)) AS capacity_progress
    FROM work_items w JOIN dispatch_attempts a ON a.work_id=w.work_id AND a.status IN ('PENDING','DISPATCHED','ACCEPTED','RUNNING')
      JOIN partner_revisions revision ON revision.partner_revision_id=a.partner_revision_id
      JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
      LEFT JOIN workspace_write_waiters waiter ON waiter.work_id=w.work_id AND waiter.generation=e.generation
    WHERE w.input_id=? AND w.status IN ('PLANNED','READY','RUNNING','WAITING') AND e.phase IN ('READ_QUEUED','WRITE_QUEUED')`).all(now,goalId);
  const snapshot=capacity?.inspectCapacity(owners.map(owner => String(owner.partner_id)));
  const progress=owners.flatMap(owner => {
    if (owner.wait_reason==='WORKSPACE_READ' || owner.wait_reason==='WORKSPACE_WRITE') {
      return typeof owner.workspace_progress==='string' ? [owner.workspace_progress] : [];
    }
    const full=snapshot?.state==='AVAILABLE' && (owner.wait_reason==='local_dispatch_global_capacity'
      ? snapshot.globalAvailable===0 : owner.wait_reason==='local_dispatch_partner_capacity' && snapshot.partners[String(owner.partner_id)]?.available===0);
    return full && typeof owner.capacity_progress==='string' ? [owner.capacity_progress] : [];
  });
  return progress.sort().at(-1);
}
