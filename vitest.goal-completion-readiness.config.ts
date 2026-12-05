import { defineConfig } from "vitest/config";

// Explicit focused release gate; the same regressions are also included by ordinary CI.
export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    globalSetup: ["tests/support/runtime-database-setup.ts"],
    setupFiles: ["tests/setup.ts"],
    include: ["tests/verification/goal-completion-readiness.test.ts"],
    testTimeout: 30_000,
  },
});
