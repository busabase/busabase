import "server-only";

import type { activityItemSchema } from "busabase-contract/contract/activity-schemas";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { getContextSpaceId } from "../context";
import { getDb } from "../db";
import {
  busabaseAuditEvents,
  busabaseBases,
  busabaseChangeRequests,
  busabaseNodes,
  busabaseOperations,
  busabaseRecords,
} from "../db/schema";
import { buildAuditSubjectAclSql, buildChangeRequestAclSql } from "./acl-list-sql";
import { type AuditSubjectRef, assertAuditSubjectPermission, isAuditVisibilityMiss } from "./audit";
import { hydrateAuditEvents, loadActivityNodes } from "./audit-hydrate";
import { listInputSchema } from "./kernel";
import { assertNodePermission } from "./node-acl";
import { ensureReady } from "./seed";

// oRPC handlers return values matching the contract output schema's INPUT type
// (looser than z.infer/z.output) — same convention `listActivityPaged` uses.
type ActivityItem = z.input<typeof activityItemSchema>;

export { listInputSchema };

const mayRead = async (subject: AuditSubjectRef): Promise<boolean> => {
  try {
    await assertAuditSubjectPermission(subject, "read");
    return true;
  } catch (error) {
    if (isAuditVisibilityMiss(error)) return false;
    throw error;
  }
};

/**
 * Of these change requests and audit events, the ones the caller may read. An
 * event about a change request goes with that change request, so it is only kept
 * when the change request is asked about as well.
 *
 * The rule is `assertAuditSubjectPermission(_, "read")`, asked in one query for
 * each kind (see acl-list-sql.ts) instead of several for every row. Only the rare
 * row SQL cannot place is asked about on its own.
 */
const keepReadable = async (
  db: Awaited<ReturnType<typeof getDb>>,
  changeRequestIds: string[],
  auditRows: (typeof busabaseAuditEvents.$inferSelect)[],
) => {
  const spaceId = getContextSpaceId();
  const changeAcl = buildChangeRequestAclSql(db, busabaseChangeRequests.id, "permission", "few");
  if (!changeAcl) throw new Error("permission ACL is never null");
  const { baseId, changeRequestId, commitId, nodeId, operationId, recordId } = busabaseAuditEvents;
  const eventAcl = buildAuditSubjectAclSql(
    db,
    { baseId, changeRequestId, commitId, nodeId, operationId, recordId },
    "permission",
    "few",
  );
  const ownEventIds = auditRows.flatMap((row) => (row.changeRequestId ? [] : [row.id]));
  const [changeRows, eventRows] = await Promise.all([
    changeRequestIds.length > 0
      ? db
          .select({
            changeRequest: busabaseChangeRequests,
            needsScopeCheck: sql<boolean>`${changeAcl.needsScopeCheck}`,
          })
          .from(busabaseChangeRequests)
          .where(
            and(
              inArray(busabaseChangeRequests.id, changeRequestIds),
              eq(busabaseChangeRequests.spaceId, spaceId),
              changeAcl.visible,
            ),
          )
      : [],
    ownEventIds.length > 0
      ? db
          .select({
            id: busabaseAuditEvents.id,
            needsScopeCheck: sql<boolean>`${eventAcl.needsScopeCheck}`,
          })
          .from(busabaseAuditEvents)
          .where(
            and(
              inArray(busabaseAuditEvents.id, ownEventIds),
              eq(busabaseAuditEvents.spaceId, spaceId),
              eventAcl.visible,
            ),
          )
      : [],
  ]);
  const rowById = new Map(auditRows.map((row) => [row.id, row]));
  const [readableChanges, readableEvents] = await Promise.all([
    Promise.all(
      changeRows.map(async ({ changeRequest, needsScopeCheck }) =>
        !needsScopeCheck || (await mayRead({ changeRequestId: changeRequest.id }))
          ? [changeRequest]
          : [],
      ),
    ),
    Promise.all(
      eventRows.map(async ({ id, needsScopeCheck }) =>
        !needsScopeCheck || (await mayRead(rowById.get(id) ?? {})) ? [id] : [],
      ),
    ),
  ]);
  const changeRequests = readableChanges.flat();
  const readable = new Set([...changeRequests.map(({ id }) => id), ...readableEvents.flat()]);
  return {
    changeRequests,
    events: auditRows.filter((row) => readable.has(row.changeRequestId || row.id)),
  };
};

