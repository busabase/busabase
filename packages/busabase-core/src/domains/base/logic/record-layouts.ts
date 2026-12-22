import "server-only";

import { ORPCError } from "@orpc/server";
import {
  type BaseFieldVO,
  canPinRecordLayoutField,
  type RecordLayoutConfigVO,
  type RecordLayoutVO,
} from "busabase-contract/types";
import { and, asc, eq, ne } from "drizzle-orm";
import { getContextSpaceId } from "../../../context";
import { type DbInstance, getDb } from "../../../db";
import { busabaseRecordLayouts as layouts, type RecordLayoutPO } from "../schema";
import { getBase } from "./queries";

export const toRecordLayoutVO = (row: RecordLayoutPO): RecordLayoutVO => ({
  id: row.id,
  baseId: row.baseId,
  name: row.name,
  description: row.description,
  config: row.config,
  status: row.status,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  archivedAt: row.archivedAt?.toISOString() ?? null,
});

const scopedToBase = (baseId: string) =>
  and(eq(layouts.spaceId, getContextSpaceId()), eq(layouts.baseId, baseId));

export const layoutConflict = (message: string, layoutId: string) =>
  new ORPCError("CONFLICT", {
    message,
    data: { reason: "record_layout_changed", layoutId },
  });

export const listRecordLayouts = async (
  baseId: string,
  status: RecordLayoutVO["status"] = "active",
) => {
  const base = await getBase(baseId);
  if (!base || base.archivedAt) return [];
  const db = await getDb();
  const rows = await db
    .select()
    .from(layouts)
    .where(and(scopedToBase(base.id), eq(layouts.status, status)))
    .orderBy(asc(layouts.createdAt), asc(layouts.id));
  return rows.map(toRecordLayoutVO);
};

/** Internal lookup after the caller has resolved the Base and checked its ACL. */
export const findLayout = async (db: DbInstance, baseId: string, layoutId: string) => {
  const [row] = await db
    .select()
    .from(layouts)
    .where(and(scopedToBase(baseId), eq(layouts.id, layoutId)))
    .limit(1);
  return row;
};

export const getRecordLayout = async (baseId: string, layoutId: string) => {
  const base = await getBase(baseId);
  if (!base || base.archivedAt) return null;
  const row = await findLayout(await getDb(), base.id, layoutId);
  return row?.status === "active" ? toRecordLayoutVO(row) : null;
};

export const assertLayoutNameAvailable = async (
  db: DbInstance,
  baseId: string,
  layoutId: string,
  name: string,
) => {
  const [sibling] = await db
    .select({ id: layouts.id })
    .from(layouts)
    .where(
      and(
        scopedToBase(baseId),
        eq(layouts.name, name),
        eq(layouts.status, "active"),
        ne(layouts.id, layoutId),
      ),
    )
    .limit(1);
  if (sibling) {
    throw layoutConflict(`Record layout already exists: ${name}`, layoutId);
  }
};

type LayoutField = Pick<BaseFieldVO, "id" | "slug" | "type">;

/** Match the reader's handling of schema changes when reusing a saved layout.
 * Fields arrive in Base order, so the first field already supplies the title.
 * Never look up a saved ID by slug, even if a replacement uses the same slug.
 */
export const reconcileSavedLayout = (
  fields: readonly LayoutField[],
  config: RecordLayoutConfigVO,
): RecordLayoutConfigVO => {
  const byId = new Map(fields.slice(1).map((field) => [field.id, field]));
  const pinnedFieldIds: string[] = [];
  const unpinned: string[] = [];
  for (const id of config.pinnedFieldIds) {
    const field = byId.get(id);
    if (!field) continue;
    if (canPinRecordLayoutField(field.type)) pinnedFieldIds.push(id);
    else unpinned.push(id);
  }
  const sections = config.sections
    .map((section) => ({
      ...section,
      fieldIds: section.fieldIds.filter((id) => byId.has(id)),
    }))
    .filter((section) => section.fieldIds.length > 0);
  if (unpinned.length) sections.unshift({ title: "", collapsed: false, fieldIds: unpinned });
  return { ...config, pinnedFieldIds, sections };
};

/** Fields arrive in Base order. Only the initial proposal can resolve slugs:
 * reusing a deleted field's slug must never redirect an approved operation.
 */
export const resolveLayoutFields = (
  fields: readonly LayoutField[],
  config: RecordLayoutConfigVO,
  mode: { phase: "proposal" } | { phase: "merge"; layoutId: string },
): RecordLayoutConfigVO => {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const bySlug = new Map(fields.map((field) => [field.slug, field]));
  const seen = new Set<string>();
  const invalid = (message: string) =>
    mode.phase === "merge"
      ? layoutConflict(message, mode.layoutId)
      : new ORPCError("BAD_REQUEST", { message });
  const resolve = (ref: string, pinned: boolean) => {
    const field = byId.get(ref) ?? (mode.phase === "proposal" ? bySlug.get(ref) : undefined);
    if (!field) throw invalid(`Unknown layout field: ${ref}`);
    if (field.id === fields[0]?.id) {
      throw invalid("The primary field already supplies the record title.");
    }
    if (seen.has(field.id)) throw invalid(`Duplicate layout field: ${ref}`);
    if (pinned && !canPinRecordLayoutField(field.type)) {
      throw invalid(`Cannot pin a ${field.type} field: ${ref}`);
    }
    seen.add(field.id);
    return field.id;
  };
  return {
    pinnedFieldIds: config.pinnedFieldIds.map((ref) => resolve(ref, true)),
    sections: config.sections.map((section) => ({
      ...section,
      fieldIds: section.fieldIds.map((ref) => resolve(ref, false)),
    })),
    hideEmptyFields: config.hideEmptyFields,
  };
};
