/* Faux provider callbacks implement the asynchronous model boundary. */
/* eslint-disable @typescript-eslint/require-await */
import { mkdtemp,rm,mkdir,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as childProcess from "node:child_process";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { createModels,fauxProvider,fauxAssistantMessage,fauxText,fauxToolCall,getCurrentTools } from "@earendil-works/pi-ai";
import { PiPartnerEngineRuntime } from "../../src/main/infrastructure/pi/pi-partner-engine-runtime.js";
import { createPartnerRevision } from "../../src/main/domain/partners/partner.js";
import type { PartnerRunRequest } from "../../src/main/application/ports/partner-execution.js";
import type { PartnerSessionState } from "../../src/main/application/ports/partner-instances.js";
import { createConversationPiExtensions } from "../../src/main/infrastructure/pi/pi-conversation-extensions.js";
import { currentConversationPiExtensions,isConversationPiExtensions } from "../../src/shared/conversations.js";
import { PI_AGENT_BROWSER_TOOLS } from "../../src/main/domain/partners/pi-extension-tools.js";

vi.mock("node:child_process",async () => {
  const actual = await vi.importActual<typeof childProcess>("node:child_process");
  return { ...actual,spawn: vi.fn(actual.spawn) };
});
const originalSpawn = (await vi.importActual<typeof childProcess>("node:child_process")).spawn;
function fakeBrowserProcess() {
  vi.stubEnv("JOI_AGENT_BROWSER_EXECUTABLE",process.execPath);
  const fixture = fileURLToPath(new URL("../fixtures/agent-browser-cli.mjs",import.meta.url));
  return vi.mocked(childProcess.spawn).mockImplementation(((file: string,args: readonly string[] = [],options: childProcess.SpawnOptions = {}) => file.includes("agent-browser-")
    ? originalSpawn(process.execPath,[fixture,...args],options) : originalSpawn(file,args,options)));
}
afterEach(() => { vi.mocked(childProcess.spawn).mockImplementation(originalSpawn);vi.clearAllMocks(); });

async function setup(tools?: string[],toolPolicyMode?: "ALL" | "CUSTOM") {
  const directory = await mkdtemp(path.join(tmpdir(),"joi-pi-extensions-"));
  await mkdir(path.join(directory,"home"));
  vi.stubEnv("HOME",path.join(directory,"home"));vi.stubEnv("USERPROFILE",path.join(directory,"home"));
  vi.stubEnv("CC_SAFETY_NET_HOME",path.join(directory,"home","safety"));
  const faux = fauxProvider({ provider: "conversation-extensions" }),models = createModels();models.setProvider(faux.provider);
  const executed: string[] = [];
  const runtime = new PiPartnerEngineRuntime({ contexts: { loadForExecution: async () => ({ promptSection: "",sanitized: {},workspacePath: directory }) },prompts: { read: async () => null },
    resolver: { resolve: async () => ({ model: faux.getModel(),models,thinkingLevel: "off" }) },sources: { selectInitial: async turnId => ({ turnId,modelId: "m",modelRevisionId: "mr",sourceId: "s",sourceRevisionId: "sr" }) },
    tools: { names: ["read","bash"],create: (_cwd,names) => names.map(name => ({ name,label: name,description: name,parameters: name === "read" ? Type.Object({ path: Type.String() }) : Type.Object({ command: Type.String() }),execute: async () => { executed.push(name);return { content: [{ type: "text",text: "Synthetic tool result" }],details: {} }; } })) } });
  const revision = createPartnerRevision({ capabilities: [],createdAt: "2026-11-12T00:00:00Z",displayName: "Helper",kind: "local-pi",partnerId: "p",partnerRevisionId: "r",registryRevision: 1,skills: [],tools: tools ?? [],toolPolicyMode: toolPolicyMode ?? (tools === undefined ? "ALL" : "CUSTOM") });
  const request: PartnerRunRequest = { actionId: "turn",workbenchId: "wb",workId: "turn",contextSnapshotId: "snapshot",taskProjection: "Help",conversationId: "chat",subagentsEnabled: false };
  const run = (overrides: Partial<PartnerRunRequest> = {},sessionState?: PartnerSessionState) => runtime.runResidentTurn({ instanceId: "extensions",knowledgeSection: "",skillSection: "",skillEnvironmentKeys: [],revision,restoredMessages: null,request: { ...request,...overrides },...(sessionState === undefined ? {} : { sessionState }) });
  const close = async () => { runtime.evictFromMemory("extensions");vi.unstubAllEnvs();await rm(directory,{ recursive: true,force: true }); };
  return { directory,faux,runtime,executed,revision,run,close };
}

it("CHAT-41 removes the wiki catalog and ignores retired selections restored from history",async () => {
  const f = await setup();
  try {
    expect(f.runtime.toolOptions().some(name => name.startsWith("openwiki_"))).toBe(false);
    expect(isConversationPiExtensions(["openwiki"])).toBe(false);
    expect(currentConversationPiExtensions(["openwiki","agent-browser"])).toEqual(["agent-browser"]);
  } finally { await f.close(); }
});

it("CHAT-42 keeps browser tools off under the default ALL policy even when the extension is selected",async () => {
  const f = await setup();let names: string[] = [];
  f.faux.setResponses([context => { names = getCurrentTools(context.messages).map(tool => tool.name);return fauxAssistantMessage([fauxText("Done")]); }]);
  try {
    await f.run({ piExtensions: ["agent-browser"] });
    expect(names).toContain("read");
    expect(names.some(name => name.startsWith("browser_"))).toBe(false);
    expect(childProcess.spawn).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it("CHAT-31 exposes only selected bundled tools to the real SDK and removes them on the next turn",async () => {
  const f = await setup(["read","bash",...PI_AGENT_BROWSER_TOOLS]);const seen: string[][] = [],prompts: string[] = [];
  f.faux.setResponses(Array.from({ length: 2 },() => context => { seen.push(getCurrentTools(context.messages).map(tool => tool.name));prompts.push(JSON.stringify(context.messages));return fauxAssistantMessage([fauxText("Done")]); }));
  try {
    const first = await f.run({ piExtensions: ["agent-browser","cc-safety-net"] });
    expect(seen[0]).toEqual(expect.arrayContaining(["browser_snapshot","browser_click","browser_list_tabs"]));
    expect(prompts[0]).toContain("Agent Browser uses an isolated local browser");
    await f.run({ actionId: "next",workId: "next",piExtensions: [] },{ engine: "pi-core",messages: first.messages ?? [] });
    expect(seen[1]?.some(name => name.startsWith("browser_"))).toBe(false);
    expect(f.executed).toEqual([]);
  } finally { await f.close(); }
},30_000);

it("CHAT-32 blocks destructive commands and secret file reads before execution only when Safety Net is enabled",async () => {
  const f = await setup();await writeFile(path.join(f.directory,".env"),"SYNTHETIC_PRIVATE_CREDENTIAL=do-not-display");
  f.faux.setResponses([
    context => { expect(JSON.stringify(context.messages).includes("CC Safety Net is active")).toBe(true);return fauxAssistantMessage([fauxToolCall("bash",{ command: "git reset --hard" }),fauxToolCall("read",{ path: ".env" })]); },
    fauxAssistantMessage([fauxText("Blocked operations reported")]),
    fauxAssistantMessage([fauxToolCall("read",{ path: ".env" })]),fauxAssistantMessage([fauxText("Done")]),
  ]);
  try {
    const result = await f.run({ piExtensions: ["cc-safety-net"] });
    expect(f.executed).toEqual([]);
    const results = (result.messages ?? []).filter(message => (message as { role: string }).role === "toolResult");
    expect(results).toHaveLength(2);
    expect(JSON.stringify(results)).toContain("CC Safety Net");
    expect(JSON.stringify(results)).not.toContain("do-not-display");
    await f.run({ actionId: "off",workId: "off",piExtensions: [] });
    expect(f.executed).toEqual(["read"]);
  } finally { await f.close(); }
},30_000);

it.each(["CUSTOM","READ"] as const)("CHAT-31 respects the %s ceiling when extension switches are on",async mode => {
  const f = await setup(mode === "CUSTOM" ? ["read"] : ["read","browser_snapshot"]);let names: string[] = [];
  f.faux.setResponses([context => { names = getCurrentTools(context.messages).map(tool => tool.name);return fauxAssistantMessage([fauxText("Done")]); }]);
  try {
    await f.run({ piExtensions: ["agent-browser"],...(mode === "READ" ? { workspaceExecution: { accessCeiling: "READ",phase: "READ_RUNNING",generation: 1 } } : {}) });
    expect(names).toContain("read");
    expect(names.some(name => name.startsWith("browser_"))).toBe(false);
  } finally { await f.close(); }
},30_000);

it("PI-SESSION-08 runs admitted browser capability without an in-turn resource pause",async () => {
  const f = await setup(["read","browser_list_tabs"]);
  const spawn = fakeBrowserProcess();
  f.faux.setResponses([fauxAssistantMessage([fauxToolCall("browser_list_tabs",{})])]);
  try {
    f.faux.setResponses([fauxAssistantMessage([fauxToolCall("browser_list_tabs",{})]),fauxAssistantMessage([fauxText("Local browser inspected")])]);
    const result = await f.run({ actionId: "local-browser-check",workId: "local-browser-check",piExtensions: ["agent-browser"] });
    expect(JSON.stringify(result.messages)).toContain("privateConfig");expect(JSON.stringify(result.messages)).not.toContain("Kernel API key");
    expect(spawn).toHaveBeenCalledWith(expect.any(String),expect.arrayContaining(["close"]),expect.any(Object));
    expect(f.executed).toEqual([]);
  } finally { await f.close(); }
},30_000);

it("CHAT-35 closes the local browser even when parent child settlement fails",async () => {
  const f = await setup(["read","browser_list_tabs"]);const spawn = fakeBrowserProcess();
  const settle = vi.fn().mockImplementation(async () => { throw new Error("Synthetic child settlement failure"); });
  f.runtime.setSubagents({ start: async () => { throw new Error("No child expected"); },list: async () => [],cancel: async () => undefined,settle });
  f.faux.setResponses([fauxAssistantMessage([fauxToolCall("browser_list_tabs",{})]),fauxAssistantMessage([fauxText("Done")])]);
  try {
    await expect(f.run({ piExtensions: ["agent-browser"],subagentsEnabled: true })).rejects.toThrow();
    expect(spawn).toHaveBeenCalledWith(expect.any(String),expect.arrayContaining(["close"]),expect.any(Object));
  } finally { await f.close(); }
},30_000);

it("CHAT-32 requires a bound workspace for Safety Net",async () => {
  await expect(createConversationPiExtensions({ selected: ["cc-safety-net"],allowedTools: ["read"] })).rejects.toMatchObject({ code: "pi_extension_workspace_required" });
});

it("CHAT-32 Work runs enable CC Safety Net by default without an extension selection",async () => {
  const f = await setup();
  f.faux.setResponses([
    context => { expect(JSON.stringify(context.messages).includes("CC Safety Net is active")).toBe(true);return fauxAssistantMessage([fauxToolCall("bash",{ command: "git reset --hard" })]); },
    fauxAssistantMessage([fauxText("Blocked operation reported")]),
  ]);
  try {
    const result = await f.runtime.runResidentTurn({ instanceId: "extensions",knowledgeSection: "",skillSection: "",skillEnvironmentKeys: [],revision: f.revision,restoredMessages: null,
      request: { actionId: "work-default",workbenchId: "wb",workId: "work-default",contextSnapshotId: "snapshot",taskProjection: "Help",subagentsEnabled: false } });
    expect(f.executed).toEqual([]);
    const results = (result.messages ?? []).filter(message => (message as { role: string }).role === "toolResult");
    expect(JSON.stringify(results)).toContain("CC Safety Net");
  } finally { await f.close(); }
},30_000);

it("CHAT-42 honors explicit browser selection under ALL and exposes no other browser operations",async () => {
  const f = await setup(["browser_snapshot"],"ALL");let names: string[] = [];
  f.faux.setResponses([context => { names = getCurrentTools(context.messages).map(tool => tool.name);return fauxAssistantMessage([fauxText("Done")]); }]);
  try {
    await f.run({ piExtensions: ["agent-browser"] });
    expect(names).toContain("read");
    expect(names.filter(name => name.startsWith("browser_"))).toEqual(["browser_snapshot"]);
  } finally { await f.close(); }
});
