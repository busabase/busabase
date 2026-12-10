import { ORPCError } from "@orpc/server";
import type {
  AgentSessionEventVO,
  AgentSessionStatus,
} from "busabase-contract/domains/agents/types";
import type { DbInstance } from "../../../db";
import {
  agentSessionScopeReferences,
  logAgentSessionDiagnostic,
} from "./agent-session-diagnostics";
import { subscribeAgentSessionObservationHints } from "./agent-session-observation-signals";
import {
  agentSessionObservationEventBytes,
  readSessionEventPage,
  readSessionObservation,
  type StoredSessionObservation,
} from "./agent-session-observation-store";
import type { AgentSessionScope } from "./agent-session-store";

export interface AgentSessionLiveObservation {
  identity: object;
  transport: "remote-websocket" | "local-subprocess";
  status: AgentSessionStatus;
  head: number;
  persistedHead: number;
  events: readonly AgentSessionEventVO[];
  subscribe(listener: (event: AgentSessionEventVO) => void): () => void;
}
export interface AgentSessionObserverInput {
  database: DbInstance;
  scope: AgentSessionScope;
  sessionId: string;
  afterSeq: number;
  signal?: AbortSignal;
  getLive?: () => AgentSessionLiveObservation | undefined;
}

const MAX_OBSERVERS = 256;
const MAX_SUBSCRIBERS = 64;
const MAX_INFLIGHT = 4;
const MAX_WAITING_IO = 256;
const CACHE_BYTES = 1024 * 1024;
const MAX_CACHED_EVENTS = 512;
const TOTAL_BYTES = 32 * CACHE_BYTES;
const ACTIVE_WINDOW_MS = 5_000;
const TERMINAL = new Set<AgentSessionStatus>(["ended", "failed"]);
const capacityError = () =>
  new ORPCError("SERVICE_UNAVAILABLE", {
    message: "Conversation observation capacity is busy. Reconnect to resume confirmed history.",
  });
interface Subscriber {
  controller: AbortController;
  cursor: number;
  through: number;
  page: AgentSessionEventVO[];
  pageThrough: number;
  references: AgentSessionEventVO[];
  closed: boolean;
  failure?: unknown;
  wake?: () => void;
}
interface ObserverState {
  databases: WeakMap<object, Map<string, SessionObserver>>;
  observers: Set<SessionObserver>;
  bytes: number;
  inflight: number;
  waiting: Array<{ start: () => void; cancel: () => void }>;
  references: WeakMap<AgentSessionEventVO, { bytes: number; count: number }>;
}
const globals = globalThis as typeof globalThis & { __busabaseSessionObservers?: ObserverState };
if (!globals.__busabaseSessionObservers)
  globals.__busabaseSessionObservers = {
    databases: new WeakMap(),
    observers: new Set(),
    bytes: 0,
    inflight: 0,
    waiting: [],
    references: new WeakMap(),
  };
const state = globals.__busabaseSessionObservers;

/** A cancelled query retains its permit until the driver actually finishes. */
async function withIO<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw signal.reason ?? new Error("Observation cancelled");
  if (state.inflight >= MAX_INFLIGHT) {
    if (state.waiting.length >= MAX_WAITING_IO) throw capacityError();
    await new Promise<void>((resolve, reject) => {
      const pending = {
        start: () => {
          signal.removeEventListener("abort", pending.cancel);
          resolve();
        },
        cancel: () => {
          const index = state.waiting.indexOf(pending);
          if (index >= 0) state.waiting.splice(index, 1);
          signal.removeEventListener("abort", pending.cancel);
          reject(signal.reason ?? new Error("Observation cancelled"));
        },
      };
      state.waiting.push(pending);
      signal.addEventListener("abort", pending.cancel, { once: true });
      if (signal.aborted) pending.cancel();
    });
  } else state.inflight += 1;
  try {
    if (signal.aborted) throw signal.reason ?? new Error("Observation cancelled");
    return await operation();
  } finally {
    const next = state.waiting.shift();
    if (next) next.start();
    else state.inflight -= 1;
  }
}

