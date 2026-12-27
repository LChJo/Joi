export const imageSources = ["WORK", "RUN", "GOAL", "CONVERSATION"] as const;
export type MessageImageSource = (typeof imageSources)[number];
export interface MessageImageRequest {
  source: MessageImageSource;
  sourceId: string;
  path: string;
}
export interface MessageImageDto {
  dataUrl: string;
}

export function hasImageReference(text: string) {
  return text.includes("![") || (text.includes("`") && /\.(?:png|jpe?g|gif|webp|bmp)`/iu.test(text));
}

// A list or accessibility label can end in the middle of a data URL.
export function imageLabels(text: string): string {
  return text.includes("![")
    ? text.replace(/!\[([^\]\n]*)\]\((?:<[^>\n]+>\)|data:image\/[^)\n]*(?:\)|$)|[^)\n]+\))/giu, "$1")
    : text;
}

const types = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  gif: "image/gif", bmp: "image/bmp",
} as const;

// Only ordinary, portable workspace-relative filenames may trigger an automatic local read.
export function messageImagePath(value: string) {
  const name = value.replace(/^(?:\.\/)+/u, "");
  if (/[\\\p{Cc}:?#<>|"*]/u.test(name) || name.split("/").some(part =>
    !part || /[. ]$/u.test(part) || /^\.git$/iu.test(part)
    || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(part))) return;
  const ext = /\.([a-z]+)$/iu.exec(name)?.[1]?.toLowerCase();
  if (!ext || !Object.hasOwn(types,ext)) return;
  return { name, type: types[ext as keyof typeof types] };
}

export function matchesRaster(type: string, bytes: Uint8Array): boolean {
  const at = (i: number, ...signature: number[]) => signature.every((v, j) => bytes[i + j] === v);
  switch (type) {
    case "image/png": return at(0,137,80,78,71,13,10,26,10);
    case "image/jpeg": return at(0,255,216,255);
    case "image/webp": return at(0,82,73,70,70) && at(8,87,69,66,80);
    case "image/gif": return at(0,71,73,70,56) && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97;
    case "image/bmp": return at(0,66,77);
    default: return false;
  }
}
