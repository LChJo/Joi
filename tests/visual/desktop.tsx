import "../../src/renderer/styles.css";
import "../../src/renderer/desktop.css";
import { createRoot } from "react-dom/client";
import { SetupJourney, AccessScreen } from "../../src/renderer/Onboarding";
import { ConsoleApp } from "../../src/renderer/Console";
import { DigitalLifeApi } from "../../src/renderer/api";
import { configureLocale } from "../../src/renderer/i18n";
import type { ChatGroup, ChatAssignment, DesktopChatDto } from "../../src/shared/desktop-chat";
import type { StatisticsQuery } from "../../src/shared/statistics";
import type { GoalReplyHistoryEntry, JoiGoalCardDto, JoiRuntimeDto, ModelSourceDto, PartnerDto, WorkbenchArtifactDto } from "../../src/shared/joi";
import { starterRoles, type StarterRole } from "../../src/shared/starter-scenes";

const scene = location.hash.slice(1);
const lang = new URLSearchParams(location.search).get("lang") === "en" ? "en" : "zh-CN";
configureLocale({ preference: lang, systemLanguages: [lang] });
localStorage.setItem("joi.appearance", new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light");
const time = (minutes = 0) => {
  const now = new Date();
  now.setHours(14, 20 + minutes, 0, 0);
  return now.toISOString();
};
const id = (role: StarterRole) => "scenario_starter_" + role;
const runtime: JoiRuntimeDto = { configured: scene !== "no-model", status: "READY" };
const partners: PartnerDto[] = (Object.keys(starterRoles) as StarterRole[]).map((role) => ({
  partnerId: id(role),
  partnerRevisionId: id(role) + "-revision",
  displayName: starterRoles[role][0],
  description: starterRoles[role][1],
  capabilities: [],
  createdBy: "joi",
  engine: "pi-core",
  inFlightCount: scene === "welcome" ? 0 : role === "lime" ? 2 : role === "tangerine" ? 1 : 0,
  kind: "local-pi",
  knowledgeDocCount: 0,
  lifecyclePolicy: "DRAIN",
  registryRevision: 1,
  skills: [],
  status: "ACTIVE",
  tools: [],
}));
function room(workbenchId: string, name: string, roles: StarterRole[]): ChatGroup {
  return { workbenchId, name, partnerIds: roles.map(id), archived: false, scopeSummary: "从选题到发布", updatedAt: time() };
}
const weekly = room("weekly", "灵感周刊", ["lime", "tangerine", "rose"]);
const site = room("site", "官网改版", ["mint", "tangerine"]);
const research = room("research", "读者研究", ["violet"]);
const groups = [
  weekly,
  research,
  site,
  room("analytics", "增长分析", ["blue", "rose"]),
  room("trip", "周末出行", ["route", "budget"]),
  room("book", "读书会", ["blue", "violet", "lime"]),
];
const goals: JoiGoalCardDto[] = [];
const original = "这期写 AI 协作。用三份访谈写稿，配好封面，周五发布。";
const summary = "近六成读者想看 AI 协作。建议下期从三人接力写稿的故事讲起。";
const waiting = scene === "ask-group";
const surveyBody =
  "128 位读者参与了投票，其中 76 位选择了「AI 协作」，占 59.4%。这个选题获得了过半支持。\n\n建议下期聚焦一次真实的三人接力写稿经历，从谁起草、谁补充资料到谁做最后校对，讲清楚 AI 在每一步帮上了什么忙。";
const surveyNotes = [
  "三人接力写稿的分工", "从访谈到初稿的第一步", "怎样保留作者的语气", "交稿前的核对清单",
  "写作工具如何选", "编辑和作者怎样协作", "素材整理的习惯", "下期选题的讨论方式",
];
const surveyConclusion = [
  "**128 位读者**参与投票，76 位选择了「AI 协作」，占 59.4%。其中 47 位留下了具体建议。",
  "",
  "### 读者建议明细",
  "",
  "| # | 建议主题 | 回答 ID | 选题 | 渠道 | 状态 | 优先级 | 跟进日期 | 负责人 | 提交时间 | 原文 | 备注 |",
  "| ---: | --- | ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ...Array.from({ length: 47 }, (_, index) => {
    const number = String(9012400101 + index);
    return "| " + String(index + 1) + " | " + (surveyNotes[index % surveyNotes.length] ?? "") + " | " + number +
      " | AI 协作 | " + (index % 2 ? "邮件" : "站内投票") + " | 已核对 | " + (index % 3 ? "P2" : "P1") +
      " | 2026-12-31 | 小研 | 2026-12-23 09:" + String(index + 10) + " | [查看](https://example.test/feedback/" +
      number + ") | " + (index % 3 ? "归入素材库" : "**适合采访**") + " |";
  }),
  "",
  "建议从一次真实的交稿讲起，分别呈现起草、核实与校对三个环节。",
].join("\n");

