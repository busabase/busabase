import type { ChildProcessByStdio } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configFilePath,
  heartbeatFilePath,
  pidFilePath,
  readDeviceConfig,
  writeDeviceConfig,
} from "../config";

/**
 * Exercises the real CLI as a subprocess against a scratch home directory —
 * not a unit test of the internal functions, because the whole point of
 * this task (spec §5.4b) is process lifecycle behavior that only shows up
 * when something is actually spawned, detached, and killed.
 *
 * Spawned explicitly via the `tsx` binary rather than
 * `[process.execPath, ...process.execArgv]`: that trick is correct in
 * `local-daemon.ts` (the CLI re-invoking *itself* always has a consistent
 * loader), but here the parent process is vitest's own worker, whose
 * `execArgv` carries vite-node's module system, not a loader a freshly
 * spawned `node cli.ts` can reuse to parse TypeScript.
 */
const CLI_ENTRY = fileURLToPath(new URL("../cli.ts", import.meta.url));
const TSX_BIN = fileURLToPath(
  new URL("../../../../node_modules/tsx/dist/cli.mjs", import.meta.url),
);

function runCli(args: string[], home: string) {
  return spawnSync(process.execPath, [TSX_BIN, CLI_ENTRY, ...args, "--home", home, "--json"], {
    encoding: "utf8",
    timeout: 10_000,
  });
}

function readJson(stdout: string): unknown {
  return JSON.parse(stdout);
}

const FAKE_ROUTER_SCRIPT = fileURLToPath(
  new URL("./__fixtures__/fake-router-server.mjs", import.meta.url),
);

/**
 * A minimal fake Router — just enough of `POST /api/v1/machines/redeem` to
 * exercise the CLI's real HTTP call (task #5), without needing the full
 * Next.js app. Always succeeds, since these tests are about daemon
 * lifecycle (detach/self-heal/stale_pid), not the redeem endpoint's own
 * business rules — those are covered in `machines-logic.integration.test.ts`
 * and `apps/acprouter/tests/machines-redeem-route.test.ts`.
 *
 * Spawned as its own OS process (`__fixtures__/fake-router-server.mjs`),
 * not hosted inline via `http.createServer` in this test file — a server
 * living in the test runner's own process is unreachable from the CLI
 * subprocess this test spawns (a grandchild relative to the runner);
 * sibling processes can reach each other over loopback, a grandchild
 * cannot reach a server in its grandparent. This is a hard-won finding,
 * not a stylistic choice — the inline version hangs every CLI `fetch()`
 * call until `spawnSync`'s own timeout kills it, with zero output.
 */
