import type { JoiGoalFailureDto } from "../shared/joi";
import { errorNotice, t, translateNotice } from "./i18n";

export function goalFailureAdvice(failure: JoiGoalFailureDto) {
  if (failure.reasonCode === "main_turn_data_stalled") return {
    title: t("desk.joiStalled"),
    action: t(failure.replaySafetyUnknown ? "desk.joiStalledNoReplay" : "desk.joiStalledAdvice"),
  };
  const reason = errorNotice(failure.reasonCode);
  const synthesisValidationFailed = failure.reasonCode.startsWith("goal_synthesis_");
  const action = failure.reasonCode === "goal_requirements_user_correction_required" || failure.reasonCode === "goal_requirements_reply_impact"
    ? t("desk.turnReviewScope")
    : failure.reasonCode.startsWith("goal_requirements_") ? t("desk.turnReviewAgain")
    : synthesisValidationFailed ? t("home.retrySynthesisWithExistingWork")
    : failure.reasonCode === "source_balance" ? t("home.resolveModelBalance")
    : failure.reasonCode === "source_safety_refusal" || failure.reasonCode === "source_content_refusal" ? t("home.reviewModelContentPolicy")
    : failure.suggestedAction === "RESTART_OR_UPDATE"
    ? t("home.thisIsAnInternalJoiConfigurationIssueRestartOr")
    : failure.suggestedAction === "CHECK_MODEL_SOURCE"
      ? t("home.checkThePrimaryModelConnectionCredentialsAndAvailabilityIn")
      : t("home.submitAgainIfItFailsAgainExportDiagnosticsTo");
  return { title: reason.key === "common.requestFailed" ? t("home.joiHasStoppedRetrying") : translateNotice(reason), action };
}
