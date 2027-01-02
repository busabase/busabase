import "server-only";

import { isDeepStrictEqual } from "node:util";
import { ORPCError } from "@orpc/server";
import {
  inboxSnapshotInputSchema,
  listChangeRequestsPagedInputSchema,
  listChangeRequestsPageInputSchema,
} from "busabase-contract/contract/schemas";
import type {
  ChangeRequestVO,
  CommentVO,
  OperationVO,
  RecordVO,
  RestoredSlugChangeVO,
  ReviewVO,
  ViewVO,
} from "busabase-contract/types";
import {
  type AnyColumn,
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import {
  emitContextPerformanceMetric,
  getContextIsSpaceManager,
  getContextSpaceId,
  getContextTask,
  hasContextCreationLimit,
  isAnonymousVisitor,
  resolveActorId,
  resolveUserRefs,
  runWithContextCreationGuard,
  withContextSourceMeta,
} from "../context";
import { getDb } from "../db";
import type {
  BaseFieldPO,
  BusabaseNodeType,
  ChangeRequestPO,
  CommitPO,
  NodePO,
  OperationPO,
  RecordPO,
  ReviewPO,
  ViewPO,
} from "../db/schema";
import {
  busabaseBases,
  busabaseChangeRequests,
  busabaseCommentMentions,
  busabaseComments,
  busabaseCommits,
  busabaseNodes,
  busabaseOperations,
  busabaseRecords,
  busabaseReviews,
  busabaseViews,
} from "../db/schema";
import { unpublishSitesOfArchivedNodes } from "../domains/airapp/logic/site-lifecycle";
import type { RecordAssetFields } from "../domains/assets/handlers";
import { deleteNodeIconByUrl } from "../domains/attachments/logic/attachments-logic";
import { collectPeopleFieldIds } from "../domains/base/field-types";
import {
  mergeBaseAddField,
  mergeBaseArchive,
  mergeBaseConvertField,
  mergeBaseDeleteField,
  mergeBaseReorderFields,
  mergeBaseRestore,
  mergeBaseRestoreField,
  mergeBaseUpdateField,
  mergeRecordCreate as mergeRecordCreateBase,
  mergeRecordDelete as mergeRecordDeleteBase,
  mergeRecordLayout,
  mergeRecordRestore,
  mergeRecordUpdates,
  mergeViewCreate as mergeViewCreateBase,
  mergeViewDelete as mergeViewDeleteBase,
  mergeViewRestore as mergeViewRestoreBase,
  mergeViewUpdate as mergeViewUpdateBase,
} from "../domains/base/handlers";
import {
  assertMergedLookupTargets,
  type LookupReference,
  lockLookupMergeTargets,
} from "../domains/base/logic/lookup-merge-targets";
import {
  type ApplyBaseMerge,
  lockRecordMergeBase,
  runBaseMergeTransaction,
  serializeBulkWrites,
  targetsExistingRecord,
} from "../domains/base/logic/merge/transaction";
import {
  relatedFieldApprovalsSatisfied,
  relatedFieldRequiredApprovals,
} from "../domains/base/logic/related-field-review";
import { hasFormSubmissionMergeAuthorization } from "../domains/form/logic/merge-authorization";
// Side-effect imports: each registers a `node_create` materializer at import
// time (logic/materialize.ts). Merging is the only place they are read, so the
// merge kernel is what has to guarantee they are loaded — leaving it to whoever
// else happened to import them meant `node_create` for a Skill/Drive/AirApp
// silently fell back to the generic materializer and produced a node with zero
// files. Safe to import in any order: each builds its materializer on first use.
import "../domains/airapp/handlers";
import "../domains/drive/handlers";
import "../domains/file-node/handlers";
import { commitPayloadWithFields } from "../domains/base/logic/commit-payload-projection";
import { rebaselineFormulaOperation } from "../domains/base/logic/formula-recalculation";
import {
  applyLookupFormulas,
  lookupDependentFieldSlugs,
  lookupFormulaInputSlugs,
} from "../domains/base/logic/lookup-formulas";
import { resolveLookupValues } from "../domains/base/logic/lookup-values";
import { loadBaseFieldDefs } from "../domains/base/logic/merge/record";
import { createRecordFieldKeyResolver } from "../domains/base/logic/record-field-key-resolver";
import { resolveReverseRelationValues } from "../domains/base/logic/reverse-relations";
import {
  isListPayloadOmitted,
  LIST_OMITTED_FIELD_VALUE,
  LIST_OMITTED_LONG_TEXT_VALUE,
} from "../domains/dashboard/utils/list-payload-preview";
import { loadReplacedDocBodies, mergeDocUpdate } from "../domains/doc/handlers";
import { mergeFileVersionUpdate } from "../domains/file-node/handlers";
import { mergeFileTreeFile, mergeFileTreeMetadata } from "../domains/filetree/handlers";
import { mergeFolderUpdate } from "../domains/folder/handlers";
import { mergeRichNodeDocumentUpdate } from "../domains/rich-node/handlers";
import { mergeSkillFile } from "../domains/skill/handlers";
import { type FormulaStaleConflictTag, isFormulaStaleConflict } from "./formula-merge-conflict";
import {
  isSearchableNodeType,
  reindexNodeContent,
  upsertNodeContentProjection,
} from "./node-content";

/**
 * Refresh a node's search projection right after its content merge, inside the
 * SAME transaction — so a phrase the user just approved is findable the moment
 * they see the change land, with no indexing lag to explain away.
 *
 * Re-reads the merged content from storage rather than taking it from the
 * commit payload: that guarantees the projection holds exactly what
 * `openNodeContentSource` (and therefore grep) would read, instead of a second,
 * possibly-diverging copy of the same text.
 *
 * Fail-soft by construction (`reindexNodeContent` swallows): an indexing
 * problem must never roll back a merge the reviewer already approved. The node
 * simply stays unindexed and the lazy self-heal in `logic/search-self-heal.ts` retries.
 */
const refreshNodeContentSearch = async (
  db: MergeCtx["db"],
  node: { id: string; spaceId: string; type: string },
): Promise<void> => {
  if (!isSearchableNodeType(node.type)) return;
  await reindexNodeContent(db, {
    nodeId: node.id,
    spaceId: node.spaceId,
    nodeType: node.type,
  });
};

import { applyPlaybookAttributionVisibility } from "../domains/playbooks/logic/playbook-attribution";
import { letTaskAwaitReview, settleTaskOf } from "../domains/tasks/logic/finish";
import { dispatchWebhookEvent, hasWebhookRuleFor } from "../domains/webhook/logic/dispatch";
import { enqueueWorkflowRunsForRecordEvent } from "../domains/workflow/logic/triggers";
import { type AclPlan, buildChangeRequestAclSql } from "./acl-list-sql";
import { insertAuditEvent } from "./audit";
import { isAgentRequest } from "./authorship";
import {
  type ChangeRequestScope,
  changeRequestScopeCacheKey,
  getCachedChangeRequestScope,
  type ScopeCacheCandidate,
  setCachedChangeRequestScope,
} from "./change-request-scope-cache";
import {
  loadCommentMentions,
  mentionMemberIds,
  toCommentMentionVOs,
} from "./comment-mention-store";
import type { createCommentInputSchema } from "./comments";
import { parseCommitPayload } from "./commit-payload-schemas";
import { insertCommit } from "./commits";
import { projectCommitFields, refreshRecordQueryStatistics } from "./field-values";
import {
  CURRENT_USER_ID,
  id,
  listInputSchema,
  now,
  rootNodeIdForSpace,
  strictlyLater,
} from "./kernel";
import { publishBusabaseLiveEvent, publishChangeRequestPendingReview } from "./live-events";
import { getMaterializer, type MaterializeArgs, type NodeCreateFields } from "./materialize";
import {
  assertNodePermission,
  buildNodeVisibilityCondition,
  hasNodePermission,
  hasWorkspacePermission,
  initializeNodeAcl,
  recomputeSpaceNodeAcl,
  shouldAutoMerge,
} from "./node-acl";
import { assertContainerParent } from "./node-parent";
import { recomputeEffectivePublicScope } from "./node-share";
import {
  assertNodeSlugAvailable,
  findAvailableNodeSlug,
  isNodeSlugConflictError,
  isNodeSlugUniqueViolation,
  nodeSlugConflict,
} from "./node-slug";
import {
  announceChangeRequestMerged,
  announceChangeRequestPendingReview,
  announceChangeRequestRejected,
  announceChangeRequestReviewed,
  announceChangeRequestRevised,
} from "./node-subscriptions";
import { loadNodesByIds } from "./nodes";
import { ensureReady, loadBasesByIds } from "./seed";
import { toPublicSourceMetadata } from "./source-attribution";
import {
  normalizeViewConfig,
  toCommentVO,
  toCommitVO,
  toIso,
  toOperationVO,
  toReviewVO,
  toViewVO,
} from "./vo";
export { listInputSchema };

// ── Schemas ───────────────────────────────────────────────────────────────────

export const reviewInputSchema = z.object({
  verdict: z.enum(["approved", "rejected"]),
  reason: z.string().optional(),
});

export const reviseOperationInputSchema = z.object({
  fields: z.record(z.string(), z.unknown()),
  removeFields: z.array(z.string()).optional(),
  message: z.string().optional().default("Revise operation"),
  author: z.string().optional().default("local-producer"),
  baseCommitId: z.string().optional(),
});

const changeRequestNotFound = (changeRequestId: string) =>
  new ORPCError("NOT_FOUND", {
    message: `ChangeRequest not found: ${changeRequestId}`,
  });

/** Caller-supplied operationId doesn't resolve — a genuine "not found" client error. */
const operationNotFound = (operationId: string) =>
  new ORPCError("NOT_FOUND", { message: `Operation not found: ${operationId}` });

/** Same reachable race as the record case above, for a view target. */
const targetViewNotFound = (viewId: string) =>
  new ORPCError("NOT_FOUND", { message: `Target view not found: ${viewId}` });

/** The node an already-approved node-CR operation targets is gone by merge time
 *  (purged after the CR was created but before merge) — same reachable-race
 *  reasoning as the stale-target record case above. */
const mergeTargetNodeNotFound = (nodeId: string) =>
  new ORPCError("NOT_FOUND", { message: `Node not found: ${nodeId}` });

const changeRequestConflict = (message: string, data?: Record<string, unknown>) =>
  new ORPCError("CONFLICT", { message, ...(data ? { data } : {}) });

// Which CONFLICTs move the CR to status="conflict" (+ a mergeSummary.conflict
// the review page renders), and which just throw.
//
// The dividing line is NOT "precondition guard vs content conflict" — it is
// **does the reviewer have somewhere to go**. A CR left at "approved · ready to
// merge" after a failure is a dead end: the Merge button stays live and the
// only thing it can do is fail the same way again. So anything a reviewer can
// act on belongs in `conflict`, where the review page names the cause and
// offers the exits.
//
// Structural conflicts (node slug, record layout) and these record
// conflicts qualify, all explicitly tagged:
//
//  - RECORD FIELD CONFLICT — the target's fields diverged from what the
//    operation was based on and the 3-way merge could not reconcile them.
//    Exit: reviseOperation (re-baselines) or close.
//  - STALE FORMULA — the expression or a pinned dependency changed in review.
//    Exit: reviseOperation (refreshes expression/dependency baselines) or close.
//  - STALE TARGET — the row this operation pinned was archived or deleted by
//    someone else while the CR sat in review. A legitimate race, not an
//    invariant violation. Exit today is close-and-resubmit; `reviseOperation`
//    cannot help because it revises an operation's FIELDS and there is no way
//    to drop an operation from a batch. Naming the row is what makes even that
//    exit actionable — before this, the banner said only "Cannot update an
//    archived record" and the reviewer could not tell which of N rows it meant.
//
// Everything else stays a plain throw: not approved yet, already merged, base
// archived. Those are states of the CR itself, and re-marking the CR would say
// nothing the reviewer can do anything about.
const isRecordMergeFieldConflict = Symbol("isRecordMergeFieldConflict");
const isStaleTargetConflict = Symbol("isStaleTargetConflict");
type MergeConflictTag = Record<
  typeof isRecordMergeFieldConflict | typeof isStaleTargetConflict,
  true | undefined
>;
const recordMergeFieldConflict = (
  message: string,
  data: { recordId: string; conflicts: string[] },
) => {
  const error = new ORPCError("CONFLICT", { message, data });
  (error as unknown as MergeConflictTag)[isRecordMergeFieldConflict] = true;
  return error;
};

/** Reason codes carried in `mergeSummary.conflict.reason` for a stale target. */
export type StaleTargetReason = "record_archived" | "record_deleted";

const staleTargetConflict = (
  message: string,
  data: { recordId: string; reason: StaleTargetReason },
) => {
  const error = new ORPCError("CONFLICT", { message, data });
  (error as unknown as MergeConflictTag)[isStaleTargetConflict] = true;
  return error;
};

const changeRequestBadRequest = (message: string, data?: Record<string, unknown>) =>
  new ORPCError("BAD_REQUEST", { message, ...(data ? { data } : {}) });

// ── MergeCtx ─────────────────────────────────────────────────────────────────

export interface MergeCtx {
  db: Awaited<ReturnType<typeof getDb>>;
  timestamp: Date;
  /** Actor merging the change request — recorded for created_by / updated_by fields. */
  actorId: string;
  headCommitsById: Map<string, CommitPO>;
  targetRecordsById: Map<string, RecordPO>;
  targetViewsById: Map<string, ViewPO>;
  mergedNodeIds: string[];
  /** Nodes this change request moved to Trash, for what must follow the commit. */
  archivedNodeIds?: string[];
  mergedRecordIds: string[];
  mergedViewIds: string[];
  /** Source schema rows locked before merge, plus Bases created within this transaction. */
  lookupSourceBaseIds?: Set<string>;
  lookupCreatedReferences?: LookupReference[];
  // Temp-ref → real node id, populated as node_create operations materialize so
  // later operations in the SAME change request can point their parent at a node
  // this CR is itself creating (create-folder-then-fill-it in one submission).
  nodeRefs: Map<string, string>;
  // Auto-merged record fields (operationId → merged fields), set when a record
  // moved since the change request's base and a 3-way field merge resolved it.
  resolvedRecordFields: Map<string, Record<string, unknown>>;
  // baseId → the base's live field definitions, memoised for the duration of ONE
  // merge. Every merged record used to re-read this identical row set four times
  // (compute → validate → project → asset-usage sync), so a 1,000-record bulk
  // import issued 4,000 copies of the same query. Any operation in this same
  // change request that alters the schema (add/delete/update/convert/reorder/
  // restore field) MUST call `invalidateBaseFieldDefs` — a CR is allowed to
  // change a field and write records in one unit, and those records have to see
  // the new schema.
  fieldDefsByBaseId: Map<string, BaseFieldPO[]>;
  assetFieldsByBaseId?: Map<string, RecordAssetFields>;
  // Restores that had to move a node to a new slug because its old one was
  // taken while it sat in the Trash. Written to `mergeSummary.slugChanges` so
  // the change request's history, the API response, and the restore toast all
  // say where the item came back.
  slugChanges: RestoredSlugChangeVO[];
}

/**
 * How many merged records it takes to make refreshing planner statistics worth
 * it. Crossing this means the tables no longer look the way the planner thinks
 * they do — see `refreshRecordQueryStatistics` for the cliff that causes.
 */
const BULK_MERGE_ANALYZE_THRESHOLD = 200;

/**
 * Records merged per space since statistics were last refreshed.
 *
 * Counted ACROSS merges, not per merge. Testing a single merge against the
 * threshold only catches "one big import" and misses the equally common shape
 * of an agent or script importing 100 rows at a time until a Base holds tens of
 * thousands — where no individual merge is ever "bulk", so statistics would
 * never be refreshed at all and the cliff stays. Accumulating means 2×100
 * triggers the same refresh one 200 does.
 *
 * Process-local by design: it is a heuristic for when to spend an ANALYZE, not
 * bookkeeping that has to survive a restart. A restart just means the next
 * refresh happens a little later.
 */
const recordsMergedSinceAnalyze = new Map<string, number>();

/** Drop the memoised field definitions for a base after a schema operation. */
export const invalidateBaseFieldDefs = (ctx: MergeCtx, baseId: string | null | undefined) => {
  if (baseId) ctx.assetFieldsByBaseId?.delete(baseId);
  else ctx.assetFieldsByBaseId?.clear();
  if (baseId) ctx.fieldDefsByBaseId.delete(baseId);
  else ctx.fieldDefsByBaseId.clear();
};

/**
 * DB-level TOCTOU guard: atomically claim this CR for merging by flipping
 * approved -> merged right here, before any operation runs. Two concurrent
 * mergeChangeRequest() calls both pass the stale read-only check above, but
 * only one of these guarded UPDATEs can match "status = approved" — the
 * loser sees 0 rows affected and throws instead of re-running every
 * operation (which would otherwise double-create nodes/records). Because
 * this happens inside the same transaction as the operations loop below,
 * throwing here rolls back the whole transaction, so a losing writer can
 * never persist partial work.
 */
const claimChangeRequestForMerge = async (
  tx: MergeCtx["db"],
  changeRequestId: string,
  timestamp: Date,
): Promise<void> => {
  const [claimed] = await tx
    .update(busabaseChangeRequests)
    .set({ status: "merged", mergedAt: timestamp, updatedAt: timestamp })
    .where(
      and(
        eq(
          busabaseChangeRequests.id,
          tx
            .select({ id: busabaseChangeRequests.id })
            .from(busabaseChangeRequests)
            .where(
              and(
                eq(busabaseChangeRequests.id, changeRequestId),
                eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
              ),
            )
            .for("no key update", { skipLocked: true }),
        ),
        eq(busabaseChangeRequests.status, "approved"),
      ),
    )
    .returning();
  if (!claimed) {
    const [current] = await tx
      .select({ status: busabaseChangeRequests.status })
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.id, changeRequestId),
          eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        ),
      );
    if (current?.status === "approved") {
      throw changeRequestConflict("This change request is busy. Retry merging it.", {
        reason: "claim_busy",
        retryable: true,
        changeRequestId,
      });
    }
    throw changeRequestConflict("This change request was already processed.", {
      status: current?.status,
    });
  }
};

// ── 3-way field merge ─────────────────────────────────────────────────────────

interface ThreeWayMergeResult {
  merged: Record<string, unknown>;
  conflicts: string[];
}

const stableFieldStringify = (value: unknown): string => {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableFieldStringify).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableFieldStringify(record[key])}`)
    .join(",")}}`;
};

const fieldValuesEqual = (left: unknown, right: unknown) =>
  stableFieldStringify(left) === stableFieldStringify(right);

const threeWayMergeFields = (
  base: Record<string, unknown>,
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>,
): ThreeWayMergeResult => {
  const merged: Record<string, unknown> = { ...ours };
  const conflicts: string[] = [];
  for (const key of Object.keys(theirs)) {
    if (fieldValuesEqual(theirs[key], base[key])) {
      continue;
    }
    const oursChanged = !fieldValuesEqual(ours[key], base[key]);
    if (!oursChanged || fieldValuesEqual(ours[key], theirs[key])) {
      merged[key] = theirs[key];
      continue;
    }
    conflicts.push(key);
  }
  return { merged, conflicts };
};

// ── Node merge helpers ────────────────────────────────────────────────────────

const materializeGenericNode = async (ctx: MergeCtx, args: MaterializeArgs): Promise<string> => {
  const { db, timestamp } = ctx;
  const { parentNode, fields } = args;
  const nodeId = id("nod");
  await db.insert(busabaseNodes).values({
    id: nodeId,
    parentId: parentNode.id,
    type: fields.nodeType as BusabaseNodeType,
    slug: fields.slug as string,
    name: fields.name as string,
    description: fields.description ?? "",
    metadata: fields.metadata || {},
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return nodeId;
};

/**
 * Resolve the parent node id for a node operation, supporting an in-CR temp ref:
 * `parentNodeRef` points at a node an EARLIER operation created (looked up in
 * `ctx.nodeRefs`). Falls back to `parentNodeId`, then the space root.
 */
const resolveParentNodeId = (
  ctx: MergeCtx,
  fields: { parentNodeId?: string; parentNodeRef?: string },
  operationId: string,
): string => {
  if (fields.parentNodeRef) {
    const resolved = ctx.nodeRefs.get(fields.parentNodeRef);
    if (!resolved) {
      throw new ORPCError("BAD_REQUEST", {
        message: `Operation ${operationId} references parentNodeRef "${fields.parentNodeRef}", but no earlier operation in this change request created it.`,
      });
    }
    return resolved;
  }
  return fields.parentNodeId ?? rootNodeIdForSpace(getContextSpaceId());
};

const mergeNodeCreate = async (ctx: MergeCtx, item: OperationPO, headCommit: CommitPO) => {
  const { db, timestamp } = ctx;
  const fields = parseCommitPayload("node_create", headCommit.payload);
  const parentNodeId = resolveParentNodeId(ctx, fields, item.id);
  const [parentNodeRow] = await db
    .select()
    .from(busabaseNodes)
    .where(eq(busabaseNodes.id, parentNodeId))
    .limit(1);
  const parentNode = assertContainerParent(
    parentNodeRow,
    fields.nodeType ?? "unknown",
    parentNodeId,
  );
  if (!fields.nodeType || !fields.slug || !fields.name) {
    throw new Error(`Node create commit missing required fields: ${item.id}`);
  }
  // Proposal-time validation is repeated inside the merge transaction to close
  // the TOCTOU window between two concurrent Change Requests.
  await assertNodeSlugAvailable(db, {
    nodeType: fields.nodeType,
    slug: fields.slug,
  });
  const materialize = getMaterializer(fields.nodeType) ?? materializeGenericNode;
  let nodeId: string;
  try {
    nodeId = await materialize(ctx, { parentNode, fields });
  } catch (error) {
    if (isNodeSlugUniqueViolation(error)) {
      throw nodeSlugConflict(fields.nodeType, fields.slug);
    }
    throw error;
  }
  // Stamp the creator for every node that is born by MERGING a change request:
  // one write here covers all seven materializers (folder, base, doc, file,
  // skill, airapp, generic) instead of seven writes that would miss the eighth
  // type someone adds.
  //
  // It does NOT cover everything. `createBase`, `createDoc`, `createFileNode`
  // and `createFileTreeNode` each have a direct-materialization fast path that
  // inserts the node itself and never reaches this function; those stamp their
  // own creator, and `nodes-created-by.test.ts` walks every public creation
  // entry point so a future path cannot quietly go back to authorless.
  //
  // `headCommit.author`, not `ctx.actorId`: the author is what the backfill in
  // migration 0026 reads, so a node created today and a node backfilled from
  // 2024 mean the same thing by `created_by`. `ctx.actorId` is the same value on
  // the real merge path but resolves to `CURRENT_USER_ID` on others, which would
  // quietly attribute agent-created nodes to whoever was signed in.
  await db
    .update(busabaseNodes)
    .set({ createdBy: headCommit.author })
    .where(eq(busabaseNodes.id, nodeId));
  // Materialize this node's ACL state: inherited effectiveVisibility +
  // inherited principal rows + creator (= CR submitter, ctx.actorId) grant.
  await initializeNodeAcl(db, getContextSpaceId(), nodeId, parentNode.id, ctx.actorId);
  // Publish this node's temp ref so later operations in the CR can parent to it.
  if (fields.ref) {
    ctx.nodeRefs.set(fields.ref, nodeId);
  }
  await db
    .update(busabaseOperations)
    .set({ status: "merged", nodeId, updatedAt: timestamp })
    .where(eq(busabaseOperations.id, item.id));
  ctx.mergedNodeIds.push(nodeId);
  // A created node is findable by its content from the moment it exists; leaving
  // this to the search-time backfill made every new Doc pending work for search.
  // The text is already known here, so nothing is read back from storage: a
  // Doc's body travels in the commit, and every other searchable type is born
  // empty. Reading it back cost two storage round trips per node inside this
  // transaction (a 100-node change request went from 11 s to 32 s).
  if (isSearchableNodeType(fields.nodeType)) {
    await upsertNodeContentProjection(db, {
      nodeId,
      spaceId: getContextSpaceId(),
      nodeType: fields.nodeType,
      text: fields.nodeType === "doc" ? ((fields.body as string | undefined) ?? "") : "",
    });
  }
};

const mergeNodeRename = async (
  ctx: MergeCtx,
  _item: OperationPO,
  node: NodePO,
  headCommit: CommitPO,
) => {
  if (node.archivedAt) {
    throw new ORPCError("CONFLICT", {
      message: "Cannot rename an archived node. Restore it first.",
    });
  }
  const fields = parseCommitPayload("node_rename", headCommit.payload);
  const nextSlug = fields.slug ?? node.slug;
  if (nextSlug !== node.slug) {
    await assertNodeSlugAvailable(ctx.db, {
      nodeType: node.type,
      slug: nextSlug,
      excludeNodeId: node.id,
    });
  }
  try {
    await ctx.db
      .update(busabaseNodes)
      .set({
        slug: nextSlug,
        name: fields.name ?? node.name,
        description: fields.description ?? node.description,
        // `icon` key absent (`undefined`) → leave the stored icon untouched;
        // present (including explicit `null`) → write it as-is (`null` clears
        // it back to the type-default icon).
        icon: fields.icon !== undefined ? fields.icon : node.icon,
        updatedAt: ctx.timestamp,
      })
      .where(eq(busabaseNodes.id, node.id));
  } catch (error) {
    if (isNodeSlugUniqueViolation(error)) {
      throw nodeSlugConflict(node.type, nextSlug);
    }
    throw error;
  }
  // Best-effort cleanup of the outgoing icon's attachment row(s) — an
  // "attachment" icon can carry both a cropped `url` and an uncropped
  // `originalUrl`, each its own row (see `NodeIconSchema`). Only rows no
  // longer referenced by the NEW icon are dropped, so re-saving the same
  // icon (or only tweaking the crop against the same original) leaks
  // nothing. Never blocks the rename itself — same "best-effort" contract
  // `deleteBrandingLogoByUrl` documents; a failed cleanup just leaks a
  // registry row, same as if this call didn't exist at all.
  if (fields.icon !== undefined && node.icon?.type === "attachment") {
    const keepUrls = new Set(
      fields.icon?.type === "attachment"
        ? [fields.icon.url, fields.icon.originalUrl].filter((url): url is string => !!url)
        : [],
    );
    const staleUrls = [node.icon.url, node.icon.originalUrl].filter(
      (url): url is string => !!url && !keepUrls.has(url),
    );
    await Promise.all(
      staleUrls.map((url) => deleteNodeIconByUrl(ctx.db, node.id, url).catch(() => {})),
    );
  }
  if (node.type === "base") {
    await ctx.db
      .update(busabaseBases)
      .set({
        slug: fields.slug ?? node.slug,
        name: fields.name ?? node.name,
        description: fields.description ?? node.description,
      })
      .where(eq(busabaseBases.nodeId, node.id));
  }
};

const mergeNodeMove = async (
  ctx: MergeCtx,
  item: OperationPO,
  node: NodePO,
  headCommit: CommitPO,
) => {
  if (node.archivedAt) {
    throw new ORPCError("CONFLICT", {
      message: "Cannot move an archived node. Restore it first.",
    });
  }
  const fields = parseCommitPayload("node_move", headCommit.payload);
  // Neither given means "reorder in place" — keep the node's current parent
  // rather than falling back to the space root (resolveParentNodeId's default
  // for create, where an implicit root parent is the right behavior).
  const parentNodeId =
    !fields.parentNodeId && !fields.parentNodeRef
      ? node.parentId
      : resolveParentNodeId(ctx, fields, item.id);
  if (!parentNodeId) {
    throw new Error(`Node move commit missing parentNodeId/parentNodeRef: ${item.id}`);
  }
  const [parentNodeRow] = await ctx.db
    .select()
    .from(busabaseNodes)
    .where(eq(busabaseNodes.id, parentNodeId))
    .limit(1);
  const parentNode = assertContainerParent(parentNodeRow, node.type, parentNodeId);
  // Reject moving a node into itself or one of its own descendants — walk the
  // target parent's ancestor chain and check for the moved node's id. Without
  // this a folder could be re-parented under its own child, orphaning the
  // whole subtree in a cycle that no longer resolves to the space root.
  if (parentNode.id === node.id) {
    throw new ORPCError("CONFLICT", {
      message: "Cannot move a node into itself.",
    });
  }
  let ancestorId: string | null = parentNode.parentId;
  while (ancestorId) {
    if (ancestorId === node.id) {
      throw new ORPCError("CONFLICT", {
        message: "Cannot move a node into one of its own descendants.",
      });
    }
    const [ancestor] = await ctx.db
      .select({ parentId: busabaseNodes.parentId })
      .from(busabaseNodes)
      .where(eq(busabaseNodes.id, ancestorId))
      .limit(1);
    ancestorId = ancestor?.parentId ?? null;
  }
  // Renumber every sibling under the target parent so the moved node lands at
  // exactly the requested position and everyone else shifts to make room.
  // Just writing `position: fields.position` on the moved node alone would
  // collide with whichever sibling already holds that value — display order
  // (sortNodes in seed.ts) breaks that tie by createdAt, so the drop would
  // silently fail to visibly reorder anything for the common case of
  // dropping a node next to an existing sibling.
  const siblings = await ctx.db
    .select({
      id: busabaseNodes.id,
      position: busabaseNodes.position,
      createdAt: busabaseNodes.createdAt,
    })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.parentId, parentNode.id),
        ne(busabaseNodes.id, node.id),
        isNull(busabaseNodes.archivedAt),
      ),
    );
  siblings.sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime());
  const requestedPosition = fields.position ?? node.position;
  const insertIndex = Math.max(0, Math.min(requestedPosition, siblings.length));
  const orderedIds = siblings.map((sibling) => sibling.id);
  orderedIds.splice(insertIndex, 0, node.id);
  await Promise.all(
    orderedIds.map((id, position) =>
      ctx.db
        .update(busabaseNodes)
        .set({
          position,
          ...(id === node.id ? { parentId: parentNode.id, updatedAt: ctx.timestamp } : {}),
        })
        .where(eq(busabaseNodes.id, id)),
    ),
  );
  // Re-parenting changes the whole subtree's inherited visibility/grants —
  // re-materialize the space's ACL state (cheap: spaces are small, and this
  // runs inside the merge transaction so it stays atomic with the move).
  if (parentNode.id !== node.parentId) {
    await recomputeSpaceNodeAcl(ctx.db, getContextSpaceId());
    // Same for public links: moving into a shared folder publishes the
    // subtree, moving out of one closes it (unless it carries its own share).
    await recomputeEffectivePublicScope(node.id, ctx.db);
  }
};

