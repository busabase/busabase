import { type BridgeInitializeMeta, parseBridgeInitializeMeta } from "@acprouter/contract";
import * as acp from "@agentclientprotocol/sdk";
import { and, eq } from "drizzle-orm";
import type { Database } from "../../../db";
import { acprouterAgentSessions } from "../schema/agent-sessions";
import type { AgentStatus } from "../schema/agents";
import { acprouterAgents } from "../schema/agents";
import { type OpenWebSocketLike, streamFromWebSocket } from "./acp-ws-stream";
import { markAgentsDisconnected, upsertBridgedAgent } from "./agents-logic";
import {
  bufferMachineSessionUpdate,
  getMachineBridge,
  isMachineSessionBound,
  registerMachineBridge,
  unregisterMachineBridge,
} from "./machine-bridge-registry";
import {
  getMachineOwnerId,
  recordMachineDisconnect,
  recordMachineHandshake,
  verifyMachineBridgeCredential,
} from "./machines-logic";
import { displayNameForRegistrySlug } from "./registry-sync";
import {
  requestConsumerSessionPermission,
  requestSessionElicitation,
} from "./session-elicitation-relay";
import {
  DEFAULT_PERMISSION_TIMEOUT_MS,
  emitSessionUpdate,
  recordConsumerPermissionOutcome,
  recordConsumerPermissionRequest,
  requestSessionPermission,
} from "./session-relay-registry";
import { type KeepaliveWebSocketLike, startWebSocketKeepalive } from "./ws-keepalive";

/**
 * WS close codes this endpoint uses, in the 4000-4999 application-defined
 * range reserved by RFC 6455 §7.4.2 — mirrors `chrome-acp`'s `4001` for a
 * rejected token (spec §5.5a) rather than inventing a new scheme.
 */
export const MACHINE_BRIDGE_CLOSE_CODE = {
  missingMachineId: 4000,
  unknownMachine: 4001,
  initializeFailed: 4002,
  invalidCredential: 4003,
} as const;

const INITIALIZE_TIMEOUT_MS = 10_000;

/**
 * How the caller (the route handler) found the bridge credential, if any —
 * computed synchronously from the request, since only the route sees both
 * the `Authorization` header and the query string at once. `"header"` is
 * the only acceptable presentation (Task 5.1: "never a query parameter").
 * `"none"` is valid too — it's what every `enrolledVia: "legacy"` machine
 * sends, and `verifyMachineBridgeCredential` itself skips the check
 * entirely for those, regardless of this value.
 */
export type PresentedBridgeCredential =
  | { presentation: "none" }
  | { presentation: "header"; value: string }
  | { presentation: "query_param" };

/**
 * Accepts one machine's dial-out bridge socket and plays the ACP CLIENT role
 * on it (spec §5.4 — the machine plays ACP AGENT; direction of the WS
 * handshake is independent of ACP role, proven in `acp-ws-stream.ts` and its
 * integration test). Called from the Next.js route's `UPGRADE` handler.
 *
 * MUST be called SYNCHRONOUSLY by the caller, with no `await` beforehand:
 * `streamFromWebSocket` attaches the socket's `message` listener in this
 * same call, before this function returns. `ws`'s frame receiver starts
 * emitting `message` the instant the socket is handed to us, regardless of
 * whether a listener exists yet — an emitted event with no listener is
 * dropped, not queued. If the caller awaited anything (e.g. resolving `db`)
 * before calling this, the machine's first frame (`initialize`'s response,
 * since the Router sends the request) could be lost and the connection
 * would hang forever with no error on either side. This is the exact bug
 * this Router's own `/api/acp` route documents hitting and fixing, and the
 * reason `dbPromise` below is a Promise rather than an already-resolved
 * `Database` — the caller kicks off `getDb()` unawaited and hands us the
 * promise so wiring the stream never waits on it.
 *
 * `presentedCredential` (Task 5.1) defaults to `{presentation: "none"}` so
 * every existing call site (OSS's `apps/acprouter` route, left entirely
 * unmodified) keeps behaving exactly as before — the credential check this
 * adds is a no-op for any machine that doesn't require one.
 */
