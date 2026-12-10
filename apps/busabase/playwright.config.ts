import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PORT ?? 15419);

export default defineConfig({
  testDir: "./tests/e2e",
  // Both specs own dependencies this shared server deliberately does not
  // supply, and each has its own config that does:
  //   agent-chat.spec.ts      -> a deterministic ACP WebSocket server and an
  //                              isolated Busabase process. `pnpm test:e2e:agent-chat`.
  //   agent-chat-live.spec.ts -> real Buda credentials. Its config *throws*
  //                              without BUDA_ACP_URL/BUDA_API_KEY/BUDA_AGENT_ID.
  //                              `pnpm test:e2e:agent-chat-live`.
  // This must stay an array. It was the single string "agent-chat.spec.ts",
  // which does not match "agent-chat-live.spec.ts" — so the live spec also ran
  // in this credential-free sweep, where it can only fail, twice, at 60s each.
  // tests/playwright-suite-ownership.test.ts keeps this list complete.
  testIgnore: [
    "unified-file-preview.spec.ts",
    "text-attachment-preview.spec.ts",
    "markdown-attachment-preview.spec.ts",
    // Uses explicitly provisioned isolated servers and the dedicated acceptance matrix.
    "attachment-overflow.spec.ts",
    "attachment-file-icons.spec.ts",
    "row-height.spec.ts",
    "group-summary.spec.ts",
    "gallery-linked-record-names.spec.ts",
    "app-user-grid-fallback.spec.ts",
    "agent-prompt-context.spec.ts",
    "agent-chat.spec.ts",
    "agent-picker-workspace.spec.ts",
    "agent-context.spec.ts",
    "agent-chat-live.spec.ts",
    "agent-context-live.spec.ts",
    "agent-pdf-live.spec.ts",
    "agent-fidelity-live.spec.ts",
    "agent-fidelity.spec.ts",
    "agent-source-fidelity.spec.ts",
    "agent-session-supervision.spec.ts",
    "agent-permission.spec.ts",
    "agent-permission-live.spec.ts",
    // Forum evidence. Needs the dedicated server in playwright.forum-green.config.ts.
    "workflow-toolbar-overlap.spec.ts",
  ],
  // The dashboard is a client SPA that streams its RSC response, so each full-page
  // navigation reloads the bundle and refetches over RPC before content mounts.
  // Give web-first assertions and whole tests room for that (paired with the
  // waitUntil:"commit" navigation default in tests/e2e/_fixtures.ts).
  timeout: 60 * 1000,
  expect: {
    timeout: 15000,
  },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [["html", { outputFolder: "playwright-report" }], ["list"]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${port}`,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: port === 15419 ? "pnpm dev" : `pnpm exec next dev -p ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    // 120s wasn't enough on a real (cold, 2-core) GitHub Actions runner: the
    // first Turbopack dev compile + first PGLite migration, with no warm
    // `.next`/pnpm build cache, genuinely took longer than that — confirmed
    // by a real CI run timing out at ~121s, essentially exactly the old
    // limit, not failing fast with a startup error. 240s gives real cold
    // starts headroom without masking an actual crash (a crashed process
    // still fails immediately, well under either timeout).
    timeout: 240 * 1000,
  },
});
