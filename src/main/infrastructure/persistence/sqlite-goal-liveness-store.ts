/* eslint-disable @typescript-eslint/require-await */
import type { DatabaseSync } from "node:sqlite";
import type { GoalLivenessStore, GoalCheckIdentity, GoalCheckCandidate, GoalCheckDecision, GoalPartnerInspectionStore, GoalPartnerInspectionQuery, GoalInspectionCapacityReader } from "../../application/ports/goal-liveness.js";
import { GOAL_CHECK_INTERVAL_MILLIS, GOAL_NO_PROGRESS_LIMIT } from "../../domain/work/goal-lifecycle.js";
import { transitionGoalControl } from "../../domain/work/goal-control-transition.js";
import { loadGoalCheckCandidate, queryGoalLifecycle } from "./sqlite-goal-lifecycle.js";
import { reconcileInterruptedDependencies } from "./sqlite-work-dependency-cascade.js";
import { unresolvedWorkFailureSql, workRecoveryHighWaterSql } from "./sqlite-work-recovery-state.js";
import { enqueueGoalResultSynthesis } from "./sqlite-goal-result-synthesis.js";
import { queryGoalPartnerInspection } from "./sqlite-goal-partner-inspection.js";
import { joiUserGoalRootSql } from "./sqlite-joi-runnable.js";
import { finalizeGoalWithAvailableEvidence } from "./sqlite-goal-liveness-finalization.js";
import { raiseGoalContinuationDecision } from "./sqlite-goal-continuation-decision.js";
import { INTERJECTION_INTENT_PREFIX, interjectionBatch, recordInterjectionInspection, reviewInterjections } from "./sqlite-goal-interjections.js";
import { loadGoalRequirements } from './sqlite-goal-requirements.js';
import { enqueueGoalRequirementsReview } from './sqlite-goal-requirements-review.js';
import { assertGoalTurnCurrent } from "./sqlite-goal-execution-guard.js";
import { DomainError } from "../../domain/errors.js";
import { hasCurrentGoalSynthesisCoverage } from "./sqlite-goal-synthesis-state.js";
import { admitCurrentGoalReviewInTransaction } from "./sqlite-joi-harness-repository.js";

interface Database { transaction<T>(operation: (db: DatabaseSync) => T): T }

export class SqliteGoalLivenessStore implements GoalLivenessStore, GoalPartnerInspectionStore {
  constructor(private readonly database: Database,private readonly capacity?: GoalInspectionCapacityReader) {}

  async load(goalInputId: string, now = new Date().toISOString()) {
    return this.database.transaction(db => queryGoalLifecycle(db,goalInputId,now));
  }

  async inspectPartners(input: GoalPartnerInspectionQuery) {
    return this.database.transaction(db => {
      const page=queryGoalPartnerInspection(db,input,new Date().toISOString());
      if (this.capacity!==undefined) page.capacity=this.capacity.inspectCapacity(page.items.flatMap(item => item.partnerId===undefined ? [] : [item.partnerId]));
      const cutoff=input.turnId===undefined ? undefined : input.mode!=='DEPENDENCIES'&&input.workId===undefined&&input.cursor===undefined
        ? recordInterjectionInspection(db,input.goalInputId,input.turnId) : interjectionBatch(db,input.turnId,input.goalInputId);
      const first=cutoff===undefined?undefined:db.prepare('SELECT MIN(source_revision) AS n FROM joi_goal_interjections WHERE goal_input_id=? AND reviewed_at IS NULL AND source_revision<=?').get(input.goalInputId,cutoff)?.n;
      return {...page,...(cutoff===undefined ? {} : {interjectionBatch:{cutoffSourceRevision:cutoff,firstSourceRevision:Number(first??cutoff)}})};
    });
  }