export function acceptMachineBridgeConnection(
  dbPromise: Promise<Database>,
  machineId: string | null,
  socket: OpenWebSocketLike & KeepaliveWebSocketLike,
  permissionTimeoutMs: number = DEFAULT_PERMISSION_TIMEOUT_MS,
  presentedCredential: PresentedBridgeCredential = { presentation: "none" },
  verifyLiveAuthorization: () => Promise<boolean> = async () => true,
): void {
  if (!machineId) {
    socket.close(MACHINE_BRIDGE_CLOSE_CODE.missingMachineId, "missing machineId query param");
    return;
  }

  const stream = streamFromWebSocket(socket);
  const getInteractionSession = async (sessionId: string) => {
    await authorizationReady;
    if (getMachineBridge(machineId)?.connection !== connection) return;
    const db = await dbPromise;
    const [row] = await db
      .select({ consumerId: acprouterAgentSessions.consumerId })
      .from(acprouterAgentSessions)
      .innerJoin(acprouterAgents, eq(acprouterAgents.id, acprouterAgentSessions.agentId))
      .where(
        and(eq(acprouterAgentSessions.id, sessionId), eq(acprouterAgents.machineId, machineId)),
      )
      .limit(1);
    return row;
  };
  const connection = acp
    .client({ name: "acprouter" })
    .onNotification(acp.methods.client.session.update, (ctx) => {
      // task #11: routed to whichever browser tab is currently watching this
      // SESSION (not this machine — a machine can outlive many sessions), via
      // the in-memory relay registry. task #12: ALSO persisted regardless of
      // whether a browser is watching (`dbPromise`, not yet resolved `db` —
      // this handler is wired synchronously before `db` resolves, see this
      // function's own doc comment on that same constraint).
      const publish = () => emitSessionUpdate(dbPromise, ctx.params.sessionId, ctx.params.update);
      if (isMachineSessionBound(machineId, connection, ctx.params.sessionId)) publish();
      else
        bufferMachineSessionUpdate(
          machineId,
          connection,
          ctx.params.sessionId,
          Buffer.byteLength(JSON.stringify(ctx.params)),
          publish,
        );
    })
    .onRequest(acp.methods.client.session.requestPermission, async (ctx) => {
      const session = await getInteractionSession(ctx.params.sessionId);
      if (!session) return { outcome: { outcome: "cancelled" as const } };
      const consumerResponse = requestConsumerSessionPermission(ctx.params, { signal: ctx.signal });
      if (consumerResponse) {
        recordConsumerPermissionRequest(dbPromise, ctx.params);
        const response = await consumerResponse.catch(() => ({
          outcome: { outcome: "cancelled" as const },
        }));
        if (!(await getInteractionSession(ctx.params.sessionId)))
          return { outcome: { outcome: "cancelled" as const } };
        recordConsumerPermissionOutcome(dbPromise, ctx.params.sessionId, response);
        return response;
      }
      // A child can keep working across a bridge reconnect. Once the prompt's
      // consumer is gone, its approval cannot be answered on the dashboard.
      // Waiting there would block session/load for the full permission timeout.
      if (session.consumerId !== null) return { outcome: { outcome: "cancelled" as const } };
      // task #11: replaces the old "auto-answer allow" placeholder — the
      // exact failure mode spec §3 calls "silent auto-approval" by name.
      // Routes the real options ACP offered to whichever browser tab is
      // watching this session (rendered as inline Allow/Deny-shaped cards),
      // and — regardless of whether anyone is watching — enforces the
      // 5-minute timeout (chrome-acp's reference number, spec §5.5a) so a
      // permission request nobody answers resolves `cancelled` rather than
      // hanging the spawned agent process forever. On that timeout, also
      // best-effort notifies `session/cancel` to the CLI so the agent's turn
      // actually stops instead of continuing unsupervised after one tool
      // call was silently denied out from under it.
      return requestSessionPermission(
        dbPromise,
        ctx.params.sessionId,
        ctx.params.toolCall,
        ctx.params.options,
        {
          timeoutMs: permissionTimeoutMs,
          onTimeout: () => {
            void connection.agent
              .notify(acp.methods.agent.session.cancel, { sessionId: ctx.params.sessionId })
              .catch(() => undefined);
          },
        },
      ).then((outcome) => ({ outcome }));
    })
    .onRequest("elicitation/create", async (ctx) => {
      if (
        !("sessionId" in ctx.params) ||
        typeof ctx.params.sessionId !== "string" ||
        !(await getInteractionSession(ctx.params.sessionId))
      )
        return { action: "decline" as const };
      const response = await requestSessionElicitation(ctx.params, { signal: ctx.signal });
      return (await getInteractionSession(ctx.params.sessionId))
        ? response
        : { action: "cancel" as const };
    })
    .connect(stream);

  const authorizationReady = trackMachineBridgeConnection(
    dbPromise,
    machineId,
    connection,
    socket,
    presentedCredential,
    verifyLiveAuthorization,
  );
  void authorizationReady.catch(() => connection.close(new Error("Bridge authorization failed")));
}