const fileRows: WorkbenchArtifactDto[] = [
  { artifactId: "votes", name: "survey_data", directory: "survey_data", kind: "DIRECTORY", mimeType: "inode/directory", fileCount: 46, size: 0 },
  { artifactId: "notes", name: "nodes", directory: "survey_data/nodes", kind: "DIRECTORY", mimeType: "inode/directory", fileCount: 74, size: 0 },
  { artifactId: "poll", name: "选题投票.csv", kind: "FILE", mimeType: "text/csv", size: 230 },
  { artifactId: "long", name: "第七期周刊读者来信与选题票数统计及访谈意向反馈明细（校订版）.xlsx", kind: "FILE", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 2340 },
  { name: "访谈提纲.md", kind: "FILE", mimeType: "text/markdown", size: 52 },
];
function surveyMessages() {
  const execute = (key: string, text: string, failed = false) => [
    { role: "TOOL", kind: "TOOL_CALL", toolName: "bash", toolCallId: key, text },
    { role: "TOOL", kind: "TOOL_RESULT", toolName: "bash", toolCallId: key, toolState: failed ? "failed" : "completed",
      text: failed ? "未找到输入文件" : "处理完毕" },
  ];
  const items = [
    { role: "USER", kind: "MARKDOWN", text: "请核对投票结果，整理读者的选题建议。" },
    { role: "AGENT", kind: "MARKDOWN", text: "我先按回答编号去重，再核对两份记录。" },
    ...execute("count", "node scripts/count.js responses.csv", true),
    ...execute("retry", "node scripts/count.js data/responses.csv"),
    { role: "AGENT", kind: "MARKDOWN", text: "共 128 份有效回答，接下来按主题整理补充建议。" },
    ...execute("notes", "node scripts/topics.js data/responses.csv"),
    { role: "AGENT", kind: "MARKDOWN", text: surveyConclusion },
    ...(scene === "file-rows" ? fileRows.map(artifact => ({ role: "AGENT", kind: "ARTIFACT", artifact })) : []),
  ];
  return { items: items.map((entry, i) => ({ ...entry, sequence: i + 1, entryId: String(i), createdAt: time(i - 10) })) };
}

