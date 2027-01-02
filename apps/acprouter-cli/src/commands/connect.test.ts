import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDeviceConfig, writeDeviceConfig } from "../config";
import { startDetached, stopDaemon } from "../daemon/local-daemon";
import {
  readPersistentServiceStatus,
  startPersistentService,
  stopPersistentService,
} from "../daemon/service-manager";
import { RedeemError } from "../redeem";
import { runConnect } from "./connect";

const localDaemonState = vi.hoisted(() => ({
  running: false as boolean,
  pidInfo: null as { pid: number; startedAt: string } | null,
  heartbeat: null as { pid: number; connected: boolean } | null,
}));

vi.mock("../daemon/local-daemon", () => ({
  resolveLocalDaemonState: vi.fn(() => ({
    ...localDaemonState,
    logPath: "/fake/bridge.log",
  })),
  startDetached: vi.fn(async () => ({ pid: 4242, logPath: "/fake/bridge.log" })),
  startForeground: vi.fn(async () => 0),
  stopDaemon: vi.fn(async () => {
    localDaemonState.running = false;
    return { action: "stopped", pid: 1234 };
  }),
}));

vi.mock("../daemon/service-manager", () => ({
  readPersistentServiceStatus: vi.fn(() => ({ installed: false })),
  stopPersistentService: vi.fn(),
  startPersistentService: vi.fn(() => ({ manager: "systemd-user" })),
}));

const redeemMock = vi.hoisted(() => vi.fn());
vi.mock("../redeem", async () => {
  const actual = await vi.importActual<typeof import("../redeem")>("../redeem");
  return { ...actual, redeemEnrollmentToken: redeemMock };
});

