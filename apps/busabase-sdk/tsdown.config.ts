import { copyFile, mkdir } from "node:fs/promises";
import { defineConfig } from "tsdown";

// busabase-contract / open-domains / openlib ship TypeScript source (their package
// exports point at `./src/*.ts`), so they cannot be runtime dependencies of a
// published npm SDK. Bundle the (pure, isomorphic) oRPC contract + VO types
// straight into dist instead — the SDK then has zero workspace deps and installs
// standalone. zod + @orpc/* stay external (real runtime dependencies).
//
// Unlike busabase-cli (a binary, `dts: false`), the SDK is a *library*: emit type
// declarations so external TypeScript consumers get full autocomplete over the
// bundled VO/DTO graph.
/**
 * Emit `import * as z from "zod"` instead of `import { z } from "zod"`.
 *
 * The bundled contract writes `import { z } from "zod"` (61 files). Rolldown
 * keeps that form in dist, and it costs every browser consumer: `z` is zod's
 * whole namespace re-exported as one value, and esbuild — what the AirApp
 * template's `build:sdk` and most browser builds run — keeps a namespace used
 * as a value whole, every locale included. Measured on the 1.14.0 dist with
 * esbuild 0.28, minified: 724 KB, 264 KB of it zod locales nobody loads; the
 * namespace import shakes to what is called. Same module, same members — the
 * root of `zod` is `export * from "./v4/classic/external.js"` plus `z` itself —
 * so only the bundle size changes.
 *
 * A `z` imported alongside other names cannot be rewritten this way; fail the
 * build rather than quietly ship the large form again.
 */
const zodNamespaceImport = {
  name: "busabase-sdk:zod-namespace-import",
  renderChunk(code: string) {
    const rewritten = code.replace(/^import \{ z \} from "zod";$/gm, 'import * as z from "zod";');
    if (/^import \{[^}]*\bz\b[^}]*\} from "zod";$/m.test(rewritten)) {
      throw new Error(
        'busabase-sdk build: `z` is imported from "zod" together with other names; split it so it can become `import * as z from "zod"`.',
      );
    }
    return rewritten === code ? null : { code: rewritten, map: null };
  },
};

export default defineConfig({
  plugins: [zodNamespaceImport],
  entry: {
    index: "src/index.ts",
    oauth: "src/oauth.ts",
    "oauth-node": "src/oauth-node.ts",
    "airapp-node": "src/airapp-node.ts",
    "airapp-check": "src/airapp-check.ts",
    airapp: "src/airapp.ts",
    "airapp-gate": "src/airapp-gate.ts",
  },
  format: ["esm"],
  target: "node20",
  platform: "neutral",
  outDir: "dist",
  clean: true,
  // Rolldown's dts plugin bundles types for whatever's in `noExternal` as part of
  // its normal module graph (unlike tsup/rollup-plugin-dts, which needed an
  // explicit `resolve: true` to inline workspace types into dist/index.d.ts).
  // Force the `tsgo` generator with a REPO-ROOT dts tsconfig. Under TypeScript 7
  // the `tsc` generator is unusable — it does `require("typescript")` and needs
  // `typescript/lib/typescript.js` (the Compiler API), which the native Go
  // compiler no longer ships. `tsgo` works, with one catch: the plugin passes
  // `--rootDir <directory of the dts tsconfig>` on the CLI, and the `noExternal`
  // sources live outside this package — so the tsconfig must sit at the
  // workspace root (see the comment inside it). `oxc` also works but demands
  // isolatedDeclarations-style explicit annotations on every export of every
  // bundled package (~1500 in busabase-contract alone); tsgo infers them.
  dts: { generator: "tsgo", tsconfig: "../../tsconfig.busabase-sdk-dts.json" },
  treeshake: true,
  noExternal: [/^busabase-contract/, /^open-domains/, /^openlib/],
  // The gate's default stylesheet is plain CSS with no build step of its own —
  // copy it beside the JS so `busabase-sdk/airapp-gate.css` resolves under the
  // same dist-only `files` allowlist as everything else.
  async onSuccess() {
    await mkdir("dist", { recursive: true });
    await copyFile("src/airapp-gate.css", "dist/airapp-gate.css");
  },
});
