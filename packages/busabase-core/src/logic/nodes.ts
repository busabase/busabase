import "server-only";

import { ORPCError } from "@orpc/server";
import {
  type CustomAgentPrompts,
  customAgentPromptsSchema,
} from "busabase-contract/contract/node-agent-prompt-schemas";
import {
  getNodeAgentPromptsInputSchema,
  searchNodesByNameInputSchema,
  updateNodeAgentPromptsInputSchema,
  updateNodeMetadataInputSchema,
  updateNodeSettingsInputSchema,
} from "busabase-contract/contract/schemas";
import { CREATABLE_NODE_TYPES, hasCapability, NODE_TYPES } from "busabase-contract/domains";
import { fieldNameSchema } from "busabase-contract/domains/base/contract/base-schemas";
import type { NodeSearchResultVO, NodeVO } from "busabase-contract/types";
import { NodeIconSchema } from "busabase-contract/types";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  assertContextCreationAllowed,
  getContextSpaceId,
  resolveActorId,
  withContextSourceMeta,
} from "../context";
import { getDb } from "../db";
import {
  busabaseBases,
  busabaseChangeRequests,
  busabaseCommits,
  busabaseFavorites,
  busabaseNodes,
  busabaseOperations,
  type NodePO,
  nodeListColumns,
} from "../db/schema";
import { removeSitesOfPurgedNodes } from "../domains/airapp/logic/site-lifecycle";
import { assertAssetPermission } from "../domains/assets/logic/asset-permissions";
import { releasePurgedNodeAssets } from "../domains/assets/logic/purge-assets-logic";
import { notifySpaceStorageChanged } from "../domains/assets/logic/space-storage-changes";
import { processStorageCleanupJobs } from "../domains/assets/logic/storage-cleanup-logic";
import { insertAuditEvent } from "./audit";
import { insertCommit } from "./commits";
import { idInList } from "./id-in-list";
import { id, now, rootNodeIdForSpace } from "./kernel";
import { publishChangeRequestPendingReview, publishNodeMetadataUpdated } from "./live-events";
import {
  assertNodePermission,
  assertNodeVisible,
  buildNodeVisibilityCondition,
  hasNodePermission,
} from "./node-acl";
import { withFileFormats } from "./node-file-formats";
import { resolveVisibleNodeOfTypes } from "./node-resolve";
import { listOwnLiveShareNodeIds } from "./node-share";
import { assertNodeSlugAvailable, nodeSlugConflict } from "./node-slug";
import { buildNodeTree, ensureReady } from "./seed";
import { toNodeSearchResultVO, toNodeVO } from "./vo";

export { toNodeVO };

// Schema defined locally to avoid circular deps with store.ts
const nodeOperationInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"),
    // In-CR temp id for this node; a later operation can set parentNodeRef to it.
    ref: z.string().min(1).optional(),
    parentNodeId: z.string().optional(),
    // Parent this node under a node an EARLIER operation in the same CR created.
    parentNodeRef: z.string().min(1).optional(),
    nodeType: z.enum(CREATABLE_NODE_TYPES),
    slug: z
      .string()
      .min(1)
      .regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    description: z.string().optional().default(""),
    metadata: z.record(z.string(), z.unknown()).optional().default({}),
    fields: z
      .array(
        z.object({
          slug: z
            .string()
            .min(1)
            .regex(/^[a-z0-9-]+$/),
          name: fieldNameSchema,
          type: z.string().optional().default("text"),
          required: z.boolean().optional().default(false),
          options: z.record(z.string(), z.unknown()).optional().default({}),
        }),
      )
      .optional(),
  }),
  z.object({
    kind: z.literal("rename"),
    nodeId: z.string(),
    slug: z
      .string()
      .min(1)
      .regex(/^[a-z0-9-]+$/)
      .optional(),
    name: z.string().min(1).optional(),
    description: z.string().optional(),
    // Mirrors the contract's `nodeOperationInputSchema` (see
    // `busabase-contract/contract/schemas.ts` for the "why reuse rename"
    // rationale). `undefined` leaves the icon untouched; `null` clears it.
    icon: NodeIconSchema.nullable().optional(),
  }),
  z.object({
    kind: z.literal("delete"),
    nodeId: z.string(),
  }),
  z.object({
    kind: z.literal("restore"),
    nodeId: z.string(),
  }),
  z.object({
    kind: z.literal("move"),
    nodeId: z.string(),
    // Exactly one of parentNodeId / parentNodeRef (validated in createNodeChangeRequest).
    parentNodeId: z.string().optional(),
    parentNodeRef: z.string().min(1).optional(),
    position: z.number().int().optional(),
  }),
]);

export const createNodeChangeRequestInputSchema = z.object({
  message: z.string().optional().default("Update node tree"),
  submittedBy: z.string().optional().default("local-producer"),
  autoMerge: z.boolean().optional(),
  operations: z.array(nodeOperationInputSchema).min(1),
});

type NodeOperationInput = z.infer<typeof nodeOperationInputSchema>;

/**
 * Validate in-CR temp references up front (before any write): a `parentNodeRef`
 * must name a `ref` declared by an EARLIER operation (topological order, no
 * forward/self references), refs are unique, and an operation may not set both
 * `parentNodeId` and `parentNodeRef`. This keeps the failure at submission time
 * with a clear message instead of surfacing mid-merge.
 */
const assertValidNodeRefs = (operations: NodeOperationInput[]) => {
  const declaredRefs = new Set<string>();
  operations.forEach((operation, index) => {
    const parentNodeId = "parentNodeId" in operation ? operation.parentNodeId : undefined;
    const parentNodeRef = "parentNodeRef" in operation ? operation.parentNodeRef : undefined;
    if (parentNodeId && parentNodeRef) {
      throw new ORPCError("BAD_REQUEST", {
        message: `Operation ${index} sets both parentNodeId and parentNodeRef — use exactly one.`,
      });
    }
    if (parentNodeRef && !declaredRefs.has(parentNodeRef)) {
      throw new ORPCError("BAD_REQUEST", {
        message: `Operation ${index} references parentNodeRef "${parentNodeRef}", which no earlier operation declares (references cannot be forward or self).`,
      });
    }
    if (operation.kind === "create" && operation.ref) {
      if (declaredRefs.has(operation.ref)) {
        throw new ORPCError("BAD_REQUEST", {
          message: `Duplicate node ref "${operation.ref}" — each ref must be unique within a change request.`,
        });
      }
      declaredRefs.add(operation.ref);
    }
  });
};

export interface ListNodesInput {
  parentId?: string | null;
  depth?: number;
}

