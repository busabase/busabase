import type { AgentSessionEventVO } from "busabase-contract/domains/agents/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbInstance } from "../../../db";
import { agentSessionCanonicalJson } from "./agent-session-journal-policy";
import { publishAgentSessionObservationHint } from "./agent-session-observation-signals";
import {
  MAX_OBSERVATION_EVENT_BYTES,
  type StoredSessionObservation,
} from "./agent-session-observation-store";
import {
  type AgentSessionLiveObservation,
  getAgentSessionObserverMetrics,
  observeAgentSession,
} from "./agent-session-observer";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  page: vi.fn(),
  hintReady: undefined as Promise<void> | undefined,
  publish: vi.fn(),
  handlers: new Map<string, (hint: { head?: number; invalidate?: boolean }) => void>(),
}));
vi.mock("openlib/realtime", () => ({
  publishRealtimeMessage: (...args: unknown[]) => mocks.publish(...args),
  subscribeReadyRealtimeMessages: (
    channel: string,
    listener: (hint: { head?: number; invalidate?: boolean }) => void,
  ) => {
    mocks.handlers.set(channel, listener);
    return {
      ready: mocks.hintReady ?? Promise.resolve(),
      unsubscribe: () => {
        mocks.handlers.delete(channel);
      },
    };
  },
}));
vi.mock("./agent-session-observation-store", async (original) => ({
  ...(await original<typeof import("./agent-session-observation-store")>()),
  readSessionObservation: mocks.read,
  readSessionEventPage: mocks.page,
}));

const scope = { spaceId: "observer-space", actorId: "observer-actor" };
const database = {} as DbInstance;
const controllers: AbortController[] = [];
const pending: Promise<unknown>[] = [];
let head = 0;
let events: AgentSessionEventVO[] = [];
function event(seq: number, text = "chunk"): AgentSessionEventVO {
  return {
    sessionId: "observer-session",
    seq,
    at: "2026-11-27T00:00:00Z",
    kind: "acpUpdate",
    acpUpdate: { sessionUpdate: "agent_message_chunk", text },
  };
}
function record(sessionId = "observer-session"): StoredSessionObservation {
  return {
    session: { state: "present", sessionId, status: "idle", transport: "remote-websocket", head },
    journalMode: "supervised",
    bindingGeneration: 1,
  };
}
function subscribe(options: Partial<Parameters<typeof observeAgentSession>[0]> = {}) {
  const controller = new AbortController();
  controllers.push(controller);
  const iterator = observeAgentSession({
    database,
    scope,
    sessionId: "observer-session",
    afterSeq: 0,
    signal: controller.signal,
    ...options,
  });
  const next = iterator.next();
  pending.push(next.catch(() => {}));
  return { iterator, controller, next };
}

