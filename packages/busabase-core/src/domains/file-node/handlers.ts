import "server-only";

import { ORPCError } from "@orpc/server";
import {
  createFileNodeInputSchema,
  listFileVersionsInputSchema,
} from "busabase-contract/domains/file-node/contract";
import type {
  ChangeRequestVO,
  FileNodeVO,
  FileVersionListVO,
  FileVersionVO,
  NodeVO,
} from "busabase-contract/types";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { z } from "zod";
import {
  assertContextCreationAllowed,
  getContextSpaceId,
  resolveActorId,
  resolveUserRefs,
  runWithContextCreationGuard,
  runWithSearchDatabase,
} from "../../context";
import { getDb } from "../../db";
import {
  busabaseAssetUsages,
  busabaseChangeRequests,
  busabaseCommits,
  busabaseNodes,
  busabaseOperations,
  type CommitPO,
  type NodePO,
  type OperationPO,
} from "../../db/schema";
import { parseCommitPayload } from "../../logic/commit-payload-schemas";
import { CURRENT_USER_ID, id, now, rootNodeIdForSpace } from "../../logic/kernel";
import { type MaterializeArgs, registerMaterializer } from "../../logic/materialize";
import {
  buildNodeVisibilityCondition,
  createTimeVisibilityMetadata,
  hasNodePermission,
  initializeNodeAcl,
  shouldAutoMerge,
} from "../../logic/node-acl";
import { assertContainerParent } from "../../logic/node-parent";
import { registerNodeRuntime } from "../../logic/node-runtime";
import {
  findActiveNodeByTypeAndSlug,
  isNodeSlugUniqueViolation,
  nodeSlugConflict,
} from "../../logic/node-slug";
import { ensureReady } from "../../logic/seed";
import {
  loadNodesByIds,
  type MergeCtx,
  recordMergedNodeCreate,
  recordPendingNodeCreate,
  toNodeVO,
} from "../../logic/store";
import {
  replaceAssetUsageRows,
  resolveAssetFile,
  resolveAssetFileForMaterialization,
} from "../assets/handlers";
import { getAssetTextStatus } from "../assets/logic/asset-texts-logic";
import { resolveUploaders } from "../assets/logic/asset-uploader";
import {
  FILE_NODE_ASSET_FIELD_SLUG,
  FILE_NODE_VERSION_FIELD_SLUG,
} from "../assets/logic/asset-usage-slots";

const getString = (value: unknown) => (typeof value === "string" ? value : null);

/**
 * A file node's backing Asset, read from the `busabase_asset_usages` row that
 * `syncFileNodeAssetUsage` maintains — NOT from `node.metadata.assetId`.
 *
 * The usage row was always the real reference: it is what the asset library's
 * where-used index and its delete guard count, and every write path already
 * kept it in step. `metadata.assetId` was a second copy of the same fact living
 * in the free-form extension bag, which `content/spec/node-content-storage.md`
 * (D1) rules out — two sources of truth that can drift, and a
 * product-enforced field the generic metadata endpoint could reach.
 *
 * One extra indexed lookup per file-node detail read. That read already issues
 * several queries (`loadNodesByIds`, `resolveAssetFile`, the text-status join)
 * and is never used to render a list, so this is not on a hot path.
 */
const getFileNodeAssetId = async (
  nodeId: string,
  tx?: Awaited<ReturnType<typeof getDb>>,
): Promise<string | null> => {
  const db = tx ?? (await getDb());
  const [usage] = await db
    .select({ assetId: busabaseAssetUsages.assetId })
    .from(busabaseAssetUsages)
    .where(
      and(
        eq(busabaseAssetUsages.nodeId, nodeId),
        eq(busabaseAssetUsages.ownerType, "file_node"),
        eq(busabaseAssetUsages.fieldSlug, FILE_NODE_ASSET_FIELD_SLUG),
      ),
    )
    .limit(1);
  return usage?.assetId ?? null;
};

