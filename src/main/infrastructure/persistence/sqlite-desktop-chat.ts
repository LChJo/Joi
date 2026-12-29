import { mailContext, mailOverview, mailTasks, readMailInput, visibleMailGoal } from "./sqlite-mailbox-read.js";
import { bindWorkspaceRoot } from "./sqlite-workbench-workspace-repository.js";
import { messageImagePath } from "../../../shared/message-images.js";
import { CHAT_CARD_PAGE, conclusionPreview, reportBreakdown } from "../../../shared/desktop-chat.js";
import { draftFiles, groupFiles, replaceGroupFiles, sourceFiles } from "./sqlite-chat-attachments.js";
import { listUserQuestionsInTransaction } from "./sqlite-user-question-store.js";
import { chatRequirements } from "./sqlite-goal-reply-history-read.js";
import { existing, insertReceipt } from "./sqlite-chat-receipts.js";
import type { DatabaseSync } from "node:sqlite";
import type {
  ChatAssignment,
  ChatCommand,
  ChatGoal,
  ChatGroup,
  ChatManagement,
  ChatMessage,
  ChatReport,
  ChatTaskDetail,
  DesktopChatDto,
} from "../../../shared/desktop-chat.js";
import {
  maskSecretText,
  sanitizeAgentConversationText as safe,
  stripPathRedactions,
} from "../../application/partners/agent-conversation-presentation.js";
import type { ChatRecord, DesktopChatStore, GroupContext, PendingTitle } from "../../application/ports/desktop-chat.js";
import { DomainError } from "../../domain/errors.js";
import { insertWorkbench } from "./legacy-life-store-adapter.js";
import { prepareGoalDismissal } from "./sqlite-joi-inbox-repository.js";
import { joiUserGoalRootSql } from "./sqlite-joi-runnable.js";

const string = (value: unknown) => (typeof value === "string" ? stripPathRedactions(safe(value)) : "");
const messageBody = (value: unknown) => (typeof value === "string" ? stripPathRedactions(maskSecretText(value)) : "");
const ids = (value: unknown) => (typeof value === "string" ? (JSON.parse(value) as string[]) : []);
const busy = () => new DomainError("workbench_busy", "Some tasks are still running. Stop them before deleting this group.");
const root = joiUserGoalRootSql("i");

// Preserve complete local image references from the existing preview window without loading full reports.
function reportPreview(text: string, complete: boolean): Pick<ChatReport, "summary" | "previewImages" | "breakdown"> {
  const breakdown = complete && text.includes("|") ? reportBreakdown(text) : undefined;
  const preview = { summary: conclusionPreview(text), ...(breakdown ? { breakdown } : {}) };
  if (!text.includes("![")) return preview;
  const previewImages = [];
  for (const match of text.matchAll(/!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\s]+))\)/gu)) {
    const path = match[2] ?? match[3];
    if (path && messageImagePath(path)) previewImages.push({ alt: match[1] ?? "", path });
  }
  return previewImages.length ? { ...preview, previewImages } : preview;
}

// AC-63 freezes the creating instruction as name：prompt. A continuation can change automation_routine_id.
const routineRequest = `COALESCE(i.automation_goal_title, CASE
  WHEN i.idempotency_key GLOB 'automation:*' AND i.body GLOB 'Execute Routine once. routineId=*' THEN '' END)`;

function routineSummary(snapshot: unknown): Pick<ChatGoal, "routine"> {
  if (typeof snapshot !== "string") return {};
  const name = string(snapshot.split("：", 1)[0]).trim();
  return { routine: name ? { name } : {} };
}

/** Assign each authoritative delivery to the first published result that could include it.
 * A stable work-result ID keeps files tied to the original Work root even after the goal reopens. */
