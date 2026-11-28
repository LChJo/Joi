import { MainTurnSupervisor } from "../../src/main/application/actors/main-turn-supervisor";

it("ages live execution on monotonic time across wall-clock jumps and ignores replayed data", () => {
  const now=Date.parse("2026-11-27T00:00:00.000Z");
  const supervisor=new MainTurnSupervisor(0);
  const persisted={ turnId: "synthetic",state: "RUNNING" as const,lastDataAt: new Date(now).toISOString(),eventSequence: 1 };
  expect(supervisor.observe({ now,monotonicNow: 0,persisted }).silent).toBe(false);
  expect(supervisor.observe({ now: now+86_400_000,monotonicNow: 599_000,persisted }).silent).toBe(false);
  expect(supervisor.observe({ now: now-86_400_000,monotonicNow: 600_000,persisted }).silent).toBe(true);
  supervisor.stopping(600_000);
  expect(supervisor.observe({ now,monotonicNow: 629_999,persisted }).stopUnconfirmed).toBe(false);
  expect(supervisor.observe({ now,monotonicNow: 630_000,persisted }).stopUnconfirmed).toBe(true);
});
