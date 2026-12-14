import { defineConfig } from "vitest/config";

// "development" makes workspace packages resolve to their TypeScript source, so tests need no build step.
export default defineConfig({
  resolve: { conditions: ["development"] },
  ssr: { resolve: { conditions: ["development"] } },
});
