import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "../../application/ports/runtime-store.js";
import { DomainError } from "../../domain/errors.js";
import { assertGoalTurnCurrent, goalExecutionBlockedSql } from "./sqlite-goal-execution-guard.js";
import { assertGoalRequirementsReady, goalRequirementsCurrentSql } from "./sqlite-goal-requirements.js";
import { loadGoalCheckCandidate } from "./sqlite-goal-lifecycle.js";
import { SqliteWorkspaceLeaseManager } from "./sqlite-workspace-lease-manager.js";

interface Database {
  transaction<T>(operation: (db: DatabaseSync) => T): T;
}
export interface LeaderScope {
  workbenchId: string;
  goalId: string;
  turnId: string;
}

function requireActive(db: DatabaseSync, scope: LeaderScope, requiresCurrentRequirements = false) {
  assertGoalTurnCurrent(db, scope.turnId);
  const live = db
    .prepare(
      `SELECT COALESCE(t.leader_request_requirements_revision,t.requirements_revision) AS requirements_revision FROM joi_turns t JOIN joi_inbox_messages i USING(input_id)
    JOIN joi_inbox_messages g ON g.input_id=COALESCE(i.goal_input_id,i.input_id)
    WHERE t.turn_id=? AND t.workbench_id=? AND g.input_id=? AND t.status='RUNNING'
    AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM joi_goal_liveness l WHERE l.goal_input_id=g.input_id AND l.user_paused=1)
    AND NOT EXISTS (SELECT 1 FROM joi_goal_execution_gates e WHERE e.goal_input_id=g.input_id AND e.status <> 'OPEN')`,
    )
    .get(scope.turnId, scope.workbenchId, scope.goalId);
  if (!live) throw new DomainError("joi_leader_inactive", "The goal is paused or the turn is no longer active.");
  const revision = typeof live.requirements_revision === "number" ? live.requirements_revision : undefined;
  if (requiresCurrentRequirements) assertGoalRequirementsReady(db, scope.goalId, revision);
  return revision;
}

