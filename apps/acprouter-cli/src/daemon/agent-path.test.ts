import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findAgentsInUse,
  findInstalledAgentClis,
  isCommandInstalled,
  withAgentSearchPath,
} from "./agent-path";

const windows = process.platform === "win32";

describe("agent search path", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "acprouter-path-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const install = (command: string, mode = 0o755) =>
    writeFileSync(path.join(dir, windows ? `${command}.cmd` : command), "", { mode });

  it("keeps the configured PATH first and adds the folders a service lacks", () => {
    const paths = withAgentSearchPath({ PATH: dir }).PATH?.split(path.delimiter) ?? [];
    expect(paths[0]).toBe(dir);
    expect(paths).toContain(path.dirname(process.execPath));
    expect(paths.some((entry) => entry.endsWith(path.join(".local", "bin")))).toBe(true);
  });

  it("finds an installed command and ignores a missing one", () => {
    install("acprouter-test-agent");
    expect(isCommandInstalled("acprouter-test-agent", { PATH: dir })).toBe(true);
    expect(isCommandInstalled("acprouter-test-missing", { PATH: dir })).toBe(false);
  });

  it.skipIf(windows)("ignores a file that cannot be run", () => {
    install("acprouter-test-agent", 0o644);
    expect(isCommandInstalled("acprouter-test-agent", { PATH: dir })).toBe(false);
  });

  it("reports only agents that need their own CLI", () => {
    install("doubao");
    install("claude");
    const found = findInstalledAgentClis({ PATH: dir });
    expect(found).toContain("doubao");
    expect(found).not.toContain("claude-acp");
  });

  it("reports every agent whose own command is there, whether or not running it needs that", () => {
    install("doubao");
    install("claude");
    const before = new Set(findAgentsInUse({ PATH: path.join(dir, "empty") }));
    const found = findAgentsInUse({ PATH: dir }).filter((slug) => !before.has(slug));
    // The person's own folders are searched as well, so only what this folder adds is certain.
    for (const slug of ["doubao", "claude-acp"]) {
      expect(before.has(slug) || found.includes(slug)).toBe(true);
    }
    expect(findAgentsInUse({ PATH: dir })).toEqual(
      expect.arrayContaining(findInstalledAgentClis({ PATH: dir })),
    );
  });
});
