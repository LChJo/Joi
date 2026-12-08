import { composeReviewBody } from "../../src/main/application/joi/joi-harness-review-body.js";

describe("composeReviewBody", () => {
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
