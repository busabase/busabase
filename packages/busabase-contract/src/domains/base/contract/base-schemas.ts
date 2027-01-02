import { iStringRecordSchema } from "openlib/i18n/i-string";
import { z } from "zod";
import { destructiveAutoMerge } from "../../../contract/auto-merge";
import {
  changeMessage,
  createMessageSchema,
  FORMATTED_TEXT,
} from "../../../contract/create-message";
import { customAgentPromptsSchema } from "../../../contract/node-agent-prompt-schemas";

// The variants of one endpoint share one sentence, so that a client sees one `message`.
const fieldMessage = changeMessage("Add a due date so that late orders can be sorted");
const baseLifecycleMessage = changeMessage("Archive the 2025 events table, the season is over");

// Base-owned field + base Zod schemas. Pure leaf: imports nothing from the kernel
// contract, so the kernel can embed `baseSchema` eagerly with no import cycle.
// (openlib/i18n/i-string is zod-only — safe for the client bundle.)

// Field display names are iStrings: a plain string or a locale-keyed record like
// { en: "Company", "zh-CN": "公司" }. Slugs stay the stable identifier; the name is
// display-only. A record must carry at least one non-empty value.
export const fieldNameSchema = z.union([
  z.string().min(1),
  iStringRecordSchema.refine(
    (record) => Object.values(record).some((value) => value && value.trim().length > 0),
    "field name must have at least one non-empty locale value",
  ),
]);

export const fieldTypeSchema = z.enum([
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

/**
 * Rollup functions a `lookup` field can apply to the values it pulls across a
 * relation. `values` is the plain lookup (bring the linked records' values over
 * as-is); everything else aggregates them into a single scalar.
 *
 * Deliberately narrower than Airtable/Vika's ~15 — every entry here is actually
 * implemented. A rollup that would silently degrade to a raw array is worse than
 * one that was never offered.
 */
export const lookupRollupSchema = z
  .enum(["values", "count", "sum", "average", "min", "max", "concatenate"])
  .default("values");

/** Public guidance. Examples are hints, never default record values. */
export const fieldHelpSchema = z.object({
  description: z
    .string()
    .max(1000)
    .optional()
    .describe(`How to fill it in, shown to whoever does, also in forms. ${FORMATTED_TEXT}`),
  example: z.string().max(200).optional(),
});
export type FieldHelp = z.infer<typeof fieldHelpSchema>;

export const fieldOptionsSchema = z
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
    // Per-field config for `attachment` columns (all optional; logic enforces a
    // 5GB ceiling regardless, and a host may enforce a tighter per-file limit at
    // upload time — `maxFileSize` can only tighten either one, never loosen it).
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
    // `date` columns: whether a time of day is recorded, and in which IANA zone
    // every reader sees it (absent = each reader's own local time). Without
    // `includeTime` a value is a calendar day and is never shifted by zone.
    date: z
      .object({
        includeTime: z.boolean().optional(),
        timezone: z
          .string()
          .optional()
          .describe(
            'IANA time zone, e.g. "Asia/Shanghai". Omit to show each reader their own local time.',
          ),
      })
      .optional(),
    embed: z
      .object({
        aspectRatio: z.enum(["16:9", "4:3", "1:1"]).optional(),
        height: z.number().int().positive().max(1200).optional(),
        providers: z.array(z.string()).optional(),
      })
      .optional(),
    // `formula` fields are server-computed (like the other computed types) from
    // `expression` at record write time — see packages/busabase-core's
    // domains/base/formula/ engine. `{slug}` references a sibling field, including
    // another `formula` field (chained formulas) — a dependency graph orders
    // computation and rejects cycles at field create/edit time.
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
    // A `relation` field with `reverseOfFieldId` is a READ-ONLY reverse column:
    // it stores nothing, and its value is every record on the target Base whose
    // relation field `reverseOfFieldId` links to this record — resolved at read
    // time from the record-link table, so both sides can never disagree. Edit the
    // relationship on the forward field instead.
    reverseOfFieldId: z
      .string()
      .optional()
      .describe(
        "Relation fields only. Makes this the reverse column of the relation field with this id on the target Base, which must point back at this Base (a two-way relation). Its value is computed from that field's links. It is editable on record updates: the change is written to the forward field on the linked records, as a separate change request on the target Base. Record creates may only pass an empty value.",
      ),
    // `lookup` fields pull a field's values across a `relation` field on the same
    // Base, optionally rolling them up into one scalar. Unlike every other computed
    // type they are NOT stored on the commit: a lookup's value depends on OTHER
    // records, which can change without this record ever being written, so it is
    // resolved at read time (see busabase-core's domains/base/logic/lookup-values.ts).
    lookup: z
      .object({
        relationFieldSlug: z
          .string()
          .min(1)
          .describe("Slug of a `relation` field on THIS Base — the hop to follow."),
        targetFieldSlug: z
          .string()
          .min(1)
          .describe("Slug of the field on the related Base whose values are pulled over."),
        rollup: lookupRollupSchema.optional(),
        limit: z
          .enum(["all", "first"])
          .optional()
          .describe("`first` looks at only the first linked record; default `all`."),
      })
      .optional(),
    multiple: z.boolean().optional(),
    // Display formatting for `number` columns (Notion-style: one number type,
    // a format option). `currency` renders via Intl.NumberFormat.
    number: z
      .object({
        format: z.enum(["plain", "currency"]).optional(),
        currency: z.string().optional(),
        locale: z.string().optional(),
      })
      .optional(),
    targetBaseId: z
      .string()
      .optional()
      .describe("Relation target Base id (bse_…). Or pass targetBaseSlug to name it by slug."),
    targetBaseSlug: z
      .string()
      .optional()
      .describe(
        "Relation target Base by slug — a convenience alias for targetBaseId, resolved server-side (active bases in the current space). If both are given, targetBaseId wins.",
      ),
  })
  .default({});