const eventBytes = agentSessionObservationEventBytes;
function reserveBytes(bytes: number, preserve?: SessionObserver): boolean {
  if (bytes > TOTAL_BYTES) return false;
  if (state.bytes + bytes > TOTAL_BYTES)
    for (const observer of state.observers) {
      if (observer === preserve) continue;
      observer.evictCache();
      if (state.bytes + bytes <= TOTAL_BYTES) break;
    }
  if (state.bytes + bytes > TOTAL_BYTES) return false;
  state.bytes += bytes;
  return true;
}

function retainEvent(event: AgentSessionEventVO, preserve?: SessionObserver): boolean {
  const reference = state.references.get(event);
  if (reference) {
    reference.count += 1;
    return true;
  }
  const bytes = eventBytes(event);
  if (!reserveBytes(bytes, preserve)) return false;
  state.references.set(event, { bytes, count: 1 });
  return true;
}
function releaseEvent(event: AgentSessionEventVO): void {
  const reference = state.references.get(event);
  if (!reference) return;
  if (--reference.count) return;
  state.references.delete(event);
  state.bytes -= reference.bytes;
}
function releasePage(subscriber: Subscriber): void {
  for (const event of subscriber.references) releaseEvent(event);
  subscriber.references = [];
  subscriber.page = [];
}

function assertDurableHeadCoverage(
  page: { events: AgentSessionEventVO[]; hasMore: boolean },
  from: number,
  head: number,
  remote: boolean,
): void {
  // Gaps between stored sequences are legitimate, but a nonzero authoritative
  // head must itself be present before claiming that replay reached it.
  if (remote && head > 0 && head > from && !page.hasMore && page.events.at(-1)?.seq !== head)
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message:
        "Conversation history could not be confirmed through its durable head. Reconnect to resume confirmed history.",
    });
}

class SessionObserver {
  readonly subscribers = new Set<Subscriber>();
  readonly controller = new AbortController();
  readonly ready: Promise<void>;
  record: StoredSessionObservation | null | undefined;
  failure?: unknown;
  live?: AgentSessionLiveObservation;
  cache: Array<{ event: AgentSessionEventVO; bytes: number }> = [];
  cacheFrom = Number.MAX_SAFE_INTEGER;
  cacheThrough = 0;
  cacheBytes = 0;
  version = 0;
  stopped = false;
  private tail = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private timerAt = Number.POSITIVE_INFINITY;
  private running?: Promise<void>;
  private detachLive?: () => void;
  private releaseHints?: () => void;
  private pendingHead = 0;
  private forceProbe = false;
  private dirty = false;
  private intervalMs = 500;
  private progressAt = 0;
  private retries = 0;
  private probes = 0;
  private emptyProbes = 0;
  private startedAt = Date.now();
  private summarizedAt = Date.now();
  private initialized = false;

  constructor(
    readonly input: AgentSessionObserverInput,
    readonly remove: (retired?: boolean) => void,
  ) {
    const hints = subscribeAgentSessionObservationHints(
      input.database,
      input.scope,
      input.sessionId,
      (head) => {
        if (this.stopped) return;
        if (head === undefined) this.forceProbe = true;
        else this.pendingHead = Math.max(this.pendingHead, head);
        this.dirty = true;
        this.schedule(25);
      },
    );
    this.releaseHints = hints.release;
    // Redis readiness may be unavailable; fallback reads remain authoritative.
    void hints.ready
      .then(() => {
        if (this.stopped) return;
        this.forceProbe = true;
        if (this.initialized) this.schedule(0);
      })
      .catch(() => {});
    this.ready = this.initialize(hints.ready);
    void this.ready.catch(() => {});
  }

