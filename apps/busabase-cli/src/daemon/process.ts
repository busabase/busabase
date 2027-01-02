import { statSync } from "node:fs";
import { delimiter } from "node:path";
import { resolveLocalDaemonState, runBackgroundProcess } from "@acprouter/cli/background-service";
import {
  findAgentsInUse,
  PREFETCHED_AGENT_SLUGS,
  prefetchAgentAdapters,
  startBridgeConnection,
} from "@acprouter/cli/bridge-connection";
import { COMPUTER_CHECK_IN_INTERVAL_MS } from "busabase-contract/domains/agents/computer-service";
import { writeFolderGuide } from "./folder-guide.js";
import { describeComputer } from "./report.js";
import { bridgeUrl, checkIn, ServiceRefusal } from "./service-client.js";
import { toSessionAccess } from "./session-access.js";
import {
  configPath,
  currentSearchPath,
  daemonHome,
  ensureFolder,
  mergeSearchPath,
  readDaemonConfig,
  type ServerConnection,
  type ServerState,
  type ServerStatus,
  writeServerStates,
} from "./store.js";

/** The server closes the line with this when this computer may not work for it (now). */
const ACCESS_ENDED_CLOSE_CODE = 4003;
/** `daemon start` and `daemon remove` change the file; the running process follows within this. */
const CONFIG_POLL_MS = 1_000;
/** After a failed report. The line itself reconnects on its own, much sooner. */
const RETRY_CHECK_IN_MS = 60_000;

export interface DaemonProcessOptions {
  version: string;
  foreground: boolean;
  onLogLine?: (line: string) => void;
}

interface Site {
  connection: ServerConnection;
  stop(): Promise<void>;
  isConnected(): boolean;
}

/**
 * The background process: one line per connected Busabase, over which that
 * server's owner uses the agents on this computer.
 */
export function runDaemonProcess(options: DaemonProcessOptions): void {
  const { folder } = readDaemonConfig();
  ensureFolder(folder);

  runBackgroundProcess({ home: daemonHome(), ...options }, ({ log, reportConnection }) => {
    log(`busabase-cli ${options.version} started`);
    const states: Record<string, ServerState> = {};
    /** For `daemon status`. A full disk, or a file somebody else has open, must not end the line. */
    const saveStates = () => {
      try {
        writeServerStates(states);
      } catch (error) {
        log(`could not save the status: ${String(error)}`);
      }
    };
    const sites = new Map<string, Site>();
    const anyConnected = () => [...sites.values()].some((site) => site.isConnected());
    const setState = (server: string, status: ServerStatus, detail?: string) => {
      const before = states[server];
      if (before?.status === status && before.detail === detail) return;
      states[server] = {
        status,
        since: before?.status === status ? before.since : new Date().toISOString(),
        ...(detail ? { detail } : {}),
      };
      saveStates();
      reportConnection(anyConnected());
    };
    saveStates();

    const connect = (connection: ServerConnection): Site =>
      connectSite(connection, { folder, version: options.version, log, setState });

    let readAt = -1;
    const followConfig = () => {
      let changedAt: number;
      try {
        changedAt = statSync(configPath()).mtimeMs;
      } catch {
        return;
      }
      if (changedAt === readAt) return;
      readAt = changedAt;
      const { searchPath, servers } = readDaemonConfig();
      // A service starts without the shell's PATH, so it would not find the person's agents.
      process.env.PATH = mergeSearchPath(currentSearchPath(), searchPath).join(delimiter);
      const wanted = new Map(servers.map((item) => [item.server, item]));
      for (const [server, site] of sites) {
        if (wanted.get(server)?.credential === site.connection.credential) continue;
        sites.delete(server);
        delete states[server];
        void site.stop();
      }
      for (const [server, connection] of wanted)
        if (!sites.has(server)) sites.set(server, connect(connection));
      saveStates();
      try {
        writeFolderGuide(folder, [...wanted.keys()]);
      } catch (error) {
        log(`could not write the guide for agents: ${String(error)}`);
      }
    };
    followConfig();
    const poll = setInterval(() => {
      // Two starts at the same moment: the one the commands know by its number stays.
      const { running, pidInfo } = resolveLocalDaemonState(daemonHome());
      if (running && pidInfo?.pid !== process.pid) {
        clearInterval(poll);
        log("another one was started; this one stops");
        process.kill(process.pid, "SIGTERM");
        return;
      }
      followConfig();
    }, CONFIG_POLL_MS);

    const inUse = new Set(findAgentsInUse());
    void prefetchAgentAdapters(
      log,
      undefined,
      PREFETCHED_AGENT_SLUGS.filter((slug) => inUse.has(slug)),
    );

    return {
      isConnected: anyConnected,
      stop: async () => {
        clearInterval(poll);
        await Promise.all([...sites.values()].map((site) => site.stop()));
        writeServerStates({});
      },
    };
  });
}

function connectSite(
  connection: ServerConnection,
  context: {
    folder: string;
    version: string;
    log: (line: string) => void;
    setState: (server: string, status: ServerStatus, detail?: string) => void;
  },
): Site {
  const { server, computerId, credential } = connection;
  const host = new URL(server).host;
  const log = (line: string) => context.log(`${host}: ${line}`);
  let stopped = false;
  /** Said by the last report: whether its owner may use this computer right now. */
  let paused: string | undefined;
  const setState = (status: ServerStatus, detail?: string) => {
    if (!stopped) context.setState(server, status, detail);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reportIn = (delayMs: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(report, delayMs);
  };
  setState("connecting");

  const bridge = startBridgeConnection(
    {
      server,
      machineId: computerId,
      dir: context.folder,
      intendedAgentSlug: null,
      url: bridgeUrl(server),
      headers: { Authorization: `Bearer ${credential}` },
      shouldReconnect: (code) => {
        if (code !== ACCESS_ENDED_CLOSE_CODE) return true;
        // Ask at once whether it was disconnected for good.
        reportIn(1_000);
        return false;
      },
      resolveSessionAccess: async (params) => toSessionAccess(server, params._meta),
      onConnectionChange: (connected) =>
        setState(connected ? "connected" : paused ? "paused" : "connecting", paused),
    },
    log,
  );

  const report = async () => {
    let next = COMPUTER_CHECK_IN_INTERVAL_MS;
    try {
      const { active } = await checkIn(server, credential, describeComputer(context.version));
      if (stopped) return;
      paused = active ? undefined : "Your account cannot use this right now.";
      if (active) bridge.resume();
      else setState("paused", paused);
    } catch (error) {
      if (stopped) return;
      const message = error instanceof Error ? error.message : String(error);
      log(`report failed: ${message}`);
      if (error instanceof ServiceRefusal && error.status === 401) {
        setState("disconnected", message);
        await stop();
        return;
      }
      next = RETRY_CHECK_IN_MS;
    }
    // Spread out, so computers that reconnected together do not keep reporting together.
    reportIn(next * (0.9 + Math.random() * 0.2));
  };
  const stop = async () => {
    stopped = true;
    clearTimeout(timer);
    await bridge.stop().catch((error) => log(`could not close cleanly: ${String(error)}`));
  };
  void report();

  return { connection, stop, isConnected: () => bridge.isConnected() };
}
