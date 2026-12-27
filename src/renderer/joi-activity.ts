import type { JoiThinkingItemDto } from "../shared/joi";
import { activeTask, assignmentState, pendingTask, showsProgress, type DeskTask } from "./desktop-tasks";
import type { ChatAssignment } from "../shared/desktop-chat";

export const expressions = {
  preparing: ["thinking", "desk.joiPreparing"],
  assigning: ["thinking", "desk.joiAssigning"],
  queued: ["waiting", "desk.joiQueued"],
  reviewing: ["reading", "desk.joiReviewing"],
  summarizing: ["reading", "desk.joiSummarizing"],
  extending: ["thinking", "desk.joiNext"],
  processing: ["thinking", "desk.joiProcessing"],
} as const;

export type Activity = keyof typeof expressions;

export function thinkingActivity(item: JoiThinkingItemDto): Activity {
  if (item.phase === "queued") return "queued";
  switch (item.stage) {
    case "REVIEWING": return "reviewing";
    case "FINALIZING": return "summarizing";
    case "EXTENDING": return "extending";
    case "DISPATCHING": return "assigning";
    case "PLANNING": return "preparing";
    default: return "processing";
  }
}

export function taskActivity(task: DeskTask, jobs: ChatAssignment[] | undefined, thinking?: JoiThinkingItemDto): Activity | undefined {
  const goal = task.goal;
  if (!goal || goal.failure || !activeTask(task)) return;
  // Only visible, unfinished assignments can speak for this round. Reports and completed work can be historical.
  if (jobs?.some(work => {
    if (!showsProgress(work)) return false;
    const state = assignmentState(work);
    return state === "running" || state === "queued" || state === "wait";
  })) return;
  if (task.live) return "processing";
  if (pendingTask(task)) return "queued";
  if (goal.status === "FINALIZING") return "summarizing";
  if (goal.status === "REVIEWING" || goal.interjectionReviewing) return "reviewing";
  if (goal.status === "EXTENDING") return "extending";
  if (thinking && thinking.phase !== "settled") return thinkingActivity(thinking);
  if (goal.status === "ARRANGED") return "assigning";
  if (task.state === "preparing") return "preparing";
  return jobs && goal.status === "RUNNING" ? "processing" : undefined;
}