function startFakeRouter(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve, reject) => {
    const proc: ChildProcessByStdio<null, Readable, Readable> = spawn(
      process.execPath,
      [FAKE_ROUTER_SCRIPT],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error("Fake router did not report ready in time"));
    }, 5000);

    proc.stdout.on("data", (chunk: Buffer) => {
      const match = chunk.toString().match(/SERVER_READY (\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve({
          url: `http://127.0.0.1:${match[1]}`,
          close: () => proc.kill(),
        });
      }
    });
    proc.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

describe("acprouter-cli daemon lifecycle", () => {
  let home: string;
  let fakeRouter: { url: string; close: () => void };

  beforeAll(async () => {
    fakeRouter = await startFakeRouter();
  });

  afterAll(() => {
    fakeRouter.close();
  });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "acprouter-cli-test-"));
  });

  afterEach(() => {
    // Best-effort: stop whatever might still be running before deleting the dir.
    runCli(["stop", "--force"], home);
    rmSync(home, { recursive: true, force: true });
  });

  it("connect without a config and without --server/--token fails, not hangs", () => {
    const result = runCli(["connect"], home);
    expect(result.status).toBe(1);
  });

  it("connect starts a detached bridge that survives the CLI process exiting", () => {
    const connect = runCli(["connect", "--server", fakeRouter.url, "--token", "tok_test"], home);
    expect(connect.status).toBe(0);
    const connected = readJson(connect.stdout) as { pid: number };
    expect(connected.pid).toBeGreaterThan(0);
    expect(existsSync(pidFilePath(home))).toBe(true);
    expect(existsSync(configFilePath(home))).toBe(true);

    const status = runCli(["status"], home);
    const statusResult = readJson(status.stdout) as { status: string; pid: number };
    expect(statusResult.status).toBe("running");
    expect(statusResult.pid).toBe(connected.pid);
  });

  it("connect is idempotent — a second run reports already_running, not a new PID", () => {
    const first = runCli(["connect", "--server", fakeRouter.url, "--token", "tok_test"], home);
    const firstPid = (readJson(first.stdout) as { pid: number }).pid;

    const second = runCli(["connect"], home);
    const secondResult = readJson(second.stdout) as { action: string; pid: number };
    expect(secondResult.action).toBe("already_running");
    expect(secondResult.pid).toBe(firstPid);
  });

  it("switches a live bridge to a new directory after confirmation without manual stop", () => {
    const args = ["connect", "--server", fakeRouter.url, "--token"];
    const first = runCli([...args, "first"], home);
    expect(first.status).toBe(0);
    const { pid } = JSON.parse(first.stdout);
    const original = readDeviceConfig(home);
    const retry = (input: string) =>
      spawnSync(process.execPath, [TSX_BIN, CLI_ENTRY, ...args, "second", "--home", home], {
        cwd: home,
        input,
        encoding: "utf8",
        timeout: 10_000,
      });
    const cancelled = retry("");
    expect(cancelled.stdout).toMatch(/cancelled/i);
    expect(readDeviceConfig(home)).toEqual(original);
    expect(() => process.kill(pid, 0)).not.toThrow();

    const second = retry("y\n");
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("active sessions");
    expect(readDeviceConfig(home)?.machineId).not.toBe(original?.machineId);
    expect(realpathSync(readDeviceConfig(home)?.dir ?? "")).toBe(realpathSync(home));
    expect(() => process.kill(pid, 0)).toThrow();
    const current = JSON.parse(runCli(["status"], home).stdout);
    expect(current.status).toBe("running");
    expect(current.pid).not.toBe(pid);
  }, 25_000);

  it("does not create an idle bridge on restart before registration", () => {
    const result = runCli(["restart"], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/connect/i);
    expect(existsSync(pidFilePath(home))).toBe(false);
  });

  it("can stop a foreground bridge from another terminal", async () => {
    writeDeviceConfig(home, {
      server: fakeRouter.url,
      machineId: "existing",
      dir: home,
      intendedAgentSlug: null,
      connectedAt: new Date().toISOString(),
    });
    const foreground = spawn(
      process.execPath,
      [TSX_BIN, CLI_ENTRY, "start", "--foreground", "--home", home],
      { stdio: "ignore" },
    );
    let pid: number | undefined;
    try {
      await vi.waitFor(() => expect(existsSync(heartbeatFilePath(home))).toBe(true), {
        timeout: 5000,
      });
      pid = JSON.parse(readFileSync(pidFilePath(home), "utf8")).pid;
      const stopped = runCli(["stop", "--timeout", "2"], home);
      expect(stopped.status).toBe(0);
      expect(readJson(stopped.stdout)).toEqual({ action: "stopped", pid });
      await vi.waitFor(() => expect(foreground.exitCode).toBe(0));
    } finally {
      if (foreground.exitCode === null) {
        if (pid) {
          try {
            process.kill(pid, "SIGTERM");
          } catch {
            // Already exited.
          }
        }
        foreground.kill();
      }
    }
  }, 15_000);

  it("stop cleans up the PID file, and status afterwards reads stopped", () => {
    runCli(["connect", "--server", fakeRouter.url, "--token", "tok_test"], home);
    const stop = runCli(["stop"], home);
    expect(stop.status).toBe(0);
    expect(existsSync(pidFilePath(home))).toBe(false);

    const status = runCli(["status"], home);
    expect((readJson(status.stdout) as { status: string }).status).toBe("stopped");
  });

  it("an externally-killed process is reported as stale_pid, not stopped", () => {
    const connect = runCli(["connect", "--server", fakeRouter.url, "--token", "tok_test"], home);
    const pid = (readJson(connect.stdout) as { pid: number }).pid;

    process.kill(pid, "SIGKILL");
    // Give the OS a moment to actually reap/mark the process gone.
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
    }

    const status = runCli(["status"], home);
    expect((readJson(status.stdout) as { status: string }).status).toBe("stale_pid");
  });

  it("connect self-heals from stale_pid without requiring --server/--token again", () => {
    const connect = runCli(["connect", "--server", fakeRouter.url, "--token", "tok_test"], home);
    const firstPid = (readJson(connect.stdout) as { pid: number }).pid;
    process.kill(firstPid, "SIGKILL");
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      try {
        process.kill(firstPid, 0);
      } catch {
        break;
      }
    }

    const healed = runCli(["connect"], home);
    expect(healed.status).toBe(0);
    const healedResult = readJson(healed.stdout) as { action: string; pid: number; server: string };
    expect(healedResult.action).toBe("self_healed");
    expect(healedResult.pid).not.toBe(firstPid);
    expect(healedResult.server).toBe(fakeRouter.url);
  });

  it("a live process with a stale heartbeat is reported as unresponsive, not running", () => {
    const connect = runCli(["connect", "--server", fakeRouter.url, "--token", "tok_test"], home);
    const pid = (readJson(connect.stdout) as { pid: number }).pid;
    expect(existsSync(heartbeatFilePath(home))).toBe(true);

    // Simulate a hung event loop: the PID is still alive, but its heartbeat
    // stopped ticking well past `HEARTBEAT_STALE_MS` ago — this is the exact
    // scenario a bare signal-0 liveness probe cannot distinguish from
    // "running fine", which is the whole reason `unresponsive` exists.
    writeFileSync(
      heartbeatFilePath(home),
      JSON.stringify({
        pid,
        updatedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
        connected: true,
      }),
    );

    const status = runCli(["status"], home);
    const statusResult = readJson(status.stdout) as { status: string; pid: number };
    expect(statusResult.status).toBe("unresponsive");
    expect(statusResult.pid).toBe(pid);
  });

  it("restart replaces the running process with a new PID", () => {
    const connect = runCli(["connect", "--server", fakeRouter.url, "--token", "tok_test"], home);
    const firstPid = (readJson(connect.stdout) as { pid: number }).pid;

    const restart = runCli(["restart"], home);
    expect(restart.status).toBe(0);
    const restarted = readJson(restart.stdout) as { pid: number };
    expect(restarted.pid).not.toBe(firstPid);
    expect(existsSync(pidFilePath(home))).toBe(true);
  });
});
