import { WRITER_SESSION_SECONDS } from "../../../application/ports/letters.js";
import type { KeyCommand, LetterRecipient, LetterSummary, NewLetter } from "../../../../shared/letters.js";
import { letterEvent, type LetterService } from "../../../application/remote/letter-service.js";
import { sendMailAttachment } from "./mail-attachment.js";
import {
  base64Field,
  HttpError,
  MAX_ATTACHMENT_REQUEST_BYTES,
  parseCookies,
  readJson,
  sendEmpty,
  sendJson,
  stringField,
} from "../http-core.js";
import {
  exact,
  pattern,
  type PublicRouteDefinition,
  type RouteContext,
  type RouteDefinition,
  type RouteMatch,
} from "../route-types.js";
import { requireDesktop } from "./remote-routes.js";

const invalid = () => new HttpError("letter_invalid", "Invalid letter request.", 400);
const missing = () => new HttpError("letter_not_found", "Letter not found.", 404);
function service(ctx: RouteContext) {
  if (!ctx.dependencies.letters) throw new HttpError("letters_unavailable", "Writing service unavailable.", 503);
  return ctx.dependencies.letters;
}
function failure(error: unknown): never {
  if (error instanceof HttpError) throw error;
  if (error instanceof Error && "code" in error && error.code === "attachment_filename_invalid") throw invalid();
  if (error instanceof Error && "code" in error && error.code === "letter_attachments_too_large")
    throw new HttpError(error.code, "Attachments cannot exceed 8 MiB per letter.", 413);
  if (error instanceof Error && "code" in error && typeof error.code === "string" && error.code.startsWith("letter_")) {
    const status =
      error.code === "letter_key_invalid"
        ? 401
        : error.code.endsWith("_not_found")
          ? 404
          : [
                "letter_hook_missing",
                "letter_conflict",
                "letter_recipient_unavailable",
                "letter_binding_conflict",
              ].includes(error.code)
            ? 409
            : 400;
    throw new HttpError(error.code, error.message, status);
  }
  throw new HttpError("letters_unavailable", "Could not process the request.", 503);
}
function only(body: Record<string, unknown>, fields: string[]) {
  if (Object.keys(body).some((field) => !fields.includes(field))) throw invalid();
}
export function recipient(value: unknown): LetterRecipient {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const r = value as Record<string, unknown>;
  if (r.kind === "joi") {
    only(r, ["kind"]);
    return { kind: "joi" };
  }
  if (r.kind !== "group" || typeof r.id !== "string" || !r.id.trim() || r.id === "joi") throw invalid();
  only(r, ["kind", "id"]);
  return { kind: "group", id: r.id };
}
function uploads(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid();
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw invalid();
    const file = entry as Record<string, unknown>;
    only(file, ["filename", "mimeType", "bytes"]);
    const filename = stringField(file, "filename");
    if (
      !filename.trim() ||
      filename === "." ||
      filename === ".." ||
      /[\\/]/u.test(filename) ||
      !filename.isWellFormed()
    )
      throw invalid();
    return {
      filename,
      mimeType: file.mimeType === undefined ? "application/octet-stream" : stringField(file, "mimeType"),
      bytes: base64Field(file, "bytes"),
    };
  });
}
function letter(body: Record<string, unknown>): NewLetter {
  only(body, ["subject", "recipient", "body", "notify", "attachments"]);
  if (body.notify !== undefined && body.notify !== "webhook") throw invalid();
  return {
    subject: stringField(body, "subject"),
    body: stringField(body, "body"),
    recipient: recipient(body.recipient),
    ...(body.notify ? { notify: "webhook" } : {}),
  };
}
function keyCommand(body: Record<string, unknown>): KeyCommand {
  const action = body.action;
  if (action === "create")
    return {
      action,
      name: stringField(body, "name"),
      ...(body.webhook !== undefined ? { webhook: stringField(body, "webhook") } : {}),
    };
  const id = stringField(body, "id");
  if (action === "webhook") return { action, id, webhook: stringField(body, "webhook") };
  if (
    action === "copy" ||
    action === "rotate" ||
    action === "enable" ||
    action === "disable" ||
    action === "revoke" ||
    action === "retry" ||
    action === "stop"
  )
    return { action, id };
  throw invalid();
}

