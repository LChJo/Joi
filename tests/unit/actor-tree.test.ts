/* eslint-disable @typescript-eslint/require-await */
import { updateComponentSafely } from "../../src/main/application/actors/component-helpers";
import { ActorTree } from "../../src/main/application/actors/actor-tree";
import type { Actor, ActorTickContext } from "../../src/main/application/ports/actor-runtime";

const NOW = new Date("2026-08-05T10:00:00.000Z");

function recordingActor(name: string, log: string[], options?: { throw?: boolean }): Actor {
  return {
    actorId: name,
    update: async () => {
      log.push(name);
      if (options?.throw === true) throw new Error(`${name}_boom`);
    },
  };
}

describe("ActorTree single root tick", () => {
  it("keeps an input wake received during a pass, coalesces hints and lets maintenance finish", async () => {
    const calls: string[] = [];
    const wait = Promise.withResolvers<undefined>();
    const tree = new ActorTree({ clock: { now: () => NOW }, roots: [{
      actorId: "root",
      update: async ctx => {
        if (ctx.inputsOnly) { calls.push("inputs"); return; }
        calls.push("start");
        await wait.promise;
        await ctx.checkpoint?.();
        calls.push("end");
      },
    }] });
    const tick = tree.tick(NOW);
    const wake = tree.wakeInputs();
    expect(tree.wakeInputs()).toBe(wake);
    expect(calls).toEqual(["start"]);
    wait.resolve(undefined);
    await Promise.all([tick, wake]);
    expect(calls).toEqual(["start", "inputs", "end"]);
  });

  it("never loses a regular tick or a second admission while the input pass is busy", async () => {
    const calls: string[] = [];
    const wait = Promise.withResolvers<undefined>();
    const tree = new ActorTree({ clock: { now: () => NOW }, roots: [{
      actorId: "root",
      update: async ctx => {
        calls.push(ctx.inputsOnly ? "inputs" : "full");
        await wait.promise;
      },
    }] });
    const wake = tree.wakeInputs();
    const second = tree.wakeInputs();
    const tick = tree.tick(NOW);
    expect(calls).toEqual(["inputs"]);
    wait.resolve(undefined);
    await Promise.all([tick, wake, second]);
    expect(calls).toEqual(["inputs", "full", "inputs"]);
  });

  it("records slow component timing without actor or business identifiers", async () => {
    const emit = vi.fn();
    const time = vi.spyOn(performance, "now").mockReturnValueOnce(10).mockReturnValueOnce(960);
    try {
      await updateComponentSafely({ clock: { now: () => NOW }, diagnostics: { emit }, now: NOW, monotonicNow: 0, tickId: 1 },
        "private", { componentName: "joi-rhythm", update: async () => undefined });
      expect(emit).toHaveBeenCalledWith("joi.actor.scan_slow", { componentName: "joi-rhythm", step: "update", durationMs: 950 });
    } finally { time.mockRestore(); }
  });
  it("traverses roots in order and isolates a failing root", async () => {
    const log: string[] = [];
    const tree = new ActorTree({
      clock: { now: () => NOW },
      roots: [recordingActor("joi", log, { throw: true }), recordingActor("second", log)],
    });
    await tree.tick(NOW);
    expect(log).toEqual(["joi", "second"]);
  });

  it("guards reentrancy while a tick is in flight", async () => {
    let releases: (() => void)[] = [];
    let runs = 0;
    const slow: Actor = {
      actorId: "slow",
      update: async () => {
        runs += 1;
        await new Promise<void>((resolve) => releases.push(resolve));
      },
    };
    const tree = new ActorTree({ clock: { now: () => NOW }, roots: [slow] });
    const first = tree.tick(NOW);
    const second = tree.tick(NOW);
    expect(second).toBe(first);
    expect(runs).toBe(1);
    releases.forEach((resolve) => resolve());
    releases = [];
    await first;
    const third = tree.tick(NOW);
    await new Promise((resolve) => setTimeout(resolve, 0));
    releases.forEach((resolve) => resolve());
    await third;
    expect(runs).toBe(2);
  });

  it("records joi.actor.failed through diagnostics when provided", async () => {
    const events: { name: string; payload: unknown }[] = [];
    const tree = new ActorTree({
      clock: { now: () => NOW },
      diagnostics: { emit: (name, payload) => { events.push({ name, payload }); } },
      roots: [recordingActor("joi", [], { throw: true })],
    });
    await tree.tick(NOW);
    expect(events.map((event) => event.name)).toContain("joi.actor.failed");
  });

  it("passes an incrementing tick id through the context", async () => {
    const seen: number[] = [];
    const tree = new ActorTree({
      clock: { now: () => NOW },
      roots: [{ actorId: "probe", update: async (ctx: ActorTickContext) => { seen.push(ctx.tickId); } }],
    });
    await tree.tick(NOW);
    await tree.tick(NOW);
    expect(seen).toEqual([1, 2]);
  });

  it("summarizes routine heartbeats without flooding the diagnostic log", async () => {
    const events: { name: string; payload: unknown }[] = [];
    const tree = new ActorTree({ clock: { now: () => NOW }, roots: [], diagnostics: { emit: (name, payload) => { events.push({ name, payload }); } } });
    for (let i = 0; i < 50; i++) await tree.tick(new Date(NOW.getTime() + i * 1000));
    await tree.tick(new Date(NOW.getTime() + 60_000));
    expect(events.filter(event => event.name === "joi.actor.tick_started")).toHaveLength(2);
    expect(events.find(event => event.name === "joi.actor.tick_window")?.payload).toMatchObject({ count: 50, lastTickId: 50 });
  });
});
