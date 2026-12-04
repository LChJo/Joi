import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { captureWorkspaceSnapshot, collectChangedWorkspaceArtifacts } from "../../src/main/infrastructure/workspace/workspace-output-artifacts.js";

describe("workspace output artifacts", () => {
  it("excludes Rust intermediate trees while preserving locks, reports and release packages", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-workspace-artifacts-"));
    try {
      const before = await captureWorkspaceSnapshot(root);
      for (const file of ["target/debug/incremental/task/cache.lock", "native/target/release/deps/library.rlib", "target/debug/build/tool/output", "target/.rustc_info.json", "target/CACHEDIR.TAG", "build.tsbuildinfo", ".gitignore", "Cargo.lock", "reports/result.md", "target/release/bundle/app.msi"]) {
        await mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await writeFile(path.join(root, file), "fixture");
      }
      expect((await collectChangedWorkspaceArtifacts(root, before)).map(item => item.artifactRef)).toEqual([
        "workspace:.gitignore", "workspace:Cargo.lock", "workspace:reports/result.md", "workspace:target/release/bundle/app.msi",
      ]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("keeps autonomous managed run files out of a shared conversation's artifact attribution", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(),"joi-workspace-artifacts-"));
    try {
      const before = await captureWorkspaceSnapshot(root,["runs"]);
      await mkdir(path.join(root,"runs","autonomous"),{ recursive: true });
      await writeFile(path.join(root,"runs","autonomous","report.txt"),"Other work");
      await writeFile(path.join(root,"summary.txt"),"Chat output");
      expect((await collectChangedWorkspaceArtifacts(root,before)).map(item => item.name)).toEqual(["summary.txt"]);
    } finally { await rm(root,{ force: true,recursive: true }); }
  });
  it("returns only files created or modified during a partner run", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-workspace-artifacts-"));
    try {
      await writeFile(path.join(root, "existing.txt"), "before", "utf8");
      const before = await captureWorkspaceSnapshot(root);
      await writeFile(path.join(root, "existing.txt"), "after", "utf8");
      await mkdir(path.join(root, "reports"));
      await writeFile(path.join(root, "reports", "evidence.md"), "# Evidence", "utf8");

      await expect(collectChangedWorkspaceArtifacts(root, before)).resolves.toEqual([
        { artifactRef: "workspace:existing.txt", mimeType: "text/plain", name: "existing.txt", size: 5 },
        { artifactRef: "workspace:reports/evidence.md", mimeType: "text/markdown", name: "evidence.md", size: 10 },
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("keeps a run's scratch host and cache trees out of the deliverable list", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-workspace-artifacts-"));
    try {
      const before = await captureWorkspaceSnapshot(root);
      const profile = path.join(root, ".mld-host-run", "profile", "AppData", "Local", "D3DSCache");
      await mkdir(profile, { recursive: true });
      await writeFile(path.join(profile, "shader.dxcache"), "cache", "utf8");
      await mkdir(path.join(root, ".cache"), { recursive: true });
      await writeFile(path.join(root, ".cache", "tmp.bin"), "cache", "utf8");
      await mkdir(path.join(root, "mldesigner", "docs"), { recursive: true });
      await writeFile(path.join(root, "mldesigner", "docs", "report.md"), "# Report", "utf8");

      await expect(collectChangedWorkspaceArtifacts(root, before)).resolves.toEqual([
        { artifactRef: "workspace:mldesigner/docs/report.md", mimeType: "text/markdown", name: "report.md", size: 8 },
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("ignores VCS and dependency metadata written during a run", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-workspace-artifacts-"));
    try {
      const before = await captureWorkspaceSnapshot(root);
      await mkdir(path.join(root, ".git", "objects", "00"), { recursive: true });
      await writeFile(path.join(root, ".git", "objects", "00", "aa"), "obj", "utf8");
      await writeFile(path.join(root, ".git", "FETCH_HEAD"), "fetch", "utf8");
      await mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
      await writeFile(path.join(root, "node_modules", "pkg", "index.js"), "x", "utf8");
      await writeFile(path.join(root, "result.md"), "# done", "utf8");

      await expect(collectChangedWorkspaceArtifacts(root, before)).resolves.toEqual([
        { artifactRef: "workspace:result.md", mimeType: "text/markdown", name: "result.md", size: 6 },
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("does not expose absolute paths when the workspace is unavailable", async () => {
    const missing = path.join(os.tmpdir(), "joi-workspace-artifacts-missing");
    await expect(captureWorkspaceSnapshot(missing)).resolves.toHaveLength(0);
    await expect(collectChangedWorkspaceArtifacts(missing, new Map())).resolves.toEqual([]);
  });

  it("excludes nested dependencies and Python bytecode from changed files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-workspace-artifacts-"));
    try {
      const before = await captureWorkspaceSnapshot(root);
      for (const directory of ["__pycache__", "tools/__pycache__", "tools/node_modules/pkg"]) {
        await mkdir(path.join(root, directory), { recursive: true });
        await writeFile(path.join(root, directory, "cache.pyc"), "cache");
      }
      await writeFile(path.join(root, "report.md"), "done");
      expect((await collectChangedWorkspaceArtifacts(root, before)).map(item => item.artifactRef)).toEqual(["workspace:report.md"]);
    } finally { await rm(root, { force: true, recursive: true }); }
  });

  it("does not claim existing files when an unavailable baseline becomes readable", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "joi-workspace-artifacts-"));
    const root = path.join(parent, "workspace");
    try {
      const before = await captureWorkspaceSnapshot(root);
      await mkdir(root);
      await writeFile(path.join(root, "existing.md"), "pre-existing data");
      expect(await collectChangedWorkspaceArtifacts(root, before)).toEqual([]);
    } finally { await rm(parent, { force: true, recursive: true }); }
  });
});
