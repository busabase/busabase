import { randomBytes } from "node:crypto";
import { pSubscribeToPattern, publishToChannel } from "openlib/cache";
import type { OpenWebSocketLike } from "./acp-ws-stream";

/**
 * Cross-pod pipe for a product that embeds this core (Buda, Busabase) and runs
 * more than one replica.
 *
 * A computer's bridge socket lands on ONE pod, and this core keeps machine
 * bridges in process memory. The consumer of a turn can be on any pod. When it
 * is not the bridge's pod, the requester relays raw ACP frames over Redis to
 * the pod that holds the bridge, which runs the core consumer agent there
 * against a virtual socket. `{prefix}` is the product's own (`buda:embedded-acp:`):
 *
 *   {prefix}open                 broadcast: "who holds machine X?"
 *   {prefix}pipe:{pipeId}:down   owner → requester (accepted/frame/close/ping)
 *   {prefix}pipe:{pipeId}:up     requester → owner (frame/close/ping)
 *   {prefix}revoke               broadcast: "consumer key K was revoked"
 *   {prefix}close-machine        broadcast: "machine M may not host any more"
 *   {prefix}machine-moved        broadcast: "machine M has a new line, on pod P"
 *
 * The code below names channels without the prefix; the bus adds it.
 *
 * Nothing is trusted because it came over the bus: the open message names a
 * consumer key by id only and the owner re-verifies it against the database
 * before serving. Frames are the conversation itself. `pipeId` is
 * 128 random bits so other subscribers cannot guess a live pipe. Every message
 * names the accepting owner so that, if two pods briefly both hold a bridge for
 * the same machine (a reconnect in flight), the requester binds to the first
 * acceptance and tells any other one to close.
 */

export interface EmbeddedAcpPipeTarget {
  agentId: string;
  keyId: string;
  ownerId: string;
  machineId: string;
}

export interface EmbeddedAcpPipeOpen extends EmbeddedAcpPipeTarget {
  pipeId: string;
}

export type EmbeddedAcpPipeMessage =
  | { type: "accepted"; owner: string }
  | { type: "frame"; owner: string; data: string }
  | { type: "close"; owner: string; code?: number; reason?: string }
  | { type: "ping"; owner: string };

/** The transport the pipe needs; Redis in production, an in-memory fake in tests. */
export interface EmbeddedAcpPipeBus {
  /** False when there is no cross-pod transport (dev / single pod). */
  enabled(): boolean;
  /** Resolves once this process receives bus messages; registration via `on` is then synchronous. */
  ready(): Promise<void>;
  on(channel: string, handler: (message: unknown) => void): () => void;
  publish(channel: string, message: unknown): Promise<boolean>;
}

export interface EmbeddedAcpPipeTimings {
  acceptTimeoutMs: number;
  heartbeatMs: number;
  idleTimeoutMs: number;
}

const DEFAULT_TIMINGS: EmbeddedAcpPipeTimings = {
  acceptTimeoutMs: 5_000,
  heartbeatMs: 20_000,
  idleTimeoutMs: 60_000,
};

export const EMBEDDED_ACP_OPEN_CHANNEL = "open";
export const EMBEDDED_ACP_REVOKE_CHANNEL = "revoke";
export const EMBEDDED_ACP_CLOSE_MACHINE_CHANNEL = "close-machine";
export const EMBEDDED_ACP_MACHINE_MOVED_CHANNEL = "machine-moved";
/** WebSocket "service restart": try again. */
export const COMPUTER_LINE_ENDED_CLOSE_CODE = 1012;
const PIPE_ID_PATTERN = /^[a-f0-9]{32}$/;

export function embeddedAcpPipeChannel(pipeId: string, direction: "up" | "down"): string {
  if (!PIPE_ID_PATTERN.test(pipeId)) throw new Error("Invalid embedded ACP pipe id.");
  return `pipe:${pipeId}:${direction}`;
}

function isPipeMessage(value: unknown): value is EmbeddedAcpPipeMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as { type?: unknown; owner?: unknown; data?: unknown };
  if (typeof message.owner !== "string") return false;
  if (message.type === "frame") return typeof message.data === "string";
  return message.type === "accepted" || message.type === "close" || message.type === "ping";
}

