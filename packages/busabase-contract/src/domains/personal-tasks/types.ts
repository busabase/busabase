import { z } from "zod";
import { FORMATTED_TEXT } from "../../contract/create-message";
import { DueDateSchema, dayFilterShape, StartDateSchema, TimeZoneSchema } from "../tasks/due-date";
import { MAX_TASK_TITLE_CHARS } from "../tasks/types";

/** What a note to oneself points at. One of the three. */
export const PersonalTaskLinkInputSchema = z
  .object({
    nodeId: z.string().min(1).optional().describe("Content in this space."),
    recordId: z.string().min(1).optional().describe("A record in this space."),
    taskId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "A task in this space. Without a `dueDate` this one comes up when that task is finished or called off.",
      ),
  })
  .refine((link) => Object.values(link).filter(Boolean).length === 1, {
    message: "Give one of nodeId, recordId or taskId",
  });

export const CreatePersonalTaskInputSchema = z.object({
  title: z.string().trim().min(1).max(MAX_TASK_TITLE_CHARS).describe("What to do."),
  note: z.string().trim().max(5000).nullable().optional().describe(FORMATTED_TEXT),
  dueDate: DueDateSchema.nullable()
    .optional()
    .describe(
      "The day to be reminded, `YYYY-MM-DD`. When it is left out and it follows no task, it is due today, so that it is not forgotten.",
    ),
  startDate: StartDateSchema.nullable().optional(),
  timeZone: TimeZoneSchema.optional(),
  link: PersonalTaskLinkInputSchema.nullable().optional(),
  idempotencyKey: z
    .string()
    .min(8)
    .max(180)
    .optional()
    .describe(
      "A retried request with the same key returns the first result instead of a second one.",
    ),
});

export const ListPersonalTasksInputSchema = z.object({
  status: z
    .enum(["open", "done", "all"])
    .optional()
    .default("open")
    .describe("`open`: not done yet."),
  ...dayFilterShape,
  page: z.coerce.number().int().min(1).optional().default(1).describe("Page number, from 1."),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(50)
    .describe("Tasks per page, at most 100."),
});

export const PersonalTaskIdInputSchema = z.object({ personalTaskId: z.string().min(1) });

export const UpdatePersonalTaskInputSchema = PersonalTaskIdInputSchema.extend({
  done: z
    .boolean()
    .optional()
    .describe("`true` when it is done, `false` when it is not after all."),
  title: z.string().trim().min(1).max(MAX_TASK_TITLE_CHARS).optional(),
  note: z.string().trim().max(5000).nullable().optional().describe(FORMATTED_TEXT),
  dueDate: DueDateSchema.nullable()
    .optional()
    .describe(
      "The new day, or null for none. Before the first day, that one moves along, so it still takes as many days.",
    ),
  startDate: StartDateSchema.nullable()
    .optional()
    .describe("The new first day, or null when it takes one day only. Needs `dueDate`."),
  timeZone: TimeZoneSchema.optional(),
});

export const PersonalTaskLinkVOSchema = z.object({
  type: z.enum(["node", "record", "task"]),
  id: z.string(),
  spaceId: z.string(),
  name: z.string().describe("Its name when this was written."),
  href: z.string().nullable().describe("Where it opens. Null when this server has no page for it."),
  closed: z.boolean().describe("Only for a task: it is finished or called off."),
});

/** Something a person wrote down for themselves. Nobody else can read it, not even an admin. */
export const PersonalTaskVOSchema = z.object({
  id: z.string(),
  title: z.string(),
  note: z.string().nullable(),
  dueDate: z.string().nullable(),
  startDate: z.string().nullable().describe("The first day, when it takes several."),
  overdue: z.boolean(),
  due: z.boolean().describe("It has come up: its day is here, or the task it follows has ended."),
  link: PersonalTaskLinkVOSchema.nullable(),
  via: z.string().nullable().describe("The agent it was written down through, if any."),
  doneAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const PersonalTaskPageVOSchema = z.object({
  items: z.array(PersonalTaskVOSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});

export type CreatePersonalTaskInput = z.input<typeof CreatePersonalTaskInputSchema>;
export type ListPersonalTasksInput = z.input<typeof ListPersonalTasksInputSchema>;
export type UpdatePersonalTaskInput = z.input<typeof UpdatePersonalTaskInputSchema>;
export type PersonalTaskLinkVO = z.infer<typeof PersonalTaskLinkVOSchema>;
export type PersonalTaskVO = z.infer<typeof PersonalTaskVOSchema>;
export type PersonalTaskPageVO = z.infer<typeof PersonalTaskPageVOSchema>;
