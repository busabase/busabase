import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  CreatePersonalTaskInputSchema,
  ListPersonalTasksInputSchema,
  PersonalTaskIdInputSchema,
  PersonalTaskPageVOSchema,
  PersonalTaskVOSchema,
  UpdatePersonalTaskInputSchema,
} from "./types";

const tags = ["Personal tasks"];

/**
 * What a person wants to be reminded of. It belongs to them, not to a space:
 * asking somebody else for something is a task (`tasks.create`).
 */
export const personalTasksContract = {
  list: oc
    .route({
      method: "GET",
      path: "/personal-tasks",
      tags,
      summary: "List my personal tasks",
      description:
        "What the person you work for wrote down for themselves, the ones due first on top. Only they can read these: do not repeat them where others can see it.",
      successDescription:
        "What the person you work for wrote down for themselves: one page and the complete count. Only they can see it.",
    })
    .input(ListPersonalTasksInputSchema)
    .output(PersonalTaskPageVOSchema),
  create: oc
    .route({
      method: "POST",
      path: "/personal-tasks",
      tags,
      summary: "Write down a personal task",
      description:
        'A reminder for the person you work for, such as "remind me to pay the printer on Friday". Nobody else is told and nobody else can see it. To ask somebody else for something, use `tasks.create`.',
      successDescription:
        'A reminder or to-do ("remind me to…", "don\'t let me forget…") for the person you work for alone: nobody else is told or can see it. To ask somebody else for something, create a task.',
    })
    .input(CreatePersonalTaskInputSchema)
    .output(PersonalTaskVOSchema),
  update: oc
    .route({
      method: "PATCH",
      path: "/personal-tasks/{personalTaskId}",
      tags,
      summary: "Finish or change a personal task",
      description: "Changes only what is given.",
      successDescription:
        "The reminder after the change: finished, moved to another day or reworded.",
    })
    .input(UpdatePersonalTaskInputSchema)
    .output(PersonalTaskVOSchema),
  remove: oc
    .route({
      method: "DELETE",
      path: "/personal-tasks/{personalTaskId}",
      tags,
      summary: "Delete a personal task",
      description: "For one that was written down by mistake. A finished one is marked `done`.",
      successDescription: "Whether there was one to delete.",
    })
    .input(PersonalTaskIdInputSchema)
    .output(z.object({ deleted: z.boolean() })),
};