const getFileNode = async (nodeIdOrSlug: string) => {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  // Node ACL: hidden file nodes resolve to null — indistinguishable from absent.
  const visible = buildNodeVisibilityCondition(db);
  const [byId] = await db
    .select()
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, nodeIdOrSlug),
        eq(busabaseNodes.spaceId, spaceId),
        eq(busabaseNodes.type, "file"),
        isNull(busabaseNodes.archivedAt),
        visible,
      ),
    )
    .limit(1);
  if (byId) {
    return byId;
  }
  const [bySlug] = await db
    .select()
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.slug, nodeIdOrSlug),
        eq(busabaseNodes.spaceId, spaceId),
        eq(busabaseNodes.type, "file"),
        isNull(busabaseNodes.archivedAt),
        visible,
      ),
    )
    .limit(1);
  return bySlug ?? null;
};

const syncFileNodeAssetUsage = async (
  nodeId: string,
  assetId: string,
  tx?: Awaited<ReturnType<typeof getDb>>,
) => {
  await replaceAssetUsageRows(
    { ownerType: "file_node", nodeId, recordId: "", fieldSlug: FILE_NODE_ASSET_FIELD_SLUG },
    [
      {
        assetId,
        ownerType: "file_node",
        nodeId,
        recordId: "",
        fieldSlug: FILE_NODE_ASSET_FIELD_SLUG,
      },
    ],
    tx,
  );
};

/** The Assets a File node's earlier versions stay mounted as (`file:version` usages). */
const getFileNodeVersionAssetIds = async (
  nodeId: string,
  tx: Awaited<ReturnType<typeof getDb>>,
): Promise<string[]> => {
  const rows = await tx
    .select({ assetId: busabaseAssetUsages.assetId })
    .from(busabaseAssetUsages)
    .where(
      and(
        eq(busabaseAssetUsages.nodeId, nodeId),
        eq(busabaseAssetUsages.ownerType, "file_node"),
        eq(busabaseAssetUsages.fieldSlug, FILE_NODE_VERSION_FIELD_SLUG),
      ),
    );
  return rows.map((row) => row.assetId);
};

const toFileNodeVO = async (node: NodePO): Promise<FileNodeVO> => {
  const assetId = await getFileNodeAssetId(node.id);
  if (!assetId) {
    throw new Error(`File node is missing assetId: ${node.id}`);
  }
  const nodeMap = await loadNodesByIds([node.id]);
  const nodeVO: NodeVO = nodeMap.get(node.id) ?? toNodeVO(node, null);
  const [asset, textStatus] = await Promise.all([
    resolveAssetFile(assetId),
    // Best-effort: a text-status lookup failure must degrade to "missing"
    // rather than break the whole node's render (this join runs once per
    // node across every folder listing — an N+1, and not something a
    // transient text-table hiccup should be able to take down).
    getAssetTextStatus(assetId).catch(() => "missing" as const),
  ]);
  const uploaderOf = await resolveUploaders([asset.createdBy]);
  return {
    node: nodeVO,
    asset: {
      id: asset.id,
      attachmentId: asset.attachmentId,
      name: asset.name,
      contentKind: asset.contentKind,
      metadata: asset.metadata,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      size: asset.size,
      url: asset.url,
      contentHash: asset.contentHash,
      usageCount: 0,
      textStatus,
      createdAt: node.createdAt.toISOString(),
      ...uploaderOf(asset.createdBy),
    },
  };
};

