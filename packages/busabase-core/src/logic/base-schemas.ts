import { CREATABLE_NODE_TYPES } from "busabase-contract/domains";
import {
  fieldHelpSchema,
  fieldNameSchema,
  lookupRollupSchema,
} from "busabase-contract/domains/base/contract/base-schemas";
import {
  gridRowHeightSchema,
  viewFieldSummariesSchema,
  viewFilterConjunctionSchema,
  viewFiltersSchema,
  viewGroupByListSchema,
} from "busabase-contract/domains/base/contract/view-schemas";
import { VIEW_FIELD_MAX_WIDTH, VIEW_FIELD_MIN_WIDTH } from "busabase-contract/types";
import { z } from "zod";

const fieldTypeSchema = z.enum([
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

const fieldOptionsSchema = z
  .object({
    help: fieldHelpSchema.optional(),
    ai: z
      .object({
        model: z.string().optional(),
        prompt: z.string().optional(),
        reviewRequired: z.boolean().optional(),
        sourceFieldIds: z.array(z.string()).optional(),
      })
      .optional(),
    // Per-field limits for `attachment` columns — must mirror the contract's
    // fieldOptionsSchema; without this the options are silently stripped on write
    // and the attachment validator's maxFiles/mime/size limits never apply.
    attachment: z
      .object({
        maxFiles: z.number().int().positive().optional(),
        allowedMimeTypes: z.array(z.string()).optional(),
        maxFileSize: z.number().int().positive().optional(),
      })
      .optional(),
    choices: z
      .array(
        z.object({
          color: z.string().optional(),
          id: z.string(),
          name: z.string(),
        }),
      )
      .optional(),
    code: z
      .object({
        language: z.string().optional(),
      })
      .optional(),
    // Must mirror the contract's fieldOptionsSchema — see base-schemas.ts there.
    date: z
      .object({
        includeTime: z.boolean().optional(),
        timezone: z.string().optional(),
      })
      .optional(),
    embed: z
      .object({
        aspectRatio: z.enum(["16:9", "4:3", "1:1"]).optional(),
        height: z.number().int().positive().max(1200).optional(),
        providers: z.array(z.string()).optional(),
      })
      .optional(),
    // Must mirror the contract's fieldOptionsSchema — see base-schemas.ts there.
    formula: z
      .object({
        expression: z.string().min(1),
        format: z.enum(["auto", "number", "currency", "percent", "date"]).optional(),
        precision: z.number().int().min(0).max(10).optional(),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .optional(),
      })
      .optional(),
    inverseFieldId: z.string().optional(),
    // Must mirror the contract's fieldOptionsSchema — see base-schemas.ts there.
    reverseOfFieldId: z.string().optional(),
    // Must mirror the contract's fieldOptionsSchema — see base-schemas.ts there.
    lookup: z
      .object({
        relationFieldSlug: z.string().min(1),
        targetFieldSlug: z.string().min(1),
        rollup: lookupRollupSchema.optional(),
        limit: z.enum(["all", "first"]).optional(),
      })
      .optional(),
    multiple: z.boolean().optional(),
    number: z
      .object({
        format: z.enum(["plain", "currency"]).optional(),
        currency: z.string().optional(),
        locale: z.string().optional(),
      })
      .optional(),
    targetBaseId: z.string().optional(),
    // Convenience alias for `targetBaseId`: name the relation target by Base slug.
    // Resolved to `targetBaseId` on write; never persisted.
    targetBaseSlug: z.string().optional(),
  })
  .default({});

export const fieldSchema = z.object({
  slug: z.string().min(1),
  name: fieldNameSchema,
  type: fieldTypeSchema.default("text"),
  required: z.boolean().default(false),
  options: fieldOptionsSchema.optional().default({}),
});

export const createBaseInputSchema = z.object({
  parentNodeId: z.string().optional(),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  description: z.string().optional().default(""),
  message: z.string().optional(),
  fields: z.array(fieldSchema).default([]),
  // Mirrors the contract too: `false` skips the default Grid view (see
  // domains/base/logic/default-view.ts).
  defaultView: z.boolean().optional(),
  // Mirrors the contract for the same reason as `autoMerge` below: this internal
  // re-parse strips unknown keys, so leaving it out would drop a caller's
  // `visibility: "private"` here and the Base would come out space-visible.
  visibility: z.enum(["private", "workspace", "public"]).optional(),
  // Must mirror busabase-contract's createBaseInputSchema (same drift risk as
  // fieldOptionsSchema above) — without this, `autoMerge` from the oRPC layer's
  // contract-validated input is silently stripped by this internal re-parse.
  autoMerge: z.boolean().optional(),
});

const nodeOperationInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"),
    ref: z.string().min(1).optional(),
    parentNodeId: z.string().optional(),
    parentNodeRef: z.string().min(1).optional(),
    nodeType: z.enum(CREATABLE_NODE_TYPES),
    slug: z
      .string()
      .min(1)
      .regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    description: z.string().optional().default(""),
    metadata: z.record(z.string(), z.unknown()).optional().default({}),
    fields: z
      .array(
        z.object({
          slug: z
            .string()
            .min(1)
            .regex(/^[a-z0-9-]+$/),
          name: fieldNameSchema,
          type: fieldTypeSchema.default("text"),
          required: z.boolean().optional().default(false),
          options: fieldOptionsSchema.optional().default({}),
        }),
      )
      .optional(),
  }),
  z.object({
    kind: z.literal("rename"),
    nodeId: z.string(),
    slug: z
      .string()
      .min(1)
      .regex(/^[a-z0-9-]+$/)
      .optional(),
    name: z.string().min(1).optional(),
    description: z.string().optional(),
  }),
  z.object({
    kind: z.literal("delete"),
    nodeId: z.string(),
  }),
  z.object({
    kind: z.literal("restore"),
    nodeId: z.string(),
  }),
  z.object({
    kind: z.literal("move"),
    nodeId: z.string(),
    parentNodeId: z.string().optional(),
    parentNodeRef: z.string().min(1).optional(),
    position: z.number().int().optional(),
  }),
]);

