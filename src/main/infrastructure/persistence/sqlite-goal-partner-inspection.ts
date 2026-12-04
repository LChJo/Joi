import type { DatabaseSync } from "node:sqlite";
import type { GoalPartnerInspectionQuery } from "../../application/ports/goal-liveness.js";
import type { JoiGoalInspectionPageDto, JoiGoalPartnerInspectionDto } from "../../../shared/joi.js";
import { DomainError } from "../../domain/errors.js";
import { reduceGoalLifecycle } from "../../domain/work/goal-lifecycle.js";
import { goalLifecycleDto, loadGoalCheckCandidate } from "./sqlite-goal-lifecycle.js";
import { queryWorkspaceWaits } from "./sqlite-workspace-waits.js";

const str=(value: unknown): string | undefined => typeof value==='string' ? value : undefined;

export function queryGoalPartnerInspection(db: DatabaseSync, input: GoalPartnerInspectionQuery, now: string): JoiGoalInspectionPageDto {
  const scope=db.prepare("SELECT 1 FROM joi_inbox_messages WHERE input_id=? AND workbench_id=? AND goal_input_id IS NULL").get(input.goalInputId,input.workbenchId);
  if (scope===undefined) throw new DomainError("goal_inspection_scope_invalid", "This goal is unavailable in this Workbench.");
  const candidate=loadGoalCheckCandidate(db,input.goalInputId,now);
  if (candidate===undefined) throw new DomainError("goal_inspection_scope_invalid", "This goal is unavailable.");
  const limit=input.limit ?? 20, mode=input.mode ?? "WORK";
  if (!Number.isSafeInteger(limit) || limit<1 || limit>50 || !["WORK","DEPENDENCIES"].includes(mode) || mode==='DEPENDENCIES' && input.workId===undefined) {
    throw new DomainError("goal_inspection_query_invalid", "Inspection filters are invalid.");
  }
  const binding=JSON.stringify([input.goalInputId,input.workbenchId,mode,input.workId ?? null,candidate.epoch]);
  let after: string | undefined;
  if (input.cursor!==undefined) {
    let cursor: { binding?: unknown; version?: unknown; after?: unknown } | undefined;
    try { cursor=JSON.parse(Buffer.from(input.cursor.replace(/^gi1:/u,''),'base64url').toString('utf8')) as typeof cursor; } catch { /* Invalid and foreign cursors share a scoped refusal. */ }
    if (!input.cursor.startsWith('gi1:') || cursor?.binding!==binding || cursor.version!==candidate.factSignature || typeof cursor.after!=='string') {
      throw new DomainError("goal_inspection_cursor_stale", "Read the current inspection page before continuing.");
    }
    after=cursor.after;
  }
  const page: JoiGoalInspectionPageDto={ version: 1,observedAt: now,snapshotVersion: candidate.factSignature,epoch: candidate.epoch,
    lifecycle: goalLifecycleDto(reduceGoalLifecycle(candidate.facts)),items: [],capacity: { state: "UNAVAILABLE" } };
  const next=(id: string) => `gi1:${Buffer.from(JSON.stringify({ binding,version: candidate.factSignature,after: id })).toString('base64url')}`;
  if (mode==='DEPENDENCIES') {
    if (db.prepare("SELECT 1 FROM work_items WHERE work_id=? AND input_id=? AND workbench_id=?").get(input.workId ?? null,input.goalInputId,input.workbenchId)===undefined) {
      throw new DomainError("goal_inspection_scope_invalid", "This Work is unavailable in this goal.");
    }
    const dependencies=db.prepare(`SELECT dependency.work_id,dependency.status FROM work_dependencies d
      JOIN work_items dependency ON dependency.work_id=d.depends_on_work_id
      WHERE d.work_id=? AND dependency.input_id=? AND dependency.workbench_id=? AND dependency.work_id>?
      ORDER BY dependency.work_id LIMIT ?`).all(input.workId ?? null,input.goalInputId,input.workbenchId,after ?? '',limit+1);
    page.dependencies=dependencies.slice(0,limit).map(row => ({ workId: String(row.work_id),status: String(row.status) }));
    if (dependencies.length>limit) page.nextCursor=next(String(dependencies[limit-1]?.work_id));
    return page;
  }
  const rows=db.prepare(`SELECT w.work_id,w.status,w.access_mode,a.dispatch_attempt_id,a.partner_revision_id,revision.partner_id,
      r.run_id,r.status AS run_status,r.created_at AS started_at,r.heartbeat_at,e.phase,e.wait_reason,e.generation,
      s.state,s.last_progress_at,s.last_activity_at,s.output_bytes,s.tool_name,s.tool_started_at,s.stop_requested_at,s.reason_code,
      EXISTS(SELECT 1 FROM partner_run_quarantines q WHERE q.dispatch_attempt_id=a.dispatch_attempt_id) AS quarantined,
      result.result_id,v.status AS verification_status,json_array_length(result.artifacts_json) AS artifacts,
      f.phase AS failure_phase,f.reason_code AS failure_reason,f.retryable,f.side_effect_state,f.route_limit_learned,
      recovery.source_work_id,recovery.attempt_no
    FROM work_items w LEFT JOIN dispatch_attempts a ON a.rowid=(SELECT MAX(chosen.rowid) FROM dispatch_attempts chosen WHERE chosen.work_id=w.work_id)
    LEFT JOIN partner_revisions revision ON revision.partner_revision_id=a.partner_revision_id
    LEFT JOIN partner_runs r ON r.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN partner_run_supervision s ON s.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN work_results result ON result.rowid=(SELECT MAX(saved.rowid) FROM work_results saved WHERE saved.run_id=r.run_id AND saved.is_authoritative=1)
    LEFT JOIN work_result_verifications v ON v.result_id=result.result_id
    LEFT JOIN work_result_failure_facts f ON f.result_id=result.result_id
    LEFT JOIN work_recovery_attempts recovery ON recovery.replacement_work_id=w.work_id
    WHERE w.input_id=? AND w.workbench_id=? AND w.work_id>? AND (? IS NULL OR w.work_id=?)
    ORDER BY w.work_id LIMIT ?`).all(input.goalInputId,input.workbenchId,after ?? '',input.workId ?? null,input.workId ?? null,limit+1);
  const visible = rows.slice(0,limit);
  const waits = queryWorkspaceWaits(db, visible.filter(row => row.phase === 'READ_QUEUED' || row.phase === 'WRITE_QUEUED').map(row => String(row.work_id)), now);
  page.items=visible.map(row => {
    const item: JoiGoalPartnerInspectionDto={ workId: String(row.work_id),status: String(row.status),accessMode: String(row.access_mode),
      supervisionAvailable: typeof row.state==='string',quarantined: row.quarantined===1,dependencies: { total: 0,completed: 0,failed: 0,waiting: 0 } };
    for (const [field,column] of [['attemptId','dispatch_attempt_id'],['partnerRevisionId','partner_revision_id'],['partnerId','partner_id'],['runId','run_id'],['runStatus','run_status'],
      ['startedAt','started_at'],['ownerHeartbeatAt','heartbeat_at']] as const) if (str(row[column])!==undefined) item[field]=String(row[column]);
    if (str(row.phase)!==undefined) item.executionPhase=row.phase as JoiGoalPartnerInspectionDto['executionPhase'] & string;
    if (str(row.wait_reason)!==undefined) item.waitReason=row.wait_reason as JoiGoalPartnerInspectionDto['waitReason'] & string;
    const workspaceWait = waits.get(item.workId);
    if (workspaceWait !== undefined) item.workspaceWait = workspaceWait;
    if (typeof row.generation==='number') item.generation=row.generation;
    if (typeof row.state==='string') item.supervision={ state: row.state as NonNullable<JoiGoalPartnerInspectionDto['supervision']>['state'],
      lastProgressAt: String(row.last_progress_at),lastActivityAt: String(row.last_activity_at),outputBytes: Number(row.output_bytes),
      ...(str(row.tool_name)===undefined ? {} : { toolName: String(row.tool_name) }),
      ...(str(row.tool_started_at)===undefined ? {} : { toolStartedAt: String(row.tool_started_at) }),
      ...(str(row.stop_requested_at)===undefined ? {} : { stopRequestedAt: String(row.stop_requested_at) }),
      ...(str(row.reason_code)===undefined ? {} : { reasonCode: String(row.reason_code) }) };
    if (str(row.failure_phase)!==undefined) item.failure={ phase: String(row.failure_phase),reasonCode: String(row.failure_reason),retryable: row.retryable===1,
      sideEffectState: row.side_effect_state as 'NONE' | 'OBSERVED' | 'UNKNOWN',routeLimitLearned: row.route_limit_learned===1 };
    if (str(row.result_id)!==undefined && str(row.verification_status)!==undefined) item.verification={ resultId: String(row.result_id),
      status: row.verification_status as NonNullable<JoiGoalPartnerInspectionDto['verification']>['status'],artifactCount: Number(row.artifacts ?? 0) };
    if (str(row.source_work_id)!==undefined) item.recovery={ sourceWorkId: String(row.source_work_id),ordinal: Number(row.attempt_no) };
    const dependencies=db.prepare(`SELECT COUNT(*) AS total,COALESCE(SUM(w.status='COMPLETED'),0) AS completed,
      COALESCE(SUM(w.status IN ('FAILED','CANCELED')),0) AS failed FROM work_dependencies d JOIN work_items w ON w.work_id=d.depends_on_work_id
      WHERE d.work_id=? AND w.input_id=? AND w.workbench_id=?`).get(item.workId,input.goalInputId,input.workbenchId);
    item.dependencies={ total: Number(dependencies?.total ?? 0),completed: Number(dependencies?.completed ?? 0),failed: Number(dependencies?.failed ?? 0),
      waiting: Number(dependencies?.total ?? 0)-Number(dependencies?.completed ?? 0)-Number(dependencies?.failed ?? 0) };
    return item;
  });
  if (rows.length>limit) page.nextCursor=next(String(rows[limit-1]?.work_id));
  return page;
}