const DEFAULT_NODE_LIST_DEPTH = 2;
// A depth-bounded fetch is `depth` sequential level-by-level round trips (see
// listNodesBounded below) — no `WITH RECURSIVE` precedent exists elsewhere in
// this codebase, and a handful of round trips per lazy-expand/eager-prefetch
// call is easy to review and plenty fast for a sidebar tree. The cap keeps a
// caller from turning one `nodes.list` request into an unbounded number of
// them against a pathologically deep tree.
const MAX_NODE_LIST_DEPTH = 5;

const clampDepth = (depth: number | undefined): number =>
  Math.min(Math.max(Math.trunc(depth ?? DEFAULT_NODE_LIST_DEPTH), 1), MAX_NODE_LIST_DEPTH);

const fetchBaseRowsForNodeIds = async (db: Awaited<ReturnType<typeof getDb>>, nodeIds: string[]) =>
  nodeIds.length
    ? db.select().from(busabaseBases).where(inArray(busabaseBases.nodeId, nodeIds))
    : [];

/** One level's non-archived children of `parentIds` (empty input short-circuits). */
const fetchChildNodeRows = async (
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  parentIds: string[],
) =>
  parentIds.length
    ? db
        .select(nodeListColumns)
        .from(busabaseNodes)
        .where(
          and(
            eq(busabaseNodes.spaceId, spaceId),
            inArray(busabaseNodes.parentId, parentIds),
            isNull(busabaseNodes.archivedAt),
            buildNodeVisibilityCondition(db),
          ),
        )
        .orderBy(asc(busabaseNodes.position), asc(busabaseNodes.createdAt))
    : [];

/** The space-root row(s) — `parentId IS NULL` (today, always exactly one per space). */
const fetchRootNodeRows = async (db: Awaited<ReturnType<typeof getDb>>, spaceId: string) =>
  db
    .select(nodeListColumns)
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.spaceId, spaceId), isNull(busabaseNodes.parentId)))
    .orderBy(asc(busabaseNodes.position), asc(busabaseNodes.createdAt));

/**
 * Which of `ids` have at least one (non-archived) child — a single grouped
 * existence query, NOT one query per node, so annotating `hasChildren` on a
 * depth boundary stays O(1) round trips regardless of how many nodes sit at
 * that boundary.
 */
const idsWithChildren = async (
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  ids: string[],
): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ parentId: busabaseNodes.parentId })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.spaceId, spaceId),
        inArray(busabaseNodes.parentId, ids),
        isNull(busabaseNodes.archivedAt),
      ),
    )
    .groupBy(busabaseNodes.parentId);
  return new Set(rows.map((row) => row.parentId).filter((id): id is string => id !== null));
};

/**
 * Depth-bounded fetch, `depth` levels below `parentId` (or the space root
 * when `parentId` is null): a `depth`-round-trip level-by-level BFS (bounded,
 * see MAX_NODE_LIST_DEPTH above) instead of one unbounded query.
 *
 * `parentId === null`: mirrors the legacy envelope exactly — returns the
 * single wrapped root node, with `children` populated `depth` levels beneath
 * it (so `depth: 2` = root + its children + its grandchildren).
 *
 * `parentId` given: returns that node's CHILDREN directly (not wrapped),
 * each populated `depth - 1` further levels beneath — the shape a sidebar's
 * lazy "expand this folder" wants to merge straight into `NodeVO.children`.
 *
 * Either way, `hasChildren` is exact for every returned node except the
 * deepest fetched level, where it's backfilled via `idsWithChildren`.
 */
const listNodesBounded = async (
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  parentId: string | null,
  rawDepth: number | undefined,
): Promise<NodeVO[]> => {
  const depth = clampDepth(rawDepth);
  const rootRows = parentId === null ? await fetchRootNodeRows(db, spaceId) : [];
  const allRows = [...rootRows];
  let frontier = parentId === null ? rootRows.map((row) => row.id) : [parentId];
  let deepestLevelIds = parentId === null ? frontier : [];

  for (let level = 0; level < depth && frontier.length > 0; level++) {
    const rows = await fetchChildNodeRows(db, spaceId, frontier);
    allRows.push(...rows);
    deepestLevelIds = rows.map((row) => row.id);
    frontier = deepestLevelIds;
  }

  const [hasChildrenIds, baseRows, sharedNodeIds] = await Promise.all([
    idsWithChildren(db, spaceId, deepestLevelIds),
    fetchBaseRowsForNodeIds(
      db,
      allRows.map((row) => row.id),
    ),
    listOwnLiveShareNodeIds(),
  ]);

  return withFileFormats(
    buildNodeTree(allRows, baseRows, {
      rootParentId: parentId,
      forceHasChildrenIds: hasChildrenIds,
      sharedNodeIds,
    }),
  );
};

export const listNodes = async (input?: ListNodesInput): Promise<NodeVO[]> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();

  // Legacy full-tree call — preserved byte-for-byte (one unbounded query, no
  // level-by-level round trips) for every existing caller that hasn't opted
  // into the new bounded contract (CLI, SDK, mobile app, tests, and
  // busabase-cloud's own dashboard, none of which implement lazy-expand yet).
  // Only a caller that explicitly sets `parentId` and/or `depth` gets the
  // depth-bounded behavior below.
  if (input?.parentId === undefined && input?.depth === undefined) {
    const [nodeRows, baseRows, sharedNodeIds] = await Promise.all([
      db
        .select(nodeListColumns)
        .from(busabaseNodes)
        // Exclude archived nodes (archived base nodes are kept but must leave the
        // tree, mirroring how bases.list hides archived bases) and nodes the
        // actor can't see (node ACL; a hidden folder structurally hides its
        // subtree because buildNodeTree only assembles rows that came back).
        .where(
          and(
            eq(busabaseNodes.spaceId, spaceId),
            isNull(busabaseNodes.archivedAt),
            buildNodeVisibilityCondition(db),
          ),
        )
        .orderBy(asc(busabaseNodes.position), asc(busabaseNodes.createdAt)),
      db.select().from(busabaseBases).where(eq(busabaseBases.spaceId, spaceId)),
      // Which of those nodes are published (`NodeVO.shared`) — one extra
      // space-scoped query for the whole tree, so the sidebar can mark them
      // without a per-node `nodes.share.get`.
      listOwnLiveShareNodeIds(),
    ]);
    return withFileFormats(buildNodeTree(nodeRows, baseRows, { sharedNodeIds }));
  }

  const parentId = input.parentId ? (await resolveListParentNode(input.parentId)).id : null;
  return listNodesBounded(db, spaceId, parentId, input.depth);
};

/** Node types that can hold children (today: folder, which the space root also is). */
const CONTAINER_NODE_TYPES = NODE_TYPES.filter((type) => hasCapability(type, "container"));

