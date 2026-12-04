import type { DatabaseSync } from "node:sqlite";
import type { GoalInspectionCapacityReader } from "../../application/ports/goal-liveness.js";
import { queryWorkspaceWaits } from "./sqlite-workspace-waits.js";

/** A queue inherits progress only from a live owner of the resource it awaits. */
export function goalResourceProgress(db: DatabaseSync, goalId: string, now: string, capacity?: GoalInspectionCapacityReader): (string | undefined)[] {
  const owners = db.prepare(`SELECT w.work_id,e.wait_reason,revision.partner_id
    FROM work_items w JOIN dispatch_attempts a ON a.work_id=w.work_id AND a.status IN ('PENDING','DISPATCHED','ACCEPTED','RUNNING')
      JOIN partner_revisions revision ON revision.partner_revision_id=a.partner_revision_id
      JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
    WHERE w.input_id=? AND w.status IN ('PLANNED','READY','RUNNING','WAITING') AND e.phase IN ('READ_QUEUED','WRITE_QUEUED')
      AND a.rowid=(SELECT MAX(latest.rowid) FROM dispatch_attempts latest WHERE latest.work_id=w.work_id)`).all(goalId);
  const workspaceWaits = queryWorkspaceWaits(db, owners.filter(owner => owner.wait_reason === 'WORKSPACE_READ' || owner.wait_reason === 'WORKSPACE_WRITE')
    .map(owner => String(owner.work_id)), now);
  const snapshot=capacity?.inspectCapacity(owners.map(owner => String(owner.partner_id)));
  const capacityOwners = owners.some(owner => owner.wait_reason === 'CAPACITY' || String(owner.wait_reason).startsWith('local_dispatch_'))
    ? db.prepare(`SELECT w.work_id,revision.partner_id,s.last_progress_at FROM work_items w
      JOIN dispatch_attempts a ON a.rowid=(SELECT MAX(latest.rowid) FROM dispatch_attempts latest WHERE latest.work_id=w.work_id)
      JOIN partner_revisions revision ON revision.partner_revision_id=a.partner_revision_id
      JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id
      JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id
      JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
      WHERE w.status='RUNNING' AND a.status='RUNNING' AND r.status='RUNNING' AND s.state='RUNNING'
        AND e.phase IN ('READ_RUNNING','WRITE_RUNNING') AND NOT EXISTS(SELECT 1 FROM partner_run_quarantines q WHERE q.dispatch_attempt_id=a.dispatch_attempt_id)`).all() : [];
  return owners.map(owner => {
    if (owner.wait_reason==='WORKSPACE_READ' || owner.wait_reason==='WORKSPACE_WRITE') {
      const progressAt = workspaceWaits.get(String(owner.work_id))?.lastProgressAt;
      return progressAt;
    }
    if (snapshot?.state !== 'AVAILABLE') return undefined;
    const globalFull = snapshot.globalAvailable === 0 && ['CAPACITY','local_dispatch_global_capacity'].includes(String(owner.wait_reason));
    const partnerFull = snapshot.partners[String(owner.partner_id)]?.available === 0 && ['CAPACITY','local_dispatch_partner_capacity'].includes(String(owner.wait_reason));
    if (!globalFull && !partnerFull) return undefined;
    return capacityOwners.filter(holder => holder.work_id !== owner.work_id && (!partnerFull || holder.partner_id === owner.partner_id))
      .map(holder => String(holder.last_progress_at)).sort().at(-1);
  });
}
