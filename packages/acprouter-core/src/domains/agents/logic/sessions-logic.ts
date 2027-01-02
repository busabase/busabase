import { buildPromptContent } from "@acp-ui/core/prompt";
import {
  type AgentSessionStreamEventVO,
  type AgentTurnFailure,
  type AnswerAgentSessionPermissionOutput,
  agentTurnFailureData,
  type ChannelFilesPromptBinding,
  classifyAgentTurnFailure,
  FIRST_DOWNLOAD_WAIT_META_KEY,
  HOST_ACCESS_META_KEY,
  HOST_WORKDIR_META_KEY,
  isSessionBusyError,
  type PromptAgentSessionInput,
  parseBridgeSessionMeta,
  readAgentTurnFailure,
  readHostAccessMeta,
  readHostWorkdirMeta,
  SESSION_BUSY_DATA,
} from "@acprouter/contract";
import * as acp from "@agentclientprotocol/sdk";
import { ORPCError } from "@orpc/server";
import { and, eq, isNull } from "drizzle-orm";
import type WebSocket from "ws";
import { resolveOwnerId } from "../../../context";
import type { Database } from "../../../db";
import { acprouterAgentSessions } from "../schema/agent-sessions";
import type { AgentPO } from "../schema/agents";
import { acprouterAgents } from "../schema/agents";
import { isRequestError } from "./acp-request-error";
import { streamFromWebSocket } from "./acp-ws-stream";
import { getAgentById } from "./agents-logic";
import { validateConsumerPrompt } from "./consumer-prompt-content";
import { withDashboardFiles } from "./dashboard-files";
import {
  beginMachineSessionCreation,
  countMachinePrompt,
  getMachineBridge,
  rememberMachineSession,
} from "./machine-bridge-registry";
import { resolveRemoteAcpBearerToken } from "./remote-agent-credential";
import {
  dialRemoteAcpSocket,
  getAgentCredentialById,
  performAcpInitializeHandshake,
} from "./remote-agents-logic";
import {
  closeRemoteSessionConnection,
  getRemoteSessionConnection,
  registerRemoteSessionConnection,
} from "./remote-session-registry";
import {
  forgetSessionCapabilities,
  getSessionCapabilities,
  rememberSessionCapabilities,
} from "./session-capabilities-registry";
import {
  getSessionChannelFiles,
  rememberSessionChannelFiles,
} from "./session-channel-files-registry";
import {
  collectSessionConfigurationUpdates,
  getSessionConfiguration,
  getSessionConfigurationRevisions,
  rememberSessionConfiguration,
} from "./session-config-registry";
import { requestSessionElicitation } from "./session-elicitation-relay";
import { maybeSweepAgentSessionEvents } from "./session-events-logic";
import {
  answerSessionPermission,
  DEFAULT_PERMISSION_TIMEOUT_MS,
  emitSessionTerminal,
  emitSessionUpdate,
  flushSessionEvents,
  requestSessionPermission,
  stopWatchingSession,
  suppressSessionHistoryReplay,
  toStreamEventVO,
  watchSession,
} from "./session-relay-registry";
import { getSessionAgentId, markSessionActive, markSessionEnded } from "./session-status-logic";

/**
 * What both `bridged` and `remote-acp` agents boil down to, from
 * `sessions-logic.ts`'s point of view: an `agent` row plus a live
 * `acp.ClientConnection` to send `session/*` requests on. The TWO kinds
 * differ only in how that connection is obtained and how long it lives —
 * everything below this abstraction (the actual `session/new`/`prompt`/
 * `cancel` calls, the relay wiring) is unmodified from task #11.
 */
interface ResolvedAgentConnection {
  agent: AgentPO;
  connection: acp.ClientConnection;
}

type GlobalWithSessionOperations = typeof globalThis & {
  __acprouterSessionOperations?: Map<string, "prompt" | "load" | "config">;
  __acprouterCancelledOperations?: Set<string>;
};

function getCancelledOperations(): Set<string> {
  const g = globalThis as GlobalWithSessionOperations;
  g.__acprouterCancelledOperations ??= new Set();
  return g.__acprouterCancelledOperations;
}

/** Loading must not suppress updates from an in-flight turn or replace its watcher. */
function getSessionOperations(): Map<string, "prompt" | "load" | "config"> {
  const g = globalThis as GlobalWithSessionOperations;
  g.__acprouterSessionOperations ??= new Map();
  return g.__acprouterSessionOperations;
}

function beginSessionOperation(
  sessionId: string,
  operation: "prompt" | "load" | "config",
): () => void {
  const operations = getSessionOperations();
  if (operations.has(sessionId)) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "This session is busy. Wait for its current turn or restore to finish and retry.",
      data: SESSION_BUSY_DATA,
    });
  }
  operations.set(sessionId, operation);
  return () => {
    getCancelledOperations().delete(sessionId);
    operations.delete(sessionId);
  };
}

async function requireOwnedSession(
  db: Database,
  input: { agentId: string; sessionId: string },
  allowEnded = false,
  dashboardOnly = false,
): Promise<AgentPO> {
  const agent = await getAgentById(db, input.agentId);
  const [session] = await db
    .select({
      agentId: acprouterAgentSessions.agentId,
      status: acprouterAgentSessions.status,
      consumerId: acprouterAgentSessions.consumerId,
    })
    .from(acprouterAgentSessions)
    .where(eq(acprouterAgentSessions.id, input.sessionId))
    .limit(1);
  if (
    !agent ||
    !session ||
    session.agentId !== agent.id ||
    (dashboardOnly && session.consumerId != null) ||
    (!allowEnded && session.status === "ended")
  ) {
    throw new ORPCError("NOT_FOUND", { message: "Session is unavailable for this agent." });
  }
  return agent;
}