export const createNodeChangeRequestInputSchema = z.object({
  message: z.string().optional().default("Update node tree"),
  submittedBy: z.string().optional().default("local-producer"),
  operations: z.array(nodeOperationInputSchema).min(1),
});

const viewSortSchema = z.object({
  direction: z.enum(["asc", "desc"]),
  fieldSlug: z.string().min(1),
});

// Mirror of busabase-contract's viewTypeSchema — the internal re-parse would
// otherwise strip an unknown `type`/gallery config even though the oRPC layer
// validated and passed them through.
const viewTypeSchema = z.enum(["table", "gallery", "kanban", "calendar", "gantt"]);

const viewConfigObjectSchema = z.object({
  filters: viewFiltersSchema.optional().default([]),
  filterConjunction: viewFilterConjunctionSchema.optional(),
  sorts: z.array(viewSortSchema).optional().default([]),
  visibleFieldSlugs: z.array(z.string()).nullable().optional(),
  fieldOrderSlugs: z.array(z.string()).optional(),
  hiddenFieldSlugs: z.array(z.string()).optional(),
  autoShowNewFields: z.boolean().optional(),
  fieldWidths: z
    .record(z.string().min(1), z.number().int().min(VIEW_FIELD_MIN_WIDTH).max(VIEW_FIELD_MAX_WIDTH))
    .optional(),
  rowHeight: gridRowHeightSchema.optional(),
  groupBy: viewGroupByListSchema.optional(),
  fieldSummaries: viewFieldSummariesSchema.optional(),
  coverFieldSlug: z.string().nullable().optional(),
  coverFit: z.enum(["cover", "fit"]).optional(),
  cardSize: z.enum(["small", "medium", "large"]).optional(),
  showFieldLabels: z.boolean().optional(),
  stackByFieldSlug: z.string().nullable().optional(),
  dateFieldSlug: z.string().nullable().optional(),
  startFieldSlug: z.string().nullable().optional(),
  endFieldSlug: z.string().nullable().optional(),
  ganttScale: z.enum(["week", "month"]).optional(),
});

export const viewConfigSchema = viewConfigObjectSchema
  .optional()
  .default({ filters: [], sorts: [] });

// Mirror the contract patch: .partial() alone would still apply nested defaults.
const viewConfigPatchSchema = viewConfigObjectSchema.omit({ filters: true, sorts: true }).extend({
  filters: viewFiltersSchema.optional(),
  sorts: z.array(viewSortSchema).optional(),
});

// All four must mirror busabase-contract's view input schemas (same drift risk
// noted on createBaseInputSchema's `autoMerge` below) — without `autoMerge`
// here too, it would be silently stripped by this internal re-parse even though
// the oRPC layer's contract validated and passed it through.
export const createViewInputSchema = z.object({
  config: viewConfigSchema,
  description: z.string().optional().default(""),
  message: z.string().optional().default("Create view"),
  name: z.string().min(1),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  submittedBy: z.string().optional().default("local-producer"),
  type: viewTypeSchema.optional().default("table"),
  autoMerge: z.boolean().optional(),
});

