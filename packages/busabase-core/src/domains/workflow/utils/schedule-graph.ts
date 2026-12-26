import {
  type WorkflowDocument,
  type WorkflowEdge,
  type WorkflowNode,
  type WorkflowSchedule,
  WorkflowScheduleSchema,
  type WorkflowSettings,
} from "busabase-contract/domains/rich-node/types";
import {
  WORKFLOW_CREATE_RECORD_ACTION,
  WORKFLOW_SCHEDULE_EVENT,
} from "busabase-contract/domains/workflow/run";
import {
  type ScheduleAction,
  ScheduleActionSchema,
  type ScheduleSaveResult,
  ScheduleSaveResultSchema,
  type ScheduleStepLabels,
} from "busabase-contract/domains/workflow/schedules";
import type { z } from "zod";

/**
 * The one shape the Schedules form builds and edits: a schedule trigger, one
 * step, an optional "save the result" into a Base, the end. Pure, so the
 * server, the demo router and the UI read a graph the same way.
 */

/** Step ids of a graph built here. The save step's formulas name the step by id. */
export const SCHEDULE_GRAPH_IDS = {
  trigger: "schedule",
  step: "do",
  save: "save",
  end: "end",
} as const;

/** The step's output the save step reads: the run's title and the agent's final answer. */
export const scheduleSaveFormulas = (stepId: string) => ({
  title: `=steps.${stepId}.title`,
  reply: `=steps.${stepId}.reply`,
});

/** A function step running in the app's own sandbox gets the most the workflow allows. */
export const SCHEDULE_FUNCTION_TIMEOUT_MS = 300_000;
const DEFAULT_TIMEOUT_MS = 30_000;

/** Horizontal distance between steps: a node is about 240 wide on the canvas. */
const STEP_SPACING_X = 280;
const STEP_Y = 80;

/** A step kind the form edits. */
type ScheduleStepNode = Extract<WorkflowNode, { kind: "agent" | "function" | "webhook" }>;

export class ScheduleGraphError extends Error {}

export interface BuildScheduleWorkflowInput {
  /** The schedule's name: the step's label. */
  name: string;
  schedule: z.input<typeof WorkflowScheduleSchema>;
  action: z.input<typeof ScheduleActionSchema>;
  saveResult?: ScheduleSaveResult | null;
  /** Names for new steps around the schedule's own; existing steps keep theirs. */
  stepLabels?: ScheduleStepLabels;
  /**
   * The graph being replaced, when editing. Its step ids are kept (run history
   * and retries refer to them) and so are its settings, including whether it is
   * paused. Must itself be a simple schedule.
   */
  existing?: WorkflowDocument;
}

interface SimpleScheduleMatch {
  trigger: Extract<WorkflowNode, { kind: "trigger" }>;
  step: ScheduleStepNode;
  save: Extract<WorkflowNode, { kind: "action" }> | null;
  end: Extract<WorkflowNode, { kind: "end" }>;
  action: ScheduleAction;
  saveResult: ScheduleSaveResult | null;
}

const stepNodeFor = (
  id: string,
  name: string,
  action: ScheduleAction,
  description: string,
): ScheduleStepNode => {
  const base = { id, position: { x: 0, y: STEP_Y }, label: name, description };
  if (action.kind === "agent") {
    const { kind: _kind, ...fields } = action;
    return { ...base, kind: "agent", ...fields };
  }
  if (action.kind === "function") {
    return {
      ...base,
      kind: "function",
      webhookRuleId: "",
      functionName: "",
      code: action.code,
      runIn: action.runIn,
      language: action.language,
      packages: action.packages,
      secrets: action.secrets,
    };
  }
  return {
    ...base,
    kind: "webhook",
    method: action.method,
    url: action.url,
    headers: action.headers,
    ...(action.signingSecret ? { signingSecret: action.signingSecret } : {}),
  };
};

const edge = (source: string, target: string): WorkflowEdge => ({
  id: `${source}-${target}`,
  source,
  target,
  label: "",
  outcome: "default",
});

/**
 * The workflow a form-built schedule is: schedule → step → (save) → end, laid
 * out left to right. Throws `ScheduleGraphError` for a save on a step that is
 * not an agent, or a save whose two fields are the same.
 */
