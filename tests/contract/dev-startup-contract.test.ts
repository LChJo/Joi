import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

const readProjectFile = (filePath: string) => readFile(path.resolve(filePath), "utf8");

describe("development startup contract", () => {
  it("uses the dedicated dev port consistently and proxies Runtime API requests", async () => {
    const [packageSource, viteSource, launcherSource, html] = await Promise.all([
      readProjectFile("package.json"),
      readProjectFile("vite.config.ts"),
      readProjectFile("scripts/launch-dev-electron.mjs"),
      readProjectFile("index.html"),
    ]);
    const packageJson = JSON.parse(packageSource) as { scripts: Record<string, string> };
    const devScript = packageJson.scripts.dev;

    expect(devScript).toContain("node scripts/launch-dev-electron.mjs");
    expect(devScript).toContain("--watch");
    expect(launcherSource).toContain("JOI_DEV_PORT ?? 43_715");
    expect(launcherSource).toContain("http-get://127.0.0.1:${port}/src/renderer/main.tsx");
    expect(launcherSource).toContain("VITE_DEV_SERVER_URL: origin");
    expect(viteSource).toContain("JOI_DEV_PORT ?? 43_715");
    expect(viteSource).toContain("JOI_DEV_API_PORT ?? 43_130");
    expect(viteSource).toContain("strictPort: true");
    expect(html).toContain("script-src 'self';");
    expect(viteSource).toContain('apply: "serve"');
  });
});

describe("packaged release debugging", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/launch-release-debug.mjs", ...args], {
    env: { ...process.env, JOI_TEST: "1" }, encoding: "utf8", timeout: 10000,
  });

  it("documents a direct packaged launch independent of dev builds", async () => {
    const manifest = JSON.parse(await readProjectFile("package.json")) as { scripts: Record<string, string> };
    expect(manifest.scripts["release:debug"]).toBe("node scripts/launch-release-debug.mjs");
    const doc = await readProjectFile(".agent/commands/dev.md");
    expect(doc).toContain("npm run release:debug");
    expect(doc).toContain("connectOverCDP");
    const help = run("--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("127.0.0.1");
  });

  it.each([["--port", "65536"], ["--port", "-1"], ["--port", "1e3"], ["--remote-debugging-address=0.0.0.0"]])(
    "rejects unsupported debugger arguments %s %s", (...args) => {
      const result = run(...args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Usage:");
    },
  );

  it("does not substitute an installed release when a selected package is missing", () => {
    const result = run("--exe", "private-missing-folder/joi.exe");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("app.asar");
    expect(result.stderr).not.toContain("private-missing-folder");
  });
});