  async recheckCoverage(input: { goalInputId: string; workbenchId: string; turnId: string; resultRevision: number; requirementsRevision: number; now: string }): Promise<{status:"QUEUED";inputId:string}> {
    return this.database.transaction(db => {
      assertGoalTurnCurrent(db,input.turnId);
      const owner=db.prepare(`SELECT s.epoch,g.workbench_id,rs.revision,rs.synthetic_input_id,req.revision AS requirements_revision,intent.input_id
        FROM joi_main_turn_supervision s JOIN joi_goal_intents intent ON intent.input_id=s.input_id AND intent.epoch=s.epoch
        JOIN joi_goal_liveness l ON l.goal_input_id=s.goal_input_id AND l.epoch=s.epoch
        JOIN joi_inbox_messages g ON g.input_id=s.goal_input_id
        JOIN joi_goal_result_sets rs ON rs.original_input_id=g.input_id
        JOIN joi_goal_requirements req ON req.goal_input_id=g.input_id
        WHERE s.turn_id=? AND s.goal_input_id=? AND intent.kind='RECONCILE' AND intent.input_id GLOB 'joi_stability:blocked-next-step:*' AND s.state='RUNNING'
          AND g.canceled_at IS NULL AND g.dismissed_at IS NULL AND g.failed_at IS NULL AND g.status='CONSUMED'
          AND l.user_paused=0 AND l.paused_reason IS NULL`).get(input.turnId,input.goalInputId);
      if(owner?.workbench_id!==input.workbenchId||owner.revision!==input.resultRevision||owner.requirements_revision!==input.requirementsRevision)
        throw new DomainError("goal_recheck_coverage_unavailable","Only a current reconciliation owner can recheck this exact evidence and requirements revision.");
      const stableId=`joi_result_input:goal:${input.goalInputId}:r${String(input.resultRevision)}:q${String(input.requirementsRevision)}:judgment:e${String(owner.epoch)}:coverage`;
      const previous=db.prepare("SELECT status,failed_at FROM joi_inbox_messages WHERE input_id=?").get(stableId);
      if(previous!==undefined) {
        if(previous.status==="PENDING"&&previous.failed_at===null&&owner.synthetic_input_id===stableId)return {status:"QUEUED",inputId:stableId};
        throw new DomainError("goal_recheck_coverage_exhausted","A fresh synthesis judgment already ran for these versions in this epoch. Inspect its result; supplement a verified gap or ask for a real decision instead of repeating it.");
      }
      const candidate=loadGoalCheckCandidate(db,input.goalInputId,input.now,input.turnId,this.capacity);
      if(candidate?.blockedNextStep?.reasonCode!=="goal_synthesis_coverage_incomplete"||candidate.hasPendingInput||candidate.facts.main!==undefined
        ||candidate.facts.activeWorkCount>0||candidate.facts.waitingUser||candidate.facts.stopState||candidate.hasPendingInterjections||hasCurrentGoalSynthesisCoverage(db,input.goalInputId))
        throw new DomainError("goal_recheck_coverage_unavailable","No current ownerless incomplete-coverage obligation permits a new synthesis judgment.");
      const queued=enqueueGoalResultSynthesis(db,input.goalInputId,input.workbenchId,input.now,undefined,true,Number(owner.epoch));
      if(queued!==stableId)throw new DomainError("goal_recheck_coverage_unavailable","The current synthesis admission gate did not allow a new judgment.");
      return {status:"QUEUED",inputId:queued};
    });
  }

