import "server-only";

import { ORPCError } from "@orpc/server";
import { isReverseRelationField, reverseOfFieldIdOf } from "busabase-contract/types";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { iStringToText } from "openlib/i18n/i-string";
import { getContextSpaceId } from "../../../context";
import type { getDb } from "../../../db";
import {
  busabaseBaseFields,
  busabaseBases,
  busabaseCommits,
  busabaseFieldValues,
  busabaseRecordLinks,
  busabaseRecords,
} from "../../../db/schema";
import { buildBaseVisibilityExists } from "../../../logic/node-acl";
import { type LegacyRelationLink, legacyRelationLinks } from "./legacy-relation-links";

/**
 * Reverse relation columns.
 *
 * A `relation` field whose options carry `reverseOfFieldId` is the other side
 * of a relation field on its target Base: "Company → Opportunities"
 * is the reverse of "Opportunity → Company". It stores nothing. Its value is
 * every live record on the target Base whose forward field links to this
 * record, read at query time from `busabase_record_links` (which has an index on
 * `targetRecordId`). Because the relationship is stored once, on the forward
 * side, the two columns can never disagree — the inconsistency a pair of
 * independently-edited `inverseFieldId` fields produces.
 *
 * Both sides are editable (two-way relation, like Notion / Airtable); writes to
 * a reverse column are redirected to the forward field. Changing "Company →
 * Opportunities" on an existing record becomes one bulk-update change request
 * on the Opportunities Base that links / unlinks that company in each
 * opportunity's `company` field (a single-value forward field is MOVED, not
 * appended). A write that echoes back a reverse column's current value (clients
 * often resubmit the whole record) is dropped. Storage stays single-sided:
 * validation and merge never store a reverse value. Record creates may only
 * carry an empty reverse value.
 */

type Db = Awaited<ReturnType<typeof getDb>>;
type FieldLike = {
  id?: string;
  slug: string;
  name?: unknown;
  type: string;
  options?: Record<string, unknown> | null;
};

export { isReverseRelationField, reverseOfFieldIdOf } from "busabase-contract/types";

export const reverseRelationFields = <T extends FieldLike>(fields: ReadonlyArray<T>): T[] =>
  fields.filter(isReverseRelationField);

/**
 * Current value of every reverse column on `records`, in one query for the
 * whole batch: `recordId → slug → source record ids`, oldest indexed link first.
 * Legacy fallback rows use the field projection's latest write time because
 * their original link creation time was never stored; ties use source ID.
 * Sources that are archived, sit on a Base the viewer cannot see, or whose
 * forward field was deleted do not appear. Records with no reverse columns are
 * absent from the map.
 */
export const resolveReverseRelationValues = async (
  db: Db,
  records: ReadonlyArray<{ id: string; baseId: string }>,
  fieldsByBaseId: ReadonlyMap<string, ReadonlyArray<FieldLike>>,
  recoveredLinks?: ReadonlyArray<LegacyRelationLink>,
): Promise<Map<string, Record<string, string[]>>> => {
  const out = new Map<string, Record<string, string[]>>();
  const relevant = records.filter((record) =>
    (fieldsByBaseId.get(record.baseId) ?? []).some(isReverseRelationField),
  );
  if (relevant.length === 0) return out;
  const forwardFieldIds = [
    ...new Set(
      relevant.flatMap((record) =>
        reverseRelationFields(fieldsByBaseId.get(record.baseId) ?? []).map(
          (field) => reverseOfFieldIdOf(field) as string,
        ),
      ),
    ),
  ];
  const links = await db
    .select({
      fieldId: busabaseRecordLinks.fieldId,
      sourceRecordId: busabaseRecordLinks.sourceRecordId,
      targetRecordId: busabaseRecordLinks.targetRecordId,
      createdAt: busabaseRecordLinks.createdAt,
    })
    .from(busabaseRecordLinks)
    .innerJoin(busabaseRecords, eq(busabaseRecords.id, busabaseRecordLinks.sourceRecordId))
    .innerJoin(busabaseBaseFields, eq(busabaseBaseFields.id, busabaseRecordLinks.fieldId))
    .where(
      and(
        eq(busabaseRecordLinks.spaceId, getContextSpaceId()),
        inArray(busabaseRecordLinks.fieldId, forwardFieldIds),
        inArray(
          busabaseRecordLinks.targetRecordId,
          relevant.map((record) => record.id),
        ),
        isNull(busabaseRecordLinks.deletedAt),
        eq(busabaseRecords.status, "active"),
        isNull(busabaseBaseFields.deletedAt),
        buildBaseVisibilityExists(db, busabaseRecordLinks.baseId),
      ),
    )
    .orderBy(asc(busabaseRecordLinks.createdAt), asc(busabaseRecordLinks.sourceRecordId));
  const forwardFields = recoveredLinks
    ? []
    : await db
        .select({
          id: busabaseBaseFields.id,
          baseId: busabaseBaseFields.baseId,
          slug: busabaseBaseFields.slug,
        })
        .from(busabaseBaseFields)
        .where(inArray(busabaseBaseFields.id, forwardFieldIds));
  const requestedIds = new Set(relevant.map((record) => record.id));
  const recovered = (
    recoveredLinks ?? (await legacyRelationLinks(db, forwardFields, undefined, [...requestedIds]))
  ).filter(
    (link) =>
      link.sourceActive &&
      forwardFieldIds.includes(link.fieldId) &&
      requestedIds.has(link.targetRecordId),
  );
  const allLinks = [...links, ...recovered].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.sourceRecordId.localeCompare(b.sourceRecordId),
  );
  const sourcesByKey = new Map<string, string[]>();
  for (const link of allLinks) {
    const key = `${link.targetRecordId}|${link.fieldId}`;
    const list = sourcesByKey.get(key) ?? [];
    if (!list.includes(link.sourceRecordId)) list.push(link.sourceRecordId);
    sourcesByKey.set(key, list);
  }
  for (const record of relevant) {
    const values: Record<string, string[]> = {};
    for (const field of reverseRelationFields(fieldsByBaseId.get(record.baseId) ?? [])) {
      values[field.slug] = sourcesByKey.get(`${record.id}|${reverseOfFieldIdOf(field)}`) ?? [];
    }
    out.set(record.id, values);
  }
  return out;
};

