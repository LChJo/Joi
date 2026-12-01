/* Composition doubles provide only the ports this feature consumes. */
/* eslint-disable @typescript-eslint/require-await */
import path from "node:path";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import { UserQuestionService } from "../../src/main/application/joi/user-question-service";
import { SqliteUserQuestionStore } from "../../src/main/infrastructure/persistence/sqlite-user-question-store";
import { createRuntimeFixture } from "../support/runtime-fixture";
import { wireConversations } from "../../src/main/composition/wire-conversations";
import { wirePersistence } from "../../src/main/composition/wire-persistence";
import { wireWorkbenches } from "../../src/main/composition/wire-workbenches";
import { MethodLearningService } from "../../src/main/application/evolution/method-learning-service";
import { SqliteEvolutionStore } from "../../src/main/infrastructure/persistence/sqlite-evolution-store";
import { SqliteMethodLearningStore } from "../../src/main/infrastructure/persistence/sqlite-method-learning-store";
import type { PartnerBundle } from "../../src/main/composition/wire-partners";
import type { ModelSourceBundle } from "../../src/main/composition/wire-model-sources";
import type { PartnerInstanceManager } from "../../src/main/application/partners/partner-instance-manager";

it("CHAT-15 starts another conversation in the same workbench while the first is still executing",async () => {
  const f = await createRuntimeFixture(),finish = Promise.withResolvers<undefined>(),gitFinish = Promise.withResolvers<undefined>();
  let stack: ReturnType<typeof wireConversations> | undefined;
  try {
    const persistence = wirePersistence({ clock: f.clock,database: f.database,pid: "fixture",userDataDirectory: f.root });
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async input => {
      await finish.promise;
      return { actionId: input.request.actionId,workId: input.request.workId,externalRunId: input.request.workId,status: "COMPLETED",artifacts: [],body: "Done" };
    });
    const partnerStack = { piRuntime: { setSubagents: () => undefined, setUserQuestions: () => undefined },partnerInstances: { dispatch: run },partnerSkillCatalog: { validateRefs: () => undefined } } as unknown as PartnerBundle;
    const modelSourceStack = { modelSources: { list: async () => [{ sourceId: "network",displayName: "Fixture",activeModel: { id: "fixture" },status: "READY" }] } } as unknown as ModelSourceBundle;
    const workbenchStack = wireWorkbenches({ clock: f.clock,ids: f.ids,diagnostics: { emit: () => undefined },persistence,partnerStack,artifactOpener: { open: async () => undefined } });
    const evolution = new MethodLearningService({ store: new SqliteMethodLearningStore(f.database),legacyStore: new SqliteEvolutionStore(f.database),
      model: { pin: async () => { throw new Error("No model call expected"); },call: vi.fn() },now: () => f.clock.now().toISOString(),id: () => f.ids.next("evolution") });
    stack = wireConversations({ clock: f.clock,ids: f.ids,database: f.database,persistence,partnerStack,modelSourceStack,workbenchStack,evolution,userDataDirectory: f.root,questions: new UserQuestionService({store: new SqliteUserQuestionStore(f.database),clock:f.clock}),
      attachments: { read: async () => { throw new Error("No attachments"); },upload: async () => { throw new Error("No upload"); },importPath: async () => { throw new Error("No import"); } } });
    const wb = await stack.quickWorkbench(f.root);
    const input = { workbenchId: wb.workbenchId,partnerId: "joi-chat",networkId: "network",skills: [],attachmentIds: [],text: "Synthetic task" };
    await stack.conversations.send({ ...input,conversationId: "first",requestId: "first" });
    stack.dispatcher.startOnce(4);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await stack.conversations.send({ ...input,conversationId: "second",requestId: "second" });
    stack.dispatcher.startOnce(4);
    await vi.waitFor(async () => expect((await stack?.conversations.get("second"))?.turns[0]?.status).toBe("RUNNING"),{ timeout: 500 });
    expect(run).toHaveBeenCalledTimes(2);
    for (let index = 3; index <= 25; index++) {
      await stack.conversations.send({ ...input,conversationId: `parallel-${String(index)}`,requestId: `parallel-${String(index)}` });
    }
    stack.dispatcher.startOnce(20);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(22));
    stack.dispatcher.startOnce(20);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(25));
    const other = await stack.quickWorkbench(f.root);
    await stack.conversations.send({ ...input,workbenchId: other.workbenchId,conversationId: "other-workbench",requestId: "other-workbench" });
    stack.dispatcher.startOnce(20);
    await vi.waitFor(async () => expect((await stack?.conversations.get("other-workbench"))?.turns[0]?.status).toBe("RUNNING"));
    expect((await stack.conversations.send({ ...input,conversationId: "first",requestId: "same-conversation" })).turns.map(item => item.status)).toEqual(["RUNNING","QUEUED"]);
    expect(run).toHaveBeenCalledTimes(26);
    const gitRun = vi.spyOn(stack.workspace,"execute").mockImplementation(async () => { await gitFinish.promise; });
    const firstGit = await stack.git.submit(wb.workbenchId,{ action: "FETCH",requestId: "first-git" });
    const secondGit = await stack.git.submit(wb.workbenchId,{ action: "FETCH",requestId: "second-git" });
    stack.gitDispatcher.startOnce(20);
    await vi.waitFor(() => expect(gitRun).toHaveBeenCalledTimes(1));
    expect((await stack.git.get(secondGit.commandId)).status).toBe("QUEUED");
    gitFinish.resolve(undefined);
    await vi.waitFor(async () => expect((await stack?.git.get(secondGit.commandId))?.status).toBe("COMPLETED"));
    expect((await stack.git.get(firstGit.commandId)).status).toBe("COMPLETED");expect(gitRun).toHaveBeenCalledTimes(2);
  } finally { finish.resolve(undefined);gitFinish.resolve(undefined);await stack?.close();await f.close(); }
});

