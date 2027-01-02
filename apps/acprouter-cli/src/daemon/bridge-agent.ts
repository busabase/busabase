import type { ChildProcessWithoutNullStreams } from "node:child_process";
import {
  BeginChannelFilesInputSchema,
  type BridgeInitializeMeta,
  type BridgeSessionMeta,
  CHANNEL_FILE_METHODS,
  ChannelFilesPromptBindingSchema,
  ChannelFilesScopeSchema,
  ReadChannelFileInputSchema,
  readFirstDownloadWaitMeta,
  WriteChannelFileInputSchema,
} from "@acprouter/contract";
import {
  agentTurnFailureData,
  classifyAgentTurnFailure,
} from "@acprouter/contract/types/agent-turn-failure";
import {
  AGENT_DOWNLOADING_REASON,
  AGENT_NOT_STARTED_REASON,
} from "@acprouter/contract/types/hosted-agents";
import * as acp from "@agentclientprotocol/sdk";
import type { AuthStatus } from "../config";
import { detectAgent } from "../detect";
import { resolveAgentDistribution, type SpawnSpec } from "./agent-distribution";
import { waitForAgentDownload } from "./agent-download";
import { type SpawnedAgent, spawnAndInitializeAgent } from "./agent-spawn";
import { ChannelFileService, ChannelFilesError } from "./channel-files";
import { terminateAgent } from "./terminate-agent";
import { createTurnProcessReaper, type TurnProcessReaper } from "./turn-process-reaper";

/**
 * Claude Code's adapter outlives Claude Code. It keeps running without the conversation and
 * answers every message with one of these; a plain error arrives as "Internal error" with the
 * words in its data.
 */
const AGENT_ENDED_PATTERN =
  /\bSession not found\b|\bClaude Agent (?:process exited unexpectedly|session has ended)\b/;
const agentEnded = ({ message, data }: acp.RequestError): boolean =>
  AGENT_ENDED_PATTERN.test(message) ||
  (data !== null &&
    typeof data === "object" &&
    "details" in data &&
    typeof data.details === "string" &&
    AGENT_ENDED_PATTERN.test(data.details));

/**
 * One live `session/new` → spawned-process turn (spec §5.4: "one agent
 * *process* per session, not per socket"). Keyed by the sessionId the inner
 * agent returned, which is also the sessionId handed back to the Router
 * unchanged — one id, not two schemes, per the task's own steer.
 */
interface BridgeSession {
  registrySlug: string;
  /** The directory this session's agent process was spawned in and its ACP `cwd`. */
  dir: string;
  child: ChildProcessWithoutNullStreams;
  inner: acp.ClientConnection;
  response: acp.LoadSessionResponse;
  activePrompt: symbol | null;
  activeConfig: symbol | null;
  configRevision: number;
  modeRevision: number;
  /** Strict Stop for the active prompt (agents without a native one, see `turn-process-reaper.ts`). */
  turnReaper: TurnProcessReaper | null;
  /** Last time the Router used this session (`Date.now()`), for the idle timeout. */
  lastUsedAt: number;
  /** Increases with every use across all sessions: least recently used goes first for room. */
  useOrder: number;
  /**
   * Whether the agent has saved this conversation, so a fresh process can load
   * it: a turn ran, or it was itself restored by load/resume. Codex saves a
   * conversation only at its first turn, so a blank one (created, maybe
   * configured, never prompted) cannot be loaded again once its process ends.
   */
  saved: boolean;
}

interface CarriedSettings {
  config: { id: string; value: unknown }[];
  modeId: string | null;
}

interface SpawnedBridgeAgent extends SpawnedAgent {
  dir: string;
  initialState: {
    config?: { sessionId: string; options: acp.SessionConfigOption[] };
    mode?: { sessionId: string; currentModeId: string };
  };
}

/** What a host gives one session, decided on this machine. */
export interface BridgeSessionAccess {
  /** An HTTP server is dropped for an agent that does not support HTTP MCP servers. */
  mcpServers?: acp.McpServer[];
  /** Variables for the agent's process, over this machine's own; `undefined` removes one. */
  env?: Readonly<Record<string, string | undefined>>;
}

export interface BridgeAgentDeps {
  /** This machine's own configured working directory (spec §5.6/§8.2) — never the Router's. */
  dir: string;
  /**
   * The catalog slug this bridge is configured for (`DeviceConfig.intendedAgentSlug`), if any —
   * echoed on the `initialize` response `_meta` (task #10) so the Router can attribute a
   * `machines/agents` row without a second channel. Absent/null on a machine enrolled with no
   * intended agent.
   */
  registrySlug?: string | null;
  /** `DeviceConfig.authStatus` (task #9) — reported the same way, on the same `_meta`. */
  authStatus?: AuthStatus | null;
  log?: (line: string) => void;
  /** Test seam for strict Stop; production builds one per prompt from the agent's own pid. */
  createTurnReaper?: (session: { rootPid: number; registrySlug: string }) => TurnProcessReaper;
  /**
   * Defaults to `resolveAgentDistribution` (the real pinned-registry
   * lookup). Overridable ONLY so `bridge-agent.integration.test.ts` can
   * point a test slug at a real-but-fake `node`-spawned ACP agent instead of
   * an actual `npx` download — the invariant this exists to protect
   * (registry-only spawning, spec §8.2) is unaffected: production code never
   * passes this, so `createBridgeAgentApp` always falls back to the real
   * pinned lookup there.
   */
  resolveDistribution?: (registrySlug: string) => SpawnSpec | null;
  /**
   * Opt-in for hosts that run each session in a folder of their own (Buda
   * Connector puts a session in its Agent's folder). Given the Router's
   * `session/new` / `session/load` request, returns the absolute directory the
   * HOST chose, or `undefined` to keep `dir`. It must validate whatever it
   * reads from the request and throw to reject it. The plain `acprouter` CLI
   * never sets this, so there the Router's `cwd` stays ignored (invariant 2).
   */
  resolveSessionDir?: (
    params: acp.NewSessionRequest | acp.LoadSessionRequest,
  ) => Promise<string | undefined>;
  /**
   * Opt-in for hosts whose agents need the host's own service (Busabase gives
   * each conversation a key that can only propose changes). Given the Router's
   * `session/new` / `session/load` request, returns what the HOST decided to
   * give this session, or `undefined` for nothing. It must validate whatever
   * it reads from the request, throw to reject it, and never build a program
   * or an address out of it. The plain `acprouter` CLI never sets this, so
   * there a session starts with no MCP servers, whatever the Router sends.
   */
  resolveSessionAccess?: (
    params: acp.NewSessionRequest | acp.LoadSessionRequest,
  ) => Promise<BridgeSessionAccess | undefined>;
  /** Tests only: replaces the npx download. */
  waitForDownload?: typeof waitForAgentDownload;
  /**
   * How long a session's agent process may sit unused (no prompt, load,
   * setting change or file transfer) before it is ended. Defaults to
   * `BRIDGE_SESSION_IDLE_TIMEOUT_MS`; `ACPROUTER_SESSION_IDLE_TIMEOUT_MS` overrides it.
   */
  idleTimeoutMs?: number;
  /** The same for a blank session (never prompted); see `BRIDGE_BLANK_SESSION_IDLE_TIMEOUT_MS`. */
  blankIdleTimeoutMs?: number;
  /** Most agent processes kept at once; see `BRIDGE_MAX_LIVE_SESSIONS`. */
  maxLiveSessions?: number;
  /** Called whenever the Router completes `initialize` (it accepted this machine). */
  onRouterInitialize?: () => void;
}