function isPipeOpen(value: unknown): value is EmbeddedAcpPipeOpen {
  if (!value || typeof value !== "object") return false;
  const open = value as Record<string, unknown>;
  return (
    typeof open.pipeId === "string" &&
    PIPE_ID_PATTERN.test(open.pipeId) &&
    ["agentId", "keyId", "ownerId", "machineId"].every((key) => typeof open[key] === "string")
  );
}

function frameText(data: unknown): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return String(data);
}

function normalizeCloseCode(code: number | undefined): number {
  if (code === undefined) return 1000;
  return (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
    (code >= 3000 && code <= 4999)
    ? code
    : 1011;
}

type Listener = (...args: unknown[]) => void;

/** Minimal event fan-out shared by the buffered and virtual sockets below. */
class SocketEvents {
  private readonly listeners = new Map<string, Set<Listener>>();
  add(type: string, listener: Listener) {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }
  emit(type: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(type) ?? []) listener(...args);
  }
}

/** The subset of a `ws` WebSocket the buffer needs. */
export interface ClientSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(type: "message", listener: (data: unknown) => void): unknown;
  on(type: "close", listener: (code: number, reason: unknown) => void): unknown;
  on(type: "error", listener: (error: unknown) => void): unknown;
}

export interface BufferedClientSocket extends OpenWebSocketLike {
  /** Delivers everything queued so far, in order, then switches to live delivery. Call after wiring listeners. */
  start(): void;
}

/**
 * Captures a just-accepted client socket's frames from the first tick. The
 * consumer sends ACP `initialize` the moment its socket opens, and `ws` drops
 * frames that arrive with no listener — but this endpoint must authenticate
 * and pick local vs remote serving before it knows who consumes them.
 */
export function bufferClientSocket(client: ClientSocketLike): BufferedClientSocket {
  const events = new SocketEvents();
  const queue: Array<{ type: string; args: unknown[] }> = [];
  let live = false;
  const deliver = (type: string, ...args: unknown[]) => {
    if (live) events.emit(type, ...args);
    else queue.push({ type, args });
  };
  client.on("message", (data) => deliver("message", frameText(data)));
  client.on("close", () => deliver("close"));
  client.on("error", (error) => deliver("error", error));
  return {
    send: (data) => client.send(data),
    close: (code, reason) => client.close(code, reason),
    on(type: string, listener: Listener) {
      events.add(type, listener);
      return undefined;
    },
    start() {
      if (live) return;
      live = true;
      for (const event of queue.splice(0)) events.emit(event.type, ...event.args);
    },
  } as BufferedClientSocket;
}

/**
 * Requester side: asks the pod holding `target.machineId`'s bridge to serve this
 * consumer and relays `client`'s frames to it. Resolves `"unavailable"` (and
 * leaves `client` untouched, still buffered) when no pod accepts in time, so
 * the caller can serve locally and let the core report the offline host.
 */
