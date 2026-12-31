// Form-as-Node DTO/VO schemas. Pure zod leaf — no db, no server imports.

import { z } from "zod";
import { FORMATTED_TEXT } from "../../contract/create-message";
import { fieldHelpSchema, fieldNameSchema, fieldTypeSchema } from "../base/contract/base-schemas";

/**
 * One input-to-field mapping. `inputName` is the name the agent-authored page
 * uses for a control; `fieldSlug` is the target Base field it writes to.
 * `required`/`label`/`help` are per-form overrides that DON'T mutate the Base
 * field definition (fixing APITable's "form not self-contained" limitation).
 */
export const FormFieldBindingSchema = z.object({
  inputName: z.string().min(1),
  fieldSlug: z.string().min(1),
  required: z.boolean().optional(),
  label: z.string().optional(),
  help: z.string().optional(),
});
export type FormFieldBindingVO = z.infer<typeof FormFieldBindingSchema>;

/**
 * Client-safe control metadata for one bound Base field. Public Forms expose
 * only these curated fields, never the target Base or its records.
 */
export const FormBoundFieldSchema = z.object({
  slug: z.string(),
  name: fieldNameSchema,
  type: fieldTypeSchema,
  required: z.boolean().optional(),
  help: fieldHelpSchema.optional(),
  choices: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        color: z.string().optional(),
      }),
    )
    .default([]),
  /** A `date` field's time settings (see the Base field `options.date`). */
  date: z
    .object({
      includeTime: z.boolean().optional(),
      timezone: z.string().optional(),
    })
    .optional(),
  /** Attachment limits from the bound Base field. */
  attachment: z
    .object({
      maxFiles: z.number().int().positive().optional(),
      allowedMimeTypes: z.array(z.string()).optional(),
      maxFileSize: z.number().positive().optional(),
    })
    .optional(),
  /** The target and cardinality of a linked-record field. */
  relation: z
    .object({
      targetBaseId: z.string().min(1),
      multiple: z.boolean().optional(),
    })
    .optional(),
  /** A member field's cardinality. The member directory is loaded separately. */
  member: z
    .object({
      multiple: z.boolean().optional(),
    })
    .optional(),
});
export type FormBoundFieldVO = z.infer<typeof FormBoundFieldSchema>;

/** Optional theme tokens layered over the agent-authored page. */
export const FormThemeSchema = z.object({
  logoUrl: z.string().optional(),
  coverUrl: z.string().optional(),
  brandColor: z.string().optional(),
  hideBranding: z.boolean().optional(),
});
export type FormThemeVO = z.infer<typeof FormThemeSchema>;

/**
 * Page source: ONE HTML document the agent authors — `<style>`/`<script>` live
 * inside it, exactly as a real web page does. (This was briefly split into
 * html/css/js, but the renderer only ever concatenated the parts back into a
 * single document and no step needed them apart — the split was ceremony.)
 * Block-drag authoring is intentionally NOT built; the agent writes code.
 */
export const FormPageSourceSchema = z.object({
  code: z.string().optional(),
  theme: FormThemeSchema.optional(),
});
export type FormPageSourceVO = z.infer<typeof FormPageSourceSchema>;

export const MAX_FORM_SUBMISSIONS = 30_000;

/**
 * Public/anonymous settings. No shareToken — the submit endpoint gates on these
 * flags. Three states: private / public+anonymous / public+require-login.
 */
export const FormShareSchema = z.object({
  isPublic: z.boolean().default(false),
  anonymousSubmit: z.boolean().default(false),
  /** Missing on existing forms means public responses are saved immediately. */
  submissionMode: z.enum(["direct", "review"]).optional(),
  /** Missing on existing forms means the success page offers no restart action. */
  showSubmitAnother: z.boolean().optional(),
  /** Read existing configurations without applying today's input limit to stored data. */
  submitLimit: z.number().int().positive().max(2_147_483_647).optional(),
  requireCaptcha: z.boolean().optional(),
});
export type FormShareVO = z.infer<typeof FormShareSchema>;

/**
 * The share settings as the server returns them: the stored policy plus the
 * address a visitor opens. Output-only — kept off {@link FormShareSchema} so an
 * input that echoes a read back (`{ ...form.share, isPublic: true }`) cannot
 * smuggle a URL into the stored policy.
 */
export const FormShareVOSchema = FormShareSchema.extend({
  /**
   * Full no-login address of the Form, e.g.
   * `https://busabase.com/dashboard/<spaceId>/form/<nodeSlug>`. Present only
   * while `isPublic` is true AND the Form node's public link is published, i.e.
   * when an anonymous visitor can actually open it. Absent otherwise, and when
   * the server has no configured web origin to build it from.
   */
  publicUrl: z.string().optional(),
});

