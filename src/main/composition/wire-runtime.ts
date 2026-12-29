import path from "node:path";
import { EvolutionComponent } from "../application/actors/components/evolution-component.js";
import { createHash } from "node:crypto";
import { SqliteResultExports } from "../infrastructure/persistence/sqlite-result-exports.js";
import { ResultExportService } from "../application/operations/result-export-service.js";
import { lookup } from "node:dns/promises";

import type { Clock, IdGenerator, SsePublisher } from "../application/ports/runtime-store.js";
import { emitRuntimeDiagnostic, type RuntimeDiagnostics } from "../application/ports/runtime-diagnostics.js";
import { ActorTree } from "../application/actors/actor-tree.js";
import { JoiActor } from "../application/actors/joi-actor.js";
import { WorkbenchActor } from "../application/actors/workbench-actor.js";
import { JoiTaskComponent } from "../application/actors/components/joi-task-component.js";
import { GoalLivenessComponent } from "../application/actors/components/goal-liveness-component.js";
import { JoiAutomationComponent } from "../application/actors/components/joi-automation-component.js";
import { JoiWorkbenchComponent } from "../application/actors/components/joi-workbench-component.js";
import { JoiHarnessComponent } from "../application/actors/components/joi-harness-component.js";
import { JoiRhythmComponent } from "../application/actors/components/joi-rhythm-component.js";
import { WorkbenchAgentComponent } from "../application/actors/components/workbench-agent-component.js";
import { LocalDispatchCapacityController } from "../application/work/local-dispatch-capacity.js";
import { SqliteJoiTaskReader } from "../infrastructure/persistence/sqlite-joi-task-reader.js";
import { SqliteWorkbenchAttentionReconciler } from "../infrastructure/persistence/sqlite-workbench-attention-reconciler.js";
import { A2aGatewayService } from "../application/a2a/a2a-gateway-service.js";
import { AgentOnboardingService } from "../application/agents/agent-onboarding-service.js";
import { DelegationService } from "../application/agents/delegation-service.js";
import { InteractionService } from "../application/agents/interaction-service.js";
import { ContinuityService } from "../application/continuity/continuity-service.js";
import { EventService } from "../application/events/event-service.js";
import { LifeRuntimeService } from "../application/lives/life-runtime-service.js";
import { OutboxDispatcher } from "../application/operations/outbox-dispatcher.js";
import { createPartnerMemoryRefreshDispatcher } from "../application/partners/partner-memory-refresh-handler.js";
import { PARTNER_MEMORY_REFRESH_KIND } from "../application/ports/partner-memory.js";
import { HISTORICAL_MEMORY_KIND } from "../application/ports/historical-memory.js";
import { HistoricalMemoryService } from "../application/joi/historical-memory-service.js";
import { PiHistoricalMemoryOrganizer } from "../infrastructure/pi/pi-historical-memory-organizer.js";
import { MODEL_SOURCE_RECOVERY_KIND } from "../application/model-sources/model-source-recovery.js";
import { AlarmScheduler } from "../application/rhythm/alarm-scheduler.js";
import { ScheduleScheduler } from "../application/rhythm/schedule-scheduler.js";
import { BudgetService } from "../application/rhythm/budget-service.js";
import { IdleExplorationScheduler } from "../application/rhythm/idle-exploration-scheduler.js";
import { ExpressionDeliveryScheduler } from "../application/rhythm/expression-delivery-scheduler.js";
import { TodoScheduler } from "../application/rhythm/todo-scheduler.js";
import { ArtifactService } from "../infrastructure/artifacts/artifact-service.js";
import { A2aAgentDiscovery } from "../infrastructure/a2a/a2a-agent-discovery.js";
import { OutboundNetworkPolicy } from "../infrastructure/a2a/outbound-network-policy.js";
import { SdkA2aInvocationTransport } from "../infrastructure/a2a/sdk-a2a-invocation-transport.js";
import { SecureArtifactDownloader } from "../infrastructure/a2a/secure-artifact-downloader.js";
import { SqlitePartnerDispatchDelivery } from "../infrastructure/a2a/partner-dispatch-delivery-adapter.js";
import { InMemoryEventSignal } from "../infrastructure/runtime/in-memory-event-signal.js";
import { WorkspaceWorkVerifier } from "../infrastructure/workspace/workspace-work-verifier.js";
import { WorkAttachmentStager } from "../infrastructure/workspace/workspace-attachment-stager.js";
import type { CredentialVault } from "../application/ports/a2a-ports.js";
import type { RuntimeDatabase } from "../infrastructure/persistence/runtime-database.js";
import type { JoiBundle } from "./wire-joi.js";
import type { ModelSourceBundle } from "./wire-model-sources.js";
import type { PartnerBundle } from "./wire-partners.js";
import type { PersistenceBundle } from "./wire-persistence.js";
import type { WorkbenchBundle } from "./wire-workbenches.js";