const toIdList = (value: unknown): string[] | null => {
  if (value === null || value === undefined || value === "") return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return [...new Set(value as string[])];
  }
  return null;
};

const sameIdSet = (left: string[], right: string[]) =>
  left.length === right.length && left.every((item) => right.includes(item));

const fieldLabel = (field: { slug: string; name?: unknown }) => {
  const text = typeof field.name === "string" ? field.name : iStringToText(field.name as never);
  return text || field.slug;
};

/**
 * Error for a record CREATE that sets a reverse column. A record that does not
 * exist yet cannot be linked to from the forward side in the same write, so a
 * create may only carry an empty reverse value; set it with an update instead.
 */
export const reverseRelationReadOnlyError = async (
  db: Db,
  field: FieldLike,
): Promise<ORPCError<"BAD_REQUEST", unknown>> => {
  const forwardFieldId = reverseOfFieldIdOf(field);
  const [forward] = forwardFieldId
    ? await db
        .select({
          slug: busabaseBaseFields.slug,
          name: busabaseBaseFields.name,
          baseSlug: busabaseBases.slug,
          baseName: busabaseBases.name,
        })
        .from(busabaseBaseFields)
        .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseBaseFields.baseId))
        .where(eq(busabaseBaseFields.id, forwardFieldId))
        .limit(1)
    : [];
  const where = forward
    ? `${forward.baseName || forward.baseSlug} · ${fieldLabel(forward)}`
    : "the forward relation field";
  const whereSlug = forward ? `${forward.baseSlug}.${forward.slug}` : forwardFieldId;
  return new ORPCError("BAD_REQUEST", {
    message:
      `Field "${field.slug}" is a reverse relation of ${whereSlug} and cannot be set while creating a record. ` +
      `Create the record first, then update "${field.slug}" (or link from ${whereSlug}). / ` +
      `「${fieldLabel(field)}」是「${where}」的反向关联，新建记录时不能填写，请先建好记录再修改。`,
    data: {
      slug: field.slug,
      reason: "reverse_relation_on_create",
      reverseOfFieldId: forwardFieldId,
      forwardBaseSlug: forward?.baseSlug ?? null,
      forwardFieldSlug: forward?.slug ?? null,
    },
  });
};

const badReverseValue = (slug: string, reason: string, message: string, data = {}) =>
  new ORPCError("BAD_REQUEST", {
    message: `Field "${slug}": ${message}`,
    data: { slug, reason, ...data },
  });

/**
 * A change to a reverse column on an existing record, to be written onto the
 * forward field of the records it names: every `added` source gets `recordId`
 * linked in its forward field, every `removed` one gets it unlinked.
 */
export type ReverseRelationWrite = {
  /** The record whose reverse column changed (lives on the reverse column's Base). */
  recordId: string;
  reverseSlug: string;
  forwardBaseId: string;
  forwardFieldId: string;
  forwardFieldSlug: string;
  /** Forward field is `multiple: false` — adding a source MOVES its link here. */
  forwardSingle: boolean;
  /** Forward field is required — a source may not be left without a value. */
  forwardRequired: boolean;
  added: string[];
  removed: string[];
};

