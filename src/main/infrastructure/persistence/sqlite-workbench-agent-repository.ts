/* SQLite is synchronous by design; this adapter keeps the async port shape. */
/* eslint-disable @typescript-eslint/require-await */
import { messageImagePath, type MessageImageRequest } from "../../../shared/message-images.js";
import { missingMessageImage, readMessageImage } from "../workspace/message-image.js";
import { Buffer } from "node:buffer";
import { realpath, stat } from "node:fs/promises";
import { gitEnvironmentObservation } from "../../application/partners/tool-trace-presentation.js";
import type { DatabaseSync } from "node:sqlite";
import path from "node:path";

import type { AgentConversationEntryDto, AgentConversationMessagesDto, AgentConversationPageDto, WorkbenchAgentCardDto, WorkbenchAgentStatusDto, WorkbenchArtifactDto, WorkbenchToolTraceDto } from "../../../shared/joi.js";
import { GOAL_RECENT_AGENT_LIMIT } from "../../../shared/joi.js";
import type { WorkbenchAgentConversationQuery, WorkbenchAgentListQuery, WorkbenchAgentRepository, WorkbenchToolTraceInput, WorkbenchToolTraceRevealInput } from "../../application/ports/workbench-agents.js";
import type { ResolvedWorkbenchArtifact, WorkbenchArtifactResolutionInput } from "../../application/ports/workbench-artifacts.js";
import type { NormalizedAgentConversationEntry } from "../../application/partners/agent-conversation-presentation.js";
import { readableWorkAssignment } from "../../application/partners/work-assignment-presentation.js";
import { sanitizeAgentConversationText, stripPathRedactions } from "../../application/partners/agent-conversation-presentation.js";
import { TOOL_TRACE_MAX_BODY_CHARS } from "../../application/partners/tool-trace-presentation.js";
import { DomainError } from "../../domain/errors.js";
import { workspaceArtifactDirectory, workspaceArtifactReference, workspaceArtifactRelativePath } from "../../domain/work/workspace-artifact-reference.js";
import { mapStoredEngine } from "./partner-engine-storage.js";

interface TransactionalDatabase { transaction<T>(operation: (database: DatabaseSync) => T): T }
type Row = Record<string, unknown>;

interface StoredConversationArtifact {
  artifactRef?: string;
  mimeType: string;
  name: string;
  size: number;
}

function storedArtifact(value: unknown): StoredConversationArtifact | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (typeof parsed.mimeType !== "string" || typeof parsed.name !== "string" || typeof parsed.size !== "number") return undefined;
    return {
      ...(typeof parsed.artifactRef === "string" ? { artifactRef: parsed.artifactRef } : {}),
      mimeType: parsed.mimeType,
      name: parsed.name,
      size: parsed.size,
    };
  } catch {
    return undefined;
  }
}

function publicArtifact(artifact: StoredConversationArtifact, artifactId: string): WorkbenchArtifactDto {
  const relativePath = workspaceArtifactRelativePath(artifact.artifactRef);
  const isDirectory = artifact.mimeType === "inode/directory";
  const directory = relativePath === undefined ? undefined : isDirectory ? relativePath : workspaceArtifactDirectory(relativePath);
  return {
    ...(relativePath === undefined ? {} : { artifactId }),
    ...(directory === undefined ? {} : { directory }),
    kind: isDirectory ? "DIRECTORY" : "FILE",
    mimeType: artifact.mimeType,
    name: artifact.name,
    size: artifact.size,
  };
}

function required(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error("workbench_agent_record_invalid");
  return value;
}

function mapStatus(row: Row): WorkbenchAgentStatusDto {
  if (row.goal_execution_status === "CANCELED") return "CANCELED";
  if (row.question_continuation === "QUEUED") return "WAITING";
  if (row.question_continuation === "CONTINUED") return "COMPLETED";
  if (row.execution_phase === "WRITE_QUEUED") return "WAITING";
  if (row.goal_execution_status === "RUNNING") return "RUNNING";
  if (row.goal_execution_status === "WAITING_INPUT" || row.goal_execution_status === "WAITING_AUTH") return "WAITING";
  if (row.goal_execution_status === "COMPLETED") return "COMPLETED";
  if (row.goal_execution_status === "FAILED") return "FAILED";
  if (row.goal_execution_status === "UNKNOWN") return "UNKNOWN";
  if (row.backing_kind === "LOCAL_INSTANCE") {
    if (row.execution_status === "RUNNING") return "RUNNING";
    if (row.execution_status === "WAITING_INPUT" || row.execution_status === "WAITING_AUTH") return "WAITING";
    if (row.runtime_status === "BUSY") return "RUNNING";
    if (row.runtime_status === "IDLE") return "IDLE";
    const reason = typeof row.disposal_reason === "string" ? row.disposal_reason : "";
    if (reason.includes("failed") || reason === "crash") return "FAILED";
    if (reason.includes("cancel")) return "CANCELED";
    return "COMPLETED";
  }
  if (row.runtime_status === "RUNNING") return "RUNNING";
  if (row.runtime_status === "WAITING_INPUT" || row.runtime_status === "WAITING_AUTH") return "WAITING";
  if (row.runtime_status === "COMPLETED") return "COMPLETED";
  if (row.runtime_status === "FAILED") return "FAILED";
  return "UNKNOWN";
}

