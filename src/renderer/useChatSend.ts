import type { InterjectionTarget } from "../shared/joi";
import type { StarterScene } from "../shared/starter-scenes";
import { groupRequest, type ChatGroup, type ChatMessage } from "../shared/desktop-chat";
import { MAX_MAIL_ATTACHMENT_BYTES } from "../shared/mailbox";
import { activeTask, draftFileSize, emptyDraft, showsProgress, type Draft } from "./desktop-tasks";
import { type Desk, type PendingChoice, type Supplement, useDesk } from "./useDesktopChat";
import { t } from "./i18n";

export function addressedBody(text: string, name: string) {
  if (!/^[@＠]/u.test(text) || !text.slice(1).startsWith(name)) return;
  const rest = text.slice(name.length + 1);
  return /^[\s,，]/u.test(rest) ? rest.replace(/^[\s,，]+/u, "") : undefined;
}

export function mention(desk: Desk, partnerId: string, workId?: string) {
  desk.setDrafts((previous) => {
    const draft = previous[desk.scope] ?? emptyDraft;
    const next = { ...draft, mention: partnerId, newTask: false };
    delete next.mailTo;
    const selected = desk.scoped?.task.assignments.find((w) => w.workId === workId && w.status === "RUNNING");
    if (selected) next.mentionWork = selected.workId;
    else delete next.mentionWork;
    return { ...previous, [desk.scope]: next };
  });
  desk.setModal(null);
  desk.focusInput();
}

export function tryScene(desk: Desk, scene: StarterScene) {
  desk.update({ text: t(`starters.${scene.id}.example`), scene: scene.id, onlyChat: false }, "home");
  desk.home();
}

export function questionKey(q: PendingChoice) {
  return "inputId" in q
    ? JSON.stringify(["inbox", q.inputId, q.questionId, q.questionVersion])
    : "answer:" + q.requestId + ":" + String(q.version);
}

export function createForChoice(desk: Desk, question: PendingChoice) {
  const draft = desk.creation;
  if (draft.question && questionKey(draft.question) === questionKey(question)) {
    desk.beginCreate();
    return;
  }
  const proposal = "inputId" in question ? question.workbenchProposal : undefined;
  const text =
    proposal && desk.readyForCreation
      ? [proposal.name, proposal.projectLabel, proposal.scopeSummary].filter(Boolean).join(" · ")
      : (proposal?.name ?? "");
  desk.beginCreate({ text, partnerIds: [], question });
}
function answerText(desk: Desk, q: ChatMessage) {
  const draft = desk.responses[questionKey(q)];
  return [...(draft?.options ?? []), draft?.text.trim()].filter(Boolean).join("\n");
}

export async function routeAnswer(desk: Desk, question: PendingChoice, group?: ChatGroup) {
  const key = questionKey(question);
  if (desk.sending.has(key)) return;
  desk.busy(key, true);
  desk.setError("");
  try {
    if ("inputId" in question) {
      if (!group) return;
      await desk.api.clarifyJoiMessage(question.inputId, {
        workbenchId: group.workbenchId,
        questionId: question.questionId ?? "legacy_question:" + question.inputId,
        questionVersion: question.questionVersion ?? 1,
      });
      await desk.refresh();
      if (desk.stillHere()) desk.setModal(null);
      return;
    }
    const reply = await desk.submit(key, {
      intent: "ANSWER",
      questionId: question.requestId,
      version: question.version ?? 1,
      ...(group ? { workbenchId: group.workbenchId } : { onlyChat: true }),
      text: answerText(desk, question) || (group?.name ?? t("desk.onlyChat")),
      ...(question.fromGroup ? { fromGroup: question.fromGroup } : {}),
      ...(question.fromGoal ? { fromGoal: question.fromGoal } : {}),
    });
    if (desk.stillHere() && reply.questionId === question.requestId) desk.setModal(null);
  } catch (error) {
    desk.onError(error);
  } finally {
    desk.busy(key, false);
  }
}

