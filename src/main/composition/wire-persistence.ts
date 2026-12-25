import type { CredentialVault } from "../application/ports/a2a-ports.js";
import type { JoiAttachmentService } from "../infrastructure/artifacts/joi-attachment-service.js";
import { SqliteFeishu } from "../infrastructure/persistence/sqlite-feishu.js";
import { SqliteLetters } from "../infrastructure/persistence/sqlite-letters.js";
import { SqliteLetterOutbox } from "../infrastructure/persistence/sqlite-letter-outbox.js";
import { SqliteJoiLeaderStore } from "../infrastructure/persistence/sqlite-joi-leader-store.js";
import type { Clock } from "../application/ports/runtime-store.js";
import { SqliteConversationStore } from "../infrastructure/persistence/sqlite-conversation-store.js";
import { SqliteGitCommandStore } from "../infrastructure/persistence/sqlite-git-command-store.js";
import { SqliteUsageStore } from "../infrastructure/persistence/sqlite-usage-store.js";
import { SqliteUserQuestionStore } from "../infrastructure/persistence/sqlite-user-question-store.js";
import { WorkRunDirectoryProvisioner } from "../infrastructure/persistence/work-run-directory-provisioner.js";
import { LegacyLifeStoreAdapter } from "../infrastructure/persistence/legacy-life-store-adapter.js";
import { SqliteDispatchPolicyGate } from "../infrastructure/persistence/sqlite-dispatch-policy-gate.js";
import { SqliteJoiHarnessRepository } from "../infrastructure/persistence/sqlite-joi-harness-repository.js";
import { SqliteJoiHomeFeedRepository } from "../infrastructure/persistence/sqlite-joi-home-feed-repository.js";
import { SqliteWorkMessageOutbox } from "../infrastructure/persistence/sqlite-work-message-outbox.js";
import { SqliteJoiInboxRepository } from "../infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqliteGoalLivenessStore } from "../infrastructure/persistence/sqlite-goal-liveness-store.js";
import type { GoalInspectionCapacityReader } from "../application/ports/goal-liveness.js";
import { SqliteGoalRequirementsRepository } from "../infrastructure/persistence/sqlite-goal-requirements-repository.js";
import { SqliteAutomationStore } from "../infrastructure/persistence/sqlite-automation-store.js";
import { SqliteModelSourceRepository } from "../infrastructure/persistence/sqlite-model-source-repository.js";
import { SqlitePartnerInstanceMessageStore } from "../infrastructure/persistence/sqlite-partner-instance-message-store.js";
import { SqlitePartnerInstanceRepository } from "../infrastructure/persistence/sqlite-partner-instance-repository.js";
import { SqlitePartnerKnowledgeStore } from "../infrastructure/persistence/sqlite-partner-knowledge-store.js";
import { SqliteConversationSubagentStore } from "../infrastructure/persistence/sqlite-conversation-subagent-store.js";
import { SqlitePartnerPromptStore } from "../infrastructure/persistence/sqlite-partner-prompt-store.js";
import { SqlitePartnerRegistryRepository } from "../infrastructure/persistence/sqlite-partner-registry-repository.js";
import { SqlitePartnerWorkMemoryStore } from "../infrastructure/persistence/sqlite-partner-work-memory-store.js";
import { SqlitePiCredentialRepository } from "../infrastructure/persistence/sqlite-pi-credential-repository.js";
import { SqlitePiReasoningSessionStore } from "../infrastructure/persistence/sqlite-pi-reasoning-session-store.js";
import { SqliteWorkbenchAgentRepository } from "../infrastructure/persistence/sqlite-workbench-agent-repository.js";
import { SqliteWorkbenchAgentScan } from "../infrastructure/persistence/sqlite-workbench-agent-scan.js";
import { SqliteWorkbenchChangeRepository } from "../infrastructure/persistence/sqlite-workbench-change-repository.js";
import { SqliteWorkbenchContextRepository } from "../infrastructure/persistence/sqlite-workbench-context-repository.js";
import { SqliteWorkbenchManagementRepository } from "../infrastructure/persistence/sqlite-workbench-management-repository.js";
import { SqliteWorkbenchWorkspaceRepository } from "../infrastructure/persistence/sqlite-workbench-workspace-repository.js";
import { SqliteWorkPlanRepository } from "../infrastructure/persistence/sqlite-work-plan-repository.js";
import { SqliteWorkResultRepository } from "../infrastructure/persistence/sqlite-work-result-repository.js";
import { SqliteGoalEvidenceRepository } from "../infrastructure/persistence/sqlite-goal-evidence-repository.js";
import { SqliteHistoricalMemoryStore } from "../infrastructure/persistence/sqlite-historical-memory-store.js";
import { SqliteWorkspaceLeaseManager } from "../infrastructure/persistence/sqlite-workspace-lease-manager.js";
import { WorkbenchWorkspaceProvisioner } from "../infrastructure/persistence/workbench-workspace-provisioner.js";
import { SqlitePartnerDispatchClaims } from "../infrastructure/a2a/partner-dispatch-delivery-adapter.js";
import type { RuntimeDatabase } from "../infrastructure/persistence/runtime-database.js";
import type { JoiHomeFeedRepository } from "../application/ports/joi-home-feed.js";

