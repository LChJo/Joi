import { resolveGroupDirectory } from "../infrastructure/workspace/group-directory.js";
import { SqliteMailbox } from "../infrastructure/persistence/sqlite-mailbox.js";
import { MailboxService } from "../application/joi/mailbox-service.js";
import { PiDesktopChat } from "../infrastructure/pi/pi-desktop-chat.js";
import { SqliteDesktopChat } from "../infrastructure/persistence/sqlite-desktop-chat.js";
import { DesktopChatService } from "../application/joi/desktop-chat-service.js";
import { joiLeaderInspectionOnly } from "../domain/work/joi-tool-policy.js";
import { createJoiLeaderTools } from "../infrastructure/pi/joi-leader-tools.js";
import path from "node:path";
import { MethodLearningService } from "../application/evolution/method-learning-service.js";
import { SqliteMethodLearningStore } from "../infrastructure/persistence/sqlite-method-learning-store.js";
import { EvolutionDryRun } from "../application/evolution/evolution-dry-run.js";
import { SqliteEvolutionStore } from "../infrastructure/persistence/sqlite-evolution-store.js";
import { PiEvolutionModel } from "../infrastructure/pi/pi-evolution-model.js";
import { ReasoningSourceSelector } from "../application/model-sources/reasoning-source-selector.js";
import type { SystemSettingsPort } from "../application/ports/system-settings.js";
import { JoiSkillRuntime } from "../infrastructure/pi/joi-skill-runtime.js";

import type { Clock, IdGenerator } from "../application/ports/runtime-store.js";
import type { RuntimeDiagnostics } from "../application/ports/runtime-diagnostics.js";
import { JoiInboxService } from "../application/joi/joi-inbox-service.js";
import { AutomationService } from "../application/automation/automation-service.js";
import { JoiCoordinator } from "../application/joi/joi-coordinator.js";
import { JoiTurnProgress } from "../application/joi/joi-turn-progress.js";
import { ConfiguredPiReasoningRuntime } from "../infrastructure/pi/configured-pi-reasoning-runtime.js";
import { PiWorkbenchRoutingRuntime } from "../infrastructure/pi/pi-workbench-routing-runtime.js";
import { PiReasoningFailureClassifier } from "../infrastructure/pi/pi-reasoning-failure-classifier.js";
import { JoiAttachmentService } from "../infrastructure/artifacts/joi-attachment-service.js";
import type { BitmapTranscodeInput, BitmapTranscodeResult } from "../infrastructure/artifacts/bitmap-transcoder.js";
import {
  createJoiReasoningTools,
  goalFromInputIdPrefix,
  selectJoiReasoningToolsForInput,
} from "../infrastructure/pi/joi-reasoning-tools.js";
import type { ModelSourceBundle } from "./wire-model-sources.js";
import type { PartnerBundle } from "./wire-partners.js";
import type { PersistenceBundle } from "./wire-persistence.js";
import type { WorkbenchBundle } from "./wire-workbenches.js";
import type { RuntimeDatabase } from "../infrastructure/persistence/runtime-database.js";

