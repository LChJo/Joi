import type { DatabaseSync } from "node:sqlite";
import type { JoiGoalProgressDto, JoiGoalProgressStageDto, JoiGoalTurnPage, JoiGoalTurnPageDto, JoiGoalTurnProgressDto, JoiGoalTurnWorkSummaryDto } from "../../../shared/joi.js";
import { DomainError } from "../../domain/errors.js";
import { sanitizeAgentConversationText, stripPathRedactions } from "../../application/partners/agent-conversation-presentation.js";
import { goalRequirementsCurrentSql } from "./sqlite-goal-requirements.js";
import { coverageSynthesisSql } from "./sqlite-goal-result-synthesis.js";
import { unresolvedWorkFailureSql, workRecoveryHighWaterSql } from "./sqlite-work-recovery-state.js";
import { goalLifecycleDto, queryActiveGoalLifecycle } from "./sqlite-goal-lifecycle.js";
import { queryWorkspaceWaits } from "./sqlite-workspace-waits.js";

type Row = Record<string, string | number | null>;
const LIVE = new Set(["PENDING", "RUNNING", "WAITING"]);

function stage(inputId: string, intent?: string | number | null): JoiGoalProgressStageDto {
  if (intent === "REVIEW") return "REVIEWING";
  if (intent === "SYNTHESIZE" || intent === "FINALIZE") return "FINALIZING";
  if (intent === "INSPECT" || intent === "RECOVER" || intent === "RECONCILE") return "RECOVERING";
  if (inputId.startsWith("joi_harness_review:goal:")) return "REVIEWING";
  if (inputId.startsWith("joi_result_input:")) return "FINALIZING";
  if (inputId.startsWith("joi_recovery:") || inputId.startsWith("joi_goal_resume:")) return "RECOVERING";
  return "PLANNING";
}

const TURN_SCOPE = `FROM joi_inbox_messages source JOIN joi_turns t ON t.input_id=source.input_id
  LEFT JOIN joi_goal_intents intent ON intent.input_id=source.input_id AND intent.goal_input_id=?
  WHERE (source.input_id=? OR source.goal_input_id=?)
    AND source.workbench_id IS (SELECT workbench_id FROM joi_inbox_messages WHERE input_id=?)
    AND t.workbench_id IS source.workbench_id`;

const TURN_COLUMNS = "t.turn_id,t.input_id,t.status,t.created_at,t.updated_at,t.public_failure_reason_code,intent.kind AS intent_kind";
const outcomeSet = new Set(["DIRECT_ANSWER","TEAM_READY","RESULT_SYNTHESIZED","RESULT_CONTINUE","RESULT_BLOCKED"]);

