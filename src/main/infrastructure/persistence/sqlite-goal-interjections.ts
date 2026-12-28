import type { DatabaseSync } from "node:sqlite";
import {matchesSourceFiles,sourceFiles} from "./sqlite-chat-attachments.js";
import { chatRequirements } from "./sqlite-goal-reply-history-read.js";
import type { GoalSupplementOptions, InterjectionTarget, GoalInterjectionReceiptDto, GoalInterjectionsPageDto } from "../../../shared/joi.js";
import { DomainError } from "../../domain/errors.js";
import { sanitizeAgentConversationText } from '../../application/partners/agent-conversation-presentation.js';
import { assertGoalTurnCurrent } from "./sqlite-goal-execution-guard.js";

export const INTERJECTION_INTENT_PREFIX = "joi_stability:interjections:";
export const pendingInterjectionsSql = (goal: string) => `EXISTS (SELECT 1 FROM joi_goal_interjections gi WHERE gi.goal_input_id=${goal} AND gi.reviewed_at IS NULL)`;
export function pendingInterjections(db: DatabaseSync, goalId: string): boolean {
  return db.prepare(`SELECT 1 WHERE ${pendingInterjectionsSql("?")}`).get(goalId)!==undefined;
}

const rowSql = `SELECT j.*,target.partner_id,target.work_id,target.run_id,target.received_at,s.body,l.epoch AS current_epoch,g.canceled_at,g.failed_at,g.dismissed_at,g.archived_at,l.user_paused,l.paused_reason,
  EXISTS(SELECT 1 FROM joi_goal_interjection_reviews r JOIN joi_main_turn_supervision t ON t.turn_id=r.turn_id
    WHERE r.goal_input_id=j.goal_input_id AND r.epoch=l.epoch AND r.reviewed_at IS NULL AND r.cutoff_source_revision>=j.source_revision AND t.state='RUNNING') AS reviewing
  FROM joi_goal_interjections j JOIN desktop_reply_sources s USING(goal_input_id,source_revision)
  LEFT JOIN desktop_interjection_targets target ON target.interjection_id=j.interjection_id
  JOIN joi_inbox_messages g ON g.input_id=j.goal_input_id JOIN joi_goal_liveness l ON l.goal_input_id=j.goal_input_id`;

function receipt(db:DatabaseSync,row: Record<string, unknown>): GoalInterjectionReceiptDto {
  const files=sourceFiles(db,String(row.goal_input_id),Number(row.source_revision)).map(file=>file.name);
  const closed = row.canceled_at!==null || row.failed_at!==null || row.dismissed_at!==null || row.archived_at!==null || row.user_paused===1 || row.paused_reason!==null;
  return { ...(files.length?{files}:{}), ...(row.on_resume===1 && (row.user_paused===1 || row.paused_reason!==null) && row.reviewed_at===null ? {deferred:true}:{}), interjectionId: String(row.interjection_id), goalId:String(row.goal_input_id),sourceRevision:Number(row.source_revision),acceptedAt:String(row.accepted_at),
    status:typeof row.reviewed_at==='string' ? 'REVIEWED' : closed ? 'UNREVIEWED' : row.reviewing===1 ? 'REVIEWING' : 'PENDING',
    ...(typeof row.partner_id === "string" ? { target: { partnerId: row.partner_id, ...(typeof row.work_id === "string" ? { workId: row.work_id } : {}), ...(typeof row.run_id === "string" ? { runId: row.run_id } : {}) } } : {}),
    ...(typeof row.received_at === "string" ? { receivedAt: row.received_at } : {}),
    ...(typeof row.reviewed_at==='string' ? { reviewedAt:row.reviewed_at } : {}) };
}

export function findInterjection(db:DatabaseSync,goalId:string,key:string,text:string,target?:InterjectionTarget,options?:GoalSupplementOptions):GoalInterjectionReceiptDto|undefined {
  const existing=db.prepare(`${rowSql} WHERE j.goal_input_id=? AND j.idempotency_key=?`).get(goalId,key);
  if(existing===undefined)return undefined;
  if(existing.body!==text || (existing.on_resume===1)!==!!options?.whenPaused || !matchesSourceFiles(db,goalId,Number(existing.source_revision),options?.attachmentIds) || (existing.partner_id ?? undefined) !== target?.partnerId || (existing.work_id ?? undefined) !== target?.workId || (existing.run_id ?? undefined) !== target?.runId)throw new DomainError('goal_interjection_idempotency_conflict','This idempotency key already belongs to another interjection.');
  return receipt(db,existing);
}