/**
 * Everything from here down is allowed to `await` — by the time this runs,
 * the stream returned by `streamFromWebSocket` is already buffering
 * incoming frames (a `ReadableStream` queues values from the moment its
 * controller exists, whether or not anything is reading from it yet), so
 * nothing sent by the machine while this function is still resolving `db`
 * or looking up the machine's owner is lost.
 */
async function trackMachineBridgeConnection(
  dbPromise: Promise<Database>,
  machineId: string,
  connection: acp.ClientConnection,
  socket: OpenWebSocketLike & KeepaliveWebSocketLike,
  presentedCredential: PresentedBridgeCredential,
  verifyLiveAuthorization: () => Promise<boolean>,
): Promise<void> {
  const db = await dbPromise;

  const ownerId = await getMachineOwnerId(db, machineId);
  if (ownerId === undefined) {
    // Close the SOCKET first, with our chosen code/reason, THEN tear down
    // the ACP connection object. `connection.close()` cancels the adapter's
    // `ReadableStream` reader synchronously, which calls `socket.close()`
    // with NO arguments (see `acp-ws-stream.ts`'s `cancel` handler) — a
    // WebSocket's close code is fixed by whichever `close()` call reaches it
    // first, so doing this in the other order would silently discard our
    // close code/reason in favor of an empty 1005 "no status" close. Found
    // by an actual close-code assertion failing in the integration test,
    // not by reading the SDK source in advance.
    socket.close(MACHINE_BRIDGE_CLOSE_CODE.unknownMachine, "unknown machineId");
    connection.close(new Error(`unknown machine: ${machineId}`));
    return;
  }

  // Task 5.1: a credential presented as a QUERY PARAMETER is rejected
  // outright, before even checking whether it would otherwise have been
  // valid — the route is the only thing that can tell presentation apart
  // from validity, and it already made that determination synchronously
  // from the request; this is just honoring it. A `"none"`/`"header"`
  // presentation falls through to the real check below, which itself is a
  // no-op for `enrolledVia: "legacy"` machines regardless of what (if
  // anything) was presented.
  const credentialCheck =
    presentedCredential.presentation === "query_param"
      ? ({ ok: false, reason: "invalid_credential" } as const)
      : await verifyMachineBridgeCredential(
          db,
          machineId,
          presentedCredential.presentation === "header" ? presentedCredential.value : null,
        );
  if (!credentialCheck.ok) {
    socket.close(MACHINE_BRIDGE_CLOSE_CODE.invalidCredential, credentialCheck.reason);
    connection.close(new Error(`bridge credential rejected: ${credentialCheck.reason}`));
    return;
  }
  if (!(await verifyLiveAuthorization().catch(() => false))) {
    socket.close(MACHINE_BRIDGE_CLOSE_CODE.invalidCredential, "Enrollment authorization ended");
    connection.close(new Error("Enrollment authorization ended"));
    return;
  }

  const timeoutController = new AbortController();
  const timeout = setTimeout(() => timeoutController.abort(), INITIALIZE_TIMEOUT_MS);
  let initializeResult: acp.InitializeResponse;
  try {
    initializeResult = await connection.agent.request(
      acp.methods.agent.initialize,
      {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { elicitation: { form: {}, url: {} } },
      },
      { cancellationSignal: timeoutController.signal },
    );
  } catch (error) {
    // Same ordering requirement as the unknownMachine branch above.
    socket.close(MACHINE_BRIDGE_CLOSE_CODE.initializeFailed, "acp initialize failed");
    connection.close(error);
    return;
  } finally {
    clearTimeout(timeout);
  }

  // Publish the machine and its reported agent together. If the DB cannot
  // record them, close this socket so the bridge retries the handshake.
  const handshake = await db.transaction(async (tx) => {
    const txDb = tx as unknown as Database;
    const stamp = await recordMachineHandshake(txDb, machineId);
    if (!stamp) throw new Error("Machine disappeared during initialization.");
    await reportBridgedAgentFromInitialize(txDb, machineId, ownerId, initializeResult);
    if (connection.signal.aborted) throw new Error("Bridge closed during initialization.");
    return stamp;
  });
  registerMachineBridge(machineId, connection);

  // task #11, acceptance criterion 4 — a sustained-output prompt is the
  // first thing this Router does that can leave the socket quiet for a
  // while between `session/update`s; started only once the handshake is
  // real (no point pinging a connection that hasn't proven itself yet), and
  // stopped in `connection.closed`'s cleanup below so it doesn't outlive
  // the socket.
  const stopKeepalive = startWebSocketKeepalive(socket);

  connection.closed
    .catch(() => undefined)
    .finally(() => {
      stopKeepalive();
      // A machine that redials before its old socket is noticed dead has a
      // newer bridge registered by now. That bridge owns the machine's state:
      // the stale socket closing must not mark a live machine offline.
      // A line that was retired without a newer one here is settled below, by its handshake.
      const current = getMachineBridge(machineId)?.connection;
      const superseded = current !== undefined && current !== connection;
      unregisterMachineBridge(machineId, connection);
      if (superseded) return;
      // A newer handshake can commit after this check, including on another
      // Router. Keep the machine row locked until the agent write is done.
      void db
        .transaction(async (tx) => {
          const txDb = tx as unknown as Database;
          if (await recordMachineDisconnect(txDb, machineId, handshake))
            await markAgentsDisconnected(txDb, machineId);
        })
        .catch((error) => {
          console.error(
            `[acprouter] failed to record disconnect for machine=${machineId}: ${String(error)}`,
          );
        });
    });
}

