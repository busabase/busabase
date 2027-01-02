import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  ensureAcprouterHome,
  HEARTBEAT_STALE_MS,
  type HeartbeatInfo,
  LOG_BACKUP_COUNT,
  LOG_MAX_BYTES,
  logFilePath,
  pidFilePath,
  readHeartbeat,
  resolveAcprouterHome,
} from "../config";

/**
 * The hidden subcommand the bridge re-invokes itself with when spawned.
 *
 * Rather than resolving a separate compiled runner file (fragile across dev
 * mode/tsx vs. the tsup-bundled dist, where relative `import.meta.url` paths
 * resolve differently before and after bundling), the bridge process is just
 * the CLI re-executing itself: `spawn(process.execPath, [...process.execArgv,
 * process.argv[1], RUN_BRIDGE_COMMAND])`. `process.argv[1]` is whatever
 * script the user actually ran, and forwarding `process.execArgv` carries
 * tsx's loader hook through to the child in dev mode — the same trick other
 * self-re-exec daemon CLIs use to survive the dev/bundled split.
 */
export const RUN_BRIDGE_COMMAND = "__run-bridge";

/** Grace period after a detached spawn before we declare it "started". */
const DETACHED_STARTUP_GRACE_MS = 1000;
/** Default time to wait for a graceful SIGTERM exit before `--force` escalates. */
export const DEFAULT_STOP_TIMEOUT_MS = 15_000;
const KILL_GRACE_MS = 3000;

export interface PidInfo {
  pid: number;
  startedAt: string;
  foreground?: boolean;
}

/**
 * The four states a bridge can be in — collapsing "stale PID file" and
 * "unresponsive" into a single "not running" loses exactly the distinction
 * that makes a status command trustworthy (spec §5.4b, modelled on the same
 * PID-file-vs-liveness-check pattern other local daemon CLIs use).
 */
export type BridgeStatus = "running" | "stopped" | "stale_pid" | "unresponsive";

export interface LocalDaemonState {
  home: string;
  pidPath: string;
  logPath: string;
  pidInfo: PidInfo | null;
  running: boolean;
  stalePidFile: boolean;
  /** Only a recent sample from the current process can speak for this bridge. */
  heartbeat: HeartbeatInfo | null;
}

export interface DetachedStartResult {
  pid: number | null;
  logPath: string;
}

function readPidFile(path: string): PidInfo | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!Number.isSafeInteger(parsed?.pid) || parsed.pid <= 1) return null;
    return {
      pid: parsed.pid,
      startedAt: parsed.startedAt ?? "unknown",
      foreground: parsed.foreground === true,
    };
  } catch {
    return null;
  }
}

/** `process.kill(pid, 0)` throws if the process doesn't exist or we lack permission — a pure liveness probe. */
export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Detached bridges lead their own POSIX process group. Foreground bridges
// share the terminal's group, so signal only the bridge and let it shut down
// its sessions. PID files from older detached bridges have no foreground flag.
function signalBridge({ pid, foreground }: PidInfo, signal: NodeJS.Signals): void {
  try {
    process.kill(process.platform === "win32" || foreground ? pid : -pid, signal);
  } catch {
    // The bridge may already have exited. waitForExit checks the actual PID.
  }
}

// On Windows an external SIGTERM forcibly terminates Node with exit code 1.
// Scope a cooperative stop request to this foreground run, even after PID reuse.
export function foregroundStopPath(pidPath: string, info: PidInfo): string {
  return `${pidPath}.${info.pid}.${Date.parse(info.startedAt)}.stop`;
}

function removeStateFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone — fine.
  }
}

/**
 * Renames `bridge.log` → `.1` → `.2` (oldest dropped) once it crosses
 * `maxBytes`, so a long-lived bridge never grows an unbounded log file.
 * Synchronous, matching `runner.ts`'s existing `appendFileSync` — the log
 * write itself is already sync, and rotation only ever runs immediately
 * before it, so there is no new blocking behavior introduced here, just a
 * cheap `statSync` on the common (no rotation needed) path.
 */
export function rotateLogIfNeeded(
  logPath: string,
  maxBytes: number = LOG_MAX_BYTES,
  backupCount: number = LOG_BACKUP_COUNT,
): boolean {
  let size: number;
  try {
    size = statSync(logPath).size;
  } catch {
    return false; // No log file yet — nothing to rotate.
  }
  if (size < maxBytes) return false;

  try {
    unlinkSync(`${logPath}.${backupCount}`);
  } catch {
    // Already gone, or never existed — fine either way.
  }
  for (let index = backupCount - 1; index >= 1; index -= 1) {
    try {
      renameSync(`${logPath}.${index}`, `${logPath}.${index + 1}`);
    } catch {
      // That backup slot didn't exist yet — fine, nothing to shift.
    }
  }
  try {
    renameSync(logPath, `${logPath}.1`);
  } catch {
    return false; // Lost a race with something else touching the file — next check will retry.
  }
  return true;
}

