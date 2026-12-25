import { JoiTurnProgress } from "../../src/main/application/joi/joi-turn-progress";
import { TestClock } from "../support/runtime-fixture";

describe("Joi live turn progress", () => {
  it("exposes safe activity for concurrent calls and ignores stale finishes", () => {
    const clock = new TestClock();
    const progress = new JoiTurnProgress(clock, ids => new Set(ids.filter(id => id !== "hidden")));
    progress.open("hidden", "secret-turn");
    const owner = progress.open("goal", "turn");
    const at = clock.now().getTime();
    owner.request();
    expect(progress.snapshot().items).toEqual([expect.objectContaining({ phase: "MODEL", startedAt: at })]);
    owner.observe({ kind: "DATA", bytes: 1 });
    expect(progress.snapshot().items[0]?.phase).toBe("THINKING");
    clock.advance(500);
    owner.event({ type: "tool_started", turnId: "turn", toolCallId: "call-1", toolName: "bash" });
    clock.advance(400);
    owner.event({ type: "tool_started", turnId: "turn", toolCallId: "call-2", toolName: "private-tool" });
    owner.event({ type: "tool_finished", turnId: "turn", toolCallId: "call-2", toolName: "private-tool", isError: false });
    const snapshot = progress.snapshot();
    expect(snapshot.items).toEqual([{ goalId: "goal", turnId: "turn", phase: "TOOL", tool: "bash",
      startedAt: at, phaseStartedAt: at + 500, lastDataAt: at + 900 }]);
    clock.advance(300_000);
    owner.observe({ kind: "LIFECYCLE", bytes: 0 });
    expect(progress.snapshot().items).toEqual(snapshot.items);
    owner.observe({ kind: "TOOL_PROGRESS", bytes: 0 });
    expect(progress.snapshot().items[0]?.lastDataAt).toBe(at + 300_900);
    const next = progress.open("goal", "next");
    owner.close();
    owner.request();
    expect(progress.snapshot().items.map(item => item.turnId)).toEqual(["next"]);
    next.event({ type: "tool_started", turnId: "next", toolCallId: "call-3", toolName: "private-tool" });
    expect(JSON.stringify(progress.snapshot())).not.toMatch(/call-|private|secret|hidden/u);
    next.close();
    expect(progress.snapshot().items).toEqual([]);
  });

  it("signals lifecycle changes, handles disconnects, and cleans up after cancellation", async () => {
    const progress = new JoiTurnProgress(new TestClock());
    const after = String(progress.snapshot().revision);
    const controller = new AbortController();
    const changed = progress.waitForChange(after, controller.signal);
    const owner = progress.open("goal", "turn", controller.signal);
    await changed;
    const signal = new AbortController();
    const waiting = progress.waitForChange(String(progress.snapshot().revision), signal.signal);
    signal.abort();
    await waiting;
    controller.abort();
    expect(progress.snapshot().items[0]?.phase).toBe("STOPPING");
    owner.request();
    expect(progress.snapshot().items[0]?.phase).toBe("STOPPING");
    owner.close();
    expect(progress.snapshot().items).toEqual([]);
  });
});
