// Drizzle tables owned by the base domain (structured records + views). They FK
// into the kernel tables (busabaseNodes / busabaseCommits / change-requests / operations);
// those refs are lazy `() =>` thunks, so the cross-module import cycle with
// ../../db/schema resolves safely at runtime.
import type { CustomAgentPrompts } from "busabase-contract/contract/node-agent-prompt-schemas";
import type {
  LookupRollup,
  RecordLayoutConfigVO,
  ViewFilterConditionVO,
  ViewFilterConjunction,
} from "busabase-contract/types";
import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  busabaseChangeRequests,
  busabaseCommits,
  busabaseNodes,
  busabaseOperations,
} from "../../db/schema";
import { spaceIdColumn } from "../../db/space-column";

export const busabaseFieldTypeEnum = pgEnum("busabase_field_type", [
  "text",
  "longtext",
  "markdown",
  "html",
  "attachment",
  "drive",
  "skill",
  "relation",
  "member",
  "appUser",
  "number",
  "date",
  "checkbox",
  "select",
  "multiselect",
  "url",
  "embed",
  "email",
  "phone",
  "created_time",
  "updated_time",
  "created_by",
  "updated_by",
  "auto_number",
  "ai_summary",
  "ai_tags",
  "code",
  "json",
  "yaml",
  "formula",
  "lookup",
  "whiteboard",
]);

