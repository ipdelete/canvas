import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["extensions/canvas/**/*.mjs"],
      thresholds: {
        lines: 100,
        functions: 95,
        statements: 99,
        branches: 90,
      },
    },
  },
});
