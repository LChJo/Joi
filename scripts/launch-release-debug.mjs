import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const address = "127.0.0.1";
const usage = "Usage: npm run release:debug -- [--exe <packaged Joi executable>] [--port <0..65535>]";
function fail(message) {
  process.stderr.write(message + "\n");
  process.exitCode = 1;
}

function installedRelease() {
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, "Programs", "joi", "joi.exe");
  }
  if (process.platform === "darwin") return "/Applications/joi.app/Contents/MacOS/joi";
}

function available(port) {
  return new Promise(resolvePort => {
    const server = createServer();
    server.once("error", () => resolvePort(false));
    server.listen({ host: address, port, exclusive: true }, () => server.close(() => resolvePort(true)));
  });
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: {
      exe: { type: "string" }, port: { type: "string", default: "0" }, help: { type: "boolean" },
    } }));
  } catch {
    return fail(usage);
  }
  if (values.help) {
    console.log(usage);
    console.log("CDP listens on 127.0.0.1 only. Default: installed release, real profile, automatic port. JOI_TEST=1 selects a temporary profile.");
    return;
  }
  if (!/^\d+$/u.test(values.port) || Number(values.port) > 65535) return fail(usage);
  const port = Number(values.port);
  const executable = values.exe === undefined ? installedRelease() : resolve(values.exe);
  const resources = process.platform === "darwin" ? "../Resources" : "resources";
  if (!executable || !existsSync(executable) || !existsSync(join(dirname(executable), resources, "app.asar"))) {
    return fail("Packaged Joi or app.asar not found. Use --exe to select the installed executable, not the installer.");
  }
  if (port && !await available(port)) return fail("Port unavailable. Omit --port to let Joi select a free port.");

  const env = { ...process.env };
  for (const name of ["VITE_DEV_SERVER_URL", "JOI_DEV_PORT", "JOI_DEV_API_PORT", "JOI_DEV_USER_DATA_DIR", "ELECTRON_RUN_AS_NODE"]) {
    delete env[name];
  }
  console.log(env.JOI_TEST === "1" ? "Joi release debug (temporary test profile)" : "Joi release debug (real profile)");
  const child = spawn(executable, [
    "--remote-debugging-address=" + address, "--remote-debugging-port=" + String(port),
  ], { cwd: dirname(executable), env, stdio: ["ignore", "ignore", "pipe"] });

  // Accept the endpoint announced by this process only. Never forward application logs or debugger session IDs.
  let announced = false;
  const stderr = createInterface({ input: child.stderr });
  stderr.on("line", line => {
    const match = /^DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\//u.exec(line.trim());
    if (!match || announced) return;
    announced = true;
    console.log("Playwright CDP: http://" + address + ":" + match[1]);
    console.log("Quit Joi from the tray to end debugging.");
  });
  child.once("error", () => fail("Could not launch the Joi executable."));
  child.once("close", code => {
    if (!announced && !process.exitCode) return fail("No CDP endpoint. If Joi is running, quit it from the tray and start again.");
    process.exitCode = process.exitCode || (code ?? 1);
  });
}

await main();