export function wireJoi(input: {
  clock: Clock;
  database: RuntimeDatabase;
  directoryPicker: () => Promise<string | null>;
  transcodeBitmap: (input: BitmapTranscodeInput) => Promise<BitmapTranscodeResult | undefined>;
  diagnostics: RuntimeDiagnostics;
  ids: IdGenerator;
  modelSourceStack: ModelSourceBundle;
  partnerStack: PartnerBundle;
  persistence: PersistenceBundle;
  userDataDirectory: string;
  settings: SystemSettingsPort;
  workbenchStack: WorkbenchBundle;
}) {
  const { clock, database, diagnostics, directoryPicker, ids, modelSourceStack, partnerStack, persistence, userDataDirectory, workbenchStack } = input;
  const methodLearningStore = new SqliteMethodLearningStore(database);
  const evolution = new MethodLearningService({ store: methodLearningStore, legacyStore: new SqliteEvolutionStore(database), diagnostics,
    // Read-only selection: freshness probes would spend unreserved calls outside evolution's outbox.
    model: new PiEvolutionModel({ resolver: modelSourceStack.configuredModelResolver,
      sources: new ReasoningSourceSelector(persistence.modelSourceRepository, { diagnostics }),
      usage: modelSourceStack.statistics }),
    now: () => clock.now().toISOString(), id: () => ids.next("evolution") });
  // Shares the clock and id source with the real service but none of its dependencies: a dry run
  // builds its own stand-in model and in-memory store, so it can never reach a provider or this database.
  const evolutionDryRun = new EvolutionDryRun({ now: () => clock.now().toISOString(), id: () => ids.next("evolution-dry-run") });
  const joiInbox = new JoiInboxService({
    clock,
    diagnostics,
    ids,
    partners: partnerStack.partners,
    repository: persistence.joiInboxRepository,
    workMessages:partnerStack.workMessages,
  });
  const automation = new AutomationService({
    clock,
    ids,
    partners: partnerStack.partners,
    store: persistence.automationStore,
    workbenches: persistence.workbenches,
    workspaces: persistence.workbenchWorkspaceRepository,
  });
  // Constructed before the reasoning runtime and coordinator: both consume it (TDZ otherwise).
  const joiAttachmentStorage = new JoiAttachmentService({
    clock,
    database,
    ids,
    rootDirectory: path.join(userDataDirectory, "artifacts"),
    transcodeBitmap: input.transcodeBitmap,
  });
  const preferences = () => input.settings.joiPreferences?.() ?? input.settings.get();
  const joiReasoning = new ConfiguredPiReasoningRuntime({
    recordEvidenceContext: (turnId, toolCallIds) => methodLearningStore.recordEvidenceContext(turnId,toolCallIds),
    memory: persistence.historicalMemory,
    nativeSessions: partnerStack.nativeSessions,
    diagnostics,
    usage: modelSourceStack.statistics,
    skills: new JoiSkillRuntime({ catalog: partnerStack.partnerSkillCatalog, settings: { get: preferences } }),
    resolver: modelSourceStack.configuredModelResolver,
    sessionStore: persistence.piReasoningSessionStore,
    tools: (turn) => selectJoiReasoningToolsForInput(createJoiReasoningTools({
      assertTurnActive: name => persistence.joiInboxRepository.assertTurnActive(turn.turnId,name==='turn_complete' ? "COMPLETION" : "ACTIVE"),
      automation,
      workbenchChanges: workbenchStack.workbenchChanges,
      workbenchId: turn.workbenchId,
      workbenchWorkspaces: workbenchStack.workbenchWorkspaces,
      directoryPicker,
      workbenches: persistence.workbenches,
      ...(turn.attachmentIds === undefined ? {} : { attachmentIds: turn.attachmentIds }),
      attachments: joiAttachmentStorage,
      clarifications: persistence.joiInboxRepository,
      diagnostics,
      recordEvidenceRead: (receipt) => methodLearningStore.recordEvidenceRead(receipt),
      goalInputId: turn.goalInputId ?? goalFromInputIdPrefix(turn.inputId),
      requirements: persistence.goalRequirements,
      ...(turn.presentedRequirements === undefined ? {} : { presentedRequirements: turn.presentedRequirements }),
      ...(turn.repeatSource === undefined ? {} : { repeatSource: turn.repeatSource }),
      inspection: persistence.goalLiveness,
      ...(turn.inputId.startsWith("joi_stability:blocked-next-step:") && turn.prompt.includes("[joi blocked-next-step] The planned SYNTHESIS has no runnable input or live owner. reasonCode=goal_synthesis_coverage_incomplete;")
        ? {legacyCoverageRecovery:true}:{}),
      harness: persistence.joiHarnessRepository,
      inputId: turn.inputId,
      instances: partnerStack.partnerInstances,
      memory: { digest: async (workbenchId,partnerId) => {
        const digest = await partnerStack.partnerMemory.digest(workbenchId,partnerId);
        return { successRate: digest.successRate,last3: [] };
      } },
      models: modelSourceStack.modelSources,
      partners: partnerStack.partners,
      results: workbenchStack.workResults,
      skills: partnerStack.partnerSkillCatalog,
      turnId: turn.turnId,
      work: workbenchStack.work,
    }), turn.inputId),
    prepareTools: (turn, environmentKeys) => createJoiLeaderTools(persistence.leader,{
      workbenchId:turn.workbenchId,goalId:turn.goalInputId ?? turn.inputId,turnId:turn.turnId,
    }, joiLeaderInspectionOnly(turn.inputId),environmentKeys),
  });
  const leaderSources = modelSourceStack.leaderSources(async () => (await preferences()).joiModelSources ?? []);
  const desktopStore=new SqliteDesktopChat(database);
  const desktopModel = new PiDesktopChat({ sources: leaderSources, resolver: modelSourceStack.configuredModelResolver, usage: modelSourceStack.statistics });
  const mailbox = new MailboxService({ clock, ids, inbox: joiInbox, store: new SqliteMailbox(database), planner: desktopModel, attachments: joiAttachmentStorage });
  const desktopChat = new DesktopChatService({
    resolveDirectory: resolveGroupDirectory,
    clock, ids, inbox: joiInbox, partners: partnerStack.partners, store: desktopStore, attachments:joiAttachmentStorage,
    model: desktopModel,
  });
  const joiTurnProgress = new JoiTurnProgress(clock, ids => desktopStore.visibleProgressGoals(ids));
  const joiCoordinator = new JoiCoordinator({
    progress: joiTurnProgress,
    groupContext:(wb,goal)=>desktopStore.context(wb,goal),
    leaderContext:(wb,goal)=>persistence.leader.context(wb,goal),
    requirements: persistence.goalRequirements,
    evolution,
    automation,
    attachments: joiAttachmentStorage,
    clock,
    diagnostics,
    failureClassifier: new PiReasoningFailureClassifier(),
    ids,
    router: new PiWorkbenchRoutingRuntime({
      usage: modelSourceStack.statistics,
      resolver: modelSourceStack.configuredModelResolver,
      sources: leaderSources,
    }),
    runtime: joiReasoning,
    sources: leaderSources,
    store: persistence.joiInboxRepository,
    work: workbenchStack.work,
    workbenchRegistry: workbenchStack.workbenchRegistry,
    workbenches: persistence.workbenches,
    workspaces: workbenchStack.workbenchWorkspaces,
  });
  return { automation, desktopChat, mailbox, evolution, evolutionDryRun, leaderSources, joiAttachmentStorage, joiCoordinator, joiInbox, joiReasoning, joiTurnProgress };
}

export type JoiBundle = ReturnType<typeof wireJoi>;
