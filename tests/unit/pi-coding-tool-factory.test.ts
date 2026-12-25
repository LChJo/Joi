import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBashToolDefinition, createEditToolDefinition, createFindToolDefinition,
  createGrepToolDefinition, createLsToolDefinition, createReadToolDefinition,
  createWriteToolDefinition,
} from "@joi-pi/pi-coding-agent";

import { BuiltinPiCodingToolFactory } from "../../src/main/infrastructure/pi/pi-coding-tool-factory.js";

// Every case spawns real `node -e` subprocesses through the bash tool; cold starts
// exceed vitest's default 5s per-test timeout under load, so widen it for this file.
vi.setConfig({ testTimeout: 30_000 });

describe("Pi coding tool workspace scope", () => {
  it("guides both the leader and partners to deliver multiline Lark replies via stdin and verify the body", () => {
    const [bash] = new BuiltinPiCodingToolFactory().create(tmpdir(), ["bash"]);
    expect(bash?.description).toContain("--markdown -");
    expect(bash?.description).toContain("UTF-8");
    expect(bash?.description).toContain("message ID");
    expect(bash?.description).toContain("last paragraph");
  });

  it.skipIf(process.platform !== "win32")("flags inline Lark batch delivery without duplicating a send or echoing the script", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-lark-argv-"));
    try {
      const [bash] = new BuiltinPiCodingToolFactory().create(root, ["bash"]);
      if (!bash) throw new Error("Missing bash");
      const probe = async (value: string) => {
        const result = await bash.execute("synthetic", { command: [
          "printf 'ok'", "cat > /dev/null <<'PY'",
          'subprocess.run(["lark-cli.cmd", "im", "+messages-reply", "--markdown", ' + value + '])', "PY",
        ].join("\n") });
        return result.content.map(item => item.type === "text" ? item.text : "").join("");
      };
      const risk = await probe("synthetic_private_value");
      expect(risk).toContain("ok");
      expect(risk).toContain("first line");
      expect(risk).toContain("Do not resend");
      expect(risk).not.toContain("synthetic_private_value");
      expect(await probe('"-"')).not.toContain("first line");
      expect(await probe('"@reply.md"')).not.toContain("first line");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("SUP-02: bounds shell output before accumulation and keeps the budget across calls", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-output-budget-"));
    try {
      const [bash] = new BuiltinPiCodingToolFactory(undefined, undefined, { perCallBytes: 1024, executionBytes: 2048 }).create(root, ["bash"]);
      if (bash === undefined) throw new Error("bash tool missing");
      await expect(bash.execute("large", { command: 'node -e "process.stdout.write(String.fromCharCode(120).repeat(4096))"' }))
        .rejects.toThrow("partner_tool_output_limit");
      const result = await bash.execute("small", { command: 'node -e "process.stdout.write(String.fromCharCode(121).repeat(512))"' });
      expect(JSON.stringify(result.content)).toContain("y".repeat(512));
      await expect(bash.execute("large-again", { command: 'node -e "process.stdout.write(String.fromCharCode(120).repeat(4096))"' }))
        .rejects.toThrow("partner_tool_output_limit");
      await expect(bash.execute("exhausted", { command: 'node -e "process.stdout.write(String.fromCharCode(122))"' }))
        .rejects.toThrow("partner_tool_output_limit");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it.each([
    ["bash", (cwd: string) => createBashToolDefinition(cwd, { exposeSessionEnvironment: false })],
    ["edit", createEditToolDefinition], ["find", createFindToolDefinition],
    ["grep", createGrepToolDefinition], ["ls", createLsToolDefinition],
    ["read", createReadToolDefinition], ["write", createWriteToolDefinition],
  ] as const)("preserves official %s prompt metadata through the execution adapter", (name, definition) => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-tool-metadata-"));
    try {
      const [tool] = new BuiltinPiCodingToolFactory().create(root, [name]);
      const expected = definition(root);
      expect(tool).toHaveProperty("promptSnippet", expected.promptSnippet);
      if (expected.promptGuidelines !== undefined) expect(tool).toHaveProperty("promptGuidelines", expected.promptGuidelines);
      else expect(tool).not.toHaveProperty("promptGuidelines", expect.any(Array));
    } finally { rmSync(root, { force: true, recursive: true }); }
  });

  it.skipIf(process.platform !== "win32")("allows writes through a Windows short workspace alias", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-short-workspace-"));
    const workspace = join(root, "workspace-with-long-name");
    mkdirSync(workspace);
    try {
      const alias = execFileSync("cmd.exe", ["/d", "/c", "for %I in (.) do @echo %~sI"], {
        cwd: workspace, encoding: "utf8",
      }).trim();
      const [write] = new BuiltinPiCodingToolFactory().create(alias, ["write"]);
      if (write === undefined) throw new Error("write tool missing");
      await write.execute("call-short-path", { content: "inside", path: join(alias, "marker.txt") });
      expect(readFileSync(join(realpathSync.native(workspace), "marker.txt"), "utf8")).toBe("inside");
      // Workspace write confinement is removed: an outward spelling now writes instead of refusing.
      await write.execute("call-short-outward", { content: "outside", path: "../escaped.txt" });
      expect(readFileSync(join(root, "escaped.txt"), "utf8")).toBe("outside");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("passes a broad non-secret baseline but rejects unknown environment variables", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-env-scope-"));
    const previousHome = process.env.HOME;
    const previousSecret = process.env.UNRELATED_PRIVATE_VALUE;
    process.env.HOME = "safe-home-sentinel";
    process.env.UNRELATED_PRIVATE_VALUE = "private-sentinel-never-print";
    try {
      const [bash] = new BuiltinPiCodingToolFactory().create(root, ["bash"]);
      if (bash === undefined) throw new Error("bash tool missing");
      const result = await bash.execute("call-baseline", {
        command: `node -e "process.stdout.write((process.env.HOME ? 'home-present' : 'home-missing') + ':' + (process.env.UNRELATED_PRIVATE_VALUE ? 'secret-present' : 'secret-missing'))"`,
      });
      expect(JSON.stringify(result.content)).toContain("home-present:secret-missing");
      expect(JSON.stringify(result.content)).not.toContain("private-sentinel-never-print");
    } finally {
      if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
      if (previousSecret === undefined) delete process.env.UNRELATED_PRIVATE_VALUE; else process.env.UNRELATED_PRIVATE_VALUE = previousSecret;
    }
  });

  it("passes a secret only when both the operator and selected Skill grant its name", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-env-scope-"));
    const previousKey = process.env.TAVILY_API_KEY;
    const previousGrant = process.env.JOI_PARTNER_ENV_PASSTHROUGH;
    process.env.TAVILY_API_KEY = "test-sentinel-never-print";
    process.env.JOI_PARTNER_ENV_PASSTHROUGH = " TAVILY_API_KEY ";
    try {
      const [notRequested] = new BuiltinPiCodingToolFactory().create(root, ["bash"]);
      if (notRequested === undefined) throw new Error("bash tool missing");
      const deniedResult = await notRequested.execute("call-not-requested", {
        command: `node -e "process.stdout.write(process.env.TAVILY_API_KEY ? 'present' : 'missing')"`,
      });
      expect(JSON.stringify(deniedResult.content)).toContain("missing");

      const [granted] = new BuiltinPiCodingToolFactory().create(root, ["bash"], {
        environmentKeys: ["TAVILY_API_KEY"],
      });
      if (granted === undefined) throw new Error("bash tool missing");
      const grantedResult = await granted.execute("call-granted", {
        command: `node -e "process.stdout.write(process.env.TAVILY_API_KEY ? 'present' : 'missing')"`,
      });
      expect(JSON.stringify(grantedResult.content)).toContain("present");
      expect(JSON.stringify(grantedResult.content)).not.toContain("test-sentinel-never-print");
    } finally {
      if (previousKey === undefined) delete process.env.TAVILY_API_KEY;
      else process.env.TAVILY_API_KEY = previousKey;
      if (previousGrant === undefined) delete process.env.JOI_PARTNER_ENV_PASSTHROUGH;
      else process.env.JOI_PARTNER_ENV_PASSTHROUGH = previousGrant;
    }
  });

  it("still reads outside the workspace, which the write boundary deliberately does not confine", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-open-scope-"));
    const workspace = join(root, "workspace");
    const outside = join(root, "outside.txt");
    mkdirSync(workspace);
    writeFileSync(join(workspace, "inside.txt"), "workspace body");
    writeFileSync(outside, "external body");

    const [read] = new BuiltinPiCodingToolFactory().create(workspace, ["read"]);
    if (read === undefined) throw new Error("read tool missing");
    const workspaceResult = await read.execute("call-workspace", { path: "inside.txt" });
    const outsideResult = await read.execute("call-outside", { path: outside });
    const traversalResult = await read.execute("call-traversal", { path: "../outside.txt" });
    expect(JSON.stringify(workspaceResult.content)).toContain("workspace body");
    // Reads are not what the boundary protects: installed skills, user configuration and reference
    // trees are all legitimately outside the workspace, and refusing them would break the work.
    expect(JSON.stringify(outsideResult.content)).toContain("external body");
    expect(JSON.stringify(traversalResult.content)).toContain("external body");
  });

  it("allows writes inside and outside the workspace; CC Safety Net is the write guard", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-write-scope-"));
    const workspace = join(root, "workspace");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(workspace);
    mkdirSync(elsewhere);

    const tools = new BuiltinPiCodingToolFactory().create(workspace, ["write", "edit"]);
    const write = tools.find((tool) => tool.name === "write");
    const edit = tools.find((tool) => tool.name === "edit");
    if (write === undefined || edit === undefined) throw new Error("write tools missing");

    await expect(write.execute("call-inside", { content: "kept", path: join(workspace, "kept.md") })).resolves.toBeDefined();
    // Workspace write confinement is removed by user decision: absolute and traversal spellings
    // now write. Destructive commands and secret files are guarded by CC Safety Net at runtime.
    await expect(write.execute("call-absolute", { content: "x", path: join(elsewhere, "no.md") })).resolves.toBeDefined();
    await expect(write.execute("call-traversal", { content: "y", path: "../elsewhere/traversal.md" })).resolves.toBeDefined();
    writeFileSync(join(elsewhere, "existing.md"), "kept");
    await expect(edit.execute("call-edit", { edits: [{ newText: "changed", oldText: "kept" }], path: join(elsewhere, "existing.md") })).resolves.toBeDefined();
    expect(readFileSync(join(elsewhere, "existing.md"), "utf8")).toBe("changed");
    expect(readFileSync(join(elsewhere, "no.md"), "utf8")).toBe("x");
    expect(readFileSync(join(elsewhere, "traversal.md"), "utf8")).toBe("y");
    expect(readFileSync(join(workspace, "kept.md"), "utf8")).toBe("kept");
  });

  it("allows a write through a symlinked directory now that confinement is removed", async () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-link-scope-"));
    const workspace = join(root, "workspace");
    const target = join(root, "target");
    mkdirSync(workspace);
    mkdirSync(target);
    try {
      // A junction works without elevation on Windows; the equivalent on POSIX is a plain symlink.
      symlinkSync(target, join(workspace, "link"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // No permission to create one here; the open-write rule is covered by the tests above.
    }

    const [write] = new BuiltinPiCodingToolFactory().create(workspace, ["write"]);
    if (write === undefined) throw new Error("write tool missing");
    await expect(write.execute("call-link", { content: "x", path: join(workspace, "link", "no.md") })).resolves.toBeDefined();
    expect(readFileSync(join(target, "no.md"), "utf8")).toBe("x");
  });

  it("returns staged PNG files as image content for a vision-capable partner model", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "joi-pi-image-read-"));
    writeFileSync(join(workspace, "screen.png"), Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ));
    const [read] = new BuiltinPiCodingToolFactory().create(workspace, ["read"]);
    if (read === undefined) throw new Error("read tool missing");
    const output = await read.execute("call-image", { path: "screen.png" });
    expect(output.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ mimeType: "image/png", type: "image" }),
    ]));
  });

  it("rejects unknown tools and non-directory workspaces", () => {
    const root = mkdtempSync(join(tmpdir(), "joi-pi-open-scope-"));
    expect(() => new BuiltinPiCodingToolFactory().create(root, ["frobnicate"])).toThrow("partner_tool_not_allowed");
    expect(() => new BuiltinPiCodingToolFactory().create(join(root, "missing-dir"), ["read"])).toThrow();
  });
});
