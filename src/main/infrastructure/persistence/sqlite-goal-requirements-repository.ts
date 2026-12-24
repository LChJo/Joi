/* SQLite is synchronous; the application port remains asynchronous. */
/* eslint-disable @typescript-eslint/require-await */
import type { DatabaseSync } from "node:sqlite";
import { GOAL_SOURCE_PAGE_CHARS, type GoalRequirementsRepository } from "../../application/ports/goal-requirements.js";
import { mergeGoalRequirements, RequirementSourceError, type GoalRequirements, type RequirementSource, type RequirementsUpdate } from "../../domain/work/goal-requirements.js";
import { DomainError } from "../../domain/errors.js";

import { appendGoalRequirementSource, loadGoalRequirements, assertGoalRequirementsReady, pendingDesktopReply } from "./sqlite-goal-requirements.js";
import { assignedGoalReplyWork, registerGoalReplyAction, withdrawGoalReplyAction } from "./sqlite-goal-reply-work.js";
import { applyReplyHistoryCorrections, recordGoalReplyChanges } from "./sqlite-goal-requirement-history.js";
import { enqueueGoalResultSynthesis } from "./sqlite-goal-result-synthesis.js";
import { enqueueGoalRequirementsReview } from "./sqlite-goal-requirements-review.js";
import { assertGoalTurnCurrent } from "./sqlite-goal-execution-guard.js";
import { assertInterjectionSourceProcessing, pendingInterjections } from "./sqlite-goal-interjections.js";
export { appendGoalRequirementSource, loadGoalRequirements, assertGoalRequirementsReady, goalRequirementsCurrentSql } from "./sqlite-goal-requirements.js";

interface TransactionalDatabase { transaction<T>(operation: (database: DatabaseSync) => T): T }

function recordSourcePage(db: DatabaseSync, input: { goalInputId: string; sourceRevision: number; offset: number; turnId?: string }, next: number) {
  db.prepare("UPDATE joi_goal_requirement_sources SET read_offset = MAX(read_offset, ?) WHERE goal_input_id = ? AND source_revision = ?")
    .run(next, input.goalInputId, input.sourceRevision);
  if (input.turnId !== undefined && next > input.offset) db.prepare(`INSERT OR IGNORE INTO joi_goal_requirement_source_reads
    (turn_id,goal_input_id,source_revision,start_offset,end_offset) VALUES (?,?,?,?,?)`)
    .run(input.turnId, input.goalInputId, input.sourceRevision, input.offset, next);
}

function assertSourceReadTurn(db: DatabaseSync, input: { goalInputId: string; workbenchId: string; turnId: string }): void {
  const turn = db.prepare(`SELECT 1 FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id=t.input_id
    WHERE t.turn_id=? AND t.status='RUNNING' AND t.workbench_id=? AND COALESCE(i.goal_input_id,i.input_id)=?`)
    .get(input.turnId, input.workbenchId, input.goalInputId);
  if (turn === undefined) throw new DomainError("goal_requirements_scope_invalid", "Read the requirement source in the running Turn belonging to this goal.");
}

function assertTurnSourceRead(db: DatabaseSync, goalInputId: string, turnId: string, source: RequirementSource): void {
  const pages = db.prepare(`SELECT start_offset,end_offset FROM joi_goal_requirement_source_reads
    WHERE turn_id=? AND goal_input_id=? AND source_revision=? AND start_offset<? AND end_offset>? ORDER BY start_offset`)
    .all(turnId, goalInputId, source.sourceRevision, source.end, source.start);
  let covered = source.start;
  for (const page of pages) {
    if (Number(page.start_offset) > covered) break;
    covered = Math.max(covered, Number(page.end_offset));
    if (covered >= source.end) return;
  }
  throw new DomainError("goal_requirements_repair_source_unread", "Reread the entire original requirement span in this Turn before using its receipt.");
}

export class SqliteGoalRequirementsRepository implements GoalRequirementsRepository {
  constructor(private readonly database: TransactionalDatabase) {}