  private async initialize(ready: Promise<void>): Promise<void> {
    // A reachable transport gets a subscribe-before-watermark barrier. An
    // unavailable broker cannot hold history hostage: degrade after 250ms and
    // keep durable polling, then force catch-up if readiness completes later.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.controller.signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, 250);
      this.controller.signal.addEventListener("abort", done, { once: true });
      void ready.then(done, done);
      if (this.controller.signal.aborted) done();
    });
    if (this.stopped) return;
    this.initialized = true;
    await this.run(true);
  }

  notify(): void {
    this.version += 1;
    for (const subscriber of this.subscribers) subscriber.wake?.();
  }

  evictCache(): void {
    for (const { event } of this.cache) releaseEvent(event);
    this.cacheBytes = 0;
    this.cache = [];
    this.cacheFrom = this.cacheThrough;
  }

  private cacheEvents(events: readonly AgentSessionEventVO[], from: number, through: number): void {
    if (!events.length) {
      this.cacheThrough = Math.max(this.cacheThrough, through);
      return;
    }
    if (from > this.cacheThrough || this.cacheFrom === Number.MAX_SAFE_INTEGER) {
      this.evictCache();
      this.cacheFrom = from;
    }
    const known = new Set(this.cache.map(({ event }) => event.seq));
    for (const event of events) {
      if (known.has(event.seq) || event.seq <= this.cacheFrom) continue;
      const bytes = eventBytes(event);
      while (
        this.cache.length &&
        (this.cache.length >= MAX_CACHED_EVENTS ||
          this.cacheBytes + bytes > Math.max(CACHE_BYTES, bytes))
      ) {
        const removed = this.cache.shift();
        if (!removed) break;
        releaseEvent(removed.event);
        this.cacheBytes -= removed.bytes;
        this.cacheFrom = Math.max(this.cacheFrom, removed.event.seq);
        if (
          this.live?.transport === "local-subprocess" &&
          removed.event.seq > this.live.persistedHead
        )
          for (const subscriber of this.subscribers)
            if (subscriber.through < removed.event.seq) subscriber.failure = capacityError();
      }
      if (!retainEvent(event, this)) {
        if (this.live?.transport === "local-subprocess" && event.seq > this.live.persistedHead)
          for (const subscriber of this.subscribers)
            if (subscriber.through < event.seq) subscriber.failure = capacityError();
        this.cacheFrom = Math.max(this.cacheFrom, event.seq);
        continue;
      }
      this.cache.push({ event, bytes });
      this.cacheBytes += bytes;
      known.add(event.seq);
    }
    this.cache.sort((a, b) => a.event.seq - b.event.seq);
    this.cacheThrough = Math.max(this.cacheThrough, through);
    this.notify();
  }

  private refreshLive(): void {
    const next = this.input.getLive?.();
    if (next?.identity === this.live?.identity) {
      this.live = next;
      return;
    }
    this.detachLive?.();
    this.detachLive = undefined;
    this.live = next;
    if (!next) {
      this.forceProbe = true;
      return;
    }
    this.detachLive = next.subscribe((event) => {
      if (this.stopped) return;
      if (this.failure) return;
      try {
        this.cacheEvents([event], this.cacheThrough || event.seq - 1, event.seq);
      } catch (error) {
        this.fail(error);
        return;
      }
      this.progressAt = Date.now();
      this.intervalMs = 500;
      if (this.record) {
        this.record.session.head = Math.max(this.record.session.head, event.seq);
        if (event.kind === "status" && event.status) this.record.session.status = event.status;
      }
      this.notify();
    });
    const events = next.events;
    if (events.length) this.cacheEvents(events, (events[0]?.seq ?? 1) - 1, next.head);
    this.progressAt = Date.now();
    this.notify();
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.failure || (!this.subscribers.size && this.record !== undefined))
      return;
    const at = Date.now() + delayMs;
    if (this.timer) {
      if (this.timerAt <= at) return;
      clearTimeout(this.timer);
    }
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.timerAt = Number.POSITIVE_INFINITY;
      void this.run(false).catch(() => {});
    }, delayMs);
    this.timer.unref?.();
  }

  private run(initial: boolean): Promise<void> {
    if (this.running) {
      this.dirty = true;
      return this.running;
    }
    const operation = this.tick(initial);
    this.running = operation;
    void operation
      .finally(() => {
        if (this.running === operation) this.running = undefined;
        if (this.stopped || this.failure) return;
        const delay = this.retries
          ? Math.min(30_000, 1_000 * 2 ** Math.min(5, this.retries - 1))
          : this.dirty
            ? 25
            : this.live
              ? 500
              : this.intervalMs;
        this.schedule(
          this.dirty ? delay : Math.max(1, Math.floor(delay * (0.9 + Math.random() * 0.1))),
        );
      })
      .catch(() => {});
    return operation;
  }

  private async tick(initial: boolean): Promise<void> {
    if (this.stopped) return;
    this.dirty = false;
    let changed = initial;
    try {
      this.refreshLive();
      if (initial || !this.live || this.forceProbe || this.pendingHead > this.live.head) {
        this.forceProbe = false;
        this.pendingHead = 0;
        // A committed live callback can mutate this.record while the database
        // snapshot is in flight. Compare snapshots captured before the await,
        // not that mutable object, or an ordinary read of head8 followed by a
        // committed live head9 would look like a history regression.
        const previous = this.record
          ? {
              bindingGeneration: this.record.bindingGeneration,
              head: this.record.session.head,
              status: this.record.session.status,
              reliability: JSON.stringify(this.record.session.reliability),
            }
          : this.record;
        const record = await withIO(this.controller.signal, () =>
          readSessionObservation(this.input.database, this.input.scope, this.input.sessionId),
        );
        if (this.stopped) return;
        this.probes += 1;
        if (previous && record && record.bindingGeneration !== previous.bindingGeneration)
          throw new ORPCError("CONFLICT", {
            message: "Conversation identity changed. Reopen its confirmed history.",
          });
        if (
          previous &&
          record &&
          record.session.head < previous.head &&
          record.session.transport === "remote-websocket"
        )
          throw new ORPCError("CONFLICT", {
            message: "Conversation history changed. Reopen its confirmed history.",
          });
        this.record = record;
        if (!record) {
          this.notify();
          if (initial)
            throw new ORPCError("NOT_FOUND", {
              message: `Unknown agent session: ${this.input.sessionId}`,
            });
          return;
        }
        if (previous === undefined) this.tail = record.session.head;
        else if (
          record.session.head !== previous?.head ||
          record.session.status !== previous?.status ||
          JSON.stringify(record.session.reliability) !== previous?.reliability
        ) {
          changed = true;
          this.progressAt = Date.now();
          this.intervalMs = 500;
        } else {
          this.emptyProbes += 1;
          if (Date.now() - this.progressAt >= ACTIVE_WINDOW_MS)
            this.intervalMs = Math.min(2_000, this.intervalMs * 2);
        }
        // New progress is read once into the shared tail, never once per tab.
        for (
          let pages = 0;
          this.tail < record.session.head && pages < 4 && !this.stopped;
          pages++
        ) {
          const from = this.tail;
          const targetHead = record.session.head;
          const page = await withIO(this.controller.signal, () =>
            readSessionEventPage(this.input.database, this.input.scope, {
              sessionId: this.input.sessionId,
              afterSeq: from,
              throughSeq: targetHead,
            }),
          );
          if (this.stopped) return;
          assertDurableHeadCoverage(
            page,
            from,
            targetHead,
            record.session.transport === "remote-websocket",
          );
          const through = page.hasMore ? page.events.at(-1)?.seq : targetHead;
          if (through === undefined || through <= from)
            throw new Error("Conversation replay made no progress");
          this.cacheEvents(page.events, from, through);
          this.tail = through;
        }
        if (this.tail < record.session.head) this.dirty = true;
      }
      this.refreshLive();
      if (this.record && this.live && this.live.head > this.record.session.head) {
        this.record.session.head = this.live.head;
        changed = true;
      }
      this.retries = 0;
      if (changed) this.notify();
      if (Date.now() - this.summarizedAt >= 60_000) this.summary("observing");
    } catch (error) {
      if (this.stopped) return;
      this.retries += 1;
      if (
        initial ||
        (error instanceof ORPCError && error.code !== "SERVICE_UNAVAILABLE") ||
        this.retries >= 6
      ) {
        this.fail(error);
        throw error;
      }
      if (this.retries === 1)
        logAgentSessionDiagnostic(
          "observation_storage_retry",
          {
            sessionId: this.input.sessionId,
            stage: "observation",
            outcome: "retrying",
          },
          { level: "warn", error },
        );
    }
  }

  private fail(error: unknown): void {
    if (this.failure) return;
    this.failure = error;
    this.controller.abort(error);
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.timerAt = Number.POSITIVE_INFINITY;
    this.detachLive?.();
    this.detachLive = undefined;
    this.releaseHints?.();
    this.releaseHints = undefined;
    this.evictCache();
    // A paused HTTP consumer may keep its page alive, but it must not keep a
    // failed IO source running or prevent a fresh reconnect from recovering.
    this.remove(true);
    for (const subscriber of this.subscribers) subscriber.controller.abort(error);
    this.notify();
  }

  private summary(reason: string): void {
    this.summarizedAt = Date.now();
    logAgentSessionDiagnostic(
      "observation_summary",
      {
        sessionId: this.input.sessionId,
        ...agentSessionScopeReferences(this.input.scope),
        stage: "observation",
        outcome: reason,
        probeCount: this.probes,
        emptyProbeCount: this.emptyProbes,
        retryCount: this.retries,
        subscriberCount: this.subscribers.size,
        cacheBytes: this.cacheBytes,
        elapsedMs: Date.now() - this.startedAt,
      },
      { force: true },
    );
  }

  release(subscriber: Subscriber): void {
    if (subscriber.closed) return;
    subscriber.closed = true;
    subscriber.controller.abort();
    subscriber.wake?.();
    releasePage(subscriber);
    this.subscribers.delete(subscriber);
    if (this.subscribers.size) return;
    this.stopped = true;
    this.controller.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.timerAt = Number.POSITIVE_INFINITY;
    this.detachLive?.();
    this.detachLive = undefined;
    this.releaseHints?.();
    this.releaseHints = undefined;
    this.evictCache();
    this.summary(this.failure ? "failed" : this.record === null ? "absent" : "finished");
    this.remove();
  }

  async page(subscriber: Subscriber): Promise<void> {
    const head = this.record?.session.head ?? 0;
    const remote = this.record?.session.transport === "remote-websocket";
    let events: AgentSessionEventVO[];
    let through: number;
    if (subscriber.through >= this.cacheFrom && subscriber.through < this.cacheThrough) {
      events = this.cache
        .filter(({ event }) => event.seq > subscriber.through)
        .map(({ event }) => event);
      through = this.cacheThrough;
    } else {
      const durableHead =
        this.live?.transport === "local-subprocess"
          ? Math.min(head, this.live.persistedHead)
          : head;
      if (
        this.live?.transport === "local-subprocess" &&
        subscriber.through >= durableHead &&
        subscriber.through < head
      ) {
        const buffered = this.live.events.filter((event) => event.seq > subscriber.through);
        if (!buffered.length || (buffered[0]?.seq ?? 0) > subscriber.through + 1)
          throw capacityError();
        events = [];
        let bytes = 0;
        for (const event of buffered) {
          const size = eventBytes(event);
          if (events.length && (events.length >= 256 || bytes + size > CACHE_BYTES)) break;
          events.push(event);
          bytes += size;
        }
        through = events.at(-1)?.seq ?? subscriber.through;
      } else {
        const page = await withIO(subscriber.controller.signal, () =>
          readSessionEventPage(this.input.database, this.input.scope, {
            sessionId: this.input.sessionId,
            afterSeq: subscriber.through,
            throughSeq: durableHead,
          }),
        );
        if (subscriber.closed || this.stopped) return;
        assertDurableHeadCoverage(page, subscriber.through, durableHead, remote);
        events = page.events;
        through = page.hasMore ? (events.at(-1)?.seq ?? subscriber.through) : durableHead;
      }
    }
    if (subscriber.closed) return;
    const retained: AgentSessionEventVO[] = [];
    for (const event of events) {
      if (!retainEvent(event)) {
        for (const previous of retained) releaseEvent(previous);
        throw capacityError();
      }
      retained.push(event);
    }
    subscriber.page = events;
    subscriber.pageThrough = through;
    subscriber.references = retained;
    if (!events.length) subscriber.through = Math.max(subscriber.through, through);
  }

  terminal(): boolean {
    return (
      this.record === null ||
      Boolean(
        this.record &&
          (TERMINAL.has(this.record.session.status) ||
            (!this.live && this.record.session.transport !== "remote-websocket")),
      )
    );
  }
}

