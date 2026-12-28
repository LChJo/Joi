type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value && typeof value === "object" ? value as Fields : {};
const text = (value: unknown) => typeof value === "string" ? value : "";
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function contentOf(item: Fields) {
  const raw = fields(item.body).content;
  try {
    return fields(typeof raw === "string" ? JSON.parse(raw) as unknown : raw);
  } catch {
    return {};
  }
}

function richText(content: Fields) {
  const post = Array.isArray(content.content) ? content :
    Object.values(content).map(fields).find(locale => Array.isArray(locale.content));
  if (!post) return "";
  const rows = list(post.content).map(row => list(row).map(value => {
    const node = fields(value);
    switch (node.tag) {
      case "at": return "@" + (text(node.user_name) || "成员");
      case "img": return "[图片]";
      case "media": return "[视频]";
      case "a": return [text(node.text), text(node.href)].filter(Boolean).join(" ");
      default: return text(node.text);
    }
  }).join(""));
  return [text(post.title), ...rows].filter(Boolean).join("\n");
}

function render(item: Fields) {
  const content = contentOf(item);
  switch (item.msg_type) {
    case "text": {
      const names = new Map(list(item.mentions).map(fields).map(m => [text(m.key), text(m.name)]));
      return text(content.text).replace(/@_user_\d+/gu, key => {
        const name = names.get(key);
        return name ? "@" + name : key;
      });
    }
    case "post": return richText(content);
    case "image": return "[图片]";
    case "file": return "[文件] " + text(content.file_name);
    case "audio": return "[语音]";
    case "media": return "[视频]";
    default: return "";
  }
}

// A merged message can contain other merged messages. Only follow edges from this envelope.
export function forwardedText(origin: string, items: unknown): string {
  const messages = list(items).map(fields);
  if (!messages.some(m => m.message_id === origin && m.msg_type === "merge_forward" && !m.deleted)) return "";
  const children = new Map<string, Fields[]>();
  for (const item of messages) {
    const parent = text(item.upper_message_id);
    if (!parent || item.deleted) continue;
    const group = children.get(parent) ?? [];
    group.push(item);
    children.set(parent, group);
  }
  const seen = new Set([origin]);
  const speakers = new Map<string, number>();
  const lines: string[] = [];
  const stack = (children.get(origin) ?? []).reverse();
  while (stack.length) {
    const item = stack.pop();
    if (!item) break;
    const id = text(item.message_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (item.msg_type === "merge_forward") {
      stack.push(...(children.get(id) ?? []).reverse());
      continue;
    }
    const body = render(item).trim();
    if (!body) continue;
    const sender = fields(item.sender);
    const key = text(sender.id);
    if (key && !speakers.has(key)) speakers.set(key, speakers.size + 1);
    const speaker = text(sender.name) || (key ? "发言人 " + String(speakers.get(key)) : "发言人");
    lines.push(speaker + "：" + body);
  }
  return lines.join("\n");
}
