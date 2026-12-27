/* SQLite is synchronous by design; this adapter keeps the async port shape. */
/* eslint-disable @typescript-eslint/require-await */
import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type { WorkbenchBindingDto } from "../../../shared/joi.js";
import { needsWorkbenchChoice } from "../../../shared/workbench-choice.js";
import { abbreviatePath } from "../../domain/text/path-abbreviation.js";
import { DomainError } from "../../domain/errors.js";
import { clarifyJoiInputInTransaction } from "./sqlite-joi-inbox-repository.js";

import type { LoadedWorkbench, WorkbenchRepository, WorkbenchSummary, LegacyWorkbenchPolicyReader } from "../../application/ports/workbench-context.js";
import { groupFiles } from "./sqlite-chat-attachments.js";
import { createWorkbench, type Workbench } from "../../domain/workbench/workbench.js";
import { workbenchWorkspaceDisplayName } from "../../domain/workbench/workbench-naming.js";

interface TransactionalDatabase {
  transaction<T>(operation: (database: DatabaseSync) => T): T;
}

type Row = Record<string, unknown>;

const requiredText = (row: Row, key: string): string => {
  const value = row[key];
  if (typeof value !== "string") throw new Error("legacy_workbench_mapping_invalid");
  return value;
};

export class LegacyLifeStoreAdapter implements WorkbenchRepository, LegacyWorkbenchPolicyReader {
  constructor(private readonly database: TransactionalDatabase) {}

  async getWorkbench(workbenchId: string): Promise<LoadedWorkbench | null> {
    return this.database.transaction((connection) => {
      const workbench = readWorkbench(connection, workbenchId);
      return workbench && { ...workbench, ...groupFiles(connection, workbenchId).get(workbenchId) };
    });
  }

  async listSummaries(options?: { includeBindingPath?: boolean }): Promise<WorkbenchSummary[]> {
    const includeBindingPath = options?.includeBindingPath === true;
    return this.database.transaction((connection) => connection.prepare(`
      SELECT w.workbench_id, w.name, w.scope_summary, w.updated_at${includeBindingPath ? ", r.root_path AS binding_path" : ""}
      FROM workbenches w
      ${includeBindingPath ? "LEFT JOIN workbench_workspace_bindings b ON b.workbench_id=w.workbench_id AND b.kind='BOUND' AND b.status='READY' LEFT JOIN workbench_workspace_roots r ON r.workspace_ref=b.workspace_ref" : ""}
      WHERE w.status = 'ACTIVE' ORDER BY w.updated_at DESC, w.workbench_id`).all()).map((value) => {
      const row = value as Row;
      return {
        workbenchId: requiredText(row, "workbench_id"),
        name: requiredText(row, "name"),
        scopeSummary: requiredText(row, "scope_summary"),
        updatedAt: requiredText(row, "updated_at"),
        ...(typeof row.binding_path === "string" ? { bindingPath: abbreviatePath(row.binding_path) } : {}),
      };
    });
  }

  async createWorkbench(workbench: Workbench): Promise<void> {
    this.database.transaction((connection) => insertWorkbench(connection, workbench));
  }

