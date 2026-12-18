// SDK 0.2.0 ships these modules beside dist/joi/sdk.js without public subpath exports.
// Resolve from the installed entry so the same code loads inside Electron's app.asar.
const extensions = new URL("../extensions/", import.meta.resolve("@joi-pi/pi-coding-agent"));

interface BuiltInAgent {
  name: string;
  description: string;
  systemPrompt: string;
  tools?: readonly string[];
}

type PageResult =
  | { kind: "evidence"; trust: "untrusted"; verified: false; sourceOrigin: string; mediaType: string; body: string }
  | { kind: "rejected"; reason: string };

export const { builtInAgents } = await import(new URL("subagent/default-agents.js", extensions).href) as {
  builtInAgents: readonly BuiltInAgent[];
};

export const { readPublicPage } = await import(new URL("harness/b25-webfetch/reader.js", extensions).href) as {
  readPublicPage: (url: string, signal?: AbortSignal) => Promise<PageResult>;
};
