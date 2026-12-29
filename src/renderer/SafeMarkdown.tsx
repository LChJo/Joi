import { isValidElement, memo, useMemo, type ReactNode } from "react";
import renderMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { currentLocale, t, useI18n } from "./i18n";
import { hasImageReference, messageImagePath } from "../shared/message-images";
import { MessageImage } from "./MessageImage";
import { MessagePath } from "./MessagePath";
import { markdownPaths } from "./markdown-paths";
import { MarkdownTable } from "./MarkdownTable";
import { MarkdownRenderCache } from "./markdown-render-cache";

const COMPONENTS: Components = {
  table: MarkdownTable,
  span: ({ node, children }) => node?.properties.dataMessagePath && typeof children === "string"
    ? <MessagePath path={children} /> : <span>{children}</span>,
  a: ({ href, children }) => href !== undefined && /^https?:\/\//iu.test(href) ? <a href={href} rel="noreferrer" target="_blank">{children}</a> : <span>{children}</span>,
  img: ({ alt, src }) => <MessageImage alt={alt} src={typeof src === "string" ? src : undefined} />,
  code: ({ children, className }) => typeof children === "string" && !className && messageImagePath(children)
    ? <MessageImage src={children} literal={children} />
    : <code className={className}>{children}</code>,
};
const PLUGINS = [remarkGfm];
const POLICY_VERSION = "safe-markdown-v4";
const cache = new MarkdownRenderCache();

// The synchronous react-markdown entry point returns a pure tree without hooks.
function parse(body: string) {
  return renderMarkdown({
    components: COMPONENTS, remarkPlugins: PLUGINS, rehypePlugins: [markdownPaths], skipHtml: true, children: body,
    urlTransform: (url, key, node) => node.tagName === "img" && key === "src" ? url : defaultUrlTransform(url),
  });
}

const PREVIEW_BLOCKS = new Set(["blockquote", "br", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre", "table", "tbody", "td", "th", "thead", "tr", "ul"]);

/** A preview reads the safe tree without mounting the hidden document. */
function previewText(tree: ReactNode, limit: number): string {
  let text = "", pendingSpace = false, visited = 0;
  function append(value: string): boolean {
    for (const character of value) {
      if (/\s/u.test(character)) { pendingSpace = text.length > 0; continue; }
      if (pendingSpace && text.length < limit) text += " ";
      pendingSpace = false;
      if (text.length + character.length > limit) return false;
      text += character;
    }
    return true;
  }
  function visit(node: ReactNode, depth: number): boolean {
    if (depth > 32 || ++visited > 256) return false;
    if (typeof node === "string") return append(node);
    else if (Array.isArray(node)) { for (const child of node) if (!visit(child as ReactNode, depth)) return false; }
    else if (isValidElement<{ children?: ReactNode; alt?: string }>(node)) {
      if (node.type === COMPONENTS.img) return append(`${t("home.image")}${node.props.alt === undefined || node.props.alt === "" ? "" : `：${node.props.alt}`}]`);
      else {
        const block = node.type === MarkdownTable || (typeof node.type === "string" && PREVIEW_BLOCKS.has(node.type));
        if (block) append(" ");
        if (!visit(node.props.children, depth + 1)) return false;
        if (block) append(" ");
      }
    }
    return true;
  }
  const complete = visit(tree, 0);
  return text.trimEnd() + (complete ? "" : "…");
}

interface InlineProps {
  children?: ReactNode;
  node?: { position?: { start: { offset?: number }; end: { offset?: number } } };
}

// Questions are plain text, including literal punctuation and line breaks. Mount only actual image
// nodes at the parser's source offsets, never a second copy of the whole formatted answer.
export function ImageText({ children, imagesOnly = false }: { children: string; imagesOnly?: boolean }) {
  const locale = currentLocale();
  return useMemo(() => {
    if (!hasImageReference(children)) return imagesOnly ? null : children;
    const result: ReactNode[] = [];
    let offset = 0;
    const visit = (node: ReactNode) => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!isValidElement<InlineProps>(node) || node.type === "pre") return;
      const props = node.props;
      const image = node.type === COMPONENTS.img ||
        (node.type === COMPONENTS.code && typeof props.children === "string" && messageImagePath(props.children));
      if (image) {
        const pos = props.node?.position;
        const start = pos?.start.offset, end = pos?.end.offset;
        if (start === undefined || end === undefined || start < offset) return;
        if (!imagesOnly) result.push(children.slice(offset, start));
        result.push(<span className="message-image-inline" key={start}>{node}</span>);
        offset = end;
      } else visit(props.children);
    };
    visit(cache.getOrCreate(children, locale, POLICY_VERSION, parse));
    if (!imagesOnly) result.push(children.slice(offset));
    return result;
  }, [children, imagesOnly, locale]);
}

export const SafeMarkdown = memo(function SafeMarkdown({ children, preview = false }: { children: string; preview?: boolean | "compact" }) {
  useI18n();
  const locale = currentLocale();
  return useMemo(() => {
    const node = cache.getOrCreate(children, locale, POLICY_VERSION, parse);
    return preview ? previewText(node, preview === "compact" ? 48 : 320) : node;
  }, [children, locale, preview]);
});