export const createFileNode = async (
  input: z.input<typeof createFileNodeInputSchema>,
): Promise<(FileNodeVO & { materialized: true }) | (ChangeRequestVO & { materialized: false })> => {
  await ensureReady();
  const db = await getDb();
  const parsed = createFileNodeInputSchema.parse(input);
  const parentNodeId = parsed.parentNodeId ?? rootNodeIdForSpace(getContextSpaceId());
  const existing = await getFileNode(parsed.slug);
  if (existing) {
    if (existing.parentId !== parentNodeId) throw nodeSlugConflict("file", parsed.slug);
    return { ...(await toFileNodeVO(existing)), materialized: true as const };
  }
  const asset = await resolveAssetFile(parsed.assetId);
  const [parentNodeRow] = await db
    .select()
    .from(busabaseNodes)
    .where(eq(busabaseNodes.id, parentNodeId))
    .limit(1);
  const parentNode = assertContainerParent(parentNodeRow, "file", parentNodeId);

  // Permission-aware default: merge immediately if the actor has `write` on
  // the parent node; otherwise (or with explicit `autoMerge: false`) propose
  // the File node as a pending node_create ChangeRequest instead.
  const autoMerge = shouldAutoMerge(
    parsed.autoMerge,
    await hasNodePermission(parentNode.id, "write"),
  );

  if (!autoMerge) {
    const changeRequest = await recordPendingNodeCreate({
      nodeType: "file",
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      parentNodeId: parentNode.id,
      // This one IS `assetId` in metadata, and correctly so: it is the
      // node_create OPERATION PAYLOAD, not the node row. `materializeFileNode`
      // reads it at merge time to know which Asset to mount, then drops it —
      // the merged node row carries no `assetId`, only a usage row. The rest
      // (`visibility`) it copies onto the row for `initializeNodeAcl`.
      metadata: { ...createTimeVisibilityMetadata(parsed.visibility), assetId: asset.id },
      message: parsed.message?.trim() || `Create file ${parsed.name}`,
      submittedBy: resolveActorId(CURRENT_USER_ID),
    });
    return { ...changeRequest, materialized: false as const };
  }

  await assertContextCreationAllowed({ nodes: 1 });

  const nodeId = id("nod");
  const timestamp = now();
  try {
    await runWithContextCreationGuard({ nodes: 1 }, async () => {
      await db.transaction(async (transaction) => {
        const tx = transaction as unknown as typeof db;
        const [lockedParent] = await tx
          .select()
          .from(busabaseNodes)
          .where(
            and(
              eq(busabaseNodes.id, parentNode.id),
              eq(busabaseNodes.spaceId, getContextSpaceId()),
            ),
          )
          .for("update")
          .limit(1);
        if (!lockedParent || lockedParent.deletedAt || lockedParent.archivedAt)
          throw new ORPCError("NOT_FOUND", { message: "Parent no longer exists" });
        await tx.insert(busabaseNodes).values({
          // Direct-materialization fast path: this insert never reaches
          // `mergeNodeCreate`, so the creator has to be stamped here too.
          createdBy: resolveActorId(CURRENT_USER_ID),
          id: nodeId,
          parentId: parentNode.id,
          type: "file",
          slug: parsed.slug,
          name: parsed.name,
          description: parsed.description,
          // The backing Asset is recorded by the usage row below. Keeping it out
          // of metadata avoids maintaining two sources of truth for one relation.
          // `visibility` is promoted out of it by `initializeNodeAcl` below.
          metadata: createTimeVisibilityMetadata(parsed.visibility),
          position: 0,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        await syncFileNodeAssetUsage(nodeId, asset.id, tx);
        await initializeNodeAcl(
          tx,
          getContextSpaceId(),
          nodeId,
          parentNode.id,
          resolveActorId(CURRENT_USER_ID),
        );
        await runWithSearchDatabase(tx, () =>
          recordMergedNodeCreate({
            nodeId,
            nodeType: "file",
            slug: parsed.slug,
            name: parsed.name,
            description: parsed.description,
            parentNodeId: parentNode.id,
            metadata: { assetId: asset.id },
            message: parsed.message?.trim() || `Create file ${parsed.name}`,
            submittedBy: resolveActorId(CURRENT_USER_ID),
          }),
        );
      });
    });
  } catch (error) {
    if (isNodeSlugUniqueViolation(error)) {
      const concurrent = await findActiveNodeByTypeAndSlug(db, {
        nodeType: "file",
        slug: parsed.slug,
      });
      if (concurrent?.parentId === parentNode.id) {
        return { ...(await toFileNodeVO(concurrent)), materialized: true as const };
      }
      throw nodeSlugConflict("file", parsed.slug);
    }
    throw error;
  }
  const [node] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.id, nodeId)).limit(1);
  if (!node) {
    throw new Error("Failed to create file node");
  }
  return { ...(await toFileNodeVO(node)), materialized: true as const };
};