export async function openRemoteAcpPipe(
  bus: EmbeddedAcpPipeBus,
  target: EmbeddedAcpPipeTarget,
  client: BufferedClientSocket,
  timings: Partial<EmbeddedAcpPipeTimings> = {},
): Promise<"accepted" | "unavailable"> {
  const { acceptTimeoutMs, heartbeatMs, idleTimeoutMs } = { ...DEFAULT_TIMINGS, ...timings };
  if (!bus.enabled()) return "unavailable";
  await bus.ready();
  const pipeId = randomBytes(16).toString("hex");
  const up = embeddedAcpPipeChannel(pipeId, "up");
  const down = embeddedAcpPipeChannel(pipeId, "down");

  return new Promise((resolve) => {
    let owner: string | null = null;
    let finished = false;
    let lastSeen = Date.now();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const send = (message: EmbeddedAcpPipeMessage) => {
      void bus.publish(up, message).then((ok) => {
        if (!ok && message.type !== "close") finish(1011, "Host pipe unavailable");
      });
    };
    const cleanup = () => {
      unsubscribe();
      stopWatchingMoves();
      clearTimeout(acceptTimer);
      if (heartbeat) clearInterval(heartbeat);
    };
    /** Tears down an accepted pipe. `notifyOwner` is false when the owner closed it. */
    const finish = (code: number, reason: string, notifyOwner = true) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (owner && notifyOwner) void bus.publish(up, { type: "close", owner, code, reason });
      client.close(normalizeCloseCode(code), reason);
    };
    const unsubscribe = bus.on(down, (raw) => {
      if (!isPipeMessage(raw)) return;
      if (raw.type === "accepted") {
        if (owner || finished) {
          // A second pod also holds this machine's bridge; release it.
          if (raw.owner !== owner)
            void bus.publish(up, { type: "close", owner: raw.owner, reason: "Duplicate host" });
          return;
        }
        owner = raw.owner;
        clearTimeout(acceptTimer);
        lastSeen = Date.now();
        const boundOwner = raw.owner;
        client.on("message", (data: unknown) => {
          if (!finished) send({ type: "frame", owner: boundOwner, data: frameText(data) });
        });
        client.on("close", () => finish(1000, "Consumer closed"));
        client.on("error", () => finish(1011, "Consumer socket error"));
        heartbeat = setInterval(() => {
          if (Date.now() - lastSeen > idleTimeoutMs) {
            finish(1011, "Host pipe lost");
            return;
          }
          send({ type: "ping", owner: boundOwner });
        }, heartbeatMs);
        client.start();
        resolve("accepted");
        return;
      }
      if (raw.owner !== owner || finished) return;
      lastSeen = Date.now();
      if (raw.type === "frame") client.send(raw.data);
      else if (raw.type === "close")
        finish(raw.code ?? 1000, raw.reason ?? "Host closed the session", false);
    });
    // A pod that is killed says nothing, and its silence takes a minute to notice.
    const stopWatchingMoves = installEmbeddedAcpMachineMovedListener(bus, (machineId) => {
      if (owner && machineId === target.machineId)
        finish(COMPUTER_LINE_ENDED_CLOSE_CODE, "The computer reconnected");
    });
    const acceptTimer = setTimeout(() => {
      if (owner || finished) return;
      finished = true;
      cleanup();
      resolve("unavailable");
    }, acceptTimeoutMs);
    void bus
      .publish(EMBEDDED_ACP_OPEN_CHANNEL, { ...target, pipeId } satisfies EmbeddedAcpPipeOpen)
      .then((ok) => {
        if (ok || owner || finished) return;
        finished = true;
        cleanup();
        resolve("unavailable");
      });
  });
}

export interface EmbeddedAcpPipeHostDeps {
  /** Whether this process holds the machine's bridge right now. */
  holdsMachine(machineId: string): boolean;
  /** Serves one consumer over `socket`. Must attach its listeners synchronously. */
  serve(socket: OpenWebSocketLike, open: EmbeddedAcpPipeOpen): void;
  /** Closes this process's sockets authenticated by a consumer key revoked on any pod. */
  closeConsumer(keyId: string): void;
  /** Closes this process's bridge of a machine that lost access on any pod. */
  closeMachine(machineId: string, reason: string): void;
  /** A machine got a new line on `podId`: one this process still has is dead. */
  machineMoved: EmbeddedAcpMachineMoved;
}

/**
 * The core closes a revoked key's sockets only in the process that revoked it;
 * a turn served on (or piped from) another pod keeps its socket. Every pod
 * listens here and closes its own. The message carries the key id only.
 */
export function installEmbeddedAcpRevokeListener(
  bus: EmbeddedAcpPipeBus,
  closeConsumer: (keyId: string) => void,
): () => void {
  return bus.on(EMBEDDED_ACP_REVOKE_CHANNEL, (raw) => {
    const keyId = (raw as { keyId?: unknown } | null)?.keyId;
    if (typeof keyId === "string" && keyId.length > 0 && keyId.length <= 64) closeConsumer(keyId);
  });
}

/** The same for a machine: the pod holding its bridge closes it, which stops what its agents were doing. */
export function installEmbeddedAcpCloseMachineListener(
  bus: EmbeddedAcpPipeBus,
  closeMachine: (machineId: string, reason: string) => void,
): () => void {
  return bus.on(EMBEDDED_ACP_CLOSE_MACHINE_CHANNEL, (raw) => {
    const { machineId, reason } = (raw ?? {}) as { machineId?: unknown; reason?: unknown };
    if (typeof machineId !== "string" || !machineId || machineId.length > 128) return;
    // A WebSocket close reason holds at most 123 bytes.
    closeMachine(machineId, typeof reason === "string" ? reason.slice(0, 40) : "");
  });
}