export const busabaseBases = pgTable(
  "busabase_bases",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    nodeId: text("node_id")
      .notNull()
      .references(() => busabaseNodes.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    reviewPolicy: jsonb("review_policy")
      .$type<{ kind: "single"; requiredApprovals: number }>()
      .notNull()
      .default({ kind: "single", requiredApprovals: 1 }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    archivedAt: timestamp("archived_at", { mode: "date" }),
    // Permanent-delete marker, kept in lockstep with the owning `busabase_nodes`
    // row's `deletedAt` (see purgeNode in logic/nodes.ts) so `bases.list` /
    // `bases.list({ status: "archived" })` can filter without joining the node table.
    deletedAt: timestamp("deleted_at", { mode: "date" }),
  },
  (base) => [
    uniqueIndex("busabase_bases_node_uniq").on(base.nodeId),
    // Slug uniqueness is per-space (two spaces may each have a "tasks" base).
    // Partial so an archived base frees its slug for reuse — the companion
    // busabase_nodes partial slug index frees the node slug in tandem.
    uniqueIndex("busabase_bases_space_slug_uniq")
      .on(base.spaceId, base.slug)
      .where(sql`${base.archivedAt} IS NULL`),
  ],
);

export const busabaseBaseFields = pgTable(
  "busabase_base_fields",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    baseId: text("base_id")
      .notNull()
      .references(() => busabaseBases.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    type: busabaseFieldTypeEnum("type").notNull(),
    required: boolean("required").notNull().default(false),
    position: integer("position").notNull().default(0),
    options: jsonb("options")
      .$type<{
        help?: { description?: string; example?: string };
        /**
         * A `skill` field's custom agent prompts. Stored here, never served from
         * here: `toFieldVO` drops them, `bases.getFieldAgentPrompts` reads them.
         */
        agentPrompts?: CustomAgentPrompts;
        targetBaseId?: string;
        multiple?: boolean;
        inverseFieldId?: string;
        reverseOfFieldId?: string;
        choices?: Array<{ id: string; name: string; color?: string }>;
        ai?: {
          sourceFieldIds?: string[];
          prompt?: string;
          model?: string;
          reviewRequired?: boolean;
        };
        /** `attachment` / `drive` per-field file limits (see field-types attachmentValidator). */
        attachment?: {
          maxFiles?: number;
          allowedMimeTypes?: string[];
          maxFileSize?: number;
        };
        embed?: {
          aspectRatio?: "16:9" | "4:3" | "1:1";
          height?: number;
          providers?: string[];
        };
        formula?: {
          expression: string;
          format?: "auto" | "number" | "currency" | "percent" | "date";
          precision?: number;
          currency?: string;
        };
        lookup?: {
          relationFieldSlug: string;
          targetFieldSlug: string;
          rollup?: LookupRollup;
          limit?: "all" | "first";
        };
      }>()
      .notNull()
      .default({}),
    deletedAt: timestamp("deleted_at", { mode: "date" }),
  },
  (base) => [
    index("busabase_fields_base_type_idx").on(base.baseId, base.type),
    uniqueIndex("busabase_fields_base_slug_uniq")
      .on(base.baseId, base.slug)
      .where(sql`${base.deletedAt} IS NULL`),
  ],
);

export const busabaseViews = pgTable(
  "busabase_views",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    baseId: text("base_id")
      .notNull()
      .references(() => busabaseBases.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    type: text("type").notNull().default("table"),
    config: jsonb("config")
      .$type<{
        filters?: ViewFilterConditionVO[];
        filterConjunction?: ViewFilterConjunction;
        sorts?: Array<{ direction: "asc" | "desc"; fieldSlug: string; fieldId?: string }>;
        visibleFieldSlugs?: string[] | null;
        fieldWidths?: Record<string, number>;
      }>()
      .notNull()
      .default({}),
    status: text("status").notNull().default("active"),
    // Shared tab order within the Base: lists sort by
    // (position, createdAt) and the lowest is the view the Base opens on. A
    // reorder renumbers every active sibling to 0..n-1 (see mergeViewUpdate).
    position: integer("position").notNull().default(0),
    createdBy: text("created_by").notNull(),
    archivedAt: timestamp("archived_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    uniqueIndex("busabase_views_base_slug_uniq")
      .on(base.baseId, base.slug)
      .where(sql`${base.archivedAt} IS NULL`),
    // Named for position from the start but keyed on createdAt until views had
    // a position; now it backs the (baseId, status) listing in tab order.
    index("busabase_views_base_status_position_idx").on(base.baseId, base.status, base.position),
  ],
);

export const busabaseRecordLayouts = pgTable(
  "busabase_record_layouts",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    baseId: text("base_id")
      .notNull()
      .references(() => busabaseBases.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    config: jsonb("config").$type<RecordLayoutConfigVO>().notNull(),
    status: text("status").$type<"active" | "archived">().notNull().default("active"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
    archivedAt: timestamp("archived_at", { mode: "date" }),
  },
  (layout) => [
    uniqueIndex("busabase_record_layouts_active_name_uniq")
      .on(layout.baseId, layout.name)
      .where(sql`${layout.status} = 'active'`),
    index("busabase_record_layouts_base_order_idx").on(
      layout.baseId,
      layout.status,
      layout.createdAt,
      layout.id,
    ),
  ],
);

export const busabaseRecords = pgTable(
  "busabase_records",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    baseId: text("base_id")
      .notNull()
      .references(() => busabaseBases.id, { onDelete: "cascade" }),
    headCommitId: text("head_commit_id")
      .notNull()
      .references(() => busabaseCommits.id, { onDelete: "restrict" }),
    parentRecordId: text("parent_record_id"),
    parentCommitId: text("parent_commit_id"),
    status: text("status").notNull().default("active"),
    createdBy: text("created_by").notNull(),
    archivedAt: timestamp("archived_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    index("busabase_records_base_created_idx").on(base.baseId, base.createdAt),
    index("busabase_records_status_created_idx").on(base.status, base.createdAt),
    index("busabase_records_head_commit_idx").on(base.headCommitId),
    // The activity feed: the newest records of a space, a page at a time.
    index("busabase_records_space_updated_id_idx").on(base.spaceId, base.updatedAt, base.id),
    // A view with filters and no sort lists records in the view comparator's
    // order: updatedAt to the millisecond, then id in code point order (see
    // view-sql-plan.ts). Indexed on exactly those expressions, a Kanban
    // column's first page reads its 20 rows instead of sorting the column —
    // 0.97 s → 0.01 s for a 750k-record column of a 3M-record Base.
    index("busabase_records_base_view_order_idx").on(
      base.baseId,
      sql`date_trunc('milliseconds', ${base.updatedAt}) desc`,
      sql`(${base.id} collate "C") desc`,
    ),
    // Before ordering by id, view-sql-plan asks whether a Base has any id
    // outside [0-9a-z] (an imported one). Indexing only those rows answers
    // from an index that is normally empty instead of scanning the Base:
    // 1.45 s → 1 ms at 3M records.
    index("busabase_records_base_odd_id_idx")
      .on(base.baseId)
      .where(sql`${base.id} !~ '^[0-9a-z]+$'`),
  ],
);

export const busabaseFieldValues = pgTable(
  "busabase_field_values",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    baseId: text("base_id")
      .notNull()
      .references(() => busabaseBases.id, { onDelete: "cascade" }),
    recordId: text("record_id").references(() => busabaseRecords.id, { onDelete: "cascade" }),
    changeRequestId: text("change_request_id").references(() => busabaseChangeRequests.id, {
      onDelete: "cascade",
    }),
    operationId: text("operation_id").references(() => busabaseOperations.id, {
      onDelete: "cascade",
    }),
    commitId: text("commit_id")
      .notNull()
      .references(() => busabaseCommits.id, { onDelete: "cascade" }),
    fieldId: text("field_id"),
    fieldSlug: text("field_slug").notNull(),
    fieldType: busabaseFieldTypeEnum("field_type").notNull(),
    valueText: text("value_text"),
    valueNumber: doublePrecision("value_number"),
    valueBool: boolean("value_bool"),
    valueDate: timestamp("value_date", { mode: "date" }),
    valueJson: jsonb("value_json").$type<unknown>(),
    valueHash: text("value_hash"),
    deletedAt: timestamp("deleted_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    // Deliberately (baseId, fieldSlug) only — NOT valueText. valueText now
    // projects up to 8,000 chars (see vo.ts VALUE_TEXT_INDEX_LIMIT), and a
    // multi-byte-heavy value at that length overflows Postgres's ~2,704-byte
    // btree row-size limit, aborting the write (2026-07-15 news-merge
    // incident: long Chinese article bodies/HTML). Exact-value lookups
    // (listRecordsByFieldText, e.g. de-dup-by-key search) still work — this
    // index narrows to the (base, field) row set, then the equality check on
    // valueText runs as a filter over that narrowed set. Full-text/substring
    // search continues to use the GIN indexes below, which are unaffected by
    // this limit (GIN doesn't have btree's fixed-size-entry constraint).
    index("busabase_field_values_base_field_idx").on(base.baseId, base.fieldSlug),
    index("busabase_field_values_text_fts_idx").using(
      "gin",
      sql`to_tsvector('simple', coalesce(${base.valueText}, ''))`,
    ),
    // Trigram indexes back the `ilike('%...%')` substring-match fallback in
    // logic/search.ts (partial-word matches the tsvector index above can't do,
    // since it only matches whole lexemes). Without these, that OR branch has
    // no usable index, so Postgres falls back to a full sequential scan for the
    // ENTIRE query — including queries with zero hits — and it gets slower as
    // busabase_field_values grows. Requires `CREATE EXTENSION pg_trgm` (see the
    // enable_pg_trgm migration).
    index("busabase_field_values_text_trgm_idx").using("gin", sql`${base.valueText} gin_trgm_ops`),
    index("busabase_field_values_slug_trgm_idx").using("gin", sql`${base.fieldSlug} gin_trgm_ops`),
    index("busabase_field_values_base_field_number_idx").on(
      base.baseId,
      base.fieldSlug,
      base.valueNumber,
    ),
    index("busabase_field_values_base_field_date_idx").on(
      base.baseId,
      base.fieldSlug,
      base.valueDate,
    ),
    // The chronological window query intersects date ranges using record ids.
    // Keeping ids beside active, non-null dates makes both sides index-only;
    // otherwise the first page reads millions of projection heap rows.
    index("busabase_field_values_active_date_record_idx")
      .on(base.baseId, base.fieldSlug, base.valueDate, base.recordId)
      .where(sql`${base.deletedAt} is null and ${base.valueDate} is not null`),
    index("busabase_field_values_record_idx").on(base.recordId),
    index("busabase_field_values_change_request_idx").on(base.changeRequestId),
    index("busabase_field_values_operation_idx").on(base.operationId),
    index("busabase_field_values_commit_idx").on(base.commitId),
  ],
);

export const busabaseRecordLinks = pgTable(
  "busabase_record_links",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    baseId: text("base_id")
      .notNull()
      .references(() => busabaseBases.id, { onDelete: "cascade" }),
    fieldId: text("field_id")
      .notNull()
      .references(() => busabaseBaseFields.id, { onDelete: "cascade" }),
    fieldSlug: text("field_slug").notNull(),
    sourceRecordId: text("source_record_id")
      .notNull()
      .references(() => busabaseRecords.id, { onDelete: "cascade" }),
    targetBaseId: text("target_base_id")
      .notNull()
      .references(() => busabaseBases.id, { onDelete: "cascade" }),
    targetRecordId: text("target_record_id")
      .notNull()
      .references(() => busabaseRecords.id, { onDelete: "cascade" }),
    commitId: text("commit_id")
      .notNull()
      .references(() => busabaseCommits.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    deletedAt: timestamp("deleted_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    uniqueIndex("busabase_record_links_source_field_target_uniq").on(
      base.sourceRecordId,
      base.fieldId,
      base.targetRecordId,
    ),
    index("busabase_record_links_source_field_idx").on(base.sourceRecordId, base.fieldId),
    index("busabase_record_links_target_idx").on(base.targetRecordId),
    index("busabase_record_links_base_field_idx").on(base.baseId, base.fieldSlug),
  ],
);

export type BasePO = typeof busabaseBases.$inferSelect;
export type BaseFieldPO = typeof busabaseBaseFields.$inferSelect;
export type ViewPO = typeof busabaseViews.$inferSelect;
export type RecordLayoutPO = typeof busabaseRecordLayouts.$inferSelect;
export type RecordPO = typeof busabaseRecords.$inferSelect;
export type RecordLinkPO = typeof busabaseRecordLinks.$inferSelect;
export type FieldValuePO = typeof busabaseFieldValues.$inferSelect;