/**
 * Simple, node-scoped raw activity stream — a flat, newest-first list of the
 * events this ONE node participated in (change requests, operations, and the
 * audit events about it or, for a Base, about its content). Unlike
 * `listActivityPaged` this is offset/limit only (no keyset pagination) and
 * does NOT aggregate into version numbers (v1/v2/v3) — it's the raw stream,
 * reusing the exact `ActivityItem` shape the global feed produces so the
 * client's existing `ActivityRow` / `buildActivityEventFromItem` render it
 * unmodified.
 *
 * Deliberate simplifications (this is a lightweight per-node panel, not a
 * replacement for the global feed):
 * - A Base's activity includes the changes to its records. Record change
 *   requests and operations carry only `baseId` (never `nodeId`), so for a
 *   Base node operations are matched by `baseId` too — one row per record
 *   change, like the record's own history (`listRecordActivity` below). A
 *   record change request is NOT added as its own row: its operation row
 *   already says who changed which record, and a second row per edit would
 *   only repeat it. Audit events that reference a record carry the record, so
 *   their row can name it and link to it.
 * - Commits are not surfaced as their own row — there is no `commit` kind in
 *   `activityItemSchema` (the global feed doesn't have one either); commit
 *   history is implicitly covered by the operation/change-request rows.
 */
export const listNodeActivity = async (
  nodeId: string,
  input?: z.input<typeof listInputSchema>,
): Promise<ActivityItem[]> => {
  await ensureReady();
  // Gate on the node itself BEFORE querying anything else, so an
  // unauthorized caller gets a clean permission error rather than an empty
  // list that leaks the node's existence.
  await assertNodePermission(nodeId, "read");

  const db = await getDb();
  const spaceId = getContextSpaceId();
  const parsed = listInputSchema.parse(input);
  const limit = parsed.limit;

  const [node] = await db
    .select({ type: busabaseNodes.type })
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.id, nodeId), eq(busabaseNodes.spaceId, spaceId)))
    .limit(1);
  const [base] = await db
    .select({ id: busabaseBases.id })
    .from(busabaseBases)
    .where(and(eq(busabaseBases.nodeId, nodeId), eq(busabaseBases.spaceId, spaceId)))
    .limit(1);
  const isBase = node?.type === "base";

  const [crRows, opRows, auditRows] = await Promise.all([
    db
      .select()
      .from(busabaseChangeRequests)
      .where(
        and(eq(busabaseChangeRequests.nodeId, nodeId), eq(busabaseChangeRequests.spaceId, spaceId)),
      )
      .orderBy(desc(busabaseChangeRequests.updatedAt), desc(busabaseChangeRequests.id))
      .limit(limit),
    db
      .select()
      .from(busabaseOperations)
      .where(
        and(
          eq(busabaseOperations.spaceId, spaceId),
          isBase && base
            ? or(eq(busabaseOperations.nodeId, nodeId), eq(busabaseOperations.baseId, base.id))
            : eq(busabaseOperations.nodeId, nodeId),
        ),
      )
      .orderBy(desc(busabaseOperations.updatedAt), desc(busabaseOperations.id))
      .limit(limit),
    db
      .select()
      .from(busabaseAuditEvents)
      .where(
        and(
          eq(busabaseAuditEvents.spaceId, spaceId),
          isBase && base
            ? or(eq(busabaseAuditEvents.nodeId, nodeId), eq(busabaseAuditEvents.baseId, base.id))
            : eq(busabaseAuditEvents.nodeId, nodeId),
        ),
      )
      .orderBy(desc(busabaseAuditEvents.createdAt), desc(busabaseAuditEvents.id))
      .limit(limit),
  ]);

  // Load every change request the rows need (a CR row's own subject, an
  // operation row's owning CR, or the CR an audit event is about), then
  // permission-filter + hydrate them exactly like `listAuditEvents` /
  // `listActivityPaged` do. An audit event's visibility follows its CR, so that
  // CR must be loaded even when it is not one of this node's own CR rows (a
  // record change request never is).
  const changeRequestIds = [
    ...new Set([
      ...crRows.map((row) => row.id),
      ...opRows.map((row) => row.changeRequestId),
      ...auditRows.flatMap((row) => (row.changeRequestId ? [row.changeRequestId] : [])),
    ]),
  ];
  const { changeRequests: visibleCrPOs, events: visibleAuditRows } = await keepReadable(
    db,
    changeRequestIds,
    auditRows,
  );

  // Lazy import breaks the module-load cycle (cr-lifecycle pulls in the whole
  // merge/handler graph), same as `activity.ts`.
  const { hydrateChangeRequests, hydrateRecords, LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST } =
    await import("./cr-lifecycle");
  // The records the visible audit rows point at, so each row can name its
  // record and link to it (`/base/<slug>/<recordId>`).
  const auditRecordIds = [
    ...new Set(visibleAuditRows.flatMap((row) => (row.recordId ? [row.recordId] : []))),
  ];
  const [crVOs, auditRecordVOs] = await Promise.all([
    hydrateChangeRequests(visibleCrPOs, {
      maxOperationsPerChangeRequest: LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST,
    }),
    auditRecordIds.length
      ? db
          .select()
          .from(busabaseRecords)
          .where(
            and(inArray(busabaseRecords.id, auditRecordIds), eq(busabaseRecords.spaceId, spaceId)),
          )
          .then((recordPOs) => hydrateRecords(recordPOs, { summary: true }))
      : Promise.resolve([]),
  ]);
  const auditRecordById = new Map(auditRecordVOs.map((record) => [record.id, record]));
  const crById = new Map(crVOs.map((cr) => [cr.id, cr]));
  const operationIdsByCrId = new Map(
    crVOs.map((cr) => [cr.id, new Set(cr.operations.map((operation) => operation.id))]),
  );

  const items: (ActivityItem & { timestamp: string })[] = [];

  for (const row of crRows) {
    const changeRequest = crById.get(row.id);
    if (changeRequest) {
      items.push({ kind: "change_request", timestamp: row.updatedAt.toISOString(), changeRequest });
    }
  }

  for (const row of opRows) {
    const changeRequest = crById.get(row.changeRequestId);
    if (changeRequest && operationIdsByCrId.get(changeRequest.id)?.has(row.id)) {
      items.push({
        kind: "operation",
        timestamp: row.updatedAt.toISOString(),
        operationId: row.id,
        changeRequest,
      });
    }
  }

  const [auditVOs, nodeById] = await Promise.all([
    hydrateAuditEvents(visibleAuditRows),
    loadActivityNodes(visibleAuditRows),
  ]);
  auditVOs.forEach((auditEvent, index) => {
    items.push({
      kind: "audit",
      timestamp: auditEvent.createdAt,
      auditEvent,
      record: auditEvent.recordId ? (auditRecordById.get(auditEvent.recordId) ?? null) : null,
      node: nodeById.get(visibleAuditRows[index].nodeId ?? "") ?? null,
      changeRequest: crById.get(auditEvent.changeRequestId ?? "") ?? null,
    });
  });

  items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return items.slice(0, limit);
};

