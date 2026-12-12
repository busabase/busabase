import { ne } from "drizzle-orm";
import { busabaseAssetUsages } from "../schema/assets";

/** The usage slot a File node's CURRENT Asset is mounted in. */
export const FILE_NODE_ASSET_FIELD_SLUG = "file:asset";

/**
 * The usage slot every EARLIER version of a File node stays mounted in, one row
 * per replaced Asset (`ownerType: "file_node"`, same `nodeId`).
 *
 * Kept as a real usage rather than only a commit-history entry because a usage
 * is what every Asset guard reads: read access (`assertAssetPermission` derives
 * it from a visible mount, so a member can download an old version), the
 * delete guard (`deleteAsset` refuses while any usage remains) and permanent
 * deletion (`purge-assets-logic` collects a purged node's usages, so its old
 * versions go with it, and protects Assets another node still mounts).
 *
 * The flip side: anything that answers "where is this file now" must skip it,
 * or every old version shows up as a duplicate hit — see `isCurrentAssetUsage`.
 */
export const FILE_NODE_VERSION_FIELD_SLUG = "file:version";

/** A usage that is not a File node's replaced version — what search and grep should show. */
export const isCurrentAssetUsage = () =>
  ne(busabaseAssetUsages.fieldSlug, FILE_NODE_VERSION_FIELD_SLUG);