/**
 * Resolves the connection to send a `session/new` on. `bridged` reuses the
 * machine's already-connected persistent bridge from
 * `machine-bridge-registry.ts` (unchanged since task #11 — one connection
 * serves every session on that machine). `remote-acp` (task #13) DIALS A
 * FRESH connection here, one per prompt-box conversation: Buda is one
 * stable, always-reachable server with none of a bridged machine's
 * NAT/sleep/reconnect problem (spec §11 point 6), so there is nothing for a
 * persistent-connection registry to buy here that a per-session dial
 * doesn't already give for free — see `remote-session-registry.ts`'s module
 * doc comment for the fuller reasoning.
 *
 * Returns two callbacks instead of eagerly registering anything, because
 * the `remote-acp` connection isn't findable by anything until
 * `session/new` actually returns a real `sessionId` — `startAgentSession`
 * calls exactly one of the two once it knows the outcome:
 *  - `onSessionCreated(sessionId)`: registers the connection in
 *    `remote-session-registry.ts` so `promptAgentSession`/`endAgentSession`
 *    (called later, in SEPARATE oRPC round trips) can find it again. No-op
 *    for `bridged` — nothing new to register; the bridge was already found.
 *  - `onSessionCreateFailed(error)`: tears down the connection this
 *    function just dialled, since nothing else will ever close a connection
 *    that never got a `sessionId` to be registered under. No-op for
 *    `bridged` — that connection is `machine-bridge-registry.ts`'s shared,
 *    persistent entry and must NEVER be torn down over one failed session.
 */
async function resolveConnectionForNewSession(
  db: Database,
  agentId: string,
): Promise<
  ResolvedAgentConnection & {
    onSessionCreated: (response: acp.NewSessionResponse) => void;
    onSessionCreateFailed: (error: unknown) => void;
  }
> {
  const agent = await getAgentById(db, agentId);
  if (!agent) {
    throw new ORPCError("NOT_FOUND", { message: `No agent registered with id "${agentId}".` });
  }

  if (agent.kind === "remote-acp") {
    const { connection, socket, initializeResult } = await dialRemoteAcpConnectionForSession(
      db,
      agent,
    );
    return {
      agent,
      connection,
      onSessionCreated: (response) => {
        registerRemoteSessionConnection(response.sessionId, connection, socket, response);
        rememberSessionCapabilities(
          response.sessionId,
          initializeResult.agentCapabilities?.promptCapabilities ?? null,
        );
      },
      onSessionCreateFailed: (error) => {
        connection.close(error);
        socket.close();
      },
    };
  }

  if (!agent.machineId) {
    throw new ORPCError("NOT_IMPLEMENTED", {
      message: `"${agent.label}" is a ${agent.kind} agent — the prompt box only drives bridged and remote-acp agents right now.`,
    });
  }
  if (!agent.registrySlug) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: `"${agent.label}" has no registry slug on record — cannot start a session.`,
    });
  }
  const bridge = getMachineBridge(agent.machineId);
  if (!bridge) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: `"${agent.label}"'s machine has no live connection right now. Make sure the bridge is running and try again.`,
    });
  }
  return {
    agent,
    connection: bridge.connection,
    onSessionCreated: () => undefined,
    onSessionCreateFailed: () => undefined,
  };
}

/**
 * Resolves the connection for a session that ALREADY EXISTS — used by
 * `promptAgentSession`, `endAgentSession`. `bridged` looks up the same
 * persistent bridge every time (a session id carries no bridge-routing
 * information of its own; the agent's `machineId` does). `remote-acp` looks
 * up `remote-session-registry.ts` by `sessionId` directly — the only place
 * that per-session dial is ever findable again after `startAgentSession`
 * returned.
 */
async function resolveConnectionForExistingSession(
  db: Database,
  agentId: string,
  sessionId: string,
): Promise<ResolvedAgentConnection> {
  const agent = await getAgentById(db, agentId);
  if (!agent) {
    throw new ORPCError("NOT_FOUND", { message: `No agent registered with id "${agentId}".` });
  }

  if (agent.kind === "remote-acp") {
    const entry = getRemoteSessionConnection(sessionId);
    if (!entry) {
      throw new ORPCError("PRECONDITION_FAILED", {
        message: `"${agent.label}" has no live connection for session "${sessionId}" — it may have already ended.`,
      });
    }
    return { agent, connection: entry.connection };
  }

  if (!agent.machineId) {
    throw new ORPCError("NOT_IMPLEMENTED", {
      message: `"${agent.label}" is a ${agent.kind} agent — the prompt box only drives bridged and remote-acp agents right now.`,
    });
  }
  const bridge = getMachineBridge(agent.machineId);
  if (!bridge) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: `"${agent.label}"'s machine has no live connection right now. Make sure the bridge is running and try again.`,
    });
  }
  rememberMachineSession(agent.machineId, bridge.connection, sessionId);
  return { agent, connection: bridge.connection };
}

/**
 * Dials a fresh outbound connection to a `remote-acp` agent's endpoint and
 * wires the SAME session-relay handlers `machine-bridge-connection.ts`
 * wires on its (inbound) connection: `session/update` → `emitSessionUpdate`,
 * `session/request_permission` → `requestSessionPermission`. Deliberately
 * NOT extracted into one shared "build a wired ACP client connection"
 * helper used by both this file and `machine-bridge-connection.ts` — the
 * two builders differ in exactly the parts that matter (this one has no
 * machine registry, no keepalive, no close-code scheme; that one has no
 * per-session dial) and factoring out just the identical middle
 * (`.onNotification(...).onRequest(...)`) would leave two call sites each
 * still doing their own dial/connect/initialize around a shared fragment
 * that's shorter than the two doc comments explaining why it's shared —
 * this repo's existing files lean toward NOT abstracting at that grain (see
 * e.g. `remote-agents-logic.ts`'s own doc comment on a similar call).
 *
 * Wires `session/request_permission` even though Buda — today's only
 * `remote-acp` backend — forces `yolo: true` and never sends it (spec
 * §5.5a/§11 point 6): this is a structural property of ANY `remote-acp`
 * agent, not a Buda-specific one, and the abstraction shouldn't special-case
 * away a real ACP method just because the one live backend never exercises
 * it. If it never fires, `requestSessionPermission`'s own 5-minute timeout
 * still bounds it exactly like the bridged path.
 */
