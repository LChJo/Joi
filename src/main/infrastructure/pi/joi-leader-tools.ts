import type { AgentTool } from "@earendil-works/pi-agent-core";
import { DomainError } from "../../domain/errors.js";
import path from "node:path";
import { tmpdir } from "node:os";
import { rm } from "node:fs/promises";
import { PI_AGENT_BROWSER_TOOLS } from "../../domain/partners/pi-extension-tools.js";
import { createAgentBrowserTools } from "./pi-agent-browser.js";
import { Type } from "typebox";
import type { LeaderScope, SqliteJoiLeaderStore } from "../persistence/sqlite-joi-leader-store.js";
import { BuiltinPiCodingToolFactory, PI_CODING_TOOL_NAMES } from "./pi-coding-tool-factory.js";

const scopedTools = new WeakSet<AgentTool>();
export function isScopedLeaderTool(tool: AgentTool) {
  return scopedTools.has(tool);
}

export function createJoiLeaderTools(
  store: SqliteJoiLeaderStore,
  scope: LeaderScope,
  inspectionOnly = false,
  environmentKeys: readonly string[] = [],
) {
  const factory = new BuiltinPiCodingToolFactory();
  const browser = createAgentBrowserTools(new Set(inspectionOnly ? [] : PI_AGENT_BROWSER_TOOLS));
  const temporaryFiles = new Set<string>();
  const fileTools = new Set<string>(PI_CODING_TOOL_NAMES);
  const inspectionNames = new Set(["read", "ls", "find", "grep", "git_read", "financial_calculate"]);
  const names = factory.names.filter((name) => !inspectionOnly || inspectionNames.has(name));
  const options = {
    environmentKeys,
    registerTemporaryFile(file: string) {
      const absolute = path.resolve(file);
      if (path.dirname(absolute) === path.resolve(tmpdir()) && /^pi-bash-[a-f0-9]+\.log$/u.test(path.basename(absolute)))
        temporaryFiles.add(absolute);
    },
  };
  const coding = factory.create(process.cwd(), names, options);
  const workspaceTools = new Map<string, AgentTool>();
  const tools: AgentTool[] = [...coding, ...browser.tools].map((tool) => {
    const access = ["bash", "edit", "write"].includes(tool.name) ? "WRITE" : fileTools.has(tool.name) ? "READ" : "NONE";
    const scoped: AgentTool = {
      ...tool,
      executionMode: "sequential",
      execute: (id, args, signal, update) => {
        const workspace = access === "NONE" ? undefined : store.workspace(scope.workbenchId);
        return store.execute(scope, id, tool.name, args, access, workspace, signal, (active) => {
          if (access === "NONE") return tool.execute(id, args, active, update);
          if (!workspace) throw new DomainError("workspace_unavailable", "Bind a workspace for file operations.");
          const key = JSON.stringify([workspace.root, tool.name]);
          let bound = workspaceTools.get(key);
          if (!bound) {
            bound = factory.create(workspace.root, [tool.name], options)[0];
            if (!bound) throw new DomainError("joi_tool_unavailable", "The selected host tool is unavailable.");
            workspaceTools.set(key, bound);
          }
          return bound.execute(id, args, active, update);
        });
      },
    };
    scopedTools.add(scoped);
    return scoped;
  });
  const steer: AgentTool = {
    name: "work_steer",
    label: "Direct running work",
    description:
      "Replace the current direction of a running Pi partner in this goal. State the remaining deliverable and applicable constraints. The partner receives the newest direction at its next model request, within its existing permissions. QUEUED is not delivery.",
    parameters: Type.Object({ workId: Type.String(), instructions: Type.String({ minLength: 1, maxLength: 12000 }) }),
    execute: (id, raw) => {
      const { workId, instructions } = raw as { workId: string; instructions: string };
      const receipt = store.direct(scope, workId, instructions, scope.turnId + ":" + id);
      return Promise.resolve({ content: [{ type: "text", text: JSON.stringify(receipt) }], details: {} });
    },
  };
  scopedTools.add(steer);
  return {
    tools: inspectionOnly ? tools : [...tools, steer],
    close: async () => {
      try {
        await browser.close();
      } finally {
        await Promise.allSettled([...temporaryFiles].map((file) => rm(file, { force: true })));
      }
    },
  };
}