function associateDeliveries(db: DatabaseSync, reports: ChatReport[]) {
  if (!reports.length) return;
  const byGoal = new Map<string, { rounds: ChatReport[]; index: number }>();
  for (const report of reports) {
    const goal = byGoal.get(report.goalId) ?? { rounds: [], index: 0 };
    goal.rounds.push(report);
    report.contributions = [];
    byGoal.set(report.goalId, goal);
  }
  // Each work ID must probe its own deliveries, even when a group has years of history.
  const rows = db
    .prepare(
      `SELECT w.input_id,w.title,r.result_id,r.created_at,substr(r.summary,1,400) AS summary,
      p.partner_id,p.display_name,EXISTS(SELECT 1 FROM work_result_artifact_index a
        WHERE a.result_id=r.result_id AND a.mime_type<>'inode/directory') AS has_files
    FROM work_results r INDEXED BY idx_work_results_authoritative_work_created
    JOIN work_items w ON w.work_id=r.work_id AND w.workbench_id=r.workbench_id
    JOIN partner_revisions p ON p.partner_revision_id=r.partner_revision_id
    JOIN joi_inbox_messages i ON i.input_id=w.input_id
    WHERE r.is_authoritative=1 AND r.is_late=0 AND r.status='COMPLETED' AND i.dismissed_at IS NULL AND ${root}
    ORDER BY r.created_at,r.result_id`,
    )
    .iterate();
  for (const row of rows) {
    const goal = byGoal.get(String(row.input_id));
    if (!goal) continue;
    while (goal.rounds[goal.index] && (goal.rounds[goal.index]?.completedAt ?? "") < String(row.created_at)) goal.index++;
    const report = goal.rounds[goal.index];
    if (!report) continue;
    report.contributions?.push({
      workResultId: String(row.result_id),
      partnerId: String(row.partner_id),
      name: string(row.display_name),
      title: string(row.title),
      summary: conclusionPreview(string(row.summary)),
    });
    if (row.has_files === 1) report.hasFiles = true;
  }
}

