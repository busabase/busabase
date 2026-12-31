import "server-only";

import { ORPCError } from "@orpc/server";
import { and, desc, eq, getTableColumns, inArray, lt, or, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { getContextIsSpaceManager, getContextSpaceId } from "../context";
import { getDb } from "../db";
import {
  busabaseAuditEvents,
  busabaseBases,
  busabaseChangeRequests,
  busabaseCommits,
  busabaseOperations,
  busabaseRecords,
} from "../db/schema";
import { type AclPlan, buildAuditSubjectAclSql } from "./acl-list-sql";
import { hydrateAuditEvents } from "./audit-hydrate";
import { type auditEventInputSchema, insertAuditEvent } from "./audit-writer";
import { listInputSchema } from "./kernel";
import { readNewestFirst } from "./newest-first";
import { assertNodePermission, assertWorkspacePermission } from "./node-acl";

export { listInputSchema };
export { auditEventInputSchema, insertAuditEvent, noteAuditEvent } from "./audit-writer";

/** Caller-supplied comment subjectId doesn't resolve within the current space —
 *  a genuine "not found" client error (they're commenting on something that
 *  doesn't exist or they can't see). */
const commentSubjectNotFound = (kind: string, subjectId: string) =>
  new ORPCError("NOT_FOUND", { message: `${kind} not found: ${subjectId}` });

export interface AuditSubjectRef {
  /** Read under the node's own rule, and only when nothing more precise is named. */
  nodeId?: string | null;
  baseId?: string | null;
  recordId?: string | null;
  changeRequestId?: string | null;
  operationId?: string | null;
  commitId?: string | null;
}

export const isAuditVisibilityMiss = (error: unknown): boolean =>
  error instanceof ORPCError && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN");

/** Resolve an audit/comment subject to its ACL-owning node without leaking IDs. */
export const assertAuditSubjectPermission = async (
  subject: AuditSubjectRef,
  required: "read" | "changeRequest" | "write" | "manage",
): Promise<void> => {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  if (
    !subject.baseId &&
    !subject.recordId &&
    !subject.changeRequestId &&
    !subject.operationId &&
    !subject.commitId &&
    !subject.nodeId
  ) {
    if (required === "read") {
      if (!getContextIsSpaceManager()) {
        throw new ORPCError("FORBIDDEN", { message: "Requires manage workspace access" });
      }
      return;
    }
    // A subject-less event has no node to derive authority from, so writing one
    // is a workspace-wide act — manager-only. `manage`, not `required`: a
    // `member`'s workspace baseline is `write`, and it must not double as
    // "manager" here (same reasoning as `assertCanApproveChangeRequest`).
    assertWorkspacePermission("manage");
    return;
  }
  if (subject.changeRequestId) {
    const { assertChangeRequestPermission } = await import("./cr-lifecycle");
    await assertChangeRequestPermission(subject.changeRequestId, required);
    return;
  }
  if (subject.operationId || subject.commitId) {
    const commitId = subject.commitId;
    const [operation] = subject.operationId
      ? await db
          .select({ changeRequestId: busabaseOperations.changeRequestId })
          .from(busabaseOperations)
          .where(
            and(
              eq(busabaseOperations.id, subject.operationId),
              eq(busabaseOperations.spaceId, spaceId),
            ),
          )
          .limit(1)
      : commitId
        ? await db
            .select({ changeRequestId: busabaseOperations.changeRequestId })
            .from(busabaseCommits)
            .innerJoin(busabaseOperations, eq(busabaseOperations.id, busabaseCommits.operationId))
            .where(and(eq(busabaseCommits.id, commitId), eq(busabaseCommits.spaceId, spaceId)))
            .limit(1)
        : [];
    if (!operation) {
      // No owning operation. For a RECORD subject that is normal, not missing:
      // the seeder writes commits directly with no operation row, so every
      // seeded record used to be un-commentable and the error named its commit
      // id ("Subject not found: cmt_…") for a record that plainly exists. Fall
      // through to the record -> Base -> node scoping below, which is the same
      // permission the record's own reads and writes already go through — the
      // CR lookup is a narrowing convenience, not the authority.
      //
      // Only for records: an operation/commit subject with no operation really is
      // dangling, and there is nothing else to scope it by.
      if (!subject.recordId) {
        throw commentSubjectNotFound("Subject", subject.operationId ?? commitId ?? "unknown");
      }
    } else {
      const { assertChangeRequestPermission } = await import("./cr-lifecycle");
      await assertChangeRequestPermission(operation.changeRequestId, required);
      return;
    }
  }
  if (subject.nodeId && !subject.recordId && !subject.baseId) {
    await assertNodePermission(subject.nodeId, required);
    return;
  }
  const [base] = subject.recordId
    ? await db
        .select({ nodeId: busabaseBases.nodeId })
        .from(busabaseRecords)
        .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseRecords.baseId))
        .where(and(eq(busabaseRecords.id, subject.recordId), eq(busabaseRecords.spaceId, spaceId)))
        .limit(1)
    : subject.baseId
      ? await db
          .select({ nodeId: busabaseBases.nodeId })
          .from(busabaseBases)
          .where(and(eq(busabaseBases.id, subject.baseId), eq(busabaseBases.spaceId, spaceId)))
          .limit(1)
      : [];
  if (!base)
    throw commentSubjectNotFound("Subject", subject.recordId ?? subject.baseId ?? "unknown");
  await assertNodePermission(base.nodeId, required);
};

