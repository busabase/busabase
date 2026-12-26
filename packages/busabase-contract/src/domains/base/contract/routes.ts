import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  changeRequestSchema,
  listByStatusInputSchema,
  pendingChangeRequestSchema,
} from "../../../contract/schemas";
import {
  baseFieldSchema,
  baseLifecycleChangeRequestInputSchema,
  baseSchema,
  createBaseFieldInputSchema,
  createBaseInputSchema,
  fieldAgentPromptsSchema,
  fieldChangeRequestInputSchema,
  getFieldAgentPromptsInputSchema,
  previewFieldConversionInputSchema,
  previewFieldConversionOutputSchema,
  updateFieldAgentPromptsInputSchema,
} from "./base-schemas";
import {
  createRecordLayoutInputSchema,
  deleteRecordLayoutInputSchema,
  getRecordLayoutInputSchema,
  RECORD_LAYOUT_GUIDANCE,
  recordLayoutSchema,
  restoreRecordLayoutInputSchema,
  updateRecordLayoutInputSchema,
} from "./record-layout-schemas";
import {
  countRecordsInputSchema,
  countRecordsResponseSchema,
  createBulkChangeRequestInputSchema,
  createBulkUpdateChangeRequestInputSchema,
  createChangeRequestInputSchema,
  groupRecordsInputSchema,
  groupRecordsResponseSchema,
  listRecordsInputSchema,
  listRecordsPageInputSchema,
  listRecordsPageResponseSchema,
  listRecordsResponseSchema,
  recordChangeRequestInputSchema,
  recordFieldFilterInputSchema,
  recordGetInputSchema,
  recordGetManyInputSchema,
  recordGetManyResponseSchema,
  recordLinkSchema,
  recordRevertPreviewInputSchema,
  recordRevertPreviewSchema,
  recordSchema,
} from "./record-schemas";
import { viewChangeRequestInputSchema, viewSchema } from "./view-schemas";

// Base domain oRPC routes (bases / records / views); composed in contract/busabase.ts.
/**
 * What a write that merged in the same call returns: the materialized row,
 * tagged `materialized: true` (the other branch is a pending ChangeRequest).
 * Declared once rather than inline so the OpenAPI document can name them
 * (`MaterializedBase`, … in `contract/openapi-components.ts`) and a generated
 * SDK gets one class per type instead of `BasesCreateResponse200Type0`.
 */
export const materializedBaseSchema = baseSchema.extend({ materialized: z.literal(true) });
export const materializedRecordSchema = recordSchema.extend({ materialized: z.literal(true) });
export const materializedViewSchema = viewSchema.extend({ materialized: z.literal(true) });
export const materializedRecordLayoutSchema = recordLayoutSchema.extend({
  materialized: z.literal(true),
});
const layoutChangeResult = z.union([materializedRecordLayoutSchema, pendingChangeRequestSchema]);