function overview(db: DatabaseSync, view?: "groups" | "routing", timings?: { deliveryMs: number }): DesktopChatDto {
  const members = new Map<string, Set<string>>();
  const participants = new Map<string, Set<string>>();
  const include = (map: Map<string, Set<string>>, key: string, id: string) => {
    const list = map.get(key) ?? new Set<string>();
    list.add(id);
    map.set(key, list);
  };
  for (const row of db
    .prepare(
      `SELECT DISTINCT s.workbench_id,s.partner_id FROM workbench_agent_sessions s WHERE s.dismissed_at IS NULL
      UNION SELECT workbench_id,partner_id FROM partner_instances WHERE status<>'DISPOSED'`,
    )
    .all()) {
    include(members, String(row.workbench_id), String(row.partner_id));
  }
  const profiles = groupFiles(db);
  const groups: ChatGroup[] = db
    .prepare(
      `SELECT w.workbench_id,w.name,w.scope_summary,w.status,w.updated_at,
    CASE WHEN w.name=d.title_for THEN COALESCE(d.display_title,json_extract(c.message_json,'$.title')) END AS alias,
    json_extract(c.message_json,'$.title') AS first_label,
    d.partner_ids,d.archived,d.directory_hint,b.display_name,b.kind,b.status AS workspace_status
    FROM workbenches w LEFT JOIN desktop_groups d USING(workbench_id)
    LEFT JOIN workbench_workspace_bindings b USING(workbench_id)
    LEFT JOIN desktop_chat_messages c ON c.request_id=d.title_request
    WHERE d.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM workbench_merges m WHERE m.source_workbench_id=w.workbench_id)
    ORDER BY w.updated_at DESC, w.workbench_id`,
    )
    .all()
    .map((r) => ({
      workbenchId: String(r.workbench_id),
      name: string(r.alias ?? r.name),
      ...(r.alias && r.alias !== r.name && r.first_label !== r.name ? { fullName: string(r.name) } : {}),
      scopeSummary: string(r.scope_summary),
      ...profiles.get(String(r.workbench_id)),
      updatedAt: String(r.updated_at),
      partnerIds: r.partner_ids === null ? [...(members.get(String(r.workbench_id)) ?? [])] : ids(r.partner_ids),
      archived: r.archived === 1 || r.status === "ARCHIVED",
      ...(r.directory_hint && r.kind !== "BOUND" ? { directoryHint: string(r.directory_hint) } : {}),
      ...(r.kind
        ? {
            workspace: {
              kind: r.kind as "MANAGED" | "BOUND",
              status: r.workspace_status as "READY" | "FAILED" | "PROVISIONING",
              displayName: string(r.display_name),
            },
          }
        : {}),
    }));
  if (view === "groups") return { groups, goals: [], reports: [], messages: [] };
  for (const row of db
    .prepare(
      `SELECT DISTINCT w.input_id,w.workbench_id,r.partner_id FROM work_items w
    JOIN dispatch_attempts a ON a.work_id=w.work_id JOIN partner_revisions r ON r.partner_revision_id=a.partner_revision_id
    JOIN joi_inbox_messages i ON i.input_id=w.input_id WHERE i.dismissed_at IS NULL AND ${root} ORDER BY w.created_at`,
    )
    .all()) {
    include(participants, String(row.input_id), String(row.partner_id));
  }
  const mail = mailTasks(db);
  const goals: ChatGoal[] = db
    .prepare(
      `SELECT i.input_id,i.workbench_id,i.created_at,i.archived_at,t.title,t.archived,
      substr(${routineRequest},1,121) AS routine_title,
      t.title IS NULL AND t.receipt_id IS NOT NULL AS title_pending
    FROM joi_inbox_messages i LEFT JOIN desktop_tasks t ON t.goal_id=i.input_id
    WHERE ${root} AND ${visibleMailGoal("i")} AND i.dismissed_at IS NULL AND i.workbench_id IS NOT NULL ORDER BY i.created_at, i.input_id`,
    )
    .all()
    .map((r) => ({
      goalId: String(r.input_id),
      workbenchId: String(r.workbench_id),
      createdAt: String(r.created_at),
      partnerIds: [...(participants.get(String(r.input_id)) ?? [])],
      archived: r.archived_at !== null || r.archived === 1,
      ...(r.archived_at ? { hostArchived: true } : {}),
      ...(r.title ? { title: string(r.title) } : {}),
      ...(r.title_pending === 1 ? { titlePending: true as const } : {}),
      ...routineSummary(r.routine_title),
    }));
  const totals = new Map<string, number>();
  for (const row of db
    .prepare("SELECT workbench_id,count(*) AS total FROM conversations WHERE deleted_at IS NULL GROUP BY workbench_id")
    .all()) {
    totals.set(String(row.workbench_id), Number(row.total));
  }
  for (const goal of goals) {
    const job = mail.get(goal.goalId);
    if (job) goal.mail = job;
    totals.set(goal.workbenchId, (totals.get(goal.workbenchId) ?? 0) + 1);
  }
  for (const group of groups) group.taskCount = totals.get(group.workbenchId) ?? 0;
  const reports: ChatReport[] = db
    .prepare(
      `SELECT h.goal_input_id,h.result_id,h.status,h.completed_at,substr(h.body,1,400) AS summary, substr(h.body,401,1) AS remainder,
      row_number() OVER(PARTITION BY h.goal_input_id ORDER BY h.completed_at,h.result_id) AS revision
    FROM joi_published_goal_results h JOIN joi_inbox_messages i ON h.goal_input_id=i.input_id
    WHERE ${root} AND ${visibleMailGoal("i")} AND i.dismissed_at IS NULL ORDER BY h.completed_at,h.result_id`,
    )
    .all()
    .map((r) => ({
      goalId: String(r.goal_input_id),
      resultId: String(r.result_id),
      status: r.status as ChatReport["status"],
      ...reportPreview(string(r.summary), !r.remainder),
      version: Number(r.revision),
      completedAt: String(r.completed_at),
    }));
  if (view !== "routing") {
    const start = performance.now();
    associateDeliveries(db, reports);
    if (timings) timings.deliveryMs = performance.now() - start;
  }
  const visibleGoals = new Set(goals.map((goal) => goal.goalId));
  const visibleGroups = new Set(groups.map((group) => group.workbenchId));
  const messages = db
    .prepare(
      `SELECT c.message_json,c.pending_json FROM desktop_chat_messages c
    LEFT JOIN joi_inbox_messages i ON c.goal_id=i.input_id
    WHERE c.origin<>'CREATE' AND ${visibleMailGoal("i")} AND (i.dismissed_at IS NULL OR EXISTS(
      SELECT 1 FROM desktop_tasks t JOIN joi_inbox_messages child ON child.input_id=t.goal_id
      WHERE t.receipt_id=c.request_id AND child.dismissed_at IS NULL)) ORDER BY c.created_at,c.rowid`,
    )
    .all()
    .flatMap((r) => {
      const message = JSON.parse(String(r.message_json)) as ChatMessage;
      if (
        (message.fromGroup && !visibleGroups.has(message.fromGroup)) ||
        (message.fromGoal && !visibleGoals.has(message.fromGoal))
      )
        return [];
      if (message.workbenchId && !visibleGroups.has(message.workbenchId)) {
        // A suggested destination does not own the question or the original user request.
        if (message.kind !== "ask" && message.kind !== "choose") return [];
        delete message.workbenchId;
      }
      if (message.version) message.answered = r.pending_json === null;
      if (message.goalIds) {
        message.goalIds = message.goalIds.filter((id) => visibleGoals.has(id));
        if (!message.goalIds[0]) return [];
        message.goalId = message.goalIds[0];
      }
      delete message.deliverables;
      return [message];
    });
  return { groups, goals, messages, reports, ...(view === "routing" ? {} : { mail: mailOverview(db) }) };
}

