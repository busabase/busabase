import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configPath,
  currentSearchPath,
  daemonHome,
  defaultFolder,
  readDaemonConfig,
  readServerStates,
  updateDaemonConfig,
  writeServerStates,
} from "./store";

const originalHome = process.env.HOME;
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "busabase-daemon-store-"));
  process.env.HOME = home;
});

afterEach(() => {
  process.env.HOME = originalHome;
  rmSync(home, { recursive: true, force: true });
});

const connection = {
  server: "https://busabase.com",
  computerId: "computer-1",
  credential: "credential-1",
  name: "Laptop",
  url: "https://busabase.com/dashboard/team/agents",
};

describe("what the daemon keeps on this computer", () => {
  it("is the same computer after connecting again", () => {
    const { deviceId } = updateDaemonConfig(() => ({}));
    updateDaemonConfig(() => ({ servers: [connection] }));
    expect(readDaemonConfig()).toMatchObject({ deviceId, servers: [connection] });
  });

  it("works in a folder of its own until the person names one", () => {
    expect(readDaemonConfig().folder).toBe(join(home, "busabase-agents"));
    expect(defaultFolder()).toBe(join(home, "busabase-agents"));
    updateDaemonConfig(() => ({ folder: "/work" }));
    expect(readDaemonConfig().folder).toBe("/work");
  });

  it.skipIf(process.platform === "win32")("keeps the credential readable by its owner only", () => {
    updateDaemonConfig(() => ({ servers: [connection] }));
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
    expect(statSync(daemonHome()).mode & 0o777).toBe(0o700);
  });

  it("replaces the file in one step, so the running daemon never reads half of it", () => {
    updateDaemonConfig(() => ({ servers: [connection] }));
    const before = statSync(configPath()).ino;
    updateDaemonConfig(() => ({ folder: "/work" }));
    // Written elsewhere and moved into place: another file, and nothing left behind.
    expect(statSync(configPath()).ino).not.toBe(before);
    expect(readdirSync(daemonHome())).toEqual(["computers.json"]);
  });

  it("reads as empty when a file is missing or damaged", () => {
    expect(readServerStates()).toEqual({});
    writeServerStates({ a: { status: "connected", since: "2027-01-01T00:00:00.000Z" } });
    writeFileSync(join(daemonHome(), "state.json"), "{");
    expect(readServerStates()).toEqual({});
  });

  it("remembers the shell's own folders, not the temporary ones npx adds", () => {
    const npx = join(home, ".npm", "_npx", "abc", "node_modules", ".bin");
    expect(currentSearchPath([npx, "/usr/bin", "relative", ""].join(delimiter))).toEqual([
      "/usr/bin",
    ]);
  });
});