async function dialRemoteAcpConnectionForSession(
  db: Database,
  agent: AgentPO,
): Promise<{
  connection: acp.ClientConnection;
  socket: WebSocket;
  initializeResult: acp.InitializeResponse;
}> {
  if (!agent.endpoint || !agent.credentialId) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: `"${agent.label}" has no endpoint/credential on record — cannot start a session.`,
    });
  }
  const credential = await getAgentCredentialById(db, agent.credentialId);
  // `getAgentCredentialById` looks up by credential id alone — re-check it
  // actually belongs to THIS agent before using it as a bearer token. A
  // stale/mismatched `agent.credentialId` (e.g. a reused id after a
  // reconnect, or a bug elsewhere writing the wrong id) must never let one
  // agent's session dial with a different agent's credential.
  if (!credential || credential.agentId !== agent.id) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: `"${agent.label}"'s stored credential is missing — reconnect it from the Agents page.`,
    });
  }
  // Decodes by the credential's own `kind` and, for `oauth` credentials
  // near/at `expiresAt`, refreshes against Buda first and persists the new
  // token set — never the raw envelope string (PUL-335: `encryptedPayload`
  // for an `oauth` row is JSON, not a bearer token).
  const bearerToken = await resolveRemoteAcpBearerToken(db, credential);

  const socket = await dialRemoteAcpSocket(agent.endpoint, bearerToken);
  const dbPromise = Promise.resolve(db);
  const connection: acp.ClientConnection = acp
    .client({ name: "acprouter" })
    .onNotification(acp.methods.client.session.update, (ctx) => {
      emitSessionUpdate(dbPromise, ctx.params.sessionId, ctx.params.update);
    })
    .onRequest(acp.methods.client.session.requestPermission, (ctx) =>
      requestSessionPermission(
        dbPromise,
        ctx.params.sessionId,
        ctx.params.toolCall,
        ctx.params.options,
        {
          timeoutMs: DEFAULT_PERMISSION_TIMEOUT_MS,
        },
      ).then((outcome) => ({ outcome })),
    )
    .onRequest("elicitation/create", async (ctx): Promise<acp.CreateElicitationResponse> => {
      if (!("sessionId" in ctx.params) || typeof ctx.params.sessionId !== "string")
        return { action: "decline" as const };
      const sessionId = ctx.params.sessionId;
      const ownsSession = async (): Promise<boolean> =>
        getRemoteSessionConnection(sessionId)?.connection === connection &&
        (await getSessionAgentId(db, sessionId)) === agent.id;
      if (!(await ownsSession())) return { action: "decline" as const };
      const response = await requestSessionElicitation(ctx.params, { signal: ctx.signal });
      return (await ownsSession()) ? response : { action: "cancel" as const };
    })
    .connect(streamFromWebSocket(socket));

  const initializeResult = await performAcpInitializeHandshake(connection, socket, agent.endpoint, {
    elicitation: { form: {}, url: {} },
  });
  return { connection, socket, initializeResult };
}

/** Shown in the dashboard. The agent's own message usually arrived as text already. */
const AGENT_TURN_FAILURE_REASONS: Record<AgentTurnFailure, string> = {
  sign_in: "The agent is not signed in. Sign in to it on the connected computer, then retry.",
  usage_limit: "The agent's account has reached its usage limit.",
  failed: "The agent stopped with an error. Run acprouter logs on that computer for details.",
};

interface BridgeStartOptions {
  hostWorkdir?: unknown;
  hostAccess?: unknown;
  firstDownloadWaitMs?: number;
}

/**
 * A consumer's hints for starting the agent (`HOST_WORKDIR_META_KEY`,
 * `HOST_ACCESS_META_KEY`, `FIRST_DOWNLOAD_WAIT_META_KEY`), forwarded only to a bridged machine: the
 * bridge decides whether and how to honour them. Remote ACP agents never
 * receive them.
 */
function bridgeStartMeta(agent: Pick<AgentPO, "kind">, options: BridgeStartOptions) {
  if (agent.kind !== "bridged") return {};
  const workdir = readHostWorkdirMeta({ [HOST_WORKDIR_META_KEY]: options.hostWorkdir });
  const access = readHostAccessMeta({ [HOST_ACCESS_META_KEY]: options.hostAccess });
  return {
    ...(workdir !== undefined ? { [HOST_WORKDIR_META_KEY]: workdir } : {}),
    ...(access !== undefined ? { [HOST_ACCESS_META_KEY]: access } : {}),
    ...(options.firstDownloadWaitMs !== undefined
      ? { [FIRST_DOWNLOAD_WAIT_META_KEY]: options.firstDownloadWaitMs }
      : {}),
  };
}

/**
 * A consumer gets the agent's own error, plus the reason it would not open the conversation, so
 * it can show its own words. A lost connection says nothing about the agent and is left alone.
 */
