import { renderGoalRequirements, type GoalRequirements } from "../../src/main/domain/work/goal-requirements.js";

it("preserves mandatory requirements and trusted source checkpoints when evidence context overflows", () => {
  const contract: GoalRequirements = {
    goalInputId: "goal",workbenchId: "bench",revision: 4,status: "DIRTY",sourceRevision: 5,processedSourceRevision: 4,
    nextUnreadSource: { sourceRevision: 5,offset: 120,totalChars: 5000 },
    requirements: [
      { id: "optional",kind: "PREFERENCE",mandatory: false,scope: "GLOBAL",text: "😀".repeat(8000),source: { sourceRevision: 1,start: 0,end: 1 } },
      { id: "scope",kind: "CONSTRAINT",mandatory: true,scope: "GLOBAL",text: "Preserve read-only scope",source: { sourceRevision: 1,start: 0,end: 1 } },
      { id: "report",kind: "DELIVERABLE",mandatory: true,scope: "SCOPED",text: "Deliver a report",source: { sourceRevision: 1,start: 0,end: 1 } },
    ],
  };
  const rendered = renderGoalRequirements(contract,undefined,true,8000);
  expect(Array.from(rendered).length).toBeLessThanOrEqual(8000);
  expect(rendered).toContain("Preserve read-only scope");
  expect(rendered).toContain("Deliver a report");
  expect(rendered).toContain("omittedRequirements=1");
  expect(rendered).toContain("keeping processedSourceRevision unchanged until that entire source is read");
});

it("keeps the current delivery objective visible ahead of accumulated constraints", () => {
  const source = { sourceRevision: 2, start: 0, end: 12 };
  const contract: GoalRequirements = {
    goalInputId: "goal", workbenchId: "bench", revision: 2, status: "READY", sourceRevision: 2, processedSourceRevision: 2,
    requirements: [
      ...Array.from({ length: 24 }, (_, i) => ({ id: `constraint-${String(i)}`, kind: "CONSTRAINT" as const,
        mandatory: true, scope: "GLOBAL" as const, text: "Constraint ".repeat(80), source })),
      { id: "windows", kind: "OBJECTIVE", mandatory: true, scope: "GLOBAL", text: "Deliver Windows only", source },
      { id: "verify", kind: "DELIVERABLE", mandatory: true, scope: "SCOPED", text: "Verified Windows installation", source },
    ],
  };
  const focused = renderGoalRequirements(contract, undefined, true, 8000);
  expect(focused).toContain("Deliver Windows only");
  expect(focused).toContain("Verified Windows installation");
  expect(focused.indexOf("Deliver Windows only")).toBeLessThan(focused.indexOf("constraint-0"));
  expect(focused).toContain("omittedRequirements=");
  const full = renderGoalRequirements(contract, undefined, true, 8000, true);
  expect(full).toContain("constraint-23");
  expect(full.indexOf("Deliver Windows only")).toBeLessThan(full.indexOf("constraint-0"));
});