const mergeNodeDelete = async (ctx: MergeCtx, _item: OperationPO, node: NodePO) => {
  // Cascade for base nodes: soft-archive the base + its records so deleting the
  // node never leaves orphan records/fields/views behind (mirrors base archive).
  if (node.type === "base") {
    const { busabaseBases, busabaseRecords } = await import("../db/schema");
    const [base] = await ctx.db
      .select({ id: busabaseBases.id })
      .from(busabaseBases)
      .where(eq(busabaseBases.nodeId, node.id))
      .limit(1);
    if (base) {
      await ctx.db
        .update(busabaseBases)
        .set({ archivedAt: ctx.timestamp })
        .where(eq(busabaseBases.id, base.id));
      await ctx.db
        .update(busabaseRecords)
        .set({ status: "archived", archivedAt: ctx.timestamp, updatedAt: ctx.timestamp })
        // Only active records — preserve the archive time of records the user
        // already deleted individually, so a later restore can leave them deleted
        // (mirrors mergeBaseArchive). Restore matches on this batch timestamp.
        .where(and(eq(busabaseRecords.baseId, base.id), eq(busabaseRecords.status, "active")));
      // The base node row is kept (deleting it would cascade-delete the base,
      // which is FK-restricted by commits). Soft-archive it so it leaves the
      // node tree and frees its slug (partial unique index), matching the
      // bases.list / record-query hiding that is the intended delete semantics.
      await ctx.db
        .update(busabaseNodes)
        .set({ archivedAt: ctx.timestamp, updatedAt: ctx.timestamp })
        .where(eq(busabaseNodes.id, node.id));
      return;
    }
  }
  // Non-base nodes (folder / doc / skill) soft-archive instead of hard-delete so
  // the deletion is recoverable (mergeNodeRestore). Folders archive their whole
  // active subtree in one batch (shared timestamp) so children leave the tree too.
  const subtreeIds = await collectActiveSubtreeIds(ctx.db, node.id);
  await ctx.db
    .update(busabaseNodes)
    .set({ archivedAt: ctx.timestamp, updatedAt: ctx.timestamp })
    .where(inArray(busabaseNodes.id, subtreeIds));
  ctx.archivedNodeIds?.push(...subtreeIds);
  // A folder subtree can contain Base nodes — archive their base row + records in
  // lockstep, otherwise the base lingers in bases.list with no node in the tree.
  await setBasesArchivedForNodes(ctx, subtreeIds, ctx.timestamp, ctx.timestamp);
};

/**
 * Archive (or, with `archivedAt: null`, restore) the `busabase_bases` rows + their
 * records for any Base nodes among `nodeIds`. Keeps the base table and record
 * queries in lockstep with the node tree when a folder subtree is archived/restored.
 */
const setBasesArchivedForNodes = async (
  ctx: MergeCtx,
  nodeIds: string[],
  archivedAt: Date | null,
  batchArchivedAt: Date,
): Promise<void> => {
  if (nodeIds.length === 0) {
    return;
  }
  const baseRows = await ctx.db
    .select({ id: busabaseBases.id })
    .from(busabaseBases)
    .where(inArray(busabaseBases.nodeId, nodeIds));
  if (baseRows.length === 0) {
    return;
  }
  const baseIds = baseRows.map((b) => b.id);
  await ctx.db.update(busabaseBases).set({ archivedAt }).where(inArray(busabaseBases.id, baseIds));
  if (archivedAt) {
    // Archive: only ACTIVE records, preserving the archive time of records the
    // user already deleted individually (mirrors mergeBaseArchive).
    await ctx.db
      .update(busabaseRecords)
      .set({ status: "archived", archivedAt, updatedAt: ctx.timestamp })
      .where(and(inArray(busabaseRecords.baseId, baseIds), eq(busabaseRecords.status, "active")));
  } else {
    // Restore: only the records THIS batch archived (matched by timestamp), so
    // individually-deleted records stay deleted (mirrors mergeBaseRestore).
    await ctx.db
      .update(busabaseRecords)
      .set({ status: "active", archivedAt: null, updatedAt: ctx.timestamp })
      .where(
        and(
          inArray(busabaseRecords.baseId, baseIds),
          eq(busabaseRecords.archivedAt, batchArchivedAt),
        ),
      );
  }
};

/**
 * BFS the active (non-archived) subtree rooted at `rootId`, returning every node
 * id including the root. Used to archive/restore a folder + its descendants atomically.
 */
const collectActiveSubtreeIds = async (db: MergeCtx["db"], rootId: string): Promise<string[]> => {
  const collected = [rootId];
  let frontier = [rootId];
  while (frontier.length > 0) {
    const children = await db
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(and(inArray(busabaseNodes.parentId, frontier), isNull(busabaseNodes.archivedAt)));
    frontier = children.map((c) => c.id);
    collected.push(...frontier);
  }
  return collected;
};

/**
 * BFS the ARCHIVED subtree rooted at `rootId`, restricted to nodes archived in the
 * same batch (`archivedAt` equal to the root's). This is what a restore walks so it
 * brings back exactly the subtree a single delete removed — NOT unrelated nodes that
 * happen to share the timestamp because they were deleted by other operations in the
 * same change request (every op in a CR shares one merge timestamp).
 */
const collectArchivedSubtreeIds = async (
  db: MergeCtx["db"],
  rootId: string,
  archivedAt: Date,
): Promise<string[]> => {
  const collected = [rootId];
  let frontier = [rootId];
  while (frontier.length > 0) {
    const children = await db
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(
        and(inArray(busabaseNodes.parentId, frontier), eq(busabaseNodes.archivedAt, archivedAt)),
      );
    frontier = children.map((c) => c.id);
    collected.push(...frontier);
  }
  return collected;
};

const mergeNodeRestore = async (ctx: MergeCtx, _item: OperationPO, node: NodePO) => {
  const { db, timestamp } = ctx;
  if (!node.archivedAt) {
    throw new ORPCError("CONFLICT", { message: "Node is not archived" });
  }
  // A purged node's `deletedAt` is a terminal state (its row is kept, but only
  // for history) — it must never leave the tree it was hidden from, so restore
  // is refused even though `archivedAt` is still set.
  if (node.deletedAt) {
    throw new ORPCError("CONFLICT", {
      message: "Cannot restore: this item was permanently deleted.",
    });
  }
  // Restore exactly the subtree this node's delete removed — its archived
  // descendants sharing the same archive timestamp. Scoping to the subtree (not
  // the space-wide `archivedAt` batch) means a change request that deleted several
  // unrelated nodes — which all share one merge timestamp — restores only the one
  // being un-deleted, instead of resurrecting the others too.
  const batchIds = await collectArchivedSubtreeIds(db, node.id, node.archivedAt);
  const restoringNodes = await db
    .select({
      id: busabaseNodes.id,
      type: busabaseNodes.type,
      slug: busabaseNodes.slug,
      name: busabaseNodes.name,
    })
    .from(busabaseNodes)
    .where(inArray(busabaseNodes.id, batchIds));
  // A slug taken while this item sat in the Trash moves the restored node to the
  // next free one (see findAvailableNodeSlug). Every slug in the batch counts as
  // taken for the others, so a renamed node cannot land on a sibling that is
  // coming back in the same restore.
  const batchSlugsByType = new Map<string, Set<string>>();
  for (const restoringNode of restoringNodes) {
    const slugs = batchSlugsByType.get(restoringNode.type) ?? new Set<string>();
    slugs.add(restoringNode.slug);
    batchSlugsByType.set(restoringNode.type, slugs);
  }
  for (const restoringNode of restoringNodes) {
    const batchSlugs = batchSlugsByType.get(restoringNode.type) ?? new Set<string>();
    batchSlugs.delete(restoringNode.slug);
    const slug = await findAvailableNodeSlug(
      db,
      { nodeType: restoringNode.type, slug: restoringNode.slug, excludeNodeId: restoringNode.id },
      batchSlugs,
    );
    batchSlugs.add(slug);
    if (slug === restoringNode.slug) continue;
    ctx.slugChanges.push({
      nodeId: restoringNode.id,
      nodeType: restoringNode.type,
      name: restoringNode.name,
      fromSlug: restoringNode.slug,
      toSlug: slug,
    });
    await db
      .update(busabaseNodes)
      .set({ slug, updatedAt: timestamp })
      .where(eq(busabaseNodes.id, restoringNode.id));
    if (restoringNode.type === "base") {
      await db
        .update(busabaseBases)
        .set({ slug })
        .where(eq(busabaseBases.nodeId, restoringNode.id));
    }
  }
  try {
    await db
      .update(busabaseNodes)
      .set({ archivedAt: null, updatedAt: timestamp })
      .where(inArray(busabaseNodes.id, batchIds));
  } catch (error) {
    if (isNodeSlugUniqueViolation(error)) {
      throw nodeSlugConflict(node.type, node.slug);
    }
    throw error;
  }
  // Un-archive any Base nodes in the restored batch (their base row + records),
  // mirroring the archive in mergeNodeDelete. Covers both a base restored
  // directly and a base brought back as part of a folder subtree. Records are
  // restored only if they were archived by THIS batch (node.archivedAt), so
  // records the user deleted individually beforehand stay deleted.
  await setBasesArchivedForNodes(ctx, batchIds, null, node.archivedAt);
};

// ── Agent trigger ─────────────────────────────────────────────────────────────

export type AgentTaskTrigger = "changes_requested" | "ai_mention";

/**
 * Fire-and-forget: dispatch any `notify_agent` webhook rules watching this
 * trigger. Generalizes the old single hardcoded `BUSABASE_AGENT_WEBHOOK_URL`
 * POST into the general webhook rule system — same best-effort philosophy
 * (never throws, never awaited by callers), now with a persisted delivery-log
 * row (see `dispatchWebhookEvent`) instead of a silent `.catch(() => {})`.
 * Stays synchronous (void-returning) so both call sites — which already don't
 * await it — keep working unchanged.
 */
/**
 * `mention` describes WHICH agents an `ai_mention` was addressed to.
 *
 * The webhook survives the removal of `mentions_ai` as a deliberately parallel
 * channel for external subscribers — but a subscriber that only ever learned
 * "some comment said @ai" could not act on it. Now it gets the comment id and
 * the agent slugs, which is the whole reason the boolean was worth replacing.
 */
export interface AgentMentionWebhookContext {
  commentId: string;
  agentSlugs: string[];
}

export const notifyAgentOfChangeRequest = (
  changeRequestId: string,
  trigger: AgentTaskTrigger,
  mention?: AgentMentionWebhookContext,
) => {
  void (async () => {
    const db = await getDb();
    await dispatchWebhookEvent(db, {
      spaceId: getContextSpaceId(),
      baseId: null,
      eventType: trigger,
      payload: {
        event: "agent.task",
        trigger,
        changeRequestId,
        ...(mention ? { commentId: mention.commentId, agentSlugs: mention.agentSlugs } : {}),
      },
    });
  })().catch((error) => {
    console.error("[busabase] notifyAgentOfChangeRequest dispatch failed", error);
  });
};

// ── Hydrate ───────────────────────────────────────────────────────────────────

/**
 * Batch-hydrate change requests: one query per relation (operations, commits,
 * views, reviews, bases, nodes, users) across ALL the change requests, instead
 * of the per-CR fan-out `hydrateChangeRequest` would do in a `.map()`. Output is
 * identical to calling the singular on each row — this is a pure N+1 fix.
 */
/**
 * Largest a single field VALUE may be in a LIST response, in serialized bytes.
 *
 * `LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST` caps how MANY operations a row
 * carries; this caps how BIG each one is, which turned out to matter far more.
 * A change request that creates an AirApp stores the app's whole source tree
 * inline in its commit fields (`initialFiles`), so an inbox page of 41 such rows
 * was measured at 5.2 MB on production — 1.1s of pure download, dwarfing the
 * ~350ms the server spent producing it.
 *
 * A list row never renders these values: it reads `title` / `name` / `subject` /
 * `nodeType` and the Base's primary field. The key is kept (callers can still
 * see the field exists) and the value is replaced with a self-describing marker
 * that the risk-hint helper also recognizes as long text. This projection
 * happens in PostgreSQL so Node never decodes or stringifies detail-sized JSON
 * merely to render a list. The single-change-request detail view is untouched.
 */
export const LIST_MAX_FIELD_VALUE_BYTES = 4_096;

const compactListValue = (value: unknown): unknown => {
  const serialized = typeof value === "string" ? value : (JSON.stringify(value) ?? "null");
  if (Buffer.byteLength(serialized, "utf8") <= LIST_MAX_FIELD_VALUE_BYTES) {
    return value;
  }
  return typeof value === "string" ? LIST_OMITTED_LONG_TEXT_VALUE : LIST_OMITTED_FIELD_VALUE;
};

const compactListComputedFields = (
  computedFields: NonNullable<RecordVO["computedFields"]>,
): NonNullable<RecordVO["computedFields"]> =>
  Object.fromEntries(
    Object.entries(computedFields).map(([slug, computed]) => [
      slug,
      {
        ...computed,
        value: compactListValue(computed.value),
        sources: computed.sources.map((source) => ({
          ...source,
          value: compactListValue(source.value),
        })),
      },
    ]),
  );

/**
 * A whiteboard's scene is detail-only, but its pre-rendered thumbnail is what the
 * Grid shows, so it survives compaction when it is reasonably small.
 */
const LIST_MAX_WHITEBOARD_PREVIEW_BYTES = 32_768;

/** Build a compact payload before PostgreSQL sends the jsonb column to Node. */
const listCommitPayloadExpression = (options?: {
  keepWhiteboardPreview?: boolean;
  /** Read only these top-level keys; the rest are never measured or shipped. */
  outputFields?: ReadonlySet<string>;
}) =>
  sql<Record<string, unknown>>`coalesce(
    (
      select jsonb_object_agg(
        payload_entry.key,
        case
          when octet_length(payload_entry.value::text) > ${LIST_MAX_FIELD_VALUE_BYTES}
            then case
              when ${options?.keepWhiteboardPreview === true}::boolean
                and jsonb_typeof(payload_entry.value) = 'object'
                and payload_entry.value -> 'scene' is not null
                and jsonb_typeof(payload_entry.value -> 'previewSvg') = 'string'
                and octet_length(payload_entry.value ->> 'previewSvg') between 1 and ${LIST_MAX_WHITEBOARD_PREVIEW_BYTES}
                then jsonb_build_object(
                  'omitted', ${LIST_OMITTED_FIELD_VALUE}::text,
                  'previewSvg', payload_entry.value -> 'previewSvg'
                )
              else to_jsonb(
                case
                  when jsonb_typeof(payload_entry.value) = 'string'
                    then ${LIST_OMITTED_LONG_TEXT_VALUE}::text
                  else ${LIST_OMITTED_FIELD_VALUE}::text
                end
              )
            end
          else payload_entry.value
        end
      )
      from jsonb_each(${busabaseCommits.payload}) as payload_entry(key, value)
      ${
        options?.outputFields
          ? sql`where payload_entry.key in (${sql.join(
              [...options.outputFields].map((slug) => sql`${slug}`),
              sql`, `,
            )})`
          : sql``
      }
    ),
    '{}'::jsonb
  )`.as("payload");

/**
 * What a merged record_update actually changed, for the ones that landed by
 * three-way auto-merge. That merge (`mergeRecordUpdate`) writes a NEW commit —
 * same operationId, created after the operation's latest proposal commit —
 * whose parent is the record as it really was just before. The operation row
 * keeps pointing at its proposal and stale base (review state, revisions and
 * the commit message are anchored there), so a diff read from it would show
 * values the merge only repeated, e.g. a field an earlier change had already
 * set. Hydration reports the landed before → after instead, keeping the
 * operation's identity. Superseded revisions share the operationId but their
 * parent is the operation's own previous commit, and the original proposal
 * predates the proposal head.
 */
const loadLandedRecordChanges = async (
  db: Awaited<ReturnType<typeof getDb>>,
  operations: ReadonlyArray<OperationPO>,
  commitsById: ReadonlyMap<string, CommitPO>,
  payloadExpression: ReturnType<typeof listCommitPayloadExpression> | undefined,
): Promise<Map<string, { before: Record<string, unknown>; after: Record<string, unknown> }>> => {
  const landed = new Map<
    string,
    { before: Record<string, unknown>; after: Record<string, unknown> }
  >();
  const merged = operations.filter(
    (item) => item.operation === "record_update" && item.status === "merged",
  );
  if (merged.length === 0) return landed;
  const candidates = await db
    .select({
      id: busabaseCommits.id,
      operationId: busabaseCommits.operationId,
      parentCommitId: busabaseCommits.parentCommitId,
      createdAt: busabaseCommits.createdAt,
    })
    .from(busabaseCommits)
    .where(
      inArray(
        busabaseCommits.operationId,
        merged.map((item) => item.id),
      ),
    );
  const landedCommitByOperation = new Map<string, { id: string; parentCommitId: string }>();
  for (const item of merged) {
    const proposal = commitsById.get(item.headCommitId);
    if (!proposal) continue;
    const own = candidates.filter((commit) => commit.operationId === item.id);
    const ownIds = new Set(own.map((commit) => commit.id));
    const [merge] = own
      .filter(
        (commit) =>
          commit.id !== item.headCommitId &&
          commit.parentCommitId !== null &&
          !ownIds.has(commit.parentCommitId) &&
          commit.createdAt.getTime() >= proposal.createdAt.getTime(),
      )
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
    if (merge?.parentCommitId) {
      landedCommitByOperation.set(item.id, { id: merge.id, parentCommitId: merge.parentCommitId });
    }
  }
  if (landedCommitByOperation.size === 0) return landed;
  const payloadIds = [
    ...new Set(
      [...landedCommitByOperation.values()].flatMap((commit) => [commit.id, commit.parentCommitId]),
    ),
  ];
  const payloadRows = await db
    .select({
      id: busabaseCommits.id,
      payload: payloadExpression ?? busabaseCommits.payload,
    })
    .from(busabaseCommits)
    .where(inArray(busabaseCommits.id, payloadIds));
  const payloads = new Map(
    payloadRows.map((row) => [row.id, row.payload as Record<string, unknown>]),
  );
  for (const [operationId, commit] of landedCommitByOperation) {
    const after = payloads.get(commit.id);
    const before = payloads.get(commit.parentCommitId);
    if (after && before) landed.set(operationId, { before, after });
  }
  return landed;
};