function withStartFailure(error: unknown, connection: acp.ClientConnection): unknown {
  if (!isRequestError(error) || connection.signal.aborted || isSessionBusyError(error))
    return error;
  const answered = classifyAgentTurnFailure(error);
  // Opening a conversation is what this code is for, but some agents also send it for a used-up
  // account, and say so in words.
  const failure =
    answered === "failed" && error.code === acp.RequestError.authRequired().code
      ? "sign_in"
      : answered;
  return new acp.RequestError(error.code, error.message, {
    ...(error.data && typeof error.data === "object" ? error.data : {}),
    ...agentTurnFailureData(failure),
  });
}

// The bridge can return arbitrary messages and data, including local paths or
// credentials. Only expose recovery instructions chosen here to the dashboard.
function dashboardBridgeStartError(
  machineId: string,
  connection: acp.ClientConnection,
  cause: unknown,
) {
  if (connection.signal.aborted || getMachineBridge(machineId)?.connection !== connection) {
    return new ORPCError("PRECONDITION_FAILED", {
      message:
        "The bridge disconnected while starting the session. Check acprouter logs on that computer and retry once it reconnects.",
      cause,
    });
  }
  if (!(cause instanceof acp.RequestError)) return cause;
  if (cause.code === acp.RequestError.authRequired().code) {
    return new ORPCError("PRECONDITION_FAILED", {
      message: "Sign in to the agent on the connected computer, then retry.",
      cause,
    });
  }
  const data = cause.data;
  if (
    data &&
    typeof data === "object" &&
    "reason" in data &&
    data.reason === "agent_spawn_failed"
  ) {
    return new ORPCError("PRECONDITION_FAILED", {
      message:
        "The bridge could not launch the agent. Check the working directory and executable on that computer. Run acprouter logs for details.",
      cause,
    });
  }
  return new ORPCError("BAD_GATEWAY", {
    message:
      "The agent could not start a session. Run acprouter logs on the connected computer for details.",
    cause,
  });
}

/**
 * One `session/new` per prompt-box conversation (spec §9 Phase 1 point 4) —
 * called once when the user opens the box, reused across every `prompt`
 * call in that conversation via `session/prompt`, exactly like a real ACP
 * client. `cwd` is a formality here: `bridge-agent.ts` (task #8) never reads
 * it, always using the machine's own locally-configured directory —
 * enforced there, not here, so this is not a second copy of that invariant.
 * For `remote-acp` (task #13), `agent.cwd` is always `null` and Buda ignores
 * `cwd` outright (spec §5.5a), so `agent.cwd ?? "/"` sending `"/"` is inert
 * rather than special-cased away — same "don't special-case what the
 * backend already ignores" posture the task brief asked for.
 *
 * Task #12: also inserts the durable `acprouter_agent_sessions` row
 * (`status: "active"`) and opportunistically runs the retention sweep.
 * Neither is allowed to break a real ACP session that DID get created —
 * both are best-effort, logged-not-thrown, same posture as
 * `machine-bridge-connection.ts`'s `reportBridgedAgentFromInitialize`.
 * A dedicated background scheduler/cron job was considered for the sweep and
 * rejected: standing up real, separate infrastructure (its own runtime
 * process) would be disproportionate to pull into a deliberately lean,
 * no-login, single-process, self-hostable OSS app (spec §8.1) for a sweep
 * this cheap, so the sweep rides on session starts — throttled to one
 * bounded pass per process every `OPPORTUNISTIC_SWEEP_INTERVAL_MS` so a burst
 * of new sessions never stacks sweeps. Hosts with their own scheduler (Buda)
 * switch it off with `setSessionEventSweepOnSessionStart(false)`.
 */
