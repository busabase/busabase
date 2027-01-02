import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Codex starts `bin/codex-app-server.mjs` directly, so the installed file must be
// executable. Packing resets every file to 0644 except the ones listed under `bin`,
// which a run from source never shows: without this, Codex fails with EACCES only
// for people who installed from npm.
it("publishes the Codex launcher as an executable file", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { bin: Record<string, string> };
  expect(Object.values(manifest.bin)).toContain("./bin/codex-app-server.mjs");
  // `npx busabase-cli` runs the command of the same name, whatever else is listed.
  expect(manifest.bin["busabase-cli"]).toBe("./bin/busabase-cli.mjs");
});
