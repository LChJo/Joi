import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@joi-pi/pi-ai";
import { Type } from "typebox";
import { JoiTaskComponent } from "../../src/main/application/actors/components/joi-task-component.js";
import { DesktopChatService } from "../../src/main/application/joi/desktop-chat-service.js";
import { SqliteJoiTaskReader } from "../../src/main/infrastructure/persistence/sqlite-joi-task-reader.js";
import { PiPartnerEngineRuntime } from "../../src/main/infrastructure/pi/pi-partner-engine-runtime.js";
import { createPartnerRevision } from "../../src/main/domain/partners/partner.js";
import { JoiInboxService } from "../../src/main/application/joi/joi-inbox-service.js";
import { WorkMessageDelivery } from "../../src/main/application/partners/work-message-delivery.js";
import type {
  ConversationSteeringHandler,
  ConversationSteeringOutcome,
} from "../../src/main/application/ports/partner-instances.js";
import { SqliteWorkMessageOutbox } from "../../src/main/infrastructure/persistence/sqlite-work-message-outbox.js";
import { SqliteDesktopChat } from "../../src/main/infrastructure/persistence/sqlite-desktop-chat.js";
import {
  SqliteJoiInboxRepository,
  enqueueGoalQuestionInTransaction,
} from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture.js";