/** The live columns that reverse ones are computed from, by id. */
const loadForwardFields = async (db: Db, ids: readonly string[]) => {
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({
            id: busabaseBaseFields.id,
            baseId: busabaseBaseFields.baseId,
            slug: busabaseBaseFields.slug,
            required: busabaseBaseFields.required,
            options: busabaseBaseFields.options,
          })
          .from(busabaseBaseFields)
          .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseBaseFields.baseId))
          .where(
            and(
              inArray(busabaseBaseFields.id, [...new Set(ids)]),
              eq(busabaseBases.spaceId, getContextSpaceId()),
              isNull(busabaseBaseFields.deletedAt),
            ),
          );
  return new Map(rows.map((row) => [row.id, row]));
};

/**
 * Take reverse columns out of incoming record writes and return what they ask
 * for on the forward side. Mutates each entry's `fields` in place (the key is
 * always deleted) so every later step — validation, the stored commit,
 * projection — never sees a reverse column; the reverse column itself still
 * stores nothing.
 *
 * - create (`recordId: null`): only an empty value is accepted; anything else
 *   throws `reverseRelationReadOnlyError`.
 * - update: a value equal to the current computed value (clients often resubmit
 *   the whole record) is dropped silently; a different one becomes a
 *   `ReverseRelationWrite` (added / removed source ids). Added ids must be live
 *   records on the forward field's Base.
 * - A non-id value (not a string / string[] / empty) is a BAD_REQUEST.
 *
 * Nothing is written here: the caller checks permission on the forward Base
 * and submits the forward change request (see record-ops.ts).
 */
export const stripReverseRelationInput = async (
  db: Db,
  baseId: string,
  baseFields: ReadonlyArray<FieldLike>,
  entries: ReadonlyArray<{ recordId: string | null; fields: Record<string, unknown> }>,
): Promise<ReverseRelationWrite[]> => {
  const reverse = reverseRelationFields(baseFields);
  if (reverse.length === 0) return [];
  const touched = entries.filter((entry) =>
    reverse.some((field) => Object.hasOwn(entry.fields, field.slug)),
  );
  if (touched.length === 0) return [];
  const existingIds = touched.flatMap((entry) => (entry.recordId ? [entry.recordId] : []));
  const current = existingIds.length
    ? await resolveReverseRelationValues(
        db,
        existingIds.map((id) => ({ id, baseId })),
        new Map([[baseId, baseFields]]),
      )
    : new Map<string, Record<string, string[]>>();
  const { loadDraftedFields } = await import("../../tasks/logic/overlapping-drafts");
  const drafted = await loadDraftedFields(db);
  const forwardById = await loadForwardFields(
    db,
    drafted.size > 0 ? reverse.map((field) => reverseOfFieldIdOf(field) as string) : [],
  );
  /** Records whose link to this one an earlier draft for the same task changes. */
  const draftedLinks = (recordId: string, field: FieldLike, live: string[]) => {
    const forward = forwardById.get(reverseOfFieldIdOf(field) as string);
    const added: string[] = [];
    const removed: string[] = [];
    for (const [sourceId, { baseId: sourceBaseId, fields }] of drafted) {
      if (!forward || sourceBaseId !== forward.baseId || !Object.hasOwn(fields, forward.slug)) {
        continue;
      }
      const isLinked = (toIdList(fields[forward.slug]) ?? []).includes(recordId);
      if (isLinked && !live.includes(sourceId)) added.push(sourceId);
      if (!isLinked && live.includes(sourceId)) removed.push(sourceId);
    }
    return { added, removed };
  };
  const pending: Array<{ field: FieldLike; recordId: string; added: string[]; removed: string[] }> =
    [];
  for (const entry of touched) {
    const isOnlyLinks = Object.keys(entry.fields).every((key) =>
      reverse.some((field) => field.slug === key),
    );
    for (const field of reverse) {
      if (!Object.hasOwn(entry.fields, field.slug)) continue;
      const incoming = toIdList(entry.fields[field.slug]);
      if (incoming === null) {
        throw badReverseValue(
          field.slug,
          "invalid_reverse_value",
          "a reverse relation value must be a record id or a list of record ids.",
        );
      }
      delete entry.fields[field.slug];
      if (!entry.recordId) {
        if (incoming.length > 0) throw await reverseRelationReadOnlyError(db, field);
        continue;
      }
      const now = current.get(entry.recordId)?.[field.slug] ?? [];
      const inDrafts = draftedLinks(entry.recordId, field, now);
      if (sameIdSet(incoming, now)) {
        if (inDrafts.added.length + inDrafts.removed.length === 0) continue;
        if (!isOnlyLinks) {
          throw new ORPCError("CONFLICT", {
            message: `"${field.slug}" was sent as it is now, but an earlier draft for this task changes it. Nothing was prepared. Leave "${field.slug}" out to keep what that draft says, or send only "${field.slug}" to take it back`,
            data: { reason: "links_in_draft", slug: field.slug },
          });
        }
      }
      // Whatever a draft makes of a link is written again: this is the last word on it.
      pending.push({
        field,
        recordId: entry.recordId,
        added: incoming.filter((id) => !now.includes(id) || inDrafts.removed.includes(id)),
        removed: [...now, ...inDrafts.added].filter((id) => !incoming.includes(id)),
      });
    }
  }
  if (pending.length === 0) return [];

  const forward = await loadForwardFields(
    db,
    pending.map((item) => reverseOfFieldIdOf(item.field) as string),
  );

  const writes: ReverseRelationWrite[] = pending.map((item) => {
    const forwardField = forward.get(reverseOfFieldIdOf(item.field) as string);
    if (!forwardField) {
      throw badReverseValue(
        item.field.slug,
        "forward_not_found",
        "its forward relation field no longer exists, so it cannot be edited.",
      );
    }
    return {
      recordId: item.recordId,
      reverseSlug: item.field.slug,
      forwardBaseId: forwardField.baseId,
      forwardFieldId: forwardField.id,
      forwardFieldSlug: forwardField.slug,
      forwardSingle: forwardField.options?.multiple === false,
      forwardRequired: forwardField.required === true,
      added: item.added,
      removed: item.removed,
    };
  });

  // Added sources must be live records on the forward Base.
  const addedIds = [...new Set(writes.flatMap((write) => write.added))];
  if (addedIds.length > 0) {
    const live = await db
      .select({ id: busabaseRecords.id, baseId: busabaseRecords.baseId })
      .from(busabaseRecords)
      .where(
        and(
          inArray(busabaseRecords.id, addedIds),
          eq(busabaseRecords.spaceId, getContextSpaceId()),
          eq(busabaseRecords.status, "active"),
        ),
      );
    const liveBase = new Map(live.map((row) => [row.id, row.baseId]));
    for (const write of writes) {
      const bad = write.added.filter((id) => liveBase.get(id) !== write.forwardBaseId);
      if (bad.length > 0) {
        throw badReverseValue(
          write.reverseSlug,
          "invalid_reverse_target",
          `${bad.join(", ")} ${bad.length === 1 ? "is not a live record" : "are not live records"} on the Base this column lists.`,
          { recordIds: bad },
        );
      }
    }
  }

  // Self-relation (forward field on this same Base): a write that also sets the
  // forward field on a record this reverse change rewrites would apply two
  // different values to the same cell. Refuse instead of guessing.
  const entryById = new Map(
    entries.flatMap((entry) => (entry.recordId ? [[entry.recordId, entry] as const] : [])),
  );
  for (const write of writes) {
    if (write.forwardBaseId !== baseId) continue;
    for (const sourceId of [...write.added, ...write.removed]) {
      if (Object.hasOwn(entryById.get(sourceId)?.fields ?? {}, write.forwardFieldSlug)) {
        throw badReverseValue(
          write.reverseSlug,
          "reverse_relation_conflict",
          `this change rewrites "${write.forwardFieldSlug}" on ${sourceId}, which the same write also sets. Change one side at a time.`,
          { recordId: sourceId },
        );
      }
    }
  }
  await assertForwardRequiredSatisfiedOrThrow(db, writes);
  return writes;
};