  async ensure(input: { goalInputId: string; workbenchId: string; executionPrompt?: string; executionKey?: string }): Promise<GoalRequirements> {
    return this.database.transaction(db => {
      const goal = db.prepare("SELECT body, workbench_id, automation_routine_id, updated_at FROM joi_inbox_messages WHERE input_id = ?").get(input.goalInputId) as { body: string; workbench_id: string | null; automation_routine_id: string | null; updated_at: string } | undefined;
      if (goal === undefined || (goal.workbench_id !== null && goal.workbench_id !== input.workbenchId)) throw new DomainError("goal_requirements_scope_invalid", "The goal is unavailable in this workbench.");
      // A goal can legitimately move between workbenches — archiving one asks the user to pick
      // another — so the contract follows the goal instead of pinning a workbench it has left,
      // which would fail every later turn before the model ever ran.
      db.prepare("UPDATE joi_goal_requirements SET workbench_id = ? WHERE goal_input_id = ? AND workbench_id <> ?")
        .run(input.workbenchId, input.goalInputId, input.workbenchId);
      const existing = loadGoalRequirements(db, input.goalInputId, input.workbenchId, input.executionKey);
      const source = db.prepare("SELECT 1 FROM joi_goal_requirement_sources WHERE goal_input_id = ? LIMIT 1").get(input.goalInputId);
      if (source === undefined) {
        if (goal.automation_routine_id !== null && input.executionPrompt === undefined) throw new DomainError("goal_requirements_routine_unavailable", "Load the actual Routine prompt first.");
        const routine = goal.automation_routine_id === null ? undefined : db.prepare("SELECT target_kind FROM joi_automations WHERE routine_id = ?").get(goal.automation_routine_id);
        if (routine?.target_kind === "GOAL_CONTINUATION") appendGoalRequirementSource(db, input.goalInputId, goal.body, "LEGACY");
        appendGoalRequirementSource(db, input.goalInputId, input.executionPrompt ?? goal.body, input.executionPrompt === undefined ? "LEGACY" : "ROUTINE", input.executionKey);
      }
      if (input.executionKey !== undefined && input.executionPrompt !== undefined) appendGoalRequirementSource(db, input.goalInputId, input.executionPrompt, "ROUTINE", input.executionKey);
      if (existing !== null) {
        applyReplyHistoryCorrections(db, input.goalInputId, goal.updated_at);
        const refreshed = loadGoalRequirements(db, input.goalInputId, input.workbenchId, input.executionKey);
        if (refreshed === null) throw new DomainError("goal_requirements_snapshot_missing", "The goal's requirements snapshot is missing.");
        return refreshed;
      }
      db.prepare("INSERT INTO joi_goal_requirements (goal_input_id, workbench_id) VALUES (?, ?)").run(input.goalInputId, input.workbenchId);
      db.prepare("INSERT INTO joi_goal_requirement_snapshots (goal_input_id, revision, requirements_json) VALUES (?, 0, '[]')").run(input.goalInputId);
      const saved = loadGoalRequirements(db, input.goalInputId, input.workbenchId, input.executionKey);
      if (saved === null) throw new DomainError("goal_requirements_snapshot_missing", "The goal's requirements snapshot is missing.");
      return saved;
    });
  }

  async load(goalInputId: string, workbenchId?: string, requestingTurnId?: string): Promise<GoalRequirements | null> {
    return this.database.transaction(db => {
      const contract = loadGoalRequirements(db, goalInputId, workbenchId);
      if (requestingTurnId !== undefined && contract !== null) {
        db.prepare(`UPDATE joi_turns SET leader_request_requirements_revision=?
          WHERE turn_id=? AND workbench_id=? AND status='RUNNING' AND leader_request_requirements_revision IS NOT ?
          AND EXISTS (SELECT 1 FROM joi_inbox_messages i WHERE i.input_id=joi_turns.input_id AND COALESCE(i.goal_input_id,i.input_id)=?)`)
          .run(contract.revision, requestingTurnId, contract.workbenchId, contract.revision, goalInputId);
      }
      return contract;
    });
  }

  async assertReady(goalInputId: string, expectedRevision?: number): Promise<GoalRequirements | null> {
    return this.database.transaction(db => assertGoalRequirementsReady(db, goalInputId, expectedRevision));
  }

  async checkpointTurn(goalInputId: string, turnId: string, expectedRevision: number): Promise<void> {
    this.database.transaction(db => {
      assertGoalRequirementsReady(db, goalInputId, expectedRevision);
      const updated = db.prepare(`UPDATE joi_turns SET requirements_revision = ? WHERE turn_id = ? AND status = 'RUNNING'
        AND EXISTS (SELECT 1 FROM joi_inbox_messages i WHERE i.input_id = joi_turns.input_id AND COALESCE(i.goal_input_id, i.input_id) = ?)`)
        .run(expectedRevision, turnId, goalInputId);
      if (updated.changes !== 1) throw new DomainError("goal_requirements_scope_invalid", "The running turn does not belong to this goal.");
    });
  }