export const baseContract = {
  listRecordLayouts: oc
    .route({
      method: "GET",
      path: "/bases/{baseId}/record-layouts",
      tags: ["Record layouts"],
      summary: "List named reading layouts in a Base",
      description:
        "The built-in default is generated from the Base fields. Use status=archived to find layouts for restoration.",
    })
    .input(listByStatusInputSchema.extend({ baseId: z.string().min(1) }))
    .output(z.array(recordLayoutSchema)),
  getRecordLayout: oc
    .route({
      method: "GET",
      path: "/bases/{baseId}/record-layouts/{layoutId}",
      tags: ["Record layouts"],
      summary: "Get one active layout belonging to this Base",
    })
    .input(getRecordLayoutInputSchema)
    .output(recordLayoutSchema.nullable()),
  createRecordLayoutChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/record-layouts/change-requests",
      tags: ["Record layouts", "Change Requests"],
      summary: "Create a named record layout",
      description:
        RECORD_LAYOUT_GUIDANCE +
        " Use field IDs or slugs. Applied immediately with write access unless autoMerge is false, otherwise pending review.",
    })
    .input(createRecordLayoutInputSchema)
    .output(layoutChangeResult),
  updateRecordLayoutChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/record-layouts/{layoutId}/update-change-requests",
      tags: ["Record layouts", "Change Requests"],
      summary: "Rename a record layout, edit its description or replace its config",
    })
    .input(updateRecordLayoutInputSchema)
    .output(layoutChangeResult),
  deleteRecordLayoutChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/record-layouts/{layoutId}/delete-change-requests",
      tags: ["Record layouts", "Change Requests"],
      summary: "Archive a named record layout",
    })
    .input(deleteRecordLayoutInputSchema)
    .output(layoutChangeResult),
  restoreRecordLayoutChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/record-layouts/{layoutId}/restore-change-requests",
      tags: ["Record layouts", "Change Requests"],
      summary: "Restore an archived record layout",
    })
    .input(restoreRecordLayoutInputSchema)
    .output(layoutChangeResult),
  list: oc
    .route({
      method: "GET",
      path: "/bases",
      tags: ["Bases"],
      summary: "List Bases",
      successDescription:
        "Developer-facing Bases. `status=archived` returns the archived ones instead of the active ones. `fields=links` trims each Base to its relation and lookup fields.",
    })
    .input(
      listByStatusInputSchema.extend({
        fields: z
          .enum(["all", "links"])
          .optional()
          .default("all")
          .describe(
            "`all` (default): every live field. `links`: only relation and lookup fields — enough to see how Bases connect (relation targets, lookups, inverse relations) across a large space, not to read or edit records. Fetch one Base with `bases.get` for its full schema.",
          ),
      }),
    )
    .output(z.array(baseSchema)),
  get: oc
    .route({
      method: "GET",
      path: "/bases/{baseId}",
      tags: ["Bases"],
      summary: "Get Base",
      successDescription:
        "Single Base by id or slug, or 404 when it does not exist or is not visible.",
    })
    .input(z.object({ baseId: z.string() }))
    .output(baseSchema),
  listDeletedFields: oc
    .route({
      method: "GET",
      path: "/bases/{baseId}/fields/deleted",
      tags: ["Bases"],
      summary: "List deleted fields",
      successDescription: "Fields that have been soft-deleted from a Base.",
    })
    .input(z.object({ baseId: z.string() }))
    .output(z.array(baseFieldSchema)),
  getFieldAgentPrompts: oc
    .route({
      method: "GET",
      path: "/bases/{baseId}/fields/{fieldId}/agent-prompts",
      tags: ["Bases"],
      summary: "Get a skill field's custom agent prompts",
      successDescription:
        "The custom prompts of one `skill` field, offered in every record's cell of that field after the built-in ones. `null` means none have been set. Read separately because a Base's fields travel with every record listing. Requires read access on the Base.",
    })
    .input(getFieldAgentPromptsInputSchema)
    .output(fieldAgentPromptsSchema),
  updateFieldAgentPrompts: oc
    .route({
      method: "PUT",
      path: "/bases/{baseId}/fields/{fieldId}/agent-prompts",
      tags: ["Bases"],
      summary: "Replace a skill field's custom agent prompts",
      successDescription:
        "Replaced the custom prompts of one `skill` field — the whole list, not a merge — for every record of the Base. Send `null` to clear them. To change how ONE record's skill works, edit that cell's `SKILL.md` instead. Requires write access on the Base.",
    })
    .input(updateFieldAgentPromptsInputSchema)
    .output(fieldAgentPromptsSchema),
  listViews: oc
    .route({
      method: "GET",
      path: "/bases/{baseId}/views",
      tags: ["Views"],
      summary: "List views for a Base",
      successDescription:
        "Saved views for a Base, in their shared tab order (`position`, then creation time). The first one is the view the Base opens on. Every Base keeps at least one active view. `status=archived` returns the soft-deleted ones instead.",
    })
    .input(listByStatusInputSchema.extend({ baseId: z.string() }))
    .output(z.array(viewSchema)),
  create: oc
    .route({
      method: "POST",
      path: "/bases",
      tags: ["Bases"],
      summary: "Create Base",
      successDescription:
        'Merged in the same call when the actor has write access on the parent node — the materialized Base comes back (`materialized: true`). Review-first when the actor lacks write access or passes `autoMerge: false`: a pending ChangeRequest proposing the Base (`materialized: false`). The Base is created with one view, "Grid view" (every record and field), unless `defaultView: false` — a Base must keep at least one view, so only opt out when you add your own views right away.',
    })
    .input(createBaseInputSchema)
    .output(z.union([materializedBaseSchema, pendingChangeRequestSchema])),
  createChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/change-requests",
      tags: ["Bases", "Change Requests"],
      summary: "Create Change Request in Base",
      successDescription:
        "Merged in the same call when the actor has write access on the Base's node — the materialized record comes back (`materialized: true`). Review-first when the actor lacks write access or passes `autoMerge: false`: a pending ChangeRequest proposing the record (`materialized: false`).",
    })
    .input(createChangeRequestInputSchema.extend({ baseId: z.string() }))
    .output(z.union([materializedRecordSchema, pendingChangeRequestSchema])),
  createBulkChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/records/bulk-change-request",
      tags: ["Bases", "Change Requests"],
      summary: "Create bulk record Change Request in Base",
      successDescription: "Created one change request proposing many record creates.",
    })
    .input(createBulkChangeRequestInputSchema.extend({ baseId: z.string() }))
    .output(changeRequestSchema),
  createBulkUpdateChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/records/bulk-update-change-request",
      tags: ["Bases", "Change Requests"],
      summary: "Create bulk record update Change Request in Base",
      successDescription: "Created one change request proposing many record updates.",
    })
    .input(createBulkUpdateChangeRequestInputSchema.extend({ baseId: z.string() }))
    .output(changeRequestSchema),
  createField: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/fields",
      tags: ["Bases"],
      summary: "Create Base field",
      successDescription: "Created Base field.",
    })
    .input(createBaseFieldInputSchema.extend({ baseId: z.string() }))
    .output(baseSchema),
  fieldChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/fields/change-requests",
      tags: ["Bases", "Change Requests"],
      summary: "Create field change request",
      successDescription:
        "Created change request proposing a field change. `operation` selects what to propose: `create`, `update`, `delete`, `convert` (change type), `reorder`, or `restore` (undo a soft delete).",
    })
    .input(fieldChangeRequestInputSchema)
    .output(changeRequestSchema),
  previewFieldConversion: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/fields/convert/preview",
      tags: ["Bases"],
      summary: "Preview field type conversion",
      successDescription: "Dry-run statistics for converting a field to a different type.",
    })
    .input(previewFieldConversionInputSchema.extend({ baseId: z.string() }))
    .output(previewFieldConversionOutputSchema),
  lifecycleChangeRequest: oc
    .route({
      method: "POST",
      path: "/bases/{baseId}/lifecycle/change-requests",
      tags: ["Bases", "Change Requests"],
      summary: "Create Base lifecycle change request",
      successDescription:
        "Created change request that moves a Base between its lifecycle states. `operation` selects the direction: `archive` (soft-delete a live Base) or `restore` (bring an archived Base back). If another Base took the slug while this one was archived, the restore brings it back under the next free slug (`tasks-2`) and lists the change in `mergeSummary.slugChanges`.",
    })
    .input(baseLifecycleChangeRequestInputSchema)
    .output(changeRequestSchema),
};

