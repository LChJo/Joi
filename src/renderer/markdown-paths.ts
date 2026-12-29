import type { Element, ElementContent, Root } from "hast";

const absolute = /^(?:[a-z]:[\\/]|\/(?!\/))[^<>:"|?*\p{Cc}]+$/iu;
const inProse = /(?<![\p{L}\p{N}._:/\\-])(?:[a-z]:[\\/]|\/(?!\/))[^\s<>:"'|`?*，。；、！？（）()[\]{}]+/giu;

function pathNode(value: string): Element | undefined {
  if (!absolute.test(value) || value.includes("…") || value.split(/[\\/]/u).includes("..")) return;
  return { type: "element", tagName: "span", properties: { dataMessagePath: true }, children: [{ type: "text", value }] };
}

/** Inline code delimits a whole filename, including spaces. Prose paths end at punctuation. */
function markPaths(parent: Element | Root) {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child?.type === "element") {
      if (child.tagName !== "pre" && child.tagName !== "a") markPaths(child);
      continue;
    }
    if (child?.type !== "text") continue;
    const { value } = child;
    if (parent.type === "element" && parent.tagName === "code") {
      const path = pathNode(value);
      if (path) parent.children[i] = path;
      continue;
    }
    const nodes: ElementContent[] = [];
    let offset = 0;
    for (const match of value.matchAll(inProse)) {
      const text = match[0].replace(/[.,;!]+$/u, "");
      const path = pathNode(text);
      if (!path) continue;
      if (offset < match.index) nodes.push({ type: "text", value: value.slice(offset, match.index) });
      nodes.push(path);
      offset = match.index + text.length;
    }
    if (!offset) continue;
    if (offset < value.length) nodes.push({ type: "text", value: value.slice(offset) });
    parent.children.splice(i, 1, ...nodes);
    i += nodes.length - 1;
  }
}

export function markdownPaths() {
  return markPaths;
}