function terminal(status: WorkbenchAgentStatusDto): boolean {
  return ["COMPLETED", "FAILED", "CANCELED", "UNKNOWN"].includes(status);
}

function modelLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return stripPathRedactions(sanitizeAgentConversationText(value)).replace(/\s+/gu, " ").slice(0, 160) || undefined;
}

function mapCard(row: Row): WorkbenchAgentCardDto {
  const status = mapStatus(row);
  const engine = row.backing_kind === "A2A_RUN" ? "pi-core" : mapStoredEngine(row.engine, row.cli_protocol);
  const modelSourceName = modelLabel(row.model_source_name);
  const modelId = modelLabel(row.model_id);
  return {
    ...(typeof row.supervision_json === "string" ? { supervision: JSON.parse(row.supervision_json) as WorkbenchAgentCardDto["supervision"] & object } : {}),
    ...(row.question_continuation === "QUEUED" || row.question_continuation === "CONTINUED" ? { questionContinuation: row.question_continuation } : {}),
    ...(status === "FAILED" && row.incomplete_result === 1 ? { resultAssessment: "INSUFFICIENT" as const } : {}),
    ...(typeof row.execution_phase === "string" ? { executionPhase: row.execution_phase as WorkbenchAgentCardDto["executionPhase"] & string } : {}),
    ...(typeof row.wait_reason === "string" ? { waitReason: row.wait_reason as WorkbenchAgentCardDto["waitReason"] & string } : {}),
    agentId: required(row, "agent_id"),
    workbenchId: required(row, "workbench_id"),
    canDelete: row.session_policy === "EPHEMERAL" && terminal(status),
    createdAt: required(row, "created_at"),
    engine,
    lastActivityAt: required(row, "last_activity_at"),
    ...(modelSourceName === undefined ? {} : { modelSourceName }),
    ...(modelId === undefined ? {} : { modelId }),
    partnerId: required(row, "partner_id"),
    partnerName: required(row, "partner_name"),
    sessionPolicy: required(row, "session_policy") as WorkbenchAgentCardDto["sessionPolicy"],
    status,
    transport: row.backing_kind === "A2A_RUN" ? "A2A" : "LOCAL",
  };
}

function encodeCursor(offset: number): string {
  return Buffer.from(String(offset), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const parsed = Number(Buffer.from(cursor, "base64url").toString("utf8"));
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new DomainError("workbench_agent_cursor_invalid", "Agent cursor is invalid.");
  return parsed;
}

interface AgentPagePosition {
  offset?: number;
  before?: [string, string];
}

function agentPagePosition(input: WorkbenchAgentListQuery): AgentPagePosition {
  if (input.cursor === undefined) return {};
  const decoded = Buffer.from(input.cursor, "base64url").toString("utf8");
  if (!decoded.startsWith("[")) return { offset: decodeCursor(input.cursor) };
  try {
    const value: unknown = JSON.parse(decoded);
    if (Array.isArray(value) && value.length === 4 && value[0] === input.workbenchId && value[1] === (input.goalId ?? null)
      && typeof value[2] === "string" && typeof value[3] === "string") return { before: [value[2], value[3]] };
  } catch { /* The cursor must carry a complete boundary for this list. */ }
  throw new DomainError("workbench_agent_cursor_invalid", "Agent cursor is invalid.");
}

function historyBoundary(cursor: string | undefined): [number, string] | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(value) && value.length === 2 && Number.isSafeInteger(value[0]) && value[0] >= 0 && typeof value[1] === "string") return value as [number, string];
  } catch { /* reject malformed or legacy cursors in history mode */ }
  throw new DomainError("workbench_agent_cursor_invalid", "Agent cursor is invalid.");
}

