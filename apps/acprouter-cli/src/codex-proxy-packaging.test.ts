import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// `agent-spawn.ts` launches Codex with CODEX_PATH=<package root>/bin/codex-app-server.mjs,
// which Codex spawns directly, so the installed file must be executable. The packer
// resets every file to 0644 except those listed under `bin` (the published 0.2.4
// shipped it 0644, so every Codex session failed with EACCES).
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("Codex app-server proxy packaging", () => {
  it("ships the launcher executable", () => {
    const pkg = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")) as {
      bin?: Record<string, string>;
    };
    expect(Object.values(pkg.bin ?? {})).toContain("./bin/codex-app-server.mjs");
  });
});
