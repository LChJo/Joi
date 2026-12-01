import { PiObservationQueue } from "../../src/main/infrastructure/pi/pi-observation-queue.js";

it("keeps an acknowledged steering event ahead of later output when display consumers lag", async () => {
  const queue = new PiObservationQueue(() => undefined,3);
  const released = Promise.withResolvers<undefined>(),started = Promise.withResolvers<undefined>(),done = Promise.withResolvers<undefined>();
  const seen: string[] = [];
  queue.enqueue(async () => { started.resolve(undefined);await released.promise; });
  await started.promise;
  queue.enqueue(() => { seen.push("steering");return Promise.resolve(); },true);
  for (let index = 0;index < 10;index++) queue.enqueue(() => { seen.push(String(index));return Promise.resolve(); });
  queue.enqueue(() => { seen.push("after");done.resolve(undefined);return Promise.resolve(); });
  released.resolve(undefined);await done.promise;
  expect(seen).toEqual(["steering","9","after"]);
});