function cardSelect(goalScoped: boolean, paged = false): string {
  return `SELECT s.agent_id, s.workbench_id, s.partner_id, s.backing_kind, s.backing_id,
  s.session_policy, s.created_at, r.display_name AS partner_name,
  ${paged ? "s.activity_at," : ""}
  ${goalScoped ? `CASE WHEN model_observation.source_id IS NOT NULL AND model_observation.source_id IS NOT model_usage.source_id
      THEN model_observation.model_id ELSE COALESCE(model_observation.model_id, model_usage.model_id) END AS model_id,
    CASE WHEN model_observation.source_id IS NOT NULL AND model_observation.source_id IS NOT model_usage.source_id
      THEN model_observation.source_name ELSE COALESCE(model_usage.source_name, model_observation.source_name) END AS model_source_name,` : ""}
  i.status AS runtime_status, i.engine, i.cli_protocol, i.last_used_at, i.disposal_reason,
  pr.updated_at AS run_updated_at,
  (SELECT json_patch(json_object('state',sup.state,'lastProgressAt',sup.last_progress_at,'lastActivityAt',sup.last_activity_at,'outputBytes',sup.output_bytes),
      json_object('toolName',sup.tool_name,'toolStartedAt',sup.tool_started_at,'stopRequestedAt',sup.stop_requested_at,'reasonCode',sup.reason_code))
    FROM partner_run_supervision sup WHERE sup.dispatch_attempt_id=chosen.dispatch_attempt_id AND (chosen.status='RUNNING'
      OR EXISTS (SELECT 1 FROM partner_run_quarantines q WHERE q.dispatch_attempt_id=chosen.dispatch_attempt_id))) AS supervision_json,
  (SELECT e.phase FROM dispatch_attempts ea CROSS JOIN local_work_execution e ON ea.dispatch_attempt_id = e.dispatch_attempt_id
    WHERE ea.instance_id = s.backing_id AND s.backing_kind = 'LOCAL_INSTANCE' ORDER BY ea.created_at DESC LIMIT 1) AS execution_phase,
  (SELECT e.wait_reason FROM dispatch_attempts ea CROSS JOIN local_work_execution e ON ea.dispatch_attempt_id = e.dispatch_attempt_id
    WHERE ea.instance_id = s.backing_id AND s.backing_kind = 'LOCAL_INSTANCE' ORDER BY ea.created_at DESC LIMIT 1) AS wait_reason,
  CASE
    WHEN s.backing_kind = 'LOCAL_INSTANCE' AND EXISTS (
      SELECT 1 FROM dispatch_attempts la CROSS JOIN partner_runs lr ON la.dispatch_attempt_id = lr.dispatch_attempt_id
      WHERE la.instance_id = s.backing_id AND lr.status = 'RUNNING'
    ) THEN 'RUNNING'
    WHEN s.backing_kind = 'LOCAL_INSTANCE' AND EXISTS (
      SELECT 1 FROM dispatch_attempts la CROSS JOIN partner_runs lr ON la.dispatch_attempt_id = lr.dispatch_attempt_id
      WHERE la.instance_id = s.backing_id AND lr.status IN ('WAITING_INPUT', 'WAITING_AUTH')
    ) THEN 'WAITING_INPUT'
    ELSE NULL
  END AS execution_status,
  (SELECT MAX(lr.updated_at) FROM dispatch_attempts la
    CROSS JOIN partner_runs lr ON la.dispatch_attempt_id = lr.dispatch_attempt_id
    WHERE s.backing_kind = 'LOCAL_INSTANCE' AND la.instance_id = s.backing_id) AS execution_updated_at,
  ${goalScoped ? "CASE WHEN goal_work.status = 'CANCELED' THEN 'CANCELED' ELSE chosen.status END" : "NULL"} AS goal_execution_status,
   CASE WHEN s.backing_kind = 'LOCAL_INSTANCE' AND chosen.status IN ('WAITING_INPUT', 'FAILED') AND goal_work.status <> 'CANCELED'
     THEN (SELECT CASE
       WHEN action.status = 'RESOLVED' AND chosen.status = 'WAITING_INPUT' AND goal_work.status = 'WAITING' THEN 'QUEUED'
       WHEN next_attempt.status IN ('PENDING', 'DISPATCHED', 'ACCEPTED') AND next_run.run_id IS NULL THEN 'QUEUED'
       WHEN next_run.run_id IS NOT NULL THEN 'CONTINUED' END
       FROM joi_user_action_requests action
       LEFT JOIN dispatch_attempts next_attempt ON next_attempt.action_id = action.action_id AND next_attempt.work_id = chosen.work_id
       LEFT JOIN partner_runs next_run ON next_run.dispatch_attempt_id = next_attempt.dispatch_attempt_id
       WHERE action.input_id = goal_work.input_id AND action.work_id = chosen.work_id AND action.run_id = chosen.run_id
         AND action.kind = 'PARTNER_QUESTION' AND action.decision = 'RESUME' AND action.status IN ('RESOLVED', 'APPLIED')
       ORDER BY action.updated_at DESC, action.action_id DESC LIMIT 1)
   END AS question_continuation,
  CASE WHEN chosen.status = 'FAILED' AND result.is_late = 0
      AND verification.status = 'FAILED'
      AND (length(trim(body.body, char(9) || char(10) || char(13) || ' ')) > 0 OR json_array_length(result.artifacts_json) > 0)
      THEN 1 ELSE 0 END AS incomplete_result
  FROM ${paged ? "agent_page" : "workbench_agent_sessions"} s
  JOIN partner_revisions r ON r.partner_revision_id = s.partner_revision_id
  LEFT JOIN partner_instances i ON s.backing_kind = 'LOCAL_INSTANCE' AND i.instance_id = s.backing_id
  LEFT JOIN partner_runs pr ON s.backing_kind = 'A2A_RUN' AND pr.run_id = s.backing_id
  LEFT JOIN partner_runs chosen ON chosen.run_id = CASE s.backing_kind WHEN 'A2A_RUN' THEN pr.run_id ELSE (
    SELECT qr.run_id FROM dispatch_attempts qa
    CROSS JOIN partner_runs qr ON qr.dispatch_attempt_id = qa.dispatch_attempt_id
    ${goalScoped ? "CROSS JOIN work_items qw ON qw.work_id = qr.work_id" : ""}
    WHERE qa.instance_id = s.backing_id ${goalScoped ? "AND qw.input_id = ?" : ""}
    ORDER BY CASE WHEN qr.status IN ('RUNNING','WAITING_INPUT','WAITING_AUTH') THEN 0 ELSE 1 END,
      qr.created_at DESC, qr.run_id DESC LIMIT 1
  ) END
   LEFT JOIN work_items goal_work ON goal_work.work_id = chosen.work_id
  ${goalScoped ? `LEFT JOIN usage_invocations model_usage ON model_usage.invocation_id = (
    SELECT u.invocation_id FROM usage_invocations u
    WHERE u.goal_id = goal_work.input_id AND u.workbench_id = s.workbench_id AND u.work_id = chosen.work_id
      AND u.partner_id = s.partner_id AND u.purpose = 'partner'
      AND u.started_at >= chosen.created_at AND (chosen.status = 'RUNNING' OR u.started_at <= chosen.updated_at)
      AND NOT EXISTS (SELECT 1 FROM partner_runs competing
        WHERE competing.work_id = chosen.work_id AND competing.run_id <> chosen.run_id
          AND u.started_at >= competing.created_at AND (competing.status = 'RUNNING' OR u.started_at <= competing.updated_at))
    ORDER BY u.started_at DESC, u.invocation_id DESC LIMIT 1
  )
  LEFT JOIN usage_observations model_observation ON model_observation.invocation_id = model_usage.invocation_id
    AND model_observation.observation_key = (SELECT o.observation_key FROM usage_observations o
      WHERE o.invocation_id = model_usage.invocation_id ORDER BY o.observed_at DESC, o.observation_key DESC LIMIT 1)` : ""}
  LEFT JOIN work_results result ON chosen.status = 'FAILED' AND result.run_id = chosen.run_id AND result.is_authoritative = 1
  LEFT JOIN work_result_bodies body ON body.body_ref = result.body_ref
  LEFT JOIN work_result_verifications verification ON verification.result_id = result.result_id`;
}

