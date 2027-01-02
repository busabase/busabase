import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BASE_URL, normalizeBaseUrl, sameBaseUrl } from "busabase-sdk";
import type { Command, OptionValues } from "commander";
import { listProfileNames, readProfile } from "./config-file.js";
import type { ServerConnection, ServerState } from "./daemon/store.js";
import { CliOutcomeError } from "./errors.js";
import type { OutputFormat } from "./format.js";
import { deviceNameFromHostname, matchesCredentialHost, shellArg, signInOnce } from "./login.js";
import { busabaseCliCommand } from "./update-check.js";

/**
 * `busabase-cli daemon`: lets the person use the agents on this computer from
 * Busabase. It keeps one background process, connected to every Busabase the
 * computer was added to. What it runs is loaded only when asked for, so other
 * commands do not pay for it.
 */

export interface DaemonConnection {
  baseUrl: string;
  apiKey?: string;
  output: OutputFormat;
}

export interface DaemonCommandDeps {
  readonly addGlobalFlags: (cmd: Command) => Command;
  readonly version: () => string;
  /** The server and account the global flags select. */
  readonly connection: (opts: OptionValues) => DaemonConnection;
}

const CONNECT_TIMEOUT_MS = 20_000;

const say = (message: string): void => {
  process.stderr.write(`${message}\n`);
};

const load = async () => {
  const [lifecycle, service, store, report] = await Promise.all([
    import("./daemon/lifecycle.js"),
    import("./daemon/service-client.js"),
    import("./daemon/store.js"),
    import("./daemon/report.js"),
  ]);
  return { ...lifecycle, ...service, ...store, ...report };
};

/** A saved sign-in for exactly this server. Another server's key is never sent to it. */
function savedSignIn(connection: DaemonConnection, server: string): string | undefined {
  if (connection.apiKey && matchesCredentialHost(server)) return connection.apiKey;
  for (const name of listProfileNames()) {
    const { BUSABASE_API_KEY: key, BUSABASE_BASE_URL: url } = readProfile(name);
    if (key && sameBaseUrl(url ?? DEFAULT_BASE_URL, server)) return key;
  }
  return undefined;
}

/**
 * The server to start with. Without an address, or a sign-in, that points at one, it is a
 * server this computer is connected to already: plain `daemon start` also ends `daemon stop`.
 */
function serverToStart(
  connection: DaemonConnection,
  { asked, known }: { asked: boolean; known: readonly ServerConnection[] },
): string {
  const selected = normalizeBaseUrl(connection.baseUrl);
  const [first] = known;
  const isChosen =
    asked ||
    !sameBaseUrl(selected, DEFAULT_BASE_URL) ||
    known.some(({ server }) => server === selected) ||
    savedSignIn(connection, selected) !== undefined;
  return isChosen || !first ? selected : first.server;
}

const STATUS_TEXT: Record<ServerState["status"] | "stopped", string> = {
  stopped: "Stopped",
  connected: "Connected",
  connecting: "Connecting…",
  paused: "Paused",
  disconnected: "Disconnected",
};

const list = (names: readonly string[]) => names.join(", ") || "none found";

interface Report {
  /** For `--output json`. */
  data: Record<string, unknown>;
  text: string[];
}

const print = ({ data, text }: Report, output: OutputFormat) =>
  console.log(output === "json" ? JSON.stringify(data, null, 2) : text.join("\n"));

type Loaded = Awaited<ReturnType<typeof load>>;