export const recordContract = {
  // One listing for records: always keyset-paginated, `baseId` always honoured,
  // `status` picking live rows or the trash. The old unpaginated `/records`
  // silently dropped `baseId` (its schema had no such field), so a caller
  // scoping to one Base quietly got the whole space back.
  list: oc
    .route({
      method: "GET",
      path: "/records",
      tags: ["Records"],
      summary: "List records",
      successDescription:
        "A page of canonical records plus an opaque nextCursor (null at the end). `status=archived` lists the Base's trash instead of its live rows.",
    })
    .input(listRecordsInputSchema)
    .output(listRecordsResponseSchema),
  listPage: oc
    .route({
      method: "GET",
      path: "/records/page",
      tags: ["Records"],
      summary: "List a numbered record page",
      successDescription:
        "A random-access page of active records. When viewId is supplied, the saved view is authoritatively filtered and sorted before total and page slicing are calculated. An explicit `sort` (same shape as `records.list`'s) replaces the View's sort, so page N of a number- or date-sorted list is one request. `dateRange` additionally scopes to a `[gte, lt)` UTC instant window on a date/created_time/updated_time field.",
      description:
        'Use `listMode: "table"` for compact Table/Grid rows. It keeps pagination, totals, filtering and sorting semantics identical while replacing detail-sized field values with omission markers; `records.get` remains the full-record read.',
    })
    .input(listRecordsPageInputSchema)
    .output(listRecordsPageResponseSchema),
  count: oc
    .route({
      method: "GET",
      path: "/records/count",
      tags: ["Records"],
      summary: "Count records",
      description:
        "A real SQL COUNT — always the exact total, never a partial or capped number, so it's safe to render as a canonical figure (e.g. a dashboard summary tile). " +
        "Plain `baseId` scoping is always cheap. Adding `viewId` and/or `filters` is exact too — provably-exact conditions (e.g. text equals/contains, not_empty/is_empty, checkbox is_true/is_false) stay a cheap SQL COUNT; everything else falls back to evaluating every matching row server-side, which is exact but not free on a large Base. Both `viewId` and `filters` require `baseId`.",
      successDescription:
        "Total active records matching the scope: the whole space, one Base, a saved View, an ad-hoc filter set, or a combination.",
    })
    .input(countRecordsInputSchema)
    .output(countRecordsResponseSchema),
  groupBy: oc
    .route({
      method: "GET",
      path: "/records/group-by",
      tags: ["Records"],
      summary: "Count records per group",
      description:
        "One SQL GROUP BY returning every bucket's exact count — the split a board column header or a summary tile needs, without reading the records themselves. " +
        '`fieldSlug` names a `select`, `checkbox` or single-line `text` field: their stored value IS the grouping key, so the buckets are exactly the ones a client would build. A text field is grouped only while the answer can stay exact — more than 200 distinct values, or a value too long for the index, is a 400. Under `bucketing: "grid"` number and date fields are rejected rather than approximated (date keys would bucket by the server\'s timezone, not the viewer\'s); `bucketing: "sql"` groups them by their stored value. ' +
        "`viewId` and `filters` narrow the set first, with the same exactness rules as `records.count`: provably-exact conditions stay a cheap SQL aggregate, anything else falls back to evaluating every matching row server-side — exact, but not free on a large Base. " +
        "A `find` (the grid's record search), a `filled` aggregate (records the `not_empty` filter would keep, any field type) or a `checked` aggregate (records the `is_true` filter would keep, checkbox fields only) always takes that evaluating path. " +
        'Groups come back keyed by raw choice id (or `"true"`/`"false"`, or the stored text), with `null` for records that have no value; labels are the client\'s to render.',
      successDescription:
        "Every group's exact count, plus the total across all groups. Groups with zero records are omitted — a Base's full choice list lives in its field definition, so the client already knows which buckets to render empty.",
    })
    .errors({
      BAD_REQUEST: { status: 400, message: "Field is not groupable" },
      NOT_FOUND: { status: 404, message: "Base or field not found" },
    })
    .input(groupRecordsInputSchema)
    .output(groupRecordsResponseSchema),
  get: oc
    .route({
      method: "GET",
      path: "/records/get",
      tags: ["Records"],
      summary: "Get record",
      description:
        "Provide exactly one selector: recordId alone, or the complete baseId + fieldSlug + valueText tuple. Other combinations return 400.",
      successDescription: "One canonical record selected by id or exact field value.",
    })
    .errors({
      BAD_REQUEST: { status: 400, message: "Exactly one record selector is required" },
      NOT_FOUND: { status: 404, message: "Record not found" },
    })
    .input(recordGetInputSchema)
    .output(recordSchema),
  // One call per chunk of relation ids instead of one `records.get` each. The
  // dashboard reads it over RPC; an AirApp reaches it here. Kept out of the
  // agent MCP catalog (see `AGENT_EXCLUDED_MCP_TOOLS`) — agents have
  // `records.get` and `records.list`.
  getMany: oc
    .route({
      method: "GET",
      path: "/records/batch",
      tags: ["Records"],
      summary: "Get records by id",
      description:
        "Reads up to 100 records by id in one request — for example the records that the relation cells on one screen point at. Ids that do not exist, or that sit in a Base the caller cannot read, come back in `missingIds` instead of failing the request.",
      successDescription:
        "The records found, in the order requested (duplicates collapsed), plus the ids that did not resolve.",
    })
    .input(recordGetManyInputSchema)
    .output(recordGetManyResponseSchema),
  search: oc
    .route({
      method: "GET",
      path: "/records/search",
      tags: ["Records"],
      summary: "Filter records by field text",
      successDescription: "Canonical records matching a field text filter.",
    })
    .input(recordFieldFilterInputSchema)
    .output(z.array(recordSchema)),
  changeRequest: oc
    .route({
      method: "POST",
      path: "/records/{recordId}/change-requests",
      tags: ["Records", "Change Requests"],
      summary: "Create record change request",
      successDescription:
        "Creates a record change request selected by `operation`. Every operation is permission-aware: it merges immediately when the actor has write access on the Base's node, and lands as a pending Change Request otherwise or when `autoMerge: false` is passed. `revert` returns the record to its state just before a change request from its history by undoing that change request and every later one — preview it first with `records.revertPreview`.",
    })
    .input(recordChangeRequestInputSchema)
    .output(z.union([materializedRecordSchema, pendingChangeRequestSchema])),
  revertPreview: oc
    .route({
      method: "GET",
      path: "/records/{recordId}/revert-preview",
      tags: ["Records", "Change Requests"],
      summary: "Preview record revert",
      description:
        'Read-only. Shows what `records.changeRequest` with `operation: "revert"` would do: the change requests it undoes, each field it sets back, and pending change requests it leaves alone. A field deleted or converted to another type since then makes the revert impossible; that is a 409 naming the field. Pass the returned `planFingerprint` as `expectedPlanFingerprint` when submitting so the revert lands exactly as previewed.',
      successDescription: "What rolling the record back to before the change request would do.",
    })
    .input(recordRevertPreviewInputSchema)
    .output(recordRevertPreviewSchema),
  listChangeRequests: oc
    .route({
      method: "GET",
      path: "/records/{recordId}/change-requests",
      tags: ["Records", "Change Requests"],
      summary: "List record change request history",
      successDescription:
        "Change requests connected to the canonical record, newest first. Omit limit for the full legacy history. With limit, returns recent summaries with up to five record-scoped operations per change request, capped field payloads, and no embedded reviews. Get the change request for its complete diff and reviews.",
    })
    .input(
      z.object({
        recordId: z.string(),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe(
            "Recent change request summaries to return. Omit to retain the full legacy history.",
          ),
      }),
    )
    .output(z.array(changeRequestSchema)),
  listLinks: oc
    .route({
      method: "GET",
      path: "/records/{recordId}/links",
      tags: ["Records"],
      summary: "List record links",
      successDescription:
        "Active links of a canonical record: outbound (this record's relation fields) by default, or inbound (other records whose relation fields link here).",
    })
    .input(
      z.object({
        recordId: z.string(),
        direction: z
          .enum(["outbound", "inbound"])
          .optional()
          .describe(
            "`outbound` (default): links stored on this record. `inbound`: links from other live records that point at this record — the reverse side of a relation, i.e. 'who links here'.",
          ),
      }),
    )
    .output(z.array(recordLinkSchema)),
};

export const viewContract = {
  changeRequest: oc
    .route({
      method: "POST",
      path: "/views/change-requests",
      tags: ["Views", "Change Requests"],
      summary: "Create view change request",
      successDescription:
        "Proposes a view change. `operation` selects what to propose: `create` (addressed by `baseId`), or `update` / `delete` / `restore` (addressed by `viewId`). Review-first when the actor lacks write access or passes `autoMerge: false` — a pending ChangeRequest (`materialized: false`). Otherwise the change is approved and merged in the same call and the materialized View comes back instead (`materialized: true`). View order is shared: `create` appends to the end, `update` with `position` moves a view, and the leftmost view is the one the Base opens on. A Base must keep at least one view, so deleting its last active view is rejected (400).",
    })
    .input(viewChangeRequestInputSchema)
    .output(z.union([materializedViewSchema, pendingChangeRequestSchema])),
};
