import { setTimeout as sleep } from "node:timers/promises";
import { resolveAcprouterHome } from "../config";
import { resolveLocalDaemonState } from "../daemon/local-daemon";
import { printError, printResult } from "../output";
import type { StatusOptions } from "./status";

export async function runWait(options: StatusOptions & { timeout: string }): Promise<void> {
  const timeout = Number(options.timeout) * 1000;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    printError("--timeout must be a positive number of seconds.", options);
    process.exitCode = 1;
    return;
  }

  const home = resolveAcprouterHome(options.home);
  const deadline = performance.now() + timeout;
  // Read only the PID and heartbeat. Polling status would repeatedly run agent binaries.
  for (;;) {
    const { heartbeat } = resolveLocalDaemonState(home);
    if (heartbeat?.connected) {
      printResult({ connected: true, pid: heartbeat.pid }, options, () => [
        "Router WebSocket connected.",
      ]);
      return;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await sleep(Math.min(250, remaining));
  }
  printError("Timed out waiting for the Router WebSocket. Run acprouter doctor.", options);
  process.exitCode = 1;
}