/** Human names for an error message: the record's title, its Base, and the field. */
const describeSourceForError = async (
  db: Db,
  baseId: string,
  recordId: string,
  fieldSlug: string,
) => {
  const [base] = await db
    .select({ name: busabaseBases.name })
    .from(busabaseBases)
    .where(eq(busabaseBases.id, baseId));
  const fields = await db
    .select({ slug: busabaseBaseFields.slug, name: busabaseBaseFields.name })
    .from(busabaseBaseFields)
    .where(and(eq(busabaseBaseFields.baseId, baseId), isNull(busabaseBaseFields.deletedAt)))
    .orderBy(asc(busabaseBaseFields.position));
  const [head] = await db
    .select({ payload: busabaseCommits.payload })
    .from(busabaseRecords)
    .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseRecords.headCommitId))
    .where(eq(busabaseRecords.id, recordId));
  const primarySlug = fields[0]?.slug;
  const title = primarySlug
    ? (head?.payload as Record<string, unknown> | null)?.[primarySlug]
    : null;
  const field = fields.find((item) => item.slug === fieldSlug);
  return {
    base: base ? `“${iStringToText(base.name)}”` : "its Base",
    field: field ? iStringToText(field.name) : fieldSlug,
    record: typeof title === "string" && title ? `“${title}”` : recordId,
  };
};

/**
 * A required forward field cannot be left empty. Merging would refuse it, but
 * only AFTER the caller's own change was written — so work out the end state
 * here and refuse up front, leaving nothing half-done.
 */
