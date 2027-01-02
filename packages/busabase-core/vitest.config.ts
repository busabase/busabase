import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // `kui`'s `ai-elements` components are consumed as source `.tsx`, and Vite's
  // bare esbuild default is the classic JSX transform — which needs a
  // `React` global that kui (correctly) never imports. Without this, any
  // test that renders one (e.g. `model-selector-row.tsx`'s `PromptInputSelect`)
  // fails with "React is not defined". Same fix already applied in
  // `@acp-ui/web/vitest.config.ts` for the same reason.
  esbuild: { jsx: "automatic" },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      // Skill handlers are server-only; neutralize the guard for Node tests.
      "server-only": path.resolve(__dirname, "./tests/mocks/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    // Keep the virtualizer on the renderer's React instance in workspace installs.
    // External Node resolution can otherwise pick its nested React 18 beside React 19.
    server: { deps: { inline: ["@tanstack/react-virtual"] } },
    setupFiles: [
      "./tests/setup-core-i18n.ts",
      "./tests/setup-dom-teardown.ts",
      "./tests/setup-match-media.ts",
    ],
    // An allowlist, so a co-located test under a directory not named here is silently never
    // run — it looks green because it never executed. Add the directory when you add the test.
    include: [
      "tests/**/*.test.ts",
      "src/*.test.ts",
      "src/i18n/locale-copy/**/*.test.ts",
      "src/domains/agents/*.test.ts",
      "src/domains/agents/components/**/*.test.tsx",
      "src/domains/agents/hooks/**/*.test.tsx",
      "src/domains/agents/logic/**/*.test.ts",
      "src/domains/agents/utils/**/*.test.ts",
      "src/domains/agents/store/**/*.test.ts",
      "src/domains/airapp/logic/**/*.test.ts",
      "src/domains/airapp/components/**/*.test.tsx",
      "src/domains/airapp/store/**/*.test.ts",
      "src/domains/airapp/utils/**/*.test.ts",
      "src/domains/assets/utils/**/*.test.ts",
      "src/domains/base/utils/**/*.test.ts",
      "src/domains/dashboard/helpers/**/*.test.ts",
      "src/domains/dashboard/hooks/**/*.test.tsx",
      "src/domains/dashboard/page-prompts/**/*.test.ts",
      "src/domains/dashboard/*.test.tsx",
      "src/domains/dashboard/utils/**/*.test.ts",
      "src/domains/dashboard/components/**/*.test.tsx",
      "src/domains/doc/components/**/*.test.tsx",
      "src/domains/doc/utils/**/*.test.ts",
      "src/domains/embed-links/**/*.test.ts",
      "src/domains/embed-links/**/*.test.tsx",
      "src/domains/filetree/utils/**/*.test.ts",
      "src/domains/playbooks/utils/**/*.test.ts",
      "src/domains/form/components/**/*.test.tsx",
      "src/domains/form/utils/**/*.test.ts",
      "src/domains/rich-node/utils/**/*.test.ts",
      "src/domains/rich-node/components/**/*.test.tsx",
      "src/domains/tasks/logic/**/*.test.ts",
      "src/domains/tasks/components/**/*.test.tsx",
      "src/domains/tasks/hooks/**/*.test.ts",
      "src/domains/tasks/utils/**/*.test.ts",
      "src/domains/people/**/*.test.{ts,tsx}",
      "src/domains/personal-tasks/**/*.test.{ts,tsx}",
      "src/domains/waiting/**/*.test.{ts,tsx}",
      "src/domains/templates/components/**/*.test.tsx",
      "src/domains/templates/logic/**/*.test.ts",
      "src/domains/templates/utils/**/*.test.ts",
      "src/domains/vault/components/**/*.test.tsx",
      "src/domains/workflow/logic/**/*.test.ts",
      "src/domains/workflow/components/**/*.test.tsx",
      "src/domains/workflow/utils/**/*.test.ts",
      "src/domains/space-instructions/components/**/*.test.tsx",
      "src/domains/space-welcome/components/**/*.test.tsx",
      "src/demo/**/*.test.ts",
      "src/logic/**/*.test.ts",
      "src/domains/folder-focus/**/*.test.ts",
    ],
    // DB-heavy oRPC/PGLite integration tests exceed vitest's 5s default on cold
    // CI runners (seed + change-request + merge, storage file-tree walks).
    testTimeout: 30_000,
    // `beforeAll`/`afterAll` (PGLite instance spin-up + seeding, one per test
    // file, many running concurrently) falls under `hookTimeout`, NOT
    // `testTimeout` above — it silently stayed at vitest's 10s default even
    // after testTimeout was raised, which is too short under real
    // concurrent-file resource contention (confirmed: files that "failed"
    // with `Hook timed out in 10000ms` under full-suite load pass cleanly
    // every time when re-run in isolation or small groups — this was always
    // a too-short timeout, not a real bug in the hooks themselves).
    hookTimeout: 30_000,
    coverage: {
      provider: "v8",
      // Focus on the Agent Skills domain (the API endpoints under test).
      include: ["src/domains/skill/**"],
      reporter: ["text", "json"],
      // types.ts is interfaces only (no runtime); tests excluded from self-cover.
      exclude: ["**/*.test.ts", "**/types.ts"],
    },
  },
});