export function noteOwner(desk: Pick<Desk, "scoped" | "current">, note: Supplement) {
  const works = desk.scoped?.task.assignments ?? [];
  const target = note.target;
  if (target?.workId)
    return works.find(
      (work) =>
        showsProgress(work) &&
        work.workId === target.workId &&
        work.partnerId === target.partnerId &&
        (!target.runId || work.runId === target.runId),
    )?.workId;
  const reports = desk.current?.reports ?? [];
  const previous = reports.findLast((report) => report.completedAt < note.acceptedAt)?.completedAt;
  const completed = reports.find((report) => report.completedAt >= note.acceptedAt)?.completedAt;
  const round = works.filter((work) => (!previous || work.createdAt > previous) && (!completed || work.createdAt <= completed));
  if (!note.target && new Set(round.map((work) => work.partnerId ?? work.workId)).size !== 1) return;
  const eligible = round.filter(
    (work) =>
      showsProgress(work) && work.createdAt <= note.acceptedAt && (!note.target || work.partnerId === note.target.partnerId),
  );
  return eligible.length === 1 ? eligible[0]?.workId : undefined;
}

export function selectedAssignment(desk: Desk, id: string, workId?: string) {
  const assignments = desk.scoped?.task.assignments.filter((work) => work.partnerId === id) ?? [];
  return (
    assignments.find((job) => job.workId === workId && job.status === "RUNNING") ??
    assignments.findLast((job) => job.status === "RUNNING") ??
    assignments.at(-1)
  );
}

function addressed(desk: Desk, id: string, workId?: string): InterjectionTarget {
  const item = selectedAssignment(desk, id, workId);
  return { partnerId: id, ...(item ? { workId: item.workId } : {}), ...(item?.runId ? { runId: item.runId } : {}) };
}

