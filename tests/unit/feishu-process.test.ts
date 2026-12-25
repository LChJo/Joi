import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { larkProcess } from "../../src/main/infrastructure/remote/lark-process.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
it("J40 keeps both phases and consumers in an isolated CLI environment without inherited credentials", async () => {
  const envs: NodeJS.ProcessEnv[] = [];
  const root = join(process.cwd(), "synthetic");
  const cli = larkProcess(root);
  const a = "joi_web_" + "a".repeat(32);
  const b = "joi_web_" + "b".repeat(32);
  spawn.mockImplementation((_bin: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
    envs.push(options.env);
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      proc.stderr.write("first");
      proc.stderr.end(" line\n");
      proc.stdout.end("[]\n");
      proc.emit("close", 0);
    });
    return proc;
  });
  const names = ["APP_ID", "APP_SECRET", "USER_ACCESS_TOKEN", "TENANT_ACCESS_TOKEN", "AUTH_PROXY", "PROFILE"].map(
    (s) => "LARKSUITE_CLI_" + s,
  );
  try {
    for (const k of names) vi.stubEnv(k, "synthetic");
    const progress = vi.fn();
    await cli.interact(["config", "init", "--new", "--name", a], new AbortController().signal, progress);
    expect(progress).toHaveBeenCalledWith("first line");
    await cli.run(["--profile", a, "profile", "list"]);
    await cli.interact(["--profile", b, "auth", "login"], new AbortController().signal, progress);
    const close = cli.listen(["--profile", b, "event", "consume"], { ready: vi.fn(), exit: vi.fn(), event: vi.fn() });
    close();
    expect(envs.map((e) => e.LARKSUITE_CLI_CONFIG_DIR)).toEqual([a, a, b, b].map((p) => join(root, p)));
    expect(envs.every((e) => names.every((k) => !(k in e)))).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});