export const baseFieldSchema = z.object({
  id: z.string(),
  baseId: z.string(),
  slug: z.string(),
  name: fieldNameSchema,
  type: fieldTypeSchema,
  required: z.boolean(),
  position: z.number(),
  options: fieldOptionsSchema,
});

export const baseSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  reviewPolicy: z.object({
    kind: z.literal("single"),
    requiredApprovals: z.number(),
  }),
  createdAt: z.string(),
  archivedAt: z.string().nullable().optional(),
  fields: z.array(baseFieldSchema),
  viewerPermissionLevel: z
    .enum(["read", "changeRequest", "write", "manage"])
    .optional()
    .describe(
      "The caller's effective permission level on this Base's node. Returned by `bases.get` only; omitted elsewhere.",
    ),
});

export const createBaseInputSchema = z.object({
  parentNodeId: z
    .string()
    .optional()
    .describe(
      "Parent node id. Must be a folder or the space root; container-incapable node types (Base, Doc, AirApp, etc.) cannot hold children.",
    ),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  description: z.string().optional().default(""),
  message: createMessageSchema,
  fields: z
    .array(
      z.object({
        slug: z.string().min(1),
        name: fieldNameSchema,
        type: fieldTypeSchema.default("text"),
        required: z.boolean().default(false),
        options: fieldOptionsSchema.optional().default({}),
      }),
    )
    .default([]),
  defaultView: z
    .boolean()
    .optional()
    .describe(
      'Whether the new Base gets its default "Grid view" (a table view showing every record and field). Defaults to true. Pass false only when you add your own views right away — a Base must always keep at least one view, and the leftmost one is what it opens on.',
    ),
  visibility: z
    .enum(["private", "workspace", "public"])
    .optional()
    .describe(
      'Who can see the new Base: "private" hides it from members who have not been granted access, "workspace" shows it to every member, "public" currently behaves as "workspace". Omit to follow the space default and the parent folder (a node is never more open than its strictest parent). On the review-first path the change request carries it and it applies when the request merges.',
    ),
  // Permission-aware default: omitted merges immediately if the actor has
  // write access on the parent node, otherwise falls back to a pending
  // ChangeRequest (status "in_review"). Pass explicit `autoMerge: false` to
  // force review even with write access.
  autoMerge: z.boolean().optional(),
});

export const createBaseFieldInputSchema = z.object({
  name: fieldNameSchema,
  // Field slugs are snake_case identifiers (e.g. `cover_image`, `publish_date`) — the
  // seed and the inline-fields path on `POST /bases` already allow underscores, so the
  // add-field endpoint must too. (Base/folder/view slugs stay kebab-case: they go in URLs.)
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9_-]+$/),
  type: fieldTypeSchema.default("text"),
  required: z.boolean().optional().default(false),
  options: fieldOptionsSchema.optional().default({}),
  originViewId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Reveal the new field in this active view of the same Base when the field is merged.",
    ),
  reverse: z
    .object({ name: z.string().trim().min(1).max(200) })
    .optional()
    .describe(
      "Relation fields only. Create the corresponding editable field on the target Base in the same atomic Change Request.",
    ),
  requestId: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Idempotency key for this field creation, scoped to the current actor, space and Base. Reusing it with different field settings is a conflict.",
    ),
});

