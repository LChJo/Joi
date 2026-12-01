import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component";
import type { GoalCheckCandidate, GoalLivenessStore } from "../../src/main/application/ports/goal-liveness";

const NOW="2026-11-27T00:00:00.000Z";
const candidate=(id: string): GoalCheckCandidate => ({ goalInputId: id,epoch: 1,checkVersion: 0,factSignature: id,businessSignature: id,
  budgets: {noProgress:0,inspectionFailures:0},
  businessChanged: false,healthyExecution: false,legitimateBackoff: false,hasPendingInput: false,needsInspection: false,
  facts: { observedAt: NOW,enteredAt: NOW,detailedState: "IDLE",activeWorkCount: 0 } });

it("records one failed goal check and continues checking independent goals", async () => {
  const failed=candidate("failed"), independent=candidate("independent");
  const applyCheck=vi.fn(({ candidate: item }: { candidate: GoalCheckCandidate }) => item.goalInputId==='failed'
    ? Promise.reject(Object.assign(new Error('Synthetic failure'),{ code: 'sqlite_busy' })) : Promise.resolve(true));
  const failCheck=vi.fn(() => Promise.resolve());
  const store: GoalLivenessStore={ listDue: () => Promise.resolve([failed,independent]),
    loadCandidate: id => Promise.resolve(id.goalInputId==='failed' ? failed : independent),
    applyCheck, failCheck,load: () => Promise.resolve(undefined) };
  await expect(new GoalLivenessComponent({ store,gate: { hasReadySource: () => Promise.resolve(true) } })
    .update({ now: new Date(NOW),clock: { now: () => new Date(NOW) },tickId: 1 })).resolves.toBeUndefined();
  expect(failCheck).toHaveBeenCalledOnce();
  expect(applyCheck.mock.calls.map(([args]) => args.candidate.goalInputId)).toEqual(['failed','independent']);
});

it("distinguishes a committed inspection from an actual business advance", async () => {
  const unchanged = candidate("unchanged");
  const diagnostics: { name: string; fields: unknown }[] = [];
  const store: GoalLivenessStore = { listDue: () => Promise.resolve([unchanged]), loadCandidate: () => Promise.resolve(unchanged),
    applyCheck: () => Promise.resolve(true), failCheck: () => Promise.resolve(), load: () => Promise.resolve(undefined) };
  await new GoalLivenessComponent({ store, gate: { hasReadySource: () => Promise.resolve(true) } }).update({ now: new Date(NOW), clock: { now: () => new Date(NOW) }, tickId: 1,
    diagnostics: { emit: (name, fields) => { diagnostics.push({ name, fields }); } } });
  expect(diagnostics.find(event => event.name === "joi.goal.check_completed")?.fields).toMatchObject({ changed: true, businessChanged: false });
});