function assignments(db: DatabaseSync, goalId: string, cards: number): ChatAssignment[] {
  // Retain active owners for questions and @ mentions, including long-running parallel work.
  const rows = db
    .prepare(
      `SELECT w.work_id,w.created_at,w.updated_at,w.title,w.status,w.planned_layer,
      pr.partner_id,pr.display_name,r.run_id,r.created_at AS run_start,r.status AS run_status,s.agent_id,e.phase,sup.tool_name,
      (SELECT json_group_array(dep.depends_on_work_id) FROM work_dependencies dep WHERE dep.work_id=w.work_id) AS dependencies,
      delivery.summary AS result, delivery.result_id AS work_result_id
    FROM work_items w
    LEFT JOIN dispatch_attempts a ON a.dispatch_attempt_id=(SELECT da.dispatch_attempt_id FROM dispatch_attempts da
      WHERE da.work_id=w.work_id ORDER BY da.created_at DESC,da.rowid DESC LIMIT 1)
    LEFT JOIN partner_revisions pr ON pr.partner_revision_id=a.partner_revision_id
    LEFT JOIN partner_runs r ON r.run_id=(SELECT rr.run_id FROM partner_runs rr WHERE rr.dispatch_attempt_id=a.dispatch_attempt_id
      ORDER BY rr.created_at DESC,rr.rowid DESC LIMIT 1)
    LEFT JOIN work_results delivery ON delivery.result_id=(SELECT result.result_id FROM work_results result
      WHERE result.run_id=r.run_id AND result.is_authoritative=1 AND result.is_late=0 ORDER BY result.created_at DESC,result.result_id DESC LIMIT 1)
    LEFT JOIN workbench_agent_sessions s ON s.workbench_id=w.workbench_id AND s.dismissed_at IS NULL AND
      ((s.backing_kind='LOCAL_INSTANCE' AND s.backing_id=a.instance_id) OR (s.backing_kind='A2A_RUN' AND s.backing_id=r.run_id))
    LEFT JOIN local_work_execution e ON e.dispatch_attempt_id=a.dispatch_attempt_id
    LEFT JOIN partner_run_supervision sup ON sup.dispatch_attempt_id=a.dispatch_attempt_id
    WHERE w.rowid IN (
      SELECT rowid FROM (SELECT rowid FROM work_items WHERE input_id=? ORDER BY created_at DESC,rowid DESC LIMIT ?)
      UNION SELECT rowid FROM work_items WHERE input_id=? AND status IN ('PLANNED','READY','RUNNING','WAITING')
    ) ORDER BY w.created_at,w.rowid`,
    )
    .all(goalId, cards, goalId);
  const recent = db.prepare(`SELECT text,sequence FROM workbench_agent_conversation_entries WHERE agent_id=? AND run_id=?
    AND kind='MARKDOWN' AND role='AGENT' AND text IS NOT NULL ORDER BY sequence DESC LIMIT 2`);
  return rows.map((r) => {
    const latest = r.run_id && r.agent_id ? recent.all(r.agent_id, r.run_id).reverse() : [];
    return {
      workId: String(r.work_id),
      title: string(r.title),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      status: String(r.status === "CANCELED" ? r.status : (r.run_status ?? r.status)),
      dependencies: ids(r.dependencies),
      latest: latest.map((entry) => messageBody(entry.text)),
      latestSequences: latest.map((entry) => Number(entry.sequence)),
      ...(r.planned_layer !== null ? { layer: Number(r.planned_layer) } : {}),
      ...(r.partner_id ? { partnerId: String(r.partner_id), name: string(r.display_name) } : {}),
      ...(r.run_id ? { runId: String(r.run_id), startedAt: String(r.run_start) } : {}),
      ...(r.agent_id ? { agentId: String(r.agent_id) } : {}),
      ...(r.phase ? { phase: String(r.phase) } : {}),
      ...(r.tool_name ? { tool: string(r.tool_name) } : {}),
      ...(r.work_result_id ? { workResultId: String(r.work_result_id) } : {}),
      ...(r.result ? { result: string(r.result) } : {}),
    };
  });
}

