import { defineConfig } from "tsdown";

// The CLI is a thin terminal layer over busabase-sdk (the shared, published client
// library). busabase-sdk + commander + zod + @zip.js/zip.js are real runtime
// dependencies, so they stay external — tsdown only bundles this package's own `src`.
//
// The exception is busabase-contract and busabase-package (and the workspace packages
// they import): like busabase-sdk, those ship TypeScript source (their package exports
// point at `./src/*.ts`), so they can never be runtime dependencies of a published npm
// package. The package-format zod schemas (`busabase-contract/domains/package/types`)
// and the `busabase-package@1` implementation itself are pure Node, so bundle them
// straight into dist instead — same pattern and same reasoning as
// apps/busabase-sdk/tsdown.config.ts.
export default defineConfig({
  entry: {
    cli: "src/cli.ts",
    index: "src/index.ts",
    // Backs `bin/codex-app-server.mjs`, which Codex is started through on a connected computer.
    "codex-app-server-proxy": "src/daemon/codex-app-server-proxy.ts",
  },
  format: ["esm"],
  target: "node20",
  platform: "node",
  outDir: "dist",
  clean: true,
  dts: false,
  // `busabase-core/skill-doc` joins the same club for the same reason, with one extra
  // caveat: busabase-core as a whole is a server package (drizzle, next, AsyncLocalStorage).
  // ONLY the `skill-doc` and `domains/assets/utils/content-kind` entries may be imported from
  // here — both are pure (template literals; one MIME check), so bundling them costs text and
  // nothing else. Importing any other
  // busabase-core path would silently pull the server graph into a published npm CLI.
  // `daemon` reuses ACP Router's own CLI, which is workspace source as well.
  noExternal: [
    /^@acprouter\//,
    /^busabase-contract/,
    /^busabase-core/,
    /^busabase-package/,
    /^open-domains/,
    /^openlib/,
  ],
  // bin/busabase-cli.mjs and package.json#main both expect `dist/*.js` — tsdown's
  // default with platform: "node" resolves to `.mjs` instead (PR #6548 gotcha).
  outExtensions: () => ({ js: ".js" }),
});