/**
 * Permission-aware default, same tri-state as `createBase` / the record and view
 * endpoints: omitted merges immediately when the actor has `write` on the Base's
 * node, otherwise falls back to a pending ChangeRequest. Explicit `false` forces
 * review even with write access.
 *
 * The `delete` and `convert` branches below used to reject `autoMerge` outright.
 * They no longer do — see `contract/auto-merge.ts` for why. They carry a
 * `destructiveAutoMerge` schema instead: the same tri-state, with a description
 * that says what the operation costs to undo, so a caller who genuinely wants a
 * second pair of eyes knows to pass `false`.
 */
const fieldAutoMergeSchema = z
  .boolean()
  .optional()
  .describe(
    "Whether to approve and merge this field change immediately. Omitted defaults to merging immediately if the actor has write access on the Base's node, otherwise falling back to a pending Change Request; pass explicit false to force review even with write access.",
  );

export const createFieldChangeRequestInputSchema = createBaseFieldInputSchema.extend({
  message: z.string().optional().default("Add field").describe(fieldMessage),
  submittedBy: z.string().optional().default("local-editor"),
  autoMerge: fieldAutoMergeSchema,
});

export const deleteFieldChangeRequestInputSchema = z.object({
  fieldId: z.string().min(1),
  message: z.string().optional().describe(fieldMessage),
  submittedBy: z.string().optional().default("local-editor"),
  autoMerge: destructiveAutoMerge(
    "A deleted field is soft-deleted with its stored values and is brought back by the `restore` operation.",
  ),
});

export const updateFieldChangeRequestInputSchema = z.object({
  fieldId: z.string().min(1),
  patch: z.object({
    name: fieldNameSchema.optional(),
    required: z.boolean().optional(),
    // The read/create options schema has a {} default. Unwrap it here: omission
    // means no settings change, rather than replacing the settings with {}.
    options: fieldOptionsSchema.removeDefault().optional(),
    /** Applied against current options at merge time; null removes all guidance. */
    help: fieldHelpSchema.nullable().optional(),
    /**
     * Not a patch key — rejected on purpose, and the only key here that is.
     *
     * `update` cannot change a field's type; `convert` does, after
     * `previewFieldConversion` has shown what happens to the stored values.
     * But `patch` is a plain (non-strict) object, so `{ type: "markdown" }`
     * used to be stripped silently: the request validated, the change request
     * merged, `ok: true` came back, and the field was still whatever it was.
     * A caller reaching for the obvious-but-wrong shape got a successful
     * no-op, which reads exactly like a successful conversion.
     *
     * Blanket `.strict()` is not the fix here — see `contract/auto-merge.ts`
     * on why these schemas stay open: the SDK ships on its own cadence
     * against self-hosted servers, so a newer client sending a newer optional
     * key is normal traffic, and strictness would 400 all of them to catch
     * this one. Naming the single key that will never be legitimate keeps
     * that forward compatibility intact.
     */
    type: z
      .never({
        message:
          'A field type cannot be changed with `update`. Use operation: "convert" with `newType`, ' +
          "and call `previewFieldConversion` first to see how many stored values survive it.",
      })
      .optional(),
  }),
  message: z.string().optional().describe(fieldMessage),
  submittedBy: z.string().optional().default("local-editor"),
  autoMerge: fieldAutoMergeSchema,
});

/**
 * A `skill` column's custom agent prompts — the column's own version of a node's
 * (`nodes.getAgentPrompts`): same format, same limits, one list that every
 * record's cell in the column shares.
 *
 * Kept out of `baseFieldSchema.options` on purpose, although that is where they
 * are stored: a Base's fields travel with every record listing and to anonymous
 * visitors of a shared Base, and 50 prompts x 8 KiB belong in neither.
 */
export const getFieldAgentPromptsInputSchema = z.object({
  baseId: z.string(),
  fieldId: z.string(),
});

export const updateFieldAgentPromptsInputSchema = getFieldAgentPromptsInputSchema.extend({
  /** Replaces the whole list — this is not a merge. Send `null` to clear. */
  agentPrompts: customAgentPromptsSchema.nullable(),
});

export const fieldAgentPromptsSchema = z.object({
  fieldId: z.string(),
  agentPrompts: customAgentPromptsSchema.nullable(),
});

