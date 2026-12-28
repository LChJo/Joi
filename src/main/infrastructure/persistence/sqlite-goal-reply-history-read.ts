import type { DatabaseSync } from "node:sqlite";
import type { GoalReplyHistoryEntry } from "../../../shared/joi.js";
import { sanitizeAgentConversationText } from "../../application/partners/agent-conversation-presentation.js";

const historySql = `SELECT c.source_revision,c.sequence,c.kind,c.summary,h.sequence IS NOT NULL AS moved
  FROM joi_goal_requirement_changes c
  JOIN joi_goal_requirements g ON g.goal_input_id=c.goal_input_id AND c.source_revision<=g.processed_source_revision
  LEFT JOIN joi_goal_execution_history h ON h.goal_input_id=c.goal_input_id AND h.sequence=c.sequence
  WHERE c.goal_input_id=?`;

function entry(row: Record<string, unknown>): GoalReplyHistoryEntry {
  return {
    sequence: Number(row.sequence),
    kind: row.kind as GoalReplyHistoryEntry["kind"],
    text: sanitizeAgentConversationText(String(row.summary)),
    placement: row.moved ? "EXECUTION" : "REQUIREMENT",
  };
}

export function readGoalReplyHistory(db: DatabaseSync, goalId: string): GoalReplyHistoryEntry[] {
  return db.prepare(`${historySql} ORDER BY c.sequence`).all(goalId).map(entry);
}

/** Only fetch changes cited by this page. Question identities are scoped to the same goal as the revisions. */
export function chatRequirements(db: DatabaseSync, goalId: string, revisions: number[], questionIds: string[] = []) {
  const sources = new Map<number, string>();
  if (questionIds.length) {
    const answers = db.prepare(`SELECT source_revision,source_key FROM joi_goal_requirement_sources
      WHERE goal_input_id=? AND source_key IN (SELECT 'question:'||value FROM json_each(?))`)
      .all(goalId, JSON.stringify(questionIds));
    for (const row of answers) sources.set(Number(row.source_revision), String(row.source_key).slice("question:".length));
  }
  const grouped = new Map<number | string, GoalReplyHistoryEntry[]>();
  if (revisions.length || sources.size) {
    const rows = db.prepare(`${historySql} AND c.source_revision IN (SELECT value FROM json_each(?)) ORDER BY c.sequence`)
      .all(goalId, JSON.stringify([...revisions, ...sources.keys()]));
    for (const row of rows) {
      const revision = Number(row.source_revision);
      const key = sources.get(revision) ?? revision;
      const changes = grouped.get(key) ?? [];
      changes.push(entry(row));
      grouped.set(key, changes);
    }
  }
  return (source: number | string) => {
    const requirements = grouped.get(source);
    return requirements ? { requirements } : {};
  };
}
