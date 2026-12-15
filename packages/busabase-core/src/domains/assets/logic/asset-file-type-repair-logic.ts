import "server-only";

import { and, asc, eq, gt, type SQL } from "drizzle-orm";
import { isGenericMimeType, mimeTypeFromFileName } from "openlib/storage/mime-type";
import type { BusabaseDatabase } from "../../../context";
import { attachments, busabaseAssets } from "../../../db/schema";
import { busabaseAssetTextSearch } from "../schema/asset-text-search";
import { busabaseAssetTexts } from "../schema/asset-texts";
import type { AssetContentKind } from "../schema/assets";
import { contentKindForMimeType, isZipContainerMimeType } from "../utils/content-kind";
import { autoRegisterAssetText } from "./asset-texts-logic";

type Db = BusabaseDatabase;

/**
 * One-off repair for files stored with the wrong type. Two older bugs left rows
 * that the fixed upload path no longer creates but cannot heal on its own:
 *
 * 1. **Generic type.** Clients that did not know a file's type (busabase-cli
 *    before 1.8.0 sent `application/octet-stream` for every PPTX, DOCX, XLSX,
 *    CSV and Markdown file) were stored that way, and a later upload of the same
 *    bytes deduplicated onto the old row without improving it. Such a file
 *    cannot be previewed and is downloaded as "unknown binary". Repaired from
 *    the stored file name's extension (`openlib/storage/mime-type`, the same
 *    map the CLI and the registry use). The type lives on the shared attachment
 *    row: every file over those bytes gets it, which is right — same bytes.
 * 2. **Office stored as text.** Before #9236 every
 *    `application/vnd.openxmlformats-officedocument.*` upload was stored as
 *    `contentKind: "text"`, so its zip bytes were auto-registered as its own
 *    "extracted text": searched, grepped and handed to agents as garbage.
 *    Repaired by marking the asset binary and removing that auto-registered
 *    text row and its search projection, back to "no text yet" — the same state
 *    a correctly typed Office upload starts in, where a writer can supply real
 *    extracted text. Text a writer supplied (`putText`) is never touched.
 *
 * Narrow on purpose: a binary asset becomes text only when this repair is what
 * gave it a text type, and a text asset becomes binary only for zip-container
 * types. Idempotent: a second run over repaired rows changes nothing.
 */

export interface AssetFileTypeRepairChange {
  assetId: string;
  spaceId: string;
  attachmentId: string;
  /** Lower-cased extension of the stored file name, for the receipt (no names are logged). */
  extension: string | null;
  mimeType?: { from: string; to: string };
  contentKind?: { from: AssetContentKind; to: AssetContentKind };
  /** `cleared`: zip bytes removed as text. `registered`: now readable as its own text. */
  text?: "cleared" | "registered";
}

export interface AssetFileTypeRepairPage {
  apply: boolean;
  scanned: number;
  changes: AssetFileTypeRepairChange[];
  /** Pass back as `afterAssetId` for the next page; absent on the last page. */
  nextCursor?: string;
}

export interface AssetFileTypeRepairOptions {
  spaceId?: string;
  afterAssetId?: string;
  limit?: number;
  /** Default `false`: report what would change and write nothing. */
  apply?: boolean;
}

const extensionOf = (fileName: string): string | null => {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1).toLowerCase() : null;
};

interface RepairRow {
  assetId: string;
  spaceId: string;
  assetName: string;
  contentKind: AssetContentKind;
  attachmentId: string;
  fileName: string;
  mimeType: string;
  textRowId: string | null;
  textWrittenBy: string | null;
}

