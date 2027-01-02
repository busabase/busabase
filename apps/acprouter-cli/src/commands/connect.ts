import os from "node:os";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual } from "node:util";
import {
  type AuthStatus,
  formatAuthStatus,
  hasEnrollment,
  readDeviceConfig,
  resolveAcprouterHome,
  writeDeviceConfig,
} from "../config";
import { probeAgentAuth } from "../daemon/auth-probe";
import {
  resolveLocalDaemonState,
  startDetached,
  startForeground,
  stopDaemon,
} from "../daemon/local-daemon";
import {
  readPersistentServiceStatus,
  startPersistentService,
  stopPersistentService,
} from "../daemon/service-manager";
import { detectAgent } from "../detect";
import { printError, printResult } from "../output";
import { type RedeemSuccess, redeemEnrollmentToken } from "../redeem";
import { resolveCliVersion } from "../version";

export interface ConnectOptions {
  server?: string;
  token?: string;
  dir?: string;
  foreground?: boolean;
  json?: boolean;
  home?: string;
  /**
   * Test-only injection seam for task #6.1's re-enrollment confirmation
   * prompt — never a real CLI flag (task #6.2 explicitly keeps
   * `ConnectOptions` free of any new user-facing option). Defaults to a real
   * `node:readline/promises` prompt against the terminal. Not surfaced by
   * `cli.ts`'s Commander wiring at all.
   */
  confirm?: (question: string) => Promise<boolean>;
}

/** Real stdin confirmation — `y`/`yes` (case-insensitive) is the only accepted affirmative. */
async function promptConfirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    rl.setPrompt(`${question} [y/N] `);
    rl.prompt();
    // EOF without an answer must also finish the command.
    for await (const answer of rl) return /^y(es)?$/i.test(answer.trim());
    return false;
  } finally {
    rl.close();
  }
}

/** Only resume a saved identity. Enrollment options belong to connect. */
export async function runStart(options: Pick<ConnectOptions, "home" | "foreground" | "json">) {
  const home = resolveAcprouterHome(options.home);
  if (!hasEnrollment(readDeviceConfig(home))) {
    printError(
      "No valid enrollment. Run the connect command from the Router dashboard first.",
      options,
    );
    process.exitCode = 1;
    return;
  }
  if (!options.foreground) {
    const service = readPersistentServiceStatus();
    if (service.installed) {
      try {
        if (service.running !== true && resolveLocalDaemonState(home).running) {
          // A user may have manually resumed a stopped managed bridge. Stop
          // that unmanaged process before asking the OS manager to start its
          // own copy, otherwise both processes would share one PID file.
          await stopDaemon({ home });
        }
        const started = startPersistentService();
        printResult(
          {
            action: "started" as const,
            manager: started.manager,
            definitionPath: started.definitionPath,
          },
          options,
          (r) => [`Started ACP Router service (${r.manager}).`],
        );
      } catch (error) {
        printError(error instanceof Error ? error.message : String(error), options);
        process.exitCode = 1;
      }
      return;
    }
  }
  await runConnect(options);
}

interface ConnectResult {
  action: "already_running" | "started" | "self_healed";
  server: string;
  dir: string;
  pid: number | null;
  logPath: string;
  connected?: boolean | null;
  /** Populated only on the first-time (redeeming) path — self-heal reuses whatever was detected then. */
  detection?: { slug: string; installed: boolean; version: string | null; reason: string | null };
  /** Set at first-time enrollment, then just re-reported by self-heal — see `DeviceConfig.authStatus`. */
  authStatus?: AuthStatus | null;
}