export const FormShareInputSchema = FormShareSchema.extend({
  submitLimit: z.number().int().positive().max(MAX_FORM_SUBMISSIONS).optional(),
});

export const FormVOSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  spaceId: z.string(),
  targetBaseId: z.string(),
  name: z.string(),
  description: z.string(),
  bindings: z.array(FormFieldBindingSchema),
  boundFields: z.array(FormBoundFieldSchema).default([]),
  /** Configuration blockers without disclosing unbound Base field definitions. */
  configurationIssues: z.array(z.enum(["whiteboard_binding", "required_whiteboard"])).optional(),
  page: FormPageSourceSchema,
  share: FormShareVOSchema,
  /** Accepted submissions so far — backs server-side `share.submitLimit`. */
  submissionCount: z.number().int().nonnegative().default(0),
  status: z.enum(["active", "archived"]),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FormVO = z.infer<typeof FormVOSchema>;

export const ListFormsInputSchema = z.object({
  targetBaseId: z
    .string()
    .min(1)
    .describe("The Base the forms WRITE INTO — required; this is not a space-wide listing."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(50)
    .describe("Forms per page. Capped at 100; ask for the next page with `cursor`."),
  cursor: z
    .string()
    .optional()
    .describe(
      "Opaque page cursor: pass back the `nextCursor` from the previous response. " +
        "Do not construct or parse it.",
    ),
});
export type ListFormsDTO = z.infer<typeof ListFormsInputSchema>;

export const ListFormsVOSchema = z.object({
  forms: z.array(FormVOSchema),
  nextCursor: z.string().nullable(),
});
export type ListFormsVO = z.infer<typeof ListFormsVOSchema>;

// ── DTO inputs ────────────────────────────────────────────────────────────

const FORM_DESCRIPTION = `Under the title, for whoever fills it in: what it is for and what to have at hand. ${FORMATTED_TEXT}`;

export const CreateFormInputSchema = z.object({
  nodeId: z.string().min(1),
  targetBaseId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional().default("").describe(FORM_DESCRIPTION),
  bindings: z.array(FormFieldBindingSchema).optional().default([]),
  page: FormPageSourceSchema.optional().default({}),
  share: FormShareInputSchema.optional().default({ isPublic: false, anonymousSubmit: false }),
});
export type CreateFormDTO = z.input<typeof CreateFormInputSchema>;

export const UpdateFormInputSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional().describe(FORM_DESCRIPTION),
  bindings: z.array(FormFieldBindingSchema).optional(),
  page: FormPageSourceSchema.optional(),
  share: FormShareInputSchema.optional(),
});
export type UpdateFormDTO = z.input<typeof UpdateFormInputSchema>;

/**
 * Form-scoped selectable values. These stay behind a dedicated RPC procedure
 * so a public Form never gains arbitrary Base-record or roster access.
 */
export const FormOptionsInputSchema = z.object({
  nodeId: z.string().min(1),
  fieldSlug: z.string().min(1),
  query: z.string().optional().default(""),
  page: z.number().int().min(1).optional().default(1),
  pageSize: z.number().int().min(1).max(100).optional().default(50),
});
export type FormOptionsDTO = z.input<typeof FormOptionsInputSchema>;

export const FormOptionsVOSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("relation"),
    records: z.array(z.object({ id: z.string(), title: z.string() })),
    page: z.number().int().min(1),
    totalPages: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("member"),
    members: z.array(
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        email: z.string().nullable(),
        image: z.string().nullable(),
        role: z.string().nullable().optional(),
      }),
    ),
  }),
]);
export type FormOptionsVO = z.infer<typeof FormOptionsVOSchema>;

/** A filled-in submission: input names → values, plus optional anti-abuse token. */
export const SubmitFormInputSchema = z.object({
  values: z.record(z.string(), z.unknown()),
  captchaToken: z.string().optional(),
  /** Reuse for an uncertain retry; start a new key for an intentional new response. */
  idempotencyKey: z.string().min(1).max(128).optional(),
});
export type SubmitFormDTO = z.input<typeof SubmitFormInputSchema>;

/**
 * What the submit endpoint returns — a ChangeRequest id and what happened to it,
 * never the record data.
 *
 * Public submissions follow the Form's submissionMode (direct by default).
 * Member submissions retain the target Base's permission-aware default.
 */
export const FormSubmitResultSchema = z.object({
  changeRequestId: z.string(),
  status: z.enum(["pending_review", "merged"]),
  /** The created record's id, present only when `status` is `merged`. */
  recordId: z.string().optional(),
});
export type FormSubmitResultVO = z.infer<typeof FormSubmitResultSchema>;