  async reviewInterjections(input: Parameters<typeof reviewInterjections>[1]) {
    return this.database.transaction(db=>{
      const receipt=reviewInterjections(db,input);
      const goal=db.prepare('SELECT workbench_id,reopened_at FROM joi_inbox_messages WHERE input_id=?').get(input.goalInputId);
      if(typeof goal?.workbench_id==='string'&&!db.prepare('SELECT 1 FROM joi_goal_interjections WHERE goal_input_id=? AND reviewed_at IS NULL').get(input.goalInputId)) {
        db.prepare(`UPDATE joi_goal_intents SET status='COMPLETED',receipt_kind='WAIT_CONFIRMED',receipt_reference=?,completed_at=? WHERE goal_input_id=?
          AND input_id GLOB 'joi_stability:interjections:*' AND status='PENDING' AND input_id IN(SELECT input_id FROM joi_inbox_messages WHERE status='PENDING')`).run(input.turnId,input.now,input.goalInputId);
        db.prepare(`UPDATE joi_inbox_messages SET status='CONSUMED',updated_at=? WHERE goal_input_id=? AND status='PENDING' AND input_id GLOB 'joi_stability:interjections:*'`).run(input.now,input.goalInputId);
        enqueueGoalResultSynthesis(db,input.goalInputId,goal.workbench_id,input.now,typeof goal.reopened_at==='string'?goal.reopened_at:undefined);
        const contract=loadGoalRequirements(db,input.goalInputId,goal.workbench_id);
        if(contract!==null)enqueueGoalRequirementsReview(db,contract,input.now);
      }
      return {...receipt,pendingAfterBatch:db.prepare('SELECT 1 FROM joi_goal_interjections WHERE goal_input_id=? AND reviewed_at IS NULL').get(input.goalInputId)!==undefined};
    });
  }

  async listDue(input: { now: string; limit: number }): Promise<GoalCheckIdentity[]> {
    return this.database.transaction(db => {
      const rows = db.prepare(`SELECT l.goal_input_id,l.epoch,l.check_version FROM joi_goal_liveness l JOIN joi_inbox_messages i ON i.input_id=l.goal_input_id
        WHERE (l.next_check_at<=? OR l.next_check_at>?) AND i.dismissed_at IS NULL
          AND ${joiUserGoalRootSql("i")}
          AND (i.workbench_id IS NULL OR EXISTS(SELECT 1 FROM workbenches wb WHERE wb.workbench_id=i.workbench_id AND wb.status='ACTIVE'))
        ORDER BY l.next_check_at,l.goal_input_id LIMIT ?`).all(input.now,new Date(Date.parse(input.now)+GOAL_CHECK_INTERVAL_MILLIS).toISOString(),Math.max(1,Math.min(100,input.limit)));
      return rows.map(row => ({ goalInputId: String(row.goal_input_id),epoch: Number(row.epoch),checkVersion: Number(row.check_version) }));
    });
  }

  async loadCandidate(identity: GoalCheckIdentity, now: string): Promise<GoalCheckCandidate | undefined> {
    return this.database.transaction(db => {
      if(!isUserGoal(db,identity.goalInputId))return undefined;
      const candidate=loadGoalCheckCandidate(db,identity.goalInputId,now,undefined,this.capacity);
      return candidate?.epoch===identity.epoch && candidate.checkVersion===identity.checkVersion ? candidate : undefined;
    });
  }

  async failCheck(identity: GoalCheckIdentity, failure: { now: string; reasonCode: string }): Promise<void> {
    this.database.transaction(db => {
      if(!isUserGoal(db,identity.goalInputId))return;
      const current=loadGoalCheckCandidate(db,identity.goalInputId,failure.now,undefined,this.capacity);
      if (current?.epoch!==identity.epoch || current.checkVersion!==identity.checkVersion) return;
      const decision=transitionGoalControl(current,{kind:'CHECK_FAILED',now:failure.now});
      db.prepare(`UPDATE joi_goal_liveness SET authority='LIVENESS',check_version=check_version+1,check_failure_count=?,
        last_check_error=?,last_checked_at=?,next_check_at=?,updated_at=?
        WHERE goal_input_id=? AND epoch=? AND check_version=?`).run(decision.inspectionFailureCount,"goal_inspection_failed",failure.now,
        decision.nextCheckAt ?? null,failure.now,
        identity.goalInputId,identity.epoch,identity.checkVersion);
    });
  }

