import type { DatabaseSync } from "node:sqlite";
import type { GoalRequirement, GoalRequirements, RequirementsUpdate } from "../../domain/work/goal-requirements.js";
import { sanitizeAgentConversationText } from "../../application/partners/agent-conversation-presentation.js";

const labels = { ADDITION: "补充", REVISION: "修订", LESSON: "教训" } as const;

export function goalRequirementHistory(db: DatabaseSync, goalId: string, limit = -1): string[] {
  const rows = db.prepare(`SELECT c.sequence,c.kind,c.summary FROM joi_goal_requirement_changes c
    JOIN joi_goal_requirements g ON g.goal_input_id=c.goal_input_id AND c.source_revision<=g.processed_source_revision
    WHERE c.goal_input_id=? ORDER BY c.sequence DESC LIMIT ?`).all(goalId, limit);
  return rows.reverse().map(row => labels[row.kind as keyof typeof labels] + String(row.sequence) + "：" + sanitizeAgentConversationText(String(row.summary)));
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