  async createAndBindWorkbench(workbench: Workbench, binding: WorkbenchBindingDto): Promise<Workbench> {
    return this.database.transaction((connection) => {
      const conflict = () => new DomainError("workbench_choice_conflict", "This workbench choice has changed. Refresh and try again.");
      const hash = createHash("sha256").update(JSON.stringify({
        name: workbench.profile.name, personaSummary: workbench.profile.personaSummary,
        projectLabel: workbench.project.label, scopeSummary: workbench.profile.scopeSummary,
      })).digest("hex");
      const previous = connection.prepare(`SELECT * FROM workbench_choice_creations WHERE idempotency_key = ?
        OR (input_id = ? AND question_id = ? AND question_version = ?)`).get(
        binding.idempotencyKey, binding.bindInputId, binding.questionId, binding.questionVersion,
      ) as Row | undefined;
      if (previous !== undefined) {
        if (previous.input_id !== binding.bindInputId || previous.question_id !== binding.questionId
          || previous.question_version !== binding.questionVersion || previous.request_hash !== hash) throw conflict();
        const existing = readWorkbench(connection, requiredText(previous, "workbench_id"));
        if (existing === null) throw conflict();
        return existing;
      }
      const input = connection.prepare(`SELECT i.*, gate.question_id, gate.question_version, gate.status AS gate_status
        FROM joi_inbox_messages i LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id = i.input_id
        WHERE i.input_id = ?`).get(binding.bindInputId) as Row | undefined;
      const legacyQuestion = input?.gate_status === null && binding.questionId === `legacy_question:${binding.bindInputId}` && binding.questionVersion === 1;
      if (input?.status !== "CLARIFICATION_REQUIRED" || (input.workbench_id !== null && input.clarification_reason_code !== "workbench_not_found")
        || input.canceled_at !== null || input.dismissed_at !== null || input.failed_at !== null
        || !needsWorkbenchChoice(typeof input.clarification_reason_code === "string" ? input.clarification_reason_code : undefined)
        || (!legacyQuestion && (input.gate_status !== "WAITING_INPUT" || input.question_id !== binding.questionId || input.question_version !== binding.questionVersion))) throw conflict();
      insertWorkbench(connection, workbench);
      const attached = clarifyJoiInputInTransaction(connection, binding.bindInputId, {
        workbenchId: workbench.workbenchId, expectedQuestionId: binding.questionId, expectedQuestionVersion: binding.questionVersion,
      }, workbench.createdAt);
      if (attached === null) throw conflict();
      connection.prepare(`INSERT INTO workbench_choice_creations
        (input_id, question_id, question_version, idempotency_key, workbench_id, request_hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        binding.bindInputId, binding.questionId, binding.questionVersion, binding.idempotencyKey, workbench.workbenchId, hash, workbench.createdAt,
      );
      return workbench;
    });
  }

  async getPreferredPartnerId(workbenchId: string): Promise<string | null> {
    const mapped = this.database.transaction((connection) => connection.prepare(
      "SELECT preferred_partner_id FROM workbench_partner_policies WHERE workbench_id = ?",
    ).get(workbenchId)) as Row | undefined;
    if (typeof mapped?.preferred_partner_id === "string") return mapped.preferred_partner_id;
    const legacy = this.database.transaction((connection) => connection.prepare(
      "SELECT main_agent_connection_id FROM lives WHERE life_id = ?",
    ).get(workbenchId)) as Row | undefined;
    return typeof legacy?.main_agent_connection_id === "string" ? `partner_${legacy.main_agent_connection_id}` : null;
  }
}

function readWorkbench(connection: DatabaseSync, workbenchId: string): Workbench | null {
  const row = connection.prepare(`
    SELECT workbench_id, name, created_at, updated_at, persona_revision_id, persona_summary,
           scope_summary, project_label, memory_namespace_id, task_summary
      FROM workbenches WHERE workbench_id = ? AND status = 'ACTIVE'`).get(workbenchId) as Row | undefined;
  if (row === undefined) return null;
  const id = requiredText(row, "workbench_id");
  const name = requiredText(row, "name");
  return createWorkbench({
    workbenchId: id,
    createdAt: requiredText(row, "created_at"),
    memoryNamespaceId: requiredText(row, "memory_namespace_id"),
    name,
    personaRevisionId: requiredText(row, "persona_revision_id"),
    personaSummary: requiredText(row, "persona_summary"),
    project: { label: requiredText(row, "project_label") },
    scopeSummary: requiredText(row, "scope_summary"),
    taskContext: { activeWorkIds: [], summary: requiredText(row, "task_summary") },
  });
}

export function insertWorkbench(connection: DatabaseSync, workbench: Workbench): void {
    connection.prepare(`INSERT INTO workbenches
      (workbench_id, legacy_life_id, name, persona_revision_id, persona_summary, scope_summary,
       project_label, workspace_ref, memory_namespace_id, task_summary, status, created_at, updated_at)
      VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, 'ACTIVE', ?, ?)`
    ).run(
      workbench.workbenchId, workbench.profile.name, workbench.profile.personaRevisionId, workbench.profile.personaSummary,
      workbench.profile.scopeSummary, workbench.project.label, workbench.memory.namespaceId,
      workbench.taskContext.summary, workbench.createdAt, workbench.updatedAt,
    );
    connection.prepare(`UPDATE workbench_workspace_bindings SET display_name = ?, updated_at = ?
      WHERE workbench_id = ? AND kind = 'MANAGED'`).run(
      workbenchWorkspaceDisplayName({
        name: workbench.profile.name,
        projectLabel: workbench.project.label,
        scopeSummary: workbench.profile.scopeSummary,
      }), workbench.updatedAt, workbench.workbenchId,
    );
}
