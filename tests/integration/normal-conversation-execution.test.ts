/* Async engine doubles implement Promise-returning execution ports. */
/* eslint-disable @typescript-eslint/require-await */
import { createRuntimeFixture } from "../support/runtime-fixture";
import { ConversationService } from "../../src/main/application/joi/conversation-service";
import { SqliteConversationStore } from "../../src/main/infrastructure/persistence/sqlite-conversation-store";
import { SqliteConversationSubagentStore } from "../../src/main/infrastructure/persistence/sqlite-conversation-subagent-store";
import { SqlitePartnerRegistryRepository } from "../../src/main/infrastructure/persistence/sqlite-partner-registry-repository";
import { SqliteWorkbenchContextRepository } from "../../src/main/infrastructure/persistence/sqlite-workbench-context-repository";
import { SqliteWorkspaceLeaseManager } from "../../src/main/infrastructure/persistence/sqlite-workspace-lease-manager";
import type { PartnerInstanceManager } from "../../src/main/application/partners/partner-instance-manager";
import type { PartnerRunResult } from "../../src/main/application/ports/partner-execution";
import { DomainError } from "../../src/main/domain/errors";
import { UserQuestionService } from "../../src/main/application/joi/user-question-service";
import { SqliteUserQuestionStore } from "../../src/main/infrastructure/persistence/sqlite-user-question-store";
import type { ConversationUpdateDto } from "../../src/shared/conversations";
import { retainPartnerRunConversation,wrapPartnerRunFailure } from "../../src/main/application/partners/partner-run-failure";
import { ConversationHandoff } from "../../src/main/infrastructure/pi/conversation-handoff";
import { OutboxDispatcher } from "../../src/main/application/operations/outbox-dispatcher";

async function setup(run: PartnerInstanceManager["dispatch"], native: boolean | "claude-code" = false, readOnly = false) {
  const f = await createRuntimeFixture();
  const wb = await f.workbenchRegistry.create({ name: "Chat",personaSummary: "Help",projectLabel: "Chat",scopeSummary: "Help" });
  await f.workbenchWorkspaces.bindExisting(wb.workbenchId,f.root);
  const partner = await f.partners.add({ capabilities: [],displayName: "Helper",kind: "local-pi",...(native ? { engine: native === true ? "codex" as const : native } : {}),skills: [],tools: readOnly ? ["Read"] : [],
    ...(readOnly && native === true ? { codexPermissions: { approvalPolicy: "never", sandboxMode: "read-only", networkAccessEnabled: false, webSearchMode: "disabled" } as const } : {}) });
  const store = new SqliteConversationStore(f.database);
  const leases = new SqliteWorkspaceLeaseManager({ clock: f.clock,database: f.database });
  const dependencies: ConstructorParameters<typeof ConversationService>[0] = { clock: f.clock,ids: f.ids,store,workbenches: f.workbenches,
    handoffs: new ConversationHandoff(),
    workspaces: { getWorkspace: async () => ({ workspaceRef: `workbench_workspace:${wb.workbenchId}`,kind: "BOUND",status: "READY",displayName: "fixture" }) },
    contexts: new SqliteWorkbenchContextRepository(f.database),revisions: new SqlitePartnerRegistryRepository(f.database),instances: { dispatch: run },
    networks: { list: async () => [{ sourceId: "network",displayName: "Network",activeModel: { id: "model" },status: "READY" }] },
    skills: { validateRefs: () => undefined },inheritance: { read: async () => ({ memoryCount: 0,evolutionRevisionId: null,instructions: "" }) } };
  const service = new ConversationService(dependencies);
  const input = { conversationId: "chat",workbenchId: wb.workbenchId,partnerId: partner.partnerId,networkId: native ? "native" : "network",skills: [],attachmentIds: [],requestId: "request",text: "Hello" };
  const accept = async () => {
    const result = await service.send(input);const turn = result.turns[0];if (turn === undefined) throw new Error("Missing turn");return turn;
  };
  return { f,service,store,leases,input,accept,dependencies };
}

