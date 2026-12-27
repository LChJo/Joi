import type { JoiGoalCardDto, WorkspaceWaitDto } from "../shared/joi";
import { goalRetryAt } from "./desktop-tasks";
import { goalInspectionDeadline } from "./goal-lifecycle-presentation";
import { currentLocale, t } from "./i18n";

const resourceLabels = {
  CAPACITY: "home.waitingForExecutionCapacity",
  WORKSPACE_READ: "home.waitingForWorkspaceReadAccess",
  WORKSPACE_WRITE: "home.waitingToWrite",
} as const;

function pendingLabel(goal: JoiGoalCardDto) {
  const { lifecycle, work } = goal;
  if (!lifecycle) {
    if (goal.recovery) return t("desk.waitSummary");
    return t(work.resourceWaiting ? "desk.waitPartner" : "desk.joiQueued");
  }
  switch (lifecycle.detailedState) {
    case "ARRANGING": return t("desk.waitAssignment");
    case "INSPECTING_PARTNERS": return t("desk.waitInspection");
    case "REVIEWING": return t("desk.waitReview");
    case "FINALIZING": return t("desk.waitSummary");
    case "SETTLING": return t("desk.waitSettlement");
    case "RECOVERING": return t("desk.waitRecovery");
    case "RECONCILING":
      return t(lifecycle.executionState === "SCHEDULED" ? "desk.waitCheck" : "desk.waitReconciliation");
  }
  if (lifecycle.policyClass === "WAITING_PARTNERS") return t("desk.waitPartner");
  if (lifecycle.policyClass === "RECOVERING") return t("desk.waitRecovery");
  return t(lifecycle.executionState === "SCHEDULED" ? "desk.waitCheck" : "desk.joiQueued");
}

export function TaskWait({ goal, workspaceWaits = [], inSummary }: {
  goal: JoiGoalCardDto; workspaceWaits?: WorkspaceWaitDto[]; inSummary?: boolean;
}) {
  const { lifecycle, work } = goal;
  if (work.waitingReasons?.length) {
    const reasons = work.waitingReasons.filter(reason => !workspaceWaits.some(wait => wait.reason === reason));
    return reasons.length ? <span>{reasons.map(reason => t(resourceLabels[reason])).join(" · ")}</span> : null;
  }
  if (workspaceWaits.length) return null;

  const observed = Date.parse(lifecycle?.observedAt ?? goal.updatedAt);
  const retry = goalRetryAt(goal);
  const check = lifecycle?.executionState === "SCHEDULED" ? goalInspectionDeadline(lifecycle) : undefined;
  const at = retry ?? (check !== undefined && check > observed ? lifecycle?.nextCheckAt : undefined);
  const date = at && new Date(at);
  const coveredByBadge = inSummary && (retry !== undefined ||
    (lifecycle?.executionState === "SCHEDULED" && lifecycle.detailedState === "RECONCILING"));
  return (
    <>
      {!coveredByBadge && <span>{retry ? t("desk.waitRetry") : pendingLabel(goal)}</span>}
      {date && <small>
        {t(retry ? "home.lifecycleNextAction" : "home.lifecycleNextCheck")}{" "}
        <time dateTime={at}>{date.toLocaleString(currentLocale(), {
          ...(date.toDateString() === new Date(observed).toDateString() ? {} : { dateStyle: "short" }),
          timeStyle: "medium",
        })}</time>
      </small>}
    </>
  );
}
