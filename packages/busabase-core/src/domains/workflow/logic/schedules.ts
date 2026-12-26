import "server-only";

import { randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import {
  type WorkflowDocument,
  WorkflowScheduleSchema,
} from "busabase-contract/domains/rich-node/types";
import { WORKFLOW_SCHEDULE_EVENT } from "busabase-contract/domains/workflow/run";
import type {
  CreateScheduleInput,
  ListSchedulesOutput,
  ScheduleAction,
  ScheduleLastRun,
  ScheduleNodeInput,
  ScheduleSaveResult,
  ScheduleVO,
  UpdateScheduleInput,
} from "busabase-contract/domains/workflow/schedules";
import type { ChangeRequestVO } from "busabase-contract/types";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { getContextSpaceId, resolveActorId, resolveUserRefs } from "../../../context";
import { getDb } from "../../../db";
import { busabaseNodes, type NodePO } from "../../../db/schema";
import { CURRENT_USER_ID, rootNodeIdForSpace } from "../../../logic/kernel";
import {
  buildNodeVisibilityCondition,
  getEffectiveNodeLevel,
  hasNodePermission,
} from "../../../logic/node-acl";
import { assertContainerParent } from "../../../logic/node-parent";
import { resolveVisibleNode, resolveVisibleNodeOfTypes } from "../../../logic/node-resolve";
import { findActiveNodeByTypeAndSlug, findAvailableNodeSlug } from "../../../logic/node-slug";
import { createNodeChangeRequest } from "../../../logic/nodes";
import { listCatalog } from "../../agents/logic/agent-catalog";
import { getBase } from "../../base/logic/queries";
import { toSlugInput } from "../../dashboard/utils/slug-input";
import { isRestoreAutomationBlocked } from "../../dump/logic/restore-activity";
import { readRichNodeDocument, updateNodeContent } from "../../rich-node/handlers";
import { busabaseWorkflowRuns } from "../schema/workflow-runs";
import { busabaseWorkflowTriggers, type WorkflowTriggerConfig } from "../schema/workflow-triggers";
import {
  buildScheduleWorkflow,
  readScheduleWorkflow,
  ScheduleGraphError,
} from "../utils/schedule-graph";
import { authorizeWorkflow } from "./authorize";

/**
 * Schedules: every workflow whose trigger is a schedule, read from the trigger
 * projection the scheduler itself uses, and a form for the one-step kind.
 *
 * Every write goes through the same two paths the app uses for any workflow:
 * a node-tree change request for the workflow node, and the unified content
 * write (`workflow_document_update`) for its graph, whose merge re-syncs the
 * trigger rows and makes the caller the person the runs act as.
 */

type Database = Awaited<ReturnType<typeof getDb>>;

/** One schedule trigger to show: a projection row, or one read off the graph while it has none. */
interface ScheduleTriggerSource {
  workflowNodeId: string;
  triggerNodeId: string;
  config: WorkflowTriggerConfig | null;
  nextRunAt: Date | null;
  armedBy: string;
}

interface ScheduleWorkflowSource {
  id: string;
  name: string;
  parentId: string | null;
}

// ── Errors the Schedules page and agents act on ─────────────────────────────

/** The workflow was extended on its canvas, so the form can no longer edit it. */
export const SCHEDULE_NOT_SIMPLE_REASON = "SCHEDULE_NOT_SIMPLE";
/** A change went to review instead of being applied. */
export const SCHEDULE_IN_REVIEW_REASON = "SCHEDULE_IN_REVIEW";
/** The action names an agent this host cannot reach. */
export const SCHEDULE_AGENT_UNAVAILABLE_REASON = "SCHEDULE_AGENT_UNAVAILABLE";

const badRequest = (message: string, data?: Record<string, unknown>) =>
  new ORPCError("BAD_REQUEST", { message, ...(data ? { data } : {}) });

const notSimple = (workflowNodeId: string) =>
  new ORPCError("CONFLICT", {
    message: "This workflow has more steps now; edit it on its canvas.",
    data: { reason: SCHEDULE_NOT_SIMPLE_REASON, workflowNodeId },
  });

const sentToReview = (changeRequest: ChangeRequestVO, what: string, workflowNodeId?: string) =>
  new ORPCError("CONFLICT", {
    message: `${what} went to review as change request ${changeRequest.id}, because you can only propose changes here. Nothing runs until someone who can edit it approves it.`,
    data: {
      reason: SCHEDULE_IN_REVIEW_REASON,
      changeRequestId: changeRequest.id,
      ...(workflowNodeId ? { workflowNodeId } : {}),
    },
  });

const assertNotRestoring = async () => {
  if (await isRestoreAutomationBlocked(getContextSpaceId())) {
    throw new ORPCError("CONFLICT", {
      message:
        "This space is being restored. Workflow changes and execution are paused until the restore completes.",
    });
  }
};

// ── Reading ─────────────────────────────────────────────────────────────────

const isPausedRow = (row: ScheduleTriggerSource) =>
  row.nextRunAt === null || row.config?.paused === true;

const loadScheduleRows = async (db: Database, workflowNodeId?: string) =>
  db
    .select({
      workflowNodeId: busabaseWorkflowTriggers.workflowNodeId,
      triggerNodeId: busabaseWorkflowTriggers.triggerNodeId,
      config: busabaseWorkflowTriggers.config,
      nextRunAt: busabaseWorkflowTriggers.nextRunAt,
      armedBy: busabaseWorkflowTriggers.armedBy,
      name: busabaseNodes.name,
      parentId: busabaseNodes.parentId,
    })
    .from(busabaseWorkflowTriggers)
    .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseWorkflowTriggers.workflowNodeId))
    .where(
      and(
        eq(busabaseWorkflowTriggers.spaceId, getContextSpaceId()),
        eq(busabaseNodes.spaceId, getContextSpaceId()),
        eq(busabaseWorkflowTriggers.eventType, WORKFLOW_SCHEDULE_EVENT),
        workflowNodeId ? eq(busabaseWorkflowTriggers.workflowNodeId, workflowNodeId) : undefined,
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
        buildNodeVisibilityCondition(db),
      ),
    )
    .orderBy(asc(busabaseWorkflowTriggers.createdAt), asc(busabaseWorkflowTriggers.id));

