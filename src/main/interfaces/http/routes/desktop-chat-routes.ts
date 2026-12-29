import type { ChatCommand, ChatManagement } from "../../../../shared/desktop-chat.js";
import { AuthError } from "../../../application/auth/auth-service.js";
import { sessionToken, HttpError, optionalStringArray, readJson, sendEmpty, sendJson, sendMessageJson, stringField } from "../http-core.js";
import { exact, pattern, type RouteContext, type RouteDefinition } from "../route-types.js";

function chat(ctx: RouteContext) {
  if (!ctx.dependencies.desktopChat) throw new HttpError("chat_unavailable", "Desktop chat is unavailable.", 503);
  return ctx.dependencies.desktopChat;
}
async function desktopOwner(ctx: RouteContext) {
  const session = await ctx.dependencies.auth.authenticate(sessionToken(ctx.request));
  if (session.kind !== "desktop") throw new AuthError("desktop_required", "Choose a directory on this computer.", 403);
  return session.sessionHash;
}

function invalid() {
  return new HttpError("chat_action_invalid", "Invalid chat operation.", 400);
}

export const DESKTOP_CHAT_ROUTES: RouteDefinition[] = [
  {
    auth: "write",
    id: "POST /api/v1/desktop-chat/directory",
    match: exact("POST", "/api/v1/desktop-chat/directory"),
    async handle(ctx) {
      const owner = await desktopOwner(ctx);
      const picker = ctx.dependencies.directoryPicker;
      if (!picker) throw new HttpError("workbench_workspace_unavailable", "Directory selection is unavailable.", 503);
      const body = await readJson(ctx.request);
      const previous = body.previous === undefined ? undefined : stringField(body, "previous");
      sendJson(ctx.response, 200, await chat(ctx).chooseDirectory(owner, picker, previous, body.clear === true));
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/desktop-chat",
    match: exact("GET", "/api/v1/desktop-chat"),
    async handle(ctx) {
      const service = chat(ctx);
      const groups = ctx.url.searchParams.get("view") === "groups";
      const reader = ctx.dependencies.desktopOverview;
      const data = groups || !reader ? service.read(groups ? "groups" : undefined) : await reader.loadDesktopChat();
      if (!ctx.response.destroyed) sendMessageJson(ctx, 200, data);
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/desktop-chat/tasks/:goalId",
    match: pattern("GET", /^\/api\/v1\/desktop-chat\/tasks\/([^/]+)$/u),
    handle(ctx, match) {
      const raw = ctx.url.searchParams.get("cards");
      const cards = raw === null ? undefined : Number(raw);
      if (cards !== undefined && (!Number.isSafeInteger(cards) || cards < 1)) throw invalid();
      sendMessageJson(ctx, 200, chat(ctx).task(decodeURIComponent((match as RegExpExecArray)[1] ?? ""), cards));
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/desktop-chat/tasks/:goalId/conclusions/:workResultId",
    match: pattern("GET", /^\/api\/v1\/desktop-chat\/tasks\/([^/]+)\/conclusions\/([^/]+)$/u),
    handle(ctx, match) {
      const [, goalId, resultId] = match as RegExpExecArray;
      sendMessageJson(ctx, 200, chat(ctx).conclusion(decodeURIComponent(goalId ?? ""), decodeURIComponent(resultId ?? "")));
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/desktop-chat",
    match: exact("POST", "/api/v1/desktop-chat"),
    async handle(ctx) {
      const requestId = ctx.request.headers["idempotency-key"];
      if (typeof requestId !== "string") throw new HttpError("idempotency_key_required", "Idempotency-Key is required.", 400);
      const body = await readJson(ctx.request);
      const intent = stringField(body, "intent");
      if (intent !== "CREATE" && intent !== "AUTO" && intent !== "CHAT" && intent !== "TASK" && intent !== "ANSWER")
        throw invalid();
      const command: ChatCommand = { intent, text: stringField(body, "text"), requestId };
      for (const key of ["workbenchId", "fromGroup", "fromGoal", "directory", "scene"] as const) {
        if (body[key] !== undefined) command[key] = stringField(body, key);
      }
      if (body.partnerIds !== undefined) command.partnerIds = optionalStringArray(body, "partnerIds") ?? [];
      if (body.attachmentIds !== undefined) command.attachmentIds = optionalStringArray(body, "attachmentIds") ?? [];
      if (intent === "ANSWER") {
        command.questionId = stringField(body, "questionId");
        if (typeof body.version !== "number" || !Number.isSafeInteger(body.version)) throw invalid();
        command.version = body.version;
        if (body.onlyChat === true) command.onlyChat = true;
      }
      if (body.directorySelectionId !== undefined) {
        if (intent !== "CREATE") throw invalid();
        command.directorySelectionId = stringField(body, "directorySelectionId");
        sendJson(ctx.response, 200, await chat(ctx).send(command, await desktopOwner(ctx)));
        return;
      }
      sendMessageJson(ctx, 200, await chat(ctx).send(command));
    },
  },
  {
    auth: "write",
    id: "PATCH /api/v1/desktop-chat",
    match: exact("PATCH", "/api/v1/desktop-chat"),
    async handle(ctx) {
      const body = await readJson(ctx.request);
      const action = stringField(body, "action");
      if (
        action !== "archive" &&
        action !== "restore" &&
        action !== "rename" &&
        action !== "delete" &&
        action !== "members" &&
        action !== "invite"
      )
        throw invalid();
      const change: ChatManagement = { action, workbenchId: stringField(body, "workbenchId") };
      if (body.goalId !== undefined) change.goalId = stringField(body, "goalId");
      if (action === "rename") change.name = stringField(body, "name");
      if (body.scopeSummary !== undefined || body.profileAttachmentIds !== undefined) {
        if (action !== "rename" || change.goalId !== undefined) throw invalid();
        if (body.scopeSummary !== undefined) change.scopeSummary = stringField(body, "scopeSummary");
        const files = optionalStringArray(body, "profileAttachmentIds");
        if (files) change.profileAttachmentIds = files;
      }
      if (action === "members" || action === "invite") {
        if (body.goalId !== undefined || !Array.isArray(body.partnerIds)) throw invalid();
        change.partnerIds = optionalStringArray(body, "partnerIds") ?? [];
      }
      await chat(ctx).manage(change);
      sendEmpty(ctx.response, 204);
    },
  },
];
