import "server-only";
import { randomBytes } from "node:crypto";
import type { Stream } from "@agentclientprotocol/sdk";
import { and, eq, isNull } from "drizzle-orm";
import { generateNanoID } from "openlib/nanoid";
import type WebSocket from "ws";
import type { Database } from "../../../db";
import { acprouterAgents } from "../schema/agents";
import { acprouterConsumerApiKeys } from "../schema/consumer-api-keys";
import { acprouterMachineBridgeCredentials, acprouterMachines } from "../schema/machines";
import { type OpenWebSocketLike, streamFromWebSocket } from "./acp-ws-stream";
import {
  type ConsumerAcpIdentity,
  createConsumerAcpAgentApp,
  resolveConsumerAcpAuth,
} from "./consumer-acp-connection";
import {
  type ConsumerAcpSocketLike,
  closeConsumerAcpConnection,
  registerConsumerAcpConnection,
  unregisterConsumerAcpConnection,
} from "./consumer-acp-registry";
import {
  type BufferedClientSocket,
  bufferClientSocket,
  type ClientSocketLike,
  COMPUTER_LINE_ENDED_CLOSE_CODE,
  createRedisEmbeddedAcpPipeBus,
  type EmbeddedAcpPipeBus,
  type EmbeddedAcpPipeTarget,
  ensureEmbeddedAcpPipeHost,
  openRemoteAcpPipe,
  publishEmbeddedAcpKeyRevoked,
  publishEmbeddedAcpMachineClosed,
  publishEmbeddedAcpMachineMoved,
} from "./embedded-acp-pipe";
import {
  acceptMachineBridgeConnection,
  type PresentedBridgeCredential,
} from "./machine-bridge-connection";
import { getMachineBridge, unregisterMachineBridge } from "./machine-bridge-registry";
import { generateRawBridgeCredential, hashToken } from "./machines-logic";
import { type KeepaliveWebSocketLike, startWebSocketKeepalive } from "./ws-keepalive";

/**
 * This core running INSIDE another product, for the computers that product's
 * own users connected: Buda (Buda Connector) and Busabase (`busabase-cli
 * daemon`). The product decides who may connect a computer and who may use it;
 * everything between the two sockets, across replicas, is here.
 *
 * Imported from `@acprouter/core/embedded-host`, never the package root: the
 * CLI imports the root, and this pulls in the Redis client.
 */
export interface EmbeddedAcpHostOptions {
  /** Prefix of this product's Redis channels, e.g. `buda:embedded-acp:`. Never change a live one: replicas of two releases talk to each other during a deploy. */
  channelPrefix: string;
  /**
   * For a product that keeps a conversation's connection open between messages: close it when
   * the computer's own line ends or is replaced, so the next message opens it again, on
   * whichever replica the computer came back to. The agent's processes on that computer are
   * gone by then anyway.
   */
  closeConsumersWithComputer?: boolean;
  /**
   * How long an agent's question ("may I run this?") waits for the person, 5 minutes by
   * default. Longer for a product whose people answer from a notification. Nobody answering is
   * never a yes.
   */
  answerWithinMs?: number;
  /** Tests only: replaces Redis. */
  bus?: EmbeddedAcpPipeBus;
}

export interface AcceptEmbeddedBridgeInput {
  machineId: string;
  client: WebSocket;
  /** What the computer presented; `{ presentation: "none" }` when the product authenticated it itself. */
  credential: PresentedBridgeCredential;
  /** Checked once more as the bridge comes up; false closes it. */
  isAllowed: () => Promise<boolean>;
}

export interface EmbeddedAcpHost {
  /** Serves a WebSocket that authenticates itself with a consumer key. Call in the upgrade tick. */
  acceptConsumer(db: Database, client: WebSocket, request: Request): void;
  /**
   * Opens a conversation channel from this very process, for a caller that
   * already knows which consumer key row it acts as: no socket, no address and
   * no secret. The core rechecks that row on every request, as it does for a
   * WebSocket consumer.
   */
  connectConsumer(db: Database, identity: ConsumerAcpIdentity): Stream;
  /** Serves a computer's bridge socket until it closes. */
  acceptBridge(db: Database, input: AcceptEmbeddedBridgeInput): Promise<void>;
  /** Closes the sockets of a revoked consumer key on every other replica. Best effort. */
  announceKeyRevoked(keyId: string): Promise<boolean>;
  /**
   * Closes the bridge of a computer that lost access, on whichever replica it
   * is: the computer stops what its agents were doing. It must already be
   * refused when it dials again.
   */
  closeMachine(machineId: string, reason: string): Promise<void>;
}