/**
 * Reads task #10's new `_meta` channel off a machine's `initialize`
 * response and upserts its `bridged` agent row. A `_meta` that doesn't parse
 * (see `parseBridgeInitializeMeta`'s contract) or carries no `registrySlug`
 * (a machine enrolled with no intended agent) means literally nothing to
 * report yet — not an error, and not a reason to leave a stale row behind
 * either, since there is no stale row until the first successful report.
 *
 * `ownerId` is the caller's already-resolved machine owner (see
 * `getMachineOwnerId` at the one call site) — this function never calls
 * `resolveOwnerId()` itself, since it runs from the bridge WS connection,
 * which has no session/actor context of its own.
 */
async function reportBridgedAgentFromInitialize(
  db: Database,
  machineId: string,
  ownerId: string,
  initializeResult: acp.InitializeResponse,
): Promise<void> {
  const meta = parseBridgeInitializeMeta(initializeResult._meta);
  if (!meta || !meta.registrySlug) return;

  await upsertBridgedAgent(db, {
    ownerId,
    machineId,
    registrySlug: meta.registrySlug,
    label: displayNameForRegistrySlug(meta.registrySlug),
    cwd: meta.cwd,
    detectedVersion: meta.detectedVersion,
    status: mapAuthStateToAgentStatus(meta.authState),
    statusDetail: meta.authDetail,
  });
}

/**
 * Maps the CLI's connect-time auth probe (task #9, `AuthStatus["state"]`)
 * onto this table's `AgentStatus`. A completed ACP `initialize` handshake
 * plus `"ok"` (or no probe at all — e.g. no `intendedAgentSlug` to probe)
 * both mean the agent is usable right now, so both map to `"connected"`.
 * `"sign_in_needed"` MUST read as `auth_required` (acceptance criterion 10:
 * "sign-in needed", never "failed"), and `"probe_failed"` is kept distinct
 * as a real `error` rather than folded into either of the other two. The
 * socket-close → `"disconnected"` transition is handled separately, by
 * `markAgentsDisconnected` above — this function only ever runs while the
 * connection is live.
 */
function mapAuthStateToAgentStatus(authState: BridgeInitializeMeta["authState"]): AgentStatus {
  switch (authState) {
    case "sign_in_needed":
      return "auth_required";
    case "probe_failed":
      return "error";
    case "ok":
    case null:
      return "connected";
    default:
      return authState satisfies never;
  }
}
