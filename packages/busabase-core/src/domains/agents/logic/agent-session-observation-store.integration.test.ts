import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type BusabaseDatabase, runWithBusabaseContext } from "../../../context";
import * as schema from "../../../db/schema";
import { busabaseAgentSessionEvents as events } from "../schema/agent-session-events";
import { busabaseAgentSessions as sessions } from "../schema/agent-sessions";
import {
  admitSessionCommand,
  appendJournalEvents,
  claimWriterLease,
  createJournalSession,
  releaseWriterLease,
  renewWriterLease,
  transitionSessionCommand,
  updateJournalRuntime,
} from "./agent-session-journal-store";
import { subscribeAgentSessionObservationHints } from "./agent-session-observation-signals";
import {
  agentSessionObservationEventBytes,
  DEFAULT_OBSERVATION_PAGE_BYTES,
  MAX_OBSERVATION_EVENT_BYTES,
  readSessionEventPage,
  readSessionObservation,
} from "./agent-session-observation-store";
import {
  acquireSessionLease,
  deleteSessionsBySlug,
  endRemoteSession,
  loadSessionEvents,
  loadSessionRuntime,
  persistSessionEvents,
  releaseSessionLease,
  renewSessionLease,
} from "./agent-session-store";

vi.mock("../../dump/logic/restore-activity", () => ({
  isRestoreAutomationBlocked: async () => false,
  selectOutsideRestoringSpaces: async (select: (ids: string[]) => unknown) => select([]),
}));

const scope = { spaceId: "observation-store-space", actorId: "observation-actor" };
const queries: Array<{ query: string; params: unknown[] }> = [];

