import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Many of these tests start the real CLI several times and take four seconds on a
    // quiet machine, so the default of 5s fails them as soon as other suites run beside
    // them. Same limits as packages/acprouter-core.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