describe("normal conversation execution", () => {
  it("J27 stages current group files for a conversation without saving them in the submitted turn", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => ({
      actionId: p.request.actionId, workId: p.request.workId, externalRunId: "group", status: "COMPLETED", body: "Done", artifacts: [],
    }));
    const { f, service, input, dependencies, accept } = await setup(run);
    try {
      const stage = vi.fn(async () => "GROUP_FILES");
      dependencies.attachments = { stage, validate: vi.fn() };
      const turn = await accept();
      const wb = await f.workbenches.getWorkbench(input.workbenchId);
      if (!wb) throw Error("Missing workbench");
      vi.spyOn(f.workbenches, "getWorkbench").mockResolvedValue({ ...wb, profileAttachments: [{
        attachmentId: "guide", filename: "guide.txt", size: 20, mimeType: "text/plain", createdAt: wb.createdAt,
      }] });
      await service.deliver(turn.turnId);
      expect(stage).toHaveBeenCalledWith({ ids: ["guide"], turnId: turn.turnId });
      expect(run.mock.calls[0]?.[0].request.conversationAttachmentContext).toBe("GROUP_FILES");
      expect(turn.config.attachmentIds).toEqual([]);
    } finally { await f.close(); }
  });

  it.each([false,true])("records Pi steering delivery in authoritative history without dispatching the supplemental turn again (failed=%s)", async failed => {
    const connected = Promise.withResolvers<undefined>(), received = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<undefined>();
    const offer = vi.fn(async (_message: { turnId: string; text: string }) => { received.resolve(undefined);return "DELIVERED" as const; });
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async input => {
      const disconnect = input.steering?.connect(offer);connected.resolve(undefined);await finish.promise;await disconnect?.();
      const supplementId = offer.mock.calls[0]?.[0].turnId;
      const conversation = [{ kind: "MARKDOWN",role: "AGENT",text: "Before guidance" },{ kind: "MARKDOWN",role: "USER",steeringTurnId: supplementId ?? "",text: "Supplement" },{ kind: "MARKDOWN",role: "AGENT",text: "Updated answer" }] as const;
      await input.onConversation?.({ instanceId: "fixture",conversation: () => [conversation[0],{ kind: "MARKDOWN",role: "USER",text: "Supplement" },conversation[2]] });
      if (failed) {
        const error = new Error("synthetic_failure");
        retainPartnerRunConversation(error,[...conversation]);
        throw error;
      }
      return { actionId: input.request.actionId,workId: input.request.workId,externalRunId: input.request.workId,status: "COMPLETED",body: "Updated answer",artifacts: [],conversation: [...conversation] };
    });
    const { f,service,input } = await setup(run);
    const dispatcher = new OutboxDispatcher({ clock: f.clock,store: f.database.store,owner: "conversation-fixture",includeKinds: ["conversation.turn"],concurrent: true,
      handlers: { "conversation.turn": record => service.deliver(String(record.payload.turnId)) } });
    try {
      const original = await service.send(input);dispatcher.startOnce(20);await connected.promise;
      const accepted = await service.send({ ...input,requestId: "steering",text: "Supplement" });
      const turnId = accepted.turns.at(-1)?.turnId;
      await Promise.race([received.promise,new Promise<never>((_resolve,reject) => setTimeout(() => reject(new Error("No steering offered")),500))]);
      await vi.waitFor(async () => expect((await service.get("chat")).turns.at(-1)).toMatchObject({ status: "COMPLETED",steeringParentTurnId: original.turns[0]?.turnId }));
      expect(offer).toHaveBeenCalledExactlyOnceWith({ turnId,text: "Supplement" });
      finish.resolve(undefined);await dispatcher.drain();await dispatcher.dispatchOnce(20);
      expect(run).toHaveBeenCalledTimes(1);
      const settled = await service.get("chat");
      expect(settled.turns.map(turn => turn.status)).toEqual([failed ? "FAILED" : "COMPLETED","COMPLETED"]);
      expect(settled.turns[0]?.entries.filter(entry => entry.kind === "MARKDOWN")).toMatchObject([
        { role: "AGENT",text: "Before guidance" },{ role: "USER",steeringTurnId: turnId,text: "Supplement" },{ role: "AGENT",text: "Updated answer" },
      ]);
    } finally { finish.resolve(undefined);await dispatcher.close();service.close();await f.close(); }
  });
  it.each([false,true])("accepts durable follow-ups while running and dispatches them in acceptance order (native=%s)", async native => {
    const started = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<undefined>();
    const seen: string[] = [];
    const { f,service,input } = await setup(async ({ request }) => {
      seen.push(request.taskProjection);
      if (seen.length === 1) { started.resolve(undefined);await finish.promise; }
      return { actionId: request.actionId,workId: request.workId,externalRunId: request.workId,status: "COMPLETED",body: "Done",artifacts: [] };
    },native);
    const dispatcher = new OutboxDispatcher({ clock: f.clock,store: f.database.store,owner: "conversation-fixture",includeKinds: ["conversation.turn"],concurrent: true,
      handlers: { "conversation.turn": record => service.deliver(String(record.payload.turnId)) } });
    try {
      await service.send(input);dispatcher.startOnce(20);await started.promise;
      for (const text of ["Second", "Third"]) await service.send({ ...input,requestId: text,text });
      const snapshot = await service.send({ ...input,requestId: "Second",text: "Second" });
      expect(snapshot.turns.map(turn => turn.status)).toEqual(["RUNNING","QUEUED","QUEUED"]);
      expect(await dispatcher.dispatchOnce(20)).toBe(0);expect(seen).toEqual(["Hello"]);
      finish.resolve(undefined);await dispatcher.drain();
      await dispatcher.dispatchOnce(20);await dispatcher.dispatchOnce(20);
      expect(seen).toEqual(["Hello","Second","Third"]);
      expect((await service.get("chat")).turns.map(turn => turn.status)).toEqual(["COMPLETED","COMPLETED","COMPLETED"]);
    } finally { finish.resolve(undefined);await dispatcher.close();service.close();await f.close(); }
  });
  it("stopping a running conversation cancels every unstarted follow-up and preserves request identities", async () => {
    const started = Promise.withResolvers<undefined>();
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async input => {
      started.resolve(undefined);
      await new Promise<void>(resolve => input.signal?.addEventListener("abort",() => resolve(),{ once: true }));
      throw new Error("Canceled fixture");
    });
    const { f,service,input } = await setup(run);
    const dispatcher = new OutboxDispatcher({ clock: f.clock,store: f.database.store,owner: "conversation-stop-fixture",includeKinds: ["conversation.turn"],concurrent: true,
      handlers: { "conversation.turn": record => service.deliver(String(record.payload.turnId)) } });
    try {
      await service.send(input);dispatcher.startOnce();await started.promise;
      const followup = { ...input,requestId: "next",text: "Next" };
      await service.send(followup);await service.send({ ...input,requestId: "later",text: "Later" });
      await Promise.all([service.stop("chat"),service.stop("chat")]);await dispatcher.drain();await dispatcher.dispatchOnce(20);
      expect((await service.send(followup)).turns.map(turn => turn.status)).toEqual(["STOPPED","STOPPED","STOPPED"]);
      expect(run).toHaveBeenCalledTimes(1);
    } finally { service.close();await dispatcher.close();await f.close(); }
  });
  it("保留旧式提问之前的正文与工具记录", async () => {
    const { f,service,accept } = await setup(async call => ({actionId:call.request.actionId,workId:call.request.workId,externalRunId:"question",status:"WAITING_INPUT",body:"已有分析",pendingQuestion:"选择哪一个？",artifacts:[],conversation:[
      {kind:"MARKDOWN",role:"AGENT",text:"已有分析"},{kind:"TOOL_CALL",role:"TOOL",toolName:"read",toolCallId:"read-1",text:"fixture.ts"},
    ]}));
    try { const turn = await accept();await service.deliver(turn.turnId);const saved = (await service.get("chat")).turns[0];
      expect(saved?.entries.map(entry => entry.text)).toEqual(expect.arrayContaining(["已有分析","fixture.ts","选择哪一个？"]));
    } finally { service.close();await f.close(); }
  });
  it("中断问题显式续接读取保存答案且重复请求不增加执行轮", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async call => ({actionId:call.request.actionId,workId:call.request.workId,externalRunId:"resume",status:"COMPLETED",body:"继续完成",artifacts:[]}));
    const { f,service,accept,store,dependencies } = await setup(run);
    const questions = new UserQuestionService({store:new SqliteUserQuestionStore(f.database),clock:f.clock});
    const restarted = new ConversationService({...dependencies,questions});
    try {
      const turn = await accept();await store.begin(turn.turnId);
      await questions.enqueue({questionId:"interrupted-question",scope:{kind:"CONVERSATION",id:"chat"},ownerId:turn.turnId,sourceName:"Pi",question:"使用哪个环境？",defaultAnswer:"测试环境"});
      await questions.answer({kind:"CONVERSATION",id:"chat"},"interrupted-question",{version:1,text:"本地环境"});
      await questions.enqueue({questionId:"unanswered-question",scope:{kind:"CONVERSATION",id:"chat"},ownerId:turn.turnId,sourceName:"Pi",question:"另一个未答问题",defaultAnswer:"不要替用户选择这个默认"});
      await questions.interruptOwner(turn.turnId);
      await store.recoverInterrupted(f.clock.now().toISOString());
      expect((await restarted.get("chat")).turns[0]?.questions?.[0]?.delivery).toBe("INTERRUPTED");
      const saved = await restarted.resumeQuestion("chat","interrupted-question");
      expect(saved.turns).toHaveLength(2);expect(saved.turns[1]?.text).not.toContain("本地环境");
      const recovery = (await store.turn(saved.turns[1]?.turnId ?? "missing"))?.recoveryContext;
      expect(recovery).toContain("本地环境");expect(recovery).toContain("尚未回答的问题：另一个未答问题");expect(recovery).not.toContain("不要替用户选择这个默认");
      await restarted.resumeQuestion("chat","interrupted-question");
      expect((await restarted.get("chat")).turns).toHaveLength(2);expect(run).not.toHaveBeenCalled();
      await restarted.deliver(saved.turns[1]?.turnId ?? "missing");expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]?.[0].request.requiredContext).toContain("本地环境");
    } finally { service.close();restarted.close();questions.close();await f.close(); }
  });
  it("ASK-06/10 retains the recovery receipt until a successful durable turn and retries preflight failure once per attempt", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>().mockRejectedValueOnce(new DomainError("fixture_preflight_failed","Fixture preflight failed"))
      .mockImplementation(async ({ request }) => ({ actionId:request.actionId,workId:request.workId,externalRunId:"fixture",status:"COMPLETED",body:"Recovered",artifacts:[] }));
    const { f,service,accept,store,dependencies } = await setup(run);
    const questionStore = new SqliteUserQuestionStore(f.database);
    const questions = new UserQuestionService({ store: questionStore, clock:f.clock });
    const restarted = new ConversationService({...dependencies,questions});
    const onUpdate = vi.fn<(update: ConversationUpdateDto) => void>();
    const unsubscribe = restarted.subscribe("chat",onUpdate);
    try {
      const turn = await accept();await store.begin(turn.turnId);
      await questions.enqueue({ questionId:"saved",scope:{kind:"CONVERSATION",id:"chat"},ownerId:turn.turnId,sourceName:"Pi",question:"Pick",defaultAnswer:"Choice A" });
      await restarted.recoverInterrupted();
      const [first, duplicate] = await Promise.all([restarted.resumeQuestion("chat","saved"),restarted.resumeQuestion("chat","saved")]);
      expect(duplicate.turns.map(item => item.turnId)).toEqual(first.turns.map(item => item.turnId));
      const queued = first.turns.at(-1);
      expect(queued?.status).toBe("QUEUED");
      expect((await store.turn(queued?.turnId ?? "missing"))?.recoveryContext).toContain("问题：Pick\n回答：Choice A");
      expect(await questionStore.get("saved")).toMatchObject({ status:"ANSWERED",delivery:"INTERRUPTED",answer:{ text:"Choice A",source:"USER_DEFAULT" } });
      await restarted.deliver(queued?.turnId ?? "missing");
      expect((await restarted.get("chat")).turns.at(-1)?.status).toBe("FAILED");
      expect((await questionStore.get("saved"))?.delivery).toBe("INTERRUPTED");
      const [retry, repeated] = await Promise.all([restarted.resumeQuestion("chat","saved"),restarted.resumeQuestion("chat","saved")]);
      expect(repeated.turns.map(item => item.turnId)).toEqual(retry.turns.map(item => item.turnId));
      expect(retry.turns).toHaveLength(3);
      expect(retry.turns.at(-1)?.status).toBe("QUEUED");
      await restarted.deliver(retry.turns.at(-1)?.turnId ?? "missing");
      expect((await questionStore.get("saved"))?.delivery).toBe("DELIVERED");
      await vi.waitFor(() => {
        const completed = onUpdate.mock.calls.map(([item]) => item).find(item => item.turn.turnId === retry.turns.at(-1)?.turnId && item.turn.status === "COMPLETED");
        expect(completed?.relatedTurn?.turnId).toBe(turn.turnId);
        expect(completed?.relatedTurn?.questions?.[0]).toMatchObject({ questionId:"saved",delivery:"DELIVERED" });
      });
      expect(run.mock.calls[1]?.[0].request.requiredContext).toContain("Choice A");
      expect((await restarted.resumeQuestion("chat","saved")).turns).toHaveLength(3);
    } finally { unsubscribe();service.close();restarted.close();questions.close();await f.close(); }
  });
  it("CHAT-48 forks a completed turn into a durable independent conversation without replaying later turns", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async call => {
      await call.session?.save({ engine: call.revision.engine, messages: [...(call.session.state?.messages ?? []),
        { role: "user",content: `Private journal for ${call.request.taskProjection}`,timestamp: 1 }] });
      return { actionId: call.request.actionId,workId: call.request.workId,externalRunId: "fixture",status: "COMPLETED",
        body: `Answer to ${call.request.taskProjection}`,artifacts: [{ name: "retained.txt",size: 10,artifactRef: "workspace:reports/retained.txt" }] };
    });
    const { f,service,input,store,dependencies } = await setup(run);
    try {
      const selected = (await service.send({ ...input,text: "Selected-source fact" })).turns[0];
      if (selected === undefined) throw new Error("Missing source turn");
      await expect(service.fork("chat",selected.turnId,"branch")).rejects.toMatchObject({ code: "conversation_fork_unavailable" });
      await service.deliver(selected.turnId);
      const later = (await service.send({ ...input,requestId: "later",text: "Excluded-later fact" })).turns.at(-1);
      if (later === undefined) throw new Error("Missing later turn");
      await service.deliver(later.turnId);
      const original = await service.get("chat");
      expect(original.turns[0]?.artifacts).toEqual([{ name: "retained.txt",size: 10,relativePath: "reports/retained.txt" }]);
      const outboxCount = f.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM outbox").get()?.n);
      const [branch,duplicate] = await Promise.all([service.fork("chat",selected.turnId,"branch"),service.fork("chat",selected.turnId,"branch")]);
      expect(branch).toEqual(duplicate);
      expect(branch).toMatchObject({ conversationId: "branch",workbenchId: input.workbenchId,turns: [],initialConfig: selected.config });
      expect(JSON.stringify(branch)).not.toContain("Answer to Selected-source fact");
      await expect(service.fork("chat",later.turnId,"branch")).rejects.toMatchObject({ code: "conversation_request_conflict" });
      await expect(service.fork("chat",selected.turnId,"chat")).rejects.toMatchObject({ code: "conversation_request_conflict" });
      expect(await store.get("chat")).toEqual(original);
      expect((await store.list()).items.map(item => item.conversationId)).toEqual(["branch","chat"]);
      expect(f.database.transaction(db => db.prepare("SELECT COUNT(*) AS n FROM outbox").get()?.n)).toBe(outboxCount);
      expect(run).toHaveBeenCalledTimes(2);

      const restarted = new ConversationService({ ...dependencies,store: new SqliteConversationStore(f.database) });
      try {
        const followup = await restarted.send({ ...input,conversationId: "branch",requestId: "continue",text: "New instruction" });
        const firstTurn = followup.turns[0];
        if (firstTurn === undefined) throw new Error("Missing fork turn");
        await restarted.deliver(firstTurn.turnId);
        const execution = run.mock.calls[2]?.[0];
        const seed = JSON.stringify(execution?.session?.state);
        expect(execution?.request).toMatchObject({ taskProjection: "New instruction",conversationId: "branch" });
        expect(execution?.request.conversationSegmentId).not.toBe(run.mock.calls[0]?.[0].request.conversationSegmentId);
        expect(seed).toContain("Answer to Selected-source fact");
        expect(seed).toContain("Private journal for Selected-source fact");
        expect(seed).toContain("retained.txt");
        expect(seed).not.toContain("Excluded-later fact");
        expect(await restarted.get("chat")).toEqual(original);
      } finally { restarted.close(); }
    } finally { service.close();await f.close(); }
  });

  it.each(["COMPLETED","FAILED","INTERRUPTED"] as const)("PI-SESSION-12 restores a crashed Pi conversation as %s without dispatching", async status => {
    const dispatch = vi.fn<PartnerInstanceManager["dispatch"]>();
    const { f,service,input,store,dependencies,accept } = await setup(dispatch);
    const readSettledResult = vi.fn<PartnerInstanceManager["readSettledResult"]>().mockResolvedValue(status === "INTERRUPTED" ? null : {
      status: status === "FAILED" ? "UNKNOWN" : status,externalRunId: "run",
      output: { body: "Recovered delivery token=synthetic-secret",artifacts: [{ name: "report.txt",size: 10 }] },
    });
    try {
      const accepted = await accept();
      expect(await store.begin(accepted.turnId)).toBe(true);
      await store.activateSegment(input.conversationId,accepted.turnId,{ segmentId: "segment-A",partnerId: input.partnerId,engine: "pi-core",capabilityKey: "a" });
      const restarted = new ConversationService({ ...dependencies,store: new SqliteConversationStore(f.database),instances: { dispatch,readSettledResult } });
      await restarted.recoverInterrupted();
      await restarted.recoverInterrupted();
      const turn = (await restarted.get(input.conversationId)).turns[0];
      expect(turn?.status).toBe(status);
      expect(readSettledResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        request: expect.objectContaining({ actionId: accepted.turnId,conversationId: input.conversationId,conversationSegmentId: "segment-A" }) as unknown,
      }));
      expect(dispatch).not.toHaveBeenCalled();
      if (status !== "INTERRUPTED") {
        expect(turn?.entries).toEqual([expect.objectContaining({ text: "Recovered delivery token=[redacted]" })]);
        expect(turn?.artifacts).toEqual([{ name: "report.txt",size: 10 }]);
      }
    } finally { service.close();await f.close(); }
  });

  it("PI-SESSION-21 preserves the source segment when handoff fails and never starts the successor", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async call => {
      await call.session?.save({ engine: "pi-core",messages: [{ role: "user",content: "SOURCE_FACT",timestamp: 1 }] });
      return { actionId: call.request.actionId,workId: call.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Source answer",artifacts: [] };
    });
    const { f,service,input,store,dependencies } = await setup(run);
    try {
      const first = await service.send(input);await service.deliver(first.turns[0]?.turnId ?? "missing");
      const before = await store.segment("chat");
      vi.spyOn(dependencies.handoffs,"build").mockRejectedValue(new Error("PRIVATE_HANDOFF_FAILURE"));
      const b = await f.partners.add({ capabilities: [],displayName: "B",kind: "local-pi",skills: [],tools: [] });
      const next = await service.send({ ...input,partnerId: b.partnerId,requestId: "switch",text: "Continue" });
      const turnId = next.turns.at(-1)?.turnId ?? "missing";await service.deliver(turnId);
      expect(run).toHaveBeenCalledOnce();expect(await store.segment("chat")).toEqual(before);
      expect(await store.segment("chat",turnId)).toBeUndefined();
      expect((await service.get("chat")).turns.at(-1)?.status).toBe("FAILED");
      expect(JSON.stringify(await service.get("chat"))).not.toContain("PRIVATE_HANDOFF_FAILURE");
    } finally { service.close();await f.close(); }
  });
  it.each(["codex","claude-code"] as const)("PI-SESSION-21 keeps consecutive turns together across %s and creates A1 B1 A2 after restart", async engine => {
    const calls: Parameters<PartnerInstanceManager["dispatch"]>[0][] = [];
    const { f,service,input,store,dependencies } = await setup(async call => {
      calls.push(call);
      const messages = [...(call.session?.state?.messages ?? []), { role: "user", content: call.request.taskProjection, timestamp: 1 },
        { role: "assistant", content: [{ type: "text", text: `FACT_${call.request.taskProjection}` }], timestamp: 2 }];
      await call.session?.save({ engine: call.revision.engine, messages });
      return { actionId: call.request.actionId,workId: call.request.workId,externalRunId: "fixture",status: "COMPLETED",body: `FACT_${call.request.taskProjection}`,artifacts: [] };
    });
    let restarted: ConversationService | undefined;
    try {
      const b = await f.partners.add({ capabilities: [], displayName: "B", kind: "local-pi", engine, skills: [], tools: [] });
      for (const [index,partnerId] of [input.partnerId,input.partnerId,b.partnerId,input.partnerId].entries()) {
        if (index === 3) restarted = new ConversationService({ ...dependencies,store: new SqliteConversationStore(f.database) });
        const active = restarted ?? service;
        const accepted = await active.send({ ...input, partnerId, networkId: partnerId === b.partnerId ? "native" : input.networkId, requestId: `segment-${String(index)}`,text: `turn-${String(index)}` });
        const turnId = accepted.turns.at(-1)?.turnId ?? "missing";
        await active.deliver(turnId);await active.deliver(turnId);
      }
      const identities = calls.map(call => call.request.conversationSegmentId);
      expect(identities[0]).toBeTruthy(); expect(identities[1]).toBe(identities[0]);
      expect(new Set(identities).size).toBe(3);
      expect(calls[2]?.session?.state?.externalSessionRef).toBeUndefined();
      expect(JSON.stringify(calls[3]?.session?.state?.messages)).toContain("FACT_turn-2");
      expect(JSON.stringify(calls[3]?.session?.state?.messages)).toContain("FACT_turn-0");
      const segment = await store.segment("chat");
      expect(segment?.segmentId).toBe(identities[3]);
      expect(segment?.predecessorId).toBe(identities[2]);
      expect((await new SqliteConversationStore(f.database).segment("chat"))?.segmentId).toBe(identities[3]);
      expect(await store.segments("chat")).toHaveLength(3);
    } finally { restarted?.close();service.close(); await f.close(); }
  });
  it("CHAT-04/20 starts a new request each turn and supplies earlier turns as reference context",async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => ({ actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Done",artifacts: [] }));
    const { f,service,input } = await setup(run);
    try {
      const prior = await service.send({ ...input,text: "Investigate BUG-4242 without changing files." });
      await service.deliver(prior.turns[0]?.turnId ?? "missing");
      const text = "Implement the fix for BUG-4242.";
      const next = await service.send({ ...input,requestId: "repair",text });
      await service.deliver(next.turns.at(-1)?.turnId ?? "missing");
      expect(run).toHaveBeenCalledTimes(2);
      const request = run.mock.calls[1]?.[0].request;
      expect(request?.taskProjection).toBe(text);
      expect(request?.conversationHistory?.[0]?.text).toBe("Investigate BUG-4242 without changing files.");
      expect(request?.requiredContext?.includes("execute the current user's request using prior turns and workbench records as reference")).toBe(true);
      expect(request?.requiredContext?.includes("Do not resume earlier tasks without the user's instruction")).toBe(true);
      expect((await service.get("chat")).turns.map(turn => turn.status)).toEqual(["COMPLETED","COMPLETED"]);
    } finally { service.close();await f.close(); }
  });
  it("CHAT-04/45 publishes safe committed prefixes and completion without coupling execution to observers",async () => {
    const paused = Promise.withResolvers<undefined>(),finish = Promise.withResolvers<PartnerRunResult>();
    const { f,service,accept } = await setup(async input => {
      await input.onConversation?.({ instanceId: "instance",conversation: () => [{ kind: "MARKDOWN",role: "AGENT",text: "First token=synthetic-secret" }] });
      paused.resolve(undefined);return finish.promise;
    });
    let delivery: Promise<void> | undefined;
    const receive = vi.fn();
    try {
      const turn = await accept();
      const unsubscribe = service.subscribe("chat",receive);
      service.subscribe("chat",() => { throw new Error("Synthetic observer failure"); });
      delivery = service.deliver(turn.turnId);await paused.promise;
      expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: "chat",turn: expect.objectContaining({ status: "RUNNING",entries: [expect.objectContaining({ text: "First token=[redacted]" })] }) as unknown }));
      expect(JSON.stringify(receive.mock.calls)).not.toContain("synthetic-secret");
      finish.resolve({ actionId: "turn",workId: "turn",externalRunId: "run",status: "COMPLETED",body: "First",artifacts: [] });await delivery;
      expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ turn: expect.objectContaining({ status: "COMPLETED" }) as unknown }));
      unsubscribe();const count = receive.mock.calls.length;await service.stop("chat");expect(receive).toHaveBeenCalledTimes(count);
    } finally {
      finish.resolve({ actionId: "turn",workId: "turn",externalRunId: "run",status: "COMPLETED",body: "First",artifacts: [] });
      await delivery;service.close();await f.close();
    }
  });
  it("CHAT-04 flushes the last buffered prefix while generation is paused",async () => {
    const paused = Promise.withResolvers<undefined>(),finish = Promise.withResolvers<PartnerRunResult>();
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async input => {
      await input.onConversation?.({ instanceId: "instance",conversation: () => [{ kind: "MARKDOWN",role: "AGENT",text: "First" }] });
      f.clock.advance(20);
      await input.onConversation?.({ instanceId: "instance",conversation: () => [{ kind: "MARKDOWN",role: "AGENT",text: "First and buffered tail" }] });
      paused.resolve(undefined);
      return finish.promise;
    });
    const { f,service,accept } = await setup(run);
    let delivery: Promise<void> | undefined;
    try {
      const turn = await accept();vi.useFakeTimers();delivery = service.deliver(turn.turnId);await paused.promise;
      await vi.advanceTimersByTimeAsync(150);
      expect((await service.get("chat")).turns[0]).toMatchObject({ status: "RUNNING",entries: [expect.objectContaining({ text: "First and buffered tail" })] });
    } finally {
      finish.resolve({ actionId: "turn",workId: "turn",externalRunId: "run",status: "COMPLETED",body: "First and buffered tail",artifacts: [] });
      await delivery;vi.useRealTimers();service.close();await f.close();
    }
  });
  it("CHAT-44 rejects invalid titles and identities without changing history",async () => {
    const { f,service,store,accept } = await setup(vi.fn());
    try {
      await accept();const original = await service.get("chat");
      for (const title of ["","  ","a".repeat(81),"one\ntwo","bad\u0000title",null,42]) {
        await expect(service.rename("chat",title as string)).rejects.toMatchObject({ code: "conversation_title_invalid" });
      }
      expect(await service.get("chat")).toEqual(original);
      await expect(service.rename("../chat","Title")).rejects.toMatchObject({ code: "conversation_identity_invalid" });
      await expect(service.rename("missing","Title")).rejects.toMatchObject({ code: "conversation_not_found" });
      await store.stop("chat");await service.archive("chat");
      await expect(service.rename("chat","a".repeat(80))).resolves.toMatchObject({ title: "a".repeat(80),archivedAt: f.clock.now().toISOString() });
      await service.delete("chat");
      await expect(service.rename("chat","Title")).rejects.toMatchObject({ code: "conversation_not_found" });
    } finally { await f.close(); }
  });
  it("CHAT-44 persists a renamed title during generation and keeps it across restoration and later turns",async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>();
    const { f,service,store,input,accept,dependencies } = await setup(run);
    try {
      const turn = await accept();
      const original = await service.get("chat");
      const renamed = await service.rename("chat","  项目讨论  ");
      expect(renamed).toMatchObject({ conversationId: "chat",title: "项目讨论" });
      expect((await service.list()).items[0]?.title).toBe("项目讨论");
      expect((await new ConversationService(dependencies).get("chat")).turns).toEqual(original.turns);
      expect((await new SqliteConversationStore(f.database).get("chat"))?.title).toBe("项目讨论");
      f.clock.advance(1000);
      expect(await service.rename("chat","项目讨论")).toEqual(renamed);
      await store.begin(turn.turnId);await store.update(turn.turnId,{ status: "COMPLETED",entries: [],artifacts: [] });
      expect((await service.send({ ...input,requestId: "follow-up",text: "Next question" })).title).toBe("项目讨论");
      expect(run).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it.each([[408,"timeout"],[429,"rate_limited"],[503,"server_error"]] as const)("REL-05 retains a safe category for provider HTTP %s",async (status,reasonCode) => {
    const { f,service,accept } = await setup(async () => { throw wrapPartnerRunFailure({ status },{ phase: "MODEL",sideEffectState: "NONE" }); });
    try {
      await service.deliver((await accept()).turnId);
      expect((await service.get("chat")).turns[0]).toMatchObject({ status: "FAILED",errorCode: reasonCode,failure: { reasonCode,phase: "MODEL" } });
    } finally { await f.close(); }
  });
  it("REL-10 reports a failed terminal write as persistence failure without claiming completion",async () => {
    const { f,service,store,accept } = await setup(async p => ({ actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Retained answer",artifacts: [] }));
    const update = store.update.bind(store);
    vi.spyOn(store,"update").mockImplementation(async (id,patch) => {
      if (patch.status === "COMPLETED") throw new Error("PRIVATE_STORAGE_SENTINEL");
      await update(id,patch);
    });
    try {
      await service.deliver((await accept()).turnId);
      const turn = (await service.get("chat")).turns[0];
      expect(turn).toMatchObject({ status: "FAILED",errorCode: "conversation_persistence_failed",failure: { phase: "RECOVERY",sideEffectState: "UNKNOWN",retryable: false } });
      expect(turn?.entries.some(entry => entry.kind === "MARKDOWN" && entry.text === "Retained answer")).toBe(true);
      expect(JSON.stringify(turn)).not.toContain("PRIVATE_STORAGE_SENTINEL");
    } finally { await f.close(); }
  });
  it("REL-09 preserves unknown cleanup facts when a user stop reaches its settlement deadline",async () => {
    const started = Promise.withResolvers<undefined>();
    const { f,service,accept } = await setup(async p => {
      started.resolve(undefined);return new Promise<never>((_resolve,reject) => p.signal?.addEventListener("abort",() => reject(wrapPartnerRunFailure({ code: "conversation_cleanup_timed_out" },{ phase: "RECOVERY",sideEffectState: "UNKNOWN" })),{ once: true }));
    });
    try {
      const delivery = service.deliver((await accept()).turnId);await started.promise;await service.stop("chat");await delivery;
      expect((await service.get("chat")).turns[0]).toMatchObject({ status: "STOPPED",errorCode: "conversation_cleanup_timed_out",failure: { phase: "RECOVERY",sideEffectState: "UNKNOWN",retryable: false } });
    } finally { await f.close(); }
  });
  it("REL-05 preserves safe model failure facts and partial artifacts across a cold read",async () => {
    const { f,service,accept,dependencies } = await setup(async () => {
      throw wrapPartnerRunFailure(Object.assign(new Error("PRIVATE_PROVIDER_SENTINEL"),{ code: "timeout",partialArtifacts: [{ name: "partial.md",size: 12 }] }),{ phase: "MODEL",sideEffectState: "OBSERVED" });
    });
    const receive = vi.fn();service.subscribe("chat",receive);
    try {
      await service.deliver((await accept()).turnId);
      const chat = await new ConversationService(dependencies).get("chat");
      expect(chat.turns[0]).toMatchObject({ status: "FAILED",errorCode: "timeout",failure: { phase: "MODEL",reasonCode: "timeout",retryable: false,sideEffectState: "OBSERVED" },artifacts: [{ name: "partial.md",size: 12 }] });
      expect(JSON.stringify(chat)).not.toContain("PRIVATE_PROVIDER_SENTINEL");
      expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ turn: expect.objectContaining({ status: "FAILED",failure: { phase: "MODEL",reasonCode: "timeout",retryable: false,sideEffectState: "OBSERVED" },artifacts: [{ name: "partial.md",size: 12 }] }) as unknown }));
    } finally { await f.close(); }
  });
  it("CHAT-31 rejects Pi extension selections for a native partner",async () => {
    const { f,service,input,dependencies } = await setup(async () => { throw new Error("No execution expected"); });
    try {
      const revision = await dependencies.revisions.getActive(input.partnerId);
      if (revision === null) throw new Error("Missing fixture partner");
      vi.spyOn(dependencies.revisions,"getActive").mockResolvedValue({ ...revision,engine: "codex" });
      await expect(service.send({ ...input,networkId: "native",piExtensions: ["agent-browser"] })).rejects.toMatchObject({ code: "conversation_selection_invalid" });
      expect((await service.send({ ...input,networkId: "native",piExtensions: [] })).turns[0]?.config.piExtensions).toEqual([]);
    } finally { await f.close(); }
  });
  it("CHAT-30/31/PI-SESSION-08 starts Pi once with its selected extensions and full admitted capabilities",async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => ({ actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: p.request.workspaceExecution?.phase === "READ_RUNNING" ? "SUSPENDED" : "COMPLETED",body: "Done",artifacts: [],instanceId: "checkpoint",checkpointRef: "durable" }));
    const { f,service,input,dependencies } = await setup(run);
    const selected = { ...input,piExtensions: ["cc-safety-net","agent-browser"] as const };
    try {
      const accepted = await service.send({ ...selected,piExtensions: [...selected.piExtensions] });
      expect(accepted.turns[0]?.config.piExtensions).toEqual(["agent-browser","cc-safety-net"]);
      await expect(service.send({ ...input,piExtensions: ["agent-browser","cc-safety-net"] })).resolves.toMatchObject({ conversationId: "chat" });
      await expect(service.send({ ...input,piExtensions: [] })).rejects.toMatchObject({ code: "conversation_request_conflict" });
      await service.deliver(accepted.turns[0]?.turnId ?? "missing");
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]?.[0].request.workspaceExecution?.phase).toBe("WRITE_RUNNING");
      for (const [call] of run.mock.calls) expect(call.request.piExtensions).toEqual(["agent-browser","cc-safety-net"]);
      const restored = new ConversationService(dependencies);
      expect((await restored.get("chat")).turns[0]?.config.piExtensions).toEqual(["agent-browser","cc-safety-net"]);
      for (const piExtensions of ["agent-browser",["unknown"],["openwiki"],["agent-browser","agent-browser"],null]) {
        await expect(service.send({ ...input,requestId: "invalid",piExtensions } as never)).rejects.toMatchObject({ code: "conversation_selection_invalid" });
      }
      await restored.send({ ...input,conversationId: "other",requestId: "other" });
      expect((await restored.get("other")).turns[0]?.config.piExtensions).toEqual([]);
    } finally { await f.close(); }
  });
  it("CHAT-29 retries the final projection after an observational activity write fails",async () => {
    const { f,service,accept,store } = await setup(async p => {
      await p.onThinking?.({ phaseId: "phase",state: "COMPLETED" }).catch(() => undefined);
      return { actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Done",artifacts: [] };
    });
    vi.spyOn(store,"update").mockRejectedValueOnce(new Error("Synthetic transient projection failure"));
    try {
      await service.deliver((await accept()).turnId);const turn = (await service.get("chat")).turns[0];
      expect(turn?.status).toBe("COMPLETED");expect(turn?.entries.some(entry => entry.kind === "ACTIVITY")).toBe(true);
      expect(turn?.entries.some(entry => entry.kind === "MARKDOWN" && entry.text === "Done")).toBe(true);
    } finally { await f.close(); }
  });
  it("CHAT-29 retains distinct thinking observations during a native WRITE turn",async () => {
    const { f,service,accept } = await setup(async p => {
      expect(p.request.workspaceExecution?.phase).toBe("WRITE_RUNNING");
      await p.onThinking?.({ phaseId: "first-engine-phase",state: "COMPLETED",summary: "Read observation" });
      await p.onThinking?.({ phaseId: "second-engine-phase",state: "COMPLETED",summary: "Write observation" });
      return { actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Done",artifacts: [] };
    },true);
    try {
      await service.deliver((await accept()).turnId);
      const thoughts = (await service.get("chat")).turns[0]?.entries.flatMap(entry => entry.kind === "ACTIVITY" && entry.activity.type === "THINKING" ? [entry.activity.thinking] : []) ?? [];
      expect(thoughts.map(value => value.summary)).toEqual(["Read observation","Write observation"]);
      expect(new Set(thoughts.map(value => value.phaseId)).size).toBe(2);
    } finally { await f.close(); }
  });
  it("CHAT-29 persists safe turn activity across streamed and final snapshots and restart",async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => {
      await p.onContext?.({ kind: "CHARACTERS",state: "COMPACTING" });
      await p.onThinking?.({ phaseId: "phase",state: "STARTED",startedAt: "2026-11-12T00:00:00Z" });
      await p.onConversation?.({ instanceId: "fixture",conversation: () => [{ kind: "MARKDOWN",role: "AGENT",text: "Partial" }] });
      await p.onThinking?.({ phaseId: "phase",state: "COMPLETED",durationMs: 42,summary: `token=synthetic-secret ${"公".repeat(2400)}` });
      return { actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Final",artifacts: [],conversation: [{ kind: "MARKDOWN",role: "AGENT",text: "Final" }] };
    });
    const { f,service,accept,dependencies } = await setup(run,true);
    try {
      await service.deliver((await accept()).turnId);
      const chat = await new ConversationService(dependencies).get("chat"),entries = chat.turns[0]?.entries ?? [];
      expect(entries.filter(entry => entry.kind === "ACTIVITY")).toHaveLength(2);
      const thinking = entries.find(entry => entry.kind === "ACTIVITY" && entry.activity.type === "THINKING");
      expect(thinking).toMatchObject({ activity: { type: "THINKING",thinking: { state: "COMPLETED",durationMs: 42,summaryTruncated: true } } });
      expect(JSON.stringify(chat)).not.toContain("synthetic-secret");expect(JSON.stringify(chat)).toContain("[redacted]");
      expect(entries.filter(entry => entry.kind === "MARKDOWN").map(entry => entry.text)).toEqual(["Final"]);
    } finally { await f.close(); }
  });

  it("CHAT-29 retains an interrupted thinking phase when execution fails",async () => {
    const { f,service,accept } = await setup(async p => { await p.onThinking?.({ phaseId: "phase",state: "STARTED" });throw new Error("Synthetic disconnect"); });
    try { await service.deliver((await accept()).turnId);expect((await service.get("chat")).turns[0]).toMatchObject({ status: "FAILED",entries: [{ activity: { type: "THINKING",thinking: { state: "INTERRUPTED" } } }] }); }
    finally { await f.close(); }
  });
  it("CHAT-19 cancels a turn admitted concurrently with stop before invoking its engine",async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => ({ actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Unexpected",artifacts: [] }));
    const { f,service,store,accept } = await setup(run);
    let stopping: Promise<void> | undefined;
    try {
      const turn = await accept(),begin = store.begin.bind(store);
      vi.spyOn(store,"begin").mockImplementationOnce(async id => {
        const admitted = await begin(id);stopping = service.stop("chat");await new Promise(resolve => setTimeout(resolve,0));return admitted;
      });
      await service.deliver(turn.turnId);await stopping;
      expect(run).not.toHaveBeenCalled();expect((await service.get("chat")).turns[0]?.status).toBe("STOPPED");
    } finally { await stopping;await f.close(); }
  });

  it("CHAT-19/22 preserves final private facts during cancellation and waits before accepting another turn",async () => {
    const started = Promise.withResolvers<undefined>(),cleanup = Promise.withResolvers<undefined>();
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => {
      started.resolve(undefined);
      await new Promise<undefined>(resolve => p.signal?.addEventListener("abort",() => resolve(undefined),{ once: true }));
      await cleanup.promise;
      await p.session?.save({ engine: "pi-core",messages: [{ role: "toolResult",toolCallId: "effect",content: "FINAL_EFFECT_FACT" }] });
      throw new Error("Canceled fixture");
    });
    const { f,service,store,input,accept } = await setup(run);
    let delivery: Promise<void> | undefined,stopping: Promise<void> | undefined;
    try {
      const turn = await accept();delivery = service.deliver(turn.turnId);await started.promise;
      let settled = false;stopping = service.stop("chat").then(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve,0));expect(settled).toBe(false);
      await expect(service.send({ ...input,requestId: "too-soon" })).rejects.toMatchObject({ code: "conversation_busy" });
      cleanup.resolve(undefined);await stopping;await delivery;
      expect((await store.session("chat"))?.messages).toEqual([{ role: "toolResult",toolCallId: "effect",content: "FINAL_EFFECT_FACT" }]);
      expect((await service.get("chat")).turns[0]?.status).toBe("STOPPED");
      await expect(service.send({ ...input,requestId: "after-cleanup" })).resolves.toMatchObject({ conversationId: "chat" });
    } finally { cleanup.resolve(undefined);await stopping;await delivery;await f.close(); }
  });

  it("CHAT-22/23 snapshots disabled delegation, persists safe activity and retains the request identity",async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => {
      expect(p.request.subagentsEnabled).toBe(false);
      await p.onContext?.({ kind: "CHARACTERS",state: "COMPRESSED",requestChars: 100,budgetChars: 200,savedChars: 80,compactions: 1 });
      await p.onConversation?.({ instanceId: "fixture",conversation: () => [{ kind: "MARKDOWN",role: "AGENT",text: "Progress" }] });
      return { actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Done",artifacts: [] };
    });
    const { f,service,input } = await setup(run);
    try {
      const selected = { ...input,subagentsEnabled: false };
      const accepted = await service.send(selected),turn = accepted.turns[0];if (turn === undefined) throw new Error("Missing turn");await service.deliver(turn.turnId);
      expect((await service.get("chat")).context).toEqual({ kind: "CHARACTERS",state: "COMPRESSED",requestChars: 100,budgetChars: 200,savedChars: 80,compactions: 1,activityAt: f.clock.now().toISOString() });
      await expect(service.send(selected)).resolves.toMatchObject({ conversationId: "chat" });
      await expect(service.send(input)).rejects.toMatchObject({ code: "conversation_request_conflict" });
      expect((await service.page("chat")).items).toHaveLength(1);
      expect((await service.events("chat")).cursor).toMatch(/^events:chat:/u);
      await expect(service.cancelChild("chat","foreign")).rejects.toMatchObject({ code: "subagent_not_found" });
      expect(run).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
  });

  it("CHAT-22 scopes child cancellation to the latest turn of the selected conversation",async () => {
    const { f,service,store,dependencies,accept,input } = await setup(vi.fn<PartnerInstanceManager["dispatch"]>());
    try {
      const children = new SqliteConversationSubagentStore(f.database),cancel = vi.fn(children.cancel.bind(children));
      dependencies.subagents = { list: children.list.bind(children),cancel };
      const turn = await accept();await store.begin(turn.turnId);
      const record = await store.turn(turn.turnId);if (record?.revision === null || record === null) throw new Error("Missing revision");
      await children.enqueue({ childId: "child",parentTurnId: turn.turnId,callId: "call",task: "Inspect",revision: record.revision,at: f.clock.now().toISOString(),
        request: { actionId: turn.turnId,workId: turn.turnId,workbenchId: input.workbenchId,contextSnapshotId: "snapshot",taskProjection: "Help" },
        sourcePin: { turnId: turn.turnId,modelId: "model",modelRevisionId: "model-revision",sourceId: "network",sourceRevisionId: "source-revision" } });
      await expect(service.cancelChild("chat","foreign")).rejects.toMatchObject({ code: "subagent_not_found" });expect(cancel).not.toHaveBeenCalled();
      await service.cancelChild("chat","child");expect(cancel).toHaveBeenCalledWith(turn.turnId,"child");expect((await children.get("child"))?.status).toBe("CANCELED");
      await store.submit({ conversationId: "empty",workbenchId: input.workbenchId,turnId: "empty-turn",requestId: "empty-request",text: "Hello",config: turn.config,at: f.clock.now().toISOString() });
      await expect(service.cancelChild("empty","child")).rejects.toMatchObject({ code: "subagent_not_found" });
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
  });

  it("CHAT-19 restores an isolated durable session and includes stopped history beyond 24 turns", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => {
      await p.session?.save({ engine: "pi-core", messages: [{ role: "user", content: "PRIVATE_EXECUTION_FACT", timestamp: 0 }] });
      return { actionId: p.request.actionId, workId: p.request.workId, externalRunId: "fixture", status: "COMPLETED", body: "Done", artifacts: [] };
    });
    const { f,service,store,input,dependencies } = await setup(run);
    try {
      for (let index = 0; index < 30; index += 1) {
        await store.submit({ conversationId: "chat", workbenchId: input.workbenchId, turnId: `prior_${String(index)}`, requestId: `prior_req_${String(index)}`,
          text: index === 0 ? "FIRST_HISTORY_REQUIRED" : `history ${String(index)}`, at: f.clock.now().toISOString(),
          config: { partnerId: input.partnerId, partnerName: "Helper", networkId: "network", networkName: "Network", modelName: "model", skills: [], attachmentIds: ["attachment-ref"] } });
        await store.begin(`prior_${String(index)}`);
        await store.update(`prior_${String(index)}`, { entries: [{ entryId: `entry_${String(index)}`, sequence: 1,createdAt: f.clock.now().toISOString(), kind: "MARKDOWN", role: "AGENT", text: "PARTIAL_FACT" }], artifacts: [], status: index === 0 ? "STOPPED" : "COMPLETED" });
      }
      let submitted = await service.send(input);
      await service.deliver(submitted.turns.at(-1)?.turnId ?? "missing-turn");
      expect(JSON.stringify(run.mock.calls[0]?.[0].request.conversationHistory)).toContain("FIRST_HISTORY_REQUIRED");
      expect(JSON.stringify(run.mock.calls[0]?.[0].request.conversationHistory)).toContain("PARTIAL_FACT");
      expect(JSON.stringify(run.mock.calls[0]?.[0].request.conversationHistory)).toContain("attachment-ref");
      const restarted = new ConversationService(dependencies);
      submitted = await restarted.send({ ...input, requestId: "next", text: "Continue" });
      await restarted.deliver(submitted.turns.at(-1)?.turnId ?? "missing-turn");
      expect(run.mock.calls.at(-1)?.[0].session?.state?.messages).toEqual([{ role: "user", content: "PRIVATE_EXECUTION_FACT", timestamp: 0 }]);
      submitted = await restarted.send({ ...input, conversationId: "other", requestId: "other", text: "Independent" });
      await restarted.deliver(submitted.turns.at(-1)?.turnId ?? "missing-turn");
      expect(run.mock.calls.at(-1)?.[0].session?.state).toBeUndefined();
    } finally { await f.close(); }
  });
  it("CHAT-15 preserves accepted queued messages on close, while explicit emergency stop cancels them", async () => {
    const { f,service,accept,input } = await setup(vi.fn<PartnerInstanceManager["dispatch"]>());
    try {
      const turn = await accept();service.close();await expect(service.deliver(turn.turnId)).rejects.toMatchObject({ code: "conversation_busy" });
      expect((await service.get("chat")).turns[0]?.status).toBe("QUEUED");
      await expect(service.send({ ...input,requestId: "after-close" })).rejects.toMatchObject({ code: "conversation_stopped" });
      await service.emergencyStop();expect((await service.get("chat")).turns[0]?.status).toBe("STOPPED");
    } finally { await f.close(); }
  });
  it("CHAT-15/PI-SESSION-08 starts Pi without autonomous admission while another task owns the WRITE lease", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => ({ actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",artifacts: [],body: "Done",status: p.request.workspaceExecution?.phase === "READ_RUNNING" ? "SUSPENDED" : "COMPLETED",instanceId: "checkpoint",checkpointRef: "durable" }));
    const { f,service,store,leases,accept,input } = await setup(run);
    try {
      const turn = await accept();
      await store.submit({ conversationId: "holder",workbenchId: input.workbenchId,turnId: "holder-work",requestId: "holder-request",text: "Fixture",at: f.clock.now().toISOString(),config: turn.config });
      const held = await leases.acquire({ accessMode: "WRITE",workId: "holder-work",workspaceRef: `workbench_workspace:${input.workbenchId}` });expect(held).not.toBeNull();
      await service.deliver(turn.turnId);
      expect((await service.get("chat")).turns[0]?.status).toBe("COMPLETED");expect(run.mock.calls.map(call => call[0].request.workspaceExecution?.phase)).toEqual(["WRITE_RUNNING"]);
      expect(await leases.renew({ workId: "holder-work",workspaceRef: `workbench_workspace:${input.workbenchId}` })).not.toBeNull();
    } finally { await f.close(); }
  });
  it("CHAT-15 does not occupy the workbench while a conversation is running", async () => {
    const started = Promise.withResolvers<undefined>(),finish = Promise.withResolvers<undefined>();
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => { started.resolve(undefined);await finish.promise;return { actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",status: "COMPLETED",body: "Done",artifacts: [] }; });
    const { f,service,store,leases,accept,input } = await setup(run);
    let delivery: Promise<void> | undefined;
    try {
      const turn = await accept();await store.submit({ conversationId: "other",workbenchId: input.workbenchId,turnId: "other-work",requestId: "other-request",text: "Fixture",at: f.clock.now().toISOString(),config: turn.config });
      delivery = service.deliver(turn.turnId);await started.promise;
      expect(await leases.acquire({ accessMode: "WRITE",workId: "other-work",workspaceRef: `workbench_workspace:${input.workbenchId}` })).not.toBeNull();
    } finally { finish.resolve(undefined);await delivery;await f.close(); }
  });
  it("CHAT-04 pins source revisions, renders structured progress and includes completed answers in the next turn", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => ({ actionId: p.request.actionId,workId: p.request.workId,externalRunId: "run",status: "COMPLETED",body: "Result",artifacts: [{ name: "report.md",size: 10 }],conversation: [
      { kind: "MARKDOWN",role: "USER",text: p.request.taskProjection },{ kind: "TOOL_CALL",role: "TOOL",toolName: "read",toolCallId: "read",text: "src/runtime.ts",toolState: "started" },
      { kind: "TOOL_RESULT",role: "TOOL",toolName: "read",toolCallId: "read",toolState: "failed",text: "执行失败" },
      { kind: "ARTIFACT",role: "AGENT",artifact: { name: "report.md",size: 10,mimeType: "text/markdown" } },{ kind: "MARKDOWN",role: "AGENT",text: "Prior answer" },
    ] }));
    const { f,service,input,dependencies,accept } = await setup(run);
    try {
      dependencies.networks.list = async () => [{ sourceId: "network",displayName: "Network",activeSourceRevisionId: "source-v1",activeModel: { id: "model",revisionId: "model-v1" },status: "READY" }];
      const first = await accept();await service.deliver(first.turnId);
      const next = await service.send({ ...input,requestId: "next",text: "Follow up" });const second = next.turns.at(-1);if (second === undefined) throw new Error("Missing follow-up");await service.deliver(second.turnId);
      expect(run.mock.calls[1]?.[0]).toMatchObject({ expectedSource: { sourceId: "network",sourceRevisionId: "source-v1",modelRevisionId: "model-v1" } });
      expect(JSON.stringify(run.mock.calls[1]?.[0].request.conversationHistory)).toContain("Prior answer");
      expect((await service.get("chat")).turns[0]?.entries.some(e => e.role === "USER")).toBe(false);
      expect((await service.get("chat")).turns[0]?.entries.filter(e => e.role === "TOOL")).toMatchObject([{ text: "src/runtime.ts",toolState: "started" },{ toolState: "failed" }]);
      await expect(service.send({ ...input,requestId: "next",text: "Different" })).rejects.toMatchObject({ code: "conversation_request_conflict" });
      await expect(service.send({ ...input,requestId: "foreign",workbenchId: "another" })).rejects.toMatchObject({ code: "conversation_workbench_locked" });
    } finally { await f.close(); }
  });
  it("CHAT-15 stops before a checkpoint resumes and abandons it without a write call", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>();
    const { f,service,accept,dependencies,input } = await setup(run,true);
    const abandonStarted = Promise.withResolvers<undefined>(),abandoned = Promise.withResolvers<undefined>();
    let delivery: Promise<void> | undefined;
    let stopping: Promise<void> | undefined;
    try {
      const abandon = vi.fn(async () => { abandonStarted.resolve(undefined);await abandoned.promise; });dependencies.instances.abandonSuspended = abandon;
      run.mockImplementation(async p => {
        stopping = service.stop("chat");
        await new Promise<undefined>(resolve => p.signal?.addEventListener("abort",() => resolve(undefined),{ once: true }));
        return { actionId: p.request.actionId,workId: p.request.workId,externalRunId: "run",status: "SUSPENDED",body: "",artifacts: [],instanceId: "checkpoint",checkpointRef: "durable" };
      });
      const turn = await accept();delivery = service.deliver(turn.turnId);await abandonStarted.promise;
      await expect(service.send({ ...input,requestId: "during-abandonment" })).rejects.toMatchObject({ code: "conversation_busy" });
      abandoned.resolve(undefined);await delivery;await stopping;
      expect(run).toHaveBeenCalledTimes(1);expect(abandon).toHaveBeenCalledWith({ workbenchId: (await service.get("chat")).workbenchId,instanceId: "checkpoint" });
      expect((await service.get("chat")).turns[0]?.status).toBe("STOPPED");
    } finally { abandoned.resolve(undefined);await delivery;await stopping;await f.close(); }
  });
  it("CHAT-03/09 rejects invalid selections before creating history or calling an engine", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>();const { f,service,input,dependencies } = await setup(run);
    try {
      for (const change of [{ conversationId: "../escape" },{ requestId: "invalid/request" },{ text: " " },{ text: "x".repeat(64001) },{ skills: Array<string>(65).fill("skill") },{ attachmentIds: Array<string>(17).fill("file") }]) await expect(service.send({ ...input,...change })).rejects.toBeInstanceOf(DomainError);
      const getRevision = dependencies.revisions.getActive.bind(dependencies.revisions);
      dependencies.revisions.getActive = async () => null;await expect(service.send(input)).rejects.toMatchObject({ code: "conversation_partner_unavailable" });dependencies.revisions.getActive = getRevision;
      const list = dependencies.networks.list.bind(dependencies.networks);
      dependencies.networks.list = async () => [];await expect(service.send(input)).rejects.toMatchObject({ code: "model_source_not_ready" });dependencies.networks.list = list;
      const workspace = dependencies.workspaces.getWorkspace.bind(dependencies.workspaces);
      dependencies.workspaces.getWorkspace = async () => null;await expect(service.send(input)).rejects.toMatchObject({ code: "workbench_workspace_not_ready" });dependencies.workspaces.getWorkspace = workspace;
      await expect(service.send({ ...input,attachmentIds: ["attachment"] })).rejects.toMatchObject({ code: "conversation_attachments_unavailable" });
      dependencies.skills.validateRefs = () => { throw new DomainError("skill_invalid","Unavailable selected Skill"); };await expect(service.send({ ...input,skills: ["missing"] })).rejects.toMatchObject({ code: "skill_invalid" });
      await expect(service.get("missing")).rejects.toMatchObject({ code: "conversation_not_found" });await service.deliver("missing");
      expect((await service.list()).items).toEqual([]);expect(run).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it.each(["codex","claude-code"] as const)("CHAT-03 keeps %s engine model configuration and stages exact selected attachments", async engine => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => ({ actionId: p.request.actionId,workId: p.request.workId,externalRunId: "native",status: "WAITING_INPUT",pendingQuestion: "Which option?",body: "Question",artifacts: [{ name: "report.md",mimeType: "text/markdown",size: 10 }] }));
    const { f,service,input,dependencies,store } = await setup(run);
    try {
      const original = await dependencies.revisions.getActive(input.partnerId);if (original === null) throw new Error("Missing revision");
      dependencies.revisions.getActive = async () => ({ ...original,engine,...(engine === "codex" ? { engineModelId: "configured-native-model" } : {}) });
      const stage = vi.fn(async () => "ATTACHMENT_CONTEXT");const validate = vi.fn(async () => undefined);dependencies.attachments = { stage,validate };
      const submitted = await service.send({ ...input,networkId: "native",attachmentIds: ["attachment"] });const turn = submitted.turns[0];if (turn === undefined) throw new Error("Missing turn");
      expect(turn.config).toMatchObject({ networkId: "native",networkName: engine,modelName: engine === "codex" ? "configured-native-model" : engine });
      await service.deliver(turn.turnId);expect(validate).toHaveBeenCalledWith(["attachment"]);expect(stage).toHaveBeenCalledWith({ ids: ["attachment"],turnId: turn.turnId });
      expect(run.mock.calls[0]?.[0].request.requiredContext).toContain("ATTACHMENT_CONTEXT");expect((await store.get("chat"))?.turns[0]).toMatchObject({ status: "COMPLETED",artifacts: [{ name: "report.md",mimeType: "text/markdown",size: 10 }] });
    } finally { await f.close(); }
  });
  it.each(["domain","unknown","failed","checkpoint","revision","workbench"])("CHAT-04 settles %s execution failures as readable safe history", async failure => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async p => {
      if (failure === "domain") throw new DomainError("safe_failure","private-engine-sentinel");
      if (failure === "unknown") throw new Error("private-engine-sentinel");
      return { actionId: p.request.actionId,workId: p.request.workId,externalRunId: "fixture",artifacts: [],body: "",status: failure === "checkpoint" ? "SUSPENDED" : "FAILED" };
    });
    const { f,service,store,accept,dependencies } = await setup(run);
    try {
      const turn = await accept();
      if (failure === "revision") { const record = await store.turn(turn.turnId);if (record === null) throw new Error("Missing turn");vi.spyOn(store,"turn").mockResolvedValue({ ...record,revision: null }); }
      if (failure === "workbench") dependencies.workbenches.getWorkbench = async () => null;
      await service.deliver(turn.turnId);const result = await service.get("chat");expect(result.turns[0]?.status).toBe("FAILED");expect(JSON.stringify(result)).not.toContain("private-engine-sentinel");
    } finally { await f.close(); }
  });
  it("CHAT-15 stops a queued conversation without dispatching it", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>();const { f,service,accept } = await setup(run);
    try {
      const turn = await accept();await service.stop("chat");await service.deliver(turn.turnId);
      expect((await service.get("chat")).turns[0]?.status).toBe("STOPPED");expect(run).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it("CHAT-04 preserves partial stream output when the user stops and accepts a fresh next message", async () => {
    const running = Promise.withResolvers<undefined>();
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async input => {
      await input.onConversation?.({ instanceId: "instance",conversation: () => [{ kind: "MARKDOWN",role: "AGENT",text: "Partial answer" }] });
      running.resolve(undefined);
      return new Promise<PartnerRunResult>((_resolve,reject) => input.signal?.addEventListener("abort",() => reject(new Error("aborted")),{ once: true }));
    });
    const { f,service,accept,input } = await setup(run);
    try {
      const turn = await accept();const delivery = service.deliver(turn.turnId);await running.promise;
      await service.stop("chat");await delivery;
      expect((await service.get("chat")).turns[0]).toMatchObject({ status: "STOPPED",entries: [expect.objectContaining({ text: "Partial answer" })] });
      await expect(service.send({ ...input,requestId: "followup",text: "Continue" })).resolves.toMatchObject({ conversationId: "chat" });
    } finally { service.close();await f.close(); }
  });
  it.each([[true,false],["claude-code",false],[true,true],["claude-code",true]] as const)("NSDK-04 starts a native conversation at its pinned ceiling (engine=%s, readOnly=%s)", async (native, readOnly) => {
    const phases: string[] = [];
    const run = vi.fn<PartnerInstanceManager["dispatch"]>(async input => {
      phases.push(input.request.workspaceExecution?.phase ?? "none");
      return { actionId: "action",externalRunId: "run",workId: input.request.workId,body: "Done",artifacts: [], status: "COMPLETED" };
    });
    const { f,service,accept } = await setup(run,native,readOnly);
    try {
      const turn = await accept();await service.deliver(turn.turnId);
      expect(phases).toEqual([readOnly ? "READ_RUNNING" : "WRITE_RUNNING"]);
      expect(run.mock.calls[0]?.[0]).toMatchObject({request:{workspaceExecution:{generation:1,accessCeiling:readOnly ? "READ" : "WRITE"}}});
      expect((await service.get("chat")).turns[0]?.status).toBe("COMPLETED");
    } finally { await f.close(); }
  });
  it("CHAT-09 emergency stop cancels queued messages and prevents new execution", async () => {
    const run = vi.fn<PartnerInstanceManager["dispatch"]>();const { f,service,accept,input } = await setup(run);
    try {
      const turn = await accept();await service.emergencyStop();await service.deliver(turn.turnId);
      expect((await service.get("chat")).turns[0]?.status).toBe("STOPPED");
      await expect(service.send({ ...input,requestId: "after-stop" })).rejects.toMatchObject({ code: "conversation_stopped" });
      expect(run).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it("CHAT-03/04/06 pins configured model, injects inherited context and never replays a completed turn", async () => {
    const f = await createRuntimeFixture();
    try {
      const wb = await f.workbenchRegistry.create({ name: "Chat", personaSummary: "Project assistant", projectLabel: "Chat", scopeSummary: "Help with project" });
      await f.workbenchWorkspaces.bindExisting(wb.workbenchId,f.root);
      const partner = await f.partners.add({ capabilities: [], displayName: "Helper", kind: "local-pi", skills: [], tools: [] });
      const store = new SqliteConversationStore(f.database);
      const run = vi.fn(async (input: { request: { requiredContext?: string }; revision: { modelIdOverride?: string; modelSourceId?: string } }) => {
        expect(input.request.requiredContext).toContain("Remember project conventions");
        expect(input.revision.modelSourceId).toBe("settings-network");
        expect(input.revision.modelIdOverride).toBeUndefined();
        return { actionId: "a", artifacts: [], body: "## Answer\n\nHello", externalRunId: "r", status: "COMPLETED" as const, workId: "w" };
      });
      const service = new ConversationService({ clock: f.clock, ids: f.ids, store, workbenches: f.workbenches,
        handoffs: new ConversationHandoff(),
        workspaces: { getWorkspace: async () => ({ workspaceRef: `workbench_workspace:${wb.workbenchId}`, kind: "BOUND", status: "READY", displayName: "fixture" }) },
        contexts: new SqliteWorkbenchContextRepository(f.database),
        revisions: new SqlitePartnerRegistryRepository(f.database), instances: { dispatch: run },
        networks: { list: async () => [{ sourceId: "settings-network", displayName: "Settings network", activeModel: { id: "configured-model" }, status: "READY" }] },
        skills: { validateRefs: () => undefined }, inheritance: { read: async () => ({ memoryCount: 1,evolutionRevisionId: null,instructions: "Remember project conventions" }) },
      });
      const accepted = await service.send({ conversationId: "chat", workbenchId: wb.workbenchId, partnerId: partner.partnerId, networkId: "settings-network", skills: [], attachmentIds: [], requestId: "send",text: "Hello" });
      const turn = accepted.turns[0];
      if (turn === undefined) throw new Error("Expected an accepted turn.");
      await service.deliver(turn.turnId);
      await service.deliver(turn.turnId);
      expect(run).toHaveBeenCalledTimes(1);
      expect((await service.get("chat")).turns[0]).toMatchObject({ status: "COMPLETED",config: { modelName: "configured-model" } });
      expect((await service.get("chat")).turns[0]?.entries.some(e => e.text?.includes("## Answer"))).toBe(true);
    } finally { await f.close(); }
  });
});
