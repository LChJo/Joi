import { projectGoalRequirements, renderGoalRequirements, type GoalRequirements } from "../../src/main/domain/work/goal-requirements.js";

it("starts one lossless pass at exactly 8,000 Unicode characters, including astral text", () => {
  const contract: GoalRequirements = { goalInputId: "g", workbenchId: "w", revision: 7, sourceRevision: 8,
    processedSourceRevision: 8, status: "READY", requirements: Array.from({ length: 12 }, (_, index) => ({
      id: "item-" + String(index), text: "保留 " + String(index), kind: "CONSTRAINT", mandatory: true, scope: "GLOBAL",
      source: { sourceRevision: 1, start: index, end: index + 1 },
    })) };
  const first = contract.requirements[0];
  if (!first) throw new Error("Missing first rule");
  first.text += "😀".repeat(7999 - Array.from(renderGoalRequirements(contract)).length);
  expect(projectGoalRequirements(contract).compaction).toBeUndefined();
  first.text += "😀";
  const view = projectGoalRequirements(contract);
  expect(view.compaction).toEqual({ inputChars: 8000, outputChars: Array.from(view.text).length });
  expect(view.text).toContain(first.text);
  expect(view.text.match(/Policies \(zero-based\)/gu)).toHaveLength(1);
  expect(projectGoalRequirements(contract)).toEqual(view);
});

it("compacts repeated metadata once for long active requirements without losing authority, ids or source spans", () => {
  const contract: GoalRequirements = {
    goalInputId: "g", workbenchId: "w", revision: 88, status: "DIRTY", sourceRevision: 91, processedSourceRevision: 90,
    nextUnreadSource: { sourceRevision: 91, offset: 0, totalChars: 4 },
    requirements: Array.from({ length: 125 }, (_, n) => ({
      id: "rule-" + String(n), kind: "CONSTRAINT", mandatory: true, scope: "GLOBAL",
      text: "必须保留第 " + String(n) + " 项约束 😀", source: { sourceRevision: n % 90 + 1, start: n, end: n + 1 },
    })),
  };
  contract.requirements.push({ id: "approve", kind: "DELIVERABLE", scope: "SCOPED", mandatory: true,
    text: "不得自行发布", acceptanceReview: "USER_APPROVAL", lifetime: "EXECUTION", deliveryTarget: "Review room",
    source: { sourceRevision: 90, start: 0, end: 6 } });
  const snapshot = structuredClone(contract);
  const view = renderGoalRequirements(contract, undefined, true, 8000, true);
  expect(Array.from(view).length).toBeLessThan(8000);
  for (const item of contract.requirements) {
    expect(view).toContain(JSON.stringify(item.id));
    expect(view).toContain(item.text);
  }
  expect(view).toContain("requirementsRevision=88");
  expect(view).toContain("nextUnreadSource=");
  expect(view).toContain("USER_APPROVAL");
  expect(view).toContain("EXECUTION");
  expect(view).toContain("Review room");
  expect(view).not.toContain("omittedRequirements=");
  const partner = renderGoalRequirements(contract, [], false);
  expect(partner).not.toContain("不得自行发布");
  expect(partner).toContain(JSON.stringify({ sourceRevision: 35, start: 124, end: 125 }));
  expect(partner.match(/"mandatory":true/gu)?.length).toBe(1);
  expect(contract).toEqual(snapshot);
});

it("does not trim a single irreducible mandatory instruction or silently merge two different approvals", () => {
  const text = "x".repeat(32_000) + "保留末尾";
  const contract: GoalRequirements = { goalInputId: "g", workbenchId: "w", revision: 4, status: "READY",
    sourceRevision: 4, processedSourceRevision: 4, requirements: [
      { id:"one", kind:"DELIVERABLE", mandatory:true, scope:"GLOBAL", text, source:{sourceRevision:1,start:0,end:1}, acceptanceReview:"USER_APPROVAL" },
      { id:"two", kind:"DELIVERABLE", mandatory:true, scope:"GLOBAL", text:"核对", source:{sourceRevision:2,start:0,end:1}, acceptanceReview:"INDEPENDENT_REVIEW" },
    ] };
  const view = renderGoalRequirements(contract, undefined, true, 8000, true);
  expect(view).toContain(text);
  expect(view).toContain("USER_APPROVAL");
  expect(view).toContain("INDEPENDENT_REVIEW");
});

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
