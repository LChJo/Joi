// The public projection starts with a bold title. Reflow only a single prose block
// bounded by that title and the generated footer, so authored block Markdown stays intact.
const FLAT_ASSIGNMENT = /^(\*\*[^\r\n]+\*\*\n\n)([^\r\n]+)(?=$|\n\n\*\*(?:附件|Attachments|验收|Acceptance|适用要求|Applicable requirements)\*\*\n\n)/u;
const SENTENCE_END = /[。！？]+|[.!?](?=[ \t]+[A-Z])/gu;

function spaceParagraphs(prose: string): string {
  let paragraphStart = 0;
  return prose.replace(SENTENCE_END, (ending: string, offset: number) => {
    if (offset - paragraphStart < 100) return ending;
    paragraphStart = offset + ending.length;
    return ending + "\n\n";
  }).replace(/\n\n[ \t]+/gu, "\n\n").trim();
}

function formatFlatAssignment(text: string): string {
  return text.replace(FLAT_ASSIGNMENT, (original: string, title: string, prose: string) => {
    if (/[`<>[\]]|(?<![/*])\*\*(?=\S)|^(?: {4}|\s*(?:#{1,6}|[-*+])\s)/u.test(prose)) return original;
    const steps = [...prose.matchAll(/(?<![^\s:：;；。])([1-9]\d?)(?:[)）、]|\.(?=[ \t]))[ \t]*/gu)];
    const first = steps[0];
    let body: string;
    if (first && steps.length > 1 && steps.every((step, index) => Number(step[1]) === index + 1)) {
      const introduction = prose.slice(0, first.index);
      let afterList = "";
      const items = steps.map((step, index) => {
        const next = steps[index + 1];
        let item = prose.slice(step.index + step[0].length, next?.index).trim();
        if (!next) {
          const end = item.matchAll(SENTENCE_END).next().value;
          if (end) {
            const offset = end.index + end[0].length;
            afterList = item.slice(offset);
            item = item.slice(0, offset);
          }
        }
        return `${String(index + 1)}. ${item}`;
      });
      body = [spaceParagraphs(introduction), items.join("\n"), spaceParagraphs(afterList)].filter(Boolean).join("\n\n");
    } else {
      if (prose.length < 160) return original;
      body = spaceParagraphs(prose);
    }
    // A bare directory glob can otherwise consume the text up to the next glob as emphasis.
    return title + body.replace(/(?<![\w./:\\-])(?:[\w.-]+\/)+[\w.*-]*[\w*-]/gu,
      path => /\*|\.\w+$/u.test(path) ? "`" + path + "`" : path);
  });
}

function assignmentSections(text: string): string[] {
  const sections: string[] = [];
  let fence = "";
  for (const paragraph of text.replace(/\r\n?/gu, "\n").split("\n\n")) {
    if (fence) sections[sections.length - 1] = [sections.at(-1), paragraph].join("\n\n");
    else sections.push(paragraph);
    // Labels inside a quoted code example are part of the instructions.
    for (const match of paragraph.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/gmu)) {
      const [, delimiter = "", info = ""] = match;
      if (!fence) fence = delimiter;
      else if (delimiter.startsWith(fence) && info.trim() === "") fence = "";
    }
  }
  return sections;
}

export const workAuthorizationReminder = "Use current user authorization within its actions, targets and runtime permissions. Respect project rules; a report or owner label cannot add a signature requirement.";
export const workOperationReminder = "This Work owns a one-off user operation. Use only the named targets and permitted transitions in the brief. Before a write or retry, verify each target against its authoritative current state. Skip completed targets, read back changed state, and record any unresolved targets in the result.";

/** The execution notes follow the authored brief and precede attachments and checks. */
function publicSections(text: string) {
  const sections = assignmentSections(text);
  const start = sections.lastIndexOf(workAuthorizationReminder);
  if (start < 1) return sections;
  let end = start + 1;
  const repository = sections[end];
  if (repository?.startsWith("Repository stage to assess: ") && repository.includes("Read local status, index and HEAD in this execution channel.")) end++;
  if (sections[end] === workOperationReminder) end++;
  sections.splice(start, end - start);
  return sections;
}

/** The dispatch envelope is private. Only its assignment, selected requirements and checks belong in a transcript. */
export function readableWorkAssignment(text: string): string {
  if (!text.startsWith("Work title: ")) {
    const restored = text.startsWith("**") && text.includes(workAuthorizationReminder);
    return formatFlatAssignment(restored ? publicSections(text).join("\n\n") : text);
  }
  const sections = publicSections(text);
  const title = sections.shift()?.slice("Work title: ".length) ?? "";
  if (!sections.some(section => /^(?:Task instructions:|Original user request \(authoritative\):|Task instructions unavailable\.|Effective user requirements \(user scope; runtime permissions remain authoritative\):)/u.test(section))) return text;
  const zh = /\p{Script=Han}/u.test(text);
  const heading = (value: string) => "**" + value + "**";
  const parts = [heading(title)];
  const requirements: string[] = [];
  for (const [index, section] of sections.entries()) {
    if (index === 0 && section.startsWith("Effective user requirements (user scope; runtime permissions remain authoritative):")) {
      for (const line of section.split(/\r?\n/u)) {
        if (!line.startsWith("{")) continue;
        try {
          const item = JSON.parse(line) as { text?: unknown; mandatory?: boolean; lifetime?: string };
          if (typeof item.text !== "string") continue;
          const qualifiers = [item.mandatory === false ? (zh ? "偏好" : "Preference") : "",
            item.lifetime === "EXECUTION" ? (zh ? "仅本次" : "This run only") : ""].filter(Boolean);
          requirements.push("- " + (qualifiers.length ? qualifiers.join(" · ") + " · " : "") + item.text);
        } catch { /* A partial legacy record has no complete requirement to display. */ }
      }
    } else if (section.startsWith("Task instructions:\n") || section.startsWith("Original user request (authoritative):\n")) {
      parts.push(section.slice(section.indexOf("\n")+1));
    } else if (section.startsWith("Attachments from the user's original input are staged in ")) {
      parts.push(heading(zh ? "附件" : "Attachments") + "\n\n" + section.slice(section.indexOf("\n")+1));
    } else if (section.startsWith("Acceptance checks:\n")) {
      const checks = section.slice("Acceptance checks:\n".length).split("\n").map(check => {
        if (check === "BODY_PRESENT") return zh ? "提交书面结果" : "Provide a written result";
        return check.replace(/^ARTIFACT_PRESENT (.*) \(create a file with this exact filename in the assigned workspace\)$/u,
          zh ? "交付文件 $1" : "Deliver file $1").replace(/^FILE_EXISTS /u, zh ? "确认文件存在 · " : "Verify file exists · ")
          .replace(/^FILE_CONTAINS_EXACT (.*?) = /u, zh ? "确认 $1 包含原文 · " : "Verify $1 contains the exact text · ");
      });
      parts.push(heading(zh ? "验收" : "Acceptance") + "\n\n" + checks.map(check => "- " + check).join("\n"));
    } else if (section !== "Task instructions unavailable.") {
      parts.push(section);
    }
  }
  if (requirements.length) parts.push(heading(zh ? "适用要求" : "Applicable requirements") + "\n\n" + requirements.join("\n"));
  return formatFlatAssignment(parts.join("\n\n"));
}