/** Each workflow's newest run, in one query. */
const loadLatestRuns = async (
  db: Database,
  workflowNodeIds: readonly string[],
): Promise<Map<string, ScheduleLastRun>> => {
  if (workflowNodeIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([busabaseWorkflowRuns.workflowNodeId], {
      workflowNodeId: busabaseWorkflowRuns.workflowNodeId,
      id: busabaseWorkflowRuns.id,
      status: busabaseWorkflowRuns.status,
      error: busabaseWorkflowRuns.error,
      pause: busabaseWorkflowRuns.pause,
      startedAt: busabaseWorkflowRuns.startedAt,
      updatedAt: busabaseWorkflowRuns.updatedAt,
    })
    .from(busabaseWorkflowRuns)
    .where(
      and(
        eq(busabaseWorkflowRuns.spaceId, getContextSpaceId()),
        inArray(busabaseWorkflowRuns.workflowNodeId, [...workflowNodeIds]),
      ),
    )
    .orderBy(
      busabaseWorkflowRuns.workflowNodeId,
      desc(busabaseWorkflowRuns.startedAt),
      desc(busabaseWorkflowRuns.id),
    );
  return new Map(
    rows.map((row) => {
      const pause = row.pause as { kind?: unknown; agentWait?: unknown } | null;
      const agentWait =
        row.status === "waiting" &&
        pause?.kind === "agent" &&
        (pause.agentWait === "online" ||
          pause.agentWait === "reply" ||
          pause.agentWait === "permission")
          ? pause.agentWait
          : null;
      return [
        row.workflowNodeId,
        {
          runId: row.id,
          status: row.status,
          startedAt: row.startedAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          error: row.error,
          agentWait,
        },
      ] as const;
    }),
  );
};

/** Names of the folders the caller can see; a hidden folder shows as no folder. */
const loadParentNames = async (
  db: Database,
  parentIds: readonly string[],
): Promise<Map<string, string>> => {
  if (parentIds.length === 0) return new Map();
  const rows = await db
    .select({ id: busabaseNodes.id, name: busabaseNodes.name })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.spaceId, getContextSpaceId()),
        inArray(busabaseNodes.id, [...parentIds]),
        isNull(busabaseNodes.archivedAt),
        buildNodeVisibilityCondition(db),
      ),
    );
  return new Map(rows.map((row) => [row.id, row.name]));
};

