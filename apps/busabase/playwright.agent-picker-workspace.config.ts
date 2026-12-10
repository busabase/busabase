import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PICKER_PORT ?? 34240);
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "agent-picker-workspace.spec.ts",
  timeout: 360_000,
  expect: { timeout: 45_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"], ["json", { outputFile: "/tmp/busabase-picker-workspace-result.json" }]],
  outputDir: "/tmp/busabase-picker-workspace-media",
  use: {
    ...devices["Desktop Chrome"],
    hasTouch: true,
    baseURL: `http://localhost:${port}`,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
    video: "on",
    screenshot: "only-on-failure",
    trace: "on",
  },
  webServer:
    process.env.PLAYWRIGHT_PICKER_EXTERNAL === "1"
      ? undefined
      : {
          command: "node scripts/agent-picker-workspace-qa.mjs",
          url: `http://127.0.0.1:${port}`,
          reuseExistingServer: false,
          timeout: 360_000,
        },
});