/**
 * Close code for "this computer may not host right now". The computer suspends
 * its bridge instead of redialing, and resumes once the product says so.
 */
export const EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE = 4003;

/** Close code for "this server is restarting": the computer dials again and reaches another one. */
export const EMBEDDED_BRIDGE_RESTARTING_CLOSE_CODE = 1012;

const WS_OPEN = 1;
/** Lets the error of a message that was under way reach the consumer first. */
const COMPUTER_LINE_ENDED_GRACE_MS = 250;
/** Upper bound on waiting for the cross-pod subscription before accepting a bridge anyway. */
const PIPE_HOST_READY_TIMEOUT_MS = 3_000;

interface ClosableSocket {
  close(code?: number, reason?: string): void;
  once(event: "close", listener: () => void): unknown;
}

type GlobalWithBridgeSockets = typeof globalThis & {
  __acprouterEmbeddedBridgeSockets?: Map<string, ClosableSocket>;
  __acprouterEmbeddedBridgesDraining?: boolean;
};

function bridgeSockets(): Map<string, ClosableSocket> {
  const g = globalThis as GlobalWithBridgeSockets;
  g.__acprouterEmbeddedBridgeSockets ??= new Map();
  return g.__acprouterEmbeddedBridgeSockets;
}

/** Remembers the socket behind a computer's bridge so a revoke can close it with a code. */
export function trackEmbeddedBridgeSocket(machineId: string, socket: ClosableSocket): void {
  const sockets = bridgeSockets();
  sockets.set(machineId, socket);
  socket.once("close", () => {
    if (sockets.get(machineId) === socket) sockets.delete(machineId);
  });
}

/** Closes this process's bridge for a computer that lost access. */
export function closeEmbeddedBridge(machineId: string, reason: string): void {
  // Socket first: tearing down the ACP connection closes the socket with no
  // code, and the first close() wins; the computer must see 4003.
  bridgeSockets().get(machineId)?.close(EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE, reason);
  getMachineBridge(machineId)?.connection.close(new Error(reason));
}

/**
 * Hands this process's computers over to the next one before it exits. A server that stops
 * waits for its open sockets, and a computer's stays open for weeks: without this it would
 * hang until it is killed. An idle computer goes at once; one whose agent is answering goes
 * when the answer is in, or after `waitForRepliesMs`.
 */
export async function drainEmbeddedBridges(waitForRepliesMs: number): Promise<void> {
  (globalThis as GlobalWithBridgeSockets).__acprouterEmbeddedBridgesDraining = true;
  const sockets = bridgeSockets();
  const deadline = Date.now() + waitForRepliesMs;
  for (;;) {
    const late = Date.now() >= deadline;
    for (const [machineId, socket] of sockets) {
      if (!late && (getMachineBridge(machineId)?.prompts ?? 0) > 0) continue;
      sockets.delete(machineId);
      socket.close(EMBEDDED_BRIDGE_RESTARTING_CLOSE_CODE, "The server is restarting");
    }
    if (!sockets.size) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * Idempotently ensures the machine row a product's own computer registers
 * under, for a product that authenticates the computer itself (`legacy`: this
 * core asks for no credential of its own).
 */
export async function ensureEmbeddedMachine(
  db: Database,
  input: { machineId: string; ownerId: string; label: string },
): Promise<void> {
  const [row] = await db
    .insert(acprouterMachines)
    .values({
      id: input.machineId,
      ownerId: input.ownerId,
      label: input.label,
      tunnelId: input.machineId,
      enrolledVia: "legacy",
      status: "offline",
    })
    .onConflictDoUpdate({ target: acprouterMachines.id, set: { label: input.label } })
    .returning();
  // A product's computer never changes owner; a mismatch means the row was not
  // created by it, so never adopt it.
  if (row?.ownerId !== input.ownerId) throw new Error("This computer belongs to another owner.");
}

/**
 * Enrolls a computer that proves itself to this core, for a product whose
 * computers hold no credential of its own. Returns the credential its bridge
 * must present as `Authorization: Bearer`, kept here as a digest only.
 * Enrolling the same machine again replaces the credential: the old one stops
 * working. The caller has checked who is asking and that the machine is theirs.
 */
export async function enrollEmbeddedMachine(
  db: Database,
  input: {
    machineId: string;
    ownerId: string;
    label: string;
    platform: string | null;
    cliVersion: string | null;
  },
): Promise<{ credential: string }> {
  const credential = generateRawBridgeCredential();
  const { machineId, ownerId, ...described } = input;
  await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(acprouterMachines)
      .values({
        ...described,
        id: machineId,
        ownerId,
        tunnelId: machineId,
        // What makes the core ask for a credential; there is no Router grant.
        enrolledVia: "oauth-enrollment",
        status: "offline",
      })
      .onConflictDoUpdate({ target: acprouterMachines.id, set: described })
      .returning();
    if (row?.ownerId !== ownerId) throw new Error("This computer belongs to another owner.");
    await tx
      .update(acprouterMachineBridgeCredentials)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(acprouterMachineBridgeCredentials.machineId, machineId),
          isNull(acprouterMachineBridgeCredentials.revokedAt),
        ),
      );
    await tx.insert(acprouterMachineBridgeCredentials).values({
      id: generateNanoID("mbc_"),
      machineId,
      credentialHash: hashToken(credential),
    });
  });
  return { credential };
}

