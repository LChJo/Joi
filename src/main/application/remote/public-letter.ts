import { maskSecretText } from "../partners/agent-conversation-presentation.js";

export function letterText(value: string) {
  return maskSecretText(value).replace(/joi_(?:mail|hook)_[\w-]{43}/gu, "[redacted]");
}

// A public reply may contain public links, but must not carry the desktop's local file references.
export function publicLetterText(value: string) {
  return letterText(value)
    .replace(/(["'`])(?:file:\/\/|[a-z]:[\\/]|\\\\|\/(?!\/))[^"'`\r\n]*\1/giu, "[local file]")
    .replace(/(?:[a-z]:\\|\\\\)(?:[^\\/<>:"|?*\r\n，。；）)]+\\)+[^\s<>"|，。；）)]+/giu, "[local file]")
    .replace(
      /(?:file:\/\/|(?<![\w])[a-z]:[\\/]|\\\\)(?:[^<>"|\s\\/，。；）)]+[\\/])*[^\s<>"|，。；）)]+/giu,
      "[local file]",
    )
    .replace(/(?<![:/\p{L}\p{N}._-])\/(?!\/)(?:[^\s/<>`"']+\/)+[^\s<>`"']*/gu, "[local file]");
}