export const buildScheduleWorkflow = (input: BuildScheduleWorkflowInput): WorkflowDocument => {
  const action = ScheduleActionSchema.parse(input.action);
  const schedule = WorkflowScheduleSchema.parse(input.schedule);
  const saveResult = input.saveResult ? ScheduleSaveResultSchema.parse(input.saveResult) : null;
  if (saveResult && action.kind !== "agent") {
    throw new ScheduleGraphError(
      "Saving the result is only for a schedule that asks an agent: other steps have no answer to save.",
    );
  }
  if (saveResult && saveResult.titleField === saveResult.replyField) {
    throw new ScheduleGraphError("The title and the answer need two different fields of the Base.");
  }
  const name = input.name.trim().slice(0, 120);

  const previous = input.existing ? matchSimpleSchedule(input.existing) : null;
  if (input.existing && !previous) {
    throw new ScheduleGraphError("The workflow is no longer a simple schedule.");
  }
  // Ids an edit keeps: run history, retries and the save step's formulas refer
  // to them. A save step added by this edit takes the default id, or a free one
  // if a node built on the canvas already has it.
  const taken = new Set<string>();
  const claim = (preferred: string) => {
    let candidate = preferred;
    for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `${preferred}-${suffix}`;
    taken.add(candidate);
    return candidate;
  };
  const ids = {
    trigger: claim(previous?.trigger.id ?? SCHEDULE_GRAPH_IDS.trigger),
    step: claim(previous?.step.id ?? SCHEDULE_GRAPH_IDS.step),
    end: claim(previous?.end.id ?? SCHEDULE_GRAPH_IDS.end),
    save: "",
  };
  ids.save = claim(previous?.save?.id ?? SCHEDULE_GRAPH_IDS.save);

  const trigger: WorkflowNode = {
    id: ids.trigger,
    kind: "trigger",
    position: { x: 0, y: STEP_Y },
    label: previous?.trigger.label ?? input.stepLabels?.trigger ?? "Schedule",
    description: previous?.trigger.description ?? "",
    eventName: WORKFLOW_SCHEDULE_EVENT,
    baseId: "",
    schedule,
  };
  // A note written about a step of another kind would describe the old step.
  const step = stepNodeFor(
    ids.step,
    name,
    action,
    previous && previous.step.kind === action.kind ? previous.step.description : "",
  );
  const formulas = scheduleSaveFormulas(ids.step);
  const save: WorkflowNode | null = saveResult
    ? {
        id: ids.save,
        kind: "action",
        position: { x: 0, y: STEP_Y },
        label: previous?.save?.label ?? input.stepLabels?.save ?? "Save the result",
        description: previous?.save?.description ?? "",
        actionName: WORKFLOW_CREATE_RECORD_ACTION,
        fields: {
          [saveResult.titleField]: formulas.title,
          [saveResult.replyField]: formulas.reply,
        },
        targetRecordId: "",
        baseId: saveResult.baseId,
      }
    : null;
  const end: WorkflowNode = {
    id: ids.end,
    kind: "end",
    position: { x: 0, y: STEP_Y },
    label: previous?.end.label ?? input.stepLabels?.end ?? "End",
    description: previous?.end.description ?? "",
    outcome: previous?.end.outcome ?? "completed",
  };

  const nodes = [trigger, step, ...(save ? [save] : []), end].map((node, index) => ({
    ...node,
    position: { x: index * STEP_SPACING_X, y: STEP_Y },
  }));
  const edges = nodes.slice(1).map((node, index) => edge(nodes[index]?.id ?? "", node.id));

  const serverFunction = action.kind === "function" && action.runIn === "server";
  const settings: WorkflowSettings = input.existing
    ? {
        ...input.existing.settings,
        ...(serverFunction ? { timeoutMs: SCHEDULE_FUNCTION_TIMEOUT_MS } : {}),
      }
    : {
        executionMode: "event",
        concurrency: 1,
        timeoutMs: serverFunction ? SCHEDULE_FUNCTION_TIMEOUT_MS : DEFAULT_TIMEOUT_MS,
        errorPolicy: "stop",
      };

  return { version: 2, nodes, edges, settings };
};

const isScheduleStep = (node: WorkflowNode): node is ScheduleStepNode =>
  node.kind === "agent" || node.kind === "function" || node.kind === "webhook";

/** The form's action for a step, or null when the step is not one the form can show. */
const actionOfStep = (step: ScheduleStepNode): ScheduleAction | null => {
  let candidate: unknown;
  if (step.kind === "agent") {
    const { id: _id, position: _p, label: _l, description: _d, kind: _k, ...fields } = step;
    candidate = { kind: "agent", ...fields };
  } else if (step.kind === "function") {
    // A step that runs a saved rule is not code written in the step.
    if (!step.code?.trim() || step.webhookRuleId.trim() || step.functionName.trim()) return null;
    candidate = {
      kind: "function",
      code: step.code,
      runIn: step.runIn ?? "server",
      language: step.language ?? "javascript",
      packages: step.packages ?? "",
      secrets: step.secrets ?? [],
    };
  } else {
    candidate = {
      kind: "webhook",
      method: step.method,
      url: step.url,
      headers: step.headers ?? [],
      ...(step.signingSecret ? { signingSecret: step.signingSecret } : {}),
    };
  }
  const parsed = ScheduleActionSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
};