  async presentInitialSource(input: { goalInputId: string; workbenchId: string; turnId: string; text: string }) {
    if (!input.text || input.text.length > GOAL_SOURCE_PAGE_CHARS) return false;
    return this.database.transaction(db => {
      // Only the original running turn can reuse an exact, complete prompt. New sources still need their own review.
      const row = db.prepare(`SELECT s.body FROM joi_goal_requirement_sources s
        JOIN joi_goal_requirements g ON g.goal_input_id=s.goal_input_id
        JOIN joi_turns t ON t.input_id=s.goal_input_id AND t.workbench_id=g.workbench_id
        WHERE s.goal_input_id=? AND g.workbench_id=? AND t.turn_id=? AND t.status='RUNNING'
          AND g.revision=0 AND g.processed_source_revision=0 AND s.source_revision=1 AND s.kind<>'ROUTINE'
          AND NOT EXISTS (SELECT 1 FROM joi_goal_requirement_sources later
            WHERE later.goal_input_id=s.goal_input_id AND later.source_revision>1)`)
        .get(input.goalInputId, input.workbenchId, input.turnId);
      if (row?.body !== input.text) return false;
      recordSourcePage(db, { goalInputId: input.goalInputId, turnId: input.turnId, sourceRevision: 1, offset: 0 }, input.text.length);
      return true;
    });
  }

  async presentContinuationSource(input: {
    goalInputId: string; workbenchId: string; turnId: string; text: string; requirementsRevision: number; sourceRevision: number;
  }) {
    if (!input.text.trim() || input.text.length > GOAL_SOURCE_PAGE_CHARS) return undefined;
    return this.database.transaction(db => {
      if (pendingDesktopReply(db, input) !== input.text) return undefined;
      recordSourcePage(db, { ...input, offset: 0 }, input.text.length);
      return { requirementsRevision: input.requirementsRevision, source: { sourceRevision: input.sourceRevision, start: 0, end: input.text.length } };
    });
  }

  async readSource(input: { goalInputId: string; workbenchId: string; sourceRevision: number; offset: number; turnId?: string }) {
    return this.database.transaction(db => {
      const contract = loadGoalRequirements(db, input.goalInputId, input.workbenchId);
      if (contract === null) throw new DomainError("goal_requirements_unavailable", "Initialize this goal before reading sources.");
      if (input.turnId !== undefined) {
        assertSourceReadTurn(db, { ...input, turnId: input.turnId });
        assertInterjectionSourceProcessing(db,input.goalInputId,input.turnId,input.sourceRevision);
      }
      const row = db.prepare("SELECT body, read_offset FROM joi_goal_requirement_sources WHERE goal_input_id = ? AND source_revision = ?").get(input.goalInputId, input.sourceRevision) as { body: string; read_offset: number } | undefined;
      if (row === undefined || !Number.isInteger(input.offset) || input.offset < 0 || input.offset > row.body.length || input.offset > row.read_offset) {
        throw new DomainError("goal_requirements_source_invalid", "Read the source sequentially from offset zero.");
      }
      let next = Math.min(row.body.length, input.offset + GOAL_SOURCE_PAGE_CHARS);
      // Never end a page between the halves of a surrogate pair: a lone surrogate reaches the model
      // as half a character it can neither read nor quote back, so the citation it returns for that
      // page fails to resolve against the source it was just shown.
      const lastCodeUnit = row.body.charCodeAt(next - 1);
      if (next < row.body.length && lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) next -= 1;
      recordSourcePage(db, input, next);
      const assignedWork = assignedGoalReplyWork(db, input.goalInputId, input.sourceRevision);
      const interjection=db.prepare(`SELECT j.accepted_epoch,l.epoch FROM joi_goal_interjections j JOIN joi_goal_liveness l ON l.goal_input_id=j.goal_input_id WHERE j.goal_input_id=? AND j.source_revision=?`).get(input.goalInputId,input.sourceRevision);
      return { ...(assignedWork.length ? { assignedWork } : {}), text: row.body.slice(input.offset, next), sourceRevision: input.sourceRevision, totalChars: row.body.length,
        ...(interjection===undefined?{}:{interjection:{acceptedEpoch:Number(interjection.accepted_epoch),currentEpoch:Number(interjection.epoch)}}),
        ...(next < row.body.length ? { nextOffset: next } : {}) };
    });
  }