/** A bus that answers does so at once. One that is reconnecting keeps a message until it is back. */
const ANNOUNCE_TIMEOUT_MS = 3_000;

/** Best effort, and never waited for longer than that. False when it may not have been sent. */
async function announce(
  bus: EmbeddedAcpPipeBus,
  channel: string,
  message: Record<string, unknown>,
): Promise<boolean> {
  if (!bus.enabled()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(resolve, ANNOUNCE_TIMEOUT_MS, false);
  });
  const sent = bus.publish(channel, message).catch(() => false);
  return Promise.race([sent, late]).finally(() => clearTimeout(timer));
}

/** `at`: when the new line was announced (ms). It can arrive long after, see `announce`. */
export type EmbeddedAcpMachineMoved = (machineId: string, podId: string, at: number) => void;

/** A machine holds one line at a time: a new one anywhere means the others lead nowhere. */
export function installEmbeddedAcpMachineMovedListener(
  bus: EmbeddedAcpPipeBus,
  machineMoved: EmbeddedAcpMachineMoved,
): () => void {
  return bus.on(EMBEDDED_ACP_MACHINE_MOVED_CHANNEL, (raw) => {
    const { machineId, podId, at } = (raw ?? {}) as Partial<Record<string, unknown>>;
    if (typeof machineId === "string" && machineId && typeof podId === "string")
      machineMoved(machineId, podId, typeof at === "number" ? at : Date.now());
  });
}

/**
 * Tells every pod a machine is about to have a new line here. Publish before this
 * pod answers for the machine: a pipe opened to the new line must not be closed by it.
 */
export const publishEmbeddedAcpMachineMoved = (
  bus: EmbeddedAcpPipeBus,
  machineId: string,
  podId: string,
): Promise<boolean> =>
  announce(bus, EMBEDDED_ACP_MACHINE_MOVED_CHANNEL, { machineId, podId, at: Date.now() });

/** Tells every pod a machine lost access. Best effort: false when the bus is unavailable. */
export const publishEmbeddedAcpMachineClosed = (
  bus: EmbeddedAcpPipeBus,
  machineId: string,
  reason: string,
): Promise<boolean> => announce(bus, EMBEDDED_ACP_CLOSE_MACHINE_CHANNEL, { machineId, reason });

/** Tells every pod a consumer key was revoked. Best effort: false when the bus is unavailable. */
export const publishEmbeddedAcpKeyRevoked = (
  bus: EmbeddedAcpPipeBus,
  keyId: string,
): Promise<boolean> => announce(bus, EMBEDDED_ACP_REVOKE_CHANNEL, { keyId });

/**
 * Owner side: answers open requests for machines whose bridge this process
 * holds. Returns an uninstall function (tests; production installs once).
 */
export function installEmbeddedAcpPipeHost(
  bus: EmbeddedAcpPipeBus,
  deps: EmbeddedAcpPipeHostDeps,
  timings: Partial<EmbeddedAcpPipeTimings> = {},
): () => void {
  const { heartbeatMs, idleTimeoutMs } = { ...DEFAULT_TIMINGS, ...timings };
  return bus.on(EMBEDDED_ACP_OPEN_CHANNEL, (raw) => {
    if (!isPipeOpen(raw) || !deps.holdsMachine(raw.machineId)) return;
    const owner = randomBytes(8).toString("hex");
    const up = embeddedAcpPipeChannel(raw.pipeId, "up");
    const down = embeddedAcpPipeChannel(raw.pipeId, "down");
    const events = new SocketEvents();
    let closed = false;
    let lastSeen = Date.now();
    const shutdown = (notifyRequester: boolean, code?: number, reason?: string) => {
      if (closed) return;
      closed = true;
      unsubscribe();
      clearInterval(heartbeat);
      if (notifyRequester) void bus.publish(down, { type: "close", owner, code, reason });
      events.emit("close");
    };
    const socket: OpenWebSocketLike = {
      send(data) {
        if (closed) return;
        void bus.publish(down, { type: "frame", owner, data }).then((ok) => {
          if (!ok) shutdown(false);
        });
      },
      close(code, reason) {
        shutdown(true, code, reason);
      },
      on(type: string, listener: Listener) {
        events.add(type, listener);
        return undefined;
      },
    } as OpenWebSocketLike;
    const unsubscribe = bus.on(up, (message) => {
      if (!isPipeMessage(message) || message.owner !== owner || closed) return;
      lastSeen = Date.now();
      if (message.type === "frame") events.emit("message", message.data);
      else if (message.type === "close") shutdown(false);
    });
    const heartbeat = setInterval(() => {
      if (Date.now() - lastSeen > idleTimeoutMs) {
        shutdown(true, 1011, "Consumer pipe lost");
        return;
      }
      void bus.publish(down, { type: "ping", owner });
    }, heartbeatMs);
    deps.serve(socket, raw);
    void bus.publish(down, { type: "accepted", owner }).then((ok) => {
      if (!ok) shutdown(false);
    });
  });
}

