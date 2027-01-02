import {
  type AuthStatus,
  formatAuthStatus,
  hasEnrollment,
  readDeviceConfig,
  resolveAcprouterHome,
} from "../config";
import { resolveBridgeStatus, resolveLocalDaemonState } from "../daemon/local-daemon";
import { readPersistentServiceStatus } from "../daemon/service-manager";
import { detectAgent } from "../detect";
import { printResult } from "../output";
import { resolveCliVersion } from "../version";

export interface StatusOptions {
  json?: boolean;
  home?: string;
}

export interface StatusResult {
  enrolled: boolean;
  connected: boolean | null;
  heartbeatAt: string | null;
  cliVersion: string;
  bridgeVersion: string | null;
  status: "running" | "stopped" | "stale_pid" | "unresponsive";
  pid: number | null;
  server: string | null;
  dir: string | null;
  logPath: string;
  /** Live-checked, not cached from connect time — an install can change at any moment. */
  detection?: { slug: string; installed: boolean; version: string | null; reason: string | null };
  /** Whatever `connect` recorded at first-time enrollment (task #9) — not re-probed here. */
  authStatus?: AuthStatus | null;
  service: {
    manager: ReturnType<typeof readPersistentServiceStatus>["manager"];
    installed: boolean;
    enabled: boolean | null;
    running: boolean | null;
    definitionPath: string | null;
    error?: string;
  };
}

const STATUS_LABEL: Record<StatusResult["status"], string> = {
  running: "Running",
  stopped: "Not running",
  stale_pid: "Not running (stale PID file — a previous bridge crashed without cleaning up)",
  unresponsive: "Unresponsive (process alive but not answering)",
};

export function readStatus(home: string): StatusResult {
  const state = resolveLocalDaemonState(home);
  const config = readDeviceConfig(home);
  const service = readPersistentServiceStatus();

  return {
    enrolled: hasEnrollment(config),
    connected: state.heartbeat?.connected ?? null,
    heartbeatAt: state.heartbeat?.updatedAt ?? null,
    cliVersion: resolveCliVersion(),
    bridgeVersion: state.heartbeat?.version ?? null,
    status: resolveBridgeStatus(state),
    pid: state.pidInfo?.pid ?? null,
    server: config?.server ?? null,
    dir: config?.dir ?? null,
    logPath: state.logPath,
    detection: config?.intendedAgentSlug ? detectAgent(config.intendedAgentSlug) : undefined,
    authStatus: config?.authStatus,
    service,
  };
}

export function runStatus(options: StatusOptions): void {
  printResult(readStatus(resolveAcprouterHome(options.home)), options, (r) => {
    const lines = [STATUS_LABEL[r.status]];
    if (r.pid) lines.push(`PID: ${r.pid}`);
    const connection =
      r.connected === null ? "unknown" : r.connected ? "connected" : "disconnected";
    lines.push(`Router WebSocket: ${connection}`);
    lines.push(`CLI: ${r.cliVersion}`);
    if (r.bridgeVersion) lines.push(`Bridge: ${r.bridgeVersion}`);
    if (r.server) lines.push(`Server: ${r.server}`);
    if (r.dir) lines.push(`Dir: ${r.dir}`);
    if (r.detection) {
      lines.push(
        r.detection.installed
          ? `${r.detection.slug}: installed (${r.detection.version ?? "unknown version"})`
          : `${r.detection.slug}: not detected — ${r.detection.reason}`,
      );
    }
    if (r.authStatus) lines.push(formatAuthStatus(r.authStatus));
    if (r.service.manager) {
      lines.push(
        r.service.installed
          ? `Service: ${r.service.manager} (${r.service.running ? "running" : "stopped"})`
          : `Service: ${r.service.manager} (not installed)`,
      );
      if (r.service.error) lines.push(`Service check: ${r.service.error}`);
    }
    lines.push(`Logs: ${r.logPath}`);
    return lines;
  });
}
