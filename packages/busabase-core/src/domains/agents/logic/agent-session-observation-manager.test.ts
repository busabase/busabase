import type { AgentSessionEventVO } from "busabase-contract/domains/agents/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BusabaseDatabase, runWithBusabaseContext } from "../../../context";
import type { DbInstance } from "../../../db";
import type { AgentSessionScope } from "./agent-session-store";

const fixture = vi.hoisted(() => ({
  supervised: false,
  references: 0,
  rows: new Map<object, AgentSessionEventVO[]>(),
  read: vi.fn(),
  retain: vi.fn(),
}));
vi.mock("../../../db", async () => {
  const { getContextDb } = await import("../../../context");
  return { getDb: async () => getContextDb() };
});
vi.mock("./agent-session-observation-store", async (original) => ({
  ...(await original<typeof import("./agent-session-observation-store")>()),
  readSessionObservation: (...args: unknown[]) => fixture.read(...args),
  readSessionEventPage: async (
    database: object,
    _scope: unknown,
    input: { afterSeq: number; throughSeq?: number },
  ) => ({
    events: (fixture.rows.get(database) ?? []).filter(
      (event) =>
        event.seq > input.afterSeq &&
        (input.throughSeq === undefined || event.seq <= input.throughSeq),
    ),
    hasMore: false,
  }),
}));
vi.mock("./agent-session-journal-store", async (original) => ({
  ...(await original<typeof import("./agent-session-journal-store")>()),
  getJournalRuntime: async () => ({ journalMode: "supervised" }),
}));
vi.mock("./agent-session-supervisor", async (original) => ({
  ...(await original<typeof import("./agent-session-supervisor")>()),
  agentSessionSupervisorRequested: () => fixture.supervised,
  retainAgentSessionDemand: (...args: unknown[]) => fixture.retain(...args),
  registerAgentSessionSupervisorDriver: () => {},
}));

const { subscribeAgentSession } = await import("./agent-session-manager");
const { getAgentSessionObserverMetrics } = await import("./agent-session-observer");
const scope = { spaceId: "same-space", actorId: "same-actor" };
const sessionId = "same-session";
const databaseA = {} as DbInstance;
const databaseB = {} as DbInstance;
const event: AgentSessionEventVO = {
  sessionId,
  seq: 1,
  kind: "acpUpdate",
  at: "2026-11-27T00:00:00.000Z",
  acpUpdate: { sessionUpdate: "agent_message_chunk", text: "DB A private message" },
};
const controllers: AbortController[] = [];
const iterators: AsyncGenerator<AgentSessionEventVO>[] = [];
const pending: Promise<unknown>[] = [];
const liveSessions = () => {
  const globals = globalThis as typeof globalThis & {
    __busabaseAgentSessions?: Map<string, unknown>;
  };
  if (!globals.__busabaseAgentSessions) globals.__busabaseAgentSessions = new Map();
  return globals.__busabaseAgentSessions;
};

function live(database: DbInstance | undefined) {
  const listeners = new Set<(event: AgentSessionEventVO) => void>();
  liveSessions().set(sessionId, {
    id: sessionId,
    database,
    ...scope,
    transport: "remote-websocket",
    status: "idle",
    closed: false,
    seq: 1,
    persistedSeq: 1,
    buffer: [event],
    listeners,
  });
  return listeners;
}
function subscribe(database: DbInstance, owner: AgentSessionScope = scope) {
  const controller = new AbortController();
  controllers.push(controller);
  const iterator = subscribeAgentSession(sessionId, 0, controller.signal);
  iterators.push(iterator);
  const next = runWithBusabaseContext(
    {
      db: database as BusabaseDatabase,
      spaceId: owner.spaceId,
      actorId: owner.actorId ?? undefined,
    },
    () => iterator.next(),
  );
  pending.push(next.catch(() => {}));
  return { controller, iterator, next };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("REDIS_URL", "");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  (
    globalThis as typeof globalThis & { __busabaseAgentSessions?: Map<string, unknown> }
  ).__busabaseAgentSessions = new Map();
  fixture.supervised = false;
  fixture.references = 0;
  fixture.rows.clear();
  fixture.rows.set(databaseA, [event]);
  fixture.rows.set(databaseB, []);
  fixture.read
    .mockReset()
    .mockImplementation(async (database: object, owner: AgentSessionScope) => {
      if (owner.spaceId !== scope.spaceId || owner.actorId !== scope.actorId) return null;
      return {
        journalMode: "supervised",
        bindingGeneration: 1,
        session: {
          state: "present",
          sessionId,
          transport: "remote-websocket",
          status: "idle",
          head: fixture.rows.get(database)?.at(-1)?.seq ?? 0,
        },
      };
    });
  fixture.retain.mockReset().mockImplementation(async () => {
    fixture.references += 1;
    let released = false;
    return () => {
      if (!released) fixture.references -= 1;
      released = true;
    };
  });
});
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  for (const iterator of iterators.splice(0)) await iterator.return(undefined).catch(() => {});
  await Promise.all(pending.splice(0));
  expect(fixture.references).toBe(0);
  expect(getAgentSessionObserverMetrics()).toEqual({
    observers: 0,
    inflight: 0,
    waiting: 0,
    cacheBytes: 0,
  });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("manager observation identity and paused cancellation", () => {
  it("never attaches another database's live buffer even when all scoped identifiers match", async () => {
    const listeners = live(databaseA);
    const own = subscribe(databaseA);
    await vi.advanceTimersByTimeAsync(0);
    expect((await own.next).value?.acpUpdate).toEqual(event.acpUpdate);
    const other = subscribe(databaseB);
    let settled = false;
    void other.next.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(listeners.size).toBe(1);
    expect(fixture.read.mock.calls.some(([database]) => database === databaseB)).toBe(true);
    other.controller.abort();
    expect((await other.next).done).toBe(true);
  });

  it("declines a legacy live object whose database identity is unknown", async () => {
    const listeners = live(undefined);
    const subscriber = subscribe(databaseB);
    await vi.advanceTimersByTimeAsync(0);
    expect(listeners.size).toBe(0);
    subscriber.controller.abort();
    expect((await subscriber.next).done).toBe(true);
  });

  it("keeps missing and foreign actor scope from observing a live buffer", async () => {
    const listeners = live(databaseA);
    const subscriber = subscribe(databaseA, { ...scope, actorId: "foreign-actor" });
    const rejected = expect(subscriber.next).rejects.toMatchObject({ code: "NOT_FOUND" });
    await vi.advanceTimersByTimeAsync(0);
    await rejected;
    expect(listeners.size).toBe(0);
  });

  it("releases supervised demand on abort while the outer generator is paused at a delegated yield", async () => {
    fixture.supervised = true;
    const subscriber = subscribe(databaseA);
    await vi.advanceTimersByTimeAsync(0);
    expect((await subscriber.next).value?.seq).toBe(1);
    expect(fixture.references).toBe(1);
    expect(fixture.retain).toHaveBeenCalledExactlyOnceWith(sessionId, scope);
    subscriber.controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    // Deliberately no next()/return(): a browser stopped consuming this yield.
    expect(fixture.references).toBe(0);
    expect(getAgentSessionObserverMetrics().observers).toBe(0);
    expect((await subscriber.iterator.next()).done).toBe(true);
    expect(fixture.references).toBe(0);
  });
});