export const createAuditEvent = async (input: z.infer<typeof auditEventInputSchema>) => {
  const { ensureReady } = await import("./seed");
  await ensureReady();
  const db = await getDb();
  await assertAuditSubjectPermission(input, "write");
  const event = await insertAuditEvent(db, input);
  const [created] = await hydrateAuditEvents([event]);
  return created;
};

const listVisibleChangeRequestIds = async (
  candidates: { changeRequestId: string | null }[],
): Promise<Set<string>> => {
  const changeRequestIds = [
    ...new Set(
      candidates.flatMap((event) => (event.changeRequestId ? [event.changeRequestId] : [])),
    ),
  ];
  if (changeRequestIds.length === 0) return new Set();

  const db = await getDb();
  const rows = await db
    .select({ id: busabaseChangeRequests.id })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        inArray(busabaseChangeRequests.id, changeRequestIds),
      ),
    );
  const { filterVisibleChangeRequestRows } = await import("./cr-lifecycle");
  return new Set((await filterVisibleChangeRequestRows(rows)).map((row) => row.id));
};

/**
 * The newest audit events the caller may see. Runs on every dashboard load.
 *
 * Visibility used to be decided per event in JS while an OFFSET walk read the
 * table 50 rows at a time, so a member who can see little crossed most of the
 * space — re-reading every earlier row on each step — before 50 were visible.
 * The same rule is now the WHERE (see `buildAuditSubjectAclSql`; events that
 * name a change request follow `filterVisibleChangeRequestRows`, the others
 * `assertAuditSubjectPermission`), the walk is keyset, and only flagged events
 * are re-checked in JS. How the walk stays short for those who see everything
 * and for those who see next to nothing: `readNewestFirst`.
 */
export const listAuditEvents = async (input?: z.input<typeof listInputSchema>) => {
  const { ensureReady } = await import("./seed");
  await ensureReady();
  const db = await getDb();
  const parsed = listInputSchema.parse(input);
  const aclFor = (plan: AclPlan) =>
    buildAuditSubjectAclSql(
      db,
      {
        baseId: busabaseAuditEvents.baseId,
        recordId: busabaseAuditEvents.recordId,
        changeRequestId: busabaseAuditEvents.changeRequestId,
        operationId: busabaseAuditEvents.operationId,
        commitId: busabaseAuditEvents.commitId,
        taskId: busabaseAuditEvents.taskId,
        nodeId: busabaseAuditEvents.nodeId,
      },
      "list",
      plan,
    );
  const events: (typeof busabaseAuditEvents.$inferSelect)[] = [];
  const batchSize = Math.max(parsed.limit, 20);
  let after: { createdAt: Date; id: string } | null = null;
  for (;;) {
    const keyset: SQL | undefined = after
      ? or(
          lt(busabaseAuditEvents.createdAt, after.createdAt),
          and(
            eq(busabaseAuditEvents.createdAt, after.createdAt),
            lt(busabaseAuditEvents.id, after.id),
          ),
        )
      : undefined;
    const where = and(eq(busabaseAuditEvents.spaceId, getContextSpaceId()), keyset);
    const candidates: (typeof busabaseAuditEvents.$inferSelect & { needsScopeCheck: boolean })[] =
      await readNewestFirst(
        db,
        {
          table: busabaseAuditEvents,
          at: busabaseAuditEvents.createdAt,
          id: busabaseAuditEvents.id,
          where,
        },
        batchSize,
        ({ newest, plan, within }) => {
          const acl = aclFor(plan);
          return db
            .select({
              ...getTableColumns(busabaseAuditEvents),
              needsScopeCheck: sql<boolean>`${acl.needsScopeCheck}`,
            })
            .from(busabaseAuditEvents)
            .where(and(where, within, acl.visible))
            .orderBy(newest, desc(busabaseAuditEvents.id))
            .limit(batchSize);
        },
      );
    // Flagged events take the per-event path the whole list used to take.
    const flagged = candidates.filter((event) => event.needsScopeCheck);
    const visibleChangeRequestIds = await listVisibleChangeRequestIds(flagged);
    const visibility = await Promise.all(
      candidates.map(async (event) => {
        if (!event.needsScopeCheck) return true;
        if (event.changeRequestId) {
          return visibleChangeRequestIds.has(event.changeRequestId);
        }
        try {
          await assertAuditSubjectPermission(event, "read");
          return true;
        } catch (error) {
          if (isAuditVisibilityMiss(error)) return false;
          throw error;
        }
      }),
    );
    events.push(
      ...candidates
        .filter((_, index) => visibility[index])
        .map(({ needsScopeCheck: _needsScopeCheck, ...event }) => event),
    );
    const last: (typeof candidates)[number] | undefined = candidates[candidates.length - 1];
    if (events.length >= parsed.limit || candidates.length < batchSize || !last) break;
    after = { createdAt: last.createdAt, id: last.id };
  }
  events.splice(parsed.limit);
  return hydrateAuditEvents(events);
};
