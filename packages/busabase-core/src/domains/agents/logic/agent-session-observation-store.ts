import { ORPCError } from "@orpc/server";
import type {
  AgentSessionEventVO,
  AgentSessionObservationVO,
} from "busabase-contract/domains/agents/types";
import { and, asc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import type { DbInstance } from "../../../db";
import { busabaseAgentSessionEvents as events } from "../schema/agent-session-events";
import { busabaseAgentSessions as sessions } from "../schema/agent-sessions";
import type { AgentSessionScope } from "./agent-session-store";

export const MAX_OBSERVATION_PAGE_EVENTS = 256;
export const DEFAULT_OBSERVATION_PAGE_BYTES = 1024 * 1024;
export const MAX_OBSERVATION_EVENT_BYTES = 16 * 1024 * 1024;

/**
 * The existing journal accepts up to 16MiB of canonical content, excluding
 * sessionId/seq/at. Preserve that boundary when the delivery envelope is added.
 * Consumers use this same check instead of imposing a smaller wire-size cap.
 */
export function agentSessionObservationEventBytes(event: AgentSessionEventVO): number {
  const bytes = Buffer.byteLength(JSON.stringify(event));
  const envelopeBytes =
    Buffer.byteLength(
      JSON.stringify({
        sessionId: event.sessionId,
        seq: event.seq,
        at: event.at,
      }),
    ) - 1;
  if (bytes > MAX_OBSERVATION_EVENT_BYTES + envelopeBytes)
    throw new ORPCError("BAD_REQUEST", {
      message: "A conversation event exceeds the supported replay size.",
    });
  return bytes;
}

export interface StoredSessionObservation {
  session: Extract<AgentSessionObservationVO, { state: "present" }>;
  journalMode: "legacy" | "supervised";
  bindingGeneration: number;
}

const scoped = (scope: AgentSessionScope) =>
  and(
    eq(sessions.spaceId, scope.spaceId),
    scope.actorId === null ? isNull(sessions.actorId) : eq(sessions.actorId, scope.actorId),
  );

/** One statement/snapshot, no payload scan or command/config hydration. */
export async function readSessionObservation(
  database: DbInstance,
  scope: AgentSessionScope,
  sessionId: string,
): Promise<StoredSessionObservation | null> {
  const [row] = await database
    .select({
      sessionId: sessions.id,
      status: sessions.status,
      transport: sessions.transport,
      journalMode: sessions.journalMode,
      bindingGeneration: sessions.bindingGeneration,
      // Drizzle simplifies columns in single-table SELECT projections. Keep
      // the outer correlation explicitly qualified, or `id` binds to e.id.
      head: sql<number>`case when ${sessions.journalMode} = 'supervised'
        then ${sessions.journalHead} else coalesce((select e.seq
          from busabase_agent_session_events e
          where e.session_id = busabase_agent_sessions.id
          order by e.seq desc limit 1), 0) end`,
      connection: sessions.connectionState,
      execution: sessions.executionState,
      synchronization: sessions.syncState,
      diagnosticRef: sessions.diagnosticRef,
    })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), scoped(scope)))
    .limit(1);
  if (!row) return null;
  return {
    journalMode: row.journalMode,
    bindingGeneration: row.bindingGeneration,
    session: {
      state: "present",
      sessionId: row.sessionId,
      status: row.status,
      transport: row.transport,
      head: Number(row.head),
      ...(row.journalMode === "supervised"
        ? {
            reliability: {
              connection: row.connection ?? "connecting",
              execution: row.execution ?? "idle",
              synchronization: row.synchronization ?? "recovering",
              ...(row.diagnosticRef ? { diagnosticRef: row.diagnosticRef } : {}),
            },
          }
        : {}),
    },
  };
}

export interface ReadSessionEventPageInput {
  sessionId: string;
  afterSeq: number;
  throughSeq?: number;
  limit?: number;
  maxBytes?: number;
}

function positiveBound(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new ORPCError("BAD_REQUEST", { message: "Invalid conversation replay limit." });
  return Math.min(value, maximum);
}