const assertForwardRequiredSatisfiedOrThrow = async (
  db: Db,
  writes: ReadonlyArray<ReverseRelationWrite>,
) => {
  const required = writes.filter((write) => write.forwardRequired && write.removed.length > 0);
  if (required.length === 0) return;
  const groups = await buildForwardRelationUpdates(db, writes);
  for (const group of groups) {
    for (const update of group.updates) {
      for (const [slug, value] of Object.entries(update.fields)) {
        if (value.length > 0) continue;
        const write = required.find(
          (item) => item.forwardBaseId === group.baseId && item.forwardFieldSlug === slug,
        );
        if (!write) continue;
        const label = await describeSourceForError(db, group.baseId, update.recordId, slug);
        throw badReverseValue(
          write.reverseSlug,
          "forward_required",
          `${label.record} needs a “${label.field}” in ${label.base}, so it cannot be left without one. Move it to another record instead of removing it.`,
          { recordId: update.recordId, forwardFieldSlug: slug },
        );
      }
    }
  }
};

/**
 * Turn reverse-column writes into per-Base forward field updates, starting from
 * each source record's CURRENT head payload (read now, so it reflects anything
 * the caller's own change request just merged), or from what an earlier draft for
 * the same task makes of it. Writes are applied in order; records whose forward
 * value ends up unchanged are left out.
 */
export const buildForwardRelationUpdates = async (
  db: Db,
  writes: ReadonlyArray<ReverseRelationWrite>,
): Promise<
  Array<{ baseId: string; updates: Array<{ recordId: string; fields: Record<string, string[]> }> }>
> => {
  const sourceIds = [...new Set(writes.flatMap((write) => [...write.added, ...write.removed]))];
  if (sourceIds.length === 0) return [];
  const heads = await db
    .select({ id: busabaseRecords.id, payload: busabaseCommits.payload })
    .from(busabaseRecords)
    .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseRecords.headCommitId))
    .where(
      and(inArray(busabaseRecords.id, sourceIds), eq(busabaseRecords.spaceId, getContextSpaceId())),
    );
  const payloadById = new Map(
    heads.map((row) => [row.id, (row.payload ?? {}) as Record<string, unknown>]),
  );
  const { loadDraftedFields } = await import("../../tasks/logic/overlapping-drafts");
  const draftedById = await loadDraftedFields(db);
  type Cell = { live: string[]; before: string[]; after: string[]; isDrafted: boolean };
  // baseId → recordId → forward slug → cell
  const byBase = new Map<string, Map<string, Map<string, Cell>>>();
  const cellOf = (write: ReverseRelationWrite, sourceId: string): Cell => {
    const records = byBase.get(write.forwardBaseId) ?? new Map<string, Map<string, Cell>>();
    byBase.set(write.forwardBaseId, records);
    const cells = records.get(sourceId) ?? new Map<string, Cell>();
    records.set(sourceId, cells);
    let cell = cells.get(write.forwardFieldSlug);
    if (!cell) {
      const live = toIdList(payloadById.get(sourceId)?.[write.forwardFieldSlug]) ?? [];
      const drafted = draftedById.get(sourceId)?.fields;
      const isDrafted = drafted !== undefined && Object.hasOwn(drafted, write.forwardFieldSlug);
      const before = isDrafted ? (toIdList(drafted[write.forwardFieldSlug]) ?? []) : live;
      cell = { live, before, after: [...before], isDrafted };
      cells.set(write.forwardFieldSlug, cell);
    }
    return cell;
  };
  for (const write of writes) {
    for (const sourceId of write.removed) {
      const cell = cellOf(write, sourceId);
      cell.after = cell.after.filter((id) => id !== write.recordId);
      // The draft had moved its one link here: taking that back leaves it where it is.
      if (write.forwardSingle && cell.after.length === 0 && !cell.live.includes(write.recordId)) {
        cell.after = [...cell.live];
      }
    }
    for (const sourceId of write.added) {
      const cell = cellOf(write, sourceId);
      if (write.forwardSingle) cell.after = [write.recordId];
      else if (!cell.after.includes(write.recordId)) cell.after = [...cell.after, write.recordId];
    }
  }
  const out: Array<{
    baseId: string;
    updates: Array<{ recordId: string; fields: Record<string, string[]> }>;
  }> = [];
  for (const [baseId, records] of byBase) {
    const updates: Array<{ recordId: string; fields: Record<string, string[]> }> = [];
    for (const [recordId, cells] of records) {
      const fields: Record<string, string[]> = {};
      for (const [slug, cell] of cells) {
        const same =
          cell.before.length === cell.after.length &&
          cell.before.every((id, index) => cell.after[index] === id);
        if (!same || cell.isDrafted) fields[slug] = cell.after;
      }
      if (Object.keys(fields).length > 0) updates.push({ recordId, fields });
    }
    if (updates.length > 0) out.push({ baseId, updates });
  }
  return out;
};