/** One decision per failed dispatch batch can reach the ordinary leader slot while siblings run. */
export function enqueueBranchReview(
  db: DatabaseSync,
  goalId: string,
  workbenchId: string,
  resultId: string,
  now: string,
): void {
  const batch = db
    .prepare(
      `SELECT a.dispatch_plan_id FROM work_results r JOIN dispatch_attempts a USING(action_id)
    JOIN work_items w ON w.work_id=r.work_id JOIN joi_inbox_messages g ON g.input_id=w.input_id
    WHERE r.result_id=? AND r.workbench_id=? AND w.input_id=? AND g.goal_input_id IS NULL AND g.status='CONSUMED'
      AND r.is_authoritative=1 AND r.is_late=0 AND w.status='FAILED' AND r.status IN ('FAILED','UNKNOWN')
      AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL
      AND EXISTS (SELECT 1 FROM work_items live WHERE live.input_id=w.input_id AND live.status='RUNNING')
      AND NOT EXISTS (SELECT 1 FROM joi_inbox_messages pending WHERE pending.goal_input_id=w.input_id
        AND pending.input_id GLOB 'joi_stability:branch:*' AND pending.status='PENDING')`,
    )
    .get(resultId, workbenchId, goalId);
  if (!batch) return;
  const candidate = loadGoalCheckCandidate(db, goalId, now);
  if (!candidate) return;
  const id = `joi_stability:branch:${goalId}:${String(batch.dispatch_plan_id)}`;
  const body =
    "A branch failed while another Work is still running. Inspect recent failures, active work and dependencies in the workbench. " +
    "Redirect a partner or dispatch independent work when it advances the original goal. Keep existing retries and evidence. " +
    "Do not replay uncertain side effects. If existing work already covers the next step, confirm the existing work and its next step.";
  const queued = db.prepare(
    `INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
    VALUES (?,?,?,'PENDING',?,?,?,?) ON CONFLICT DO NOTHING`,
  ).run(id, id, body, workbenchId, goalId, now, now);
  if (queued.changes > 0) db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
    VALUES (?,?,?,?,'INSPECT',?,'PENDING',?)`).run(id,id,goalId,candidate.epoch,candidate.businessSignature,now);
}

const directionStatus = `CASE WHEN d.observed_at IS NOT NULL THEN 'OBSERVED'
  WHEN EXISTS (SELECT 1 FROM joi_work_directions newer WHERE newer.run_id=d.run_id AND newer.sequence>d.sequence) THEN 'SUPERSEDED'
  WHEN NOT ${goalRequirementsCurrentSql("w.input_id","d.requirements_revision")} THEN 'SUPERSEDED'
  WHEN r.status<>'RUNNING' THEN 'ENDED_UNOBSERVED' ELSE 'QUEUED' END`;

export class SqliteJoiLeaderStore {
  readonly leases: SqliteWorkspaceLeaseManager;
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
  ) {
    this.leases = new SqliteWorkspaceLeaseManager({ database, clock, leader: true });
  }

  context(workbenchId: string, goalId: string): string {
    return this.database.transaction((db) => {
      const goal = db
        .prepare(
          "SELECT substr(g.body,1,800) AS objective,substr(m.destination,1,600) AS destination FROM joi_inbox_messages g LEFT JOIN joi_harness_maps m ON m.goal_input_id=g.input_id WHERE g.input_id=? AND g.workbench_id=? AND g.goal_input_id IS NULL",
        )
        .get(goalId, workbenchId);
      if (!goal) return "";
      const ready = db
        .prepare(
          `SELECT work_id AS id,substr(title,1,160) AS title FROM work_items w WHERE input_id=? AND workbench_id=? AND status IN ('READY','PLANNED')
        AND NOT EXISTS (SELECT 1 FROM work_dependencies d JOIN work_items p ON p.work_id=d.depends_on_work_id
        WHERE d.work_id=w.work_id AND p.status <> 'COMPLETED') ORDER BY created_at,work_id LIMIT 12`,
        )
        .all(goalId, workbenchId);
      const decisions = db
        .prepare(
          `SELECT decision_id AS id,kind,substr(summary,1,200) AS summary FROM joi_harness_decisions
        WHERE goal_input_id=? ORDER BY created_at DESC,decision_id DESC LIMIT 6`,
        )
        .all(goalId);
      const claims = db
        .prepare(
          `SELECT substr(json_extract(j.value,'$.statement'),1,240) AS capability,
        json_extract(j.value,'$.resultIds[0]') AS evidence FROM joi_current_goal_outcomes o,json_each(o.synthesis_state_json,'$.claims') j
        WHERE o.input_id=? AND json_extract(j.value,'$.verification')='VERIFIED' LIMIT 8`,
        )
        .all(goalId);
      const gaps = db
        .prepare(
          `SELECT substr(json_extract(j.value,'$.description'),1,200) AS description,
        json_extract(j.value,'$.advisory') AS advisory FROM joi_current_goal_outcomes o,json_each(o.synthesis_state_json,'$.unresolved') j
        WHERE o.input_id=? LIMIT 8`,
        )
        .all(goalId);
      const directions = db
        .prepare(
          `SELECT w.work_id AS workId,d.sequence AS revision,
        ${directionStatus} AS status
        FROM work_items w JOIN partner_runs r USING(work_id) JOIN joi_work_directions d USING(run_id)
        WHERE w.input_id=? AND w.workbench_id=? ORDER BY d.sequence DESC LIMIT 8`,
        )
        .all(goalId, workbenchId);
      const running = db
        .prepare(
          `SELECT w.work_id AS id,substr(w.title,1,160) AS title,w.status FROM work_items w
        WHERE w.input_id=? AND w.workbench_id=? AND w.status IN ('RUNNING','WAITING') ORDER BY w.updated_at DESC LIMIT 12`,
        )
        .all(goalId, workbenchId);
      const failed = db
        .prepare(
          `SELECT work_id AS id,substr(title,1,160) AS title FROM work_items
        WHERE input_id=? AND workbench_id=? AND status='FAILED' ORDER BY updated_at DESC LIMIT 6`,
        )
        .all(goalId, workbenchId);
      const latestResults = db
        .prepare(
          `SELECT r.result_id AS resultId,w.work_id AS workId,substr(w.title,1,160) AS title
        FROM work_items w JOIN work_results r USING(work_id) JOIN work_result_verifications v USING(result_id)
        WHERE w.input_id=? AND w.workbench_id=? AND w.status='COMPLETED' AND r.status='COMPLETED' AND v.status='PASSED'
          AND r.is_authoritative=1 AND r.is_late=0 AND r.action_id=(SELECT a.action_id FROM dispatch_attempts a
            WHERE a.work_id=w.work_id ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1)
        ORDER BY r.created_at DESC,r.result_id DESC LIMIT 8`,
        )
        .all(goalId, workbenchId);
      const leaderActions = db
        .prepare(
          `SELECT json_extract(payload_json,'$.tool') AS tool,
        COALESCE(json_extract(payload_json,'$.outcome'),'STARTED_UNCONFIRMED') AS outcome
        FROM outbox WHERE kind='joi.leader.tool' AND json_extract(payload_json,'$.goalId')=?
          AND json_extract(payload_json,'$.workbenchId')=? ORDER BY created_at DESC,rowid DESC LIMIT 6`,
        )
        .all(goalId, workbenchId);
      return JSON.stringify({
        destination: goal.destination,
        leaderActions,
        failed,
        latestResults,
        objective: goal.objective,
        capabilities: claims,
        ready,
        running,
        leaderDecisions: decisions,
        gaps,
        directions,
      });
    });
  }

  workspace(workbenchId: string) {
    return this.database.transaction((db) => {
      const row = db
        .prepare(
          `SELECT b.workspace_ref,r.root_path FROM workbench_workspace_bindings b
        JOIN workbench_workspace_roots r USING(workspace_ref) WHERE b.workbench_id=? AND b.status='READY'`,
        )
        .get(workbenchId);
      return row ? { ref: String(row.workspace_ref), root: String(row.root_path) } : undefined;
    });
  }

  direct(scope: LeaderScope, workId: string, instructions: string, actionId: string) {
    if (!instructions.trim() || instructions.length > 12000)
      throw new DomainError("joi_direction_invalid", "Supply a bounded direction.");
    return this.database.transaction((db) => {
      if(db.prepare('SELECT 1 FROM joi_goal_interjection_reviews WHERE turn_id=?').get(scope.turnId)!==undefined)
        throw new DomainError('goal_interjection_direction_forbidden','An interjection inspection cannot steer a running partner.');
      const revision = requireActive(db, scope, true);
      const prior = db
        .prepare(
          `SELECT d.sequence,d.instructions,${directionStatus} AS status,w.work_id,w.input_id FROM joi_work_directions d
        JOIN partner_runs r USING(run_id) JOIN work_items w ON w.work_id=r.work_id WHERE d.action_id=?`,
        )
        .get(actionId);
      if (prior) {
        if (prior.work_id !== workId || prior.input_id !== scope.goalId || prior.instructions !== instructions)
          throw new DomainError("joi_direction_conflict", "Direction identity already used.");
        return { revision: Number(prior.sequence), status: String(prior.status) };
      }
      const run = db
        .prepare(
          `SELECT r.run_id,p.engine FROM partner_runs r JOIN work_items w USING(work_id)
        JOIN partner_revisions p ON p.partner_revision_id=r.partner_revision_id
        WHERE w.work_id=? AND w.input_id=? AND w.workbench_id=? AND w.status='RUNNING' AND r.status='RUNNING' AND r.kind='LOCAL_PI'
        ORDER BY r.created_at DESC LIMIT 1`,
        )
        .get(workId, scope.goalId, scope.workbenchId);
      if (run?.engine !== "PI_CORE")
        throw new DomainError("work_direction_unavailable", "Live direction requires an active Pi partner turn.");
      const result = db
        .prepare("INSERT INTO joi_work_directions(action_id,run_id,instructions,issued_at,requirements_revision,turn_id) VALUES (?,?,?,?,?,?)")
        .run(actionId, String(run.run_id), instructions, this.clock.now().toISOString(), revision ?? null, scope.turnId);
      return { revision: Number(result.lastInsertRowid), status: "QUEUED" };
    });
  }

  observeDirection(actionId: string, workId: string) {
    return this.database.transaction((db) => {
      const row = db
        .prepare(
          `SELECT d.sequence,d.instructions FROM joi_work_directions d JOIN partner_runs r USING(run_id)
        JOIN work_items w ON w.work_id=r.work_id
        WHERE r.action_id=? AND r.work_id=? AND r.status='RUNNING' AND w.status='RUNNING'
          AND d.sequence=(SELECT MAX(last.sequence) FROM joi_work_directions last WHERE last.run_id=r.run_id)
          AND ${goalRequirementsCurrentSql("w.input_id","d.requirements_revision")}
          AND NOT ${goalExecutionBlockedSql("w.input_id")}`,
        )
        .get(actionId, workId);
      if (!row) return undefined;
      db.prepare("UPDATE joi_work_directions SET observed_at=? WHERE sequence=? AND observed_at IS NULL").run(
        this.clock.now().toISOString(),
        Number(row.sequence),
      );
      return { revision: Number(row.sequence), instructions: String(row.instructions) };
    });
  }

  async execute<T>(
    scope: LeaderScope,
    id: string,
    tool: string,
    args: unknown,
    accessMode: "READ" | "WRITE" | "NONE",
    expected: ReturnType<SqliteJoiLeaderStore["workspace"]>,
    signal: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ) {
    const key =
      "joi_tool:" +
      createHash("sha256")
        .update(JSON.stringify([scope.turnId, id]))
        .digest("hex");
    const digest = createHash("sha256")
      .update(JSON.stringify([tool, args]))
      .digest("hex");
    const requiresCurrentRequirements = accessMode === "WRITE" || (accessMode === "NONE" && tool !== "get_search_content" && tool !== "financial_calculate");
    const receipt = { ...scope, tool, digest };
    const now = this.clock.now().toISOString();
    this.database.transaction((db) => {
      requireActive(db, scope, requiresCurrentRequirements);
      if (db.prepare("SELECT 1 FROM outbox WHERE outbox_id=?").get(key))
        throw new DomainError(
          "joi_tool_already_claimed",
          "This call already has a durable receipt. Inspect the current state before further action.",
        );
      if (accessMode !== "NONE" && expected === undefined)
        throw new DomainError("workspace_unavailable", "Bind a workspace for file operations.");
      db.prepare(
        `INSERT INTO outbox(outbox_id,kind,payload_json,status,available_at,created_at,claim_owner)
        VALUES (?,'joi.leader.tool',?,'CLAIMED',?,?,'joi-leader')`,
      ).run(key, JSON.stringify(receipt), now, now);
    });
    const abort = new AbortController();
    const effective = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
    let timer: ReturnType<typeof setInterval> | undefined;
    let generation: number | undefined;
    let started = false;
    let succeeded = false;
    try {
      if (expected && accessMode !== "NONE") {
        const claim = { workId: key, workspaceRef: expected.ref, accessMode };
        const lease = await this.leases.acquire({
          ...claim,
          admit: (db) => {
            const binding = db
              .prepare(
                `SELECT root_path FROM workbench_workspace_roots r JOIN workbench_workspace_bindings b USING(workspace_ref)
            WHERE b.workbench_id=? AND r.workspace_ref=? AND b.status='READY'`,
              )
              .get(scope.workbenchId, expected.ref);
            if (binding?.root_path !== expected.root)
              throw new DomainError("workspace_unavailable", "Refresh the changed workspace binding.");
            return () => undefined;
          },
        });
        if (!lease)
          throw new DomainError(
            "workspace_busy",
            "A partner holds this workspace. Continue independent work or retry after release.",
          );
        generation = lease.generation;
        timer = setInterval(() => {
          void this.leases
            .renew({ ...claim, generation: lease.generation })
            .then((live) => {
              if (!live) abort.abort();
            })
            .catch(() => abort.abort());
        }, 30_000);
      }
      effective.throwIfAborted();
      this.database.transaction((db) => requireActive(db, scope, requiresCurrentRequirements));
      started = true;
      const result = await operation(effective);
      succeeded = true;
      return result;
    } finally {
      if (timer) clearInterval(timer);
      if (generation !== undefined) await this.leases.release(key, generation);
      this.database.transaction((db) => {
        if (started)
          db.prepare("UPDATE outbox SET status='DONE',claim_owner=NULL,payload_json=? WHERE outbox_id=?").run(
            JSON.stringify({ ...receipt, outcome: succeeded ? "RETURNED" : "FAILED_OR_UNKNOWN" }),
            key,
          );
        else db.prepare("DELETE FROM outbox WHERE outbox_id=?").run(key);
      });
    }
  }
}