/**
 * `nodes.list`'s `parentId`: a node id OR a folder slug, like `nodes.get`.
 *
 * It used to be matched as a raw `parent_id`, so a slug, a mistyped id, or a
 * Doc's id all came back as `[]` — indistinguishable from an empty folder. Now
 * an unknown ref is a 404 and a node that cannot hold children is a 400 that
 * says what it is.
 */
const resolveListParentNode = async (parentRef: string): Promise<NodePO> =>
  resolveVisibleNodeOfTypes(
    parentRef,
    CONTAINER_NODE_TYPES,
    (other) =>
      new ORPCError("BAD_REQUEST", {
        message: `parentId ${parentRef} is a ${other.type} (${other.id}), not a folder — only folders have children. Open it with GET /nodes/${other.id}.`,
        data: { nodeId: other.id, nodeType: other.type },
      }),
  );

/**
 * How many levels `nodes.list({ types, parentId })` walks when no `depth` is
 * given: the whole subtree, in practice. Only folders are walked into (nothing
 * else has children), one query per level; the bound only stops a corrupt
 * parent cycle from looping forever.
 */
const MAX_SUBTREE_WALK_LEVELS = 32;

/** Every visible, active node under `parentId`, up to `levels` deep — flat. */
const listSubtreeRows = async (
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  parentId: string,
  levels: number,
) => {
  const rows: Awaited<ReturnType<typeof fetchChildNodeRows>>[number][] = [];
  let frontier = [parentId];
  for (let level = 0; level < levels && frontier.length > 0; level++) {
    const children = await fetchChildNodeRows(db, spaceId, frontier);
    rows.push(...children);
    frontier = children.filter((row) => hasCapability(row.type, "container")).map((row) => row.id);
  }
  return rows;
};

/**
 * `nodes.list` as the router receives it: picks the tree, bounded-tree, flat
 * summary, or Trash listing. Combinations the listing cannot honour are a 400
 * rather than a silently ignored parameter.
 */
export const listNodesForInput = async (input?: {
  parentId?: string | null;
  depth?: number;
  status?: "active" | "archived";
  types?: readonly string[];
}): Promise<NodeVO[]> => {
  const status = input?.status ?? "active";
  if (status === "archived" && input?.parentId) {
    throw new ORPCError("BAD_REQUEST", {
      message:
        "parentId cannot be combined with status=archived: the Trash is one flat list. Omit parentId (and filter by `parentId` on the results).",
    });
  }
  // `types` opts into the flat summary projection that replaced the four
  // narrow listings. With `parentId` it is that projection scoped to the
  // parent's subtree (`depth` levels, the whole subtree when omitted).
  if (input?.types && input.types.length > 0) {
    return listNodeSummaries(input.types, status, {
      parentId: input.parentId ?? undefined,
      depth: input.depth,
    });
  }
  return status === "archived" ? listArchivedNodes() : listNodes(input);
};

/**
 * `nodes.list({ types })` — a FLAT list of lightweight node summaries for the
 * requested types. This is what replaced `GET /docs`, `/files`, `/folders`, and
 * `/file-trees`.
 *
 * The point of it is the payload, not the path. All four retired listings were
 * N+1 by construction: `listDocs` read every Doc body out of object storage,
 * `listFileNodes` resolved a full AssetVO (and a text-status join) per row,
 * `listFolders` ran a children query plus hydration per folder, and
 * `listFileTreeNodes` built a complete file inventory per node. "Show me the
 * Docs in this workspace" should not download every Doc.
 *
 * So: ONE ACL-scoped query over the node rows, plus one batched Base lookup so
 * a `base` row still reports its `baseId`. No per-row fan-out, and `children`
 * is always `[]` — a caller that wants a node's contents opens it with
 * `nodes.get`.
 */
export const listNodeSummaries = async (
  types: readonly string[],
  status: "active" | "archived" = "active",
  scope: { parentId?: string; depth?: number } = {},
): Promise<NodeVO[]> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();

  // Scoped to one parent: walk its subtree (ACL applies per level, so a hidden
  // folder hides what is inside it, as in the tree) and keep the wanted types.
  // `parentId` used to be ignored entirely whenever `types` was set, so
  // "the Skills in this folder" came back as every Skill in the space.
  const rows = scope.parentId
    ? (
        await listSubtreeRows(
          db,
          spaceId,
          (
            await resolveListParentNode(scope.parentId)
          ).id,
          scope.depth === undefined ? MAX_SUBTREE_WALK_LEVELS : clampDepth(scope.depth),
        )
      ).filter((row) => types.includes(row.type))
    : await db
        .select(nodeListColumns)
        .from(busabaseNodes)
        .where(
          and(
            eq(busabaseNodes.spaceId, spaceId),
            inArray(busabaseNodes.type, [...types]),
            // Same active/archived predicate the tree and Trash listings use, so a
            // type filter never quietly changes which lifecycle state you get.
            status === "archived"
              ? and(isNotNull(busabaseNodes.archivedAt), isNull(busabaseNodes.deletedAt))
              : isNull(busabaseNodes.archivedAt),
            buildNodeVisibilityCondition(db),
          ),
        )
        .orderBy(asc(busabaseNodes.position), asc(busabaseNodes.createdAt));

  if (rows.length === 0) return [];

  // One extra query, not one per row: Base nodes carry their `baseId` in a
  // sibling table and a summary that omitted it would be wrong, not merely thin.
  const baseRows = types.includes("base")
    ? await db
        .select({ id: busabaseBases.id, nodeId: busabaseBases.nodeId })
        .from(busabaseBases)
        .where(
          inArray(
            busabaseBases.nodeId,
            rows.map((row) => row.id),
          ),
        )
    : [];
  const baseIdByNodeId = new Map(baseRows.map((base) => [base.nodeId, base.id]));

  // `children: []` / `hasChildren: false` — the same flat shape
  // `listArchivedNodes` returns. This projection makes no claim about the
  // subtree; a caller that needs one uses the tree mode (`parentId`/`depth`) or
  // opens the node with `nodes.get` (a folder's detail carries its children).
  return withFileFormats(
    rows.map((row) => toNodeVO(row, baseIdByNodeId.get(row.id) ?? null, [], false)),
  );
};

/**
 * Server-authoritative ancestor check: does `nodeId`'s `parentId` chain reach
 * `potentialAncestorId`? Walks one row at a time (workspace trees are
 * shallow; no recursive-CTE precedent elsewhere in this codebase — see
 * `listNodesBounded` above). A node is never its own descendant.
 *
 * Backs the sidebar's drag-and-drop cross-branch cycle guard: with the tree
 * now lazily loaded beyond the eager-prefetch depth, a purely client-side
 * walk over whatever happens to be loaded can no longer be trusted to catch
 * "drop this folder into one of its own descendants" — the descendant in
 * question might not be loaded client-side at all.
 */