export const hydrateChangeRequests = async (
  changeRequests: ChangeRequestPO[],
  options?: {
    maxOperationsPerChangeRequest?: number;
    operationIds?: string[];
    operationRecordId?: string;
    includeReviews?: boolean;
  },
): Promise<ChangeRequestVO[]> => {
  if (changeRequests.length === 0) {
    return [];
  }
  const db = await getDb();
  const changeRequestIds = changeRequests.map((changeRequest) => changeRequest.id);

  const baseMap = await loadBasesByIds([
    ...new Set(
      changeRequests
        .map((changeRequest) => changeRequest.baseId)
        .filter((baseId): baseId is string => Boolean(baseId)),
    ),
  ]);
  const nodeMap = await loadNodesByIds([
    ...new Set(
      changeRequests
        .map((changeRequest) => changeRequest.nodeId)
        .filter((nodeId): nodeId is string => Boolean(nodeId)),
    ),
  ]);

  // Only the *embedded* `operations` VOs are capped — a bulk change request (up
  // to 1000 record proposals in ONE CR, see createBulkChangeRequestInputSchema)
  // would otherwise force every list request to hydrate + transfer full field
  // diffs for every proposed record. Callers that need every operation (the
  // single-CR detail view, `/agent/tasks`) omit `maxOperationsPerChangeRequest`.
  const maxOps = options?.maxOperationsPerChangeRequest;
  const operationScope = and(
    inArray(busabaseOperations.changeRequestId, changeRequestIds),
    options?.operationIds ? inArray(busabaseOperations.id, options.operationIds) : undefined,
    options?.operationRecordId
      ? or(
          eq(busabaseOperations.targetRecordId, options.operationRecordId),
          eq(busabaseOperations.sourceRecordId, options.operationRecordId),
          eq(busabaseOperations.mergedRecordId, options.operationRecordId),
        )
      : undefined,
  );

  // The cap is applied in SQL, not after the fact. Reading every operation and
  // then slicing meant a 50-row page containing a few bulk imports pulled tens
  // of thousands of rows out of the database to display five of them each.
  // `operationCount` still has to be the TRUE total (the UI renders "N 个操作"),
  // so it comes from a grouped count rather than from the truncated rows.
  const rankedOperations =
    maxOps === undefined
      ? null
      : db.$with("ranked_operations").as(
          db
            .select({
              ...getTableColumns(busabaseOperations),
              rowNumber:
                sql<number>`row_number() over (partition by ${busabaseOperations.changeRequestId} order by ${busabaseOperations.position} asc, ${busabaseOperations.createdAt} asc)`.as(
                  "row_number",
                ),
            })
            .from(busabaseOperations)
            .where(operationScope),
        );

  const hydratedItemRows: OperationPO[] = rankedOperations
    ? ((await db
        .with(rankedOperations)
        .select()
        .from(rankedOperations)
        .where(lte(rankedOperations.rowNumber, maxOps as number))
        .orderBy(
          asc(rankedOperations.changeRequestId),
          asc(rankedOperations.position),
          asc(rankedOperations.createdAt),
        )) as unknown as OperationPO[])
    : await db
        .select()
        .from(busabaseOperations)
        .where(operationScope)
        .orderBy(asc(busabaseOperations.position), asc(busabaseOperations.createdAt));

  const hydratedOperationsByCr = new Map<string, OperationPO[]>();
  for (const item of hydratedItemRows) {
    const list = hydratedOperationsByCr.get(item.changeRequestId);
    if (list) {
      list.push(item);
    } else {
      hydratedOperationsByCr.set(item.changeRequestId, [item]);
    }
  }

  // True per-CR totals. When nothing was capped the rows we already have ARE the
  // total, so this costs no extra query on the detail path.
  const operationCountByCr = new Map<string, number>();
  if (maxOps === undefined && !options?.operationIds && !options?.operationRecordId) {
    for (const [crId, ops] of hydratedOperationsByCr) operationCountByCr.set(crId, ops.length);
  } else {
    const countRows = await db
      .select({
        changeRequestId: busabaseOperations.changeRequestId,
        count: sql<number>`count(*)::int`,
      })
      .from(busabaseOperations)
      .where(inArray(busabaseOperations.changeRequestId, changeRequestIds))
      .groupBy(busabaseOperations.changeRequestId);
    for (const row of countRows) operationCountByCr.set(row.changeRequestId, row.count);
  }

  // Head commits + record base-commits in one query — scoped to the operations
  // actually being hydrated, so a capped list doesn't still pay to fetch (and
  // hold in memory) full commit field payloads for the truncated operations.
  const allCommitIds = [
    ...new Set([
      ...hydratedItemRows.map((item) => item.headCommitId),
      ...hydratedItemRows
        .map((item) => item.baseCommitId)
        .filter((commitId): commitId is string => Boolean(commitId)),
    ]),
  ];
  const commitRows =
    allCommitIds.length > 0
      ? maxOps === undefined
        ? await db.select().from(busabaseCommits).where(inArray(busabaseCommits.id, allCommitIds))
        : ((await db
            .select({
              ...getTableColumns(busabaseCommits),
              payload: listCommitPayloadExpression(),
            })
            .from(busabaseCommits)
            .where(inArray(busabaseCommits.id, allCommitIds))) as CommitPO[])
      : [];
  const commitsById = new Map(commitRows.map((commit) => [commit.id, commit]));
  const landedChanges = await loadLandedRecordChanges(
    db,
    hydratedItemRows,
    commitsById,
    maxOps === undefined ? undefined : listCommitPayloadExpression(),
  );

  const viewTargetIds = [
    ...new Set(
      hydratedItemRows
        .filter(
          (item) =>
            (item.operation === "view_update" ||
              item.operation === "view_delete" ||
              item.operation === "view_restore") &&
            item.targetViewId,
        )
        .map((item) => item.targetViewId as string),
    ),
  ];
  const viewRows =
    viewTargetIds.length > 0
      ? await db.select().from(busabaseViews).where(inArray(busabaseViews.id, viewTargetIds))
      : [];
  const viewsById = new Map(viewRows.map((view) => [view.id, view]));

  // Whole texts, so only for the page that shows one change.
  const statusById = new Map(changeRequests.map(({ id, status }) => [id, status]));
  const replacedDocBodies =
    maxOps === undefined
      ? await loadReplacedDocBodies(db, hydratedItemRows, (crId) => statusById.get(crId))
      : new Map<string, string>();

  const resolveBaseFields = (item: OperationPO): Record<string, unknown> | null => {
    if (item.operation === "doc_update") {
      const body = replacedDocBodies.get(item.id);
      return body === undefined ? null : { body };
    }
    if (item.operation.startsWith("record_layout_")) {
      const before = commitsById.get(item.headCommitId)?.payload.before;
      return before && typeof before === "object" ? (before as Record<string, unknown>) : null;
    }
    if (item.operation === "record_update" || item.operation === "record_delete") {
      const baseCommit = item.baseCommitId ? commitsById.get(item.baseCommitId) : undefined;
      return baseCommit ? baseCommit.payload : null;
    }
    if (
      item.operation === "view_update" ||
      item.operation === "view_delete" ||
      item.operation === "view_restore"
    ) {
      const view = item.targetViewId ? viewsById.get(item.targetViewId) : undefined;
      return view
        ? {
            name: view.name,
            description: view.description,
            config: normalizeViewConfig(view.config),
            // So a reorder (`{ position }` payload) diffs as before → after.
            position: view.position,
          }
        : null;
    }
    if (item.operation === "file_version_update") {
      // The file being replaced, snapshotted into the payload when the version
      // was proposed — so the review reads "a.pdf (2 MB) → b.pdf (3 MB)".
      const previous = commitsById.get(item.headCommitId)?.payload.previous;
      return previous && typeof previous === "object"
        ? (previous as Record<string, unknown>)
        : null;
    }
    return null;
  };

  // Every review across all CRs in one query; grouped per CR (createdAt desc).
  const reviewRows =
    options?.includeReviews === false
      ? []
      : await db
          .select()
          .from(busabaseReviews)
          .where(inArray(busabaseReviews.changeRequestId, changeRequestIds))
          .orderBy(desc(busabaseReviews.createdAt));
  const reviewsByCr = new Map<string, ReviewPO[]>();
  for (const review of reviewRows) {
    const list = reviewsByCr.get(review.changeRequestId);
    if (list) {
      list.push(review);
    } else {
      reviewsByCr.set(review.changeRequestId, [review]);
    }
  }

  const users = await resolveUserRefs([
    ...changeRequests.map((changeRequest) => changeRequest.submittedBy),
    ...commitRows.map((commit) => commit.author),
    ...reviewRows.map((review) => review.reviewerId),
  ]);

  const vos = changeRequests.map((changeRequest): ChangeRequestVO => {
    const publicSource = toPublicSourceMetadata(changeRequest.sourceMeta);
    const operations: OperationVO[] = (hydratedOperationsByCr.get(changeRequest.id) ?? []).map(
      (item) => {
        const commit = commitsById.get(item.headCommitId);
        if (!commit) {
          throw new Error(`Invalid operation graph for ${item.id}`);
        }
        const landed = landedChanges.get(item.id);
        return landed
          ? toOperationVO(item, { ...commit, payload: landed.after }, landed.before, users)
          : toOperationVO(item, commit, resolveBaseFields(item), users);
      },
    );
    const base = changeRequest.baseId ? (baseMap.get(changeRequest.baseId) ?? null) : null;
    const node = changeRequest.nodeId ? (nodeMap.get(changeRequest.nodeId) ?? null) : null;
    if (changeRequest.targetType === "base" && !base) {
      throw new Error(`Invalid changeRequest graph for ${changeRequest.id}`);
    }
    if (changeRequest.targetType === "node" && changeRequest.nodeId && !node) {
      throw new Error(`Invalid node changeRequest graph for ${changeRequest.id}`);
    }

    return {
      id: changeRequest.id,
      baseId: changeRequest.baseId,
      targetType: changeRequest.targetType,
      nodeId: changeRequest.nodeId,
      status: changeRequest.status,
      submittedBy: changeRequest.submittedBy,
      submittedByUser: users.get(changeRequest.submittedBy) ?? null,
      sourceAttribution: publicSource.sourceAttribution,
      sourceMeta: publicSource.sourceMeta,
      reviewPolicySnapshot: changeRequest.reviewPolicySnapshot,
      mergeSummary:
        maxOps === undefined
          ? changeRequest.mergeSummary
          : capMergeSummaryArrays(changeRequest.mergeSummary),
      rejectedReason: changeRequest.rejectedReason,
      reviewedAt: toIso(changeRequest.reviewedAt),
      mergedAt: toIso(changeRequest.mergedAt),
      createdAt: changeRequest.createdAt.toISOString(),
      updatedAt: changeRequest.updatedAt.toISOString(),
      base,
      node,
      operations,
      primaryOperation: operations[0] ?? null,
      operationCount: operationCountByCr.get(changeRequest.id) ?? 0,
      reviews: (reviewsByCr.get(changeRequest.id) ?? []).map((review) => {
        const reviewVO = toReviewVO(review, users);
        // `visibleOperationHeads` (one entry per operation the reviewer saw) is
        // only read by the single-CR review page (change-request-review.tsx) to
        // detect staleness before approving — list rows never approve inline, so
        // it's dropped here rather than transferred (and re-fetched) unused. A
        // bulk-change-request's review carries one entry per proposed record.
        return maxOps === undefined ? reviewVO : { ...reviewVO, visibleOperationHeads: {} };
      }) as ReviewVO[],
    };
  });
  // One batched visibility check for every playbook on the page (spec §11b H1).
  return applyPlaybookAttributionVisibility(vos);
};

// `mergeSummary` is a stored JSON blob (populated once at merge time), not
// something derived from `operations` — so capping `operations` above doesn't
// touch it. Its only UI consumer reads `.conflict` (change-request-review.tsx);
// the array fields (recordIds/viewIds/mergedNodeIds a bulk merge writes one
// entry per record/view) are write-only audit data today. Truncate those
// arrays for list contexts instead of dropping the key, so shape stays intact.
const MERGE_SUMMARY_LIST_ARRAY_CAP = 5;
const capMergeSummaryArrays = (mergeSummary: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(mergeSummary).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.slice(0, MERGE_SUMMARY_LIST_ARRAY_CAP) : value,
    ]),
  );

export const hydrateChangeRequest = async (
  changeRequest: ChangeRequestPO,
): Promise<ChangeRequestVO> => {
  const [vo] = await hydrateChangeRequests([changeRequest]);
  if (!vo) {
    throw new Error(`Invalid changeRequest graph for ${changeRequest.id}`);
  }
  // Prepared for a task in this very request: the answer says whose yes it needs.
  if (!getContextTask()?.heldFor) return vo;
  const { describeTaskOfChange } = await import("../domains/tasks/logic/drafts");
  return { ...vo, task: await describeTaskOfChange(vo.id) };
};

/**
 * Batch-hydrate records: bases + head commits + users resolved once for the
 * whole set instead of per-record. Default output matches `hydrateRecord` per
 * row; activity summaries omit cell expansion and cap stored field payloads.
 */
export const hydrateRecords = async (
  records: RecordPO[],
  options?: {
    summary?: boolean;
    /** Table rows still need the Base schema for primary-field and relation labels. */
    preserveBaseSchema?: boolean;
    /** Table rows still render lookup cells and lookup-driven formulas. */
    includeComputedFields?: boolean;
    /** Table rows still show a whiteboard's thumbnail, not only its omission marker. */
    keepWhiteboardPreview?: boolean;
    /** Rows that only decide view membership and order read just these fields. */
    payloadFields?: Iterable<string>;
    /**
     * The caller's `fields` projection: values, computed values and the Base's
     * field definitions are cut to these slugs. Unlike `payloadFields` this is
     * what the caller sees, so read-time formulas among them still get their
     * inputs, and those inputs are dropped again before the row leaves.
     */
    outputFields?: ReadonlySet<string>;
  },
): Promise<RecordVO[]> => {
  // Include source schema/config reads, not only the later target resolution.
  const dependencyReadAt = performance.timeOrigin + performance.now();
  if (records.length === 0) {
    return [];
  }
  const db = await getDb();
  const baseIds = [...new Set(records.map((record) => record.baseId))];
  // Activity audit rows need a record's route and identity, without expanding its cells.
  const baseMap = await loadBasesByIds(baseIds);
  const dynamicFormulaBases = new Set(
    [...baseMap.values()]
      .filter((base) => {
        const dynamic = lookupDependentFieldSlugs(base.fields);
        return base.fields.some((field) => field.type === "formula" && dynamic.has(field.slug));
      })
      .map((base) => base.id),
  );
  const lookupBases = new Set(
    [...baseMap.values()]
      .filter((base) => base.fields.some((field) => field.type === "lookup"))
      .map((base) => base.id),
  );
  const outputFields = options?.outputFields;
  const isOutput = (slug: string) => !outputFields || outputFields.has(slug);
  const outputFieldsOf = (baseId: string) =>
    (baseMap.get(baseId)?.fields ?? []).filter((field) => isOutput(field.slug));
  // Resolving lookups reads other Bases. A projection that asks for no lookup
  // and no formula built on one has nothing to resolve.
  const lookupFreeProjection = new Set(
    outputFields
      ? [...baseMap.values()]
          .filter((base) => {
            const dynamic = lookupDependentFieldSlugs(base.fields);
            return ![...outputFields].some((slug) => dynamic.has(slug));
          })
          .map((base) => base.id)
      : [],
  );
  const headCommitIds = [...new Set(records.map((record) => record.headCommitId))];
  const commitRows = options?.summary
    ? await db
        .select({
          ...getTableColumns(busabaseCommits),
          payload: listCommitPayloadExpression(options),
        })
        .from(busabaseCommits)
        .where(inArray(busabaseCommits.id, headCommitIds))
    : options?.payloadFields
      ? await db
          .select({
            ...getTableColumns(busabaseCommits),
            payload: commitPayloadWithFields(options.payloadFields).as("payload"),
          })
          .from(busabaseCommits)
          .where(inArray(busabaseCommits.id, headCommitIds))
      : outputFields
        ? await db
            .select({
              ...getTableColumns(busabaseCommits),
              payload: commitPayloadWithFields([
                ...outputFields,
                ...[...baseMap.values()].flatMap((base) =>
                  lookupFreeProjection.has(base.id)
                    ? []
                    : [...lookupFormulaInputSlugs(base.fields)],
                ),
              ]).as("payload"),
            })
            .from(busabaseCommits)
            .where(inArray(busabaseCommits.id, headCommitIds))
        : await db.select().from(busabaseCommits).where(inArray(busabaseCommits.id, headCommitIds));
  const commitsById = new Map(commitRows.map((commit) => [commit.id, commit]));
  // Derived values are refreshed on read, without changing the source commit.
  const lookupRecords = (
    options?.summary
      ? records.filter((record) =>
          options.includeComputedFields
            ? lookupBases.has(record.baseId)
            : dynamicFormulaBases.has(record.baseId),
        )
      : records
  ).filter((record) => !lookupFreeProjection.has(record.baseId));
  const lookupValues = await resolveLookupValues(db, lookupRecords, baseMap, dependencyReadAt);
  // Reverse relation columns store nothing; read who links here from the
  // record-link table, for summaries too (ids only, so it stays cheap).
  const reverseValues = await resolveReverseRelationValues(
    db,
    records,
    new Map([...baseMap.keys()].map((baseId) => [baseId, outputFieldsOf(baseId)])),
  );
  // Lookup cells never read the row's own payload, so only read-time formulas need
  // more than the compact projection: exactly their inputs, not every sibling
  // field. Large formula outputs still leave through the compact projection.
  const dynamicFormulaRecords = options?.summary
    ? records.filter(
        (record) =>
          dynamicFormulaBases.has(record.baseId) && !lookupFreeProjection.has(record.baseId),
      )
    : [];
  const fullSummaryCommits = dynamicFormulaRecords.length
    ? await db
        .select({
          id: busabaseCommits.id,
          payload: commitPayloadWithFields(
            [...baseMap.values()].flatMap((base) => [...lookupFormulaInputSlugs(base.fields)]),
          ).as("payload"),
        })
        .from(busabaseCommits)
        .where(
          inArray(
            busabaseCommits.id,
            dynamicFormulaRecords.map((record) => record.headCommitId),
          ),
        )
    : [];
  const fullSummaryPayloads = new Map(
    fullSummaryCommits.map((commit) => [commit.id, commit.payload]),
  );
  // Ids named by people-typed CELLS (`member`, `created_by`, `updated_by`),
  // computed once per record so the resolve below stays a single batched call
  // rather than one per record.
  const includeTableMetadata = options?.summary && options.includeComputedFields;
  const peopleIdsByRecord = new Map<string, string[]>(
    records.map((record) => {
      const fields = options?.summary && !includeTableMetadata ? [] : outputFieldsOf(record.baseId);
      const payload = commitsById.get(record.headCommitId)?.payload ?? {};
      const lookupPeople = Object.entries(
        options?.summary && !includeTableMetadata
          ? {}
          : (lookupValues.get(record.id)?.computedFields ?? {}),
      ).flatMap(([slug, computed]) =>
        isOutput(slug) && computed.targetField
          ? collectPeopleFieldIds([computed.targetField], {
              [computed.targetField.slug]: computed.sources.flatMap((source) => source.value),
            })
          : [],
      );
      return [
        record.id,
        [...collectPeopleFieldIds(fields, payload as Record<string, unknown>), ...lookupPeople],
      ];
    }),
  );
  const users = await resolveUserRefs([
    ...records.map((record) => record.createdBy),
    ...commitRows.map((commit) => commit.author),
    ...[...peopleIdsByRecord.values()].flat(),
  ]);
  return records.map((record) => {
    const base = baseMap.get(record.baseId);
    const headCommit = commitsById.get(record.headCommitId);
    if (!base || !headCommit) {
      throw new Error(`Invalid record graph for ${record.id}`);
    }
    const commitVO = toCommitVO(headCommit, users);
    const lookups = lookupValues.get(record.id);
    const resolvedPayload = lookups
      ? applyLookupFormulas(
          base.fields,
          fullSummaryPayloads.get(record.headCommitId) ?? commitVO.payload,
          lookups,
          record,
        )
      : commitVO.payload;
    let payload = resolvedPayload;
    if (options?.summary && lookups) {
      const dynamic = lookupDependentFieldSlugs(base.fields);
      payload = { ...commitVO.payload };
      if (options.includeComputedFields) {
        for (const [slug, value] of Object.entries(lookups.values)) {
          payload[slug] = compactListValue(value);
        }
      }
      for (const field of base.fields) {
        if (field.type !== "formula" || !dynamic.has(field.slug)) continue;
        payload[field.slug] = compactListValue(resolvedPayload[field.slug]);
      }
    }
    let computedFields =
      lookups && (!options?.summary || options.includeComputedFields)
        ? options?.summary
          ? compactListComputedFields(lookups.computedFields)
          : lookups.computedFields
        : undefined;
    if (outputFields) {
      // Formula inputs and sibling lookups were read to compute the answer; only
      // what was asked for leaves.
      payload = Object.fromEntries(
        Object.entries(payload).filter(([slug]) => outputFields.has(slug)),
      );
      if (computedFields) {
        computedFields = Object.fromEntries(
          Object.entries(computedFields).filter(([slug]) => outputFields.has(slug)),
        );
      }
    }
    return {
      id: record.id,
      baseId: record.baseId,
      headCommitId: record.headCommitId,
      parentRecordId: record.parentRecordId,
      parentCommitId: record.parentCommitId,
      status: record.status === "archived" ? "archived" : "active",
      createdBy: record.createdBy,
      createdByUser: users.get(record.createdBy) ?? null,
      // Only the people THIS record names — not the whole resolved batch, which
      // would hand every record the union of its page's collaborators.
      fieldUsers: Object.fromEntries(
        (peopleIdsByRecord.get(record.id) ?? []).flatMap((id) => {
          const user = users.get(id);
          return user ? [[id, user] as const] : [];
        }),
      ),
      archivedAt: toIso(record.archivedAt),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
      base:
        options?.summary && !options.preserveBaseSchema
          ? { ...base, description: "", fields: [] }
          : outputFields
            ? { ...base, fields: outputFieldsOf(base.id) }
            : base,
      ...(computedFields ? { computedFields } : {}),
      headCommit: { ...commitVO, payload: { ...payload, ...reverseValues.get(record.id) } },
    };
  });
};

export const hydrateRecord = async (record: RecordPO): Promise<RecordVO> => {
  const [vo] = await hydrateRecords([record]);
  if (!vo) {
    throw new Error(`Invalid record graph for ${record.id}`);
  }
  return vo;
};

// ── CRUD ──────────────────────────────────────────────────────────────────────

/**
 * Access to change request rows, decided in SQL (see `acl-list-sql.ts`): a
 * `where` that drops every row the caller cannot see, and a `needsScopeCheck`
 * column for the rare row only the JS resolver can place. Pass the selected
 * rows to {@link keepVisibleChangeRequestCandidates}.
 */
const changeRequestListAcl = (db: Awaited<ReturnType<typeof getDb>>, plan: AclPlan = "scan") => {
  const acl = buildChangeRequestAclSql(db, busabaseChangeRequests.id, "list", plan);
  return {
    where: acl?.visible,
    needsScopeCheck: acl ? sql<boolean>`${acl.needsScopeCheck}` : sql<boolean>`false`,
  };
};

/**
 * Rows the SQL access predicate accepted: unflagged rows are visible as they
 * are; flagged ones (an operation that names neither node nor Base) go through
 * `filterVisibleChangeRequestRows`. Order is kept and the flag dropped.
 */
const keepVisibleChangeRequestCandidates = async <
  T extends { id: string; needsScopeCheck: boolean },
>(
  rows: T[],
): Promise<Omit<T, "needsScopeCheck">[]> => {
  const flagged = rows.filter((row) => row.needsScopeCheck);
  const confirmed = new Set(
    flagged.length > 0 ? (await filterVisibleChangeRequestRows(flagged)).map((row) => row.id) : [],
  );
  return rows
    .filter((row) => !row.needsScopeCheck || confirmed.has(row.id))
    .map(({ needsScopeCheck: _needsScopeCheck, ...row }) => row);
};

const loadVisibleChangeRequestWindow = async (
  filters: SQL[],
  requiredCount: number,
): Promise<ChangeRequestPO[]> => {
  const db = await getDb();
  // An index walk that stops after a page: look each row up instead of hashing
  // every operation of the space first.
  const acl = changeRequestListAcl(db, "probe");
  const batchSize = Math.max(requiredCount, 20);
  const visible: ChangeRequestPO[] = [];
  // Keyset, not OFFSET: each window continues strictly after the last row seen.
  // Access is part of the WHERE, so a member who can see little no longer walks
  // the rows they cannot see; only flagged rows are re-checked in JS.
  let after: { createdAt: Date; id: string } | null = null;
  for (;;) {
    const keyset: SQL | undefined = after
      ? or(
          lt(busabaseChangeRequests.createdAt, after.createdAt),
          and(
            eq(busabaseChangeRequests.createdAt, after.createdAt),
            lt(busabaseChangeRequests.id, after.id),
          ),
        )
      : undefined;
    const candidates: (ChangeRequestPO & { needsScopeCheck: boolean })[] = await db
      .select({
        ...getTableColumns(busabaseChangeRequests),
        needsScopeCheck: acl.needsScopeCheck,
      })
      .from(busabaseChangeRequests)
      .where(and(...filters, acl.where, keyset))
      .orderBy(desc(busabaseChangeRequests.createdAt), desc(busabaseChangeRequests.id))
      .limit(batchSize);
    visible.push(...(await keepVisibleChangeRequestCandidates(candidates)));
    const last: ChangeRequestPO | undefined = candidates[candidates.length - 1];
    if (visible.length >= requiredCount || candidates.length < batchSize || !last) break;
    after = { createdAt: last.createdAt, id: last.id };
  }
  return visible.slice(0, requiredCount);
};
// `|` separates the ISO timestamp (which contains colons) from the id.
const encodeChangeRequestCursor = (createdAt: Date, changeRequestId: string): string =>
  Buffer.from(`${createdAt.toISOString()}|${changeRequestId}`, "utf8").toString("base64");

const decodeChangeRequestCursor = (cursor: string): { createdAt: Date; id: string } | null => {
  try {
    const decoded = Buffer.from(cursor, "base64").toString("utf8");
    const sep = decoded.indexOf("|");
    if (sep < 0) return null;
    const iso = decoded.slice(0, sep);
    const id = decoded.slice(sep + 1);
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime()) || !id) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
};

// The "created" inbox tab / `mine` filter is scoped to the acting user. In the
// cloud this resolves to the real user id; open-source falls back to the local
// editor — matching how `submittedBy` is stored on creation (record-ops.ts).
const mineActorId = () => resolveActorId("local-editor");

type ChangeRequestListFilters = {
  submittedBy?: string;
  status?: ChangeRequestPO["status"][];
  mine?: boolean;
  affectsNodeId?: string;
  /** Resolved from `waitingId`; null when it was not asked for. */
  waitingIds?: string[] | null;
};

/** The change requests behind one line of what waits for the caller. */
const resolveWaitingIds = async (
  db: Awaited<ReturnType<typeof getDb>>,
  waitingId: string | undefined,
): Promise<string[] | null> => {
  if (!waitingId) return null;
  // Reviewers are resolved on top of this file.
  const { listWaitingChangeIds } = await import("../domains/waiting/logic/changes");
  return listWaitingChangeIds(db, resolveActorId("local-user"), waitingId);
};

/**
 * Shared SQL filters for every Change Request listing. `affectsNodeId` is a
 * resource-scope query, not merely an equality check on the CR row: Base CRs
 * carry `baseId`, while batch node-tree CRs may carry their target only on an
 * operation. Parent-targeted node creates are included through the operation's
 * commit payload so the filter agrees with the ACL scope resolver below.
 */
const buildChangeRequestListFilters = (
  db: Awaited<ReturnType<typeof getDb>>,
  input: ChangeRequestListFilters,
): SQL[] => {
  const spaceId = getContextSpaceId();
  const filters: SQL[] = [eq(busabaseChangeRequests.spaceId, spaceId)];
  if (input.status && input.status.length > 0) {
    filters.push(inArray(busabaseChangeRequests.status, input.status));
  }
  // A draft held for a task is only its own person's business until they say yes.
  filters.push(
    input.mine
      ? eq(busabaseChangeRequests.submittedBy, mineActorId())
      : isNull(busabaseChangeRequests.heldFor),
  );
  if (input.submittedBy) {
    filters.push(eq(busabaseChangeRequests.submittedBy, input.submittedBy));
  }
  if (input.waitingIds) filters.push(inArray(busabaseChangeRequests.id, input.waitingIds));
  if (!input.affectsNodeId) return filters;

  const nodeId = input.affectsNodeId;
  const mainBaseMatches = db
    .select({ one: sql`1` })
    .from(busabaseBases)
    .where(
      and(
        eq(busabaseBases.spaceId, spaceId),
        eq(busabaseBases.id, busabaseChangeRequests.baseId),
        eq(busabaseBases.nodeId, nodeId),
      ),
    );
  const operationMatches = db
    .select({ one: sql`1` })
    .from(busabaseOperations)
    .leftJoin(busabaseBases, eq(busabaseBases.id, busabaseOperations.baseId))
    .where(
      and(
        eq(busabaseOperations.spaceId, spaceId),
        eq(busabaseOperations.changeRequestId, busabaseChangeRequests.id),
        or(
          eq(busabaseOperations.nodeId, nodeId),
          and(eq(busabaseBases.spaceId, spaceId), eq(busabaseBases.nodeId, nodeId)),
        ),
      ),
    );
  // Node creates carry their target only as the parent in the commit
  // payload (the CR row and the operation both have a null nodeId until
  // the merge materializes one). Gated on the operation kind because a
  // record commit's payload IS the caller's field map — an unfiltered
  // `->>'parentNodeId'` would match a Base whose own field happens to be
  // slugged `parentNodeId` and hold this node's id.
  //
  // Its own EXISTS, not a third branch above: there the commits had to be joined
  // for every operation, and PostgreSQL read the whole table, every tenant's
  // included, to do it (23-31 s per call on busabase.com on 2026-12-29).
  const parentMatches = db
    .select({ one: sql`1` })
    .from(busabaseOperations)
    .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
    .where(
      and(
        eq(busabaseOperations.spaceId, spaceId),
        eq(busabaseOperations.changeRequestId, busabaseChangeRequests.id),
        eq(busabaseOperations.operation, "node_create"),
        sql<boolean>`${busabaseCommits.payload}->>'parentNodeId' = ${nodeId}`,
      ),
    );
  filters.push(
    or(
      eq(busabaseChangeRequests.nodeId, nodeId),
      exists(mainBaseMatches),
      exists(operationMatches),
      exists(parentMatches),
    ) as SQL,
  );
  return filters;
};

// Inbox rows only ever need a representative sample of a CR's operations (the
// title/summary/risk-hint helpers already special-case operationCount > 1).
// Capping here keeps a page's payload bounded even when a bulk-change-request
// (up to 1000 record proposals in ONE CR) is on the page — the detail view
// (getChangeRequest) hydrates every operation, uncapped. Kept small: even one
// CR's full field-diff is a few KB, and a page can hold several bulk CRs, so
// this multiplies quickly — 5 is already generous for an inline row preview.
export const LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST = 5;