function detail(db: DatabaseSync, goalId: string, cards: number): ChatTaskDetail {
  const goal = db
    .prepare(`SELECT COALESCE(${routineRequest},i.body) AS original, (SELECT id FROM desktop_mail_jobs WHERE goal_id=i.input_id) AS mail_id FROM joi_inbox_messages i
      WHERE i.input_id=? AND ${root} AND ${visibleMailGoal("i")} AND i.dismissed_at IS NULL`)
    .get(goalId);
  if (!goal) throw new DomainError("goal_not_found", "Task not found.");
  const files = db
    .prepare(
      `SELECT a.filename FROM joi_task_attachments ia JOIN joi_attachments a USING(attachment_id)
    WHERE ia.input_id=? AND ia.source_revision IS NULL ORDER BY ia.position`,
    )
    .all(goalId)
    .map((row) => string(row.filename));
  const mail = goal.mail_id ? readMailInput(db, String(goal.mail_id)) : undefined;
  const jobs = assignments(db, goalId, cards);
  const earlierWork = jobs.length >= cards && db.prepare("SELECT 1 FROM work_items WHERE input_id=? LIMIT 1 OFFSET ?").get(goalId, cards) !== undefined;
  const questions = listUserQuestionsInTransaction(db, { kind: "GOAL", id: goalId });
  const active = questions.find((q) => q.status === "ACTIVE");
  if (active?.workId && active.runId) {
    const owner = jobs.find((work) => work.workId === active.workId && work.runId === active.runId);
    if (owner) owner.pendingQuestion = { id: active.questionId, version: active.version };
  }
  const answers = questions.flatMap((q) => {
    if (q.status !== "ANSWERED" || !q.answer) return [];
    return [
      {
        id: q.questionId,
        at: q.answer.answeredAt,
        text: messageBody(q.answer.text),
        prompt: messageBody(q.question),
        ...(q.workId ? { workId: q.workId } : {}),
        ...(q.runId ? { runId: q.runId } : {}),
        delivered: q.delivery === "DELIVERED",
        automatic: q.answer.source !== "USER",
      },
    ];
  });
  const rounds = db
    .prepare(
      `SELECT c.source_revision,c.created_at,c.partner_id,s.body FROM desktop_continuations c
    JOIN desktop_reply_sources s ON s.goal_input_id=c.goal_id AND s.source_revision=c.source_revision
    WHERE c.goal_id=? ORDER BY c.source_revision DESC LIMIT ?`,
    )
    .all(goalId, cards + 1);
  const page = rounds.slice(0, cards).reverse();
  const replies = answers.slice(-cards);
  const requirements = chatRequirements(db, goalId, page.map(row => Number(row.source_revision)),
    replies.filter(answer => !answer.automatic).map(answer => answer.id));
  const continuations = page.map(row => ({
    id: String(row.source_revision),
    at: String(row.created_at),
    text: messageBody(row.body),
    files: sourceFiles(db, goalId, Number(row.source_revision)).map(file => file.name),
    ...(typeof row.partner_id === "string" ? { partnerId: row.partner_id } : {}),
    ...requirements(Number(row.source_revision)),
  }));
  const hasEarlier = earlierWork || rounds.length > cards || answers.length > cards;
  return {
    goalId, original: messageBody(mail?.text ?? goal.original), ...(mail?.subject ? { mailSubject: string(mail.subject) } : {}),
    files, assignments: jobs, answers: replies.map(answer => ({ ...answer, ...requirements(answer.id) })), continuations,
    ...(hasEarlier ? { hasEarlier } : {}),
  };
}

function removeGroup(db: DatabaseSync, workbenchId: string, now: string) {
  if (
    db
      .prepare(
        `SELECT 1 FROM conversations c JOIN conversation_turns t USING(conversation_id)
    WHERE c.workbench_id=? AND c.deleted_at IS NULL AND t.status IN ('QUEUED','RUNNING')
    UNION ALL SELECT 1 FROM work_items WHERE workbench_id=? AND status IN ('PLANNED','READY','RUNNING','WAITING')`,
      )
      .get(workbenchId, workbenchId)
  )
    throw busy();
  const rows = db
    .prepare(`SELECT i.input_id FROM joi_inbox_messages i WHERE i.workbench_id=? AND ${root} AND i.dismissed_at IS NULL`)
    .all(workbenchId);
  if (rows.length) {
    const dismiss = prepareGoalDismissal(db, now, { keepSchedule: true });
    for (const row of rows) if (!dismiss(String(row.input_id))) throw busy();
  }
  db.prepare("UPDATE conversations SET deleted_at=? WHERE workbench_id=? AND deleted_at IS NULL").run(now, workbenchId);
  db.prepare("UPDATE joi_automations SET enabled=0,updated_at=? WHERE workbench_id=? AND deleted_at IS NULL").run(
    now,
    workbenchId,
  );
  db.prepare("UPDATE workbenches SET status='ARCHIVED',updated_at=? WHERE workbench_id=?").run(now, workbenchId);
  db.prepare("UPDATE desktop_groups SET deleted_at=? WHERE workbench_id=?").run(now, workbenchId);
  db.prepare("DELETE FROM desktop_group_attachments WHERE workbench_id=?").run(workbenchId);
}