const surveyTally = "128 位读者参与，76 位想了解 AI 协作。";
const objectives: Record<string, string> = {
  issue: "完成本期周刊的正文、封面和发布计划。",
  survey: "根据读者投票确定下期周刊选题。",
  subscribe: "为订阅页准备一句标题和一段简介。",
};
const requests: Record<string, string> = {
  issue: original,
  subscribe: "另外给订阅页写一段简介，方便新读者了解这份周刊。",
  read: "从大家推荐的书里选出下次共读的书目，再排一份两周的阅读计划。",
};
const documents: Record<string, string> = {
  survey: "选题投票.csv",
  read: "共读计划.md",
  cover: "协作的乐趣.png",
  ride: "骑行路线.md",
  chart: "订阅趋势.csv",
};
const data: DesktopChatDto = { groups, goals: [], messages: [], reports: [] };
function goal(group: ChatGroup, goalId: string, title: string, minutes: number, roles: StarterRole[], result?: string) {
  const createdAt = time(minutes);
  data.goals.push({
    goalId,
    workbenchId: group.workbenchId,
    title,
    archived: goalId === "old",
    createdAt,
    partnerIds: roles.map(id),
  });
  const ask = (scene !== "fold" && goalId === "mobile") || (waiting && goalId === "issue");
  const destination = objectives[goalId];
  const base = {
    goalId,
    title,
    workbench: group,
    ...(destination
      ? {
          harness: {
            destination,
            currentLayer: 0,
            decisionCount: 0,
            fogCount: 0,
            mapStatus: "ACTIVE" as const,
            openPathCount: 1,
            reviewedRevision: 1,
            revision: 1,
            topPaths: [],
          },
        }
      : {}),
    updatedAt: createdAt,
    agentCount: roles.length,
    canDelete: !!result,
    canInterject: !result,
    work: { active: result ? 0 : roles.length, total: roles.length, completed: result ? roles.length : 0, failed: 0 },
  };
  if (result) {
    const resultId = "report-" + goalId;
    goals.push({ ...base, status: "COMPLETED", resultId, completedAt: createdAt, completionSummary: result });
    const contributions = (workByGoal[goalId] ?? []).map((item) => ({
      partnerId: item.partnerId ?? "",
      name: item.name ?? "",
      title: item.title,
      summary: item.result ?? "",
      ...(item.workResultId ? { workResultId: item.workResultId } : {}),
    }));
    data.reports.push({
      resultId,
      goalId,
      status: "COMPLETED",
      version: 1,
      summary: result,
      completedAt: createdAt,
      hasFiles: !!documents[goalId],
      ...(contributions.length ? { contributions } : {}),
    });
  } else if (scene === "requirements" && goalId === "issue") {
    goals.push({
      ...base, status: "ARRANGING", work: { active: 0, completed: 0, failed: 0, total: 0 },
      lifecycle: {
        version: 1, policyClass: "EXPLORING", detailedState: "RECONCILING", executionState: "SCHEDULED",
        enteredAt: createdAt, observedAt: createdAt, nextCheckAt: time(minutes + 3), noProgressCount: 0, noProgressLimit: 3,
      },
    });
  } else if (ask) {
    goals.push({
      ...base,
      status: "NEEDS_ATTENTION",
      clarification: { reasonCode: "question_required" },
      questions: [
        {
          scope: { kind: "GOAL", id: goalId },
          status: "ACTIVE",
          questionId: "decision-" + goalId,
          version: 1,
          ownerId: goalId,
          kind: "QUESTION",
          sourceName: goalId === "mobile" ? "小码" : "Joi",
          question: goalId === "mobile" ? "小屏上订阅按钮会挡住正文。底部按钮应该怎么放？" : "周五这期，先发给谁？",
          options: (goalId === "mobile" ? ["跟随正文", "固定在底部"] : ["全体订阅者", "内测读者", "仅编辑预览"]).map((label) => ({
            id: label,
            label,
          })),
          allowCustom: true,
          multiSelect: false,
          createdAt,
          defaultOptionIds: [],
          defaultAnswer: "采用建议",
          delivery: "PENDING",
        },
      ],
    });
  } else goals.push({ ...base, status: "RUNNING" });
}
function job(role: StarterRole, title: string, latest: string[], layer = 0): ChatAssignment {
  return {
    workId: "job-" + role,
    agentId: "actor-" + role,
    runId: "run-" + role,
    partnerId: id(role),
    name: starterRoles[role][0],
    title,
    dependencies: [],
    layer,
    status: layer ? "PLANNED" : "RUNNING",
    latest,
    createdAt: time(8),
    updatedAt: time(10),
    ...(layer ? {} : { tool: role === "lime" ? "起草周刊正文" : "绘制构图草案" }),
  };
}
const jobs = [
  job("lime", "撰写协作故事", ["读完三份访谈了，三个人讲到了同一次交稿。", "开头从这篇稿子第一次交到同事手里写起。"]),
  job("tangerine", "设计周刊封面", ["封面用三个角色，分别对应写作、核实和校对。", "把稿纸放在画面中央，让视线跟着它走。"]),
  job("rose", "安排周五发布", [], 1),
];
if (waiting)
  for (const work of jobs.filter((job) => job.layer === 0)) {
    work.status = "COMPLETED";
    work.result =
      work.workId === "job-lime" ? "已写好导语和三个协作案例，核对了引用与署名。" : "封面已完成，采用三人接力的构图。";
  }
