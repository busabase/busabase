import { resolveAcprouterHome } from "../config";
import { printResult } from "../output";
import { readStatus, type StatusOptions } from "./status";

export function runDoctor(options: StatusOptions): void {
  const { enrolled, status, connected, cliVersion, bridgeVersion, detection, authStatus, service } =
    readStatus(resolveAcprouterHome(options.home));
  const issues: string[] = [];
  const warnings: string[] = [];

  if (!enrolled) {
    issues.push("No valid enrollment. Run the connect command from the Router dashboard.");
  } else if (status === "stopped" || status === "stale_pid") {
    issues.push("Bridge is stopped. Run acprouter start.");
  } else if (status === "unresponsive") {
    issues.push("Missing or stale heartbeat. Check acprouter logs before restarting.");
  } else if (!connected) {
    issues.push("Router WebSocket is disconnected. Check network access and acprouter logs -f.");
  }
  if (detection && !detection.installed) {
    issues.push("Configured agent unavailable. Check acprouter agents list and your PATH.");
  }
  if (authStatus && authStatus.state !== "ok") {
    warnings.push("Agent login was unconfirmed at enrollment. Check sign-in in the agent CLI.");
  }
  if (bridgeVersion && bridgeVersion !== cliVersion) {
    warnings.push("The bridge is running a different version. Run acprouter restart when ready.");
  }
  if (service.installed && service.running === false) {
    warnings.push("The native service is installed but stopped. Run acprouter start.");
  }
  if (service.error) warnings.push(`Could not inspect the native service: ${service.error}`);

  // Use an allowlist. Configuration, URLs, detection output and auth details can contain secrets.
  const result = {
    ok: issues.length === 0,
    enrolled,
    status,
    connected,
    cliVersion,
    bridgeVersion,
    issues,
    warnings,
  };
  printResult(result, options, (r) => [
    r.ok ? "Bridge connected to Router." : "Bridge needs attention.",
    ...issues,
    ...warnings,
  ]);
  if (!result.ok) process.exitCode = 1;
}