function managedTask(db: DatabaseSync, workbenchId: string, goalId: string) {
  const row = db
    .prepare(`SELECT i.archived_at FROM joi_inbox_messages i
      WHERE i.input_id=? AND i.workbench_id=? AND i.dismissed_at IS NULL AND ${root}`)
    .get(goalId, workbenchId);
  if (!row) throw new DomainError("goal_not_found", "Task not found.");
  return row;
}

function manage(db: DatabaseSync, change: ChatManagement, now: string) {
  const { workbenchId, goalId, action } = change;
  const group = db
    .prepare(
      `SELECT w.status FROM workbenches w LEFT JOIN desktop_groups d USING(workbench_id)
    WHERE w.workbench_id=? AND d.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM workbench_merges m WHERE m.source_workbench_id=w.workbench_id)`,
    )
    .get(workbenchId);
  if (!group) throw new DomainError("workbench_not_found", "Group not found.");
  if (goalId !== undefined) {
    managedTask(db, workbenchId, goalId);
    if (action === "delete") {
      const dismiss = prepareGoalDismissal(db, now, { keepSchedule: true });
      if (!dismiss(goalId)) throw new DomainError("joi_dismiss_unavailable", "Task is not ready for removal.");
      return;
    }
    db.prepare("INSERT OR IGNORE INTO desktop_tasks(goal_id) VALUES (?)").run(goalId);
    if (action === "rename")
      db.prepare("UPDATE desktop_tasks SET title=? WHERE goal_id=?").run(change.name?.trim() ?? "", goalId);
    if (action === "archive" || action === "restore")
      db.prepare("UPDATE desktop_tasks SET archived=? WHERE goal_id=?").run(action === "archive" ? 1 : 0, goalId);
    return;
  }
  db.prepare("INSERT OR IGNORE INTO desktop_groups(workbench_id) VALUES (?)").run(workbenchId);
  if (action === "delete") return removeGroup(db, workbenchId, now);
  if (action === "invite") {
    const record = db
      .prepare("SELECT partner_ids FROM desktop_groups WHERE workbench_id=? AND archived=0 AND deleted_at IS NULL")
      .get(workbenchId);
    if (!record || group.status !== "ACTIVE") throw new DomainError("workbench_not_found", "Choose an available group.");
    const current =
      record.partner_ids !== null
        ? ids(record.partner_ids)
        : db
            .prepare(
              `SELECT partner_id FROM workbench_agent_sessions WHERE workbench_id=? AND dismissed_at IS NULL
        UNION SELECT partner_id FROM partner_instances WHERE workbench_id=? AND status<>'DISPOSED'`,
            )
            .all(workbenchId, workbenchId)
            .map((row) => String(row.partner_id));
    const merged = [...new Set([...current, ...(change.partnerIds ?? [])])];
    db.prepare("UPDATE desktop_groups SET partner_ids=? WHERE workbench_id=?").run(JSON.stringify(merged), workbenchId);
  }
  if (action === "members")
    db.prepare("UPDATE desktop_groups SET partner_ids=? WHERE workbench_id=?").run(
      JSON.stringify([...new Set(change.partnerIds)]),
      workbenchId,
    );
  if (action === "rename") {
    const name = change.name?.trim() ?? "";
    db.prepare(`UPDATE workbenches SET name=?,updated_at=?,
      scope_summary=COALESCE(?, CASE WHEN scope_summary=name THEN ? ELSE scope_summary END)
      WHERE workbench_id=?`).run(name, now, change.scopeSummary ?? null, name, workbenchId);
    if (change.profileAttachmentIds !== undefined) replaceGroupFiles(db, workbenchId, change.profileAttachmentIds);
    db.prepare("UPDATE desktop_groups SET display_title=NULL,title_for=NULL,title_request=NULL WHERE workbench_id=?").run(
      workbenchId,
    );
  }
  if (action === "archive" || action === "restore") {
    if (action === "restore" && group.status === "ARCHIVED")
      db.prepare("UPDATE workbenches SET status='ACTIVE',updated_at=? WHERE workbench_id=?").run(now, workbenchId);
    db.prepare("UPDATE desktop_groups SET archived=? WHERE workbench_id=?").run(action === "archive" ? 1 : 0, workbenchId);
  }
}