export const previewFieldConversionInputSchema = z.object({
  fieldId: z.string().min(1),
  newType: fieldTypeSchema,
  /**
   * Mirrors `convertFieldChangeRequest.selectChoiceMode` so the dry run models the
   * conversion the caller is actually going to submit. Under `auto_create` a value with
   * no matching choice is not a conflict — the merge mints a choice for it — while under
   * `null_on_missing` the same value is dropped. Defaults to `null_on_missing`, matching
   * the mutation's own default.
   */
  selectChoiceMode: z.enum(["auto_create", "null_on_missing"]).default("null_on_missing"),
});

export const previewFieldConversionOutputSchema = z.object({
  totalCount: z.number(),
  convertibleCount: z.number(),
  nullCount: z.number(),
  conflicts: z.array(z.object({ recordId: z.string(), currentValue: z.unknown() })),
});

export const convertFieldChangeRequestInputSchema = z.object({
  name: fieldNameSchema.optional(),
  fieldId: z.string().min(1),
  newType: fieldTypeSchema,
  selectChoiceMode: z.enum(["auto_create", "null_on_missing"]).default("null_on_missing"),
  message: z.string().optional().describe(fieldMessage),
  submittedBy: z.string().optional().default("local-editor"),
  autoMerge: destructiveAutoMerge(
    "A convert can drop values that do not fit the new type — call `previewFieldConversion` first to see exactly which, and pass `autoMerge: false` if you want a human to sign off on that preview.",
  ),
});

export const reorderFieldsChangeRequestInputSchema = z.object({
  fieldIds: z.array(z.string()).min(1),
  message: z.string().optional().describe(fieldMessage),
  submittedBy: z.string().optional().default("local-editor"),
  autoMerge: fieldAutoMergeSchema,
});

export const archiveBaseInputSchema = z.object({
  message: z.string().optional().describe(baseLifecycleMessage),
  submittedBy: z.string().optional().default("local-editor"),
  autoMerge: destructiveAutoMerge(
    'Archiving takes the Base and every record in it out of every listing at once. That is reversible via `operation: "restore"`, but it is the widest-blast-radius write in this family — pass `autoMerge: false` when it should stop for a human.',
  ),
});

export const restoreBaseInputSchema = z.object({
  message: z.string().optional().describe(baseLifecycleMessage),
  submittedBy: z.string().optional().default("local-editor"),
  // Restoring an archived Base is the undo of a destructive act — nothing is at
  // risk, so it takes the same permission-aware default as everything else.
  autoMerge: z.boolean().optional(),
});

export const restoreFieldChangeRequestInputSchema = z.object({
  fieldId: z.string().min(1),
  message: z.string().optional().describe(fieldMessage),
  submittedBy: z.string().optional().default("local-editor"),
  autoMerge: fieldAutoMergeSchema,
});

/**
 * Every field change request in one shape. These six used to be six endpoints
 * that differed only by the verb in the middle of the path (or, for two of
 * them, only by HTTP method on an identical path) — same `baseId`, same
 * `changeRequest` response, same review workflow. The variation is entirely in
 * the payload, which is what a discriminated union is for.
 */
// `baseId` (the path param) is repeated into every branch rather than added with
// `.and(z.object({ baseId }))`: an intersection serializes to JSON Schema `allOf`,
// which leaves the MCP tool with neither `properties` nor `anyOf` — i.e. an agent
// sees a tool with no documented inputs at all.
const withBaseId = { baseId: z.string().min(1) };

export const fieldChangeRequestInputSchema = z.discriminatedUnion("operation", [
  createFieldChangeRequestInputSchema.extend({ operation: z.literal("create"), ...withBaseId }),
  updateFieldChangeRequestInputSchema.extend({ operation: z.literal("update"), ...withBaseId }),
  deleteFieldChangeRequestInputSchema.extend({ operation: z.literal("delete"), ...withBaseId }),
  convertFieldChangeRequestInputSchema.extend({ operation: z.literal("convert"), ...withBaseId }),
  reorderFieldsChangeRequestInputSchema.extend({ operation: z.literal("reorder"), ...withBaseId }),
  restoreFieldChangeRequestInputSchema.extend({ operation: z.literal("restore"), ...withBaseId }),
]);

/**
 * Moving a Base between its lifecycle states, in one shape. Archive and restore
 * used to be two endpoints whose only difference was the verb in the middle of
 * the path — byte-identical payloads, the same `changeRequest` response, the
 * same API-key level. The variation is which direction the Base is moving,
 * which is what the discriminant carries.
 */
export const baseLifecycleChangeRequestInputSchema = z.discriminatedUnion("operation", [
  archiveBaseInputSchema.extend({ operation: z.literal("archive"), ...withBaseId }),
  restoreBaseInputSchema.extend({ operation: z.literal("restore"), ...withBaseId }),
]);
