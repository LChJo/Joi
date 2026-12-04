import type { DatabaseSync } from "node:sqlite";
import type { WorkspaceWaitDto } from "../../../shared/joi.js";
import { sanitizeAgentConversationText } from "../../application/partners/agent-conversation-presentation.js";
import { rootsOverlap } from "./sqlite-workspace-lease-manager.js";

type Row = Record<string, unknown>;
const incompatible = (access: unknown, other: unknown) => access === "WRITE" || other === "WRITE";
const oldest = (dates: string[]) => dates.sort()[0];

/** Resource roots stay private; the projection contains bounded execution facts only. */
export function queryWorkspaceWaits(db: DatabaseSync, workIds: readonly string[], now: string): Map<string, WorkspaceWaitDto> {
  const result = new Map<string, WorkspaceWaitDto>();
  if (workIds.length === 0) return result;
  const targets = db.prepare(`SELECT w.work_id,w.workbench_id,e.wait_reason,e.updated_at,
      COALESCE(g.generation,0)+1 AS expected_generation
    FROM work_items w JOIN dispatch_attempts a ON a.rowid=(SELECT MAX(latest.rowid) FROM dispatch_attempts latest WHERE latest.work_id=w.work_id)
    JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN workspace_lease_generations g ON g.work_id=w.work_id
    WHERE w.work_id IN (SELECT value FROM json_each(?)) AND w.status IN ('PLANNED','READY','RUNNING','WAITING')
      AND e.phase IN ('READ_QUEUED','WRITE_QUEUED') AND e.wait_reason IN ('WORKSPACE_READ','WORKSPACE_WRITE')`).all(JSON.stringify(workIds));
  if (targets.length === 0) return result;
  const queues = db.prepare(`SELECT q.*,w.title,w.workbench_id,COALESCE(generation.generation,0)+1 AS expected_generation,
      EXISTS(SELECT 1 FROM dispatch_attempts a JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
        LEFT JOIN outbox o ON o.outbox_id=a.outbox_id LEFT JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id
        LEFT JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id
        WHERE a.rowid=(SELECT MAX(latest.rowid) FROM dispatch_attempts latest WHERE latest.work_id=q.work_id)
          AND e.phase IN ('READ_QUEUED','WRITE_QUEUED') AND e.wait_reason IN ('WORKSPACE_READ','WORKSPACE_WRITE')
          AND (s.state IS NULL OR s.state='RUNNING')
          AND (a.status IN ('PENDING','DISPATCHED','ACCEPTED','RUNNING') AND o.status IN ('PENDING','CLAIMED')
            OR a.status='RUNNING' AND r.status='RUNNING' AND s.state='RUNNING')) AS has_dispatch_owner
    FROM workspace_write_waiters q
    JOIN work_items w ON w.work_id=q.work_id JOIN joi_inbox_messages i ON i.input_id=w.input_id
    LEFT JOIN workspace_lease_generations generation ON generation.work_id=w.work_id
    LEFT JOIN joi_goal_execution_gates g ON g.goal_input_id=COALESCE(i.goal_input_id,i.input_id)
    LEFT JOIN joi_goal_liveness l ON l.goal_input_id=COALESCE(i.goal_input_id,i.input_id)
    WHERE w.status NOT IN ('COMPLETED','FAILED','CANCELED') AND (g.status IS NULL OR g.status='OPEN')
      AND COALESCE(l.user_paused,0)=0 AND l.paused_reason IS NULL ORDER BY q.sequence`).all();
  const leases = db.prepare(`SELECT lease.*,w.title,w.workbench_id,
      CASE WHEN w.status='RUNNING' AND a.status='RUNNING' AND r.status='RUNNING' AND s.state='RUNNING'
        AND e.phase IN ('READ_RUNNING','WRITE_RUNNING') THEN s.last_progress_at END AS progress_at
    FROM workspace_leases lease LEFT JOIN work_items w ON w.work_id=lease.work_id
    LEFT JOIN dispatch_attempts a ON a.rowid=(SELECT MAX(latest.rowid) FROM dispatch_attempts latest WHERE latest.work_id=lease.work_id)
    LEFT JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id WHERE lease.expires_at>?
    UNION ALL SELECT lease.*,NULL AS title,t.workbench_id,
      CASE WHEN t.status='RUNNING' AND s.state='RUNNING' THEN s.last_data_at END AS progress_at
    FROM joi_leader_leases lease LEFT JOIN outbox o ON o.outbox_id=lease.work_id
    LEFT JOIN joi_turns t ON t.turn_id=json_extract(o.payload_json,'$.turnId')
    LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id WHERE lease.expires_at>?`).all(now, now);
  const quarantines = db.prepare(`SELECT q.*,w.title,w.workbench_id FROM partner_run_quarantines q
    LEFT JOIN work_items w ON w.work_id=q.work_id`).all();
  const matched = new Map(targets.flatMap(target => {
    const queue = queues.find(row => row.work_id === target.work_id && row.generation === target.expected_generation);
    return queue === undefined ? [] : [[String(target.work_id), queue] as const];
  }));
  const dependencies = new Map<string, Row[]>();
  const pending = [...matched.values()];
  for (const queue of pending) {
    const id = String(queue.work_id);
    if (dependencies.has(id)) continue;
    const earlier = queues.filter(other => Number(other.sequence) < Number(queue.sequence)
      && rootsOverlap(String(other.root_key), String(queue.root_key)) && incompatible(queue.access_mode, other.access_mode));
    dependencies.set(id, earlier);
    pending.push(...earlier);
  }
  const progress = new Map<string, string | undefined>();
  const observations = new Map<string, { earlier: Row[]; holders: Row[]; quarantined: Row[] }>();
  for (const queue of queues.filter(row => dependencies.has(String(row.work_id)))) {
    const earlier = dependencies.get(String(queue.work_id)) ?? [];
    const holders = leases.filter(other => other.work_id !== queue.work_id
      && rootsOverlap(String(other.root_key), String(queue.root_key)) && incompatible(queue.access_mode, other.access_mode));
    const quarantined = quarantines.filter(other => rootsOverlap(String(other.root_key), String(queue.root_key)));
    const dates = [...holders.map(other => other.progress_at), ...earlier.map(other => progress.get(String(other.work_id)))];
    progress.set(String(queue.work_id), queue.has_dispatch_owner === 1 && queue.generation === queue.expected_generation && quarantined.length === 0 && dates.length > 0 && dates.every((at): at is string => typeof at === "string")
      ? oldest(dates) : undefined);
    observations.set(String(queue.work_id), { earlier, holders, quarantined });
  }
  for (const target of targets) {
    const id = String(target.work_id);
    const queue = matched.get(id);
    const observed = queue === undefined ? undefined : observations.get(id);
    const all = observed === undefined ? [] : [
      ...observed.quarantined.map(row => ({ row, kind: "QUARANTINE" as const })),
      ...observed.holders.map(row => ({ row, kind: "LEASE" as const })),
      ...observed.earlier.map(row => ({ row, kind: "QUEUE" as const })),
    ];
    const lastProgressAt = queue === undefined ? undefined : progress.get(id);
    result.set(id, {
      reason: target.wait_reason === "WORKSPACE_WRITE" ? "WORKSPACE_WRITE" : "WORKSPACE_READ",
      waitingSince: String(target.updated_at),
      ...(observed === undefined ? {} : { queuePosition: observed.earlier.length + 1 }),
      ...(lastProgressAt === undefined ? {} : { lastProgressAt }),
      blockerCount: all.length,
      blockers: all.slice(0, 8).map(({ row, kind }) => {
        const at = kind === "LEASE" ? row.progress_at : progress.get(String(row.work_id));
        return { workId: String(row.work_id), kind,
          ...(row.workbench_id !== target.workbench_id || typeof row.title !== "string" ? {} : { title: sanitizeAgentConversationText(row.title).slice(0, 160) }),
          ...(typeof at === "string" ? { lastProgressAt: at } : {}) };
      }),
    });
  }
  return result;
}
