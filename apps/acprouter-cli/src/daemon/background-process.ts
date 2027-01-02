import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import {
  ensureAcprouterHome,
  HEARTBEAT_INTERVAL_MS,
  logFilePath,
  pidFilePath,
  writeHeartbeat,
} from "../config";
import { foregroundStopPath, rotateLogIfNeeded } from "./local-daemon";

function timestamp(): string {
  return new Date().toISOString();
}

/** What a background process keeps running, once started. */
export interface BackgroundWork {
  /** Reported in the heartbeat; `status` commands show it. */
  isConnected(): boolean;
  /** Close connections cleanly, so the other side sees this computer go offline at once. */
  stop(): Promise<unknown>;
}

export interface BackgroundProcessOptions {
  /** Where the PID, heartbeat and log files are. */
  home: string;
  version: string;
  foreground: boolean;
  /** Also shows log lines here, e.g. in the terminal of a foreground run. */
  onLogLine?: (line: string) => void;
}

export interface BackgroundContext {
  log: (line: string) => void;
  /** Writes the heartbeat now, instead of at the next interval. */
  reportConnection: (connected: boolean) => void;
}

/**
 * The part of a background process every product shares: PID file, log with
 * rotation, heartbeat and a clean stop. `status` and `stop` (`local-daemon.ts`)
 * read what it writes.
 */
export function runBackgroundProcess(
  options: BackgroundProcessOptions,
  start: (context: BackgroundContext) => BackgroundWork,
): void {
  const { home, version, foreground } = options;
  ensureAcprouterHome(home);
  const logPath = logFilePath(home);

  const log = (line: string) => {
    options.onLogLine?.(line);
    try {
      rotateLogIfNeeded(logPath);
      appendFileSync(logPath, `[${timestamp()}] ${line}\n`);
    } catch {
      // Nothing sane to do if the log itself can't be written — stdio is
      // ignored in detached mode, so there is no console to fall back to.
    }
  };

  const pidInfo = { pid: process.pid, startedAt: timestamp(), foreground };
  writeFileSync(pidFilePath(home), JSON.stringify(pidInfo, null, 2));

  // Written immediately and every `HEARTBEAT_INTERVAL_MS` after —
  // `resolveBridgeStatus` treats a heartbeat older than `HEARTBEAT_STALE_MS` as
  // `unresponsive` even when the PID itself still answers signal-0. Writing one
  // right away, synchronously after the PID file above, means a `status` check
  // immediately after a start sees a fresh heartbeat rather than racing the
  // first interval tick.
  let isConnectedNow = () => false;
  const reportConnection = (connected: boolean) => writeHeartbeat(home, connected, version);
  reportConnection(false);
  const heartbeatTimer = setInterval(
    () => reportConnection(isConnectedNow()),
    HEARTBEAT_INTERVAL_MS,
  );

  const work = start({ log, reportConnection });
  isConnectedNow = () => work.isConnected();

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log(`received ${signal}, shutting down`);
    clearInterval(heartbeatTimer);
    work
      .stop()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  if (process.platform === "win32" && foreground) {
    const request = foregroundStopPath(pidFilePath(home), pidInfo);
    const timer = setInterval(() => {
      if (!existsSync(request)) return;
      clearInterval(timer);
      shutdown("stop");
    }, 200);
    timer.unref();
  }
}
