import type { DatabaseSync } from "node:sqlite";
import type { JoiGoalDetailDto, JoiGoalMapDetailDto, JoiGoalMapPathDto } from "../../../shared/joi.js";
import type { goalDetailPage } from "../../application/joi/goal-detail-page.js";
import { sanitizeAgentConversationText } from "../../application/partners/agent-conversation-presentation.js";
import { readMailInput } from "./sqlite-mailbox-read.js";
import { queryJoiGoalProgress } from "./sqlite-joi-goal-progress.js";
import { fullGoalDisplayText } from "./sqlite-goal-requirement-history.js";
import { readGoalReplyHistory } from "./sqlite-goal-reply-history-read.js";
import { visibleHarnessPathSql } from "./sqlite-joi-harness-paths.js";
import { interjectionProjection } from "./sqlite-goal-interjections.js";
import { queryGoalLifecycle } from "./sqlite-goal-lifecycle.js";
import { queryWorkspaceWaits } from "./sqlite-workspace-waits.js";

type Row = Record<string, string | number | null>;
const display = (value: string | number | null | undefined): string => sanitizeAgentConversationText(String(value ?? "")).replace(/\r\n?/gu, "\n").trim();

/** The caller holds one read snapshot; every relation is scoped to the same original goal. */
export function queryJoiGoalDetail(db: DatabaseSync, goalId: string, page: ReturnType<typeof goalDetailPage>): JoiGoalDetailDto | null {
  const goal = db.prepare(`SELECT COALESCE(automation_goal_title, body) AS display_title, workbench_id,
      (SELECT id FROM desktop_mail_jobs WHERE goal_id=joi_inbox_messages.input_id) AS mail_id FROM joi_inbox_messages
    WHERE input_id=? AND goal_input_id IS NULL AND dismissed_at IS NULL
      AND input_id NOT LIKE 'joi_result_input:%' AND input_id NOT LIKE 'joi_harness_review:%'`).get(goalId) as Row | undefined;
  if (goal === undefined) return null;
  const original = goal.mail_id ? readMailInput(db, String(goal.mail_id)).text : goal.display_title;
  const result: JoiGoalDetailDto = { goalId, fullTitle: fullGoalDisplayText(db, goalId, String(original ?? "").replace(/\r\n?/gu, "\n").trim() || "未命名目标") };
  if (page.view !== "map") {
    const lifecycle=queryGoalLifecycle(db,goalId,new Date().toISOString());
    const bound=typeof goal.workbench_id==='string'&&db.prepare(`SELECT 1 FROM workbenches w JOIN joi_inbox_messages i ON i.workbench_id=w.workbench_id WHERE i.input_id=? AND w.status='ACTIVE' AND i.archived_at IS NULL`).get(goalId)!==undefined;
    Object.assign(result,interjectionProjection(db,goalId,bound&&lifecycle!==undefined&&!['FINISHED','WAITING_USER','PAUSED'].includes(lifecycle.policyClass)));
    const history = readGoalReplyHistory(db, goalId);
    if (history.length) result.replyHistory = history;
  }
  const route = db.prepare(`SELECT sr.display_name,mr.model_id,t.source_change_reason FROM joi_turns t
    JOIN joi_inbox_messages i ON i.input_id=t.input_id JOIN model_source_revisions sr ON sr.source_revision_id=t.source_revision_id
    JOIN model_source_model_revisions mr ON mr.model_revision_id=t.model_revision_id
    WHERE t.workbench_id=? AND (i.input_id=? OR i.goal_input_id=?) ORDER BY t.created_at DESC,t.turn_id DESC LIMIT 1`).get(String(goal.workbench_id),goalId,goalId);
  if (route) result.leaderModel = { name:String(route.display_name),model:String(route.model_id),
    ...(typeof route.source_change_reason === "string" ? {changeReason:route.source_change_reason} : {}) };
  const map = db.prepare(`SELECT m.destination, m.status, m.revision, m.detail_revision, m.path_order_revision, m.desktop_retired_through_layer,
    (SELECT COALESCE(MAX(layer),0) FROM joi_harness_paths WHERE goal_input_id=m.goal_input_id AND layer>m.desktop_retired_through_layer) AS current_layer,
    (SELECT COUNT(*) FROM joi_harness_paths p WHERE p.goal_input_id=m.goal_input_id
      AND p.layer>m.desktop_retired_through_layer AND ${visibleHarnessPathSql("p")}) AS path_count,
    (SELECT COUNT(*) FROM joi_harness_decisions WHERE goal_input_id=m.goal_input_id) AS decision_count,
    (SELECT COUNT(*) FROM joi_current_fog WHERE goal_input_id=m.goal_input_id) AS fog_count
    FROM joi_harness_maps m WHERE m.goal_input_id=? AND m.workbench_id=?`).get(goalId, goal.workbench_id ?? null) as Row | undefined;
  if (map === undefined) return result;
  const harness: JoiGoalMapDetailDto = {
    ...(page.view === "map" ? {} : { progress: queryJoiGoalProgress(db, goalId) }),
    ...(map.destination === null ? {} : { destination: display(map.destination) }),
    mapStatus: map.status as JoiGoalMapDetailDto["mapStatus"], revision: Number(map.revision), detailRevision: Number(map.detail_revision),
    pathOrderRevision: Number(map.path_order_revision),
    currentLayer: Number(map.current_layer), pathCount: Number(map.path_count), decisionCount: Number(map.decision_count), fogCount: Number(map.fog_count),
    paths: [], decisions: [], fog: [],
  };
  result.harness = harness;
  if (page.view === "summary") return result;
  const retiredThrough = Number(map.desktop_retired_through_layer);
  const paths = db.prepare(`SELECT p.path_id,p.layer,p.title,p.status,w.work_id,w.status AS work_status,d.decision_id
    FROM joi_harness_paths p JOIN joi_harness_maps m ON m.goal_input_id=p.goal_input_id
    LEFT JOIN work_items w ON w.work_id=p.work_id AND w.input_id=p.goal_input_id AND w.workbench_id=m.workbench_id
    LEFT JOIN joi_harness_decisions d ON d.decision_id=p.resolved_decision_id AND d.goal_input_id=p.goal_input_id
    WHERE p.goal_input_id=? AND p.layer>? AND ${visibleHarnessPathSql("p")}
    ORDER BY p.layer DESC,p.created_at DESC,p.path_id DESC LIMIT ? OFFSET ?`)
    .all(goalId, retiredThrough, page.limit, page.offset) as Row[];
  const decisions = db.prepare(`SELECT decision_id,kind,summary,detail,created_at FROM joi_harness_decisions
    WHERE goal_input_id=? ORDER BY created_at DESC,decision_id DESC LIMIT ? OFFSET ?`).all(goalId, page.limit, page.offset) as Row[];
  const fog = db.prepare(`SELECT f.fog_id,f.note,f.status,p.path_id FROM joi_current_fog f
    LEFT JOIN joi_harness_paths p ON p.path_id=f.graduated_path_id AND p.goal_input_id=f.goal_input_id
      AND p.layer>? AND ${visibleHarnessPathSql("p")}
    WHERE f.goal_input_id=? ORDER BY f.created_at DESC,f.fog_id DESC LIMIT ? OFFSET ?`).all(retiredThrough, goalId, page.limit, page.offset) as Row[];
  const waits = queryWorkspaceWaits(db, paths.filter(row => row.work_id !== null && ['PLANNED','READY','RUNNING','WAITING'].includes(String(row.work_status))).map(row => String(row.work_id)), new Date().toISOString());
  harness.paths = paths.map((row) => {
    const workspaceWait = waits.get(String(row.work_id));
    return {
      pathId: String(row.path_id), layer: Number(row.layer), title: display(row.title), status: row.status as JoiGoalMapPathDto["status"],
      ...(row.work_id === null ? {} : { workId: String(row.work_id), workStatus: row.work_status as NonNullable<JoiGoalMapPathDto["workStatus"]> }),
      ...(row.decision_id === null ? {} : { resolvedDecisionId: String(row.decision_id) }),
      ...(workspaceWait === undefined ? {} : { workspaceWait }),
    };
  });
  harness.decisions = decisions.map((row) => ({ decisionId: String(row.decision_id), kind: row.kind as JoiGoalMapDetailDto["decisions"][number]["kind"],
    summary: display(row.summary), detail: display(row.detail), createdAt: String(row.created_at) }));
  harness.fog = fog.map((row) => ({ fogId: String(row.fog_id), note: display(row.note), status: row.status as JoiGoalMapDetailDto["fog"][number]["status"],
    ...(row.path_id === null ? {} : { graduatedPathId: String(row.path_id) }) }));
  if (Math.max(result.harness.pathCount, result.harness.decisionCount, result.harness.fogCount) > page.offset + page.limit) {
    result.nextOffset = page.offset + page.limit;
  }
  return result;
}