export function tailLog(home?: string, lines = 30): string | null {
  const logPath = logFilePath(resolveAcprouterHome(home));
  if (!existsSync(logPath)) return null;
  const content = readFileSync(logPath, "utf8").split("\n");
  return content.slice(-lines).join("\n");
}

function currentHeartbeat(home: string, processInfo: PidInfo): HeartbeatInfo | null {
  const heartbeat = readHeartbeat(home);
  if (!heartbeat || heartbeat.pid !== processInfo.pid) return null;
  const timestamp = Date.parse(heartbeat.updatedAt);
  const age = Date.now() - timestamp;
  if (timestamp < Date.parse(processInfo.startedAt)) return null;
  return age >= 0 && age <= HEARTBEAT_STALE_MS ? heartbeat : null;
}

export function resolveLocalDaemonState(home?: string): LocalDaemonState {
  const resolvedHome = resolveAcprouterHome(home);
  const pidPath = pidFilePath(resolvedHome);
  const logPath = logFilePath(resolvedHome);
  const pidInfo = readPidFile(pidPath);
  const running = pidInfo ? isProcessRunning(pidInfo.pid) : false;

  return {
    home: resolvedHome,
    pidPath,
    logPath,
    pidInfo,
    running,
    stalePidFile: Boolean(pidInfo) && !running,
    heartbeat: running && pidInfo ? currentHeartbeat(resolvedHome, pidInfo) : null,
  };
}

/**
 * Named status a human reads, distinct from the boolean `running` other
 * callers key off of: `stale_pid` (a PID file survives a crashed process)
 * and `unresponsive` (alive by signal-0 but not answering) must never both
 * collapse into "not running" — that is the whole point of this type.
 *
 * `unresponsive` is decided by heartbeat freshness (`runner.ts` writes one
 * every `HEARTBEAT_INTERVAL_MS`; `isHeartbeatFresh` above reads it), not by
 * probing the actual bridge↔Router connection — a reconnect backoff in
 * progress is normal and must NOT read as unresponsive, but a heartbeat that
 * has stopped ticking altogether means the process's own event loop is
 * hung, which a signal-0 probe can never see (the OS still schedules a
 * stuck process; it just isn't doing anything).
 */
export function resolveBridgeStatus(state: LocalDaemonState): BridgeStatus {
  if (state.running) return state.heartbeat ? "running" : "unresponsive";
  if (state.stalePidFile) return "stale_pid";
  return "stopped";
}

/** The command a background process runs, over this process's own variables. */
export interface BridgeLaunch {
  executable: string;
  args: string[];
  env?: Readonly<Record<string, string>>;
}

export interface StartOptions {
  home?: string;
  /** Another product's own process. ACP Router's bridge when omitted. */
  launch?: BridgeLaunch;
}

const bridgeLaunch = (home: string): BridgeLaunch => ({
  executable: process.execPath,
  args: [...process.execArgv, process.argv[1] ?? "", RUN_BRIDGE_COMMAND],
  env: { ACPROUTER_HOME: home },
});

function getErrorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "UNKNOWN";
}

/** Resolves once the child either genuinely spawns or the OS-level `spawn()` call itself fails (e.g. `EINVAL`) — distinct from the child later exiting on its own. */
function waitForSpawnOrError(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      child.off("spawn", onSpawn);
      reject(error);
    };
    const onSpawn = () => {
      child.off("error", onError);
      resolve();
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
  });
}

export interface SpawnDetachedDependencies {
  /** Node, unless told otherwise. */
  executable?: string;
  platform?: NodeJS.Platform;
  /** Injectable so the Windows `EINVAL` retry path is unit-testable without an actual Windows machine. */
  spawnFn?: typeof spawn;
}

/**
 * `windowsHide: true` (the default we want, so a detached bridge never
 * flashes a console window) has a known Node/Windows combination that fails
 * the underlying spawn syscall with `EINVAL` — retrying once with
 * `windowsHide: false` on that specific failure is the same fallback
 * Buda Connector uses. On POSIX, `windowsHide` has no
 * meaning there, so the single attempt always applies and either succeeds or
 * fails for an unrelated reason (nothing left to retry into).
 */
export async function spawnDetachedOrThrow(
  args: string[],
  env: NodeJS.ProcessEnv,
  dependencies: SpawnDetachedDependencies = {},
): Promise<ChildProcess> {
  const platform = dependencies.platform ?? process.platform;
  const spawnFn = dependencies.spawnFn ?? spawn;
  const strategies = platform === "win32" ? [true, false] : [true];
  let lastError: unknown;
  for (const [index, windowsHide] of strategies.entries()) {
    const child = spawnFn(dependencies.executable ?? process.execPath, args, {
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide,
      env,
    });
    try {
      await waitForSpawnOrError(child);
      return child;
    } catch (error) {
      lastError = error;
      const shouldRetry =
        index < strategies.length - 1 && platform === "win32" && getErrorCode(error) === "EINVAL";
      if (!shouldRetry) {
        throw new Error(`Bridge process creation failed: ${getErrorCode(error)}`, {
          cause: error,
        });
      }
      // Fall through to the next strategy (windowsHide: false).
    }
  }
  // Unreachable given `strategies` is always non-empty, but keeps the return type honest.
  throw new Error("Bridge process creation failed without a spawn attempt", { cause: lastError });
}

