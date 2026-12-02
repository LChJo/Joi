import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";

it("CHAT-22 receives exactly one native package completion in an isolated SDK parent", async () => {
  const probe = fileURLToPath(new URL("../support/pi-subagents-native-probe.mjs",import.meta.url));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ["SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP","TMPDIR"].includes(key.toUpperCase())));
  const { stdout } = await promisify(execFile)(process.execPath,[probe],{ env: { ...env,PATH: path.dirname(process.execPath) },timeout: 25_000,windowsHide: true });
  expect(JSON.parse(stdout.trim())).toMatchObject({ starts: 1,results: 1,resultSeen: true,notifications: 1,errors: 0,calls: 3,extensionErrors: [] });
}, 30_000);
