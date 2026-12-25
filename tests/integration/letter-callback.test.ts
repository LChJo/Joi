import { createHmac } from "node:crypto";
import { LetterCallbacks } from "../../src/main/application/remote/letter-callbacks.js";
import { HttpLetterCallback, callbackAddress } from "../../src/main/infrastructure/remote/http-letter-callback.js";
import { SqliteLetterOutbox } from "../../src/main/infrastructure/persistence/sqlite-letter-outbox.js";
import { SqliteLetters } from "../../src/main/infrastructure/persistence/sqlite-letters.js";
import { SqliteMailbox } from "../../src/main/infrastructure/persistence/sqlite-mailbox.js";
import { createRuntimeFixture } from "../support/runtime-fixture.js";

describe("J36 signed letter callbacks", () => {
  it("validates HTTPS, disallows local targets and checks all DNS answers", async () => {
    expect(callbackAddress("https://example.org/hook")).toBe("https://example.org/hook");
    for (const input of [
      "http://example.org",
      "https://127.0.0.1",
      "https://[::1]",
      "https://[::ffff:192.168.1.1]",
      "https://user@example.com/",
      "https://localhost./",
      "https://169.254.169.254/",
    ])
      expect(() => callbackAddress(input)).toThrow();
    const post = vi.fn().mockResolvedValue(undefined);
    const sink = new HttpLetterCallback(async () => Promise.resolve(["192.168.0.1", "1.1.1.1"]), post);
    const message = {
      url: "https://example.org/hook",
      signingKey: "sample",
      timestamp: "100",
      event: {
        type: "heartbeat" as const,
        state: "queued" as const,
        id: "M-1",
        eventId: "test",
      },
    };
    await expect(sink.send(message, new AbortController().signal)).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
    const working = new HttpLetterCallback(() => Promise.resolve(["1.1.1.1"]), post);
    await working.send(message, new AbortController().signal);
    const body = JSON.stringify(message.event);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        body,
        address: "1.1.1.1",
        signature: createHmac("sha256", "sample")
          .update("100.test." + body)
          .digest("hex"),
      }),
      expect.anything(),
    );
  });
  it("records a failed terminal delivery when the vault is temporarily unavailable", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { clock, database } = fixture;
      const vault = {
        isAvailable: () => true,
        encrypt: (v: string) => Promise.resolve(Buffer.from(v)),
        decrypt: vi.fn(() => Promise.reject<string>(new Error("unavailable"))),
      };
      const store = new SqliteLetters(database, clock, vault);
      const issued = await store.issue({ name: "Team", webhook: "https://example.org/hook" });
      const { id } = store.accept(issued.key.id, "one", {
        subject: "Hello",
        body: "Mail",
        recipient: { kind: "joi" },
        notify: "webhook",
      });
      new SqliteMailbox(database).answer(id, "Result", clock.now().toISOString());
      const worker = new LetterCallbacks(new SqliteLetterOutbox(database, vault, store), { send: vi.fn() }, clock);
      await worker.tick();
      await worker.tick();
      expect(vault.decrypt).toHaveBeenCalledTimes(1);
      expect(store.keys()[0]?.failedHooks).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  it("persists terminal delivery with one stable event id and stops disabled or replaced destinations", async () => {
    const fixture = await createRuntimeFixture();
    try {
      const { clock, database } = fixture;
      const vault = {
        isAvailable: () => true,
        encrypt: (v: string) => Promise.resolve(Buffer.from(v).reverse()),
        decrypt: (b: Uint8Array) => Promise.resolve(Buffer.from(b).reverse().toString()),
      };
      const store = new SqliteLetters(database, clock, vault);
      const { key, signingKey } = await store.issue({ name: "Team", webhook: "https://example.org/callback" });
      const post = vi.fn().mockResolvedValue(undefined);
      const runner = () => new LetterCallbacks(new SqliteLetterOutbox(database, vault, store), { send: post }, clock);
      const worker = runner();
      const input = { subject: "Hello", body: "Mail", recipient: { kind: "joi" as const }, notify: "webhook" as const };
      const { id } = store.accept(key.id, "one", input);
      await Promise.all([worker.tick(), worker.tick()]);
      expect(post).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0]?.[0]).toMatchObject({ signingKey, event: { type: "heartbeat" } });
      new SqliteMailbox(database).answer(id, "Result", clock.now().toISOString());
      post.mockRejectedValueOnce(new Error("unavailable"));
      await worker.tick();
      expect(store.keys()[0]?.failedHooks).toBe(1);
      const evt = (post.mock.calls[1]?.[0] as { event: unknown }).event;
      expect(evt).toMatchObject({ type: "reply", body: "Result" });
      store.change(key.id, "disable");
      clock.advance(90000);
      await runner().tick();
      expect(post).toHaveBeenCalledTimes(2);
      store.change(key.id, "enable");
      store.change(key.id, "retry");
      await runner().tick();
      expect(post).toHaveBeenCalledTimes(3);
      expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ event: evt }), expect.anything());
      expect(store.keys()[0]?.failedHooks).toBe(0);
      store.accept(key.id, "two", input);
      await store.webhook(key.id, "https://example.org/another");
      await runner().tick();
      expect(post).toHaveBeenCalledTimes(3);
    } finally {
      await fixture.close();
    }
  });
});