export const isDescendantOf = async (
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  nodeId: string,
  potentialAncestorId: string,
): Promise<boolean> => {
  if (nodeId === potentialAncestorId) return false;
  const visited = new Set<string>();
  let cursorId: string | null = nodeId;
  while (cursorId) {
    if (visited.has(cursorId)) return false; // cycle guard against corrupt data
    visited.add(cursorId);
    const [row] = await db
      .select({ parentId: busabaseNodes.parentId })
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.id, cursorId), eq(busabaseNodes.spaceId, spaceId)))
      .limit(1);
    if (!row) return false;
    if (row.parentId === potentialAncestorId) return true;
    cursorId = row.parentId;
  }
  return false;
};

/**
 * Flat list of archived folder/doc/skill nodes for the Trash view. Base nodes are
 * excluded — an archived base is surfaced via `bases.list({ status: "archived" })`.
 * Permanently-deleted (`deletedAt`) nodes are excluded too — once purged, an item
 * leaves the Trash for good even though its row is kept.
 */
export const listArchivedNodes = async (): Promise<NodeVO[]> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const nodeRows = await db
    .select(nodeListColumns)
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.spaceId, spaceId),
        isNotNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
        ne(busabaseNodes.type, "base"),
        buildNodeVisibilityCondition(db),
      ),
    )
    .orderBy(desc(busabaseNodes.archivedAt));
  return nodeRows.map((node) => toNodeVO(node, null));
};

/**
 * Cheap name/slug-only lookup across all registered node types — the backend
 * half of the dashboard quick-jump
 * palette's `KnownNode` cache-miss path. Deliberately NOT bolted
 * onto `searchBusabase` (logic/search.ts), which also does 5s-budgeted
 * asset-body scanning and full-text ranking — the wrong cost profile for
 * "find a node by the name I already know." Just a plain `ilike` on
 * `name`/`slug`, scoped through the same `buildNodeVisibilityCondition` ACL
 * every other node-listing query in this file already uses, ordered
 * exact-slug-match first (case-insensitive) so a known name always sorts to
 * the top, then alphabetically.
 */
export const searchNodesByName = async (
  input: z.input<typeof searchNodesByNameInputSchema>,
): Promise<NodeSearchResultVO[]> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const parsed = searchNodesByNameInputSchema.parse(input);
  const query = parsed.query.trim();
  if (!query) return [];
  // PostgreSQL LIKE treats %, _ and \\ as pattern syntax. Search-by-name is a
  // literal substring lookup, so user input must not broaden the result set.
  const escapedQuery = query.replace(/[\\%_]/g, "\\$&");
  const pattern = `%${escapedQuery}%`;
  // Folder mode's quick jump: the sidebar only knows the folder levels it has
  // expanded, so the subtree has to be resolved here, not filtered client-side.
  const subtreeIds = parsed.inNodeId ? await collectSubtreeIds(db, parsed.inNodeId) : null;

  const rows = await db
    .select(nodeListColumns)
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.archivedAt),
        buildNodeVisibilityCondition(db),
        or(ilike(busabaseNodes.name, pattern), ilike(busabaseNodes.slug, pattern)),
        subtreeIds ? inArray(busabaseNodes.id, subtreeIds) : undefined,
      ),
    )
    .orderBy(desc(sql`lower(${busabaseNodes.slug}) = lower(${query})`), asc(busabaseNodes.name))
    .limit(parsed.limit);

  return rows.map(toNodeSearchResultVO);
};

export const loadNodesByIds = async (nodeIds: string[]): Promise<Map<string, NodeVO>> => {
  if (nodeIds.length === 0) {
    return new Map<string, NodeVO>();
  }
  // Query nodes directly (NOT via listNodes) so this still resolves archived
  // base nodes — change-request hydration must find the node a merged
  // node_delete / base archive CR targets even after it left the tree.
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const nodeRows = await db
    .select(nodeListColumns)
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.spaceId, spaceId), inArray(busabaseNodes.id, nodeIds)));
  const baseRows = nodeRows.length
    ? await db
        .select({ id: busabaseBases.id, nodeId: busabaseBases.nodeId })
        .from(busabaseBases)
        .where(
          inArray(
            busabaseBases.nodeId,
            nodeRows.map((n) => n.id),
          ),
        )
    : [];
  const baseIdByNodeId = new Map(baseRows.map((b) => [b.nodeId, b.id]));
  return new Map(
    nodeRows.map((node) => [node.id, toNodeVO(node, baseIdByNodeId.get(node.id) ?? null)]),
  );
};

/**
 * Collect a node id + all of its descendants (regardless of archived state).
 *
 * Exported because search's `inNodeId` filter needs the same answer: workspace
 * trees are shallow and this repo has no recursive-CTE precedent, so both the
 * permanent-delete path and the search filter resolve a subtree by walking it
 * one level at a time rather than in SQL.
 */
export const collectSubtreeIds = async (
  db: Awaited<ReturnType<typeof getDb>>,
  rootId: string,
): Promise<string[]> => {
  const collected = new Set([rootId]);
  let frontier = [rootId];
  while (frontier.length > 0) {
    const children = await db
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(
        and(
          eq(busabaseNodes.spaceId, getContextSpaceId()),
          // One parameter however wide the level is; see `idInList`.
          idInList(busabaseNodes.parentId, frontier),
        ),
      );
    frontier = children.map((c) => c.id).filter((id) => !collected.has(id));
    for (const id of frontier) collected.add(id);
  }
  return [...collected];
};

/**
 * Permanently delete an archived node (and its subtree) from the Trash.
 * Node/Base rows and their audit history remain soft-deleted, preserving the
 * commit FKs and making retries idempotent. Retained attachment ownership is
 * reconciled in the same transaction. Only objects with no surviving owner
 * are retired, through durable exact-key tasks; storage I/O cannot run before
 * commit. Archived content remains recoverable and is never treated as purged.
 */
