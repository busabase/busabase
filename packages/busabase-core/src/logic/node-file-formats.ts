import "server-only";

import type { NodeFileFormat } from "busabase-contract/contract/schemas";
import type { NodeVO } from "busabase-contract/types";
import { and, eq, inArray } from "drizzle-orm";
import { getContextSpaceId } from "../context";
import { getDb } from "../db";
import { attachments } from "../db/schema";
import { FILE_NODE_ASSET_FIELD_SLUG } from "../domains/assets/logic/asset-usage-slots";
import { busabaseAssets, busabaseAssetUsages } from "../domains/assets/schema/assets";

/**
 * The current file of each given File node, in one query. Callers pass ids they
 * have already ACL-filtered: this adds nothing a viewer of the node cannot see.
 */
export const loadFileNodeFormats = async (
  nodeIds: string[],
): Promise<Map<string, NodeFileFormat>> => {
  if (nodeIds.length === 0) return new Map();
  const db = await getDb();
  const rows = await db
    .select({
      nodeId: busabaseAssetUsages.nodeId,
      fileName: attachments.fileName,
      mimeType: attachments.mimeType,
    })
    .from(busabaseAssetUsages)
    .innerJoin(busabaseAssets, eq(busabaseAssetUsages.assetId, busabaseAssets.id))
    .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
    .where(
      and(
        eq(busabaseAssetUsages.spaceId, getContextSpaceId()),
        eq(busabaseAssetUsages.ownerType, "file_node"),
        eq(busabaseAssetUsages.fieldSlug, FILE_NODE_ASSET_FIELD_SLUG),
        inArray(busabaseAssetUsages.nodeId, nodeIds),
      ),
    );
  return new Map(
    rows.map((row) => [row.nodeId, { fileName: row.fileName, mimeType: row.mimeType }]),
  );
};

/** Fill `file` on every File node of a listing, nested children included. */
export const withFileFormats = async (nodes: NodeVO[]): Promise<NodeVO[]> => {
  const fileNodes: NodeVO[] = [];
  const pending = [...nodes];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === "file") fileNodes.push(node);
    pending.push(...node.children);
  }
  const formats = await loadFileNodeFormats(fileNodes.map((node) => node.id));
  for (const node of fileNodes) {
    const format = formats.get(node.id);
    if (format) node.file = format;
  }
  return nodes;
};
