import type { DatabaseSync } from "node:sqlite";
import type { GoalRequirement, GoalRequirements, RequirementsUpdate } from "../../domain/work/goal-requirements.js";
import { sanitizeAgentConversationText } from "../../application/partners/agent-conversation-presentation.js";
import type { GoalReplyHistoryEntry } from "../../../shared/joi.js";
import { DomainError } from "../../domain/errors.js";
import { assertGoalReplyActionsAssigned } from "./sqlite-goal-reply-work.js";
import { loadGoalRequirements } from "./sqlite-goal-requirements.js";
import { enqueueGoalRequirementsReview } from "./sqlite-goal-requirements-review.js";
import { queryGoalLifecycle } from "./sqlite-goal-lifecycle.js";
import { enqueueGoalResultSynthesis } from "./sqlite-goal-result-synthesis.js";

const labels = { ADDITION: "补充", REVISION: "修订", LESSON: "教训" } as const;

export function goalRequirementHistory(db: DatabaseSync, goalId: string, limit = -1): string[] {
  const rows = db.prepare(`SELECT c.sequence,c.kind,c.summary FROM joi_goal_requirement_changes c
    JOIN joi_goal_requirements g ON g.goal_input_id=c.goal_input_id AND c.source_revision<=g.processed_source_revision
    WHERE c.goal_input_id=? AND NOT EXISTS (SELECT 1 FROM joi_goal_execution_history h WHERE h.goal_input_id=c.goal_input_id AND h.sequence=c.sequence)
    ORDER BY c.sequence DESC LIMIT ?`).all(goalId, limit);
  return rows.reverse().map(row => labels[row.kind as keyof typeof labels] + String(row.sequence) + "：" + sanitizeAgentConversationText(String(row.summary)));
}

export function goalExecutionHistory(db: DatabaseSync, goalId: string, limit: number): string[] {
  return db.prepare(`SELECT c.sequence,c.summary FROM joi_goal_execution_history h JOIN joi_goal_requirement_changes c USING(goal_input_id,sequence)
    WHERE h.goal_input_id=? ORDER BY h.sequence DESC LIMIT ?`).all(goalId, limit).reverse().map(row =>
    String(row.sequence) + " · " + sanitizeAgentConversationText(String(row.summary)));
}

export function readGoalReplyHistory(db: DatabaseSync, goalId: string): GoalReplyHistoryEntry[] {
  return db.prepare(`SELECT c.sequence,c.kind,c.summary,h.sequence IS NOT NULL AS moved FROM joi_goal_requirement_changes c
    JOIN joi_goal_requirements g ON g.goal_input_id=c.goal_input_id AND c.source_revision<=g.processed_source_revision
    LEFT JOIN joi_goal_execution_history h ON h.goal_input_id=c.goal_input_id AND h.sequence=c.sequence
    WHERE c.goal_input_id=? ORDER BY c.sequence`).all(goalId).map(row => ({
    sequence: Number(row.sequence), kind: row.kind as GoalReplyHistoryEntry["kind"], text: sanitizeAgentConversationText(String(row.summary)),
    placement: row.moved ? "EXECUTION" : "REQUIREMENT",
  }));
}

/** Reclassification affects only the cited version. A later correction with the same id stays effective. */
export function applyReplyHistoryCorrections(db: DatabaseSync, goalId: string, now: string): void {
  const marked = db.prepare(`SELECT c.requirement_id,c.source_revision,c.summary FROM joi_goal_execution_history h
    JOIN joi_goal_requirement_changes c USING(goal_input_id,sequence) WHERE h.goal_input_id=?`).all(goalId);
  if (!marked.length) return;
  const current = loadGoalRequirements(db, goalId);
  if (current === null) return;
  const requirements = current.requirements.filter(item => !marked.some(row =>
    row.requirement_id === item.id && row.source_revision === item.source.sourceRevision && row.summary === item.text));
  if (requirements.length === current.requirements.length) return;
  const status = queryGoalLifecycle(db, goalId, now)?.homeStatus;
  if (status !== undefined && ["COMPLETED", "COMPLETED_WITH_GAPS", "CANCELED", "FAILED"].includes(status)) return;
  const revision = current.revision + 1;
  db.prepare("INSERT INTO joi_goal_requirement_snapshots(goal_input_id,revision,requirements_json) VALUES (?,?,?)")
    .run(goalId,revision,JSON.stringify(requirements));
  db.prepare("UPDATE joi_goal_requirements SET revision=? WHERE goal_input_id=?").run(revision,goalId);
  db.prepare(`UPDATE joi_harness_maps SET reviewed_revision=0,reviewed_requirements_revision=NULL,cleared_at=NULL,feedback_recorded_at=NULL,
    status=CASE WHEN status='CLEARED' THEN 'ACTIVE' ELSE status END, revision=revision+1 WHERE goal_input_id=?`).run(goalId);
  enqueueGoalRequirementsReview(db, { ...current, revision, requirements }, now);
  if (current.status === "READY") enqueueGoalResultSynthesis(db, goalId, current.workbenchId, now);
}

