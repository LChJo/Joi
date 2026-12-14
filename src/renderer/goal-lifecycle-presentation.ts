import type { JoiGoalLifecycleDto } from "../shared/joi.js";
import { currentLocale, t } from "./i18n.js";

const POLICY_KEYS={ WAITING_PARTNERS: "home.joiProgressPartners",DISPATCHING: "home.planning",ORGANIZING: "home.summarizing",
  RECOVERING: "home.joiProgressRecovering",EXPLORING: "home.lifecycleExploring",WAITING_USER: "home.joiProgressUser",
  PAUSED: "home.lifecyclePaused",FINISHED: "home.joiProgressCompleted" } as const;
const DETAIL_KEYS={ ARRANGING: "home.planning",ARRANGED: "home.queued",RUNNING: "home.executing",REVIEWING: "home.reviewing",
  FINALIZING: "home.summarizing",SETTLING: "home.lifecycleSettling",EXTENDING: "home.extendingAfterReview",
  INSPECTING_PARTNERS: "home.lifecycleInspecting",RECONCILING: "home.lifecycleExploring",RECOVERING: "home.joiProgressRecovering",
  STOPPING: "home.supervisionStopping",STOP_UNCONFIRMED: "home.supervisionUnconfirmed",COMPLETED: "status.completed",
  COMPLETED_WITH_GAPS: "home.completedWithGaps",FAILED: "home.failed763284",CANCELED: "status.canceled" } as const;
const REASON_KEYS={ goal_queue_stalled: "home.lifecycleQueueStalled",goal_no_progress: "home.lifecycleNoProgressPaused",
  goal_inspection_failed: "home.lifecycleInspectionFailed",
  goal_recovery_exhausted: "home.lifecycleRecoveryExhausted",goal_source_unavailable: "home.lifecycleSourceUnavailable",
  goal_unknown_effects_unresolved: "home.lifecycleUnknownEffectsUnresolved",
  main_turn_stop_unconfirmed: "home.lifecycleStopUnconfirmedPaused" } as const;

export function goalLifecycleLabel(lifecycle: JoiGoalLifecycleDto): string {
  if (lifecycle.policyClass === "EXPLORING" && (lifecycle.executionState === "SCHEDULED" || lifecycle.executionState === "QUEUED")) return t("home.stateCheck");
  if (lifecycle.policyClass==='PAUSED') return t(lifecycle.detailedState==='USER_PAUSED' ? "home.lifecycleUserPaused" : "home.lifecyclePaused");
  if (lifecycle.policyClass==='WAITING_USER') return t(lifecycle.detailedState==='NEEDS_SUPPLEMENT' ? "home.lifecycleNeedsSupplement" : POLICY_KEYS.WAITING_USER);
  const key=lifecycle.detailedState in DETAIL_KEYS ? DETAIL_KEYS[lifecycle.detailedState as keyof typeof DETAIL_KEYS] : undefined;
  return t(key ?? POLICY_KEYS[lifecycle.policyClass]);
}

export function goalLifecycleExecutionLabel(lifecycle: JoiGoalLifecycleDto): string | undefined {
  if (lifecycle.executionState==='SCHEDULED') return t("home.lifecycleScheduled");
  if (lifecycle.executionState==='QUEUED') return t("home.joiProgressQueued");
  if (lifecycle.executionState==='STOPPING') return t("home.supervisionStopping");
  if (lifecycle.executionState==='STOP_UNCONFIRMED') return t("home.supervisionUnconfirmed");
  return undefined;
}

export function goalInspectionDeadline(lifecycle: JoiGoalLifecycleDto | undefined): number | undefined {
  if (lifecycle === undefined || lifecycle.ownerTurnId !== undefined || lifecycle.nextCheckAt === undefined
    || ["PAUSED", "WAITING_USER", "FINISHED"].includes(lifecycle.policyClass)) return undefined;
  const deadline = Date.parse(lifecycle.nextCheckAt);
  return Number.isFinite(deadline) ? deadline : undefined;
}

export function goalInspectionRemaining(deadline: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function goalLifecycleNotice(lifecycle: JoiGoalLifecycleDto): string | undefined {
  if (lifecycle.policyClass==='PAUSED') {
    if (lifecycle.detailedState==='USER_PAUSED') return undefined;
    const key=lifecycle.reasonCode!==undefined && lifecycle.reasonCode in REASON_KEYS ? REASON_KEYS[lifecycle.reasonCode as keyof typeof REASON_KEYS] : undefined;
    return t(key ?? "home.lifecyclePausedHint");
  }
  if (lifecycle.policyClass==='WAITING_USER' || lifecycle.policyClass==='FINISHED') return undefined;
  const displayTime=(value: string) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(currentLocale()) : "—";
  if (lifecycle.nextActionAt!==undefined) return t("home.lifecycleActionScheduled",{ time: displayTime(lifecycle.nextActionAt) });
  return undefined;
}