if (scene === "handoff")
  for (const work of jobs) {
    if (work.workId === "job-lime") {
      work.status = "COMPLETED";
      work.result = "已写好导语和三个协作案例，核对了引用与署名。";
    } else if (work.workId === "job-rose") {
      work.status = "RUNNING";
      work.startedAt = time(10);
      work.dependencies = ["job-lime"];
      work.latest = ["正在整理发布渠道和时间。"];
      work.tool = "编排发布清单";
    }
  }
function finished(role: StarterRole, title: string, result: string, layer = 0, minutes = -4): ChatAssignment {
  return { ...job(role, title, [], layer), status: "COMPLETED", result, createdAt: time(minutes), updatedAt: time(minutes + 1) };
}
const workByGoal: Record<string, ChatAssignment[]> = {
  issue: scene === "requirements" ? [] : jobs,
  subscribe: [
    finished("rose", "梳理订阅亮点", "每周一个创作故事，附一份可直接试用的清单。", 0, 7),
    {
      ...job("lime", "撰写订阅页文案", ["订阅页先说清楚每周五能收到什么。", "第一版标题是「每周五，读一个创作故事」。"], 1),
      status: "RUNNING",
      tool: "周刊介绍.md",
    },
  ],
  mobile:
    scene === "fold"
      ? [{ ...job("mint", "检查移动端订阅页", ["正在结合你的补充继续处理。"]), tool: "移动端布局检查", createdAt: time(-158) }]
      : [
          {
            ...job("mint", "检查移动端订阅页", []),
            status: "WAITING_INPUT",
            pendingQuestion: { id: "decision-mobile", version: 1 },
          },
        ],
  survey: [{ ...finished("violet", "读者选题投票", surveyTally), workResultId: "poll-tally" }],
  read: [
    finished("violet", "筛选候选书目", "从 9 本推荐里选出 3 本适合两周读完的书。", 0, -3506),
    finished("blue", "核对读者投票", "18 份有效投票中，《看不见的城市》拿到 12 票。", 1, -3504),
    finished("lime", "编排两周共读计划", "第一周读前五章，第二周读完余下四章，周日一起聊聊最喜欢的城市。", 2, -3502),
  ],
};
if (scene === "welcome" || scene === "no-model") data.groups = [];
else {
  goal(weekly, "old", "第 06 期 · 让灵感落地", -4000, ["lime"], "采访了 4 位独立创作者，整理出 3 种管理灵感的方法。");
  for (const group of groups) {
    if (group.workbenchId === "trip")
      goal(group, "ride", "周六骑行路线", -3000, ["route"], "沿河往返 16 公里，已标出两处休息点。");
    if (group.workbenchId === "analytics")
      goal(group, "chart", "本周订阅变化", -1600, ["blue"], "新增订阅 86 人，主要来自读者转发。");
    if (group.workbenchId === "book")
      goal(
        group,
        "read",
        "下次共读书目",
        -3500,
        ["violet", "blue", "lime"],
        "《看不见的城市》以 12 票入选，两周共读计划已排好。",
      );
  }
  goal(site, "mobile", "检查移动端订阅页", -160, ["mint"]);
  goal(weekly, "cover", "第 07 期 · 封面提案", -30, ["tangerine"], "选了三个角色来表现分工。可以点开看大图。");
  goal(research, "survey", "读者选题投票", 0, ["violet"], summary);
  goal(weekly, "issue", "第 07 期 · AI 协作", 12, ["lime", "tangerine"]);
  goal(weekly, "subscribe", "订阅页文案", 9, ["rose", "lime"]);
  const issue = data.goals.find((goal) => goal.goalId === "issue");
  if (issue) issue.createdAt = time(0);
  data.messages.push(
    { kind: "reply", requestId: "chat", createdAt: time(-1), input: "上次投票，大家最想看什么？" },
    {
      kind: "dispatched",
      requestId: "route",
      createdAt: time(7),
      input: original,
      reply: "交给「灵感周刊」了。小墨和小绘同时准备正文和封面，小播负责排期。",
      workbenchId: "weekly",
      goalId: "issue",
    },
  );
  if (scene === "ask-home")
    data.messages.push({
      kind: "ask",
      version: 1,
      requestId: "target",
      createdAt: time(15),
      input: "帮我准备一份采访提纲。",
      reply: "这次想采访谁？",
      workbenchId: "weekly",
      options: ["独立创作者", "小团队负责人", "一线编辑"],
    });
}

