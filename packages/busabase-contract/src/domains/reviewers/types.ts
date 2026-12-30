import { z } from "zod";
import { userRefSchema } from "../../contract/schemas";

const who = {
  reviewer: z
    .string()
    .nullable()
    .optional()
    .describe(
      "One person: `me`, an id, an email or a name. `none`, or null: nobody in particular, so the default counts.",
    ),
  team: z
    .string()
    .optional()
    .describe("Or a group, by id or name. Whoever is first takes it. Who is asked is notified."),
};

export const SetChangeReviewerInputSchema = z
  .object({
    changeRequestId: z.string().min(1),
    ...who,
    take: z.literal(true).optional().describe("The caller reviews it."),
  })
  .refine(
    ({ reviewer, take, team }) =>
      [reviewer !== undefined, take !== undefined, team !== undefined].filter(Boolean).length === 1,
    { message: "Pass one of reviewer, team and take." },
  );

export const SetNodeReviewerInputSchema = z
  .object({ nodeId: z.string().min(1), ...who })
  .refine(({ reviewer, team }) => (reviewer !== undefined) !== (team !== undefined), {
    message: "Pass one of reviewer and team.",
  });

/** A group that can be asked. */
export const ReviewerTeamSchema = z.object({ id: z.string(), name: z.string() });

/** Content, by name. */
export const ReviewerContentSchema = z.object({ id: z.string(), name: z.string() });

export const ReviewerVOSchema = z.object({
  person: userRefSchema.nullable().describe("Who reviews it. Null while nobody took it."),
  team: ReviewerTeamSchema.nullable(),
  by: z
    .enum(["asked", "default", "task", "proposer"])
    .nullable()
    .describe(
      "`asked`: on the change itself. `default`: set on the content or a folder above it. `task`: they asked for the task it was made for. `proposer`: their own agent proposed it. Null: nobody has it.",
    ),
  from: ReviewerContentSchema.nullable().describe("Where the default is set."),
  content: ReviewerContentSchema.nullable().describe(
    "What is reviewed: the node, or the folder a new one would go into.",
  ),
  canChange: z.boolean(),
  canTake: z.boolean(),
});

export type SetChangeReviewerInput = z.infer<typeof SetChangeReviewerInputSchema>;
export type SetNodeReviewerInput = z.infer<typeof SetNodeReviewerInputSchema>;
export type ReviewerVO = z.infer<typeof ReviewerVOSchema>;