const badReverseOptions = (slug: string, reason: string, message: string) =>
  new ORPCError("BAD_REQUEST", {
    message: `Field "${slug}": ${message}`,
    data: { slug, reason },
  });

/**
 * Validate and normalise `options.reverseOfFieldId` on a field create. The
 * forward field must be a live, non-reverse `relation` field on this field's
 * target Base that points back at this Base, and may have only one reverse
 * column. `targetBaseId` defaults to the forward field's Base, and `multiple`
 * is forced on (one company has many opportunities). Returns the options
 * unchanged when there is no `reverseOfFieldId`.
 */
export const resolveReverseRelationOptions = async <T extends Record<string, unknown>>(
  db: Db,
  args: {
    baseId: string;
    slug: string;
    type: string;
    options: T;
    /** The field being updated, so it is not counted as a duplicate reverse. */
    selfFieldId?: string;
  },
): Promise<T> => {
  const reverseOfFieldId = args.options?.reverseOfFieldId;
  if (reverseOfFieldId === undefined || reverseOfFieldId === null) return args.options;
  if (typeof reverseOfFieldId !== "string" || reverseOfFieldId.length === 0) {
    throw badReverseOptions(args.slug, "invalid", "reverseOfFieldId must be a field id.");
  }
  if (args.type !== "relation") {
    throw badReverseOptions(
      args.slug,
      "not_relation",
      `reverseOfFieldId only applies to relation fields, not "${args.type}".`,
    );
  }
  const [forwardField] = await db
    .select({
      id: busabaseBaseFields.id,
      baseId: busabaseBaseFields.baseId,
      slug: busabaseBaseFields.slug,
      type: busabaseBaseFields.type,
      options: busabaseBaseFields.options,
    })
    .from(busabaseBaseFields)
    .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseBaseFields.baseId))
    .where(
      and(
        eq(busabaseBaseFields.id, reverseOfFieldId),
        eq(busabaseBases.spaceId, getContextSpaceId()),
        isNull(busabaseBaseFields.deletedAt),
      ),
    )
    .limit(1);
  if (!forwardField) {
    throw badReverseOptions(
      args.slug,
      "forward_not_found",
      `reverseOfFieldId ${reverseOfFieldId} is not a live field in this space.`,
    );
  }
  if (forwardField.type !== "relation") {
    throw badReverseOptions(
      args.slug,
      "forward_not_relation",
      `reverseOfFieldId must name a relation field; "${forwardField.slug}" is a ${forwardField.type} field.`,
    );
  }
  if (typeof forwardField.options?.reverseOfFieldId === "string") {
    throw badReverseOptions(
      args.slug,
      "forward_is_reverse",
      `"${forwardField.slug}" is itself a reverse column; point at the field that stores the links.`,
    );
  }
  const explicitTarget = args.options.targetBaseId;
  if (
    typeof explicitTarget === "string" &&
    explicitTarget &&
    explicitTarget !== forwardField.baseId
  ) {
    throw badReverseOptions(
      args.slug,
      "target_mismatch",
      `targetBaseId must be the Base that holds "${forwardField.slug}" (${forwardField.baseId}).`,
    );
  }
  if (forwardField.options?.targetBaseId !== args.baseId) {
    throw badReverseOptions(
      args.slug,
      "forward_points_elsewhere",
      `"${forwardField.slug}" links to a different Base, so it has no reverse here.`,
    );
  }
  if (args.options.multiple === false) {
    throw badReverseOptions(
      args.slug,
      "single_value",
      "a reverse column always lists every linking record; drop multiple:false.",
    );
  }
  const duplicates = await db
    .select({
      id: busabaseBaseFields.id,
      slug: busabaseBaseFields.slug,
      options: busabaseBaseFields.options,
    })
    .from(busabaseBaseFields)
    .where(
      and(
        eq(busabaseBaseFields.baseId, args.baseId),
        eq(busabaseBaseFields.type, "relation"),
        isNull(busabaseBaseFields.deletedAt),
        ...(args.selfFieldId ? [ne(busabaseBaseFields.id, args.selfFieldId)] : []),
      ),
    );
  const duplicate = duplicates.find(
    (field) =>
      (field.options as { reverseOfFieldId?: string } | null)?.reverseOfFieldId ===
      reverseOfFieldId,
  );
  if (duplicate) {
    throw badReverseOptions(
      args.slug,
      "duplicate_reverse",
      `"${forwardField.slug}" already has a reverse column here ("${duplicate.slug}").`,
    );
  }
  return { ...args.options, targetBaseId: forwardField.baseId, multiple: true };
};

/** True when a relation field already holds stored links or values. */
const relationFieldHasData = async (db: Db, fieldId: string): Promise<boolean> => {
  const [link] = await db
    .select({ id: busabaseRecordLinks.id })
    .from(busabaseRecordLinks)
    .where(and(eq(busabaseRecordLinks.fieldId, fieldId), isNull(busabaseRecordLinks.deletedAt)))
    .limit(1);
  if (link) return true;
  const [value] = await db
    .select({ id: busabaseFieldValues.id })
    .from(busabaseFieldValues)
    .where(and(eq(busabaseFieldValues.fieldId, fieldId), isNull(busabaseFieldValues.deletedAt)))
    .limit(1);
  return Boolean(value);
};

/** Live reverse column of `forwardFieldId`, if any. */
export const findReverseColumnOf = async (db: Db, forwardFieldId: string) => {
  const rows = await db
    .select({
      id: busabaseBaseFields.id,
      slug: busabaseBaseFields.slug,
      baseId: busabaseBaseFields.baseId,
      options: busabaseBaseFields.options,
    })
    .from(busabaseBaseFields)
    .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseBaseFields.baseId))
    .where(
      and(
        eq(busabaseBaseFields.type, "relation"),
        isNull(busabaseBaseFields.deletedAt),
        eq(busabaseBases.spaceId, getContextSpaceId()),
      ),
    );
  return (
    rows.find(
      (row) =>
        (row.options as { reverseOfFieldId?: string } | null)?.reverseOfFieldId === forwardFieldId,
    ) ?? null
  );
};

/**
 * Validate a field-options patch against the reverse-column rules:
 * - a reverse column keeps its `reverseOfFieldId` (carried over when the patch
 *   omits it) and its target; it cannot be repointed;
 * - an existing relation can become a reverse column only while it is empty
 *   (the package installer creates fields first and pairs them afterwards);
 * - a forward field with a reverse column cannot change its target Base.
 * Returns the options to persist.
 */
export const resolveReverseRelationPatch = async <T extends Record<string, unknown>>(
  db: Db,
  field: {
    id: string;
    baseId: string;
    slug: string;
    type: string;
    options: Record<string, unknown> | null;
  },
  patchOptions: T,
): Promise<T> => {
  if (field.type !== "relation") {
    return resolveReverseRelationOptions(db, {
      baseId: field.baseId,
      slug: field.slug,
      type: field.type,
      options: patchOptions,
      selfFieldId: field.id,
    });
  }
  const currentReverse = reverseOfFieldIdOf(field as FieldLike);
  const nextReverse = patchOptions.reverseOfFieldId;
  if (currentReverse) {
    if (nextReverse !== undefined && nextReverse !== currentReverse) {
      throw badReverseOptions(
        field.slug,
        "reverse_immutable",
        "a reverse column cannot be repointed or turned back into a stored relation; create a new field instead.",
      );
    }
    if (
      typeof patchOptions.targetBaseId === "string" &&
      patchOptions.targetBaseId !== field.options?.targetBaseId
    ) {
      throw badReverseOptions(
        field.slug,
        "reverse_immutable",
        "a reverse column cannot change its target Base.",
      );
    }
    if (patchOptions.multiple === false) {
      throw badReverseOptions(
        field.slug,
        "single_value",
        "a reverse column is always multi-value.",
      );
    }
    return {
      ...patchOptions,
      reverseOfFieldId: currentReverse,
      targetBaseId: field.options?.targetBaseId,
      multiple: true,
    };
  }
  if (typeof nextReverse === "string" && nextReverse.length > 0) {
    if (await relationFieldHasData(db, field.id)) {
      throw badReverseOptions(
        field.slug,
        "has_data",
        "only an empty relation field can become a reverse column; create a new field instead.",
      );
    }
    return resolveReverseRelationOptions(db, {
      baseId: field.baseId,
      slug: field.slug,
      type: field.type,
      options: patchOptions,
      selfFieldId: field.id,
    });
  }
  const reverseColumn = await findReverseColumnOf(db, field.id);
  if (
    reverseColumn &&
    typeof patchOptions.targetBaseId === "string" &&
    patchOptions.targetBaseId !== field.options?.targetBaseId
  ) {
    throw badReverseOptions(
      field.slug,
      "forward_has_reverse",
      `it has a reverse column ("${reverseColumn.slug}"); delete that column before changing the target Base.`,
    );
  }
  return patchOptions;
};

/**
 * Restoring a deleted reverse column must not break the rules a create enforces:
 * its forward field has to be live (or the column would come back as an orphan
 * that reads nothing and refuses edits), and the forward field may have only one
 * live reverse column (a new one may have been added while this one was gone).
 */