function feishu(ctx: RouteContext) {
  if (!ctx.dependencies.feishu) throw new HttpError("letters_unavailable", "Feishu unavailable.", 503);
  return ctx.dependencies.feishu;
}

export const LETTER_KEY_ROUTES: RouteDefinition[] = [
  {
    auth: "read",
    id: "GET /api/v1/remote/letter-keys/feishu",
    match: exact("GET", "/api/v1/remote/letter-keys/feishu"),
    handle: async (ctx) => {
      await requireDesktop(ctx);
      try {
        sendJson(ctx.response, 200, await feishu(ctx).admin());
      } catch (error) {
        failure(error);
      }
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/remote/letter-keys/feishu",
    match: exact("POST", "/api/v1/remote/letter-keys/feishu"),
    handle: async (ctx) => {
      await requireDesktop(ctx);
      try {
        const body = await readJson(ctx.request);
        const profiles: unknown = body.profiles;
        if (!Array.isArray(profiles) || !profiles.every((p: unknown) => typeof p === "string")) throw invalid();
        const key = stringField(body, "keyId");
        if (profiles.length === 0) feishu(ctx).command(key, { action: "disconnect" });
        else await feishu(ctx).approve(key, stringField(body, "identity"), profiles);
        sendJson(ctx.response, 200, await feishu(ctx).admin());
      } catch (error) {
        failure(error);
      }
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/remote/letter-keys",
    match: exact("GET", "/api/v1/remote/letter-keys"),
    handle: async (ctx) => {
      await requireDesktop(ctx);
      try {
        sendJson(ctx.response, 200, service(ctx).store.keys());
      } catch (error) {
        failure(error);
      }
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/remote/letter-keys",
    match: exact("POST", "/api/v1/remote/letter-keys"),
    handle: async (ctx) => {
      await requireDesktop(ctx);
      try {
        sendJson(ctx.response, 200, await service(ctx).manage(keyCommand(await readJson(ctx.request))));
      } catch (error) {
        failure(error);
      }
    },
  },
];

const cookieName = "joi_writer";
function browserToken(ctx: RouteContext) {
  return parseCookies(ctx.request).get(cookieName) ?? "";
}
function writerSession(ctx: RouteContext, api: LetterService, renew = false) {
  const id = ctx.request.headers["x-joi-writer"];
  const token = browserToken(ctx);
  if (typeof id !== "string" || !token || ctx.request.headers.authorization !== undefined) return;
  return api.store.session(id, token, renew);
}
function cookie(ctx: RouteContext, token: string) {
  const secure =
    (ctx.request.headers.origin ?? "").startsWith("https://") ||
    ctx.request.headers["x-forwarded-proto"] === "https" ||
    "encrypted" in ctx.request.socket;
  return {
    "set-cookie":
      cookieName +
      "=" +
      token +
      "; Path=/api/v1/letters; HttpOnly; SameSite=Strict; Max-Age=" +
      String(token ? WRITER_SESSION_SECONDS : 0) +
      (secure ? "; Secure" : ""),
  };
}
function bearerKey(ctx: RouteContext, api: LetterService) {
  const bearer = /^Bearer ([^\s]+)$/iu.exec(ctx.request.headers.authorization ?? "")?.[1];
  return bearer && api.store.authenticate(bearer);
}
const unauthorized = () => new HttpError("letter_key_invalid", "Invalid or inactive writing key.", 401);

export function writingRoute(
  id: string,
  match: PublicRouteDefinition["match"],
  run: (ctx: RouteContext, key: string, api: LetterService, match: RouteMatch) => Promise<void> | void,
): PublicRouteDefinition {
  return {
    id,
    match,
    handle: async (ctx, m) => {
      try {
        const api = service(ctx);
        const key =
          ctx.request.headers.authorization !== undefined ? bearerKey(ctx, api) : writerSession(ctx, api)?.key;
        if (!key) throw unauthorized();
        if (ctx.url.search) throw invalid();
        await run(ctx, key, api, m);
      } catch (error) {
        failure(error);
      }
    },
  };
}
function receipt(m: RouteMatch) {
  if (m === "exact" || !m[1]) throw missing();
  return m[1];
}

function stream(ctx: RouteContext, key: string, api: LetterService, id?: string) {
  const { response } = ctx;
  if (id && !api.store.read(key, id)) throw missing();
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
    "x-content-type-options": "nosniff",
  });
  let previous: Map<string, string> | undefined;
  let status: string | undefined;
  const emit = (type: string, data: unknown) => response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  const close = () => {
    if (!response.writableEnded) response.end();
  };
  const unsubscribe = api.watch(
    key,
    (now, heartbeat) => {
      if (response.writableEnded || response.destroyed || response.writableNeedDrain) return;
      if (ctx.request.headers.authorization === undefined && writerSession(ctx, api)?.key !== key) return close();
      if (id) {
        const detail = api.store.read(key, id);
        if (!detail) return close();
        const event = letterEvent(detail, now);
        if (event.type !== "heartbeat") {
          emit(event.type, event);
          close();
          return;
        }
        if (heartbeat || status !== event.state) emit(event.type, event);
        status = event.state;
        return;
      }
      const list = api.store.recent(key);
      const current = new Map<string, string>();
      const changed: LetterSummary[] = [];
      for (const item of list) {
        const value = JSON.stringify(item);
        current.set(item.id, value);
        if (previous?.get(item.id) !== value) changed.push(item);
      }
      const removed = previous ? [...previous.keys()].filter((k) => !current.has(k)) : [];
      if (!previous) emit("snapshot", list);
      else if (changed.length || removed.length)
        emit("update", { changed, removed, order: list.map((item) => item.id) });
      else if (heartbeat) emit("heartbeat", {});
      previous = current;
    },
    close,
  );
  response.once("close", unsubscribe);
  if (response.writableEnded || response.destroyed) unsubscribe();
}

const path = "/api/v1/letters";
export const LETTER_ROUTES: PublicRouteDefinition[] = [
  {
    id: "POST " + path + "/session",
    match: exact("POST", path + "/session"),
    handle: (ctx) => {
      try {
        if (ctx.url.search) throw invalid();
        const api = service(ctx);
        const id = ctx.request.headers["x-joi-writer"];
        if (id === "start") {
          const key = bearerKey(ctx, api);
          if (!key) throw unauthorized();
          const session = api.store.startSession(key);
          const old = browserToken(ctx);
          if (old) api.store.endSession(old);
          api.tick(true);
          sendJson(ctx.response, 200, { id: session.id, tail: session.tail }, cookie(ctx, session.token));
          return;
        }
        const session = writerSession(ctx, api, true);
        if (!session) throw unauthorized();
        sendJson(ctx.response, 200, { id, tail: session.tail }, cookie(ctx, browserToken(ctx)));
      } catch (error) {
        failure(error);
      }
    },
  },
  writingRoute("POST " + path + "/logout", exact("POST", path + "/logout"), (ctx, _key, api) => {
    if (!writerSession(ctx, api)) throw unauthorized();
    api.store.endSession(browserToken(ctx));
    api.tick(true);
    sendEmpty(ctx.response, 204, cookie(ctx, ""));
  }),
  writingRoute("GET " + path, exact("GET", path), ({ response }, key, api) =>
    sendJson(response, 200, api.store.recent(key)),
  ),
  writingRoute("POST " + path, exact("POST", path), async (ctx, key, api) => {
    const requestId = ctx.request.headers["idempotency-key"];
    if (typeof requestId !== "string" || !requestId.trim()) throw invalid();
    const body = await readJson(ctx.request, MAX_ATTACHMENT_REQUEST_BYTES);
    const accepted = await api.send(key, requestId, letter(body), uploads(body.attachments));
    ctx.dependencies.desktopOverview?.invalidateDesktopChat();
    sendJson(ctx.response, 202, accepted);
  }),
  writingRoute("GET " + path + "/recipients", exact("GET", path + "/recipients"), ({ response }, _key, api) =>
    sendJson(response, 200, api.store.recipients()),
  ),
  writingRoute("GET " + path + "/feishu", exact("GET", path + "/feishu"), (ctx, key) =>
    sendJson(ctx.response, 200, feishu(ctx).view(key)),
  ),
  writingRoute("POST " + path + "/feishu", exact("POST", path + "/feishu"), async (ctx, key, api) => {
    const input = await readJson(ctx.request);
    const { action } = input;
    const app = feishu(ctx);
    if (!api.store.active(key)) throw new HttpError("letter_key_invalid", "Writing key inactive.", 401);
    if (action === "request") {
      only(input, ["action", "recipient"]);
      app.command(key, { action, ...(input.recipient !== undefined ? { recipient: recipient(input.recipient) } : {}) });
    } else if (action === "replace" || action === "disconnect" || action === "cancel") {
      only(input, ["action"]);
      app.command(key, { action });
    } else if (action === "retry" || action === "recheck") {
      only(input, ["action", "id"]);
      app.command(key, { action, id: stringField(input, "id") });
    } else if (action === "bind" || action === "unbind" || action === "remove") {
      only(input, ["action", "id", "expectedRecipient", ...(action === "bind" ? ["recipient", "replaceId"] : [])]);
      const route = {
        id: stringField(input, "id"),
        ...(input.expectedRecipient !== undefined
          ? { expectedRecipient: input.expectedRecipient === null ? null : recipient(input.expectedRecipient) }
          : {}),
      };
      app.command(
        key,
        action === "bind"
          ? {
              ...route,
              action,
              recipient: recipient(input.recipient),
              ...(input.replaceId !== undefined ? { replaceId: stringField(input, "replaceId") } : {}),
            }
          : { ...route, action },
      );
    } else throw invalid();
    sendJson(ctx.response, 200, app.view(key));
  }),
  writingRoute("GET " + path + "/updates", exact("GET", path + "/updates"), (ctx, key, api) => stream(ctx, key, api)),
  writingRoute(
    "GET " + path + "/:id/attachments/:index",
    pattern("GET", /^\/api\/v1\/letters\/([^/]+)\/attachments\/(\d+)$/u),
    (ctx, key, api, m) =>
      sendMailAttachment(ctx, api.store.attachment(key, receipt(m), Number(m[2])), () => api.store.active(key)),
  ),
  writingRoute(
    "GET " + path + "/:id/events",
    pattern("GET", /^\/api\/v1\/letters\/([^/]+)\/events$/u),
    (ctx, key, api, m) => stream(ctx, key, api, receipt(m)),
  ),
  writingRoute(
    "POST " + path + "/:id/read",
    pattern("POST", /^\/api\/v1\/letters\/([^/]+)\/read$/u),
    ({ response }, key, api, m) => {
      api.store.markRead(key, receipt(m));
      api.tick();
      sendEmpty(response, 204);
    },
  ),
  writingRoute(
    "GET " + path + "/:id",
    pattern("GET", /^\/api\/v1\/letters\/([^/]+)$/u),
    ({ response }, key, api, m) => {
      const detail = api.store.read(key, receipt(m));
      if (!detail) throw missing();
      sendJson(response, 200, detail);
    },
  ),
];
