import { z } from "zod";
import { changeMessage } from "../../../contract/create-message";

export { canPinRecordLayoutField } from "../types";

// The variants of one endpoint share one sentence, so that a client sees one `message`.
const layoutMessage = changeMessage("Show the next call first, as sales asked");

const MAX_PINNED_FIELDS = 8;

export const RECORD_LAYOUT_GUIDANCE =
  "The primary field is the title. " +
  `Pin up to ${MAX_PINNED_FIELDS} compact fields below it based on the user's needs. ` +
  "Keep attachments and long text in the body. Use sections for requested groups. " +
  "Unassigned fields follow in Base order, one per row. Empty fields stay in place.";

const fieldReference = z
  .string()
  .trim()
  .min(1)
  .describe(
    "Field ID. A field slug is also accepted on write and resolved to an ID before review.",
  );

export const recordLayoutSectionSchema = z.strictObject({
  title: z.string().trim().default(""),
  collapsed: z.boolean().default(false),
  fieldIds: z.array(fieldReference).min(1),
});

/** An ordered reading layout. Validate again after resolving aliases in the owning Base. */
export const recordLayoutConfigSchema = z
  .strictObject({
    pinnedFieldIds: z.array(fieldReference).max(MAX_PINNED_FIELDS).default([]),
    hideEmptyFields: z
      .boolean()
      .default(false)
      .describe("Deprecated. Accepted for compatibility and ignored when displaying records."),
    sections: z.array(recordLayoutSectionSchema).default([]),
  })
  .refine((config) => {
    const fields = [
      ...config.pinnedFieldIds,
      ...config.sections.flatMap((section) => section.fieldIds),
    ];
    return fields.length === new Set(fields).size;
  }, "Use each field only once across pins and sections.");

export type RecordLayoutConfigVO = z.infer<typeof recordLayoutConfigSchema>;

export const recordLayoutSchema = z.object({
  id: z.string(),
  baseId: z.string(),
  name: z.string(),
  description: z.string(),
  config: recordLayoutConfigSchema,
  status: z.enum(["active", "archived"]),
  createdBy: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  archivedAt: z.iso.datetime().nullable(),
});
export type RecordLayoutVO = z.infer<typeof recordLayoutSchema>;

export const getRecordLayoutInputSchema = z.object({
  baseId: z.string().min(1),
  layoutId: z.string().min(1),
});

const layoutName = z
  .string()
  .trim()
  .min(1)
  .refine(
    (name) => name.toLowerCase() !== "default",
    "Default is reserved for the built-in layout.",
  );
const changeMetadata = {
  submittedBy: z.string().default("local-producer"),
  autoMerge: z
    .boolean()
    .optional()
    .describe(
      "Merge with write access or submit for review. Set false to request review even with write access.",
    ),
};

export const createRecordLayoutInputSchema = z.strictObject({
  ...changeMetadata,
  baseId: z.string().min(1),
  name: layoutName,
  description: z.string().default(""),
  config: recordLayoutConfigSchema,
  message: z.string().default("Create record layout").describe(layoutMessage),
});

export const updateRecordLayoutInputSchema = z
  .strictObject({
    ...changeMetadata,
    ...getRecordLayoutInputSchema.shape,
    name: layoutName.optional(),
    description: z.string().optional(),
    config: recordLayoutConfigSchema
      .optional()
      .describe("Replaces the entire layout configuration."),
    message: z.string().default("Update record layout").describe(layoutMessage),
  })
  .refine(
    ({ name, description, config }) =>
      name !== undefined || description !== undefined || config !== undefined,
    "Provide a name, description or complete config for the update.",
  );

export const deleteRecordLayoutInputSchema = z.strictObject({
  ...changeMetadata,
  ...getRecordLayoutInputSchema.shape,
  message: z.string().default("Archive record layout").describe(layoutMessage),
});

export const restoreRecordLayoutInputSchema = deleteRecordLayoutInputSchema.extend({
  message: z.string().default("Restore record layout").describe(layoutMessage),
});