describe("strict agent session observation — real PGlite", () => {
  let client: PGlite;
  let database: ReturnType<typeof drizzle<typeof schema>>;

  async function session(id: string, actorId: string | null = scope.actorId) {
    await database.insert(sessions).values({
      id,
      spaceId: scope.spaceId,
      actorId,
      slug: "synthetic:observation",
      agentName: "Synthetic observation",
      transport: "remote-websocket",
      status: "idle",
    });
  }

  async function event(sessionId: string, seq: number, text: string) {
    await database.insert(events).values({
      id: `observation_${sessionId}_${seq}`,
      sessionId,
      seq,
      kind: "acpUpdate",
      payload: { acpUpdate: { sessionUpdate: "agent_message_chunk", text } },
    });
  }

  beforeAll(async () => {
    client = await PGlite.create({ extensions: { pg_trgm } });
    database = drizzle({
      client,
      schema,
      logger: { logQuery: (query, params) => queries.push({ query, params }) },
    });
    await migrate(database, {
      migrationsFolder: path.resolve(
        import.meta.dirname,
        "../../../../../../apps/busabase/src/db/migrations",
      ),
    });
    await session("large-history");
    await database.execute(sql`insert into busabase_agent_session_events (id, session_id, seq, kind, payload)
      select 'observation_large_' || n, 'large-history', n, 'status', '{"status":"idle"}'::jsonb
      from generate_series(1, 100000) n`);
    await database.execute(sql`analyze busabase_agent_session_events`);
  });

  afterAll(async () => {
    await client?.close();
  });

  const run = <T>(operation: () => Promise<T>) =>
    runWithBusabaseContext(
      {
        db: database as unknown as BusabaseDatabase,
        spaceId: scope.spaceId,
        actorId: scope.actorId,
      },
      operation,
    );

  it("keeps permanent characterization of the old 4/7-query recovery path", async () => {
    for (const mode of ["legacy", "supervised"] as const) {
      await database
        .update(sessions)
        .set({ journalMode: mode, journalHead: 100_000 })
        .where(eq(sessions.id, "large-history"));
      queries.length = 0;
      const restored = await run(() => loadSessionRuntime("large-history"));
      expect(restored?.lastEventSeq).toBe(100_000);
      expect(queries).toHaveLength(mode === "legacy" ? 3 : 6);
      expect(await run(() => loadSessionEvents("large-history", 100_000))).toEqual([]);
      expect(queries).toHaveLength(mode === "legacy" ? 4 : 7);
    }
  });

  it("reads a 100k legacy head with one indexed statement and a supervised head without history aggregation", async () => {
    for (const mode of ["legacy", "supervised"] as const) {
      await database
        .update(sessions)
        .set({ journalMode: mode, journalHead: 100_000 })
        .where(eq(sessions.id, "large-history"));
      queries.length = 0;
      expect(await readSessionObservation(database, scope, "large-history")).toMatchObject({
        journalMode: mode,
        bindingGeneration: 1,
        session: { state: "present", sessionId: "large-history", status: "idle", head: 100_000 },
      });
      expect(queries).toHaveLength(1);
      const query = queries[0];
      expect(query?.query).toContain("busabase_agent_sessions.id");
      expect(query?.query).not.toMatch(/max\(|greatest\(|payload|session_commands/i);
      const plan = await client.query<Record<string, unknown>>(
        `explain (analyze, format json) ${query?.query}`,
        query?.params,
      );
      const serialized = JSON.stringify(plan.rows);
      expect(serialized).not.toContain('"Actual Rows":100000');
      expect(serialized).toContain('"Actual Rows":1');
      expect(serialized).toContain('"Index Name":"busabase_agent_session_events_session_seq_idx"');
      expect(serialized).toContain('"Scan Direction":"Backward"');
      if (mode === "supervised") expect(serialized).toContain('"Actual Loops":0');
    }
  });

  it("distinguishes missing and foreign scope without treating null actors as an actor wildcard", async () => {
    await session("null-actor", null);
    expect(await readSessionObservation(database, scope, "null-actor")).toBeNull();
    expect(
      await readSessionObservation(database, { ...scope, actorId: null }, "null-actor"),
    ).toMatchObject({ session: { head: 0 } });
    expect(
      await readSessionObservation(database, { ...scope, actorId: "other-actor" }, "large-history"),
    ).toBeNull();
    expect(
      await readSessionObservation(database, { ...scope, spaceId: "other-space" }, "large-history"),
    ).toBeNull();
    expect(await readSessionObservation(database, scope, "missing-session")).toBeNull();
    expect(
      await readSessionEventPage(
        database,
        { ...scope, actorId: "other-actor" },
        { sessionId: "large-history", afterSeq: -1 },
      ),
    ).toEqual({ events: [], hasMore: false });
  });

  it("paginates noncontiguous sequences through a captured head without skipping the continuation", async () => {
    await session("gaps");
    for (const seq of [1, 3, 9, 1_000]) await event("gaps", seq, `message-${seq}`);
    const first = await readSessionEventPage(database, scope, {
      sessionId: "gaps",
      afterSeq: -1,
      throughSeq: 9,
      limit: 2,
    });
    expect(first.events.map((item) => item.seq)).toEqual([1, 3]);
    expect(first.hasMore).toBe(true);
    const next = await readSessionEventPage(database, scope, {
      sessionId: "gaps",
      afterSeq: 3,
      throughSeq: 9,
      limit: 2,
    });
    expect(next.events.map((item) => item.seq)).toEqual([9]);
    expect(next.hasMore).toBe(false);
    const last = await readSessionEventPage(database, scope, {
      sessionId: "gaps",
      afterSeq: 9,
      limit: 2,
    });
    expect(last.events.map((item) => item.seq)).toEqual([1_000]);
  });

  it("caps event counts and avoids materializing payloads outside the selected byte prefix", async () => {
    await session("byte-pages");
    for (const seq of [1, 2, 3]) await event("byte-pages", seq, "x".repeat(700));
    queries.length = 0;
    const page = await readSessionEventPage(database, scope, {
      sessionId: "byte-pages",
      afterSeq: -1,
      maxBytes: 1_024,
    });
    expect(page.events.map((item) => item.seq)).toEqual([1]);
    expect(page.hasMore).toBe(true);
    expect(queries).toHaveLength(2);
    expect(queries[0]?.query).toContain("octet_length");
    expect(queries[1]?.params).toContain(1);
    expect(queries[1]?.params).not.toContain(2);
    expect(queries[1]?.params).not.toContain(3);
    const countCapped = await readSessionEventPage(database, scope, {
      sessionId: "large-history",
      afterSeq: 0,
      limit: 1_000,
    });
    expect(countCapped.events).toHaveLength(256);
    expect(countCapped.hasMore).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(countCapped.events))).toBeLessThan(
      DEFAULT_OBSERVATION_PAGE_BYTES,
    );
  });

  it("allows a supported large event alone and leaves following events recoverable", async () => {
    await session("large-event");
    await event("large-event", 1, "x".repeat(2 * 1024 * 1024));
    await event("large-event", 3, "after large event");
    const page = await readSessionEventPage(database, scope, {
      sessionId: "large-event",
      afterSeq: 0,
      maxBytes: 1_024,
    });
    expect(page.events.map((item) => item.seq)).toEqual([1]);
    expect(page.hasMore).toBe(true);
    const next = await readSessionEventPage(database, scope, {
      sessionId: "large-event",
      afterSeq: 1,
      maxBytes: 1_024,
    });
    expect(next.events.map((item) => item.seq)).toEqual([3]);
  });

  it("reports a too-large individual event instead of silently advancing the cursor", async () => {
    await session("unsupported-event");
    await event("unsupported-event", 1, "x".repeat(MAX_OBSERVATION_EVENT_BYTES));
    await expect(
      readSessionEventPage(database, scope, { sessionId: "unsupported-event", afterSeq: 0 }),
    ).rejects.toThrow(/supported replay size/);
    await expect(
      readSessionEventPage(database, scope, { sessionId: "unsupported-event", afterSeq: 0 }),
    ).rejects.toThrow(/supported replay size/);
  });

  it("preserves a valid 16MiB canonical event after adding its exact replay envelope", async () => {
    await session("canonical-boundary");
    const emptyContent = {
      kind: "acpUpdate",
      acpUpdate: { sessionUpdate: "agent_message_chunk", text: "" },
    };
    const text = "x".repeat(
      MAX_OBSERVATION_EVENT_BYTES - Buffer.byteLength(JSON.stringify(emptyContent)),
    );
    await event("canonical-boundary", 1, text);
    const page = await readSessionEventPage(database, scope, {
      sessionId: "canonical-boundary",
      afterSeq: 0,
    });
    expect(page.events).toHaveLength(1);
    const delivered = page.events[0];
    if (!delivered) throw new Error("Expected canonical boundary event");
    expect(agentSessionObservationEventBytes(delivered)).toBeGreaterThan(
      MAX_OBSERVATION_EVENT_BYTES,
    );
    expect(delivered.acpUpdate).toMatchObject({ text });
    expect(page.hasMore).toBe(false);
  });

  it("rejects invalid cursors/limits without issuing a statement", async () => {
    queries.length = 0;
    await expect(
      readSessionEventPage(database, scope, { sessionId: "gaps", afterSeq: Number.NaN }),
    ).rejects.toThrow();
    await expect(
      readSessionEventPage(database, scope, { sessionId: "gaps", afterSeq: -2 }),
    ).rejects.toThrow();
    await expect(
      readSessionEventPage(database, scope, { sessionId: "gaps", afterSeq: 0, maxBytes: 0 }),
    ).rejects.toThrow();
    expect(queries).toHaveLength(0);
  });

  it("propagates real driver statement failures rather than returning absent or empty history", async () => {
    await database
      .update(sessions)
      .set({ journalMode: "legacy" })
      .where(eq(sessions.id, "large-history"));
    await client.exec(
      "alter table busabase_agent_session_events rename to observation_hidden_events",
    );
    try {
      await expect(readSessionObservation(database, scope, "large-history")).rejects.toThrow();
      await expect(
        readSessionEventPage(database, scope, { sessionId: "large-history", afterSeq: 0 }),
      ).rejects.toThrow();
      // The new strict reads deliberately differ from the existing recovery
      // helpers: those still collapse a statement failure into null / [].
      expect(await run(() => loadSessionRuntime("large-history"))).toBeNull();
      expect(await run(() => loadSessionEvents("large-history", 0))).toEqual([]);
    } finally {
      await client.exec(
        "alter table observation_hidden_events rename to busabase_agent_session_events",
      );
    }
  });

  it("represents a confirmed terminal row even with an empty journal", async () => {
    await session("terminal-empty");
    await database
      .update(sessions)
      .set({ status: "ended" })
      .where(eq(sessions.id, "terminal-empty"));
    expect(await readSessionObservation(database, scope, "terminal-empty")).toMatchObject({
      session: { state: "present", status: "ended", head: 0 },
    });
    expect(
      await readSessionEventPage(database, scope, { sessionId: "terminal-empty", afterSeq: -1 }),
    ).toEqual({ events: [], hasMore: false });
  });

  it("publishes legacy progress/termination after commit and never publishes renewal or rejected writes", async () => {
    await session("publication");
    await database
      .update(sessions)
      .set({ slug: "synthetic:publication" })
      .where(eq(sessions.id, "publication"));
    let transactionActive = false;
    const publishedInsideTransaction: boolean[] = [];
    const originalTransaction = database.transaction.bind(database);
    const wrappedTransaction: typeof database.transaction = async (callback, config) => {
      transactionActive = true;
      try {
        return await originalTransaction(callback, config);
      } finally {
        transactionActive = false;
      }
    };
    const spy = vi.spyOn(database, "transaction").mockImplementation(wrappedTransaction);
    const subscription = subscribeAgentSessionObservationHints(
      database,
      scope,
      "publication",
      () => {
        publishedInsideTransaction.push(transactionActive);
      },
    );
    await subscription.ready;
    try {
      const event = {
        sessionId: "publication",
        seq: 1,
        kind: "status" as const,
        status: "idle" as const,
        at: new Date().toISOString(),
      };
      expect(await run(() => persistSessionEvents([event]))).toBe(true);
      expect(publishedInsideTransaction).toEqual([false]);
      expect((await readSessionObservation(database, scope, "publication"))?.session.head).toBe(1);
      const lease = await run(() => acquireSessionLease("publication", "publication-owner"));
      expect(lease).not.toBeNull();
      expect(publishedInsideTransaction).toEqual([false, false]);
      expect(
        await run(() =>
          renewSessionLease("publication", "publication-owner", lease?.fencingToken ?? 0),
        ),
      ).toBe(true);
      expect(publishedInsideTransaction).toHaveLength(2);
      expect(
        await run(() =>
          persistSessionEvents([{ ...event, seq: 3 }], { ownerId: "wrong-owner", fencingToken: 9 }),
        ),
      ).toBe(false);
      expect(publishedInsideTransaction).toHaveLength(2);
      expect(
        await run(() =>
          releaseSessionLease("publication", "publication-owner", lease?.fencingToken ?? 0),
        ),
      ).toBe(true);
      expect(await run(() => endRemoteSession("publication"))).toBe(true);
      expect(await run(() => deleteSessionsBySlug("synthetic:publication"))).toBe(1);
      expect(publishedInsideTransaction).toEqual([false, false, false, false, false]);
    } finally {
      subscription.release();
      spy.mockRestore();
    }
  });

  it("publishes supervised progress and receipts after commit while fencing stale writers and excluding renewals", async () => {
    const oldEnabled = process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED;
    const oldDrained = process.env.BUSABASE_AGENT_LEGACY_WRITERS_DRAINED;
    process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED = "true";
    process.env.BUSABASE_AGENT_LEGACY_WRITERS_DRAINED = "true";
    let transactionActive = false;
    const publications: boolean[] = [];
    const originalTransaction = database.transaction.bind(database);
    const wrappedTransaction: typeof database.transaction = async (callback, config) => {
      transactionActive = true;
      try {
        return await originalTransaction(callback, config);
      } finally {
        transactionActive = false;
      }
    };
    const spy = vi.spyOn(database, "transaction").mockImplementation(wrappedTransaction);
    const subscription = subscribeAgentSessionObservationHints(
      database,
      scope,
      "supervised-publication",
      () => {
        publications.push(transactionActive);
      },
    );
    await subscription.ready;
    try {
      const now = new Date().toISOString();
      await run(() =>
        createJournalSession(
          {
            id: "supervised-publication",
            slug: "synthetic:supervised-publication",
            agentName: "Synthetic supervised publication",
            transport: "remote-websocket",
            status: "idle",
            error: null,
            title: null,
            modelOption: null,
            createdAt: now,
            lastActivityAt: now,
          },
          scope,
        ),
      );
      const lease = await run(() =>
        claimWriterLease("supervised-publication", "supervised-owner", 45, scope),
      );
      if (!lease) throw new Error("Expected a synthetic writer lease");
      const inputs = [
        {
          identity: "supervised-observation-event",
          event: { kind: "status" as const, status: "idle" as const, at: now },
        },
      ];
      expect(
        (await run(() => appendJournalEvents("supervised-publication", inputs, lease, scope)))
          .outcome,
      ).toBe("committed");
      expect(publications).toEqual([false, false]);
      expect(await run(() => renewWriterLease("supervised-publication", lease, 45, scope))).toBe(
        true,
      );
      expect(publications).toHaveLength(2);
      expect(
        (
          await run(() =>
            admitSessionCommand(
              "supervised-publication",
              {
                commandId: "observation_command_1",
                kind: "prompt",
                payload: { text: "synthetic prompt" },
              },
              scope,
            ),
          )
        ).outcome,
      ).toBe("accepted");
      expect(
        await run(() =>
          transitionSessionCommand(
            "supervised-publication",
            "observation_command_1",
            ["queued"],
            "completed",
            lease,
            scope,
          ),
        ),
      ).toBe(true);
      expect(
        await run(() =>
          updateJournalRuntime(
            "supervised-publication",
            { status: "ended", executionState: "terminal" },
            lease,
            scope,
          ),
        ),
      ).toBe(true);
      expect(await run(() => releaseWriterLease("supervised-publication", lease, scope))).toBe(
        true,
      );
      expect(publications).toEqual([false, false, false, false, false, false]);
      expect(
        (await run(() => appendJournalEvents("supervised-publication", inputs, lease, scope)))
          .outcome,
      ).toBe("ownership_lost");
      expect(publications).toHaveLength(6);
    } finally {
      subscription.release();
      spy.mockRestore();
      if (oldEnabled === undefined) delete process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED;
      else process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED = oldEnabled;
      if (oldDrained === undefined) delete process.env.BUSABASE_AGENT_LEGACY_WRITERS_DRAINED;
      else process.env.BUSABASE_AGENT_LEGACY_WRITERS_DRAINED = oldDrained;
    }
  });
});
