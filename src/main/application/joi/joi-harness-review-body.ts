import type { HarnessReviewDigest } from "../ports/joi-harness.js";

export function composeReviewBody(digest: Pick<HarnessReviewDigest, "goalInputId" | "resultRevision" | "continuationRequested">): string {
  return [
    "Harness review: assess whether this goal is ready to close or needs another evidence layer.",
    `goalInputId=${digest.goalInputId} resultRevision=${String(digest.resultRevision)}`,
    "Start with work_read_evidence(mode=roadmap). Compare the visible conclusion (mode=conclusion, using outcomeId) and its limitations with the original goal and private synthesis state. A requested destination still awaiting delivery is a material gap even when omitted from that state. Inspect the target before any retry, then arrange only the outstanding authorized Work. Read full result bodies with work_read_result when needed.",
    "For explicit acceptanceReview requirements, read all pages of their necessary cited result bodies. INDEPENDENT_REVIEW requires a distinct partner: dispatch fresh ephemeral READ work with independentReview=true, exact requirementIds and evidenceResultIds, requiring a typed ACCEPTED or REJECTED reviewVerdict in the private handoff. Never substitute your own review. USER_APPROVAL is an explicit host-created approval card when the remaining facts are ready; do not ask a generic question or approve on the user's behalf.",
    digest.continuationRequested === true
      ? "The result synthesis explicitly found the evidence incomplete. Do not call MAP_CLEARED. Prefer the recommended safe approach within current requirements and permissions; arrange the next safe evidence layer or explain what prevents it. Do not stop independent follow-up for a material gap that does not block it. Record such gaps in the durable goal gap document and roadmap fog, and defer user involvement until the final partial result or supplement-needed state."
      : "Call turn_complete with MAP_CLEARED only after the current synthesis and evidence support the goal and there are no active or open paths.",
    "Use the original goal to prioritize every ready independent deliverable. Separate user constraints from methods chosen by Joi or a reviewer. Reconsider a method that blocks delivery. Work dispatches already appear as paths. Use harness_chart_path for non-Work paths; use harness_note_fog for newly discovered gaps.",
  ].join("\n");
}