/** This computer's connection to `server`, asking the person to confirm who they are if needed. */
async function connect(
  daemon: Loaded,
  options: { server: string; connection: DaemonConnection; version: string; command: string },
): Promise<ServerConnection | { waiting: { url: string; code: string } }> {
  const { server, version, command } = options;
  const { registerComputer, requireComputerSupport, checkIn } = daemon;
  const { ServiceRefusal, ServiceUnreachable } = daemon;
  // Written before anyone signs in, so the approval and the connection are the same computer.
  const config = daemon.updateDaemonConfig(() => ({}));
  const known = config.servers.find((item) => item.server === server);
  const report = daemon.describeComputer(version);
  if (known) {
    try {
      const { name } = await checkIn(server, known.credential, report);
      return { ...known, name };
    } catch (error) {
      // Offline for now: it is set up already, and connects by itself later.
      if (error instanceof ServiceUnreachable) return known;
      // Disconnected on the web since: connect again, as the same computer.
      if (!(error instanceof ServiceRefusal && error.status === 401)) throw error;
    }
  }
  await requireComputerSupport(server);

  const register = async (token: string, endSignIn: boolean): Promise<ServerConnection> => {
    const { computerId, credential, name, url } = await registerComputer(server, token, {
      ...report,
      deviceId: config.deviceId,
      name: deviceNameFromHostname(hostname()) || "My computer",
      endSignIn,
    });
    return { server, computerId, credential, name, url };
  };

  const saved = savedSignIn(options.connection, server);
  if (saved) {
    try {
      return await register(saved, false);
    } catch (error) {
      // An ended sign-in, or one that may only read: the person can confirm in the browser.
      if (!(error instanceof ServiceRefusal && [401, 403].includes(error.status))) throw error;
      say(error.message);
    }
  }
  const signedIn = await signInOnce({
    baseUrl: server,
    device: {
      deviceId: config.deviceId,
      deviceName: deviceNameFromHostname(hostname()),
      purpose: "computer",
    },
    waitingIn: join(daemon.daemonHome(), "sign-in"),
    command,
  });
  return "waiting" in signedIn ? signedIn : register(signedIn.token, true);
}