export function useChatSend() {
  const desk = useDesk();
  const { api, current, group, configured, refresh, error, scope, nextRequest, clearRequest } = desk;
  const send = async (override?: Draft, recipient?: string) => {
    const draft = desk.draft;
    const source = override ?? draft;
    const text = source.text.trim();
    const key = recipient ? "member:" + scope + ":" + recipient : scope;
    if (!text || desk.sending.has(key) || source.files.some((file) => "uploading" in file && file.uploading)) return false;
    const memberId = recipient ?? source.mention;
    const partner = desk.members.find((item) => item.partnerId === memberId);
    if (memberId && !partner) {
      desk.setError(t("desk.mentionUnavailable"));
      return false;
    }
    const body = partner ? `@${partner.displayName} ${text}` : text;
    const attachments = source.files.flatMap((file) => ("attachmentId" in file ? [file.attachmentId] : []));
    const goal = current?.goal;
    const task = group?.workbenchId ?? source.to;
    const mailing = group && !recipient ? source.mailTo : undefined;
    if (mailing && draftFileSize(source.files) > MAX_MAIL_ATTACHMENT_BYTES) {
      desk.setError(t("mail.fileLimit"));
      return false;
    }
    if (mailing && source.files.some(file => "source" in file)) {
      desk.setError(t("desk.uploadFailed"));
      return false;
    }
    if (mailing && !desk.groups.some(room => room.workbenchId === mailing && room !== group && !room.archived)) {
      desk.setError(t("mail.invalidRecipient"));
      return false;
    }
    const request = !mailing && !partner && !source.onlyChat && !source.newTask && !source.to ? groupRequest(text) : undefined;
    const creates = !!request;
    if (request?.bare || (request && !desk.readyForCreation && !request.name)) {
      desk.beginCreate();
      return false;
    }
    const deferred = current?.state === "paused" && !source.newTask;
    if (!configured && !mailing && !creates && !deferred) {
      desk.go("connect");
      return false;
    }
    desk.busy(key, true);
    desk.setError("");
    const interjection = goal && !source.newTask && !creates && (activeTask(current) || !!goal.canInterject || deferred);
    const joiTurn = !mailing && !memberId && !creates && !interjection;
    if (joiTurn) desk.clearTurnError();
    const trackDraft = async <T>(pending: Promise<T>) => {
      if (recipient) return pending;
      const next: Draft = { text: "", files: draft.files.filter(file => "source" in file) };
      // Restore only our own placeholder. A later edit or deletion takes precedence.
      const replace = (expected: Draft, value: Draft) =>
        desk.setDrafts(previous => previous[scope] === expected ? { ...previous, [scope]: value } : previous);
      replace(draft, next);
      desk.focusInput();
      try {
        return await pending;
      } catch (reason) {
        replace(next, draft);
        throw reason;
      }
    };
    try {
      if (mailing && group) {
        const message = {
          from: group.workbenchId, to: mailing, subject: Array.from(text.split(/\r?\n/u)[0] ?? text).slice(0, 32).join(""),
          body: text, origin: goal ? { goalId: goal.goalId } : {},
          ...(attachments.length ? { attachmentIds: attachments } : {}),
        };
        await trackDraft(api.writeMail({ action: "send", id: nextRequest(key,message), ...message }));
        clearRequest(key);
        await refresh();
      } else if (goal && !source.newTask && !creates) {
        if (attachments.length && desk.data?.legacy) {
          desk.setError(t("desk.attachNote"));
          return false;
        }
        if (interjection) {
          if (!deferred && goal.canInterject === false) {
            desk.setError(t("desk.oldHost"));
            return false;
          }
          const target = partner ? addressed(desk, partner.partnerId, source.mentionWork) : undefined;
          const options = {
            ...(attachments.length ? { attachmentIds: attachments } : {}),
            ...(deferred ? { whenPaused: true } : {}),
          };
          const id = nextRequest(key, { body, target, goal: goal.goalId, ...options });
          await trackDraft(attachments.length || deferred
            ? api.sendGoalInterjection(goal.goalId, body, id, target, options)
            : api.sendGoalInterjection(goal.goalId, body, id, target));
          clearRequest(key);
        } else if (current.state === "wait") {
          desk.jump(current.key, current);
          desk.setError(t("desk.question"));
          return false;
        } else {
          const requestId = nextRequest(key, { body, goal: goal.goalId, member: partner?.partnerId, attachments });
          await trackDraft(api.retryJoiMessage(goal.goalId, {
            text: body,
            requestId,
            ...(attachments.length ? { attachmentIds: attachments } : {}),
            ...(partner ? { partnerId: partner.partnerId } : {}),
          }));
          clearRequest(key);
        }
        await refresh();
      } else if (desk.data?.legacy) {
        await trackDraft(api.sendJoiMessage(body, { attachmentIds: attachments, ...(task ? { workbenchId: task } : {}) }));
        await refresh();
      } else {
        const result = await trackDraft(desk.submit(key, {
          text,
          intent: source.onlyChat ? "CHAT" : task && !creates ? "TASK" : "AUTO",
          ...(task && !creates ? { workbenchId: task } : {}),
          ...(group ? { fromGroup: group.workbenchId } : {}),
          ...(creates && goal ? { fromGoal: goal.goalId } : {}),
          ...(partner ? { partnerIds: [partner.partnerId] } : {}),
          ...(source.scene ? { scene: source.scene } : {}),
          ...(attachments.length ? { attachmentIds: attachments } : {}),
        }));
        if (group && result.goalId && desk.stillHere()) desk.open(group, "goal:" + result.goalId);
      }
      if (recipient && desk.stillHere()) desk.focusInput();
      return true;
    } catch (reason) {
      if (joiTurn) desk.onTurnError(reason, draft);
      else if (desk.stillHere()) desk.onError(reason);
      return false;
    } finally {
      desk.busy(key, false);
    }
  };
  return { send, error };
}