/** Decide what one asset needs. Pure: no reads, no writes. */
export const planAssetFileTypeRepair = (row: RepairRow): AssetFileTypeRepairChange | null => {
  const change: AssetFileTypeRepairChange = {
    assetId: row.assetId,
    spaceId: row.spaceId,
    attachmentId: row.attachmentId,
    extension: extensionOf(row.fileName) ?? extensionOf(row.assetName),
  };
  let effectiveMimeType = row.mimeType;
  if (isGenericMimeType(row.mimeType)) {
    const better = mimeTypeFromFileName(row.fileName) ?? mimeTypeFromFileName(row.assetName);
    if (better) {
      change.mimeType = { from: row.mimeType, to: better };
      effectiveMimeType = better;
    }
  }

  const zipContainer = isZipContainerMimeType(effectiveMimeType);
  if (zipContainer && row.contentKind === "text") {
    change.contentKind = { from: "text", to: "binary" };
  } else if (
    row.contentKind === "binary" &&
    contentKindForMimeType(effectiveMimeType) === "text" &&
    // Only a type this repair sets, or already set for another file over the
    // same bytes (an earlier page retyped the shared attachment): the stored
    // type is exactly what the file name's extension says.
    (change.mimeType !== undefined || mimeTypeFromFileName(row.fileName) === effectiveMimeType)
  ) {
    change.contentKind = { from: "binary", to: "text" };
    if (!row.textRowId) change.text = "registered";
  }
  if (zipContainer && row.textRowId && row.textWrittenBy === "auto") change.text = "cleared";

  return change.mimeType || change.contentKind || change.text ? change : null;
};

const applyChange = async (db: Db, change: AssetFileTypeRepairChange): Promise<void> => {
  await db.transaction(async (tx) => {
    if (change.mimeType) {
      // Optimistic: only replace the exact generic value this run read, so a
      // concurrent upload that already stored a better type wins.
      await tx
        .update(attachments)
        .set({ mimeType: change.mimeType.to })
        .where(
          and(
            eq(attachments.id, change.attachmentId),
            eq(attachments.mimeType, change.mimeType.from),
          ),
        );
    }
    if (change.contentKind) {
      await tx
        .update(busabaseAssets)
        .set({ contentKind: change.contentKind.to })
        .where(eq(busabaseAssets.id, change.assetId));
    }
    if (change.text === "cleared") {
      // The projection first (its chunks cascade), then the auto row itself. An
      // auto row owns no separate blob — it pointed at the file's own bytes —
      // so there is nothing in storage to collect.
      await tx
        .delete(busabaseAssetTextSearch)
        .where(eq(busabaseAssetTextSearch.assetId, change.assetId));
      await tx
        .delete(busabaseAssetTexts)
        .where(
          and(
            eq(busabaseAssetTexts.assetId, change.assetId),
            eq(busabaseAssetTexts.writtenBy, "auto"),
          ),
        );
    }
  });
  if (change.text === "registered") {
    await autoRegisterAssetText(change.assetId, db, { knownContentKind: "text" });
  }
};

/**
 * One page of the repair, in asset-id order. Dry-run unless `apply: true`.
 * Scope with `spaceId`; resume with `afterAssetId` = the previous `nextCursor`.
 */
export const repairAssetFileTypes = async (
  db: Db,
  options: AssetFileTypeRepairOptions = {},
): Promise<AssetFileTypeRepairPage> => {
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  const filters: SQL[] = [];
  if (options.spaceId) filters.push(eq(busabaseAssets.spaceId, options.spaceId));
  if (options.afterAssetId) filters.push(gt(busabaseAssets.id, options.afterAssetId));

  const rows: RepairRow[] = await db
    .select({
      assetId: busabaseAssets.id,
      spaceId: busabaseAssets.spaceId,
      assetName: busabaseAssets.name,
      contentKind: busabaseAssets.contentKind,
      attachmentId: busabaseAssets.attachmentId,
      fileName: attachments.fileName,
      mimeType: attachments.mimeType,
      textRowId: busabaseAssetTexts.id,
      textWrittenBy: busabaseAssetTexts.writtenBy,
    })
    .from(busabaseAssets)
    .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
    .leftJoin(busabaseAssetTexts, eq(busabaseAssetTexts.assetId, busabaseAssets.id))
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(asc(busabaseAssets.id))
    .limit(limit);

  const changes: AssetFileTypeRepairChange[] = [];
  for (const row of rows) {
    const change = planAssetFileTypeRepair(row);
    if (!change) continue;
    if (options.apply) await applyChange(db, change);
    changes.push(change);
  }
  return {
    apply: Boolean(options.apply),
    scanned: rows.length,
    changes,
    nextCursor: rows.length === limit ? rows.at(-1)?.assetId : undefined,
  };
};