function pendingTitles(db: DatabaseSync): PendingTitle[] {
  const rows = db
    .prepare(
      `SELECT 'task' AS subject,t.goal_id AS id,c.request_id,i.body AS prompt
    FROM desktop_tasks t
    JOIN desktop_chat_messages c ON c.request_id=t.receipt_id
    JOIN joi_inbox_messages i ON i.input_id=t.goal_id
    JOIN workbenches w ON w.workbench_id=i.workbench_id
    LEFT JOIN desktop_groups d ON d.workbench_id=w.workbench_id
    WHERE t.title IS NULL AND t.archived=0 AND i.dismissed_at IS NULL AND i.archived_at IS NULL
      AND w.status='ACTIVE' AND d.deleted_at IS NULL AND COALESCE(d.archived,0)=0 AND ${root}
    UNION ALL
    SELECT 'group',w.workbench_id,c.request_id,json_extract(c.message_json,'$.input')
    FROM desktop_groups d JOIN workbenches w USING(workbench_id)
    JOIN desktop_chat_messages c ON c.request_id=d.title_request
    WHERE d.display_title IS NULL AND w.name=d.title_for AND w.status='ACTIVE' AND d.deleted_at IS NULL AND d.archived=0`,
    )
    .all();
  return rows.map((r) => ({
    subject: r.subject === "task" ? "task" : "group",
    id: String(r.id),
    requestId: String(r.request_id),
    message: string(r.prompt),
  }));
}

function saveTitle(db: DatabaseSync, source: PendingTitle, title: string) {
  if (source.subject === "task") {
    db.prepare(
      `UPDATE desktop_tasks SET title=? WHERE goal_id=? AND title IS NULL AND receipt_id=? AND EXISTS(
      SELECT 1 FROM joi_inbox_messages i WHERE i.input_id=desktop_tasks.goal_id AND i.dismissed_at IS NULL)`,
    ).run(title, source.id, source.requestId);
  } else {
    db.prepare(
      `UPDATE desktop_groups SET display_title=? WHERE workbench_id=? AND title_request=? AND display_title IS NULL
      AND deleted_at IS NULL AND title_for=(SELECT name FROM workbenches WHERE workbench_id=desktop_groups.workbench_id)`,
    ).run(title, source.id, source.requestId);
  }
}

export class SqliteDesktopChat implements DesktopChatStore {
  constructor(private readonly database: { transaction<T>(operation: (db: DatabaseSync) => T): T }) {}
  visibleProgressGoals(ids: string[]): Set<string> {
    return this.database.transaction(db => {
      const rows = db.prepare(`SELECT i.input_id FROM joi_inbox_messages i
        LEFT JOIN desktop_groups g ON g.workbench_id=i.workbench_id
        WHERE i.input_id IN (SELECT value FROM json_each(?)) AND ${root} AND ${visibleMailGoal("i")}
          AND i.dismissed_at IS NULL AND g.deleted_at IS NULL`).all(JSON.stringify(ids));
      return new Set(rows.map(row => String(row.input_id)));
    });
  }
  read(view?: "groups" | "routing", timings?: { deliveryMs: number }) {
    return this.database.transaction((db) => overview(db, view, timings));
  }
  draftFiles(ids: string[]) {
    return this.database.transaction((db) => draftFiles(db, ids));
  }
  conclusion(goalId: string, workResultId: string) {
    return this.database.transaction((db) => {
      // Look up this delivery, even when the same member has since started another run.
      const row = db.prepare(`SELECT r.work_id, r.run_id, b.body
        FROM work_results r
        JOIN work_result_bodies b ON b.body_ref=r.body_ref
        JOIN work_items w ON w.work_id=r.work_id AND w.workbench_id=r.workbench_id
        JOIN joi_inbox_messages i ON i.input_id=w.input_id AND i.workbench_id=w.workbench_id
        LEFT JOIN desktop_groups g ON g.workbench_id=w.workbench_id
        WHERE i.input_id=? AND r.result_id=? AND ${root} AND ${visibleMailGoal("i")} AND i.dismissed_at IS NULL AND g.deleted_at IS NULL
          AND r.status='COMPLETED' AND r.is_authoritative=1 AND r.is_late=0`).get(goalId, workResultId);
      if (!row) throw new DomainError("work_result_not_found", "The requested work result was not found.");
      return { goalId, workResultId, workId: String(row.work_id), runId: String(row.run_id), body: messageBody(row.body) };
    });
  }
  task(goalId: string, cards = CHAT_CARD_PAGE) {
    return this.database.transaction((db) => detail(db, goalId, cards));
  }
  isHostArchived(workbenchId: string, goalId: string) {
    return this.database.transaction((db) => managedTask(db, workbenchId, goalId).archived_at !== null);
  }
  manage(change: ChatManagement, now: string) {
    this.database.transaction((db) => manage(db, change, now));
  }
  pendingTitles() {
    return this.database.transaction(pendingTitles);
  }
  title(source: PendingTitle, title: string) {
    this.database.transaction((db) => saveTitle(db, source, title));
  }
  find(command: ChatCommand) {
    return this.database.transaction((db) => existing(db, command));
  }