function projectTurns(db: DatabaseSync, goalId: string, rows: Row[]): JoiGoalTurnProgressDto[] {
  if (rows.length === 0) return [];
  const ids = JSON.stringify(rows.map(row => row.turn_id));
  // Count actual committed records once per bounded page. Work and decision previews reuse
  // the same public text projection as the goal map; private completion text is never selected.
  const facts = db.prepare(`WITH selected AS (SELECT value AS turn_id FROM json_each(?)), root AS
    (SELECT input_id,workbench_id FROM joi_inbox_messages WHERE input_id=?),
    planned AS (SELECT w.planned_by_turn_id AS turn_id,COUNT(*) AS count FROM work_items w JOIN root g ON w.input_id=g.input_id AND w.workbench_id IS g.workbench_id
      WHERE w.planned_by_turn_id IN (SELECT turn_id FROM selected) GROUP BY w.planned_by_turn_id),
    dispatched AS (SELECT p.turn_id,COUNT(*) AS count FROM work_items w JOIN root g ON w.input_id=g.input_id AND w.workbench_id IS g.workbench_id
      JOIN dispatch_attempts a ON a.work_id=w.work_id JOIN dispatch_plans p ON p.dispatch_plan_id=a.dispatch_plan_id
      WHERE p.turn_id IN (SELECT turn_id FROM selected) GROUP BY p.turn_id),
    reads AS (SELECT e.turn_id,COUNT(*) AS count FROM joi_goal_evidence_reads e JOIN root g ON e.goal_input_id=g.input_id
      WHERE e.turn_id IN (SELECT turn_id FROM selected) GROUP BY e.turn_id),
    decisions AS (SELECT d.turn_id,COUNT(*) AS count FROM joi_harness_decisions d JOIN root g ON d.goal_input_id=g.input_id
      WHERE d.turn_id IN (SELECT turn_id FROM selected) GROUP BY d.turn_id),
    directions AS (SELECT d.turn_id,COUNT(*) AS count FROM joi_work_directions d JOIN partner_runs r ON r.run_id=d.run_id
      JOIN work_items w ON w.work_id=r.work_id JOIN root g ON w.input_id=g.input_id AND w.workbench_id IS g.workbench_id
      WHERE d.turn_id IN (SELECT turn_id FROM selected) GROUP BY d.turn_id),
    fog AS (SELECT d.turn_id,COUNT(*) AS count FROM joi_fog_dispositions d JOIN joi_harness_fog f ON f.fog_id=d.fog_id
      JOIN root g ON f.goal_input_id=g.input_id WHERE d.turn_id IN (SELECT turn_id FROM selected) GROUP BY d.turn_id)
    SELECT s.turn_id,COALESCE(p.count,0) AS planned,COALESCE(a.count,0) AS dispatched,COALESCE(e.count,0) AS reads,
      COALESCE(d.count,0) AS decisions,COALESCE(x.count,0) AS directions,COALESCE(fog.count,0) AS fog,
      COALESCE(CASE WHEN final.status='COMPLETED' AND json_valid(final.completion_json) THEN json_extract(final.completion_json,'$.outcome') END, direct.outcome_kind) AS outcome
    FROM selected s LEFT JOIN planned p USING(turn_id) LEFT JOIN dispatched a USING(turn_id) LEFT JOIN reads e USING(turn_id)
    LEFT JOIN decisions d USING(turn_id) LEFT JOIN directions x USING(turn_id) LEFT JOIN fog USING(turn_id)
    LEFT JOIN joi_turn_finalizations final ON final.turn_id=s.turn_id AND final.goal_input_id=(SELECT input_id FROM root)
    LEFT JOIN joi_turn_completions direct ON direct.turn_id=s.turn_id`).all(ids,goalId) as Row[];
  const byTurn = new Map(facts.map(row => [String(row.turn_id),row]));
  const titles = db.prepare(`SELECT title FROM work_items WHERE planned_by_turn_id=? AND input_id=?
    AND workbench_id IS (SELECT workbench_id FROM joi_inbox_messages WHERE input_id=?) ORDER BY created_at,work_id LIMIT 3`);
  const decisions = db.prepare(`SELECT summary FROM joi_harness_decisions WHERE turn_id=? AND goal_input_id=? ORDER BY created_at,decision_id LIMIT 3`);
  const display = (value: unknown) => stripPathRedactions(sanitizeAgentConversationText(typeof value === "string" ? value : "")).slice(0,160);
  return rows.map(turn => {
    const turnId = String(turn.turn_id);
    const row = byTurn.get(turnId);
    const outcome = typeof row?.outcome === "string" && outcomeSet.has(row.outcome) && turn.status === "COMPLETED"
      ? row.outcome as NonNullable<JoiGoalTurnWorkSummaryDto["outcome"]> : undefined;
    return { turnId, stage: stage(String(turn.input_id),turn.intent_kind), status: turn.status as JoiGoalTurnProgressDto["status"],
      startedAt: String(turn.created_at),updatedAt: String(turn.updated_at),
      ...(turn.status === "FAILED" && (turn.public_failure_reason_code === "goal_independent_review_assignment_invalid" || turn.public_failure_reason_code === "goal_requirements_reply_unassigned")
        ? { failureReasonCode:turn.public_failure_reason_code } : {}), summary: {
        plannedWork:Number(row?.planned ?? 0),dispatchAttempts:Number(row?.dispatched ?? 0),evidenceReads:Number(row?.reads ?? 0),
        decisions:Number(row?.decisions ?? 0),directions:Number(row?.directions ?? 0),fogDispositions:Number(row?.fog ?? 0),
        workTitles:titles.all(turnId,goalId,goalId).map(item=>display(item.title)),decisionSummaries:decisions.all(turnId,goalId).map(item=>display(item.summary)),
        ...(outcome===undefined?{}:{outcome}),
      } };
  });
}

