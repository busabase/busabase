import "server-only";

import { ORPCError } from "@orpc/server";
import type {
  ExportAssetTextInput,
  ExportAssetTextVO,
  ExportAttachmentInput,
  ExportAttachmentVO,
  ExportDocBodiesInput,
  ExportDocBodiesVO,
  ExportTablesInput,
  ExportTablesVO,
} from "busabase-contract/domains/dump/types";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { storage } from "openlib/storage";
import { getContextSpaceId } from "../../../context";
import { getDb } from "../../../db";
import { attachments, busabaseAssets, busabaseAssetTexts, busabaseNodes } from "../../../db/schema";
import { assertReadableAssetTextKey } from "../../assets/logic/asset-text-key";
import { docBodyKey } from "../../doc/handlers";
import { resolveFolderReadme } from "../../folder/handlers";
import { richNodeDocumentKey } from "../../rich-node/handlers";
import { requireSpaceManagerForDump } from "./_guard";
import { recordDataExport } from "./export-audit";
import { prepareWebhookBackupRow } from "./row-policy";
import {
  DUMP_TABLE_REGISTRY,
  dumpIdentityColumn,
  dumpIdentityKey,
  dumpSpaceScope,
} from "./table-registry";

const isMissingStorageObjectError = (error: unknown, key: string): boolean => {
  if (typeof error !== "object" || error === null) return false;

  const storageError = error as {
    code?: unknown;
    message?: unknown;
    name?: unknown;
  };

  return (
    storageError.code === "ENOENT" ||
    storageError.message === `Object not found: ${key}` ||
    storageError.name === "NoSuchKey" ||
    storageError.name === "NotFound"
  );
};

export const exportAttachmentBlob = async (
  input: ExportAttachmentInput,
): Promise<ExportAttachmentVO> => {
  requireSpaceManagerForDump();
  const spaceId = getContextSpaceId();
  const db = await getDb();
  const [row] = await db
    .select()
    .from(attachments)
    .where(and(eq(attachments.id, input.attachmentId), dumpSpaceScope(db, "attachments", spaceId)))
    .limit(1);
  if (!row) throw new ORPCError("NOT_FOUND", { message: "Attachment not found in this space" });
  return {
    attachmentId: row.id,
    storageKey: row.storageKey,
    downloadUrl: await storage.generatePresignedUrl(row.storageKey),
    mimeType: row.mimeType,
    contentHash: row.contentHash,
    sizeBytes: row.sizeBytes,
  };
};

/**
 * Cursor-paginated raw SELECT of a dump-eligible table, scoped explicitly to
 * the caller's context space (this is a bulk table scan, not a normal
 * space-scoped logic fn that can lean on RLS/middleware alone — the `eq`
 * below is load-bearing). Ordered by `id` for a stable, gap-tolerant cursor.
 */
export const exportTableRows = async (input: ExportTablesInput): Promise<ExportTablesVO> => {
  requireSpaceManagerForDump();
  if (!input.cursor) await recordDataExport();
  const table = DUMP_TABLE_REGISTRY[input.table];
  const spaceId = getContextSpaceId();
  const db = await getDb();

  const identity = dumpIdentityColumn(input.table);
  const scope = dumpSpaceScope(db, input.table, spaceId);
  const where = and(scope, input.cursor ? gt(identity, input.cursor) : undefined);

  const rows = await db
    .select()
    .from(table as never)
    .where(where)
    .orderBy(asc(identity))
    .limit(input.limit);

  const typedRows = rows as Array<Record<string, unknown>>;
  const nextCursor =
    typedRows.length === input.limit
      ? (typedRows[typedRows.length - 1][dumpIdentityKey(input.table)] as string)
      : null;
  return {
    rows: input.table === "webhookRules" ? typedRows.map(prepareWebhookBackupRow) : typedRows,
    nextCursor,
  };
};

/**
 * Read the raw markdown behind a batch of Doc nodes, straight from object
 * storage — the export-side counterpart to the `docBodies` pseudo-table on
 * `importTables`.
 *
 * Why this bypasses the Doc domain entirely: `nodes.get({ type: "doc" })`
 * deliberately 404s on an ARCHIVED node (Trash is a separate, metadata-only
 * read path), but the raw `nodes` table dump includes archived rows by design.
 * A backup driven through the ordinary read path therefore captured only the
 * live Docs and warned about the rest — on a real production space, 13 of 88
 * bodies, with the other 75 restoring back EMPTY. A dump route has to see the
 * whole table, archived rows included, exactly like `exportTableRows` above.
 *
 * The `spaceId` + `type` filter is load-bearing for the same reason it is in
 * `exportTableRows`: this reads storage by a key derived from a caller-supplied
 * id, so the node must be proven to be a Doc in the caller's own space first,
 * or a manager in space A could name a node id belonging to space B and read
 * its body back.
 *
 * Folder readmes (`…/folder/readme.md`) ride the same route: they are the
 * same kind of markdown object, and leaving them out restored every readme
 * EMPTY while its `folder_update` history came back intact. An HTML readme
 * (`…/folder/readme.html`) comes back as the same entry with
 * `bodyFormat: "html"`. Unlike a Doc, a
 * folder usually has no readme at all, so a missing object is omitted rather
 * than archived as `""` — a restore then leaves the object absent, which reads
 * as the same empty readme. An older server only ever matches `type: "doc"`
 * here, so it omits folder ids the same way.
 */
