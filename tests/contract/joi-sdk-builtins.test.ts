import { builtInAgents, readPublicPage } from "../../src/main/infrastructure/pi/joi-sdk-builtins.js";

it("CHAT-21 loads the packaged SDK roles and public page reader offline", async () => {
  expect(builtInAgents.map(role => role.name)).toEqual(["scout", "planner", "reviewer", "worker"]);
  expect(builtInAgents.every(role => role.systemPrompt.trim() && role.description.trim())).toBe(true);
  await expect(readPublicPage("https://localhost/")).resolves.toEqual({ kind: "rejected", reason: "invalid-url" });
  await expect(readPublicPage("https://example.com/", AbortSignal.abort())).resolves.toEqual({ kind: "rejected", reason: "cancelled" });
});
