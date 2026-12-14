import { defineConfig } from "vitest/config";

// Slow: builds the Rust installer and runs real HTTP. `pnpm e2e` (CI runs it in the client job).
export default defineConfig({
  resolve: { conditions: ["development"] },
  ssr: { resolve: { conditions: ["development"] } },
  test: { include: ["e2e/**/*.test.ts"], testTimeout: 600_000, hookTimeout: 600_000 },
});
