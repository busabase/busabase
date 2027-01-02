import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pidFilePath, writeDeviceConfig, writeHeartbeat } from "../config";
import { runStart } from "./connect";
import { runDoctor } from "./doctor";
import { runWait } from "./wait";

describe("installed bridge management", () => {
  const originalExitCode = process.exitCode;
  let root: string;
  let home: string;
  const stdout = vi.fn();
  const stderr = vi.fn();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "acprouter-management-"));
    home = join(root, "bridge");
    vi.spyOn(console, "log").mockImplementation(stdout);
    vi.spyOn(console, "error").mockImplementation(stderr);
  });
  afterEach(() => {
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    vi.clearAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  function seedBridge(connected: boolean) {
    mkdirSync(home);
    writeDeviceConfig(home, {
      server: "https://private.example.com",
      machineId: "private-machine-id",
      dir: "/private/work",
      connectedAt: new Date().toISOString(),
      bridgeCredential: "private-credential",
      authStatus: { state: "sign_in_needed", detail: "private-auth" },
      intendedAgentSlug: null,
    });
    writeFileSync(
      pidFilePath(home),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    );
    writeHeartbeat(home, connected, "0.0.1");
  }

  it("leaves an unpaired home untouched and explains enrollment", async () => {
    await runStart({ home, json: true });
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(stderr.mock.calls[0][0]).error).toMatch(/connect command/);
    runDoctor({ home, json: true });
    expect(JSON.parse(stdout.mock.calls[0][0])).toMatchObject({ ok: false, enrolled: false });
    expect(existsSync(home)).toBe(false);
  });

  it("reports recovery steps without disclosing credentials or agent details", () => {
    seedBridge(false);
    runDoctor({ home, json: true });
    const output = stdout.mock.calls[0][0];
    expect(output).not.toContain("private");
    expect(JSON.parse(output)).toMatchObject({
      ok: false,
      enrolled: true,
      connected: false,
      status: "running",
      issues: [expect.stringContaining("logs -f")],
      warnings: expect.arrayContaining([
        expect.stringContaining("sign-in"),
        expect.stringContaining("restart"),
      ]),
    });
    expect(process.exitCode).toBe(1);
  });

  it("resumes idempotently and observes a fresh connection", async () => {
    seedBridge(true);
    await runStart({ home, json: true });
    expect(JSON.parse(stdout.mock.calls[0][0])).toMatchObject({
      action: "already_running",
      pid: process.pid,
    });
    await runWait({ home, json: true, timeout: "1" });
    expect(JSON.parse(stdout.mock.calls[1][0])).toEqual({ connected: true, pid: process.pid });
    runDoctor({ home, json: true });
    expect(JSON.parse(stdout.mock.calls[2][0])).toMatchObject({ ok: true, connected: true });
    expect(process.exitCode).toBe(originalExitCode);
  });

  it.each(["0.01", "-1", "Infinity", "abc"])(
    "exits unsuccessfully for timeout %s when disconnected",
    async (timeout) => {
      seedBridge(false);
      await runWait({ home, json: true, timeout });
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(stderr.mock.calls[0][0]).error).toMatch(
        timeout === "0.01" ? /Timed out/ : /positive/,
      );
      expect(stdout).not.toHaveBeenCalled();
    },
  );
});
