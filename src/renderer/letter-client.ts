import type { FeishuAccount, FeishuCommand } from "../shared/feishu";
import type { LetterAddress, LetterDetail, LetterRecipient, LetterSummary, NewLetter } from "../shared/letters";

export class LetterError extends Error {
  constructor(readonly status: number) {
    super("letter_request_failed");
  }
}
function encodeFile(file: File): Promise<{ filename: string; bytes: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new LetterError(422));
    reader.onerror = reader.onabort = fail;
    reader.onload = () => {
      const data = reader.result;
      if (typeof data !== "string" || !data.includes(",")) return fail();
      resolve({ filename: file.name, bytes: data.slice(data.indexOf(",") + 1), mimeType: file.type || "application/octet-stream" });
    };
    reader.readAsDataURL(file);
  });
}

export function addressId(recipient: LetterRecipient) {
  return recipient.kind === "joi" ? "joi" : recipient.id;
}
export function recipientFor(id: string): LetterRecipient {
  return id === "joi" ? { kind: "joi" } : { kind: "group", id };
}
export function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}
export type ListUpdate =
  | { kind: "snapshot"; rows: LetterSummary[] }
  | { kind: "update"; order: string[]; removed: string[]; changed: LetterSummary[] }
  | { kind: "heartbeat" };

// A public tab identifier prevents stale tabs from operating on a replacement cookie.
export const writerMarker = "joi.writer.id";
export function rememberedWriter() {
  try { return localStorage.getItem(writerMarker) ?? ""; }
  catch { return ""; }
}
export function rememberWriter(id: string) {
  try {
    if (id) localStorage.setItem(writerMarker,id);
    else localStorage.removeItem(writerMarker);
  } catch {
    // With storage disabled this page can still use its in-memory session.
  }
}

export class LetterClient {
  readonly #lifetime = new AbortController();
  constructor(
    readonly id: string,
    private readonly expire: () => void,
    readonly tail = "",
  ) {}
  static async open(key: string, existing: string, signal:AbortSignal, expire:()=>void) {
    const response = await fetch("/api/v1/letters/session", {
      method:"POST", credentials:"same-origin", cache:"no-store", redirect:"error", referrerPolicy:"no-referrer",
      signal, headers: key ? {Authorization:"Bearer " + key, "x-joi-writer":"start"} : {"x-joi-writer":existing},
    });
    if (!response.ok) throw new LetterError(response.status);
    const {id,tail} = await response.json() as {id:string;tail:string};
    signal.throwIfAborted();
    if (!id || (!key && id !== existing)) throw new LetterError(401);
    return new LetterClient(id,expire,tail);
  }
  logout() {
    if (rememberedWriter() === this.id) rememberWriter("");
    this.close();
    void fetch("/api/v1/letters/logout", {
      method:"POST", credentials:"same-origin", cache:"no-store", redirect:"error", referrerPolicy:"no-referrer",
      keepalive:true, headers:{"x-joi-writer":this.id},
    }).catch(() => undefined);
  }
  get closed() {
    return this.#lifetime.signal.aborted;
  }
  close() {
    this.#lifetime.abort();
  }
  private async request(path: string, body?: unknown, requestId?: string, signal?: AbortSignal) {
    const response = await fetch("/api/v1/letters" + path, {
      method: body === undefined ? "GET" : "POST",
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: {
        "x-joi-writer": this.id,
        Accept: path === "/updates" ? "text/event-stream" : path.includes("/attachments/") ? "application/octet-stream" : "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(requestId ? { "Idempotency-Key": requestId } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([this.#lifetime.signal, signal]) : this.#lifetime.signal,
    });
    this.#lifetime.signal.throwIfAborted();
    if (!response.ok) {
      if (response.status === 401) {
        if (rememberedWriter() === this.id) rememberWriter("");
        this.close();
        this.expire();
      }
      throw new LetterError(response.status);
    }
    return response;
  }
  private async json<T>(path: string, body?: unknown, id?: string) {
    const response = await this.request(path, body, id);
    const data = (await response.json()) as T;
    this.#lifetime.signal.throwIfAborted();
    return data;
  }
  recipients() {
    return this.json<LetterAddress[]>("/recipients");
  }
  async send(input: NewLetter, id: string, files: File[] = []) {
    const body = files.length ? { ...input, attachments: await Promise.all(files.map(encodeFile)) } : input;
    this.#lifetime.signal.throwIfAborted();
    return this.json<{ id: string; state: "queued" }>("", body, id);
  }
  async attachment(id: string, index: number) {
    if (!/^M-[\w-]+$/u.test(id)) throw new LetterError(404);
    const response = await this.request("/" + encodeURIComponent(id) + "/attachments/" + String(index));
    const blob = await response.blob();
    this.#lifetime.signal.throwIfAborted();
    return blob;
  }
  async letter(id: string) {
    if (!/^M-[\w-]+$/u.test(id)) throw new LetterError(404);
    return this.json<LetterDetail>("/" + encodeURIComponent(id));
  }
  async read(id: string) {
    await this.request("/" + encodeURIComponent(id) + "/read", {});
  }
  feishu(command?: FeishuCommand) {
    return this.json<FeishuAccount>("/feishu", command);
  }

  async stream(update: (event: ListUpdate) => void, signal?: AbortSignal) {
    const response = await this.request("/updates", undefined, undefined, signal);
    if (!response.body) throw new LetterError(503);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const cancel = () => {
      void reader.cancel().catch(() => undefined);
    };
    this.#lifetime.signal.addEventListener("abort", cancel);
    signal?.addEventListener("abort", cancel);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || this.closed || signal?.aborted) break;
        buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll("\r\n", "\n");
        let end;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, end).split("\n");
          buffer = buffer.slice(end + 2);
          const kind = frame
            .find((line) => line.startsWith("event:"))
            ?.slice(6)
            .trim();
          const data = frame
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5))
            .join("\n");
          if (kind === "snapshot") update({ kind, rows: JSON.parse(data) as LetterSummary[] });
          if (kind === "update") update({ ...(JSON.parse(data) as Extract<ListUpdate, { kind: "update" }>), kind });
          if (kind === "heartbeat") update({ kind });
        }
      }
    } finally {
      this.#lifetime.signal.removeEventListener("abort", cancel);
      signal?.removeEventListener("abort", cancel);
      cancel();
      reader.releaseLock();
    }
  }
}
