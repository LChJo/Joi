import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { larkProcess } from "../../src/main/infrastructure/remote/lark-process.js";

it("J40 records only the command stage, exit and upstream code on failures", () => {
  const record = vi.fn();
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(proc);
  const cli = larkProcess("isolated", record);
  const exit = vi.fn();
  cli.listen(["--profile", "private", "event", "consume", "card.action.trigger"], {
    ready: vi.fn(),
    event: vi.fn(),
    exit,
  });
  proc.stderr.end('{"code":99991672,"secret":"private"}\n');
  proc.emit("close", 4);
  expect(record).toHaveBeenCalledWith({ stage: "cards", exit: 4, code: 99991672 });
  expect(JSON.stringify(record.mock.calls)).not.toContain("private");
});

it("J37 classifies app authentication failures without exposing CLI diagnostics", async () => {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(proc);
  const request = larkProcess("isolated").run([
    "api",
    "GET",
    "/open-apis/application/v6/applications/cli_example/app_versions",
  ]);
  proc.stderr.end('{"error":{"code":20140,"message":"private"}}\n');
  proc.emit("close", 3);
  await expect(request).rejects.toMatchObject({ message: "lark_app_auth_failed" });
});
it("J40 extracts a structured CLI failure from stdout without storing CLI output", async () => {
  const record = vi.fn();
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(proc);
  const cli = larkProcess("isolated", record);
  const result = cli.run(["--profile", "private", "api", "GET", "/open-apis/im/v1/messages"]);
  proc.stdout.end('{"ok":false,"error":{"code":99991672,"message":"require im:message:send_as_bot private"}}\n');
  proc.emit("close", 1);
  await expect(result).rejects.toThrow();
  expect(record).toHaveBeenCalledWith({
    stage: "delivery",
    exit: 1,
    code: 99991672,
    missing: "im:message:send_as_bot",
  });
});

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