export const purgeNode = async (nodeId: string): Promise<{ purged: boolean }> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  await assertNodePermission(nodeId, "manage", undefined, db);
  // An AirApp published as a site lives outside this database. Taking it down has
  // to succeed first, or the app is gone and its site is still up with nothing
  // left in the product to reach it from. The transaction below re-checks that
  // the node is archived; this check only keeps a refused purge from touching it.
  const [purgeTarget] = await db
    .select({ archivedAt: busabaseNodes.archivedAt, deletedAt: busabaseNodes.deletedAt })
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.id, nodeId), eq(busabaseNodes.spaceId, spaceId)))
    .limit(1);
  if (purgeTarget?.archivedAt && !purgeTarget.deletedAt) {
    await removeSitesOfPurgedNodes(await collectSubtreeIds(db, nodeId));
  }
  const result = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as typeof db;
    const [node] = await tx
      .select(nodeListColumns)
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.id, nodeId), eq(busabaseNodes.spaceId, spaceId)))
      .limit(1)
      .for("update");
    if (!node) {
      throw new ORPCError("NOT_FOUND", { message: `Node not found: ${nodeId}` });
    }
    if (!node.archivedAt) {
      throw new ORPCError("CONFLICT", {
        message:
          "Only archived items can be permanently deleted. Archive it first (submit a delete-kind ChangeRequest and merge it), then purge again.",
      });
    }
    if (node.deletedAt) {
      return { purged: true };
    }
    const subtreeIds = await collectSubtreeIds(tx, nodeId);
    await tx
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.spaceId, spaceId), inArray(busabaseNodes.id, subtreeIds)))
      .orderBy(busabaseNodes.id)
      .for("update");
    const timestamp = now();
    await releasePurgedNodeAssets(tx, subtreeIds);
    await tx
      .update(busabaseNodes)
      .set({ deletedAt: timestamp, updatedAt: timestamp })
      .where(and(eq(busabaseNodes.spaceId, spaceId), inArray(busabaseNodes.id, subtreeIds)));

    // Soft-delete any Base(s) in the subtree in lockstep (nodeId is a 1:1 FK to the
    // node), mirroring how archive/restore keep the two tables in sync elsewhere.
    const baseRows = await tx
      .select({ id: busabaseBases.id })
      .from(busabaseBases)
      .where(inArray(busabaseBases.nodeId, subtreeIds));
    if (baseRows.length > 0) {
      await tx
        .update(busabaseBases)
        .set({ deletedAt: timestamp })
        .where(
          inArray(
            busabaseBases.id,
            baseRows.map((b) => b.id),
          ),
        );
    }

    // No change request — record it so the audit trail is complete (this is the
    // one mutation the UI treats as irreversible).
    await insertAuditEvent(tx, {
      action: "node.purged",
      metadata: {
        nodeId,
        slug: node.slug,
        type: node.type,
        purgedNodeCount: subtreeIds.length,
      },
    });
    return { purged: true };
  });
  // Quota was released by the committed registry changes. Failure or process
  // exit here leaves durable tasks for the next worker; no storage side effect
  // can run before the purge transaction commits.
  await processStorageCleanupJobs(db, { limit: 10 }).catch((error) => {
    console.error("[busabase] Deferred permanent-delete object cleanup failed", error);
  });
  // Notify after commit: a host that keeps a storage counter re-reads the
  // registry here, and inside the transaction it would see rows the rollback
  // could still restore.
  if (result.purged) await notifySpaceStorageChanged(db, spaceId);
  return result;
};

