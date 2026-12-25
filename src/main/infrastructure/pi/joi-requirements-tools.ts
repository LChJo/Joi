import { joiToolCapability, type JoiInternalToolName } from "../../domain/work/joi-tool-policy.js";
import { RequirementSourceError, requiresWorkBackedAcceptance, type GoalRequirements, type RequirementSource, type RequirementsUpdate } from "../../domain/work/goal-requirements.js";
import type { AgentTool } from "@joi-pi/pi-agent-core";
import { Type } from "typebox";
import { } from "@joi-pi/pi-ai";
import type { GoalRepeatSource, GoalRequirementsRepository, PresentedRequirements } from "../../application/ports/goal-requirements.js";
import type { WorkOrchestrationService } from "../../application/work/work-orchestration-service.js";
import type { WorkExecutionNeed } from "../../domain/work/work-execution-needs.js";
import type { GoalWorkListQuery } from "../../application/ports/work-orchestration.js";
import { DomainError } from "../../domain/errors.js";
import { requiresResourceWaitCancellationIntent } from "../../domain/work/workspace-write-scheduling.js";

function projectContract(contract: GoalRequirements | null) {
  if (contract === null) return null;
  return { goalInputId: contract.goalInputId, workbenchId: contract.workbenchId, revision: contract.revision, sourceRevision: contract.sourceRevision,
    processedSourceRevision: contract.processedSourceRevision, status: contract.status, requirementCount: contract.requirements.length,
    ...(contract.latestRoutineSourceRevision === undefined ? {} : { latestRoutineSourceRevision: contract.latestRoutineSourceRevision }),
    ...(contract.nextUnreadSource === undefined ? {} : { nextUnreadSource: contract.nextUnreadSource }) };
}

function result(value: unknown, terminate = false) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {}, ...(terminate ? { terminate: true } : {}) };
}

const requirementUpdateDescription = [
  "For one straightforward outcome, a single sourced DELIVERABLE can express both objective and acceptance. Do not duplicate it as an OBJECTIVE or add inferred procedure, report sections or optional details. Preserve distinct user requirements, constraints and review authority.",
  "When the user requires delivery to a named external destination, record it as a separate mandatory DELIVERABLE with deliveryTarget copied from the request. Assign Work to confirm the actual destination and return its receipt. Keep conditional actions conditional.",
  "Merge effective user requirements after reading every new input page. Start from the current objective and final deliverable, not a ledger of decisions. A clear user narrowing such as only this platform, defer the rest, or accept this limitation can replace or retire affected requirements; use the existing ids and cite the new explicit correction in the same update instead of adding a contradictory requirement. Keep genuinely unmentioned requirements. Replacement/retirement requires a new explicit user correction cited by sourceRevision and an exact quote (preferred) or UTF-16 start/end offsets.",
  "Mark explicitUserCorrection=true only for a clear user correction; checkpoint requirements from long sources page by page. Split durable rules from corrections limited to a named edition, draft or occurrence.",
  "Use lifetime=EXECUTION only when the cited input explicitly limits the requirement to the occurrence or recovery in which it was given; omit it for durable, future-directed or ambiguous scope.",
  "For each new mandatory requirement classify acceptanceReview from that same trusted source: SYNTHESIS when Joi may assess the evidence, INDEPENDENT_REVIEW only when a distinct reviewer is explicitly required, USER_APPROVAL only when the user explicitly reserves personal approval of the delivered result. Consent to a plan, permission to execute, a direction to release after tests pass, acceptance of a limitation, and a scope decision do not themselves reserve final approval. Leave genuinely ambiguous authority unspecified. Reconcile an existing approval requirement when a new explicit user correction changes the acceptance authority or removes its scope; otherwise preserve it. Your own preference for more review is not a user requirement.",
  "For an older requirement accidentally stored as durable, expiredExecutionRepairs may remove it only if a newer scheduled occurrence exists and you have reread its entire exact original source span in this Turn (all pages it crosses) and confirmed the entire requirement was explicitly limited to the ended occurrence.",
  "Prior Turn read receipts are not sufficient. Set explicitOccurrenceScope=true; never repair based on age or a model's prior interpretation alone. Cover the stated outcome, all mandatory constraints and preferences; do not turn your own verification methods or quality thresholds into mandatory requirements.",
  "Classify each reply by meaning in the current goal. Handle one-off questions, status checks, resume nudges and individual task choices in this turn or its assigned Work; omit them from durable upserts and history.",
  "After the named operation completes, what still changes final acceptance, continuing permissions or future conduct? Only upsert that part with goalImpact. A final issue table is FINAL_ACCEPTANCE even if delivered once.",
  "A batch state transition, conditional close, explanation or correction of a branch fact belongs to its Work or direct reply. Time needed, multiple turns and an output from an intermediate Work do not establish goal impact. Split a standing manual-only permission from a batch exception.",
  "Register delegatedActions in this update. Pass the resolved spans as replyActionSources when dispatching or refreshing the owning Work. Include the authorized targets, conditions and read-back in its instructions.",
  "When the user accepts a pending proposal to have a partner inspect or change named items, register the short confirmation itself in delegatedActions in this call, even when it contains no identifiers. Resolve the authorized targets from the proposal into the Work brief.",
  "An empty update is appropriate only for this action if it is already assigned or fully handled. On retry read assignedWork from goal_read_inputs and check per-target state before continuing the same Work. Preserve continuing permission restrictions. For mixed replies act on the temporary part and keep only the lasting change.",
  "Write each lasting change as a concise standalone requirement in the user's language preserving scope, limits and exceptions. Reuse existing ids for revisions. Set historyKind=LESSON only for user-provided lessons applicable to future work on this goal. For retirements supply a short human-readable summary of what was withdrawn.",
  "Empty changes acknowledge a one-off, unrelated or repeated reply without creating history. Use expectedRevision and acknowledge the latest source revision. Copy the returned revision into requirementsRevision for execution/completion; sourceRevision and processedSourceRevision are not contract versions.",
  "Empty semantic changes may leave revision unchanged; never infer an increment.",
].join(" ");

