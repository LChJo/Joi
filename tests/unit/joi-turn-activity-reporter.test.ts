import { JoiTurnActivityReporter, type TurnActivitySample } from "../../src/main/application/joi/joi-turn-activity-reporter.js";

describe("Joi Turn activity reporting",()=>{
  afterEach(()=>vi.useRealTimers());

  it("persists the latest actual observation and semantic timestamp on the trailing flush",async()=>{
    vi.useFakeTimers({now:new Date("2026-11-28T00:00:00Z")});
    const writes:TurnActivitySample[]=[];
    const reporter=new JoiTurnActivityReporter({clock:{now:()=>new Date()},monotonicNow:()=>Date.now(),
      persist:sample=>{writes.push(sample);return Promise.resolve();},onError:vi.fn()});
    reporter.observe({kind:"DATA",bytes:1});
    await vi.advanceTimersByTimeAsync(100);
    expect(writes).toHaveLength(1);
    reporter.observe({kind:"LIFECYCLE",bytes:0});
    await vi.advanceTimersByTimeAsync(200);
    reporter.observe({kind:"DATA",bytes:12});
    reporter.observe({kind:"DATA",bytes:0});
    expect(writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(700);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({sequence:3,observedAt:"2026-11-28T00:00:00.300Z",semanticObservedAt:"2026-11-28T00:00:00.100Z"});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(writes).toHaveLength(2);
    await reporter.close();
  });

  it("coalesces while a write is pending and flushes before closing without late writes",async()=>{
    vi.useFakeTimers({now:new Date("2026-11-28T00:00:00Z")});
    const writes:TurnActivitySample[]=[];
    let release!:()=>void;
    const blocked=new Promise<void>(resolve=>{release=resolve;});
    const reporter=new JoiTurnActivityReporter({clock:{now:()=>new Date()},monotonicNow:()=>Date.now(),
      persist:sample=>{writes.push(sample);return writes.length===1?blocked:Promise.resolve();},onError:vi.fn()});
    reporter.observe({kind:"DATA",bytes:1});
    await vi.advanceTimersByTimeAsync(1);
    for(let i=0;i<10_000;i++)reporter.observe({kind:"DATA",bytes:1});
    await vi.advanceTimersByTimeAsync(2000);
    expect(writes).toHaveLength(1);
    const closing=reporter.close();
    release();await closing;
    expect(writes.map(sample=>sample.sequence)).toEqual([1,10001]);
    reporter.observe({kind:"DATA",bytes:1});
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toHaveLength(2);
  });
});
