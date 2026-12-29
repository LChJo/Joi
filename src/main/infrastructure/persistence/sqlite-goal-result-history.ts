import type { DatabaseSync } from "node:sqlite";
import type { GoalResultDto, GoalResultPage, GoalResultPageDto, GoalResultSummaryDto } from "../../../shared/goal-results.js";
import type { PublishedWorkbenchResults } from "../../application/ports/historical-memory.js";
import { DomainError } from "../../domain/errors.js";
import { maskSecretText, sanitizeAgentConversationText, stripPathRedactions } from "../../application/partners/agent-conversation-presentation.js";

type Row = Record<string, string | number | null>;

const workbenchResults = `FROM joi_inbox_messages g
  JOIN workbenches w ON w.workbench_id=g.workbench_id AND w.status='ACTIVE'
  JOIN joi_published_goal_results h ON h.goal_input_id=g.input_id
  WHERE g.workbench_id=? AND g.goal_input_id IS NULL AND g.canceled_at IS NULL AND g.dismissed_at IS NULL
    AND (g.reopened_at IS NULL OR h.completed_at>=g.reopened_at)`;

function visibleGoal(db: DatabaseSync, goalId: string): boolean {
  return db.prepare("SELECT 1 FROM joi_inbox_messages WHERE input_id=? AND goal_input_id IS NULL AND dismissed_at IS NULL").get(goalId) !== undefined;
}

function summary(row: Row): GoalResultSummaryDto {
  return { resultId: String(row.result_id), completedAt: String(row.completed_at), status: row.status as GoalResultSummaryDto["status"] };
}

export function queryGoalResults(db: DatabaseSync, goalId: string, page: GoalResultPage): GoalResultPageDto | null {
  const limit = page.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || (page.cursor !== undefined && !/^[a-f0-9]{32}$/u.test(page.cursor))) {
    throw new DomainError("goal_result_page_invalid", "Result history paging is invalid.");
  }
  if (!visibleGoal(db, goalId)) return null;
  const anchor = page.cursor === undefined ? undefined : db.prepare("SELECT completed_at,result_id FROM joi_published_goal_results WHERE goal_input_id=? AND result_id=?").get(goalId, page.cursor);
  if (page.cursor !== undefined && anchor === undefined) throw new DomainError("goal_result_page_invalid", "Result history paging is invalid.");
  const rows = db.prepare(`SELECT result_id,completed_at,status FROM joi_published_goal_results
    WHERE goal_input_id=? AND (? IS NULL OR completed_at<? OR (completed_at=? AND result_id<?))
    ORDER BY completed_at DESC,result_id DESC LIMIT ?`).all(goalId, anchor?.completed_at ?? null, anchor?.completed_at ?? null,
      anchor?.completed_at ?? null, anchor?.result_id ?? null, limit + 1) as Row[];
  const items = rows.slice(0, limit).map(summary);
  const last = items.at(-1);
  return { items, ...(rows.length > limit && last !== undefined ? { nextCursor: last.resultId } : {}) };
}

export function queryGoalResult(db: DatabaseSync, goalId: string, resultId: string): GoalResultDto | null {
  if (!visibleGoal(db, goalId)) return null;
  const row = db.prepare("SELECT result_id,completed_at,status,body FROM joi_published_goal_results WHERE goal_input_id=? AND result_id=?").get(goalId, resultId) as Row | undefined;
  return row === undefined ? null : { ...summary(row), goalId, body: stripPathRedactions(maskSecretText(String(row.body))) };
}

export function queryPublishedWorkbenchResults(db: DatabaseSync, workbenchId: string, limit: number, cursor?: string): PublishedWorkbenchResults | null {
  const anchor = cursor === undefined ? undefined : db.prepare(`SELECT h.completed_at ${workbenchResults} AND h.result_id=?`).get(workbenchId,cursor);
  if (cursor !== undefined && anchor === undefined) return null;
  const keyset = anchor === undefined ? "" : "AND (h.completed_at,h.result_id)<(?,?)";
  const args = anchor === undefined ? [workbenchId,limit + 1] : [workbenchId,anchor.completed_at ?? null,cursor ?? null,limit + 1];
  const rows = db.prepare(`SELECT page.result_id,page.completed_at,page.status,substr(COALESCE(g.automation_goal_title,g.body),1,160) AS title
    FROM (SELECT h.result_id,h.completed_at,h.status,h.goal_input_id ${workbenchResults} ${keyset}
      ORDER BY h.completed_at DESC,h.result_id DESC LIMIT ?) page
    JOIN joi_inbox_messages g ON g.input_id=page.goal_input_id
    ORDER BY page.completed_at DESC,page.result_id DESC`).all(...args) as Row[];
  const items = rows.slice(0,limit).map(row => ({ ...summary(row),
    title: stripPathRedactions(sanitizeAgentConversationText(String(row.title))).replace(/\s+/gu," "),
  }));
  const last = items.at(-1);
  return { items,...(rows.length > limit && last !== undefined ? { nextCursor: last.resultId } : {}) };
}

export function readPublishedWorkbenchResult(db: DatabaseSync, workbenchId: string, resultId: string, offset: number, limit: number,
  part: "input" | "conclusion"): { text: string; total: number } | null {
  const body = part === "input" ? "g.body" : "h.body";
  const row = db.prepare(`SELECT substr(${body},? + 1,?) AS text,length(${body}) AS total
    ${workbenchResults} AND h.result_id=?`).get(offset,limit,workbenchId,resultId);
  return typeof row?.text === "string" && typeof row.total === "number" ? { text: row.text,total: row.total } : null;
}
