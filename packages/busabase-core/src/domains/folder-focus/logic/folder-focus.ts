import { ORPCError } from "@orpc/server";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import { hasCapability } from "busabase-contract/domains";
import type {
  FolderFocusRefVO,
  FolderFocusStateVO,
  FolderSubtreeInput,
  FolderSubtreeVO,
  SetDefaultFocusFolderInput,
  SetFolderFocusInput,
} from "busabase-contract/domains/folder-focus/types";
import {
  FolderSubtreeInputSchema,
  SetDefaultFocusFolderInputSchema,
  SetFolderFocusInputSchema,
} from "busabase-contract/domains/folder-focus/types";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { getDb } from "../../../db";
import {
  busabaseBases,
  busabaseChangeRequests,
  busabaseCommits,
  busabaseFavorites,
  busabaseNodes,
  busabaseOperations,
} from "../../../db/schema";
import { insertAuditEvent } from "../../../logic/audit-writer";
import { rootNodeIdForSpace } from "../../../logic/kernel";
import { buildNodeVisibilityCondition } from "../../../logic/node-acl";
import { channelExpr, HAND_CHANNEL_VALUES, isHandChannel } from "../../../logic/provenance-channel";
import { busabaseFolderFocus, busabaseSpaceFolderFocusDefault } from "../schema/folder-focus";

/** The request-scoped database (`getDb()`); the visibility filter needs its full schema type. */
export type FolderFocusDb = Awaited<ReturnType<typeof getDb>>;

/** Resolved by the router from the request context; never caller-provided. */
export interface FolderFocusActor {
  spaceId: string;
  actorId: string;
  isSpaceManager: boolean;
  permissionLevel: ApiKeyPermissionLevel;
  credentialPermissionCeiling?: ApiKeyPermissionLevel;
  isVisitor: boolean;
  /**
   * The open-source single-user install: no host-authenticated actor, so
   * change requests carry whatever author label their writer chose
   * (`local-producer` by default) and are all, by definition, this one
   * person's. "Areas you work in" then counts every hand-made change.
   */
  singleUser?: boolean;
}

/** How many recently entered folders the row keeps. */
export const RECENT_FOLDER_LIMIT = 8;
/** How far back hand-made changes count toward "areas you work in". */
export const ACTIVE_AREA_WINDOW_DAYS = 90;
/** At most this many areas come back in the `active` block. */
export const ACTIVE_AREA_LIMIT = 5;
/** The newest N hand-made operations are enough to rank areas. */
const ACTIVE_AREA_OPERATION_SCAN = 500;
const PINNED_LIMIT = 8;
/** Guards the ancestor walk against a corrupted (cyclic) tree. */
const MAX_ANCESTOR_STEPS = 64;
/**
 * The most node ids `subtree` returns (about 100 KB of JSON). Past it the
 * sidebar falls back to the levels it has loaded for the rest.
 */
export const SUBTREE_ID_LIMIT = 5000;

const assertAccess = (actor: FolderFocusActor, required: "read" | "manage") => {
  if (
    actor.isVisitor ||
    !hasApiKeyLevel(actor.permissionLevel, required) ||
    (actor.credentialPermissionCeiling !== undefined &&
      !hasApiKeyLevel(actor.credentialPermissionCeiling, required)) ||
    (required === "manage" && !actor.isSpaceManager)
  ) {
    throw new ORPCError("FORBIDDEN", {
      message:
        required === "manage"
          ? "Only space managers can choose the folder new members open in"
          : "Folder focus needs read access to this space",
    });
  }
};

const toRef = (row: {
  id: string;
  slug: string;
  name: string;
  icon: unknown;
}): FolderFocusRefVO => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  icon: row.icon ?? null,
});

/**
 * Live (not archived/deleted) FOLDER nodes among `ids` that this person may
 * read, keyed by id. Everything the selector shows goes through here, so a
 * folder that was trashed or hidden from someone silently drops out.
 */
const resolveVisibleFolders = async (
  db: FolderFocusDb,
  actor: Pick<FolderFocusActor, "spaceId" | "actorId">,
  ids: readonly string[],
): Promise<Map<string, FolderFocusRefVO>> => {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({
      id: busabaseNodes.id,
      slug: busabaseNodes.slug,
      name: busabaseNodes.name,
      icon: busabaseNodes.icon,
    })
    .from(busabaseNodes)
    .where(
      and(
        inArray(busabaseNodes.id, unique),
        eq(busabaseNodes.spaceId, actor.spaceId),
        eq(busabaseNodes.type, "folder"),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
        buildNodeVisibilityCondition(db, actor.actorId),
      ),
    );
  return new Map(rows.map((row) => [row.id, toRef(row)]));
};