export function queryJoiGoalTurns(db: DatabaseSync, goalId: string, page: JoiGoalTurnPage): JoiGoalTurnPageDto | null {
  const limit = page.limit ?? 24;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || (page.cursor !== undefined && (page.cursor.length === 0 || page.cursor.length > 256))) {
    throw new DomainError("goal_turn_page_invalid","JOI turn history paging is invalid.");
  }
  if (db.prepare(`SELECT 1 FROM joi_inbox_messages WHERE input_id=? AND goal_input_id IS NULL AND dismissed_at IS NULL
    AND input_id NOT LIKE 'joi_result_input:%' AND input_id NOT LIKE 'joi_harness_review:%'`).get(goalId) === undefined) return null;
  const scope = [goalId,goalId,goalId,goalId] as const;
  const anchor = page.cursor === undefined ? undefined : db.prepare(`SELECT t.created_at,t.turn_id ${TURN_SCOPE} AND t.turn_id=?`).get(...scope,page.cursor);
  if (page.cursor !== undefined && anchor === undefined) throw new DomainError("goal_turn_page_invalid","JOI turn history paging is invalid.");
  const rows = db.prepare(`SELECT ${TURN_COLUMNS} ${TURN_SCOPE} AND (? IS NULL OR (t.created_at,t.turn_id)<(?,?))
    ORDER BY t.created_at DESC,t.turn_id DESC LIMIT ?`).all(...scope,anchor?.created_at ?? null,anchor?.created_at ?? null,anchor?.turn_id ?? null,limit+1) as Row[];
  const items = projectTurns(db,goalId,rows.slice(0,limit));
  const last = items.at(-1);
  return { items,...(rows.length>limit && last!==undefined?{nextCursor:last.turnId}:{}) };
}