// Fail closed on unsupported data calls. Visual checks must not reach a real host.
const source: ModelSourceDto = {
  accessMode: "api",
  activeModel: { capability: "release-tested", id: "kimi", revisionId: "model" },
  activeSourceRevisionId: "source",
  credential: { configured: true, version: 1 },
  displayName: "Kimi",
  kind: "kimi",
  order: 0,
  primary: true,
  protocol: "openai",
  sourceId: "test",
  status: "READY",
};
class PreviewApi extends DigitalLifeApi {
  private readonly changes: GoalReplyHistoryEntry[] = [
    { sequence: 1, kind: "ADDITION", placement: "REQUIREMENT", text: "每篇访谈都保留一段受访者的原话。" },
    { sequence: 2, kind: "REVISION", placement: "REQUIREMENT", text: "改到周四交稿，周五上午发布。" },
    { sequence: 3, kind: "ADDITION", placement: "EXECUTION", text: "先把封面草图发给我看一下。" },
    { sequence: 4, kind: "LESSON", placement: "REQUIREMENT", text: "发布前核对受访者的姓名和职务。" },
  ];
  override chatConclusion(goalId: string, workResultId: string) {
    if (goalId !== "survey" || workResultId !== "poll-tally") return Promise.reject(new Error("Missing delivery"));
    return Promise.resolve({ goalId, workResultId, workId: "job-violet", runId: "run-violet", body: surveyConclusion });
  }
  override request<T>(path: string): Promise<T> {
    if (path.startsWith("/api/v1/workbenches/research/agents/actor-violet/") && path.includes("view=messages"))
      return Promise.resolve(surveyMessages() as T);
    if (path.startsWith("/api/v1/workbenches/weekly/agents/") && path.includes("view=messages")) {
      const work = jobs.find((item) => path.includes(String(item.agentId)));
      const turns = [{ role: "USER", text: original }, ...(work?.latest.map((text) => ({ role: "AGENT", text })) ?? [])];
      return Promise.resolve({
        items: turns.map((entry, i) => ({
          ...entry,
          entryId: String(i),
          kind: "MARKDOWN",
          sequence: i + 1,
          createdAt: time(9 + i),
        })),
      } as T);
    }
    return Promise.reject(new Error("Missing visual fixture"));
  }
  override createModelSource() {
    return Promise.resolve({ ...source, status: "DRAFT" as const });
  }
  override validateModelSource() {
    return Promise.resolve(source);
  }
  override listBackups() {
    return Promise.resolve({ items: [] });
  }
  override listSessions() {
    return Promise.resolve({ items: [] });
  }
  override settings() {
    return Promise.resolve({
      lan: {
        address: "192.0.2.1",
        availableAddresses: [],
        effective: { status: "disabled" as const },
        enabled: false,
        port: 43130,
        riskAccepted: false,
      },
      launchAtLogin: false,
    });
  }
  override diagnostics(): ReturnType<DigitalLifeApi["diagnostics"]> {
    return Promise.resolve({
      agents: { connections: 0 },
      database: { integrity: "ok", journalMode: "wal", state: "ok" },
      runtime: { pendingOutbox: 0 },
      schemaVersion: 146,
      sse: { events: 0 },
      storage: { artifactsBytes: 0, backupsBytes: 0, databaseBytes: 0, diskAvailableBytes: 1, state: "ok" },
      web: { sessions: 1 },
    });
  }
  override listWorkbenches() {
    return Promise.resolve({ items: data.groups });
  }
  override previewAutomation(body: Parameters<DigitalLifeApi["previewAutomation"]>[0]): ReturnType<DigitalLifeApi["previewAutomation"]> {
    return Promise.resolve({
      calculatedAt: time(), hostDate: "2026-12-23", timezone: "Asia/Shanghai", status: "READY", frequency: body.frequency,
      occurrences: [{ at: "2026-12-24T01:00:00.000Z", localTime: "2026-12-24 09:00 GMT+08:00" }],
    });
  }
  override listAutomations(): ReturnType<DigitalLifeApi["listAutomations"]> {
    return Promise.resolve({
      items: [
        {
          createdAt: time(-30),
          name: "读者反馈周报",
          enabled: true,
          frequency: { kind: "cycle", localTime: "16:00", unit: "week", daysOfWeek: [4] },
          lifecycle: "ACTIVE",
          promptConfigured: true,
          routineId: "feedback",
          workbenchId: research.workbenchId,
          runs: [],
          target: { kind: "NEW_GOAL" },
        },
      ],
    });
  }
  override conversationFiles() {
    return Promise.resolve({
      items: [
        { path: "协作的乐趣.png", directory: false },
        { path: "周刊初稿.md", directory: false },
      ],
    });
  }
  override statistics(query: StatisticsQuery) {
    const totals = (total: number) => ({
      input: Math.round(total * 0.8),
      output: total - Math.round(total * 0.8),
      total,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      cacheKnownRecords: 2,
      reasoningKnownRecords: 0,
      records: 2,
      knownRecords: 2,
      unknownRecords: 0,
      failedRecords: 0,
    });
    const values = [14400, 32600, 23700, 37820, 18000, 26000, 33900];
    const overview = { ...totals(values.reduce((sum, v) => sum + v, 0)), completedGoals: 1 };
    const daily = values.map((n, index) => ({
      ...totals(n),
      date: new Date(Date.parse(query.to) + (index - 6) * 86400000).toISOString().slice(0, 10),
    }));
    const models = ["主模型", "备用模型"].map((modelId, index) => ({
      ...totals(index ? 40220 : 146200),
      modelId,
      modelKey: String(index),
      engine: "pi" as const,
      sourceName: modelId,
    }));
    const workbenches = groups.map((g, i) => ({
      ...totals([82000, 42000, 23000, 21700, 13000, 4720][i] ?? 0),
      archived: false,
      completedGoals: 0,
      failedGoals: 0,
      waitingGoals: 0,
      name: g.name,
      workbenchId: g.workbenchId,
    }));
    return Promise.resolve({
      query,
      overview,
      collectionDegraded: false,
      collectedSince: time(-3600),
      updatedAt: time(),
      daily,
      hourly: [],
      models,
      workbenches,
      purposes: [],
      goals: [],
      filters: { workbenches, models },
    });
  }
  override setup() {
    return Promise.resolve(undefined);
  }
  override listInteractions() {
    return Promise.resolve({ items: [] });
  }
  override joiRuntime() {
    return Promise.resolve(runtime);
  }
  override joiSnapshot() {
    return Promise.resolve({ runtime, partners, workbenches: data.groups, work: [], workbenchChanges: [], modelSources: [] });
  }
  override joiHomeFeed() {
    return Promise.resolve({ goals, thinking: [], unassignedActions: [] });
  }
  override desktopChat() {
    return Promise.resolve(data);
  }
  override listConversations() {
    return Promise.resolve({ items: [] });
  }
  override listGoalInterjections(goalId: string) {
    return Promise.resolve({
      items:
        scene === "fold" && goalId === "mobile"
          ? [
              {
                goalId,
                interjectionId: "fold-note",
                sourceRevision: 2,
                text: "也请检查一下窄屏上的按钮会不会挡住正文。",
                acceptedAt: time(-155),
                status: "PENDING" as const,
              },
            ]
          : [],
    });
  }
  override chatTask(goalId: string) {
    const hasUpload = scene === "file-rows" && goalId === "survey";
    return Promise.resolve({
      goalId,
      original: hasUpload ? "核对投票结果，整理读者的选题建议。" : (requests[goalId] ?? ""),
      files: hasUpload ? ["投票原表.csv"] : [],
      answers:
        scene === "fold" && goalId === "mobile"
          ? [
              {
                id: "position",
                prompt: "小屏上订阅按钮会挡住正文。底部按钮应该怎么放？",
                text: "跟随正文",
                workId: "job-mint",
                runId: "run-mint",
                at: time(-156),
                delivered: true,
              },
            ]
          : [],
      assignments: workByGoal[goalId] ?? [],
    });
  }
  override joiGoalArtifacts(goalId: string): ReturnType<DigitalLifeApi["joiGoalArtifacts"]> {
    if (scene === "file-rows" && goalId === "survey") return Promise.resolve({ items: fileRows });
    const name = documents[goalId];
    return Promise.resolve({
      items: name ? [{ name, artifactId: "test-file", kind: "FILE" as const, size: 230, mimeType: "text/plain" }] : [],
    });
  }
  override joiGoalResult(goalId: string, resultId: string) {
    return Promise.resolve({
      goalId,
      resultId,
      completedAt: time(),
      status: "COMPLETED" as const,
      body: goalId === "survey" ? surveyBody : (workByGoal[goalId] ?? []).map((item) => item.result).join("\n"),
    });
  }
  override joiGoalDetail(goalId: string) {
    return Promise.resolve({
      goalId, fullTitle: requests[goalId] ?? "",
      ...(scene === "requirements" && goalId === "issue" ? { replyHistory: structuredClone(this.changes) } : {}),
    });
  }
  override moveReplyToExecution(goalId: string, sequence: number) {
    const entry = this.changes.find(row => row.sequence === sequence);
    if (scene !== "requirements" || goalId !== "issue" || !entry) return Promise.reject(Error("Unknown requirement"));
    entry.placement = "EXECUTION";
    return Promise.resolve({ placement: "EXECUTION" as const });
  }
  override engineCatalog() {
    return Promise.resolve({ items: [] });
  }
  override listPartners() {
    return Promise.resolve({ items: partners });
  }
  override listModelSources() {
    return Promise.resolve({ items: runtime.configured ? [source] : [] });
  }
}
const root = document.getElementById("root");
const api = new PreviewApi("", true);
if (root)
  createRoot(root).render(
    scene === "setup" ? (
      <SetupJourney api={api} onComplete={() => undefined} />
    ) : scene === "login" ? (
      <AccessScreen api={api} onAuthenticated={() => undefined} />
    ) : (
      <ConsoleApp api={api} />
    ),
  );