export const createNodeChangeRequest = async (
  input: z.input<typeof createNodeChangeRequestInputSchema>,
) => {
  await ensureReady();
  const db = await getDb();
  const parsed = createNodeChangeRequestInputSchema.parse(input);
  assertValidNodeRefs(parsed.operations);
  // Same metadata rules as the direct PATCH path, applied at submission time so
  // a rich-node content key never reaches a change request someone then has to
  // review and merge. Creating a whiteboard/workflow/html node with an initial
  // document used to work by writing `metadata.whiteboardDocument` etc.; that
  // content now goes through `PUT /nodes/{nodeId}/content` AFTER creation
  // instead (node_create no longer accepts initial content for these types).
  for (const operation of parsed.operations) {
    if (operation.kind !== "create") continue;
    assertValidNodeMetadata(
      operation.metadata,
      `new ${operation.nodeType} node "${operation.slug}"`,
    );
    // A File node mounts the Asset its `metadata.assetId` names, and mounting
    // is what grants read access to it. `files.create` checks the caller can
    // read that Asset before proposing; this generic path has to as well, or
    // anyone with write on a folder could mount (and so read) an Asset that
    // only lives inside a node hidden from them. The merge cannot re-check:
    // it runs as whoever merges, not as the author.
    if (operation.nodeType === "file") {
      const assetId = operation.metadata.assetId;
      if (typeof assetId !== "string" || !assetId) {
        throw new ORPCError("BAD_REQUEST", {
          message: `new file node "${operation.slug}" needs metadata.assetId — the uploaded Asset it shows.`,
        });
      }
      await assertAssetPermission(assetId, "read");
    }
  }
  const submittedBy = resolveActorId(parsed.submittedBy);

  // Resolve each operation's permission-gated target node — a create op
  // parented to an in-CR ref is skipped (covered by that earlier create op's
  // own parent check).
  const targetNodeIds: string[] = [];
  for (const operation of parsed.operations) {
    if (operation.kind === "create") {
      if (!operation.parentNodeRef) {
        targetNodeIds.push(operation.parentNodeId ?? rootNodeIdForSpace(getContextSpaceId()));
      }
    } else {
      targetNodeIds.push(operation.nodeId);
    }
  }

  // Permission-aware default: merge immediately only if the actor has
  // `write` on EVERY target node (all-or-nothing, same as the assertion
  // below); explicit `autoMerge: false` always forces review regardless.
  let autoMerge = parsed.autoMerge !== false;
  if (autoMerge) {
    for (const nodeId of targetNodeIds) {
      if (!(await hasNodePermission(nodeId, "write", submittedBy))) {
        autoMerge = false;
        break;
      }
    }
  }
  const requiredLevel = autoMerge ? "write" : "changeRequest";

  // ChangeRequest-submission gate (node ACL): proposing against an existing
  // node requires `changeRequest` level on it; creating a new node requires it
  // on the target parent.
  for (const nodeId of targetNodeIds) {
    await assertNodePermission(nodeId, requiredLevel, submittedBy);
  }

  // A direct write the plan refuses should leave nothing behind, not even a Change
  // Request in the activity feed. The merge asks again, for proposals and races.
  if (autoMerge) {
    await assertContextCreationAllowed({
      nodes: parsed.operations.filter((op) => op.kind === "create" || op.kind === "restore").length,
    });
  }

  // Fail before persisting a Change Request when its intended slug is already
  // occupied. Merge repeats this check transactionally to close the race with
  // another proposal; this early pass exists for immediate, actionable UX.
  const proposedCreates = new Set<string>();
  for (const operation of parsed.operations) {
    if (operation.kind === "create") {
      const identity = `${operation.nodeType}\u0000${operation.slug}`;
      if (proposedCreates.has(identity)) {
        throw nodeSlugConflict(operation.nodeType, operation.slug);
      }
      proposedCreates.add(identity);
      await assertNodeSlugAvailable(db, {
        nodeType: operation.nodeType,
        slug: operation.slug,
      });
      continue;
    }
    if (operation.kind === "rename" && operation.slug) {
      const [node] = await db
        .select({ id: busabaseNodes.id, type: busabaseNodes.type })
        .from(busabaseNodes)
        .where(
          and(
            eq(busabaseNodes.id, operation.nodeId),
            eq(busabaseNodes.spaceId, getContextSpaceId()),
            isNull(busabaseNodes.archivedAt),
          ),
        )
        .limit(1);
      if (node) {
        await assertNodeSlugAvailable(db, {
          nodeType: node.type,
          slug: operation.slug,
          excludeNodeId: node.id,
        });
      }
    }
  }

  const changeRequestId = id("crq");
  const timestamp = now();

  await db.insert(busabaseChangeRequests).values({
    id: changeRequestId,
    baseId: null,
    targetType: "node",
    nodeId: null,
    status: "in_review",
    submittedBy,
    sourceMeta: withContextSourceMeta({ subject: "node_tree" }),
    reviewPolicySnapshot: { kind: "single", requiredApprovals: 1 },
    mergeSummary: {},
    rejectedReason: null,
    reviewedAt: null,
    mergedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  for (const [position, operation] of parsed.operations.entries()) {
    const operationId = id("opr");
    const commitId = id("cmt");
    const operationKind =
      operation.kind === "create"
        ? "node_create"
        : operation.kind === "rename"
          ? "node_rename"
          : operation.kind === "delete"
            ? "node_delete"
            : operation.kind === "restore"
              ? "node_restore"
              : "node_move";
    const nodeId = operation.kind === "create" ? null : operation.nodeId;

    await insertCommit(db, {
      id: commitId,
      baseId: null,
      targetType: "node",
      nodeId,
      operationId: null,
      parentCommitId: null,
      payload: operation,
      operation: operationKind,
      message: parsed.message,
      author: submittedBy,
      createdAt: timestamp,
    });
    await db.insert(busabaseOperations).values({
      id: operationId,
      changeRequestId,
      baseId: null,
      targetType: "node",
      nodeId,
      operation: operationKind,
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
      position,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await db.update(busabaseCommits).set({ operationId }).where(eq(busabaseCommits.id, commitId));
  }

  await insertAuditEvent(db, {
    action: "change_request.created",
    actorId: parsed.submittedBy,
    baseId: null,
    changeRequestId,
    metadata: { operation: "node_tree_update" },
  });

  if (autoMerge) {
    const { autoApproveAndMerge } = await import("./cr-lifecycle");
    const merged = await autoApproveAndMerge(changeRequestId);
    return merged.changeRequest;
  }

  // Review-first path (the UI's default "New" flow): this CR is now sitting in
  // someone's inbox waiting on a human, so fire the pending-review signal —
  // never for the autoMerge branch above, which never becomes reviewable.
  await publishChangeRequestPendingReview({
    spaceId: getContextSpaceId(),
    baseId: null,
    changeRequestId,
    submittedBy,
  });

  const { getChangeRequest } = await import("./cr-lifecycle");
  const changeRequest = await getChangeRequest(changeRequestId);
  if (!changeRequest) {
    throw new Error(`Failed to create node change request: ${changeRequestId}`);
  }
  return changeRequest;
};

export const moveNodeInputSchema = z.object({
  nodeId: z.string(),
  parentNodeId: z.string().optional(),
  position: z.number().int().optional(),
  message: z.string().optional(),
  submittedBy: z.string().optional(),
});

// Ergonomic single-node wrapper around createNodeChangeRequest's generic "move"
// operation: reordering/reparenting is a low-risk structural tweak, so it
// auto-merges immediately instead of sitting in review like content changes.
export const moveNode = async (input: z.input<typeof moveNodeInputSchema>) => {
  const parsed = moveNodeInputSchema.parse(input);
  return createNodeChangeRequest({
    message: parsed.message ?? "Reorder node",
    submittedBy: parsed.submittedBy,
    autoMerge: true,
    operations: [
      {
        kind: "move",
        nodeId: parsed.nodeId,
        parentNodeId: parsed.parentNodeId,
        position: parsed.position,
      },
    ],
  });
};

// Whiteboard/workflow/html content moved OUT of `metadata` into object storage
// (spec D2/D3, `PUT /nodes/{nodeId}/content`) — these three keys are no longer
// writable through node metadata AT ALL, on ANY node type. Unconditional, not
// per-node-type: writing `workflowDocument` onto a whiteboard node is refused
// too, same as writing it onto a folder — none of the three names a
// legitimate metadata key anywhere anymore.
const NODE_CONTENT_METADATA_KEYS = [
  "whiteboardDocument",
  "workflowDocument",
  "htmlDocument",
] as const;

/**
 * Refuse a metadata patch/seed that tries to smuggle node CONTENT through the
 * free-form metadata bag. Shared by BOTH write paths — `updateNodeMetadata`
 * (direct PATCH) and `createNodeChangeRequest`'s create operations — so "the
 * API rejects it" never depends on which door you came through. Mirrors the
 * `visibility` block below: both are real product state that used to be
 * reachable through `metadata` only because the generic PATCH endpoint didn't
 * know any better.
 *
 * This used to also validate the document's shape and reject any OTHER
 * unrecognized key on a rich node type (an allowlist keyed off a
 * per-type document schema). Both are gone now that the document itself is
 * refused outright: there is no shape left to validate, and a rich node's
 * metadata is ordinary free-form extension data — same as every other node
 * type — once its one product-enforced field is no longer in it (spec D1).
 */
const assertValidNodeMetadata = (
  metadata: Record<string, unknown>,
  nodeLabel: string,
  nodeId?: string,
): void => {
  const blockedKey = NODE_CONTENT_METADATA_KEYS.find((key) => key in metadata);
  if (blockedKey) {
    throw new ORPCError("BAD_REQUEST", {
      message:
        `${blockedKey} is not writable through node metadata for ${nodeLabel}. ` +
        `Use PUT /nodes/${nodeId ?? "{nodeId}"}/content instead.`,
    });
  }
};

/** Direct, audited top-level metadata merge for SDK-managed node identities. */
export const updateNodeMetadata = async (
  input: z.input<typeof updateNodeMetadataInputSchema>,
): Promise<NodeVO> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const parsed = updateNodeMetadataInputSchema.parse(input);
  const actorId = resolveActorId("local-user");

  const [node] = await db
    .select(nodeListColumns)
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, parsed.nodeId),
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  if (!node) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${parsed.nodeId}` });
  }

  // `visibility` looks like ordinary metadata but it IS access control, and it
  // is not writable here — on any node type. `nodes.updateVisibility` does three
  // things this endpoint does not: it requires `manage` (this one only requires
  // `write`), it refuses to make the workspace root private, and it re-runs
  // `recomputeSpaceNodeAcl` to materialize the `effectiveVisibility` COLUMN,
  // which is what the ACL actually enforces (`buildNodeVisibilityCondition`).
  //
  // Letting the key through wrote the declared value and none of the rest —
  // verified live: `metadata.visibility` flipped to "private" while
  // `effectiveVisibility` stayed null, so the node was NOT private, the caller
  // got a 200 saying it was, and it would silently BECOME private later at the
  // next unrelated ACL recompute (a grant change, a node move). A delayed,
  // invisible permission flip is worse than an outright failure.
  //
  // Only this patch path is affected: node creation carries `metadata.visibility`
  // correctly, because `initializeNodeAcl` materializes `effectiveVisibility`
  // from the new node's metadata at merge time.
  if ("visibility" in parsed.metadata) {
    throw new ORPCError("BAD_REQUEST", {
      message:
        `visibility is not writable through node metadata. Use POST /nodes/${parsed.nodeId}/visibility, ` +
        `which enforces the manage permission and re-materializes the subtree's effective visibility.`,
    });
  }

  // `version` is the same shape of problem, one notch less severe. A file-tree
  // node's version is changed through its own metadata ChangeRequest
  // (`fileTrees.createChangeRequest` with a `metadata` scope), which a human
  // reviews. This endpoint requires only `write` and creates no ChangeRequest,
  // so leaving the key open meant the review step could be skipped entirely by
  // going through the generic door instead — the approval-flow equivalent of
  // the `visibility` permission bypass above.
  //
  // The value itself stays in `metadata` on purpose: a version here is a label
  // the USER writes and the product never interprets (there is no semver
  // comparison, no upgrade check, no staleness detection anywhere in the repo —
  // `install` merely copies the manifest's string through for display). That
  // makes it exactly what the free-form bag is for. What is refused is the
  // door, not the field.
  //
  // Only this patch path is affected: node creation legitimately carries
  // `metadata.version`, which `materializeFileTreeNode` reads at merge time.
  if ("version" in parsed.metadata) {
    throw new ORPCError("BAD_REQUEST", {
      message:
        `version is not writable through node metadata. Use the file-tree metadata change request ` +
        `(POST /file-trees/{nodeId}/change-requests with a metadata scope), which is reviewed.`,
    });
  }

  assertValidNodeMetadata(parsed.metadata, `node ${parsed.nodeId}`, parsed.nodeId);

  await assertNodePermission(node.id, "write", actorId);
  const timestamp = now();
  const metadataPatch = JSON.stringify(parsed.metadata);
  const [updatedNode] = await db
    .update(busabaseNodes)
    // PostgreSQL's jsonb concatenation is an atomic top-level merge, so
    // concurrent patches to different keys cannot overwrite one another.
    .set({
      metadata: sql<typeof node.metadata>`${busabaseNodes.metadata} || ${metadataPatch}::jsonb`,
      updatedAt: timestamp,
    })
    .where(
      and(
        eq(busabaseNodes.id, node.id),
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .returning();
  if (!updatedNode) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${parsed.nodeId}` });
  }

  const [base] = await db
    .select({ id: busabaseBases.id })
    .from(busabaseBases)
    .where(
      and(
        eq(busabaseBases.nodeId, updatedNode.id),
        eq(busabaseBases.spaceId, spaceId),
        isNull(busabaseBases.deletedAt),
      ),
    )
    .limit(1);

  await insertAuditEvent(db, {
    action: "node.metadata_updated",
    actorId,
    baseId: base?.id ?? null,
    metadata: {
      nodeId: updatedNode.id,
      updatedKeys: Object.keys(parsed.metadata).sort(),
    },
  });

  // Tell every connected dashboard the node changed. This is the only node
  // write with no change request behind it, so it was also the only one that
  // produced no realtime signal — leaving open whiteboard/workflow/HTML
  // editors showing a stale document (see publishNodeMetadataUpdated).
  await publishNodeMetadataUpdated({
    spaceId,
    nodeId: updatedNode.id,
    actorId,
    baseId: base?.id ?? null,
  });

  return toNodeVO(updatedNode, base?.id ?? null);
};

/**
 * Replace a node's system settings.
 *
 * Deliberately a REPLACE, not the top-level jsonb merge `updateNodeMetadata`
 * does. A merge cannot express "clear this key", and clearing is a real user
 * action here: removing `airappEngine` is how an AirApp goes back to following
 * its own `airapp.json` instead of a person's override. With a merge the only
 * way to say that would be a sentinel, and a sentinel in a settings bag is how
 * bags rot.
 *
 * `null` on a key means the same thing as omitting it — both clear it — because
 * a client editing one field of a form should not have to know which of the two
 * spellings the server wanted.
 *
 * Requires `write`, like the metadata endpoint. Unlike it, the input is a
 * closed schema, so an unknown key is a 400 rather than something stored and
 * silently ignored forever.
 */
export const updateNodeSettings = async (
  input: z.input<typeof updateNodeSettingsInputSchema>,
): Promise<NodeVO> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const parsed = updateNodeSettingsInputSchema.parse(input);
  const actorId = resolveActorId("local-user");

  const [node] = await db
    .select(nodeListColumns)
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, parsed.nodeId),
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  if (!node) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${parsed.nodeId}` });
  }

  await assertNodePermission(node.id, "write", actorId);

  // Drop nulls rather than storing them: absent and null mean the same thing,
  // and keeping only one of the two spellings on disk means readers never have
  // to handle both.
  const settings = Object.fromEntries(
    Object.entries(parsed.settings).filter(([, value]) => value !== null && value !== undefined),
  ) as typeof node.settings;

  const timestamp = now();
  const [updatedNode] = await db
    .update(busabaseNodes)
    .set({ settings, updatedAt: timestamp })
    .where(and(eq(busabaseNodes.id, parsed.nodeId), eq(busabaseNodes.spaceId, spaceId)))
    .returning();
  if (!updatedNode) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${parsed.nodeId}` });
  }

  const [base] = await db
    .select({ id: busabaseBases.id })
    .from(busabaseBases)
    .where(
      and(
        eq(busabaseBases.nodeId, updatedNode.id),
        eq(busabaseBases.spaceId, spaceId),
        isNull(busabaseBases.deletedAt),
      ),
    )
    .limit(1);

  await insertAuditEvent(db, {
    action: "node.settings_updated",
    actorId,
    baseId: base?.id ?? null,
    metadata: { nodeId: updatedNode.id, updatedKeys: Object.keys(settings).sort() },
  });

  await publishNodeMetadataUpdated({
    spaceId,
    nodeId: updatedNode.id,
    actorId,
    baseId: base?.id ?? null,
  });

  return toNodeVO(updatedNode, base?.id ?? null);
};

/**
 * Read one node's custom scenario prompts.
 *
 * Its own call rather than a field on `nodes.get`: the column is excluded from
 * every list read (see `schema.ts`'s `agentPrompts`), so the only way to reach
 * it is to ask for it, which is what the Ask-agent dialog does when it opens.
 *
 * Stored jsonb is `.safeParse`d rather than trusted. Rows written before the
 * write endpoint existed — the feature shipped storing this under
 * `metadata.agentPrompts`, reachable by the generic metadata PATCH — can hold a
 * shape this schema rejects, and the dialog must then show the node type's
 * defaults, not an error. Returning `null` is exactly that instruction.
 */
export const getNodeAgentPrompts = async (
  input: z.input<typeof getNodeAgentPromptsInputSchema>,
): Promise<{ nodeId: string; agentPrompts: CustomAgentPrompts | null }> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const parsed = getNodeAgentPromptsInputSchema.parse(input);
  const actorId = resolveActorId("local-user");

  const [node] = await db
    .select({ id: busabaseNodes.id, agentPrompts: busabaseNodes.agentPrompts })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, parsed.nodeId),
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  if (!node) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${parsed.nodeId}` });
  }

  await assertNodePermission(node.id, "read", actorId);

  if (node.agentPrompts === null || node.agentPrompts === undefined) {
    return { nodeId: node.id, agentPrompts: null };
  }
  const validated = customAgentPromptsSchema.safeParse(node.agentPrompts);
  return { nodeId: node.id, agentPrompts: validated.success ? validated.data : null };
};

