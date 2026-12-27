import type { RuntimeDiagnosticEventMap } from "../../application/ports/runtime-diagnostics.js";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import type { CliRunner } from "./lark-letters.js";

function executable() {
  const path = process.env.JOI_LARK_CLI;
  if (path && isAbsolute(path)) return path;
  if (process.platform === "win32") {
    const npm =
      process.env.APPDATA &&
      join(process.env.APPDATA, "npm", "node_modules", "@larksuite", "cli", "bin", "lark-cli.exe");
    return npm && existsSync(npm) ? npm : "lark-cli.exe";
  }
  return "lark-cli";
}
export const managedProfile = (name: string) => /^joi_web_[0-9a-f]{32}$/u.test(name);
type Failure = RuntimeDiagnosticEventMap["joi.feishu.failure"];
function stageOf(args: string[]): Failure["stage"] {
  if (args.includes("consume")) return args.includes("card.action.trigger") ? "cards" : "messages";
  if (args.includes("init")) return "app";
  if (args.includes("login")) return "login";
  if (args.includes("/open-apis/authen/v1/user_info")) return "identity";
  if (args.includes("/open-apis/bot/v3/info")) return "bot";
  if (args.some((arg) => arg.startsWith("/open-apis/application/"))) return "metadata";
  if (args.some((arg) => arg.startsWith("/open-apis/im/"))) return "delivery";
  return "profile";
}
export function larkProcess(root: string, record?: (failure: Failure) => void): CliRunner {
  function start(args: string[], signal?: AbortSignal, onFailure?: (failure: Failure) => void) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (
        /^(?:OPENCLAW_HOME|HERMES_HOME|LARK_APP_ID|LARK_APP_SECRET|LARK_CLI_PROFILE|LARKSUITE_CLI_(?:PROFILE|APP_ID|APP_SECRET|BRAND|USER_ACCESS_TOKEN|TENANT_ACCESS_TOKEN(?:_SOURCE)?|DEFAULT_AS|AUTH_PROXY|PROXY_KEY)|FEISHU_APP_ID|FEISHU_APP_SECRET)$/iu.test(
          key,
        )
      )
        Reflect.deleteProperty(env, key);
    }
    const profile =
      args[0] === "--profile"
        ? args[1]
        : args[0] === "config" && args[1] === "init"
          ? args[args.indexOf("--name") + 1]
          : undefined;
    if (profile && managedProfile(profile)) {
      env.LARKSUITE_CLI_CONFIG_DIR = join(root, profile);
      env.LARK_CLI_NO_UPDATE_CHECK = "1";
    }
    const child = spawn(executable(), args, { shell: false, windowsHide: true, env, ...(signal ? { signal } : {}) });
    if (record || onFailure) {
      const diagnostic: Failure = { stage: stageOf(args), exit: -1 };
      const capture = (line: string) => {
        const code = /\b(?:code|api_code|error_code)\b["'\s:=]+([1-9]\d{3,9})\b/iu.exec(line)?.[1];
        if (code) diagnostic.code = Number(code);
        const scope = /\bim:message(?:\.p2p_msg:readonly|\.group_at_msg(?::readonly)?|:send_as_bot|:readonly)\b/u.exec(
          line,
        )?.[0];
        if (scope) diagnostic.missing = scope;
      };
      createInterface({ input: child.stderr }).on("line", capture);
      if (args.includes("api") || args.includes("login")) {
        createInterface({ input: child.stdout }).on("line", (line) => {
          if (/"ok"\s*:\s*false|"error"\s*:|"code"\s*:\s*[1-9]/u.test(line)) capture(line);
        });
      }
      child.once("close", (code: number | null) => {
        if (signal?.aborted || code === 0) return;
        diagnostic.exit = code ?? -1;
        onFailure?.(diagnostic);
        record?.(diagnostic);
      });
    }
    return child;
  }
  return {
    async detach(profile) {
      if (!managedProfile(profile)) return;
      await unlink(join(root, profile, "config.json"));
    },
    interact(args, signal, line) {
      signal.throwIfAborted();
      const child = start(args, signal);
      return new Promise<void>((resolve, reject) => {
        let failed = false;
        const fail = () => {
          failed = true;
        };
        child.on("error", fail);
        child.stdin.on("error", fail);
        for (const input of [child.stdout, child.stderr]) {
          createInterface({ input }).on("line", (data) => {
            if (!signal.aborted) line(data);
          });
        }
        child.on("close", (code) => {
          if (code === 0 && !failed && !signal.aborted) resolve();
          else reject(new Error("lark_setup_failed"));
        });
      });
    },
    run(args, body, signal) {
      const timeout = AbortSignal.timeout(30000);
      let authFailed = false;
      const child = start(args, signal ? AbortSignal.any([signal, timeout]) : timeout, (failure) => {
        authFailed = failure.code === 20140;
      });
      return new Promise<unknown>((resolve, reject) => {
        const fail = () => reject(new Error(authFailed ? "lark_app_auth_failed" : "lark_command_failed"));
        let output = "";
        child.on("error", fail);
        child.stdin.on("error", fail);
        child.stderr.resume();
        child.stdout.setEncoding("utf8").on("data", (data: string) => {
          output += data;
        });
        child.on("close", (code) => {
          if (code !== 0) return fail();
          try {
            resolve(JSON.parse(output) as unknown);
          } catch {
            fail();
          }
        });
        child.stdin.end(body);
      });
    },
    listen(args, handlers) {
      const child = start(args);
      let stopped = false;
      const input = createInterface({ input: child.stdout });
      const status = createInterface({ input: child.stderr });
      const exit = () => {
        if (!stopped) handlers.exit();
        stopped = true;
      };
      child.on("error", exit);
      child.on("close", exit);
      child.stdin.on("error", exit);
      status.on("line", (line) => {
        if (!stopped && /\[event\]\s+ready\b.*?event_key=[\w.]+/u.test(line)) handlers.ready();
      });
      input.on("line", (line) => {
        if (stopped || !line.trim()) return;
        let data: unknown;
        try {
          data = JSON.parse(line);
        } catch {
          return;
        }
        handlers.event(data);
      });
      return () => {
        stopped = true;
        // Unbounded event consumers use stdin EOF to release their event-bus subscriptions.
        child.stdin.end();
        input.close();
        status.close();
        child.stdout.resume();
        child.stderr.resume();
      };
    },
  };
}