const sortSchedules = (items: ScheduleVO[]): ScheduleVO[] =>
  [...items].sort((a, b) => {
    if (a.paused !== b.paused) return a.paused ? 1 : -1;
    if (!a.paused && a.nextRunAt !== b.nextRunAt) {
      return (a.nextRunAt ?? "").localeCompare(b.nextRunAt ?? "");
    }
    return (
      a.name.localeCompare(b.name) ||
      a.workflowNodeId.localeCompare(b.workflowNodeId) ||
      a.triggerNodeId.localeCompare(b.triggerNodeId)
    );
  });

/**
 * Turn trigger sources into rows of the list, for the workflows the caller can
 * read. `fromGraph` supplies triggers for a workflow that has no projection
 * row (a pause on a host whose trigger sync drops a paused workflow's rows).
 */
const toScheduleVOs = async (
  db: Database,
  workflows: readonly ScheduleWorkflowSource[],
  rows: readonly ScheduleTriggerSource[],
  options: { fromGraph?: boolean } = {},
): Promise<ScheduleVO[]> => {
  const spaceRoot = rootNodeIdForSpace(getContextSpaceId());
  const readable = (
    await Promise.all(
      workflows.map(async (workflow) => {
        const level = await getEffectiveNodeLevel(workflow.id);
        if (!level || !hasApiKeyLevel(level, "read")) return null;
        const document = await readRichNodeDocument(workflow.id, "workflow");
        return { workflow, document, canEdit: hasApiKeyLevel(level, "write") };
      }),
    )
  ).filter((entry) => entry !== null);
  if (readable.length === 0) return [];

  const workflowIds = readable.map((entry) => entry.workflow.id);
  const parentIds = [
    ...new Set(
      readable.flatMap((entry) =>
        entry.workflow.parentId && entry.workflow.parentId !== spaceRoot
          ? [entry.workflow.parentId]
          : [],
      ),
    ),
  ];
  const actorId = resolveActorId(CURRENT_USER_ID);
  const sourcesByWorkflow = new Map<string, ScheduleTriggerSource[]>();
  for (const entry of readable) {
    const own = rows.filter((row) => row.workflowNodeId === entry.workflow.id);
    if (own.length > 0 || !options.fromGraph) {
      sourcesByWorkflow.set(entry.workflow.id, own);
      continue;
    }
    sourcesByWorkflow.set(
      entry.workflow.id,
      entry.document.nodes.flatMap((node) =>
        node.kind === "trigger" && node.eventName === WORKFLOW_SCHEDULE_EVENT
          ? [
              {
                workflowNodeId: entry.workflow.id,
                triggerNodeId: node.id,
                config: { schedule: WorkflowScheduleSchema.parse(node.schedule ?? {}) },
                nextRunAt: null,
                armedBy: actorId,
              },
            ]
          : [],
      ),
    );
  }
  const armedBy = [...sourcesByWorkflow.values()].flat().map((source) => source.armedBy);
  const [latestRuns, parentNames, users] = await Promise.all([
    loadLatestRuns(db, workflowIds),
    loadParentNames(db, parentIds),
    resolveUserRefs(armedBy),
  ]);

  return readable.flatMap(({ workflow, document, canEdit }) => {
    const shape = readScheduleWorkflow(document);
    const parentName = workflow.parentId ? (parentNames.get(workflow.parentId) ?? null) : null;
    return (sourcesByWorkflow.get(workflow.id) ?? []).map((source): ScheduleVO => {
      const paused = isPausedRow(source);
      const graphTrigger = document.nodes.find((node) => node.id === source.triggerNodeId);
      const schedule = WorkflowScheduleSchema.parse(
        source.config?.schedule ??
          (graphTrigger?.kind === "trigger" ? graphTrigger.schedule : undefined) ??
          {},
      );
      const user = users.get(source.armedBy);
      return {
        workflowNodeId: workflow.id,
        name: workflow.name,
        parentNodeId: parentName === null ? null : workflow.parentId,
        parentName,
        triggerNodeId: source.triggerNodeId,
        schedule,
        paused,
        nextRunAt: paused || !source.nextRunAt ? null : source.nextRunAt.toISOString(),
        simple: shape.simple,
        action: shape.action,
        saveResult: shape.saveResult,
        stepCount: shape.stepCount,
        runsAs: {
          id: source.armedBy,
          name: user?.name?.trim() || user?.email?.trim() || null,
        },
        lastRun: latestRuns.get(workflow.id) ?? null,
        canEdit,
      };
    });
  });
};