describe("J16/J20 member input outbox", () => {
  let fixture: RuntimeFixture;
  beforeEach(async () => {
    fixture = await createRuntimeFixture();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fixture.close();
  });

  async function start(scheduled = false) {
    const { database, clock, ids } = fixture;
    const now = clock.now().toISOString();
    const { workbenchId } = await fixture.workbenchRegistry.create({
      name: "Press",
      personaSummary: "Press",
      projectLabel: "Press",
      scopeSummary: "Draft",
    });
    const partner = await fixture.partners.add({
      capabilities: [],
      displayName: "Editor",
      kind: "local-pi",
      skills: [],
      tools: [],
    });
    const instance = await fixture.instances.ensure({ workbenchId, partnerId: partner.partnerId, sessionPolicy: "RESIDENT" });
    const repository = new SqliteJoiInboxRepository(database, clock);
    const outbox = new SqliteWorkMessageOutbox(database, clock);
    const delivery = new WorkMessageDelivery(outbox);
    const inbox = new JoiInboxService({ clock, ids, repository, workMessages: delivery });
    const chat = new DesktopChatService({
      clock,
      ids,
      partners: fixture.partners,
      inbox,
      model: { decide: () => Promise.resolve(null) },
      store: new SqliteDesktopChat(database),
    });
    const send = (key: string) => chat.send({ intent: "TASK", workbenchId, text: "Draft " + key, requestId: key });
    const plan = async (key: string) => {
      await repository.createTurn({ inputId: key, turnId: "t" + key, sessionId: "s" + key, workbenchId, createdAt: now });
      database.transaction((db) => {
        db.prepare(
          "INSERT INTO dispatch_plans(dispatch_plan_id,turn_id,candidate_json,policy_result_json,created_at) VALUES(?,?,'{}','{}',?)",
        ).run("p" + key, "t" + key, now);
        db.prepare(
          "INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES(?,?,?,'Write','{}','READ','RUNNING',?,?)",
        ).run("w" + key, workbenchId, key, now, now);
        db.prepare(
          `INSERT INTO dispatch_attempts(dispatch_attempt_id,dispatch_plan_id,work_id,partner_revision_id,registry_revision,action_id,instance_id,status,created_at,updated_at)
          VALUES(?,?,?,?,1,?,?,'RUNNING',?,?)`,
        ).run("d" + key, "p" + key, "w" + key, instance.partnerRevisionId, "a" + key, instance.instanceId, now, now);
        db.prepare(
          `INSERT INTO partner_runs(run_id,dispatch_attempt_id,action_id,workbench_id,work_id,partner_revision_id,kind,external_run_id,status,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'LOCAL_PI',?,'RUNNING',?,?)`,
        ).run("r" + key, "d" + key, "a" + key, workbenchId, "w" + key, instance.partnerRevisionId, "ext" + key, now, now);
      });
      await repository.completeInput(key, "t" + key);
    };
    if (!scheduled)
      for (const key of ["A", "B"]) {
        await repository.create({
          inputId: key,
          workbenchId,
          body: "Draft",
          status: "PENDING",
          idempotencyKey: key,
          createdAt: now,
          updatedAt: now,
        });
        await plan(key);
      }
    const note = (key: string, id: string) =>
      inbox.interject({
        goalInputId: key,
        idempotencyKey: id,
        text: "Keep it short " + id,
        target: { partnerId: partner.partnerId, workId: "w" + key, runId: "r" + key },
      });
    return { delivery, note, repository, workbenchId, partner, send, plan, chat };
  }

  it("J28 binds a waiting card to the question from its own live run only", async () => {
    await start();
    const db = fixture.database;
    const chat = new SqliteDesktopChat(db);
    const active = db.transaction((connection) =>
      enqueueGoalQuestionInTransaction(
        connection,
        {
          inputId: "A",
          prompt: "Where?",
          action: { workId: "wA", actionId: "aA", runId: "rA" },
        },
        fixture.clock.now().toISOString(),
      ),
    );
    expect(active?.status).toBe("ACTIVE");
    expect(chat.task("A").assignments[0]?.pendingQuestion).toEqual({ id: active?.questionId, version: active?.version });
    expect(chat.task("B").assignments[0]?.pendingQuestion).toBeUndefined();
    db.transaction((connection) =>
      connection
        .prepare("UPDATE user_questions SET payload_json=json_set(payload_json,'$.runId','old') WHERE scope_id='A'")
        .run(),
    );
    expect(chat.task("A").assignments[0]?.pendingQuestion).toBeUndefined();
  });

  it("J04/J17 runs two desktop goals for the same editor inside separate Pi sessions and finishes B before releasing A", async () => {
    const { send, plan, workbenchId, delivery, note, repository, chat, partner } = await start(true);
    const { root, clock, database } = fixture;
    vi.stubEnv("CC_SAFETY_NET_HOME", root);
    const started = Promise.withResolvers<undefined>(),
      release = Promise.withResolvers<undefined>();
    const faux = fauxProvider({ provider: "desktop-overlap" }),
      models = createModels();
    models.setProvider(faux.provider);
    const seen: boolean[] = [];
    faux.setResponses([
      fauxAssistantMessage([fauxText("A started"), fauxToolCall("read", { path: "fixture" })], { stopReason: "toolUse" }),
      (context) => {
        seen.push(JSON.stringify(context.messages).includes("Keep it short"));
        return fauxAssistantMessage([fauxText("B finished")]);
      },
      (context) => {
        seen.push(JSON.stringify(context.messages).includes("Keep it short"));
        return fauxAssistantMessage([fauxText("A finished")]);
      },
    ]);
    const runtime = new PiPartnerEngineRuntime({
      workMessages: delivery,
      contexts: { loadForExecution: () => Promise.resolve({ promptSection: "", sanitized: {}, workspacePath: root }) },
      prompts: { read: () => Promise.resolve(null) },
      resolver: { resolve: () => Promise.resolve({ model: faux.getModel(), models, thinkingLevel: "off" as const }) },
      sources: {
        selectInitial: (turnId) =>
          Promise.resolve({ turnId, modelId: "m", modelRevisionId: "mr", sourceId: "s", sourceRevisionId: "sr" }),
      },
      tools: {
        names: ["read"],
        create: () => [
          {
            name: "read",
            label: "Read",
            description: "Read",
            parameters: Type.Object({ path: Type.String() }),
            execute: async () => {
              started.resolve(undefined);
              await release.promise;
              return { content: [{ type: "text", text: "Fixture" }], details: {} };
            },
          },
        ],
      },
    });
    const revision = createPartnerRevision({
      capabilities: [],
      createdAt: clock.now().toISOString(),
      displayName: "Editor",
      kind: "local-pi",
      partnerId: partner.partnerId,
      partnerRevisionId: "r",
      registryRevision: 1,
      skills: [],
      tools: ["read"],
      toolPolicyMode: "CUSTOM",
    });
    const finished: string[] = [];
    const launch = async (key: string, signal?: AbortSignal) => {
      await plan(key);
      const result = await runtime.runEphemeral(
        { actionId: "a" + key, workId: "w" + key, workbenchId, contextSnapshotId: "snap" + key, taskProjection: "Draft" },
        revision,
        { knowledgeSection: "", skillSection: "", skillEnvironmentKeys: [] },
        signal ? { signal } : {},
      );
      if (result.status === "COMPLETED") finished.push(key);
    };
    const runs = new Map<string, Promise<void>>();
    const actor = new JoiTaskComponent({
      gate: { hasReadySource: () => Promise.resolve(true) },
      inbox: new SqliteJoiTaskReader({ database, failTurn: vi.fn(), park: vi.fn() }),
      driver: {
        handle: (key, signal) => {
          const running = launch(key, signal);
          runs.set(key, running);
          return running;
        },
      },
    });
    try {
      const a = await send("A");
      if (!a.goalId) throw new Error("Missing goal A");
      await actor.update({ clock, now: clock.now(), tickId: 1 });
      await Promise.race([started.promise, runs.get(a.goalId)]);
      expect(runs.has(a.goalId)).toBe(true);
      await note(a.goalId, "one");
      const b = await send("B");
      if (!b.goalId) throw new Error("Missing goal B");
      await actor.update({ clock, now: clock.now(), tickId: 2 });
      expect(runs.has(b.goalId)).toBe(true);
      await runs.get(b.goalId);
      expect(finished).toEqual([b.goalId]);
      expect(chat.read().goals).toHaveLength(2);
      release.resolve(undefined);
      await runs.get(a.goalId);
      expect(finished).toEqual([b.goalId, a.goalId]);
      expect(seen).toEqual([false, true]);
      expect((await repository.listInterjections(a.goalId)).items[0]?.receivedAt).toBeDefined();
      expect((await repository.listInterjections(b.goalId)).items).toHaveLength(0);
    } finally {
      release.resolve(undefined);
      await Promise.allSettled(runs.values());
    }
  });

  it("orders inputs per active run, deduplicates retries and waits for the canonical session receipt", async () => {
    const { delivery, note, repository } = await start();
    const seen = Promise.withResolvers<ConversationSteeringOutcome>();
    const a = vi.fn<ConversationSteeringHandler>().mockReturnValueOnce(seen.promise).mockResolvedValue("DELIVERED");
    const b = vi.fn<ConversationSteeringHandler>().mockResolvedValue("UNKNOWN");
    const finishA = delivery.session("aA", "wA").connect(a);
    const finishB = delivery.session("aB", "wB").connect(b);
    const first = await note("A", "one");
    await note("A", "one");
    await note("A", "two");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    expect((await repository.listInterjections("A")).items.every((item) => !item.receivedAt)).toBe(true);
    await note("B", "other");
    seen.resolve("DELIVERED");
    await vi.waitFor(() => expect(a).toHaveBeenCalledTimes(2));
    await finishA();
    await finishB();
    expect(a.mock.calls[0]?.[0].turnId).toEqual(first.interjectionId);
    expect((await repository.listInterjections("A")).items.every((item) => item.status === "PENDING" && !!item.receivedAt)).toBe(
      true,
    );
    expect((await repository.listInterjections("B")).items[0]?.receivedAt).toBeUndefined();
    const reconnect = delivery.session("aB", "wB").connect(b);
    await note("B", "other");
    await reconnect();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("never attributes late receipts to a replacement or sends them to a different run", async () => {
    const { delivery, note, repository, workbenchId } = await start();
    const seen = Promise.withResolvers<ConversationSteeringOutcome>();
    const handler = vi.fn<ConversationSteeringHandler>().mockReturnValueOnce(seen.promise);
    const finish = delivery.session("aA", "wA").connect(handler);
    await note("A", "old");
    await note("A", "next");
    expect(handler).toHaveBeenCalledTimes(1);
    fixture.database.transaction((db) => db.prepare("UPDATE partner_runs SET status='COMPLETED' WHERE run_id='rA'").run());
    seen.resolve("DELIVERED");
    await finish();
    const end = delivery.session("aB", "wB").connect(handler);
    await end();
    expect(handler).toHaveBeenCalledTimes(1);
    expect((await repository.listInterjections("A")).items.every((item) => !item.receivedAt)).toBe(true);
    const assignment = new SqliteDesktopChat(fixture.database).task("B").assignments[0];
    expect(assignment).toMatchObject({ runId: "rB", workId: "wB" });
    expect(assignment?.startedAt).toEqual(assignment?.createdAt);
    expect(new SqliteDesktopChat(fixture.database).context(workbenchId, "B")?.mentions ?? []).toEqual([]);
  });
});