function recentGoalAgents(connection: DatabaseSync, workbenchId: string, goalId: string): { agentId: string; activityAt: string }[] {
  const rows = connection.prepare(`
    WITH activity(backing_kind, backing_id, updated_at) AS (
      SELECT 'LOCAL_INSTANCE', a.instance_id, MAX(a.updated_at, COALESCE(r.updated_at, a.updated_at))
        FROM work_items w CROSS JOIN dispatch_attempts a ON a.work_id = w.work_id
        LEFT JOIN partner_runs r ON r.dispatch_attempt_id = a.dispatch_attempt_id
        WHERE w.input_id = :goalId AND w.workbench_id = :workbenchId AND a.instance_id IS NOT NULL
      UNION ALL
      SELECT 'A2A_RUN', r.run_id, r.updated_at
        FROM work_items w CROSS JOIN partner_runs r ON r.work_id = w.work_id
        WHERE w.input_id = :goalId AND w.workbench_id = :workbenchId
    )
    SELECT s.agent_id, MAX(a.updated_at) AS activity_at FROM activity a JOIN workbench_agent_sessions s
      ON s.backing_kind = a.backing_kind AND s.backing_id = a.backing_id
    JOIN partner_revisions p ON p.partner_revision_id = s.partner_revision_id
    WHERE s.workbench_id = :workbenchId AND s.dismissed_at IS NULL
    GROUP BY s.agent_id ORDER BY activity_at DESC, s.agent_id DESC LIMIT :limit`)
    .all({ goalId, workbenchId, limit: GOAL_RECENT_AGENT_LIMIT });
  return rows.map(row => ({ agentId: required(row, "agent_id"), activityAt: required(row, "activity_at") }));
}

function cardRows(connection: DatabaseSync, workbenchId: string, limit: number, options: AgentPagePosition & { agentId?: string; goalId?: string } = {}): Row[] {
  const { agentId, goalId, before, offset = 0 } = options;
  const rows = goalId === undefined
    ? connection.prepare(`${cardSelect(false)}
      WHERE s.workbench_id = ? AND s.dismissed_at IS NULL
        ${agentId === undefined ? "" : "AND s.agent_id = ?"}
        ${before === undefined ? "" : "AND (s.created_at, s.agent_id) < (?, ?)"}
      ORDER BY s.created_at DESC, s.agent_id DESC LIMIT ? OFFSET ?`)
      .all(workbenchId, ...(agentId === undefined ? [] : [agentId]), ...(before ?? []), limit, offset)
    : readGoalCardRows(connection, workbenchId, goalId, limit, offset, agentId, before);
  return rows.map((row) => ({
    ...row,
    last_activity_at: typeof row.last_used_at === "string" ? row.last_used_at
      : typeof row.execution_updated_at === "string" ? row.execution_updated_at
        : typeof row.run_updated_at === "string" ? row.run_updated_at : row.created_at,
  }));
}