/** Tokenless retries reuse the current identity. A dashboard token requests a new one. */
export async function runConnect(options: ConnectOptions): Promise<void> {
  const home = resolveAcprouterHome(options.home);
  const state = resolveLocalDaemonState(home);
  const existing = readDeviceConfig(home);
  const { server, token } = options;
  const selfHealing = token === undefined;

  if (state.running && selfHealing) {
    printResult<ConnectResult>(
      {
        action: "already_running",
        server: existing?.server ?? "unknown",
        dir: existing?.dir ?? "unknown",
        pid: state.pidInfo?.pid ?? null,
        logPath: state.logPath,
        connected: state.heartbeat?.connected ?? null,
      },
      options,
      (r) => {
        const status = r.connected
          ? "Already connected."
          : `Bridge already running. Router connection ${r.connected === false ? "disconnected" : "unknown"}. Run acprouter doctor.`;
        return [`${status} Server: ${r.server}. PID: ${r.pid}.`];
      },
    );
    return;
  }

  const fail = (message: string) => {
    printError(message, options);
    process.exitCode = 1;
  };
  let detection: ConnectResult["detection"];
  if (!selfHealing || !hasEnrollment(existing)) {
    if (!server || !token) {
      return fail("connect requires --server <url> and --token <one-time token> for enrollment.");
    }
    const dir = options.dir ?? process.cwd();
    if (state.running && !state.heartbeat) {
      return fail(
        "Cannot verify the running bridge's heartbeat. Run acprouter doctor before reconnecting.",
      );
    }
    if (existing || state.running) {
      if (options.json && !options.confirm) {
        return fail(
          "Re-enrollment requires confirmation. Run the dashboard command without --json.",
        );
      }
      const confirm = options.confirm ?? promptConfirm;
      const current = existing ? `${existing.server} (dir: ${existing.dir})` : "the running bridge";
      const proceed = await confirm(
        `Replace ${current} with ${server} (dir: ${dir})? This replaces the saved identity and can interrupt active sessions. Continue?`,
      );
      if (!proceed) {
        printResult<{ action: "declined" }>({ action: "declined" }, options, () => [
          "Re-enrollment cancelled. Existing connection left untouched.",
        ]);
        return;
      }
    }

    let redeemed: RedeemSuccess;
    try {
      redeemed = await redeemEnrollmentToken(server, token, os.hostname(), resolveCliVersion());
    } catch (error) {
      // Keep the old bridge serving its sessions even if the token is expired or already used.
      return fail(`Enrollment failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    // Detect NOW, at connect time — the whole point (task #6) is catching a
    // missing agent binary here, visibly, instead of failing later and
    // cryptically inside task #8's spawn step. This does not block the
    // connection itself: the bridge is still valid infrastructure even if
    // one agent isn't installed yet, and the user may install it moments
    // later — `agents ls` / `status` can re-check any time.
    if (redeemed.intendedAgentSlug) {
      detection = detectAgent(redeemed.intendedAgentSlug);
    }

    // The connect-time auth probe (task #9, spec §5.2a point 2 / acceptance
    // criterion 10) — only worth running once the binary is confirmed
    // installed, and only here, at first-time enrollment: this is "the
    // moment... while the user is still sitting at that machine's
    // terminal," not something self-healing re-runs on every restart.
    let authStatus: AuthStatus | null = null;
    if (redeemed.intendedAgentSlug && detection?.installed) {
      authStatus = await probeAgentAuth({
        registrySlug: redeemed.intendedAgentSlug,
        dir,
        log: (line) => console.error(`[auth] ${line}`),
      });
    }

    // Confirmation and the auth probe can take minutes. Another CLI may have
    // changed the identity or started a different bridge while we waited.
    const checkBridge = () => {
      const current = resolveLocalDaemonState(home);
      if (
        !isDeepStrictEqual(readDeviceConfig(home), existing) ||
        (current.running && (!state.running || !isDeepStrictEqual(state.pidInfo, current.pidInfo)))
      ) {
        throw new Error("The bridge changed during enrollment. Check acprouter status.");
      }
      if (current.running && !current.heartbeat) {
        throw new Error("Cannot verify the bridge heartbeat. Run acprouter doctor.");
      }
      return current;
    };

    try {
      const current = checkBridge();
      if (current.running && current.pidInfo) {
        // Stop the manager first so it cannot restart the old bridge during the switch.
        if (readPersistentServiceStatus().installed) stopPersistentService();
        if (checkBridge().running) await stopDaemon({ home, expected: current.pidInfo });
        if (checkBridge().running) throw new Error("The previous bridge is still running.");
      }
      writeDeviceConfig(home, {
        server,
        machineId: redeemed.machineId,
        dir,
        connectedAt: new Date().toISOString(),
        intendedAgentSlug: redeemed.intendedAgentSlug,
        authStatus,
        bridgeCredential: redeemed.bridgeCredential,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return fail(
        `${reason} The token was used. Get a new connect command from the Router dashboard.`,
      );
    }
  }

  const config = readDeviceConfig(home);
  if (!config) return fail("Failed to persist device config.");

  try {
    if (options.foreground) {
      const code = await startForeground({ home });
      if (code !== 0) throw new Error(`Bridge exited with code ${code}.`);
      process.exitCode = code;
      return;
    }

    const service = readPersistentServiceStatus();
    if (service.installed) {
      const started = startPersistentService();
      printResult(
        {
          action: selfHealing ? "self_healed" : "started",
          manager: started.manager,
          definitionPath: started.definitionPath,
          server: config.server,
          dir: config.dir,
        },
        options,
        (r) => [
          `${r.action === "self_healed" ? "Reconnected" : "Connected"} through ${r.manager}. Server: ${r.server}. Dir: ${r.dir}.`,
        ],
      );
      return;
    }

    const started = await startDetached({ home });
    printResult<ConnectResult>(
      {
        // A confirmed re-enrollment redeemed a brand-new token and
        // overwrote the stored config, same as first-time `started` — only
        // a bare restart against an unchanged, already-stored config is a
        // genuine "self_healed".
        action: selfHealing ? "self_healed" : "started",
        server: config.server,
        dir: config.dir,
        pid: started.pid,
        logPath: started.logPath,
        detection,
        // Self-heal never re-probes (see comment above); this is whatever
        // the original first-time `connect` stored, read back from disk —
        // acceptance criterion 10's "later, run status/agents ls and still
        // see it" case, applied to `connect` re-runs too.
        authStatus: config.authStatus,
      },
      options,
      (r) => {
        const lines = [
          `${r.action === "self_healed" ? "Reconnected" : "Connected"}. Server: ${r.server}. Dir: ${r.dir}. PID: ${r.pid}.`,
          `Logs: ${r.logPath}`,
        ];
        if (r.detection && !r.detection.installed) {
          lines.push(`Warning: ${r.detection.slug} not detected — ${r.detection.reason}`);
        } else if (r.detection?.installed) {
          lines.push(`Detected ${r.detection.slug}: ${r.detection.version ?? "installed"}`);
        }
        if (r.authStatus) lines.push(formatAuthStatus(r.authStatus));
        return lines;
      },
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    fail(`${reason} Enrollment saved. Run acprouter start to retry.`);
  }
}
