import { randomUUID } from "node:crypto";
import { mkdir, stat, realpath } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "../../application/ports/runtime-store.js";
import { DomainError } from "../../domain/errors.js";
import { WorkbenchWorkspaceProvisioner } from "./workbench-workspace-provisioner.js";

interface DirectoryRecord { kind: "MANAGED" | "BOUND"; root_path: string; managedRoot?: string; }

/** Called only from dispatch outbox preparation, before tools or model startup. */
export class WorkRunDirectoryProvisioner {
  constructor(private readonly dependencies: {
    userDataDirectory: string;
    clock: Clock;
    database: { transaction<T>(operation: (database: DatabaseSync) => T): T };
  }) {}

  async ensureForWork(input: { workbenchId: string; workId: string }): Promise<void> {
    const alreadyCaptured = this.dependencies.database.transaction(db => {
      if (db.prepare("SELECT 1 FROM work_items WHERE work_id=? AND workbench_id=?").get(input.workId,input.workbenchId) === undefined) throw new DomainError("workbench_context_not_found", "Work execution context was not found.");
      return db.prepare("SELECT 1 FROM work_run_directories WHERE work_id=?").get(input.workId) !== undefined;
    });
    if (!alreadyCaptured) {
      try { await new WorkbenchWorkspaceProvisioner(this.dependencies).ensureManaged(input.workbenchId); }
      catch { throw new DomainError("work_run_directory_unavailable", "The working directory could not be prepared. Check directory access and retry."); }
    }
    const record = this.dependencies.database.transaction((db) => {
      const work = db.prepare("SELECT 1 FROM work_items WHERE work_id = ? AND workbench_id = ?").get(input.workId, input.workbenchId);
      if (work === undefined) throw new DomainError("workbench_context_not_found", "Work execution context was not found.");
      const binding = db.prepare(`SELECT b.kind, b.status, r.root_path FROM workbench_workspace_bindings b
        LEFT JOIN workbench_workspace_roots r ON r.workspace_ref = b.workspace_ref WHERE b.workbench_id = ?`).get(input.workbenchId);
      const existing = db.prepare("SELECT kind, root_path FROM work_run_directories WHERE work_id = ?").get(input.workId) as DirectoryRecord | undefined;
      if (existing !== undefined) return { ...existing,...(existing.kind === "MANAGED" && binding?.kind === "MANAGED" && typeof binding.root_path === "string"
        && path.relative(binding.root_path,path.dirname(existing.root_path)) === "runs" ? { managedRoot: binding.root_path } : {}) };
      const now = this.dependencies.clock.now().toISOString();
      const kind = binding?.kind === "BOUND" ? "BOUND" : "MANAGED";
      if (binding?.status !== "READY" || typeof binding.root_path !== "string") {
        throw new DomainError("workbench_workspace_not_ready", "The selected Workbench directory is unavailable.");
      }
      const rootPath = kind === "BOUND" ? binding.root_path : path.join(binding.root_path,"runs",`${now.replaceAll(":", "-")}_${randomUUID()}`);
      db.prepare(`INSERT INTO work_run_directories (work_id, workbench_id, kind, root_path, status, created_at)
        VALUES (?, ?, ?, ?, 'PROVISIONING', ?)`).run(input.workId, input.workbenchId, kind, rootPath, now);
      return { kind, root_path: rootPath, ...(kind === "MANAGED" ? { managedRoot: binding.root_path } : {}) };
    });
    try {
      if (record.kind === "MANAGED") {
        if (record.managedRoot !== undefined) {
          await mkdir(record.managedRoot,{ recursive: true });
          const parent = path.dirname(record.root_path);
          await mkdir(parent,{ recursive: true });
          if (path.relative(await realpath(record.managedRoot),await realpath(parent)) !== "runs") throw new Error("managed_run_root_invalid");
        }
        await mkdir(record.root_path, { recursive: true });
      }
      if (!(await stat(record.root_path)).isDirectory()) throw new Error("not_directory");
      if (record.managedRoot !== undefined && path.relative(await realpath(record.managedRoot),await realpath(record.root_path)) !== path.join("runs",path.basename(record.root_path))) throw new Error("managed_run_root_invalid");
    } catch {
      throw new DomainError("work_run_directory_unavailable", "The working directory could not be prepared. Check directory access and retry.");
    }
    const actualRoot = await realpath(record.root_path);
    this.dependencies.database.transaction((db) => {
      db.prepare("UPDATE work_run_directories SET status = 'READY', root_path = ? WHERE work_id = ? AND workbench_id = ?").run(actualRoot, input.workId, input.workbenchId);
    });
  }
}