/**
 * Keyset-paginated change request list mirroring listRecordsPaged. Orders by
 * (createdAt DESC, id DESC) and walks backwards via an opaque base64 cursor.
 * `status` narrows to specific statuses (inbox tabs); `mine` narrows to the
 * acting user's submissions, `submittedBy` to somebody else's.
 */
export const listChangeRequestsPaged = async (
  input?: z.input<typeof listChangeRequestsPagedInputSchema>,
) => {
  await ensureReady();
  const db = await getDb();
  const parsed = listChangeRequestsPagedInputSchema.parse(input);
  const waitingIds = await resolveWaitingIds(db, parsed.waitingId);
  const filters = buildChangeRequestListFilters(db, { ...parsed, waitingIds });
  if (parsed.cursor) {
    const decoded = decodeChangeRequestCursor(parsed.cursor);
    if (decoded) {
      filters.push(
        or(
          lt(busabaseChangeRequests.createdAt, decoded.createdAt),
          and(
            eq(busabaseChangeRequests.createdAt, decoded.createdAt),
            lt(busabaseChangeRequests.id, decoded.id),
          ),
        ) as SQL,
      );
    }
  }

  const rows = await loadVisibleChangeRequestWindow(filters, parsed.limit + 1);

  const hasMore = rows.length > parsed.limit;
  const pageRows = hasMore ? rows.slice(0, parsed.limit) : rows;
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last ? encodeChangeRequestCursor(last.createdAt, last.id) : null;

  const changeRequests = await hydrateChangeRequests(pageRows, {
    maxOperationsPerChangeRequest: LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST,
  });
  return { changeRequests, nextCursor };
};

/**
 * Every change request matching `filters` that the caller may actually see,
 * newest first, as `{id}` only.
 *
 * The visibility rule depends on the node scope a change request's operations
 * resolve to, which is not expressible as a SQL predicate — so for a non-manager
 * the rows have to be walked and filtered in JS. This walks in batches and
 * selects a single column, the same shape `countChangeRequests` uses for the tab
 * badges, so both surfaces answer from the identical row set.
 */
const listVisibleChangeRequestIds = async (filters: SQL[]): Promise<{ id: string }[]> => {
  const db = await getDb();
  const acl = changeRequestListAcl(db);
  // One ordered read of only the rows the caller can see (access is in the
  // WHERE); flagged rows are re-checked by the JS resolver.
  const rows = await db
    .select({
      id: busabaseChangeRequests.id,
      status: busabaseChangeRequests.status,
      updatedAt: busabaseChangeRequests.updatedAt,
      needsScopeCheck: acl.needsScopeCheck,
    })
    .from(busabaseChangeRequests)
    .where(and(...filters, acl.where))
    .orderBy(desc(busabaseChangeRequests.createdAt), desc(busabaseChangeRequests.id));
  return (await keepVisibleChangeRequestCandidates(rows)).map((row) => ({ id: row.id }));
};

/**
 * Random-access (numbered) change request paging — the same filters as
 * `listChangeRequestsPaged`, but addressed by page number and carrying the total
 * across the whole filter. Backs the inbox's paginator, which reuses the Base
 * table's paginator component.
 *
 * `total` counts only what the caller may SEE, so the paginator agrees with the
 * tab badge above it (`countChangeRequests`). It used to be a bare `count(*)`
 * with the visibility filter applied only to the already-sliced page: a reviewer
 * without space-manage on a busy space saw "502" on the tab, a much larger total
 * under the list, and pages that rendered a handful of rows — or none at all —
 * because most of the OFFSET window belonged to nodes they cannot read.
 *
 * A space manager sees every change request, so their path stays the cheap
 * exact `COUNT` + `OFFSET`; only the non-manager path pays for the walk, which
 * is the same walk the tab badges on the very same screen already do.
 */
export const listChangeRequestsPage = async (
  input?: z.input<typeof listChangeRequestsPageInputSchema>,
) => {
  await ensureReady();
  const db = await getDb();
  const parsed = listChangeRequestsPageInputSchema.parse(input);
  const waitingIds = await resolveWaitingIds(db, parsed.waitingId);
  const filters = buildChangeRequestListFilters(db, { ...parsed, waitingIds });

  const isManager = getContextIsSpaceManager();
  const visibleIds = isManager ? null : await listVisibleChangeRequestIds(filters);

  const [countRow] = isManager
    ? await db
        .select({ value: sql<number>`count(*)::int` })
        .from(busabaseChangeRequests)
        .where(and(...filters))
    : [{ value: visibleIds?.length ?? 0 }];
  const total = countRow?.value ?? 0;
  const totalPages = Math.ceil(total / parsed.pageSize);
  const page = totalPages === 0 ? 1 : Math.min(parsed.page, totalPages);
  const offset = (page - 1) * parsed.pageSize;

  // Manager: slice in SQL. Non-manager: the visible id order is already the
  // sort order, so slice it and re-read just that page's rows.
  let pageRows: ChangeRequestPO[];
  if (visibleIds) {
    const pageIds = visibleIds.slice(offset, offset + parsed.pageSize).map((row) => row.id);
    const unordered =
      pageIds.length > 0
        ? await db
            .select()
            .from(busabaseChangeRequests)
            .where(and(...filters, inArray(busabaseChangeRequests.id, pageIds)))
        : [];
    const byId = new Map(unordered.map((row) => [row.id, row]));
    pageRows = pageIds.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  } else {
    pageRows = await db
      .select()
      .from(busabaseChangeRequests)
      .where(and(...filters))
      .orderBy(desc(busabaseChangeRequests.createdAt), desc(busabaseChangeRequests.id))
      .limit(parsed.pageSize)
      .offset(offset);
  }

  return {
    changeRequests: await hydrateChangeRequests(pageRows, {
      maxOperationsPerChangeRequest: LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST,
    }),
    total,
    totalPages,
    page,
    pageSize: parsed.pageSize,
  };
};

/** Shape the inbox tab badges expect, built from a status → count tally. */
const toInboxCounts = (statusCount: Map<string, number>, created: number) => ({
  review: statusCount.get("in_review") ?? 0,
  changes: statusCount.get("changes_requested") ?? 0,
  created,
  approved: statusCount.get("approved") ?? 0,
  merged: statusCount.get("merged") ?? 0,
  rejected: (statusCount.get("rejected") ?? 0) + (statusCount.get("abandoned") ?? 0),
});

type InboxCandidateRow = {
  id: string;
  status: ChangeRequestPO["status"];
  submittedBy: string;
  heldFor: string | null;
  /** Lets settled terminal rows reuse a cached node scope. */
  updatedAt: Date;
};

const inboxCandidateSelection = {
  id: busabaseChangeRequests.id,
  status: busabaseChangeRequests.status,
  submittedBy: busabaseChangeRequests.submittedBy,
  heldFor: busabaseChangeRequests.heldFor,
  updatedAt: busabaseChangeRequests.updatedAt,
};

export const CHANGE_REQUEST_ACL_BATCH_SIZE = 5_000;

const matchesInboxFilter = (
  row: InboxCandidateRow,
  input: z.output<typeof inboxSnapshotInputSchema>,
  waitingIds: ReadonlySet<string> | null,
) => {
  if (waitingIds && !waitingIds.has(row.id)) return false;
  if (input.status && input.status.length > 0 && !input.status.includes(row.status)) return false;
  if (input.submittedBy && row.submittedBy !== input.submittedBy) return false;
  return input.mine ? row.submittedBy === mineActorId() : row.heldFor === null;
};

/** By status only what `submittedBy` sent; `created` is always the caller's own. */
const countInboxCandidateRows = (rows: InboxCandidateRow[], submittedBy?: string) => {
  const statusCount = new Map<string, number>();
  let created = 0;
  const actorId = mineActorId();
  for (const row of rows) {
    if (row.heldFor === null && (!submittedBy || row.submittedBy === submittedBy)) {
      statusCount.set(row.status, (statusCount.get(row.status) ?? 0) + 1);
    }
    if (row.submittedBy === actorId) created += 1;
  }
  return toInboxCounts(statusCount, created);
};

/**
 * Inbox-specific read boundary. Non-managers pay for the node-ACL walk once:
 * one light `{id,status,submittedBy}` scan feeds both the six badges and the
 * active tab page. Managers retain SQL aggregate + page queries.
 */
export const getInboxSnapshot = async (input?: z.input<typeof inboxSnapshotInputSchema>) => {
  const startedAt = performance.now();
  await ensureReady();
  const db = await getDb();
  const parsed = inboxSnapshotInputSchema.parse(input);
  const spaceId = getContextSpaceId();
  const waitingIds = await resolveWaitingIds(db, parsed.waitingId);
  const filters = buildChangeRequestListFilters(db, { ...parsed, waitingIds });
  const managerPath = getContextIsSpaceManager();
  let candidateRows = 0;
  let visibleRows = 0;
  let counts: ReturnType<typeof toInboxCounts>;
  let matchingIds: string[] | null = null;

  if (managerPath) {
    const statusRows = await db
      .select({
        status: busabaseChangeRequests.status,
        count: sql<number>`count(*)::int`,
      })
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.spaceId, spaceId),
          isNull(busabaseChangeRequests.heldFor),
          parsed.submittedBy
            ? eq(busabaseChangeRequests.submittedBy, parsed.submittedBy)
            : undefined,
        ),
      )
      .groupBy(busabaseChangeRequests.status);
    const [mineRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.spaceId, spaceId),
          eq(busabaseChangeRequests.submittedBy, mineActorId()),
        ),
      );
    candidateRows = statusRows.reduce((sum, row) => sum + row.count, 0);
    visibleRows = candidateRows;
    counts = toInboxCounts(
      new Map(statusRows.map((row) => [row.status, row.count])),
      mineRow?.count ?? 0,
    );
  } else {
    // One ordered read of the light candidate shape, already narrowed to the
    // rows this caller can see; flagged rows are re-checked by the JS resolver.
    const acl = changeRequestListAcl(db);
    const rows = await db
      .select({ ...inboxCandidateSelection, needsScopeCheck: acl.needsScopeCheck })
      .from(busabaseChangeRequests)
      .where(and(eq(busabaseChangeRequests.spaceId, spaceId), acl.where))
      .orderBy(desc(busabaseChangeRequests.createdAt), desc(busabaseChangeRequests.id));
    candidateRows = rows.length;
    const allRows = await keepVisibleChangeRequestCandidates(rows);
    visibleRows = allRows.length;
    counts = countInboxCandidateRows(allRows, parsed.submittedBy);
    const wanted = waitingIds && new Set(waitingIds);
    matchingIds = allRows
      .filter((row) => matchesInboxFilter(row, parsed, wanted))
      .map((row) => row.id);
  }

  const [countRow] = matchingIds
    ? [{ value: matchingIds.length }]
    : await db
        .select({ value: sql<number>`count(*)::int` })
        .from(busabaseChangeRequests)
        .where(and(...filters));
  const total = countRow?.value ?? 0;
  const totalPages = Math.ceil(total / parsed.pageSize);
  const page = totalPages === 0 ? 1 : Math.min(parsed.page, totalPages);
  const offset = (page - 1) * parsed.pageSize;
  let pageRows: ChangeRequestPO[];
  if (matchingIds) {
    const pageIds = matchingIds.slice(offset, offset + parsed.pageSize);
    const unordered =
      pageIds.length > 0
        ? await db
            .select()
            .from(busabaseChangeRequests)
            .where(and(...filters, inArray(busabaseChangeRequests.id, pageIds)))
        : [];
    const byId = new Map(unordered.map((row) => [row.id, row]));
    pageRows = pageIds.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  } else {
    pageRows = await db
      .select()
      .from(busabaseChangeRequests)
      .where(and(...filters))
      .orderBy(desc(busabaseChangeRequests.createdAt), desc(busabaseChangeRequests.id))
      .limit(parsed.pageSize)
      .offset(offset);
  }

  const result = {
    counts,
    changeRequests: await hydrateChangeRequests(pageRows, {
      maxOperationsPerChangeRequest: LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST,
    }),
    total,
    totalPages,
    page,
    pageSize: parsed.pageSize,
  };
  // Lazy: OSS/local and tests install no sink, so they do not pay for an extra
  // serialization of the response merely to estimate its wire size.
  emitContextPerformanceMetric(() => ({
    name: "change_requests.inbox_snapshot",
    durationMs: Number((performance.now() - startedAt).toFixed(2)),
    responseBytes: Buffer.byteLength(JSON.stringify(result)),
    candidateRows,
    visibleRows,
    pageRows: result.changeRequests.length,
    managerPath,
  }));
  return result;
};

/** Count only pending reviews for the global badge, preserving fresh node ACL checks. */
export const countReviewChangeRequests = async () => {
  await ensureReady();
  const db = await getDb();
  const filters = and(
    eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
    eq(busabaseChangeRequests.status, "in_review"),
    isNull(busabaseChangeRequests.heldFor),
  );

  if (getContextIsSpaceManager()) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(busabaseChangeRequests)
      .where(filters);
    return { review: row?.count ?? 0 };
  }

  // Ids first, access in JS. The badge reads every pending row of the space
  // and has no page to stop at, so the SQL access predicate the paged lists
  // use (`changeRequestListAcl`) gains nothing here. That predicate nests
  // EXISTS / NOT EXISTS over `busabase_operations`, which the planner can turn
  // into hashing every operation of the space, and the badge was the top SQL by
  // load in production. `filterVisibleChangeRequestRows` is the reference the
  // SQL predicate is tested against, and it sends a few `id = any(...)`
  // lookups per batch on indexed columns.
  const rows = await db
    .select({ id: busabaseChangeRequests.id })
    .from(busabaseChangeRequests)
    .where(filters);
  return { review: (await filterVisibleChangeRequestRows(rows)).length };
};

/**
 * Whole-space inbox tab counts. One grouped query by status plus a scoped count
 * for the "created" tab — so the badges are correct regardless of how many
 * change requests exist (the client used to compute these from a capped page).
 *
 * The inbox re-requests this on EVERY tab switch, so it has to stay cheap as a
 * space accumulates change requests. It previously walked the entire table in
 * 100-row `SELECT *` pages — dragging every row's `mergeSummary` jsonb into JS
 * purely to increment a counter — which on a 3,295-change-request space cost
 * 268ms and 99MB of peak heap per switch, and grew from there.
 */
export const countChangeRequests = async () => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();

  // A space manager sees every change request, so the badges are a pure
  // aggregate: let the database do the counting and transfer six numbers
  // instead of the whole table.
  if (getContextIsSpaceManager()) {
    const statusRows = await db
      .select({
        status: busabaseChangeRequests.status,
        count: sql<number>`count(*)::int`,
      })
      .from(busabaseChangeRequests)
      .where(
        and(eq(busabaseChangeRequests.spaceId, spaceId), isNull(busabaseChangeRequests.heldFor)),
      )
      .groupBy(busabaseChangeRequests.status);
    const [mineRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.spaceId, spaceId),
          eq(busabaseChangeRequests.submittedBy, mineActorId()),
        ),
      );
    return toInboxCounts(
      new Map(statusRows.map((row) => [row.status, row.count])),
      mineRow?.count ?? 0,
    );
  }

  // Non-managers: visibility depends on the node scope resolved from each
  // change request's operations, which the WHERE now decides in SQL (flagged
  // rows are resolved in JS). Ordering is irrelevant to a tally.
  const acl = changeRequestListAcl(db);
  const rows = await db
    .select({ ...inboxCandidateSelection, needsScopeCheck: acl.needsScopeCheck })
    .from(busabaseChangeRequests)
    .where(and(eq(busabaseChangeRequests.spaceId, spaceId), acl.where));
  const visibleRows = await keepVisibleChangeRequestCandidates(rows);

  return countInboxCandidateRows(visibleRows);
};

export const getChangeRequest = async (changeRequestId: string) => {
  await ensureReady();
  const db = await getDb();
  const [changeRequest] = await db
    .select()
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!changeRequest || !(await canViewChangeRequest(changeRequest.id))) return null;
  return hydrateChangeRequest(changeRequest);
};

/**
 * The post-merge reload, WITHOUT the visibility gate `getChangeRequest` applies.
 *
 * Merging is the one moment where "can you still see it?" is the wrong question:
 * the actor was already authorized to merge this exact change request (that is
 * what `assertCanApproveChangeRequest` just proved), and merging can move the
 * answer out from under them. Approving a `node_create` at the workspace root in
 * a Restricted space is the concrete case — the node it produces has no explicit
 * visibility, so the freshly merged change request becomes invisible to its own
 * approver, and the visibility-gated reload returned null. The merge had already
 * committed by then, so the caller got `Failed to load merged node changeRequest`
 * for an operation that in fact succeeded: a scary error and no result, on a
 * write that went through.
 *
 * Space-scoped like every other read here, and only ever reached after the
 * approval gate, so this widens nothing.
 */
const loadMergedChangeRequest = async (changeRequestId: string) => {
  const db = await getDb();
  const [changeRequest] = await db
    .select()
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  return changeRequest ? hydrateChangeRequest(changeRequest) : null;
};

export const listRecordChangeRequests = async (
  recordId: string,
  options?: {
    limit?: number;
    /**
     * Full history with complete (uncapped) payloads, but only this record's
     * operations embedded — what record revert reads, without hydrating every
     * other record of a 1,000-row bulk import that also created this one.
     */
    recordOperationsOnly?: boolean;
  },
) => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const [recordScope] = await db
    .select({ nodeId: busabaseBases.nodeId })
    .from(busabaseRecords)
    .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseRecords.baseId))
    .where(and(eq(busabaseRecords.id, recordId), eq(busabaseRecords.spaceId, spaceId)))
    .limit(1);
  if (!recordScope) return [];
  await assertNodePermission(recordScope.nodeId, "read");
  const limit =
    options?.limit === undefined
      ? undefined
      : z.number().int().min(1).max(100).parse(options.limit);
  const latestOperationAt = sql<Date>`max(${busabaseOperations.updatedAt})`;
  // Limit unique change requests in SQL; one bulk CR can have many matching operations.
  const operationQuery = db
    .select({
      changeRequestId: busabaseOperations.changeRequestId,
      updatedAt: latestOperationAt,
    })
    .from(busabaseOperations)
    .where(
      and(
        eq(busabaseOperations.spaceId, spaceId),
        or(
          eq(busabaseOperations.mergedRecordId, recordId),
          eq(busabaseOperations.targetRecordId, recordId),
          eq(busabaseOperations.sourceRecordId, recordId),
        ),
      ),
    )
    .groupBy(busabaseOperations.changeRequestId)
    .orderBy(desc(latestOperationAt), desc(busabaseOperations.changeRequestId));
  const operationRows = await (limit === undefined ? operationQuery : operationQuery.limit(limit));
  const changeRequestIds = [
    ...new Set(operationRows.map((operation) => operation.changeRequestId)),
  ];
  if (changeRequestIds.length === 0) {
    return [];
  }

  const changeRequestRows = await db
    .select()
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.spaceId, spaceId),
        inArray(busabaseChangeRequests.id, changeRequestIds),
      ),
    );
  const visibleRows = await filterVisibleChangeRequestRows(changeRequestRows);
  const changeRequestsById = new Map(
    visibleRows.map((changeRequest) => [changeRequest.id, changeRequest]),
  );
  return hydrateChangeRequests(
    changeRequestIds
      .map((crId) => changeRequestsById.get(crId))
      .filter((changeRequest): changeRequest is ChangeRequestPO => Boolean(changeRequest)),
    limit !== undefined
      ? {
          maxOperationsPerChangeRequest: LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST,
          operationRecordId: recordId,
          includeReviews: false,
        }
      : options?.recordOperationsOnly
        ? { operationRecordId: recordId, includeReviews: false }
        : undefined,
  );
};

/**
 * What a proposed record says after a revision: the current proposal, with the
 * values that were sent on top.
 *
 * A caller that corrects one field sends one field. Taking that as the whole
 * proposal dropped every other value without a word, and the answer was a 200.
 * So a field leaves the proposal only when `removeFields` names it.
 */
const mergeRevisedRecordFields = async (
  db: Awaited<ReturnType<typeof getDb>>,
  operation: OperationPO & { baseId: string },
  {
    fields,
    removeFields = [],
  }: Pick<z.infer<typeof reviseOperationInputSchema>, "fields" | "removeFields">,
): Promise<Record<string, unknown>> => {
  const [[base], defs, [head]] = await Promise.all([
    db
      .select({ slug: busabaseBases.slug })
      .from(busabaseBases)
      .where(eq(busabaseBases.id, operation.baseId))
      .limit(1),
    loadBaseFieldDefs(db, operation.baseId),
    db
      .select({ payload: busabaseCommits.payload })
      .from(busabaseCommits)
      .where(eq(busabaseCommits.id, operation.headCommitId))
      .limit(1),
  ]);
  const resolveFieldKeys = createRecordFieldKeyResolver({
    id: operation.baseId,
    slug: base?.slug ?? operation.baseId,
    fields: defs,
  });
  const proposed = (head?.payload ?? {}) as Record<string, unknown>;
  const changed = await resolveFieldKeys(fields);
  const next = { ...proposed, ...changed };
  for (const key of removeFields) {
    const [slug = key] = Object.hasOwn(proposed, key)
      ? [key]
      : Object.keys(await resolveFieldKeys({ [key]: null }, "removeFields"));
    if (Object.hasOwn(changed, slug)) {
      throw new ORPCError("BAD_REQUEST", {
        message: `Field ${slug} is in both \`fields\` and \`removeFields\`.`,
      });
    }
    if (!Object.hasOwn(proposed, slug)) {
      throw new ORPCError("BAD_REQUEST", {
        message: `Field ${slug} is not in this proposal, so it cannot be taken out. It proposes: ${Object.keys(proposed).join(", ")}.`,
      });
    }
    delete next[slug];
  }
  if (removeFields.length > 0 && Object.keys(next).length === 0) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Nothing would be left to propose. Close the change request instead.",
    });
  }
  return next;
};

