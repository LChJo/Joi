import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { DurableUiEventEmitter, OutboxRecord } from "../../application/ports/runtime-store.js";
import { workspaceDirectoryName } from "../../domain/workbench/workbench-naming.js";

interface TransactionalDatabase {
  transaction<T>(operation: (database: DatabaseSync) => T): T;
}

function latestProvision(db: DatabaseSync,workbenchId: string,workspaceRef: string): string | undefined {
  const row = db.prepare(`SELECT outbox_id FROM outbox WHERE kind='workbench.workspace.provision'
    AND json_extract(payload_json,'$.workbenchId')=? AND json_extract(payload_json,'$.workspaceRef')=? ORDER BY rowid DESC LIMIT 1`).get(workbenchId,workspaceRef);
  return typeof row?.outbox_id === "string" ? row.outbox_id : undefined;
}

export class WorkbenchWorkspaceProvisioner {
  constructor(private readonly dependencies: { database: TransactionalDatabase; events?: DurableUiEventEmitter; userDataDirectory: string }) {}

  #latestProvision(workbenchId: string,workspaceRef: string): string | undefined {
    return this.dependencies.database.transaction(db => latestProvision(db,workbenchId,workspaceRef));
  }

  async ensureManaged(workbenchId: string): Promise<void> {
    const binding = this.dependencies.database.transaction(db => db.prepare(`SELECT b.workspace_ref,b.kind,b.status,r.root_path FROM workbench_workspace_bindings b
      LEFT JOIN workbench_workspace_roots r ON r.workspace_ref=b.workspace_ref WHERE b.workbench_id=?`).get(workbenchId));
    if (binding?.kind !== "MANAGED" || typeof binding.workspace_ref !== "string") return;
    if (binding.status === "READY" && typeof binding.root_path === "string") {
      await mkdir(binding.root_path,{ recursive: true });return;
    }
    const outboxId = this.#latestProvision(workbenchId,binding.workspace_ref);
    if (outboxId === undefined) throw new Error("workbench_workspace_provision_missing");
    await this.#provision(workbenchId,binding.workspace_ref,outboxId);
  }

  async handle(record: OutboxRecord): Promise<void> {
    const workbenchId = record.payload.workbenchId;
    const workspaceRef = record.payload.workspaceRef;
    if (typeof workbenchId !== "string" || typeof workspaceRef !== "string") throw new Error("workbench_workspace_outbox_invalid");
    await this.#provision(workbenchId,workspaceRef,record.outboxId);
  }

  async #provision(workbenchId: string,workspaceRef: string,outboxId: string): Promise<void> {
    if (this.#latestProvision(workbenchId,workspaceRef) !== outboxId) return;
    const managedDirectoryName = (): string | null => this.dependencies.database.transaction((connection) => {
      const binding = connection.prepare(`SELECT b.kind,b.display_name,b.status,r.root_path FROM workbench_workspace_bindings b
        LEFT JOIN workbench_workspace_roots r ON r.workspace_ref=b.workspace_ref WHERE b.workbench_id=? AND b.workspace_ref=?`).get(workbenchId,workspaceRef);
      if (binding?.kind !== "MANAGED" || typeof binding.display_name !== "string" || (binding.status === "READY" && typeof binding.root_path === "string")) return null;
      return workspaceDirectoryName(binding.display_name);
    });
    const directoryName = managedDirectoryName();
    if (directoryName === null) return;
    const key = createHash("sha256").update(workbenchId).digest("hex").slice(0, 24);
    const generation = createHash("sha256").update(outboxId).digest("hex").slice(0, 16);
    const rootPath = path.join(this.dependencies.userDataDirectory, "workbenches", key, "workspaces", generation, directoryName);
    try {
      await mkdir(rootPath, { recursive: true });
      const applied = this.dependencies.database.transaction((connection) => {
        if (latestProvision(connection,workbenchId,workspaceRef) !== outboxId) return false;
        const binding = connection.prepare(`SELECT b.kind,b.status,r.root_path FROM workbench_workspace_bindings b
          LEFT JOIN workbench_workspace_roots r ON r.workspace_ref=b.workspace_ref WHERE b.workbench_id=? AND b.workspace_ref=?`)
          .get(workbenchId, workspaceRef);
        if (binding?.kind !== "MANAGED" || (binding.status === "READY" && typeof binding.root_path === "string")) return false;
        const now = new Date().toISOString();
        connection.prepare(`INSERT INTO workbench_workspace_roots (workspace_ref, root_path, created_at, updated_at)
          VALUES (?, ?, ?, ?) ON CONFLICT(workspace_ref) DO UPDATE SET root_path = excluded.root_path, updated_at = excluded.updated_at`
        ).run(workspaceRef, rootPath, now, now);
        connection.prepare(`UPDATE workbench_workspace_bindings SET status = 'READY', failure_reason_code = NULL, updated_at = ?
          WHERE workbench_id = ? AND workspace_ref = ? AND kind = 'MANAGED'`).run(now, workbenchId, workspaceRef);
        return true;
      });
      if (!applied) return;
    } catch {
      const failed = this.dependencies.database.transaction(connection => latestProvision(connection,workbenchId,workspaceRef) === outboxId
        && connection.prepare(`UPDATE workbench_workspace_bindings SET status = 'FAILED', failure_reason_code = 'workbench_workspace_provision_failed', updated_at = ?
          WHERE workbench_id = ? AND workspace_ref = ? AND kind = 'MANAGED' AND status<>'READY'`).run(new Date().toISOString(),workbenchId,workspaceRef).changes > 0);
      if (!failed) return;
      try {
        await this.dependencies.events?.emit("workbench.workspace.changed", workbenchId, {
          workbenchId, failureReasonCode: "workbench_workspace_provision_failed", kind: "MANAGED", status: "FAILED",
        });
      } catch { /* Keep the outbox error stable; retry will attempt the durable event again. */ }
      throw new Error("workbench_workspace_provision_failed");
    }
    await this.dependencies.events?.emit("workbench.workspace.changed", workbenchId, { workbenchId, kind: "MANAGED", status: "READY" });
  }
}
