import { sendMailAttachment } from "./mail-attachment.js";
import type { MailCommand } from "../../../../shared/mailbox.js";
import { HttpError, optionalStringArray, readJson, sendEmpty, sendJson, stringField } from "../http-core.js";
import { exact, pattern, type RouteContext, type RouteDefinition } from "../route-types.js";

function mailbox(ctx: RouteContext) {
  if (!ctx.dependencies.mailbox) throw new HttpError("mail_unavailable", "Mail is unavailable.", 503);
  return ctx.dependencies.mailbox;
}
const invalid = () => new HttpError("mail_invalid", "Invalid mail action.", 400);

function command(body: Record<string, unknown>): MailCommand {
  const action = stringField(body, "action"),
    id = stringField(body, "id");
  if (action === "send" || action === "draft") {
    const attachmentIds = optionalStringArray(body, "attachmentIds");
    const message = {
      ...(attachmentIds ? { attachmentIds } : {}),
      id,
      from: stringField(body, "from"),
      to: stringField(body, "to"),
      subject: stringField(body, "subject"),
      body: stringField(body, "body"),
      ...(body.replyTo === undefined ? {} : { replyTo: stringField(body, "replyTo") }),
    };
    if (action === "draft") return { action, ...message };
    const origin = body.origin;
    if (
      origin !== undefined &&
      (!origin ||
        typeof origin !== "object" ||
        Array.isArray(origin) ||
        ("goalId" in origin && (typeof origin.goalId !== "string" || !origin.goalId)))
    )
      throw invalid();
    return {
      action,
      ...message,
      ...(origin ? { origin: "goalId" in origin && typeof origin.goalId === "string" ? { goalId: origin.goalId } : {} } : {}),
    };
  }
  const owner = stringField(body, "owner");
  if (action === "archive" && typeof body.archived === "boolean") return { action, id, owner, archived: body.archived };
  if (
    action === "read" ||
    action === "discard" ||
    action === "keep" ||
    action === "hide" ||
    action === "open" ||
    action === "retry"
  )
    return { action, id, owner };
  throw invalid();
}

export const DESKTOP_MAIL_ROUTES: RouteDefinition[] = [
  {
    auth: "read",
    id: "GET /api/v1/desktop-mail",
    match: exact("GET", "/api/v1/desktop-mail"),
    handle(ctx) {
      const owner = ctx.url.searchParams.get("owner");
      if (!owner) throw invalid();
      sendJson(ctx.response, 200, mailbox(ctx).read(owner));
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/desktop-mail/:id/attachments/:index",
    match: pattern("GET", /^\/api\/v1\/desktop-mail\/([^/]+)\/attachments\/(\d+)$/u),
    async handle(ctx, m) {
      if (m === "exact" || !m[1]) throw invalid();
      let id: string;
      try {
        id = decodeURIComponent(m[1]);
      } catch {
        throw invalid();
      }
      await sendMailAttachment(ctx, mailbox(ctx).attachment(id, Number(m[2])));
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/desktop-mail",
    match: exact("POST", "/api/v1/desktop-mail"),
    async handle(ctx) {
      mailbox(ctx).write(command(await readJson(ctx.request)));
      sendEmpty(ctx.response, 204);
    },
  },
];