export async function startAgentSession(
  db: Database,
  agentId: string,
  options: { consumerId?: string } & BridgeStartOptions = {},
): Promise<acp.NewSessionResponse> {
  const resolved = await resolveConnectionForNewSession(db, agentId);
  const { agent, connection } = resolved;
  let finishSourceCreation: ReturnType<typeof beginMachineSessionCreation> | undefined;
  let response: acp.NewSessionResponse;
  try {
    if (agent.machineId)
      finishSourceCreation = beginMachineSessionCreation(agent.machineId, connection);
    response = await connection.agent.request(acp.methods.agent.session.new, {
      cwd: agent.cwd ?? "/",
      mcpServers: [],
      _meta: { registrySlug: agent.registrySlug, ...bridgeStartMeta(agent, options) },
    });
  } catch (error) {
    finishSourceCreation?.();
    resolved.onSessionCreateFailed(error);
    // External ACP consumers rely on the original protocol error codes.
    if (agent.machineId && !options.consumerId) {
      throw dashboardBridgeStartError(agent.machineId, connection, error);
    }
    throw withStartFailure(error, connection);
  }
  resolved.onSessionCreated(response);
  rememberSessionConfiguration(response.sessionId, response);

  // Registered BEFORE the lock+insert transaction below, not after: if
  // `removeAgent` wins the race (see that transaction's comment) and ends
  // this session, its post-commit cleanup
  // (`closeRemoteSessionConnection`/`forgetSessionCapabilities`) must find a
  // live entry to tear down. Registering only on our own success path would
  // leave that connection/capabilities entry orphaned in memory forever —
  // `removeAgent` only cleans up sessions it saw committed in its own
  // transaction, and never retries later.
  //
  // The ONLY point at which a bridged session's real agent capabilities are
  // knowable: the CLI spawns the agent inside this `session/new` and reports
  // its `initialize` result back on the response `_meta`. A CLI built before
  // that exists sends nothing, which parses to `null` and leaves the session
  // un-negotiated — the same send-everything behaviour it always had.
  rememberSessionCapabilities(
    response.sessionId,
    parseBridgeSessionMeta(response._meta)?.promptCapabilities ?? null,
  );
  rememberSessionChannelFiles(
    response.sessionId,
    connection,
    agent.kind === "bridged" ? parseBridgeSessionMeta(response._meta)?.channelFiles : undefined,
  );

  // Locks the agent row with `FOR UPDATE` inside the same transaction as the
  // session insert, rather than a plain re-read followed by a separate
  // insert — `removeAgent` takes the same row lock for its soft-delete, so
  // the two serialize: whichever commits first is what the other sees.
  // Without the shared lock, a `removeAgent` that commits in the window
  // between a plain re-read and this insert would already have run its
  // "end every live session for this agent" sweep, find no row for this
  // session yet (it hasn't been inserted), and never come back to end it —
  // leaving a live, usable session on an agent id the user already removed.
  // Same pattern as `consumer-api-keys-logic.ts`'s `mintConsumerApiKey`.
  let sourcePersisted = false;
  try {
    await db.transaction(async (tx) => {
      const [stillActive] = await tx
        .select({ id: acprouterAgents.id })
        .from(acprouterAgents)
        .where(
          and(
            eq(acprouterAgents.id, agent.id),
            eq(acprouterAgents.ownerId, resolveOwnerId()),
            isNull(acprouterAgents.deletedAt),
          ),
        )
        .for("update");
      if (!stillActive) {
        throw new ORPCError("NOT_FOUND", {
          message: `No agent registered with id "${agent.id}".`,
        });
      }
      // Inlined on `tx` directly rather than calling `insertActiveSession`
      // (which takes a plain `Database`) — drizzle's transaction client type
      // isn't structurally assignable to the `Database` union, same
      // constraint `remote-agent-credential.ts`'s own locked transaction
      // works around the identical way.
      await tx.insert(acprouterAgentSessions).values({
        id: response.sessionId,
        agentId: agent.id,
        consumerId: options.consumerId ?? null,
        status: "active",
      });
    });
    sourcePersisted = true;
  } catch (error) {
    finishSourceCreation?.();
    // A consumer session cannot be usable without its durable credential
    // binding. Return failure instead of granting an unbound remote handle.
    if (options.consumerId) {
      resolved.onSessionCreateFailed(error);
      forgetSessionCapabilities(response.sessionId);
      throw error;
    }
    if (error instanceof ORPCError && error.code === "NOT_FOUND") {
      resolved.onSessionCreateFailed(error);
      forgetSessionCapabilities(response.sessionId);
      throw error;
    }
    // A real persistence failure (not the ownership race above) — best
    // effort, same posture as `machine-bridge-connection.ts`'s
    // `reportBridgedAgentFromInitialize`: the real ACP session already
    // exists and must not be torn down over a logging-worthy but
    // non-fatal DB error.
    console.error(
      `[acprouter] failed to persist session row sessionId=${response.sessionId}: ${String(error)}`,
    );
  }
  finishSourceCreation?.(sourcePersisted ? response.sessionId : undefined);
  // Throttled, single-flight and bounded; off entirely where the host
  // schedules the sweep itself (Buda's scheduler tick).
  maybeSweepAgentSessionEvents(db);

  return response;
}

/** Attach the existing runtime; history is replayed separately by the consumer ACP handler. */
export async function loadAgentSession(
  db: Database,
  input: { agentId: string; sessionId: string } & BridgeStartOptions,
  replay?: () => Promise<void>,
): Promise<acp.LoadSessionResponse> {
  const agent = await requireOwnedSession(db, input);
  const finish = beginSessionOperation(input.sessionId, "load");
  async function complete(
    response: acp.LoadSessionResponse,
    connection: acp.ClientConnection,
  ): Promise<acp.LoadSessionResponse> {
    async function checkStillUsable(): Promise<void> {
      try {
        await requireOwnedSession(db, input);
        if (getCancelledOperations().has(input.sessionId)) {
          throw new ORPCError("PRECONDITION_FAILED", {
            message: "Session restore was cancelled. Reopen the saved session before continuing.",
          });
        }
      } catch (error) {
        // A cancel/removal can win while the actual session/load is awaiting
        // a spawned process. Cancel again now that the restored runtime exists.
        await connection.agent
          .notify(acp.methods.agent.session.cancel, { sessionId: input.sessionId })
          .catch(() => undefined);
        if (agent.kind === "remote-acp") closeRemoteSessionConnection(input.sessionId);
        throw error;
      }
    }
    await checkStillUsable();
    rememberSessionConfiguration(input.sessionId, response);
    await replay?.();
    await checkStillUsable();
    return response;
  }
  try {
    await flushSessionEvents(input.sessionId);
    if (agent.kind === "remote-acp") {
      const existing = getRemoteSessionConnection(input.sessionId);
      if (existing && existing.socket.readyState === 1) {
        return await complete(
          { ...existing.sessionResponse, ...getSessionConfiguration(input.sessionId) },
          existing.connection,
        );
      }
      if (existing) closeRemoteSessionConnection(input.sessionId);

      const { connection, socket, initializeResult } = await dialRemoteAcpConnectionForSession(
        db,
        agent,
      );
      const stopSuppression = suppressSessionHistoryReplay(input.sessionId);
      let response: acp.LoadSessionResponse;
      try {
        if (initializeResult.agentCapabilities?.loadSession !== true) {
          throw new ORPCError("NOT_IMPLEMENTED", {
            message: "This remote agent does not support reopening an existing ACP session.",
          });
        }
        response = await connection.agent.request(acp.methods.agent.session.load, {
          sessionId: input.sessionId,
          cwd: agent.cwd ?? "/",
          mcpServers: [],
        });
        registerRemoteSessionConnection(input.sessionId, connection, socket, response);
        rememberSessionCapabilities(
          input.sessionId,
          initializeResult.agentCapabilities?.promptCapabilities ?? null,
        );
      } catch (error) {
        connection.close(error);
        socket.close();
        throw error;
      } finally {
        stopSuppression();
      }
      return await complete(response, connection);
    }

    const { connection } = await resolveConnectionForExistingSession(
      db,
      input.agentId,
      input.sessionId,
    );
    const stopSuppression = suppressSessionHistoryReplay(input.sessionId);
    try {
      const response = await connection.agent.request(acp.methods.agent.session.load, {
        sessionId: input.sessionId,
        cwd: agent.cwd ?? "/",
        mcpServers: [],
        _meta: { registrySlug: agent.registrySlug, ...bridgeStartMeta(agent, input) },
      });
      rememberSessionCapabilities(
        input.sessionId,
        parseBridgeSessionMeta(response._meta)?.promptCapabilities ?? null,
      );
      rememberSessionChannelFiles(
        input.sessionId,
        connection,
        parseBridgeSessionMeta(response._meta)?.channelFiles,
      );
      return await complete(response, connection);
    } catch (error) {
      if (error instanceof acp.RequestError && error.code === -32601) {
        throw new ORPCError("NOT_IMPLEMENTED", {
          message:
            "This machine's ACPRouter bridge cannot reopen sessions. Update the CLI and reconnect it.",
        });
      }
      throw withStartFailure(error, connection);
    } finally {
      stopSuppression();
    }
  } finally {
    finish();
  }
}