export function listGoalInterjections(db:DatabaseSync,goalId:string,page:{limit?:number;cursor?:string}={}):GoalInterjectionsPageDto {
  const limit=Number.isFinite(page.limit) ? Math.max(1,Math.min(100,Math.trunc(page.limit ?? 20))) : 20;
  const cursor=page.cursor===undefined ? Number.MAX_SAFE_INTEGER : Number(page.cursor);
  if(!Number.isSafeInteger(cursor)||cursor<1)throw new DomainError('goal_interjection_invalid','The interjection cursor is invalid.');
  const rows=db.prepare(`${rowSql} WHERE j.goal_input_id=? AND j.source_revision<? ORDER BY j.source_revision DESC LIMIT ?`).all(goalId,cursor,limit+1);
  const visible = rows.slice(0,limit);
  const requirements = chatRequirements(db, goalId, visible.map(row => Number(row.source_revision)));
  const items=visible.map(row=>({...receipt(db,row),text:sanitizeAgentConversationText(String(row.body)),...requirements(Number(row.source_revision))}));
  return {items,...(rows.length>limit ? {nextCursor:String(items.at(-1)?.sourceRevision)} : {})};
}

export function interjectionProjection(db:DatabaseSync,goalId:string,canInterject:boolean) {
  const counts=db.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(reviewed_at IS NULL),0) AS pending FROM joi_goal_interjections WHERE goal_input_id=?").get(goalId);
  const count=Number(counts?.pending??0);
  const reviewing=count>0 && db.prepare(`SELECT 1 FROM joi_goal_interjection_reviews r JOIN joi_main_turn_supervision t USING(turn_id)
    JOIN joi_goal_liveness l ON l.goal_input_id=r.goal_input_id AND l.epoch=r.epoch
    WHERE r.goal_input_id=? AND r.reviewed_at IS NULL AND t.state='RUNNING' LIMIT 1`).get(goalId)!==undefined;
  return {canInterject,pendingInterjectionCount:count,interjectionCount:Number(counts?.total??0),interjectionReviewing:reviewing};
}

/** Freeze the source watermark only when a legitimate inspection obtains the existing goal owner. */
export function claimInterjectionReview(db:DatabaseSync,inputId:string,turnId:string):void {
  const goal=db.prepare(`SELECT g.input_id,l.epoch,i.input_id AS owner FROM joi_inbox_messages i JOIN joi_inbox_messages g ON g.input_id=COALESCE(i.goal_input_id,i.input_id)
    JOIN joi_goal_liveness l ON l.goal_input_id=g.input_id LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id=g.input_id
    WHERE i.input_id=? AND (i.input_id GLOB 'joi_stability:interjections:*' OR gate.status='REVIEWING' AND gate.resume_input_id=i.input_id)
    AND ${pendingInterjectionsSql('g.input_id')}`).get(inputId);
  if(typeof goal?.input_id!=='string')return;
  const cutoff=db.prepare('SELECT MAX(source_revision) AS n FROM joi_goal_requirement_sources WHERE goal_input_id=?').get(goal.input_id)?.n;
  if(typeof cutoff!=='number')return;
  db.prepare(`INSERT INTO joi_goal_interjection_reviews(turn_id,goal_input_id,epoch,cutoff_source_revision) VALUES (?,?,?,?)`).run(turnId,goal.input_id,Number(goal.epoch),cutoff);
}

export function interjectionBatch(db:DatabaseSync,turnId:string,goalId:string):number|undefined {
  const row=db.prepare(`SELECT r.cutoff_source_revision FROM joi_goal_interjection_reviews r JOIN joi_goal_liveness l ON l.goal_input_id=r.goal_input_id AND l.epoch=r.epoch
    WHERE r.turn_id=? AND r.goal_input_id=? AND r.reviewed_at IS NULL`).get(turnId,goalId);
  return typeof row?.cutoff_source_revision==='number' ? row.cutoff_source_revision : undefined;
}

