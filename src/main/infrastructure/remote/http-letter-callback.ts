import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import type { HookDelivery, LetterCallback } from "../../application/ports/letters.js";
import { callbackAddress, publicHost } from "./callback-address.js";
export { callbackAddress };

interface Delivery {
  address: string;
  url: URL;
  body: string;
  eventId: string;
  timestamp: string;
  signature: string;
}
function post({ address, url, body, eventId, timestamp, signature }: Delivery, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const hostname = url.hostname.replace(/^\[|\]$/gu, "");
    // Connect to a validated address without letting TLS, a redirect or DNS select a new destination.
    const req = request(
      {
        hostname: address,
        port: url.port || 443,
        method: "POST",
        path: url.pathname + url.search,
        servername: isIP(hostname) ? "" : hostname,
        agent: false,
        signal,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          host: url.host,
          "x-joi-event-id": eventId,
          "x-joi-timestamp": timestamp,
          "x-joi-signature": "sha256=" + signature,
        },
      },
      (res) => {
        res.destroy();
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) resolve();
        else reject(new Error("letter_callback_rejected"));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
async function resolveHost(host: string) {
  return isIP(host) ? [host] : (await lookup(host, { all: true })).map((r) => r.address);
}
export class HttpLetterCallback implements LetterCallback {
  constructor(
    private readonly resolve = resolveHost,
    private readonly dispatch = post,
  ) {}
  async send({ url: input, signingKey, timestamp, event }: HookDelivery, signal: AbortSignal) {
    const url = new URL(callbackAddress(input));
    const addresses = await this.resolve(url.hostname.replace(/^\[|\]$/gu, ""));
    const address = addresses[0];
    if (!address || !addresses.every(publicHost)) throw new Error("letter_callback_not_public");
    signal.throwIfAborted();
    const body = JSON.stringify(event);
    const { eventId } = event;
    const signature = createHmac("sha256", signingKey)
      .update(timestamp + "." + eventId + "." + body)
      .digest("hex");
    await this.dispatch(
      { url, body, address, eventId, timestamp, signature },
      AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    );
  }
}