/** Change only advertised runtime configuration; never translate it into approval answers. */
export async function setAgentSessionConfiguration(
  db: Database,
  input: { agentId: string; sessionId: string } & (
    | ({ kind: "config" } & acp.SetSessionConfigOptionRequest)
    | { kind: "mode"; modeId: string }
  ),
  onUpdate?: (update: acp.SessionUpdate) => Promise<void>,
): Promise<acp.SetSessionConfigOptionResponse | acp.SetSessionModeResponse> {
  // This reuses the existing safe restoration path (including replay suppression)
  // for a reconnected bridge or a remote socket lost since the last consumer.
  await loadAgentSession(db, input);
  const finish = beginSessionOperation(input.sessionId, "config");
  const observed = collectSessionConfigurationUpdates(input.sessionId);
  try {
    await requireOwnedSession(db, input);
    const { connection } = await resolveConnectionForExistingSession(
      db,
      input.agentId,
      input.sessionId,
    );
    const snapshot = getSessionConfiguration(input.sessionId);
    const revisions = getSessionConfigurationRevisions(input.sessionId);
    let response: acp.SetSessionConfigOptionResponse | acp.SetSessionModeResponse;
    try {
      if (input.kind === "config") {
        const option = snapshot?.configOptions?.find((entry) => entry.id === input.configId);
        const values =
          option?.type === "select"
            ? option.options.flatMap((entry) =>
                "value" in entry ? [entry.value] : entry.options.map((item) => item.value),
              )
            : [];
        if (
          !option ||
          (option.type === "boolean"
            ? typeof input.value !== "boolean"
            : typeof input.value !== "string" || !values.includes(input.value))
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Choose a value advertised by this session's configuration.",
          });
        }
        const configResponse = await connection.agent.request(
          acp.methods.agent.session.setConfigOption,
          {
            sessionId: input.sessionId,
            configId: input.configId,
            ...(typeof input.value === "boolean"
              ? { type: "boolean" as const, value: input.value }
              : { value: input.value }),
          },
        );
        if (getSessionConfigurationRevisions(input.sessionId).config === revisions.config) {
          rememberSessionConfiguration(input.sessionId, {
            ...getSessionConfiguration(input.sessionId),
            configOptions: configResponse.configOptions,
          });
        }
        response = {
          ...configResponse,
          configOptions:
            getSessionConfiguration(input.sessionId)?.configOptions ?? configResponse.configOptions,
        };
      } else {
        if (!snapshot?.modes?.availableModes.some((mode) => mode.id === input.modeId)) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Choose a mode advertised by this session.",
          });
        }
        response = await connection.agent.request(acp.methods.agent.session.setMode, {
          sessionId: input.sessionId,
          modeId: input.modeId,
        });
        if (getSessionConfigurationRevisions(input.sessionId).mode === revisions.mode) {
          rememberSessionConfiguration(input.sessionId, {
            ...getSessionConfiguration(input.sessionId),
            modes: { ...snapshot.modes, currentModeId: input.modeId },
          });
        }
      }
    } catch (error) {
      if (error instanceof acp.RequestError && error.code === -32601) {
        throw new ORPCError("NOT_IMPLEMENTED", {
          message:
            "This agent or ACPRouter bridge does not support changing this session setting. Update the runtime and bridge.",
        });
      }
      throw error;
    }
    await requireOwnedSession(db, input);
    return response;
  } finally {
    try {
      await flushSessionEvents(input.sessionId);
      for (const update of observed.updates) await onUpdate?.(update);
    } finally {
      observed.stop();
      finish();
    }
  }
}

type SessionPrompt = PromptAgentSessionInput & {
  /** Consumer ACP content is already ordered and has its own transfer lifecycle. */
  prompt?: readonly acp.ContentBlock[];
  channelFiles?: ChannelFilesPromptBinding;
};

/**
 * The streaming leg (task #11, acceptance criterion 1): sends a real
 * `session/prompt` to the machine's spawned agent through the live bridge
 * and, IN PARALLEL, yields whatever `session-relay-registry.ts` routes to
 * this specific session — `session/update` chunks, an inline permission
 * card, and finally a `turn_ended`/`session_ended` terminal event that ends
 * this generator.
 *
 * `watchSession` MUST be called before the prompt request is sent (both
 * happen synchronously in this tick) — an update notification that arrives
 * before a queue is attached is dropped, not buffered, so attaching late
 * would lose the start of the reply. The prompt request itself is
 * deliberately NOT awaited before the `for await` loop starts: it settles
 * (or rejects) independently, on its own promise chain, and its outcome is
 * what produces the terminal event that ends the loop.
 *
 * Task #13: `resolveConnectionForExistingSession` makes this function
 * itself transport-agnostic — it has no idea whether `connection` is a
 * shared bridged-machine connection or a per-session `remote-acp` dial, and
 * doesn't need to.
 */
