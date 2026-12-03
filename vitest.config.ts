import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";
// These files exercise real Windows processes, UI Automation, or bundled Hosts.
// Keep one list for the fast push gate and the prepared packaging lane.
const nativeIntegrationFiles = [
  "packages/windows-adapter/test/native-runtime.test.ts",
  "packages/windows-adapter/test/run-follow.test.ts",
  "apps/desktop-tauri/test/installed-ui-audit.test.ts",
  "apps/runtime-host/test/local-mcp-entry.test.ts",
  "apps/runtime-host/test/model-connection.test.ts",
  "apps/runtime-host/test/tool-definitions-update.test.ts",
  "packages/control-plane/test/sandbox-artifact-collector-git.test.ts",
  "apps/desktop/test/task-attachment-files.test.ts",
  "packages/windows-adapter/test/security.test.ts",
];
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  test: {
    environment: "node",
    include: mode === "native" ? nativeIntegrationFiles : [
      "apps/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.tsx",
      "apps/desktop/src/renderer/**/*.test.ts",
      "apps/desktop/src/renderer/**/*.test.tsx",
      "packages/*/test/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    exclude: [...configDefaults.exclude, ".worktrees/**", ".local-research/**",
      ...(mode === "push" ? nativeIntegrationFiles : [])],
    pool: "forks",
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 20_000,
    restoreMocks: true,
    clearMocks: true,
  },
}));
