/* SQLite is synchronous by design; this adapter keeps the async port shape. */
/* eslint-disable @typescript-eslint/require-await */
import type { DatabaseSync } from "node:sqlite";

import type { SseEvent } from "../../application/ports/runtime-store.js";
import type { RecordedWorkResult, WorkResultRepository, WorkVerificationProjection } from "../../application/ports/work-results.js";
import type { WorkResult } from "../../domain/work/work-result.js";
import { cascadeDependencyCancellation, reconnectInterruptedDependencies } from "./sqlite-work-dependency-cascade.js";
import { enqueueGoalQuestionInTransaction } from "./sqlite-joi-inbox-repository.js";
import type { UserQuestionPrompt } from "../../../shared/user-questions.js";
import { enqueueHistoricalMemory } from "./sqlite-historical-memory-store.js";
import { isInterruptedPartnerRunFailure, type PartnerRunFailure } from "../../application/partners/partner-run-failure.js";

interface TransactionalDatabase {
  transaction<T>(operation: (database: DatabaseSync) => T): T;
}

const MANAGED_BODY_THRESHOLD_BYTES = 2_000_000;

function workStatus(status: WorkResult["status"]): "COMPLETED" | "FAILED" | "WAITING" {
  if (status === "COMPLETED") return "COMPLETED";
  if (status === "FAILED" || status === "UNKNOWN") return "FAILED";
  return "WAITING";
}

export class SqliteWorkResultRepository implements WorkResultRepository {
  constructor(private readonly database: TransactionalDatabase) {}