export async function* promptAgentSession(
  db: Database,
  input: SessionPrompt,
): AsyncGenerator<AgentSessionStreamEventVO, void, void> {
  const dashboard = !input.prompt && !input.channelFiles;
  await requireOwnedSession(db, input, false, dashboard);
  const { agent, connection } = await resolveConnectionForExistingSession(
    db,
    input.agentId,
    input.sessionId,
  );

  const capability = getSessionChannelFiles(input.sessionId, connection);
  if ((input.channelFiles || (dashboard && input.receiveFiles)) && !capability)
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "CHANNEL_FILES_UNSUPPORTED: this native session has no current file bridge.",
    });

  // Reserve the session before staging. Keep it busy until both the native
  // request and the live export stream settle, including after a tab closes.
  const finish = beginSessionOperation(input.sessionId, "prompt");
  let pending: Promise<void> | undefined;
  const run = (prepared: SessionPrompt) =>
    dispatchPrompt(db, prepared, { agent, connection }, (request) => {
      pending = request;
    });
  try {
    if (
      dashboard &&
      capability &&
      (input.receiveFiles || input.attachments?.some((item) => item.kind === "file"))
    ) {
      yield* withDashboardFiles(db, input, capability, run);
    } else {
      yield* run(input);
    }
  } finally {
    if (pending) void pending.finally(finish);
    else finish();
  }
}

async function* dispatchPrompt(
  db: Database,
  input: SessionPrompt,
  { agent, connection }: ResolvedAgentConnection,
  track: (request: Promise<void>) => void,
): AsyncGenerator<AgentSessionStreamEventVO, void, void> {
  // Negotiated, never assumed: ACP makes `image`, `audio` and
  // `embeddedContext` opt-in capabilities an agent must advertise, so an
  // attachment can be valid and still be unsendable to THIS one.
  //
  // Two sources, most specific first. A `bridged` machine spawns a fresh
  // agent per session, so only the SESSION knows what it can take — the
  // agent row describes the machine's pinned agent, and the bridge's own
  // `initialize` advertises only what the CLI itself implements. A
  // `remote-acp` agent is one fixed endpoint, so its row is authoritative and
  // there is no per-session entry to find. `null` from both means "no
  // negotiation available" (an old CLI, most likely): send everything,
  // exactly as before, rather than withholding a user's attachment on the
  // strength of information we do not have.
  const promptCapabilities =
    getSessionCapabilities(input.sessionId) ??
    (agent.capabilities?.promptCapabilities as acp.PromptCapabilities | undefined) ??
    null;
  const { prompt, notes } = input.prompt
    ? { prompt: validateConsumerPrompt(input.prompt, promptCapabilities), notes: [] }
    : buildPromptContent(input.text, input.attachments, promptCapabilities);
  await requireOwnedSession(db, input);
  if (getCancelledOperations().has(input.sessionId)) {
    yield { type: "turn_ended", stopReason: "cancelled" };
    return;
  }

  // Best-effort, fire-and-forget (task #12): re-arms `"active"` for a
  // session that read `"idle"` after a previous turn. Never awaited — must
  // not delay the synchronous `watchSession` → prompt-request pairing below.
  void markSessionActive(db, input.sessionId).catch((error: unknown) => {
    console.error(
      `[acprouter] failed to mark session active sessionId=${input.sessionId}: ${String(error)}`,
    );
  });

  const events = watchSession(input.sessionId);

  const request = connection.agent
    .request(acp.methods.agent.session.prompt, {
      sessionId: input.sessionId,
      prompt,
      ...(input.channelFiles ? { _meta: { channelFiles: input.channelFiles } } : {}),
    })
    .then((response) => {
      emitSessionTerminal(Promise.resolve(db), input.sessionId, {
        type: "turn_ended",
        stopReason: response.stopReason,
      });
    })
    .catch((error: unknown) => {
      const agentFailure = readAgentTurnFailure(error);
      // Covers both a real ACP error response AND the connection dropping
      // mid-turn (`kill -9` on the machine, network blip) — `connection.agent
      // .request` rejects either way, and both are legitimately "the session
      // ended, here's why" from the browser's point of view (acceptance
      // criterion 12's "stated reason," not just criterion 12's timeout path).
      emitSessionTerminal(Promise.resolve(db), input.sessionId, {
        type: "session_ended",
        reason: agentFailure
          ? AGENT_TURN_FAILURE_REASONS[agentFailure]
          : input.channelFiles
            ? "The host could not complete the file transfer prompt."
            : `The prompt failed: ${error instanceof Error ? error.message : String(error)}`,
        ...(agentFailure ? { agentFailure } : {}),
      });
    });
  track(request);
  if (agent.machineId) countMachinePrompt(agent.machineId, connection, request);

  // After the request is in flight, so the `watchSession` → prompt-request
  // pairing above stays in one synchronous tick (a `yield` suspends this
  // generator until the consumer pulls, which before that pairing would
  // delay the request itself and lose the start of the reply).
  try {
    for (const note of notes) {
      yield { type: "note", text: note };
    }
    for await (const event of events) {
      yield toStreamEventVO(event);
    }
  } finally {
    // Runs whether the loop ended because the queue closed itself (terminal
    // event) OR because the browser disconnected mid-turn (generator
    // `return()`, e.g. the tab closed) — either way, nothing should still be
    // routing session/update chunks to a consumer that's gone.
    stopWatchingSession(input.sessionId);
    // A dashboard transfer owns the staged files until the native prompt settles.
    // Closing its iterator early must not delete inputs a tool is still reading.
    if (input.channelFiles && !input.prompt) await request;
    // Live chunks remain nonblocking; completion is the durable boundary
    // that a subsequent session/load (and a drained stream) can rely on.
    await flushSessionEvents(input.sessionId);
  }
}

