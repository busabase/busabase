import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { hasEnrollment, logFilePath, readDeviceConfig, resolveAcprouterHome } from "../config";
import { resolveLocalDaemonState, stopDaemon } from "../daemon/local-daemon";
import {
  installPersistentService,
  readPersistentServiceStatus,
  uninstallPersistentService,
} from "../daemon/service-manager";
import { printError, printResult } from "../output";

export interface InstallOptions {
  json?: boolean;
  home?: string;
}

function serviceSpec(home: string) {
  const config = readDeviceConfig(home);
  const cliEntry = process.argv[1];
  if (!config || !cliEntry)
    throw new Error("Cannot resolve the installed ACP Router CLI entrypoint.");
  return {
    home,
    workingDirectory: existsSync(config.dir) ? config.dir : home,
    executable: process.execPath,
    cliEntry: resolve(cliEntry),
    logPath: logFilePath(home),
  };
}

export async function runInstall(options: InstallOptions): Promise<void> {
  const home = resolveAcprouterHome(options.home);
  const config = readDeviceConfig(home);
  if (!hasEnrollment(config)) {
    printError(
      "No valid enrollment. Run the connect command from the Router dashboard before installing the service.",
      options,
    );
    process.exitCode = 1;
    return;
  }

  try {
    const existing = readPersistentServiceStatus();
    const localState = resolveLocalDaemonState(home);
    if (localState.running && (!existing.installed || existing.running !== true)) {
      await stopDaemon({ home });
    }
    const installed = installPersistentService(serviceSpec(home));
    printResult(
      {
        action: installed.action,
        manager: installed.manager,
        definitionPath: installed.definitionPath,
        home,
      },
      options,
      (r) => [
        `Installed ACP Router as a ${r.manager} service.`,
        `Service definition: ${r.definitionPath ?? "managed by the operating system"}`,
        "The bridge was started and will resume after the next user login or reboot.",
      ],
    );
  } catch (error) {
    printError(error instanceof Error ? error.message : String(error), options);
    process.exitCode = 1;
  }
}

export async function runUninstall(options: InstallOptions): Promise<void> {
  const home = resolveAcprouterHome(options.home);
  try {
    const current = readPersistentServiceStatus();
    if (!current.manager)
      throw new Error(current.error ?? "Native service installation is unsupported.");
    if (!current.installed) {
      printResult(
        { action: "not_installed" as const, manager: current.manager, home },
        options,
        () => ["ACP Router native service is not installed. Enrollment was left untouched."],
      );
      return;
    }
    const removed = uninstallPersistentService();
    // Native managers stop the child, but the bridge can exit before its
    // manager has a chance to run our detached cleanup path. Reuse the
    // existing cleanup helper so an uninstall never leaves a stale PID file.
    if (resolveLocalDaemonState(home).pidInfo) await stopDaemon({ home });
    printResult(
      {
        action: removed.action,
        manager: removed.manager,
        definitionPath: removed.definitionPath,
        home,
      },
      options,
      () => [
        "Uninstalled the ACP Router native service.",
        "Enrollment, bridge credentials, working directory, and logs were preserved.",
      ],
    );
  } catch (error) {
    printError(error instanceof Error ? error.message : String(error), options);
    process.exitCode = 1;
  }
}