function readGoalCardRows(connection: DatabaseSync, workbenchId: string, goalId: string, limit: number, offset: number, agentId?: string, before?: [string, string]): Row[] {
  const page = recentGoalAgents(connection, workbenchId, goalId)
    .filter(agent => (agentId === undefined || agent.agentId === agentId) &&
      (before === undefined || agent.activityAt < before[0] || (agent.activityAt === before[0] && agent.agentId < before[1])))
    .slice(offset, offset + limit);
  if (page.length === 0) return [];
  return connection.prepare(`WITH agent_page AS MATERIALIZED (
      SELECT s.*, selected.key AS page_order, json_extract(selected.value, '$.activityAt') AS activity_at
      FROM json_each(?) selected
      CROSS JOIN workbench_agent_sessions s ON s.agent_id = json_extract(selected.value, '$.agentId')
    ) ${cardSelect(true, true)} ORDER BY s.page_order`).all(JSON.stringify(page), goalId);
}

function conversationWindow({ limit, cursor, latest }: WorkbenchAgentConversationQuery) {
  return {
    limit: Math.max(1, Math.min(100, Math.trunc(limit ?? 50))),
    offset: latest ? 0 : decodeCursor(cursor),
    boundary: latest ? historyBoundary(cursor) : undefined,
  };
}

function readConversationMessages(connection: DatabaseSync, input: WorkbenchAgentConversationQuery, { limit, offset, boundary }: ReturnType<typeof conversationWindow>): AgentConversationMessagesDto {
  const scope = input.goalId === undefined ? "" : ` AND EXISTS (
    SELECT 1 FROM partner_runs pr JOIN work_items w ON w.work_id = pr.work_id
    WHERE pr.run_id = e.run_id AND w.input_id = ? AND w.workbench_id = ?)`;
  const direction = input.latest ? "DESC" : "ASC";
  const rows = connection.prepare(`SELECT entry_id, sequence, role, kind, text, tool_name, tool_call_id, artifact_json, created_at,
      CASE WHEN e.kind IN ('TOOL_CALL','TOOL_RESULT') THEN (
        SELECT trace.is_error FROM workbench_agent_tool_traces trace
        WHERE trace.run_id=e.run_id AND trace.tool_call_id=e.tool_call_id AND trace.agent_id=e.agent_id
      ) END AS trace_error
    FROM workbench_agent_conversation_entries e WHERE agent_id = ?${scope}${input.runId === undefined ? "" : " AND e.run_id = ?"}${boundary === undefined ? "" : " AND (sequence, entry_id) < (?, ?)"}
    ORDER BY sequence ${direction}, entry_id ${direction} LIMIT ? OFFSET ?`)
    .all(input.agentId, ...(input.goalId === undefined ? [] : [input.goalId, input.workbenchId]), ...(input.runId === undefined ? [] : [input.runId]), ...(boundary ?? []), limit + 1, offset) as Row[];
  const items = rows.slice(0, limit).map((row): AgentConversationEntryDto => {
    const artifact = storedArtifact(row.artifact_json);
    const entryId = required(row, "entry_id");
    return {
      ...(artifact === undefined ? {} : { artifact: publicArtifact(artifact, entryId) }),
      createdAt: required(row, "created_at"),
      entryId,
      kind: required(row, "kind") as AgentConversationEntryDto["kind"],
      role: required(row, "role") as AgentConversationEntryDto["role"],
      sequence: typeof row.sequence === "number" ? row.sequence : 0,
      ...(typeof row.text === "string" ? { text: stripPathRedactions(row.role === "USER" && row.kind === "MARKDOWN" && !entryId.startsWith("steering:") ? readableWorkAssignment(row.text) : row.text) } : {}),
      ...(typeof row.tool_call_id === "string" ? { toolCallId: row.tool_call_id } : {}),
      ...(typeof row.tool_name === "string" ? { toolName: row.tool_name } : {}),
      ...(row.trace_error === 0 || row.trace_error === 1 ? { toolState: row.trace_error === 1 ? "failed" as const : "completed" as const } : {}),
      ...(row.kind === "TOOL_CALL" || row.kind === "TOOL_RESULT" ? { toolTraceAvailable: row.trace_error === 0 || row.trace_error === 1 } : {}),
    };
  });
  const last = items.at(-1);
  const nextCursor = input.latest && last !== undefined
    ? Buffer.from(JSON.stringify([last.sequence, last.entryId]), "utf8").toString("base64url") : encodeCursor(offset + limit);
  if (input.latest) items.reverse();
  return { items, ...(rows.length > limit ? { nextCursor } : {}) };
}

export class SqliteWorkbenchAgentRepository implements WorkbenchAgentRepository {
  constructor(private readonly database: TransactionalDatabase) {}

