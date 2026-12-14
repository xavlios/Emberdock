import { defineConfig } from "vitest/config";

// "development" makes workspace packages resolve to their TypeScript source, so tests need no build step.
export default defineConfig({
  resolve: { conditions: ["development"] },
  ssr: { resolve: { conditions: ["development"] } },
  // e2e/ needs Rust and runs separately: pnpm e2e
  test: { exclude: ["**/node_modules/**", "**/dist/**", "e2e/**"] },
});
