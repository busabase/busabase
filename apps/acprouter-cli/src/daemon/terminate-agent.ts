import { type ChildProcessWithoutNullStreams, execFile } from "node:child_process";
import path from "node:path";
import {
  descendantsOf,
  type ListProcesses,
  listProcesses,
  type SignalProcess,
} from "./turn-process-reaper";

const terminating = new WeakMap<ChildProcessWithoutNullStreams, Promise<void>>();

/** How long an agent's process tree gets to exit on SIGTERM before it is killed. */
const TERMINATE_GRACE_MS = 1_500;

export interface TerminateAgentOptions {
  /** Test seams; production reads the real process table and signals real pids. */
  list?: ListProcesses;
  signal?: SignalProcess;
  graceMs?: number;
}

const defaultSignal: SignalProcess = (pid, signal) => {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
};

const isAlive = (pid: number) => defaultSignal(pid, 0 as unknown as NodeJS.Signals);

/**
 * Terminate the process tree owned by this session without blocking the daemon.
 *
 * An agent is rarely one process: `npx` starts the ACP adapter, which starts
 * the agent's own server (Codex's `app-server`) and whatever commands it ran.
 * Signalling only the direct child can leave the rest running once their
 * parent is gone (`npx` does not forward signals), so on POSIX the tree is
 * listed BEFORE anything is signalled (an orphan is re-parented and can no
 * longer be found below the agent), sent SIGTERM, and whatever is still
 * running after a short grace is sent SIGKILL.
 */
export function terminateAgent(
  child: ChildProcessWithoutNullStreams,
  log: (message: string) => void = (message) => console.error(message),
  options: TerminateAgentOptions = {},
): Promise<void> {
  const pending = terminating.get(child);
  if (pending) return pending;
  if (child.exitCode !== null || child.signalCode !== null || child.killed)
    return Promise.resolve();

  const operation = (async () => {
    if (process.platform === "win32" && child.pid) {
      const taskkill = path.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "taskkill.exe",
      );
      const error = await new Promise<Error | null>((resolve) => {
        execFile(
          taskkill,
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true, timeout: 5000 },
          (err) => resolve(err),
        );
      });
      if (!error) return;
      log(
        `Failed to terminate agent process tree ${child.pid}: ${error.message}; attempting to terminate its parent.`,
      );
    }
    const signal = options.signal ?? defaultSignal;
    let tree: number[] = [];
    if (process.platform !== "win32" && child.pid) {
      try {
        tree = descendantsOf(child.pid, await (options.list ?? listProcesses)())
          .filter((entry) => !entry.zombie)
          .map((entry) => entry.pid);
      } catch (error) {
        log(`Could not list agent process ${child.pid}'s children: ${String(error)}`);
      }
    }
    try {
      if (!child.kill()) log(`Failed to terminate agent process ${child.pid ?? "unknown"}.`);
    } catch (error) {
      log(`Failed to terminate agent process ${child.pid ?? "unknown"}: ${String(error)}`);
    }
    for (const pid of tree) signal(pid, "SIGTERM");
    if (!child.pid || process.platform === "win32") return;

    const rootExited = () => child.exitCode !== null || child.signalCode !== null;
    const alive = options.signal
      ? (pid: number) => signal(pid, 0 as unknown as NodeJS.Signals)
      : isAlive;
    const deadline = Date.now() + (options.graceMs ?? TERMINATE_GRACE_MS);
    while (Date.now() < deadline && (!rootExited() || tree.some(alive))) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!rootExited()) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
    for (const pid of tree.filter(alive)) signal(pid, "SIGKILL");
  })();
  terminating.set(child, operation);
  void operation.finally(() => terminating.delete(child));
  return operation;
}