  async listAgents(input: WorkbenchAgentListQuery): ReturnType<WorkbenchAgentRepository["listAgents"]> {
    const limit = Math.max(1, Math.min(100, Math.trunc(input.limit)));
    const position = agentPagePosition(input);
    const rows = this.database.transaction(connection => cardRows(connection, input.workbenchId, limit + 1, {
      ...position, ...(input.goalId === undefined ? {} : { goalId: input.goalId }),
    }));
    const items = rows.slice(0, limit).map(mapCard);
    const last = items.at(-1);
    if (rows.length <= limit || last === undefined) return { items };
    const activityAt = rows[limit - 1]?.activity_at;
    const nextCursor = Buffer.from(JSON.stringify([
      input.workbenchId, input.goalId ?? null, typeof activityAt === "string" ? activityAt : last.createdAt, last.agentId,
    ])).toString("base64url");
    return { items, nextCursor };
  }

  async append(agentId: string, entries: NormalizedAgentConversationEntry[]): Promise<void> {
    if (entries.length === 0) return;
    this.database.transaction((connection) => {
      const base = connection.prepare("SELECT COALESCE(MAX(sequence), -1) AS value FROM workbench_agent_conversation_entries WHERE agent_id = ?")
        .get(agentId) as { value?: unknown } | undefined;
      const start = typeof base?.value === "number" ? base.value + 1 : 0;
      const insert = connection.prepare(`INSERT OR IGNORE INTO workbench_agent_conversation_entries
        (entry_id, agent_id, run_id, sequence, role, kind, text, tool_name, tool_call_id, artifact_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const entry of entries) insert.run(
        entry.entryId, agentId, entry.runId, start + entry.order,
        entry.role, entry.kind, entry.text ?? null, entry.toolName ?? null, entry.toolCallId ?? null,
        entry.artifact === undefined ? null : JSON.stringify(entry.artifact), entry.createdAt,
      );
    });
  }

  async appendToolTrace(input: WorkbenchToolTraceInput): Promise<void> {
    this.database.transaction((connection) => {
      connection.prepare(`INSERT OR REPLACE INTO workbench_agent_tool_traces
        (agent_id, run_id, tool_call_id, tool_name, command, result, is_error, truncated, created_at, environment_observation)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        input.agentId, input.runId, input.trace.toolCallId.slice(0, 200), input.trace.toolName,
        input.trace.command, input.trace.result, input.trace.isError ? 1 : 0,
        input.trace.truncated ? 1 : 0, input.createdAt, gitEnvironmentObservation(input.trace),
      );
    });
  }

