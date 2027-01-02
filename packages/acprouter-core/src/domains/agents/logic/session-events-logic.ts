import {
  type AgentSessionStreamEventVO,
  AgentSessionStreamEventVOSchema,
} from "@acprouter/contract";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, gt, lte, sql } from "drizzle-orm";
import { generateNanoID } from "openlib/nanoid";
import type { Database } from "../../../db";
import { acprouterAgentSessionEvents } from "../schema/agent-session-events";
import { acprouterAgentSessions } from "../schema/agent-sessions";
import { getAgentById } from "./agents-logic";
import { decodeRouterHistoryCursor, encodeRouterHistoryCursor } from "./history-cursor";
import { getSessionAgentId } from "./session-status-logic";

/**
 * Owns every write to and read from `acprouterAgentSessionEvents` — the
 * append-only persistence path spec §9 Phase 1 point 7 calls out by name
 * ("ship the retention policy in the same pass"). `session-relay-registry.ts`
 * calls `appendSessionEvent` as a fire-and-forget side effect of every event
 * it relays; nothing here ever gates that relay.
 */

/** `payload` stores the EXACT `AgentSessionStreamEventVO` shape the browser receives (see that type's own doc comment) — reusing it rather than inventing a second shape is what makes `listSessionEvents` below able to hand history straight back to the same UI reducer (`use-agent-session.ts`'s `applyEvent`) with zero translation. */
export async function appendSessionEvent(
  db: Database,
  sessionId: string,
  seq: number,
  event: AgentSessionStreamEventVO,
): Promise<void> {
  await db.insert(acprouterAgentSessionEvents).values({
    id: generateNanoID("sev_"),
    sessionId,
    seq,
    eventType: event.type,
    payload: event,
  });
  await db
    .update(acprouterAgentSessions)
    .set({ eventHeadSeq: sql`greatest(${acprouterAgentSessions.eventHeadSeq}, ${seq})` })
    .where(eq(acprouterAgentSessions.id, sessionId));
}

/** Seeds the relay's counter when an existing session survives a Router restart. */
export async function getSessionEventMaxSeq(db: Database, sessionId: string): Promise<number> {
  const [row] = await db
    .select({ seq: acprouterAgentSessionEvents.seq })
    .from(acprouterAgentSessionEvents)
    .where(eq(acprouterAgentSessionEvents.sessionId, sessionId))
    .orderBy(desc(acprouterAgentSessionEvents.seq))
    .limit(1);
  const [session] = await db
    .select({ seq: acprouterAgentSessions.eventHeadSeq })
    .from(acprouterAgentSessions)
    .where(eq(acprouterAgentSessions.id, sessionId))
    .limit(1);
  return Math.max(row?.seq ?? 0, session?.seq ?? 0);
}

/**
 * Real persisted history, in emission order — the read-back half of task
 * #12 (step 3): a `logic/` function backing the `sessions.history` oRPC
 * procedure. `AgentSessionStreamEventVOSchema.parse` re-validates each row
 * rather than trusting the JSONB blob blindly, catching drift between what
 * was written and what the current build's VO shape expects.
 *
 * `sessionId` alone carries no tenant information, so this first resolves
 * the session's owning agent (`getSessionAgentId`) and confirms it's the
 * caller's own (`getAgentById`, scoped to `resolveOwnerId()`) before
 * returning anything. Throws the same `NOT_FOUND` for "no such session" and
 * "session belongs to another tenant" — distinguishing them would leak
 * whether a given session id exists for someone else's agent.
 */
export async function listSessionEvents(
  db: Database,
  sessionId: string,
): Promise<AgentSessionStreamEventVO[]> {
  const agentId = await getSessionAgentId(db, sessionId);
  if (!agentId || !(await getAgentById(db, agentId))) {
    throw new ORPCError("NOT_FOUND", {
      message: `No session registered with id "${sessionId}".`,
    });
  }

  const page = await listSessionEventPage(db, sessionId, 0, 256);
  if (page.nextAfterSeq !== null)
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "History requires bounded historyPage pagination.",
    });
  if (!(await getAgentById(db, agentId))) throw new ORPCError("NOT_FOUND");
  return page.events;
}

/** Read the Router recovery cache in bounded keyset pages. Product history is
 * owned by Buda; this helper exists only for a reconnecting ACP consumer and
 * never issues an unbounded journal query. */
