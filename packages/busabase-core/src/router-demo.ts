import { type EnhancedRouter, implement, ORPCError } from "@orpc/server";
import { busabaseContract } from "busabase-contract/contract/busabase";
import {
  PlaybookListInputSchema,
  PlaybookSearchInputSchema,
} from "busabase-contract/contract/playbook-schemas";
import { COMMON_RECORD_FIND_FIELD_TYPES } from "busabase-contract/domains/base/contract/record-find";
import { WorkflowScheduleSchema } from "busabase-contract/domains/rich-node/types";
import { WORKFLOW_SCHEDULE_EVENT } from "busabase-contract/domains/workflow/run";
import type { ScheduleVO } from "busabase-contract/domains/workflow/schedules";
import {
  type BaseFieldVO,
  type BaseVO,
  combineViewFilters,
  NUMERIC_AGGREGATE_FIELD_TYPES,
  type RecordVO,
  type ViewConfigVO,
} from "busabase-contract/types";
import {
  getContextDemoLocale,
  getContextSpaceId,
  resolveActorId,
  resolveMemberRoster,
} from "./context";
import { DEMO_ACTOR_ID } from "./demo/dataset";
import {
  cancelDemoAgentSession,
  closeDemoAgentSession,
  createDemoAgentSession,
  DEMO_AGENT_SLUG,
  demoAgentCatalogEntry,
  getDemoAgentSessionObservation,
  listDemoAgentSessions,
  promptDemoAgentSession,
  renameDemoAgentSession,
  respondToDemoAgentPermission,
  subscribeDemoAgentSession,
} from "./domains/agents/logic/demo-agent";
import { paginateAgentSessions } from "./domains/agents/utils/agent-session-pagination";
import { resolveRecordFindFields } from "./domains/base/logic/record-find";
import { resolveRecordSort } from "./domains/base/logic/record-sort";
import { getPrimaryField } from "./domains/base/utils/primary-field";
import { getRecordFindTexts, recordFindTextMatches } from "./domains/base/utils/record-find-text";
import {
  applyViewConfigToRecords,
  DATE_RANGE_FIELD_TYPES,
  GROUPABLE_FIELD_TYPES,
  groupKeyForValue,
  isViewValueChecked,
  isViewValueFilled,
} from "./domains/base/utils/view-records";
import { folderEntriesFromFiles } from "./domains/filetree/utils/folder-entries";
import { guidesRouter } from "./domains/guides/router";
import { describePerson, findMember } from "./domains/people/logic/person";
import {
  assemblePlaybookList,
  buildPlaybookCandidates,
  kindSet,
  rankPlaybookSearch,
} from "./domains/playbooks/logic/playbooks";
import { listTemplates } from "./domains/templates/logic/catalog";
import { listDemoWaiting } from "./domains/waiting/logic/demo";
import { toWorkflowRecordSnapshot } from "./domains/workflow/logic/record-snapshot";
import { demoWorkflowRunStore } from "./domains/workflow/logic/run-store";
import {
  cancelQueuedWorkflowRuns,
  cancelWorkflowRun,
  decideWorkflowRun,
  getWorkflowRun,
  listWaitingWorkflowRuns,
  listWorkflowRuns,
  resumeElapsedWorkflowRuns,
  resumeWorkflowRun,
  retryWorkflowRun,
  startWorkflowRun,
  type WorkflowRuntimeDeps,
} from "./domains/workflow/logic/runs";
import { nextScheduledRun } from "./domains/workflow/utils/schedule";
import { readScheduleWorkflow } from "./domains/workflow/utils/schedule-graph";
import { buildActivityItemsFromVOs, matchesActivityFilters } from "./logic/activity";
import {
  demoCloseChangeRequest,
  demoCommentHref,
  demoCountComments,
  demoCreateAuditEvent,
  demoCreateChangeRequest,
  demoCreateComment,
  demoCreateDeleteChangeRequest,
  demoCreateUpdateChangeRequest,
  demoGetAsset,
  demoGetAuthInfo,
  demoGetBase,
  demoGetChangeRequest,
  demoGetFileTree,
  demoGetForm,
  demoGetNodeDetail,
  demoGetPlaybook,
  demoGetRecord,
  demoGetRecordByField,
  demoGetRecords,
  demoIsDescendant,
  demoListAgentTasks,
  demoListAssets,
  demoListAuditEvents,
  demoListBases,
  demoListChangeRequests,
  demoListComments,
  demoListDiscussions,
  demoListForms,
  demoListMentionInbox,
  demoListNodeSummaries,
  demoListNodes,
  demoListRecordChangeRequests,
  demoListRecords,
  demoListRecordsByFieldText,
  demoListViews,
  demoMarkMentionsRead,
  demoMergeChangeRequest,
  demoNodeAgentPrompts,
  demoNodeAncestorIds,
  demoPatchComment,
  demoPlaybookSource,
  demoPlaybookUsage,
  demoReadFileTreeFile,
  demoReadNodeLines,
  demoReviewChangeRequest,
  demoReviseOperation,
  demoSearch,
  demoSearchNodesByName,
  demoSubmitForm,
} from "./logic/demo-store";
import type { ImplementedContractRouter } from "./logic/implemented-router-type";
import { CURRENT_USER_ID, id, rootNodeIdForSpace } from "./logic/kernel";

// Stateless demo router: the request boundary swaps to this
// when `?demo` is present. It implements the SAME `busabaseContract` as the real
// `busabaseRouter`, but every handler reads the shared seed (`demo/dataset.ts`)
// and writes are synthetic + non-persistent. It never touches the db.
const os = implement(busabaseContract);

const demoUnsupported = (action: string) =>
  new ORPCError("FORBIDDEN", {
    message: `"${action}" is disabled in the Busabase demo. Run Busabase locally to make persistent changes.`,
  });

const demoBatchFailure = (changeRequestId: string, error: unknown) => ({
  changeRequestId,
  ok: false as const,
  error: error instanceof Error ? error.message : String(error),
  ...(error instanceof ORPCError
    ? { code: error.code, ...(error.data === undefined ? {} : { data: error.data }) }
    : {}),
});

/** Keeps the demo's refusal messages verb-specific now that the Base lifecycle,
 *  field, and view change-request verbs share one handler each. */
const operationLabel = (operation: string) =>
  operation.charAt(0).toUpperCase() + operation.slice(1);

/** Keeps the demo's refusal messages type-specific now that Skills, Drives, and
 *  AirApps share one set of handlers. */
const fileTreeLabel = (type: "skill" | "drive" | "airapp" | undefined) =>
  type === "drive" ? "Drive" : type === "airapp" ? "AirApp" : "Skill";

async function* subscribeDemoLiveEvents(signal?: AbortSignal) {
  while (!signal?.aborted) {
    await new Promise<void>((resolve) => {
      signal?.addEventListener("abort", () => resolve(), { once: true });
    });
  }
}

const shouldEmitDemoLiveEvent = () => false;
const DEMO_ACTIVITY_CURSOR_PREFIX = "demo-activity:";

/**
 * Demo twin of `records.listPage`'s SQL sort: number/date fields only (the
 * sort's resolved `fieldType` decides, as in real mode), empty values last, ties by
 * record id ascending. Any other field type leaves the order untouched.
 */
const demoSortRecordsForPage = <
  T extends { id: string; headCommit: { payload: Record<string, unknown> } },
