import { artifactDisposition, HttpError } from "../http-core.js";
import type { RouteContext } from "../route-types.js";

/** Only a scoped mailbox or receipt lookup may supply the internal file identifier. */
export async function sendMailAttachment(ctx: RouteContext, attachmentId: string | undefined, active?: () => boolean) {
  const store = ctx.dependencies.joiAttachments;
  if (!attachmentId || !store) throw new HttpError("mail_attachment_not_found", "Attachment not found.", 404);
  const file = await store.read(attachmentId).catch(() => undefined);
  if (active && !active()) throw new HttpError("letter_key_invalid", "Writing key inactive.", 401);
  if (!file) throw new HttpError("mail_attachment_not_found", "Attachment not found.", 404);
  ctx.response.writeHead(200, {
    "cache-control": "private, no-store",
    "content-disposition": artifactDisposition(file.filename, "attachment"),
    "content-length": file.bytes.byteLength,
    "content-type": "application/octet-stream",
    "x-content-type-options": "nosniff",
  });
  ctx.response.end(file.bytes);
}