export async function listSessionEventPage(
  db: Database,
  sessionId: string,
  afterSeq = 0,
  limit = 256,
  throughSeq?: number,
): Promise<{
  events: AgentSessionStreamEventVO[];
  nextAfterSeq: number | null;
  sequences: number[];
}> {
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isFinite(limit))
    throw new ORPCError("BAD_REQUEST", { message: "Invalid history page boundary." });
  const boundedLimit = Math.min(Math.max(Math.floor(limit), 1), 256);
  const candidates = await db
    .select({
      seq: acprouterAgentSessionEvents.seq,
      bytes: sql<number>`octet_length(${acprouterAgentSessionEvents.payload}::text) + 1024`,
    })
    .from(acprouterAgentSessionEvents)
    .where(
      and(
        eq(acprouterAgentSessionEvents.sessionId, sessionId),
        gt(acprouterAgentSessionEvents.seq, afterSeq),
        ...(throughSeq === undefined ? [] : [lte(acprouterAgentSessionEvents.seq, throughSeq)]),
      ),
    )
    .orderBy(asc(acprouterAgentSessionEvents.seq))
    .limit(boundedLimit + 1);
  let total = 2048;
  let end = afterSeq;
  let n = 0;
  for (const candidate of candidates.slice(0, boundedLimit)) {
    if (total + candidate.bytes > 256 * 1024) {
      if (n === 0)
        throw new ORPCError("PRECONDITION_FAILED", {
          message: `HISTORY_RECORD_TOO_LARGE: recovery record ${candidate.seq} requires explicit source recovery.`,
        });
      break;
    }
    total += candidate.bytes;
    end = candidate.seq;
    n++;
  }
  const rows = n
    ? await db
        .select({
          seq: acprouterAgentSessionEvents.seq,
          payload: acprouterAgentSessionEvents.payload,
        })
        .from(acprouterAgentSessionEvents)
        .where(
          and(
            eq(acprouterAgentSessionEvents.sessionId, sessionId),
            gt(acprouterAgentSessionEvents.seq, afterSeq),
            lte(acprouterAgentSessionEvents.seq, end),
          ),
        )
        .orderBy(asc(acprouterAgentSessionEvents.seq))
        .limit(n)
    : [];
  let expected = afterSeq + 1;
  for (const row of rows) {
    if (row.seq !== expected++)
      throw new ORPCError("PRECONDITION_FAILED", {
        message: "HISTORY_GAP: the Router cache has a missing sequence.",
      });
  }
  return {
    events: rows.map((row) => AgentSessionStreamEventVOSchema.parse(row.payload)),
    sequences: rows.map((row) => row.seq),
    nextAfterSeq: candidates.length > rows.length ? (rows.at(-1)?.seq ?? null) : null,
  };
}

export async function getSessionHistoryManifest(db: Database, sessionId: string) {
  const [session] = await db
    .select({
      createdAt: acprouterAgentSessions.createdAt,
      retained: acprouterAgentSessions.retainedFromSeq,
    })
    .from(acprouterAgentSessions)
    .where(eq(acprouterAgentSessions.id, sessionId))
    .limit(1);
  if (!session) throw new ORPCError("NOT_FOUND");
  const [first] = await db
    .select({ seq: acprouterAgentSessionEvents.seq })
    .from(acprouterAgentSessionEvents)
    .where(eq(acprouterAgentSessionEvents.sessionId, sessionId))
    .orderBy(asc(acprouterAgentSessionEvents.seq))
    .limit(1);
  const head = await getSessionEventMaxSeq(db, sessionId);
  return {
    version: 1 as const,
    generation: session.createdAt.toISOString(),
    retainedFromSeq: Math.max(session.retained, first?.seq ?? head + 1),
    throughSeq: head,
    coverage: first?.seq === 1 ? ("unknown" as const) : ("gap" as const),
    sourceCoverage: "unknown" as const,
    storage: "retention-cache" as const,
  };
}

export async function readSessionHistoryPage(
  db: Database,
  input: { sessionId: string; cursor?: string; limit?: number },
) {
  const manifest = await getSessionHistoryManifest(db, input.sessionId);
  const cursor = input.cursor
    ? decodeRouterHistoryCursor(input.cursor)
    : {
        v: 1 as const,
        sessionId: input.sessionId,
        generation: manifest.generation,
        retainedFromSeq: manifest.retainedFromSeq,
        throughSeq: manifest.throughSeq,
        afterSeq: Math.max(0, manifest.retainedFromSeq - 1),
      };
  if (
    cursor.sessionId !== input.sessionId ||
    cursor.generation !== manifest.generation ||
    cursor.throughSeq > manifest.throughSeq ||
    cursor.afterSeq > cursor.throughSeq
  )
    throw new ORPCError("BAD_REQUEST", {
      message: "HISTORY_CURSOR_INVALID: mismatched session, generation or future cursor.",
    });
  if (
    cursor.retainedFromSeq !== manifest.retainedFromSeq ||
    cursor.afterSeq < manifest.retainedFromSeq - 1
  )
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "HISTORY_GAP: the Router recovery cache was pruned.",
    });
  const page = await listSessionEventPage(
    db,
    input.sessionId,
    cursor.afterSeq,
    input.limit ?? 128,
    cursor.throughSeq,
  );
  return {
    ...manifest,
    throughSeq: cursor.throughSeq,
    events: page.events,
    sequences: page.sequences,
    nextCursor:
      page.nextAfterSeq === null
        ? null
        : encodeRouterHistoryCursor({ ...cursor, afterSeq: page.nextAfterSeq }),
  };
}

