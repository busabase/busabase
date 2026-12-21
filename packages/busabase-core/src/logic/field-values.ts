import "server-only";

import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getContextSpaceId } from "../context";
import { getDb } from "../db";
import type { BaseFieldPO } from "../db/schema";
import {
  busabaseBaseFields,
  busabaseFieldValues,
  busabaseRecordLinks,
  busabaseRecords,
} from "../db/schema";
import { isReverseRelationDef } from "../domains/base/field-types";
import { getRelationRecordIds } from "../domains/base/utils/relation-record-ids";
import { id, now } from "./kernel";
import { normalizeFieldValue } from "./vo";

export { normalizeFieldValue } from "./vo";

/**
 * Every table a bulk merge loads rows into. All of them feed a user-facing list
 * (records + field values → the table view; commits → record hydration;
 * operations + change requests → the review inbox; record links → lookups), so
 * leaving any of them un-analysed just moves the cliff somewhere else: measured
 * on Postgres, analysing only records + field_values left
 * `changeRequests.list` at 697ms and lookup hydration at 56ms, both of which
 * dropped to 143ms / 15ms once the rest were analysed too.
 */
const BULK_LOADED_TABLES = [
  "busabase_records",
  "busabase_field_values",
  "busabase_commits",
  "busabase_operations",
  "busabase_change_requests",
  "busabase_record_links",
] as const;

/**
 * Refresh planner statistics for the tables a bulk import rewrites.
 *
 * Not housekeeping — a performance cliff with a correctness-sized impact. A
 * freshly imported Base has no statistics until autovacuum gets around to it,
 * and on the local-first PGLite deployment (a database that may only ever be
 * opened, written and closed) that can be never. With `rows=1` estimates on a
 * 10,000-row table the planner picks a BitmapAnd whose inner side rescans
 * 20,000 index entries once per outer record: measured at 7,874ms for a single
 * 50-row page sorted by a field. The identical query after ANALYZE: 40ms.
 *
 * Deliberately best-effort — a statistics refresh must never fail a merge that
 * has already been committed.
 */
export const refreshRecordQueryStatistics = async (
  db: Awaited<ReturnType<typeof getDb>>,
): Promise<void> => {
  for (const table of BULK_LOADED_TABLES) {
    try {
      // `sql.raw` on a hard-coded literal from the list above — ANALYZE takes a
      // table name, not a bind parameter.
      await db.execute(sql.raw(`analyze ${table}`));
    } catch (error) {
      console.warn(`[busabase] ANALYZE ${table} after bulk merge failed (non-fatal)`, error);
    }
  }
};

export { getRelationRecordIds };

type FieldProjection = {
  baseId: string;
  commitId: string;
  changeRequestId?: string | null;
  operationId?: string | null;
  recordId?: string | null;
  fields: Record<string, unknown>;
  isNewRecord?: boolean;
};

