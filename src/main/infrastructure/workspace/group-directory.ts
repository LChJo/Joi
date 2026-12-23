import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { GroupDirectory } from "../../application/ports/desktop-chat.js";
import { DomainError } from "../../domain/errors.js";

export async function resolveGroupDirectory(selected: string): Promise<GroupDirectory> {
  const rootPath = isAbsolute(selected) ? await realpath(selected).catch(() => "") : "";
  if (!rootPath || !(await stat(rootPath).catch(() => null))?.isDirectory()) {
    throw new DomainError("chat_directory_unavailable", "Choose an existing folder and try again.");
  }
  return { rootPath, displayName: basename(selected) || basename(rootPath) || "Workspace" };
}