/** Every schedule in the space the caller can read, paused ones too, soonest next run first. */
export const listSchedules = async (): Promise<ListSchedulesOutput> => {
  const db = await getDb();
  const rows = await loadScheduleRows(db);
  const workflows = new Map<string, ScheduleWorkflowSource>();
  for (const row of rows) {
    workflows.set(row.workflowNodeId, {
      id: row.workflowNodeId,
      name: row.name,
      parentId: row.parentId,
    });
  }
  return { items: sortSchedules(await toScheduleVOs(db, [...workflows.values()], rows)) };
};

/** The schedule of one workflow after a change: its first schedule trigger. */
const scheduleOfWorkflow = async (workflowNodeId: string): Promise<ScheduleVO> => {
  const db = await getDb();
  const [node] = await db
    .select({ id: busabaseNodes.id, name: busabaseNodes.name, parentId: busabaseNodes.parentId })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, workflowNodeId),
        eq(busabaseNodes.spaceId, getContextSpaceId()),
        isNull(busabaseNodes.archivedAt),
      ),
    )
    .limit(1);
  if (!node) throw new ORPCError("NOT_FOUND", { message: `Node not found: ${workflowNodeId}` });
  const rows = await loadScheduleRows(db, workflowNodeId);
  const [first] = await toScheduleVOs(db, [node], rows, { fromGraph: true });
  if (!first) {
    throw badRequest(`Workflow ${workflowNodeId} does not run on a schedule.`);
  }
  return first;
};

// ── Validating what a schedule does ─────────────────────────────────────────

const describeAgents = (agents: readonly { slug: string; name: string }[]) =>
  agents.length > 0
    ? `Agents available here: ${agents.map((agent) => `${agent.slug} (${agent.name})`).join(", ")}.`
    : "No agents are connected in this space yet: connect one on the Agents page.";

/** What an agent step can name on this host: each connection, or the agent itself. */
const availableAgents = (catalog: readonly AgentCatalogEntryVO[]) =>
  catalog.flatMap((entry) => {
    if (!entry.available) return [];
    if (entry.connectedAgents.length > 0) {
      return entry.connectedAgents.map((connection) => ({
        slug: connection.slug,
        name: connection.name || entry.name,
      }));
    }
    return [{ slug: entry.slug, name: entry.name }];
  });

/**
 * The agent must be one this host can reach now. The catalog is not on the
 * public surface, so the refusal lists what is: an agent calling over the API
 * or MCP has no other way to find a valid slug.
 */
const assertAgentAvailable = async (agentSlug: string): Promise<void> => {
  const catalog = await listCatalog();
  const offered = availableAgents(catalog);
  const entry = catalog.find((candidate) => candidate.slug === agentSlug);
  const viaConnection = catalog.find((candidate) =>
    candidate.connectedAgents.some((connection) => connection.slug === agentSlug),
  );
  if (entry?.available || viaConnection?.available) return;
  const data = {
    reason: SCHEDULE_AGENT_UNAVAILABLE_REASON,
    agentSlug,
    availableAgents: offered,
  };
  const listed = entry ?? viaConnection;
  if (listed) {
    const why = listed.unavailableReason?.trim() || `${listed.name} is not connected here.`;
    throw badRequest(
      `Agent "${agentSlug}" (${listed.name}) is not available here: ${why} ${describeAgents(offered)}`,
      data,
    );
  }
  throw badRequest(`Unknown agent "${agentSlug}". ${describeAgents(offered)}`, data);
};

/** Check the parts of an action that name something else, and normalize them to ids. */
const validateAction = async (action: ScheduleAction): Promise<ScheduleAction> => {
  if (action.kind !== "agent") return action;
  await assertAgentAvailable(action.agentSlug);
  const skillRef = action.skillNodeId.trim();
  if (!skillRef) {
    if (action.skillFilePath.trim()) {
      throw badRequest("skillFilePath names a file inside a skill: pass skillNodeId too.");
    }
    return action;
  }
  try {
    const skill = await resolveVisibleNodeOfTypes(skillRef, ["skill"], (other) =>
      badRequest(`Node ${other.id} is a ${other.type}, not a skill.`),
    );
    return { ...action, skillNodeId: skill.id };
  } catch (error) {
    if (error instanceof ORPCError && error.code === "NOT_FOUND") {
      throw badRequest(`No skill "${skillRef}" that you can read.`);
    }
    throw error;
  }
};

