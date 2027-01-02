import { hasEnrollment, readDeviceConfig, resolveAcprouterHome } from "../config";
import {
  DEFAULT_STOP_TIMEOUT_MS,
  resolveLocalDaemonState,
  startDetached,
  stopDaemon,
} from "../daemon/local-daemon";
import { readPersistentServiceStatus, restartPersistentService } from "../daemon/service-manager";
import { printError, printResult } from "../output";

export interface RestartOptions {
  json?: boolean;
  home?: string;
  timeout?: string;
  force?: boolean;
}

/** Graceful stop (with timeout) -> detached start, per spec §5.4b. */
export async function runRestart(options: RestartOptions): Promise<void> {
  const home = resolveAcprouterHome(options.home);
  try {
    if (!hasEnrollment(readDeviceConfig(home))) {
      throw new Error(
        "No valid enrollment. Run the connect command from the Router dashboard first.",
      );
    }
    const service = readPersistentServiceStatus();
    if (service.installed) {
      if (service.running !== true && resolveLocalDaemonState(home).running) {
        await stopDaemon({ home, timeoutMs: DEFAULT_STOP_TIMEOUT_MS, force: options.force });
      }
      const restarted = restartPersistentService();
      printResult(
        {
          action: restarted.action,
          manager: restarted.manager,
          definitionPath: restarted.definitionPath,
        },
        options,
        (r) => [`Restarted ACP Router service (${r.manager}).`],
      );
      return;
    }
    const timeoutMs = options.timeout
      ? Math.ceil(Number(options.timeout) * 1000)
      : DEFAULT_STOP_TIMEOUT_MS;
    await stopDaemon({ home, timeoutMs, force: options.force });
    const started = await startDetached({ home });
    printResult(
      { action: "restarted" as const, pid: started.pid, logPath: started.logPath },
      options,
      (r) => [`Restarted. PID: ${r.pid}.`, `Logs: ${r.logPath}`],
    );
  } catch (error) {
    printError(error instanceof Error ? error.message : String(error), options);
    process.exitCode = 1;
  }
}