export interface BridgeAgentHandle {
  app: acp.AgentApp;
  /** Kills every still-live spawned agent process and closes its inner connection — called on bridge shutdown so a dead Router connection never leaves an orphaned `npx` process behind. */
  disposeAllSessions(): Promise<void>;
  /**
   * Ends every live agent process but keeps the bridge usable: the Router can
   * still `session/load` the same conversations later. Used when the host
   * ended this machine's access. Resolves to how many processes were ended.
   */
  closeAllSessions(): Promise<number>;
  /** How many agent processes this bridge currently keeps (diagnostics and tests). */
  liveSessionCount(): number;
}

/**
 * An agent process (Codex, Claude Code) is one per conversation and holds
 * hundreds of MB, so one nobody is using is ended after this long. The
 * conversation is not lost: the Router's next `session/load` (every Buda turn
 * and settings refresh starts with one) restores it in a fresh process, the
 * same way it is restored after this machine restarts.
 */
export const BRIDGE_SESSION_IDLE_TIMEOUT_MS = 10 * 60_000;
/**
 * A blank session (opened, never prompted — Buda prepares one as soon as a
 * conversation is opened) cannot be restored once its process ends: the agent
 * saves a conversation only at its first turn. It is still ended, so opened
 * and abandoned conversations do not pile up, but only after this much longer
 * wait, and it is the last choice when making room.
 */
export const BRIDGE_BLANK_SESSION_IDLE_TIMEOUT_MS = 60 * 60_000;
/**
 * At most this many agent processes are kept at once. Opening one more ends
 * the least recently used idle one first (a saved one before a blank one; it
 * is restored on its next use); sessions with a turn or request in flight are
 * never ended for room.
 */
export const BRIDGE_MAX_LIVE_SESSIONS = 8;

