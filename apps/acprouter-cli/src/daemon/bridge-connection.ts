// Imported from the dedicated `@acprouter/core/acp-ws-stream` subpath, NOT
// the package root: this bridge process is spawned fresh (via `tsx`, cold,
// no build cache) on every `connect`/`restart`, and it must write its PID
// file within `local-daemon.ts`'s 1s startup-grace window. The root barrel
// re-exports `agentsRouter`/`machines-logic`/`registry-sync`, which pull in
// drizzle-orm, postgres, @electric-sql/pglite, and @orpc/server — none of
// which this process needs, and loading that whole graph cold measurably
// blew past the grace window under load, intermittently failing
// `local-daemon.integration.test.ts`'s existing PID-file assertions (a real
// regression this task caused and had to fix, not a hypothetical). This
// adapter itself has zero runtime dependencies beyond a type-only import, so
// this subpath is the actual lightweight boundary the task brief asked to
// verify before assuming the root export was fine to use here.
import { streamFromWebSocket } from "@acprouter/core/acp-ws-stream";
import { startWebSocketKeepalive } from "@acprouter/core/ws-keepalive";
import { WebSocket } from "ws";
import type { AuthStatus } from "../config";
import { type BridgeAgentDeps, createBridgeAgentApp } from "./bridge-agent";
import { toBridgeWebSocketHeaders, toBridgeWebSocketUrl } from "./bridge-url";

export { resolveAgentDistribution } from "./agent-distribution";
/** Used by hosts that embed this bridge (Buda Connector) to prepare agents and report what they can run. */
export { type DownloadRunner, downloadNpxPackage, npxPackageOf } from "./agent-download";
export { findAgentsInUse, findInstalledAgentClis, isCommandInstalled } from "./agent-path";
export {
  PREFETCHED_AGENT_SLUGS,
  prefetchAgentAdapters,
  prefetchPackageFor,
} from "./agent-prefetch";

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
/** Reconnecting a connection that was genuinely open (not a cold start) gets this floor instead of the full backoff — a transient blip on an already-healthy link shouldn't wait as long as "can't reach the Router at all". */
const FAST_RECONNECT_MS = 500;
/** ±20% randomization on every computed delay, so many bridges that all dropped at once (a Router restart) don't all retry in lockstep. */
const RECONNECT_JITTER = 0.2;

/**
 * Pure delay math, factored out of `scheduleReconnect` so it's directly unit
 * testable without spinning up a real WebSocket.
 */
export function computeReconnectDelay(hadOpenConnection: boolean, backoffMs: number): number {
  const base = hadOpenConnection ? FAST_RECONNECT_MS : backoffMs;
  const jitter = base * RECONNECT_JITTER * (Math.random() * 2 - 1);
  return Math.max(hadOpenConnection ? 250 : 500, Math.round(base + jitter));
}

/** A host that refused this machine again right after a resume is not asked again before this. */
const DENIED_RESUME_INITIAL_MS = 30_000;
/** ... and never waits longer than this between attempts, so restored access is picked up. */
const DENIED_RESUME_MAX_MS = 15 * 60_000;

/**
 * How long after its `deniedInARow`-th consecutive refusal a suspended bridge
 * ignores `resume()`. The first refusal can follow a real revoke that is
 * undone a moment later, so it may resume on the very next heartbeat; every
 * further refusal without the host accepting this machine in between doubles
 * the wait (30 s, 1 min, 2 min … capped at 15 min).
 */
export function deniedResumeDelayMs(deniedInARow: number): number {
  if (deniedInARow <= 1) return 0;
  return Math.min(DENIED_RESUME_INITIAL_MS * 2 ** (deniedInARow - 2), DENIED_RESUME_MAX_MS);
}

export function nextBackoffMs(hadOpenConnection: boolean, backoffMs: number): number {
  return hadOpenConnection ? INITIAL_BACKOFF_MS : Math.min(backoffMs * 2, MAX_BACKOFF_MS);
}

export interface BridgeConnectionHandle {
  /** Stops reconnecting and closes whatever is currently open. Resolves once the socket is closed. */
  stop(): Promise<void>;
  /** Whether the ACP handshake is currently attached to a live socket — diagnostic only, read by `runner.ts`'s heartbeat writer. */
  isConnected(): boolean;
  /**
   * Redials a bridge that `shouldReconnect` suspended. No-op otherwise, and
   * also while the bridge is waiting out repeated refusals (see
   * `deniedResumeDelayMs`) — callers may call it on every heartbeat.
   */
  resume(): void;
}

