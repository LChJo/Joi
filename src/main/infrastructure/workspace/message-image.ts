import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { matchesRaster, type MessageImageDto } from "../../../shared/message-images.js";
import { DomainError } from "../../domain/errors.js";

export function missingMessageImage() {
  return new DomainError("message_image_not_found", "This image is not available in this workspace.");
}

export async function readMessageImage(root: string, file: { name: string; type: string }): Promise<MessageImageDto> {
  try {
    // Run directories are captured as canonical paths. Never follow a replacement root or alias.
    const target = path.resolve(root, file.name);
    const relative = path.relative(root, target);
    if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes("..")
      || path.relative(target, await realpath(target)) !== "") throw missingMessageImage();
    const before = await lstat(target, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n) throw missingMessageImage();
    const handle = await open(target, "r");
    try {
      const opened = await handle.stat({ bigint: true });
      if (opened.dev !== before.dev || opened.ino !== before.ino || !opened.isFile() || opened.nlink !== 1n
        || path.relative(target, await realpath(target)) !== "") throw missingMessageImage();
      const header = Buffer.alloc(12);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (!matchesRaster(file.type, header.subarray(0,bytesRead))) throw missingMessageImage();
      const bytes = await handle.readFile();
      if (!matchesRaster(file.type, bytes)) throw missingMessageImage();
      return { dataUrl: `data:${file.type};base64,${bytes.toString("base64")}` };
    } finally {
      await handle.close();
    }
  } catch {
    throw missingMessageImage();
  }
}