/**
 * Starts the bridge detached — `spawn(detached:true, stdio:ignore)` +
 * `unref()` so the CLI's own process can exit without taking the bridge
 * down, and the user's terminal is never held hostage (spec §5.4b).
 *
 * Waits a short grace period and, if the child exits within it, reports the
 * real reason plus the log tail rather than claiming "started ✓" over a
 * process that is already dead.
 */
export async function startDetached(options: StartOptions = {}): Promise<DetachedStartResult> {
  const home = resolveAcprouterHome(options.home);
  ensureAcprouterHome(home);
  const logPath = logFilePath(home);
  const launch = options.launch ?? bridgeLaunch(home);

  const child = await spawnDetachedOrThrow(
    launch.args,
    { ...process.env, ...launch.env },
    { executable: launch.executable },
  );
  child.unref();

  const outcome = await new Promise<{
    exitedEarly: boolean;
    code: number | null;
    signal: string | null;
  }>((resolve) => {
    let settled = false;
    const finish = (value: {
      exitedEarly: boolean;
      code: number | null;
      signal: string | null;
    }) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(
      () => finish({ exitedEarly: false, code: null, signal: null }),
      DETACHED_STARTUP_GRACE_MS,
    );
    child.once("error", () => {
      clearTimeout(timer);
      finish({ exitedEarly: true, code: null, signal: null });
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      finish({ exitedEarly: true, code, signal });
    });
  });

  if (outcome.exitedEarly) {
    const reason = `exit code ${outcome.code ?? "unknown"}${outcome.signal ? ` (${outcome.signal})` : ""}`;
    const recentLogs = tailLog(home);
    throw new Error(
      [`Bridge failed to start (${reason}).`, recentLogs ? `Recent log:\n${recentLogs}` : null]
        .filter(Boolean)
        .join("\n\n"),
    );
  }

  return { pid: child.pid ?? null, logPath };
}

/** Runs the bridge in the foreground (`--foreground`) — inherits stdio, blocks until it exits. */
export function startForeground(options: StartOptions = {}): Promise<number> {
  const home = resolveAcprouterHome(options.home);
  ensureAcprouterHome(home);

  const launch = options.launch ?? bridgeLaunch(home);
  const child: ChildProcess = spawn(launch.executable, [...launch.args, "--foreground"], {
    stdio: "inherit",
    env: { ...process.env, ...launch.env },
  });

  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 0));
  });
}

export interface StopOptions {
  home?: string;
  /** A replacement may only stop the same live bridge the user approved. */
  expected?: PidInfo;
  timeoutMs?: number;
  force?: boolean;
  killTimeoutMs?: number;
}

export type StopResult =
  | { action: "not_running" }
  | { action: "stopped"; pid: number }
  | { action: "killed"; pid: number };

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isProcessRunning(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !isProcessRunning(pid);
}

/** Graceful stop with timeout → `--force` escalates to SIGKILL for the bridge or its detached group. */
export async function stopDaemon(options: StopOptions = {}): Promise<StopResult> {
  const state = resolveLocalDaemonState(options.home);
  if (!state.pidInfo) return { action: "not_running" };
  if (
    options.expected &&
    (!isDeepStrictEqual(state.pidInfo, options.expected) || (state.running && !state.heartbeat))
  ) {
    throw new Error("Cannot verify the original bridge. Check its status.");
  }

  const pid = state.pidInfo.pid;
  const clearPid = () => {
    // A new bridge may have claimed the file while we waited for this one to exit.
    if (isDeepStrictEqual(readPidFile(state.pidPath), state.pidInfo))
      removeStateFile(state.pidPath);
  };
  if (!isProcessRunning(pid)) {
    clearPid();
    return { action: "not_running" };
  }

  const request =
    process.platform === "win32" && state.pidInfo.foreground
      ? foregroundStopPath(state.pidPath, state.pidInfo)
      : null;
  if (request) writeFileSync(request, "", { flag: "a" });
  else signalBridge(state.pidInfo, "SIGTERM");
  const exitedGracefully = await waitForExit(pid, options.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS);
  if (request) removeStateFile(request);
  if (exitedGracefully) {
    clearPid();
    return { action: "stopped", pid };
  }

  if (!options.force) {
    throw new Error(
      `Bridge (PID ${pid}) did not stop within the timeout. Re-run with --force to send SIGKILL.`,
    );
  }

  signalBridge(state.pidInfo, "SIGKILL");
  const killed = await waitForExit(pid, options.killTimeoutMs ?? KILL_GRACE_MS);
  clearPid();
  if (!killed) {
    throw new Error(`Bridge (PID ${pid}) did not exit even after SIGKILL.`);
  }
  return { action: "killed", pid };
}