export const updateViewInputSchema = z.object({
  config: viewConfigPatchSchema.optional(),
  description: z.string().optional(),
  message: z.string().optional().default("Update view"),
  name: z.string().min(1).optional(),
  // 0-based index among the Base's active views (mirrors the contract).
  position: z.number().int().min(0).optional(),
  submittedBy: z.string().optional().default("local-producer"),
  type: viewTypeSchema.optional(),
  autoMerge: z.boolean().optional(),
});

export const deleteViewInputSchema = z.object({
  message: z.string().optional().default("Delete view"),
  submittedBy: z.string().optional().default("local-producer"),
  autoMerge: z.boolean().optional(),
});

export const restoreViewInputSchema = z.object({
  message: z.string().optional().default("Restore view"),
  submittedBy: z.string().optional().default("local-producer"),
  autoMerge: z.boolean().optional(),
});

// Must mirror busabase-contract's createChangeRequestInputSchema (same drift
// risk noted on createBaseInputSchema's `autoMerge` above) — without
// `idempotencyKey` here too, it would be silently stripped by this internal
// re-parse even though the oRPC layer's contract validated and passed it through.
export const createChangeRequestInputSchema = z.object({
  fields: z.record(z.string(), z.unknown()),
  message: z.string().optional().default("Initial changeRequest"),
  submittedBy: z.string().optional().default("local-producer"),
  idempotencyKey: z.string().optional(),
  autoMerge: z.boolean().optional(),
});

// Propose many record_create operations as ONE change request (one review, one
// merge). The CR/operation/commit model is already 1:N:N and merge applies every
// operation in a single transaction, so this only adds the write-side entry point.
// Capped at 1000 — larger loads belong in a dedicated import job, not a reviewable CR.
// Must mirror busabase-contract's createBulkChangeRequestInputSchema — see
// `idempotencyKey` note on createChangeRequestInputSchema above.
export const createBulkChangeRequestInputSchema = z.object({
  records: z.array(z.record(z.string(), z.unknown())).min(1).max(1000),
  message: z.string().optional().default("Bulk create records"),
  submittedBy: z.string().optional().default("local-producer"),
  idempotencyKey: z.string().optional(),
  autoMerge: z.boolean().optional(),
});

export const createBulkUpdateChangeRequestInputSchema = z
  .object({
    updates: z
      .array(
        z.object({
          recordId: z.string().min(1),
          fields: z
            .record(z.string(), z.unknown())
            .refine(
              (fields) => Object.keys(fields).length > 0,
              "fields must contain at least one field",
            ),
          baseCommitId: z.string().min(1).optional(),
          message: z.string().min(1).optional(),
        }),
      )
      .min(1)
      .max(1000),
    message: z.string().optional().default("Bulk update records"),
    submittedBy: z.string().optional().default("local-producer"),
    idempotencyKey: z.string().optional(),
    autoMerge: z.boolean().optional(),
  })
  .superRefine(({ updates }, ctx) => {
    const seen = new Set<string>();
    for (const [index, update] of updates.entries()) {
      if (seen.has(update.recordId)) {
        ctx.addIssue({
          code: "custom",
          path: ["updates", index, "recordId"],
          message: `Duplicate recordId in batch: ${update.recordId}`,
        });
      }
      seen.add(update.recordId);
    }
  });

export const createDeleteChangeRequestInputSchema = z.object({
  message: z.string().optional().default("Delete record"),
  submittedBy: z.string().optional().default("local-producer"),
  // Only "archive" is supported — hard delete after retention was never
  // implemented, so the API no longer accepts it (breaking change).
  deleteMode: z.enum(["archive"]).optional().default("archive"),
  // Permission-aware, same tri-state as `update`. Archiving is reversible via
  // `restore`, so it is not held to a stricter rule than the rest of the write
  // surface (see `busabase-contract/src/contract/auto-merge.ts`).
  autoMerge: z.boolean().optional(),
});

export const reviseOperationInputSchema = z.object({
  fields: z.record(z.string(), z.unknown()),
  message: z.string().optional().default("Revise operation"),
  author: z.string().optional().default("local-producer"),
  baseCommitId: z.string().optional(),
});

export const updateRecordChangeRequestInputSchema = reviseOperationInputSchema.extend({
  autoMerge: z.boolean().optional(),
});

export const recordFieldFilterInputSchema = z.object({
  baseId: z.string().optional(),
  fieldSlug: z.string().min(1),
  valueText: z.string().min(1),
  limit: z.number().int().min(1).max(100).optional().default(50),
});

export const recordFieldGetInputSchema = z.object({
  baseId: z.string(),
  fieldSlug: z.string().min(1),
  valueText: z.string().min(1),
});
