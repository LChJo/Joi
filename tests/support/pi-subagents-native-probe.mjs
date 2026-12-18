import { mkdtemp, mkdir, realpath, readdir, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { findPackageJSON, registerHooks } from "node:module";
import { pathToFileURL, URL } from "node:url";
import path from "node:path";
import process from "node:process";
import console from "node:console";

const root = await realpath(await mkdtemp(path.join(tmpdir(), "joi-pi-native-probe-")));
const workspace = path.join(root, "workspace");
const agentDir = path.join(root, "agent");
const stateDir = path.join(root, "runs");
await mkdir(workspace, { recursive: true });
await mkdir(path.join(agentDir, "extensions", "subagent"), { recursive: true });
await writeFile(path.join(agentDir, "extensions", "subagent", "config.json"), JSON.stringify({ autoResume: false, fleetView: false, asyncWidget: false, programStatus: false, enableSlashCommands: false, artifactDir: "temp", toolActivation: "eager", timeoutMs: 20000 }));
// Process-local environment, never the caller's user configuration.
for (const key of Object.keys(process.env)) {
  if (!["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR"].includes(key.toUpperCase())) delete process.env[key];
}
// The detached runner needs the platform process identity and liveness utilities.
const platformPaths = process.platform === "win32" ? [] : ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const probePath = [path.dirname(process.execPath), ...platformPaths].join(path.delimiter);
Object.assign(process.env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, NPM_CONFIG_PREFIX: root, PATH: probePath, PI_CODING_AGENT_DIR: agentDir, PI_SUBAGENTS_TEMP_ROOT: stateDir });
process.chdir(workspace);
const { fauxProvider, fauxAssistantMessage, fauxToolCall, InMemoryCredentialStore, InMemoryModelsStore } = await import("@joi-pi/pi-ai");
const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import("@joi-pi/pi-coding-agent");
// The detached runner discovers peers by manifest name. Give it a disposable
// upstream namespace backed by exactly the SDK files loaded in this parent.
const bundle = new URL(".", import.meta.resolve("pi-subagents")).href;
const sdk = import.meta.resolve("@joi-pi/pi-coding-agent");
const modules = path.join(root, "node_modules");
for (const name of ["pi-coding-agent", "pi-agent-core", "pi-ai"]) {
  const manifest = findPackageJSON(`@joi-pi/${name}`, import.meta.url);
  const peer = `@earendil-works/${name}`;
  const dir = path.join(modules, peer);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")), name: peer }));
  await symlink(path.join(path.dirname(manifest), "dist"), path.join(dir, "dist"), "junction");
}
for (const peer of ["@earendil-works/pi-tui", "@earendil-works/pi-schema", "typebox"]) {
  await symlink(path.dirname(findPackageJSON(peer, sdk)), path.join(modules, peer), "junction");
}
process.env.PI_SUBAGENTS_PI_CODING_AGENT_PACKAGE_ROOT = path.join(modules, "@earendil-works/pi-coding-agent");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(bundle) && specifier.startsWith("@earendil-works/pi-")) {
      return nextResolve(specifier, { ...context, parentURL: pathToFileURL(path.join(root, "probe.mjs")).href });
    }
    return nextResolve(specifier, context);
  },
});
const { default: registerSubagents } = await import("pi-subagents");
const { registerAgent } = await import("pi-subagents/agents");
const { registerExternalJobProvider } = await import("pi-subagents/external-job-provider");
const { registerSubagentCapabilityCeiling } = await import("pi-subagents/capability-ceiling");
const faux = fauxProvider({ provider: "joi-native-probe" });
const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false });
modelRuntime.registerNativeProvider(faux.provider);
const sessionManager = SessionManager.inMemory(workspace);
const ceiling = registerSubagentCapabilityCeiling({ sessionId: sessionManager.getSessionId(), source: "probe", ceiling: { allowedAgents: ["joi-worker"], allowedTools: [], denyExtensions: true } });
let starts = 0, results = 0, resultSeen = false, errors = 0;
const extensionErrors = [];
const disposeProvider = registerExternalJobProvider({ name: "joi-native-probe", start(job) { starts++; if (job.agent !== "joi-worker" || job.cwd !== workspace) throw new Error("Invalid probe scope"); return { providerJobId: "fixture-job", state: "completed" }; }, status() { return { providerJobId: "fixture-job", state: "completed" }; }, reattach() { return { providerJobId: "fixture-job", state: "completed" }; }, result() { results++; return { providerJobId: "fixture-job", state: "completed", output: "PROBE_RESULT" }; } });
const settingsManager = SettingsManager.inMemory({ cacheWarming: "off" });
const loader = new DefaultResourceLoader({ cwd: workspace, agentDir, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true, extensionFactories: [pi => { registerAgent({ pi, name: "joi-worker", definition: { description: "Synthetic external job", systemPrompt: "Synthetic job", runner: { type: "external-job", provider: "joi-native-probe" }, defaultAsync: true, defaultContext: "fresh", tools: [], inheritProjectContext: false, inheritGlobalContext: false, inheritSkills: false, allowNestedSubagents: false } }); registerSubagents(pi); }] });
await loader.reload();
const { session } = await createAgentSession({ cwd: workspace, agentDir, settingsManager, resourceLoader: loader, modelRuntime, model: faux.getModel(), sessionManager, tools: ["subagent"] });
try {
  await session.bindExtensions({ mode: "print", onError: ({ event, error }) => {
    errors++;
    extensionErrors.push({ event, kind: error.includes("Auto-drain timed out") ? "auto-drain-timeout" : error.includes("Auto-drain failed") ? "auto-drain-failed" : "extension-error",
      codes: error.match(/\b(?:ENOENT|EACCES|EPERM|ETIMEDOUT|EIO|ENOSPC)\b/g) ?? [] });
  } });
  const answer = context => { if (JSON.stringify(context.messages).includes("PROBE_RESULT")) resultSeen = true; return fauxAssistantMessage(resultSeen ? "Probe complete" : "Waiting for native completion"); };
  faux.setResponses([fauxAssistantMessage([fauxToolCall("subagent", { agent: "joi-worker", task: "Synthetic fixture", async: true, context: "fresh" }, { id: "probe-tool" })], { stopReason: "toolUse" }), answer, answer, answer]);
  await session.prompt("Synthetic probe");
  await session.waitForIdle();
  const notifications = session.agent.state.messages.filter(message => message.role === "custom" && JSON.stringify(message).includes("PROBE_RESULT")).length;
  const runFacts = [];
  if (errors > 0 || !resultSeen) {
    const runsDir = path.join(stateDir, "async-subagent-runs");
    const children = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of children.filter(child => child.isDirectory() && !child.name.startsWith(".")).slice(0, 4)) {
      const dir = path.join(runsDir, entry.name);
      const read = async name => JSON.parse(await readFile(path.join(dir, name), "utf8"));
      const status = await read("status.json").catch(() => undefined);
      const terminal = await read("process-terminal.json").catch(() => undefined);
      if (status || terminal) runFacts.push({
        state: status?.state ?? status?.status,
        steps: (Array.isArray(status?.steps) ? status.steps : []).map(step => ({ state: step.status, externalJob: step.externalJob?.state })),
        terminal: terminal?.state, terminalReason: terminal?.reason,
      });
    }
  }
  console.log(JSON.stringify({ starts, results, resultSeen, notifications, errors, calls: faux.state.callCount, extensionErrors, runFacts }));
  if (!(starts === 1 && results >= 1 && resultSeen && notifications === 1 && errors === 0)) process.exitCode = 1;
} finally { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); session.dispose(); disposeProvider(); ceiling.dispose(); process.chdir(path.dirname(root)); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }


