import {
  isViewFilterGroup,
  mapViewFilters,
  type ViewFilterConditionVO,
} from "busabase-contract/types";
import "server-only";

import { ORPCError } from "@orpc/server";
import { and, asc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import { iStringToText } from "openlib/i18n/i-string";
import { getContextSpaceId } from "../../../../context";
import type { BaseFieldPO, CommitPO, OperationPO } from "../../../../db/schema";
import { busabaseBaseFields, busabaseBases, busabaseOperations } from "../../../../db/schema";
import { parseCommitPayload } from "../../../../logic/commit-payload-schemas";
import type { MergeCtx } from "../../../../logic/cr-lifecycle";
import { formulaStaleConflict } from "../../../../logic/formula-merge-conflict";
import { id, requireBaseId } from "../../../../logic/kernel";
import { colorNewChoices, nextChoiceColor } from "../../utils/choice-colors";
import { CONVERT_FIELD_GONE_MESSAGE } from "../../utils/field-conversion";
import { mergeFieldHelpOptions } from "../../utils/field-help-options";
import { PRIMARY_FIELD_DELETE_MESSAGE } from "../../utils/primary-field";
import { assertFieldDeletable } from "../field-deletion";
import { applyCreatedFieldVisibility } from "../field-visibility";
import { assertFormulaMergeValid, recalculateFormulaRecords } from "../formula-recalculation";
import { getPrimaryFieldIdFromDb } from "../queries";
import {
  assertForwardFieldDeletableOrThrow,
  assertReverseColumnRestorableOrThrow,
  pairReverseRelationFields,
  resolveReverseRelationOptions,
} from "../reverse-relations";

export const mergeBaseAddField = async (ctx: MergeCtx, item: OperationPO, headCommit: CommitPO) => {
  const { db, timestamp } = ctx;
  const baseId = requireBaseId(item.baseId, item.operation);
  const fieldData = parseCommitPayload("base_add_field", headCommit.payload);
  const fields = await db
    .select()
    .from(busabaseBaseFields)
    .where(and(eq(busabaseBaseFields.baseId, baseId), isNull(busabaseBaseFields.deletedAt)));
  if (fields.some((field) => field.slug === fieldData.slug)) {
    throw new ORPCError("CONFLICT", { message: `Field already exists: ${fieldData.slug}` });
  }
  const type = fieldData.type ?? "text";
  const options = await resolveReverseRelationOptions(db, {
    baseId,
    slug: fieldData.slug,
    type,
    options: (fieldData.options ?? {}) as BaseFieldPO["options"],
  });
  if ((type === "select" || type === "multiselect") && options.choices) {
    options.choices = colorNewChoices(options.choices);
  }
  assertFormulaMergeValid(
    { slug: fieldData.slug, type, options: (fieldData.options ?? {}) as BaseFieldPO["options"] },
    fields,
    fieldData.formulaDependencies,
  );
  // Resolve spaceId: query the base row (most reliable across local + cloud).
  const [baseRow] = await db
    .select({ spaceId: busabaseBases.spaceId })
    .from(busabaseBases)
    .where(eq(busabaseBases.id, baseId))
    .limit(1);
  const spaceId = baseRow?.spaceId ?? getContextSpaceId();
  const fieldId = fieldData.fieldId ?? id("bsf");
  await db.insert(busabaseBaseFields).values({
    id: fieldId,
    baseId,
    spaceId,
    slug: fieldData.slug,
    name: iStringToText(fieldData.name),
    type,
    required: type === "formula" ? false : (fieldData.required ?? false),
    position: fields.length,
    options,
  });
  const updatedViewIds = await applyCreatedFieldVisibility(db, {
    baseId,
    fieldSlug: fieldData.slug,
    originViewId: fieldData.originViewId,
    fieldsBefore: fields,
    timestamp,
  });
  ctx.mergedViewIds.push(...updatedViewIds);
  if (type === "formula") {
    await recalculateFormulaRecords(ctx, baseId, fieldData.slug, item.id);
  }
  const reverseOfFieldId = (fieldData.options as { reverseOfFieldId?: unknown } | undefined)
    ?.reverseOfFieldId;
  if (type === "relation" && typeof reverseOfFieldId === "string") {
    await pairReverseRelationFields(db, fieldId, reverseOfFieldId);
  }
  await db
    .update(busabaseOperations)
    .set({ status: "merged", updatedAt: timestamp })
    .where(eq(busabaseOperations.id, item.id));
};

export const mergeBaseDeleteField = async (
  ctx: MergeCtx,
  item: OperationPO,
  headCommit: CommitPO,
) => {
  const { db, timestamp } = ctx;
  const fieldData = parseCommitPayload("base_delete_field", headCommit.payload);
  const baseId = requireBaseId(item.baseId, item.operation);
  const primaryFieldId = await getPrimaryFieldIdFromDb(db, baseId);
  if (primaryFieldId === fieldData.fieldId) {
    const { ORPCError } = await import("@orpc/server");
    throw new ORPCError("BAD_REQUEST", { message: PRIMARY_FIELD_DELETE_MESSAGE });
  }
  const [deleting] = await db
    .select()
    .from(busabaseBaseFields)
    .where(
      and(eq(busabaseBaseFields.id, fieldData.fieldId), eq(busabaseBaseFields.baseId, baseId)),
    );
  if (!deleting) {
    throw new ORPCError("NOT_FOUND", { message: `Field not found: ${fieldData.fieldId}` });
  }
  await assertFieldDeletable(db, deleting);
  if (deleting.type === "relation") {
    await assertForwardFieldDeletableOrThrow(db, deleting);
  }
  await db
    .update(busabaseBaseFields)
    .set({ deletedAt: timestamp })
    .where(
      and(eq(busabaseBaseFields.id, fieldData.fieldId), eq(busabaseBaseFields.baseId, baseId)),
    );

  // Soft-delete the projected field values so they leave search/lookup results.
  const { busabaseFieldValues } = await import("../../../../db/schema");
  await db
    .update(busabaseFieldValues)
    .set({ deletedAt: timestamp })
    .where(
      and(
        eq(busabaseFieldValues.fieldId, fieldData.fieldId),
        isNull(busabaseFieldValues.deletedAt),
      ),
    );

  // Remove the deleted field from all view filters, sorts, visibleFieldSlugs, and widths.
  const { busabaseViews } = await import("../../../../db/schema");
  if (item.baseId && fieldData.slug) {
    const views = await db
      .select()
      .from(busabaseViews)
      .where(and(eq(busabaseViews.baseId, item.baseId), eq(busabaseViews.status, "active")));
    const deletedFieldId = fieldData.fieldId;
    for (const view of views) {
      const config = view.config as {
        filters?: ViewFilterConditionVO[];
        filterConjunction?: "and" | "or";
        sorts?: Array<{ fieldSlug: string; fieldId?: string }>;
        visibleFieldSlugs?: string[];
        fieldOrderSlugs?: string[];
        hiddenFieldSlugs?: string[];
        fieldWidths?: Record<string, number>;
      };
      const slug = fieldData.slug;
      // Drop by stable fieldId when present (slug-reuse safe); fall back to slug
      // for legacy entries that predate the fieldId migration.
      const matchesDeleted = (entry: { fieldSlug: string; fieldId?: string }) =>
        entry.fieldId ? entry.fieldId === deletedFieldId : entry.fieldSlug === slug;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const updatedConfig: any = {
        ...config,
        // A deleted computed column must not broaden a saved view by removing its filter.
        // Keep its stable reference as a nonmatching leaf until restored or repaired.
        // Existing non-lookup flat-filter cleanup stays unchanged.
        filters:
          deleting.type === "lookup" || deleting.type === "formula"
            ? mapViewFilters(config.filters ?? [], (filter) =>
                matchesDeleted(filter) ? { ...filter, fieldId: deletedFieldId } : filter,
              )
            : config.filterConjunction || config.filters?.some(isViewFilterGroup)
              ? config.filters
              : config.filters?.filter((f) => isViewFilterGroup(f) || !matchesDeleted(f)),
        sorts: config.sorts?.filter((s) => !matchesDeleted(s)),
        visibleFieldSlugs: config.visibleFieldSlugs?.filter((s) => s !== slug),
        fieldOrderSlugs: config.fieldOrderSlugs?.filter((s) => s !== slug),
        hiddenFieldSlugs: config.hiddenFieldSlugs?.filter((s) => s !== slug),
        fieldWidths: config.fieldWidths
          ? Object.fromEntries(Object.entries(config.fieldWidths).filter(([key]) => key !== slug))
          : undefined,
      };
      await db
        .update(busabaseViews)
        .set({ config: updatedConfig, updatedAt: timestamp })
        .where(eq(busabaseViews.id, view.id));
    }
  }

  // Formula deletion was rejected above if it had any downstream calculation.
  // Its removed projection needs no record backfill, including for invalid formulas.
  if (deleting.type !== "formula") {
    await recalculateFormulaRecords(ctx, baseId, deleting.slug, item.id);
  }
  await db
    .update(busabaseOperations)
    .set({ status: "merged", updatedAt: timestamp })
    .where(eq(busabaseOperations.id, item.id));
};

export const mergeBaseUpdateField = async (
  ctx: MergeCtx,
  item: OperationPO,
  headCommit: CommitPO,
) => {
  const { db, timestamp } = ctx;
  const fieldData = parseCommitPayload("base_update_field", headCommit.payload);
  const baseId = requireBaseId(item.baseId, item.operation);
  const fields = await db
    .select()
    .from(busabaseBaseFields)
    .where(and(eq(busabaseBaseFields.baseId, baseId), isNull(busabaseBaseFields.deletedAt)));
  const currentField = fields.find((field) => field.id === fieldData.fieldId);
  if (!currentField) {
    const { ORPCError } = await import("@orpc/server");
    throw new ORPCError("NOT_FOUND", { message: `Field not found: ${fieldData.fieldId}` });
  }
  // Help is common metadata, independent of type-specific settings. Resolve it
  // against the live row so queued help changes never restore stale options.
  const nextOptions = mergeFieldHelpOptions(
    currentField.options,
    fieldData.options as BaseFieldPO["options"] | undefined,
    fieldData.help,
  );
  if (
    (currentField.type === "select" || currentField.type === "multiselect") &&
    nextOptions.choices
  ) {
    nextOptions.choices = colorNewChoices(nextOptions.choices, currentField.options.choices);
  }
  // The options editor never sees a skill field's custom prompts (`toFieldVO`
  // drops them), so replacing the bag must not read as clearing them.
  if (currentField.options.agentPrompts) {
    nextOptions.agentPrompts = currentField.options.agentPrompts;
  }
  // A relation's pairing is structural, not part of what an options editor
  // round-trips: keep the reverse-column link and the pair's inverse id when a
  // patch leaves them out (an options patch replaces the whole bag).
  if (currentField.type === "relation") {
    for (const key of ["reverseOfFieldId", "inverseFieldId"] as const) {
      if (nextOptions[key] === undefined && currentField.options[key] !== undefined) {
        nextOptions[key] = currentField.options[key];
      }
    }
  }
  if (
    currentField.type === "formula" &&
    typeof fieldData.formulaBaseExpression === "string" &&
    fieldData.formulaBaseExpression !== currentField.options.formula?.expression
  ) {
    throw formulaStaleConflict(
      "Formula changed since this request was created. Revise the request before merging, or close it and submit a new request.",
      { reason: "formula_changed", fieldId: currentField.id, fieldSlug: currentField.slug },
    );
  }
  assertFormulaMergeValid(
    { ...currentField, options: nextOptions },
    fields,
    fieldData.formulaDependencies,
  );

  // When a field is being promoted to required, every active record must already
  // carry a non-empty value — otherwise the new constraint would be retroactively
  // violated. Block the merge and surface the offending record ids.
  if (fieldData.required === true && currentField.type !== "formula") {
    const { ORPCError } = await import("@orpc/server");
    const [currentField] = await db
      .select()
      .from(busabaseBaseFields)
      .where(eq(busabaseBaseFields.id, fieldData.fieldId))
      .limit(1);
    if (currentField && !currentField.required) {
      const { busabaseFieldValues } = await import("../../../../db/schema");
      const { busabaseRecords } = await import("../../../../db/schema");
      const { isEmptyFieldValue } = await import("../../field-types");
      // Scan active records in bounded id-keyset chunks (loading each chunk's
      // values via inArray) instead of the whole base + whole column at once.
      const GUARD_SCAN_CHUNK = 500;
      const offending: string[] = [];
      let cursor = "";
      for (;;) {
        const recordChunk = await db
          .select({ id: busabaseRecords.id })
          .from(busabaseRecords)
          .where(
            and(
              eq(busabaseRecords.baseId, currentField.baseId),
              eq(busabaseRecords.status, "active"),
              gt(busabaseRecords.id, cursor),
            ),
          )
          .orderBy(asc(busabaseRecords.id))
          .limit(GUARD_SCAN_CHUNK);
        if (recordChunk.length === 0) break;
        const recordIds = recordChunk.map((record) => record.id);
        const valueRows = await db
          .select()
          .from(busabaseFieldValues)
          .where(
            and(
              eq(busabaseFieldValues.fieldId, fieldData.fieldId),
              isNull(busabaseFieldValues.deletedAt),
              isNull(busabaseFieldValues.changeRequestId),
              inArray(busabaseFieldValues.recordId, recordIds),
            ),
          );
        const valueByRecord = new Map(valueRows.map((row) => [row.recordId, row]));
        for (const record of recordChunk) {
          const row = valueByRecord.get(record.id);
          const raw = row
            ? (row.valueJson ?? row.valueText ?? row.valueNumber ?? row.valueBool ?? null)
            : null;
          if (isEmptyFieldValue(raw)) {
            offending.push(record.id);
          }
        }
        const last = recordChunk[recordChunk.length - 1];
        if (!last || recordChunk.length < GUARD_SCAN_CHUNK) break;
        cursor = last.id;
      }
      if (offending.length > 0) {
        throw new ORPCError("BAD_REQUEST", {
          message: `Cannot make "${currentField.slug}" required — ${offending.length} active record${
            offending.length === 1 ? "" : "s"
          } ${offending.length === 1 ? "has" : "have"} no value. Fill them in first.`,
          data: { fieldId: fieldData.fieldId, recordIds: offending },
        });
      }
    }
  }

  // When choices are removed from a select/multiselect field, any active record
  // still referencing a removed choice id would be left with a dangling value.
  // Block the merge so the user consciously resolves those records first.
  if (fieldData.options && Array.isArray((fieldData.options as { choices?: unknown }).choices)) {
    const { ORPCError } = await import("@orpc/server");
    const [currentField] = await db
      .select()
      .from(busabaseBaseFields)
      .where(eq(busabaseBaseFields.id, fieldData.fieldId))
      .limit(1);
    if (currentField && (currentField.type === "select" || currentField.type === "multiselect")) {
      const nextChoiceIds = new Set(
        ((fieldData.options as { choices?: Array<{ id: string }> }).choices ?? []).map((c) => c.id),
      );
      const prevChoiceIds = new Set((currentField.options.choices ?? []).map((c) => c.id));
      const removed = [...prevChoiceIds].filter((cid) => !nextChoiceIds.has(cid));
      if (removed.length > 0) {
        const { busabaseFieldValues } = await import("../../../../db/schema");
        const { busabaseRecords } = await import("../../../../db/schema");
        // Scan the projected values in bounded id-keyset chunks rather than the
        // whole column at once.
        const GUARD_SCAN_CHUNK = 500;
        const removedSet = new Set(removed);
        const affected = new Set<string>();
        let cursor = "";
        for (;;) {
          const valueRows = await db
            .select({
              id: busabaseFieldValues.id,
              recordId: busabaseFieldValues.recordId,
              valueJson: busabaseFieldValues.valueJson,
              valueText: busabaseFieldValues.valueText,
              status: busabaseRecords.status,
            })
            .from(busabaseFieldValues)
            .innerJoin(busabaseRecords, eq(busabaseFieldValues.recordId, busabaseRecords.id))
            .where(
              and(
                eq(busabaseFieldValues.fieldId, fieldData.fieldId),
                isNull(busabaseFieldValues.deletedAt),
                isNull(busabaseFieldValues.changeRequestId),
                gt(busabaseFieldValues.id, cursor),
              ),
            )
            .orderBy(asc(busabaseFieldValues.id))
            .limit(GUARD_SCAN_CHUNK);
          if (valueRows.length === 0) break;
          for (const row of valueRows) {
            if (row.status !== "active" || !row.recordId) continue;
            const raw = row.valueJson ?? row.valueText ?? null;
            const ids = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
            if (ids.some((cid) => typeof cid === "string" && removedSet.has(cid))) {
              affected.add(row.recordId);
            }
          }
          const last = valueRows[valueRows.length - 1];
          if (!last || valueRows.length < GUARD_SCAN_CHUNK) break;
          cursor = last.id;
        }
        if (affected.size > 0) {
          throw new ORPCError("BAD_REQUEST", {
            message: `Cannot remove ${removed.length} choice${
              removed.length === 1 ? "" : "s"
            } from "${currentField.slug}" — ${affected.size} active record${
              affected.size === 1 ? "" : "s"
            } still reference ${removed.length === 1 ? "it" : "them"}. Reassign those records first.`,
            data: {
              fieldId: fieldData.fieldId,
              removedChoiceIds: removed,
              affectedRecordIds: [...affected],
            },
          });
        }
      }
    }
  }

  const updateSet: Record<string, unknown> = {};
  if (fieldData.name !== undefined) updateSet.name = iStringToText(fieldData.name);
  if (fieldData.required !== undefined) updateSet.required = fieldData.required;
  if (currentField.type === "formula") updateSet.required = false;
  if (fieldData.options !== undefined || fieldData.help !== undefined)
    updateSet.options = nextOptions;

  if (Object.keys(updateSet).length > 0) {
    await db
      .update(busabaseBaseFields)
      .set(updateSet as Partial<BaseFieldPO>)
      .where(eq(busabaseBaseFields.id, fieldData.fieldId));
  }
  if (
    currentField.type === "relation" &&
    typeof nextOptions.reverseOfFieldId === "string" &&
    currentField.options.reverseOfFieldId === undefined
  ) {
    await pairReverseRelationFields(db, currentField.id, nextOptions.reverseOfFieldId);
  }
  if (
    currentField.type === "formula" &&
    currentField.options.formula?.expression !== nextOptions.formula?.expression
  ) {
    await recalculateFormulaRecords(ctx, baseId, currentField.slug, item.id);
  }
  await db
    .update(busabaseOperations)
    .set({ status: "merged", updatedAt: timestamp })
    .where(eq(busabaseOperations.id, item.id));
};

export const mergeBaseConvertField = async (
  ctx: MergeCtx,
  item: OperationPO,
  headCommit: CommitPO,
) => {
  const { db, timestamp } = ctx;
  const fieldData = parseCommitPayload("base_convert_field", headCommit.payload);

  const { busabaseFieldValues, busabaseCommits, busabaseRecords } = await import(
    "../../../../db/schema"
  );
  const { convertFieldValue } = await import("../../utils/field-conversion");
  const { normalizeFieldValue } = await import("../../../../logic/vo");
  const { isFileFieldType } = await import("../../field-types");
  // attachment ⇄ drive keeps the same files, so it keeps the column's file
  // limits too, and re-indexes each record's asset usages under the new paths.
  const betweenFileTypes =
    isFileFieldType(fieldData.fromType) && isFileFieldType(fieldData.newType);
  const syncRecordAssetUsages = betweenFileTypes
    ? (await import("../../../assets/handlers")).syncRecordAssetUsages
    : null;

  // Resolve the field's slug — the authoritative record data is keyed by slug in
  // each record's head-commit `fields` JSON, and we rewrite that below.
  const [fieldRow] = await db
    .select({
      slug: busabaseBaseFields.slug,
      baseId: busabaseBaseFields.baseId,
      options: busabaseBaseFields.options,
      deletedAt: busabaseBaseFields.deletedAt,
    })
    .from(busabaseBaseFields)
    .where(eq(busabaseBaseFields.id, fieldData.fieldId))
    .limit(1);
  // The column can be removed while the change waits. Converting it then would
  // rewrite values nobody can see and report success.
  if (!fieldRow || fieldRow.deletedAt) {
    const { ORPCError } = await import("@orpc/server");
    throw new ORPCError("BAD_REQUEST", { message: CONVERT_FIELD_GONE_MESSAGE });
  }
  const fieldSlug = fieldRow.slug ?? fieldData.slug ?? null;

  // Field-value scan is chunked (id keyset) so converting a field on a large base
  // never loads the whole column — nor holds every converted value — in memory.
  const CONVERT_SCAN_CHUNK = 500;
  const valueScopeFilter = and(
    eq(busabaseFieldValues.fieldId, fieldData.fieldId),
    isNull(busabaseFieldValues.changeRequestId),
  );
  const scanChunk = (cursor: string) =>
    db
      .select()
      .from(busabaseFieldValues)
      .where(and(valueScopeFilter, gt(busabaseFieldValues.id, cursor)))
      .orderBy(asc(busabaseFieldValues.id))
      .limit(CONVERT_SCAN_CHUNK);

  // Pass 1 (auto_create only): collect one choice per distinct value across the
  // WHOLE column, scanned in bounded chunks. Choice ids follow discovery order
  // (now deterministic by id); each value still resolves to its own choice by
  // name in the conversion below, so the mapping is unchanged.
  let newChoices = colorNewChoices(fieldData.choices ?? []);
  if (
    (fieldData.newType === "select" || fieldData.newType === "multiselect") &&
    fieldData.selectChoiceMode === "auto_create"
  ) {
    const existingNames = new Set(newChoices.map((c) => c.name));
    const extra: typeof newChoices = [];
    let cursor = "";
    for (;;) {
      const chunk = await scanChunk(cursor);
      if (chunk.length === 0) break;
      for (const row of chunk) {
        const raw = row.valueJson ?? row.valueText ?? row.valueNumber ?? row.valueBool ?? null;
        if (raw === null || raw === undefined) continue;
        const text = typeof raw === "string" ? raw : String(raw);
        // A multiselect cell is comma-separated: `fromText` splits it and matches each
        // part against a choice NAME. So auto_create has to mint one choice per part —
        // minting a single choice from the whole cell (`"a,b"`) leaves every
        // comma-containing value matching nothing, and the conversion below silently
        // drops it to `[]` while parking a junk `"a,b"` choice on the field.
        // `select` keeps whole-cell semantics, which is what its `fromText` branch matches.
        const names =
          fieldData.newType === "multiselect"
            ? text
                .split(",")
                .map((part) => part.trim())
                .filter(Boolean)
            : text
              ? [text]
              : [];
        for (const name of names) {
          if (existingNames.has(name)) continue;
          existingNames.add(name);
          extra.push({
            id: `auto_${extra.length + newChoices.length}`,
            name,
            color: nextChoiceColor([...newChoices, ...extra]),
          });
        }
      }
      const last = chunk[chunk.length - 1];
      if (!last || chunk.length < CONVERT_SCAN_CHUNK) break;
      cursor = last.id;
    }
    newChoices = [...newChoices, ...extra];
  }

  // Update the field type (and clear/set options)
  const newOptions: BaseFieldPO["options"] =
    fieldData.newType === "select" || fieldData.newType === "multiselect"
      ? { choices: newChoices }
      : {};
  if (fieldRow?.options.help) newOptions.help = fieldRow.options.help;
  if (betweenFileTypes && fieldRow?.options.attachment) {
    newOptions.attachment = fieldRow.options.attachment;
  }
  // Dormant while the column is a drive, back when it becomes a skill again.
  if (betweenFileTypes && fieldRow?.options.agentPrompts) {
    newOptions.agentPrompts = fieldRow.options.agentPrompts;
  }
  await db
    .update(busabaseBaseFields)
    .set({
      type: fieldData.newType,
      options: newOptions,
      ...(fieldData.name !== undefined ? { name: iStringToText(fieldData.name) } : {}),
    })
    .where(eq(busabaseBaseFields.id, fieldData.fieldId));

  // Rewrite the authoritative record data for one chunk. Records are hydrated from
  // their head commit's `fields` JSON (NOT from busabase_field_values), so without
  // this the displayed/edited value would keep the pre-conversion representation
  // while the index held the converted one — e.g. a select cell holding a raw label
  // instead of a choice id. Batched reads (was 2 SELECTs per record → 3N queries);
  // per-commit writes, since each record's head commit gets a distinct value.
  const rewriteCommitFields = async (convertedByRecord: Map<string, unknown>) => {
    if (!fieldSlug || convertedByRecord.size === 0) return;
    const recordIds = [...convertedByRecord.keys()];
    const recordRows = await db
      .select({ id: busabaseRecords.id, headCommitId: busabaseRecords.headCommitId })
      .from(busabaseRecords)
      .where(inArray(busabaseRecords.id, recordIds));
    const headCommitIdByRecord = new Map(recordRows.map((row) => [row.id, row.headCommitId]));
    const headCommitIds = [...new Set(recordRows.map((row) => row.headCommitId))];
    const commitRows =
      headCommitIds.length > 0
        ? await db
            .select({ id: busabaseCommits.id, fields: busabaseCommits.payload })
            .from(busabaseCommits)
            .where(inArray(busabaseCommits.id, headCommitIds))
        : [];
    const fieldsByCommit = new Map(commitRows.map((row) => [row.id, row.fields]));
    for (const [recordId, converted] of convertedByRecord) {
      const headCommitId = headCommitIdByRecord.get(recordId);
      if (!headCommitId) continue;
      const fields = fieldsByCommit.get(headCommitId);
      if (!fields) continue;
      const nextFields = { ...fields, [fieldSlug]: converted };
      await db
        .update(busabaseCommits)
        .set({ payload: nextFields })
        .where(eq(busabaseCommits.id, headCommitId));
      if (syncRecordAssetUsages && fieldRow) {
        // Same files, re-indexed: one already missing must not fail the conversion.
        await syncRecordAssetUsages(fieldRow.baseId, recordId, nextFields, db, fields);
      }
    }
  };

  // Pass 2: convert each value → update its projected row → rewrite that record's
  // commit, all in bounded id-keyset chunks (updates don't touch id, so the keyset
  // stays stable). Peak memory is one chunk, not the whole column. Each record has
  // exactly one record-level value row for this field, so it lands in one chunk.
  let convertCursor = "";
  for (;;) {
    const chunk = await scanChunk(convertCursor);
    if (chunk.length === 0) break;
    const convertedByRecord = new Map<string, unknown>();
    for (const row of chunk) {
      const raw = row.valueJson ?? row.valueText ?? row.valueNumber ?? row.valueBool ?? null;
      let converted: unknown = null;
      if (raw !== null && raw !== undefined) {
        try {
          converted = convertFieldValue(raw, fieldData.fromType, fieldData.newType, {
            choices: newChoices,
          });
        } catch {
          converted = null;
        }
      }
      if (row.recordId) convertedByRecord.set(row.recordId, converted);
      // Pass the TARGET type: `normalizeFieldValue` only projects `valueDate` (and
      // the json-like columns) when it knows the type, so without it a column
      // converted to `date` could never be range-filtered or sorted by date.
      const norm = normalizeFieldValue(converted, fieldData.newType);
      await db
        .update(busabaseFieldValues)
        .set({
          fieldType: fieldData.newType,
          valueText: norm.valueText ?? null,
          valueNumber: norm.valueNumber ?? null,
          valueBool: norm.valueBool ?? null,
          valueDate: norm.valueDate ? new Date(norm.valueDate) : null,
          valueJson: norm.valueJson !== undefined ? norm.valueJson : null,
          updatedAt: timestamp,
        })
        .where(eq(busabaseFieldValues.id, row.id));
    }
    await rewriteCommitFields(convertedByRecord);
    const last = chunk[chunk.length - 1];
    if (!last || chunk.length < CONVERT_SCAN_CHUNK) break;
    convertCursor = last.id;
  }

  if (fieldRow && fieldSlug) {
    await recalculateFormulaRecords(ctx, fieldRow.baseId, fieldSlug, item.id);
  }

  await db
    .update(busabaseOperations)
    .set({ status: "merged", updatedAt: timestamp })
    .where(eq(busabaseOperations.id, item.id));
};

export const mergeBaseReorderFields = async (
  ctx: MergeCtx,
  item: OperationPO,
  headCommit: CommitPO,
) => {
  const { db, timestamp } = ctx;
  const baseId = requireBaseId(item.baseId, item.operation);
  const fieldData = parseCommitPayload("base_reorder_fields", headCommit.payload);
  if (!fieldData.fieldIds || fieldData.fieldIds.length === 0) {
    throw new Error(`base_reorder_fields commit missing fieldIds: ${item.id}`);
  }
  // Validate that all fieldIds belong to this base to prevent cross-base corruption.
  const { ORPCError } = await import("@orpc/server");
  const existingFields = await db
    .select({ id: busabaseBaseFields.id, baseId: busabaseBaseFields.baseId })
    .from(busabaseBaseFields)
    .where(and(eq(busabaseBaseFields.baseId, baseId), isNull(busabaseBaseFields.deletedAt)));
  const validFieldIds = new Set(existingFields.map((f) => f.id));
  const crossBaseIds = fieldData.fieldIds.filter((fid) => !validFieldIds.has(fid));
  if (crossBaseIds.length > 0) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Cannot reorder fields — ${crossBaseIds.length} fieldId(s) do not belong to base "${baseId}": ${crossBaseIds.join(", ")}`,
      data: { baseId, invalidFieldIds: crossBaseIds },
    });
  }
  for (let i = 0; i < fieldData.fieldIds.length; i++) {
    await db
      .update(busabaseBaseFields)
      .set({ position: i })
      .where(eq(busabaseBaseFields.id, fieldData.fieldIds[i]));
  }
  await db
    .update(busabaseOperations)
    .set({ status: "merged", updatedAt: timestamp })
    .where(eq(busabaseOperations.id, item.id));
};

export const mergeBaseRestoreField = async (
  ctx: MergeCtx,
  item: OperationPO,
  headCommit: CommitPO,
) => {
  const { db, timestamp } = ctx;
  const fieldData = parseCommitPayload("base_restore_field", headCommit.payload);

  // Guard slug reuse: a field's slug is freed once it is deleted, so a new active
  // field can take it. Restoring the old field would then leave two active fields
  // with the same slug — fail with a clear message instead (mirrors the base/node
  // restore slug-collision guards).
  const [restoring] = await db
    .select({
      id: busabaseBaseFields.id,
      baseId: busabaseBaseFields.baseId,
      slug: busabaseBaseFields.slug,
      type: busabaseBaseFields.type,
      options: busabaseBaseFields.options,
    })
    .from(busabaseBaseFields)
    .where(eq(busabaseBaseFields.id, fieldData.fieldId))
    .limit(1);
  if (restoring) {
    await assertReverseColumnRestorableOrThrow(db, restoring);
    const [slugTaken] = await db
      .select({ id: busabaseBaseFields.id })
      .from(busabaseBaseFields)
      .where(
        and(
          eq(busabaseBaseFields.baseId, restoring.baseId),
          eq(busabaseBaseFields.slug, restoring.slug),
          isNull(busabaseBaseFields.deletedAt),
          ne(busabaseBaseFields.id, fieldData.fieldId),
        ),
      )
      .limit(1);
    if (slugTaken) {
      const { ORPCError } = await import("@orpc/server");
      throw new ORPCError("CONFLICT", {
        message: `Cannot restore: the field slug "${restoring.slug}" is now used by another field. Rename it first.`,
        data: { fieldId: fieldData.fieldId, slug: restoring.slug },
      });
    }
  }

  await db
    .update(busabaseBaseFields)
    .set({ deletedAt: null })
    .where(eq(busabaseBaseFields.id, fieldData.fieldId));
  const { busabaseFieldValues } = await import("../../../../db/schema");
  await db
    .update(busabaseFieldValues)
    .set({ deletedAt: null })
    .where(eq(busabaseFieldValues.fieldId, fieldData.fieldId));
  if (restoring) {
    await recalculateFormulaRecords(ctx, restoring.baseId, restoring.slug, item.id);
  }
  await db
    .update(busabaseOperations)
    .set({ status: "merged", updatedAt: timestamp })
    .where(eq(busabaseOperations.id, item.id));
};