export function wireRuntime(input: {
  localDispatchCapacity?: LocalDispatchCapacityController;
  clock: Clock;
  database: RuntimeDatabase;
  diagnostics: RuntimeDiagnostics;
  ids: IdGenerator;
  joiStack: JoiBundle;
  modelSourceStack: ModelSourceBundle;
  partnerStack: PartnerBundle;
  persistence: PersistenceBundle;
  publisher: SsePublisher;
  userDataDirectory: string;
  vault: CredentialVault;
  exporterFactory: (jobs: SqliteResultExports) => { handle(id: string): Promise<void>; open(id: string, reveal: boolean): Promise<void> };
  workbenchStack: WorkbenchBundle;
}) {
  const { clock, database, diagnostics, ids, joiStack, modelSourceStack, partnerStack, persistence, publisher, userDataDirectory, vault, workbenchStack } = input;
  const artifactsDirectory = path.join(userDataDirectory, "artifacts");
  const policy = new OutboundNetworkPolicy({
    resolve: async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((record) => record.address),
  });
  const artifactStorage = new ArtifactService({ rootDirectory: artifactsDirectory, store: database.store });
  const agentOnboarding = new AgentOnboardingService({
    clock,
    discovery: new A2aAgentDiscovery({ policy }),
    ids,
    store: database.store,
    vault,
  });
  const a2aGateway = new A2aGatewayService({
    artifactDownloader: new SecureArtifactDownloader({ policy, rootDirectory: artifactsDirectory }),
    clock,
    diagnostics,
    ids,
    store: database.store,
    transport: new SdkA2aInvocationTransport({ policy, usage: modelSourceStack.statistics }),
    vault,
  });
  const events = new EventService({ clock, ids, publisher, signal: new InMemoryEventSignal(), store: database.store });
  const lifeRuntime = new LifeRuntimeService({ clock, events, store: database.store });
  const notifyJoi = (workbenchId: string, type: string): void => {
    const signalId = ids.next("runtime_signal");
    void persistence.joiInboxRepository.enqueueSystemSignal({ workbenchId, signalId, type })
      .catch(() => process.stderr.write("A runtime signal remains available for recovery.\n"));
  };
  const legacyRunControl = {
    emergencyStop: (workbenchId: string): void => { void lifeRuntime.emergencyStop(workbenchId); },
    notify: (workbenchId: string): void => notifyJoi(workbenchId, "legacy.user_requested"),
  };
  const delegations = new DelegationService({
    artifacts: artifactStorage,
    clock,
    events,
    gateway: a2aGateway,
    notify: (workbenchId) => notifyJoi(workbenchId, "partner.delegation_changed"),
    store: database.store,
  });
  const interactions = new InteractionService({
    events,
    gateway: a2aGateway,
    notify: (workbenchId) => notifyJoi(workbenchId, "partner.interaction_changed"),
    store: database.store,
  });
  const budgets = new BudgetService({
    clock,
    events,
    notify: (workbenchId) => notifyJoi(workbenchId, "budget.changed"),
    store: database.store,
  });
  const idleExploration = new IdleExplorationScheduler({
    clock,
    events,
    notify: (workbenchId) => notifyJoi(workbenchId, "idle.exploration_due"),
    store: database.store,
  });
  const alarmScheduler = new AlarmScheduler({ clock, ids, notify: (workbenchId) => notifyJoi(workbenchId, "schedule.alarm_due"), publisher, store: database.store });
  const scheduleScheduler = new ScheduleScheduler({ clock, ids, notify: (workbenchId) => notifyJoi(workbenchId, "schedule.rhythm_due"), publisher, store: database.store });
  const todoScheduler = new TodoScheduler({ clock, ids, notify: (workbenchId) => notifyJoi(workbenchId, "todo.due"), publisher, store: database.store });
  const expressionDelivery = new ExpressionDeliveryScheduler({ clock, publisher, store: database.store });
  const partnerDispatchDelivery = new SqlitePartnerDispatchDelivery({
    runDirectories: persistence.runDirectories,
    agentConversations: persistence.workbenchAgentRepository,
    attachmentStager: new WorkAttachmentStager({ attachments: joiStack.joiAttachmentStorage, database, taskDirectory: path.join(userDataDirectory, "task-inputs") }),
    evidenceDirectory: path.join(userDataDirectory, "task-inputs"),
    clarifications: persistence.joiInboxRepository,
    clock,
    contextAssembler: workbenchStack.workbenchContextAssembler,
    contexts: persistence.workbenchContextRepository,
    database,
    diagnostics,
    gateway: a2aGateway,
    instances: partnerStack.partnerInstances,
    leases: persistence.workspaceLeases,
    partners: persistence.partnerRegistryRepository,
    results: persistence.workResultRepository,
    verifier: new WorkspaceWorkVerifier({ contexts: persistence.workbenchContextRepository }),
  });
  const localDispatchCapacity = input.localDispatchCapacity ?? new LocalDispatchCapacityController();
  const actorTree = new ActorTree({
    clock,
    yieldToHost: () => new Promise(resolve => setImmediate(resolve)),
    diagnostics,
    roots: [new JoiActor({
      workbenchComponent: new JoiWorkbenchComponent({ workbenches: persistence.workbenches }),
      components: [
        new EvolutionComponent(joiStack.evolution),
        new JoiAutomationComponent({ store: persistence.automationStore }),
        new GoalLivenessComponent({ store: persistence.goalLiveness,
          gate: joiStack.leaderSources }),
        new JoiTaskComponent({
          driver: { handle: (inputId, signal) => inputId.startsWith("evolution:") ? joiStack.evolution.handle(inputId, signal) : joiStack.joiCoordinator.handle(inputId, signal) },
          gate: joiStack.leaderSources,
          evolutionGate: modelSourceStack.reasoningSources,
          inbox: new SqliteJoiTaskReader({
            reconcileFinalizations: () => persistence.joiInboxRepository.reconcileFinalizations(),
            background: joiStack.evolution,
            database,
            failTurn: (inputId, turnId) => persistence.joiInboxRepository.failTurn(inputId, turnId),
            recoverInterruptedGoalReviews: () => persistence.joiInboxRepository.recoverInterruptedGoalReviews(),
            park: async (inputId, failure) => {
              if (inputId.startsWith("evolution:")) joiStack.evolution.park(inputId);
              else await persistence.joiInboxRepository.park(inputId, failure);
            },
          }),
        }),
        new JoiHarnessComponent({
          reviewEnabled: true,
          scan: persistence.joiHarnessRepository,
          writer: persistence.joiHarnessRepository,
        }),
        new JoiRhythmComponent({
          services: [
            { name: "alarm", tick: () => alarmScheduler.tick() },
            { name: "schedule", tick: () => scheduleScheduler.tick() },
            { name: "todo", tick: () => todoScheduler.tick() },
            { name: "expression", tick: () => expressionDelivery.tick() },
            { name: "budgets", tick: () => budgets.tick() },
            { name: "idle-exploration", tick: () => idleExploration.tick() },
          ],
        }),
      ],
      createChild: (workbenchId) => {
        const agentComponent = new WorkbenchAgentComponent({
          attention: new SqliteWorkbenchAttentionReconciler(database),
          workbenchId,
          dispatch: {
            claims: persistence.dispatchClaims,
            capacity: localDispatchCapacity,
            delivery: partnerDispatchDelivery,
            leases: persistence.workspaceLeases,
            outbox: database.store,
            owner: `agent_${workbenchId}_${String(process.pid)}`,
            workCanceled: (workId) => workbenchStack.workRepository.isGoalCanceled(workId),
          },
          instances: partnerStack.partnerInstances,
          memory: partnerStack.partnerMemory,
          scan: persistence.workbenchAgentScan,
          synthesis: persistence.joiInboxRepository,
        });
        return new WorkbenchActor({
          workbenchId,
          children: () => agentComponent.agentActors,
          components: [agentComponent],
        });
      },
    })],
  });
  const exportJobs = new SqliteResultExports(database);
  const exporter = input.exporterFactory(exportJobs);
  const resultExports = new ResultExportService({
    find: input => exportJobs.find(input),
    read: async ({ goalId, resultId, replyRequestId, mailOwner, mailId }) => {
      if (mailId !== undefined) return exportJobs.readMail(mailOwner, mailId);
      if (replyRequestId !== undefined) {
        const body = exportJobs.readReply(replyRequestId);
        return body === null ? null : { title: "Joi", body };
      }
      if (resultId !== undefined) {
        const snapshot = await workbenchStack.joiHomeFeed.getGoalResult(goalId, resultId);
        if (snapshot === null) return null;
        const goal = await workbenchStack.joiHomeFeed.loadGoalDetail(goalId);
        return goal === null ? null : { title: goal.fullTitle, body: snapshot.body };
      }
      const goal = (await workbenchStack.joiHomeFeed.load()).goals.find(g => g.goalId === goalId);
      return goal ? { title: goal.title, body: goal.completionSummary ?? '' } : null;
    },
    digest: body => Promise.resolve(createHash('sha256').update(body).digest('hex')),
    create: input => exportJobs.create(input), get: id => exportJobs.get(id), open: (id, reveal) => exporter.open(id, reveal),
  });
  const outboxDispatcher = new OutboxDispatcher({
    clock,
    diagnostics,
    // evolution.model rows are audit-only outbox records written by the evolution store; the
    // bounded model call itself runs inside EvolutionService, so the dispatcher must never claim them.
    excludeKinds: ["partner.dispatch", "partner.continue", "evolution.model", "conversation.turn", "conversation.git", "conversation.subagent", PARTNER_MEMORY_REFRESH_KIND, HISTORICAL_MEMORY_KIND, MODEL_SOURCE_RECOVERY_KIND],
    handlers: {
      "result.export": record => exporter.handle(String(record.payload.exportId)),
      "a2a.send": async (record) => {
        const invocationId = record.payload.invocationId;
        if (typeof invocationId !== "string") throw new Error("A2A outbox record is missing invocationId.");
        const { invocation } = await a2aGateway.recover(invocationId);
        if (invocation.status === "WAITING_RETRY" || invocation.status === "SENT_NO_ACCEPT") {
          emitRuntimeDiagnostic(diagnostics, "joi.a2a.recover_not_ready", {
            invocationId,
            status: invocation.status,
          });
          throw new Error("A2A invocation is waiting for retry.");
        }
      },
      "delegation.send": async (record) => {
        const delegationId = record.payload.delegationId;
        if (typeof delegationId !== "string") throw new Error("Delegation outbox record is missing delegationId.");
        await delegations.dispatch(delegationId);
      },
      "interaction.answer": async (record) => {
        const interactionId = record.payload.interactionId;
        const answer = record.payload.answer;
        if (typeof interactionId !== "string" || typeof answer !== "string") throw new Error("Interaction outbox record is invalid.");
        await interactions.answer(interactionId, answer);
      },
      "workbench.workspace.provision": (record) => persistence.workbenchWorkspaceProvisioner.handle(record),
      "partner.cancel": async (record) => {
        const actionId = record.payload.actionId;
        if (typeof actionId !== "string") throw new Error("partner_cancel_payload_invalid");
        const invocation = database.transaction((connection) => connection.prepare(
          "SELECT invocation_id FROM invocations WHERE message_id = ?",
        ).get(actionId)) as { invocation_id?: unknown } | undefined;
        if (typeof invocation?.invocation_id === "string") await a2aGateway.cancel(invocation.invocation_id);
      },
    },
    onError: () => process.stderr.write("An outbox delivery will be retried.\n"),
    owner: `outbox_${String(process.pid)}`,
    store: database.store,
  });
  const modelRecoveryDispatcher = new OutboxDispatcher({ clock, store: database.store, diagnostics,
    owner: `model_recovery_${String(process.pid)}`, includeKinds: [MODEL_SOURCE_RECOVERY_KIND],
    handlers: { [MODEL_SOURCE_RECOVERY_KIND]: record => modelSourceStack.recovery.handle(record) },
    onBackgroundError: () => process.stderr.write("A model source recovery remains queued for retry.\n"),
  });
  const historicalMemory = new HistoricalMemoryService(persistence.historicalMemory,new PiHistoricalMemoryOrganizer({
    nativeSessions: partnerStack.nativeSessions,resolver: modelSourceStack.configuredModelResolver,
    sources: modelSourceStack.reasoningSources,usage: modelSourceStack.statistics,
  }),diagnostics);
  const memoryRefreshDispatcher = createPartnerMemoryRefreshDispatcher({ clock, store: database.store, diagnostics,
    historical: record => historicalMemory.handle(record),
    memory: partnerStack.partnerMemory, owner: `memory_outbox_${String(process.pid)}`,
    canStart: () => database.transaction(connection => connection.prepare(`SELECT 1 AS busy WHERE
      EXISTS (SELECT 1 FROM joi_turns WHERE status='RUNNING') OR EXISTS (
        SELECT 1 FROM joi_inbox_messages i WHERE i.status='PENDING' AND i.dismissed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM joi_inbox_messages goal WHERE goal.input_id=COALESCE(i.goal_input_id,i.input_id) AND goal.canceled_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM joi_goal_execution_gates gate WHERE gate.goal_input_id=COALESCE(i.goal_input_id,i.input_id)
            AND (gate.status='WAITING_INPUT' OR (gate.status='REVIEWING' AND gate.resume_input_id<>i.input_id)))
      )`).get()) === undefined,
    onBackgroundError: () => process.stderr.write("A background memory refresh will be retried.\n"),
  });
  return {
    exportJobs,
    a2aGateway,
    actorTree,
    agentOnboarding,
    artifactStorage,
    budgets,
    continuity: new ContinuityService({ clock, publisher, store: database.store }),
    delegations,
    drain: async () => {
      historicalMemory.stop();
      await partnerStack.stopPiUsageReconciliation();
      modelSourceStack.recovery.stop();
      try { await modelRecoveryDispatcher.close(); }
      catch { process.stderr.write("A model source recovery remains queued for retry.\n"); }
      try { await memoryRefreshDispatcher.close(); }
      catch { process.stderr.write("A background memory refresh remains queued for retry.\n"); }
      for (let batch = 0; batch < 10; batch += 1) {
        if (await outboxDispatcher.dispatchOnce(100) === 0) break;
      }
      await actorTree.tick(clock.now());
    },
    events,
    interactions,
    legacyRunControl,
    lifeRuntime,
    outboxDispatcher,
    memoryRefreshDispatcher,
    stopHistoricalMemory: () => historicalMemory.stop(),
    modelRecoveryDispatcher,
    resultExports,
  };
}

export type RuntimeBundle = ReturnType<typeof wireRuntime>;
