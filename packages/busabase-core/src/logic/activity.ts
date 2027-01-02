import "server-only";

import {
  type activityItemSchema,
  listActivityPagedInputSchema,
  type listActivityResponseSchema,
  listRecordActivityPagedInputSchema,
} from "busabase-contract/contract/activity-schemas";
import { activityTypeOf, auditActionsOfType } from "busabase-contract/contract/activity-types";
import type { AuditEventVO, ChangeRequestVO, RecordVO } from "busabase-contract/types";
import {
  and,
  type Column,
  desc,
  eq,
  exists,
  gte,
  inArray,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { z } from "zod";

// oRPC handlers return values matching the contract output schema's INPUT type
// (looser than z.infer/z.output), which is what accepts our hand-written VO
// interfaces — the same contract the other paged endpoints rely on.
type ActivityItem = z.input<typeof activityItemSchema>;

import { getContextSpaceId } from "../context";
import { getDb } from "../db";
import {
  busabaseAuditEvents,
  busabaseChangeRequests,
  busabaseCommits,
  busabaseOperations,
  busabaseRecords,
} from "../db/schema";
import { busabaseTasks } from "../domains/tasks/schema/tasks";
import {
  type AclPlan,
  buildAuditSubjectAclSql,
  buildChangeRequestAclSql,
  buildRecordRowAclSql,
} from "./acl-list-sql";
import { type AuditSubjectRef, assertAuditSubjectPermission, isAuditVisibilityMiss } from "./audit";
import { hydrateAuditEvents, loadActivityNodes } from "./audit-hydrate";
import { readNewestFirst } from "./newest-first";
import { ensureReady } from "./seed";

/**
 * Server-side, keyset-paginated activity feed. It reproduces the exact event set
 * the old client-side `buildActivityEvents` merged — change-request "updated"
 * rows, one row per operation, record rows, and audit rows — newest first, but
 * WITHOUT pulling the whole change-request / audit / record tables into the
 * browser.
 *
 * Ordering is a total order over (timestamp DESC, kind DESC, id DESC). Rather
 * than issuing a single SQL UNION (the four sources use three different
 * timestamp columns), each source is queried with LIMIT n+1 under
 * its own keyset predicate (derived from the cursor's fixed kind) and its own
 * `ORDER BY ts DESC, id DESC LIMIT n+1`, then merged in JS by the same
 * (ts, kind, id) order. Timestamps travel as microsecond UTC keys (not JS
 * Date) so page cursors do not truncate sub-ms values and skip rows. Ids are
 * opaque ASCII (`crq…` / `opr…` / …); JS `<` matches PostgreSQL's default
 * collation on that alphabet.
 */

// Fixed total order for the cross-source tiebreak at equal timestamps. Any stable
// assignment works as long as SQL keyset selection and the JS merge agree on it.
const KIND_ORDER = {
  change_request: 3,
  operation: 2,
  record: 1,
  audit: 0,
} as const;
type ActivityKind = keyof typeof KIND_ORDER;

interface RawEvent extends AuditSubjectRef {
  ts: Date;
  /** UTC microsecond key (`YYYY-MM-DDTHH:MM:SS.μμμμμμZ`) — JS Date is only ms. */
  tsKey: string;
  kind: ActivityKind;
  id: string;
  /** owning change request (self for `change_request`, parent for `operation`). */
  changeRequestId: string | null;
  /** referenced record (self for `record`, the audit target for `audit`). */
  recordId: string | null;
  /**
   * The SQL access predicate could not decide this row alone (a change request
   * with an operation that names neither node nor Base); re-check it in JS.
   */
  needsScopeCheck?: boolean;
}

// Microsecond UTC text — JS `Date` only stores milliseconds, and ~all rows in a
// busy space have sub-ms timestamps. Encoding the cursor with `toISOString()`
// truncated those away; the next page's keyset then skipped every row whose
// fractional milliseconds sat between the truncated cursor and the real value.
const tsKeySql = (tsCol: Column): SQL<string> =>
  sql<string>`to_char(${tsCol} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

// `|` separates the tsKey (colons) from the kind and id (neither contains `|`).
const encodeActivityCursor = (tsKey: string, kind: ActivityKind, id: string): string =>
  Buffer.from(`${tsKey}|${kind}|${id}`, "utf8").toString("base64");

const decodeActivityCursor = (
  cursor: string,
): { tsKey: string; kind: ActivityKind; id: string } | null => {
  try {
    const decoded = Buffer.from(cursor, "base64").toString("utf8");
    const firstSep = decoded.indexOf("|");
    const secondSep = decoded.indexOf("|", firstSep + 1);
    if (firstSep < 0 || secondSep < 0) return null;
    const tsKey = decoded.slice(0, firstSep);
    const kind = decoded.slice(firstSep + 1, secondSep);
    const id = decoded.slice(secondSep + 1);
    if (!tsKey || !id || !(kind in KIND_ORDER)) return null;
    // Accept legacy ms-ISO cursors and new microsecond keys alike — both parse
    // as timestamptz. Legacy cursors may still skip at their last boundary.
    if (Number.isNaN(Date.parse(tsKey))) return null;
    return { tsKey, kind: kind as ActivityKind, id };
  } catch {
    return null;
  }
};

/**
 * Keyset predicate for one source (fixed `kind`) given the decoded cursor. Selects
 * rows strictly AFTER the cursor in (ts DESC, kind DESC, id DESC) order:
 *   - kind sorts after the cursor's kind → include every row at ts = cursor.ts (`ts <= cts`)
 *   - same kind as the cursor → strict (ts, id) keyset
 *   - kind sorts before the cursor's kind → only ts < cursor.ts
 */
const keysetFor = (
  kind: ActivityKind,
  tsCol: Column,
  idCol: Column,
  cursor: { tsKey: string; kind: ActivityKind; id: string } | null,
): SQL | undefined => {
  if (!cursor) return undefined;
  const cts = sql`${cursor.tsKey}::timestamptz`;
  const cmp = KIND_ORDER[kind] - KIND_ORDER[cursor.kind];
  if (cmp < 0) return sql`${tsCol} <= ${cts}`;
  if (cmp === 0) return sql`(${tsCol} < ${cts} OR (${tsCol} = ${cts} AND ${idCol} < ${cursor.id}))`;
  return sql`${tsCol} < ${cts}`;
};

export const listActivityPaged = async (
  input?: z.input<typeof listActivityPagedInputSchema>,
  recordId?: string,
): Promise<z.input<typeof listActivityResponseSchema>> => {
  await ensureReady();
  if (recordId) await assertAuditSubjectPermission({ recordId }, "read");
  const db = await getDb();
  const parsed = listActivityPagedInputSchema.parse(input);
  const limit = parsed.limit;
  const spaceId = getContextSpaceId();
  const initialCursor = parsed.cursor ? decodeActivityCursor(parsed.cursor) : null;
  const batchSize = limit + 1;
  const { actorId, from, to, type } = parsed;
  // Change requests, operations and records are changes; every other type is in the audit log.
  const hasChanges = !type || type === "changes";
  const isSparse = Boolean(actorId || type);
  const during = (at: PgColumn) =>
    and(from ? gte(at, new Date(from)) : undefined, to ? lt(at, new Date(to)) : undefined);
  /** Whose name the row carries: whoever wrote the commit it shows. */
  const writtenByActor = (headCommitId: Column) =>
    actorId
      ? exists(
          db
            .select({ one: sql`1` })
            .from(busabaseCommits)
            .where(
              and(
                eq(busabaseCommits.id, headCommitId),
                // Or PostgreSQL may read the commits of every space to find theirs.
                eq(busabaseCommits.spaceId, spaceId),
                eq(busabaseCommits.author, actorId),
              ),
            ),
        )
      : undefined;

  // Access is decided in each source's WHERE — the same rule
  // `assertAuditSubjectPermission(event, "read")` applies per event (see
  // acl-list-sql.ts) — so a window only carries rows the caller can see. A row
  // the predicate flags is re-checked in JS below. Each source is read newest
  // first through its own (space, time, id) index, see `readNewestFirst`.
  const changeRequestAcl = (changeRequestId: Column, plan: AclPlan) => {
    const acl = buildChangeRequestAclSql(db, changeRequestId, "permission", plan);
    if (!acl) throw new Error("permission ACL is never null");
    return acl;
  };
  const auditAcl = (plan: AclPlan) =>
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
      "permission",
      plan,
    );

  const fetchWindow = async (cursor: typeof initialCursor) => {
    const readChangeRequests = () => {
      const { id, spaceId: inSpace, updatedAt } = busabaseChangeRequests;
      const where = and(
        eq(inSpace, spaceId),
        actorId ? eq(busabaseChangeRequests.submittedBy, actorId) : undefined,
        during(updatedAt),
        keysetFor("change_request", updatedAt, id, cursor),
      );
      return readNewestFirst(
        db,
        { table: busabaseChangeRequests, at: updatedAt, id, where, isSparse },
        batchSize,
        ({ newest, plan, within }) => {
          const acl = changeRequestAcl(id, plan);
          return db
            .select({
              ts: updatedAt,
              tsKey: tsKeySql(updatedAt),
              id,
              needsScopeCheck: sql<boolean>`${acl.needsScopeCheck}`,
            })
            .from(busabaseChangeRequests)
            .where(and(where, within, acl.visible))
            .orderBy(newest, desc(id))
            .limit(batchSize);
        },
      );
    };
    const readOperations = () => {
      const { changeRequestId, id, spaceId: inSpace, updatedAt } = busabaseOperations;
      const where = and(
        eq(inSpace, spaceId),
        recordId
          ? or(
              eq(busabaseOperations.targetRecordId, recordId),
              eq(busabaseOperations.sourceRecordId, recordId),
              eq(busabaseOperations.mergedRecordId, recordId),
            )
          : undefined,
        writtenByActor(busabaseOperations.headCommitId),
        during(updatedAt),
        keysetFor("operation", updatedAt, id, cursor),
      );
      return readNewestFirst(
        db,
        { table: busabaseOperations, at: updatedAt, id, where, isSparse },
        batchSize,
        ({ newest, plan, within }) => {
          const acl = changeRequestAcl(changeRequestId, plan);
          return db
            .select({
              ts: updatedAt,
              tsKey: tsKeySql(updatedAt),
              id,
              changeRequestId,
              needsScopeCheck: sql<boolean>`${acl.needsScopeCheck}`,
            })
            .from(busabaseOperations)
            .where(and(where, within, acl.visible))
            .orderBy(newest, desc(id))
            .limit(batchSize);
        },
      );
    };
    const readRecords = () => {
      const { id, spaceId: inSpace, status, updatedAt } = busabaseRecords;
      const where = and(
        eq(inSpace, spaceId),
        // Match the feed's record source (records.list is active-only), so
        // archived records don't flood the activity feed with new events.
        eq(status, "active"),
        writtenByActor(busabaseRecords.headCommitId),
        during(updatedAt),
        keysetFor("record", updatedAt, id, cursor),
      );
      return readNewestFirst(
        db,
        { table: busabaseRecords, at: updatedAt, id, where, isSparse },
        batchSize,
        ({ newest, plan, within }) =>
          db
            .select({ ts: updatedAt, tsKey: tsKeySql(updatedAt), id })
            .from(busabaseRecords)
            .where(and(where, within, buildRecordRowAclSql(db, plan)))
            .orderBy(newest, desc(id))
            .limit(batchSize),
      );
    };
    const readAuditEvents = () => {
      const { createdAt, id, spaceId: inSpace } = busabaseAuditEvents;
      const where = and(
        eq(inSpace, spaceId),
        recordId ? eq(busabaseAuditEvents.recordId, recordId) : undefined,
        actorId ? eq(busabaseAuditEvents.actorId, actorId) : undefined,
        type ? inArray(busabaseAuditEvents.action, auditActionsOfType(type)) : undefined,
        during(createdAt),
        keysetFor("audit", createdAt, id, cursor),
      );
      return readNewestFirst(
        db,
        { table: busabaseAuditEvents, at: createdAt, id, where, isSparse },
        batchSize,
        ({ newest, plan, within }) => {
          const acl = auditAcl(plan);
          return db
            .select({
              ts: createdAt,
              tsKey: tsKeySql(createdAt),
              id,
              baseId: busabaseAuditEvents.baseId,
              recordId: busabaseAuditEvents.recordId,
              changeRequestId: busabaseAuditEvents.changeRequestId,
              operationId: busabaseAuditEvents.operationId,
              commitId: busabaseAuditEvents.commitId,
              nodeId: busabaseAuditEvents.nodeId,
              needsScopeCheck: sql<boolean>`${acl.needsScopeCheck}`,
            })
            .from(busabaseAuditEvents)
            .where(and(where, within, acl.visible))
            .orderBy(newest, desc(id))
            .limit(batchSize);
        },
      );
    };
    const [crRows, opRows, recordRows, auditRows] = await Promise.all([
      recordId || !hasChanges ? [] : readChangeRequests(),
      hasChanges ? readOperations() : [],
      recordId || !hasChanges ? [] : readRecords(),
      readAuditEvents(),
    ]);
    const events: RawEvent[] = [
      ...crRows.map((row) => ({
        ts: row.ts,
        tsKey: row.tsKey,
        kind: "change_request" as const,
        id: row.id,
        changeRequestId: row.id,
        recordId: null,
        operationId: null,
        needsScopeCheck: row.needsScopeCheck,
      })),
      ...opRows.map((row) => ({
        ts: row.ts,
        tsKey: row.tsKey,
        kind: "operation" as const,
        id: row.id,
        changeRequestId: row.changeRequestId,
        operationId: row.id,
        recordId: null,
        needsScopeCheck: row.needsScopeCheck,
      })),
      ...recordRows.map((row) => ({
        ts: row.ts,
        tsKey: row.tsKey,
        kind: "record" as const,
        id: row.id,
        changeRequestId: null,
        recordId: row.id,
        operationId: null,
      })),
      ...auditRows.map((row) => ({
        ts: row.ts,
        tsKey: row.tsKey,
        kind: "audit" as const,
        id: row.id,
        recordId: row.recordId,
        baseId: row.baseId,
        changeRequestId: row.changeRequestId,
        operationId: row.operationId,
        commitId: row.commitId,
        nodeId: row.nodeId,
        needsScopeCheck: row.needsScopeCheck,
      })),
    ];
    const continuation: RawEvent[] = [];
    const lastCr = crRows.length === batchSize ? crRows.at(-1) : undefined;
    if (lastCr) {
      continuation.push({
        ts: lastCr.ts,
        tsKey: lastCr.tsKey,
        kind: "change_request",
        id: lastCr.id,
        changeRequestId: lastCr.id,
        recordId: null,
      });
    }
    const lastOperation = opRows.length === batchSize ? opRows.at(-1) : undefined;
    if (lastOperation) {
      continuation.push({
        ts: lastOperation.ts,
        tsKey: lastOperation.tsKey,
        kind: "operation",
        id: lastOperation.id,
        changeRequestId: lastOperation.changeRequestId,
        operationId: lastOperation.id,
        recordId: null,
      });
    }
    const lastRecord = recordRows.length === batchSize ? recordRows.at(-1) : undefined;
    if (lastRecord) {
      continuation.push({
        ts: lastRecord.ts,
        tsKey: lastRecord.tsKey,
        kind: "record",
        id: lastRecord.id,
        changeRequestId: null,
        recordId: lastRecord.id,
      });
    }
    const lastAudit = auditRows.length === batchSize ? auditRows.at(-1) : undefined;
    if (lastAudit) {
      continuation.push({
        ts: lastAudit.ts,
        tsKey: lastAudit.tsKey,
        kind: "audit",
        id: lastAudit.id,
        baseId: lastAudit.baseId,
        recordId: lastAudit.recordId,
        changeRequestId: lastAudit.changeRequestId,
        operationId: lastAudit.operationId,
        commitId: lastAudit.commitId,
        nodeId: lastAudit.nodeId,
      });
    }
    return { events, continuation };
  };

  const compareEvents = (a: RawEvent, b: RawEvent) =>
    // DESC by microsecond key (string order matches chronological UTC order),
    // then kind, then id — same total order as each source's SQL keyset.
    (a.tsKey < b.tsKey ? 1 : a.tsKey > b.tsKey ? -1 : 0) ||
    KIND_ORDER[b.kind] - KIND_ORDER[a.kind] ||
    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const visibleByKey = new Map<string, RawEvent>();
  let cursor = initialCursor;
  let continuationBoundary: RawEvent | null = null;
  for (;;) {
    const window = await fetchWindow(cursor);
    const unseen = window.events.filter((event) => !visibleByKey.has(`${event.kind}:${event.id}`));
    const visibility = await Promise.all(
      unseen.map(async (event) => {
        // The SQL predicate already decided every unflagged row.
        if (!event.needsScopeCheck) return true;
        try {
          await assertAuditSubjectPermission(event, "read");
          return true;
        } catch (error) {
          if (isAuditVisibilityMiss(error)) return false;
          throw error;
        }
      }),
    );
    unseen.forEach((event, index) => {
      if (visibility[index]) visibleByKey.set(`${event.kind}:${event.id}`, event);
    });
    continuationBoundary = window.continuation.sort(compareEvents)[0] ?? null;
    const visibleSoFar = [...visibleByKey.values()].sort(compareEvents);
    const threshold = visibleSoFar[limit];
    // With id in the comparator, equal (ts, kind, id) is a true duplicate; any
    // strict order difference against the continuation boundary is decisive.
    if (
      !continuationBoundary ||
      (threshold && compareEvents(threshold, continuationBoundary) < 0)
    ) {
      break;
    }
    const next = {
      tsKey: continuationBoundary.tsKey,
      kind: continuationBoundary.kind,
      id: continuationBoundary.id,
    };
    if (
      cursor &&
      cursor.tsKey === next.tsKey &&
      cursor.kind === next.kind &&
      cursor.id === next.id
    ) {
      break;
    }
    cursor = next;
  }

  const visible = [...visibleByKey.values()].sort(compareEvents);
  const hasMore = visible.length > limit;
  const page = visible.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = hasMore && last ? encodeActivityCursor(last.tsKey, last.kind, last.id) : null;

  // Batch-hydrate only the page's referenced entities (reuses the E-bucket batch
  // hydrators — one query per relation, not per row).
  const changeRequestIds = [
    ...new Set(
      page
        // An audit event about a record is named after the record.
        .filter((event) => event.kind !== "audit" || !event.recordId)
        .map((event) => event.changeRequestId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const recordIds = [
    ...new Set(
      page
        .filter((event) => event.kind === "record" || event.kind === "audit")
        .map((event) => event.recordId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const auditIds = page.filter((event) => event.kind === "audit").map((event) => event.id);

  const [crPOs, recordPOs, auditPOs] = await Promise.all([
    changeRequestIds.length > 0
      ? db
          .select()
          .from(busabaseChangeRequests)
          .where(
            and(
              inArray(busabaseChangeRequests.id, changeRequestIds),
              eq(busabaseChangeRequests.spaceId, spaceId),
            ),
          )
      : Promise.resolve([]),
    recordIds.length > 0
      ? db
          .select()
          .from(busabaseRecords)
          .where(and(inArray(busabaseRecords.id, recordIds), eq(busabaseRecords.spaceId, spaceId)))
      : Promise.resolve([]),
    auditIds.length > 0
      ? db
          .select()
          .from(busabaseAuditEvents)
          .where(
            and(
              inArray(busabaseAuditEvents.id, auditIds),
              eq(busabaseAuditEvents.spaceId, spaceId),
            ),
          )
      : Promise.resolve([]),
  ]);

  // Lazy import breaks the module-load cycle (cr-lifecycle pulls in the whole
  // merge/handler graph); by the time this runs it is fully initialized.
  const { hydrateChangeRequests, hydrateRecords, LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST } =
    await import("./cr-lifecycle");
  const [crVOs, recordVOs] = await Promise.all([
    hydrateChangeRequests(crPOs, {
      ...(recordId
        ? {
            maxOperationsPerChangeRequest: limit,
            includeReviews: false,
            operationIds: page
              .filter((event) => event.kind === "operation")
              .map((event) => event.id),
          }
        : { maxOperationsPerChangeRequest: LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST }),
    }),
    hydrateRecords(recordPOs, recordId ? { summary: true } : undefined),
  ]);
  const crById = new Map(crVOs.map((cr) => [cr.id, cr]));
  const operationIdsByCrId = new Map(
    crVOs.map((cr) => [cr.id, new Set(cr.operations.map((operation) => operation.id))]),
  );
  const recordById = new Map(recordVOs.map((record) => [record.id, record]));
  const [auditVOs, nodeById] = await Promise.all([
    hydrateAuditEvents(auditPOs),
    loadActivityNodes(page),
  ]);
  const auditById = new Map(auditVOs.map((event) => [event.id, event]));
  const taskIdOf = new Map(auditPOs.map((event) => [event.id, event.taskId]));
  const taskIds = [...new Set(auditPOs.flatMap((event) => event.taskId ?? []))];
  const tasks =
    taskIds.length > 0
      ? await db
          .select({ id: busabaseTasks.id, title: busabaseTasks.title })
          .from(busabaseTasks)
          .where(inArray(busabaseTasks.id, taskIds))
      : [];
  const taskById = new Map(tasks.map((task) => [task.id, task]));

  const items: ActivityItem[] = [];
  for (const event of page) {
    if (event.kind === "change_request") {
      const changeRequest = crById.get(event.id);
      if (changeRequest)
        items.push({ kind: "change_request", timestamp: event.ts.toISOString(), changeRequest });
    } else if (event.kind === "operation") {
      const changeRequest = event.changeRequestId ? crById.get(event.changeRequestId) : undefined;
      if (changeRequest && operationIdsByCrId.get(changeRequest.id)?.has(event.id))
        items.push({
          kind: "operation",
          timestamp: event.ts.toISOString(),
          operationId: event.id,
          changeRequest,
        });
    } else if (event.kind === "record") {
      const record = recordById.get(event.id);
      if (record) items.push({ kind: "record", timestamp: event.ts.toISOString(), record });
    } else {
      const auditEvent = auditById.get(event.id);
      if (auditEvent)
        items.push({
          kind: "audit",
          timestamp: event.ts.toISOString(),
          auditEvent,
          record: event.recordId ? (recordById.get(event.recordId) ?? null) : null,
          task: taskById.get(taskIdOf.get(event.id) ?? "") ?? null,
          node: nodeById.get(event.nodeId ?? "") ?? null,
          changeRequest: crById.get(event.changeRequestId ?? "") ?? null,
        });
    }
  }

  return { items, nextCursor };
};

export const listRecordActivityPaged = async (
  input: z.input<typeof listRecordActivityPagedInputSchema>,
): Promise<z.input<typeof listActivityResponseSchema>> => {
  const { recordId, ...page } = listRecordActivityPagedInputSchema.parse(input);
  return listActivityPaged(page, recordId);
};

/**
 * Build the full (unpaginated) activity descriptor list from already-loaded VOs,
 * newest first. Used by the demo router (small, static dataset — no keyset needed)
 * and as the reference for the descriptor shapes. Mirrors the event set of
 * `listActivityPaged`: one item per CR, per operation, per record, per audit event.
 */
export const buildActivityItemsFromVOs = (
  changeRequests: ChangeRequestVO[],
  records: RecordVO[],
  auditEvents: AuditEventVO[],
): ActivityItem[] => {
  const recordById = new Map(records.map((record) => [record.id, record]));
  const crById = new Map(changeRequests.map((changeRequest) => [changeRequest.id, changeRequest]));
  const items: ActivityItem[] = [];
  for (const changeRequest of changeRequests) {
    items.push({ kind: "change_request", timestamp: changeRequest.updatedAt, changeRequest });
    for (const operation of changeRequest.operations) {
      items.push({
        kind: "operation",
        timestamp: operation.updatedAt,
        operationId: operation.id,
        changeRequest,
      });
    }
  }
  for (const record of records) {
    items.push({ kind: "record", timestamp: record.updatedAt, record });
  }
  for (const auditEvent of auditEvents) {
    items.push({
      kind: "audit",
      timestamp: auditEvent.createdAt,
      auditEvent,
      record: auditEvent.recordId ? (recordById.get(auditEvent.recordId) ?? null) : null,
      changeRequest: crById.get(auditEvent.changeRequestId ?? "") ?? null,
    });
  }
  return items.sort(
    (first, second) => new Date(second.timestamp).getTime() - new Date(first.timestamp).getTime(),
  );
};

/** The filters of `listActivityPaged`, for a list that is already in memory (the demo). */
export const matchesActivityFilters = (
  item: ActivityItem,
  filters: z.input<typeof listActivityPagedInputSchema>,
): boolean => {
  const { actorId, from, to, type } = filters ?? {};
  const at = new Date(item.timestamp);
  if ((from && at < new Date(from)) || (to && at >= new Date(to))) return false;
  if (type && type !== (item.kind === "audit" ? activityTypeOf(item.auditEvent.action) : "changes"))
    return false;
  return !actorId || actorId === actorOf(item);
};

/** Whose name the row of an item carries. */
const actorOf = (item: ActivityItem): string | undefined => {
  switch (item.kind) {
    case "change_request":
      return item.changeRequest.submittedBy;
    case "operation":
      return item.changeRequest.operations.find(({ id }) => id === item.operationId)?.headCommit
        .author;
    case "record":
      return item.record.headCommit.author;
    case "audit":
      return item.auditEvent.actorId;
  }
};