export interface BridgeConnectionConfig {
  server: string;
  machineId: string;
  dir: string;
  /** Forwarded to `createBridgeAgentApp` so every `initialize` response can report them (task #10). */
  intendedAgentSlug: string | null;
  authStatus?: AuthStatus | null;
  /** Sent as an `Authorization: Bearer` header on the WS upgrade (task #6.4) — never appended to `url`. */
  bridgeCredential?: string;
  /**
   * Full bridge WebSocket URL, replacing the `<server>/api/machines/bridge?machineId=`
   * default. Lets a host other than ACP Router (Buda Connector dialing Buda's
   * embedded bridge endpoint) reuse this exact connection loop.
   */
  url?: string;
  /** Upgrade headers, replacing the default derived from `bridgeCredential`. */
  headers?: Record<string, string>;
  /**
   * Returning false for a server close code suspends the bridge instead of
   * redialing (e.g. the host revoked this machine) until `resume()` is called.
   * Omitted: every close is retried, as before.
   */
  shouldReconnect?: (closeCode: number) => boolean;
  /** Forwarded to `createBridgeAgentApp`; see `BridgeAgentDeps.resolveSessionDir`. */
  resolveSessionDir?: BridgeAgentDeps["resolveSessionDir"];
  /** Forwarded to `createBridgeAgentApp`; see `BridgeAgentDeps.resolveSessionAccess`. */
  resolveSessionAccess?: BridgeAgentDeps["resolveSessionAccess"];
  /** Report transport transitions between periodic heartbeats. */
  onConnectionChange?: (connected: boolean) => void;
}

/**
 * A host that is restarting can accept the TCP connection and never answer the
 * upgrade. Without a limit that attempt never closes, so it is never retried
 * and the machine's agents stay unreachable until the process restarts.
 */
const HANDSHAKE_TIMEOUT_MS = 10_000;

/**
 * Dials the Router and holds the ACP agent-role connection open for as long
 * as the bridge process runs, reconnecting with exponential backoff (capped
 * at 30s) on any drop — Router restart, network blip, laptop sleep/wake.
 * Never gives up permanently: the bridge's whole reason to exist is staying
 * reachable, so a terminal failure state here would silently turn "online"
 * into "stuck offline forever" (spec §3's failure modes), which is strictly
 * worse than a card that stays red while retrying.
 *
 * One `AgentApp` (built once) serves every reconnect attempt — `connect()`
 * on it is what produces a fresh per-socket `AgentConnection` each time, the
 * same way `AcpServer` on the Router side reuses one agent/handler set
 * across many accepted sockets.
 */