export const reviseOperation = async (
  operationId: string,
  input: z.infer<typeof reviseOperationInputSchema>,
) => {
  await ensureReady();
  const db = await getDb();
  const parsed = reviseOperationInputSchema.parse(input);
  const [operation] = await db
    .select()
    .from(busabaseOperations)
    .where(
      and(
        eq(busabaseOperations.id, operationId),
        eq(busabaseOperations.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!operation) {
    throw operationNotFound(operationId);
  }

  const [changeRequest] = await db
    .select()
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, operation.changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!changeRequest) {
    throw changeRequestNotFound(operation.changeRequestId);
  }
  await assertChangeRequestPermission(changeRequest.id, "changeRequest");
  // Whoever has the task decides about it by what they saw; others cannot swap that.
  if (changeRequest.heldFor && changeRequest.heldFor !== mineActorId()) {
    throw new ORPCError("FORBIDDEN", {
      message: "This is a draft for somebody's task. Only their own agent, or they, can rework it",
      data: { reason: "held_for_task" },
    });
  }
  // The layout target and its version are part of the reviewed snapshot.
  // A generic record revision must never be able to replace either.
  if (operation.operation.startsWith("record_layout_")) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Submit a new record layout proposal to change its configuration.",
    });
  }
  // `conflict` is revisable: re-authoring is the escape hatch out of a 3-way
  // merge conflict (the revise re-baselines the op below so the next merge is clean).
  if (
    changeRequest.status !== "in_review" &&
    changeRequest.status !== "changes_requested" &&
    changeRequest.status !== "conflict"
  ) {
    throw new Error(
      `Operation is not revisable after changeRequest status: ${changeRequest.status}`,
    );
  }
  // A file version's payload names the Asset to mount and snapshots the file it
  // replaces. Both were checked against the AUTHOR's access when the version was
  // proposed; a revise would swap them under somebody else's identity, past
  // that check, and the merge mounts whatever Asset the payload names. There is
  // nothing else in it worth revising, so only the message may change — a
  // different file is its own new version.
  if (operation.operation === "file_version_update") {
    const [head] = await db
      .select({ payload: busabaseCommits.payload })
      .from(busabaseCommits)
      .where(eq(busabaseCommits.id, operation.headCommitId))
      .limit(1);
    if (!head || !isDeepStrictEqual(head.payload, parsed.fields)) {
      throw new ORPCError("BAD_REQUEST", {
        message:
          "A file version's file cannot be changed in review. Upload the other file as its own new version instead.",
      });
    }
  }
  // A proposed File node mounts the Asset its `metadata.assetId` names, and that
  // Asset was checked against the AUTHOR's read access when it was proposed
  // (`files.create`, `createNodeChangeRequest`). A reviser is someone else, so
  // swapping the Asset — or turning another node type into a File — would mount
  // a file past that check, and the merge mounts whatever the payload names.
  // Name, slug and description stay revisable; a different file is its own
  // proposal.
  if (operation.operation === "node_create") {
    const [head] = await db
      .select({ payload: busabaseCommits.payload })
      .from(busabaseCommits)
      .where(eq(busabaseCommits.id, operation.headCommitId))
      .limit(1);
    const before = (head?.payload ?? {}) as { nodeType?: unknown; metadata?: unknown };
    const after = parsed.fields as { nodeType?: unknown; metadata?: unknown };
    if (before.nodeType === "file" || after.nodeType === "file") {
      const assetIdOf = (metadata: unknown) =>
        metadata && typeof metadata === "object"
          ? (metadata as Record<string, unknown>).assetId
          : undefined;
      if (
        before.nodeType !== after.nodeType ||
        assetIdOf(before.metadata) !== assetIdOf(after.metadata)
      ) {
        throw new ORPCError("BAD_REQUEST", {
          message:
            "A proposed file's file cannot be changed in review. Close this change request and propose the other file instead.",
        });
      }
    }
  }
  // List responses (the agent queue, the inbox) stand a marker in for values
  // over 4 KB. An agent that edits the preview and sends it back would replace
  // the real text with that marker, so a marker is never accepted as a value.
  const placeholderField = Object.entries(parsed.fields).find(([, value]) =>
    isListPayloadOmitted(value),
  );
  if (placeholderField) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Field "${placeholderField[0]}" holds the placeholder a list response shows in place of a long value, not the value itself. Read the full value with GET /api/v1/change-requests/${changeRequest.id} and send that instead.`,
    });
  }

  const commitId = id("cmt");
  const isRecordWrite =
    operation.operation === "record_create" || operation.operation === "record_update";
  if (parsed.removeFields?.length && !(isRecordWrite && operation.baseId)) {
    throw new ORPCError("BAD_REQUEST", {
      message:
        "`removeFields` is for the fields of a proposed record. For any other operation, send the whole payload in `fields`.",
    });
  }
  const revisedFields =
    isRecordWrite && operation.baseId
      ? await mergeRevisedRecordFields(db, { ...operation, baseId: operation.baseId }, parsed)
      : await rebaselineFormulaOperation(db, operation, parsed.fields);

  // Re-baseline a record_update op to the target record's CURRENT head so that
  // revising a conflicted CR makes the next merge see no stale divergence
  // (the 3-way branch is skipped when baseCommitId === targetRecord.headCommitId).
  // An explicit caller-supplied baseCommitId wins.
  let rebaselineCommitId = parsed.baseCommitId;
  if (!rebaselineCommitId && operation.operation === "record_update" && operation.targetRecordId) {
    const [targetRecord] = await db
      .select({ headCommitId: busabaseRecords.headCommitId })
      .from(busabaseRecords)
      .where(
        and(
          eq(busabaseRecords.id, operation.targetRecordId),
          eq(busabaseRecords.spaceId, getContextSpaceId()),
        ),
      )
      .limit(1);
    rebaselineCommitId = targetRecord?.headCommitId;
  }

  // All of it or nothing, and the change request first: a yes at the same moment
  // then either sees the new version or was faster and has it to itself.
  await db.transaction(async (tx) => {
    if (changeRequest.heldFor && changeRequest.taskId) {
      const { assertNoOtherDraftSaysIt } = await import(
        "../domains/tasks/logic/overlapping-drafts"
      );
      await assertNoOtherDraftSaysIt(
        tx,
        { taskId: changeRequest.taskId, changeRequestId: changeRequest.id },
        { ...operation, baseCommitId: rebaselineCommitId ?? operation.baseCommitId },
        revisedFields,
      );
    }
    // Read after the wait for the lock.
    const timestamp = now();
    const [revised] = await tx
      .update(busabaseChangeRequests)
      // Reset to in_review and clear any stale conflict summary from a prior merge.
      .set({
        status: "in_review",
        mergeSummary: {},
        updatedAt: strictlyLater(busabaseChangeRequests.updatedAt, timestamp),
      })
      .where(
        and(
          eq(busabaseChangeRequests.id, changeRequest.id),
          inArray(busabaseChangeRequests.status, ["in_review", "changes_requested", "conflict"]),
          // Somebody said yes to it meanwhile, to the words they were shown.
          changeRequest.heldFor
            ? eq(busabaseChangeRequests.heldFor, changeRequest.heldFor)
            : undefined,
        ),
      )
      .returning();
    if (!revised) {
      throw changeRequestConflict(
        "Somebody decided about this ChangeRequest at the same moment. Nothing was changed; read it again",
      );
    }
    await insertCommit(tx as unknown as typeof db, {
      id: commitId,
      baseId: operation.baseId,
      targetType: operation.targetType,
      nodeId: operation.nodeId,
      operationId: operation.id,
      parentCommitId: operation.headCommitId,
      payload: revisedFields,
      operation: operation.operation,
      message: parsed.message,
      // The commit's author is stamped from the host-authenticated actor, exactly
      // like the change request's `submittedBy` — a caller-supplied string is only
      // the open-source single-user default (see `resolveActorId`).
      author: resolveActorId(parsed.author),
      createdAt: timestamp,
    });
    const [moved] = await tx
      .update(busabaseOperations)
      .set({
        headCommitId: commitId,
        ...(rebaselineCommitId ? { baseCommitId: rebaselineCommitId } : {}),
        updatedAt: timestamp,
      })
      .where(
        and(
          eq(busabaseOperations.id, operation.id),
          // The revision was built on this head. Another one in between would be lost.
          eq(busabaseOperations.headCommitId, operation.headCommitId),
        ),
      )
      .returning();
    if (!moved) {
      throw changeRequestConflict(
        "Somebody revised this at the same moment. Nothing was changed; read it again",
      );
    }
  });

  // Field-value projection only applies to Base-scoped operations (record
  // create/update, base field changes) — a file-tree/structural operation
  // (Skill/Drive/AirApp file, node move, ...) has `baseId: null` and never had
  // field values projected on creation either (see filetree/handlers.ts),
  // so there is nothing to re-project when one of those is revised.
  if (operation.baseId) {
    await projectCommitFields({
      baseId: operation.baseId,
      commitId,
      changeRequestId: operation.changeRequestId,
      operationId: operation.id,
      fields: revisedFields,
    });
  }
  await insertAuditEvent(db, {
    action: "change_request.updated",
    actorId: parsed.author,
    baseId: operation.baseId,
    changeRequestId: operation.changeRequestId,
    operationId: operation.id,
    commitId,
    metadata: { operation: operation.operation, revision: true },
  });

  await announceChangeRequestRevised({
    changeRequestId: operation.changeRequestId,
    actorId: resolveActorId(parsed.author),
  });

  const updatedChangeRequest = await getChangeRequest(operation.changeRequestId);
  if (!updatedChangeRequest) {
    throw new Error("Failed to revise operation");
  }
  return updatedChangeRequest;
};

/**
 * Every node a ChangeRequest touches, or `null` when any operation's target
 * cannot be determined.
 *
 * `null` is not "no targets" — it means "unknown", and the approval gate below
 * refuses on it. That distinction is the whole safety property here: guessing
 * wrong in the permissive direction would let someone approve a change to
 * something outside their scope.
 *
 * Targets live in three shapes:
 *  - `operations.nodeId` — a node-targeted operation says so directly.
 *  - `operations.baseId` — record/field/view operations name the Base; the node
 *    that carries the ACL is the Base's own node.
 *  - a pending `node_create` sets NEITHER (the node does not exist yet), so the
 *    scope is the PARENT it would be created under, which is only in the
 *    commit's `fields.parentNodeId`.
 */
export const resolveChangeRequestScopeNodeIds = async (
  changeRequestId: string,
): Promise<string[] | null> => {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const [changeRequest] = await db
    .select({
      id: busabaseChangeRequests.id,
      status: busabaseChangeRequests.status,
      updatedAt: busabaseChangeRequests.updatedAt,
    })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, spaceId),
      ),
    )
    .limit(1);
  if (!changeRequest) return null;

  // Share the narrow, actor-independent loader with inbox lists. Reading a
  // single CR (comments, detail, approval) must not fetch every commit payload
  // merely to resolve the same Base/node scope over and over.
  const scopes = await loadCachedChangeRequestScopes(db, [changeRequest]);
  const scope = scopes.get(changeRequestId);
  return scope && !scope.unresolved ? [...scope.nodeIds] : null;
};

const canViewChangeRequest = async (changeRequestId: string): Promise<boolean> => {
  if (getContextIsSpaceManager()) return true;
  const scope = await resolveChangeRequestScopeNodeIds(changeRequestId);
  if (!scope) return false;
  for (const nodeId of scope) {
    if (!(await hasNodePermission(nodeId, "read"))) return false;
  }
  return true;
};

const CHANGE_REQUEST_SCOPE_HINT_BATCH_SIZE = 5_000;

interface ChangeRequestScopeHint {
  id: string;
  parentNodeId: string | null;
  parentNodeRef: string | null;
  ref: string | null;
}

/**
 * Bind a text[] as ONE parameter (`= any($1::text[])`) instead of an
 * `in ($1, …, $5000)` list: thousands of bind parameters cost parse/plan time on
 * every call and give the planner a different statement shape per batch size.
 */
const anyText = (column: AnyColumn, values: readonly string[]): SQL =>
  sql`${column} = any(${sql.param([...values])}::text[])`;

/**
 * Resolve the actor-independent node scope of each change request, straight
 * from the database (no cache).
 *
 *  1. ONE narrow scan of `busabase_operations`: DISTINCT
 *     `(changeRequestId, nodeId, baseId)`. A 1,000-row bulk proposal against one
 *     Base collapses to one row, and three narrow columns keep PostgreSQL on an
 *     in-memory HashAggregate. No join to `busabase_bases`: the old join turned
 *     `coalesce(...) is [not] null` into a post-join filter, so the same rows
 *     had to be scanned twice (once per query) with nothing indexable.
 *  2. Unresolved operations (neither node nor Base — normally a pending
 *     node_create) are only fetched for the change requests step 1 flagged,
 *     through the existing `(change_request_id, position)` index — a handful of
 *     CRs instead of re-scanning every operation of the batch.
 *  3. Base → node is resolved once on the distinct Base ids.
 */
const loadChangeRequestScopes = async (
  db: Awaited<ReturnType<typeof getDb>>,
  changeRequestIds: readonly string[],
): Promise<Map<string, ChangeRequestScope>> => {
  const spaceId = getContextSpaceId();
  const operationRows = await db
    .selectDistinct({
      changeRequestId: busabaseOperations.changeRequestId,
      nodeId: busabaseOperations.nodeId,
      baseId: busabaseOperations.baseId,
    })
    .from(busabaseOperations)
    .where(
      and(
        eq(busabaseOperations.spaceId, spaceId),
        anyText(busabaseOperations.changeRequestId, changeRequestIds),
      ),
    );

  const baseIds = new Set<string>();
  const unresolvedChangeRequestIds = new Set<string>();
  for (const row of operationRows) {
    if (row.nodeId) continue;
    if (row.baseId) baseIds.add(row.baseId);
    else unresolvedChangeRequestIds.add(row.changeRequestId);
  }

  const unresolvedOperations: {
    changeRequestId: string;
    headCommitId: string;
    operation: OperationPO["operation"];
  }[] = [];
  const unresolvedIdList = [...unresolvedChangeRequestIds];
  for (
    let offset = 0;
    offset < unresolvedIdList.length;
    offset += CHANGE_REQUEST_SCOPE_HINT_BATCH_SIZE
  ) {
    const batch = unresolvedIdList.slice(offset, offset + CHANGE_REQUEST_SCOPE_HINT_BATCH_SIZE);
    unresolvedOperations.push(
      ...(await db
        .select({
          changeRequestId: busabaseOperations.changeRequestId,
          headCommitId: busabaseOperations.headCommitId,
          operation: busabaseOperations.operation,
        })
        .from(busabaseOperations)
        .where(
          and(
            eq(busabaseOperations.spaceId, spaceId),
            anyText(busabaseOperations.changeRequestId, batch),
            isNull(busabaseOperations.nodeId),
            isNull(busabaseOperations.baseId),
          ),
        )
        // Declared temp refs must be seen in operation order.
        .orderBy(asc(busabaseOperations.changeRequestId), asc(busabaseOperations.position))),
    );
  }

  // Space-scoped on purpose: a Base from another tenant must never lend its
  // node as scope — such an operation leaves the change request unresolved.
  const baseNodeIds = new Map<string, string>();
  const baseIdList = [...baseIds];
  for (let offset = 0; offset < baseIdList.length; offset += CHANGE_REQUEST_SCOPE_HINT_BATCH_SIZE) {
    const batch = baseIdList.slice(offset, offset + CHANGE_REQUEST_SCOPE_HINT_BATCH_SIZE);
    const baseRows = await db
      .select({ id: busabaseBases.id, nodeId: busabaseBases.nodeId })
      .from(busabaseBases)
      .where(and(eq(busabaseBases.spaceId, spaceId), anyText(busabaseBases.id, batch)));
    for (const row of baseRows) baseNodeIds.set(row.id, row.nodeId);
  }

  // Only unresolved operations (normally pending node creates) need scope
  // hints from the head commit. Base-backed bulk payloads remain untouched.
  const scopeCommitIds = [
    ...new Set(unresolvedOperations.map((operation) => operation.headCommitId)),
  ];
  const scopeHintRows: ChangeRequestScopeHint[] = [];
  for (
    let offset = 0;
    offset < scopeCommitIds.length;
    offset += CHANGE_REQUEST_SCOPE_HINT_BATCH_SIZE
  ) {
    const commitIds = scopeCommitIds.slice(offset, offset + CHANGE_REQUEST_SCOPE_HINT_BATCH_SIZE);
    scopeHintRows.push(
      ...(await db
        .select({
          id: busabaseCommits.id,
          // Keep the previous `typeof value === "string"` semantics. Bare
          // `->>` would stringify malformed values into scope identifiers.
          parentNodeId: sql<string | null>`case
            when jsonb_typeof(${busabaseCommits.payload}->'parentNodeId') = 'string'
              then ${busabaseCommits.payload}->>'parentNodeId'
            end`,
          parentNodeRef: sql<string | null>`case
            when jsonb_typeof(${busabaseCommits.payload}->'parentNodeRef') = 'string'
              then ${busabaseCommits.payload}->>'parentNodeRef'
            end`,
          ref: sql<string | null>`case
            when jsonb_typeof(${busabaseCommits.payload}->'ref') = 'string'
              then ${busabaseCommits.payload}->>'ref'
            end`,
        })
        .from(busabaseCommits)
        .where(and(eq(busabaseCommits.spaceId, spaceId), anyText(busabaseCommits.id, commitIds)))),
    );
  }
  const scopeHintsByCommitId = new Map(scopeHintRows.map((row) => [row.id, row]));

  const nodeIdsByChangeRequest = new Map<string, Set<string>>();
  const unresolved = new Set<string>();
  const scopeOf = (changeRequestId: string) => {
    const scope = nodeIdsByChangeRequest.get(changeRequestId) ?? new Set<string>();
    nodeIdsByChangeRequest.set(changeRequestId, scope);
    return scope;
  };
  for (const row of operationRows) {
    if (row.nodeId) {
      scopeOf(row.changeRequestId).add(row.nodeId);
    } else if (row.baseId) {
      const baseNodeId = baseNodeIds.get(row.baseId);
      if (baseNodeId) scopeOf(row.changeRequestId).add(baseNodeId);
      else {
        scopeOf(row.changeRequestId);
        unresolved.add(row.changeRequestId);
      }
    }
  }
  const refsByChangeRequest = new Map<string, Set<string>>();
  for (const operation of unresolvedOperations) {
    const scope = scopeOf(operation.changeRequestId);
    const refs = refsByChangeRequest.get(operation.changeRequestId) ?? new Set<string>();
    const scopeHints = scopeHintsByCommitId.get(operation.headCommitId);
    if (scopeHints?.parentNodeId) scope.add(scopeHints.parentNodeId);
    else if (scopeHints?.parentNodeRef && refs.has(scopeHints.parentNodeRef)) {
      // The earlier declaration's existing parent already anchors this new subtree.
    } else if (operation.operation === "node_create" && !scopeHints?.parentNodeRef) {
      scope.add(rootNodeIdForSpace(spaceId));
    } else unresolved.add(operation.changeRequestId);
    if (scopeHints?.ref) refs.add(scopeHints.ref);
    refsByChangeRequest.set(operation.changeRequestId, refs);
  }

  const scopes = new Map<string, ChangeRequestScope>();
  for (const changeRequestId of changeRequestIds) {
    const nodeIds = nodeIdsByChangeRequest.get(changeRequestId);
    scopes.set(changeRequestId, {
      nodeIds: nodeIds ? [...nodeIds] : [],
      // No operations at all, or nothing provable, means no scope to show.
      unresolved: unresolved.has(changeRequestId) || !nodeIds || nodeIds.size === 0,
    });
  }
  return scopes;
};

const scopeCacheCandidateOf = (row: { id: string }): ScopeCacheCandidate => {
  const { status, updatedAt } = row as { status?: unknown; updatedAt?: unknown };
  return {
    id: row.id,
    status: typeof status === "string" ? status : undefined,
    updatedAt: updatedAt instanceof Date ? updatedAt : undefined,
  };
};

/** Reuse only settled terminal scopes; node ACLs are always checked by callers. */
const loadCachedChangeRequestScopes = async (
  db: Awaited<ReturnType<typeof getDb>>,
  rows: readonly { id: string }[],
): Promise<Map<string, ChangeRequestScope>> => {
  const spaceId = getContextSpaceId();
  const nowMs = Date.now();
  const scopes = new Map<string, ChangeRequestScope>();
  const cacheKeys = new Map<string, string>();
  const missingIds: string[] = [];
  for (const row of rows) {
    if (scopes.has(row.id) || cacheKeys.has(row.id)) continue;
    const key = changeRequestScopeCacheKey(spaceId, scopeCacheCandidateOf(row), nowMs);
    const cached = key ? getCachedChangeRequestScope(key) : undefined;
    if (cached) {
      scopes.set(row.id, cached);
      continue;
    }
    if (key) cacheKeys.set(row.id, key);
    missingIds.push(row.id);
  }
  const uniqueMissingIds = [...new Set(missingIds)];
  for (let offset = 0; offset < uniqueMissingIds.length; offset += CHANGE_REQUEST_ACL_BATCH_SIZE) {
    const loaded = await loadChangeRequestScopes(
      db,
      uniqueMissingIds.slice(offset, offset + CHANGE_REQUEST_ACL_BATCH_SIZE),
    );
    for (const [changeRequestId, scope] of loaded) {
      scopes.set(changeRequestId, scope);
      const key = cacheKeys.get(changeRequestId);
      if (key) setCachedChangeRequestScope(key, scope);
    }
  }

  return scopes;
};

// Constrained to `{ id }` rather than the full ChangeRequestPO on purpose: the
// body only ever reads `row.id`, and callers that are merely tallying should be
// free to select three columns instead of paying for whole rows. Rows that also
// carry `status` + `updatedAt` let settled, terminal change requests reuse a
// cached node scope (see change-request-scope-cache.ts) instead of re-reading
// their operations; node VISIBILITY is still evaluated fresh on every call.
export const filterVisibleChangeRequestRows = async <T extends { id: string }>(
  rows: T[],
): Promise<T[]> => {
  if (rows.length === 0 || getContextIsSpaceManager()) return rows;
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const scopes = await loadCachedChangeRequestScopes(db, rows);

  const allNodeIds = [
    ...new Set([...scopes.values()].flatMap((scope) => (scope.unresolved ? [] : scope.nodeIds))),
  ];
  const visibleNodeIds = new Set<string>();
  for (let offset = 0; offset < allNodeIds.length; offset += CHANGE_REQUEST_ACL_BATCH_SIZE) {
    const batch = allNodeIds.slice(offset, offset + CHANGE_REQUEST_ACL_BATCH_SIZE);
    const nodeRows = await db
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(
        and(
          eq(busabaseNodes.spaceId, spaceId),
          anyText(busabaseNodes.id, batch),
          buildNodeVisibilityCondition(db),
        ),
      );
    for (const node of nodeRows) visibleNodeIds.add(node.id);
  }
  // The workspace root is always visible to a member, but only
  // `getEffectiveNodeLevel` carries that special case — the SQL visibility
  // condition above filters the root out in Restricted mode (its
  // `effective_visibility` is NULL). Without this line a root-scoped change
  // request (create-at-top-level) vanishes from every member's inbox LIST —
  // including its own author's — while the detail page, review and merge all
  // work by direct link, because those run through `getEffectiveNodeLevel`.
  // Members are the intended approvers of root proposals now, so the listing
  // has to agree with the gate. Anonymous visitors keep their share-only
  // view — the root special case has never applied to them.
  if (!isAnonymousVisitor()) {
    visibleNodeIds.add(rootNodeIdForSpace(spaceId));
  }
  return rows.filter((row) => {
    const scope = scopes.get(row.id);
    return (
      scope !== undefined &&
      !scope.unresolved &&
      scope.nodeIds.length > 0 &&
      scope.nodeIds.every((nodeId) => visibleNodeIds.has(nodeId))
    );
  });
};

export const assertChangeRequestPermission = async (
  changeRequestId: string,
  required: "read" | "changeRequest" | "write" | "manage",
): Promise<void> => {
  const scope = await resolveChangeRequestScopeNodeIds(changeRequestId);
  if (!scope) throw changeRequestNotFound(changeRequestId);
  for (const nodeId of scope) {
    try {
      await assertNodePermission(nodeId, required);
    } catch (error) {
      if (error instanceof ORPCError && error.code === "FORBIDDEN") {
        throw new ORPCError("FORBIDDEN", {
          message: `Requires ${required} workspace access or ${required} access on every target node`,
        });
      }
      throw error;
    }
  }
};

/**
 * Approval gate for a whole ChangeRequest — review and merge.
 *
 * Workspace `manage` (owner/admin) passes without a per-node walk. Everyone
 * else must hold `write` on EVERY node the CR touches. That is what makes
 * delegation possible: give someone `manage` on the Finance folder and they can
 * approve proposals against Finance, without having to be a workspace admin —
 * which previously was the only way, so "you own this folder" could not include
 * "you approve changes to it".
 *
 * The shortcut is deliberately `manage` and NOT `write`, even though `write` is
 * what the per-node walk asks for. A `member`'s workspace baseline IS `write`
 * (`permissionLevelForSpaceRole`), so a `write` shortcut here would hand every
 * member a pass on the node walk entirely — including for change requests
 * against a private folder they were granted `read` on, or one they cannot see
 * at all. Reading the baseline instead of the node is only safe at the tier no
 * node grant can reach, and that tier is `manage`. The member's `write` still
 * gets them through the walk below wherever it genuinely applies (every node
 * they can see by default, the workspace root included) — it just has to go
 * through the node ACL to get there.
 *
 * All-or-nothing on purpose. A CR that reaches outside the actor's scope is
 * refused whole; it is never partially merged, because a half-applied CR is not
 * a state the review model has any way to express.
 */
const assertCanApproveChangeRequest = async (changeRequestId: string): Promise<void> => {
  if (hasFormSubmissionMergeAuthorization(changeRequestId)) return;
  await assertNotHeldForSomebodyElse(changeRequestId);
  if (hasWorkspacePermission("manage")) return;
  await assertChangeRequestPermission(changeRequestId, "write");
};

/**
 * Which of these the caller could approve, by the rule above. For lists: each
 * node is judged once, however many of the changes touch it.
 */
export const filterApprovableChangeRequests = async (
  changeRequestIds: readonly string[],
): Promise<Set<string>> => {
  if (changeRequestIds.length === 0 || hasWorkspacePermission("manage")) {
    return new Set(changeRequestIds);
  }
  const db = await getDb();
  const rows = await db
    .select({
      id: busabaseChangeRequests.id,
      status: busabaseChangeRequests.status,
      updatedAt: busabaseChangeRequests.updatedAt,
    })
    .from(busabaseChangeRequests)
    .where(
      and(
        inArray(busabaseChangeRequests.id, [...changeRequestIds]),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    );
  const scopes = await loadCachedChangeRequestScopes(db, rows);
  const verdicts = new Map<string, Promise<boolean>>();
  const mayWrite = (nodeId: string) => {
    const known = verdicts.get(nodeId) ?? hasNodePermission(nodeId, "write");
    verdicts.set(nodeId, known);
    return known;
  };
  const approvable = new Set<string>();
  for (const [changeRequestId, scope] of scopes) {
    if (scope.unresolved) continue;
    const mayWriteAll = (await Promise.all([...scope.nodeIds].map(mayWrite))).every(Boolean);
    if (mayWriteAll) approvable.add(changeRequestId);
  }
  return approvable;
};

/**
 * A draft prepared for a task waits for the person who has the task. Until they
 * say yes nobody else decides about it, whatever their role, nor does their agent.
 */
const assertNotHeldForSomebodyElse = async (changeRequestId: string): Promise<void> => {
  const db = await getDb();
  const [change] = await db
    .select({ heldFor: busabaseChangeRequests.heldFor })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!change?.heldFor) return;
  if (change.heldFor === mineActorId()) {
    if (!isAgentRequest()) return;
    // The way with a yes in it is on the task; this one would go around it.
    throw new ORPCError("FORBIDDEN", {
      message:
        "This draft waits for the yes of the person you work for. Tell them what it changes, then say yes on the task (tasks approve). To rework it, revise the draft",
      data: { reason: "held_for_task" },
    });
  }
  throw new ORPCError("FORBIDDEN", {
    message:
      "This is a draft for somebody's task. It can be reviewed once the person who has the task says yes to it",
    data: { reason: "held_for_task" },
  });
};

/**
 * Non-throwing form of `assertCanApproveChangeRequest`, so the review UI can
 * hide approve / request-changes / merge / close for a viewer the server would
 * refuse (e.g. the proposer holding only a `changeRequest` grant). Only a
 * FORBIDDEN answers `false`; anything else (not found, infra) still throws.
 */
export const canApproveChangeRequest = async (changeRequestId: string): Promise<boolean> => {
  try {
    await assertCanApproveChangeRequest(changeRequestId);
    return true;
  } catch (error) {
    if (error instanceof ORPCError && error.code === "FORBIDDEN") return false;
    throw error;
  }
};

/**
 * The request author may withdraw their own pending proposal with
 * `changeRequest` access. This deliberately remains narrower than review:
 * authors cannot approve, reject, or merge any request through this path.
 */
const assertCanCloseChangeRequest = async (changeRequestId: string): Promise<void> => {
  try {
    await assertCanApproveChangeRequest(changeRequestId);
    return;
  } catch (error) {
    if (!(error instanceof ORPCError) || error.code !== "FORBIDDEN") throw error;
  }

  await ensureReady();
  const db = await getDb();
  const [changeRequest] = await db
    .select({ submittedBy: busabaseChangeRequests.submittedBy })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!changeRequest) throw changeRequestNotFound(changeRequestId);
  if (changeRequest.submittedBy !== mineActorId()) {
    throw new ORPCError("FORBIDDEN", {
      message: "Only a reviewer or the request author may close this change request",
    });
  }
  await assertChangeRequestPermission(changeRequestId, "changeRequest");
};

/** Non-throwing close gate for the detail UI. */
export const canCloseChangeRequest = async (changeRequestId: string): Promise<boolean> => {
  try {
    await assertCanCloseChangeRequest(changeRequestId);
    return true;
  } catch (error) {
    if (error instanceof ORPCError && error.code === "FORBIDDEN") return false;
    throw error;
  }
};

export const reviewChangeRequest = async (
  changeRequestId: string,
  input: z.infer<typeof reviewInputSchema>,
  /**
   * `automatic`: the permission-aware self-approval a direct write performs
   * right before merging its own Change Request (record/view/content
   * auto-merge). It is bookkeeping, not a vote — so it neither subscribes the
   * "reviewer" nor tells participants someone reviewed.
   *
   * `unchangedSince`: only if nobody has reworked it since then.
   *
   * `mentionedIds`: people who hear about it from the comment it is posted as.
   */
  options: { automatic?: boolean; unchangedSince?: Date; mentionedIds?: string[] } = {},
) => {
  await assertCanApproveChangeRequest(changeRequestId);
  await ensureReady();
  const db = await getDb();
  const parsed = reviewInputSchema.parse(input);
  const [changeRequest] = await db
    .select()
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!changeRequest) {
    throw changeRequestNotFound(changeRequestId);
  }
  // Idempotent ONLY for a re-affirming "approved" on an already-merged CR:
  // structural CRs auto-merge on create, so a caller still following the old
  // create→review→merge flow (e.g. the CLI/skills) must not error on that
  // harmless repeat. "rejected" is a different story — the merge already
  // happened and nothing about it is reversible via review, so silently
  // no-op'ing it the same way would tell the caller their rejection "worked"
  // when it did nothing at all. Surface that explicitly instead.
  if (changeRequest.status === "merged") {
    if (parsed.verdict !== "approved") {
      throw changeRequestConflict(
        "Cannot reject: this ChangeRequest has already been merged and cannot be reversed via review. Use a delete/restore ChangeRequest to undo merged changes instead.",
      );
    }
    const already = await loadMergedChangeRequest(changeRequest.id);
    if (!already) {
      throw new Error("Failed to load merged changeRequest");
    }
    return already;
  }
  if (changeRequest.status !== "in_review" && changeRequest.status !== "changes_requested") {
    throw changeRequestConflict(`ChangeRequest is not reviewable: ${changeRequest.status}`);
  }

  // Locked while the vote is counted, so that it is never cast on a ChangeRequest
  // that was closed, called off or reworked in the meantime.
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(busabaseChangeRequests)
      .where(eq(busabaseChangeRequests.id, changeRequest.id))
      .for("no key update");
    if (current?.status !== "in_review" && current?.status !== "changes_requested") {
      throw changeRequestConflict(`ChangeRequest is not reviewable: ${current?.status}`);
    }
    if (
      options.unchangedSince &&
      current.updatedAt.getTime() !== options.unchangedSince.getTime()
    ) {
      throw changeRequestConflict("It was reworked at the same moment");
    }
    const operationKinds = await tx
      .select()
      .from(busabaseOperations)
      .where(eq(busabaseOperations.changeRequestId, changeRequest.id));
    if (operationKinds.length === 0) {
      throw changeRequestBadRequest(`ChangeRequest has no operations: ${changeRequest.id}`);
    }
    const visibleOperationHeads = Object.fromEntries(
      operationKinds.map((item) => [item.id, item.headCommitId]),
    );
    const timestamp = now();
    await tx
      .insert(busabaseReviews)
      .values({
        id: id("rev"),
        changeRequestId: changeRequest.id,
        reviewerId: hasFormSubmissionMergeAuthorization(changeRequest.id)
          ? "system:form-submission"
          : resolveActorId(CURRENT_USER_ID),
        verdict: parsed.verdict,
        reason: parsed.reason ?? null,
        visibleOperationHeads,
        createdAt: timestamp,
      })
      .onConflictDoUpdate({
        target: [busabaseReviews.changeRequestId, busabaseReviews.reviewerId],
        set: {
          verdict: parsed.verdict,
          reason: parsed.reason ?? null,
          visibleOperationHeads,
          createdAt: timestamp,
        },
      });

    await tx
      .update(busabaseChangeRequests)
      .set({
        status:
          parsed.verdict === "approved"
            ? (await relatedFieldApprovalsSatisfied(tx as unknown as typeof db, current))
              ? "approved"
              : "in_review"
            : "changes_requested",
        rejectedReason: null,
        reviewedAt: timestamp,
        ...(parsed.verdict === "approved" ? { heldFor: null } : {}),
        // Nobody voted: this is one half of a direct write. A draft for a task is not,
        // even here: the person who has the task said yes to it.
        ...(options.automatic && !current.taskId
          ? { sourceMeta: { ...current.sourceMeta, autoApproved: true } }
          : {}),
        updatedAt: timestamp,
      })
      .where(eq(busabaseChangeRequests.id, changeRequest.id));
  });
  await insertAuditEvent(db, {
    action: "change_request.reviewed",
    actorId: CURRENT_USER_ID,
    baseId: changeRequest.baseId,
    changeRequestId: changeRequest.id,
    metadata: {
      verdict: parsed.verdict,
      // A later vote replaces this one in the reviews; what was asked for stays here.
      ...(parsed.verdict !== "approved" && parsed.reason ? { reason: parsed.reason } : {}),
    },
  });
  if (parsed.verdict !== "approved") {
    notifyAgentOfChangeRequest(changeRequest.id, "changes_requested");
    await settleTaskOf(changeRequest.id);
  } else if (changeRequest.heldFor && changeRequest.taskId) {
    // Saying yes on the review page is the same yes as on the task.
    await letTaskAwaitReview(changeRequest.taskId);
  }
  if (!options.automatic) {
    await announceChangeRequestReviewed({
      changeRequestId: changeRequest.id,
      reviewerId: resolveActorId(CURRENT_USER_ID),
      verdict: parsed.verdict,
      mentionedIds: options.mentionedIds ?? [],
    });
  }

  const updated = hasFormSubmissionMergeAuthorization(changeRequest.id)
    ? await loadMergedChangeRequest(changeRequest.id)
    : await getChangeRequest(changeRequest.id);
  if (!updated) {
    throw new Error("Failed to review changeRequest");
  }
  return updated;
};

// ── Auto-merge (structural ops) ─────────────────────────────────────────────
//
// Every content-tree mutation flows through a ChangeRequest so it is auditable,
// reviewable, and revertable. STRUCTURAL / administrative ops (folder / base /
// doc / skill scaffolding, schema convenience, destructive admin) don't need a
// human in the loop — they auto-merge here, but still leave a first-class merged
// CR. CONTENT ops (record_*) — the reviewable material busabase exists to gate —
// never take this path; they keep the human review loop.

/**
 * Reviewer id stamped on the auto-approval row so history is honest that the
 * merge was machine-driven, not a human approval. Not a real user — `reviewerId`
 * is a plain text column (no FK), and the one-vote-per-CR unique index is keyed
 * by reviewer, so this never collides with a later human vote.
 */
export const AUTO_MERGE_REVIEWER_ID = "system:auto-merge";

/** True when any operation is reviewable content (a record change). */
const changeRequestHasContentOps = (operations: OperationPO[]): boolean =>
  operations.some(
    (op) => op.operation.startsWith("record_") && !op.operation.startsWith("record_layout_"),
  );

/**
 * Approve `changeRequestId` as the system reviewer and merge it in one step — the
 * structural-op fast path that keeps `createBase` / `createDoc` / … feeling
 * instant while still recording a merged CR. Refuses to touch a CR that carries
 * any content (record) operation, so content review can never be bypassed here.
 * Returns the same `_mergeChangeRequest` result (CR now `merged`, plus any
 * materialized record/view), so callers can hydrate the created VO.
 */
export const autoApproveAndMerge = async (
  changeRequestId: string,
  reason = "Auto-merged: structural change",
) => {
  // Same node-scoped gate as the user-facing merge. The flat workspace check
  // that used to be here contradicted the caller: `shouldAutoMerge` says yes on
  // the strength of node-level `write`, so a member holding a folder grant was
  // routed into this fast path and then refused by it.
  await assertCanApproveChangeRequest(changeRequestId);
  await ensureReady();
  const db = await getDb();
  const [changeRequest] = await db
    .select()
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!changeRequest) {
    throw changeRequestNotFound(changeRequestId);
  }
  if (changeRequest.status !== "in_review" && changeRequest.status !== "changes_requested") {
    throw changeRequestConflict(`ChangeRequest is not auto-mergeable: ${changeRequest.status}`);
  }
  if (relatedFieldRequiredApprovals(changeRequest) > 1) {
    throw changeRequestBadRequest("This paired relation requires multiple human approvals.");
  }

  const operations = await db
    .select()
    .from(busabaseOperations)
    .where(eq(busabaseOperations.changeRequestId, changeRequest.id));
  if (operations.length === 0) {
    throw changeRequestBadRequest(`ChangeRequest has no operations: ${changeRequest.id}`);
  }
  // Safety net for F2: a content CR must never auto-merge, whatever the caller.
  if (changeRequestHasContentOps(operations)) {
    throw changeRequestBadRequest("Refusing to auto-merge a content (record) change request");
  }

  const timestamp = now();
  await db
    .insert(busabaseReviews)
    .values({
      id: id("rev"),
      changeRequestId: changeRequest.id,
      reviewerId: AUTO_MERGE_REVIEWER_ID,
      verdict: "approved",
      reason,
      visibleOperationHeads: {},
      createdAt: timestamp,
    })
    .onConflictDoUpdate({
      target: [busabaseReviews.changeRequestId, busabaseReviews.reviewerId],
      set: { verdict: "approved", reason, createdAt: timestamp },
    });
  const claimed = await db
    .update(busabaseChangeRequests)
    .set({
      status: "approved",
      rejectedReason: null,
      sourceMeta: { ...changeRequest.sourceMeta, autoApproved: true },
      reviewedAt: timestamp,
      updatedAt: timestamp,
    })
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequest.id),
        inArray(busabaseChangeRequests.status, ["in_review", "changes_requested"]),
      ),
    )
    .returning();
  if (claimed.length === 0) return mergeChangeRequest(changeRequest.id, { automatic: true });
  await insertAuditEvent(db, {
    action: "change_request.reviewed",
    actorId: CURRENT_USER_ID,
    baseId: changeRequest.baseId,
    changeRequestId: changeRequest.id,
    metadata: { verdict: "approved", auto: true },
  });

  return mergeChangeRequest(changeRequest.id, { automatic: true });
};

/**
 * Shared tail for every "propose a ChangeRequest" logic function: decide, then
 * either merge it now or leave it for a human — and emit the pending-review
 * signal ONLY on the review-first branch.
 *
 * That last part is the reason this is a helper rather than four copies. A
 * caller that publishes the notification before deciding pings a reviewer's
 * inbox about a change request that is merged microseconds later and never
 * becomes reviewable — a phantom notification. Routing every caller through
 * here makes that ordering impossible to get wrong.
 *
 * The permission check is node-scoped on purpose (not `mergeChangeRequest`'s own
 * workspace-level check): an actor restricted by node ACL must not auto-merge
 * onto a node they only hold `changeRequest` on, even with a broadly-scoped key.
 */
export const finalizeChangeRequest = async (args: {
  changeRequestId: string;
  /** Node whose `write` level gates the auto-merge (usually the Base's node). */
  nodeId: string;
  /** Tri-state: unset = permission-aware, true = merge if allowed, false = force review. */
  requestedAutoMerge: boolean | undefined;
  submittedBy: string;
  /** Base the change request belongs to, for the pending-review event. */
  baseId: string | null;
  /** Used only in the "should never happen" error message. */
  label: string;
  /**
   * Which merge path to take. `structural` uses `autoApproveAndMerge`, whose F2
   * safety net refuses any CR carrying a `record_*` operation. A CR that DOES
   * carry record operations (the bulk record endpoint) must therefore say
   * `content` and go through review+merge — exactly the pair the single-record
   * endpoint has always used. Getting this wrong is loud, not silent: the
   * structural path throws "Refusing to auto-merge a content (record) change
   * request" rather than quietly merging.
   */
  kind: "structural" | "content";
}): Promise<ChangeRequestVO> => {
  const autoMerge = shouldAutoMerge(
    args.requestedAutoMerge,
    await hasNodePermission(args.nodeId, "write", args.submittedBy),
  );

  if (autoMerge) {
    if (args.kind === "content") {
      await reviewChangeRequest(args.changeRequestId, { verdict: "approved" }, { automatic: true });
      const merged = await mergeChangeRequest(args.changeRequestId, { automatic: true });
      return merged.changeRequest;
    }
    const merged = await autoApproveAndMerge(args.changeRequestId);
    return merged.changeRequest;
  }

  await publishChangeRequestPendingReview({
    spaceId: getContextSpaceId(),
    baseId: args.baseId,
    changeRequestId: args.changeRequestId,
    submittedBy: resolveActorId(args.submittedBy),
  });

  const changeRequest = await getChangeRequest(args.changeRequestId);
  if (!changeRequest) {
    throw new Error(`Failed to create ${args.label} change request`);
  }
  return changeRequest;
};

/**
 * Record an already-performed structural mutation as a **merged** ChangeRequest —
 * so a direct write (`createBase`/`createDoc`/`createSkill`, `createBaseField`,
 * `updateDocBody`) still leaves a first-class, auditable, history-visible CR
 * without re-running the merge (the rows already exist; the per-type materializers
 * are NOT input-parity with the direct writes — a doc's body / a base's exact
 * fields would be lost). Writes the same ledger shape the create→auto-merge path
 * produces (CR + commit + merged operation + system review + the three CR audit
 * events), so history/UI render it identically. This is what replaces the old
 * bespoke `base.created` / `doc.created` / `skill.created` / `field.created` /
 * `doc.updated` audit actions.
 */
const metadataStringArray = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export const recordMergedOperation = async (args: {
  operation: OperationPO["operation"];
  targetType: "node" | "base";
  nodeId?: string | null;
  baseId?: string | null;
  fields: Record<string, unknown>;
  message: string;
  submittedBy: string;
  sourceMeta?: Record<string, unknown>;
  reviewPolicySnapshot?: Record<string, unknown>;
  mergeSummary?: Record<string, unknown>;
  auditMetadata?: Record<string, unknown>;
}): Promise<string> => {
  const db = await getDb();
  const timestamp = now();
  const changeRequestId = id("crq");
  const operationId = id("opr");
  const commitId = id("cmt");
  const nodeId = args.nodeId ?? null;
  const baseId = args.baseId ?? null;
  const mergeSummary = args.mergeSummary ?? {};

  await db.insert(busabaseChangeRequests).values({
    id: changeRequestId,
    baseId,
    targetType: args.targetType,
    nodeId,
    status: "merged",
    submittedBy: args.submittedBy,
    sourceMeta: withContextSourceMeta({ ...(args.sourceMeta ?? {}), autoMerged: true }),
    reviewPolicySnapshot: args.reviewPolicySnapshot ?? { kind: "single", requiredApprovals: 1 },
    mergeSummary,
    rejectedReason: null,
    reviewedAt: timestamp,
    mergedAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await insertCommit(db, {
    id: commitId,
    baseId,
    targetType: args.targetType,
    nodeId,
    operationId,
    parentCommitId: null,
    payload: args.fields,
    operation: args.operation,
    message: args.message,
    author: args.submittedBy,
    createdAt: timestamp,
  });
  await db.insert(busabaseOperations).values({
    id: operationId,
    changeRequestId,
    baseId,
    targetType: args.targetType,
    nodeId,
    operation: args.operation,
    status: "merged",
    targetRecordId: null,
    targetViewId: null,
    filePath: null,
    sourceRecordId: null,
    sourceCommitId: null,
    baseCommitId: null,
    headCommitId: commitId,
    deleteMode: "archive",
    mergedRecordId: null,
    mergedViewId: null,
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.insert(busabaseReviews).values({
    id: id("rev"),
    changeRequestId,
    reviewerId: AUTO_MERGE_REVIEWER_ID,
    verdict: "approved",
    reason: "Auto-merged: structural change",
    visibleOperationHeads: {},
    createdAt: timestamp,
  });

  await insertAuditEvent(db, {
    action: "change_request.created",
    actorId: args.submittedBy,
    baseId,
    changeRequestId,
    metadata: { operation: args.operation, autoMerged: true, ...(args.auditMetadata ?? {}) },
  });
  await insertAuditEvent(db, {
    action: "change_request.reviewed",
    actorId: CURRENT_USER_ID,
    baseId,
    changeRequestId,
    metadata: { verdict: "approved", auto: true },
  });
  await insertAuditEvent(db, {
    action: "change_request.merged",
    actorId: CURRENT_USER_ID,
    baseId,
    changeRequestId,
    metadata: { operation: args.operation, ...mergeSummary },
  });
  await publishBusabaseLiveEvent({
    kind: "change_request.merged",
    spaceId: getContextSpaceId(),
    actorId: args.submittedBy,
    changeRequestId,
    baseId,
    nodeIds: [
      ...new Set([
        ...(args.targetType === "node" && nodeId ? [nodeId] : []),
        ...metadataStringArray(mergeSummary.mergedNodeIds),
      ]),
    ],
    recordIds: metadataStringArray(mergeSummary.recordIds),
    viewIds: metadataStringArray(mergeSummary.viewIds),
    operationCount: 1,
  });
  // A direct write is a merged change nobody reviewed: subscribes the writer
  // (this is how a direct create subscribes its creator) and tells the node's
  // subscribers, coalesced on the host side.
  await announceChangeRequestMerged({
    changeRequestId,
    submittedBy: args.submittedBy,
    mergedNodeIds: [
      ...(nodeId ? [nodeId] : []),
      ...metadataStringArray(mergeSummary.mergedNodeIds),
    ],
    automatic: true,
    actorId: args.submittedBy,
  });
  return changeRequestId;
};

/** `recordMergedOperation` specialized to a node_create (base/doc/skill/folder). */
export const recordMergedNodeCreate = async (args: {
  nodeId: string;
  baseId?: string | null;
  nodeType: string;
  slug: string;
  name: string;
  description?: string;
  parentNodeId: string;
  metadata?: Record<string, unknown>;
  message: string;
  submittedBy: string;
}): Promise<string> =>
  recordMergedOperation({
    operation: "node_create",
    targetType: "node",
    nodeId: args.nodeId,
    baseId: args.baseId ?? null,
    fields: {
      kind: "create",
      nodeType: args.nodeType,
      parentNodeId: args.parentNodeId,
      slug: args.slug,
      name: args.name,
      description: args.description ?? "",
      metadata: args.metadata ?? {},
    },
    message: args.message,
    submittedBy: args.submittedBy,
    sourceMeta: withContextSourceMeta({ subject: "node_tree" }),
    mergeSummary: { mergedNodeIds: [args.nodeId] },
    auditMetadata: { nodeType: args.nodeType },
  });

/**
 * Create a PENDING (`in_review`) node_create ChangeRequest — the review-first
 * counterpart to `recordMergedNodeCreate`. This is what `createBase` /
 * `createDoc` / `createFileNode` / `createFileTreeNode` call by DEFAULT (no
 * `autoMerge: true`): nothing is materialized — no node/base/doc row, no
 * storage write — until a human (or an explicit `autoMerge: true` caller)
 * approves and merges it, exactly like the Dashboard's "New" modal default.
 * Reuses the generic `node_create` operation + the same per-type materializer
 * (`getMaterializer`) that the Dashboard's `nodes.createChangeRequest` path
 * merges through, so a merged CR from either path produces identical rows.
 * Returns the pending ChangeRequestVO (its `node`/`base` are null until merged).
 */
export const recordPendingNodeCreate = async (args: {
  nodeType: BusabaseNodeType;
  slug: string;
  name: string;
  description?: string;
  parentNodeId: string;
  metadata?: Record<string, unknown>;
  fields?: NodeCreateFields["fields"];
  body?: string;
  initialFiles?: NodeCreateFields["initialFiles"];
  mergeMode?: NodeCreateFields["mergeMode"];
  defaultView?: NodeCreateFields["defaultView"];
  /** Extra keys merged into this CR's `sourceMeta` bag (e.g. upload-safety's
   * `skippedGitignorePaths` — see `logic/upload-safety.ts`). */
  sourceMeta?: Record<string, unknown>;
  message: string;
  submittedBy: string;
}): Promise<ChangeRequestVO> => {
  await ensureReady();
  const db = await getDb();
  const submittedBy = resolveActorId(args.submittedBy);
  // ChangeRequest-submission gate (node ACL): proposing a create inside a
  // parent requires `changeRequest` level on that parent.
  await assertNodePermission(args.parentNodeId, "changeRequest", submittedBy);
  await assertNodeSlugAvailable(db, {
    nodeType: args.nodeType,
    slug: args.slug,
  });
  const changeRequestId = id("crq");
  const operationId = id("opr");
  const commitId = id("cmt");
  const timestamp = now();

  const fields: Record<string, unknown> = {
    kind: "create",
    nodeType: args.nodeType,
    parentNodeId: args.parentNodeId,
    slug: args.slug,
    name: args.name,
    description: args.description ?? "",
    metadata: args.metadata ?? {},
    ...(args.fields ? { fields: args.fields } : {}),
    ...(args.body !== undefined ? { body: args.body } : {}),
    ...(args.initialFiles ? { initialFiles: args.initialFiles } : {}),
    ...(args.mergeMode ? { mergeMode: args.mergeMode } : {}),
    ...(args.defaultView !== undefined ? { defaultView: args.defaultView } : {}),
  };

  await db.insert(busabaseChangeRequests).values({
    id: changeRequestId,
    baseId: null,
    targetType: "node",
    nodeId: null,
    status: "in_review",
    submittedBy,
    sourceMeta: withContextSourceMeta({ subject: "node_tree", ...(args.sourceMeta ?? {}) }),
    reviewPolicySnapshot: { kind: "single", requiredApprovals: 1 },
    mergeSummary: {},
    rejectedReason: null,
    reviewedAt: null,
    mergedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await insertCommit(db, {
    id: commitId,
    baseId: null,
    targetType: "node",
    nodeId: null,
    operationId: null,
    parentCommitId: null,
    payload: fields,
    operation: "node_create",
    message: args.message,
    author: submittedBy,
    createdAt: timestamp,
  });
  await db.insert(busabaseOperations).values({
    id: operationId,
    changeRequestId,
    baseId: null,
    targetType: "node",
    nodeId: null,
    operation: "node_create",
    status: "pending",
    targetRecordId: null,
    targetViewId: null,
    filePath: null,
    sourceRecordId: null,
    sourceCommitId: null,
    baseCommitId: null,
    headCommitId: commitId,
    deleteMode: "archive",
    mergedRecordId: null,
    mergedViewId: null,
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.update(busabaseCommits).set({ operationId }).where(eq(busabaseCommits.id, commitId));

  await insertAuditEvent(db, {
    action: "change_request.created",
    actorId: submittedBy,
    baseId: null,
    changeRequestId,
    metadata: { operation: "node_create", nodeType: args.nodeType },
  });
  // Notification only (subscribers of the parent folder hear about a proposed
  // child). Deliberately not `publishChangeRequestPendingReview`: this path has
  // never broadcast the live SSE event, and changing that is out of scope here.
  await announceChangeRequestPendingReview({ changeRequestId, baseId: null, submittedBy });

  const changeRequest = await getChangeRequest(changeRequestId);
  if (!changeRequest) {
    throw new Error(`Failed to create pending node change request: ${changeRequestId}`);
  }
  return changeRequest;
};

export const closeChangeRequest = async (changeRequestId: string, reason?: string) => {
  await assertCanCloseChangeRequest(changeRequestId);
  await ensureReady();
  const db = await getDb();
  const [changeRequest] = await db
    .select()
    .from(busabaseChangeRequests)
    .where(eq(busabaseChangeRequests.id, changeRequestId))
    .limit(1);
  if (!changeRequest) {
    throw changeRequestNotFound(changeRequestId);
  }
  const withdrawnBySubmitter = changeRequest.submittedBy === mineActorId();
  // `conflict` is closable too — the author may abandon an unresolvable conflict.
  if (!["in_review", "changes_requested", "approved", "conflict"].includes(changeRequest.status)) {
    throw changeRequestConflict(`ChangeRequest is not closable: ${changeRequest.status}`);
  }
  const timestamp = now();
  const [closed] = await db
    .update(busabaseChangeRequests)
    .set({
      status: "rejected",
      rejectedReason:
        reason ?? (withdrawnBySubmitter ? "Withdrawn by submitter" : "Closed by reviewer"),
      heldFor: null,
      reviewedAt: timestamp,
      updatedAt: timestamp,
    })
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequest.id),
        // Merged a moment ago, it is in effect and cannot be closed any more.
        eq(busabaseChangeRequests.status, changeRequest.status),
      ),
    )
    .returning();
  if (!closed) {
    throw changeRequestConflict(
      "Somebody decided about this ChangeRequest at the same moment. Read it again",
    );
  }
  await insertAuditEvent(db, {
    action: "change_request.reviewed",
    actorId: CURRENT_USER_ID,
    baseId: changeRequest.baseId,
    changeRequestId: changeRequest.id,
    metadata: { verdict: withdrawnBySubmitter ? "withdrawn" : "closed" },
  });
  await announceChangeRequestRejected({
    changeRequestId: changeRequest.id,
    submittedBy: changeRequest.submittedBy,
    actorId: resolveActorId(CURRENT_USER_ID),
  });
  await settleTaskOf(changeRequest.id);

  const updated = await getChangeRequest(changeRequest.id);
  if (!updated) {
    throw new Error("Failed to close changeRequest");
  }
  return updated;
};

/**
 * How many of a queued change request's operations one task embeds. A bulk
 * change request carries up to 1,000; a poll that only has to say "this needs
 * you" does not need to carry them all — `truncated` + `changeRequestPath` say
 * where the rest is.
 */
export const AGENT_TASK_MAX_OPERATIONS = 20;
/** Tasks per page, and the bound on the historical call that passes no `limit`. */
export const AGENT_TASK_PAGE_SIZE = 100;

export type ListAgentTasksInput = { limit?: number; cursor?: string } | undefined;

/**
 * The agent work queue (`GET /agent/tasks`), oldest first: change requests a
 * reviewer sent back (`changes_requested`), and ones still in review that carry
 * an agent mention.
 *
 * Agents are told to poll this, so it has to stay small however much is
 * waiting. It used to load every open change request in the space (full rows),
 * filter them in JS, then hydrate each queued one with every operation and full
 * field values: 3.5 MB / 2.2 s for eight tasks in one production workspace,
 * nearly all of it long text — twice per operation (proposed value and the
 * value it replaces), and again in `primaryOperation`.
 *
 * Now the queue condition is SQL, the walk is a bounded keyset over it, and
 * each change request is hydrated as a list row: at most
 * {@link AGENT_TASK_MAX_OPERATIONS} operations, values over
 * `LIST_MAX_FIELD_VALUE_BYTES` replaced by the list marker. The task says when
 * that happened (`truncated`, `omittedOperationCount`) and where the complete
 * change request is (`changeRequestPath`); `reviseOperation` refuses a marker
 * sent back as a value, so an agent that copies a preview cannot write it over
 * the real text.
 */
export const listAgentTasks = async (input?: ListAgentTasksInput) => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const pageSize = Math.min(
    Math.max(input?.limit ?? AGENT_TASK_PAGE_SIZE, 1),
    AGENT_TASK_PAGE_SIZE,
  );

  let after: { createdAt: Date; id: string } | null = null;
  if (input?.cursor) {
    const [cursorRow] = await db
      .select({ createdAt: busabaseChangeRequests.createdAt, id: busabaseChangeRequests.id })
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.spaceId, spaceId),
          eq(busabaseChangeRequests.id, input.cursor),
        ),
      )
      .limit(1);
    if (!cursorRow) {
      throw new ORPCError("BAD_REQUEST", {
        message: `Unknown cursor: ${input.cursor}. Pass the \`id\` of the last task on the previous page.`,
      });
    }
    after = cursorRow;
  }

  // Sourced from the mentions table, not a boolean on the comment: an INNER JOIN
  // means a comment that mentions only members never queues a change request.
  const agentMentionExists = exists(
    db
      .select({ one: sql`1` })
      .from(busabaseComments)
      .innerJoin(
        busabaseCommentMentions,
        and(
          eq(busabaseCommentMentions.commentId, busabaseComments.id),
          eq(busabaseCommentMentions.targetType, "agent"),
        ),
      )
      .where(
        and(
          eq(busabaseComments.spaceId, spaceId),
          eq(busabaseComments.changeRequestId, busabaseChangeRequests.id),
        ),
      ),
  );
  const queued = or(
    eq(busabaseChangeRequests.status, "changes_requested"),
    and(eq(busabaseChangeRequests.status, "in_review"), agentMentionExists),
  );

  // Keyset windows over queued rows only; access is still decided by the shared
  // change-request filter, so the queue never shows what the inbox would hide.
  const windowSize = Math.max(pageSize, 20);
  const page: ChangeRequestPO[] = [];
  for (;;) {
    const keyset: SQL | undefined = after
      ? or(
          gt(busabaseChangeRequests.createdAt, after.createdAt),
          and(
            eq(busabaseChangeRequests.createdAt, after.createdAt),
            gt(busabaseChangeRequests.id, after.id),
          ),
        )
      : undefined;
    const candidates: ChangeRequestPO[] = await db
      .select()
      .from(busabaseChangeRequests)
      .where(and(eq(busabaseChangeRequests.spaceId, spaceId), queued, keyset))
      .orderBy(asc(busabaseChangeRequests.createdAt), asc(busabaseChangeRequests.id))
      .limit(windowSize);
    page.push(...(await filterVisibleChangeRequestRows(candidates)));
    const last: ChangeRequestPO | undefined = candidates[candidates.length - 1];
    if (page.length >= pageSize || candidates.length < windowSize || !last) break;
    after = { createdAt: last.createdAt, id: last.id };
  }
  const openChangeRequests = page.slice(0, pageSize);
  if (openChangeRequests.length === 0) {
    return [];
  }

  const changeRequestIds = openChangeRequests.map((changeRequest) => changeRequest.id);
  // A queued task carries WHICH agent was asked (in each comment's `mentions`).
  const aiCommentRows = await db
    .selectDistinct({ comment: busabaseComments })
    .from(busabaseComments)
    .innerJoin(
      busabaseCommentMentions,
      and(
        eq(busabaseCommentMentions.commentId, busabaseComments.id),
        eq(busabaseCommentMentions.targetType, "agent"),
      ),
    )
    .where(
      and(
        eq(busabaseComments.spaceId, spaceId),
        inArray(busabaseComments.changeRequestId, changeRequestIds),
      ),
    )
    .orderBy(asc(busabaseComments.createdAt))
    .then((rows) => rows.map((row) => row.comment));
  const aiCommentsByChangeRequest = new Map<string, (typeof aiCommentRows)[0][]>();
  for (const comment of aiCommentRows) {
    if (!comment.changeRequestId) {
      continue;
    }
    const list = aiCommentsByChangeRequest.get(comment.changeRequestId) ?? [];
    list.push(comment);
    aiCommentsByChangeRequest.set(comment.changeRequestId, list);
  }

  const mentionsByComment = await loadCommentMentions(
    db,
    aiCommentRows.map((comment) => comment.id),
  );
  const allMentionRows = [...mentionsByComment.values()].flat();
  const commentUsers = await resolveUserRefs([
    ...aiCommentRows.map((comment) => comment.authorId),
    ...mentionMemberIds(allMentionRows),
  ]);

  // One batched hydration for the page (it used to be one per task, in parallel).
  const changeRequests = await hydrateChangeRequests(openChangeRequests, {
    maxOperationsPerChangeRequest: AGENT_TASK_MAX_OPERATIONS,
  });

  return openChangeRequests.map((changeRequestRow, index) => {
    const changeRequest = changeRequests[index] as ChangeRequestVO;
    const latestReview =
      changeRequest.reviews.length > 0
        ? changeRequest.reviews.reduce((latest, review) =>
            review.createdAt > latest.createdAt ? review : latest,
          )
        : null;
    const omittedOperationCount = Math.max(
      changeRequest.operationCount - changeRequest.operations.length,
      0,
    );
    return {
      id: changeRequestRow.id,
      changeRequest,
      trigger: (changeRequestRow.status === "changes_requested"
        ? "changes_requested"
        : "ai_mention") as AgentTaskTrigger,
      reviewReason: latestReview?.reason ?? null,
      aiComments: (aiCommentsByChangeRequest.get(changeRequestRow.id) ?? []).map((comment) =>
        toCommentVO(
          comment,
          commentUsers,
          toCommentMentionVOs(mentionsByComment.get(comment.id) ?? [], commentUsers),
        ),
      ) as CommentVO[],
      truncated: omittedOperationCount > 0 || changeRequest.operations.some(hasOmittedListValue),
      omittedOperationCount,
      changeRequestPath: `/api/v1/change-requests/${encodeURIComponent(changeRequestRow.id)}`,
    };
  });
};

