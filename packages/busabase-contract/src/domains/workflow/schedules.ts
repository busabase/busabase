import { z } from "zod";
import {
  WorkflowAgentStepFieldsSchema,
  WorkflowCodeLanguageSchema,
  WorkflowHttpMethodSchema,
  WorkflowRunInSchema,
  WorkflowScheduleSchema,
  WorkflowSecretNameSchema,
  WorkflowWebhookHeaderSchema,
} from "../rich-node/types";
import { WorkflowAgentWaitSchema, WorkflowRunStatusSchema } from "./run";

/**
 * Schedules: the space's timed work in one place.
 *
 * A schedule is not a second engine. Every row is a Workflow whose trigger is a
 * schedule, read from the trigger projection the scheduler already uses, with
 * its latest run. The Schedules form builds and edits the simplest such
 * workflow — a schedule, one step, an optional "save the result", the end —
 * and a workflow that has grown past that shape is edited on its canvas.
 */

/** Ask one of the space's connected agents. Same fields as an Agent step. */
export const ScheduleAgentActionSchema = WorkflowAgentStepFieldsSchema.extend({
  kind: z.literal("agent"),
  agentSlug: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(20_000),
});
export type ScheduleAgentAction = z.infer<typeof ScheduleAgentActionSchema>;

/** Run code. Same fields as a Function step written in the step itself. */
export const ScheduleFunctionActionSchema = z.object({
  kind: z.literal("function"),
  code: z.string().min(1).max(50_000),
  runIn: WorkflowRunInSchema.default("server"),
  language: WorkflowCodeLanguageSchema.default("javascript"),
  packages: z.string().max(1_000).default(""),
  secrets: z.array(WorkflowSecretNameSchema).max(20).default([]),
});
export type ScheduleFunctionAction = z.infer<typeof ScheduleFunctionActionSchema>;

/** Call a URL. Same fields as a Webhook step. */
export const ScheduleWebhookActionSchema = z.object({
  kind: z.literal("webhook"),
  method: WorkflowHttpMethodSchema.default("POST"),
  url: z.string().trim().url().max(2_000),
  headers: z.array(WorkflowWebhookHeaderSchema).max(20).default([]),
  signingSecret: z.string().min(16).max(100).optional(),
});
export type ScheduleWebhookAction = z.infer<typeof ScheduleWebhookActionSchema>;

/** The one thing a form-built schedule does. */
export const ScheduleActionSchema = z.discriminatedUnion("kind", [
  ScheduleAgentActionSchema,
  ScheduleFunctionActionSchema,
  ScheduleWebhookActionSchema,
]);
export type ScheduleAction = z.infer<typeof ScheduleActionSchema>;

/**
 * Keep an agent's answer: one new record per run in a Base, through the same
 * change-request rules as any record a workflow creates. Agent schedules only.
 */
export const ScheduleSaveResultSchema = z.object({
  baseId: z.string().trim().min(1).max(160),
  /** Field slug that gets the run's title: the schedule's name and the date. */
  titleField: z.string().trim().min(1).max(160),
  /** Field slug that gets the agent's final answer. */
  replyField: z.string().trim().min(1).max(160),
});
export type ScheduleSaveResult = z.infer<typeof ScheduleSaveResultSchema>;

export const ScheduleLastRunSchema = z.object({
  runId: z.string(),
  status: WorkflowRunStatusSchema,
  startedAt: z.string(),
  updatedAt: z.string(),
  /** Why it failed, in the run's own words. */
  error: z.string().nullable(),
  /** For a run paused on an agent: what it waits for. */
  agentWait: WorkflowAgentWaitSchema.nullable(),
});
export type ScheduleLastRun = z.infer<typeof ScheduleLastRunSchema>;

export const ScheduleVOSchema = z.object({
  workflowNodeId: z.string(),
  /** The workflow's name. */
  name: z.string(),
  /** The folder the workflow sits in. Null at the space root. */
  parentNodeId: z.string().nullable(),
  parentName: z.string().nullable(),
  /** The trigger step this row describes. A workflow with two schedules shows twice. */
  triggerNodeId: z.string(),
  schedule: WorkflowScheduleSchema,
  /** Off: the workflow is not running on its own. Its schedule stays listed so it can be found and resumed. */
  paused: z.boolean(),
  /** When the next run is due. Null while paused. */
  nextRunAt: z.string().nullable(),
  /**
   * The workflow still has the shape the Schedules form edits. False once it has
   * been extended on the canvas, which is then where it is edited.
   */
  simple: z.boolean(),
  /** What a simple schedule does. Null for a workflow edited on its canvas. */
  action: ScheduleActionSchema.nullable(),
  saveResult: ScheduleSaveResultSchema.nullable(),
  /** Steps between the trigger and the end. */
  stepCount: z.number().int().min(0),
  /** Whose access the runs use: whoever last turned the schedule on or saved it while on. */
  runsAs: z.object({ id: z.string(), name: z.string().nullable() }),
  lastRun: ScheduleLastRunSchema.nullable(),
  /** May the caller edit, pause, resume, and start it now (write on the workflow)? */
  canEdit: z.boolean(),
});
export type ScheduleVO = z.infer<typeof ScheduleVOSchema>;

export const ListSchedulesInputSchema = z.object({});
export type ListSchedulesInput = z.infer<typeof ListSchedulesInputSchema>;

export const ListSchedulesOutputSchema = z.object({
  /** Every schedule the caller can read, paused ones too, soonest next run first. */
  items: z.array(ScheduleVOSchema),
});
export type ListSchedulesOutput = z.infer<typeof ListSchedulesOutputSchema>;

/**
 * Names for the steps a form-built schedule's workflow gets around its own
 * step, in the language of whoever reads the canvas. Each is optional and
 * defaults to English ("Schedule", "Save the result", "End"); a step that
 * already exists keeps its name.
 */
export const ScheduleStepLabelsSchema = z.object({
  trigger: z.string().trim().min(1).max(120).optional(),
  save: z.string().trim().min(1).max(120).optional(),
  end: z.string().trim().min(1).max(120).optional(),
});
export type ScheduleStepLabels = z.infer<typeof ScheduleStepLabelsSchema>;

export const CreateScheduleInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** The folder the new workflow goes in. Omit for the space root. */
  parentNodeId: z.string().trim().min(1).optional(),
  schedule: WorkflowScheduleSchema,
  action: ScheduleActionSchema,
  saveResult: ScheduleSaveResultSchema.optional(),
  stepLabels: ScheduleStepLabelsSchema.optional(),
});
export type CreateScheduleInput = z.infer<typeof CreateScheduleInputSchema>;

export const UpdateScheduleInputSchema = z.object({
  /** The schedule's workflow. */
  nodeId: z.string().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  schedule: WorkflowScheduleSchema.optional(),
  action: ScheduleActionSchema.optional(),
  /** Null stops saving results. */
  saveResult: ScheduleSaveResultSchema.nullable().optional(),
  stepLabels: ScheduleStepLabelsSchema.optional(),
});
export type UpdateScheduleInput = z.infer<typeof UpdateScheduleInputSchema>;

export const ScheduleNodeInputSchema = z.object({
  /** The schedule's workflow. */
  nodeId: z.string().min(1),
});
export type ScheduleNodeInput = z.infer<typeof ScheduleNodeInputSchema>;
