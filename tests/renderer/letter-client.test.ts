import { mergeLetters } from "../../src/renderer/useLetterList";
import { LetterClient } from "../../src/renderer/letter-client";
describe("J33 remote mailbox updates", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("preserves the server order while a background result and new delivery replace item 101", () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      id: "M-" + String(i),
      subject: "Same title",
      recipient: { kind: "joi" as const },
      recipientName: "Joi",
      state: "queued" as const,
      unread: false,
      acceptedAt: "2026-01-01",
    }));
    const first = rows[0],
      background = rows[50],
      last = rows[99];
    if (!first || !background || !last) throw Error();
    const added = { ...first, id: "M-new" };
    const reply = { ...background, state: "replied" as const, unread: true };
    const order = [added.id, ...rows.slice(0, -1).map((item) => item.id)];
    const next = mergeLetters(rows, { kind: "update", order, removed: [last.id], changed: [reply, added] });
    expect(next.map((item) => item.id)).toEqual(order);
    expect(next[1]).toBe(first);
    expect(next[51]).toEqual(reply);
    expect(mergeLetters(next, { kind: "heartbeat" })).toBe(next);
    expect(mergeLetters(next, { kind: "snapshot", rows: [] })).toEqual([]);
  });
  it("restores UTF-8 snapshot and per-letter updates even when split inside a character", async () => {
    const bytes = new TextEncoder().encode(
      'event: snapshot\r\ndata: [{"subject":"回信","id":"A"}]\r\n\r\nevent: update\ndata: {"order":["B","A"],"removed":[],"changed":[{"id":"B"}]}\n\n',
    );
    const messages: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Response(
            new ReadableStream({
              start(c) {
                for (const b of bytes) c.enqueue(new Uint8Array([b]));
                c.close();
              },
            }),
          ),
      ),
    );
    const client = new LetterClient("demo", vi.fn());
    await client.stream((message) => messages.push(message));
    expect(messages).toEqual([
      { kind: "snapshot", rows: [{ id: "A", subject: "回信" }] },
      { kind: "update", order: ["B", "A"], changed: [{ id: "B" }], removed: [] },
    ]);
  });
  it("does not send a pasted receipt to another endpoint", async () => {
    const fetcher = vi.fn(() => new Response("[]"));
    vi.stubGlobal("fetch", fetcher);
    const client = new LetterClient("demo", vi.fn());
    for (const bad of ["..", "updates", "feishu", "M-1/read"])
      await expect(client.letter(bad)).rejects.toMatchObject({ status: 404 });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("expires the entire session on rejection and ignores later events", async () => {
    const expire = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Response(null, { status: 401 })),
    );
    const client = new LetterClient("demo", expire);
    await expect(client.recipients()).rejects.toMatchObject({ status: 401 });
    expect(expire).toHaveBeenCalledOnce();
    expect(client.closed).toBe(true);
  });
});
