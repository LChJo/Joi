import { composeReviewBody } from "../../src/main/application/joi/joi-harness-review-body.js";
import { joiLeaderInspectionOnly, joiToolAllowedInPhase, joiToolPhaseForInput } from "../../src/main/domain/work/joi-tool-policy.js";

describe("composeReviewBody", () => {
  it("RUN-03 keeps local review observational with normal dispatch and user decision exits", () => {
    const review = "joi_harness_review:goal:goal:r2:q3:resume:epoch";
    expect(joiLeaderInspectionOnly(review)).toBe(true);
    expect(joiLeaderInspectionOnly("user-goal")).toBe(false);
    for (const tool of ["work_dispatch", "user_ask", "turn_complete", "work_read_evidence"]) {
      expect(joiToolAllowedInPhase(tool, joiToolPhaseForInput(review))).toBe(true);
    }
    expect(composeReviewBody({ goalInputId: "goal", resultRevision: 2, continuationRequested: true })).toContain("work_dispatch");
  });
  it("starts at the roadmap and restricts each review to one decision", () => {
    const body = composeReviewBody({ goalInputId: "goal-1",resultRevision: 2 });
    expect(body).toContain("goalInputId=goal-1 resultRevision=2");
    expect(body).toContain("work_read_evidence(mode=roadmap)");
    expect(body).toContain("work_read_result");
    expect(body).toContain("prioritize every ready independent deliverable");
    expect(body).toContain("MAP_CLEARED only after");
  });

  it("does not close the map while the synthesis requests another layer", () => {
    const body = composeReviewBody({ goalInputId: "goal-1",resultRevision: 2,continuationRequested: true });
    expect(body).toContain("Do not call MAP_CLEARED");
    expect(body).toContain("recommended safe approach");
    expect(body).toContain("durable goal gap document");
  });

  it("prioritizes current delivery and never treats advisory fog as an independent acceptance gate", () => {
    const body = composeReviewBody({ goalInputId: "goal-1", resultRevision: 116 });
    expect(body).toContain("current effective contract");
    expect(body).toContain("ordinary evidence review is not INDEPENDENT_REVIEW");
    expect(body).toContain("do not create another Work solely to clear advisory fog");
    expect(body).toContain("never replay UNKNOWN effects");
  });
});