  async update(input: RequirementsUpdate & { turnId?: string; requireReplyImpact?: boolean; repeat?: true }): Promise<GoalRequirements> {
    return this.database.transaction(db => {
      const current = loadGoalRequirements(db, input.goalInputId, input.workbenchId);
      if (current === null) throw new DomainError("goal_requirements_unavailable", "Initialize this goal first.");
      if (input.repeat) {
        const [source] = input.delegatedActions ?? [];
        if (!input.turnId || !source || input.delegatedActions?.length !== 1 || source.start !== 0
          || source.sourceRevision !== input.processedSourceRevision || input.upserts.length || input.retirements.length
          || input.expiredExecutionRepairs?.length || input.withdrawDelegations?.length) {
          throw new DomainError("goal_requirements_source_invalid", "Only a complete, unchanged repeat may use the current reply receipt.");
        }
        assertGoalTurnCurrent(db, input.turnId);
        const reply = pendingDesktopReply(db, { goalInputId: input.goalInputId, workbenchId: input.workbenchId, turnId: input.turnId,
          requirementsRevision: input.expectedRevision, sourceRevision: input.processedSourceRevision });
        if (reply === undefined) {
          throw new DomainError("goal_requirements_stale", "Read the latest input and its assigned Work before proceeding.");
        }
        if (source.end !== reply.length) {
          throw new DomainError("goal_requirements_source_invalid", "Bind the complete supplied reply to its owner.");
        }
        assertTurnSourceRead(db, input.goalInputId, input.turnId, source);
      }
      assertInterjectionSourceProcessing(db,input.goalInputId,input.turnId,input.processedSourceRevision);
      const requirements = mergeGoalRequirements(current, { ...input, upserts: input.upserts.map(change => {
        const requirement = { ...change };
        delete requirement.historyKind;
        delete requirement.goalImpact;
        if (input.requireReplyImpact && change.lifetime !== "EXECUTION" && change.source.sourceRevision > 1) {
          const source = db.prepare("SELECT kind FROM joi_goal_requirement_sources WHERE goal_input_id=? AND source_revision=?")
            .get(input.goalInputId, change.source.sourceRevision);
          const matches = change.goalImpact === "FINAL_ACCEPTANCE" && change.kind !== "PREFERENCE"
            || change.goalImpact === "CONTINUING_RULE" && change.kind === "CONSTRAINT"
            || change.goalImpact === "CONTINUING_PREFERENCE" && change.kind === "PREFERENCE";
          if (source?.kind === "USER" && !matches) {
            throw new DomainError("goal_requirements_reply_impact", "Identify the continuing effect of a durable user requirement.");
          }
        }
        return requirement;
      }) });
      const unread = db.prepare("SELECT 1 FROM joi_goal_requirement_sources WHERE goal_input_id = ? AND source_revision > ? AND source_revision <= ? AND read_offset < body_chars LIMIT 1")
        .get(input.goalInputId, current.processedSourceRevision, input.processedSourceRevision);
      if (unread !== undefined) throw new DomainError("goal_requirements_sources_unread", "Read every page of all new user sources first.");
      for (const change of [...input.upserts, ...input.retirements, ...input.expiredExecutionRepairs ?? [], ...input.withdrawDelegations ?? [], ...(input.delegatedActions ?? []).map(source => ({ source }))]) {
        const { sourceRevision, start, end } = change.source;
        const source = db.prepare("SELECT body, read_offset FROM joi_goal_requirement_sources WHERE goal_input_id = ? AND source_revision = ?")
          .get(input.goalInputId, sourceRevision) as { body: string; read_offset: number } | undefined;
        if (source === undefined || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > source.body.length
          || end > source.read_offset || sourceRevision > current.sourceRevision) throw new RequirementSourceError("INVALID_SPAN", "Cite a valid, read span in this goal's trusted user input.");
      }
      const repairs = input.expiredExecutionRepairs ?? [];
      if (repairs.length > 0) {
        if (input.turnId === undefined) throw new DomainError("goal_requirements_repair_source_unread", "Reread the original source in the running Turn before repairing its scope.");
        assertSourceReadTurn(db, { ...input, turnId: input.turnId });
        assertGoalTurnCurrent(db, input.turnId);
        for (const repair of repairs) assertTurnSourceRead(db, input.goalInputId, input.turnId, repair.source);
      }
      if (requirements.length === 0 && current.revision === 0) throw new DomainError("goal_requirements_invalid", "Record the user's objective or delivery requirements before acknowledging the input.");
      // The merge retains object identity for unchanged rules, including repeated corrections.
      const changed = requirements.length !== current.requirements.length || requirements.some((item, index) => item !== current.requirements[index]);
      const revision = current.revision + (changed ? 1 : 0);
      if (input.turnId !== undefined) assertSourceReadTurn(db, { ...input, turnId: input.turnId });
      recordGoalReplyChanges(db, current, requirements, input, revision);
      for (const source of input.delegatedActions ?? []) {
        if (!input.turnId || source.sourceRevision > input.processedSourceRevision) {
          throw new DomainError("goal_requirements_source_invalid", "Classify the complete reply before assigning its action.");
        }
        registerGoalReplyAction(db, input.goalInputId, source);
      }
      for (const correction of input.withdrawDelegations ?? []) {
        const revision = correction.source.sourceRevision;
        if (!input.turnId || !correction.explicitUserCorrection || revision <= current.processedSourceRevision || revision > input.processedSourceRevision
          || revision <= correction.action.sourceRevision) throw new DomainError("goal_requirements_source_invalid", "Cite a newer explicit user correction.");
        withdrawGoalReplyAction(db, input.goalInputId, correction.action, revision);
      }
      if (changed) db.prepare("INSERT INTO joi_goal_requirement_snapshots (goal_input_id, revision, requirements_json) VALUES (?, ?, ?)").run(input.goalInputId, revision, JSON.stringify(requirements));
      for (const repair of repairs) db.prepare(`INSERT INTO joi_goal_requirement_scope_repairs
        (goal_input_id,requirements_revision,requirement_id,turn_id,source_revision,start_offset,end_offset) VALUES (?,?,?,?,?,?,?)`)
        .run(input.goalInputId, revision, repair.id, input.turnId ?? null, repair.source.sourceRevision, repair.source.start, repair.source.end);
      db.prepare("UPDATE joi_goal_requirements SET revision = ?, processed_source_revision = ? WHERE goal_input_id = ?").run(revision, input.processedSourceRevision, input.goalInputId);
      if (changed) {
        db.prepare("UPDATE joi_harness_maps SET reviewed_revision = 0, reviewed_requirements_revision = NULL, status = CASE WHEN status = 'CLEARED' THEN 'ACTIVE' ELSE status END, cleared_at = NULL, feedback_recorded_at = NULL, revision = revision + 1 WHERE goal_input_id = ?").run(input.goalInputId);
      }
      const saved = loadGoalRequirements(db, input.goalInputId, input.workbenchId);
      if (saved === null) throw new DomainError("goal_requirements_snapshot_missing", "The goal's requirements snapshot is missing.");
      if (saved.status === "READY" && !pendingInterjections(db,input.goalInputId)) {
        const goal = db.prepare("SELECT updated_at FROM joi_inbox_messages WHERE input_id = ?").get(input.goalInputId);
        if (typeof goal?.updated_at !== "string") throw new DomainError("goal_requirements_goal_missing", "The goal's inbox row is missing.");
        enqueueGoalResultSynthesis(db, input.goalInputId, input.workbenchId, goal.updated_at);
        enqueueGoalRequirementsReview(db, saved, goal.updated_at);
      }
      return saved;
    });
  }

