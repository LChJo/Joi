// The size limit applies to serialized JSON, including escaping and control characters.
const bytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;

export function textPages(text: string, available: number): string[] {
  if (bytes(text) <= available) return [text];
  const parts: string[] = [];
  let part = "",
    size = 0;
  for (const ch of text) {
    const width = bytes(ch);
    if (size + width > available && part) {
      parts.push(part);
      part = "";
      size = 0;
    }
    part += ch;
    size += width;
  }
  parts.push(part);
  return parts;
}

function isTableDivider(line: string) {
  if (!line.includes("|")) return false;
  return line
    .trim()
    .replace(/^\||\|$/gu, "")
    .split("|")
    .every((cell) => /^:?-+:?$/u.test(cell.trim()));
}

const lineBreakBytes = bytes("\n");

function pager(available: number) {
  const parts: string[] = [];
  let blocks: string[] = [],
    size = 0,
    tables = 0;
  function flush() {
    if (blocks.length) parts.push(blocks.join("\n"));
    blocks = [];
    size = 0;
    tables = 0;
  }
  return {
    add(block: string, table = false) {
      const length = bytes(block);
      // A Feishu rich text component renders up to four Markdown tables.
      if (size + lineBreakBytes + length > available || (table && tables === 4)) flush();
      size += (blocks.length ? lineBreakBytes : 0) + length;
      blocks.push(block);
      if (table) tables++;
    },
    finish() {
      flush();
      return parts;
    },
  };
}

// A page is a separate Markdown document. Repeat the fence or table header on continuation pages.
function blockPages(lines: string[], available: number, before: string, after: string) {
  const room = available - bytes(before) - bytes(after);
  // A header may itself leave less room than one JSON-escaped character.
  if (room < 6) return textPages(before + lines.join("\n") + after, available);
  const body = pager(room);
  for (const line of lines) {
    for (const part of textPages(line, room)) body.add(part);
  }
  return body.finish().map((page) => before + page + after);
}

export function markdownPages(source: string, available: number) {
  // Card markup can notify actual users. Keep mentions from the reply inert.
  const text = source.replace(/<(?=\/?at\b)/giu, "&lt;").replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  const pages = pager(available);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    const table = !marker && line.includes("|") && isTableDivider(lines[i + 1] ?? "");
    if (!marker && !table) {
      for (const part of textPages(line, available)) pages.add(part);
      continue;
    }
    const start = i;
    let closed = false;
    if (marker) {
      while (i + 1 < lines.length) {
        const candidate = (lines[++i] ?? "").trim();
        if (candidate.startsWith(marker) && /^(`+|~+)$/u.test(candidate)) {
          closed = true;
          break;
        }
      }
    } else {
      i++;
      while (lines[i + 1]?.includes("|")) i++;
    }
    const block = lines.slice(start, i + 1).join("\n");
    if (bytes(block) <= available) {
      pages.add(block, table);
      continue;
    }
    const firstRow = start + (table ? 2 : 1);
    const rows = lines.slice(firstRow, closed ? i : i + 1);
    const prefix = lines.slice(start, firstRow).join("\n") + "\n";
    const suffix = marker ? "\n" + marker : "";
    for (const part of blockPages(rows, available, prefix, suffix)) pages.add(part, table);
  }
  return pages.finish().filter((page) => page.trim());
}
