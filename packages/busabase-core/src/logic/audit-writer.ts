import "server-only";

import { isDeepStrictEqual } from "node:util";
import { AUDIT_ACTIONS } from "busabase-contract/contract/audit-actions";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  getContextSourceProvenance,
  getContextSpaceId,
  resolveActorId,
  withContextSourceMeta,
} from "../context";
import { getDb } from "../db";
import { busabaseAuditEvents } from "../db/schema";
import { CURRENT_USER_ID, id, now } from "./kernel";

/**
 * Writing the activity feed. Apart from `audit.ts`, which reads it: reading needs
 * the access rules, and the access rules are themselves something that is written
 * about here.
 *
 * `insertAuditEvent` belongs in the transaction of the change it is about, so that
 * there is never one without the other. `noteAuditEvent` is for what happened
 * outside the database.
 */

export const auditEventInputSchema = z.object({
  action: z.enum(AUDIT_ACTIONS),
  actorId: z.string().optional().default(CURRENT_USER_ID),
  baseId: z.string().optional().nullable(),
  recordId: z.string().optional().nullable(),
  changeRequestId: z.string().optional().nullable(),
  operationId: z.string().optional().nullable(),
  commitId: z.string().optional().nullable(),
  taskId: z.string().optional().nullable(),
  nodeId: z.string().optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

export type AuditEventInput = z.input<typeof auditEventInputSchema>;

/** The database or an open transaction. */
export type AuditDb = Pick<Awaited<ReturnType<typeof getDb>>, "insert">;

/**
 * Which of `fields` a save really changed. Saving what is there already is not
 * something that happened: agents set the same values on every run. Not set and
 * null are the same.
 */
export const changedFields = <Field extends string>(
  before: Partial<Record<Field, unknown>>,
  after: Partial<Record<Field, unknown>>,
  fields: readonly Field[],
): Field[] =>
  fields.filter((field) => !isDeepStrictEqual(before[field] ?? null, after[field] ?? null));

const liveChangeRequestAuditActions = [
  "change_request.created",
  "change_request.updated",
  "change_request.deleted",
  "change_request.reviewed",
] as const;

type LiveChangeRequestAuditAction = (typeof liveChangeRequestAuditActions)[number];

const isLiveChangeRequestAuditAction = (action: string): action is LiveChangeRequestAuditAction =>
  (liveChangeRequestAuditActions as readonly string[]).includes(action);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const withAuditSourceMeta = (metadata: Record<string, unknown>) => {
  if (!getContextSourceProvenance()) return metadata;
  const sourceMeta = isRecord(metadata.sourceMeta) ? metadata.sourceMeta : {};
  return { ...metadata, sourceMeta: withContextSourceMeta(sourceMeta) };
};

/**
 * Write one audit event through `db` and return the stored row.
 *
 * `db` may be a transaction (e.g. `deleteAssetRow` during a file-tree merge),
 * so this must touch nothing but `db`. In particular it does NOT resolve the
 * actor's user ref: `resolveUserRefs` calls the host's `resolveUsers`, which
 * queries through the host's own global handle — on PGlite (one connection)
 * that waits on the open transaction while the transaction waits on it, and
 * the merge hangs. Callers that need the VO resolve it after (see
 * `createAuditEvent`).
 */
export const insertAuditEvent = async (
  db: AuditDb,
  input: AuditEventInput,
  /** The moment of the change it belongs to, when that is known. */
  at: Date = now(),
  /** For what a host does to a space outside a request to that space. */
  spaceId: string = getContextSpaceId(),
) => {
  const parsed = auditEventInputSchema.parse(input);
  const [event] = await db
    .insert(busabaseAuditEvents)
    .values({
      id: id("aud"),
      spaceId,
      action: parsed.action,
      actorId: resolveActorId(parsed.actorId),
      baseId: parsed.baseId ?? null,
      recordId: parsed.recordId ?? null,
      changeRequestId: parsed.changeRequestId ?? null,
      operationId: parsed.operationId ?? null,
      commitId: parsed.commitId ?? null,
      taskId: parsed.taskId ?? null,
      nodeId: parsed.nodeId ?? null,
      // Kept beside the column, which is emptied when the row goes.
      metadata: withAuditSourceMeta(
        parsed.nodeId ? { nodeId: parsed.nodeId, ...parsed.metadata } : parsed.metadata,
      ),
      createdAt: at,
    })
    .returning();

  if (event.changeRequestId && isLiveChangeRequestAuditAction(event.action)) {
    const { publishBusabaseLiveEvent } = await import("./live-events");
    await publishBusabaseLiveEvent({
      kind: event.action,
      spaceId,
      actorId: event.actorId,
      changeRequestId: event.changeRequestId,
      baseId: event.baseId,
      nodeIds: [],
      recordIds: event.recordId ? [event.recordId] : [],
      viewIds: [],
      operationCount: 0,
    });
  }

  return event;
};

/** Repeats by one person this close together are one piece of work. */
const ONE_PIECE_OF_WORK_MS = 60 * 60 * 1000;

/**
 * For what one piece of work does over and over, such as the tables of a backup or
 * an agent calling the same service: the first in an hour is written down, and the
 * ones after it by the same person are taken for the same event. `same` is what
 * else in the metadata has to match for that.
 */
export const insertHourlyAuditEvent = async (
  db: AuditDb & Pick<Awaited<ReturnType<typeof getDb>>, "select">,
  input: AuditEventInput,
  same: Record<string, unknown> = {},
  spaceId: string = getContextSpaceId(),
): Promise<void> => {
  const [recent] = await db
    .select({ id: busabaseAuditEvents.id })
    .from(busabaseAuditEvents)
    .where(
      and(
        eq(busabaseAuditEvents.spaceId, spaceId),
        eq(busabaseAuditEvents.action, input.action),
        eq(busabaseAuditEvents.actorId, resolveActorId(input.actorId ?? CURRENT_USER_ID)),
        gt(busabaseAuditEvents.createdAt, new Date(now().getTime() - ONE_PIECE_OF_WORK_MS)),
        // Drizzle has no containment operator for a jsonb object.
        sql`${busabaseAuditEvents.metadata} @> ${JSON.stringify(same)}::jsonb`,
      ),
    )
    .limit(1);
  if (!recent) await insertAuditEvent(db, input, undefined, spaceId);
};

/**
 * For what is already done outside the database: a website went live, an agent was
 * asked. Failing to write it down must not tell the caller that it did not happen.
 */
export const noteAuditEvent = async (input: AuditEventInput): Promise<void> => {
  try {
    await insertAuditEvent(await getDb(), input);
  } catch (error) {
    console.error(`[busabase] could not record "${input.action}" in the activity feed`, error);
  }
};
