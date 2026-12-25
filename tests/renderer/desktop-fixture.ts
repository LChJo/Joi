import { DigitalLifeApi } from "../../src/renderer/api";
import type { ChatGroup, ChatTaskDetail, DesktopChatDto } from "../../src/shared/desktop-chat";
import type { JoiGoalCardDto, PartnerDto } from "../../src/shared/joi";

export const now = "2026-12-04T12:00:00.000Z";
export const group: ChatGroup = {
  name: "灵感周刊",
  archived: false,
  scopeSummary: "编辑部",
  updatedAt: now,
  workbenchId: "weekly",
  partnerIds: ["scenario_starter_lime", "scenario_starter_rose"],
};
export const actor: PartnerDto = {
  capabilities: [],
  createdBy: "joi",
  displayName: "小墨",
  engine: "pi-core",
  kind: "local-pi",
  inFlightCount: 1,
  knowledgeDocCount: 0,
  lifecyclePolicy: "DRAIN",
  partnerId: "scenario_starter_lime",
  partnerRevisionId: "rev",
  registryRevision: 1,
  skills: [],
  status: "ACTIVE",
  tools: [],
};
export function goal(goalId: string, title: string): JoiGoalCardDto & { status: "RUNNING" } {
  return {
    goalId,
    workbench: group,
    title,
    canDelete: false,
    canInterject: true,
    status: "RUNNING",
    work: { active: 1, total: 1, completed: 0, failed: 0 },
    agentCount: 1,
    updatedAt: now,
  };
}
export function fixture() {
  const api = new DigitalLifeApi("http://localhost", true);
  vi.spyOn(api, "watchJoiProgress").mockImplementation(() => () => undefined);
  const goals: JoiGoalCardDto[] = [goal("a", "采访提纲"), goal("b", "订阅页文案")];
  const data: DesktopChatDto = {
    groups: [group],
    messages: [],
    reports: [],
    goals: goals.map(({ goalId, title }) => ({
      goalId,
      title,
      workbenchId: "weekly",
      createdAt: now,
      partnerIds: [actor.partnerId],
      archived: false,
    })),
  };
  const runtime = { configured: true, status: "READY" as const };
  vi.spyOn(api, "listInteractions").mockResolvedValue({ items: [] });
  const runtimeRequest = vi.spyOn(api, "joiRuntime").mockResolvedValue(runtime);
  const conversations = vi.spyOn(api, "listConversations").mockResolvedValue({ items: [] });
  const snapshot = vi.spyOn(api, "joiSnapshot").mockResolvedValue({
    workbenchChanges: [],
    workbenches: [group],
    modelSources: [],
    runtime,
    partners: [actor, { ...actor, partnerId: "scenario_starter_rose", displayName: "小播" }],
    work: [],
  });
  // Each HTTP read owns its snapshot, even if the server changes a goal in place.
  const feed = vi.spyOn(api, "joiHomeFeed").mockImplementation(() =>
    Promise.resolve({ goals: structuredClone(goals), thinking: [], unassignedActions: [] }));
  const desktop = vi.spyOn(api, "desktopChat").mockImplementation(() => Promise.resolve(structuredClone(data)));
  const listGoalInterjections = vi.spyOn(api, "listGoalInterjections").mockResolvedValue({ items: [] });
  const chatTask = vi.spyOn(api, "chatTask").mockImplementation((goalId) =>
    Promise.resolve<ChatTaskDetail>({
      goalId,
      original: "Original " + goalId,
      files: [],
      answers: [],
      assignments: [
        {
          workId: "w" + goalId,
          partnerId: actor.partnerId,
          name: actor.displayName,
          status: "RUNNING",
          dependencies: [],
          title: "写初稿",
          latest: ["初稿第一段", "初稿第二段"],
          createdAt: now,
          updatedAt: now,
        },
      ],
    }),
  );
  vi.spyOn(api, "joiGoalDetail").mockImplementation((goalId) => Promise.resolve({ goalId, fullTitle: "Original " + goalId }));
  const listWorkbenchAgents = vi.spyOn(api, "listWorkbenchAgents").mockResolvedValue({ items: [] });
  const send = vi
    .spyOn(api, "sendChat")
    .mockImplementation((command) =>
      Promise.resolve({ requestId: command.requestId, input: command.text, kind: "reply", createdAt: now }),
    );
  const interject = vi
    .spyOn(api, "sendGoalInterjection")
    .mockResolvedValue({ goalId: "a", interjectionId: "i", acceptedAt: now, sourceRevision: 2, status: "PENDING" });
  return { api, conversations, snapshot, desktop, listWorkbenchAgents, listGoalInterjections, data, goals, send, interject, chatTask, feed, runtimeRequest };
}
