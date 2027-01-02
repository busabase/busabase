import { defineConfig } from "tsdown";

// `@acprouter/contract` and `@acprouter/core` ship TypeScript source (workspace
// packages, not published runtime deps a consumer would have installed), so
// they cannot be external for the published npm CLI — bundle them straight
// into dist instead.
export default defineConfig({
  entry: {
    cli: "src/cli.ts",
    "background-service": "src/daemon/background-service.ts",
    "bridge-agent": "src/daemon/bridge-agent.ts",
    "bridge-connection": "src/daemon/bridge-connection.ts",
    "codex-app-server-proxy": "src/daemon/codex-app-server-proxy.ts",
    "pinned-runtime": "src/daemon/pinned-runtime.ts",
  },
  format: ["esm"],
  target: "node20",
  platform: "node",
  outDir: "dist",
  clean: true,
  dts: { generator: "tsgo", tsconfig: "../../tsconfig.acprouter-cli-dts.json" },
  noExternal: [/^@acprouter\//],
  // package.json's bin script expects `dist/cli.js` — tsdown's default with
  // platform: "node" resolves to `.mjs` instead (explicitly keep the executable extension).
  outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
});