const pickInOrder = (ids: readonly string[], resolved: Map<string, FolderFocusRefVO>) =>
  ids.flatMap((id) => {
    const ref = resolved.get(id);
    return ref ? [ref] : [];
  });

/**
 * The top-level area (a direct child of the space root) each node sits under.
 * Walks `parentId` upward level by level — one query per tree level, not per
 * node — and stops at the root.
 */
export const resolveTopLevelAreas = async (
  db: FolderFocusDb,
  spaceId: string,
  nodeIds: readonly string[],
): Promise<Map<string, string>> => {
  const rootId = rootNodeIdForSpace(spaceId);
  const parentOf = new Map<string, string | null>();
  let frontier = [...new Set(nodeIds)].filter((id) => id && id !== rootId);
  for (let step = 0; step < MAX_ANCESTOR_STEPS && frontier.length > 0; step += 1) {
    const rows = await db
      .select({ id: busabaseNodes.id, parentId: busabaseNodes.parentId })
      .from(busabaseNodes)
      .where(and(inArray(busabaseNodes.id, frontier), eq(busabaseNodes.spaceId, spaceId)));
    for (const row of rows) parentOf.set(row.id, row.parentId);
    frontier = [
      ...new Set(
        rows
          .map((row) => row.parentId)
          .filter(
            (id): id is string => Boolean(id) && id !== rootId && !parentOf.has(id as string),
          ),
      ),
    ];
  }
  const areaOf = new Map<string, string>();
  for (const nodeId of nodeIds) {
    let current: string | undefined = nodeId;
    for (let step = 0; current && step < MAX_ANCESTOR_STEPS; step += 1) {
      const parent = parentOf.get(current);
      if (parent === undefined) break;
      if (parent === rootId) {
        areaOf.set(nodeId, current);
        break;
      }
      current = parent ?? undefined;
    }
  }
  return areaOf;
};

/**
 * Top-level areas this person changed BY HAND, most-changed first.
 *
 * Only change requests whose provenance channel is a hand channel (`web_ui` /
 * `browser`, see `logic/provenance-channel.ts`) count. `submitted_by` names the
 * human owner even when their agent wrote through their key, so without this
 * filter a person whose agents work across the space would get every area
 * back — measured on a real team space: 5 of 3,000 changes in a week were
 * made in the web UI.
 */
export const listHandActiveAreaIds = async (
  db: FolderFocusDb,
  actor: Pick<FolderFocusActor, "spaceId" | "actorId" | "singleUser">,
  options: { now?: Date; windowDays?: number; limit?: number } = {},
): Promise<string[]> => {
  const now = options.now ?? new Date();
  const since = new Date(
    now.getTime() - (options.windowDays ?? ACTIVE_AREA_WINDOW_DAYS) * 24 * 60 * 60 * 1000,
  );
  // One row per OPERATION, not per change request: a node-tree change request
  // carries no node id of its own (it may create, move and rename several
  // nodes at once), and an unmerged create names only its parent, in the
  // commit payload — the same rule the inbox's per-node filter uses.
  const rows = await db
    .select({
      nodeId: busabaseOperations.nodeId,
      baseNodeId: busabaseBases.nodeId,
      changeRequestNodeId: busabaseChangeRequests.nodeId,
      createParentId: sql<
        string | null
      >`case when ${busabaseOperations.operation} = 'node_create' then ${busabaseCommits.payload}->>'parentNodeId' end`,
      channel: channelExpr,
    })
    .from(busabaseOperations)
    .innerJoin(
      busabaseChangeRequests,
      eq(busabaseChangeRequests.id, busabaseOperations.changeRequestId),
    )
    .leftJoin(busabaseBases, eq(busabaseBases.id, busabaseOperations.baseId))
    .leftJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
    .where(
      and(
        eq(busabaseChangeRequests.spaceId, actor.spaceId),
        actor.singleUser ? undefined : eq(busabaseChangeRequests.submittedBy, actor.actorId),
        gte(busabaseChangeRequests.createdAt, since),
        inArray(channelExpr, [...HAND_CHANNEL_VALUES]),
      ),
    )
    .orderBy(desc(busabaseChangeRequests.createdAt))
    .limit(ACTIVE_AREA_OPERATION_SCAN);
  // Belt and braces: the SQL predicate above and `isHandChannel` are the same
  // rule; filtering again here keeps a future edit to one of them honest.
  const touched = rows
    .filter((row) => isHandChannel(row.channel))
    .map((row) => row.nodeId ?? row.baseNodeId ?? row.changeRequestNodeId ?? row.createParentId)
    .filter((id): id is string => Boolean(id));
  if (touched.length === 0) return [];
  const areaOf = await resolveTopLevelAreas(db, actor.spaceId, touched);
  const counts = new Map<string, number>();
  for (const nodeId of touched) {
    const area = areaOf.get(nodeId);
    if (area) counts.set(area, (counts.get(area) ?? 0) + 1);
  }
  // Only live folders this person can open are areas. Filtering BEFORE the
  // ranking is cut matters: a top-level Base or Doc edited by hand all day, or
  // an area since archived or hidden, would otherwise take a slot and then be
  // dropped by the caller, leaving the block short or empty.
  const folders = await resolveVisibleFolders(db, actor, [...counts.keys()]);
  return [...counts.entries()]
    .filter(([area]) => folders.has(area))
    .sort((left, right) => right[1] - left[1])
    .slice(0, options.limit ?? ACTIVE_AREA_LIMIT)
    .map(([area]) => area);
};