/** Exercise global cache eviction without reaching into private observer state. */
async function evictLocalUnflushedTail(detach: boolean) {
  const listeners = new Set<(item: AgentSessionEventVO) => void>();
  const source: AgentSessionLiveObservation = {
    identity: {},
    transport: "local-subprocess",
    status: "busy",
    head: 1,
    persistedHead: 1,
    events: [event(1)],
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  let live: AgentSessionLiveObservation | undefined = source;
  mocks.read.mockImplementation(async (_db, _scope, id: string) => ({
    ...record(id),
    session: {
      ...record(id).session,
      head: 1,
      transport: id === "observer-session" ? "local-subprocess" : "remote-websocket",
      status: id === "observer-session" && !live ? "ended" : "idle",
    },
  }));
  const subscriber = subscribe({ getLive: () => live });
  await vi.advanceTimersByTimeAsync(0);
  expect((await subscriber.next).value?.seq).toBe(1);
  const tail = event(2, "x".repeat(2 * 1024 * 1024));
  source.head = 2;
  source.events = [...source.events, tail];
  for (const listener of listeners) listener(tail);
  if (detach) {
    live = undefined;
    await vi.advanceTimersByTimeAsync(500);
    expect(listeners.size).toBe(0);
  }
  const held = [];
  for (const [id, size] of [
    ["pressure-a", 15 * 1024 * 1024],
    ["pressure-b", 16 * 1024 * 1024 - 2048],
  ] as const) {
    const item = { ...event(1, "x".repeat(size)), sessionId: id };
    const remote: AgentSessionLiveObservation = {
      identity: {},
      transport: "remote-websocket",
      status: "idle",
      head: 1,
      persistedHead: 1,
      events: [item],
      subscribe: () => () => {},
    };
    const reader = subscribe({ sessionId: id, getLive: () => remote });
    await vi.advanceTimersByTimeAsync(0);
    expect((await reader.next).value?.seq).toBe(1);
    held.push(reader);
  }
  return { subscriber, held };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("REDIS_URL", "");
  vi.spyOn(Math, "random").mockReturnValue(1);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  head = 0;
  events = [];
  mocks.hintReady = undefined;
  mocks.handlers.clear();
  mocks.publish
    .mockReset()
    .mockImplementation(async (channel: string, hint: { head?: number; invalidate?: boolean }) => {
      mocks.handlers.get(channel)?.(hint);
    });
  mocks.read.mockReset().mockImplementation(async (_db, _scope, id: string) => record(id));
  mocks.page.mockReset().mockImplementation(async (_db, _scope, input) => {
    const selected = events.filter(
      (item) =>
        item.sessionId === input.sessionId &&
        item.seq > input.afterSeq &&
        item.seq <= input.throughSeq,
    );
    return { events: selected.slice(0, 256), hasMore: selected.length > 256 };
  });
});
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  await Promise.all(pending.splice(0));
  await vi.advanceTimersByTimeAsync(0);
  expect(getAgentSessionObserverMetrics()).toEqual({
    observers: 0,
    inflight: 0,
    waiting: 0,
    cacheBytes: 0,
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("shared agent session observation", () => {
  it("rejects an unavailable detached local tail after global eviction without repeating empty reads", async () => {
    const { subscriber } = await evictLocalUnflushedTail(true);
    let emptyReads = 0;
    mocks.page.mockImplementation(async () => {
      if (++emptyReads >= 8) throw new Error("Bounded regression stopped repeated empty reads");
      return { events: [], hasMore: false };
    });
    const failure = await subscriber.iterator.next().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect({
      code: failure instanceof Error && "code" in failure ? failure.code : undefined,
      emptyReads,
    }).toEqual({ code: "SERVICE_UNAVAILABLE", emptyReads: 1 });
  });

  it("allows an empty coalesced durable gap that advances coverage before available local events", async () => {
    const live: AgentSessionLiveObservation = {
      identity: {},
      transport: "local-subprocess",
      status: "busy",
      head: 5,
      persistedHead: 3,
      events: [event(4), event(5)],
      subscribe: () => () => {},
    };
    mocks.read.mockImplementation(async () => ({
      ...record(),
      session: { ...record().session, head: 1, transport: "local-subprocess" },
    }));
    const subscriber = subscribe({ afterSeq: 1, getLive: () => live });
    await vi.advanceTimersByTimeAsync(0);
    expect((await subscriber.next).value?.seq).toBe(4);
    expect((await subscriber.iterator.next()).value?.seq).toBe(5);
    expect(mocks.page).toHaveBeenCalledTimes(1);
    expect(mocks.page.mock.calls[0]?.[2]).toMatchObject({ afterSeq: 1, throughSeq: 3 });
  });

  it("still recovers an evicted local event from its available live buffer", async () => {
    const { subscriber, held } = await evictLocalUnflushedTail(false);
    const released = held[0];
    if (!released) throw new Error("Expected a held pressure reader");
    released.controller.abort();
    await released.iterator.return(undefined);
    expect((await subscriber.iterator.next()).value?.seq).toBe(2);
    expect(mocks.page).not.toHaveBeenCalled();
  });

  it("shares one idle query chain across ten tabs and stays within the 60s idle budget", async () => {
    for (let i = 0; i < 10; i++) subscribe();
    await vi.advanceTimersByTimeAsync(10_000);
    mocks.read.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.read.mock.calls.length).toBeLessThanOrEqual(36);
    expect(mocks.page).not.toHaveBeenCalled();
  });

  it("coalesces a thousand hints and delivers noncontiguous committed events once to every subscriber", async () => {
    const subscribers = Array.from({ length: 10 }, () => subscribe());
    await vi.advanceTimersByTimeAsync(0);
    events = [event(2), event(5)];
    head = 5;
    for (let i = 0; i < 1_000; i++)
      publishAgentSessionObservationHint(database, scope, "observer-session", 5);
    await vi.advanceTimersByTimeAsync(25);
    for (const subscriber of subscribers) {
      expect((await subscriber.next).value?.seq).toBe(2);
      expect((await subscriber.iterator.next()).value?.seq).toBe(5);
    }
    expect(mocks.page).toHaveBeenCalledTimes(1);
  });

  it("retains an in-flight permit after the last cancellation until the driver finishes", async () => {
    let finish: ((value: StoredSessionObservation) => void) | undefined;
    mocks.read.mockImplementationOnce(
      () =>
        new Promise<StoredSessionObservation>((resolve) => {
          finish = resolve;
        }),
    );
    const subscriber = subscribe();
    await vi.advanceTimersByTimeAsync(0);
    expect(getAgentSessionObserverMetrics().inflight).toBe(1);
    subscriber.controller.abort();
    expect(getAgentSessionObserverMetrics().observers).toBe(0);
    expect(getAgentSessionObserverMetrics().inflight).toBe(1);
    finish?.(record());
    await subscriber.next;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it("isolates database identity and actor scope even for matching session identifiers", async () => {
    subscribe();
    const second = {} as DbInstance;
    subscribe({ database: second });
    subscribe({ scope: { ...scope, actorId: "other" } });
    await vi.advanceTimersByTimeAsync(0);
    mocks.read.mockClear();
    publishAgentSessionObservationHint(database, scope, "observer-session", 0);
    await vi.advanceTimersByTimeAsync(25);
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.read.mock.calls[0]?.[0]).toBe(database);
    expect(mocks.read.mock.calls[0]?.[1]).toEqual(scope);
  });

  it("retries a failed event read without treating terminal drain as an empty success", async () => {
    const subscriber = subscribe();
    await vi.advanceTimersByTimeAsync(0);
    events = [event(1)];
    head = 1;
    mocks.page.mockRejectedValueOnce(new Error("synthetic driver failure"));
    publishAgentSessionObservationHint(database, scope, "observer-session", 1);
    await vi.advanceTimersByTimeAsync(25);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await subscriber.next).value?.seq).toBe(1);
    expect(mocks.page).toHaveBeenCalledTimes(2);
  });

  it("can deliver one canonical 16MiB event without charging its cache and page twice", async () => {
    const subscriber = subscribe();
    await vi.advanceTimersByTimeAsync(0);
    const empty = event(1, "");
    const overhead = Buffer.byteLength(agentSessionCanonicalJson(empty, true));
    events = [event(1, "x".repeat(MAX_OBSERVATION_EVENT_BYTES - overhead))];
    head = 1;
    publishAgentSessionObservationHint(database, scope, "observer-session", 1);
    await vi.advanceTimersByTimeAsync(25);
    expect((await subscriber.next).value?.seq).toBe(1);
    expect(getAgentSessionObserverMetrics().cacheBytes).toBeGreaterThan(
      MAX_OBSERVATION_EVENT_BYTES,
    );
    expect(getAgentSessionObserverMetrics().cacheBytes).toBeLessThan(
      MAX_OBSERVATION_EVENT_BYTES + 1024,
    );
    subscriber.controller.abort();
    await subscriber.iterator.return(undefined);
  });

  it("switches from durable to local live and back without ending the logical subscription", async () => {
    let live: AgentSessionLiveObservation | undefined;
    const listeners = new Set<(event: AgentSessionEventVO) => void>();
    const subscriber = subscribe({ getLive: () => live });
    await vi.advanceTimersByTimeAsync(0);
    live = {
      identity: {},
      transport: "remote-websocket",
      status: "idle",
      head: 0,
      persistedHead: 0,
      events: [],
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    await vi.advanceTimersByTimeAsync(500);
    expect(listeners.size).toBe(1);
    head = 1;
    events = [event(1)];
    live.head = 1;
    live.persistedHead = 1;
    for (const listener of listeners) listener(event(1));
    expect((await subscriber.next).value?.seq).toBe(1);
    const second = subscriber.iterator.next();
    pending.push(second.catch(() => {}));
    live = undefined;
    await vi.advanceTimersByTimeAsync(500);
    expect(listeners.size).toBe(0);
    events.push(event(3));
    head = 3;
    publishAgentSessionObservationHint(database, scope, "observer-session", 3);
    await vi.advanceTimersByTimeAsync(25);
    expect((await second).value?.seq).toBe(3);
  });

  it("does not advance a local cursor through missing unpersisted events", async () => {
    const local: AgentSessionLiveObservation = {
      identity: {},
      transport: "local-subprocess",
      status: "busy",
      head: 5,
      persistedHead: 0,
      events: [],
      subscribe: () => () => {},
    };
    mocks.read.mockImplementation(async () => ({
      ...record(),
      session: { ...record().session, transport: "local-subprocess" },
    }));
    const subscriber = subscribe({ getLive: () => local });
    await vi.advanceTimersByTimeAsync(0);
    await expect(subscriber.next).rejects.toThrow(/capacity/i);
    expect(mocks.page).not.toHaveBeenCalled();
  });

  it("fails explicitly when global memory pressure cannot retain a local unpersisted event", async () => {
    mocks.read.mockImplementation(async (_db, _scope, id: string) => ({
      ...record(id),
      session: {
        ...record(id).session,
        head: id === "local" ? 0 : 1,
        transport: id === "local" ? "local-subprocess" : "remote-websocket",
      },
    }));
    for (const [id, size] of [
      ["held-a", 16 * 1024 * 1024 - 2048],
      ["held-b", 15 * 1024 * 1024],
    ] as const) {
      const item = { ...event(1, "x".repeat(size)), sessionId: id };
      const live: AgentSessionLiveObservation = {
        identity: {},
        transport: "remote-websocket",
        status: "busy",
        head: 1,
        persistedHead: 1,
        events: [item],
        subscribe: () => () => {},
      };
      const subscriber = subscribe({ sessionId: id, getLive: () => live });
      await vi.advanceTimersByTimeAsync(0);
      expect((await subscriber.next).value?.seq).toBe(1);
    }
    const listeners = new Set<(event: AgentSessionEventVO) => void>();
    const live: AgentSessionLiveObservation = {
      identity: {},
      transport: "local-subprocess",
      status: "busy",
      head: 0,
      persistedHead: 0,
      events: [],
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const subscriber = subscribe({ sessionId: "local", getLive: () => live });
    await vi.advanceTimersByTimeAsync(0);
    const item = { ...event(1, "x".repeat(2 * 1024 * 1024)), sessionId: "local" };
    live.head = 1;
    live.events = [item];
    for (const listener of listeners) listener(item);
    await expect(subscriber.next).rejects.toThrow(/capacity/i);
    expect(mocks.page).not.toHaveBeenCalled();
    expect(getAgentSessionObserverMetrics().cacheBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
  });

  it("does not periodically read the database for a healthy local owner", async () => {
    const live: AgentSessionLiveObservation = {
      identity: {},
      transport: "remote-websocket",
      status: "idle",
      head: 0,
      persistedHead: 0,
      events: [],
      subscribe: () => () => {},
    };
    subscribe({ getLive: () => live });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.page).not.toHaveBeenCalled();
  });

  it("degrades after bounded readiness wait and catches up when a broker becomes ready later", async () => {
    vi.stubEnv("REDIS_URL", "redis://127.0.0.1:34026");
    let ready: (() => void) | undefined;
    mocks.hintReady = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const subscriber = subscribe();
    await vi.advanceTimersByTimeAsync(249);
    expect(mocks.read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.read).toHaveBeenCalledTimes(1);
    events = [event(1)];
    head = 1;
    ready?.();
    await vi.advanceTimersByTimeAsync(0);
    expect((await subscriber.next).value?.seq).toBe(1);
  });

  it("removes a cancelled private replay from the IO queue while another tab stays subscribed", async () => {
    head = 1;
    const finishes: Array<(value: { events: AgentSessionEventVO[]; hasMore: boolean }) => void> =
      [];
    mocks.page.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishes.push(resolve);
        }),
    );
    const subscribers = Array.from({ length: 5 }, () => subscribe());
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.page).toHaveBeenCalledTimes(4);
    expect(getAgentSessionObserverMetrics().waiting).toBe(1);
    subscribers[4]?.controller.abort();
    expect(await subscribers[4]?.next).toEqual({ value: undefined, done: true });
    for (const finish of finishes) finish({ events: [event(1)], hasMore: false });
    await Promise.all(subscribers.slice(0, 4).map((subscriber) => subscriber.next));
    expect(mocks.page).toHaveBeenCalledTimes(4);
  });

  it("stops a fatal source while a consumer remains paused at its last yielded event", async () => {
    head = 1;
    events = [event(1)];
    const subscriber = subscribe();
    await vi.advanceTimersByTimeAsync(0);
    expect((await subscriber.next).value?.seq).toBe(1);
    mocks.read.mockRejectedValue(new Error("synthetic durable read outage"));
    publishAgentSessionObservationHint(database, scope, "observer-session");
    await vi.advanceTimersByTimeAsync(70_000);
    const count = mocks.read.mock.calls.length;
    expect(count).toBe(7);
    // Failed source is unlinked for reconnect but its paused reader still
    // consumes one observer capacity slot until disposal.
    expect(getAgentSessionObserverMetrics().observers).toBe(1);
    for (let i = 0; i < 1_000; i++)
      publishAgentSessionObservationHint(database, scope, "observer-session", 2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mocks.read).toHaveBeenCalledTimes(count);
    await expect(subscriber.iterator.next()).rejects.toThrow("synthetic durable read outage");
  });

  it("does not lose row-only invalidation when a same-head progress hint is coalesced", async () => {
    vi.stubEnv("REDIS_URL", "redis://127.0.0.1:34026");
    head = 5;
    const live: AgentSessionLiveObservation = {
      identity: {},
      transport: "remote-websocket",
      status: "idle",
      head: 5,
      persistedHead: 5,
      events: [],
      subscribe: () => () => {},
    };
    const subscriber = subscribe({ afterSeq: 5, getLive: () => live });
    await vi.advanceTimersByTimeAsync(0);
    let unblock: (() => void) | undefined;
    const block = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let first = true;
    mocks.publish.mockImplementation(
      async (channel: string, hint: { head?: number; invalidate?: boolean }) => {
        if (first) {
          first = false;
          await block;
        }
        mocks.handlers.get(channel)?.(hint);
      },
    );
    const otherProcessDatabase = {};
    publishAgentSessionObservationHint(otherProcessDatabase, scope, "blocker", 1);
    publishAgentSessionObservationHint(otherProcessDatabase, scope, "observer-session", 5);
    publishAgentSessionObservationHint(otherProcessDatabase, scope, "observer-session");
    mocks.read.mockImplementation(async () => ({
      ...record(),
      session: { ...record().session, status: "ended" },
    }));
    unblock?.();
    await vi.advanceTimersByTimeAsync(25);
    expect(await subscriber.next).toEqual({ value: undefined, done: true });
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.publish.mock.calls.at(-1)?.[1]).toMatchObject({ head: 5, invalidate: true });
  });

  it("keeps failed paused consumers within the total observer capacity", async () => {
    head = 1;
    const generations = new Map<string, number>();
    mocks.read.mockImplementation(async (_db, _scope, id: string) => ({
      ...record(id),
      bindingGeneration: generations.get(id) ?? 1,
    }));
    mocks.page.mockImplementation(async (_db, _scope, input) => ({
      events: [{ ...event(1), sessionId: input.sessionId }],
      hasMore: false,
    }));
    for (let index = 0; index < 256; index++) {
      const sessionId = `retired-${index}`;
      const subscriber = subscribe({ sessionId });
      await vi.advanceTimersByTimeAsync(0);
      expect((await subscriber.next).value?.seq).toBe(1);
      generations.set(sessionId, 2);
      publishAgentSessionObservationHint(database, scope, sessionId);
      await vi.advanceTimersByTimeAsync(25);
    }
    expect(getAgentSessionObserverMetrics().observers).toBe(256);
    const extra = subscribe({ sessionId: "over-capacity" });
    await expect(extra.next).rejects.toThrow(/capacity/i);
    expect(mocks.read).toHaveBeenCalledTimes(512);
  });

  it("does not treat a live commit during a deferred metadata snapshot as history regression", async () => {
    head = 8;
    events = [event(8)];
    const listeners = new Set<(item: AgentSessionEventVO) => void>();
    const live: AgentSessionLiveObservation = {
      identity: {},
      transport: "remote-websocket",
      status: "idle",
      head: 8,
      persistedHead: 8,
      events,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const subscriber = subscribe({ afterSeq: 7, getLive: () => live });
    await vi.advanceTimersByTimeAsync(0);
    expect((await subscriber.next).value?.seq).toBe(8);
    const snapshot = record();
    let finish: ((value: StoredSessionObservation) => void) | undefined;
    mocks.read.mockImplementationOnce(
      () =>
        new Promise<StoredSessionObservation>((resolve) => {
          finish = resolve;
        }),
    );
    publishAgentSessionObservationHint(database, scope, "observer-session");
    await vi.advanceTimersByTimeAsync(25);
    expect(mocks.read).toHaveBeenCalledTimes(2);
    const next = subscriber.iterator.next();
    pending.push(next.catch(() => {}));
    head = 9;
    live.head = 9;
    live.persistedHead = 9;
    const ninth = event(9);
    events.push(ninth);
    for (const listener of listeners) listener(ninth);
    expect((await next).value?.seq).toBe(9);
    finish?.(snapshot);
    await vi.advanceTimersByTimeAsync(0);
    expect(listeners.size).toBe(1);
    const last = subscriber.iterator.next();
    pending.push(last.catch(() => {}));
    let settled = false;
    void last.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    for (const listener of listeners) listener(ninth);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    head = 10;
    live.head = 10;
    live.persistedHead = 10;
    const tenth = event(10);
    events.push(tenth);
    for (const listener of listeners) listener(tenth);
    expect((await last).value?.seq).toBe(10);
  });

  it("retries a terminal shared tail until its authoritative final event actually exists", async () => {
    mocks.read.mockImplementation(async () => ({
      ...record(),
      session: { ...record().session, status: head ? "ended" : "idle" },
    }));
    const subscriber = subscribe();
    await vi.advanceTimersByTimeAsync(0);
    head = 9;
    events = [event(6)];
    let settled = false;
    void subscriber.next.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    publishAgentSessionObservationHint(database, scope, "observer-session", 9);
    await vi.advanceTimersByTimeAsync(25);
    expect(settled).toBe(false);
    expect(mocks.page).toHaveBeenCalledTimes(1);
    events.push(event(9));
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await subscriber.next).value?.seq).toBe(6);
    expect((await subscriber.iterator.next()).value?.seq).toBe(9);
    expect(await subscriber.iterator.next()).toEqual({ value: undefined, done: true });
    expect(mocks.page.mock.calls.map((call) => call[2].afterSeq)).toEqual([0, 0]);
  });

  it.each(["empty", "partial"])(
    "does not advance a direct replay cursor when its %s last page misses the durable head",
    async (variant) => {
      head = 9;
      mocks.read.mockImplementation(async () => ({
        ...record(),
        session: { ...record().session, status: "ended" },
      }));
      mocks.page.mockResolvedValueOnce({ events: [event(6)], hasMore: true });
      mocks.page.mockResolvedValueOnce({
        events: variant === "empty" ? [] : [event(8)],
        hasMore: false,
      });
      const first = subscribe();
      await vi.advanceTimersByTimeAsync(0);
      expect((await first.next).value?.seq).toBe(6);
      await expect(first.iterator.next()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
      events = [event(6), event(8), event(9)];
      const recovered = subscribe({ afterSeq: 6 });
      await vi.advanceTimersByTimeAsync(0);
      expect((await recovered.next).value?.seq).toBe(8);
      expect((await recovered.iterator.next()).value?.seq).toBe(9);
      expect(await recovered.iterator.next()).toEqual({ value: undefined, done: true });
      expect(mocks.page.mock.calls.map((call) => call[2].afterSeq)).toEqual([0, 6, 6]);
    },
  );

  it("allows an empty terminal head0 when observing from the initial cursor", async () => {
    mocks.read.mockImplementation(async () => ({
      ...record(),
      session: { ...record().session, status: "ended" },
    }));
    const subscriber = subscribe({ afterSeq: -1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(await subscriber.next).toEqual({ value: undefined, done: true });
  });
});