export function startBridgeConnection(
  config: BridgeConnectionConfig,
  log: (line: string) => void,
): BridgeConnectionHandle {
  const url = config.url ?? toBridgeWebSocketUrl(config.server, config.machineId);
  const headers = config.headers ?? toBridgeWebSocketHeaders(config.bridgeCredential);
  let stopped = false;
  let suspended = false;
  /** Consecutive suspensions without the host accepting this machine in between. */
  let deniedInARow = 0;
  let resumeNotBefore = 0;
  const bridgeAgent = createBridgeAgentApp({
    dir: config.dir,
    registrySlug: config.intendedAgentSlug,
    authStatus: config.authStatus ?? null,
    log,
    resolveSessionDir: config.resolveSessionDir,
    resolveSessionAccess: config.resolveSessionAccess,
    // The host only sends `initialize` to a machine it accepted.
    onRouterInitialize: () => {
      deniedInARow = 0;
    },
  });
  const agentApp = bridgeAgent.app;

  let backoffMs = INITIAL_BACKOFF_MS;
  let currentSocket: WebSocket | null = null;
  let connectionAttached = false;
  function setAttached(attached: boolean) {
    if (connectionAttached === attached) return;
    connectionAttached = attached;
    config.onConnectionChange?.(attached);
  }
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * `hadOpenConnection` distinguishes "this attempt never even reached the
   * ACP handshake" (the Router is genuinely unreachable — keep backing off)
   * from "we were connected and it just dropped" (a laptop sleep/wake, a
   * momentary network blip on an otherwise-healthy link — retry fast, and
   * reset the backoff ladder back to the start since nothing here suggests
   * the Router itself is a lost cause).
   */
  const scheduleReconnect = (reason: string, hadOpenConnection: boolean) => {
    if (stopped || suspended) return;
    const delay = computeReconnectDelay(hadOpenConnection, backoffMs);
    backoffMs = nextBackoffMs(hadOpenConnection, backoffMs);
    log(`bridge disconnected (${reason}); reconnecting in ${delay}ms`);
    reconnectTimer = setTimeout(connect, delay);
  };

  function connect(): void {
    if (stopped) return;
    log(`bridge connecting to ${url}`);
    setAttached(false);
    const socket = new WebSocket(url, { headers, handshakeTimeout: HANDSHAKE_TIMEOUT_MS });
    currentSocket = socket;

    // Wiring MUST happen synchronously inside the "open" listener, with no
    // `await` before it — the same same-tick requirement documented in
    // `packages/acprouter-core/src/domains/agents/logic/machine-bridge-connection.ts`
    // applies symmetrically to this side of the socket: the Router sends its
    // `initialize` request the instant ITS side opens, and a `message` frame
    // that arrives before this side's listener is attached is dropped, not
    // queued, hanging the handshake with no error either side.
    socket.once("open", () => {
      backoffMs = INITIAL_BACKOFF_MS;
      log("bridge connected; ACP agent handshake starting");
      const stream = streamFromWebSocket(socket);
      const connection = agentApp.connect(stream);
      setAttached(true);
      // task #11, acceptance criterion 4, spec §5.5a — mutual with the
      // Router's own keepalive on this same socket (`machine-bridge-connection.ts`):
      // this side pings the Router so a dead/unresponsive Router is detected
      // and reconnected-from just as promptly as the Router detects a dead
      // machine, rather than only one direction noticing.
      const stopKeepalive = startWebSocketKeepalive(socket);
      connection.closed
        .catch(() => undefined)
        .finally(() => {
          stopKeepalive();
          if (currentSocket === socket) {
            currentSocket = null;
            setAttached(false);
          }
          scheduleReconnect("acp connection closed", true);
        });
    });

    socket.once("error", (error) => {
      log(`bridge socket error: ${error instanceof Error ? error.message : String(error)}`);
      // "close" always follows "error" for `ws` — reconnect scheduling
      // happens from the "close" handler below, not here, to avoid
      // double-scheduling.
    });

    socket.once("close", (code, reasonBuf) => {
      if (currentSocket !== socket) return; // superseded by a newer attempt already
      currentSocket = null;
      const wasAttached = connectionAttached;
      setAttached(false);
      // Registered before the ACP stream's own close listener, so this runs
      // before `connection.closed` settles and its reconnect sees `suspended`.
      if (config.shouldReconnect && !config.shouldReconnect(code)) {
        suspended = true;
        deniedInARow += 1;
        const waitMs = deniedResumeDelayMs(deniedInARow);
        resumeNotBefore = Date.now() + waitMs;
        const reason = reasonBuf.toString("utf8");
        log(
          `bridge closed by server (${code}${reason ? ` ${reason}` : ""}); waiting to resume` +
            (waitMs
              ? ` (refused ${deniedInARow} times in a row; next try in ${Math.round(waitMs / 1000)}s at the earliest)`
              : ""),
        );
        // This machine may not host any more: its agents must not keep running
        // (or holding memory) for conversations it can no longer serve. They
        // are restored from their saved state if access comes back.
        void bridgeAgent
          .closeAllSessions()
          .then((ended) => {
            if (ended) log(`ended ${ended} agent process(es) after the host ended access`);
          })
          .catch((error) => log(`could not end agent processes: ${String(error)}`));
        return;
      }
      if (!wasAttached) {
        // Closed before the ACP layer ever attached (connection refused, DNS
        // failure, TLS error, or the Router rejected us pre-handshake) — the
        // `connection.closed` handler above never got wired, so nothing else
        // will schedule a retry.
        const reason = reasonBuf.toString("utf8");
        scheduleReconnect(`socket closed (${code}${reason ? ` ${reason}` : ""})`, false);
      }
    });
  }

  connect();

  return {
    async stop() {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      await bridgeAgent.disposeAllSessions();
      const socket = currentSocket;
      if (!socket) return;
      await new Promise<void>((resolve) => {
        socket.once("close", () => resolve());
        socket.close(1000, "bridge shutting down");
      });
    },
    resume() {
      if (stopped || !suspended || Date.now() < resumeNotBefore) return;
      suspended = false;
      backoffMs = INITIAL_BACKOFF_MS;
      log("bridge resuming");
      connect();
    },
    isConnected() {
      return connectionAttached;
    },
  };
}