/** A private tool checkpoint shares the existing reasoning turn and never asks users for internal versions. */
export function withGoalRequirementsTools(tools: AgentTool[], input: {
  requirements?: GoalRequirementsRepository;
  presentedRequirements?: PresentedRequirements;
  repeatSource?: GoalRepeatSource;
  goalInputId: string;
  inputId?: string;
  workbenchId: string;
  turnId: string;
  interjectionInspection?: boolean;
  work: Pick<WorkOrchestrationService, "listForGoal" | "readBrief" | "refreshBrief"> & Partial<Pick<WorkOrchestrationService,"listGoalPage">>;
}): AgentTool[] {
  const store = input.requirements;
  if (store === undefined) return tools;
  const presented = () => {
    const view = input.presentedRequirements?.();
    return view?.goalInputId === input.goalInputId && view.workbenchId === input.workbenchId ? view : null;
  };
  const matchingWork = async (query: Omit<GoalWorkListQuery,"goalInputId" | "workbenchId" | "cursor" | "limit">) => {
    if (input.work.listGoalPage !== undefined) return (await input.work.listGoalPage({ ...query,goalInputId: input.goalInputId,workbenchId: input.workbenchId,limit: 1 })).items;
    const rows = await input.work.listForGoal(input.goalInputId,input.workbenchId);
    return rows.filter(work => (query.workId === undefined || query.workId === work.workId) && work.workId !== query.excludeWorkId
      && (query.statuses === undefined || query.statuses.includes(work.status))
      && (query.requirementsRevisionNot === undefined || work.requirementsRevision !== (query.requirementsRevisionNot ?? undefined)));
  };
  const hasWork = async (query: Parameters<typeof matchingWork>[0]) => (await matchingWork(query)).length > 0;
  const source = Type.Object({ sourceRevision: Type.Integer({ minimum: 1 }), quote: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
    start: Type.Optional(Type.Integer({ minimum: 0 })), end: Type.Optional(Type.Integer({ minimum: 1 })) });
  const readParameters = Type.Object({ sourceRevision: Type.Integer({ minimum: 1 }), offset: Type.Optional(Type.Integer({ minimum: 0 })) });
  const updateParameters = Type.Object({
    expectedRevision: Type.Integer({ minimum: 0 }), processedSourceRevision: Type.Integer({ minimum: 0 }),
    upserts: Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 120 }), text: Type.String({ minLength: 1 }),
      kind: Type.Union([Type.Literal("OBJECTIVE"), Type.Literal("DELIVERABLE"), Type.Literal("CONSTRAINT"), Type.Literal("PREFERENCE")]),
      mandatory: Type.Boolean(), scope: Type.Union([Type.Literal("GLOBAL"), Type.Literal("SCOPED")]),
      deliveryTarget: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: "Destination for a required external write or publication. Omit for a draft or an action whose condition has not been established." })),
      acceptanceReview: Type.Optional(Type.Union([Type.Literal("SYNTHESIS"), Type.Literal("INDEPENDENT_REVIEW"), Type.Literal("USER_APPROVAL")])),
      lifetime: Type.Optional(Type.Literal("EXECUTION")), historyKind: Type.Optional(Type.Literal("LESSON")),
      goalImpact: Type.Optional(Type.Union([Type.Literal("FINAL_ACCEPTANCE"), Type.Literal("CONTINUING_RULE"), Type.Literal("CONTINUING_PREFERENCE")],
        { description: "Required for durable changes from user replies: what remains applicable after the named operation finishes?" })), source,
      explicitUserCorrection: Type.Optional(Type.Literal(true)) })),
    retirements: Type.Array(Type.Object({ id: Type.String(), summary: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })), source, explicitUserCorrection: Type.Literal(true) })),
    withdrawDelegations: Type.Optional(Type.Array(Type.Object({ action: source, source, explicitUserCorrection: Type.Literal(true) }),
      { description: "Withdraw an unassigned action only when a later user reply explicitly cancels it. Cite that correction in source and the original span in action. For assigned operations inspect and cancel the owning Work." })),
    delegatedActions: Type.Optional(Type.Array(source, { maxItems: 16, description: "One cited user span per independent operation assigned to Work. A whole named batch can share one span. A short confirmation of an offered batch is a new delegated action: cite the confirmation itself, even if all target names occur in the preceding proposal. An existing assigned Work needs no new binding. Keep direct replies and corrected facts outside this list." })),
    expiredExecutionRepairs: Type.Optional(Type.Array(Type.Object({ id: Type.String(), source, explicitOccurrenceScope: Type.Literal(true) }))),
  });
  const extra: AgentTool[] = [
    { name: "goal_read_inputs" satisfies JoiInternalToolName, label: "Read trusted user inputs", description: "Read any trusted source pages not already supplied by the Host, including the middle of long inputs. Read offsets sequentially and use nextOffset. assignedWork gives the exact spans and current Work state for delegated actions, including UNASSIGNED. On recovery reuse the owning Work and check the actual target states. Interjection epoch metadata distinguishes earlier occurrences: never replay an older occurrence's one-time actions unless explicitly applicable to the current execution. Source revisions and processedSourceRevision are in the current requirements context.", parameters: readParameters,
      execute: async (_id, raw) => { const args = raw as { sourceRevision: number; offset?: number }; return result(await store.readSource({ ...args, offset: args.offset ?? 0, goalInputId: input.goalInputId, workbenchId: input.workbenchId, turnId: input.turnId })); } },
    { name: "goal_update_requirements" satisfies JoiInternalToolName, label: "Merge effective requirements", description: requirementUpdateDescription, parameters: updateParameters,
      execute: async (_id, raw) => {
        const args = raw as Omit<RequirementsUpdate, "goalInputId" | "workbenchId">;
        const resolve = async <T extends { source: RequirementsUpdate["upserts"][number]["source"] }>(change: T): Promise<T> => {
          const candidate = change.source as unknown as { sourceRevision: number; quote?: string; start?: number };
          return candidate.quote === undefined ? change : { ...change, source: await store.resolveSource({ goalInputId: input.goalInputId, workbenchId: input.workbenchId,
            sourceRevision: candidate.sourceRevision, quote: candidate.quote, ...(candidate.start === undefined ? {} : { start: candidate.start }) }) };
        };
        // The scheduler owns an occurrence. Only an actual user reply can create a reply-action claim.
        const view = presented();
        const routine = view?.latestRoutineSourceRevision;
        const actions = args.delegatedActions ?? [];
        const replyActions = view && routine === args.processedSourceRevision && routine > view.processedSourceRevision
          ? actions.filter(source => source.sourceRevision !== routine) : actions;
        const delegatedActions = await Promise.all(replyActions.map(async source => (await resolve({ source })).source));
        const saved = await store.update({ expectedRevision: args.expectedRevision, processedSourceRevision: args.processedSourceRevision,
          delegatedActions, upserts: await Promise.all(args.upserts.map(resolve)), retirements: await Promise.all(args.retirements.map(resolve)),
          ...(args.withdrawDelegations === undefined ? {} : { withdrawDelegations: await Promise.all(args.withdrawDelegations.map(async item => ({
            ...await resolve(item), action: (await resolve({ source: item.action })).source,
          }))) }),
          ...(args.expiredExecutionRepairs === undefined ? {} : { expiredExecutionRepairs: await Promise.all(args.expiredExecutionRepairs.map(resolve)) }),
          goalInputId: input.goalInputId, workbenchId: input.workbenchId, turnId: input.turnId, requireReplyImpact: true });
        return result({ ...projectContract(saved), ...(delegatedActions.length ? { delegatedActions } : {}),
          ...(replyActions.length === actions.length ? {} : {
            hint: "The scheduled occurrence is already owned. Do not attach its source to replyActionSources. Preserve any separate user actions.",
          }) });
      } },
    { name: "work_list_goal" satisfies JoiInternalToolName, label: "List goal work", description: "Page this goal's Work identifiers, status, executionPhase, waitReason and pinned requirements revision. READ_QUEUED/WRITE_QUEUED and CAPACITY/WORKSPACE_READ/WORKSPACE_WRITE mean internal resource waits, even when status is RUNNING; they resume automatically, require no work_resume and are not failures. Follow nextCursor. Filter statuses and requirementsRevision/requirementsRevisionNot to find queued outdated Work without rereading completed history. Refresh queued outdated Work before executing or finishing.",
      parameters: Type.Object({ statuses: Type.Optional(Type.Array(Type.Union(["PLANNED","READY","RUNNING","WAITING","COMPLETED","FAILED","CANCELED"].map(value => Type.Literal(value))),{ uniqueItems: true })),
        requirementsRevision: Type.Optional(Type.Integer({ minimum: 0 })),requirementsRevisionNot: Type.Optional(Type.Integer({ minimum: 0 })),
        limit: Type.Optional(Type.Integer({ minimum: 1,maximum: 50 })),cursor: Type.Optional(Type.String()) }),
      execute: async (_id,raw) => result(input.work.listGoalPage === undefined ? { items: await input.work.listForGoal(input.goalInputId,input.workbenchId) }
        : await input.work.listGoalPage({ ...raw as Omit<GoalWorkListQuery,"goalInputId" | "workbenchId">,goalInputId: input.goalInputId,workbenchId: input.workbenchId })) },
    { name: "work_read_brief" satisfies JoiInternalToolName, label: "Read goal Work instructions", description: "Read this goal's bounded private Work instructions before rewriting a queued or paused task. Returns only that task's existing instructions, without broadcasting cumulative user history.", parameters: Type.Object({ workId: Type.String() }),
      execute: async (_id, raw) => { const args = raw as { workId: string }; const brief = await input.work.readBrief(input.goalInputId, input.workbenchId, args.workId);
        if (brief === null) throw new DomainError("goal_requirements_scope_invalid", "The Work is unavailable in this goal."); return result(brief); } },
    { name: "work_update_brief" satisfies JoiInternalToolName, label: "Refresh unstarted Work", description: "Replace instructions and applicable requirement selections for a PLANNED/READY Work whose latest attempt has not started, preserving its outbox, dependencies, checks and permissions. Call goal_resume first in a recovery turn. Existing run snapshots are immutable.",
      parameters: Type.Object({ replyActionSources: Type.Optional(Type.Array(Type.Object({ sourceRevision: Type.Integer({ minimum: 2 }), start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 1 }) }), { minItems: 1, maxItems: 16 })), executionNeeds: Type.Optional(Type.Array(Type.Union([Type.Literal("SHELL"),Type.Literal("FILE_WRITE")]), { uniqueItems: true, maxItems: 2 })), requirementsRevision: Type.Optional(Type.Integer()), workId: Type.String(), instructions: Type.String({ minLength: 1, maxLength: 12000 }),
        requirementIds: Type.Optional(Type.Array(Type.String())), allRequirements: Type.Optional(Type.Boolean()) }),
      execute: async (id, raw) => { const args = raw as { executionNeeds?: WorkExecutionNeed[]; requirementsRevision: number; workId: string; instructions: string; requirementIds?: string[]; allRequirements?: boolean }; await input.work.refreshBrief({ ...args, goalInputId: input.goalInputId,
        workbenchId: input.workbenchId, turnId: input.turnId, actionId: `${input.turnId}:${id}` }); return result({ status: "UPDATED", workId: args.workId }); } },
  ];
  const offered = new Set<string>();
  // Prerequisite processing and parameter correction have separate per-tool, per-Turn budgets.
  const prerequisiteOffered = new Set<string>();
  return [...tools, ...extra].map(tool => {
    const requirements = joiToolCapability(tool.name).requirements;
    const versioned = requirements === "VERSIONED";
    const guarded = requirements !== undefined;
    if (!guarded) return tool;
    const repeat = tool.name === "work_dispatch" && input.inputId === input.goalInputId ? input.repeatSource : undefined;
    let repeatAcknowledged = false;
    const repeatParameters = repeat ? {
      repeatOwnerKey: Type.Optional(Type.String({ minLength: 1, description: "Only for a single unchanged repeat of finished work. Give the new owning Work key. The host acknowledges this exact reply and binds it to that Work. Omit replyActionSources. No old permission or operation is replayed." })),
    } : {};
    return { ...tool, ...(versioned ? { parameters: Type.Object({ ...(tool.parameters as { properties: Record<string, ReturnType<typeof Type.String>> }).properties,
      ...repeatParameters, requirementsRevision: Type.Optional(Type.Integer({ minimum: 0, ...(tool.name === "work_dispatch" && input.presentedRequirements ? {
        description: "For ordinary dispatch omit this to use the current reviewed READY contract. For repeatOwnerKey copy the exact supplied requirementsRevision.",
      } : {}) })) }) } : {}),
      execute: async (id, args, signal, onUpdate) => {
        const dispatch = args as { repeatOwnerKey?: string; work?: { key: string; replyActionSources?: RequirementSource[] }[] };
        const repeating = tool.name === "work_dispatch" && dispatch.repeatOwnerKey !== undefined;
        const view = tool.name === "work_dispatch" && !repeating ? presented() : null;
        try {
          let revision = (args as { requirementsRevision?: number }).requirementsRevision;
          if (revision === undefined && view?.status === "READY" && view.processedSourceRevision === view.sourceRevision) {
            revision = view.revision;
            args = { ...dispatch, requirementsRevision: revision };
          }
          if (repeating) {
            const items = dispatch.work ?? [];
            const owners = items.filter(item => item.key === dispatch.repeatOwnerKey);
            if (!repeat || revision !== repeat.requirementsRevision || owners.length !== 1 || items.some(item => item.replyActionSources?.length)) {
              throw new DomainError("goal_requirements_source_invalid", "Use the supplied revision and one new owner, or classify the reply normally.");
            }
            // Only the model can choose a repeat. The host supplies the actual source and uses the
            // normal claim, version, ownership and outbox paths, including recovery after rejection.
            const source = repeat.source;
            if (!repeatAcknowledged) {
              await store.update({ goalInputId: input.goalInputId, workbenchId: input.workbenchId, turnId: input.turnId,
                expectedRevision: revision, processedSourceRevision: source.sourceRevision,
                upserts: [], retirements: [], delegatedActions: [source], repeat: true });
              repeatAcknowledged = true;
            }
            const plan = { ...dispatch, work: items.map(item => item === owners[0] ? { ...item, replyActionSources: [source] } : item) };
            delete plan.repeatOwnerKey;
            args = plan;
          }
          const readyContract = versioned ? await store.assertReady(input.goalInputId, revision) : null;
          if (view && readyContract && (view.revision !== readyContract.revision || view.sourceRevision !== readyContract.sourceRevision)) {
            throw new DomainError("goal_requirements_stale", "Review the newest inputs before assigning work.");
          }
          if (repeating && readyContract?.sourceRevision !== repeat?.source.sourceRevision) {
            throw new DomainError("goal_requirements_stale", "Use the newest reply and check assigned Work before dispatch.");
          }
          const argsRecord = args as { workId?: string; sourceWorkId?: string; reason?: string; outcome?: string };
          if (tool.name === "turn_complete" && (argsRecord.outcome === "DIRECT_ANSWER" || argsRecord.outcome === "TEAM_READY")
            && (input.inputId === input.goalInputId || input.inputId?.startsWith("joi_goal_resume:goal:") === true)
            && requiresWorkBackedAcceptance(readyContract?.requirements ?? [])) throw new DomainError("goal_requirements_distinct_acceptance_required", "Use Work to obtain the required delivery receipt, review or approval.");
          const targetId = argsRecord.workId ?? argsRecord.sourceWorkId;
          if (targetId !== undefined && tool.name.startsWith("work_")) {
            const target = (await matchingWork({ workId: targetId }))[0];
            if (target === undefined) throw new DomainError("goal_requirements_scope_invalid", "This Work belongs to another goal.");
            if(input.interjectionInspection && tool.name==='work_cancel' && !['PLANNED','READY'].includes(target.status))
              return result({status:'WAITING',workId:targetId,hint:'Interjections must not interrupt an already-started Work. Reuse its result and check changed requirements after it settles.'});
            if (tool.name === "work_cancel" && requiresResourceWaitCancellationIntent(target, argsRecord.reason)) {
              return result({ status: "WAITING", workId: targetId, executionPhase: target.executionPhase, waitReason: target.waitReason,
                automaticResume: true, hint: "Keep this Work: the runtime resumes it automatically when resources are available. End this turn without polling or replacement dispatch. Cancel only for an actual user request, changed requirements or superseded work, stating the corresponding reason." });
            }
          }
          // Dispatch admission checks the actual Work's brief. Other stale queued
          // Work cannot obstruct a new/current operation or a partial disposition.
          if (tool.name === "turn_complete" && argsRecord.outcome !== "RESULT_CONTINUE" && argsRecord.outcome !== "RESULT_BLOCKED") {
            if (await hasWork({ statuses: ["PLANNED","READY"],requirementsRevisionNot: revision ?? null })) {
              throw new DomainError("goal_requirements_work_stale", "Refresh or cancel outdated queued Work before execution or completion.");
            }
          }
          if (versioned && revision !== undefined) await store.checkpointTurn(input.goalInputId, input.turnId, revision);
          const output = await tool.execute(id, args, signal, onUpdate);
          if (versioned && revision !== undefined) {
            try {
              await store.checkpointTurn(input.goalInputId, input.turnId, revision);
            } catch (error) {
              // A later input cannot turn a committed plan or an uncertain submission into a replayable rejection.
              if (tool.name !== "work_dispatch" || !(error instanceof DomainError)
                || !["goal_requirements_stale", "goal_requirements_pending", "goal_interjection_pending"].includes(error.code)) throw error;
            }
          }
          return output;
        } catch (error) {
          if(error instanceof DomainError&&error.code==='goal_interjection_pending')return result({status:'WAITING',reasonCode:error.code,
            hint:'Only the current inspection owner may process its claimed interjection batch. Use work_inspect_goal for the exact cutoff; new sources beyond it wait for the next inspection.'});
          if (!(error instanceof DomainError) || (!error.code.startsWith("goal_requirements_") && error.code !== "work_instructions_invalid")) throw error;
          const budget = error.code === "goal_requirements_pending" ? prerequisiteOffered : offered;
          if (view && (error.code === "goal_requirements_stale" || error.code === "goal_requirements_pending")) {
            const current = await store.load(input.goalInputId, input.workbenchId);
            if (current && (view.revision !== current.revision || view.sourceRevision !== current.sourceRevision)) {
              return result({ status: "RETRY_REQUIRED", reasonCode: error.code, contract: projectContract(current),
                hint: "Review the refreshed task and assigned Work now. Read and merge any pending sources. Adjust only affected assignments, then call work_dispatch again without requirementsRevision. Never repeat completed actions." });
            }
          }
          if (tool.name === "goal_update_requirements" && error.code === "goal_requirements_source_invalid") {
            const current = await store.load(input.goalInputId, input.workbenchId);
            const canReuseCurrent = current?.status === "READY" && current.requirements.length > 0;
            const exhausted = budget.has(tool.name);
            budget.add(tool.name);
            return result({ status: exhausted ? "FAILED" : "RETRY_REQUIRED", reasonCode: error.code,
              contract: projectContract(current),
              correction: { kind: "CHECK_SOURCE", issue: error instanceof RequirementSourceError ? error.issue : "INVALID_SPAN",
                requirementsRevision: current?.revision, canReuseCurrent },
              hint: "No change was committed. " + (error instanceof RequirementSourceError ? error.message : "Verify the complete source and correction spans.") + " " +
                (canReuseCurrent ? "If the requested work is already covered, stop rewriting requirements and use the current revision for work_dispatch. Preserve all existing limits."
                  : "Read goal_read_inputs at the next unread offset and merge trusted sources before dispatch.") }, exhausted);
          }
          if (tool.name === "goal_update_requirements" && ["goal_requirements_capacity_exceeded",
            "goal_requirements_reply_impact", "goal_requirements_user_correction_required"].includes(error.code)) {
            const current = await store.load(input.goalInputId, input.workbenchId);
            const exhausted = budget.has(tool.name);
            budget.add(tool.name);
            const canReuseCurrent = current?.status === "READY" && current.requirements.length > 0;
            return result({ status: exhausted ? "FAILED" : "RETRY_REQUIRED", reasonCode: error.code,
              contract: projectContract(current), correction: { kind: "REVIEW_REPLY", expectedRevision: current?.revision,
                sourceRevision: current?.sourceRevision, canReuseCurrent },
              hint: "No edit committed. Read goal_read_inputs and assignedWork. Keep prior constraints. Only replace existing ids for explicit user corrections. Use goalImpact for actual durable changes only. "
                + (canReuseCurrent ? "Reuse a sufficient READY revision for work_dispatch. "
                  : "If only a new operation is requested, acknowledge the fully read input with empty upserts and retirements. ")
                + "Register unassigned operations in delegatedActions and bind their exact spans with replyActionSources. Never replay an assigned operation." }, exhausted);
          }
          if (budget.has(tool.name)) return result({ status: "FAILED", reasonCode: error.code }, true);
          budget.add(tool.name);
          return result({ status: "RETRY_REQUIRED", reasonCode: error.code, contract: projectContract(await store.load(input.goalInputId, input.workbenchId)),
            hint: error.code === "goal_requirements_reply_unassigned"
              ? "Read assignedWork and attach the remaining delegatedActions to their owning Work before completing the reply."
              : error.code === "goal_requirements_reply_already_assigned"
              ? "Read assignedWork for the cited reply. Reuse its Work and inspect its result or remaining targets before recovery. A completed batch is already handled."
              : error.code === "goal_requirements_repair_source_unread"
              ? "Reread the entire cited original source span using goal_read_inputs in this Turn, including every page it crosses. Then retry the repair, or leave the requirement unchanged if its expired scope is uncertain. Do not ask the user to supply internal fields."
              : error.code === "goal_requirements_distinct_acceptance_required" ? "Arrange a Work-backed deliverable with the contracted delivery receipt, independent review or explicit user approval."
              : "Read remaining trusted source pages, incrementally merge requirements, refresh outdated queued Work using work_list_goal/work_read_brief/work_update_brief, then retry with requirementsRevision copied exactly from contract.revision or goal_update_requirements' returned revision. Do not use sourceRevision or processedSourceRevision and do not infer an increment. Do not ask the user to supply internal fields." });
        }
      },
    };
  });
}