/** Whether a list-hydrated operation had a proposed or replaced value left out. */
const hasOmittedListValue = (operation: OperationVO): boolean =>
  Object.values(operation.headCommit.payload).some(isListPayloadOmitted) ||
  Object.values(operation.baseFields ?? {}).some(isListPayloadOmitted);

// ── Merge engine ──────────────────────────────────────────────────────────────

/**
 * What merging this Change Request will add. Nothing unless it is about to merge: a retry
 * of one already merged adds nothing, and must not be refused because the space is full.
 */
const countCreatedByMerge = async (changeRequestId: string) => {
  if (!hasContextCreationLimit()) return {};
  const db = await getDb();
  const [changeRequest] = await db
    .select({ status: busabaseChangeRequests.status })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (changeRequest?.status !== "approved") return {};
  const operations = await db
    .select({ operation: busabaseOperations.operation })
    .from(busabaseOperations)
    .where(eq(busabaseOperations.changeRequestId, changeRequestId));
  return countCreatedResources(operations);
};

/** What merging these operations adds to the space, as its plan counts it. */
const countCreatedResources = (operations: { operation: string }[]) => ({
  nodes: operations.filter(
    (item) => item.operation === "node_create" || item.operation === "node_restore",
  ).length,
  records: operations.filter(
    (item) => item.operation === "record_create" || item.operation === "record_restore",
  ).length,
});