export function registerDaemonCommand(program: Command, deps: DaemonCommandDeps): void {
  const daemon = program
    .command("daemon")
    .description("Use the agents on this computer from Busabase in your browser");
  const leaf = (name: string) => deps.addGlobalFlags(daemon.command(name));
  const action =
    (run: (loaded: Loaded, opts: OptionValues, connection: DaemonConnection) => Promise<Report>) =>
    async (_opts: OptionValues, cmd: Command): Promise<void> => {
      const opts = cmd.optsWithGlobals();
      const connection = deps.connection(opts);
      print(await run(await load(), opts, connection), connection.output);
    };

  const start = async (
    loaded: Loaded,
    opts: OptionValues,
    connection: DaemonConnection,
    { restart = false } = {},
  ): Promise<Report> => {
    const version = deps.version();
    const server = serverToStart(connection, {
      asked: opts.baseUrl !== undefined,
      known: loaded.readDaemonConfig().servers,
    });
    const command = `${busabaseCliCommand()} daemon start --base-url ${shellArg(server)}`;
    const connected = await connect(loaded, { server, connection, version, command });
    if ("waiting" in connected) {
      const { url, code } = connected.waiting;
      return {
        data: {
          status: "waiting for approval",
          verification_url: url,
          user_code: code,
          hint:
            "Show verification_url to the user exactly as returned and ask them to open it and approve. " +
            `Then end this turn. After they approve, run \`${command}\` again to finish.`,
        },
        text: [
          "Open this link and approve, to confirm this is your computer:",
          `  ${url}`,
          `  Code: ${code}`,
          "",
          `Then run this again to finish: ${command}`,
          "",
          "[AI agent] Show the link to the user exactly as it is and end this turn. Run the same command again after they approve.",
        ],
      };
    }

    const before = loaded.readDaemonConfig();
    const folder = opts.folder ? resolve(opts.folder as string) : before.folder;
    const searchPath = loaded.mergeSearchPath(loaded.currentSearchPath(), before.searchPath);
    loaded.ensureFolder(folder);
    loaded.updateDaemonConfig(({ servers }) => ({
      folder,
      searchPath,
      servers: [...servers.filter((item) => item.server !== server), connected],
    }));

    const running = loaded.readDaemon();
    const isCurrent =
      running.running &&
      running.version === version &&
      folder === before.folder &&
      !(opts.autostart === false && running.startsAtSignIn);
    let note: string | undefined;
    if (restart || !isCurrent) {
      say("Starting…");
      const runtime = await loaded.ensureRuntime(version);
      ({ note } = await loaded.startRuntime(runtime, { atSignIn: opts.autostart !== false }));
    }
    const state = await loaded.waitForServer(server, CONNECT_TIMEOUT_MS);
    const { startsAtSignIn, logPath } = loaded.readDaemon();
    const agents = loaded.agentNames(loaded.agentsHere());
    const isConnected = state?.status === "connected";
    return {
      data: {
        status: state?.status ?? "connecting",
        computer: connected.name,
        server,
        agents,
        url: connected.url,
        folder,
        startsAtSignIn,
        ...(note ? { note } : {}),
        ...(isConnected ? {} : { log: logPath }),
      },
      text: [
        isConnected
          ? `✓ ${connected.name} is connected to ${server}`
          : `${connected.name} is set up, but ${server} has not answered yet. It keeps trying.`,
        `  Agents found here: ${list(agents)}`,
        `  Use them at: ${connected.url}`,
        `  They work in: ${folder}`,
        ...(note ? [`  ${note}`] : []),
        ...(isConnected ? [] : [`  See what is going on: ${busabaseCliCommand()} daemon logs`]),
      ],
    };
  };

  leaf("start")
    .description("Connect this computer, and keep it connected in the background")
    .option("--folder <path>", "where the agents work when nothing else is said")
    .option("--no-autostart", "do not start again by itself after a restart")
    .addHelpText(
      "after",
      `
Your agents keep their own sign-in and models. From Busabase they can read what you can
read, and hand in changes for you to approve. Only you can use the agents on your computers.

  busabase-cli daemon start                      # connect, or bring it up to date
  busabase-cli daemon start --folder ~/work      # let agents work in this folder
  busabase-cli daemon status                     # what is connected, and which agents are here
  busabase-cli daemon remove                     # disconnect this computer

Not signed in? It prints a link to approve in any browser. The sign-in is used once and not
saved. For an AI agent: show the user the link as it is, end the turn, and run the same
command again after they approve.`,
    )
    .action(action((loaded, opts, connection) => start(loaded, opts, connection)));

  leaf("status")
    .description("Show what this computer is connected to and which agents it has")
    .action(
      action(async (loaded) => {
        const { servers, folder } = loaded.readDaemonConfig();
        const running = loaded.readDaemon();
        const states = running.running ? loaded.readServerStates() : {};
        const agents = loaded.agentNames(loaded.agentsHere());
        const rows = servers.map(({ server, name, url }) => {
          const { status = "connecting" as const, detail } = states[server] ?? {};
          return {
            server,
            computer: name,
            url,
            status: running.running ? status : ("stopped" as const),
            ...(detail ? { detail } : {}),
          };
        });
        const cli = busabaseCliCommand();
        const headline = !servers.length
          ? `This computer is not connected. Run: ${cli} daemon start`
          : running.running
            ? `Running in the background (busabase-cli ${running.version ?? "unknown"})`
            : running.stuck
              ? `Not answering. Run: ${cli} daemon restart`
              : `Stopped. Run: ${cli} daemon start`;
        return {
          data: {
            running: running.running,
            version: running.version ?? null,
            startsAtSignIn: running.startsAtSignIn,
            servers: rows,
            agents,
            folder,
            log: running.logPath,
          },
          text: [
            headline,
            ...rows.map(
              ({ server, computer, status, detail }) =>
                `  ${server} — ${STATUS_TEXT[status]}${detail ? `: ${detail}` : ""} (as ${computer})`,
            ),
            `  Agents found here: ${list(agents)}`,
            `  They work in: ${folder}`,
            `  Starts by itself after a restart: ${running.startsAtSignIn ? "yes" : "no"}`,
          ],
        };
      }),
    );

  leaf("logs")
    .description("Show the latest lines of the background process's log")
    .option("--lines <n>", "how many lines (default 50)", Number)
    .action(
      action(async (loaded, opts) => {
        const lines = loaded.readLog((opts.lines as number | undefined) || 50);
        const { logPath } = loaded.readDaemon();
        return { data: { path: logPath, lines }, text: lines.length ? lines : ["No log yet."] };
      }),
    );

  leaf("restart")
    .description("Start the background process again, on this version")
    .action(
      action(async (loaded) => {
        const { servers } = loaded.readDaemonConfig();
        if (!servers.length) throw notConnected();
        const { startsAtSignIn, running, stuck } = loaded.readDaemon();
        const runtime = await loaded.ensureRuntime(deps.version());
        const { note } = await loaded.startRuntime(runtime, {
          atSignIn: startsAtSignIn || !(running || stuck),
        });
        const states = await Promise.all(
          servers.map(({ server }) => loaded.waitForServer(server, CONNECT_TIMEOUT_MS)),
        );
        const connected = servers.filter((_, index) => states[index]?.status === "connected");
        return {
          data: { status: "restarted", connected: connected.map(({ server }) => server), note },
          text: [
            `✓ Restarted. Connected to ${list(connected.map(({ server }) => server))}`,
            ...(note ? [`  ${note}`] : []),
          ],
        };
      }),
    );

  leaf("stop")
    .description("Stop for now; this computer shows as offline until the next start")
    .action(
      action(async (loaded) => {
        const wasRunning = await loaded.stopRunning();
        const { startsAtSignIn } = loaded.readDaemon();
        return {
          data: { status: "stopped", wasRunning, startsAtSignIn },
          text: [
            wasRunning ? "✓ Stopped." : "It was not running.",
            ...(startsAtSignIn
              ? [
                  "  It starts again the next time you sign in to this computer.",
                  `  To disconnect for good: ${busabaseCliCommand()} daemon remove`,
                ]
              : []),
          ],
        };
      }),
    );

  leaf("remove")
    .description("Disconnect this computer: from one server with --base-url, or from all")
    .action(async (_opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const { output } = deps.connection(opts);
      const only = opts.baseUrl ? normalizeBaseUrl(opts.baseUrl as string) : undefined;
      const loaded = await load();
      const { servers } = loaded.readDaemonConfig();
      const removed = servers.filter(({ server }) => !only || server === only);
      if (!removed.length) throw notConnected();
      const notTold: string[] = [];
      for (const { server, credential } of removed) {
        await loaded.disconnectComputer(server, credential).catch((error: unknown) => {
          // Already disconnected on the web.
          if (!(error instanceof loaded.ServiceRefusal && error.status === 401))
            notTold.push(server);
        });
      }
      const rest = servers.filter((item) => !removed.includes(item));
      if (!rest.length) await loaded.removeService();
      loaded.updateDaemonConfig(() => ({ servers: rest }));
      print(
        {
          data: { status: "removed", removed: removed.map(({ server }) => server), notTold },
          text: [
            `✓ Disconnected from ${list(removed.map(({ server }) => server))}`,
            ...notTold.map(
              (server) =>
                `  ${server} could not be reached, so it still lists this computer. Remove it there too.`,
            ),
          ],
        },
        output,
      );
    });

  daemon
    .command("run", { hidden: true })
    .option("--foreground")
    .action(async (opts: OptionValues) => {
      const [{ runDaemonProcess }, { readDaemon }] = await Promise.all([
        import("./daemon/process.js"),
        import("./daemon/lifecycle.js"),
      ]);
      if (readDaemon().running) throw new CliOutcomeError("USAGE", "It is already running.");
      const foreground = Boolean(opts.foreground);
      runDaemonProcess({
        version: deps.version(),
        foreground,
        ...(foreground ? { onLogLine: say } : {}),
      });
      // The process ends itself when it is told to stop.
      await new Promise(() => {});
    });

  daemon.command("launch", { hidden: true }).action(async () => {
    const { launchHidden } = await import("./daemon/lifecycle.js");
    await launchHidden();
  });
}

const notConnected = () =>
  new CliOutcomeError(
    "USAGE",
    `This computer is not connected. Run \`${busabaseCliCommand()} daemon start\` to connect it.`,
  );