/** A save step the form wrote: `create_record` with exactly the two formulas over `stepId`. */
const saveResultOf = (
  save: Extract<WorkflowNode, { kind: "action" }>,
  stepId: string,
): ScheduleSaveResult | null => {
  if (save.actionName !== WORKFLOW_CREATE_RECORD_ACTION) return null;
  if (save.forEach || save.viewId) return null;
  const formulas = scheduleSaveFormulas(stepId);
  const entries = Object.entries(save.fields);
  if (entries.length !== 2) return null;
  const titleField = entries.find(([, value]) => value === formulas.title)?.[0];
  const replyField = entries.find(([, value]) => value === formulas.reply)?.[0];
  if (!titleField || !replyField || titleField === replyField) return null;
  const parsed = ScheduleSaveResultSchema.safeParse({
    baseId: save.baseId,
    titleField,
    replyField,
  });
  return parsed.success ? parsed.data : null;
};

const CONTINUING_OUTCOMES = new Set(["default", "success"]);

const matchSimpleSchedule = (document: WorkflowDocument): SimpleScheduleMatch | null => {
  const triggers = document.nodes.filter(
    (node): node is Extract<WorkflowNode, { kind: "trigger" }> => node.kind === "trigger",
  );
  const ends = document.nodes.filter(
    (node): node is Extract<WorkflowNode, { kind: "end" }> => node.kind === "end",
  );
  const steps = document.nodes.filter((node) => node.kind !== "trigger" && node.kind !== "end");
  const doSteps = steps.filter(isScheduleStep);
  const saves = steps.filter(
    (node): node is Extract<WorkflowNode, { kind: "action" }> => node.kind === "action",
  );
  const [trigger] = triggers;
  const [end] = ends;
  const [step] = doSteps;
  const [save] = saves;
  if (triggers.length !== 1 || ends.length !== 1 || !trigger || !end) return null;
  if (trigger.eventName !== WORKFLOW_SCHEDULE_EVENT) return null;
  if (!step || doSteps.length !== 1 || saves.length > 1) return null;
  if (steps.length !== doSteps.length + saves.length) return null;

  const chain = [trigger.id, step.id, ...(save ? [save.id] : []), end.id];
  if (document.edges.length !== chain.length - 1) return null;
  for (let index = 0; index < chain.length - 1; index += 1) {
    const from = chain[index];
    const to = chain[index + 1];
    const link = document.edges.find((candidate) => candidate.source === from);
    if (!link || link.target !== to || !CONTINUING_OUTCOMES.has(link.outcome)) return null;
    if (document.edges.filter((candidate) => candidate.source === from).length !== 1) return null;
  }

  const action = actionOfStep(step);
  if (!action) return null;
  let saveResult: ScheduleSaveResult | null = null;
  if (save) {
    if (action.kind !== "agent") return null;
    saveResult = saveResultOf(save, step.id);
    if (!saveResult) return null;
  }
  return { trigger, step, save: save ?? null, end, action, saveResult };
};

export interface ScheduleWorkflowShape {
  /** The graph is exactly the form's shape, so the form can edit it. */
  simple: boolean;
  /** Every trigger step that runs on a schedule. */
  triggerNodeIds: string[];
  /** What a simple schedule does. Null otherwise. */
  action: ScheduleAction | null;
  saveResult: ScheduleSaveResult | null;
  /** Steps between the trigger and the end. */
  stepCount: number;
  /** A simple schedule's trigger settings. Null otherwise. */
  schedule: WorkflowSchedule | null;
}

/** How the Schedules page reads a workflow: its schedule triggers and, if it is simple, what it does. */
export const readScheduleWorkflow = (document: WorkflowDocument): ScheduleWorkflowShape => {
  const triggerNodeIds = document.nodes
    .filter((node) => node.kind === "trigger" && node.eventName === WORKFLOW_SCHEDULE_EVENT)
    .map((node) => node.id);
  const stepCount = document.nodes.filter(
    (node) => node.kind !== "trigger" && node.kind !== "end",
  ).length;
  const match = matchSimpleSchedule(document);
  return {
    simple: match !== null,
    triggerNodeIds,
    action: match?.action ?? null,
    saveResult: match?.saveResult ?? null,
    stepCount,
    schedule: match ? WorkflowScheduleSchema.parse(match.trigger.schedule ?? {}) : null,
  };
};