/** A superseded owner hands the goal to its next inspection without manufacturing a failed run. */
export function deferInterjectionTurn(db:DatabaseSync,inputId:string,turnId:string,now:string):boolean {
  const row=db.prepare(`SELECT s.goal_input_id,i.result_revision,gate.status AS gate_status,gate.resume_input_id,
    r.reviewed_at,r.turn_id AS batch_turn FROM joi_main_turn_supervision s JOIN joi_goal_liveness l ON l.goal_input_id=s.goal_input_id AND l.epoch=s.epoch
    JOIN joi_inbox_messages i ON i.input_id=s.input_id JOIN joi_inbox_messages g ON g.input_id=s.goal_input_id
    LEFT JOIN joi_goal_interjection_reviews r ON r.turn_id=s.turn_id LEFT JOIN joi_goal_execution_gates gate ON gate.goal_input_id=s.goal_input_id
    WHERE s.turn_id=? AND s.input_id=? AND (s.state='RUNNING' OR s.state='SETTLED' AND EXISTS(SELECT 1 FROM joi_turn_finalizations f WHERE f.turn_id=s.turn_id AND f.status='PENDING')) AND g.canceled_at IS NULL AND g.failed_at IS NULL AND g.dismissed_at IS NULL
    AND l.user_paused=0 AND l.paused_reason IS NULL AND ${pendingInterjectionsSql('s.goal_input_id')}`).get(turnId,inputId);
  if(typeof row?.goal_input_id!=='string'||row.batch_turn!==null&&row.reviewed_at===null)return false;
  releaseIncompleteInterjectionDecision(db,turnId);
  const retry=row.result_revision!==null||row.gate_status==='REVIEWING'&&row.resume_input_id===inputId;
  db.prepare(`UPDATE joi_turns SET status='COMPLETED',updated_at=? WHERE turn_id=? AND status='RUNNING'`).run(now,turnId);
  db.prepare(`UPDATE joi_inbox_messages SET status=?,updated_at=? WHERE input_id=? AND status IN ('PENDING','ROUTED')`).run(retry?'PENDING':'CONSUMED',now,inputId);
  db.prepare(`UPDATE joi_goal_intents SET status='COMPLETED',receipt_kind='WAIT_CONFIRMED',receipt_reference=?,completed_at=? WHERE input_id=? AND status<>'COMPLETED'`).run(row.goal_input_id,now,inputId);
  db.prepare(`UPDATE joi_goal_liveness SET next_check_at=?,check_version=check_version+1 WHERE goal_input_id=?`).run(now,row.goal_input_id);
  return true;
}

export function assertInterjectionSourceProcessing(db:DatabaseSync,goalId:string,turnId:string|undefined,targetRevision:number):void {
  const pending=db.prepare(`SELECT MIN(source_revision) AS first FROM joi_goal_interjections WHERE goal_input_id=? AND reviewed_at IS NULL`).get(goalId)?.first;
  if(typeof pending!=='number'||targetRevision<pending)return;
  const cutoff=turnId===undefined ? undefined : interjectionBatch(db,turnId,goalId);
  if(cutoff===undefined||targetRevision>cutoff)throw new DomainError('goal_interjection_pending','New interjections await their next inspection batch.');
}

export function recordInterjectionInspection(db:DatabaseSync,goalId:string,turnId:string):number|undefined {
  const cutoff=interjectionBatch(db,turnId,goalId);
  if(cutoff!==undefined){assertGoalTurnCurrent(db,turnId);db.prepare('UPDATE joi_goal_interjection_reviews SET inspected=1 WHERE turn_id=?').run(turnId);}
  return cutoff;
}