export const getFileNodeDetail = async (nodeIdOrSlug: string): Promise<FileNodeVO> => {
  await ensureReady();
  const node = await getFileNode(nodeIdOrSlug);
  if (!node) {
    throw new ORPCError("NOT_FOUND", { message: `File not found: ${nodeIdOrSlug}` });
  }
  return toFileNodeVO(node);
};

// `listFileNodes` is gone with `GET /files`. It resolved a full AssetVO (plus a
// text-status lookup) PER row to answer "which File nodes exist" — the N+1 the
// unified summary list (`logic/nodes.ts`'s `listNodeSummaries`) exists to
// remove. `getFileNodeDetail` above still resolves the Asset for one node.

export const materializeFileNode = async (ctx: MergeCtx, args: MaterializeArgs) => {
  const { db, timestamp } = ctx;
  const { parentNode, fields } = args;
  const assetId = getString(fields.metadata?.assetId);
  if (!assetId) {
    throw new Error("File node create requires metadata.assetId");
  }
  const asset = await resolveAssetFileForMaterialization(assetId, db);
  // `assetId` arrives as a CREATE INPUT and is deliberately not persisted into
  // node metadata: the backing Asset is recorded by `syncFileNodeAssetUsage`
  // below, and `getFileNodeAssetId` reads it back from there. Keeping a second
  // copy in the free-form bag gave two sources of truth for one fact.
  //
  // The rest of the caller's metadata IS carried through — dropping it silently
  // discarded `metadata.visibility`, so a file node created as "private" came
  // out workspace-visible.
  const { assetId: _createInputAssetId, ...metadata } = fields.metadata ?? {};
  const nodeId = id("nod");
  await db.insert(busabaseNodes).values({
    id: nodeId,
    parentId: parentNode.id,
    type: "file",
    slug: fields.slug as string,
    name: fields.name as string,
    description: fields.description ?? "",
    metadata,
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await syncFileNodeAssetUsage(nodeId, asset.id, db);
  return nodeId;
};

registerMaterializer("file", materializeFileNode);
registerNodeRuntime("file", {
  hydrateDetail: async (node) => ({ type: "file", ...(await getFileNodeDetail(node.id)) }),
});

// ── Versions ─────────────────────────────────────────────────────────────────
//
// A new version of a File node is a `file_version_update` written through the
// unified `PUT /nodes/{nodeId}/content` (`{ kind: "file", assetId }`), so it is
// a Change Request like every other content write: merged at once with write
// access, reviewed otherwise. The node keeps its id, slug, name, links and
// place in the tree; only the Asset it points at changes. The replaced Asset
// stays mounted as a `file:version` usage (see `FILE_NODE_VERSION_FIELD_SLUG`)
// so it can still be read, listed and restored, and is never garbage.

interface FileVersionSnapshot {
  assetId: string;
  fileName: string;
  mimeType: string;
  size: number;
}

const toVersionSnapshot = (asset: {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
}): FileVersionSnapshot => ({
  assetId: asset.id,
  fileName: asset.fileName,
  mimeType: asset.mimeType,
  size: asset.size,
});

/**
 * The commit payload for a proposed new version, validated before any Change
 * Request exists. Reading the new Asset goes through the normal Asset read
 * gate: an upload the caller just staged, an earlier version of this node, or
 * a file the caller can already open elsewhere — never somebody else's
 * unmounted upload or a file from a node the caller cannot see.
 */
export const prepareFileVersionContent = async (
  node: NodePO,
  assetId: string,
): Promise<Record<string, unknown>> => {
  const db = await getDb();
  const asset = await resolveAssetFile(assetId, db);
  const currentAssetId = await getFileNodeAssetId(node.id, db);
  if (currentAssetId === asset.id) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Asset ${asset.id} is already the current version of file ${node.slug}. Upload the new file first and pass its assetId.`,
    });
  }
  // The caller can read the node (it resolved through the visibility gate), and
  // that is exactly what grants reading its current file — so the snapshot of
  // the file being replaced skips the Asset gate.
  const previous = currentAssetId
    ? await resolveAssetFileForMaterialization(currentAssetId, db).catch(() => null)
    : null;
  return {
    ...toVersionSnapshot(asset),
    previous: previous ? toVersionSnapshot(previous) : null,
  };
};

/**
 * Merge handler for `file_version_update`, dispatched from `cr-lifecycle.ts`.
 * Last write wins, but nothing is lost: whatever is current at merge time (not
 * what was current when the version was proposed) is the one kept as a version.
 */
export const mergeFileVersionUpdate = async (
  ctx: MergeCtx,
  item: OperationPO,
  node: NodePO,
  headCommit: CommitPO,
): Promise<void> => {
  if (node.type !== "file") {
    throw new Error(`Invalid file version operation target: ${item.id}`);
  }
  const { db, timestamp } = ctx;
  const fields = parseCommitPayload("file_version_update", headCommit.payload);
  const asset = await resolveAssetFileForMaterialization(fields.assetId, db);
  const currentAssetId = await getFileNodeAssetId(node.id, db);
  if (currentAssetId !== asset.id) {
    const versions = new Set(await getFileNodeVersionAssetIds(node.id, db));
    if (currentAssetId) versions.add(currentAssetId);
    // A restore makes an old version current again; it is not also a version.
    versions.delete(asset.id);
    await replaceAssetUsageRows(
      {
        ownerType: "file_node",
        nodeId: node.id,
        recordId: "",
        fieldSlug: FILE_NODE_VERSION_FIELD_SLUG,
      },
      [...versions].sort().map((versionAssetId) => ({
        assetId: versionAssetId,
        ownerType: "file_node" as const,
        nodeId: node.id,
        recordId: "",
        fieldSlug: FILE_NODE_VERSION_FIELD_SLUG,
      })),
      db,
    );
    await syncFileNodeAssetUsage(node.id, asset.id, db);
  }
  await db.update(busabaseNodes).set({ updatedAt: timestamp }).where(eq(busabaseNodes.id, node.id));
};

const createAssetIdOf = (payload: Record<string, unknown>): string | null => {
  const metadata = payload.metadata;
  if (!metadata || typeof metadata !== "object") return null;
  const assetId = (metadata as Record<string, unknown>).assetId;
  return typeof assetId === "string" ? assetId : null;
};

/**
 * `GET /files/{nodeId}/versions` — the timeline of files this node has pointed
 * at, newest first. Built from the merged `file_version_update` history plus
 * the file the node was created with; each entry resolves its Asset for the
 * current name, size and download URL. An Asset that no longer exists (only
 * possible for history written before versions were kept mounted) is left out
 * rather than shown as a broken download.
 */
export const listFileNodeVersions = async (
  input: z.input<typeof listFileVersionsInputSchema>,
): Promise<FileVersionListVO> => {
  await ensureReady();
  const parsed = listFileVersionsInputSchema.parse(input);
  const node = await getFileNode(parsed.nodeId);
  if (!node) {
    throw new ORPCError("NOT_FOUND", { message: `File not found: ${parsed.nodeId}` });
  }
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const updates = await db
    .select({
      payload: busabaseCommits.payload,
      author: busabaseCommits.author,
      message: busabaseCommits.message,
      commitCreatedAt: busabaseCommits.createdAt,
      changeRequestId: busabaseOperations.changeRequestId,
      mergedAt: busabaseChangeRequests.mergedAt,
    })
    .from(busabaseOperations)
    .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
    .innerJoin(
      busabaseChangeRequests,
      eq(busabaseChangeRequests.id, busabaseOperations.changeRequestId),
    )
    .where(
      and(
        eq(busabaseOperations.spaceId, spaceId),
        eq(busabaseOperations.nodeId, node.id),
        eq(busabaseOperations.operation, "file_version_update"),
        eq(busabaseOperations.status, "merged"),
      ),
    )
    .orderBy(desc(busabaseChangeRequests.mergedAt), desc(busabaseCommits.createdAt));

  // The node_create operation carries the file the node was created with. Its
  // operation row (not its commit) is the one stamped with the node id when a
  // reviewed create merges, so look it up through the operation.
  const [createOperation] = await db
    .select({
      payload: busabaseCommits.payload,
      author: busabaseCommits.author,
      message: busabaseCommits.message,
      changeRequestId: busabaseOperations.changeRequestId,
    })
    .from(busabaseOperations)
    .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
    .where(
      and(
        eq(busabaseOperations.spaceId, spaceId),
        eq(busabaseOperations.nodeId, node.id),
        eq(busabaseOperations.operation, "node_create"),
        eq(busabaseOperations.status, "merged"),
      ),
    )
    .limit(1);

  const currentAssetId = await getFileNodeAssetId(node.id, db);
  const oldestUpdate = updates.at(-1);
  const oldestPrevious = oldestUpdate
    ? parseCommitPayload("file_version_update", oldestUpdate.payload).previous
    : null;
  const createdAssetId =
    oldestPrevious?.assetId ??
    (createOperation ? createAssetIdOf(createOperation.payload) : null) ??
    (updates.length === 0 ? currentAssetId : null);

  interface Entry {
    assetId: string;
    kind: FileVersionVO["kind"];
    createdAt: Date;
    author: string | null;
    message: string | null;
    changeRequestId: string | null;
  }
  const entries: Entry[] = updates.map((update) => ({
    assetId: parseCommitPayload("file_version_update", update.payload).assetId,
    kind: "version",
    createdAt: update.mergedAt ?? update.commitCreatedAt,
    author: update.author,
    message: update.message,
    changeRequestId: update.changeRequestId,
  }));
  if (createdAssetId) {
    entries.push({
      assetId: createdAssetId,
      kind: "created",
      createdAt: node.createdAt,
      author: createOperation?.author ?? node.createdBy ?? null,
      message: createOperation?.message ?? null,
      changeRequestId: createOperation?.changeRequestId ?? null,
    });
  }
  // Something moved the node off its recorded history (a write path that
  // predates versions): the file it shows now still leads the list.
  if (currentAssetId && entries[0]?.assetId !== currentAssetId) {
    entries.unshift({
      assetId: currentAssetId,
      kind: "version",
      createdAt: node.updatedAt,
      author: null,
      message: null,
      changeRequestId: null,
    });
  }

  // Read access to the node is what authorizes reading its versions — but only
  // the files actually mounted on it (current or `file:version`). History is
  // commit payload; an Asset it names that this node does not hold is left out
  // rather than resolved past the Asset read gate.
  const mounted = new Set(await getFileNodeVersionAssetIds(node.id, db));
  if (currentAssetId) mounted.add(currentAssetId);
  const assets = new Map<string, Awaited<ReturnType<typeof resolveAssetFile>> | null>();
  for (const assetId of new Set(entries.map((entry) => entry.assetId))) {
    assets.set(
      assetId,
      mounted.has(assetId)
        ? await resolveAssetFileForMaterialization(assetId, db).catch(() => null)
        : null,
    );
  }
  const users = await resolveUserRefs(entries.map((entry) => entry.author));

  let currentMarked = false;
  const versions: FileVersionVO[] = [];
  for (const entry of entries) {
    const asset = assets.get(entry.assetId);
    if (!asset) continue;
    const current = !currentMarked && entry.assetId === currentAssetId;
    if (current) currentMarked = true;
    const user = entry.author ? users.get(entry.author) : undefined;
    versions.push({
      assetId: asset.id,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      size: asset.size,
      url: asset.url,
      current,
      kind: entry.kind,
      createdAt: entry.createdAt.toISOString(),
      author: entry.author
        ? { id: entry.author, name: user?.name ?? null, image: user?.image ?? null }
        : null,
      message: entry.message,
      changeRequestId: entry.changeRequestId,
    });
  }
  return { nodeId: node.id, versions };
};