const readRow = async (db: FolderFocusDb, actor: FolderFocusActor) => {
  const [row] = await db
    .select()
    .from(busabaseFolderFocus)
    .where(
      and(
        eq(busabaseFolderFocus.spaceId, actor.spaceId),
        eq(busabaseFolderFocus.actorId, actor.actorId),
      ),
    )
    .limit(1);
  return row ?? null;
};

const readDefaultFolderId = async (db: FolderFocusDb, spaceId: string) => {
  const [row] = await db
    .select({ folderNodeId: busabaseSpaceFolderFocusDefault.folderNodeId })
    .from(busabaseSpaceFolderFocusDefault)
    .where(eq(busabaseSpaceFolderFocusDefault.spaceId, spaceId))
    .limit(1);
  return row?.folderNodeId ?? null;
};

const listPinnedFolderIds = async (db: FolderFocusDb, actor: FolderFocusActor) => {
  const rows = await db
    .select({ id: busabaseNodes.id })
    .from(busabaseFavorites)
    .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseFavorites.nodeId))
    .where(
      and(
        eq(busabaseFavorites.actorId, actor.actorId),
        eq(busabaseNodes.spaceId, actor.spaceId),
        eq(busabaseNodes.type, "folder"),
      ),
    )
    .orderBy(desc(busabaseFavorites.createdAt))
    .limit(PINNED_LIMIT);
  return rows.map((row) => row.id);
};

export const getFolderFocus = async (
  db: FolderFocusDb,
  actor: FolderFocusActor,
): Promise<FolderFocusStateVO> => {
  assertAccess(actor, "read");
  const [row, defaultFolderId, pinnedIds, activeIds] = await Promise.all([
    readRow(db, actor),
    readDefaultFolderId(db, actor.spaceId),
    listPinnedFolderIds(db, actor),
    listHandActiveAreaIds(db, actor),
  ]);
  const recentIds = row?.recentFolderNodeIds ?? [];
  const resolved = await resolveVisibleFolders(db, actor, [
    ...(row?.focusFolderNodeId ? [row.focusFolderNodeId] : []),
    ...(defaultFolderId ? [defaultFolderId] : []),
    ...pinnedIds,
    ...activeIds,
    ...recentIds,
  ]);
  // Each folder appears once, in its highest-priority block.
  const seen = new Set<string>();
  const take = (ids: readonly string[]) =>
    pickInOrder(ids, resolved).filter((ref) => {
      if (seen.has(ref.id)) return false;
      seen.add(ref.id);
      return true;
    });
  const pinned = take(pinnedIds);
  const active = take(activeIds);
  const recent = take(recentIds);
  return {
    focusFolder: row?.focusFolderNodeId ? (resolved.get(row.focusFolderNodeId) ?? null) : null,
    chosen: row !== null,
    defaultFolder: defaultFolderId ? (resolved.get(defaultFolderId) ?? null) : null,
    mine: { pinned, active, recent },
  };
};

/**
 * Refusals are `BAD_REQUEST`, never `NOT_FOUND` — same reasoning as the space
 * welcome: a client reads a 404 on this route as "server too old".
 */
