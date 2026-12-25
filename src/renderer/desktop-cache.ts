import type { ChatGroup, ChatMessage } from "../shared/desktop-chat";
import type { DeskData, DeskTask } from "./desktop-tasks";

// Desktop snapshots are JSON values. A fresh transport object alone doesn't invalidate a mounted transcript.
function equalJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length && left.every((value, i) => equalJson(value, right[i]));
  }
  if (Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equalJson(a[key], b[key]));
}

export function retainIfEqual<T>(previous: T | undefined | null, next: T): T {
  return previous != null && equalJson(previous, next) ? previous : next;
}

export function afterDeletion(data: DeskData, group: ChatGroup, task?: DeskTask) {
  const { chat, feed, conversations } = data;
  const removedGroup = task ? undefined : group.workbenchId;
  const goals = new Set<string>();
  const scopes = new Set<string>();
  if (task) {
    scopes.add(task.key);
    if (task.goal) goals.add(task.goal.goalId);
  } else {
    scopes.add("initial:" + group.workbenchId);
    scopes.add("direct:" + group.workbenchId);
    for (const item of chat.goals) if (item.workbenchId === removedGroup) goals.add(item.goalId);
    for (const item of feed.goals) if (item.workbench.workbenchId === removedGroup) goals.add(item.goalId);
    for (const item of conversations) if (item.workbenchId === removedGroup) scopes.add("conversation:" + item.conversationId);
  }
  for (const goalId of goals) scopes.add("goal:" + goalId);
  const messages = chat.messages.flatMap((message): ChatMessage[] => {
    if ((removedGroup && message.fromGroup === removedGroup) || (message.fromGoal && goals.has(message.fromGoal))) return [];
    if (removedGroup && message.workbenchId === removedGroup) {
      // A suggested destination does not own an unanswered question.
      if (message.kind !== "ask" && message.kind !== "choose") return [];
      const copy = { ...message };
      delete copy.workbenchId;
      return [copy];
    }
    if (message.goalIds?.some(id => goals.has(id))) {
      const goalIds = message.goalIds.filter(id => !goals.has(id));
      return goalIds[0] ? [{ ...message, goalIds, goalId: goalIds[0] }] : [];
    }
    return message.goalId && goals.has(message.goalId) ? [] : [message];
  });
  const next: DeskData = {
    ...data,
    chat: {
      ...(chat.mail ? { mail: {
        ...chat.mail,
        signals: Object.fromEntries(Object.entries(chat.mail.signals).filter(([owner]) => owner !== removedGroup)),
        cards: chat.mail.cards.filter(card => card.from !== removedGroup && (!card.goalId || !goals.has(card.goalId))),
      } } : {}),
      groups: chat.groups.filter(item => item.workbenchId !== removedGroup).map(item =>
        item.workbenchId === group.workbenchId && item.taskCount !== undefined
          ? { ...item, taskCount: Math.max(0, item.taskCount - 1) } : item),
      goals: chat.goals.filter(item => !goals.has(item.goalId)),
      reports: chat.reports.filter(item => !goals.has(item.goalId)),
      messages,
    },
    feed: {
      ...feed,
      goals: feed.goals.filter(item => !goals.has(item.goalId)),
      thinking: feed.thinking.filter(item => !goals.has(item.goalId)),
    },
    conversations: conversations.filter(item => !scopes.has("conversation:" + item.conversationId)),
  };
  return { next, goals, scopes };
}
