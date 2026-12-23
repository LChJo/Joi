import { createApiHandler } from "../../src/main/interfaces/http/api-handler";
import { startRuntimeListeners } from "../../src/main/interfaces/http/runtime-listeners";
import type { PartnerDto } from "../../src/shared/joi";
import { createRuntimeFixture } from "../support/runtime-fixture";

function cookieFrom(response: Response) {
  const value = response.headers.get("set-cookie");
  if (value === null) throw new Error("missing session cookie");
  return value.split(";", 1)[0] ?? "";
}

async function createSession() {
  const fixture = await createRuntimeFixture();
  const listeners = await startRuntimeListeners({ handler: createApiHandler(fixture), loopbackPort: 0 });
  const bootstrap = await fixture.auth.issueDesktopBootstrap();
  const authenticated = await fetch(`${listeners.loopback.url}/api/v1/auth/bootstrap`, {
    body: JSON.stringify({ nonce: bootstrap.nonce }),
    headers: { "content-type": "application/json", origin: "null" },
    method: "POST",
  });
  const cookie = cookieFrom(authenticated);
  const { csrfToken } = await authenticated.json() as { csrfToken: string };
  return {
    async close() {
      await listeners.close();
      await fixture.close();
    },
    headers: { "content-type": "application/json", cookie, origin: "null", "x-csrf-token": csrfToken },
    url: listeners.loopback.url,
  };
}

describe("starter agents HTTP API", () => {
  it("J10 installs only templates on first setup, even without a model", async () => {
    const session = await createSession();
    try {
      const initialized = await fetch(`${session.url}/api/v1/auth/setup`, {
        body: JSON.stringify({ password: "synthetic-test" }), headers: session.headers, method: "POST",
      });
      expect(initialized.status).toBe(204);
      const { items } = await (await fetch(`${session.url}/api/v1/partners`, { headers: session.headers })).json() as { items: PartnerDto[] };
      expect(items.filter(role => role.partnerId.startsWith("scenario_starter_"))).toHaveLength(18);
      const groups = await (await fetch(`${session.url}/api/v1/workbenches`, { headers: session.headers })).json() as { items: unknown[] };
      expect(groups.items).toEqual([]);
    } finally { await session.close(); }
  });

  it("retires both installation catalogs and only retries missing starter agents", async () => {
    const session = await createSession();
    try {
      for (const path of ["scenario-packs", "scenarios"]) {
        const response = await fetch(session.url + "/api/v1/" + path, { headers: session.headers });
        expect(response.status).toBe(404);
      }
      for (const path of ["scenario-packs/programming/install", "scenarios/review-code/partners"]) {
        const response = await fetch(session.url + "/api/v1/" + path, { method: "POST", headers: session.headers, body: "{}" });
        expect(response.status).toBe(404);
      }
      const retry = await fetch(session.url + "/api/v1/partners/ensure-starters", { method: "POST", headers: session.headers, body: "{}" });
      expect(retry.status).toBe(200);
      expect(await retry.json()).toEqual({ failed: [] });
    } finally { await session.close(); }
  });
});