  async replaceRun(agentId: string, runId: string, entries: NormalizedAgentConversationEntry[]): Promise<void> {
    this.database.transaction((connection) => {
      const existing = connection.prepare("SELECT entry_id FROM workbench_agent_conversation_entries WHERE agent_id = ? AND run_id = ?").all(agentId, runId) as Row[];
      const retained = new Set(entries.map(entry => entry.entryId));
      const remove = connection.prepare("DELETE FROM workbench_agent_conversation_entries WHERE agent_id = ? AND run_id = ? AND entry_id = ?");
      for (const row of existing) if (!retained.has(required(row, "entry_id"))) remove.run(agentId, runId, required(row, "entry_id"));
      const known = new Set(existing.map(row => required(row, "entry_id")));
      const base = connection.prepare("SELECT COALESCE(MAX(sequence), -1) AS value FROM workbench_agent_conversation_entries WHERE agent_id = ?")
        .get(agentId) as { value?: unknown } | undefined;
      let sequence = typeof base?.value === "number" ? base.value + 1 : 0;
      const insert = connection.prepare(`INSERT INTO workbench_agent_conversation_entries
        (entry_id, agent_id, run_id, sequence, role, kind, text, tool_name, tool_call_id, artifact_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      // `tool_call_id` must stay inside the change guard: an entry persisted before this
      // column existed carries NULL, and without the comparison the live snapshot would
      // never backfill the id and the reveal affordance would silently stay missing.
      const update = connection.prepare(`UPDATE workbench_agent_conversation_entries
        SET role = ?, kind = ?, text = ?, tool_name = ?, tool_call_id = ?, artifact_json = ?, created_at = ?
        WHERE agent_id = ? AND run_id = ? AND entry_id = ?
        AND (role IS NOT ? OR kind IS NOT ? OR text IS NOT ? OR tool_name IS NOT ? OR tool_call_id IS NOT ? OR artifact_json IS NOT ? OR created_at IS NOT ?)`);
      for (const entry of entries) {
        const values = [entry.role, entry.kind, entry.text ?? null, entry.toolName ?? null, entry.toolCallId ?? null,
          entry.artifact === undefined ? null : JSON.stringify(entry.artifact), entry.createdAt];
        if (known.has(entry.entryId)) update.run(...values, agentId, runId, entry.entryId, ...values);
        else insert.run(entry.entryId, agentId, runId, sequence++, ...values);
      }
    });
  }

  async revealToolTrace(input: WorkbenchToolTraceRevealInput): Promise<WorkbenchToolTraceDto> {
    const row = this.database.transaction((connection) => {
      // Same gate shape as resolveArtifact: prove the agent belongs to this workbench first.
      const card = cardRows(connection, input.workbenchId, 1, { agentId: input.agentId })[0];
      if (card === undefined) throw new DomainError("workbench_agent_not_found", "Agent was not found.");
      // The join to a visible TOOL_CALL entry is the authorization link: a trace is only
      // readable while its call is still part of this agent's conversation.
      return connection.prepare(`SELECT t.command, t.is_error, t.result, t.tool_name, t.truncated
        FROM workbench_agent_tool_traces t
        JOIN workbench_agent_conversation_entries e
          ON e.agent_id = t.agent_id AND e.run_id = t.run_id AND e.tool_call_id = t.tool_call_id
        WHERE t.agent_id = ? AND t.tool_call_id = ? AND e.kind = 'TOOL_CALL'
        ORDER BY e.sequence DESC LIMIT 1`).get(input.agentId, input.toolCallId);
    });
    if (row === undefined) throw new DomainError("workbench_tool_trace_not_found", "This tool call has no stored output.");
    return {
      // Defensive re-clamp: rows written under an older or larger budget still leave bounded.
      command: String(row.command).slice(0, TOOL_TRACE_MAX_BODY_CHARS),
      isError: row.is_error === 1,
      result: String(row.result).slice(0, TOOL_TRACE_MAX_BODY_CHARS),
      toolCallId: input.toolCallId,
      toolName: String(row.tool_name),
      truncated: row.truncated === 1,
    };
  }

  async conversation(input: WorkbenchAgentConversationQuery): Promise<AgentConversationPageDto> {
    const window = conversationWindow(input);
    return this.database.transaction((connection) => {
      const cardRow = cardRows(connection, input.workbenchId, 1, { agentId: input.agentId,
        ...(input.goalId === undefined ? {} : { goalId: input.goalId }),
      })[0];
      if (cardRow === undefined) throw new DomainError("workbench_agent_not_found", "Agent was not found.");
      return { agent: mapCard(cardRow), ...readConversationMessages(connection, input, window) };
    });
  }

  async conversationMessages(input: WorkbenchAgentConversationQuery): Promise<AgentConversationMessagesDto> {
    const window = conversationWindow(input);
    return this.database.transaction((connection) => {
      const { agentId, goalId, workbenchId } = input;
      const visible = goalId !== undefined ? recentGoalAgents(connection, workbenchId, goalId).some(agent => agent.agentId === agentId)
        : connection.prepare(`SELECT 1 FROM workbench_agent_sessions s
        JOIN partner_revisions r ON r.partner_revision_id = s.partner_revision_id
         WHERE s.workbench_id = ? AND s.agent_id = ? AND s.dismissed_at IS NULL`).get(workbenchId, agentId) !== undefined;
      if (!visible) throw new DomainError("workbench_agent_not_found", "Agent was not found.");
      return readConversationMessages(connection, input, window);
    });
  }

  async previewMessageImage({ source, sourceId, workbenchId, path: requested }: MessageImageRequest & { workbenchId: string }) {
    const image = messageImagePath(requested);
    if (!image) throw missingMessageImage();
    const root = this.database.transaction(db => {
      if (source === "GOAL") {
        // A report can combine independent runs. A path alone cannot choose between two different files.
        const roots = db.prepare(`SELECT DISTINCT d.root_path FROM work_items w
          JOIN work_run_directories d ON d.work_id=w.work_id AND d.workbench_id=w.workbench_id AND d.status='READY'
          JOIN work_results r ON r.work_id=w.work_id AND r.is_authoritative=1 AND r.status='COMPLETED'
          JOIN work_result_artifact_index a ON a.result_id=r.result_id AND a.relative_path=?
          WHERE w.input_id=? AND w.workbench_id=? LIMIT 2`).all(image.name,sourceId,workbenchId);
        if (roots.length) return roots.length === 1 ? roots[0]?.root_path : undefined;
      }
      if (source === "CONVERSATION" || source === "GOAL") {
        const owner = source === "GOAL"
          ? "SELECT workbench_id FROM joi_inbox_messages WHERE input_id=? AND dismissed_at IS NULL"
          : "SELECT workbench_id FROM conversations WHERE conversation_id=? AND deleted_at IS NULL";
        const binding = db.prepare(`SELECT r.root_path,b.kind FROM workbench_workspace_bindings b
          JOIN workbench_workspace_roots r ON r.workspace_ref=b.workspace_ref
          WHERE b.workbench_id=(${owner}) AND b.workbench_id=? AND b.status='READY'`).get(sourceId, workbenchId);
        // Managed runs have their own owners and are resolved only through the run or published artifact.
        if (binding?.kind === "MANAGED" && /^runs\//iu.test(image.name)) return;
        return binding?.root_path;
      }
      return db.prepare(`SELECT d.root_path FROM work_run_directories d
        WHERE d.work_id=${source === "RUN" ? "(SELECT work_id FROM partner_runs WHERE run_id=?)" : "?"}
          AND d.workbench_id=? AND d.status='READY'`).get(sourceId,workbenchId)?.root_path;
    });
    if (typeof root !== "string") throw missingMessageImage();
    return readMessageImage(root, image);
  }

  async resolveArtifact(input: WorkbenchArtifactResolutionInput): Promise<ResolvedWorkbenchArtifact> {
    const stored = this.database.transaction((connection) => {
      let artifact: StoredConversationArtifact | undefined;
      let workId: string | undefined;
      if (input.source === "AGENT") {
        const card = cardRows(connection, input.workbenchId, 1, { agentId: input.sourceId })[0];
        if (card === undefined) return undefined;
        const row = connection.prepare(`SELECT e.artifact_json, pr.work_id FROM workbench_agent_conversation_entries e
          LEFT JOIN partner_runs pr ON pr.run_id = e.run_id
          WHERE e.agent_id = ? AND e.entry_id = ? AND e.kind = 'ARTIFACT'`).get(input.sourceId, input.artifactId) as Row | undefined;
        artifact = storedArtifact(row?.artifact_json);
        if (typeof row?.work_id === "string") workId = row.work_id;
      } else {
        const identity = /^work_result_artifact:(.+):(\d+)$/u.exec(input.artifactId);
        if (identity === null || !Number.isSafeInteger(Number(identity[2]))) return undefined;
        const row = connection.prepare(`SELECT a.relative_path,a.name,a.mime_type,a.size,r.work_id FROM work_results r
          JOIN work_items w ON w.work_id = r.work_id
          JOIN work_result_artifact_index a ON a.result_id=r.result_id
          WHERE r.workbench_id=? AND w.input_id=? AND r.is_authoritative=1 AND r.status='COMPLETED'
            AND a.result_id=? AND a.artifact_index=?`).get(input.workbenchId, input.sourceId, identity[1] ?? "", Number(identity[2])) as Row | undefined;
        if (row !== undefined) {
          artifact = { artifactRef: workspaceArtifactReference(String(row.relative_path)), name: String(row.name), mimeType: String(row.mime_type), size: Number(row.size) };
          workId = String(row.work_id);
        }
      }
      const relativePath = workspaceArtifactRelativePath(artifact?.artifactRef);
      if (relativePath === undefined) return undefined;
      const runRoot = connection.prepare(`SELECT root_path FROM work_run_directories
        WHERE work_id = ? AND workbench_id = ? AND status = 'READY'`).get(workId ?? "", input.workbenchId) as Row | undefined;
      const root = runRoot ?? connection.prepare(`SELECT roots.root_path FROM workbench_workspace_bindings binding
        JOIN workbench_workspace_roots roots ON roots.workspace_ref = binding.workspace_ref
        WHERE binding.workbench_id = ? AND binding.status = 'READY'`).get(input.workbenchId);
      if (typeof root?.root_path !== "string") return undefined;
      return { relativePath: input.mode === "OPEN_FOLDER" ? workspaceArtifactDirectory(relativePath) ?? "" : relativePath, rootPath: root.root_path };
    });
    if (stored === undefined) throw new DomainError("workbench_artifact_unavailable", "This artifact is not available to open.");
    try {
      const canonicalRoot = await realpath(stored.rootPath);
      const candidate = path.resolve(canonicalRoot, ...stored.relativePath.split("/"));
      const candidateRelative = path.relative(canonicalRoot, candidate);
      if ((candidateRelative === "" && input.mode !== "OPEN_FOLDER") || candidateRelative.startsWith("..") || path.isAbsolute(candidateRelative)) throw new Error("outside_workspace");
      const canonicalTarget = await realpath(candidate);
      const targetRelative = path.relative(canonicalRoot, canonicalTarget);
      if ((targetRelative === "" && input.mode !== "OPEN_FOLDER") || targetRelative.startsWith("..") || path.isAbsolute(targetRelative)) throw new Error("outside_workspace");
      const facts = await stat(canonicalTarget);
      if (!facts.isFile() && !facts.isDirectory()) throw new Error("unsupported_artifact");
      if (input.mode === "OPEN_FOLDER" && !facts.isDirectory()) throw new Error("unsupported_artifact");
      return { kind: facts.isDirectory() ? "DIRECTORY" : "FILE", targetPath: canonicalTarget };
    } catch {
      throw new DomainError("workbench_artifact_unavailable", "This artifact is not available to open.");
    }
  }

  async dismiss(input: { agentId: string; workbenchId: string; dismissedAt: string }): Promise<void> {
    this.database.transaction((connection) => {
      const row = cardRows(connection, input.workbenchId, 1, { agentId: input.agentId })[0];
      if (row === undefined) throw new DomainError("workbench_agent_not_found", "Agent was not found.");
      if (row.session_policy !== "EPHEMERAL") throw new DomainError("workbench_agent_resident_delete_forbidden", "Resident Agents cannot be deleted.");
      if (!terminal(mapStatus(row))) throw new DomainError("workbench_agent_not_terminal", "Agent is still running.");
      connection.prepare("DELETE FROM workbench_agent_tool_traces WHERE agent_id = ?").run(input.agentId);
      connection.prepare("DELETE FROM workbench_agent_conversation_entries WHERE agent_id = ?").run(input.agentId);
      connection.prepare("UPDATE workbench_agent_sessions SET dismissed_at = ? WHERE agent_id = ? AND workbench_id = ?")
        .run(input.dismissedAt, input.agentId, input.workbenchId);
    });
  }
}
