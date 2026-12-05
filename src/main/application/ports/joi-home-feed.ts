import type { JoiGoalDetailDto, JoiGoalDetailPage, JoiGoalTurnPage, JoiGoalTurnPageDto, JoiHomeFeedDto } from "../../../shared/joi.js";
import type { GoalResultDto, GoalResultPage, GoalResultPageDto } from "../../../shared/goal-results.js";
import type { GoalArtifactPage, GoalArtifactPageDto } from "../../../shared/goal-artifacts.js";

export interface JoiHomeFeedRepository {
  load(now: Date): Promise<JoiHomeFeedDto>;
  loadGoalDetail(goalId: string, page: JoiGoalDetailPage): Promise<JoiGoalDetailDto | null>;
  listGoalTurns?(goalId: string, page: JoiGoalTurnPage): Promise<JoiGoalTurnPageDto | null>;
  listGoalResults?(goalId: string, page: GoalResultPage): Promise<GoalResultPageDto | null>;
  getGoalResult?(goalId: string, resultId: string): Promise<GoalResultDto | null>;
  listGoalArtifacts?(goalId: string, page: GoalArtifactPage): Promise<GoalArtifactPageDto | null>;
}
