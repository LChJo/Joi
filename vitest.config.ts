import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    globals: true,
    // Coverage and disposable SQLite/filesystem setup share each case's bounded time budget.
    testTimeout: process.env.CI ? process.platform === "win32" ? 30_000 : 15_000 : 5_000,
    hookTimeout: process.env.CI ? 30_000 : 10_000,
    ...(process.env.CI ? { maxWorkers: 2 } : {}),
    globalSetup: ["tests/support/runtime-database-setup.ts"],
    setupFiles: ["tests/setup.ts"],
    projects: [
      {
        extends: true,
        test: {
          name: "functional",
          include: ["tests/**/*.test.{ts,tsx}"],
          exclude: ["tests/e2e/**", "tests/integration/runtime-workers.test.ts"],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "runtime-performance",
          include: ["tests/integration/runtime-workers.test.ts"],
          // Measure the application's concurrent reads and writes without unrelated test-file workloads.
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "html"],
      include: [
        "src/main/domain/**/*.ts",
        "src/main/application/**/*.ts",
        "src/shared/**/*.ts",
        "src/renderer/**/*.{ts,tsx}"
      ],
      exclude: ["src/renderer/main.tsx", "src/renderer/remote-connection.ts", "src/renderer/vite-env.d.ts", "src/shared/i18n/generated.ts"],
      thresholds: {
        statements: 90,
        branches: 90,
        functions: 90,
        lines: 90
      }
    },
  },
});