  async record(result: WorkResult, question?: UserQuestionPrompt, failure?: PartnerRunFailure): Promise<RecordedWorkResult> {
    return this.database.transaction((connection) => {
      const current = connection.prepare("SELECT status, input_id FROM work_items WHERE work_id = ? AND workbench_id = ?")
        .get(result.workId, result.workbenchId) as { status?: unknown; input_id?: unknown } | undefined;
      if (typeof current?.status !== "string") throw new Error("work_result_work_not_found");
      const isLate = current.status === "CANCELED";
      const authoritativeTerminal = connection.prepare(`SELECT 1 FROM work_results
        WHERE run_id = ? AND is_authoritative = 1 AND status IN ('COMPLETED', 'FAILED', 'UNKNOWN') LIMIT 1`)
        .get(result.runId);
      const isAuthoritative = authoritativeTerminal === undefined;
      if (isAuthoritative && !isLate && result.status === "WAITING_INPUT" && question !== undefined && typeof current.input_id === "string") {
        enqueueGoalQuestionInTransaction(connection, { inputId: current.input_id, prompt: question.question, question,
          action: { actionId: `joi_action:question:${result.runId}`, runId: result.runId, workId: result.workId } }, result.createdAt);
      }
      const bodySize = Buffer.byteLength(result.body, "utf8");
      const managedBody = bodySize > MANAGED_BODY_THRESHOLD_BYTES;
      const bodyRef = `${managedBody ? "work_result_artifact" : "work_result_body"}:${result.resultId}`;
      const artifacts = managedBody ? [...result.artifacts, {
        artifactRef: bodyRef,
        mimeType: "text/plain; charset=utf-8",
        name: "partner-result.txt",
        size: bodySize,
      }] : result.artifacts;
      connection.prepare("INSERT INTO work_result_bodies (body_ref, body, created_at) VALUES (?, ?, ?)")
        .run(bodyRef, result.body, result.createdAt);
      if (isAuthoritative) connection.prepare("UPDATE work_results SET is_authoritative = 0 WHERE run_id = ?")
        .run(result.runId);
      connection.prepare(`INSERT INTO work_results
        (result_id, run_id, action_id, workbench_id, work_id, partner_revision_id, instance_id, status,
         summary, body_ref, artifacts_json, is_late, is_authoritative, created_at, handoff_json, handoff_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        result.resultId, result.runId, result.actionId, result.workbenchId, result.workId, result.partnerRevisionId,
        result.instanceId ?? null, result.status, result.summary, bodyRef, JSON.stringify(artifacts), isLate ? 1 : 0,
        isAuthoritative ? 1 : 0, result.createdAt, result.handoff === undefined ? null : JSON.stringify(result.handoff), result.handoffStatus ?? (result.handoff === undefined ? "MISSING" : "PROVIDED"),
      );
      connection.prepare(`INSERT INTO work_result_verifications
        (result_id, status, reason_code, created_at) VALUES (?, ?, ?, ?)`)
        .run(result.resultId, result.verification.status, result.verification.reasonCode ?? null, result.createdAt);
      if (failure!==undefined) connection.prepare(`INSERT INTO work_result_failure_facts
        (result_id,phase,reason_code,retryable,side_effect_state,route_limit_learned) VALUES (?,?,?,?,?,?)`)
        .run(result.resultId,failure.phase,/^[A-Za-z0-9_.:-]{1,120}$/u.test(failure.reasonCode) ? failure.reasonCode : "partner_run_failed",
          failure.retryable ? 1 : 0,failure.sideEffectState,failure.routeLimitLearned===true ? 1 : 0);
      let cascadedWorkIds: string[] | undefined;
      if (isAuthoritative) {
        connection.prepare("UPDATE partner_runs SET status = ?, updated_at = ? WHERE run_id = ?").run(result.status, result.createdAt, result.runId);
        connection.prepare("UPDATE dispatch_attempts SET status = ?, updated_at = ? WHERE action_id = ?")
          .run(result.status, result.createdAt, result.actionId);
        if (!isLate) {
          const nextStatus = workStatus(result.status);
          connection.prepare("UPDATE work_items SET status = ?, updated_at = ? WHERE work_id = ?")
            .run(nextStatus, result.createdAt, result.workId);
          if (nextStatus !== "WAITING" && typeof current.input_id === "string") {
            connection.prepare(`UPDATE joi_goal_liveness SET last_business_progress_at=MAX(COALESCE(last_business_progress_at,?),?)
              WHERE goal_input_id=?`).run(result.createdAt,result.createdAt,current.input_id);
          }
          if (nextStatus === "FAILED" && !isInterruptedPartnerRunFailure(failure)) {
            const cascaded = cascadeDependencyCancellation(connection, {
              cancelReason: "dependency_failed",
              now: result.createdAt,
              workId: result.workId,
            });
            if (cascaded.length > 0) cascadedWorkIds = cascaded;
          }
          if (nextStatus === "COMPLETED" && result.verification.status === "PASSED") reconnectInterruptedDependencies(connection,result.workId,result.actionId);
        }
      }
      const active = connection.prepare(`SELECT work_id AS workId, title, status FROM work_items
        WHERE workbench_id = ? AND status IN ('PLANNED', 'READY', 'RUNNING', 'WAITING') ORDER BY created_at, work_id`).all(result.workbenchId);
      const recent = connection.prepare(`SELECT result_id AS resultId, work_id AS workId, status, summary FROM work_results
        WHERE workbench_id = ? AND is_authoritative = 1 ORDER BY created_at DESC, result_id DESC LIMIT 10`).all(result.workbenchId);
      connection.prepare(`INSERT INTO workbench_task_projections (workbench_id, active_work_json, recent_results_json, updated_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(workbench_id) DO UPDATE SET active_work_json = excluded.active_work_json,
          recent_results_json = excluded.recent_results_json, updated_at = excluded.updated_at`).run(
        result.workbenchId, JSON.stringify(active), JSON.stringify(recent), result.createdAt,
      );
      const eventId = `partner_result:${result.runId}:${result.status}`;
      if (isAuthoritative) connection.prepare(`INSERT OR IGNORE INTO partner_result_events
          (event_id, run_id, workbench_id, work_id, partner_revision_id, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(eventId, result.runId, result.workbenchId, result.workId, result.partnerRevisionId, result.status, result.createdAt);
      if (isAuthoritative && !isLate && result.status === "COMPLETED") enqueueHistoricalMemory(connection,{ workbenchId: result.workbenchId,kind: "partner",subjectId: result.resultId,now: result.createdAt });
      const payload = {
        workbenchId: result.workbenchId,
        isAuthoritative,
        isLate,
        resultId: result.resultId,
        status: result.status,
        summary: result.summary,
        workId: result.workId,
      };
      // SSE projection frozen (ADR 0009); the event shape is retained for port compatibility.
      const event: SseEvent = {
        createdAt: result.createdAt,
        entityId: result.resultId,
        payload,
        sequence: 0,
        type: "work.result.recorded",
      };
      return {
        ...(cascadedWorkIds === undefined ? {} : { cascadedWorkIds }),
        event,
        isAuthoritative,
        result: { ...result, artifacts, isLate },
      };
    });
  }

  async readVerification(resultId: string): Promise<WorkVerificationProjection | null> {
    const row = this.database.transaction((connection) => connection.prepare(
      "SELECT status, reason_code FROM work_result_verifications WHERE result_id = ?",
    ).get(resultId)) as { reason_code?: unknown; status?: unknown } | undefined;
    if (typeof row?.status !== "string") return null;
    return {
      ...(typeof row.reason_code === "string" ? { reasonCode: row.reason_code } : {}),
      status: row.status as WorkVerificationProjection["status"],
    };
  }

  async readBody(input: { workbenchId: string; limit: number; offset: number; resultId: string }): Promise<{ body: string; total: number } | null> {
    const row = this.database.transaction((connection) => connection.prepare(`SELECT substr(b.body, ? + 1, ?) AS chunk,
      length(b.body) AS total FROM work_results r JOIN work_result_bodies b ON b.body_ref = r.body_ref
      WHERE r.result_id = ? AND r.workbench_id = ?`).get(input.offset, input.limit, input.resultId, input.workbenchId)) as {
        chunk?: unknown; total?: unknown;
      } | undefined;
    if (typeof row?.chunk !== "string" || typeof row.total !== "number") return null;
    // SQL bounds reads in codepoints; the transport page also fits the UTF-16 character budget.
    const bounded = row.chunk.slice(0, input.limit);
    const body = /[\uD800-\uDBFF]$/u.test(bounded) ? bounded.slice(0, -1) : bounded;
    return { body, total: row.total };
  }
}
