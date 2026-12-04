import type { DatabaseSync } from "node:sqlite";
import { DomainError } from "../../domain/errors.js";
import type { GoalReplyWorkReference } from "../../application/ports/goal-requirements.js";
import type { RequirementSource } from "../../domain/work/goal-requirements.js";

export function assignedGoalReplyWork(db: DatabaseSync, goalId: string, sourceRevision: number): GoalReplyWorkReference[] {
  return db.prepare(`SELECT r.start_offset AS start, r.end_offset AS end, w.work_id AS workId, CASE WHEN r.withdrawn=1 THEN 'CANCELED' ELSE COALESCE(w.status,'UNASSIGNED') END AS status
    FROM joi_goal_reply_work r LEFT JOIN work_items w ON w.work_id=r.work_id
    WHERE r.goal_input_id=? AND r.source_revision=? ORDER BY r.start_offset`).all(goalId, sourceRevision).map(row => ({
    start: Number(row.start), end: Number(row.end), workId: typeof row.workId === "string" ? row.workId : null, status: String(row.status),
  }));
}

export function registerGoalReplyAction(db: DatabaseSync, goalId: string, source: RequirementSource): void {
  const { sourceRevision, start, end } = source;
  const overlap = db.prepare(`SELECT start_offset,end_offset FROM joi_goal_reply_work WHERE goal_input_id=? AND source_revision=?
    AND start_offset<? AND end_offset>?`).get(goalId, sourceRevision, end, start);
  if (overlap) {
    if (overlap.start_offset === start && overlap.end_offset === end) return;
    throw new DomainError("goal_requirements_source_invalid", "Use distinct reply spans for independent actions.");
  }
  const saved = db.prepare(`INSERT INTO joi_goal_reply_work(goal_input_id,source_revision,start_offset,end_offset)
    SELECT goal_input_id,source_revision,?,? FROM joi_goal_requirement_sources
    WHERE goal_input_id=? AND source_revision=? AND source_revision>1 AND kind='USER' AND handled_once=0
    AND handling_input_id IS NOT NULL AND read_offset>=?`).run(start, end, goalId, sourceRevision, end);
  if (saved.changes !== 1) throw new DomainError("goal_requirements_source_invalid", "Cite a pending user reply for the action.");
}

/** The Work and its source binding commit together, before its dispatch becomes visible. */
export function bindGoalReplyWork(db: DatabaseSync, goalId: string, workId: string, source: RequirementSource): void {
  const key = [goalId, source.sourceRevision, source.start, source.end] as const;
  const entry = db.prepare(`SELECT work_id,withdrawn FROM joi_goal_reply_work WHERE goal_input_id=? AND source_revision=?
    AND start_offset=? AND end_offset=?`).get(...key);
  if (!entry || entry.withdrawn) throw new DomainError("goal_requirements_source_invalid", "Use the exact delegated action span returned by goal_update_requirements.");
  if (entry.work_id === workId) return;
  if (entry.work_id !== null) throw new DomainError("goal_requirements_reply_already_assigned", "This operation already has an owning Work.");
  db.prepare(`UPDATE joi_goal_reply_work SET work_id=? WHERE goal_input_id=? AND source_revision=? AND start_offset=? AND end_offset=?`).run(workId, ...key);
}

export function withdrawGoalReplyAction(db: DatabaseSync, goalId: string, action: RequirementSource, correction: number): void {
  const changed = db.prepare(`UPDATE joi_goal_reply_work SET withdrawn=1 WHERE goal_input_id=? AND source_revision=?
    AND start_offset=? AND end_offset=? AND work_id IS NULL
    AND EXISTS (SELECT 1 FROM joi_goal_requirement_sources s WHERE s.goal_input_id=? AND s.source_revision=? AND s.kind='USER')`)
    .run(goalId, action.sourceRevision, action.start, action.end, goalId, correction);
  if (!changed.changes) throw new DomainError("goal_requirements_source_invalid", "Withdraw a pending action; handle an assigned action through its Work.");
}

export function assertGoalReplyActionsAssigned(db: DatabaseSync, goalId: string): void {
  const pending = db.prepare(`SELECT 1 FROM joi_goal_reply_work r JOIN joi_goal_requirement_sources s USING(goal_input_id,source_revision)
    WHERE r.goal_input_id=? AND r.work_id IS NULL AND r.withdrawn=0 AND s.handling_input_id IS NOT NULL LIMIT 1`).get(goalId);
  if (pending) throw new DomainError("goal_requirements_reply_unassigned", "Assign the outstanding reply actions before completing this input.");
}
