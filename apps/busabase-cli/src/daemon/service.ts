import type { ServiceIdentity } from "@acprouter/cli/background-service";

/** Hidden: what the background process itself runs. */
export const RUN_COMMAND = "run";
/** Hidden: starts the background process and leaves. Windows runs this at sign-in. */
export const LAUNCH_COMMAND = "launch";

/**
 * On Linux and macOS the system keeps the process running. A Windows scheduled
 * task would show a console window for as long as it runs, so there the task
 * only starts the process, hidden, and leaves.
 */
export const daemonService = (platform: NodeJS.Platform = process.platform): ServiceIdentity => ({
  systemdUnit: "busabase-cli.service",
  launchdLabel: "com.busabase-cli.daemon",
  windowsTask: "Busabase agents on this computer",
  description: "Busabase - agents on this computer",
  args: ["daemon", platform === "win32" ? LAUNCH_COMMAND : RUN_COMMAND],
  notInstalled: "Nothing is running in the background yet. Run `busabase-cli daemon start` first.",
});