function toEvent(row: typeof events.$inferSelect): AgentSessionEventVO {
  const payload = row.payload as Partial<AgentSessionEventVO>;
  return {
    sessionId: row.sessionId,
    seq: row.seq,
    kind: row.kind,
    commandId: payload.commandId,
    acpUpdate: payload.acpUpdate,
    acpExtension: payload.acpExtension,
    status: payload.status,
    message: payload.message,
    connectionIssue: payload.connectionIssue,
    replyIssue: payload.replyIssue,
    permissionRequest: payload.permissionRequest,
    permissionRequestId: payload.permissionRequestId,
    permissionOptionId: payload.permissionOptionId,
    inputRequest: payload.inputRequest,
    inputRequestId: payload.inputRequestId,
    inputResponse: payload.inputResponse,
    at: row.at.toISOString(),
  };
}

/**
 * Strict, scoped, byte-gated replay. The metadata read materializes no payload
 * in Node; only a selected bounded prefix is fetched on the second statement.
 * SQL failure is never an empty transcript. Sequence gaps are valid.
 */
export async function readSessionEventPage(
  database: DbInstance,
  scope: AgentSessionScope,
  input: ReadSessionEventPageInput,
): Promise<{ events: AgentSessionEventVO[]; hasMore: boolean }> {
  if (
    !Number.isSafeInteger(input.afterSeq) ||
    input.afterSeq < -1 ||
    (input.throughSeq !== undefined &&
      (!Number.isSafeInteger(input.throughSeq) || input.throughSeq < 0))
  )
    throw new ORPCError("BAD_REQUEST", { message: "Invalid conversation replay cursor." });
  const limit = positiveBound(
    input.limit,
    MAX_OBSERVATION_PAGE_EVENTS,
    MAX_OBSERVATION_PAGE_EVENTS,
  );
  const maxBytes = positiveBound(
    input.maxBytes,
    DEFAULT_OBSERVATION_PAGE_BYTES,
    MAX_OBSERVATION_EVENT_BYTES,
  );
  const conditions = and(
    eq(events.sessionId, input.sessionId),
    gt(events.seq, input.afterSeq),
    input.throughSeq === undefined ? undefined : lte(events.seq, input.throughSeq),
    scoped(scope),
  );
  const metadata = await database
    .select({ seq: events.seq, bytes: sql<number>`octet_length(${events.payload}::text)` })
    .from(events)
    .innerJoin(sessions, eq(events.sessionId, sessions.id))
    .where(conditions)
    .orderBy(asc(events.seq))
    .limit(limit + 1);
  if (!metadata.length) return { events: [], hasMore: false };

  const envelopeBytes =
    Buffer.byteLength(
      JSON.stringify({
        sessionId: input.sessionId,
        seq: 2_147_483_647,
        kind: "permissionResolved",
        at: "2000-01-01T00:00:00.000Z",
      }),
    ) + 16;
  const selected: number[] = [];
  let estimatedBytes = 0;
  for (const row of metadata.slice(0, limit)) {
    const bytes = Number(row.bytes) + envelopeBytes;
    // PostgreSQL's jsonb::text adds whitespace relative to JSON.stringify.
    // Two times the wire limit bounds that representation before loading one
    // large event. Its actual wire size is validated immediately afterwards.
    if (!selected.length && bytes > 2 * MAX_OBSERVATION_EVENT_BYTES + envelopeBytes)
      throw new ORPCError("BAD_REQUEST", {
        message: "A conversation event exceeds the supported replay size.",
      });
    if (selected.length && estimatedBytes + bytes > maxBytes) break;
    selected.push(row.seq);
    estimatedBytes += bytes;
    if (estimatedBytes >= maxBytes) break;
  }
  const rows = await database
    .select({ event: events })
    .from(events)
    .innerJoin(sessions, eq(events.sessionId, sessions.id))
    .where(and(conditions, inArray(events.seq, selected)))
    .orderBy(asc(events.seq));
  if (rows.length !== selected.length)
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "Conversation history changed during replay. Reconnect to continue.",
    });
  const result: AgentSessionEventVO[] = [];
  let actualBytes = 0;
  for (const { event: row } of rows) {
    const event = toEvent(row);
    const bytes = agentSessionObservationEventBytes(event);
    if (result.length && actualBytes + bytes > maxBytes) break;
    result.push(event);
    actualBytes += bytes;
  }
  return { events: result, hasMore: metadata.length > result.length };
}
