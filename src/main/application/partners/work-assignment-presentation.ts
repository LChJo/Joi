/** The dispatch envelope is private. Only its assignment, selected requirements and checks belong in a transcript. */
export function readableWorkAssignment(text: string): string {
  if (!text.startsWith("Work title: ")) return text;
  const sections = text.replace(/\r\n?/gu, "\n").split("\n\n");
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
  return parts.join("\n\n");
}