const isUsageLimitError = (err: unknown) =>
  err instanceof ORPCError &&
  (err.data as { code?: unknown } | undefined)?.code === "USAGE_LIMIT_EXCEEDED";

/** The Base was busy, and the caller was told to try this very Change Request again. */
const isRetryableError = (err: unknown) =>
  err instanceof ORPCError && (err.data as { retryable?: unknown } | undefined)?.retryable === true;

/** A database error carries its whole query, so only what was meant for the caller is kept. */
const notSavedReason = (err: unknown) =>
  err instanceof ORPCError && err.status < 500
    ? `Not saved: ${err.message}`
    : "Not saved: the server could not finish it";

/** Not a Form response: that one is somebody's answer, kept until it is saved. */
const isNotFormResponse = sql`${busabaseChangeRequests.sourceMeta} ->> 'formSubmissionOrigin' is null`;

/**
 * Approved by itself on the way to being merged: nobody voted, and nobody is asked
 * to merge it. `is not distinct from` keeps this a yes or no, so it can be negated.
 */
export const isDirectWriteSql = sql<boolean>`(${busabaseChangeRequests.sourceMeta} ->> 'autoApproved' is not distinct from 'true' and ${busabaseChangeRequests.taskId} is null and ${isNotFormResponse})`;

/**
 * A direct write failed after approving itself. Whoever made it has the error and
 * writes again, so this one must not stay "approved": it would wait in people's
 * Inbox for nothing, and merged weeks later it would undo newer work. Its key is
 * given back, so the same request sent again starts over.
 *
 * Not for {@link isRetryableError}: that one is tried again by its id or its key. If
 * nobody does, {@link abandonInterruptedWrites} closes it.
 *
 * Only while it is still `approved`: when just the answer got lost, it is merged.
 * Best-effort like the branches around its call, whose original error is re-thrown.
 */
const abandonDirectWrite = async (changeRequestId: string, err: unknown): Promise<void> => {
  try {
    const db = await getDb();
    await db
      .update(busabaseChangeRequests)
      .set({
        status: "abandoned",
        rejectedReason: notSavedReason(err),
        idempotencyKey: null,
        updatedAt: now(),
      })
      .where(
        and(
          eq(busabaseChangeRequests.id, changeRequestId),
          eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
          eq(busabaseChangeRequests.status, "approved"),
          isUsageLimitError(err) ? undefined : isNotFormResponse,
        ),
      );
  } catch {
    // `abandonInterruptedWrites` picks it up.
  }
};

/** Far longer than any merge takes, and than anybody waits to send a write again. */
const INTERRUPTED_WRITE_MS = 60 * 60_000;
/** Bounds the scan; the job runs far more often than this. */
const INTERRUPTED_WRITE_LOOKBACK_MS = 7 * 24 * 60 * 60_000;

/**
 * Direct writes whose process stopped between approving and merging them, in every
 * Space: a restart or a lost connection leaves nobody to run {@link abandonDirectWrite}.
 * Also those told to try again that nobody tried again.
 * The host calls this from its periodic job. Returns how many there were.
 */
export const abandonInterruptedWrites = async (
  db: Awaited<ReturnType<typeof getDb>>,
  { at = now(), limit = 200 }: { at?: Date; limit?: number } = {},
): Promise<number> => {
  const interrupted = and(
    eq(busabaseChangeRequests.status, "approved"),
    gte(busabaseChangeRequests.createdAt, new Date(at.getTime() - INTERRUPTED_WRITE_LOOKBACK_MS)),
    lt(busabaseChangeRequests.reviewedAt, new Date(at.getTime() - INTERRUPTED_WRITE_MS)),
    isDirectWriteSql,
  );
  const abandoned = await db
    .update(busabaseChangeRequests)
    .set({
      status: "abandoned",
      rejectedReason: "Not saved: it was interrupted",
      idempotencyKey: null,
      updatedAt: at,
    })
    .where(
      and(
        inArray(
          busabaseChangeRequests.id,
          db
            .select({ id: busabaseChangeRequests.id })
            .from(busabaseChangeRequests)
            .where(interrupted)
            .orderBy(asc(busabaseChangeRequests.createdAt))
            .limit(limit),
        ),
        interrupted,
      ),
    )
    .returning();
  return abandoned.length;
};

export const mergeChangeRequest = async (
  changeRequestId: string,
  /**
   * `automatic`: this merge is the tail of a direct write that never waited on a
   * human (structural auto-merge, permission-aware `autoMerge`). Decides whether
   * the merge is announced to the node's subscribers as a direct change, or to
   * the Change Request's participants as a reviewed outcome.
   *
   * `isDraft`: somebody said yes to it on a task, and it waits there for another
   * try when it does not go through.
   */
  options: { automatic?: boolean; isDraft?: boolean } = {},
) => {
  await assertCanApproveChangeRequest(changeRequestId);
  try {
    // Every node and record a Change Request creates lands here, whoever asked: the
    // dashboard, an agent, a form, a template. A proposal consumes nothing until now.
    // Under the host's guard, so concurrent merges each count the ones before them.
    const merged = await runWithContextCreationGuard(
      await countCreatedByMerge(changeRequestId),
      () => _mergeChangeRequest(changeRequestId, options),
    );
    await settleTaskOf(changeRequestId);
    return merged;
  } catch (err) {
    const staleLayout =
      err instanceof ORPCError &&
      err.code === "CONFLICT" &&
      (err.data as { reason?: unknown } | undefined)?.reason === "record_layout_changed";
    if (isNodeSlugConflictError(err) || staleLayout) {
      try {
        const db = await getDb();
        const timestamp = now();
        const conflictData =
          err instanceof ORPCError && err.data && typeof err.data === "object" ? err.data : {};
        await db
          .update(busabaseChangeRequests)
          .set({
            status: "conflict",
            mergeSummary: {
              conflict: {
                reason: staleLayout ? "record_layout_changed" : "node_slug_conflict",
                detectedAt: timestamp.toISOString(),
                ...conflictData,
              },
            },
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(busabaseChangeRequests.id, changeRequestId),
              eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
              staleLayout ? eq(busabaseChangeRequests.status, "approved") : undefined,
            ),
          );
      } catch {
        // Preserve the original conflict when the best-effort status update fails.
      }
    } else if (
      err instanceof ORPCError &&
      err.code === "CONFLICT" &&
      (err as unknown as FormulaStaleConflictTag)[isFormulaStaleConflict]
    ) {
      try {
        const db = await getDb();
        const timestamp = now();
        const data = (err.data ?? {}) as Record<string, unknown>;
        await db
          .update(busabaseChangeRequests)
          .set({
            status: "conflict",
            mergeSummary: {
              conflict: {
                ...data,
                fieldId: data.fieldId ?? null,
                fields: typeof data.fieldSlug === "string" ? [data.fieldSlug] : [],
                detectedAt: timestamp.toISOString(),
              },
            },
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(busabaseChangeRequests.id, changeRequestId),
              eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
            ),
          );
      } catch {
        // Preserve the original conflict if the best-effort status update fails.
      }
    } else if (
      err instanceof ORPCError &&
      err.code === "CONFLICT" &&
      (err as unknown as MergeConflictTag)[isStaleTargetConflict]
    ) {
      // The row this operation pinned was archived or deleted while the CR sat
      // in review. Record WHICH row and why, so the review page can name it —
      // in a bulk CR the reviewer is otherwise looking at N rows and a message
      // that identifies none of them.
      try {
        const db = await getDb();
        const timestamp = now();
        const data = (err.data ?? {}) as { recordId?: string; reason?: string };
        await db
          .update(busabaseChangeRequests)
          .set({
            status: "conflict",
            mergeSummary: {
              conflict: {
                reason: data.reason ?? "record_archived",
                recordId: data.recordId ?? null,
                fields: [],
                detectedAt: timestamp.toISOString(),
              },
            },
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(busabaseChangeRequests.id, changeRequestId),
              eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
            ),
          );
      } catch {
        // Best-effort, same as the branches around it — re-throw the original.
      }
    } else if (
      err instanceof ORPCError &&
      err.code === "CONFLICT" &&
      (err as unknown as MergeConflictTag)[isRecordMergeFieldConflict]
    ) {
      // Mark the CR as conflicted so callers can inspect it, and persist the
      // conflicting field list into mergeSummary so the UI can render a diff.
      // Only genuine record-content merge conflicts (recordMergeFieldConflict
      // above) reach here — precondition guards inside _mergeChangeRequest
      // (not approved yet, already merged, base archived, …) also throw
      // ORPCError("CONFLICT", …) but must propagate as plain errors without
      // mutating the CR's status/mergeSummary.
      // Best-effort: if the update fails (e.g. enum not yet migrated), still re-throw original.
      try {
        const db = await getDb();
        const timestamp = now();
        const data = (err.data ?? {}) as { recordId?: string; conflicts?: unknown };
        const conflicts = Array.isArray(data.conflicts) ? data.conflicts : [];
        await db
          .update(busabaseChangeRequests)
          .set({
            status: "conflict",
            mergeSummary: {
              conflict: {
                recordId: data.recordId ?? null,
                fields: conflicts,
                detectedAt: timestamp.toISOString(),
              },
            },
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(busabaseChangeRequests.id, changeRequestId),
              eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
            ),
          );
      } catch {
        // Ignore status update failure — re-throw the original CONFLICT error below.
      }
    } else if (options.automatic && !options.isDraft && !isRetryableError(err)) {
      await abandonDirectWrite(changeRequestId, err);
    }
    await settleTaskOf(changeRequestId);
    throw err;
  }
};

type Writer = Pick<Awaited<ReturnType<typeof getDb>>, "update">;
type ReleasedDraft = Pick<
  ChangeRequestPO,
  "id" | "status" | "baseId" | "submittedBy" | "updatedAt"
>;

/**
 * `me` said yes to these: they are not held any more, in the order given. In the
 * caller's transaction, so that the same yes sent twice finds nothing.
 */
export const releaseDrafts = async (
  tx: Writer,
  changeRequestIds: readonly string[],
  me: string,
): Promise<ReleasedDraft[]> => {
  const released = await tx
    .update(busabaseChangeRequests)
    // One that was sent back is submitted again by this yes.
    .set({
      heldFor: null,
      status: sql`case when ${busabaseChangeRequests.status} = 'changes_requested' then 'in_review' else ${busabaseChangeRequests.status} end`,
      updatedAt: strictlyLater(busabaseChangeRequests.updatedAt, now()),
    })
    .where(
      and(
        inArray(busabaseChangeRequests.id, [...changeRequestIds]),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        eq(busabaseChangeRequests.heldFor, me),
      ),
    )
    .returning();
  return changeRequestIds.flatMap((id) => released.find((change) => change.id === id) ?? []);
};

/** They could not take effect: held for whoever has the task, to be reworked or tried again. */
export const holdDraftsAgain = async (
  tx: Writer,
  changeRequestIds: readonly string[],
  assigneeId: string,
): Promise<void> => {
  await tx
    .update(busabaseChangeRequests)
    // An approval that did not lead to a merge would leave it neither reviewable nor revisable.
    .set({
      heldFor: assigneeId,
      status: sql`case when ${busabaseChangeRequests.status} = 'approved' then 'in_review' else ${busabaseChangeRequests.status} end`,
    })
    .where(
      and(
        inArray(busabaseChangeRequests.id, [...changeRequestIds]),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        isNull(busabaseChangeRequests.heldFor),
        inArray(busabaseChangeRequests.status, [
          "in_review",
          "changes_requested",
          "approved",
          "conflict",
        ]),
      ),
    );
};

/**
 * A released draft takes effect if the person who said yes may change that
 * content themselves; otherwise it becomes an ordinary change request for
 * whoever may. When this throws, the caller holds it again.
 */
export const applyApprovedDraft = async (change: ReleasedDraft): Promise<void> => {
  if (change.status === "conflict") {
    throw changeRequestConflict("The content was changed after this was prepared");
  }
  if (await canApproveChangeRequest(change.id)) {
    const reviewed = await reviewChangeRequest(
      change.id,
      { verdict: "approved" },
      // The yes was to what it said when it was given.
      { automatic: true, unchangedSince: change.updatedAt },
    );
    // More people have to approve it: theirs was one of the votes.
    if (reviewed.status === "approved") {
      await mergeChangeRequest(change.id, { automatic: true, isDraft: true });
      return;
    }
  }
  await publishChangeRequestPendingReview({
    spaceId: getContextSpaceId(),
    baseId: change.baseId,
    changeRequestId: change.id,
    submittedBy: change.submittedBy,
  });
};