/**
 * `sessionId` alone carries no tenant information — `session-relay-registry.ts`'s
 * `answerSessionPermission` is a purely in-memory lookup with no db/ownerId
 * concept at all, so without a check here any caller who guesses/observes
 * another tenant's live `sessionId` could answer THEIR pending permission
 * prompt. Resolves the session's owning agent (`getSessionAgentId`) and
 * confirms it's the caller's own (`getAgentById`, scoped to
 * `resolveOwnerId()`) before touching the relay — same non-leaking
 * `NOT_FOUND` posture as `session-events-logic.ts`'s `listSessionEvents` for
 * "no such session" vs. "belongs to another tenant". This db lookup is why
 * the function is now `async` (it used to return synchronously) — its oRPC
 * handler in `router.ts` already returns whatever this call evaluates to, so
 * no call-site change is needed: every other handler in that file already
 * returns a `Promise` from a non-`await`ed arrow body the same way.
 */
export async function answerAgentSessionPermission(
  db: Database,
  sessionId: string,
  optionId: string,
): Promise<AnswerAgentSessionPermissionOutput> {
  const agentId = await getSessionAgentId(db, sessionId);
  if (!agentId || !(await getAgentById(db, agentId))) {
    throw new ORPCError("NOT_FOUND", {
      message: `No session registered with id "${sessionId}".`,
    });
  }
  return { answered: answerSessionPermission(Promise.resolve(db), sessionId, optionId) };
}

/**
 * Best-effort `session/cancel` for a conversation nobody ever prompted —
 * found by real e2e verification of this task: `startAgentSession` always
 * spawns a real agent process, and without this, a sheet opened and closed
 * again (or React's dev-mode double effect invoke) leaves it running forever
 * with nothing that will ever send it a prompt or a cancel. Never throws —
 * this runs from a `useEffect` cleanup with no error UI to show, and a
 * machine that's already gone (bridge dropped) has nothing to notify anyway.
 *
 * Task #12: a successful cancel also marks the session row `"ended"` —
 * unconditionally, and never through `emitSessionTerminal` (see
 * `markSessionEnded`'s doc comment for why this is the ONE status
 * transition that always wins over whatever the in-flight turn resolves to
 * afterward).
 *
 * Task #13: for `remote-acp`, ALSO closes the per-session socket
 * (`closeRemoteSessionConnection`) — unlike a `bridged` machine's shared
 * bridge, which must outlive this one session, a `remote-acp` connection
 * belongs to exactly this session and would otherwise leak (spec's
 * per-session-not-persistent design for this kind — see
 * `remote-session-registry.ts`). Closing happens AFTER the best-effort
 * `session/cancel` notify, not before, so the notify has a live socket to
 * go out on.
 */
export async function endAgentSession(
  db: Database,
  input: { agentId: string; sessionId: string },
): Promise<{ ok: boolean }> {
  try {
    await requireOwnedSession(db, input, true);
    // Persist cancellation before waiting for transport. A load already in
    // flight must see it even when no runtime exists to receive cancel yet.
    await markSessionEnded(db, input.sessionId);
    const { agent, connection } = await resolveConnectionForExistingSession(
      db,
      input.agentId,
      input.sessionId,
    );
    await connection.agent.notify(acp.methods.agent.session.cancel, {
      sessionId: input.sessionId,
    });
    if (agent.kind === "remote-acp") {
      closeRemoteSessionConnection(input.sessionId);
    } else {
      // A machine bridge keeps one agent process per conversation; tell it this
      // one is over so the process ends now instead of after its idle timeout.
      // An older bridge without `session/close` answers "method not found".
      await closeBridgedSession(connection, input.sessionId);
    }
    // The process those capabilities described is gone; a long-lived Router
    // must not accumulate one entry per session it ever ran.
    forgetSessionCapabilities(input.sessionId);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

const BRIDGED_SESSION_CLOSE_TIMEOUT_MS = 5_000;

async function closeBridgedSession(
  connection: acp.ClientConnection,
  sessionId: string,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    connection.agent.request(acp.methods.agent.session.close, { sessionId }),
    new Promise((resolve) => {
      timer = setTimeout(resolve, BRIDGED_SESSION_CLOSE_TIMEOUT_MS);
      timer.unref?.();
    }),
  ])
    .catch(() => undefined)
    .finally(() => clearTimeout(timer));
}

/**
 * The stop button. Narrower than `endAgentSession`: notifies the same
 * `session/cancel`, but does not mark the session row `"ended"` and does not
 * close a `remote-acp` connection — the session stays open for another
 * prompt. The pending `promptAgentSession` request resolves on its own once
 * the agent responds, `stopReason: "cancelled"` included, so there is
 * nothing else this needs to do to unwind the in-flight turn.
 */
export async function cancelAgentTurn(
  db: Database,
  input: { agentId: string; sessionId: string },
): Promise<{ ok: boolean }> {
  try {
    await requireOwnedSession(db, input);
    const operation = getSessionOperations().get(input.sessionId);
    if (operation === "load" || operation === "prompt") {
      // A cancel during file preparation must also stop the later dispatch.
      getCancelledOperations().add(input.sessionId);
      if (operation === "load") return { ok: true };
    }
    const { connection } = await resolveConnectionForExistingSession(
      db,
      input.agentId,
      input.sessionId,
    );
    await connection.agent.notify(acp.methods.agent.session.cancel, {
      sessionId: input.sessionId,
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