/**
 * Same shape and simplifications as `listNodeActivity` above, but scoped to a
 * single RECORD instead of a node — `busabase_audit_events` carries its own
 * `recordId` column (indexed), and `busabase_operations` carries
 * `targetRecordId`/`sourceRecordId`/`mergedRecordId`, so this is a direct
 * column filter, not a derived/joined scope.
 */
export const listRecordActivity = async (
  recordId: string,
  input?: z.input<typeof listInputSchema>,
): Promise<ActivityItem[]> => {
  await ensureReady();
  // Resolves record -> base -> node ACL, same permission chain the record's
  // own reads/writes already go through.
  await assertAuditSubjectPermission({ recordId }, "read");

  const db = await getDb();
  const spaceId = getContextSpaceId();
  const parsed = listInputSchema.parse(input);
  const limit = parsed.limit;

  const [opRows, auditRows] = await Promise.all([
    db
      .select()
      .from(busabaseOperations)
      .where(
        and(
          eq(busabaseOperations.spaceId, spaceId),
          or(
            eq(busabaseOperations.targetRecordId, recordId),
            eq(busabaseOperations.sourceRecordId, recordId),
            eq(busabaseOperations.mergedRecordId, recordId),
          ),
        ),
      )
      .orderBy(desc(busabaseOperations.updatedAt), desc(busabaseOperations.id))
      .limit(limit),
    db
      .select()
      .from(busabaseAuditEvents)
      .where(
        and(eq(busabaseAuditEvents.recordId, recordId), eq(busabaseAuditEvents.spaceId, spaceId)),
      )
      .orderBy(desc(busabaseAuditEvents.createdAt), desc(busabaseAuditEvents.id))
      .limit(limit),
  ]);

  // Same hydrate-then-permission-filter shape as `listNodeActivity` — an
  // operation row is only shown once its owning change request is both
  // resolved AND visible.
  const changeRequestIds = [...new Set(opRows.map((row) => row.changeRequestId))];
  const { changeRequests: visibleCrPOs, events: visibleAuditRows } = await keepReadable(
    db,
    changeRequestIds,
    auditRows,
  );

  const { hydrateChangeRequests, LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST } = await import(
    "./cr-lifecycle"
  );
  const crVOs = await hydrateChangeRequests(visibleCrPOs, {
    maxOperationsPerChangeRequest: LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST,
  });
  const crById = new Map(crVOs.map((cr) => [cr.id, cr]));
  const operationIdsByCrId = new Map(
    crVOs.map((cr) => [cr.id, new Set(cr.operations.map((operation) => operation.id))]),
  );

  const items: (ActivityItem & { timestamp: string })[] = [];

  for (const row of opRows) {
    const changeRequest = crById.get(row.changeRequestId);
    if (changeRequest && operationIdsByCrId.get(changeRequest.id)?.has(row.id)) {
      items.push({
        kind: "operation",
        timestamp: row.updatedAt.toISOString(),
        operationId: row.id,
        changeRequest,
      });
    }
  }

  for (const auditEvent of await hydrateAuditEvents(visibleAuditRows)) {
    items.push({
      kind: "audit",
      timestamp: auditEvent.createdAt,
      auditEvent,
      record: null,
    });
  }

  items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return items.slice(0, limit);
};