const projectedRows = (
  input: FieldProjection,
  fieldsBySlug: ReadonlyMap<string, BaseFieldPO>,
  timestamp: Date,
) =>
  Object.entries(input.fields).flatMap(([fieldSlug, value]) => {
    const field = fieldsBySlug.get(fieldSlug);
    if (!field) return [];
    return [
      {
        id: id("fvl"),
        baseId: input.baseId,
        spaceId: getContextSpaceId(),
        recordId: input.recordId ?? null,
        changeRequestId: input.changeRequestId ?? null,
        operationId: input.operationId ?? null,
        commitId: input.commitId,
        fieldId: field.id,
        fieldSlug,
        fieldType: field.type,
        ...normalizeFieldValue(value, field.type),
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];
  });

type Writer = Awaited<ReturnType<typeof getDb>>;

export async function projectBatchFields(
  db: Writer,
  fieldDefs: ReadonlyArray<BaseFieldPO>,
  inputs: ReadonlyArray<FieldProjection>,
) {
  const fieldsBySlug = new Map(
    fieldDefs.filter((field) => !isReverseRelationDef(field)).map((field) => [field.slug, field]),
  );
  const records = inputs.flatMap((input) =>
    input.recordId && !input.isNewRecord ? [input.recordId] : [],
  );
  if (records.length) {
    await db
      .delete(busabaseFieldValues)
      .where(
        and(
          inArray(busabaseFieldValues.recordId, records),
          eq(busabaseFieldValues.spaceId, getContextSpaceId()),
          isNull(busabaseFieldValues.deletedAt),
        ),
      );
  }
  const timestamp = now();
  const pending: ReturnType<typeof projectedRows> = [];
  for (const input of inputs) {
    pending.push(...projectedRows(input, fieldsBySlug, timestamp));
    while (pending.length >= 1000)
      await db.insert(busabaseFieldValues).values(pending.splice(0, 1000));
  }
  if (pending.length) await db.insert(busabaseFieldValues).values(pending);
  if (fieldDefs.some((field) => field.type === "relation" && !isReverseRelationDef(field))) {
    for (const input of inputs) {
      if (input.recordId) await projectLinks(db, input, fieldsBySlug, timestamp);
    }
  }
}

export const projectCommitFields = async (
  input: FieldProjection & {
    /** When merging inside a transaction, the tx executor — avoids deadlocking the
     *  single pglite connection by NOT re-acquiring the getDb() singleton. */
    tx?: Awaited<ReturnType<typeof getDb>>;
    /** The base's live field definitions, when the caller already has them (the
     *  merge loop memoises them per base). Saves one identical query per record. */
    fieldDefs?: ReadonlyArray<BaseFieldPO>;
  },
) => {
  const db = input.tx ?? (await getDb());
  const fieldRows =
    input.fieldDefs ??
    (await db
      .select()
      .from(busabaseBaseFields)
      .where(
        and(eq(busabaseBaseFields.baseId, input.baseId), isNull(busabaseBaseFields.deletedAt)),
      ));
  await projectBatchFields(db, fieldRows, [input]);
};

async function projectLinks(
  db: Writer,
  input: FieldProjection,
  fieldsBySlug: ReadonlyMap<string, BaseFieldPO>,
  timestamp: Date,
) {
  const sourceRecordId = input.recordId ?? null;
  const relationEntries = sourceRecordId
    ? Object.entries(input.fields).flatMap(([fieldSlug, value]) => {
        const field = fieldsBySlug.get(fieldSlug);
        if (!field || field.type !== "relation") {
          return [];
        }
        const targetBaseId =
          typeof field.options.targetBaseId === "string"
            ? field.options.targetBaseId
            : input.baseId;
        return getRelationRecordIds(value).map((targetRecordId, position) => ({
          id: id("rlk"),
          spaceId: getContextSpaceId(),
          baseId: input.baseId,
          fieldId: field.id,
          fieldSlug,
          sourceRecordId,
          targetBaseId,
          targetRecordId,
          commitId: input.commitId,
          position,
          createdAt: timestamp,
          updatedAt: timestamp,
        }));
      })
    : [];
  const relationTargetIds = [...new Set(relationEntries.map((link) => link.targetRecordId))];
  const relationTargets = relationTargetIds.length
    ? await db
        .select({
          id: busabaseRecords.id,
          status: busabaseRecords.status,
          archivedAt: busabaseRecords.archivedAt,
        })
        .from(busabaseRecords)
        .where(
          and(
            inArray(busabaseRecords.id, relationTargetIds),
            eq(busabaseRecords.spaceId, getContextSpaceId()),
          ),
        )
        .orderBy(busabaseRecords.id)
        .for("key share")
    : [];
  const activeTargetIds = new Set(
    relationTargets
      .filter((record) => record.status === "active" && !record.archivedAt)
      .map((record) => record.id),
  );
  const archivedTargetIds = new Set(
    relationTargets.filter((record) => record.archivedAt).map((record) => record.id),
  );
  const relationLinks = relationEntries.filter((link) => activeTargetIds.has(link.targetRecordId));
  // Retain the archive timestamp on still-selected links: restoring the target
  // un-deletes exactly those tombstones. Removing the target from the source
  // must still delete its tombstone, so a later restore cannot re-add it.
  const retainedArchivedLinks = relationEntries.filter((link) =>
    archivedTargetIds.has(link.targetRecordId),
  );

  if (input.recordId && !input.isNewRecord) {
    const relationFieldIds = Object.keys(input.fields)
      .map((fieldSlug) => fieldsBySlug.get(fieldSlug))
      .filter((field): field is BaseFieldPO => field?.type === "relation")
      .map((field) => field.id);
    if (relationFieldIds.length > 0) {
      await db
        .delete(busabaseRecordLinks)
        .where(
          and(
            eq(busabaseRecordLinks.sourceRecordId, input.recordId),
            inArray(busabaseRecordLinks.fieldId, relationFieldIds),
            retainedArchivedLinks.length
              ? sql`not (${and(
                  isNotNull(busabaseRecordLinks.deletedAt),
                  or(
                    ...retainedArchivedLinks.map((link) =>
                      and(
                        eq(busabaseRecordLinks.fieldId, link.fieldId),
                        eq(busabaseRecordLinks.targetRecordId, link.targetRecordId),
                      ),
                    ),
                  ),
                )})`
              : undefined,
          ),
        );
    }
  }

  // Preserve archive identity/timestamp while keeping the still-selected
  // relationship's ordering and projection metadata current for target restore.
  for (const link of retainedArchivedLinks) {
    await db
      .update(busabaseRecordLinks)
      .set({
        fieldSlug: link.fieldSlug,
        targetBaseId: link.targetBaseId,
        commitId: link.commitId,
        position: link.position,
        updatedAt: timestamp,
      })
      .where(
        and(
          eq(busabaseRecordLinks.sourceRecordId, link.sourceRecordId),
          eq(busabaseRecordLinks.fieldId, link.fieldId),
          eq(busabaseRecordLinks.targetRecordId, link.targetRecordId),
          isNotNull(busabaseRecordLinks.deletedAt),
        ),
      );
  }

  if (relationLinks.length > 0) {
    await db.insert(busabaseRecordLinks).values(relationLinks);
  }
}

// NOTE: The projection backfill (ensureProjectionBackfill /
// projectCommitFieldsIfMissing) was removed. Every write projects at write time
// via projectCommitFields, and the seed (applySeedScenario) resolves its own
// forward-reference relation links with a targeted re-projection of the records
// it just wrote — so there is no need for a whole-space repair sweep, on the
// request path or anywhere else.