export function markReplyAsExecution(db: DatabaseSync, goalId: string, sequence: number): boolean {
  const entry = db.prepare(`SELECT 1 FROM joi_goal_requirement_changes c JOIN joi_inbox_messages i ON i.input_id=c.goal_input_id
    JOIN joi_goal_requirements g ON g.goal_input_id=c.goal_input_id AND c.source_revision<=g.processed_source_revision
    WHERE c.goal_input_id=? AND c.sequence=? AND i.dismissed_at IS NULL`).get(goalId, sequence);
  if (!entry) throw new DomainError("goal_history_entry_missing", "The selected history entry is unavailable.");
  return db.prepare("INSERT OR IGNORE INTO joi_goal_execution_history(goal_input_id,sequence) VALUES (?,?)").run(goalId,sequence).changes === 1;
}

export function fullGoalDisplayText(db: DatabaseSync, goalId: string, original: string): string {
  return [sanitizeAgentConversationText(original), goalRequirementHistory(db, goalId).join("\n")].filter(Boolean).join("\n\n");
}

export function recordGoalReplyChanges(db: DatabaseSync, previous: GoalRequirements, next: GoalRequirement[], input: RequirementsUpdate & { turnId?: string }, revision: number): void {
  const goalId = previous.goalInputId;
  const save = db.prepare(`INSERT INTO joi_goal_requirement_changes(goal_input_id,sequence,revision,requirement_id,source_revision,kind,summary)
    SELECT ?,COALESCE((SELECT MAX(sequence) FROM joi_goal_requirement_changes WHERE goal_input_id=?),0)+1,?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM joi_goal_requirement_sources WHERE goal_input_id=? AND source_revision=? AND source_revision>1 AND kind='USER')`);
  const retain = db.prepare("UPDATE joi_goal_requirement_sources SET retain_source=1 WHERE goal_input_id=? AND source_revision=?");
  const changes = [...input.upserts, ...input.retirements].sort((a,b) => a.source.sourceRevision-b.source.sourceRevision || a.source.start-b.source.start);
  for (const change of changes) {
    const old = previous.requirements.find(item => item.id === change.id);
    const updated = next.find(item => item.id === change.id);
    if (old === updated) continue;
    const source = change.source.sourceRevision;
    retain.run(goalId, source);
    if ((updated ?? old)?.lifetime === "EXECUTION") continue;
    const kind = "historyKind" in change ? "LESSON" : old === undefined ? "ADDITION" : "REVISION";
    const retirement = "summary" in change ? change.summary.trim() : "";
    const summary = updated?.text ?? (retirement || "取消要求「" + (old?.text ?? "") + "」");
    save.run(goalId,goalId,revision,change.id,source,kind,summary,goalId,source);
  }
  if (input.turnId !== undefined && input.processedSourceRevision > previous.processedSourceRevision) {
    // Retained sources can also contain unfinished one-time requests.
    db.prepare(`UPDATE joi_goal_requirement_sources SET handling_input_id=(SELECT input_id FROM joi_turns WHERE turn_id=?)
      WHERE goal_input_id=? AND kind='USER' AND source_revision>MAX(1,?) AND source_revision<=?`).run(input.turnId,goalId,previous.processedSourceRevision,input.processedSourceRevision);
  }
}

export function consumeGoalReplyInput(db: DatabaseSync, inputId: string): void {
  const goal = db.prepare("SELECT COALESCE(goal_input_id,input_id) AS goal_id FROM joi_inbox_messages WHERE input_id=?").get(inputId);
  if (typeof goal?.goal_id !== "string") return;
  const goalId = goal.goal_id;
  assertGoalReplyActionsAssigned(db, goalId);
  db.prepare(`UPDATE joi_inbox_messages AS goal SET continuation_prompt=NULL
    WHERE (goal.input_id,goal.continuation_prompt) IN (
      SELECT s.goal_input_id,s.body FROM joi_goal_requirement_sources s WHERE s.goal_input_id=? AND s.handling_input_id IS NOT NULL)`).run(goalId);
  db.prepare(`UPDATE joi_inbox_messages SET body='' WHERE goal_input_id=?
    AND input_id GLOB 'joi_goal_resume:goal:*' AND status='CONSUMED' AND (input_id=? OR input_id IN (
      SELECT handling_input_id FROM joi_goal_requirement_sources WHERE goal_input_id=? AND handling_input_id IS NOT NULL))`).run(goalId,inputId,goalId);
  db.prepare(`UPDATE joi_goal_requirement_sources SET handled_once=1,handling_input_id=NULL
    WHERE goal_input_id=? AND handling_input_id IS NOT NULL`).run(goalId);
  db.prepare("UPDATE joi_inbox_messages SET continuation_prompt=NULL WHERE input_id=? AND continuation_prompt IS NOT NULL").run(inputId);
}
