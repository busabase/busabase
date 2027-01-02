import { z } from "zod";
// The activity descriptor embeds full VO schemas (all client-safe, standalone
// zod) so the client can format each feed row with i18n exactly as the old
// client-side `buildActivityEvents` did — now server-paginated. This file is a
// leaf: it imports the kernel CR/audit schemas and the record schema, and nothing
// imports it back, so there is no contract cycle.
import { recordSchema } from "../domains/base/contract/record-schemas";
import { ACTIVITY_TYPES } from "./activity-types";
import { auditEventSchema, changeRequestSchema } from "./schemas";

/** The task an activity event is about. */
export const activityTaskSchema = z.object({ id: z.string(), title: z.string() });

/** The content an activity event is about, enough to name it and to link to it. */
export const activityNodeSchema = z.object({
  id: z.string(),
  type: z.string(),
  slug: z.string(),
  name: z.string(),
});
export type ActivityNodeVO = z.infer<typeof activityNodeSchema>;

/**
 * One activity-feed row, discriminated by `kind`. Each carries the VO(s) the
 * client needs to render its title/body/href:
 * - `change_request` — the CR "updated / opened / approved / merged" row.
 * - `operation` — one row per operation; `operationId` selects it within the CR.
 * - `record` — a record "updated / archived" row.
 * - `audit` — an audit-log row; `record` is the referenced record (for its href)
 *   when the event points at one, else null. `changeRequest` is there for an event
 *   about a change request and not about one record of it.
 */
export const activityItemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("change_request"),
    timestamp: z.string(),
    changeRequest: changeRequestSchema,
  }),
  z.object({
    kind: z.literal("operation"),
    timestamp: z.string(),
    operationId: z.string(),
    changeRequest: changeRequestSchema,
  }),
  z.object({
    kind: z.literal("record"),
    timestamp: z.string(),
    record: recordSchema,
  }),
  z.object({
    kind: z.literal("audit"),
    timestamp: z.string(),
    auditEvent: auditEventSchema,
    record: recordSchema.nullable(),
    task: activityTaskSchema.nullable().optional().describe("The task a `task.*` event is about."),
    node: activityNodeSchema
      .nullable()
      .optional()
      .describe("The content the event is about, when it is about one node."),
    changeRequest: changeRequestSchema
      .nullable()
      .optional()
      .describe("The change request the event is about, when it is about one."),
  }),
]);

export const listActivityPagedInputSchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .default(50)
      .describe("Items per page. Capped at 100; ask for the next page with `cursor`."),
    cursor: z
      .string()
      .optional()
      .describe(
        "Opaque page cursor: pass back the `nextCursor` from the previous response. " +
          "Do not construct or parse it. Keep the filters the same from page to page.",
      ),
    actorId: z
      .string()
      .min(1)
      .max(320)
      .optional()
      .describe("Only what this member did, also through their agents. A member's id."),
    type: z
      .enum(ACTIVITY_TYPES)
      .optional()
      .describe(
        "Only one kind of event. `changes`: to content, with its change requests and records. " +
          "`views`: who opened a record. `agents`: agents and workflow runs. `access`: members, " +
          "groups, and who can open what. `settings`: the space, its websites and what it is " +
          "connected to.",
      ),
    from: z.iso
      .datetime({ offset: true })
      .optional()
      .describe("Only what happened at or after this moment, ISO 8601."),
    to: z.iso
      .datetime({ offset: true })
      .optional()
      .describe("Only what happened before this moment, ISO 8601."),
  })
  .optional()
  .default({ limit: 50 });

export const listActivityResponseSchema = z.object({
  items: z.array(activityItemSchema),
  nextCursor: z.string().nullable(),
});

/** Node-scoped raw activity stream request — offset/limit only, no cursor. */
export const listNodeActivityInputSchema = z.object({
  nodeId: z.string().min(1).describe("Activity is scoped to this node alone, not its subtree."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(50)
    .describe(
      "Most recent events to return, capped at 100. This stream has NO cursor — it is a recent " +
        "window, not a pageable history; use `/api/v1/activity/paged` to walk further back.",
    ),
});

/** Record-scoped raw activity stream request — same shape as node, keyed on recordId. */
export const listRecordActivityInputSchema = z.object({
  recordId: z.string().min(1).describe("Activity for this record's own history."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(50)
    .describe(
      "Most recent events to return, capped at 100. This stream has NO cursor — it is a recent " +
        "window, not a pageable history; use `/api/v1/activity/paged` to walk further back.",
    ),
});

export type ActivityItemVO = z.infer<typeof activityItemSchema>;

export const listRecordActivityPagedInputSchema = z.object({
  recordId: z.string().min(1).describe("Activity is scoped to this record's own history."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(50)
    .describe("Items per page. Defaults to 50 and is capped at 100."),
  cursor: z
    .string()
    .optional()
    .describe(
      "Opaque page cursor: pass back the `nextCursor` from the previous response. " +
        "Do not construct or parse it.",
    ),
});