export async function readOwnedSessionHistoryPage(
  db: Database,
  input: { sessionId: string; cursor?: string; limit?: number },
) {
  const agentId = await getSessionAgentId(db, input.sessionId);
  if (!agentId || !(await getAgentById(db, agentId))) throw new ORPCError("NOT_FOUND");
  const result = await readSessionHistoryPage(db, input);
  if (!(await getAgentById(db, agentId))) throw new ORPCError("NOT_FOUND");
  return result;
}

/**
 * 14 days (owner's call): this is an "administer it" tool (spec §1.1), not a
 * chat-history product — long enough to debug "what happened in that session
 * yesterday/last week," short enough that a self-hosted operator's disk isn't
 * quietly accumulating a chatty tool-call log forever. Revisit if real usage
 * shows people reaching for older history than this.
 */
export const RETENTION_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * 5,000 events/session (owner's call): a belt-and-suspenders cap independent
 * of age — the retention window alone doesn't stop ONE session that's still
 * inside the window from accumulating unbounded rows (e.g. a runaway
 * tool-call loop). 5,000 is deliberately generous for a real conversation
 * (a long streamed reply is at most a few hundred `session_update` chunks)
 * so this only ever fires on genuinely pathological sessions, never a normal
 * one.
 */
export const MAX_EVENTS_PER_SESSION = 5000;

export interface RetentionSweepResult {
  deletedByAge: number;
  deletedByCap: number;
  /** True when this pass stopped at its row budget: call again to keep draining. */
  hasMore: boolean;
}

export interface RetentionSweepOptions {
  /** Rows deleted per statement. Small enough that no single statement holds locks for long. */
  batchSize?: number;
  /** Total rows one call may delete before returning `hasMore`. */
  maxRows?: number;
  /** Sessions examined for the per-session cap in one call. */
  maxCapSessions?: number;
}

const DEFAULT_SWEEP_BATCH = 2_000;
const DEFAULT_SWEEP_MAX_ROWS = 20_000;
const DEFAULT_SWEEP_CAP_SESSIONS = 64;

type ExecuteResult = { rows?: unknown[] } | unknown[];
const rowsOf = <T>(result: ExecuteResult): T[] =>
  (Array.isArray(result) ? result : (result.rows ?? [])) as T[];

/**
 * The retention sweep spec §7/§9 point 7 requires. Bounded and index-driven so
 * it costs the same on a 10-row table and a 10-million-row one:
 *
 * - Age: deletes the oldest rows past the window in `batchSize` chunks via the
 *   `created_at` index, folding each chunk's per-session high-water mark into
 *   `retained_from_seq` in the same statement (never a whole-table GROUP BY).
 * - Cap: candidates come from `acprouter_agent_sessions` — `event_head_seq -
 *   retained_from_seq + 1` is an upper bound on a session's row count, kept
 *   current by `appendSessionEvent` — then each is trimmed through the
 *   `(session_id, seq)` unique index.
 *
 * Stops after `maxRows` and reports `hasMore`; callers on a schedule just run
 * it again next time. See `maybeSweepAgentSessionEvents` for who calls it.
 */
export async function sweepAgentSessionEvents(
  db: Database,
  options: RetentionSweepOptions = {},
): Promise<RetentionSweepResult> {
  const batchSize = options.batchSize ?? DEFAULT_SWEEP_BATCH;
  const maxRows = options.maxRows ?? DEFAULT_SWEEP_MAX_ROWS;
  const cutoff = new Date(Date.now() - RETENTION_WINDOW_MS);
  let budget = maxRows;
  let deletedByAge = 0;
  let deletedByCap = 0;

  while (budget > 0) {
    const limit = Math.min(batchSize, budget);
    // Raw SQL bypasses the timestamp column encoder; postgres.js needs its serialized value.
    const [row] = rowsOf<{ deleted: number | string }>(
      await db.execute(sql`
        with doomed as (
          select id from acprouter_agent_session_events
          where created_at < ${cutoff.toISOString()}
          order by created_at
          limit ${limit}
        ), removed as (
          delete from acprouter_agent_session_events e using doomed
          where e.id = doomed.id
          returning e.session_id, e.seq
        ), marks as (
          update acprouter_agent_sessions s
          set retained_from_seq = greatest(s.retained_from_seq, d.seq + 1),
              event_head_seq = greatest(s.event_head_seq, d.seq)
          from (select session_id, max(seq) as seq from removed group by session_id) d
          where s.id = d.session_id
          returning 1
        )
        select count(*)::int as deleted from removed`),
    );
    const deleted = Number(row?.deleted ?? 0);
    deletedByAge += deleted;
    budget -= deleted;
    if (deleted < limit) break;
  }

  const overflowing = budget
    ? await db
        .select({ id: acprouterAgentSessions.id, head: acprouterAgentSessions.eventHeadSeq })
        .from(acprouterAgentSessions)
        .where(
          gt(
            sql`${acprouterAgentSessions.eventHeadSeq} - ${acprouterAgentSessions.retainedFromSeq} + 1`,
            MAX_EVENTS_PER_SESSION,
          ),
        )
        .limit(options.maxCapSessions ?? DEFAULT_SWEEP_CAP_SESSIONS)
    : [];
  let capPending = false;
  for (const session of overflowing) {
    // Keep the newest MAX_EVENTS_PER_SESSION sequence numbers.
    const minKeptSeq = session.head - MAX_EVENTS_PER_SESSION + 1;
    let sessionDone = false;
    while (budget > 0) {
      const limit = Math.min(batchSize, budget);
      const [row] = rowsOf<{ deleted: number | string }>(
        await db.execute(sql`
          with doomed as (
            select id from acprouter_agent_session_events
            where session_id = ${session.id} and seq < ${minKeptSeq}
            order by seq
            limit ${limit}
          ), removed as (
            delete from acprouter_agent_session_events e using doomed
            where e.id = doomed.id
            returning 1
          )
          select count(*)::int as deleted from removed`),
      );
      const deleted = Number(row?.deleted ?? 0);
      deletedByCap += deleted;
      budget -= deleted;
      if (deleted < limit) {
        sessionDone = true;
        break;
      }
    }
    if (!sessionDone) {
      capPending = true;
      break;
    }
    // Only once every older row is gone, so readers never see a retained
    // boundary that rows below it still contradict.
    await db
      .update(acprouterAgentSessions)
      .set({
        retainedFromSeq: sql`greatest(${acprouterAgentSessions.retainedFromSeq}, ${minKeptSeq})`,
      })
      .where(eq(acprouterAgentSessions.id, session.id));
  }

  return { deletedByAge, deletedByCap, hasMore: budget <= 0 || capPending };
}

/** How often a process may sweep opportunistically from `startAgentSession`. */
export const OPPORTUNISTIC_SWEEP_INTERVAL_MS = 10 * 60 * 1000;

interface SweepState {
  onSessionStart: boolean;
  lastStartedAt: number;
  inFlight: boolean;
}

// On `globalThis` so the host's startup code and its route bundles share one
// switch even when Next.js evaluates this module more than once.
type GlobalWithSweepState = typeof globalThis & { __acprouterSessionEventSweep?: SweepState };

function sweepState(): SweepState {
  const g = globalThis as GlobalWithSweepState;
  g.__acprouterSessionEventSweep ??= { onSessionStart: true, lastStartedAt: 0, inFlight: false };
  return g.__acprouterSessionEventSweep;
}

/**
 * Hosts that run `sweepAgentSessionEvents` from their own scheduler (Buda's
 * scheduler tick) turn the session-start sweep off so a burst of new sessions
 * never queues sweeps against the main database. Hosts without a scheduler
 * (ACP Router Cloud, the self-hosted OSS Router) keep the default.
 */
export function setSessionEventSweepOnSessionStart(enabled: boolean): void {
  sweepState().onSessionStart = enabled;
}

/**
 * Called fire-and-forget from `startAgentSession`: at most one sweep in
 * flight per process and at most one start per
 * `OPPORTUNISTIC_SWEEP_INTERVAL_MS`, each one bounded by the sweep's row
 * budget. Returns whether a sweep was started.
 */
export function maybeSweepAgentSessionEvents(db: Database, now = Date.now()): boolean {
  const state = sweepState();
  if (!state.onSessionStart || state.inFlight) return false;
  if (now - state.lastStartedAt < OPPORTUNISTIC_SWEEP_INTERVAL_MS) return false;
  state.inFlight = true;
  state.lastStartedAt = now;
  void sweepAgentSessionEvents(db)
    .catch((error: unknown) => {
      console.error(`[acprouter] retention sweep failed: ${String(error)}`);
    })
    .finally(() => {
      state.inFlight = false;
    });
  return true;
}