export function wireLetterPersistence(
  database: RuntimeDatabase,
  clock: Clock,
  vault: CredentialVault,
  attachments: JoiAttachmentService,
) {
  const writers = new SqliteLetters(database, clock, vault, attachments);
  return {
    writers,
    letterOutbox: new SqliteLetterOutbox(database, vault, writers),
    botStore: new SqliteFeishu(database, clock, writers),
  };
}

/**
 * Constructs every SQLite-backed repository and store. The composition root
 * never instantiates persistence classes directly (composition contract test).
 */
export function wirePersistence(input: {
  capacity?: GoalInspectionCapacityReader;
  clock: Clock;
  database: RuntimeDatabase;
  pid: string;
  userDataDirectory: string;
  homeFeedRepository?: JoiHomeFeedRepository;
}) {
  const { clock, database, pid, userDataDirectory } = input;
  return {
    workMessageOutbox:new SqliteWorkMessageOutbox(database,clock),
    leader: new SqliteJoiLeaderStore(database,clock),
    conversationSubagents: new SqliteConversationSubagentStore(database),
    conversations: new SqliteConversationStore(database),
    gitCommands: new SqliteGitCommandStore(database),
    usageStore: new SqliteUsageStore(database, () => clock.now().toISOString()),
    userQuestionStore: new SqliteUserQuestionStore(database),
    runDirectories: new WorkRunDirectoryProvisioner({ database,clock,userDataDirectory }),
    automationStore: new SqliteAutomationStore(database),
    dispatchClaims: new SqlitePartnerDispatchClaims(database),
    goalLiveness: new SqliteGoalLivenessStore(database,input.capacity),
    joiHarnessRepository: new SqliteJoiHarnessRepository(database),
    joiHomeFeedRepository: input.homeFeedRepository ?? new SqliteJoiHomeFeedRepository(database),
    joiInboxRepository: new SqliteJoiInboxRepository(database, clock,input.capacity),
    goalRequirements: new SqliteGoalRequirementsRepository(database),
    goalEvidence: new SqliteGoalEvidenceRepository(database),
    historicalMemory: new SqliteHistoricalMemoryStore(database),
    modelSourceRepository: new SqliteModelSourceRepository(database),
    partnerInstanceMessageStore: new SqlitePartnerInstanceMessageStore(database),
    partnerInstanceRepository: new SqlitePartnerInstanceRepository(database),
    partnerKnowledgeStore: new SqlitePartnerKnowledgeStore(database),
    partnerPromptStore: new SqlitePartnerPromptStore(database),
    partnerRegistryRepository: new SqlitePartnerRegistryRepository(database),
    partnerWorkMemoryStore: new SqlitePartnerWorkMemoryStore(database),
    piCredentialRepository: new SqlitePiCredentialRepository(database),
    piReasoningSessionStore: new SqlitePiReasoningSessionStore(database),
    policyGate: new SqliteDispatchPolicyGate({ clock, database }),
    workbenchAgentRepository: new SqliteWorkbenchAgentRepository(database),
    workbenchAgentScan: new SqliteWorkbenchAgentScan(database),
    workbenchChangeRepository: new SqliteWorkbenchChangeRepository(database),
    workbenchContextRepository: new SqliteWorkbenchContextRepository(database),
    workbenchManagementRepository: new SqliteWorkbenchManagementRepository(database),
    workbenchWorkspaceProvisioner: new WorkbenchWorkspaceProvisioner({ database, userDataDirectory }),
    workbenchWorkspaceRepository: new SqliteWorkbenchWorkspaceRepository(database),
    workbenches: new LegacyLifeStoreAdapter(database),
    workPlanRepository: new SqliteWorkPlanRepository(database),
    workResultRepository: new SqliteWorkResultRepository(database),
    // Short TTL + per-tick heartbeat renewal (agent-dispatch-component): a live process
    // never expires, a dead process's lease is swept within five minutes.
    workspaceLeases: new SqliteWorkspaceLeaseManager({ clock, database, leaseMilliseconds: 5 * 60_000, owner: `partner_${pid}` }),
  };
}

export type PersistenceBundle = ReturnType<typeof wirePersistence>;