/** The detail reader owns the snapshot. Queries select metadata, never private session messages. */
export function queryJoiGoalProgress(db: DatabaseSync, goalId: string): JoiGoalProgressDto {
  const goal = db.prepare(`SELECT i.status,i.created_at,i.updated_at,i.canceled_at,i.failed_at,
    i.clarification_reason_code,i.reopened_at,gate.status AS gate_status,gate.updated_at AS gate_updated_at,
    m.status AS map_status,m.updated_at AS map_updated_at,m.reviewed_revision,
    rs.revision AS result_revision,o.disposition AS outcome_disposition,o.updated_at AS outcome_updated_at,
    CASE WHEN o.result_revision=rs.revision AND rs.revision>0
      AND o.completed_at>=COALESCE(i.reopened_at,i.created_at) THEN 1 ELSE 0 END AS outcome_current,
    CASE WHEN synth.status='CONSUMED' AND synth.failed_at IS NOT NULL AND synth.result_revision=rs.revision
      AND ${goalRequirementsCurrentSql("i.input_id", "synth.requirements_revision")} THEN 1 ELSE 0 END AS synthesis_stopped,
    ${coverageSynthesisSql("synth.input_id")} AS synthesis_coverage
    FROM joi_inbox_messages i JOIN joi_harness_maps m ON m.goal_input_id=i.input_id
    LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id=i.input_id
    LEFT JOIN joi_goal_result_sets rs ON rs.original_input_id=i.input_id
    LEFT JOIN joi_inbox_messages synth ON synth.input_id=rs.synthetic_input_id
    LEFT JOIN joi_current_goal_outcomes o ON o.input_id=i.input_id
    WHERE i.input_id=?`).get(goalId) as Row;
  const recent = db.prepare(`SELECT ${TURN_COLUMNS} ${TURN_SCOPE}
    ORDER BY CASE WHEN t.status IN ('PENDING','RUNNING','WAITING') THEN 0 ELSE 1 END,
      t.created_at DESC,t.turn_id DESC LIMIT 12`).all(goalId, goalId, goalId,goalId) as Row[];
  const counts = db.prepare(`SELECT COUNT(*) AS turns,MAX(t.updated_at) AS updated_at,
    COALESCE(SUM(CASE WHEN intent.kind='REVIEW' OR source.input_id LIKE 'joi_harness_review:goal:%' THEN 1 ELSE 0 END),0) AS reviews
    ${TURN_SCOPE}`).get(goalId, goalId, goalId,goalId) as Row;
  const pending = db.prepare(`SELECT input_id,created_at,updated_at FROM joi_inbox_messages
    WHERE (input_id=? OR goal_input_id=?) AND status='PENDING' AND canceled_at IS NULL
      AND dismissed_at IS NULL AND failed_at IS NULL
      AND workbench_id IS (SELECT workbench_id FROM joi_inbox_messages WHERE input_id=?)
    ORDER BY created_at,input_id LIMIT 1`).get(goalId, goalId, goalId) as Row | undefined;
  const work = db.prepare(`SELECT COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN status IN ('PLANNED','READY','RUNNING','WAITING') THEN 1 ELSE 0 END),0) AS active,
    COALESCE(SUM(CASE WHEN status='COMPLETED' THEN 1 ELSE 0 END),0) AS completed,
    COALESCE(SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END),0) AS failed,MAX(updated_at) AS updated_at,
    MAX(CASE WHEN status='FAILED' THEN updated_at END) AS failed_updated_at,
    COALESCE(SUM(CASE WHEN status='FAILED'
      AND ${unresolvedWorkFailureSql("w.work_id", "w.input_id")}
      AND ${workRecoveryHighWaterSql("w.work_id", "w.input_id")}<2 THEN 1 ELSE 0 END),0) AS recoverable
    FROM work_items w WHERE input_id=? AND workbench_id IS
      (SELECT workbench_id FROM joi_inbox_messages WHERE input_id=?)`).get(goalId, goalId) as Row;
  const recentTurns = projectTurns(db,goalId,recent);
  const live = recentTurns.find((turn) => LIVE.has(turn.status));
  const active = Number(work.active);
  const supervised = db.prepare(`SELECT w.work_id,s.state FROM work_items w
    JOIN dispatch_attempts a ON a.work_id=w.work_id JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN partner_run_quarantines q ON q.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id
    WHERE w.input_id=? AND w.workbench_id IS (SELECT workbench_id FROM joi_inbox_messages WHERE input_id=?)
      AND (r.status='RUNNING' AND w.status NOT IN ('COMPLETED','FAILED','CANCELED') OR q.dispatch_attempt_id IS NOT NULL)
      AND (s.state IN ('STOPPING','STOP_UNCONFIRMED') OR ? > 0)
    ORDER BY CASE s.state WHEN 'STOP_UNCONFIRMED' THEN 0 WHEN 'STOPPING' THEN 1 ELSE 2 END,w.created_at,w.work_id LIMIT 1`)
    .get(goalId,goalId,typeof work.failed_updated_at === "string" && work.failed_updated_at > String(goal.outcome_updated_at ?? "") ? 1 : 0) as Row | undefined;
  const recoveryBlock: JoiGoalProgressDto["recoveryBlock"] = supervised === undefined ? undefined : {
    workId: String(supervised.work_id), reason: supervised.state === "STOPPING" || supervised.state === "STOP_UNCONFIRMED" ? supervised.state : "ACTIVE_WORK",
  };
  const currentOutcome = goal.outcome_current === 1;
  const blocked = currentOutcome && goal.outcome_disposition === "BLOCKED";
  const complete = goal.map_status === "CLEARED" && active === 0 && pending === undefined
    && (currentOutcome && ["COMPLETED", "ACCEPTED_WITH_GAPS", "CONTINUE"].includes(String(goal.outcome_disposition))
      || Number(work.total) === 0 && Number(goal.result_revision ?? 0) === 0 && goal.status === "CONSUMED");
  let state: JoiGoalProgressDto["state"];
  if (goal.canceled_at !== null) state = "CANCELED";
  else if (goal.failed_at !== null) state = "FAILED";
  else if (goal.gate_status === "WAITING_INPUT" || goal.clarification_reason_code !== null) state = "WAITING_USER";
  else if (complete) state = "COMPLETED";
  else if (recoveryBlock !== undefined && recoveryBlock.reason !== "ACTIVE_WORK") state = "RECOVERING";
  else if (live?.status === "RUNNING") state = "RUNNING";
  else if (live?.status === "PENDING" || pending !== undefined) state = "QUEUED";
  else if (active > 0) state = "WAITING_PARTNERS";
  else if (blocked) state = goal.map_status === "ACTIVE" && Number(work.recoverable) > 0 ? "RECOVERING" : "FAILED";
  else if (goal.synthesis_stopped === 1 && (!currentOutcome ||
    (goal.synthesis_coverage === 1 && goal.map_status === "ACTIVE" && goal.outcome_disposition === "COMPLETED"))) state = "FAILED";
  else if (recentTurns[0]?.stage === "PLANNING" && ["FAILED","ABORTED"].includes(recentTurns[0].status)
    && recentTurns[0].startedAt >= String(goal.reopened_at ?? goal.created_at)) state = "FAILED";
  else state = "IDLE";
  const now = new Date().toISOString();
  const lifecycle = queryActiveGoalLifecycle(db,goalId,now);
  if (lifecycle !== undefined) state=lifecycle.progressState;
  const currentStage = lifecycle?.stage ?? (["COMPLETED", "FAILED", "CANCELED"].includes(state) ? undefined
    : live?.stage ?? (pending === undefined ? undefined : stage(String(pending.input_id))));
  const timestamps = [goal.updated_at, goal.map_updated_at, goal.gate_updated_at, goal.outcome_updated_at,
    goal.canceled_at, goal.failed_at, work.updated_at, counts.updated_at, pending?.updated_at]
    .filter((value): value is string => typeof value === "string").sort();
  const waiting = active === 0 ? [] : db.prepare(`SELECT w.work_id FROM work_items w
    JOIN dispatch_attempts a ON a.rowid=(SELECT MAX(latest.rowid) FROM dispatch_attempts latest WHERE latest.work_id=w.work_id)
    JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
    WHERE w.input_id=? AND w.status IN ('PLANNED','READY','RUNNING','WAITING')
      AND e.phase IN ('READ_QUEUED','WRITE_QUEUED') AND e.wait_reason IN ('WORKSPACE_READ','WORKSPACE_WRITE')
    ORDER BY e.updated_at,w.work_id LIMIT 21`).all(goalId);
  const workspaceWaits = Array.from(queryWorkspaceWaits(db, waiting.slice(0,20).map(row => String(row.work_id)), now), ([workId, wait]) => ({ workId, ...wait }));
  return {
    ...(lifecycle === undefined ? {} : { lifecycle: goalLifecycleDto(lifecycle) }),
    ...(recoveryBlock === undefined ? {} : { recoveryBlock }),
    workspaceWaits,
    workspaceWaitsComplete: waiting.length <= 20,
    state, ...(currentStage === undefined ? {} : { stage: currentStage }),
    startedAt: String(goal.created_at), updatedAt: timestamps.at(-1) ?? String(goal.updated_at),
    turnCount: Number(counts.turns), reviewCount: Number(counts.reviews),
    work: { active, completed: Number(work.completed), failed: Number(work.failed), total: Number(work.total) }, recentTurns,
  };
}
