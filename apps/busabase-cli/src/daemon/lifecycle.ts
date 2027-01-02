import { spawnSync } from "node:child_process";
import { readdir, rm } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import {
  installPersistentService,
  logFilePath,
  readPersistentServiceStatus,
  resolveLocalDaemonState,
  startDetached,
  stopDaemon,
  stopPersistentService,
  tailLog,
  uninstallPersistentService,
} from "@acprouter/cli/background-service";
import {
  ensurePinnedRuntime,
  installRuntimeFromNpm,
  type PinnedRuntime,
} from "@acprouter/cli/pinned-runtime";
import { daemonService, RUN_COMMAND } from "./service.js";
import {
  daemonHome,
  readServerStates,
  runtimeRoot,
  type ServerState,
  writeServerStates,
} from "./store.js";

/** Starting, replacing and stopping the background process. */

const PACKAGE_NAME = "busabase-cli";
const service = { service: daemonService() };

const isLinux = process.platform === "linux";

/**
 * The copy of this version the background process runs from. Its own folder, so
 * emptying npx's cache or upgrading a global install does not pull it away.
 */
export async function ensureRuntime(version: string): Promise<PinnedRuntime> {
  const entrypoint = process.argv[1] ?? "";
  // Run from source, there is nothing published to install.
  if (entrypoint.endsWith(".ts"))
    return { entrypoint, nodeArgs: process.execArgv, nodeExecutable: process.execPath, version };
  return ensurePinnedRuntime({
    root: runtimeRoot(),
    version,
    helpLine: `Usage: ${PACKAGE_NAME}`,
    install: (directory) =>
      installRuntimeFromNpm(directory, {
        spec: `${PACKAGE_NAME}@${version}`,
        packageName: PACKAGE_NAME,
        entry: `bin/${PACKAGE_NAME}.mjs`,
        version,
      }),
  });
}

/** Versions nothing runs from any more. Best effort: a file still in use stays. */
async function removeOldRuntimes(current: PinnedRuntime): Promise<void> {
  const platformRoot = join(dirname(current.nodeExecutable), "..", "..");
  if (dirname(platformRoot) !== runtimeRoot()) return;
  for (const entry of await readdir(platformRoot, { withFileTypes: true }).catch(() => []))
    if (entry.isDirectory() && entry.name !== current.version && !entry.name.startsWith("."))
      await rm(join(platformRoot, entry.name), { recursive: true, force: true }).catch(() => {});
}

export interface RunningDaemon {
  running: boolean;
  /** Not answering, though its process is there. */
  stuck: boolean;
  version?: string;
  pid?: number;
  startsAtSignIn: boolean;
  logPath: string;
}

export function readDaemon(): RunningDaemon {
  const state = resolveLocalDaemonState(daemonHome());
  const installed = readPersistentServiceStatus(service);
  // A number from before a restart of the computer can belong to another program by now;
  // only a fresh sign of life says it is ours.
  const running = state.running && state.heartbeat !== null;
  return {
    running,
    stuck: state.running && !running && installed.running === true,
    version: running ? state.heartbeat?.version : undefined,
    pid: running ? state.pidInfo?.pid : undefined,
    startsAtSignIn: installed.installed && installed.enabled !== false,
    logPath: state.logPath,
  };
}

/** Stops the process, however it was started. It starts again at the next sign-in, if set up to. */
export async function stopRunning(): Promise<boolean> {
  const before = readDaemon();
  if (readPersistentServiceStatus(service).installed) stopPersistentService(service);
  if (readDaemon().running) await stopDaemon({ home: daemonHome(), force: true });
  return before.running || before.stuck;
}

export async function removeService(): Promise<void> {
  await stopRunning();
  if (readPersistentServiceStatus(service).installed) uninstallPersistentService(service);
}

/** Starts `runtime`, replacing whatever ran before. Says why it will not start at sign-in, if so. */
export async function startRuntime(
  runtime: PinnedRuntime,
  { atSignIn }: { atSignIn: boolean },
): Promise<{ note?: string }> {
  const home = daemonHome();
  await stopRunning();
  writeServerStates({});
  let note: string | undefined;
  if (atSignIn && !runtime.nodeArgs?.length) {
    try {
      installPersistentService(
        {
          home,
          workingDirectory: homedir(),
          executable: runtime.nodeExecutable,
          cliEntry: runtime.entrypoint,
          logPath: logFilePath(home),
        },
        service,
      );
      await removeOldRuntimes(runtime);
      return { note: endsWithSession() };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      note = `It will not start by itself after a restart (${reason.split("\n")[0]}). Run this command again then.`;
      // Half installed is worse than not: it could start a second one later.
      try {
        uninstallPersistentService(service);
      } catch {
        // Never got there.
      }
    }
  } else if (readPersistentServiceStatus(service).installed) {
    uninstallPersistentService(service);
  }
  await startDetached({
    home,
    launch: {
      executable: runtime.nodeExecutable,
      args: [...(runtime.nodeArgs ?? []), runtime.entrypoint, "daemon", RUN_COMMAND],
    },
  });
  await removeOldRuntimes(runtime);
  return { note };
}

/** Windows, at sign-in: starts the process without a window and leaves. */
export async function launchHidden(): Promise<void> {
  if (readDaemon().running) return;
  await startDetached({
    home: daemonHome(),
    launch: {
      executable: process.execPath,
      args: [process.argv[1] ?? "", "daemon", RUN_COMMAND],
    },
  });
}

/** The newest lines, oldest first. */
export const readLog = (lines: number): string[] =>
  (tailLog(daemonHome(), lines + 1) ?? "").split("\n").filter(Boolean).slice(-lines);

/** A Linux server ends a person's processes when they sign out, unless told not to. */
function endsWithSession(): string | undefined {
  if (!isLinux || !process.env.SSH_CONNECTION) return undefined;
  const { username } = userInfo();
  const linger = spawnSync("loginctl", ["show-user", username, "--property=Linger"], {
    encoding: "utf8",
  });
  if (linger.stdout?.trim() === "Linger=yes") return undefined;
  return "It stops when you sign out of this computer. To keep it running: loginctl enable-linger";
}

/** Resolves once `server` answered this computer, or gives up after `timeoutMs`. */
export async function waitForServer(
  server: string,
  timeoutMs: number,
): Promise<ServerState | undefined> {
  const start = Date.now();
  for (;;) {
    const state = readDaemon().running ? readServerStates()[server] : undefined;
    // "Disconnected" from before is about the connection this one replaces.
    const isAnswer =
      state?.status === "connected" ||
      (state && state.status !== "connecting" && Date.parse(state.since) >= start);
    if (isAnswer || Date.now() >= start + timeoutMs) return state;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