/**
 * Replace one node's custom scenario prompts. Replace, never merge: the list is
 * ordered and keyed by the author, so a merge would have to invent a rule for
 * which side wins per key, and the CLI that writes this always sends the whole
 * file anyway.
 *
 * `null` clears the custom list. The UI still renders the node type's built-in
 * prompts because custom prompts are an additive tier, not an override.
 */
export const updateNodeAgentPrompts = async (
  input: z.input<typeof updateNodeAgentPromptsInputSchema>,
): Promise<{ nodeId: string; agentPrompts: CustomAgentPrompts | null }> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const parsed = updateNodeAgentPromptsInputSchema.parse(input);
  const actorId = resolveActorId("local-user");

  const [node] = await db
    .select({ id: busabaseNodes.id })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, parsed.nodeId),
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  if (!node) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${parsed.nodeId}` });
  }

  await assertNodePermission(node.id, "write", actorId);

  const timestamp = now();
  const [updatedNode] = await db
    .update(busabaseNodes)
    .set({ agentPrompts: parsed.agentPrompts, updatedAt: timestamp })
    .where(and(eq(busabaseNodes.id, parsed.nodeId), eq(busabaseNodes.spaceId, spaceId)))
    .returning();
  if (!updatedNode) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${parsed.nodeId}` });
  }

  const [base] = await db
    .select({ id: busabaseBases.id })
    .from(busabaseBases)
    .where(
      and(
        eq(busabaseBases.nodeId, updatedNode.id),
        eq(busabaseBases.spaceId, spaceId),
        isNull(busabaseBases.deletedAt),
      ),
    )
    .limit(1);

  await insertAuditEvent(db, {
    action: "node.agent_prompts_updated",
    actorId,
    baseId: base?.id ?? null,
    // The prompt bodies are the user's own text and can be large; the audit log
    // records that the list changed and how long it now is, not its contents.
    metadata: { nodeId: updatedNode.id, promptCount: parsed.agentPrompts?.length ?? null },
  });

  await publishNodeMetadataUpdated({
    spaceId,
    nodeId: updatedNode.id,
    actorId,
    baseId: base?.id ?? null,
  });

  return { nodeId: updatedNode.id, agentPrompts: parsed.agentPrompts };
};