/** Lazy observation; refs, timers and buffers are released even at a paused yield. */
export function observeAgentSession(
  input: AgentSessionObserverInput,
): AsyncGenerator<AgentSessionEventVO> {
  let iterator: AsyncGenerator<AgentSessionEventVO>;
  iterator = (async function* () {
    if (input.signal?.aborted) return;
    let channels = state.databases.get(input.database);
    if (!channels) {
      channels = new Map();
      state.databases.set(input.database, channels);
    }
    const key = JSON.stringify([input.scope.spaceId, input.scope.actorId, input.sessionId]);
    let observer = channels.get(key);
    if (!observer) {
      if (state.observers.size >= MAX_OBSERVERS) throw capacityError();
      const created = new SessionObserver(
        { ...input, scope: Object.freeze({ ...input.scope }) },
        (retired = false) => {
          if (channels.get(key) === created) channels.delete(key);
          if (!retired) state.observers.delete(created);
        },
      );
      observer = created;
      channels.set(key, observer);
      state.observers.add(observer);
    }
    if (observer.subscribers.size >= MAX_SUBSCRIBERS) throw capacityError();
    const subscriber: Subscriber = {
      controller: new AbortController(),
      cursor: input.afterSeq,
      through: input.afterSeq,
      page: [],
      pageThrough: input.afterSeq,
      references: [],
      closed: false,
    };
    observer.subscribers.add(subscriber);
    const activeObserver = observer;
    const abort = () => {
      activeObserver.release(subscriber);
      void iterator.return(undefined).catch(() => {});
    };
    input.signal?.addEventListener("abort", abort, { once: true });
    if (input.signal?.aborted) abort();
    try {
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          subscriber.controller.signal.removeEventListener("abort", done);
          resolve();
        };
        subscriber.controller.signal.addEventListener("abort", done, { once: true });
        void activeObserver.ready.then(done, (error) => {
          subscriber.controller.signal.removeEventListener("abort", done);
          if (subscriber.closed) resolve();
          else reject(error);
        });
        if (subscriber.closed) done();
      });
      while (!subscriber.closed) {
        if (observer.failure) throw observer.failure;
        if (subscriber.failure) throw subscriber.failure;
        const event = subscriber.page.shift();
        if (event) {
          if (event.seq > subscriber.cursor) {
            subscriber.cursor = event.seq;
            subscriber.through = Math.max(subscriber.through, event.seq);
            yield event;
          }
          continue;
        }
        if (subscriber.references.length) releasePage(subscriber);
        subscriber.through = Math.max(subscriber.through, subscriber.pageThrough);
        if (observer.record === null) return;
        if (
          subscriber.through < Math.max(observer.record?.session.head ?? 0, observer.cacheThrough)
        ) {
          const previousThrough = subscriber.through;
          try {
            await observer.page(subscriber);
          } catch (error) {
            if (subscriber.closed) return;
            throw observer.failure ?? error;
          }
          if (subscriber.closed) return;
          if (observer.failure) throw observer.failure;
          if (subscriber.failure) throw subscriber.failure;
          // A detached local tail may outlive its cache. Do not spin on an
          // exhausted durable range while the old cache high-water stays ahead.
          if (
            Math.max(subscriber.through, subscriber.pageThrough) <= previousThrough &&
            !subscriber.page.some((event) => event.seq > previousThrough)
          )
            throw new ORPCError("SERVICE_UNAVAILABLE", {
              message:
                "Conversation history could not be confirmed. Reconnect to resume confirmed history.",
            });
          continue;
        }
        if (observer.terminal()) return;
        const version = observer.version;
        await new Promise<void>((resolve) => {
          subscriber.wake = resolve;
          if (subscriber.closed || observer.version !== version) resolve();
        });
        subscriber.wake = undefined;
      }
    } finally {
      input.signal?.removeEventListener("abort", abort);
      observer.release(subscriber);
    }
  })();
  return iterator;
}

export function getAgentSessionObserverMetrics() {
  return {
    observers: state.observers.size,
    inflight: state.inflight,
    waiting: state.waiting.length,
    cacheBytes: state.bytes,
  };
}