const validateSaveResult = async (
  action: ScheduleAction,
  saveResult: ScheduleSaveResult,
): Promise<ScheduleSaveResult> => {
  if (action.kind !== "agent") {
    throw badRequest(
      "saveResult is only for a schedule that asks an agent: a function or webhook step has no answer to save.",
    );
  }
  if (saveResult.titleField === saveResult.replyField) {
    throw badRequest("titleField and replyField must be two different fields.");
  }
  const base = await getBase(saveResult.baseId);
  if (!base || base.archivedAt) {
    throw badRequest(`No Base "${saveResult.baseId}" that you can read.`);
  }
  const slugs = base.fields.map((field) => field.slug);
  for (const slug of [saveResult.titleField, saveResult.replyField]) {
    if (!slugs.includes(slug)) {
      throw badRequest(
        `The Base "${base.name}" has no field "${slug}". Its fields: ${slugs.join(", ")}.`,
      );
    }
  }
  return { ...saveResult, baseId: base.id };
};

const buildDocument = (input: Parameters<typeof buildScheduleWorkflow>[0]): WorkflowDocument => {
  try {
    return buildScheduleWorkflow(input);
  } catch (error) {
    if (error instanceof ScheduleGraphError) throw badRequest(error.message);
    throw error;
  }
};

// ── Writing ─────────────────────────────────────────────────────────────────

/** The graph write any workflow edit goes through; its merge re-syncs the trigger rows. */
const writeWorkflowDocument = async (
  workflowNodeId: string,
  document: WorkflowDocument,
  message: string,
  what: string,
) => {
  const changeRequest = await updateNodeContent({
    nodeId: workflowNodeId,
    content: { kind: "workflow", document },
    message,
    submittedBy: CURRENT_USER_ID,
  });
  if (changeRequest.status !== "merged") throw sentToReview(changeRequest, what, workflowNodeId);
};

const slugBase = (name: string) =>
  toSlugInput(name.normalize("NFKD")).slice(0, 40).replace(/-+$/g, "") || "schedule";

const scheduleSlug = async (db: Database, name: string) =>
  findAvailableNodeSlug(db, {
    nodeType: "workflow",
    slug: `${slugBase(name)}-${randomBytes(4).toString("hex").slice(0, 6)}`,
  });

/**
 * A new workflow — this schedule as its trigger, one step, optionally saving an
 * agent's answer, the end — already on. Needs write where it goes: a schedule
 * cannot wait in review, because a proposal would land as an empty workflow.
 */
export const createSchedule = async (input: CreateScheduleInput): Promise<ScheduleVO> => {
  await assertNotRestoring();
  const db = await getDb();
  const spaceRoot = rootNodeIdForSpace(getContextSpaceId());

  let parent: NodePO | null = null;
  if (input.parentNodeId && input.parentNodeId !== spaceRoot) {
    parent = await resolveVisibleNode(input.parentNodeId);
    assertContainerParent(parent, "workflow", input.parentNodeId);
  }
  const parentNodeId = parent?.id ?? spaceRoot;
  if (!(await hasNodePermission(parentNodeId, "write"))) {
    throw new ORPCError("FORBIDDEN", {
      message: `Creating a schedule needs write access to ${parent ? `the folder "${parent.name}"` : "the space root"}: a schedule runs on its own, so it cannot wait in review. Pick a folder you can edit, or ask someone who can.`,
      data: { nodeId: parentNodeId, required: "write" },
    });
  }

  const action = await validateAction(input.action);
  const saveResult = input.saveResult ? await validateSaveResult(action, input.saveResult) : null;
  const document = buildDocument({
    name: input.name,
    schedule: input.schedule,
    action,
    saveResult,
    stepLabels: input.stepLabels,
  });

  const slug = await scheduleSlug(db, input.name);
  const created = await createNodeChangeRequest({
    message: `Create schedule ${input.name}`,
    submittedBy: CURRENT_USER_ID,
    operations: [
      { kind: "create", parentNodeId, nodeType: "workflow", slug, name: input.name.trim() },
    ],
  });
  if (created.status !== "merged") throw sentToReview(created, `Creating "${input.name}"`);
  const mergedNodeIds = created.mergeSummary.mergedNodeIds;
  const workflowNodeId =
    (Array.isArray(mergedNodeIds) && typeof mergedNodeIds[0] === "string"
      ? mergedNodeIds[0]
      : null) ?? (await findActiveNodeByTypeAndSlug(db, { nodeType: "workflow", slug }))?.id;
  if (!workflowNodeId) throw new Error(`The schedule's workflow was not created (${created.id})`);

  await writeWorkflowDocument(
    workflowNodeId,
    document,
    `Set up schedule ${input.name}`,
    `The workflow "${input.name}" was created, but its steps`,
  );
  return scheduleOfWorkflow(workflowNodeId);
};