const isRedisEnabled = (): boolean => {
  const url = process.env.REDIS_URL ?? "";
  return url.startsWith("redis://") || url.startsWith("rediss://");
};

interface PipeBusState {
  handlers: Map<string, Set<(message: unknown) => void>>;
  subscription: Promise<void> | null;
  hostReady: Promise<void> | null;
}

// Per process and per product prefix, on `globalThis` for the same reason as
// `machine-bridge-registry.ts`: a host can load this module once per route.
type GlobalWithPipeBus = typeof globalThis & {
  __acprouterEmbeddedPipeBuses?: Map<string, PipeBusState>;
};

function pipeBusState(prefix: string): PipeBusState {
  const g = globalThis as GlobalWithPipeBus;
  g.__acprouterEmbeddedPipeBuses ??= new Map();
  let state = g.__acprouterEmbeddedPipeBuses.get(prefix);
  if (!state) {
    state = { handlers: new Map(), subscription: null, hostReady: null };
    g.__acprouterEmbeddedPipeBuses.set(prefix, state);
  }
  return state;
}

/** Production bus: one pattern subscription per process, demuxed by exact channel. */
export function createRedisEmbeddedAcpPipeBus(prefix: string): EmbeddedAcpPipeBus {
  return {
    enabled: isRedisEnabled,
    ready() {
      if (!isRedisEnabled()) return Promise.resolve();
      const state = pipeBusState(prefix);
      state.subscription ??= pSubscribeToPattern(
        `${prefix}*`,
        (raw, channel) => {
          const handlers = state.handlers.get(channel.slice(prefix.length));
          if (!handlers?.size) return;
          let message: unknown;
          try {
            message = JSON.parse(raw);
          } catch {
            return;
          }
          for (const handler of handlers) handler(message);
        },
        { name: "EmbeddedAcpPipe" },
      ).catch((error: unknown) => {
        state.subscription = null;
        throw error;
      });
      return state.subscription;
    },
    on(channel, handler) {
      const { handlers } = pipeBusState(prefix);
      const set = handlers.get(channel) ?? new Set();
      set.add(handler);
      handlers.set(channel, set);
      return () => {
        set.delete(handler);
        if (set.size === 0) handlers.delete(channel);
      };
    },
    publish: (channel, message) => publishToChannel(`${prefix}${channel}`, message),
  };
}

/**
 * Installs this process as a potential pipe owner and as a listener for key
 * revocations, once per prefix. Called whenever this pod accepts a computer's
 * bridge or a consumer. Resolves once the subscription is live (never rejects),
 * so a caller can wait before advertising a bridge other pods may pipe to.
 */
export function ensureEmbeddedAcpPipeHost(
  prefix: string,
  bus: EmbeddedAcpPipeBus,
  deps: EmbeddedAcpPipeHostDeps,
): Promise<void> {
  if (!bus.enabled()) return Promise.resolve();
  const state = pipeBusState(prefix);
  if (!state.hostReady) {
    const uninstallHost = installEmbeddedAcpPipeHost(bus, deps);
    const uninstallRevoke = installEmbeddedAcpRevokeListener(bus, deps.closeConsumer);
    const uninstallCloseMachine = installEmbeddedAcpCloseMachineListener(bus, deps.closeMachine);
    const uninstallMoved = installEmbeddedAcpMachineMovedListener(bus, deps.machineMoved);
    state.hostReady = bus.ready().catch((error: unknown) => {
      uninstallHost();
      uninstallRevoke();
      uninstallCloseMachine();
      uninstallMoved();
      state.hostReady = null;
      console.warn("[EmbeddedAcpPipe] subscription failed; cross-pod serving disabled:", error);
    });
  }
  return state.hostReady;
}
