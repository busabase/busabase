import { rmSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runWithMemberContext } from "../../../context";
import { type Database, getDb } from "../../../db";
import {
  acprouterAgentSessionEvents,
  acprouterAgentSessions,
  acprouterAgents,
} from "../../../db/schema";
import {
  appendSessionEvent,
  getSessionEventMaxSeq,
  getSessionHistoryManifest,
  listSessionEventPage,
  listSessionEvents,
  MAX_EVENTS_PER_SESSION,
  maybeSweepAgentSessionEvents,
  OPPORTUNISTIC_SWEEP_INTERVAL_MS,
  RETENTION_WINDOW_MS,
  readSessionHistoryPage,
  setSessionEventSweepOnSessionStart,
  sweepAgentSessionEvents,
} from "./session-events-logic";
import {
  emitSessionUpdate,
  flushSessionEvents,
  isDiagnosticAgentMessageChunk,
  stopWatchingSession,
  watchSession,
} from "./session-relay-registry";
import { insertActiveSession } from "./session-status-logic";

const SCRATCH_DIR = ".data/session-events-logic-test";

/**
 * Real PGLite, same shape as `agents-logic.integration.test.ts` — the
 * house style for this domain. Proves task #12's core promise: a real
 * session's events land in `acprouter_agent_session_events` in the right
 * order with the right `seq`, the retention sweep actually deletes rows
 * (both the age-based and per-session-cap paths), and history reads back in
 * order.
 */