  question(id: string) {
    return this.database.transaction((db) => {
      const row = db.prepare("SELECT message_json,pending_json FROM desktop_chat_messages WHERE request_id=?").get(id);
      if (typeof row?.pending_json !== "string") return undefined;
      return {
        message: JSON.parse(String(row.message_json)) as ChatMessage,
        command: JSON.parse(row.pending_json) as ChatCommand,
      };
    });
  }

  context(workbenchId: string, goalId: string): GroupContext | undefined {
    return this.database.transaction((db) => {
      const group = db
        .prepare(
          `SELECT d.partner_ids,
        CASE WHEN json_array_length(c.message_json,'$.goalIds')>1 THEN
          COALESCE(json_extract(original.message_json,'$.input'),json_extract(c.message_json,'$.input')) END AS shared,
        CASE WHEN EXISTS(SELECT 1 FROM desktop_continuations c WHERE c.goal_id=i.input_id)
          THEN (SELECT c.partner_id FROM desktop_continuations c WHERE c.goal_id=i.input_id ORDER BY c.source_revision DESC LIMIT 1)
          ELSE t.selected_partner_id END AS selected_partner_id FROM joi_inbox_messages i
        LEFT JOIN desktop_groups d USING(workbench_id) LEFT JOIN desktop_tasks t ON t.goal_id=i.input_id
        LEFT JOIN desktop_chat_messages c ON c.request_id=t.receipt_id
        LEFT JOIN desktop_chat_messages original ON original.request_id=c.question_id
        WHERE i.input_id=? AND i.workbench_id=? AND d.deleted_at IS NULL AND i.dismissed_at IS NULL`,
        )
        .get(goalId, workbenchId);
      if (!group) return;
      const members = db
        .prepare(
          `SELECT p.partner_id,p.status,r.display_name,r.description FROM json_each(?) m
        JOIN partners p ON p.partner_id=m.value JOIN partner_revisions r ON p.active_revision_id=r.partner_revision_id
        WHERE p.status<>'DELETED' ORDER BY m.key`,
        )
        .all(group.partner_ids ?? "[]")
        .map((row) => ({
          partnerId: String(row.partner_id),
          name: string(row.display_name),
          role: string(row.description),
          status: String(row.status),
        }));
      const mentions = db
        .prepare(
          `SELECT j.source_revision,t.partner_id,t.work_id,t.received_at FROM joi_goal_interjections j
        JOIN desktop_interjection_targets t USING(interjection_id)
        LEFT JOIN joi_goal_interjection_reviews b ON b.goal_input_id=j.goal_input_id AND b.reviewed_at IS NULL
        WHERE j.goal_input_id=? AND (b.cutoff_source_revision IS NULL AND j.reviewed_at IS NOT NULL OR j.source_revision<=b.cutoff_source_revision)
        ORDER BY j.source_revision`,
        )
        .all(goalId)
        .map((row) => ({
          sourceRevision: Number(row.source_revision),
          partnerId: String(row.partner_id),
          ...(typeof row.work_id === "string" ? { workId: row.work_id } : {}),
          received: !!row.received_at,
        }));
      const mail = mailContext(db,workbenchId,goalId);
      if (!members.length && !mentions.length && !group.selected_partner_id && !group.shared && !mail.mailRequest && !mail.mailReplies) return;
      return {
        ...mail,
        members,
        mentions,
        ...(group.shared ? { sharedRequest: string(group.shared) } : {}),
        ...(typeof group.selected_partner_id === "string" ? { selectedPartnerId: group.selected_partner_id } : {}),
      };
    });
  }

  save({ command, message, group }: ChatRecord) {
    return this.database.transaction((db) => {
      const previous = existing(db, command);
      if (previous) return previous;
      if (group) {
        insertWorkbench(db, group.workbench);
        if (group.directory) {
          bindWorkspaceRoot(db, {
            ...group.directory,
            workbenchId: group.workbench.workbenchId,
            updatedAt: group.workbench.updatedAt,
          });
        }
        db.prepare("INSERT INTO desktop_groups(workbench_id,partner_ids,directory_hint) VALUES (?,?,?)").run(
          group.workbench.workbenchId,
          JSON.stringify(group.partnerIds),
          group.directoryHint ?? null,
        );
      }
      const receipt = insertReceipt(db, command, message);
      if (group?.alias) {
        db.prepare(
          `UPDATE desktop_groups SET display_title=?,title_request=?,title_for=(SELECT name FROM workbenches WHERE workbench_id=?)
          WHERE workbench_id=?`,
        ).run(group.alias.display ?? null, command.requestId, group.workbench.workbenchId, group.workbench.workbenchId);
      }
      return receipt;
    });
  }
}
