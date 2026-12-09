import { describe, expect, it, vi } from "vitest";
import { RemoteHomeQueryService } from "../../src/main/application/remote/remote-home-queries.js";
import { RemoteCommandService } from "../../src/main/application/remote/remote-command-service.js";
import { isRemoteCommand } from "../../src/main/infrastructure/remote/remote-access-host.js";
import type { RemoteReadPage } from "../../src/shared/remote.js";

function fixture() {
  const dependencies = {
    homeFeed: { load: vi.fn().mockResolvedValue({ goals: [{ goalId: "g", workbench: { workbenchId: "b" } }], unassignedActions: [{ inputId: "q" }] }) },
    inputs: { readDisplayText: vi.fn().mockResolvedValue("whole user text") },
    agents: { list: vi.fn().mockResolvedValue({ items: [] }), conversation: vi.fn().mockResolvedValue({ items: [] }) },
    workbenches: { listSummaries: vi.fn().mockResolvedValue([{ workbenchId: "b", name: "Research" }]) },
    partners: { list: vi.fn().mockResolvedValue([
      { partnerId: "p", displayName: "Researcher", status: "ACTIVE", promptRef: "private" },
      { partnerId: "off", status: "DISABLED" }, { partnerId: "bad", status: "ACTIVE", configuration: {} },
    ]) },
  };
  return { dependencies, queries: new RemoteHomeQueryService(dependencies) };
}

