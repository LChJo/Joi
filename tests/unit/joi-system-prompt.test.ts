import { buildJoiSystemPrompt } from "../../src/main/application/joi/joi-system-prompt.js";

const base = {
  workbenchName: "Rex",
  personaSummary: "PERSONA_SENTINEL",
  projectLabel: "digital-life",
  scopeSummary: "SCOPE_SENTINEL",
  taskContextSummary: "TASK_SENTINEL",
};

describe("joi system prompt", () => {
  it("J34 provides normal group context and approval rules during external mail execution",()=>{
    const prompt=buildJoiSystemPrompt({...base, externalMail:true,
      workspace:{displayName:"PRIVATE_LOCATION",kind:"BOUND",status:"READY"}});
    expect(prompt).toContain("external mail");
    expect(prompt).toContain("TASK_SENTINEL");
    for(const item of ["PRIVATE_LOCATION","digital-life","PERSONA_SENTINEL","SCOPE_SENTINEL","group history","workbench_read_history","approvals"])expect(prompt).toContain(item);
    expect(prompt).not.toContain("only this request and public sources");
  });

  it("prioritizes delegation when the current scope, evidence and members are already known", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("Dispatch before inspecting files or running shell commands");
    expect(prompt).toContain("Delegate execution details to the partner");
  });
  it("AC-46/53 keeps scheduling and recovery instructions out of unrelated phases", () => {
    const initial = buildJoiSystemPrompt({ ...base, initialSourceChars: 9 });
    expect(initial).toContain("sourceRevision=1, UTF-16 start=0 end=9");
    expect(initial).toContain("goal_update_requirements");
    expect(initial).toContain("acceptanceChecks");
    expect(initial).not.toContain("goal_resume exactly once");
    expect(initial).not.toContain("For RESULT_CONTINUE");
    const decision = buildJoiSystemPrompt({ ...base, compactSynthesis: true, synthesisInstructions: "SETTLE" });
    expect(decision).toContain("SETTLE");
    expect(decision).toContain("independent review");
    expect(decision).toContain("personal approval");
    expect(decision).toContain("RESULT_CONTINUE");
    expect(decision).toContain("not proof of an empty result");
    expect(decision).not.toContain("partner_create");
    expect(decision).not.toContain("harness_chart_path");
    expect(decision).not.toContain("workbench_bind_workspace");
    expect(decision).not.toContain("goal_update_requirements");
  });

  it("AC-46/53 dispatches a clear lookup by outcome and checks coverage without inventing a procedure", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("one mandatory DELIVERABLE");
    expect(prompt).toContain("one short sentence");
    expect(prompt).toContain("查当前待办");
    expect(prompt).toContain("BODY_PRESENT alone cannot prove coverage");
    expect(prompt).toContain("do not require a process report");
    expect(prompt.indexOf("one mandatory DELIVERABLE")).toBeLessThan(prompt.indexOf("Start a goal map"));
  });

  it("makes goal convergence a leading instruction rather than a new execution gate", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt.indexOf("Current goal first")).toBeGreaterThan(0);
    expect(prompt.indexOf("Current goal first")).toBeLessThan(prompt.indexOf("Start a goal map"));
    expect(prompt).toContain("narrow the existing contract instead of appending another constraint");
    expect(prompt).toContain("approval to execute is not approval of the final result");
    expect(prompt).toContain("no new material evidence");
  });
  it("plans bounded shared-workspace writes and preserves read-only inspection without changing a bound directory", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("A WRITE Work holds its workspace lease for the whole SDK execution");
    expect(prompt).toContain("Use READ with built-in read, find, grep, ls and git_read for observational work");
    expect(prompt).toContain("Reuse passing checks for the same code state");
    expect(prompt).toContain("Never move a bound workspace or invent a narrower write root to claim concurrency");
  });
  it("NSDK-01 plans native authorized writers at their initial access rather than a speculative READ stage", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("New local WRITE Work acquires WRITE before the SDK starts");
    expect(prompt).toContain("Do not classify an authorized implementation as READ merely because its first step is investigation");
    expect(prompt).not.toContain("it still starts in READ");
  });
  it("separates global partner templates from the current project's work brief", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("globally reusable across unrelated Workbenches");
    expect(prompt).toContain("Project names, repository paths, ticket IDs, current facts and task-specific acceptance criteria belong only in Work instructions");
    expect(prompt).not.toContain("Paste in everything that partner needs");
  });
  it("answers ordinary questions before considering execution or a roadmap", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("Greetings, questions about your identity or capabilities, and questions answerable from the supplied context are direct replies");
    expect(prompt).toContain("Use no tools unless a lookup or a pending clarification gate is required");
    expect(prompt).toContain("Start a goal map only for requests that need a roadmap");
    expect(prompt).toContain("Delegate sustained analysis, research, and implementation through work_dispatch");
  });

  it("orders implementation before review through explicit dependencies while independent work stays parallel", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("Parallel dispatch is only for independent Work");
    expect(prompt).toContain('dependencies: [{ dependsOnKey: "implement", workKey: "review" }]');
    expect(prompt).toContain("Work array order and instructions alone do not enforce execution order");
    expect(prompt).toContain("all predecessor Work has completed successfully");
  });

  it("uses dispatch-time preparation for a cold managed workspace", () => {
    const prompt = buildJoiSystemPrompt({ ...base, workspace: { displayName: "Managed", kind: "MANAGED", status: "PROVISIONING" } });
    expect(prompt).toContain("Managed Workbench bindings use one shared root with independent per-Work run subdirectories prepared and verified at dispatch");
    expect(prompt).toContain("Do not ask the user to select a directory merely because a MANAGED binding is PROVISIONING or FAILED");
    expect(prompt).not.toContain("Workbench workspace line below is not READY, call workbench_bind_workspace");
  });
  it("dispatches external read-only inputs without changing a bound workspace", () => {
    const prompt = buildJoiSystemPrompt({
      ...base,
      workspace: { displayName: "reports", kind: "BOUND", status: "READY" },
    });
    expect(prompt).toContain("Local partners with read tools may read task inputs inside or outside the Workbench workspace");
    expect(prompt).toContain("Do not ask the user to copy an external input into the workspace");
    expect(prompt).toContain("Keep the existing workspace binding");
    expect(prompt).toContain("File writes themselves are not confined to the workspace");
    expect(prompt).toContain("dispatch WRITE Work with SHELL and let the partner act on it directly under CC Safety Net");
    expect(prompt).not.toContain("or paths outside the Workbench");
    expect(prompt).not.toContain("broader workspace access");
    expect(prompt).toContain("never rebind it");
    expect(prompt).toContain("never an absolute or external path");
    expect(prompt).toContain("inspect the workspace directly");
    expect(prompt).not.toContain("Only advance to the next layer once");
  });

  it("requires actionable context for a continuation decision", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("For RESULT_CONTINUE, make the visible answer explain what is already established, what specifically remains unverified or missing, why it matters to the original goal, and what the next bounded evidence layer will try");
    expect(prompt).toContain("Do not merely say there are gaps or promise that another layer will resolve them");
    expect(prompt).toContain("For RESULT_CONTINUE, write a concise incremental progress decision");
    expect(prompt).toContain("Run module-local verification before global integration review");
    expect(prompt).toContain("Prefer a suitable faster ready model for routine work");
  });

  it("separates occurrence-specific corrections and internal review criteria from the durable user contract", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("Split enduring guidance from a correction to a named edition, date window, prior draft or numbered item");
    expect(prompt).toContain("expiredExecutionRepairs");
    expect(prompt).toContain("Do not invent hard word counts, numeric whitelists, mandatory review methods or other acceptance thresholds");
    expect(prompt).toContain("A reviewer finding is blocking only when it identifies an unmet current mandatory user requirement or a material evidence conflict");
    expect(prompt).toContain("Keep advisory observations in private synthesis state");
  });

  it("encodes the wayfinder orchestration method and injects the workbench context", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("project leader");
    expect(prompt).toContain("Name the destination first");
    expect(prompt).toContain("do not spin up a team for a one-person job");
    expect(prompt).toContain("AFK");
    expect(prompt).toContain("HITL");
    expect(prompt).toContain("Agent-Brief skeleton");
    expect(prompt).toContain("out-of-scope");
    expect(prompt).toContain("model_list_sources");
    expect(prompt).toContain("pi-core engine");
    expect(prompt).toContain("sessionPolicy ephemeral");
    expect(prompt).toContain("RETRY_REQUIRED");
    expect(prompt).toContain("Recover partner selection internally");
    expect(prompt).toContain("never substitute a partnerId or partnerRevisionId for instanceId");
    expect(prompt).toContain("Claim before work");
    expect(prompt).toContain("working-memory digest");
    expect(prompt).toContain("prefer a different suitable available partner");
    expect(prompt.indexOf("prefer a different suitable available partner")).toBeLessThan(prompt.indexOf("partner_set_model"));
    expect(prompt).toContain("one opinionated answer");
    expect(prompt).toContain("Team-building requests are AFK-direct");
    expect(prompt).toContain("durable capability cluster");
    expect(prompt).toContain("concrete options");
    expect(prompt).toContain("turn_complete");
    expect(prompt).toContain("Every Turn that uses a tool");
    expect(prompt).toContain("Use BODY_PRESENT for a textual answer");
    expect(prompt).toContain("always declare at least one acceptance check");
    expect(prompt).toContain("never an absolute or external path");
    expect(prompt).toContain("start every authorized independent branch");
    expect(prompt).toContain("only when no useful authorized branch can advance");
    expect(prompt).toContain("Every dispatched work must carry the aligned spec");
    expect(prompt).toContain("Acceptance checks verify only this Work's own deliverable");
    expect(prompt).toContain("copy expectedText verbatim from its actual content");
    expect(prompt).toContain("Never dispatch a bare title");
    expect(prompt).toContain("copy it exactly as workspacePath");
    expect(prompt).toContain("never invent or broaden a path");
    expect(prompt).toContain("otherwise persists a user-visible clarification");
    expect(prompt).toContain("Maintain the goal map");
    expect(prompt).toContain("merge repeated supplements, apply explicit user corrections");
    expect(prompt).toContain("Partners receive the brief, not that history");
    expect(prompt).toContain("complete effective requirement list");
    expect(prompt).toContain("work_resume with complete replacement instructions");
    expect(prompt).toContain("harness_name_destination");
    expect(prompt).toContain("harness_chart_path");
    expect(prompt).toContain("harness_record_decision");
    expect(prompt).toContain("harness_note_fog");
    expect(prompt).toContain("Start dependency-ready deliverables across layers");
    expect(prompt).toContain("work_dispatch.work[].layer");
    expect(prompt).toContain("Write long Work instructions in Markdown");
    expect(prompt).toContain("Resolve related decisions together");
    expect(prompt).toContain("MAP_CLEARED");
    expect(prompt).not.toContain("harness_refine_workbench");
    expect(prompt).toContain("never broaden");
    expect(prompt).toContain("Workbench: Rex");
    expect(prompt).toContain("Workbench workspace: no directory bound yet — file work needs workbench_bind_workspace first");
    expect(prompt).toContain("PERSONA_SENTINEL");
    expect(prompt).toContain("SCOPE_SENTINEL");
    expect(prompt).toContain("TASK_SENTINEL");
    expect(prompt).toContain("Project: digital-life");
    expect(prompt).not.toContain("not tool-verified");
    expect(prompt).not.toContain("Attachments:");
  });

  it("adds the demand-driven capability instruction and attachment list only when present", () => {
    const prompt = buildJoiSystemPrompt({
      ...base,
      attachments: [{ attachmentId: "att_1", filename: "brief.txt", mimeType: "text/plain", size: 5 }],
      modelCapability: "custom-unverified-tools",
    });
    expect(prompt).toContain("must demonstrate real structured tool calling when an actual execution or persisted outcome is required");
    expect(prompt).toContain("A finished fresh ordinary direct reply needs no demonstration call");
    expect(prompt).toContain("Attachments: att_1 brief.txt text/plain 5 bytes");
    expect(prompt).toContain("Attachment delivery: text attachments are inlined in the user message");
    expect(prompt).toContain("attachment_read");
    expect(prompt).toContain("Never invent attachment content");
  });

  it("CAP-05 offers text settlement only for an eligible fresh ordinary input",()=>{
    expect(buildJoiSystemPrompt({...base,directAnswerTextAllowed:true})).toContain("[joi direct outcome=DIRECT_ANSWER]");
    expect(buildJoiSystemPrompt(base)).not.toContain("[joi direct outcome=DIRECT_ANSWER]");
  });

  it("reports the current workspace binding so a bound directory is never re-asked", () => {
    const prompt = buildJoiSystemPrompt({
      ...base,
      workspace: { displayName: "Zgame_20190440", kind: "BOUND", status: "READY" },
    });
    expect(prompt).toContain("Workbench workspace: Zgame_20190440 · BOUND · READY");
    expect(prompt).toContain("with no binding or an unavailable BOUND binding, call workbench_bind_workspace before dispatching");
    expect(prompt).toContain("reports a READY BOUND binding");
  });

  it("tells joi that partner work auto-receives the input attachments staged in the workspace", () => {
    const prompt = buildJoiSystemPrompt(base);
    expect(prompt).toContain("joi-attachments/<attachmentId>/<filename>");
    expect(prompt).toContain("read-only inputs");
  });
});
