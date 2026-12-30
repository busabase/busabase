import "server-only";

import { ORPCError } from "@orpc/server";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import { isPubliclyReadableNodeType } from "busabase-contract/domains";
import { and, eq, sql } from "drizzle-orm";
import {
  getContextCredentialPermissionCeiling,
  getContextEmbedRecordScope,
  getContextSpaceId,
  isAnonymousVisitor,
  isPublicVisitor,
  resolveActorId,
} from "../../../context";
import { getDb } from "../../../db";
import { busabaseNodes } from "../../../db/schema";
import { buildTaskAclSql } from "../../../logic/acl-list-sql";
import { hasNodePermission, hasWorkspacePermission } from "../../../logic/node-acl";
import { busabaseTasks } from "../../tasks/schema/tasks";
import { busabaseAssets, busabaseAssetUsages } from "../schema/assets";
import { buildAssetContentUrl } from "../utils/asset-content-url";
import { unattachedAssetMessage } from "../utils/unattached-asset";

/**
 * A task is no node, so a picture uploaded for one is mounted nowhere. It is for
 * whoever can see a task that shows it, when the person who asked uploaded it:
 * naming somebody else's upload in a task of one's own opens nothing.
 */
const isShownInVisibleTask = async (
  db: Awaited<ReturnType<typeof getDb>>,
  asset: { id: string; createdBy: string | null },
): Promise<boolean> => {
  if (!asset.createdBy) return false;
  const [task] = await db
    .select({ id: busabaseTasks.id })
    .from(busabaseTasks)
    .where(
      and(
        buildTaskAclSql(db),
        eq(busabaseTasks.requesterId, asset.createdBy),
        sql`strpos(${busabaseTasks.brief}::text, ${buildAssetContentUrl(asset.id)}) > 0`,
      ),
    )
    .limit(1);
  return Boolean(task);
};

const assetNotFound = (assetId: string) =>
  new ORPCError("NOT_FOUND", { message: `Asset not found: ${assetId}` });

/**
 * Asset authority follows mounted usages. Reads require one visible usage and
 * expose only those usages; mutations require authority on every usage.
 * Unmounted assets are visible only to workspace managers, their staging creator and
 * whoever can see a task they are shown in.
 */
export const assertAssetPermission = async (
  assetId: string,
  required: ApiKeyPermissionLevel,
  inputDb?: Awaited<ReturnType<typeof getDb>>,
): Promise<Set<string>> => {
  const db = inputDb ?? (await getDb());
  const spaceId = getContextSpaceId();
  const [asset] = await db
    .select({ id: busabaseAssets.id, createdBy: busabaseAssets.createdBy })
    .from(busabaseAssets)
    .where(and(eq(busabaseAssets.id, assetId), eq(busabaseAssets.spaceId, spaceId)))
    .limit(1);
  if (!asset) throw assetNotFound(assetId);

  const recordScope = getContextEmbedRecordScope();

  const usages = await db
    .select({
      nodeId: busabaseAssetUsages.nodeId,
      nodeType: busabaseNodes.type,
      archivedAt: busabaseNodes.archivedAt,
      deletedAt: busabaseNodes.deletedAt,
    })
    .from(busabaseAssetUsages)
    .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseAssetUsages.nodeId))
    .where(
      and(
        eq(busabaseAssetUsages.assetId, assetId),
        eq(busabaseAssetUsages.spaceId, spaceId),
        // A record capability cannot borrow another row's asset mount merely
        // because both records live in the same readable Base.
        recordScope
          ? and(
              eq(busabaseAssetUsages.nodeId, recordScope.baseNodeId),
              eq(busabaseAssetUsages.recordId, recordScope.recordId),
            )
          : undefined,
      ),
    );
  const nodeIds = [...new Set(usages.map((usage) => usage.nodeId))];
  if (nodeIds.length === 0) {
    if (recordScope) throw assetNotFound(assetId);
    // Link-authorized visitors never stage uploads. An Embed Link runs as its
    // creator for attribution only, so "the creator's own staging upload" must
    // not become readable to whoever holds the link.
    const isUploaderWithinKeyLevel =
      !isPublicVisitor() &&
      asset.createdBy === resolveActorId("local-producer") &&
      hasApiKeyLevel(getContextCredentialPermissionCeiling(), required);
    if (isUploaderWithinKeyLevel && hasApiKeyLevel("changeRequest", required)) return new Set();
    // An unmounted asset has no node to derive authority from, so somebody
    // else's staging upload is manager-only. `manage`, not `write`: a `member`
    // now carries a `write` workspace baseline, and it must not double as
    // "manager" here (same reasoning as `assertCanApproveChangeRequest`).
    if (hasWorkspacePermission("manage")) return new Set();
    if (required === "read" && (await isShownInVisibleTask(db, asset))) return new Set();
    // The uploader knows the file exists, so they can be told what is missing. Anyone else
    // gets the same answer as for an id that names nothing.
    if (isUploaderWithinKeyLevel) {
      throw new ORPCError("CONFLICT", { message: unattachedAssetMessage(assetId) });
    }
    throw assetNotFound(assetId);
  }

  const visible = new Set<string>();
  for (const nodeId of nodeIds) {
    // Public runtime access does not grant generic access to AirApp source
    // assets. A shared asset may still be read through a legitimate public
    // File/Drive/Doc mount; use the actual mount type and active state, never a
    // caller hint. Public scopes can remain materialized on archived rows.
    if (
      isAnonymousVisitor() &&
      !usages.some(
        (usage) =>
          usage.nodeId === nodeId &&
          !usage.archivedAt &&
          !usage.deletedAt &&
          isPubliclyReadableNodeType(usage.nodeType),
      )
    )
      continue;
    if (await hasNodePermission(nodeId, required, undefined, db)) visible.add(nodeId);
  }
  if (required === "read" ? visible.size === 0 : visible.size !== nodeIds.length) {
    throw assetNotFound(assetId);
  }
  return visible;
};