describe("session-events-logic", () => {
  let db: Database;

  beforeAll(async () => {
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
    process.env.PG_DATABASE_URL = `pglite://${SCRATCH_DIR}`;
    db = await getDb({
      migrationsFolder: path.resolve(
        __dirname,
        "../../../../../../apps/acprouter/src/db/migrations",
      ),
    });
  });

  afterAll(() => {
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.delete(acprouterAgentSessionEvents);
    await db.delete(acprouterAgentSessions);
    await db.delete(acprouterAgents);
  });

  let agentCounter = 0;
  async function createAgent(): Promise<string> {
    agentCounter += 1;
    const id = `agt_test_${agentCounter}`;
    await db.insert(acprouterAgents).values({
      id,
      ownerId: "local",
      machineId: null,
      kind: "remote-acp",
      label: "Test Agent",
      status: "connected",
    });
    return id;
  }

  async function createSession(): Promise<string> {
    const agentId = await createAgent();
    const sessionId = `sess_${agentId}`;
    await insertActiveSession(db, { id: sessionId, agentId, consumerId: null });
    return sessionId;
  }

  /** Same as `createAgent`, parameterized by owner — used only by the
   *  tenant-scoping tests below, which need a specific, asserted ownerId
   *  rather than the module-default `"local"`. */
  async function createAgentForOwner(ownerId: string): Promise<string> {
    agentCounter += 1;
    const id = `agt_owner_test_${agentCounter}`;
    await db.insert(acprouterAgents).values({
      id,
      ownerId,
      machineId: null,
      kind: "remote-acp",
      label: "Test Agent",
      status: "connected",
    });
    return id;
  }

  async function createSessionForOwner(ownerId: string): Promise<string> {
    const agentId = await createAgentForOwner(ownerId);
    const sessionId = `sess_${agentId}`;
    await insertActiveSession(db, { id: sessionId, agentId, consumerId: null });
    return sessionId;
  }

  it("drops id-less Codex warning chunks before they become assistant output", async () => {
    const sessionId = await createSession();
    const diagnostic = {
      sessionUpdate: "agent_message_chunk" as const,
      content: {
        type: "text" as const,
        text: "Warning: Model metadata for `gpt-6.1-sol` not found.\n\n",
      },
    };
    const normal = {
      sessionUpdate: "agent_message_chunk" as const,
      messageId: "assistant-1",
      content: { type: "text" as const, text: "ACP_MOONROUTER_OK" },
    };

    expect(isDiagnosticAgentMessageChunk(diagnostic)).toBe(true);
    expect(isDiagnosticAgentMessageChunk(normal)).toBe(false);

    const watcher = watchSession(sessionId);
    emitSessionUpdate(Promise.resolve(db), sessionId, diagnostic);
    emitSessionUpdate(Promise.resolve(db), sessionId, normal);
    const next = await watcher.next();
    expect(next.value).toEqual({ type: "session_update", update: normal });
    stopWatchingSession(sessionId);
    await flushSessionEvents(sessionId);

    expect(await listSessionEvents(db, sessionId)).toEqual([
      { type: "session_update", update: normal },
    ]);
  });

  it("appendSessionEvent persists real rows, and listSessionEvents reads them back in seq order regardless of insertion order", async () => {
    const sessionId = await createSession();

    // Deliberately inserted out of seq order — `listSessionEvents` must sort
    // by `seq`, not rely on insertion/row order.
    await appendSessionEvent(db, sessionId, 2, {
      type: "session_update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } },
    });
    await appendSessionEvent(db, sessionId, 1, {
      type: "session_update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello " } },
    });
    await appendSessionEvent(db, sessionId, 3, { type: "turn_ended", stopReason: "end_turn" });

    const events = await listSessionEvents(db, sessionId);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      type: "session_update",
      update: { content: { text: "hello " } },
    });
    expect(events[1]).toMatchObject({
      type: "session_update",
      update: { content: { text: "world" } },
    });
    expect(events[2]).toEqual({ type: "turn_ended", stopReason: "end_turn" });
  });

  it("listSessionEvents only returns rows for the requested session, never another session's", async () => {
    const sessionA = await createSession();
    const sessionB = await createSession();

    await appendSessionEvent(db, sessionA, 1, { type: "turn_ended", stopReason: "end_turn" });
    await appendSessionEvent(db, sessionB, 1, {
      type: "session_ended",
      reason: "unrelated session",
    });

    expect(await listSessionEvents(db, sessionA)).toEqual([
      { type: "turn_ended", stopReason: "end_turn" },
    ]);
    expect(await listSessionEvents(db, sessionB)).toEqual([
      { type: "session_ended", reason: "unrelated session" },
    ]);
  });

  it("reads the Router recovery cache in bounded keyset pages", async () => {
    const sessionId = await createSession();
    for (let seq = 1; seq <= 300; seq += 1) {
      await appendSessionEvent(db, sessionId, seq, {
        type: "session_update",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" } },
      });
    }

    const first = await listSessionEventPage(db, sessionId, 0, 128);
    expect(first.events).toHaveLength(128);
    expect(first.nextAfterSeq).toBe(128);
    const second = await listSessionEventPage(db, sessionId, first.nextAfterSeq ?? 0, 128);
    expect(second.events).toHaveLength(128);
    expect(second.nextAfterSeq).toBe(256);
    const third = await listSessionEventPage(db, sessionId, second.nextAfterSeq ?? 0, 128);
    expect(third.events).toHaveLength(44);
    expect(third.nextAfterSeq).toBeNull();
  });

  it("the unique (sessionId, seq) index rejects a real seq collision — proves seq really is the identity of an event, not just a display field", async () => {
    const sessionId = await createSession();
    await appendSessionEvent(db, sessionId, 1, { type: "turn_ended", stopReason: "end_turn" });
    await expect(
      appendSessionEvent(db, sessionId, 1, { type: "session_ended", reason: "duplicate seq" }),
    ).rejects.toThrow();
  });

  describe("listSessionEvents tenant scoping", () => {
    /**
     * Regression coverage for the gap flagged directly against this
     * function: `listSessionEvents(db, sessionId)` used to take only a bare
     * `sessionId` with zero check that the session's agent belongs to the
     * caller, so tenant B could read tenant A's session history (`sessions.
     * history`'s backing function) just by knowing (or guessing) tenant A's
     * `sessionId`. Same cross-tenant regression shape as
     * `machines-logic.integration.test.ts`'s own ownerId test.
     */
    it("a different tenant cannot read another tenant's session history — rejects NOT_FOUND instead of leaking it", async () => {
      const sessionId = await createSessionForOwner("tenant-a");
      await appendSessionEvent(db, sessionId, 1, { type: "turn_ended", stopReason: "end_turn" });

      await expect(
        runWithMemberContext({ db, ownerId: "tenant-b" }, () => listSessionEvents(db, sessionId)),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("the owning tenant can still read its own session history", async () => {
      const sessionId = await createSessionForOwner("tenant-a");
      await appendSessionEvent(db, sessionId, 1, { type: "turn_ended", stopReason: "end_turn" });

      const events = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
        listSessionEvents(db, sessionId),
      );
      expect(events).toEqual([{ type: "turn_ended", stopReason: "end_turn" }]);
    });

    it("an unrecognized sessionId rejects NOT_FOUND regardless of the caller's tenant", async () => {
      await expect(
        runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
          listSessionEvents(db, "sess_does_not_exist"),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  it("freezes opaque recovery cursors and exposes retention gaps without resetting sequence", async () => {
    const sessionId = await createSession();
    for (let seq = 1; seq <= 5; seq++)
      await appendSessionEvent(db, sessionId, seq, { type: "turn_ended", stopReason: "end_turn" });
    const first = await readSessionHistoryPage(db, { sessionId, limit: 2 });
    await appendSessionEvent(db, sessionId, 6, { type: "turn_ended", stopReason: "end_turn" });
    const next = await readSessionHistoryPage(db, {
      sessionId,
      cursor: first.nextCursor ?? undefined,
      limit: 256,
    });
    expect(next.throughSeq).toBe(5);
    expect(next.sequences).toEqual([3, 4, 5]);
    const other = await createSession();
    await expect(
      readSessionHistoryPage(db, { sessionId: other, cursor: first.nextCursor ?? undefined }),
    ).rejects.toThrow("HISTORY_CURSOR_INVALID");
    await db
      .update(acprouterAgentSessionEvents)
      .set({ createdAt: new Date(Date.now() - RETENTION_WINDOW_MS - 1000) })
      .where(eq(acprouterAgentSessionEvents.sessionId, sessionId));
    await sweepAgentSessionEvents(db);
    const manifest = await getSessionHistoryManifest(db, sessionId);
    expect(manifest).toMatchObject({ coverage: "gap", throughSeq: 6, retainedFromSeq: 7 });
    expect(await getSessionEventMaxSeq(db, sessionId)).toBe(6);
    await expect(
      readSessionHistoryPage(db, { sessionId, cursor: first.nextCursor ?? undefined }),
    ).rejects.toThrow("HISTORY_GAP");
  });

  describe("sweepAgentSessionEvents", () => {
    it("deletes rows older than the retention window and leaves recent rows untouched, using real backdated createdAt values", async () => {
      const sessionId = await createSession();

      const oldId = "sev_old";
      const recentId = "sev_recent";
      const oldCreatedAt = new Date(Date.now() - RETENTION_WINDOW_MS - 60_000); // 1 minute past the window
      const recentCreatedAt = new Date(Date.now() - 60_000); // 1 minute old, well inside the window

      await db.insert(acprouterAgentSessionEvents).values([
        {
          id: oldId,
          sessionId,
          seq: 1,
          eventType: "turn_ended",
          payload: { type: "turn_ended", stopReason: "end_turn" },
          createdAt: oldCreatedAt,
        },
        {
          id: recentId,
          sessionId,
          seq: 2,
          eventType: "turn_ended",
          payload: { type: "turn_ended", stopReason: "end_turn" },
          createdAt: recentCreatedAt,
        },
      ]);

      const result = await sweepAgentSessionEvents(db);
      expect(result.deletedByAge).toBeGreaterThanOrEqual(1);

      await expect(listSessionEvents(db, sessionId)).rejects.toThrow("HISTORY_GAP");
      const remaining = await readSessionHistoryPage(db, { sessionId });
      expect(remaining.events).toHaveLength(1);
      expect(remaining.coverage).toBe("gap");

      const idsById = await db
        .select({ id: acprouterAgentSessionEvents.id })
        .from(acprouterAgentSessionEvents);
      expect(idsById.map((row) => row.id)).toEqual([recentId]);
      expect(idsById.map((row) => row.id)).not.toContain(oldId);
    });

    it("caps events per session independent of age — a session with more than MAX_EVENTS_PER_SESSION rows loses only the oldest excess, keeping the newest MAX_EVENTS_PER_SESSION", async () => {
      const sessionId = await createSession();
      const total = MAX_EVENTS_PER_SESSION + 25;
      const now = new Date();

      const rows = Array.from({ length: total }, (_, i) => ({
        id: `sev_cap_${i}`,
        sessionId,
        seq: i + 1,
        eventType: "turn_ended",
        payload: { type: "turn_ended" as const, stopReason: "end_turn" as const },
        createdAt: now, // all well within the retention window — only the cap should act
      }));
      // Insert in batches — a single 5000+ row VALUES statement is needlessly slow for a test.
      const BATCH = 500;
      for (let i = 0; i < rows.length; i += BATCH) {
        await db.insert(acprouterAgentSessionEvents).values(rows.slice(i, i + BATCH));
      }
      // Rows inserted directly skip `appendSessionEvent`; set the head it maintains.
      await db
        .update(acprouterAgentSessions)
        .set({ eventHeadSeq: total })
        .where(eq(acprouterAgentSessions.id, sessionId));

      const result = await sweepAgentSessionEvents(db);
      expect(result.deletedByCap).toBe(25);

      await expect(listSessionEvents(db, sessionId)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      const remaining = [];
      let cursor: string | undefined;
      while (true) {
        const page = await readSessionHistoryPage(db, { sessionId, cursor, limit: 256 });
        remaining.push(...page.events);
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect(remaining).toHaveLength(MAX_EVENTS_PER_SESSION);

      // The oldest 25 (seq 1..25) are the ones that should be gone — the
      // sweep keeps the NEWEST MAX_EVENTS_PER_SESSION, i.e. seq 26..total.
      const remainingSeqs = await db
        .select({ seq: acprouterAgentSessionEvents.seq })
        .from(acprouterAgentSessionEvents)
        .where(eq(acprouterAgentSessionEvents.sessionId, sessionId));
      expect(Math.min(...remainingSeqs.map((row) => row.seq))).toBe(26);
      expect(Math.max(...remainingSeqs.map((row) => row.seq))).toBe(total);
    });

    it("drains a large backlog in bounded batches, reporting hasMore until done, and folds every batch into retainedFromSeq", async () => {
      const sessions = [await createSession(), await createSession()];
      const old = new Date(Date.now() - RETENTION_WINDOW_MS - 60_000);
      for (const [n, sessionId] of sessions.entries()) {
        await db.insert(acprouterAgentSessionEvents).values(
          Array.from({ length: 30 }, (_, i) => ({
            id: `sev_drain_${n}_${i}`,
            sessionId,
            seq: i + 1,
            eventType: "turn_ended",
            payload: { type: "turn_ended" as const, stopReason: "end_turn" as const },
            createdAt: new Date(old.getTime() - (30 - i) * 1000),
          })),
        );
      }
      const first = await sweepAgentSessionEvents(db, { batchSize: 7, maxRows: 25 });
      expect(first).toEqual({ deletedByAge: 25, deletedByCap: 0, hasMore: true });
      let total = first.deletedByAge;
      for (;;) {
        const next = await sweepAgentSessionEvents(db, { batchSize: 7, maxRows: 25 });
        total += next.deletedByAge;
        if (!next.hasMore) break;
      }
      expect(total).toBe(60);
      for (const sessionId of sessions) {
        const manifest = await getSessionHistoryManifest(db, sessionId);
        expect(manifest).toMatchObject({ retainedFromSeq: 31, throughSeq: 30 });
      }
    });

    it("trims an overflowing session over several bounded calls and only then advances retainedFromSeq", async () => {
      const sessionId = await createSession();
      const total = MAX_EVENTS_PER_SESSION + 40;
      const rows = Array.from({ length: total }, (_, i) => ({
        id: `sev_capb_${i}`,
        sessionId,
        seq: i + 1,
        eventType: "turn_ended",
        payload: { type: "turn_ended" as const, stopReason: "end_turn" as const },
      }));
      for (let i = 0; i < rows.length; i += 500)
        await db.insert(acprouterAgentSessionEvents).values(rows.slice(i, i + 500));
      await db
        .update(acprouterAgentSessions)
        .set({ eventHeadSeq: total })
        .where(eq(acprouterAgentSessions.id, sessionId));

      const first = await sweepAgentSessionEvents(db, { batchSize: 10, maxRows: 30 });
      expect(first).toMatchObject({ deletedByCap: 30, hasMore: true });
      expect((await getSessionHistoryManifest(db, sessionId)).retainedFromSeq).toBe(31);
      const [session] = await db
        .select({ retained: acprouterAgentSessions.retainedFromSeq })
        .from(acprouterAgentSessions)
        .where(eq(acprouterAgentSessions.id, sessionId));
      expect(session?.retained).toBe(1);
      const second = await sweepAgentSessionEvents(db, { batchSize: 10, maxRows: 30 });
      expect(second).toMatchObject({ deletedByCap: 10, hasMore: false });
      const [after] = await db
        .select({ retained: acprouterAgentSessions.retainedFromSeq })
        .from(acprouterAgentSessions)
        .where(eq(acprouterAgentSessions.id, sessionId));
      expect(after?.retained).toBe(41);
      expect(await sweepAgentSessionEvents(db)).toEqual({
        deletedByAge: 0,
        deletedByCap: 0,
        hasMore: false,
      });
    });

    it("the session-start sweep is throttled, single-flight, and can be switched off by a host with a scheduler", async () => {
      const t0 = Date.now() + 365 * 24 * 60 * 60 * 1000;
      expect(maybeSweepAgentSessionEvents(db, t0)).toBe(true);
      // In flight, and inside the interval: neither starts another.
      expect(maybeSweepAgentSessionEvents(db, t0 + 1)).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(maybeSweepAgentSessionEvents(db, t0 + 1000)).toBe(false);
      expect(maybeSweepAgentSessionEvents(db, t0 + OPPORTUNISTIC_SWEEP_INTERVAL_MS + 1)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 200));
      setSessionEventSweepOnSessionStart(false);
      try {
        expect(maybeSweepAgentSessionEvents(db, t0 + 10 * OPPORTUNISTIC_SWEEP_INTERVAL_MS)).toBe(
          false,
        );
      } finally {
        setSessionEventSweepOnSessionStart(true);
      }
    });

    it("a session well under the cap and well within the retention window is left completely alone", async () => {
      const sessionId = await createSession();
      await appendSessionEvent(db, sessionId, 1, { type: "turn_ended", stopReason: "end_turn" });
      await appendSessionEvent(db, sessionId, 2, { type: "session_ended", reason: "done" });

      const result = await sweepAgentSessionEvents(db);
      expect(result).toEqual({ deletedByAge: 0, deletedByCap: 0, hasMore: false });
      expect(await listSessionEvents(db, sessionId)).toHaveLength(2);
    });
  });
});