  async applyCheck(input: { candidate: GoalCheckCandidate; decision: GoalCheckDecision; now: string }): Promise<boolean> {
    return this.database.transaction(db => {
      const { candidate, decision, now } = input;
      if(!isUserGoal(db,candidate.goalInputId))return false;
      // A preserved queue cannot outlive a predecessor whose bounded recovery admits no further attempt.
      reconcileInterruptedDependencies(db,candidate.goalInputId,now);
      const current = loadGoalCheckCandidate(db,candidate.goalInputId,now,undefined,this.capacity);
      if (current?.epoch!==candidate.epoch || current.checkVersion!==candidate.checkVersion
        || current.factSignature!==candidate.factSignature || current.healthyExecution!==candidate.healthyExecution) return false;
      const changed = db.prepare(`UPDATE joi_goal_liveness SET authority='LIVENESS',check_version=check_version+1,
        next_check_at=?,last_checked_at=?,business_signature=?,fact_signature=?,no_progress_count=?,check_failure_count=?,last_check_error=NULL,
        pending_inspection_signature=NULL,inspected_business_signature=?,
        idle_since=CASE WHEN idle_since>? THEN ? ELSE idle_since END,
        recovery_signature=CASE WHEN ? THEN NULL WHEN no_progress_count>0 AND recovery_signature IS NOT NULL AND substr(recovery_signature,1,3)<>'v2:' THEN ? ELSE recovery_signature END,
        last_business_progress_at=CASE WHEN ? THEN MAX(COALESCE(last_business_progress_at,?),?) ELSE last_business_progress_at END,updated_at=?
        WHERE goal_input_id=? AND epoch=? AND check_version=?`).run(decision.nextCheckAt ?? null,now,
        candidate.businessSignature,candidate.factSignature,decision.noProgressCount,decision.inspectionFailureCount,candidate.businessSignature,now,now,
        candidate.businessChanged ? 1 : 0,candidate.businessSignature,candidate.businessChanged ? 1 : 0,now,now,now,candidate.goalInputId,candidate.epoch,candidate.checkVersion);
      if (changed.changes!==1) return false;
      if(current.invalidRetryInputId!==undefined) db.prepare("UPDATE joi_inbox_messages SET turn_retry_at=NULL WHERE input_id=? AND status='PENDING'").run(current.invalidRetryInputId);
      if (decision.kind==='PAUSE') {
        db.prepare("UPDATE joi_goal_liveness SET paused_reason=?,next_check_at=NULL WHERE goal_input_id=? AND epoch=?").run(decision.pausedReason,candidate.goalInputId,candidate.epoch);
        return true;
      }
      if (decision.kind==='REQUEST_CONTINUATION') return raiseGoalContinuationDecision(db,{ goalInputId:candidate.goalInputId, now, cause:'RECOVERY' });
      const interjectionInspection=decision.intent==='INSPECT' && candidate.hasPendingInterjections===true;
      if (decision.intent===undefined || candidate.hasPendingInput && !interjectionInspection || candidate.facts.main!==undefined) return true;
      if (decision.intent==='FINALIZE') {
        return finalizeGoalWithAvailableEvidence(db,candidate.goalInputId,now);
      }
      if (decision.intent==='REVIEW') {
        if(admitCurrentGoalReviewInTransaction(db,candidate.goalInputId,now)) revealGoal(db,candidate.goalInputId,now);
        else if(loadGoalCheckCandidate(db,candidate.goalInputId,now,undefined,this.capacity)?.blockedNextStep?.reasonCode==="goal_review_not_admitted") {
          db.prepare(`UPDATE joi_goal_liveness SET no_progress_count=no_progress_count+1,
            paused_reason=CASE WHEN no_progress_count+1>=? THEN 'goal_recovery_exhausted' ELSE paused_reason END,
            next_check_at=CASE WHEN no_progress_count+1>=? THEN NULL ELSE next_check_at END WHERE goal_input_id=? AND epoch=?`)
            .run(GOAL_NO_PROGRESS_LIMIT,GOAL_NO_PROGRESS_LIMIT,candidate.goalInputId,candidate.epoch);
        }
        return true;
      }
      const goal = db.prepare("SELECT workbench_id,reopened_at FROM joi_inbox_messages WHERE input_id=?").get(candidate.goalInputId);
      if (typeof goal?.workbench_id!=="string") return true;
      let intent=decision.intent;
      if (decision.intent==="SYNTHESIZE") {
        const queued=enqueueGoalResultSynthesis(db,candidate.goalInputId,goal.workbench_id,now,typeof goal.reopened_at==='string'?goal.reopened_at:undefined);
        if (queued!==null && db.prepare("SELECT 1 FROM joi_inbox_messages WHERE input_id=? AND status='PENDING'").get(queued)!==undefined) {
          revealGoal(db,candidate.goalInputId,now);return true;
        }
        intent='RECONCILE';
      }
      const sequence = db.prepare("SELECT next_intent_no FROM joi_goal_liveness WHERE goal_input_id=?").get(candidate.goalInputId)?.next_intent_no;
      const coverage=candidate.blockedNextStep?.reasonCode==="goal_synthesis_coverage_incomplete";
      const prefix=interjectionInspection ? INTERJECTION_INTENT_PREFIX : coverage ? "joi_stability:blocked-next-step:coverage:" : candidate.blockedNextStep===undefined ? "joi_stability:goal:" : "joi_stability:blocked-next-step:";
      let inputId = `${prefix}${candidate.goalInputId}:e${String(candidate.epoch)}:n${String(sequence)}`;
      let key = inputId;
      if (intent==="RECOVER") {
        const source = db.prepare(`SELECT w.work_id,${workRecoveryHighWaterSql("w.work_id","w.input_id")} AS ordinal
          FROM work_items w WHERE w.input_id=? AND w.status='FAILED' AND ${unresolvedWorkFailureSql("w.work_id","w.input_id")}
            AND ${workRecoveryHighWaterSql("w.work_id","w.input_id")}<2 ORDER BY w.updated_at DESC,w.work_id LIMIT 1`).get(candidate.goalInputId);
        if (source===undefined) intent='RECONCILE';
        else {
          const ordinal = Number(source.ordinal)+1;
          inputId=`joi_recovery:goal:${candidate.goalInputId}:work:${String(source.work_id)}:a${String(ordinal)}`;
          key=`work_recovery:${String(source.work_id)}:${String(ordinal)}`;
        }
      }
      const body = (interjectionInspection ? "[joi interjection inspection] Call work_inspect_goal first to get the claimed batch cutoff. Read every pending trusted input through that cutoff with goal_read_inputs, merge with goal_update_requirements using source spans, then call goal_review_interjections with the exact cutoff and returned requirements revision. Review current running and queued Work, evidence and acceptance; never interrupt, redirect or replay a running partner because of an interjection. Only after the receipt may you refresh queued Work or dispatch against current requirements. If another interjection arrived, finish the claimed batch and wait for the next inspection. " : "")
        + (candidate.blockedNextStep===undefined ? "" : candidate.blockedNextStep.reasonCode === "goal_interrupted_dependency_unresolved"
          ? "[joi interrupted dependency] A queued Work still depends on a predecessor whose run was interrupted with effects that were never determined. Call work_inspect_goal and work_read_evidence to inspect what that predecessor already produced; never replay it. Recover it through work_supplement, whose acceptance checks inherit the source contract, so a verified result restores the original dependency chain. If the remaining gap cannot be safely filled, cancel the queued successors instead of leaving them unclaimable. "
          : candidate.blockedNextStep.reasonCode === "goal_gaps_need_action"
          ? "[joi gap reconciliation] Mandatory delivery gaps remain. Inspect current requirements, authoritative results and the state left by interrupted actions. Exhausted recovery ordinals belong to the old failed Work; they do not prove a new bounded investigation or a distinct remaining deliverable is impossible. Preserve those ordinals and never replay unknown effects. Use work_dispatch for a scoped new gap, beginning with state inspection when side effects are uncertain. This turn's leader tools are inspection-only; unavailable leader bash does not mean partners lack execution capability. Arrange a concrete safe next action or ask about a real missing decision. Repeating a summary or changing map notes does not complete the requested continuation. RESULT_* dispositions belong only to synthesis turns. "
          : candidate.blockedNextStep.kind === "DISPATCH"
          ? "[joi dispatch reconciliation] A current Work lacks a progressing resource blocker or a durable dispatch owner. A pending outbox alone is not progress. Call work_inspect_goal and inspect actual blockers, their progress, dependencies and capacity. Confirm an existing wait only when its blocker is progressing. WAITING_AUTH without an implemented authorization interaction is an external capability failure, not a user decision; do not invent an authorization form or request broader access. Choose an authorized alternate path or report the actual access blocker. Preserve the original Work, attempt, outbox and completed effects; never release an active lease, duplicate a queued task or ask the user to repair internal queue identifiers. Refresh only affected unstarted instructions when justified by current requirements, or commit another concrete safe repair. An unchanged wait with no progress proof is not a completed recovery. "
          : `[joi blocked-next-step] The planned ${candidate.blockedNextStep.kind} has no runnable input or live owner. reasonCode=${candidate.blockedNextStep.reasonCode}; resultRevision=${String(candidate.blockedNextStep.resultRevision)}; requirementsRevision=${String(candidate.blockedNextStep.requirementsRevision)}. Read current requirements, work_inspect_goal, and current evidence. ${coverage?"If existing evidence can repair incomplete coverage, call goal_recheck_coverage with exact versions to schedule one fresh synthesis judgment. ":"Do not call a coverage repair, synthesis disposition or map-clear tool for a different obligation. "}Identify a real missing deliverable, verified target state or actionable user decision. Preserve all accepted evidence, never replay unknown effects and avoid repeating the same unsuccessful action. `)
        + `[joi ${intent.toLowerCase()}] Inspect the current goal facts and committed evidence. Reuse completed Work. `
        + "Read work_list_goal and work_read_evidence as needed. Check dependencies, partial deliverables and independent work that can run concurrently. "
        + "Never replay OBSERVED or UNKNOWN side effects; resource waits resume automatically. Supplement only verified remaining gaps. If a predecessor was interrupted, preserve its queued successors. Recover the predecessor through safe reassignment or work_supplement after inspecting its existing effects; a verified supplement restores the original dependency chain. Do not duplicate or cancel queued successors solely because the process restarted. "
        + "Commit the next concrete action if one exists. If the goal is already answered, settle it from current evidence. If the remaining gap cannot be safely filled, preserve the confirmed result and gap. Ask only when an actual user decision is necessary. Do not dispatch simply to manufacture progress.";
      const inserted = db.prepare(`INSERT INTO joi_inbox_messages
        (input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
        VALUES (?,?,?,'PENDING',?,?,?,?) ON CONFLICT(idempotency_key) DO NOTHING`).run(inputId,key,body,goal.workbench_id,candidate.goalInputId,now,now);
      if (inserted.changes===1) {
        db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
          VALUES (?,?,?,?,?,?,'PENDING',?)`).run(inputId,inputId,candidate.goalInputId,candidate.epoch,intent,candidate.businessSignature,now);
        db.prepare("UPDATE joi_goal_liveness SET next_intent_no=next_intent_no+1 WHERE goal_input_id=?").run(candidate.goalInputId);
        revealGoal(db,candidate.goalInputId,now);
      }
      return true;
    });
  }
}

function isUserGoal(db: DatabaseSync, goalInputId: string): boolean {
  return db.prepare(`SELECT 1 FROM joi_inbox_messages i WHERE i.input_id=? AND ${joiUserGoalRootSql("i")} AND i.dismissed_at IS NULL`).get(goalInputId)!==undefined;
}

function revealGoal(db: DatabaseSync, goalInputId: string, now: string): void {
  db.prepare("UPDATE joi_inbox_messages SET archived_at=NULL,updated_at=? WHERE input_id=? AND archived_at IS NOT NULL").run(now,goalInputId);
}
