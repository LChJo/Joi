import { MessageChannel, Worker } from "node:worker_threads";
import type { JoiHomeFeedRepository } from "../../application/ports/joi-home-feed.js";
import type { WorkbenchAgentListQuery, WorkbenchAgentRepository } from "../../application/ports/workbench-agents.js";
import type { JoiGoalDetailDto, JoiGoalDetailPage, JoiGoalTurnPage, JoiGoalTurnPageDto, JoiHomeFeedDto } from "../../../shared/joi.js";
import type { GoalResultDto, GoalResultPage, GoalResultPageDto } from "../../../shared/goal-results.js";
import type { GoalArtifactPage, GoalArtifactPageDto } from "../../../shared/goal-artifacts.js";
import { WorkerRpc } from "../runtime/worker-rpc.js";

export class WorkerHomeFeedRepository implements JoiHomeFeedRepository {
  readonly #worker: Worker;
  readonly #rpc: WorkerRpc;
  readonly #agentPages = new Map<string, ReturnType<WorkbenchAgentRepository["listAgents"]>>();
  #feedInFlight: Promise<JoiHomeFeedDto> | undefined;
  #closePromise: Promise<void> | undefined;

  constructor(databasePath: string, workerUrl = new URL("./home-feed-read-worker.js", import.meta.url)) {
    const { port1, port2 } = new MessageChannel();
    this.#rpc = new WorkerRpc(port1);
    this.#worker = new Worker(workerUrl, { workerData: { databasePath, port: port2 }, transferList: [port2] });
    this.#worker.on("error", () => this.#rpc.close());
    this.#worker.on("exit", () => this.#rpc.close());
  }

  load(now: Date): Promise<JoiHomeFeedDto> {
    this.#feedInFlight ??= this.#rpc.call<JoiHomeFeedDto>("load", now).finally(() => { this.#feedInFlight = undefined; });
    return this.#feedInFlight;
  }
  listAgents(query: WorkbenchAgentListQuery): ReturnType<WorkbenchAgentRepository["listAgents"]> {
    const key = JSON.stringify([query.workbenchId, query.goalId, query.cursor, query.limit]);
    const active = this.#agentPages.get(key);
    if (active !== undefined) return active;
    const request = this.#rpc.call<Awaited<ReturnType<WorkbenchAgentRepository["listAgents"]>>>("listAgents", query)
      .finally(() => { this.#agentPages.delete(key); });
    this.#agentPages.set(key, request);
    return request;
  }


  loadGoalDetail(goalId: string, page: JoiGoalDetailPage): Promise<JoiGoalDetailDto | null> {
    return this.#rpc.call("loadGoalDetail", { goalId, page });
  }

  listGoalTurns(goalId: string, page: JoiGoalTurnPage): Promise<JoiGoalTurnPageDto | null> {
    return this.#rpc.call("listGoalTurns", { goalId, page });
  }

  listGoalResults(goalId: string, page: GoalResultPage): Promise<GoalResultPageDto | null> {
    return this.#rpc.call("listGoalResults", { goalId, page });
  }

  getGoalResult(goalId: string, resultId: string): Promise<GoalResultDto | null> {
    return this.#rpc.call("getGoalResult", { goalId, resultId });
  }

  listGoalArtifacts(goalId: string, page: GoalArtifactPage): Promise<GoalArtifactPageDto | null> {
    return this.#rpc.call("listGoalArtifacts", { goalId, page });
  }

  close(): Promise<void> {
    this.#closePromise ??= (async () => {
      try { await this.#rpc.call("close"); }
      finally { this.#rpc.close(); await this.#worker.terminate(); }
    })();
    return this.#closePromise;
  }
}
