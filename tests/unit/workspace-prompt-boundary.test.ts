import { workspaceReadScopeLine, workspaceRootBoundaryLine } from "../../src/main/infrastructure/workspace/workspace-prompt-boundary.js";

describe("workspace root prompt boundary", () => {
  it("names the authoritative root and the acceptance-check constraint", () => {
    const line = workspaceRootBoundaryLine("I:\\work\\reports\\plugin");
    expect(line).toContain("Workspace root (authoritative): I:\\work\\reports\\plugin");
    expect(line).toContain("FILE_EXISTS");
    expect(line).toContain("FILE_CONTAINS_EXACT");
    expect(line).toContain("can never reference files outside it");
  });

  it("J28b tells partners how to include a scannable image in the waiting question", () => {
    const line = workspaceRootBoundaryLine("project");
    expect(line).toContain("![");
    expect(line).toContain("question");
    expect(line).toContain("QR");
    expect(line).toContain("relative");
    expect(workspaceRootBoundaryLine(undefined)).not.toContain("![");
  });

  it("keeps the legacy unavailable wording when there is no workspace", () => {
    expect(workspaceRootBoundaryLine(undefined)).toBe("Workspace: unavailable; workspace tools are disabled.");
  });
});

describe("workspace read scope line", () => {
  // The write-boundary prompt once buried "reading outside is allowed" among four prohibitions,
  // and partners concluded outside paths were off limits entirely (ADR 0024 追记). The line must
  // stay affirmative and engine-neutral: each engine prompt states its own write policy.
  it("states outside reads as a permission without implying a read restriction", () => {
    const line = workspaceReadScopeLine();
    expect(line).toContain("Reads are never confined");
    expect(line).toContain("inside or outside the workspace");
    expect(line).toContain("reading requires no permission");
    expect(line).not.toMatch(/do not|never read|refused|cannot read/i);
    expect(line).not.toContain("workspace boundary");
  });
});