const _mergeChangeRequest = async (
  changeRequestId: string,
  options: { automatic?: boolean } = {},
) => {
  await ensureReady();
  const db = await getDb();
  const [changeRequest] = await db
    .select()
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!changeRequest) {
    throw changeRequestNotFound(changeRequestId);
  }
  // Idempotent for already-merged CRs (structural CRs auto-merge on create): a
  // caller re-merging via the old flow gets the merged CR back, not an error.
  if (changeRequest.status === "merged") {
    const already = await loadMergedChangeRequest(changeRequest.id);
    if (!already) {
      throw new Error("Failed to load merged changeRequest");
    }
    return { changeRequest: already, record: null, view: null };
  }
  if (changeRequest.status !== "approved") {
    throw changeRequestConflict("ChangeRequest must be approved before merge", {
      status: changeRequest.status,
    });
  }

  const timestamp = now();
  const operationKinds = await db
    .select()
    .from(busabaseOperations)
    .where(eq(busabaseOperations.changeRequestId, changeRequest.id))
    .orderBy(asc(busabaseOperations.position), asc(busabaseOperations.createdAt));
  if (operationKinds.length === 0) {
    throw changeRequestBadRequest(`ChangeRequest has no operations: ${changeRequest.id}`);
  }
  const operationHeadCommitIds = operationKinds.map((item) => item.headCommitId);
  const headCommitRows = await db
    .select()
    .from(busabaseCommits)
    .where(inArray(busabaseCommits.id, operationHeadCommitIds));
  const headCommitsById = new Map(headCommitRows.map((commit) => [commit.id, commit]));

  // --- node-targeted change requests ----------------------------------------
  if (changeRequest.targetType === "node") {
    // A node change request can carry MANY operations (nodes.createChangeRequest),
    // and operations can depend on each other ([create folder, create base under
    // it] or [restore node, rename node]). Run the whole batch in one transaction
    // so it is all-or-nothing: a later operation failing rolls back every earlier
    // one instead of leaving the CR half-merged with the rest stuck "approved".
    // Every db touch inside MUST go through `tx` — re-acquiring the getDb()
    // singleton mid-transaction deadlocks the single pglite connection. (Storage
    // file writes are not transactional but are idempotently re-synced on retry.)
    const mergedNodeIds: string[] = [];
    const archivedNodeIds: string[] = [];
    const slugChanges: RestoredSlugChangeVO[] = [];
    await db.transaction(async (tx) => {
      await claimChangeRequestForMerge(
        tx as unknown as MergeCtx["db"],
        changeRequest.id,
        timestamp,
      );
      const lookupSourceBaseIds = await lockLookupMergeTargets(
        tx as unknown as MergeCtx["db"],
        operationKinds,
        headCommitsById,
        [],
      );

      const ctx: MergeCtx = {
        db: tx as unknown as MergeCtx["db"],
        timestamp,
        actorId: changeRequest.submittedBy,
        headCommitsById,
        targetRecordsById: new Map(),
        targetViewsById: new Map(),
        mergedNodeIds: [],
        archivedNodeIds,
        mergedRecordIds: [],
        mergedViewIds: [],
        lookupSourceBaseIds,
        lookupCreatedReferences: [],
        nodeRefs: new Map(),
        resolvedRecordFields: new Map(),
        fieldDefsByBaseId: new Map(),
        slugChanges: [],
      };
      for (const item of operationKinds) {
        const headCommit = headCommitsById.get(item.headCommitId);
        if (!headCommit) {
          throw new Error(`Operation head commit not found: ${item.headCommitId}`);
        }

        if (item.operation === "node_create") {
          await mergeNodeCreate(ctx, item, headCommit);
          continue;
        }

        if (!item.nodeId) {
          throw new Error(`${item.operation} operation has no nodeId: ${item.id}`);
        }
        // Read through the transaction so dependent ops see prior ops' effects.
        const [node] = await tx
          .select()
          .from(busabaseNodes)
          .where(eq(busabaseNodes.id, item.nodeId))
          .limit(1);
        if (!node) {
          throw mergeTargetNodeNotFound(item.nodeId);
        }

        if (item.operation === "node_rename") {
          await mergeNodeRename(ctx, item, node, headCommit);
        } else if (item.operation === "node_move") {
          await mergeNodeMove(ctx, item, node, headCommit);
        } else if (item.operation === "node_delete") {
          await mergeNodeDelete(ctx, item, node);
        } else if (item.operation === "node_restore") {
          await mergeNodeRestore(ctx, item, node);
        } else if (/^[a-z0-9-]+_file_(create|update|delete)$/.test(item.operation)) {
          // Skills take the same file write plus one follow-up: a merged
          // SKILL.md re-syncs the node's description/name from its frontmatter,
          // which is what playbook discovery ranks on.
          if (node.type === "skill") {
            await mergeSkillFile(ctx, item, node, headCommit);
          } else {
            await mergeFileTreeFile(ctx, item, node, headCommit);
          }
        } else if (/^[a-z0-9-]+_metadata_update$/.test(item.operation)) {
          await mergeFileTreeMetadata(ctx, item, node, headCommit);
        } else if (/^[a-z0-9-]+_document_update$/.test(item.operation)) {
          // whiteboard_document_update / workflow_document_update / html_document_update
          // — the unified `PUT /nodes/{nodeId}/content` write for the three rich-node
          // types (spec D2/D3). `doc_update` below is unaffected — Doc keeps its own
          // merge handler.
          await mergeRichNodeDocumentUpdate(ctx, item, node, headCommit);
          await refreshNodeContentSearch(ctx.db, node);
        } else if (item.operation === "file_version_update") {
          // A File node's new version (or a restore): repoint the node at the
          // new Asset and keep the replaced one mounted as a version. File
          // nodes have no stored content to reindex — their search text is
          // read through the current asset usage, which this swap updates.
          await mergeFileVersionUpdate(ctx, item, node, headCommit);
        } else if (item.operation === "doc_update") {
          await mergeDocUpdate(ctx, item, node, headCommit);
          await refreshNodeContentSearch(ctx.db, node);
        } else if (item.operation === "folder_update") {
          // Folder readme (`…/folder/readme.md`). Not `*_document_update`:
          // that dispatcher writes a JSON document for whiteboard/workflow/html.
          await mergeFolderUpdate(ctx, item, node, headCommit);
          await refreshNodeContentSearch(ctx.db, node);
        } else {
          throw new Error(`Unsupported node operation: ${item.operation}`);
        }

        await tx
          .update(busabaseOperations)
          .set({ status: "merged", updatedAt: timestamp })
          .where(eq(busabaseOperations.id, item.id));
        ctx.mergedNodeIds.push(item.nodeId);
      }

      await assertMergedLookupTargets(
        ctx.db,
        operationKinds,
        headCommitsById,
        lookupSourceBaseIds,
        ctx.lookupCreatedReferences,
      );
      // status/mergedAt were already flipped by the guarded claim UPDATE above;
      // this just fills in the mergeSummary once the loop knows the final ids.
      await tx
        .update(busabaseChangeRequests)
        .set({
          // `operationCount` mirrors the base/record merge summary shape (see the
          // base-targeted branch below) so callers can read it off `mergeSummary`
          // the same way regardless of which kind of Change Request they merged.
          mergeSummary: {
            mergedNodeIds: [...new Set(ctx.mergedNodeIds)],
            operationCount: operationKinds.length,
            ...(ctx.slugChanges.length > 0 ? { slugChanges: ctx.slugChanges } : {}),
          },
          updatedAt: timestamp,
        })
        .where(eq(busabaseChangeRequests.id, changeRequest.id));
      mergedNodeIds.push(...ctx.mergedNodeIds);
      slugChanges.push(...ctx.slugChanges);
    });
    await unpublishSitesOfArchivedNodes(archivedNodeIds);

    await insertAuditEvent(db, {
      action: "change_request.merged",
      actorId: CURRENT_USER_ID,
      baseId: null,
      changeRequestId: changeRequest.id,
      metadata: {
        mergedNodeIds: [...new Set(mergedNodeIds)],
        ...(slugChanges.length > 0 ? { slugChanges } : {}),
      },
    });
    await publishBusabaseLiveEvent({
      kind: "change_request.merged",
      spaceId: getContextSpaceId(),
      actorId: changeRequest.submittedBy,
      changeRequestId: changeRequest.id,
      baseId: null,
      nodeIds: [...new Set(mergedNodeIds)],
      recordIds: [],
      viewIds: [],
      operationCount: operationKinds.length,
    });
    await announceChangeRequestMerged({
      changeRequestId: changeRequest.id,
      submittedBy: changeRequest.submittedBy,
      mergedNodeIds: [...new Set(mergedNodeIds)],
      automatic: options.automatic === true,
      actorId: resolveActorId(CURRENT_USER_ID),
    });
    const updated = await loadMergedChangeRequest(changeRequest.id);
    if (!updated) {
      throw new Error("Failed to load merged node changeRequest");
    }
    return { changeRequest: updated, record: null, view: null };
  }

  // --- base-targeted change requests ----------------------------------------

  // Reject merge if the base is archived (except for archive operation itself)
  if (changeRequest.baseId) {
    const { busabaseBases } = await import("../domains/base/schema");
    const [baseRow] = await db
      .select({ archivedAt: busabaseBases.archivedAt, deletedAt: busabaseBases.deletedAt })
      .from(busabaseBases)
      .where(eq(busabaseBases.id, changeRequest.baseId))
      .limit(1);
    // A purged base is a terminal state — unlike a plain archive, NOTHING can
    // merge into it, including base_restore (restoring would resurrect it into
    // `bases.list` while its row is only meant to be kept for history).
    if (baseRow?.deletedAt) {
      throw new ORPCError("FORBIDDEN", {
        message: "Cannot merge into a permanently deleted base",
      });
    }
    const isBaseArchive = operationKinds.every(
      (op) => op.operation === "base_archive" || op.operation === "base_restore",
    );
    if (baseRow?.archivedAt && !isBaseArchive) {
      throw new ORPCError("FORBIDDEN", {
        message: "Cannot merge into an archived base",
      });
    }
  }

  const targetRecordIds = operationKinds
    .filter(targetsExistingRecord)
    .map((item) => item.targetRecordId)
    .filter((targetRecordId): targetRecordId is string => Boolean(targetRecordId));
  // Scope target records to the CR's own base so a crafted CR cannot reach a
  // record in another base/space via a leaked id.
  const targetRecordRows =
    targetRecordIds.length > 0
      ? await db
          .select()
          .from(busabaseRecords)
          .where(
            changeRequest.baseId
              ? and(
                  inArray(busabaseRecords.id, targetRecordIds),
                  eq(busabaseRecords.baseId, changeRequest.baseId),
                )
              : inArray(busabaseRecords.id, targetRecordIds),
          )
      : [];
  const targetRecordsById = new Map(targetRecordRows.map((record) => [record.id, record]));
  const targetViewIds = operationKinds
    .filter(
      (item) =>
        item.operation === "view_update" ||
        item.operation === "view_delete" ||
        item.operation === "view_restore",
    )
    .map((item) => item.targetViewId)
    .filter((targetViewId): targetViewId is string => Boolean(targetViewId));
  const targetViewRows =
    targetViewIds.length > 0
      ? await db.select().from(busabaseViews).where(inArray(busabaseViews.id, targetViewIds))
      : [];
  const targetViewsById = new Map(targetViewRows.map((view) => [view.id, view]));
  const resolvedRecordFields = new Map<string, Record<string, unknown>>();
  const divergentIds = new Set<string>();
  for (const item of operationKinds) {
    if (item.operation !== "record_update" || !item.baseCommitId || !item.targetRecordId) continue;
    const current = targetRecordsById.get(item.targetRecordId);
    if (current && current.headCommitId !== item.baseCommitId) {
      divergentIds.add(item.baseCommitId);
      divergentIds.add(current.headCommitId);
    }
  }
  const divergentCommits = divergentIds.size
    ? await db
        .select({ id: busabaseCommits.id, payload: busabaseCommits.payload })
        .from(busabaseCommits)
        .where(
          and(
            inArray(busabaseCommits.id, [...divergentIds]),
            eq(busabaseCommits.spaceId, getContextSpaceId()),
          ),
        )
    : [];
  const divergentPayloads = new Map(divergentCommits.map((commit) => [commit.id, commit.payload]));

  for (const item of operationKinds) {
    if (!headCommitsById.has(item.headCommitId)) {
      throw new Error(`Operation head commit not found: ${item.headCommitId}`);
    }

    if (
      item.operation !== "record_update" &&
      item.operation !== "record_delete" &&
      item.operation !== "record_restore"
    ) {
      if (item.operation !== "view_update" && item.operation !== "view_delete") {
        continue;
      }

      if (!item.targetViewId) {
        throw new Error(`${item.operation} item has no target view: ${item.id}`);
      }

      const targetView = targetViewsById.get(item.targetViewId);
      if (!targetView || targetView.status !== "active") {
        throw targetViewNotFound(item.targetViewId);
      }
      continue;
    }

    if (!item.targetRecordId) {
      throw new Error(`${item.operation} item has no target record: ${item.id}`);
    }

    const targetRecord = targetRecordsById.get(item.targetRecordId);
    if (!targetRecord) {
      throw staleTargetConflict(`Target record not found: ${item.targetRecordId}`, {
        recordId: item.targetRecordId,
        reason: "record_deleted",
      });
    }

    // Guard record ops against the target's lifecycle state (mirrors the
    // view_update/view_delete `status !== "active"` check above):
    //  - update/delete require an active record (cannot mutate an archived one)
    //  - restore requires an archived record (nothing to restore otherwise)
    if (item.operation === "record_restore") {
      if (targetRecord.status !== "archived") {
        throw new ORPCError("CONFLICT", {
          message: "Cannot restore a record that is not archived",
        });
      }
    } else if (targetRecord.status !== "active") {
      // Tagged, so the CR lands in `conflict` naming THIS row rather than
      // sitting at "ready to merge" with a button that can only fail again.
      throw staleTargetConflict(
        `Cannot ${item.operation === "record_delete" ? "delete" : "update"} an archived record`,
        { recordId: targetRecord.id, reason: "record_archived" },
      );
    }

    if (
      item.operation === "record_update" &&
      item.baseCommitId &&
      targetRecord.headCommitId !== item.baseCommitId
    ) {
      const proposed = headCommitsById.get(item.headCommitId);
      if (!proposed) {
        throw new Error(`Operation head commit not found: ${item.headCommitId}`);
      }
      const { merged, conflicts } = threeWayMergeFields(
        divergentPayloads.get(item.baseCommitId) ?? {},
        divergentPayloads.get(targetRecord.headCommitId) ?? {},
        proposed.payload,
      );
      if (conflicts.length > 0) {
        throw recordMergeFieldConflict(
          `Cannot merge — the record changed since this change request. Conflicting field${
            conflicts.length === 1 ? "" : "s"
          }: ${conflicts.map((field) => `"${field}"`).join(", ")}. Revise the change request to resolve.`,
          { recordId: item.targetRecordId, conflicts },
        );
      }
      resolvedRecordFields.set(item.id, merged);
    }
  }

  // Apply every operation + finalize the CR in one transaction so the merge is
  // all-or-nothing — a guard throwing mid-batch (assertMergedFieldsValid, the
  // required-promotion / remove-choice / convert checks, …) rolls back the
  // operations already applied instead of half-merging. All db touches inside go
  // through `tx`; re-acquiring getDb() mid-transaction would deadlock pglite's
  // single connection (projectCommitFields / asset-usage helpers take the tx).
  const mergedRecordIds: string[] = [];
  const slugChanges: RestoredSlugChangeVO[] = [];
  const mergedViewIds: string[] = [];
  const mergedLayoutIds: string[] = [];
  // Record ids attributable specifically to a record_create/record_variant
  // operation in THIS loop — as opposed to record_update/record_delete/
  // record_restore, which also push their (pre-existing) record id onto
  // ctx.mergedRecordIds. Used below to fire a `record.created` webhook only
  // for genuinely new records, not every record merely touched by the CR.
  const newlyCreatedRecordIds: string[] = [];
  // Same tracking, for record_update specifically — fires `record.updated`
  // without also firing it for record_delete/record_restore, which touch
  // ctx.mergedRecordIds too but are not an "updated fields" event.
  const updatedRecordIds: string[] = [];
  const applyBaseMerge: ApplyBaseMerge = async (tx, recordsOnly, locksAcquired) => {
    await claimChangeRequestForMerge(tx, changeRequest.id, timestamp);
    if (recordsOnly && changeRequest.baseId)
      await serializeBulkWrites(tx, changeRequest.baseId, operationKinds.length);

    if (!(await relatedFieldApprovalsSatisfied(tx, changeRequest))) {
      throw changeRequestBadRequest(
        "This paired relation has not received the required approvals for its current fields.",
      );
    }

    // Formula backfills and source-record writes must serialize on the same Base,
    // otherwise a concurrent write can compute from the schema being replaced.
    // Stable ordering also prevents deadlocks for multi-Base requests.
    const affectedBaseIds = [
      ...new Set(operationKinds.flatMap((item) => (item.baseId ? [item.baseId] : []))),
    ].sort();
    const lookupSourceBaseIds =
      recordsOnly && changeRequest.baseId
        ? await lockRecordMergeBase(tx, changeRequest.baseId, operationKinds)
        : await lockLookupMergeTargets(tx, operationKinds, headCommitsById, affectedBaseIds);
    if (affectedBaseIds.length > 0) {
      if (changeRequest.sourceMeta?.relatedFieldCreation === true) {
        const active = await tx
          .select({ id: busabaseBases.id })
          .from(busabaseBases)
          .where(
            and(
              inArray(busabaseBases.id, affectedBaseIds),
              eq(busabaseBases.spaceId, getContextSpaceId()),
              isNull(busabaseBases.archivedAt),
              isNull(busabaseBases.deletedAt),
            ),
          );
        if (active.length !== affectedBaseIds.length) {
          throw changeRequestConflict(
            "A paired relation Base was archived or deleted before merge.",
          );
        }
      }
    }
    if (targetRecordIds.length > 0) {
      const latest = await tx
        .select()
        .from(busabaseRecords)
        .where(
          and(
            inArray(busabaseRecords.id, targetRecordIds),
            eq(busabaseRecords.spaceId, getContextSpaceId()),
          ),
        )
        .orderBy(asc(busabaseRecords.id))
        .for(
          operationKinds.some(
            (item) => item.operation === "record_delete" || item.operation === "record_restore",
          )
            ? "update"
            : "no key update",
        );
      const latestById = new Map(latest.map((record) => [record.id, record]));
      for (const recordId of targetRecordIds) {
        const before = targetRecordsById.get(recordId);
        const current = latestById.get(recordId);
        if (
          !before ||
          !current ||
          before.headCommitId !== current.headCommitId ||
          before.status !== current.status
        ) {
          throw new ORPCError("CONFLICT", {
            message:
              "Record changed while this request was merging. Retry the merge against the latest data.",
          });
        }
      }
    }

    locksAcquired();
    const ctx: MergeCtx = {
      db: tx,
      timestamp,
      actorId: changeRequest.submittedBy,
      headCommitsById,
      targetRecordsById,
      targetViewsById,
      mergedNodeIds: [],
      mergedRecordIds: [],
      mergedViewIds: [],
      lookupSourceBaseIds,
      lookupCreatedReferences: [],
      nodeRefs: new Map(),
      resolvedRecordFields,
      fieldDefsByBaseId: new Map(),
      assetFieldsByBaseId: new Map(),
      slugChanges: [],
    };
    const batchUpdates =
      recordsOnly &&
      operationKinds.every((item) => item.operation === "record_update") &&
      new Set(targetRecordIds).size === operationKinds.length;
    if (batchUpdates) {
      await mergeRecordUpdates(ctx, operationKinds);
      updatedRecordIds.push(...ctx.mergedRecordIds);
    } else {
      for (const item of operationKinds) {
        const headCommit = headCommitsById.get(item.headCommitId);
        if (!headCommit) {
          throw new Error(`Operation head commit not found: ${item.headCommitId}`);
        }

        switch (item.operation) {
          case "record_create":
          case "record_variant": {
            const beforeCount = ctx.mergedRecordIds.length;
            await mergeRecordCreateBase(ctx, item, headCommit);
            newlyCreatedRecordIds.push(...ctx.mergedRecordIds.slice(beforeCount));
            break;
          }
          case "record_layout_create":
          case "record_layout_update":
          case "record_layout_delete":
          case "record_layout_restore":
            mergedLayoutIds.push(await mergeRecordLayout(ctx, item, headCommit));
            break;
          case "view_create":
            await mergeViewCreateBase(ctx, item, headCommit);
            break;
          case "view_update":
            await mergeViewUpdateBase(ctx, item, headCommit);
            break;
          case "view_delete":
            await mergeViewDeleteBase(ctx, item, headCommit);
            break;
          case "view_restore":
            await mergeViewRestoreBase(ctx, item, headCommit);
            break;
          case "record_update": {
            const beforeCount = ctx.mergedRecordIds.length;
            await mergeRecordUpdates(ctx, [item]);
            updatedRecordIds.push(...ctx.mergedRecordIds.slice(beforeCount));
            break;
          }
          case "record_delete":
            await mergeRecordDeleteBase(ctx, item, headCommit);
            break;
          case "base_add_field":
            await mergeBaseAddField(ctx, item, headCommit);
            break;
          case "base_delete_field":
            await mergeBaseDeleteField(ctx, item, headCommit);
            break;
          case "base_update_field":
            await mergeBaseUpdateField(ctx, item, headCommit);
            break;
          case "base_convert_field":
            await mergeBaseConvertField(ctx, item, headCommit);
            break;
          case "base_reorder_fields":
            await mergeBaseReorderFields(ctx, item, headCommit);
            break;
          case "base_restore_field":
            await mergeBaseRestoreField(ctx, item, headCommit);
            break;
          case "base_archive":
            await mergeBaseArchive(ctx, item, headCommit);
            break;
          case "base_restore":
            await mergeBaseRestore(ctx, item, headCommit);
            break;
          case "record_restore":
            await mergeRecordRestore(ctx, item, headCommit);
            break;
          default:
            // Was `break`, i.e. a silent no-op: an operation kind with no case
            // here got marked `merged` having done nothing at all, so the
            // ChangeRequest reported success and the change never happened. The
            // node-targeted branch above has always thrown for its unknown kinds;
            // this side is now consistent with it.
            //
            // Reachable only by a base-targeted operation kind that was added to
            // the enum without a case — which `COMMIT_PAYLOAD_SCHEMAS`'s
            // exhaustiveness gate makes hard, but "hard to reach" is not a reason
            // to silently succeed on the path that applies approved changes.
            throw new Error(`Unsupported base operation: ${item.operation} (${item.id})`);
        }

        // Every `base_*` operation can change the Base's field set, so drop the
        // memoised definitions here rather than inside each handler — a CR is
        // allowed to add a field and then write records to it in one unit, and
        // centralising the invalidation means a future operation kind cannot
        // silently inherit a stale cache.
        if (item.operation.startsWith("base_")) {
          invalidateBaseFieldDefs(ctx, item.baseId);
        }
      }
    }

    await assertMergedLookupTargets(
      ctx.db,
      operationKinds,
      headCommitsById,
      lookupSourceBaseIds,
      ctx.lookupCreatedReferences,
    );
    // status/mergedAt were already flipped by the guarded claim UPDATE above;
    // this just fills in the mergeSummary once the loop knows the final ids.
    await tx
      .update(busabaseChangeRequests)
      .set({
        mergeSummary: {
          operationCount: operationKinds.length,
          recordIds: ctx.mergedRecordIds,
          viewIds: ctx.mergedViewIds,
          ...(mergedLayoutIds.length ? { recordLayoutIds: mergedLayoutIds } : {}),
          ...(ctx.slugChanges.length > 0 ? { slugChanges: ctx.slugChanges } : {}),
        },
        updatedAt: timestamp,
      })
      .where(eq(busabaseChangeRequests.id, changeRequest.id));
    mergedRecordIds.push(...ctx.mergedRecordIds);
    mergedViewIds.push(...ctx.mergedViewIds);
    slugChanges.push(...ctx.slugChanges);
  };
  await runBaseMergeTransaction(db, changeRequest, operationKinds, applyBaseMerge);

  // An import changes the shape of these tables enough that the planner's old
  // statistics stop describing them — and the very next thing a user does after
  // importing is open the table they just filled. See
  // refreshRecordQueryStatistics for the measured cliff this avoids. Counted
  // cumulatively so a drip-feed import (100 rows at a time) reaches the same
  // threshold a single bulk merge does; a one-record edit still costs nothing.
  if (newlyCreatedRecordIds.length > 0) {
    const analyzeSpaceId = getContextSpaceId();
    const pending =
      (recordsMergedSinceAnalyze.get(analyzeSpaceId) ?? 0) + newlyCreatedRecordIds.length;
    if (pending >= BULK_MERGE_ANALYZE_THRESHOLD) {
      recordsMergedSinceAnalyze.set(analyzeSpaceId, 0);
      await refreshRecordQueryStatistics(db);
    } else {
      recordsMergedSinceAnalyze.set(analyzeSpaceId, pending);
    }
  }

  await insertAuditEvent(db, {
    action: "change_request.merged",
    actorId: CURRENT_USER_ID,
    baseId: changeRequest.baseId,
    changeRequestId: changeRequest.id,
    metadata: {
      operationCount: operationKinds.length,
      recordIds: mergedRecordIds,
      viewIds: mergedViewIds,
      ...(mergedLayoutIds.length ? { recordLayoutIds: mergedLayoutIds } : {}),
      ...(slugChanges.length > 0 ? { slugChanges } : {}),
    },
  });
  await publishBusabaseLiveEvent({
    kind: "change_request.merged",
    spaceId: getContextSpaceId(),
    actorId: changeRequest.submittedBy,
    changeRequestId: changeRequest.id,
    baseId: changeRequest.baseId,
    nodeIds: [],
    recordIds: [...new Set(mergedRecordIds)],
    viewIds: [...new Set(mergedViewIds)],
    operationCount: operationKinds.length,
  });
  await announceChangeRequestMerged({
    changeRequestId: changeRequest.id,
    submittedBy: changeRequest.submittedBy,
    mergedNodeIds: [],
    automatic: options.automatic === true,
    actorId: resolveActorId(CURRENT_USER_ID),
  });

  // Fire `record.created` webhook rules for genuinely new records (not every
  // record touched by this CR — see newlyCreatedRecordIds above). Fire-and-forget:
  // must never block or fail the merge response.
  if (newlyCreatedRecordIds.length > 0) {
    const webhookSpaceId = getContextSpaceId();
    // Ask ONCE whether anything is listening before paying to hydrate. This used
    // to hydrate every new record (4+ queries each) and then discover, inside
    // dispatchWebhookEvent, that no rule matched — so importing 1,000 records
    // fired thousands of pointless queries in an unbounded burst right as the
    // next batch started merging. Almost every local Base has no webhook rule at
    // all, which makes this the difference between "free" and "the dominant cost
    // of a bulk import".
    const hasListener = await hasWebhookRuleFor(db, {
      spaceId: webhookSpaceId,
      baseId: changeRequest.baseId,
      eventType: "record.created",
    });
    if (hasListener) {
      const newlyCreatedRecordRows = await db
        .select()
        .from(busabaseRecords)
        .where(
          and(
            inArray(busabaseRecords.id, newlyCreatedRecordIds),
            eq(busabaseRecords.spaceId, webhookSpaceId),
          ),
        );
      // Batch-hydrate (one query set for the whole import) rather than N+1.
      void hydrateRecords(newlyCreatedRecordRows)
        .then(async (recordVOs) => {
          for (const recordVO of recordVOs) {
            await dispatchWebhookEvent(db, {
              spaceId: webhookSpaceId,
              baseId: changeRequest.baseId,
              eventType: "record.created",
              payload: {
                recordId: recordVO.id,
                baseId: changeRequest.baseId,
                changeRequestId: changeRequest.id,
                fields: recordVO.headCommit.payload,
              },
            });
          }
        })
        .catch((error) => {
          console.error("[busabase] record.created webhook dispatch failed", error);
        });
    }
  }

  // Same shape, for `record.updated` — see updatedRecordIds above for why this
  // is record_update specifically, not every record touched by the CR.
  if (updatedRecordIds.length > 0) {
    const webhookSpaceId = getContextSpaceId();
    const hasListener = await hasWebhookRuleFor(db, {
      spaceId: webhookSpaceId,
      baseId: changeRequest.baseId,
      eventType: "record.updated",
    });
    if (hasListener) {
      const updatedRecordRows = await db
        .select()
        .from(busabaseRecords)
        .where(
          and(
            inArray(busabaseRecords.id, updatedRecordIds),
            eq(busabaseRecords.spaceId, webhookSpaceId),
          ),
        );
      void hydrateRecords(updatedRecordRows)
        .then(async (recordVOs) => {
          for (const recordVO of recordVOs) {
            await dispatchWebhookEvent(db, {
              spaceId: webhookSpaceId,
              baseId: changeRequest.baseId,
              eventType: "record.updated",
              payload: {
                recordId: recordVO.id,
                baseId: changeRequest.baseId,
                changeRequestId: changeRequest.id,
                fields: recordVO.headCommit.payload,
              },
            });
          }
        })
        .catch((error) => {
          console.error("[busabase] record.updated webhook dispatch failed", error);
        });
    }
  }

  // Event-mode workflows listening for these records get a queued run each;
  // the scheduler starts them. One indexed query when nothing listens, and it
  // never throws into the merge. The heads from before the merge let a trigger
  // that watches one field tell whether that field changed.
  const previousHeadCommitIds = new Map(
    [...targetRecordsById.values()].map((record) => [record.id, record.headCommitId] as const),
  );
  for (const [eventType, recordIds] of [
    ["record.created", newlyCreatedRecordIds],
    ["record.updated", updatedRecordIds],
  ] as const) {
    await enqueueWorkflowRunsForRecordEvent(db, {
      spaceId: getContextSpaceId(),
      baseId: changeRequest.baseId,
      eventType,
      recordIds,
      changeRequestId: changeRequest.id,
      previousHeadCommitIds,
    });
  }

  const updatedChangeRequest = await loadMergedChangeRequest(changeRequest.id);
  const spaceId = getContextSpaceId();
  const [record] =
    mergedRecordIds.length > 0
      ? await db
          .select()
          .from(busabaseRecords)
          .where(
            and(eq(busabaseRecords.id, mergedRecordIds[0]), eq(busabaseRecords.spaceId, spaceId)),
          )
          .limit(1)
      : [];
  const [view] =
    mergedViewIds.length > 0
      ? await db
          .select()
          .from(busabaseViews)
          .where(and(eq(busabaseViews.id, mergedViewIds[0]), eq(busabaseViews.spaceId, spaceId)))
          .limit(1)
      : [];
  if (!updatedChangeRequest) {
    throw new Error("Failed to merge changeRequest");
  }
  return {
    changeRequest: updatedChangeRequest,
    record: record ? await hydrateRecord(record) : null,
    view: view ? toViewVO(view, await resolveUserRefs([view.createdBy])) : null,
  };
};

export interface BatchReviewChangeRequestResult {
  results: Array<
    | {
        changeRequestId: string;
        ok: true;
        status: string;
        changeRequest: ChangeRequestVO;
        commentId?: string;
      }
    | { changeRequestId: string; ok: false; error: string; code?: string; data?: unknown }
  >;
}

export interface BatchMergeChangeRequestResult {
  results: Array<
    | {
        changeRequestId: string;
        ok: true;
        status: string;
        changeRequest: ChangeRequestVO;
        record: RecordVO | null;
        view: ViewVO | null;
      }
    | { changeRequestId: string; ok: false; error: string; code?: string; data?: unknown }
  >;
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const batchFailure = (changeRequestId: string, error: unknown) => ({
  changeRequestId,
  ok: false as const,
  error: errorMessage(error),
  ...(error instanceof ORPCError
    ? { code: error.code, ...(error.data === undefined ? {} : { data: error.data }) }
    : {}),
});

type ReviewInput = z.infer<typeof reviewInputSchema>;
type ReviewWords = Pick<z.input<typeof createCommentInputSchema>, "idempotencyKey" | "mentions">;

/**
 * A review whose words are meant for somebody: they are posted as a comment too,
 * which is what starts an agent and tells a person. Refused before the vote when
 * they cannot reach them; the vote comes first, so an agent finds it sent back.
 */
const reviewWithMentions = async (
  changeRequestId: string,
  { reason, verdict }: ReviewInput,
  { idempotencyKey, mentions }: ReviewWords,
) => {
  if (!reason?.trim()) {
    throw changeRequestBadRequest(
      "Say in `reason` what the people and agents it mentions should do",
    );
  }
  const { checkComment, memberTargets, postComment } = await import("./comments");
  const words = await checkComment({
    subjectType: "change_request",
    subjectId: changeRequestId,
    body: reason,
    mentions,
    idempotencyKey,
  });
  // Saved words mean that the vote counted: this is the retry of an answer that got lost.
  const changeRequest = words.repeated
    ? await getChangeRequest(changeRequestId)
    : await reviewChangeRequest(
        changeRequestId,
        { reason: words.body, verdict },
        { mentionedIds: memberTargets(words.mentions) },
      );
  if (!changeRequest) throw changeRequestNotFound(changeRequestId);
  const { id: commentId } = await postComment(words, verdict);
  return { changeRequest, commentId };
};

/**
 * Review many change requests with the same verdict in one call (for an agent
 * clearing a review queue — "approve all of these"). Each is reviewed independently;
 * a failure (not found / not reviewable) is recorded and the rest still process, so
 * the caller gets a full per-item report instead of an all-or-nothing abort.
 */
export const reviewChangeRequests = async (
  changeRequestIds: string[],
  { idempotencyKey, mentions = [], ...input }: ReviewInput & ReviewWords,
): Promise<BatchReviewChangeRequestResult> => {
  if (mentions.length > 0 && changeRequestIds.length > 1) {
    throw changeRequestBadRequest("Mention somebody in the review of one Change Request at a time");
  }
  const results: BatchReviewChangeRequestResult["results"] = [];
  for (const changeRequestId of changeRequestIds) {
    try {
      const { changeRequest, ...posted } =
        mentions.length > 0
          ? await reviewWithMentions(changeRequestId, input, { idempotencyKey, mentions })
          : { changeRequest: await reviewChangeRequest(changeRequestId, input) };
      results.push({
        changeRequestId,
        ok: true,
        status: changeRequest.status,
        changeRequest,
        ...posted,
      });
    } catch (error) {
      results.push(batchFailure(changeRequestId, error));
    }
  }
  return { results };
};

/**
 * Merge many change requests in one call ("merge all of these"). Each merges in its
 * OWN transaction and in the given order, with failures isolated — so a later
 * conflicting merge does not roll back the ones already merged, and the caller sees
 * exactly which succeeded. Order matters when the change requests depend on one another.
 */
export const mergeChangeRequests = async (
  changeRequestIds: string[],
): Promise<BatchMergeChangeRequestResult> => {
  const results: BatchMergeChangeRequestResult["results"] = [];
  for (const changeRequestId of changeRequestIds) {
    try {
      const merged = await mergeChangeRequest(changeRequestId);
      results.push({
        changeRequestId,
        ok: true,
        status: merged.changeRequest.status,
        changeRequest: merged.changeRequest,
        record: merged.record,
        view: merged.view,
      });
    } catch (error) {
      results.push(batchFailure(changeRequestId, error));
    }
  }
  return { results };
};