>(
  records: T[],
  sort?: { fieldSlug: string; fieldType?: string; direction: "asc" | "desc" },
): T[] => {
  if (!sort) return records;
  const isNumber = sort.fieldType === "number" || sort.fieldType === "auto_number";
  const isDate = sort.fieldType === "date";
  if (!isNumber && !isDate) return records;
  const keyOf = (record: T): number | null => {
    const raw = record.headCommit.payload[sort.fieldSlug];
    if (raw === null || raw === undefined || raw === "") return null;
    const key = isNumber ? Number(raw) : new Date(String(raw)).getTime();
    return Number.isFinite(key) ? key : null;
  };
  return [...records].sort((left, right) => {
    const a = keyOf(left);
    const b = keyOf(right);
    if (a !== b) {
      if (a === null) return 1;
      if (b === null) return -1;
      return sort.direction === "asc" ? a - b : b - a;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
};

/**
 * `records.listPage`'s find over the demo space's VOs. Shared with
 * `records.groupBy` so a searching demo grid's counts match its rows.
 */
const demoFilterRecordsForFind = async (
  base: BaseVO,
  records: RecordVO[],
  find: { query: string; fieldId?: string } | undefined,
  viewConfig?: ViewConfigVO | null,
): Promise<RecordVO[]> => {
  if (!find) return records;
  // Without a chosen field, the default scope is the fields the View shows.
  const findFields = resolveRecordFindFields(base.fields, find, viewConfig);
  const query = find.query.toLowerCase();
  const relation = findFields.find((field) => field.type === "relation");
  const targetTitles = new Map<string, string[]>();
  if (relation?.options.targetBaseId) {
    const targetBase = demoGetBase(relation.options.targetBaseId);
    const primary = getPrimaryField(targetBase);
    if (primary && !COMMON_RECORD_FIND_FIELD_TYPES.has(primary.type)) {
      throw new ORPCError("BAD_REQUEST", {
        message: "Find by this relation requires a supported stored record title.",
        data: { reason: "unsupported_find_relation_title", fieldId: relation.id },
      });
    }
    if (primary) {
      for (const target of await demoListRecords({ baseId: targetBase.id })) {
        targetTitles.set(
          target.id,
          getRecordFindTexts(primary, target.headCommit.payload[primary.slug]),
        );
      }
    }
  }
  return records.filter((record) =>
    findFields.some((field) => {
      const value = record.headCommit.payload[field.slug];
      const texts =
        field.type === "relation"
          ? (Array.isArray(value) ? value : [value]).flatMap((id) =>
              typeof id === "string" ? (targetTitles.get(id) ?? []) : [],
            )
          : getRecordFindTexts(field, value);
      return recordFindTextMatches(texts, query);
    }),
  );
};

const DEMO_RECORD_CURSOR_PREFIX = "demo-record:";

const demoChangeRequestAffectsNode = (
  changeRequest: ReturnType<typeof demoListChangeRequests>[number],
  nodeId?: string,
) =>
  !nodeId ||
  changeRequest.nodeId === nodeId ||
  changeRequest.base?.nodeId === nodeId ||
  changeRequest.operations.some(
    (operation) =>
      operation.nodeId === nodeId ||
      (operation.operation === "node_create" &&
        operation.headCommit.payload.parentNodeId === nodeId),
  );

const getDemoActivityOffset = (cursor?: string) => {
  if (!cursor?.startsWith(DEMO_ACTIVITY_CURSOR_PREFIX)) return 0;
  const offset = Number.parseInt(cursor.slice(DEMO_ACTIVITY_CURSOR_PREFIX.length), 10);
  return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
};

const getDemoRecordOffset = (cursor?: string) => {
  if (!cursor) return 0;
  const prefix = cursor.startsWith(DEMO_RECORD_CURSOR_PREFIX)
    ? DEMO_RECORD_CURSOR_PREFIX
    : cursor.startsWith("legacy:")
      ? "legacy:"
      : null;
  if (!prefix) return 0;
  const offset = Number.parseInt(cursor.slice(prefix.length), 10);
  return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
};

const demoWorkflowDeps = (): WorkflowRuntimeDeps => ({
  spaceId: getContextSpaceId(),
  actorId: resolveActorId(CURRENT_USER_ID),
  store: demoWorkflowRunStore,
  now: () => Date.now(),
  createId: () => id("wfr"),
  readRecord: async (recordId) => {
    try {
      return toWorkflowRecordSnapshot(demoGetRecord(recordId));
    } catch (error) {
      if (error instanceof ORPCError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  },
  // The demo is one read-only sample space: every visitor may try a run.
  authorizeWorkflow: async (nodeId) => {
    const detail = demoGetNodeDetail(nodeId, "workflow");
    if (detail.type !== "workflow") {
      throw new ORPCError("BAD_REQUEST", { message: `Node ${nodeId} is not a workflow` });
    }
    return detail.node.id;
  },
  canDriveWorkflow: async () => true,
  updateRecord: async () => {
    throw demoUnsupported("Changing a record from a workflow");
  },
  createRecord: async () => {
    throw demoUnsupported("Creating a record from a workflow");
  },
  deleteRecord: async () => {
    throw demoUnsupported("Deleting a record from a workflow");
  },
  findRecords: async () => {
    throw demoUnsupported("Finding records from a workflow");
  },
  sandbox: {
    start: async () => {
      throw demoUnsupported("Running code in a sandbox");
    },
    poll: async () => ({ done: true, ok: false, message: "Demo mode has no sandbox", logs: "" }),
    stop: async () => {},
  },
  agentStep: {
    start: async () => {
      throw demoUnsupported("Asking an agent from a workflow");
    },
    poll: async () => {
      throw demoUnsupported("Asking an agent from a workflow");
    },
    answer: async () => {
      throw demoUnsupported("Asking an agent from a workflow");
    },
    cancel: async () => {},
  },
  // The demo visitor has no Vault: every name is missing.
  readSecrets: async (names) => ({ values: {}, missing: [...names] }),
  resolveActorNames: async () => ({}),
  notify: async () => {},
  background: false,
  agent: null,
  isNamedApprover: async () => true,
  describeWorkflow: async (nodeId) => ({ name: demoGetNodeDetail(nodeId, "workflow").node.name }),
  loadDocument: async (nodeId) => {
    const detail = demoGetNodeDetail(nodeId, "workflow");
    if (detail.type !== "workflow") {
      throw new ORPCError("BAD_REQUEST", { message: `Node ${nodeId} is not a workflow` });
    }
    return detail.document;
  },
  executeFunction: async () => ({
    ok: false,
    message: "Demo mode has no saved webhook function rules.",
  }),
  sendWebhook: async () => ({
    ok: false,
    message: "Demo mode does not send webhooks.",
    status: null,
    body: null,
    durationMs: 0,
  }),
});

/**
 * The demo's schedules: every seeded workflow with a schedule trigger, read off
 * its graph the way the real list reads the trigger projection. The sample
 * space is read-only, so none of them can be edited and none has run.
 */
const demoListSchedules = (): ScheduleVO[] => {
  const spaceRoot = rootNodeIdForSpace(getContextSpaceId());
  const nodes = demoListNodeSummaries(["workflow", "folder"]);
  const names = new Map(nodes.map((node) => [node.id, node.name]));
  const now = new Date();
  const items = nodes.flatMap((node) => {
    if (node.type !== "workflow") return [];
    const detail = demoGetNodeDetail(node.id, "workflow");
    if (detail.type !== "workflow") return [];
    const document = detail.document;
    const shape = readScheduleWorkflow(document);
    const paused = document.settings.executionMode !== "event";
    const parentId = node.parentId && node.parentId !== spaceRoot ? node.parentId : null;
    return document.nodes.flatMap((step): ScheduleVO[] => {
      if (step.kind !== "trigger" || step.eventName !== WORKFLOW_SCHEDULE_EVENT) return [];
      const schedule = WorkflowScheduleSchema.parse(step.schedule ?? {});
      return [
        {
          workflowNodeId: node.id,
          name: node.name,
          parentNodeId: parentId,
          parentName: parentId ? (names.get(parentId) ?? null) : null,
          triggerNodeId: step.id,
          schedule,
          paused,
          nextRunAt: paused ? null : nextScheduledRun(schedule, now).toISOString(),
          simple: shape.simple,
          action: shape.action,
          saveResult: shape.saveResult,
          stepCount: shape.stepCount,
          runsAs: { id: DEMO_ACTOR_ID, name: "Kelly" },
          lastRun: null,
          canEdit: false,
        },
      ];
    });
  });
  return items.sort((a, b) =>
    a.paused !== b.paused
      ? a.paused
        ? 1
        : -1
      : (a.nextRunAt ?? "").localeCompare(b.nextRunAt ?? "") || a.name.localeCompare(b.name),
  );
};

// Annotated with the contract-derived router type, like `busabaseRouter`: the
// inferred type is past TypeScript's declaration-serialization limit (TS7056)
// once the contract grew reverse relation fields.
export const busabaseDemoRouter: EnhancedRouter<
  ImplementedContractRouter<typeof busabaseContract, Record<never, never>>,
  Record<never, never>,
  Record<never, never>,
  Record<never, never>
> = os.router({
  auth: {
    verify: os.auth.verify.handler(() => demoGetAuthInfo()),
  },
  spaces: {
    // Demo mode has no host, so this returns the same local roster
    // `resolveMemberRoster` falls back to — which is exactly who the demo
    // dataset's `member` cells name, so the picker and the cells agree.
    members: os.spaces.members.handler(() => resolveMemberRoster()),
    person: os.spaces.person.handler(async ({ input }) =>
      describePerson(input.id, await findMember(input.id)),
    ),
    teams: os.spaces.teams.handler(() => []),
  },
  search: os.search.handler(({ input }) => demoSearch(input)),
  searchMetrics: {
    // Demo traffic is synthetic and must not pollute product search metrics.
    report: os.searchMetrics.report.handler(() => ({ accepted: true as const })),
  },
  // Unified Grep needs real per-source storage (Drive text slots + Doc bodies)
  // the stateless in-memory demo dataset doesn't have.
  grep: os.grep.handler(() => {
    throw demoUnsupported("Unified grep");
  }),
  // Playbooks are served from the seed (`demo/playbooks.ts` + the seeded Skill
  // nodes) through the SAME builder/ranking the real store uses, so the demo's
  // Playbooks page and its "Try it" box behave like the product.
  playbooks: {
    search: os.playbooks.search.handler(({ input }) => {
      const parsed = PlaybookSearchInputSchema.parse(input);
      const { rows, tree } = demoPlaybookSource();
      return rankPlaybookSearch(
        parsed,
        buildPlaybookCandidates(rows, tree, {
          kinds: kindSet(parsed.kinds),
          locale: parsed.locale,
          inNodeId: parsed.inNodeId,
        }),
      );
    }),
    get: os.playbooks.get.handler(({ input }) => demoGetPlaybook(input)),
    list: os.playbooks.list.handler(({ input }) => {
      const parsed = PlaybookListInputSchema.parse(input ?? {});
      const { rows, tree } = demoPlaybookSource();
      const { candidates } = buildPlaybookCandidates(rows, tree, {
        kinds: kindSet(parsed.kinds),
        locale: parsed.locale,
      });
      return assemblePlaybookList(candidates, demoPlaybookUsage());
    }),
  },
  embedLinks: {
    create: os.embedLinks.create.handler(() => {
      throw demoUnsupported("Create embed link");
    }),
    list: os.embedLinks.list.handler(() => []),
    listPaged: os.embedLinks.listPaged.handler(() => ({ items: [], nextCursor: null })),
    revoke: os.embedLinks.revoke.handler(() => {
      throw demoUnsupported("Revoke embed link");
    }),
  },
  nodes: {
    // Demo mode ignores `parentId`/`depth` — the seeded tree is always fully
    // in memory already, so there's nothing to lazily bound (see
    // `demoListNodes`'s doc comment in logic/demo-store.ts).
    list: os.nodes.list.handler(({ input }) => {
      // `types` gets the same flat summary projection the real store serves —
      // the demo dataset must not be the one place where the consolidated API
      // behaves differently.
      if (input?.types && input.types.length > 0) {
        return input.status === "archived" ? [] : demoListNodeSummaries(input.types);
      }
      return input?.status === "archived" ? [] : demoListNodes();
    }),
    get: os.nodes.get.handler(({ input }) => demoGetNodeDetail(input.nodeId, input.type)),
    searchByName: os.nodes.searchByName.handler(({ input }) => demoSearchNodesByName(input)),
    isDescendant: os.nodes.isDescendant.handler(({ input }) => ({
      isDescendant: demoIsDescendant(input.nodeId, input.potentialAncestorId),
    })),
    ancestors: os.nodes.ancestors.handler(({ input }) => demoNodeAncestorIds(input.nodeId)),
    resolveRouteState: os.nodes.resolveRouteState.handler(({ input }) => {
      try {
        const detail = demoGetNodeDetail(input.nodeId, input.type);
        return { status: "active" as const, nodeId: detail.node.id };
      } catch {
        return { status: "unavailable" as const };
      }
    }),
    createChangeRequest: os.nodes.createChangeRequest.handler(() => {
      throw demoUnsupported("Node tree change request");
    }),
    move: os.nodes.move.handler(() => {
      throw demoUnsupported("Move node");
    }),
    updateMetadata: os.nodes.updateMetadata.handler(() => {
      throw demoUnsupported("Update node metadata");
    }),
    getReviewer: os.nodes.getReviewer.handler(async () => ({
      person: null,
      team: null,
      by: null,
      from: null,
      content: null,
      canChange: false,
      canTake: false,
    })),
    setReviewer: os.nodes.setReviewer.handler(() => {
      throw demoUnsupported("Set a reviewer");
    }),
    updateSettings: os.nodes.updateSettings.handler(() => {
      throw demoUnsupported("Update node settings");
    }),
    // Readable in demo mode, unlike its write sibling: the dialog calls this on
    // every open, and a throw here would turn "this node has no custom prompts"
    // into an error toast on a workspace that is meant to be browsable.
    getAgentPrompts: os.nodes.getAgentPrompts.handler(({ input }) => ({
      nodeId: input.nodeId,
      agentPrompts: demoNodeAgentPrompts(input.nodeId),
    })),
    updateAgentPrompts: os.nodes.updateAgentPrompts.handler(() => {
      throw demoUnsupported("Update node agent prompts");
    }),
    updateContent: os.nodes.updateContent.handler(() => {
      throw demoUnsupported("Update node content");
    }),
    readLines: os.nodes.readLines.handler(({ input }) =>
      demoReadNodeLines(input.nodeId, input.startLine, input.endLine),
    ),
    purge: os.nodes.purge.handler(() => {
      throw demoUnsupported("Permanently delete node");
    }),
    updateVisibility: os.nodes.updateVisibility.handler(() => {
      throw demoUnsupported("Node visibility");
    }),
    toggleFavorite: os.nodes.toggleFavorite.handler(() => {
      throw demoUnsupported("Toggle favorite");
    }),
    // Demo mode has no persisted state to favorite against — an empty list is
    // truthful (matches `listArchived`'s demo handler above), not an error.
    listFavorites: os.nodes.listFavorites.handler(() => []),
    // Demo mode persists nothing, so nobody is subscribed to anything: `none`
    // is the truthful state, and subscribing is unsupported like favoriting.
    subscription: {
      get: os.nodes.subscription.get.handler(({ input }) => ({
        nodeId: input.nodeId,
        state: "none" as const,
        source: null,
        via: null,
      })),
      set: os.nodes.subscription.set.handler(() => {
        throw demoUnsupported("Node subscriptions");
      }),
    },
    principals: {
      // The demo dataset has no grants — an empty list is truthful, and it
      // lets the Permissions dialog render read-only in demo mode.
      list: os.nodes.principals.list.handler(() => []),
      add: os.nodes.principals.add.handler(() => {
        throw demoUnsupported("Node permissions");
      }),
      remove: os.nodes.principals.remove.handler(() => {
        throw demoUnsupported("Node permissions");
      }),
    },
    share: {
      // The demo dataset is stateless — nothing is ever shared, and there is no
      // db to persist a share against. `get` returns null (truthful: unshared);
      // the mutations are refused just like the other demo writes above.
      //
      // `list` returns `[]` for the same reason `get` returns null, and it is
      // truthful rather than an error: the `/shared` audit screen and the
      // sidebar's "Shared" filter then render their reassuring "nothing is
      // publicly shared" state, which is the correct answer for this dataset.
      list: os.nodes.share.list.handler(() => []),
      get: os.nodes.share.get.handler(() => null),
      set: os.nodes.share.set.handler(() => {
        throw demoUnsupported("Node sharing");
      }),
      disable: os.nodes.share.disable.handler(() => {
        throw demoUnsupported("Node sharing");
      }),
    },
    icon: {
      // The demo dataset is stateless — no db to write an attachment
      // registry row against, so uploads are refused like the other demo
      // writes above.
      createUploadUrl: os.nodes.icon.createUploadUrl.handler(() => {
        throw demoUnsupported("Node icon upload");
      }),
      confirm: os.nodes.icon.confirm.handler(() => {
        throw demoUnsupported("Node icon upload");
      }),
    },
  },
  auditEvents: {
    list: os.auditEvents.list.handler(() => demoListAuditEvents()),
    create: os.auditEvents.create.handler(({ input }) => demoCreateAuditEvent(input)),
  },
  activity: {
    listForRecordPaged: os.activity.listForRecordPaged.handler(async ({ input }) => {
      const [changeRequests, records, auditEvents] = await Promise.all([
        demoListChangeRequests(),
        demoListRecords(),
        demoListAuditEvents(),
      ]);
      const all = buildActivityItemsFromVOs(changeRequests, records, auditEvents).filter((item) => {
        if (item.kind === "audit") return item.auditEvent.recordId === input.recordId;
        if (item.kind !== "operation") return false;
        const operation = item.changeRequest.operations.find((op) => op.id === item.operationId);
        return (
          operation?.targetRecordId === input.recordId ||
          operation?.sourceRecordId === input.recordId ||
          operation?.mergedRecordId === input.recordId
        );
      });
      const offset = getDemoActivityOffset(input.cursor);
      const items = all.slice(offset, offset + input.limit);
      const nextOffset = offset + items.length;
      return {
        items,
        nextCursor: nextOffset < all.length ? `${DEMO_ACTIVITY_CURSOR_PREFIX}${nextOffset}` : null,
      };
    }),
    listPaged: os.activity.listPaged.handler(async ({ input }) => {
      const [changeRequests, records, auditEvents] = await Promise.all([
        demoListChangeRequests(),
        demoListRecords(),
        demoListAuditEvents(),
      ]);
      const all = buildActivityItemsFromVOs(changeRequests, records, auditEvents).filter((item) =>
        matchesActivityFilters(item, input),
      );
      const limit = input?.limit ?? 50;
      const offset = getDemoActivityOffset(input?.cursor);
      const items = all.slice(offset, offset + limit);
      const nextOffset = offset + items.length;
      return {
        items,
        nextCursor: nextOffset < all.length ? `${DEMO_ACTIVITY_CURSOR_PREFIX}${nextOffset}` : null,
      };
    }),
    // Raw, unpaginated per-node stream — same demo dataset, filtered to items
    // whose owning change request (direct or via `operation`'s CR) or audit
    // event targets this node's Base, mirroring the real `listNodeActivity`.
    listForNode: os.activity.listForNode.handler(async ({ input }) => {
      const [changeRequests, records, auditEvents] = await Promise.all([
        demoListChangeRequests(),
        demoListRecords(),
        demoListAuditEvents(),
      ]);
      const base = demoListBases().find((candidate) => candidate.nodeId === input.nodeId);
      const all = buildActivityItemsFromVOs(changeRequests, records, auditEvents).filter((item) => {
        if (item.kind === "change_request" || item.kind === "operation") {
          return item.changeRequest.nodeId === input.nodeId;
        }
        if (item.kind === "audit") {
          return Boolean(base) && item.auditEvent.baseId === base?.id;
        }
        return false;
      });
      return all.slice(0, input.limit ?? 50);
    }),
    // Record-scoped mirror of `listForNode` above, using the same demo
    // dataset — filtered to operations whose target/source/merged record is
    // this recordId, or audit events whose own `recordId` matches.
    listForRecord: os.activity.listForRecord.handler(async ({ input }) => {
      const [changeRequests, records, auditEvents] = await Promise.all([
        demoListChangeRequests(),
        demoListRecords(),
        demoListAuditEvents(),
      ]);
      const all = buildActivityItemsFromVOs(changeRequests, records, auditEvents).filter((item) => {
        if (item.kind === "operation") {
          const operation = item.changeRequest.operations.find((op) => op.id === item.operationId);
          return (
            operation?.targetRecordId === input.recordId ||
            operation?.sourceRecordId === input.recordId ||
            operation?.mergedRecordId === input.recordId
          );
        }
        if (item.kind === "audit") {
          return item.auditEvent.recordId === input.recordId;
        }
        return false;
      });
      return all.slice(0, input.limit ?? 50);
    }),
  },
  comments: {
    list: os.comments.list.handler(({ input }) => demoListComments(input)),
    /**
     * Demo mode dispatches agent mentions for real — against the scripted demo
     * agent. That is the whole point of `demo-agent.ts` existing: a mention in
     * the demo starts a watchable session instead of showing a chip that does
     * nothing, which is the exact failure this feature was written to end.
     *
     * The prompt is NOT awaited here, same as the real router and the demo
     * `sessions.prompt` handler: the script parks on its permission card until
     * a human answers it.
     */
    create: os.comments.create.handler(({ input }) =>
      demoCreateComment(input, (mention) => {
        if (mention.type !== "agent") return {};
        try {
          const session = createDemoAgentSession(mention.targetId);
          promptDemoAgentSession(session.id, input.body);
          return {
            label: session.agentName,
            dispatchStatus: "linked" as const,
            sessionId: session.id,
          };
        } catch (error) {
          return {
            dispatchStatus: "failed" as const,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    ),
    update: os.comments.update.handler(({ input }) =>
      demoPatchComment(input.commentId, { body: input.body, editedAt: new Date().toISOString() }),
    ),
    delete: os.comments.delete.handler(({ input }) => ({ commentId: input.commentId })),
    resolve: os.comments.resolve.handler(({ input }) =>
      demoPatchComment(input.commentId, { resolvedAt: new Date().toISOString() }),
    ),
    reopen: os.comments.reopen.handler(({ input }) =>
      demoPatchComment(input.commentId, { resolvedAt: null, resolvedBy: null }),
    ),
    count: os.comments.count.handler(({ input }) => demoCountComments(input)),
    mentionable: os.comments.mentionable.handler(() => []),
    /**
     * Same shape as the real Mentions tab, computed from the demo dataset:
     * comments that `@`-mention the demo visitor. Read state is in-memory
     * (see `demoListMentionInbox`), so clicking a row clears its badge for
     * the rest of the browsing session — the tab behaves, rather than being
     * a dead surface in the demo.
     */
    listMentions: os.comments.listMentions.handler(({ input }) => {
      const inbox = demoListMentionInbox(input);
      return {
        items: inbox.page.map((comment) => ({
          commentId: comment.id,
          subjectType: comment.subjectType,
          subjectId: comment.subjectId,
          body: comment.body,
          authorId: comment.authorId,
          author: comment.author ?? null,
          createdAt: comment.createdAt,
          unread: inbox.isUnread(comment.id),
          href: demoCommentHref(comment),
          place: null,
        })),
        total: inbox.all.length,
        unreadCount: inbox.unreadCount,
      };
    }),
    listDiscussions: os.comments.listDiscussions.handler(({ input }) => demoListDiscussions(input)),
    markMentionsRead: os.comments.markMentionsRead.handler(({ input }) =>
      demoMarkMentionsRead(input.commentId),
    ),
  },
  agent: {
    listTasks: os.agent.listTasks.handler(() => demoListAgentTasks()),
  },
  live: {
    subscribe: os.live.subscribe.handler(async function* ({ signal }) {
      if (shouldEmitDemoLiveEvent()) {
        yield undefined as never;
      }
      yield* subscribeDemoLiveEvents(signal);
    }),
  },
  bases: {
    list: os.bases.list.handler(({ input }) => {
      if (input.status === "archived") return [];
      const bases = demoListBases();
      // Same projection as the real `listBases({ fields: "links" })`.
      return input.fields === "links"
        ? bases.map((base) => ({
            ...base,
            fields: base.fields.filter(
              (field) => field.type === "relation" || field.type === "lookup",
            ),
          }))
        : bases;
    }),
    get: os.bases.get.handler(({ input }) => {
      // Same id / nodeId / slug addressing as the real `getBase`: the dashboard
      // asks for the open Base by whatever its route carries.
      const base = demoListBases().find(
        (candidate) =>
          candidate.id === input.baseId ||
          candidate.nodeId === input.baseId ||
          candidate.slug === input.baseId,
      );
      if (!base) {
        throw new ORPCError("NOT_FOUND", { message: `Base not found: ${input.baseId}` });
      }
      return base;
    }),
    create: os.bases.create.handler(() => {
      throw demoUnsupported("Create Base");
    }),
    createChangeRequest: os.bases.createChangeRequest.handler(({ input }) => {
      const { baseId, ...rest } = input;
      // Demo mode doesn't implement a real merge engine, so `autoMerge` is a
      // no-op here — every demo record create stays review-first (matches how
      // `bases.create`'s demo handler above never reaches the materialized
      // branch either).
      return { ...demoCreateChangeRequest(baseId, rest), materialized: false as const };
    }),
    createBulkChangeRequest: os.bases.createBulkChangeRequest.handler(() => {
      throw demoUnsupported("Bulk record change request");
    }),
    createBulkUpdateChangeRequest: os.bases.createBulkUpdateChangeRequest.handler(() => {
      throw demoUnsupported("Bulk record update change request");
    }),
    createField: os.bases.createField.handler(() => {
      throw demoUnsupported("Create Base field");
    }),
    listViews: os.bases.listViews.handler(({ input }) =>
      input.status === "archived" ? [] : demoListViews(input.baseId),
    ),
    listRecordLayouts: os.bases.listRecordLayouts.handler(() => []),
    getRecordLayout: os.bases.getRecordLayout.handler(() => null),
    createRecordLayoutChangeRequest: os.bases.createRecordLayoutChangeRequest.handler(() => {
      throw demoUnsupported("Create record layout");
    }),
    updateRecordLayoutChangeRequest: os.bases.updateRecordLayoutChangeRequest.handler(() => {
      throw demoUnsupported("Update record layout");
    }),
    deleteRecordLayoutChangeRequest: os.bases.deleteRecordLayoutChangeRequest.handler(() => {
      throw demoUnsupported("Delete record layout");
    }),
    restoreRecordLayoutChangeRequest: os.bases.restoreRecordLayoutChangeRequest.handler(() => {
      throw demoUnsupported("Restore record layout");
    }),
    fieldChangeRequest: os.bases.fieldChangeRequest.handler(({ input }) => {
      throw demoUnsupported(`${operationLabel(input.operation)} Field change request`);
    }),
    previewFieldConversion: os.bases.previewFieldConversion.handler(() => {
      throw demoUnsupported("Preview Field conversion");
    }),
    lifecycleChangeRequest: os.bases.lifecycleChangeRequest.handler(({ input }) => {
      throw demoUnsupported(`${operationLabel(input.operation)} Base change request`);
    }),
    listDeletedFields: os.bases.listDeletedFields.handler(() => []),
    // Readable, like `nodes.getAgentPrompts`: opening a skill cell asks for it.
    getFieldAgentPrompts: os.bases.getFieldAgentPrompts.handler(({ input }) => ({
      fieldId: input.fieldId,
      agentPrompts: null,
    })),
    updateFieldAgentPrompts: os.bases.updateFieldAgentPrompts.handler(() => {
      throw demoUnsupported("Update field agent prompts");
    }),
  },
  fileTrees: {
    previewConfig: os.fileTrees.previewConfig.handler(() => ({
      provider: "builtin" as const,
      status: "ready" as const,
      credentialSource: "none" as const,
      credentialConfigured: false,
      maxFileSizeBytes: 50 * 1024 * 1024,
      sessionTtlMinutes: 60,
      vaultEncryptionConfigured: null,
    })),
    preparePreview: os.fileTrees.preparePreview.handler(() => ({
      state: "builtin" as const,
      provider: "builtin" as const,
    })),
    create: os.fileTrees.create.handler(({ input }) => {
      throw demoUnsupported(`Create ${fileTreeLabel(input.type)}`);
    }),
    listFiles: os.fileTrees.listFiles.handler(
      ({ input }) => demoGetFileTree(input.nodeId, input.type).files,
    ),
    listEntries: os.fileTrees.listEntries.handler(({ input }) =>
      folderEntriesFromFiles(
        demoGetFileTree(input.nodeId, input.type).files,
        (input.folder ?? "").replace(/\/+$/, ""),
      ),
    ),
    readFile: os.fileTrees.readFile.handler(({ input }) =>
      demoReadFileTreeFile(input.nodeId, input.filePath, input.type),
    ),
    createChangeRequest: os.fileTrees.createChangeRequest.handler(({ input }) => {
      throw demoUnsupported(`${fileTreeLabel(input.type)} change request`);
    }),
  },
  airapps: {
    previewStart: os.airapps.previewStart.handler(() => {
      throw demoUnsupported("Runtime preview");
    }),
    previewState: os.airapps.previewState.handler(() => ({
      status: "stopped" as const,
      engine: null,
      previewUrl: null,
      logs: [],
      error: null,
      exitCode: null,
    })),
    previewStop: os.airapps.previewStop.handler(() => {
      throw demoUnsupported("Runtime preview");
    }),
    // Server-side process execution has no meaningful demo equivalent (no
    // filesystem/process to spawn against in the stateless demo dataset).
    runLocal: os.airapps.runLocal.handler(() => {
      throw demoUnsupported("Local execution");
    }),
    stopLocal: os.airapps.stopLocal.handler(() => {
      throw demoUnsupported("Local execution");
    }),
    siteState: os.airapps.siteState.handler(() => {
      throw demoUnsupported("Website publishing");
    }),
    siteEnvironment: os.airapps.siteEnvironment.handler(() => ({
      available: false,
      sources: [],
      bindings: [],
    })),
    siteSaveEnvironment: os.airapps.siteSaveEnvironment.handler(() => {
      throw demoUnsupported("Website Vault bindings");
    }),
    siteReleases: os.airapps.siteReleases.handler(() => ({
      available: false,
      versions: [],
      history: [],
      status: "idle" as const,
      lastError: null,
    })),
    siteLogs: os.airapps.siteLogs.handler(({ input }) => ({
      available: false,
      version: input.version,
      from: new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString(),
      to: new Date().toISOString(),
      entries: [],
      truncated: false,
    })),
    siteRollback: os.airapps.siteRollback.handler(() => {
      throw demoUnsupported("Website rollback");
    }),
    siteAddress: os.airapps.siteAddress.handler(() => ({
      available: false,
      suffix: null,
      slug: null,
      address: null,
      generatedAddress: null,
    })),
    siteCheckAddress: os.airapps.siteCheckAddress.handler(() => {
      throw demoUnsupported("Short website addresses");
    }),
    siteSetAddress: os.airapps.siteSetAddress.handler(() => {
      throw demoUnsupported("Short website addresses");
    }),
    siteClearAddress: os.airapps.siteClearAddress.handler(() => {
      throw demoUnsupported("Short website addresses");
    }),
    siteDomains: os.airapps.siteDomains.handler(() => ({
      available: false,
      cnameTarget: null,
      bindings: [],
      primaryHostname: null,
      primarySupported: false,
    })),
    siteBindDomain: os.airapps.siteBindDomain.handler(() => {
      throw demoUnsupported("Custom website domains");
    }),
    siteUnbindDomain: os.airapps.siteUnbindDomain.handler(() => {
      throw demoUnsupported("Custom website domains");
    }),
    siteSetPrimaryDomain: os.airapps.siteSetPrimaryDomain.handler(() => {
      throw demoUnsupported("Custom website domains");
    }),
    siteDeployPreview: os.airapps.siteDeployPreview.handler(() => {
      throw demoUnsupported("Website publishing");
    }),
    siteGoLive: os.airapps.siteGoLive.handler(() => {
      throw demoUnsupported("Website publishing");
    }),
    siteRepublish: os.airapps.siteRepublish.handler(() => {
      throw demoUnsupported("Website publishing");
    }),
    siteUnpublish: os.airapps.siteUnpublish.handler(() => {
      throw demoUnsupported("Website publishing");
    }),
  },
  workflows: {
    start: os.workflows.start.handler(({ input }) => startWorkflowRun(demoWorkflowDeps(), input)),
    get: os.workflows.get.handler(({ input }) => getWorkflowRun(demoWorkflowDeps(), input.runId)),
    list: os.workflows.list.handler(({ input }) => listWorkflowRuns(demoWorkflowDeps(), input)),
    waiting: os.workflows.waiting.handler(({ input }) =>
      listWaitingWorkflowRuns(demoWorkflowDeps(), input),
    ),
    resume: os.workflows.resume.handler(({ input }) =>
      resumeWorkflowRun(demoWorkflowDeps(), input),
    ),
    decide: os.workflows.decide.handler(({ input }) =>
      decideWorkflowRun(demoWorkflowDeps(), input),
    ),
    cancel: os.workflows.cancel.handler(({ input }) =>
      cancelWorkflowRun(demoWorkflowDeps(), input),
    ),
    retry: os.workflows.retry.handler(({ input }) => retryWorkflowRun(demoWorkflowDeps(), input)),
    cancelQueued: os.workflows.cancelQueued.handler(({ input }) =>
      cancelQueuedWorkflowRuns(demoWorkflowDeps(), input),
    ),
    resumeElapsed: os.workflows.resumeElapsed.handler(() =>
      resumeElapsedWorkflowRuns(demoWorkflowDeps()),
    ),
  },
  schedules: {
    list: os.schedules.list.handler(() => ({ items: demoListSchedules() })),
    create: os.schedules.create.handler(() => {
      throw demoUnsupported("Create a schedule");
    }),
    update: os.schedules.update.handler(() => {
      throw demoUnsupported("Change a schedule");
    }),
    pause: os.schedules.pause.handler(() => {
      throw demoUnsupported("Pause a schedule");
    }),
    resume: os.schedules.resume.handler(() => {
      throw demoUnsupported("Resume a schedule");
    }),
  },
  files: {
    create: os.files.create.handler(() => {
      throw demoUnsupported("Create File");
    }),
    // The demo dataset has no write history, so no File node has an earlier
    // version to list.
    listVersions: os.files.listVersions.handler(({ input }) => ({
      nodeId: input.nodeId,
      versions: [],
    })),
  },
  docs: {
    create: os.docs.create.handler(() => {
      throw demoUnsupported("Create Doc");
    }),
    // The Doc body is already fully in memory on the demo dataset (same as
    // `nodes.get` relies on), so — unlike `assets.readTextLines` below, which
    // needs real per-asset storage the demo dataset doesn't have —
    // `readLines` gets a real, working demo implementation.
    // `updateBody` / `createChangeRequest` are gone: both write paths (Doc's,
    // and now whiteboard/workflow/html's too) unified into `nodes.updateContent`
    // above.
  },
  forms: {
    // A seeded demo Form renders its agent-authored page (read from the demo
    // scenario). Config edits still require a persistent instance; a submit is
    // acknowledged with a synthetic pending id so the review flow reads
    // correctly, but nothing is stored. (A real submit is permission-aware and
    // usually merges on the spot; the stateless demo can only fake the queued
    // half.)
    // Reading which forms write into a Base is provenance, not a write — and the
    // surface that asks is a safety panel on the Base, so it gets a real demo
    // implementation off the seeded scenario rather than an error block.
    list: os.forms.list.handler(({ input }) => demoListForms(input)),
    getByNode: os.forms.getByNode.handler(({ input }) => {
      const form = demoGetForm(input.nodeId);
      if (!form) {
        throw new ORPCError("NOT_FOUND", { message: `Form not found: ${input.nodeId}` });
      }
      return form;
    }),
    options: os.forms.options.handler(() => {
      throw demoUnsupported("Form field options");
    }),
    create: os.forms.create.handler(() => {
      throw demoUnsupported("Create form");
    }),
    update: os.forms.update.handler(() => {
      throw demoUnsupported("Update form");
    }),
    submit: os.forms.submit.handler(() => demoSubmitForm()),
  },
  assets: {
    createUploadUrl: os.assets.createUploadUrl.handler(() => {
      throw demoUnsupported("Upload asset");
    }),
    confirm: os.assets.confirm.handler(() => {
      throw demoUnsupported("Upload asset");
    }),
    createMultipartUpload: os.assets.createMultipartUpload.handler(() => {
      throw demoUnsupported("Upload asset");
    }),
    signMultipartParts: os.assets.signMultipartParts.handler(() => {
      throw demoUnsupported("Upload asset");
    }),
    completeMultipartUpload: os.assets.completeMultipartUpload.handler(() => {
      throw demoUnsupported("Upload asset");
    }),
    abortMultipartUpload: os.assets.abortMultipartUpload.handler(() => {
      throw demoUnsupported("Upload asset");
    }),
    list: os.assets.list.handler(({ input }) => demoListAssets(input)),
    get: os.assets.get.handler(({ input }) => demoGetAsset(input.assetId)),
    updateMetadata: os.assets.updateMetadata.handler(() => {
      throw demoUnsupported("Update asset metadata");
    }),
    delete: os.assets.delete.handler(() => {
      throw demoUnsupported("Delete asset");
    }),
    download: os.assets.download.handler(() => {
      throw demoUnsupported("Download asset");
    }),
    // Drive Grep Retrieval needs real per-asset object storage (text slots,
    // the grep cache) that the stateless in-memory demo dataset doesn't
    // back — same "no real storage" boundary as uploads/updates/deletes above.
    putText: os.assets.putText.handler(() => {
      throw demoUnsupported("Write asset text");
    }),
    createTextUploadUrl: os.assets.createTextUploadUrl.handler(() => {
      throw demoUnsupported("Write asset text");
    }),
    readTextLines: os.assets.readTextLines.handler(() => {
      throw demoUnsupported("Read asset text lines");
    }),
    // editContent needs a real Drive/Skill mount + the filetree ChangeRequest
    // pipeline — same "no real storage" boundary as the rest of this slice.
    editContent: os.assets.editContent.handler(() => {
      throw demoUnsupported("Edit asset content");
    }),
  },
  spaceInstructions: {
    get: os.spaceInstructions.get.handler(() => ({
      spaceId: getContextSpaceId(),
      body: "",
      version: 0,
      updatedAt: null,
    })),
    update: os.spaceInstructions.update.handler(() => {
      throw demoUnsupported("Update space instructions");
    }),
  },
  tasks: {
    list: os.tasks.list.handler(({ input }) => ({
      items: [],
      total: 0,
      page: input.page,
      pageSize: input.pageSize,
    })),
    get: os.tasks.get.handler(({ input }) => {
      throw new ORPCError("NOT_FOUND", { message: `Task not found: ${input.taskId}` });
    }),
    create: os.tasks.create.handler(() => {
      throw demoUnsupported("Ask somebody to do something");
    }),
    update: os.tasks.update.handler(() => {
      throw demoUnsupported("Change a task");
    }),
    claim: os.tasks.claim.handler(() => {
      throw demoUnsupported("Take a task");
    }),
    approve: os.tasks.approve.handler(() => {
      throw demoUnsupported("Say yes to a draft");
    }),
  },
  personalTasks: {
    list: os.personalTasks.list.handler(({ input }) => ({
      items: [],
      total: 0,
      page: input.page,
      pageSize: input.pageSize,
    })),
    create: os.personalTasks.create.handler(() => {
      throw demoUnsupported("Write down a personal task");
    }),
    update: os.personalTasks.update.handler(() => {
      throw demoUnsupported("Change a personal task");
    }),
    remove: os.personalTasks.remove.handler(() => {
      throw demoUnsupported("Delete a personal task");
    }),
  },
  waiting: {
    list: os.waiting.list.handler(({ input }) => listDemoWaiting(demoListChangeRequests(), input)),
  },
  // Like instructions: the stateless demo has no welcome page and refuses to
  // pretend it saved one, so Home falls back to its built-in getting started.
  spaceWelcome: {
    get: os.spaceWelcome.get.handler(() => ({
      spaceId: getContextSpaceId(),
      nodeId: null,
      version: 0,
      updatedAt: null,
    })),
    update: os.spaceWelcome.update.handler(() => {
      throw demoUnsupported("Choose a welcome page");
    }),
  },
  // The stateless demo has no per-person storage: everyone sees the whole
  // space and nothing remembers a folder.
  folderFocus: {
    get: os.folderFocus.get.handler(() => ({
      focusFolder: null,
      chosen: false,
      defaultFolder: null,
      mine: { pinned: [], active: [], recent: [] },
    })),
    set: os.folderFocus.set.handler(() => ({
      focusFolder: null,
      chosen: false,
      defaultFolder: null,
      mine: { pinned: [], active: [], recent: [] },
    })),
    setDefault: os.folderFocus.setDefault.handler(() => {
      throw demoUnsupported("Choose the folder new members open in");
    }),
    // Nothing enters folder mode in the demo; an empty answer keeps a stray
    // call harmless.
    subtree: os.folderFocus.subtree.handler(() => ({ nodeIds: [], truncated: false })),
  },
  vault: {
    get: os.vault.get.handler(() => ({
      ownerId: "demo-user",
      items: [],
      updatedAt: null,
    })),
    update: os.vault.update.handler(() => {
      throw demoUnsupported("Update Vault");
    }),
    updatePreviewFileCredential: os.vault.updatePreviewFileCredential.handler(() => {
      throw demoUnsupported("Update PreviewFile credential");
    }),
    clear: os.vault.clear.handler(() => {
      throw demoUnsupported("Clear Vault");
    }),
  },
  agents: {
    // No real agent can run in the demo, and the scripted one waits for a click
    // in the page, so over the API there is nobody to ask.
    list: os.agents.list.handler(() => ({ items: [] })),
    ask: os.agents.ask.handler(() => {
      throw demoUnsupported("Ask an agent");
    }),
    getAnswer: os.agents.getAnswer.handler(() => {
      throw demoUnsupported("Read an agent's answer");
    }),
    stop: os.agents.stop.handler(() => {
      throw demoUnsupported("Stop an agent");
    }),
    routerEnrollment: {
      grants: os.agents.routerEnrollment.grants.handler(() => []),
      mint: os.agents.routerEnrollment.mint.handler(() => {
        throw demoUnsupported("Router pairing");
      }),
      status: os.agents.routerEnrollment.status.handler(() => {
        throw demoUnsupported("Router pairing");
      }),
      complete: os.agents.routerEnrollment.complete.handler(() => {
        throw demoUnsupported("Router pairing");
      }),
      cancel: os.agents.routerEnrollment.cancel.handler(() => {
        throw demoUnsupported("Router pairing");
      }),
    },
    // Demo mode cannot spawn a process or hold a socket, so every REAL agent is
    // still explicitly unavailable — the demo keeps telling the truth about
    // what a local install adds. What it no longer does is refuse everything:
    // the scripted demo agent (see `logic/demo-agent.ts`) is appended below so
    // Ask Agent is a working button here rather than a permanently greyed one.
    catalog: os.agents.catalog.handler(() => [
      {
        slug: "claude-acp",
        name: "Claude Code",
        description: "Anthropic's Claude, wrapped for ACP. Runs on this machine.",
        transport: "local-subprocess" as const,
        version: null,
        available: false,
        comingSoon: false,
        unavailableReason: "Connecting to agents is disabled in the demo.",
      },
      {
        slug: "codex-acp",
        name: "Codex CLI",
        description: "OpenAI's Codex CLI, wrapped for ACP. Runs on this machine.",
        transport: "local-subprocess" as const,
        version: null,
        available: false,
        comingSoon: false,
        unavailableReason: "Connecting to agents is disabled in the demo.",
      },
      {
        slug: "buda",
        name: "Buda AI Agent",
        description: "A hosted Buda agent. Runs in Buda's cloud — nothing is installed locally.",
        transport: "remote-websocket" as const,
        version: null,
        available: false,
        unavailableReason: "Connecting to agents is disabled in the demo.",
      },
      demoAgentCatalogEntry(getContextDemoLocale()),
    ]),
    computers: {
      list: os.agents.computers.list.handler(() => ({
        enabled: false,
        connectCommand: null,
        computers: [],
      })),
      addAgent: os.agents.computers.addAgent.handler(() => {
        throw demoUnsupported("Connect a computer");
      }),
      rename: os.agents.computers.rename.handler(() => {
        throw demoUnsupported("Connect a computer");
      }),
      disconnect: os.agents.computers.disconnect.handler(() => {
        throw demoUnsupported("Connect a computer");
      }),
    },
    connections: {
      connectBuda: os.agents.connections.connectBuda.handler(() => {
        throw demoUnsupported("Connect Buda");
      }),
      detail: os.agents.connections.detail.handler(() => {
        throw demoUnsupported("View a saved agent connection");
      }),
      rename: os.agents.connections.rename.handler(() => {
        throw demoUnsupported("Rename an agent");
      }),
      list: os.agents.connections.list.handler(() => {
        const sessions = listDemoAgentSessions();
        const latest = sessions[0];
        if (!latest) return [];
        return [
          {
            slug: DEMO_AGENT_SLUG,
            agentName: latest.agentName,
            transport: "local-subprocess" as const,
            sessionCount: sessions.length,
            latest,
            connected: true,
            ownedByCurrentUser: true,
          },
        ];
      }),
    },
    disconnect: os.agents.disconnect.handler(() => {
      throw demoUnsupported("Disconnect an agent");
    }),
    deleteHistory: os.agents.deleteHistory.handler(() => {
      throw demoUnsupported("Delete agent conversation history");
    }),
    sessions: {
      list: os.agents.sessions.list.handler(() => listDemoAgentSessions()),
      observation: os.agents.sessions.observation.handler(({ input }) =>
        getDemoAgentSessionObservation(input.sessionId),
      ),
      listPaged: os.agents.sessions.listPaged.handler(({ input }) =>
        paginateAgentSessions(listDemoAgentSessions(), input),
      ),
      create: os.agents.sessions.create.handler(({ input }) => {
        try {
          return createDemoAgentSession(input.slug);
        } catch (error) {
          throw new ORPCError("BAD_REQUEST", {
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
      // Deliberately NOT awaited: the script parks on its permission card until
      // a human answers, so awaiting the turn here would hold this HTTP
      // response open indefinitely. Same contract as the real router — "prompt
      // accepted", not "turn finished".
      prompt: os.agents.sessions.prompt.handler(async ({ input }) => {
        try {
          // Load fixture-backed context only for this demo read. Keeping it out
          // of demo-agent's import graph avoids a cycle through demo/dataset.
          const contextResources = input.contextReferences?.length
            ? (
                await import("./domains/agents/logic/demo-agent-context")
              ).resolveDemoAgentContextResources(input.contextReferences)
            : undefined;
          promptDemoAgentSession(
            input.sessionId,
            input.text,
            input.attachments,
            input.presentation,
            contextResources,
            input.resourceContext,
          );
          return { accepted: true, sessionId: input.sessionId };
        } catch (error) {
          throw new ORPCError("BAD_REQUEST", {
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
      cancel: os.agents.sessions.cancel.handler(({ input }) => {
        cancelDemoAgentSession(input.sessionId);
        return { ok: true };
      }),
      respondToPermission: os.agents.sessions.respondToPermission.handler(({ input }) => {
        try {
          respondToDemoAgentPermission(input.sessionId, input.requestId, input.optionId);
          return { ok: true };
        } catch (error) {
          throw new ORPCError("BAD_REQUEST", {
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
      // The scripted demo agent never advertises a `modelOption`, so the UI
      respondToInput: os.agents.sessions.respondToInput.handler(() => {
        throw demoUnsupported("Answer an agent question");
      }),
      resolveResource: os.agents.sessions.resolveResource.handler(() => {
        throw demoUnsupported("Open an agent resource");
      }),
      snapshot: os.agents.sessions.snapshot.handler(() => {
        throw demoUnsupported("Read an agent workspace snapshot");
      }),
      // The scripted demo agent never advertises a `modelOption`, so the UI
      // never renders a picker to call this from — unreachable in practice.
      setConfigOption: os.agents.sessions.setConfigOption.handler(() => {
        throw demoUnsupported("Change agent model");
      }),
      close: os.agents.sessions.close.handler(({ input }) => {
        closeDemoAgentSession(input.sessionId);
        return { ok: true };
      }),
      rename: os.agents.sessions.rename.handler(({ input }) => {
        try {
          return renameDemoAgentSession(input.sessionId, input.title);
        } catch (error) {
          throw new ORPCError("BAD_REQUEST", {
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
      subscribe: os.agents.sessions.subscribe.handler(async function* ({ input, signal }) {
        yield* subscribeDemoAgentSession(input.sessionId, input.afterSeq, signal);
      }),
    },
  },
  webhooks: {
    list: os.webhooks.list.handler(() => []),
    get: os.webhooks.get.handler(() => {
      throw demoUnsupported("Open webhook rule");
    }),
    create: os.webhooks.create.handler(() => {
      throw demoUnsupported("Create webhook rule");
    }),
    update: os.webhooks.update.handler(() => {
      throw demoUnsupported("Update webhook rule");
    }),
    delete: os.webhooks.delete.handler(() => {
      throw demoUnsupported("Delete webhook rule");
    }),
    deliveries: os.webhooks.deliveries.handler(() => []),
    testFire: os.webhooks.testFire.handler(() => {
      throw demoUnsupported("Test-fire webhook rule");
    }),
  },
  // Dump domain needs real per-space DB rows and object storage the stateless
  // in-memory demo dataset doesn't have — unsupported in demo mode.
  dump: {
    exportSnapshot: os.dump.exportSnapshot.handler(() => {
      throw demoUnsupported("Export space snapshot");
    }),
    exportAssetAttachment: os.dump.exportAssetAttachment.handler(() => {
      throw demoUnsupported("Copy space asset attachment for backup");
    }),
    exportTables: os.dump.exportTables.handler(() => {
      throw demoUnsupported("Export space");
    }),
    exportAttachment: os.dump.exportAttachment.handler(() => {
      throw demoUnsupported("Export space");
    }),
    exportAssetText: os.dump.exportAssetText.handler(() => {
      throw demoUnsupported("Export space");
    }),
    exportDocBodies: os.dump.exportDocBodies.handler(() => {
      throw demoUnsupported("Export space");
    }),
    importBegin: os.dump.importBegin.handler(() => {
      throw demoUnsupported("Import space");
    }),
    importTables: os.dump.importTables.handler(() => {
      throw demoUnsupported("Import space");
    }),
    importCommit: os.dump.importCommit.handler(() => {
      throw demoUnsupported("Import space");
    }),
    importAbort: os.dump.importAbort.handler(() => {
      throw demoUnsupported("Import space");
    }),
  },
  // Install writes a real node tree, Bases and change requests, and fetches from
  // GitHub to do it — neither the writes nor the outbound request has anywhere to
  // land in the stateless in-memory demo dataset.
  install: {
    planFromGithub: os.install.planFromGithub.handler(() => {
      throw demoUnsupported("Install from GitHub");
    }),
    fromGithub: os.install.fromGithub.handler(() => {
      throw demoUnsupported("Install from GitHub");
    }),
    // Refused for the same reason as the non-streaming route — but it has to be
    // declared, because the contract is what the router is checked against: an
    // unimplemented route is a type error, and a missing one in demo mode would
    // be a runtime 404 rather than the honest "not available here" message.
    fromGithubStream: os.install.fromGithubStream.handler(() => {
      throw demoUnsupported("Install from GitHub");
    }),
  },
  // The catalog IS servable in demo mode, and deliberately is: it lists public
  // repositories and says nothing about a workspace, so the demo can show the
  // Template Center for real instead of an error card. Installing still is not
  // — that would need somewhere to install into.
  templates: {
    list: os.templates.list.handler(async ({ input }) => listTemplates(input)),
  },
  // The manual is static text about how Busabase works, not workspace data, so
  // demo mode serves the real thing rather than a stub — an agent exploring a
  // demo should be reading the same rules it will be held to on a real space.
  guides: guidesRouter,
  changeRequests: {
    getReviewer: os.changeRequests.getReviewer.handler(async () => ({
      person: null,
      team: null,
      by: null,
      from: null,
      content: null,
      canChange: false,
      canTake: false,
    })),
    setReviewer: os.changeRequests.setReviewer.handler(() => {
      throw demoUnsupported("Ask for a review");
    }),
    createPreviewLink: os.changeRequests.createPreviewLink.handler(() => {
      throw demoUnsupported("Create Change Request preview link");
    }),
    list: os.changeRequests.list.handler(async ({ input }) => {
      const all = await demoListChangeRequests();
      const status = input?.status ?? [];
      const mine = input?.mine ?? false;
      // Nothing waits for a visitor of the demo.
      if (input?.waitingId) return { changeRequests: [], nextCursor: null };
      const changeRequests = all.filter((changeRequest) => {
        if (status.length > 0 && !status.includes(changeRequest.status)) {
          return false;
        }
        if (mine && changeRequest.submittedBy !== "local-editor") {
          return false;
        }
        if (input?.submittedBy && changeRequest.submittedBy !== input.submittedBy) {
          return false;
        }
        return demoChangeRequestAffectsNode(changeRequest, input?.affectsNodeId);
      });
      return { changeRequests, nextCursor: null };
    }),
    listPage: os.changeRequests.listPage.handler(async ({ input }) => {
      const all = await demoListChangeRequests();
      const status = input?.status ?? [];
      const mine = input?.mine ?? false;
      const matching = all.filter((changeRequest) => {
        if (status.length > 0 && !status.includes(changeRequest.status)) {
          return false;
        }
        if (input?.waitingId || (mine && changeRequest.submittedBy !== "local-editor")) {
          return false;
        }
        if (input?.submittedBy && changeRequest.submittedBy !== input.submittedBy) {
          return false;
        }
        return demoChangeRequestAffectsNode(changeRequest, input?.affectsNodeId);
      });
      const pageSize = input?.pageSize ?? 50;
      const total = matching.length;
      const totalPages = Math.ceil(total / pageSize);
      const page = totalPages === 0 ? 1 : Math.min(input?.page ?? 1, totalPages);
      const offset = (page - 1) * pageSize;
      return {
        changeRequests: matching.slice(offset, offset + pageSize),
        total,
        totalPages,
        page,
        pageSize,
      };
    }),
    inboxSnapshot: os.changeRequests.inboxSnapshot.handler(async ({ input }) => {
      const all = await demoListChangeRequests();
      const countBy = (predicate: (changeRequest: (typeof all)[number]) => boolean) =>
        all.filter(predicate).length;
      const isSubmitted = ({ submittedBy }: (typeof all)[number]) =>
        !input?.submittedBy || submittedBy === input.submittedBy;
      const countStatus = (...statuses: string[]) =>
        countBy((row) => isSubmitted(row) && statuses.includes(row.status));
      const status = input?.status ?? [];
      const mine = input?.mine ?? false;
      const matching = all.filter((changeRequest) => {
        if (input?.waitingId || !isSubmitted(changeRequest)) return false;
        if (status.length > 0 && !status.includes(changeRequest.status)) return false;
        // No node scoping here: the badges below are whole-space, so the page
        // must be too (see `inboxSnapshotInputSchema` in busabase-contract).
        return !mine || changeRequest.submittedBy === "local-editor";
      });
      const pageSize = input?.pageSize ?? 50;
      const total = matching.length;
      const totalPages = Math.ceil(total / pageSize);
      const page = totalPages === 0 ? 1 : Math.min(input?.page ?? 1, totalPages);
      const offset = (page - 1) * pageSize;
      return {
        counts: {
          review: countStatus("in_review"),
          changes: countStatus("changes_requested"),
          created: countBy((changeRequest) => changeRequest.submittedBy === "local-editor"),
          approved: countStatus("approved"),
          merged: countStatus("merged"),
          rejected: countStatus("rejected", "abandoned"),
        },
        changeRequests: matching.slice(offset, offset + pageSize),
        total,
        totalPages,
        page,
        pageSize,
      };
    }),
    reviewCount: os.changeRequests.reviewCount.handler(async () => ({
      review: (await demoListChangeRequests()).filter((row) => row.status === "in_review").length,
    })),
    counts: os.changeRequests.counts.handler(async () => {
      const all = await demoListChangeRequests();
      const countBy = (predicate: (changeRequest: (typeof all)[number]) => boolean) =>
        all.filter(predicate).length;
      return {
        review: countBy((changeRequest) => changeRequest.status === "in_review"),
        changes: countBy((changeRequest) => changeRequest.status === "changes_requested"),
        created: countBy((changeRequest) => changeRequest.submittedBy === "local-editor"),
        approved: countBy((changeRequest) => changeRequest.status === "approved"),
        merged: countBy((changeRequest) => changeRequest.status === "merged"),
        rejected: countBy(
          (changeRequest) =>
            changeRequest.status === "rejected" || changeRequest.status === "abandoned",
        ),
      };
    }),
    get: os.changeRequests.get.handler(({ input }) => demoGetChangeRequest(input.changeRequestId)),
    review: os.changeRequests.review.handler(({ input }) => {
      const { changeRequestIds, ...review } = input;
      return {
        results: changeRequestIds.map((changeRequestId) => {
          try {
            const changeRequest = demoReviewChangeRequest(changeRequestId, review);
            return {
              changeRequestId,
              ok: true as const,
              status: changeRequest.status,
              changeRequest,
            };
          } catch (error) {
            return demoBatchFailure(changeRequestId, error);
          }
        }),
      };
    }),
    close: os.changeRequests.close.handler(({ input }) =>
      demoCloseChangeRequest(input.changeRequestId, input.reason),
    ),
    merge: os.changeRequests.merge.handler(({ input }) => {
      return {
        results: input.changeRequestIds.map((changeRequestId) => {
          try {
            const merged = demoMergeChangeRequest(changeRequestId);
            return {
              changeRequestId,
              ok: true as const,
              status: merged.changeRequest.status,
              ...merged,
            };
          } catch (error) {
            return demoBatchFailure(changeRequestId, error);
          }
        }),
      };
    }),
  },
  operations: {
    revise: os.operations.revise.handler(({ input }) => demoReviseOperation(input.operationId)),
  },
  records: {
    list: os.records.list.handler(async ({ input }) => {
      if (input.status === "archived") return { records: [], nextCursor: null };
      const all = await demoListRecords({ baseId: input.baseId });
      const offset = getDemoRecordOffset(input.cursor);
      const nextOffset = offset + input.limit;
      return {
        records: all.slice(offset, nextOffset),
        nextCursor: nextOffset < all.length ? `${DEMO_RECORD_CURSOR_PREFIX}${nextOffset}` : null,
      };
    }),
    listPage: os.records.listPage.handler(async ({ input }) => {
      const base = demoGetBase(input.baseId);
      const view = input.viewId
        ? demoListViews(base.id).find((item) => item.id === input.viewId)
        : undefined;
      if (input.viewId && !view) {
        throw new ORPCError("NOT_FOUND", { message: `View not found: ${input.viewId}` });
      }
      // Same resolution as the real handler: an omitted `fieldType` comes from
      // the Base's schema, an unknown slug is a 400.
      const sort = input.sort ? resolveRecordSort(input.sort, base.fields) : undefined;
      let scoped = await demoListRecords({ baseId: base.id });
      if (input.dateRange) {
        const rangeField = base.fields.find((field) => field.slug === input.dateRange?.fieldSlug);
        if (!rangeField) {
          throw new ORPCError("NOT_FOUND", {
            message: `Field not found in Base ${base.id}: ${input.dateRange.fieldSlug}`,
          });
        }
        if (!DATE_RANGE_FIELD_TYPES.has(rangeField.type)) {
          throw new ORPCError("BAD_REQUEST", {
            message: `Cannot scope by a ${rangeField.type} field: ${rangeField.slug}. dateRange requires one of: ${[...DATE_RANGE_FIELD_TYPES].join(", ")}.`,
          });
        }
        const gteMs = new Date(input.dateRange.gte).getTime();
        const ltMs = new Date(input.dateRange.lt).getTime();
        const { fieldSlug } = input.dateRange;
        scoped = scoped.filter((record) => {
          const raw = record.headCommit.payload[fieldSlug];
          if (typeof raw !== "string") return false;
          const ms = new Date(raw).getTime();
          return !Number.isNaN(ms) && ms >= gteMs && ms < ltMs;
        });
      }
      // The View's filters AND any ad-hoc ones, exactly as the real handler
      // merges them — a demo board column must page the same way a real one does.
      // An explicit `sort` replaces the View's sort, as it does there too.
      let ordered = demoSortRecordsForPage(
        applyViewConfigToRecords(
          scoped,
          input.filters?.length || view
            ? {
                filters: combineViewFilters(view?.config, input.filters),
                sorts: sort ? [] : (view?.config.sorts ?? []),
              }
            : undefined,
        ),
        sort,
      );
      ordered = await demoFilterRecordsForFind(base, ordered, input.find, view?.config);
      const total = ordered.length;
      const totalPages = Math.ceil(total / input.pageSize);
      const page = totalPages === 0 ? 1 : Math.min(input.page, totalPages);
      const offset = (page - 1) * input.pageSize;
      return {
        records: ordered.slice(offset, offset + input.pageSize),
        total,
        totalPages,
        page,
        pageSize: input.pageSize,
      };
    }),
    count: os.records.count.handler(async ({ input }) => {
      // Demo mode has no SQL to push down to — the whole space is already an
      // in-memory VO array, so counting a viewId/filters combination is just
      // the same `applyViewConfigToRecords` real mode falls back to, run over
      // every candidate. Kept exact in lockstep with the real handler so demo
      // mode never shows a different total than a real Base would.
      const all = await demoListRecords({ baseId: input?.baseId });
      if (!input?.viewId && !input?.filters?.length) {
        return { total: all.length };
      }
      const base = input.baseId ? demoGetBase(input.baseId) : undefined;
      const view = input.viewId
        ? demoListViews(base?.id).find((item) => item.id === input.viewId)
        : undefined;
      if (input.viewId && !view) {
        throw new ORPCError("NOT_FOUND", { message: `View not found: ${input.viewId}` });
      }
      const matched = applyViewConfigToRecords(all, {
        filters: combineViewFilters(view?.config, input.filters),
        sorts: [],
      });
      return { total: matched.length };
    }),
    groupBy: os.records.groupBy.handler(async ({ input }) => {
      // Same story as `count` above: no SQL to group in, so this runs the exact
      // fallback the real handler keeps for un-pushable filters, over the demo
      // space's in-memory VOs. Kept in lockstep so a demo board's column counts
      // match what a real Base would report.
      const base = demoGetBase(input.baseId);
      if (!base) {
        throw new ORPCError("NOT_FOUND", { message: `Base not found: ${input.baseId}` });
      }
      // `fieldSlug` is optional — omitted means one bucket over everything,
      // which is what a summary tile asks for.
      const groupSlug = input.fieldSlug;
      const sqlBuckets = input.bucketing === "sql";
      const field = groupSlug ? base.fields.find((entry) => entry.slug === groupSlug) : undefined;
      if (groupSlug) {
        if (!field) {
          throw new ORPCError("NOT_FOUND", {
            message: `Field not found in Base ${input.baseId}: ${groupSlug}`,
          });
        }
        // Demo mode mirrors the real endpoint's rule rather than its table: SQL
        // bucketing groups on the raw stored value, so number and date join the
        // grid's select/checkbox.
        const groupable: ReadonlySet<string> = new Set([
          ...GROUPABLE_FIELD_TYPES,
          "text",
          ...(sqlBuckets ? ["number", "auto_number", "date", "created_time", "updated_time"] : []),
        ]);
        if (!groupable.has(field.type)) {
          throw new ORPCError("BAD_REQUEST", {
            message: `Cannot group by a ${field.type} field: ${groupSlug}. Groupable types (bucketing: ${input.bucketing}): ${[...groupable].join(", ")}.`,
          });
        }
      }
      const bucketKeyFor = (value: unknown) => {
        if (!sqlBuckets) return groupKeyForValue(value, field?.type ?? "");
        if (value === null || value === undefined) return null;
        return value as string | number | boolean;
      };
      const view = input.viewId
        ? demoListViews(base.id).find((item) => item.id === input.viewId)
        : undefined;
      if (input.viewId && !view) {
        throw new ORPCError("NOT_FOUND", { message: `View not found: ${input.viewId}` });
      }
      const requested = input.aggregates ?? [];
      // Same validation as the real handler: numeric aggregates need a number
      // field, `filled` (the not_empty filter's own test) takes any field.
      const aggregateFields = new Map<string, BaseFieldVO>();
      for (const aggregate of requested) {
        const target = base.fields.find((entry) => entry.slug === aggregate.fieldSlug);
        if (!target) {
          throw new ORPCError("NOT_FOUND", {
            message: `Field not found in Base ${input.baseId}: ${aggregate.fieldSlug}`,
          });
        }
        if (aggregate.fn === "checked" && target.type !== "checkbox") {
          throw new ORPCError("BAD_REQUEST", {
            message: `Cannot count checked values of a ${target.type} field: ${aggregate.fieldSlug}. The checked aggregate needs a checkbox field.`,
          });
        }
        if (
          aggregate.fn !== "filled" &&
          aggregate.fn !== "checked" &&
          !NUMERIC_AGGREGATE_FIELD_TYPES.has(target.type)
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: `Cannot ${aggregate.fn} a ${target.type} field: ${aggregate.fieldSlug}. Aggregates need a numeric value column; only ${[...NUMERIC_AGGREGATE_FIELD_TYPES].join(", ")} have one.`,
          });
        }
        aggregateFields.set(target.slug, target);
      }
      const matched = await demoFilterRecordsForFind(
        base,
        applyViewConfigToRecords(await demoListRecords({ baseId: base.id }), {
          filters: combineViewFilters(view?.config, input.filters),
          sorts: [],
        }),
        input.find,
        view?.config,
      );
      const counts = new Map<string | number | boolean | null, number>();
      const numbers = new Map<string | number | boolean | null, Map<string, number[]>>();
      const filled = new Map<string | number | boolean | null, Map<string, number>>();
      for (const record of matched) {
        const key = groupSlug ? bucketKeyFor(record.headCommit.payload[groupSlug]) : null;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (!requested.length) continue;
        const bucket = numbers.get(key) ?? new Map<string, number[]>();
        const filledBucket = filled.get(key) ?? new Map<string, number>();
        for (const aggregate of requested) {
          if (aggregate.fn === "filled" || aggregate.fn === "checked") {
            const target = aggregateFields.get(aggregate.fieldSlug);
            const value = target ? record.headCommit.payload[target.slug] : undefined;
            const counts =
              target &&
              (aggregate.fn === "filled"
                ? isViewValueFilled(target, value)
                : isViewValueChecked(value));
            if (counts) {
              const tally = `${aggregate.fn}:${aggregate.fieldSlug}`;
              filledBucket.set(tally, (filledBucket.get(tally) ?? 0) + 1);
            }
            continue;
          }
          const raw = record.headCommit.payload[aggregate.fieldSlug];
          const numeric = typeof raw === "number" ? raw : Number(raw);
          if (raw !== null && raw !== undefined && raw !== "" && Number.isFinite(numeric)) {
            bucket.set(aggregate.fieldSlug, [...(bucket.get(aggregate.fieldSlug) ?? []), numeric]);
          }
        }
        numbers.set(key, bucket);
        filled.set(key, filledBucket);
      }
      const aggregatesFor = (key: string | number | boolean | null) => {
        if (!requested.length) return undefined;
        const bucket = numbers.get(key) ?? new Map<string, number[]>();
        const result: Record<string, number | null> = {};
        for (const aggregate of requested) {
          const values = bucket.get(aggregate.fieldSlug) ?? [];
          const label = `${aggregate.fn}:${aggregate.fieldSlug}`;
          if (aggregate.fn === "filled" || aggregate.fn === "checked") {
            result[label] = filled.get(key)?.get(label) ?? 0;
          } else if (aggregate.fn === "count") {
            result[label] = values.length;
          } else if (values.length === 0) {
            result[label] = null;
          } else {
            const total = values.reduce((sum, value) => sum + value, 0);
            result[label] =
              aggregate.fn === "sum"
                ? total
                : aggregate.fn === "avg"
                  ? total / values.length
                  : aggregate.fn === "min"
                    ? Math.min(...values)
                    : Math.max(...values);
          }
        }
        return result;
      };
      const groups = [...counts.entries()]
        .map(([value, count]) => ({
          value,
          count,
          ...(aggregatesFor(value) ? { aggregates: aggregatesFor(value) } : {}),
        }))
        .sort((left, right) => {
          if (left.value === right.value) return 0;
          if (left.value === null) return 1;
          if (right.value === null) return -1;
          if (typeof left.value === "number" && typeof right.value === "number") {
            return left.value - right.value;
          }
          return String(left.value) < String(right.value) ? -1 : 1;
        });
      return { groups, total: groups.reduce((sum, group) => sum + group.count, 0) };
    }),
    get: os.records.get.handler(({ input }) => {
      const record =
        "recordId" in input ? demoGetRecord(input.recordId) : demoGetRecordByField(input);
      if (!record) {
        throw new ORPCError("NOT_FOUND", { message: "Record not found" });
      }
      return record;
    }),
    getMany: os.records.getMany.handler(({ input }) => demoGetRecords(input.recordIds)),
    search: os.records.search.handler(({ input }) => demoListRecordsByFieldText(input)),
    changeRequest: os.records.changeRequest.handler(({ input }) => {
      switch (input.operation) {
        case "update": {
          const { recordId, operation: _op, ...rest } = input;
          return { ...demoCreateUpdateChangeRequest(recordId, rest), materialized: false as const };
        }
        case "delete":
          return {
            ...demoCreateDeleteChangeRequest(input.recordId),
            materialized: false as const,
          };
        case "restore":
          throw demoUnsupported("Restore Record change request");
        case "revert":
          throw demoUnsupported("Revert Record change request");
      }
    }),
    revertPreview: os.records.revertPreview.handler(() => {
      throw demoUnsupported("Record revert preview");
    }),
    listChangeRequests: os.records.listChangeRequests.handler(({ input }) =>
      demoListRecordChangeRequests(input.recordId).slice(0, input.limit),
    ),
    listLinks: os.records.listLinks.handler(() => []),
  },
  views: {
    changeRequest: os.views.changeRequest.handler(({ input }) => {
      throw demoUnsupported(`${operationLabel(input.operation)} View change request`);
    }),
  },
});
