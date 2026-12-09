import type { RemoteHomeQueries } from "./remote-command-service.js";
import type { JoiHomeFeedService } from "../joi/joi-home-feed-service.js";
import type { WorkbenchAgentService } from "../partners/workbench-agent-service.js";
import type { WorkbenchCatalog } from "../ports/workbench-context.js";
import type { PartnerRegistryService } from "../partners/partner-registry-service.js";
import { DomainError } from "../../domain/errors.js";

export class RemoteHomeQueryService implements RemoteHomeQueries {
  constructor(private readonly dependencies: {
    homeFeed: Pick<JoiHomeFeedService, "load"> & Partial<Pick<JoiHomeFeedService, "listGoalResults" | "getGoalResult" | "listGoalArtifacts" | "loadGoalDetail" | "listGoalTurns">>;
    inputs: { readDisplayText(inputId: string): Promise<string | null> };
    agents: Pick<WorkbenchAgentService, "list" | "conversation">;
    workbenches: Pick<WorkbenchCatalog, "listSummaries">;
    partners: Pick<PartnerRegistryService, "list">;
  }) {}

  async catalog() {
    const [workbenches, partners] = await Promise.all([this.dependencies.workbenches.listSummaries({ includeBindingPath: true }), this.dependencies.partners.list()]);
    return { workbenches, partners: partners.filter((p) => p.status === "ACTIVE" && p.configuration === undefined)
      .map((p) => ({ partnerId: p.partnerId, displayName: p.displayName })) };
  }

  async #resolveGoal(goalId: string) {
    const feed = await this.dependencies.homeFeed.load();
    const goal = feed.goals.find((g) => g.goalId === goalId);
    const action = feed.unassignedActions.find((a) => a.inputId === goalId);
    if (goal === undefined && action === undefined) throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    const text = await this.dependencies.inputs.readDisplayText(goalId);
    if (text === null) throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    return { ...(goal === undefined ? {} : { goal }), ...(action === undefined ? {} : { action }), text };
  }

  async goal(goalId: string) {
    const resolved = await this.#resolveGoal(goalId);
    const detail = resolved.goal === undefined ? undefined
      : await this.dependencies.homeFeed.loadGoalDetail?.(goalId, { view: "summary" });
    if (detail == null) return resolved;
    // Only public execution facts are sent; the enclosing detail contains desktop-only actions.
    return { ...resolved, detail: { leaderModel: detail.leaderModel, progress: detail.harness?.progress } };
  }

  async agents(goalId: string, cursor?: string) {
    const { goal } = await this.#resolveGoal(goalId);
    if (goal === undefined || goal.workbench.workbenchId === "") return { items: [] };
    return this.dependencies.agents.list({ goalId, workbenchId: goal.workbench.workbenchId, limit: 25, ...(cursor === undefined ? {} : { cursor }) });
  }

  async results(goalId: string, cursor?: string) {
    const page = await this.dependencies.homeFeed.listGoalResults?.(goalId, cursor === undefined ? {} : { cursor });
    if (page == null) throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    return page;
  }

  async turns(goalId: string, cursor?: string) {
    const { goal } = await this.#resolveGoal(goalId);
    if (goal === undefined) throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    const page = await this.dependencies.homeFeed.listGoalTurns?.(goalId, { limit: 24, ...(cursor === undefined ? {} : { cursor }) });
    if (page == null) throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    return page;
  }

  async map(goalId: string, cursor?: string) {
    const prefix = `map:${goalId}:`;
    const expired = () => new DomainError("remote_cursor_expired", "Refresh this route map.");
    const position = cursor?.slice(prefix.length);
    if (cursor !== undefined && (!cursor.startsWith(prefix) || !/^\d+:\d+:\d+$/u.test(position ?? ""))) throw expired();
    const offset = position === undefined ? 0 : Number(position.split(":")[2]);
    if (!Number.isSafeInteger(offset)) throw expired();
    const page = await this.dependencies.homeFeed.loadGoalDetail?.(goalId, { view: "map", offset });
    if (page == null) throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    const harness = page.harness;
    if (harness === undefined) {
      if (cursor !== undefined) throw expired();
      return { harness: null };
    }
    const version = [harness.detailRevision ?? harness.revision, harness.pathOrderRevision ?? harness.revision, ""].join(":");
    if (position !== undefined && !position.startsWith(version)) throw expired();
    return {
      harness,
      ...(page.nextOffset === undefined ? {} : { nextCursor: `${prefix}${version}${String(page.nextOffset)}` }),
    };
  }

  async artifacts(goalId: string, cursor?: string) {
    const page = await this.dependencies.homeFeed.listGoalArtifacts?.(goalId, cursor === undefined ? {} : { cursor });
    if (page == null) throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    return page;
  }

  async result(goalId: string, resultId: string) {
    const result = await this.dependencies.homeFeed.getGoalResult?.(goalId, resultId);
    if (result == null) throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    return result;
  }

  async conversation(goalId: string, agentId: string, cursor?: string) {
    const { goal } = await this.#resolveGoal(goalId);
    if (goal === undefined || goal.workbench.workbenchId === "") throw new DomainError("remote_goal_unavailable", "Goal is unavailable.");
    return this.dependencies.agents.conversation({ agentId, goalId, workbenchId: goal.workbench.workbenchId, limit: 20, ...(cursor === undefined ? {} : { cursor }) });
  }
}