export function reviewInterjections(db:DatabaseSync,input:{goalInputId:string;turnId:string;workbenchId:string;cutoffSourceRevision:number;requirementsRevision:number;disposition:string;rationale:string;now:string}) {
  assertGoalTurnCurrent(db,input.turnId);
  const row=db.prepare(`SELECT r.*,g.workbench_id FROM joi_goal_interjection_reviews r JOIN joi_goal_liveness l ON l.goal_input_id=r.goal_input_id AND l.epoch=r.epoch
    JOIN joi_inbox_messages g ON g.input_id=r.goal_input_id WHERE r.turn_id=? AND r.goal_input_id=?`).get(input.turnId,input.goalInputId);
  if(row?.workbench_id!==input.workbenchId||row.cutoff_source_revision!==input.cutoffSourceRevision||row.inspected!==1)
    throw new DomainError('goal_interjection_review_invalid','Inspect current goal facts and use this Turn\'s exact batch watermark.');
  if(row.reviewed_at!==null)return {status:'REVIEWED',cutoffSourceRevision:row.cutoff_source_revision,requirementsRevision:Number(row.requirements_revision)};
  const contract=db.prepare('SELECT revision,processed_source_revision FROM joi_goal_requirements WHERE goal_input_id=?').get(input.goalInputId);
  if(contract?.revision!==input.requirementsRevision||Number(contract.processed_source_revision)<input.cutoffSourceRevision)
    throw new DomainError('goal_interjection_review_invalid','Process all trusted sources through the batch and copy the requirements revision.');
  const sources=db.prepare(`SELECT j.source_revision,s.body_chars FROM joi_goal_interjections j JOIN joi_goal_requirement_sources s USING(goal_input_id,source_revision)
    WHERE j.goal_input_id=? AND j.reviewed_at IS NULL AND j.source_revision<=?`).all(input.goalInputId,input.cutoffSourceRevision);
  for(const source of sources){
    let covered=0;
    const pages=db.prepare(`SELECT start_offset,end_offset FROM joi_goal_requirement_source_reads WHERE goal_input_id=? AND turn_id=? AND source_revision=? ORDER BY start_offset`).all(input.goalInputId,input.turnId,Number(source.source_revision));
    for(const page of pages){if(Number(page.start_offset)>covered)break;covered=Math.max(covered,Number(page.end_offset));}
    if(covered<Number(source.body_chars))throw new DomainError('goal_interjection_review_invalid','Read every interjection page in this inspection Turn.');
  }
  if(!['WAIT','REFRESH_PLAN','SUPPLEMENT','NO_CHANGE','USER_DECISION'].includes(input.disposition)||!input.rationale.trim()||input.rationale.length>2000)
    throw new DomainError('goal_interjection_review_invalid','Record a bounded review decision.');
  db.prepare(`UPDATE joi_goal_interjections SET reviewed_at=?,review_turn_id=? WHERE goal_input_id=? AND source_revision<=? AND reviewed_at IS NULL`).run(input.now,input.turnId,input.goalInputId,input.cutoffSourceRevision);
  db.prepare(`UPDATE joi_goal_interjection_reviews SET reviewed_at=?,requirements_revision=?,disposition=?,rationale=? WHERE turn_id=?`).run(input.now,input.requirementsRevision,input.disposition,input.rationale,input.turnId);
  db.prepare('UPDATE joi_turns SET requirements_revision=? WHERE turn_id=?').run(input.requirementsRevision,input.turnId);
  return {status:'REVIEWED',cutoffSourceRevision:input.cutoffSourceRevision,requirementsRevision:input.requirementsRevision};
}

export function interjectionActionReceipt(db:DatabaseSync,turnId:string):{required:boolean;reference?:string} {
  const review=db.prepare('SELECT goal_input_id,disposition,canceled_work_id FROM joi_goal_interjection_reviews WHERE turn_id=? AND reviewed_at IS NOT NULL').get(turnId);
  if(review===undefined)return {required:false};
  const plan=db.prepare('SELECT dispatch_plan_id FROM dispatch_plans WHERE turn_id=? LIMIT 1').get(turnId)?.dispatch_plan_id;
  const brief=db.prepare(`SELECT action_id FROM joi_work_brief_updates WHERE effective=1 AND substr(action_id,1,length(?)+1)=? || ':' LIMIT 1`).get(turnId,turnId)?.action_id;
  const question=review.disposition==='USER_DECISION'?db.prepare(`SELECT question_id FROM joi_goal_execution_gates WHERE goal_input_id=? AND status='WAITING_INPUT'`).get(String(review.goal_input_id))?.question_id:undefined;
  const reference=typeof plan==='string'?plan:typeof brief==='string'?brief:typeof question==='string'?question:typeof review.canceled_work_id==='string'?review.canceled_work_id:undefined;
  return {required:['REFRESH_PLAN','SUPPLEMENT','USER_DECISION'].includes(String(review.disposition)),...(reference===undefined?{}:{reference})};
}

export function releaseIncompleteInterjectionDecision(db:DatabaseSync,turnId:string):void {
  const receipt=interjectionActionReceipt(db,turnId);
  if(receipt.required&&receipt.reference===undefined)db.prepare('UPDATE joi_goal_interjections SET reviewed_at=NULL,review_turn_id=NULL WHERE review_turn_id=?').run(turnId);
}