/**
 * Change a schedule still in its one-step shape. Ids of its steps are kept, so
 * run history and retries still find them; whether it is paused is kept too.
 * Saving it re-arms its trigger, so the caller becomes whom its runs act as.
 */
export const updateSchedule = async (input: UpdateScheduleInput): Promise<ScheduleVO> => {
  await assertNotRestoring();
  const node = await authorizeWorkflow(input.nodeId, "write");
  const current = await readRichNodeDocument(node.id, "workflow");
  const shape = readScheduleWorkflow(current);
  if (!shape.simple || !shape.action || !shape.schedule) throw notSimple(node.id);

  const action = input.action ? await validateAction(input.action) : shape.action;
  let saveResult: ScheduleSaveResult | null;
  if (input.saveResult === undefined) {
    // A save kept from before only fits an agent; switching the step to
    // another kind drops it rather than refusing the switch.
    saveResult = action.kind === "agent" ? shape.saveResult : null;
  } else if (input.saveResult === null) {
    saveResult = null;
  } else {
    saveResult = await validateSaveResult(action, input.saveResult);
  }
  const name = input.name?.trim() || node.name;
  const document = buildDocument({
    name,
    schedule: input.schedule ?? shape.schedule,
    action,
    saveResult,
    stepLabels: input.stepLabels,
    existing: current,
  });

  await writeWorkflowDocument(node.id, document, `Update schedule ${name}`, "This change");
  if (name !== node.name) {
    const renamed = await createNodeChangeRequest({
      message: `Rename schedule ${node.name} to ${name}`,
      submittedBy: CURRENT_USER_ID,
      operations: [{ kind: "rename", nodeId: node.id, name }],
    });
    if (renamed.status !== "merged") throw sentToReview(renamed, "The new name", node.id);
  }
  return scheduleOfWorkflow(node.id);
};

const hasScheduleTrigger = (document: WorkflowDocument) =>
  document.nodes.some(
    (node) => node.kind === "trigger" && node.eventName === WORKFLOW_SCHEDULE_EVENT,
  );

/**
 * Turn a schedule's workflow off (Manual mode) or on (Event mode). Off stops
 * every trigger of the workflow, not only the schedule; on re-arms it as the
 * caller. Saying the same thing twice changes nothing.
 */
const setScheduleOn = async (nodeId: string, on: boolean): Promise<ScheduleVO> => {
  await assertNotRestoring();
  const node = await authorizeWorkflow(nodeId, "write");
  const current = await readRichNodeDocument(node.id, "workflow");
  if (!hasScheduleTrigger(current)) {
    throw badRequest(`Workflow "${node.name}" does not run on a schedule.`);
  }
  const mode = on ? "event" : "manual";
  if (current.settings.executionMode === mode) {
    const unchanged = await scheduleOfWorkflow(node.id);
    // On, but its schedule row says otherwise (written before this version):
    // saving again re-arms it.
    if (!on || !unchanged.paused) return unchanged;
  }
  await writeWorkflowDocument(
    node.id,
    { ...current, settings: { ...current.settings, executionMode: mode } },
    `${on ? "Resume" : "Pause"} schedule ${node.name}`,
    on ? "Resuming it" : "Pausing it",
  );
  return scheduleOfWorkflow(node.id);
};

export const pauseSchedule = (input: ScheduleNodeInput) => setScheduleOn(input.nodeId, false);

export const resumeSchedule = (input: ScheduleNodeInput) => setScheduleOn(input.nodeId, true);