  async resolveSource(input: { goalInputId: string; workbenchId: string; sourceRevision: number; quote: string; start?: number }) {
    return this.database.transaction(db => {
      if (loadGoalRequirements(db, input.goalInputId, input.workbenchId) === null) throw new DomainError("goal_requirements_unavailable", "Initialize this goal first.");
      const row = db.prepare("SELECT body, read_offset FROM joi_goal_requirement_sources WHERE goal_input_id = ? AND source_revision = ?")
        .get(input.goalInputId, input.sourceRevision) as { body: string; read_offset: number } | undefined;
      if (row === undefined || input.quote.trim() === "" || input.quote.length > 1000) throw new RequirementSourceError("INVALID_SPAN", "Cite a bounded exact quote from a trusted user source.");
      const start = input.start ?? row.body.indexOf(input.quote);
      const end = start + input.quote.length;
      if (row.read_offset < row.body.length && (start < 0 || end > row.read_offset))
        throw new RequirementSourceError("UNREAD_SOURCE", "Read the remaining source pages before citing a span.");
      if (start < 0 || !Number.isInteger(start) || end > row.read_offset || row.body.slice(start, end) !== input.quote)
        throw new RequirementSourceError("QUOTE_MISMATCH", "Use an exact quote and its UTF-16 start offset from a read page.");
      if (input.start === undefined && row.body.includes(input.quote, start + 1))
        throw new RequirementSourceError("AMBIGUOUS_QUOTE", "The quote occurs more than once. Provide its UTF-16 start offset.");
      return { sourceRevision: input.sourceRevision, start, end };
    });
  }
}
