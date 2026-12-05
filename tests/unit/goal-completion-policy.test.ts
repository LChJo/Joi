import { decideGoalCompletion, type GoalCompletionFacts } from "../../src/main/domain/work/goal-completion-policy.js";
import { mergeGoalRequirements, renderGoalRequirements, type GoalRequirement, type GoalRequirements } from "../../src/main/domain/work/goal-requirements.js";

const requirement: GoalRequirement = { id: "finding", kind: "DELIVERABLE", mandatory: true, scope: "SCOPED", text: "Check the current scope",
  source: { sourceRevision: 1, start: 0, end: 23 }, acceptanceReview: "SYNTHESIS" };
const complete: GoalCompletionFacts = { current: true, waiting: false, requirementsReady: true, requirements: [requirement],
  finalDelivery: true, coverage: true, semanticAssessment: true, materialGap: false, openRoutes: false, supportedEvidence: true };

describe("CLOSE-03–05 pure completion policy", () => {
  it.each([
    [complete, "FINALIZE"], [{ ...complete, current: false }, "WAIT"], [{ ...complete, waiting: true }, "WAIT"],
    [{ ...complete, reviewableUnknownEffects:true }, "REVIEW"],
    [{ ...complete, reviewableUnknownEffects:true, waiting:true }, "WAIT"],
    [{ ...complete, requirementsReady: false }, "REVIEW"], [{ ...complete, requirements: [] }, "REVIEW"],
    [{ ...complete, finalDelivery: false }, "REVIEW"], [{ ...complete, coverage: false }, "REVIEW"],
    [{ ...complete, semanticAssessment: false }, "REVIEW"], [{ ...complete, materialGap: true }, "REVIEW"],
    [{ ...complete, openRoutes: true }, "REVIEW"], [{ ...complete, supportedEvidence: false }, "REVIEW"],
    [{ ...complete, requirements: [{ ...requirement, deliveryTarget: "document A" }] }, "REVIEW"],
  ] as const)("makes a deterministic decision for %o", (facts, action) => { expect(decideGoalCompletion(facts).action).toBe(action); });

  it.each([undefined, "INDEPENDENT_REVIEW", "USER_APPROVAL"] as const)("cannot discharge %s acceptance through synthesis self-report", acceptanceReview => {
    const legacy = { ...requirement };
    delete legacy.acceptanceReview;
    expect(decideGoalCompletion({ ...complete, requirements: [{ ...legacy, ...(acceptanceReview === undefined ? {} : { acceptanceReview }) }] }).action).toBe("REVIEW");
  });

  it("preserves a captured review authority until a new explicit trusted correction", () => {
    const old: GoalRequirement = { ...requirement, acceptanceReview: "INDEPENDENT_REVIEW" };
    const contract: GoalRequirements = { goalInputId: "goal", workbenchId: "wb", revision: 1, sourceRevision: 2, processedSourceRevision: 1,
      status: "DIRTY", requirements: [old] };
    const update = { goalInputId: "goal", workbenchId: "wb", expectedRevision: 1, processedSourceRevision: 2, retirements: [] };
    expect(() => mergeGoalRequirements(contract, { ...update, upserts: [requirement] })).toThrow(expect.objectContaining({ code: "goal_requirements_source_invalid" }));
    expect(() => mergeGoalRequirements(contract, { ...update, upserts: [{ ...requirement, source: { sourceRevision: 2, start: 0, end: 20 } }] }))
      .toThrow(expect.objectContaining({ code: "goal_requirements_user_correction_required" }));
    expect(renderGoalRequirements({ ...contract, status: "READY" })).toContain('"acceptanceReview":"INDEPENDENT_REVIEW"');
    expect(mergeGoalRequirements(contract, { ...update, upserts: [] })).toEqual([old]);
  });
});