describe("remote home queries", () => {
  it("preserves lifecycle policy and observation metadata in the paired goal protocol", async () => {
    const { dependencies,queries }=fixture();
    const lifecycle={ version: 1,policyClass: "PAUSED",detailedState: "FAILED",executionState: "STOP_UNCONFIRMED",
      reasonCode: "main_turn_stop_unconfirmed",observedAt: "2026-11-27T00:00:00.000Z",enteredAt: "2026-11-26T23:00:00.000Z",noProgressCount: 3,noProgressLimit: 3 };
    dependencies.homeFeed.load.mockResolvedValue({ goals: [{ goalId: "g",workbench: { workbenchId: "b" },lifecycle }],unassignedActions: [] });
    const service=new RemoteCommandService({ queries,inbox: { accept: vi.fn() },homeFeed: dependencies.homeFeed });
    const response=await service.handle({ kind: "goal.get",goalId: "g",requestId: "lifecycle" },"phone");
    const page=JSON.parse((response.result as RemoteReadPage).chunk) as { goal: { lifecycle: unknown } };
    expect(page.goal.lifecycle).toEqual(lifecycle);
  });
  it("returns only safe goal progress and model facts with the existing detail read", async () => {
    const { dependencies } = fixture();
    const leaderModel = { name: "Main", model: "model" };
    const progress = { state: "WAITING_PARTNERS", recentTurns: [{ turnId: "turn", summary: { plannedWork: 2 } }] };
    const loadGoalDetail = vi.fn().mockResolvedValue({ goalId: "g", leaderModel, harness: { progress }, replyHistory: [{ text: "private detail" }], canInterject: true });
    const queries = new RemoteHomeQueryService({ ...dependencies, homeFeed: { ...dependencies.homeFeed, loadGoalDetail } });
    const service = new RemoteCommandService({ queries, inbox: { accept: vi.fn() }, homeFeed: dependencies.homeFeed });
    const response = await service.handle({ kind: "goal.get", requestId: "detail", goalId: "g" }, "phone");
    const page = JSON.parse((response.result as RemoteReadPage).chunk) as { detail: unknown };
    expect(page.detail).toEqual({ leaderModel, progress });
    expect(JSON.stringify(page)).not.toContain("private detail");
    expect(loadGoalDetail).toHaveBeenCalledWith("g", { view: "summary" });
    await queries.goal("q");
    expect(loadGoalDetail).toHaveBeenCalledTimes(1);
  });
  it("pages public turn history through the strictly bounded goal-only read command", async () => {
    const { dependencies } = fixture();
    const listGoalTurns = vi.fn().mockResolvedValue({ items: [{ turnId: "t", status: "COMPLETED" }], nextCursor: "next" });
    const queries = new RemoteHomeQueryService({ ...dependencies, homeFeed: { ...dependencies.homeFeed, listGoalTurns } });
    const service = new RemoteCommandService({ queries, inbox: { accept: vi.fn() }, homeFeed: dependencies.homeFeed });
    const command = { kind: "goal.turns" as const, requestId: "turns", goalId: "g", cursor: "prior" };
    expect(isRemoteCommand(command)).toBe(true);
    expect(isRemoteCommand({ ...command, limit: 1000 })).toBe(false);
    const response = await service.handle(command, "phone");
    expect(JSON.parse((response.result as RemoteReadPage).chunk)).toEqual({ items: [{ turnId: "t", status: "COMPLETED" }], nextCursor: "next" });
    expect(listGoalTurns).toHaveBeenCalledWith("g", { cursor: "prior", limit: 24 });
    expect((await service.handle({ ...command, goalId: "missing" }, "phone")).error?.code).toBe("remote_goal_unavailable");
    expect(listGoalTurns).toHaveBeenCalledTimes(1);
  });
  it("reads the versioned goal map without exposing the enclosing detail projection", async () => {
    const { dependencies } = fixture();
    const harness = { detailRevision: 9, pathOrderRevision: 4, currentLayer: 33, paths: [{ pathId: "path", title: "token=secret" }] };
    const loadGoalDetail = vi.fn().mockResolvedValue({ goalId: "g", fullTitle: "outside map", harness, nextOffset: 50 });
    const queries = new RemoteHomeQueryService({ ...dependencies, homeFeed: { ...dependencies.homeFeed, loadGoalDetail } });
    const service = new RemoteCommandService({ queries, inbox: { accept: vi.fn() }, homeFeed: dependencies.homeFeed });
    const command = { kind: "goal.map" as const, requestId: "map", goalId: "g" };
    expect(isRemoteCommand(command)).toBe(true);
    expect(isRemoteCommand({ ...command, offset: 50 })).toBe(false);
    const response = await service.handle(command, "phone");
    const page = JSON.parse((response.result as RemoteReadPage).chunk) as { nextCursor: string };
    expect(page).toMatchObject({ harness: { currentLayer: 33 } });
    expect(typeof page.nextCursor).toBe("string");
    expect(JSON.stringify(page)).not.toMatch(/outside map|token=secret/);
    expect(loadGoalDetail).toHaveBeenLastCalledWith("g", { view: "map", offset: 0 });
    expect((await service.handle({ ...command, cursor: page.nextCursor }, "phone")).error).toBeUndefined();
    expect(loadGoalDetail).toHaveBeenLastCalledWith("g", { view: "map", offset: 50 });
    loadGoalDetail.mockResolvedValue({ harness: { ...harness, detailRevision: 10 } });
    expect((await service.handle({ ...command, cursor: page.nextCursor }, "phone")).error?.code).toBe("remote_cursor_expired");
    expect((await service.handle({ ...command, goalId: "other", cursor: page.nextCursor }, "phone")).error?.code).toBe("remote_cursor_expired");
    loadGoalDetail.mockResolvedValue(null);
    expect((await service.handle(command, "phone")).error?.code).toBe("remote_goal_unavailable");
  });

  it.each([["message.archive", "archive"], ["message.unarchive", "unarchive"]] as const)("admits %s from a paired client", async (kind, operation) => {
    const change = vi.fn().mockResolvedValue({ inputId: "g" });
    const service = new RemoteCommandService({ homeFeed: { load: vi.fn() }, inbox: { accept: vi.fn(), [operation]: change } });
    const command = { kind, requestId: "change-archive", inputId: "g" };
    expect(isRemoteCommand(command)).toBe(true);
    expect((await service.handle(command, "phone")).error).toBeUndefined();
    expect(change).toHaveBeenCalledExactlyOnceWith({ inputId: "g" });
  });
  it("returns only selectable catalog metadata and resolves goal scope before reading records", async () => {
    const { queries, dependencies } = fixture();
    expect(await queries.catalog()).toEqual({ workbenches: [{ workbenchId: "b", name: "Research" }], partners: [{ partnerId: "p", displayName: "Researcher" }] });
    expect(dependencies.workbenches.listSummaries).toHaveBeenCalledWith({ includeBindingPath: true });
    expect(await queries.goal("q")).toMatchObject({ action: { inputId: "q" }, text: "whole user text" });
    expect(await queries.agents("q")).toEqual({ items: [] });
    await queries.agents("g", "cursor");
    expect(dependencies.agents.list).toHaveBeenCalledWith({ goalId: "g", workbenchId: "b", limit: 25, cursor: "cursor" });
    await queries.conversation("g", "a");
    expect(dependencies.agents.conversation).toHaveBeenCalledWith({ goalId: "g", workbenchId: "b", agentId: "a", limit: 20 });
    await expect(queries.goal("missing")).rejects.toMatchObject({ code: "remote_goal_unavailable" });
    await expect(queries.conversation("q", "a")).rejects.toMatchObject({ code: "remote_goal_unavailable" });
    dependencies.inputs.readDisplayText.mockResolvedValue(null);
    await expect(queries.goal("g")).rejects.toMatchObject({ code: "remote_goal_unavailable" });
  });

  it("preserves an already abbreviated binding path in the paired catalog", async () => {
    const { queries, dependencies } = fixture();
    dependencies.workbenches.listSummaries.mockResolvedValue([{ workbenchId: "b", name: "Research", bindingPath: "/…/team/project/repo" }]);
    const service = new RemoteCommandService({ queries, inbox: { accept: vi.fn() }, homeFeed: dependencies.homeFeed });
    const response = await service.handle({ kind: "catalog.get", requestId: "catalog" }, "phone");
    expect(JSON.parse((response.result as RemoteReadPage).chunk)).toMatchObject({ workbenches: [{ bindingPath: "/…/team/project/repo" }] });
  });

  it("routes all supported reads and mutations, sanitizes reads and expires pages", async () => {
    let now = 0;
    const { queries } = fixture();
    const accepted = { inputId: "g", status: "PENDING" };
    const inbox = { accept: vi.fn(), clarify: vi.fn().mockResolvedValue(accepted), retry: vi.fn().mockResolvedValue(accepted),
      cancel: vi.fn().mockResolvedValue(accepted), dismiss: vi.fn().mockResolvedValue(accepted), closeHistoricalReview: vi.fn().mockResolvedValue(accepted) };
    const service = new RemoteCommandService({ queries, inbox, now: () => now,
      homeFeed: { load: vi.fn().mockResolvedValue({ goals: [], text: "x".repeat(40_000) + " token=secret C:\\private\\file" }) } });
    for (const kind of ["catalog.get", "goal.get", "goal.agents", "agent.conversation"]) {
      const response = await service.handle({ kind, goalId: "g", agentId: "a", requestId: kind } as never);
      expect(response.result).toHaveProperty("encoding", "json");
    }
    for (const kind of ["message.clarify", "message.retry", "message.cancel", "message.dismiss", "message.closeHistoricalReview"]) {
      expect((await service.handle({ kind, inputId: "g", requestId: kind } as never)).result).toEqual(accepted);
    }
    const first = await service.handle({ kind: "feed.get", paged: true, requestId: "f" }, "phone");
    const cursor = (first.result as { nextCursor: string }).nextCursor;
    now = 60_001;
    expect((await service.handle({ kind: "read.next", cursor, requestId: "next" }, "phone")).error?.code).toBe("remote_cursor_expired");
    service.release("phone");
    expect((await service.handle({ kind: "read.next", cursor, requestId: "next" }, "phone")).error?.code).toBe("remote_cursor_expired");
  });

  it("validates the extended command allowlist", () => {
    expect(isRemoteCommand(null)).toBe(false);
    for (const kind of ["catalog.get", "goal.get", "goal.agents", "agent.conversation", "read.next", "message.clarify", "message.retry", "message.cancel", "message.dismiss", "message.closeHistoricalReview"]) {
      expect(isRemoteCommand({ kind, requestId: "r", goalId: "g", agentId: "a", inputId: "g", cursor: "c" })).toBe(true);
    }
    expect(isRemoteCommand({ kind: "feed.get", requestId: "r", paged: "yes" })).toBe(false);
    expect(isRemoteCommand({ kind: "feed.get", requestId: "r", paged: true, preview: true })).toBe(true);
    expect(isRemoteCommand({ kind: "feed.get", requestId: "r", paged: true, preview: "yes" })).toBe(false);
    expect(isRemoteCommand({ kind: "message.send", requestId: "r", text: "t", idempotencyKey: "k", workbenchId: 42 })).toBe(false);
    expect(isRemoteCommand({ kind: "message.retry", requestId: "r", inputId: "g", text: "x".repeat(8001) })).toBe(false);
    expect(isRemoteCommand({ kind: "message.clarify", requestId: "r", inputId: "g", actionChoice: "DELETE" })).toBe(false);
    // The question a card advertises is what a gate-backed clarification is matched against, so it
    // has to survive the allowlist. Optional, because a clarification raised by something other
    // than a gate has no question to name.
    expect(isRemoteCommand({ kind: "message.clarify", requestId: "r", inputId: "g", actionChoice: "CONTINUE", questionId: "q-1", questionVersion: 3 })).toBe(true);
    expect(isRemoteCommand({ kind: "message.clarify", requestId: "r", inputId: "g", questionId: "", questionVersion: 1 })).toBe(false);
    expect(isRemoteCommand({ kind: "message.clarify", requestId: "r", inputId: "g", questionId: "q-1", questionVersion: 0 })).toBe(false);
    expect(isRemoteCommand({
      inputId: "g", kind: "workbench.create", requestId: "r", name: "研究工作台", personaSummary: "专注研究与核验。",
      projectLabel: "研究", scopeSummary: "研究资料与结论。",
    })).toBe(true);
    expect(isRemoteCommand({
      inputId: "g", kind: "workbench.create", requestId: "r", name: "x".repeat(81), personaSummary: "专注研究与核验。",
      projectLabel: "研究", scopeSummary: "研究资料与结论。",
    })).toBe(false);
    expect(isRemoteCommand({ kind: "file.read", requestId: "r", inputId: "g" })).toBe(false);
  });
});