it("CHAT-02/06 wires path-only creation, default Joi partner, scoped memory inheritance and durable conversation delivery", async () => {
  const f = await createRuntimeFixture();
  let stack: ReturnType<typeof wireConversations> | undefined;
  try {
    const persistence = wirePersistence({ clock: f.clock,database: f.database,pid: "fixture",userDataDirectory: f.root });
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async input => {
      expect(input.request.requiredContext).toContain("PROJECT_MEMORY_SENTINEL");
      expect(input.request.requiredContext).not.toContain("OTHER_WORKBENCH_SENTINEL");
      return { actionId: input.request.actionId,workId: input.request.workId,externalRunId: "fixture",status: "COMPLETED",artifacts: [],body: "Scoped answer" };
    });
    const partnerStack = { piRuntime: { setSubagents: () => undefined, setUserQuestions: () => undefined },partnerInstances: { dispatch: run },partnerSkillCatalog: { validateRefs: () => undefined } } as unknown as PartnerBundle;
    const networks = [{ sourceId: "network",displayName: "Settings network",activeModel: { id: "configured",revisionId: "model-revision" },activeSourceRevisionId: "source-revision",status: "READY" }];
    const modelSourceStack = { modelSources: { list: async () => networks } } as unknown as ModelSourceBundle;
    const workbenchStack = wireWorkbenches({ clock: f.clock,ids: f.ids,diagnostics: { emit: () => undefined },persistence,partnerStack,artifactOpener: { open: async () => undefined } });
    const evolutionCall = vi.fn();
    const evolution = new MethodLearningService({ store: new SqliteMethodLearningStore(f.database),legacyStore: new SqliteEvolutionStore(f.database),
      model: { pin: async () => { throw new Error("No model call is permitted"); },call: evolutionCall },now: () => f.clock.now().toISOString(),id: () => f.ids.next("evolution") });
    stack = wireConversations({ clock: f.clock,ids: f.ids,database: f.database,persistence,partnerStack,modelSourceStack,workbenchStack,evolution,userDataDirectory: f.root,questions: new UserQuestionService({store: new SqliteUserQuestionStore(f.database),clock:f.clock}),
      attachments: { read: async () => { throw new Error("No attachment selected"); },upload: async () => { throw new Error("No upload"); },importPath: async () => { throw new Error("No import"); } } });
    await expect(stack.quickWorkbench("relative/path")).rejects.toMatchObject({ code: "workspace_path_invalid" });
    const wb = await stack.quickWorkbench(f.root);
    expect(wb.name).toBe(path.basename(f.root));expect(wb).not.toHaveProperty("rootPath");
    const other = await f.workbenchRegistry.create({ name: "Other",personaSummary: "Other",projectLabel: "Other",scopeSummary: "Other" });
    for (const [benchId,text] of [[wb.workbenchId,"PROJECT_MEMORY_SENTINEL"],[other.workbenchId,"OTHER_WORKBENCH_SENTINEL"]] as const) {
      const goal = `goal-${benchId}`, turn = `turn-${benchId}`, now = f.clock.now().toISOString();
      f.database.transaction(db => {
        db.prepare(`INSERT INTO joi_inbox_messages (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
          VALUES (?,?,?,'ROUTED',?,?,?)`).run(goal,goal,"Raw source kept privately",benchId,now,now);
        db.prepare(`INSERT INTO joi_turns (turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
          VALUES (?,?,?,?,'RUNNING',?,?)`).run(turn,goal,benchId,turn,now,now);
      });
      await persistence.joiInboxRepository.completeInput(goal,turn,{ outcome: "DIRECT_ANSWER",completionSummary: "Source conclusion" });
      // The conversation inherits previously recorded direct-answer history from its own Workbench.
      const sourceId = `history-${benchId}`;
      f.database.transaction(db => db.prepare("INSERT INTO historical_memory_sources VALUES (?,?,'direct',?,?,?)")
        .run(sourceId,benchId,goal,JSON.stringify([turn,0,now]),now));
      const update = persistence.historicalMemory.loadUpdate(sourceId,"workbench");
      if (update === null) throw new Error("Missing Workbench history update");
      persistence.historicalMemory.commit(update,[{ section: "conclusions",text,source: update.sourceId }]);
    }
    expect(await stack.conversations.inheritance(wb.workbenchId,"joi-chat","network")).toEqual({ memoryCount: 1,evolutionRevisionId: null });
    const input = { conversationId: "chat",workbenchId: wb.workbenchId,partnerId: "joi-chat",networkId: "network",skills: [],attachmentIds: [],requestId: "send",text: "Explain the project" };
    const accepted = await stack.conversations.send(input);expect(accepted.turns[0]?.status).toBe("QUEUED");
    const configuredNetwork = networks[0];if (configuredNetwork === undefined) throw new Error("Missing fixture network");configuredNetwork.status = "DRAFT";
    expect(await stack.conversations.send(input)).toEqual(accepted);
    configuredNetwork.status = "READY";
    await stack.dispatcher.dispatchOnce();
    expect((await stack.conversations.get("chat")).turns[0]).toMatchObject({ status: "COMPLETED",entries: [expect.objectContaining({ text: "Scoped answer" })] });
    expect(run).toHaveBeenCalledTimes(1);expect(evolutionCall).not.toHaveBeenCalled();
    expect(JSON.stringify(await stack.conversations.get("chat"))).not.toContain("PROJECT_MEMORY_SENTINEL");
    const managedInput = { ...input,conversationId: "managed-chat",workbenchId: other.workbenchId,requestId: "managed-first" };
    let managedRoot: string | undefined;
    run.mockImplementationOnce(async ({ request }) => {
      managedRoot = (await persistence.workbenchContextRepository.loadForExecution(request.contextSnapshotId))?.workspacePath;
      return { actionId: request.actionId,workId: request.workId,externalRunId: "managed",status: "COMPLETED",artifacts: [],body: "Managed ready" };
    });
    await stack.conversations.send(managedInput);await stack.dispatcher.dispatchOnce();
    expect(managedRoot).toBeDefined();
    const now = f.clock.now().toISOString(),legacy = path.join(f.root,"legacy-managed-run");
    await mkdir(legacy);
    f.database.transaction(db => {
      for (const id of ["autonomous-work","historic-work"]) db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
        VALUES (?,?,?,'Fixture report','{}','WRITE','READY',?,?)`).run(id,other.workbenchId,`goal-${other.workbenchId}`,now,now);
      db.prepare(`INSERT INTO work_run_directories(work_id,workbench_id,kind,root_path,status,created_at) VALUES ('historic-work',?,'MANAGED',?,'READY',?)`).run(other.workbenchId,legacy,now);
    });
    await persistence.runDirectories.ensureForWork({ workbenchId: other.workbenchId,workId: "autonomous-work" });
    const directory = String(f.database.transaction(db => db.prepare("SELECT root_path FROM work_run_directories WHERE work_id='autonomous-work'").get())?.root_path);
    await writeFile(path.join(directory,"report.txt"),"Synthetic work output");
    run.mockImplementationOnce(async ({ request }) => {
      const execution = await persistence.workbenchContextRepository.loadForExecution(request.contextSnapshotId);
      expect(execution?.workspacePath).toBe(managedRoot);
      expect(execution?.workspaceArtifactExclusions).toEqual(["runs"]);
      expect(execution?.promptSection).toContain(legacy.replaceAll("\\","\\\\"));
      expect(await readFile(path.join(execution?.workspacePath ?? "", "runs",path.basename(directory),"report.txt"),"utf8")).toBe("Synthetic work output");
      return { actionId: request.actionId,workId: request.workId,externalRunId: "managed",status: "COMPLETED",artifacts: [],body: "Found work output" };
    });
    await stack.conversations.send({ ...managedInput,requestId: "managed-followup",text: "Find the previous report" });await stack.dispatcher.dispatchOnce();
    expect((await stack.conversations.get("managed-chat")).turns.at(-1)).toMatchObject({ status: "COMPLETED",entries: [expect.objectContaining({ text: "Found work output" })] });
    await stack.conversations.send({ ...input,requestId: "accepted-before-close",text: "Queued fixture" });
    await f.partners.disable("joi-chat");
    await expect(stack.conversations.send({ ...input,requestId: "disabled",text: "Another request" })).rejects.toMatchObject({ code: "conversation_partner_unavailable" });
    await stack.close();expect((await stack.conversations.get("chat")).turns.at(-1)?.status).toBe("QUEUED");
  } finally { await stack?.close();await f.close(); }
});
