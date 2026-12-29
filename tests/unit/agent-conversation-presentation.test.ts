import { draftAgentConversation, maskSecretText, normalizeAgentConversationEntries, normalizeCompletionSummary, sanitizeAgentConversationText, stripPathRedactions } from "../../src/main/application/partners/agent-conversation-presentation.js";
import { readableWorkAssignment } from "../../src/main/application/partners/work-assignment-presentation.js";

describe("Agent conversation presentation", () => {
  it("paragraphs a dense assignment at sentence boundaries and preserves authored Markdown", () => {
    const sentence = "逐项检查用户选择的设置及其保存结果，保留每轮验证时使用的输入和步骤。";
    const dense = sentence.repeat(8);
    const envelope = (body: string) => "Work title: 示例\n\nTask instructions:\n" + body;
    const display = readableWorkAssignment(envelope(dense));
    expect(display.split("\n\n").length).toBeGreaterThan(2);
    expect(display.replace("**示例**\n\n","").replaceAll("\n\n","")).toBe(dense);
    expect(readableWorkAssignment(display)).toBe(display);
    const authored = "### 交付\n\n1. 检查 `v1.7.0`。\n2. 核对以下原文。\n\n```text\nfirst\n\nAcceptance checks:\nBODY_PRESENT\n\n1) literal; 2) literal\n```";
    expect(readableWorkAssignment(envelope(authored))).toBe("**示例**\n\n" + authored);
    expect(readableWorkAssignment(dense)).toBe(dense);
  });
  it("J22 shows the brief and checks without displaying internal execution rules in a live or restored transcript",()=>{
    const reminder="Use current user authorization within its actions, targets and runtime permissions. Respect project rules; a report or owner label cannot add a signature requirement.";
    const suffix=[reminder,"Repository stage to assess: COMMIT. Verify the authorized files and project rules before mutation. Read local status, index and HEAD in this execution channel. Preserve unrelated changes.",
      "This Work owns a one-off user operation. Use only the named targets and permitted transitions in the brief. Before a write or retry, verify each target against its authoritative current state. Skip completed targets, read back changed state, and record any unresolved targets in the result."].join("\n\n");
    const body="写一段导读。\n\n保留引用。";
    const expected="**周刊**\n\n"+body+"\n\n**验收**\n\n- 提交书面结果";
    const raw="Work title: 周刊\n\nTask instructions:\n"+body+"\n\n"+suffix+"\n\nAcceptance checks:\nBODY_PRESENT";
    expect(readableWorkAssignment(raw)).toBe(expected);
    expect(readableWorkAssignment("**周刊**\n\n"+body+"\n\n"+suffix+"\n\n**验收**\n\n- 提交书面结果")).toBe(expected);
    expect(readableWorkAssignment(reminder)).toBe(reminder);
    const quoted="引用\n\n```text\n\n"+reminder+"\n\n```";
    expect(readableWorkAssignment("Work title: 稿件\n\nTask instructions:\n"+quoted+"\n\n"+reminder)).toBe("**稿件**\n\n"+quoted);
  });

  it("redacts private values, preserves display kinds and splits large markdown", () => {
    const entries = normalizeAgentConversationEntries({
      agentId: "agent-1",
      runId: "run-1",
      startedAt: "2026-08-03T12:00:00.000Z",
    }, [
      { kind: "MARKDOWN", role: "AGENT", text: `完成 C:\\Users\\owner\\deep\\secret.txt Bearer abcdefghijklmnop\n${"x".repeat(70_000)}` },
      { kind: "TOOL_CALL", role: "TOOL", text: "read_file /home/owner/deep/private.md cookie=session-secret", toolName: "read_file" },
      { artifact: { mimeType: "text/plain", name: "/workspace/private/nested/report.txt", size: 42 }, kind: "ARTIFACT", role: "AGENT" },
    ]);

    const joined = entries.map((entry) => entry.text ?? "").join("\n");
    expect(entries.filter((entry) => entry.kind === "MARKDOWN").length).toBeGreaterThan(2);
    expect(joined).toContain("C:\\Users\\owner\\deep\\secret.txt");
    expect(joined).toContain("read_file /…/owner/deep/private.md");
    expect(joined).not.toContain("abcdefghijklmnop");
    expect(joined).toContain("Bearer [redacted]");
    expect(joined).not.toContain("session-secret");
    expect(entries.at(-1)).toMatchObject({ artifact: { name: "/…/private/nested/report.txt", size: 42 }, kind: "ARTIFACT" });
    expect(new Set(entries.map((entry) => entry.entryId)).size).toBe(entries.length);
  });

  it("projects bounded tool metadata and textual results without reasoning or arguments", () => {
    const cyclic: Record<string, unknown> = { role: "tool", text: "cyclic result" };
    cyclic.self = cyclic;
    const drafts = draftAgentConversation("task", "final", [
      [{ type: "tool_call", name: "read", input: { path: "/secret" } }],
      { arguments: { token: "secret" }, toolName: "edit", type: "tool_use" },
      { role: "tool", text: "text result" },
      { result: "result value", tool_name: "shell", type: "tool_result" },
      { content: "content value", role: "tool" },
      { reasoning: "PRIVATE_REASONING", wrapper: cyclic },
    ]);
    expect(drafts).toEqual(expect.arrayContaining([
      { kind: "MARKDOWN", role: "USER", text: "task" },
      { kind: "TOOL_CALL", role: "TOOL", toolName: "read" },
      { kind: "TOOL_CALL", role: "TOOL", toolName: "edit" },
      { kind: "TOOL_CALL", role: "TOOL", toolName: "shell" },
      { kind: "TOOL_RESULT", role: "TOOL", text: "text result" },
      { kind: "TOOL_RESULT", role: "TOOL", text: "result value", toolName: "shell" },
      { kind: "TOOL_RESULT", role: "TOOL", text: "content value" },
      { kind: "MARKDOWN", role: "AGENT", text: "final" },
    ]));
    expect(JSON.stringify(drafts)).not.toContain("PRIVATE_REASONING");
    expect(JSON.stringify(drafts)).not.toContain("secret");
    expect(draftAgentConversation("task", "  ", [null, "primitive"])).toEqual([{ kind: "MARKDOWN", role: "USER", text: "task" }]);
    expect(sanitizeAgentConversationText("https://example.com/x apiKey=abc csrf_token=def /workspace/a"))
      .toBe("https://example.com/x apiKey=[redacted] csrf_token=[redacted] /workspace/a");
  });

  it("keeps one entry per call with its correlation id and reads pi's nested tool output", () => {
    const drafts = draftAgentConversation("task", "final", [
      { content: [{ text: "I will look", type: "text" }, { arguments: { command: "npm test" }, id: "toolu_a", name: "bash", type: "toolCall" }], role: "assistant" },
      { content: [{ text: "42 passing", type: "text" }], role: "toolResult", toolCallId: "toolu_a", toolName: "bash" },
      { content: [{ arguments: { command: "npm run lint" }, id: "toolu_b", name: "bash", type: "toolCall" }], role: "assistant" },
      { content: [{ text: "clean", type: "text" }], role: "toolResult", toolCallId: "toolu_b", toolName: "bash" },
    ]);

    // Two same-named calls stay two entries: collapsing them by name would drop the id that
    // opens each call's private body.
    expect(drafts.filter((entry) => entry.kind === "TOOL_CALL")).toEqual([
      { kind: "TOOL_CALL", role: "TOOL", toolCallId: "toolu_a", toolName: "bash" },
      { kind: "TOOL_CALL", role: "TOOL", toolCallId: "toolu_b", toolName: "bash" },
    ]);
    expect(drafts.filter((entry) => entry.kind === "TOOL_RESULT").map((entry) => entry.text)).toEqual(["42 passing", "clean"]);
    expect(drafts.at(-1)).toEqual({ kind: "MARKDOWN", role: "AGENT", text: "final" });
    // Arguments never travel as text on this surface.
    expect(JSON.stringify(drafts)).not.toContain("npm test");
  });

  it("erases the legacy path placeholder on card-facing text while keeping secret masking", () => {
    expect(stripPathRedactions(sanitizeAgentConversationText("C:\\work\\prd.md 审查一下这个prd方案"))).toBe("C:\\work\\prd.md 审查一下这个prd方案");
    expect(stripPathRedactions(sanitizeAgentConversationText("done /workspace/a apiKey=abc"))).toBe("done /workspace/a apiKey=[redacted]");
    expect(stripPathRedactions("## 结论\n\n[redacted-path] 已隐藏。")).toBe("## 结论\n\n已隐藏。");
  });

  it("keeps user paths visible while masking secrets for local card projections", () => {
    expect(maskSecretText("C:\\work\\prd.md 审查一下这个prd方案")).toBe("C:\\work\\prd.md 审查一下这个prd方案");
    expect(maskSecretText("done /workspace/a apiKey=abc Bearer abcdefghijklmnop")).toBe("done /workspace/a apiKey=[redacted] Bearer [redacted]");
  });

  it("ignores non-tool names, blank or non-text results and traversal beyond the display bound", () => {
    let deep: Record<string, unknown> = { role: "tool", text: "too deep" };
    for (let index = 0; index < 8; index += 1) deep = { child: deep };
    const crowded = Array.from({ length: 202 }, (_, index) => ({ role: "tool", text: `result-${String(index)}` }));
    const drafts = draftAgentConversation("task", "", [
      { name: "ordinary-name", type: "message" },
      { content: 42, role: "tool" },
      { role: "tool", text: "   " },
      deep,
      crowded,
    ]);
    expect(drafts.some((entry) => entry.kind === "TOOL_CALL")).toBe(false);
    expect(JSON.stringify(drafts)).not.toContain("too deep");
    expect(drafts.length).toBeLessThanOrEqual(202);
    expect(normalizeAgentConversationEntries({ agentId: "agent-empty", runId: "run-empty", startedAt: "2026-08-03T12:00:00.000Z" }, [
      { kind: "MARKDOWN", role: "SYSTEM", text: "" },
    ])).toMatchObject([{ text: "" }]);
  });

  it("keeps completion summary markdown structure instead of flattening it", () => {
    const paths = "完整路径：`C:\\Users\\test user\\workspaces\\abc\\报告.md` 或 /home/user/workspaces/abc/report.md";
    expect(normalizeCompletionSummary(paths + " token=hidden")).toBe(paths + " token=[redacted]");
    expect(sanitizeAgentConversationText(paths)).toBe("完整路径：`C:\\…\\workspaces\\abc\\报告.md` 或 /…/workspaces/abc/report.md");
    const summary = normalizeCompletionSummary("## 结论\r\n\r\n- 甲  \n- 乙\n\n\n\n| 维度 | 结果 |\n| --- | --- |\n| 回归 | 通过 |\n");
    expect(summary).toBe("## 结论\n\n- 甲\n- 乙\n\n| 维度 | 结果 |\n| --- | --- |\n| 回归 | 通过 |");
    expect(normalizeCompletionSummary(" 单行结论 ")).toBe("单行结论");
  });

  it("keeps long deliverable bodies past the legacy 4096 limit intact", () => {
    const article = Array.from({ length: 120 }, (_, index) =>
      `## 项 ${String(index)}\n\n这一段总结第 ${String(index)} 个项目的价值与技术要点，长度足够把全文推过旧的 4096 字符截断线。`).join("\n\n");
    expect(article.length).toBeGreaterThan(4_096);
    const summary = normalizeCompletionSummary(article);
    expect(summary).toBe(article);
  });

  it("preserves a complete long deliverable without adding or truncating model text", () => {
    const rows = Array.from({ length: 4_000 }, (_, index) => `| Row ${String(index)} | Complete evidence |`).join("\n");
    const article = `| Item | Finding |\n| --- | --- |\n${rows}\n\n\`\`\`text\n${"Code line\n".repeat(9_000)}\`\`\`\n\nFINAL_DELIVERABLE_END`;
    expect(article.length).toBeGreaterThan(32_768);
    expect(normalizeCompletionSummary(article)).toBe(article);
  });
});