/** The computer presenting this live credential, whichever it says it is. */
export async function findEmbeddedMachineByCredential(
  db: Database,
  credential: string,
): Promise<{ machineId: string; ownerId: string } | null> {
  const [row] = await db
    .select({ machineId: acprouterMachines.id, ownerId: acprouterMachines.ownerId })
    .from(acprouterMachineBridgeCredentials)
    .innerJoin(
      acprouterMachines,
      eq(acprouterMachines.id, acprouterMachineBridgeCredentials.machineId),
    )
    .where(
      and(
        eq(acprouterMachineBridgeCredentials.credentialHash, hashToken(credential)),
        isNull(acprouterMachineBridgeCredentials.revokedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Takes the credential back; pair with `closeMachine` for a bridge that is up. */
export async function revokeEmbeddedMachineCredentials(
  db: Database,
  machineId: string,
): Promise<void> {
  await db
    .update(acprouterMachineBridgeCredentials)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(acprouterMachineBridgeCredentials.machineId, machineId),
        isNull(acprouterMachineBridgeCredentials.revokedAt),
      ),
    );
}

/**
 * Re-derives a consumer identity from the database by key id, for a pipe opened
 * by another pod. Nothing in the open message is trusted beyond naming which
 * row to check.
 */
export async function verifyEmbeddedConsumerIdentity(
  db: Database,
  open: EmbeddedAcpPipeTarget,
): Promise<ConsumerAcpIdentity | null> {
  const [row] = await db
    .select({
      keyId: acprouterConsumerApiKeys.id,
      agentId: acprouterAgents.id,
      ownerId: acprouterAgents.ownerId,
    })
    .from(acprouterConsumerApiKeys)
    .innerJoin(acprouterAgents, eq(acprouterAgents.id, acprouterConsumerApiKeys.agentId))
    .where(
      and(
        eq(acprouterConsumerApiKeys.id, open.keyId),
        eq(acprouterConsumerApiKeys.agentId, open.agentId),
        isNull(acprouterConsumerApiKeys.revokedAt),
        eq(acprouterAgents.ownerId, open.ownerId),
        eq(acprouterAgents.machineId, open.machineId),
        isNull(acprouterAgents.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The machine an embedded core agent runs on. */
async function getAgentMachineId(db: Database, agentId: string): Promise<string | null> {
  const [row] = await db
    .select({ machineId: acprouterAgents.machineId })
    .from(acprouterAgents)
    .where(and(eq(acprouterAgents.id, agentId), isNull(acprouterAgents.deletedAt)))
    .limit(1);
  return row?.machineId ?? null;
}

/** Runs the core consumer ACP agent over `socket`. Wires listeners synchronously. */
function serveConsumer(
  db: Database,
  socket: OpenWebSocketLike,
  identityPromise: Promise<ConsumerAcpIdentity | null>,
  answerWithinMs: number | undefined,
  request?: Request,
): void {
  const app = createConsumerAcpAgentApp(Promise.resolve(db), identityPromise, request, undefined, {
    answerWithinMs,
  });
  app.connect(streamFromWebSocket(socket));
  let registered: string | null = null;
  void identityPromise.then((identity) => {
    if (!identity) return;
    registered = identity.keyId;
    registerConsumerAcpConnection(identity.keyId, identity.agentId, socket);
  });
  socket.on("close", () => {
    if (registered) unregisterConsumerAcpConnection(registered, socket);
  });
}

// Per process, like `machine-bridge-registry.ts`: a product can load this module once per route.
type GlobalWithLines = typeof globalThis & {
  __acprouterEmbeddedPodId?: string;
  __acprouterEmbeddedLineConsumers?: WeakMap<object, Set<() => void>>;
};

function podId(): string {
  const g = globalThis as GlobalWithLines;
  g.__acprouterEmbeddedPodId ??= randomBytes(8).toString("hex");
  return g.__acprouterEmbeddedPodId;
}

type MachineLine = NonNullable<ReturnType<typeof getMachineBridge>>["connection"];

/** What to close when a line ends, by line. */
function consumersOfLine(line: MachineLine): Set<() => void> {
  const g = globalThis as GlobalWithLines;
  g.__acprouterEmbeddedLineConsumers ??= new WeakMap();
  const known = g.__acprouterEmbeddedLineConsumers.get(line);
  if (known) return known;
  const consumers = new Set<() => void>();
  g.__acprouterEmbeddedLineConsumers.set(line, consumers);
  // Once per line, which can be up for weeks: a listener per conversation would pile up on it.
  const closeAll = () => {
    for (const close of consumers) close();
  };
  void line.closed.then(closeAll, closeAll);
  return consumers;
}

/** Closes `socket` once the line this process now has to the computer ends or is replaced. */
function closeWithComputer(
  machineId: string,
  socket: { close: ClientSocketLike["close"]; on(type: "close", listener: () => void): unknown },
): void {
  const line = getMachineBridge(machineId)?.connection;
  if (!line) return;
  const consumers = consumersOfLine(line);
  const close = () => {
    setTimeout(
      () => socket.close(COMPUTER_LINE_ENDED_CLOSE_CODE, "The computer disconnected"),
      COMPUTER_LINE_ENDED_GRACE_MS,
    ).unref?.();
  };
  consumers.add(close);
  socket.on("close", () => consumers.delete(close));
}

/**
 * Stops using the line this process has to a computer that is getting a new one. A laptop that
 * slept or changed networks leaves a line that looks alive until a keepalive fails; the
 * computer only dials again once that line is over for it.
 */
function retireLine(machineId: string): void {
  const line = getMachineBridge(machineId)?.connection;
  if (!line) return;
  unregisterMachineBridge(machineId, line);
  for (const close of consumersOfLine(line)) close();
}

type LocalSocket = ClientSocketLike & { readonly readyState: number };
type LocalSocketListener = (...args: unknown[]) => void;

/**
 * Two ends of one in-process socket: what one sends the other receives, in
 * order and in a later microtask, and closing either closes both.
 */
export function createLocalSocketPair(): [LocalSocket, LocalSocket] {
  const listeners = [
    new Map<string, LocalSocketListener[]>(),
    new Map<string, LocalSocketListener[]>(),
  ] as const;
  let open = true;
  const deliver = (side: 0 | 1, type: string, ...args: unknown[]) =>
    queueMicrotask(() => {
      for (const listener of listeners[side].get(type) ?? []) listener(...args);
    });
  const end = (side: 0 | 1): LocalSocket => {
    const on = (type: string, listener: LocalSocketListener) => {
      listeners[side].set(type, [...(listeners[side].get(type) ?? []), listener]);
      return undefined;
    };
    return {
      get readyState() {
        return open ? WS_OPEN : 3;
      },
      send(data) {
        if (open) deliver(side === 0 ? 1 : 0, "message", data);
      },
      close(code = 1000, reason = "") {
        if (!open) return;
        open = false;
        deliver(0, "close", code, reason);
        deliver(1, "close", code, reason);
      },
      on: on as ClientSocketLike["on"],
    };
  };
  return [end(0), end(1)];
}

export function createEmbeddedAcpHost(options: EmbeddedAcpHostOptions): EmbeddedAcpHost {
  const { channelPrefix } = options;
  const bus = options.bus ?? createRedisEmbeddedAcpPipeBus(channelPrefix);

  const ensurePipeHost = (db: Database) =>
    ensureEmbeddedAcpPipeHost(channelPrefix, bus, {
      holdsMachine: (machineId) => Boolean(getMachineBridge(machineId)),
      serve: (socket, open) => {
        serveConsumer(
          db,
          socket,
          verifyEmbeddedConsumerIdentity(db, open).catch(() => null),
          options.answerWithinMs,
        );
        if (options.closeConsumersWithComputer) closeWithComputer(open.machineId, socket);
      },
      closeConsumer: (keyId) => closeConsumerAcpConnection(keyId, "Consumer API key revoked"),
      closeMachine: closeEmbeddedBridge,
      machineMoved: (machineId, newPodId, at) => {
        // Held up on the way while the computer dialed here: this pod has the newer line.
        const since = getMachineBridge(machineId)?.connectedAt.getTime() ?? 0;
        if (newPodId !== podId() && since <= at) retireLine(machineId);
      },
    });

  /** Serves here when this pod holds the agent's computer, otherwise pipes to the pod that does. */
  async function routeConsumer(
    db: Database,
    client: ConsumerAcpSocketLike & ClientSocketLike & { readonly readyState: number },
    buffered: BufferedClientSocket,
    identity: ConsumerAcpIdentity,
    request?: Request,
  ): Promise<void> {
    const machineId = await getAgentMachineId(db, identity.agentId).catch(() => null);
    if (client.readyState !== WS_OPEN) return;
    if (machineId && !getMachineBridge(machineId) && bus.enabled()) {
      registerConsumerAcpConnection(identity.keyId, identity.agentId, client);
      client.on("close", () => unregisterConsumerAcpConnection(identity.keyId, client));
      const outcome = await openRemoteAcpPipe(bus, { ...identity, machineId }, buffered).catch(
        () => "unavailable" as const,
      );
      if (outcome === "accepted") return;
      unregisterConsumerAcpConnection(identity.keyId, client);
    }
    if (client.readyState !== WS_OPEN) return;
    // Local bridge, or no pod accepted: the core then answers `session/new`
    // with its own "machine has no live connection" error.
    serveConsumer(db, buffered, Promise.resolve(identity), options.answerWithinMs, request);
    if (options.closeConsumersWithComputer && machineId) closeWithComputer(machineId, client);
    buffered.start();
  }

  return {
    acceptConsumer(db, client, request) {
      // Must run in the upgrade tick: see `bufferClientSocket`.
      const buffered = bufferClientSocket(client);
      // This pod may hold no bridge, but its consumers must still hear revocations.
      void ensurePipeHost(db);
      const stopKeepalive = startWebSocketKeepalive(client);
      client.on("close", stopKeepalive);
      void (async () => {
        const identity = await resolveConsumerAcpAuth(Promise.resolve(db), request).catch(
          () => null,
        );
        if (client.readyState !== WS_OPEN) return;
        if (!identity) {
          client.close(1008, "Unauthorized");
          return;
        }
        await routeConsumer(db, client, buffered, identity, request);
      })();
    },

    connectConsumer(db, identity) {
      const [near, far] = createLocalSocketPair();
      const buffered = bufferClientSocket(far);
      void ensurePipeHost(db);
      void routeConsumer(db, far, buffered, identity).catch(() =>
        far.close(1011, "The conversation could not be opened"),
      );
      return streamFromWebSocket(near as OpenWebSocketLike);
    },

    async acceptBridge(db, { machineId, client, credential, isAllowed }) {
      if (client.readyState !== WS_OPEN) return;
      // Subscribe before the bridge registers, so a consumer on another pod never
      // asks "who holds this machine?" while the holder is not yet listening.
      await Promise.race([
        ensurePipeHost(db),
        new Promise((resolve) => setTimeout(resolve, PIPE_HOST_READY_TIMEOUT_MS).unref?.()),
      ]);
      if (client.readyState !== WS_OPEN) return;
      if ((globalThis as GlobalWithBridgeSockets).__acprouterEmbeddedBridgesDraining)
        return client.close(EMBEDDED_BRIDGE_RESTARTING_CLOSE_CODE, "The server is restarting");
      trackEmbeddedBridgeSocket(machineId, client);
      acceptMachineBridgeConnection(
        Promise.resolve(db),
        machineId,
        client as OpenWebSocketLike & KeepaliveWebSocketLike,
        undefined,
        credential,
        async () => {
          if (!(await isAllowed())) return false;
          // The last step before this pod answers for the computer.
          if (options.closeConsumersWithComputer) {
            retireLine(machineId);
            await publishEmbeddedAcpMachineMoved(bus, machineId, podId());
          }
          return true;
        },
      );
    },

    announceKeyRevoked: (keyId) => publishEmbeddedAcpKeyRevoked(bus, keyId),

    async closeMachine(machineId, reason) {
      closeEmbeddedBridge(machineId, reason);
      await publishEmbeddedAcpMachineClosed(bus, machineId, reason);
    },
  };
}