export const exportDocBodies = async (input: ExportDocBodiesInput): Promise<ExportDocBodiesVO> => {
  requireSpaceManagerForDump();
  const spaceId = getContextSpaceId();
  const db = await getDb();

  const owned = await db
    .select({ id: busabaseNodes.id, type: busabaseNodes.type })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.spaceId, spaceId),
        inArray(busabaseNodes.type, ["doc", "folder", "html", "whiteboard", "workflow"]),
        inArray(busabaseNodes.id, input.nodeIds),
      ),
    );

  const bodies = await Promise.all(
    owned.map(async (row) => {
      if (row.type === "html" || row.type === "whiteboard" || row.type === "workflow") {
        try {
          const bytes = await storage.getObject(richNodeDocumentKey(row.id, row.type));
          return {
            nodeId: row.id,
            nodeType: row.type as "html" | "whiteboard" | "workflow",
            markdown: bytes.toString("utf8"),
          };
        } catch (error) {
          // Missing is intentional for a rich node that was never given content.
          // Do not archive the renderer's default document as if it were source bytes.
          if (isMissingStorageObjectError(error, richNodeDocumentKey(row.id, row.type)))
            return null;
          throw error;
        }
      }
      const isFolder = row.type === "folder";
      const readme = isFolder ? await resolveFolderReadme(row.id) : null;
      const key = readme ? readme.key : docBodyKey(row.id);
      try {
        const markdown = (await storage.getObject(key)).toString("utf8");
        return readme?.format === "html"
          ? { nodeId: row.id, markdown, bodyFormat: "html" as const }
          : { nodeId: row.id, markdown };
      } catch (error) {
        // Docs may legitimately have no body object. Keep that case empty, but
        // let all other storage failures reach the CLI so it can retry/report
        // an incomplete backup instead of archiving data loss as success.
        if (isMissingStorageObjectError(error, key)) {
          return isFolder ? null : { nodeId: row.id, markdown: "" };
        }
        throw error;
      }
    }),
  );

  return {
    bodies: bodies.filter((entry) => entry !== null),
    supportedRichNodeTypes: ["html", "whiteboard", "workflow"],
  };
};

/**
 * Resolve the download URL for ONE asset's extracted-text object, so a backup
 * can archive the exact bytes an `busabase_asset_texts` row points at.
 *
 * The `assetTexts` TABLE was always exported (it is in `DumpTableSchema`), but
 * the bytes its `text_storage_key` points at were not — a restored row kept
 * `status: "present"` while its object was simply absent, and grep silently
 * returned no matches for text that existed on the source. Same failure shape
 * as the `nodePrincipals` loss: the row is in the dump set, the thing it
 * depends on is not.
 *
 * `downloadUrl` is null for the two kinds of row that own no separate object:
 *  - `writtenBy: "auto"` (text-kind asset): `text_storage_key` IS the owning
 *    attachment's own key — no bytes were ever copied, and the attachment-blob
 *    pass already archives them. Re-archiving would duplicate bytes and make
 *    two archive entries race for the same key on restore. The check below is
 *    structural (key equals the attachment's key) rather than a `writtenBy`
 *    string compare or an `asset-texts/` prefix test, because "does this key
 *    already belong to the attachment pass" is the property that actually
 *    matters here.
 *  - `status: "none"` (no extractable text): key is `""`.
 *
 * Mirrors `assets.download`: returns a resolved URL rather than raw bytes, so
 * a multi-GB text streams to the caller instead of being base64'd into a JSON
 * response body.
 */
export const exportAssetTextBlob = async (
  input: ExportAssetTextInput,
): Promise<ExportAssetTextVO> => {
  requireSpaceManagerForDump();
  const spaceId = getContextSpaceId();
  const db = await getDb();

  const [row] = await db
    .select({
      assetId: busabaseAssetTexts.assetId,
      textStorageKey: busabaseAssetTexts.textStorageKey,
      textContentHash: busabaseAssetTexts.textContentHash,
      byteCount: busabaseAssetTexts.byteCount,
      spaceId: busabaseAssetTexts.spaceId,
      status: busabaseAssetTexts.status,
      writtenBy: busabaseAssetTexts.writtenBy,
      assetSpaceId: busabaseAssets.spaceId,
      attachmentStorageKey: attachments.storageKey,
    })
    .from(busabaseAssetTexts)
    .leftJoin(busabaseAssets, eq(busabaseAssetTexts.assetId, busabaseAssets.id))
    .leftJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
    .where(
      and(eq(busabaseAssetTexts.assetId, input.assetId), eq(busabaseAssetTexts.spaceId, spaceId)),
    )
    .limit(1);
  if (!row) {
    throw new ORPCError("NOT_FOUND", { message: `Asset text not found: ${input.assetId}` });
  }

  assertReadableAssetTextKey(row, row.assetSpaceId, row.attachmentStorageKey);

  const ownsSeparateObject =
    row.textStorageKey !== "" && row.textStorageKey !== row.attachmentStorageKey;

  return {
    assetId: row.assetId,
    textStorageKey: row.textStorageKey,
    downloadUrl: ownsSeparateObject ? await storage.generatePresignedUrl(row.textStorageKey) : null,
    textContentHash: row.textContentHash,
    byteCount: row.byteCount,
  };
};