const assertFocusableFolder = async (
  db: FolderFocusDb,
  actor: FolderFocusActor,
  folderNodeId: string,
) => {
  const resolved = await resolveVisibleFolders(db, actor, [folderNodeId]);
  if (!resolved.has(folderNodeId)) {
    throw new ORPCError("BAD_REQUEST", {
      message: `"${folderNodeId}" is not a folder you can open in this space. Pass the id of a live folder node.`,
    });
  }
};

export const setFolderFocus = async (
  db: FolderFocusDb,
  actor: FolderFocusActor,
  input: SetFolderFocusInput,
): Promise<FolderFocusStateVO> => {
  assertAccess(actor, "read");
  const { folderNodeId } = SetFolderFocusInputSchema.parse(input);
  if (folderNodeId) await assertFocusableFolder(db, actor, folderNodeId);
  const row = await readRow(db, actor);
  const previous = row?.recentFolderNodeIds ?? [];
  const recentFolderNodeIds = folderNodeId
    ? [folderNodeId, ...previous.filter((id) => id !== folderNodeId)].slice(0, RECENT_FOLDER_LIMIT)
    : previous;
  const updatedAt = new Date();
  await db
    .insert(busabaseFolderFocus)
    .values({
      spaceId: actor.spaceId,
      actorId: actor.actorId,
      focusFolderNodeId: folderNodeId,
      recentFolderNodeIds,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: [busabaseFolderFocus.spaceId, busabaseFolderFocus.actorId],
      set: { focusFolderNodeId: folderNodeId, recentFolderNodeIds, updatedAt },
    });
  return getFolderFocus(db, actor);
};

export const setDefaultFocusFolder = async (
  db: FolderFocusDb,
  actor: FolderFocusActor,
  input: SetDefaultFocusFolderInput,
): Promise<FolderFocusStateVO> => {
  assertAccess(actor, "manage");
  const { folderNodeId } = SetDefaultFocusFolderInputSchema.parse(input);
  if (folderNodeId) await assertFocusableFolder(db, actor, folderNodeId);
  const updatedAt = new Date();
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ folderNodeId: busabaseSpaceFolderFocusDefault.folderNodeId })
      .from(busabaseSpaceFolderFocusDefault)
      .where(eq(busabaseSpaceFolderFocusDefault.spaceId, actor.spaceId));
    await tx
      .insert(busabaseSpaceFolderFocusDefault)
      .values({ spaceId: actor.spaceId, folderNodeId, updatedAt })
      .onConflictDoUpdate({
        target: busabaseSpaceFolderFocusDefault.spaceId,
        set: { folderNodeId, updatedAt },
      });
    if ((before?.folderNodeId ?? null) !== folderNodeId)
      await insertAuditEvent(
        tx,
        { action: "space.default_folder_updated", nodeId: folderNodeId },
        updatedAt,
        actor.spaceId,
      );
  });
  return getFolderFocus(db, actor);
};

/**
 * The live nodes under a folder that this person can see — what the sidebar's
 * Favorites group is narrowed to inside folder mode. Walks one query per level,
 * like the tree: only into folders this person can see, the same rule that
 * keeps a node under a hidden folder out of the tree.
 */
export const listFolderSubtreeIds = async (
  db: FolderFocusDb,
  actor: FolderFocusActor,
  input: FolderSubtreeInput,
): Promise<FolderSubtreeVO> => {
  assertAccess(actor, "read");
  const { folderNodeId } = FolderSubtreeInputSchema.parse(input);
  await assertFocusableFolder(db, actor, folderNodeId);
  const seen = new Set<string>([folderNodeId]);
  const nodeIds: string[] = [];
  let frontier = [folderNodeId];
  for (let level = 0; level < MAX_ANCESTOR_STEPS && frontier.length > 0; level += 1) {
    const rows = await db
      .select({ id: busabaseNodes.id, type: busabaseNodes.type })
      .from(busabaseNodes)
      .where(
        and(
          eq(busabaseNodes.spaceId, actor.spaceId),
          inArray(busabaseNodes.parentId, frontier),
          isNull(busabaseNodes.archivedAt),
          isNull(busabaseNodes.deletedAt),
          buildNodeVisibilityCondition(db, actor.actorId),
        ),
      );
    const next: string[] = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      if (nodeIds.length >= SUBTREE_ID_LIMIT) return { nodeIds, truncated: true };
      nodeIds.push(row.id);
      if (hasCapability(row.type, "container")) next.push(row.id);
    }
    frontier = next;
  }
  return { nodeIds, truncated: false };
};