describe("runConnect — task #6.1 re-enrollment confirmation", () => {
  let home: string;
  const originalExitCode = process.exitCode;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "acprouter-cli-connect-test-"));
    localDaemonState.running = false;
    localDaemonState.pidInfo = null;
    localDaemonState.heartbeat = null;
    vi.clearAllMocks();
    redeemMock.mockReset();
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    vi.mocked(readPersistentServiceStatus).mockReset();
    rmSync(home, { recursive: true, force: true });
  });

  function seedExistingConfig() {
    writeDeviceConfig(home, {
      server: "https://old.example.test",
      machineId: "machine_old",
      dir: "/old/dir",
      connectedAt: "2026-01-01T00:00:00.000Z",
      intendedAgentSlug: null,
    });
  }

  describe("replacing a running bridge", () => {
    const target = {
      server: "https://new.example.test",
      dir: "/new/project",
      token: "one-time-secret",
      json: true,
      confirm: async () => true,
    };
    const redeemed = { machineId: "machine_new", intendedAgentSlug: null };
    const error = vi.fn();
    const output = vi.fn();

    beforeEach(() => {
      seedExistingConfig();
      localDaemonState.running = true;
      localDaemonState.pidInfo = { pid: 1234, startedAt: new Date().toISOString() };
      localDaemonState.heartbeat = { pid: 1234, connected: true };
      vi.spyOn(console, "error").mockImplementation(error);
      vi.spyOn(console, "log").mockImplementation(output);
    });

    it.each([true, false])(
      "replaces only after confirmation and redemption (connected=%s)",
      async (connected) => {
        localDaemonState.heartbeat = { pid: 1234, connected };
        const confirm = vi.fn(target.confirm);
        redeemMock.mockResolvedValueOnce(redeemed);
        await runConnect({ home, ...target, confirm });
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining("/old/dir"));
        expect(confirm).toHaveBeenCalledBefore(redeemMock);
        expect(redeemMock).toHaveBeenCalledTimes(1);
        expect(redeemMock).toHaveBeenCalledBefore(vi.mocked(stopDaemon));
        expect(stopDaemon).toHaveBeenCalledBefore(vi.mocked(startDetached));
        expect(readDeviceConfig(home)).toMatchObject({
          ...redeemed,
          dir: target.dir,
          server: target.server,
        });
        expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ action: "started", pid: 4242 });
        expect(
          JSON.stringify([confirm.mock.calls, output.mock.calls, error.mock.calls]),
        ).not.toContain(target.token);
      },
    );

    it("stops and starts the native service without launching an unmanaged copy", async () => {
      vi.mocked(readPersistentServiceStatus).mockReturnValue({
        manager: "systemd-user",
        installed: true,
        enabled: true,
        running: true,
        definitionPath: null,
      });
      vi.mocked(stopPersistentService).mockImplementationOnce(() => {
        localDaemonState.running = false;
        return { manager: "systemd-user", action: "stopped", definitionPath: null };
      });
      redeemMock.mockResolvedValueOnce(redeemed);
      await runConnect({ home, ...target });
      expect(redeemMock).toHaveBeenCalledBefore(vi.mocked(stopPersistentService));
      expect(stopPersistentService).toHaveBeenCalledBefore(vi.mocked(startPersistentService));
      expect(startDetached).not.toHaveBeenCalled();
      expect(readDeviceConfig(home)?.machineId).toBe(redeemed.machineId);
    });

    it("refuses unattended JSON replacement without consuming a token or prompting", async () => {
      await runConnect({ home, ...target, confirm: undefined });
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(error.mock.calls[0][0]).error).toMatch(/without --json/);
      expect(output).not.toHaveBeenCalled();
      expect(redeemMock).not.toHaveBeenCalled();
      expect(stopDaemon).not.toHaveBeenCalled();
    });

    it("keeps the old bridge on decline", async () => {
      const before = readDeviceConfig(home);
      await runConnect({ home, ...target, confirm: async () => false });
      expect(redeemMock).not.toHaveBeenCalled();
      expect(JSON.parse(output.mock.calls[0][0]).action).toBe("declined");
      expect(stopDaemon).not.toHaveBeenCalled();
      expect(readDeviceConfig(home)).toEqual(before);
    });

    it("keeps the old bridge on rejected redemption", async () => {
      const before = readDeviceConfig(home);
      redeemMock.mockRejectedValueOnce(new RedeemError("expired", "Token expired"));
      await runConnect({ home, ...target });
      expect(process.exitCode).toBe(1);
      expect(stopDaemon).not.toHaveBeenCalled();
      expect(stopPersistentService).not.toHaveBeenCalled();
      expect(startDetached).not.toHaveBeenCalled();
      expect(readDeviceConfig(home)).toEqual(before);
    });

    it("does not spend a token on a PID without a current heartbeat", async () => {
      localDaemonState.heartbeat = null;
      await runConnect({ home, ...target });
      expect(process.exitCode).toBe(1);
      expect(redeemMock).not.toHaveBeenCalled();
      expect(stopDaemon).not.toHaveBeenCalled();
    });

    it("does not stop a new bridge that appeared while redeeming", async () => {
      redeemMock.mockImplementationOnce(async () => {
        localDaemonState.pidInfo = { pid: 5678, startedAt: new Date().toISOString() };
        localDaemonState.heartbeat = { pid: 5678, connected: true };
        return redeemed;
      });
      await runConnect({ home, ...target });
      expect(process.exitCode).toBe(1);
      expect(stopDaemon).not.toHaveBeenCalled();
      expect(readDeviceConfig(home)?.machineId).toBe("machine_old");
    });

    it("preserves an enrollment written by a concurrent command", async () => {
      const saved = readDeviceConfig(home);
      if (!saved) throw new Error("Missing test enrollment");
      const replacement = { ...saved, machineId: "other" };
      redeemMock.mockImplementationOnce(async () => {
        writeDeviceConfig(home, replacement);
        return redeemed;
      });
      await runConnect({ home, ...target });
      expect(process.exitCode).toBe(1);
      expect(stopDaemon).not.toHaveBeenCalled();
      expect(readDeviceConfig(home)).toEqual(replacement);
    });

    it("preserves the old config on shutdown failure", async () => {
      redeemMock.mockResolvedValueOnce(redeemed);
      vi.mocked(stopDaemon).mockRejectedValueOnce(new Error("stop timed out"));
      await runConnect({ home, ...target });
      expect(process.exitCode).toBe(1);
      expect(startDetached).not.toHaveBeenCalled();
      expect(readDeviceConfig(home)?.machineId).toBe("machine_old");
      expect(error.mock.calls[0][0]).toContain("stop timed out");
    });

    it("keeps the new enrollment recoverable when startup fails", async () => {
      redeemMock.mockResolvedValueOnce(redeemed);
      vi.mocked(startDetached).mockRejectedValueOnce(new Error("launch failed"));
      await runConnect({ home, ...target });
      expect(process.exitCode).toBe(1);
      expect(readDeviceConfig(home)?.machineId).toBe("machine_new");
      expect(error.mock.calls[0][0]).toContain("acprouter start");
    });

    it("reports disconnected without replacing a tokenless running bridge", async () => {
      localDaemonState.heartbeat = { pid: 1234, connected: false };
      await runConnect({ home, json: true });
      expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({
        action: "already_running",
        pid: 1234,
        connected: false,
      });
      expect(stopDaemon).not.toHaveBeenCalled();
      expect(redeemMock).not.toHaveBeenCalled();
    });
  });

  it("declined confirmation leaves existing config untouched and never calls redeem", async () => {
    seedExistingConfig();
    const before = readDeviceConfig(home);

    const confirm = vi.fn(async () => false);
    await runConnect({
      home,
      server: "https://new.example.test",
      token: "new-token",
      json: true,
      confirm,
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(redeemMock).not.toHaveBeenCalled();
    expect(readDeviceConfig(home)).toEqual(before);
  });

  it("confirmed-but-failed redemption leaves existing config untouched", async () => {
    seedExistingConfig();
    const before = readDeviceConfig(home);
    redeemMock.mockRejectedValueOnce(new RedeemError("invalid_token", "token is invalid"));

    const confirm = vi.fn(async () => true);
    await runConnect({
      home,
      server: "https://new.example.test",
      token: "bad-token",
      json: true,
      confirm,
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(redeemMock).toHaveBeenCalledTimes(1);
    expect(readDeviceConfig(home)).toEqual(before);
  });

  it("confirmed-and-successful redemption replaces the stored config", async () => {
    seedExistingConfig();
    redeemMock.mockResolvedValueOnce({
      machineId: "machine_new",
      intendedAgentSlug: null,
    });

    const confirm = vi.fn(async () => true);
    await runConnect({
      home,
      server: "https://new.example.test",
      token: "good-token",
      json: true,
      confirm,
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(redeemMock).toHaveBeenCalledTimes(1);
    const after = readDeviceConfig(home);
    expect(after?.server).toBe("https://new.example.test");
    expect(after?.machineId).toBe("machine_new");
  });

  it("never prompts for confirmation on genuine first-time setup (no existing config)", async () => {
    redeemMock.mockResolvedValueOnce({
      machineId: "machine_first",
      intendedAgentSlug: null,
    });
    const confirm = vi.fn(async () => true);

    await runConnect({
      home,
      server: "https://first.example.test",
      token: "first-token",
      json: true,
      confirm,
    });

    expect(confirm).not.toHaveBeenCalled();
    expect(redeemMock).toHaveBeenCalledTimes(1);
  });

  it("never prompts for confirmation on a bare self-heal (existing config, no token)", async () => {
    seedExistingConfig();
    const confirm = vi.fn(async () => true);

    await runConnect({ home, json: true, confirm });

    expect(confirm).not.toHaveBeenCalled();
    expect(redeemMock).not.toHaveBeenCalled();
  });

  it("task #6.2: no new agent-selection flag is introduced — intendedAgentSlug flows only from the redeemed token", async () => {
    redeemMock.mockResolvedValueOnce({
      machineId: "machine_slug",
      // Deliberately an unknown slug — real `detectAgent` reports it as not
      // installed, which skips the connect-time auth probe entirely (that
      // probe really spawns a subprocess and is out of scope for this test).
      intendedAgentSlug: "nonexistent-test-agent",
    });

    await runConnect({
      home,
      server: "https://first.example.test",
      token: "first-token",
      json: true,
    });

    const config = readDeviceConfig(home);
    expect(config?.intendedAgentSlug).toBe("nonexistent-test-agent");
  });

  it("task #6.4: persists the redeemed bridgeCredential into device config and tightens file permissions", async () => {
    redeemMock.mockResolvedValueOnce({
      machineId: "machine_cred",
      intendedAgentSlug: null,
      bridgeCredential: "raw-bridge-secret",
    });

    await runConnect({
      home,
      server: "https://first.example.test",
      token: "first-token",
      json: true,
    });

    const config = readDeviceConfig(home);
    expect(config?.bridgeCredential).toBe("raw-bridge-secret");

    if (process.platform !== "win32") {
      const { statSync } = await import("node:fs");
      const mode = statSync(join(home, "config.json")).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it("legacy enrollment (no bridgeCredential) never narrows config.json permissions", async () => {
    redeemMock.mockResolvedValueOnce({
      machineId: "machine_legacy",
      intendedAgentSlug: null,
    });

    await runConnect({
      home,
      server: "https://first.example.test",
      token: "first-token",
      json: true,
    });

    const config = readDeviceConfig(home);
    expect(config?.bridgeCredential).toBeUndefined();
    expect(readFileSync(join(home, "config.json"), "utf8")).not.toContain("bridgeCredential");
  });
});