function readIdleTimeoutOverride(): number | undefined {
  const raw = process.env.ACPROUTER_SESSION_IDLE_TIMEOUT_MS;
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Reads `_meta.registrySlug` off a `session/new` request. ACP's
 * `NewSessionRequest` has no field for "which agent" — by design, ACP
 * assumes one client talks to one already-chosen agent — so `_meta` (the
 * protocol's own named extension point, "reserved... to attach additional
 * metadata") is where this Router/CLI-specific pair agrees on it. This is
 * NOT a free-text command (invariant 1, spec §8.2): it is a slug that only
 * resolves against the pinned registry below, and any other value fails
 * closed via `resolveAgentDistribution` returning `null`.
 */
/** How long Stop waits for the agent to end its own turn before ending the turn's commands. */
const STRICT_STOP_SETTLE_MS = 3_000;

function readRegistrySlug(params: acp.NewSessionRequest | acp.LoadSessionRequest): string | null {
  const meta = params._meta;
  if (!meta || typeof meta !== "object") return null;
  const value = (meta as Record<string, unknown>).registrySlug;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The machine's ACP AGENT app (spec §5.1/§5.4), now with a real spawn step
 * (task #8). Two invariants from spec §8.2 are enforced entirely in this
 * file, not negotiated with the Router at all:
 *
 * 1. Registry-only spawning — `resolveAgentDistribution` is the only path
 *    from a Router-supplied string to `child_process.spawn`, and it only
 *    ever produces a pinned command from this machine's own registry copy
 *    (`npx <pinned package>@<pinned version>`, or a `pathBinary` command
 *    like `agy acp`). There is no field anywhere in this handler that takes
 *    a command/args from the Router and hands it to `spawn`.
 * 2. Local-only cwd — every `NewSessionRequest` sent to the spawned
 *    process uses `deps.dir`, never `ctx.params.cwd`. `ctx.params.cwd` is
 *    never read anywhere below. A host may opt in to per-session folders with
 *    `deps.resolveSessionDir`, which chooses (and validates) the directory
 *    itself; the Router still never supplies a path that is used as-is.
 *
 * A third, non-obvious spawn primitive falls out of the same threat model
 * and is closed the same way: `NewSessionRequest.mcpServers` can itself
 * carry a `{ type: "stdio", command, args }` entry — the wrapped agent, not
 * this bridge, would spawn *that* on the Router's behalf. Forwarding the
 * Router's `mcpServers` verbatim would reopen invariant 1 through a side
 * door, so it is always forced to `[]` here too, along with
 * `additionalDirectories` (a Router-controlled filesystem-scope expansion,
 * same class of risk as `cwd`). Neither is in the MVP's scope to configure
 * per spec §5.6 (only `dir`, chosen locally, is), so there is nothing
 * legitimate being dropped yet. A host may opt in to MCP servers of its OWN
 * with `deps.resolveSessionAccess`; the Router's list is dropped even then.
 */
export function createBridgeAgentApp(deps: BridgeAgentDeps): BridgeAgentHandle {
  const sessions = new Map<acp.SessionId, BridgeSession>();
  const loading = new Map<acp.SessionId, Promise<BridgeSession>>();
  const log = deps.log ?? (() => {});
  const resolveDistribution = deps.resolveDistribution ?? resolveAgentDistribution;
  const idleTimeoutMs =
    deps.idleTimeoutMs ?? readIdleTimeoutOverride() ?? BRIDGE_SESSION_IDLE_TIMEOUT_MS;
  const blankIdleTimeoutMs = Math.max(
    idleTimeoutMs,
    deps.blankIdleTimeoutMs ?? BRIDGE_BLANK_SESSION_IDLE_TIMEOUT_MS,
  );
  const maxLiveSessions = Math.max(1, deps.maxLiveSessions ?? BRIDGE_MAX_LIVE_SESSIONS);
  /** `undefined` = the request asked for no particular folder (or the host has no resolver). */
  async function requestedSessionDir(
    params: acp.NewSessionRequest | acp.LoadSessionRequest,
  ): Promise<string | undefined> {
    if (!deps.resolveSessionDir) return undefined;
    try {
      return await deps.resolveSessionDir(params);
    } catch (error) {
      throw acp.RequestError.invalidParams(
        { reason: "workdir_rejected" },
        `the host rejected the requested working directory: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  async function requestedSessionAccess(
    params: acp.NewSessionRequest | acp.LoadSessionRequest,
  ): Promise<BridgeSessionAccess> {
    if (!deps.resolveSessionAccess) return {};
    try {
      return (await deps.resolveSessionAccess(params)) ?? {};
    } catch (error) {
      throw acp.RequestError.invalidParams(
        { reason: "access_rejected" },
        `the host rejected this session's access: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  /** The host's servers this agent can use: only an HTTP one needs the agent's say-so. */
  function supportedMcpServers(
    spawned: Pick<SpawnedAgent, "initializeResult" | "registrySlug">,
    access: BridgeSessionAccess,
  ): acp.McpServer[] {
    const http = spawned.initializeResult.agentCapabilities?.mcpCapabilities?.http === true;
    const servers = access.mcpServers ?? [];
    const usable = servers.filter(
      (server) => !("type" in server) || server.type !== "http" || http,
    );
    if (usable.length < servers.length)
      log(`${spawned.registrySlug} does not support HTTP MCP servers; started without them`);
    return usable;
  }
  let routerConnection: acp.AgentConnection | null = null;
  // A transfer lives in its session's own folder (`session.dir`), the one the
  // agent process was started in, so a native channel's files are inside the
  // folder the agent may already use — never a grant to the bridge's root.
  const channelFiles = new ChannelFileService(
    deps.dir,
    (sessionId) => {
      const session = sessions.get(sessionId);
      return session &&
        routerConnection &&
        !routerConnection.signal.aborted &&
        !session.inner.signal.aborted &&
        session.child.exitCode === null
        ? { session, connection: routerConnection, dir: session.dir }
        : undefined;
    },
    undefined,
    () => [...sessions.values()].map((session) => session.dir),
    { log },
  );

  const fileOperation = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      throw acp.RequestError.invalidParams(
        { code: error instanceof ChannelFilesError ? error.code : "FILE_UNAVAILABLE" },
        error instanceof ChannelFilesError
          ? error.message
          : "Channel file operation is unavailable.",
      );
    }
  };
  let disposed = false;
  let reportedDisconnected = false;
  const pendingUpdates = new Map<acp.SessionId, Set<Promise<void>>>();
  /** Agent processes being started right now, counted against `maxLiveSessions`. */
  let spawning = 0;
  let idleSweep: ReturnType<typeof setInterval> | null = null;

  let uses = 0;
  const touch = (session: BridgeSession) => {
    session.lastUsedAt = Date.now();
    session.useOrder = ++uses;
  };

  const isBusy = (sessionId: acp.SessionId, session: BridgeSession) =>
    session.activePrompt !== null || session.activeConfig !== null || loading.has(sessionId);

  /** Ends one live session's process; the conversation can still be restored with `session/load`. */
  async function endSession(
    sessionId: acp.SessionId,
    session: BridgeSession,
    reason: string,
  ): Promise<void> {
    if (sessions.get(sessionId) !== session) return;
    sessions.delete(sessionId);
    log(`ending ${session.registrySlug} process for session ${sessionId}: ${reason}`);
    await closeSession(session);
  }

  async function sweepIdleSessions(): Promise<void> {
    const now = Date.now();
    for (const [sessionId, session] of [...sessions]) {
      const idleMs = now - session.lastUsedAt;
      const limit = session.saved ? idleTimeoutMs : blankIdleTimeoutMs;
      if (isBusy(sessionId, session) || idleMs < limit) continue;
      await endSession(sessionId, session, `idle for ${Math.round(idleMs / 1000)}s`);
    }
    if (sessions.size === 0 && idleSweep) {
      clearInterval(idleSweep);
      idleSweep = null;
    }
  }

  function watchIdleSessions(): void {
    if (idleSweep || disposed) return;
    const every = Math.max(250, Math.min(60_000, Math.floor(idleTimeoutMs / 4)));
    idleSweep = setInterval(() => {
      void sweepIdleSessions().catch((error) =>
        log(`could not end idle sessions: ${String(error)}`),
      );
    }, every);
    idleSweep.unref?.();
  }

  /** Before starting another process: end least recently used idle ones over the limit. */
  async function makeRoomForSession(): Promise<void> {
    const idle = [...sessions]
      .filter(([sessionId, session]) => !isBusy(sessionId, session))
      // Saved ones first (they come back on their next load), then least recently used.
      .sort(([, a], [, b]) => Number(b.saved) - Number(a.saved) || a.useOrder - b.useOrder);
    while (sessions.size + spawning > maxLiveSessions) {
      const next = idle.shift();
      if (!next) break; // every live session is busy; never end work in flight for room
      await endSession(next[0], next[1], "making room for another session");
    }
  }

  function routerClient(): acp.AgentContext {
    if (!routerConnection || routerConnection.signal.aborted) {
      throw acp.RequestError.internalError(null, "Router connection is unavailable");
    }
    return routerConnection.client;
  }

  function reportDroppedUpdate(error: unknown): void {
    if (reportedDisconnected) return;
    reportedDisconnected = true;
    log(`dropping session updates until the Router reconnects: ${String(error)}`);
  }

  function resolveSessionSlug(
    params: acp.NewSessionRequest | acp.LoadSessionRequest,
    liveSlug?: string,
  ): string {
    const requestedSlug = readRegistrySlug(params);
    if (params._meta?.registrySlug !== undefined && !requestedSlug) {
      throw acp.RequestError.invalidParams(null, "invalid _meta.registrySlug");
    }
    if (deps.registrySlug && requestedSlug && deps.registrySlug !== requestedSlug) {
      throw acp.RequestError.invalidParams(
        null,
        "registrySlug does not match this bridge's configured agent",
      );
    }
    const slug = deps.registrySlug || requestedSlug || liveSlug;
    if (!slug) {
      throw acp.RequestError.invalidParams(
        null,
        "session/new and session/load require a configured agent or _meta.registrySlug",
      );
    }
    return slug;
  }

  async function closeSession(session: Pick<BridgeSession, "child" | "inner">): Promise<void> {
    await terminateAgent(session.child, log);
    session.inner.close(new Error("bridge session closed"));
    // Its transfers end with it rather than staying writable until a sweep.
    await channelFiles.revoke((authority) => authority.session === session);
  }

  /**
   * Codex already stops its interrupted turn's terminals natively (through
   * `codex-app-server-proxy.ts`); every other agent gets the process-table
   * reaper so Stop also ends the commands the stopped turn started.
   */
  function turnReaperFor(session: BridgeSession): TurnProcessReaper | null {
    const rootPid = session.child.pid;
    if (!rootPid || session.registrySlug === "codex-acp") return null;
    return deps.createTurnReaper
      ? deps.createTurnReaper({ rootPid, registrySlug: session.registrySlug })
      : createTurnProcessReaper({ rootPid, log });
  }

  async function stopTurnCommands(session: BridgeSession, prompt: symbol | null): Promise<void> {
    const reaper = session.turnReaper;
    if (!reaper || !prompt) return;
    // Let the agent unwind first: it ends a foreground command itself, and a
    // command started after this point still belongs to the stopped turn.
    const deadline = Date.now() + STRICT_STOP_SETTLE_MS;
    while (session.activePrompt === prompt && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const ended = await reaper.reap();
    if (ended.length)
      log(`${session.registrySlug}: Stop ended ${ended.length} process(es) the turn started`);
  }

  async function spawnSession(
    params: acp.NewSessionRequest | acp.LoadSessionRequest,
    registrySlug: string,
    dir: string,
    env: BridgeSessionAccess["env"],
  ): Promise<SpawnedBridgeAgent> {
    const downloadWaitMs = readFirstDownloadWaitMeta(params._meta);
    if (
      downloadWaitMs !== undefined &&
      !(await (deps.waitForDownload ?? waitForAgentDownload)(
        resolveDistribution(registrySlug),
        downloadWaitMs,
      ))
    ) {
      log(`${registrySlug} is still downloading; the session was not started`);
      throw acp.RequestError.internalError(
        { registrySlug, reason: AGENT_DOWNLOADING_REASON },
        "The agent is still being downloaded to this computer. Try again in a minute.",
      );
    }
    spawning += 1;
    try {
      await makeRoomForSession();
      return await spawnCountedSession(registrySlug, dir, env);
    } finally {
      spawning -= 1;
    }
  }

  async function spawnCountedSession(
    registrySlug: string,
    dir: string,
    env: BridgeSessionAccess["env"],
  ): Promise<SpawnedBridgeAgent> {
    const initialState: SpawnedBridgeAgent["initialState"] = {};
    let ownedInner: acp.ClientConnection | null = null;
    const spawned = await spawnAndInitializeAgent({
      registrySlug,
      dir,
      env,
      log,
      resolveDistribution,
      onSessionUpdate: (innerCtx) => {
        const candidate = sessions.get(innerCtx.params.sessionId);
        const session = candidate?.inner === ownedInner ? candidate : undefined;
        const update = innerCtx.params.update;
        if (session && update.sessionUpdate === "config_option_update") {
          session.configRevision += 1;
          session.response.configOptions = update.configOptions;
        } else if (session?.response.modes && update.sessionUpdate === "current_mode_update") {
          session.modeRevision += 1;
          session.response.modes = {
            ...session.response.modes,
            currentModeId: update.currentModeId,
          };
        } else if (!session && update.sessionUpdate === "config_option_update") {
          initialState.config = {
            sessionId: innerCtx.params.sessionId,
            options: update.configOptions,
          };
        } else if (!session && update.sessionUpdate === "current_mode_update") {
          initialState.mode = {
            sessionId: innerCtx.params.sessionId,
            currentModeId: update.currentModeId,
          };
        }
        // Resolve the current connection for every delivery. No queue or retry:
        // delivery across a lost connection has an uncertain outcome.
        try {
          const client = routerClient();
          const pending = pendingUpdates.get(innerCtx.params.sessionId) ?? new Set<Promise<void>>();
          pendingUpdates.set(innerCtx.params.sessionId, pending);
          const delivery = client
            .notify(acp.methods.client.session.update, innerCtx.params)
            .catch(reportDroppedUpdate);
          pending.add(delivery);
          void delivery.finally(() => {
            pending.delete(delivery);
            if (pending.size === 0) pendingUpdates.delete(innerCtx.params.sessionId);
          });
        } catch (error) {
          reportDroppedUpdate(error);
        }
      },
      onRequestPermission: (innerCtx) => {
        if (sessions.get(innerCtx.params.sessionId)?.inner !== ownedInner)
          return Promise.resolve({ outcome: { outcome: "cancelled" as const } });
        return routerClient().request(
          acp.methods.client.session.requestPermission,
          innerCtx.params,
          { cancellationSignal: innerCtx.signal },
        );
      },
      onElicitation: (innerCtx) => {
        const request = innerCtx.params;
        if (
          !("sessionId" in request) ||
          typeof request.sessionId !== "string" ||
          sessions.get(request.sessionId)?.inner !== ownedInner
        ) {
          return Promise.resolve({ action: "decline" as const });
        }
        return routerClient().request("elicitation/create", request, {
          cancellationSignal: innerCtx.signal,
        });
      },
    });
    ownedInner = spawned.inner;
    if (disposed) {
      await closeSession(spawned);
      throw acp.RequestError.internalError(null, "bridge is shutting down");
    }
    return { ...spawned, dir, initialState };
  }

  /** What a conversation had chosen before it moves to another folder. */
  function carriedSettings(session: BridgeSession): CarriedSettings {
    return {
      config: (session.response.configOptions ?? []).map((option) => ({
        id: option.id,
        value: option.currentValue,
      })),
      modeId: session.response.modes?.currentModeId ?? null,
    };
  }

  /** Best effort, in the original order (a model's reasoning choices depend on the model). */
  async function reapplySettings(
    session: BridgeSession,
    sessionId: acp.SessionId,
    carried: CarriedSettings,
  ): Promise<void> {
    for (const { id, value } of carried.config) {
      const option = session.response.configOptions?.find((item) => item.id === id);
      if (!option || option.currentValue === value) continue;
      const offered =
        option.type === "select"
          ? option.options
              .flatMap((item) => ("options" in item ? item.options : [item]))
              .some((item) => item.value === value)
          : option.type === "boolean" && typeof value === "boolean";
      if (!offered) continue;
      try {
        const response = await session.inner.agent.request(
          acp.methods.agent.session.setConfigOption,
          { sessionId, configId: id, value } as acp.SetSessionConfigOptionRequest,
        );
        session.response.configOptions = response.configOptions;
      } catch (error) {
        log(`could not keep ${id} after moving ${sessionId}: ${String(error)}`);
      }
    }
    const modes = session.response.modes;
    if (
      carried.modeId &&
      modes &&
      modes.currentModeId !== carried.modeId &&
      modes.availableModes.some((mode) => mode.id === carried.modeId)
    ) {
      try {
        await session.inner.agent.request(acp.methods.agent.session.setMode, {
          sessionId,
          modeId: carried.modeId,
        });
        session.response.modes = { ...modes, currentModeId: carried.modeId };
      } catch (error) {
        log(`could not keep mode after moving ${sessionId}: ${String(error)}`);
      }
    }
    await Promise.all(pendingUpdates.get(sessionId) ?? []);
  }

  async function rememberSession(
    sessionId: acp.SessionId,
    spawned: SpawnedBridgeAgent,
    response: acp.LoadSessionResponse,
    saved: boolean,
  ): Promise<BridgeSession> {
    if (disposed || spawned.inner.signal.aborted || spawned.child.exitCode !== null) {
      await closeSession(spawned);
      throw acp.RequestError.internalError(null, "spawned agent session is no longer available");
    }
    if (sessions.has(sessionId)) {
      await closeSession(spawned);
      throw acp.RequestError.invalidParams({ sessionId }, "bridge session already exists");
    }
    const session: BridgeSession = {
      registrySlug: spawned.registrySlug,
      dir: spawned.dir,
      child: spawned.child,
      inner: spawned.inner,
      response: {
        ...response,
        _meta: {
          ...(response._meta ?? {}),
          promptCapabilities: spawned.initializeResult.agentCapabilities?.promptCapabilities ?? {},
          channelFiles: channelFiles.capability,
        } satisfies BridgeSessionMeta & Record<string, unknown>,
      },
      activePrompt: null,
      activeConfig: null,
      configRevision: 0,
      modeRevision: 0,
      turnReaper: null,
      lastUsedAt: Date.now(),
      useOrder: ++uses,
      saved,
    };
    if (spawned.initialState.config?.sessionId === sessionId) {
      session.response.configOptions = spawned.initialState.config.options;
    }
    if (spawned.initialState.mode?.sessionId === sessionId && session.response.modes) {
      session.response.modes = {
        ...session.response.modes,
        currentModeId: spawned.initialState.mode.currentModeId,
      };
    }
    sessions.set(sessionId, session);
    watchIdleSessions();
    const forget = () => {
      // A late close from a replaced child must not remove its replacement.
      if (sessions.get(sessionId) === session) sessions.delete(sessionId);
    };
    spawned.child.once("exit", (code, signal) => {
      log(
        `${spawned.registrySlug} subprocess exited (code=${code ?? "null"} signal=${signal ?? "null"})`,
      );
      forget();
    });
    spawned.inner.closed
      .catch(() => undefined)
      .finally(async () => {
        forget();
        await closeSession(session);
      });
    return session;
  }

  async function restoreSession(
    params: acp.LoadSessionRequest,
    dir: string,
  ): Promise<BridgeSession> {
    const registrySlug = resolveSessionSlug(params);
    const access = await requestedSessionAccess(params);
    const spawned = await spawnSession(params, registrySlug, dir, access.env);
    try {
      // Prefer `session/load`; an agent that only advertises `session/resume`
      // still reattaches the same conversation (with its context) after the
      // machine or this bridge restarted.
      // Adapted from Paseo (Apache-2.0): packages/server/src/server/agent/providers/acp-agent.ts
      const capabilities = spawned.initializeResult.agentCapabilities;
      const restore = {
        sessionId: params.sessionId,
        cwd: dir,
        mcpServers: supportedMcpServers(spawned, access),
      };
      let response: acp.LoadSessionResponse;
      if (capabilities?.loadSession) {
        response = await spawned.inner.agent.request(acp.methods.agent.session.load, {
          ...restore,
          additionalDirectories: [],
        });
      } else if (capabilities?.sessionCapabilities?.resume) {
        response = await spawned.inner.agent.request(acp.methods.agent.session.resume, restore);
      } else {
        throw acp.RequestError.invalidParams(
          { sessionId: params.sessionId, registrySlug },
          "configured agent does not support loading an existing ACP session",
        );
      }
      await Promise.all(pendingUpdates.get(params.sessionId) ?? []);
      return await rememberSession(params.sessionId, spawned, response, true);
    } catch (error) {
      await closeSession(spawned);
      throw error;
    }
  }

  function idleSession(params: {
    sessionId: string;
    _meta?: Record<string, unknown> | null;
  }): BridgeSession {
    const session = sessions.get(params.sessionId);
    if (!session || session.inner.signal.aborted || session.child.exitCode !== null) {
      throw acp.RequestError.invalidParams(
        { sessionId: params.sessionId },
        `no active bridge session for ${params.sessionId}`,
      );
    }
    if (
      (deps.registrySlug && deps.registrySlug !== session.registrySlug) ||
      (params._meta?.registrySlug !== undefined &&
        params._meta.registrySlug !== session.registrySlug)
    ) {
      throw acp.RequestError.invalidParams(
        null,
        "registrySlug does not match the existing session",
      );
    }
    if (session.activePrompt || session.activeConfig) {
      throw acp.RequestError.invalidParams(
        { sessionId: params.sessionId, reason: "session_busy" },
        "bridge session still has an active prompt or configuration request",
      );
    }
    touch(session);
    return session;
  }

  const app = acp
    .agent({ name: "acprouter-cli" })
    .onConnect((connection) => {
      routerConnection = connection;
      reportedDisconnected = false;
      connection.closed
        .catch(() => undefined)
        .finally(() => {
          if (routerConnection === connection) routerConnection = null;
          // Transfers begun over a closed connection can never be used again.
          void channelFiles
            .revoke((authority) => authority.connection === connection)
            .catch((error) => log(`could not end channel file transfers: ${String(error)}`));
        });
    })
    .onRequest(acp.methods.agent.initialize, () => {
      // Reports task #10's new facts on the SAME handshake the Router
      // already performs, rather than a second connection or a poll
      // (spec §5.6 point 5's dashboard-must-show-cwd bar, and task #9's
      // deferred authStatus question). Detected fresh here, not read back
      // from whatever `connect` found once — this handler runs on every
      // reconnect, so a version bump between connects is reflected on the
      // next one rather than going stale for the bridge process's lifetime.
      deps.onRouterInitialize?.();
      const registrySlug = deps.registrySlug ?? null;
      const detection = registrySlug ? detectAgent(registrySlug) : null;
      const meta: BridgeInitializeMeta = {
        registrySlug,
        cwd: deps.dir,
        detectedVersion: detection?.version ?? null,
        authState: deps.authStatus?.state ?? null,
        authDetail:
          deps.authStatus && deps.authStatus.state !== "ok" ? deps.authStatus.detail : null,
      };
      return {
        protocolVersion: acp.PROTOCOL_VERSION,
        // `close` lets the Router end a conversation's process as soon as it is done with it.
        agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } },
        authMethods: [],
        _meta: meta,
      };
    })
    .onRequest(CHANNEL_FILE_METHODS.begin, BeginChannelFilesInputSchema, (ctx) =>
      fileOperation(async () => {
        idleSession(ctx.params);
        await channelFiles.sweep();
        return channelFiles.begin(ctx.params);
      }),
    )
    .onRequest(CHANNEL_FILE_METHODS.write, WriteChannelFileInputSchema, (ctx) =>
      fileOperation(() => channelFiles.write(ctx.params)),
    )
    .onRequest(CHANNEL_FILE_METHODS.commit, ChannelFilesScopeSchema, (ctx) =>
      fileOperation(() => channelFiles.commit(ctx.params)),
    )
    .onRequest(CHANNEL_FILE_METHODS.read, ReadChannelFileInputSchema, (ctx) =>
      fileOperation(() => channelFiles.read(ctx.params)),
    )
    .onRequest(CHANNEL_FILE_METHODS.release, ChannelFilesScopeSchema, (ctx) =>
      fileOperation(() => channelFiles.release(ctx.params)),
    )
    .onRequest(acp.methods.agent.session.new, async (ctx) => {
      const registrySlug = resolveSessionSlug(ctx.params);
      const dir = (await requestedSessionDir(ctx.params)) ?? deps.dir;
      const access = await requestedSessionAccess(ctx.params);
      const spawned = await spawnSession(ctx.params, registrySlug, dir, access.env);
      const { child, inner } = spawned;

      let newSession: acp.NewSessionResponse;
      try {
        newSession = await inner.agent.request(acp.methods.agent.session.new, {
          cwd: dir,
          additionalDirectories: [],
          mcpServers: supportedMcpServers(spawned, access),
        });
      } catch (error) {
        await closeSession({ child, inner });
        if (error instanceof acp.RequestError)
          throw new acp.RequestError(error.code, error.message, {
            ...(error.data && typeof error.data === "object" ? error.data : {}),
            reason: AGENT_NOT_STARTED_REASON,
          });
        throw acp.RequestError.internalError(
          { registrySlug, reason: AGENT_NOT_STARTED_REASON },
          `spawned agent failed to initialize: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const { sessionId, ...response } = newSession;
      const session = await rememberSession(sessionId, spawned, response, false);

      // Forwarded in full, not just `{ sessionId }` — `modes`/`configOptions`/
      // `_meta` are the spawned agent's real negotiated capabilities (spec
      // §5.2a: "capabilities must be negotiated from `initialize`, never
      // assumed"), and the Router has no other way to learn them.
      //
      // `promptCapabilities` has to be added on top rather than being part of
      // `newSession` already: it comes from the spawned agent's `initialize`,
      // not its `session/new`. Without it the Router cannot tell whether THIS
      // session's agent accepts images, audio or embedded resources — the
      // bridge's own `initialize` reports only what the CLI implements, and
      // the agent behind it does not even exist until this handler runs.
      // Spread so an agent's own `session/new` `_meta` is preserved, not
      // replaced.
      return {
        sessionId,
        ...session.response,
      };
    })
    .onRequest(acp.methods.agent.session.load, async (ctx) => {
      const sessionId = ctx.params.sessionId;
      const requestedDir = await requestedSessionDir(ctx.params);
      let carried: CarriedSettings | null = null;
      let session = sessions.get(sessionId);
      if (session && (session.inner.signal.aborted || session.child.exitCode !== null)) {
        sessions.delete(sessionId);
        await closeSession(session);
        session = undefined;
      }
      if (session && requestedDir !== undefined && requestedDir !== session.dir) {
        // The host moved this conversation to another folder. An agent's cwd is
        // fixed when its process starts, so restore it in the new folder the
        // same way a session whose process ended is restored.
        if (session.activePrompt || session.activeConfig) {
          throw acp.RequestError.invalidParams(
            { sessionId, reason: "session_busy" },
            "bridge session still has an active prompt; wait for it to finish before loading",
          );
        }
        log(`moving session ${sessionId} to ${requestedDir}`);
        carried = carriedSettings(session);
        sessions.delete(sessionId);
        await closeSession(session);
        // Files a channel left for it in the old folder go with the old process.
        await channelFiles
          .forgetSessionDirectory(sessionId, session.dir)
          .catch((error) => log(`could not clean channel files after moving: ${String(error)}`));
        session = undefined;
      }
      if (session) {
        const registrySlug = resolveSessionSlug(ctx.params, session.registrySlug);
        if (registrySlug !== session.registrySlug) {
          throw acp.RequestError.invalidParams(
            null,
            "registrySlug does not match the existing session",
          );
        }
        if (session.activePrompt || session.activeConfig) {
          throw acp.RequestError.invalidParams(
            { sessionId, reason: "session_busy" },
            "bridge session still has an active prompt; wait for it to finish before loading",
          );
        }
        // The live process already owns the conversation; loading it again
        // could reset or duplicate work. Only a missing process needs load.
        touch(session);
        return session.response;
      }
      let pending = loading.get(sessionId);
      if (!pending) {
        pending = restoreSession(ctx.params, requestedDir ?? deps.dir);
        loading.set(sessionId, pending);
      }
      try {
        session = await pending;
        if (resolveSessionSlug(ctx.params) !== session.registrySlug) {
          throw acp.RequestError.invalidParams(
            null,
            "registrySlug does not match the existing session",
          );
        }
        // A moved conversation keeps the model, reasoning and mode the user had
        // chosen; a fresh process would otherwise start from the agent's defaults.
        if (carried) await reapplySettings(session, sessionId, carried);
        return session.response;
      } finally {
        if (loading.get(sessionId) === pending) loading.delete(sessionId);
      }
    })
    .onRequest(acp.methods.agent.session.setConfigOption, async (ctx) => {
      const session = idleSession(ctx.params);
      const option = session.response.configOptions?.find(
        (item) => item.id === ctx.params.configId,
      );
      const offered =
        option?.type === "select"
          ? option.options
              .flatMap((item) => ("options" in item ? item.options : [item]))
              .some((item) => item.value === ctx.params.value)
          : option?.type === "boolean" && typeof ctx.params.value === "boolean";
      if (!option || !offered) {
        throw acp.RequestError.invalidParams(
          null,
          "config option or value is not offered by this session",
        );
      }
      const token = Symbol("configuration request");
      session.activeConfig = token;
      const revision = session.configRevision;
      const modeRevision = session.modeRevision;
      try {
        const response = await session.inner.agent.request(
          acp.methods.agent.session.setConfigOption,
          ctx.params,
        );
        if (revision === session.configRevision)
          session.response.configOptions = response.configOptions;
        await Promise.all(pendingUpdates.get(ctx.params.sessionId) ?? []);
        // Codex exposes the same mode through both ACP interfaces, but
        // set_config_option may confirm it without a current_mode_update.
        // A live load (or a workdir move) must not restore the older mode.
        const modes = session.response.modes;
        if (
          session.registrySlug === "codex-acp" &&
          ctx.params.configId === "mode" &&
          session.modeRevision === modeRevision &&
          modes
        ) {
          const confirmed = session.response.configOptions?.find((item) => item.id === "mode");
          const currentModeId = confirmed?.currentValue;
          if (
            typeof currentModeId === "string" &&
            modes.availableModes.some((m) => m.id === currentModeId)
          )
            session.response.modes = { ...modes, currentModeId };
        }
        return {
          ...response,
          configOptions: session.response.configOptions ?? response.configOptions,
        };
      } finally {
        if (session.activeConfig === token) session.activeConfig = null;
        touch(session);
      }
    })
    .onRequest(acp.methods.agent.session.setMode, async (ctx) => {
      const session = idleSession(ctx.params);
      if (!session.response.modes?.availableModes.some((mode) => mode.id === ctx.params.modeId)) {
        throw acp.RequestError.invalidParams(null, "mode is not offered by this session");
      }
      const token = Symbol("mode request");
      session.activeConfig = token;
      const revision = session.modeRevision;
      try {
        const response = await session.inner.agent.request(
          acp.methods.agent.session.setMode,
          ctx.params,
        );
        if (revision === session.modeRevision && session.response.modes) {
          session.response.modes = { ...session.response.modes, currentModeId: ctx.params.modeId };
        }
        await Promise.all(pendingUpdates.get(ctx.params.sessionId) ?? []);
        return response;
      } finally {
        if (session.activeConfig === token) session.activeConfig = null;
        touch(session);
      }
    })
    .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
      const session = sessions.get(ctx.params.sessionId);
      if (!session) {
        throw acp.RequestError.invalidParams(
          { sessionId: ctx.params.sessionId },
          `no active bridge session for ${ctx.params.sessionId}`,
        );
      }
      if (session.activePrompt || session.activeConfig) {
        throw acp.RequestError.invalidParams(
          { sessionId: ctx.params.sessionId, reason: "session_busy" },
          "bridge session still has an active prompt",
        );
      }
      const rawFileBinding = ctx.params._meta?.channelFiles;
      const fileBinding =
        rawFileBinding === undefined
          ? undefined
          : ChannelFilesPromptBindingSchema.safeParse(rawFileBinding);
      if (fileBinding && !fileBinding.success)
        throw acp.RequestError.invalidParams(null, "Invalid channel file prompt binding.");
      let finishFiles: ReturnType<typeof channelFiles.startPrompt>;
      try {
        finishFiles = channelFiles.startPrompt(ctx.params.sessionId, fileBinding?.data);
      } catch (error) {
        throw acp.RequestError.invalidParams(
          { code: error instanceof ChannelFilesError ? error.code : "FILE_UNAVAILABLE" },
          "Channel file transfer is not ready for this prompt.",
        );
      }
      const promptToken = Symbol("active prompt");
      session.activePrompt = promptToken;
      session.saved = true;
      touch(session);
      session.turnReaper = turnReaperFor(session);
      await session.turnReaper?.baseline();
      let answered = false;
      // Flush updates already emitted by the child before the terminal
      // response closes the Router's event stream. Never retry the prompt.
      try {
        const { channelFiles: _channelFiles, ...nativeMeta } = ctx.params._meta ?? {};
        const result = await session.inner.agent.request(acp.methods.agent.session.prompt, {
          ...ctx.params,
          _meta: nativeMeta,
        });
        answered = true;
        await Promise.all(pendingUpdates.get(ctx.params.sessionId) ?? []);
        return result;
      } catch (error) {
        // An answer from the agent ends the turn for certain; a lost process does not.
        if (!(error instanceof acp.RequestError) || session.inner.signal.aborted) throw error;
        await Promise.all(pendingUpdates.get(ctx.params.sessionId) ?? []);
        // Every later message would get the same answer; the next load starts the agent again.
        if (agentEnded(error)) {
          log(`${session.registrySlug} itself ended; its process starts again with the next load`);
          if (sessions.get(ctx.params.sessionId) === session) sessions.delete(ctx.params.sessionId);
          void closeSession(session).catch((cause) =>
            log(`failed to end the ${session.registrySlug} process: ${String(cause)}`),
          );
        }
        throw new acp.RequestError(error.code, error.message, {
          ...(error.data && typeof error.data === "object" ? error.data : {}),
          ...agentTurnFailureData(classifyAgentTurnFailure(error)),
        });
      } finally {
        // The child, rather than the outer socket, owns this lock. Closing
        // an outer request cannot permit another turn while it still runs.
        if (session.activePrompt === promptToken) session.activePrompt = null;
        touch(session);
        finishFiles(answered ? "answered" : "rejected");
        // Kept for a cancel that lands right as the prompt ends; replaced by the next prompt.
      }
    })
    .onNotification(acp.methods.agent.session.cancel, (ctx) => {
      const session = sessions.get(ctx.params.sessionId);
      if (!session) return; // nothing in flight for this id — accept-and-ignore, same posture as before task #8
      touch(session);
      const prompt = session.activePrompt;
      void session.inner.agent
        .notify(acp.methods.agent.session.cancel, ctx.params)
        .catch((error) => {
          log(`failed to relay session/cancel to ${session.registrySlug}: ${String(error)}`);
        });
      void stopTurnCommands(session, prompt).catch((error) => {
        log(`strict stop failed for ${session.registrySlug}: ${String(error)}`);
      });
    })
    .onRequest(acp.methods.agent.session.close, async (ctx) => {
      // The Router is done with this conversation. Idempotent: an unknown or
      // already-ended session is already closed. Per ACP, work in flight is
      // cancelled first; ending the process then frees everything it held.
      const session = sessions.get(ctx.params.sessionId);
      if (!session) return {};
      if (session.activePrompt) {
        await session.inner.agent
          .notify(acp.methods.agent.session.cancel, { sessionId: ctx.params.sessionId })
          .catch(() => undefined);
      }
      await endSession(ctx.params.sessionId, session, "closed by the Router");
      return {};
    });

  async function disposeAllSessions(): Promise<void> {
    disposed = true;
    if (idleSweep) clearInterval(idleSweep);
    idleSweep = null;
    const live = [...sessions.values()];
    sessions.clear();
    await Promise.all(live.map(async (session) => closeSession(session)));
    await channelFiles.close();
  }

  async function closeAllSessions(): Promise<number> {
    const live = [...sessions];
    await Promise.all(
      live.map(([sessionId, session]) =>
        endSession(sessionId, session, "this machine's access ended"),
      ),
    );
    return live.length;
  }

  return {
    app,
    disposeAllSessions,
    closeAllSessions,
    liveSessionCount: () => sessions.size,
  };
}