export const assertReverseColumnRestorableOrThrow = async (
  db: Db,
  field: { id: string; slug: string; type: string; options: Record<string, unknown> | null },
) => {
  if (field.type !== "relation") return;
  const forwardFieldId = reverseOfFieldIdOf(field as FieldLike);
  if (!forwardFieldId) return;
  const [forward] = await db
    .select({ id: busabaseBaseFields.id })
    .from(busabaseBaseFields)
    .where(and(eq(busabaseBaseFields.id, forwardFieldId), isNull(busabaseBaseFields.deletedAt)))
    .limit(1);
  if (!forward) {
    throw badReverseOptions(
      field.slug,
      "forward_not_found",
      "its forward relation field has been deleted. Restore that field first.",
    );
  }
  const other = await findReverseColumnOf(db, forwardFieldId);
  if (other && other.id !== field.id) {
    throw badReverseOptions(
      field.slug,
      "duplicate_reverse",
      `its forward field already has another reverse column ("${other.slug}"). Delete that column first.`,
    );
  }
};

/** Refuse to delete a forward field while its reverse column is still live. */
export const assertForwardFieldDeletableOrThrow = async (
  db: Db,
  field: { id: string; slug: string },
) => {
  const reverseColumn = await findReverseColumnOf(db, field.id);
  if (reverseColumn) {
    throw badReverseOptions(
      field.slug,
      "forward_has_reverse",
      `it has a reverse column ("${reverseColumn.slug}") that reads its links. Delete the reverse column first.`,
    );
  }
};

/**
 * Point the pair's `inverseFieldId`s at each other once a reverse column
 * exists, so the existing field-dependency hints keep working. Safe to run
 * inside or outside a merge transaction (takes `db`).
 */
export const pairReverseRelationFields = async (
  db: Db,
  reverseFieldId: string,
  forwardFieldId: string,
) => {
  const rows = await db
    .select({ id: busabaseBaseFields.id, options: busabaseBaseFields.options })
    .from(busabaseBaseFields)
    .where(inArray(busabaseBaseFields.id, [reverseFieldId, forwardFieldId]));
  for (const row of rows) {
    const inverseFieldId = row.id === reverseFieldId ? forwardFieldId : reverseFieldId;
    if (row.options?.inverseFieldId === inverseFieldId) continue;
    await db
      .update(busabaseBaseFields)
      .set({ options: { ...(row.options ?? {}), inverseFieldId } })
      .where(eq(busabaseBaseFields.id, row.id));
  }
};

/**
 * A brand-new Base cannot carry a reverse column: its forward field would have
 * to live on another Base and already point at this one, which cannot exist
 * yet. Add the reverse column once both Bases exist.
 */
export const assertNoReverseOnNewBaseOrThrow = (
  slug: string,
  options: Record<string, unknown> | null | undefined,
) => {
  if (options?.reverseOfFieldId === undefined) return;
  throw badReverseOptions(
    slug,
    "reverse_on_new_base",
    "add a reverse column after the Base exists (its forward field must already point at this Base).",
  );
};

/** Collect every `fieldSlug` named anywhere in a filter/sort/view-config tree. */
export const collectFieldSlugs = (value: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) {
    for (const item of value) collectFieldSlugs(item, out);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "fieldSlug" && typeof child === "string") out.add(child);
      else collectFieldSlugs(child, out);
    }
  }
  return out;
};

/**
 * Reverse columns have no stored projection, so filtering, sorting or grouping
 * by one would silently match nothing. Say so instead.
 */
export const assertNoReverseRelationQueryOrThrow = (
  fields: ReadonlyArray<FieldLike>,
  slugs: Iterable<string>,
  action: string,
) => {
  const reverseSlugs = new Set(reverseRelationFields(fields).map((field) => field.slug));
  if (reverseSlugs.size === 0) return;
  for (const slug of slugs) {
    if (!reverseSlugs.has(slug)) continue;
    throw new ORPCError("BAD_REQUEST", {
      message:
        `Cannot ${action} by "${slug}": it is a reverse relation (computed from links) and is not indexed. ` +
        `Filter the linked Base by its forward relation field instead. / 反向关联列暂不支持筛选、排序和分组。`,
      data: { slug, reason: "reverse_relation_not_queryable" },
    });
  }
};

/**
 * A saved view's filters, sorts and board grouping run as queries every time the
 * view opens, so a view naming a reverse column would save fine and then fail on
 * every load. Refuse it when the view is saved instead.
 */
export const assertViewConfigQueryableOrThrow = (
  fields: ReadonlyArray<FieldLike>,
  config:
    | { filters?: unknown; sorts?: unknown; stackByFieldSlug?: string | null }
    | null
    | undefined,
) => {
  if (!config) return;
  assertNoReverseRelationQueryOrThrow(fields, collectFieldSlugs(config.filters), "filter");
  assertNoReverseRelationQueryOrThrow(fields, collectFieldSlugs(config.sorts), "sort");
  if (config.stackByFieldSlug) {
    assertNoReverseRelationQueryOrThrow(fields, [config.stackByFieldSlug], "group");
  }
};