/**
 * Toggle the current actor's favorite on a node — Notion-style "⭐ Favorites":
 * a true upsert-or-delete against the `(nodeId, actorId)` unique pair
 * (`busabase_favorites_node_actor_uniq`), never a blind insert. Race-safe at
 * the DB level, not just in-app: a concurrent double-toggle (two rapid clicks
 * before the first settles) can never create a duplicate row — the losing
 * insert is a no-op via `onConflictDoNothing`, so the pair always ends in a
 * single consistent state. Requires the node to be visible to the actor
 * first — favoriting an unknown/invisible nodeId is a clean NOT_FOUND, never
 * a silent no-op. Purely additive: never touches the node's real position in
 * the tree, only this side table.
 */
export const toggleNodeFavorite = async (
  nodeId: string,
  actorId: string,
): Promise<{ favorited: boolean }> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  await assertNodeVisible(nodeId, actorId);

  const [existing] = await db
    .select({ id: busabaseFavorites.id })
    .from(busabaseFavorites)
    .where(and(eq(busabaseFavorites.nodeId, nodeId), eq(busabaseFavorites.actorId, actorId)))
    .limit(1);

  if (existing) {
    await db.delete(busabaseFavorites).where(eq(busabaseFavorites.id, existing.id));
    return { favorited: false };
  }

  await db
    .insert(busabaseFavorites)
    .values({ id: id("fav"), spaceId, nodeId, actorId, createdAt: now() })
    .onConflictDoNothing();
  return { favorited: true };
};

/**
 * The current actor's favorited nodes, newest-favorited first, PO→VO mapped
 * via the same `toNodeVO` mapper every other node read uses. Filtered through
 * the SAME `archivedAt IS NULL` + `buildNodeVisibilityCondition` predicate
 * `listNodes`/`searchBusabase` already apply (not a second, possibly
 * diverging filter) — a favorited node that's later archived, purged, or
 * (cloud) hidden from this actor silently drops out of the list. The
 * `busabase_favorites` row itself is left untouched either way: a later
 * restore / visibility grant makes the node reappear on the next fetch,
 * since this is a read-time filter, not a destructive delete of the favorite.
 */
export const listFavoriteNodes = async (actorId: string): Promise<NodeVO[]> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();

  const rows = await db
    .select({ node: nodeListColumns })
    .from(busabaseFavorites)
    .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseFavorites.nodeId))
    .where(
      and(
        eq(busabaseFavorites.actorId, actorId),
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.archivedAt),
        buildNodeVisibilityCondition(db, actorId),
      ),
    )
    .orderBy(desc(busabaseFavorites.createdAt));

  const favoriteNodes = rows.map((row) => row.node);
  if (favoriteNodes.length === 0) return [];

  const baseRows = await fetchBaseRowsForNodeIds(
    db,
    favoriteNodes.map((node) => node.id),
  );
  const baseIdByNodeId = new Map(baseRows.map((base) => [base.nodeId, base.id]));
  // Same share resolution the tree gets — the Favorites group renders through
  // the very same sidebar row builder, so a favorited node must be able to
  // carry the shared marker too.
  const sharedNodeIds = await listOwnLiveShareNodeIds();
  return withFileFormats(
    favoriteNodes.map((node) =>
      toNodeVO(node, baseIdByNodeId.get(node.id) ?? null, [], false, sharedNodeIds.has(node.id)),
    ),
  );
};
