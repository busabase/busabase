/**
 * Repair files stored with the wrong type: a generic `application/octet-stream`
 * where the file name's extension is known, and Office files (DOCX/XLSX/PPTX)
 * whose zip bytes were registered as their own text before #9236. See
 * `repairAssetFileTypes` for exactly what changes and what never does.
 *
 * Dry-run by default — prints what would change and writes nothing:
 *   REPAIR_SPACE_ID=... pnpm --filter busabase-core repair:asset-file-types
 * Then, after the receipt has been reviewed:
 *   REPAIR_SPACE_ID=... pnpm --filter busabase-core repair:asset-file-types -- --apply
 *
 * Omit REPAIR_SPACE_ID to cover every space. REPAIR_AFTER_ASSET_ID resumes
 * after a logged cursor. Safe to rerun: repaired rows are no longer selected.
 * One JSON receipt per page plus a summary; ids and extensions only, no file
 * names or content.
 */
import { getDb } from "../src/db";
import { repairAssetFileTypes } from "../src/domains/assets/logic/asset-file-type-repair-logic";

const main = async () => {
  const apply = process.argv.includes("--apply");
  const spaceId = process.env.REPAIR_SPACE_ID || undefined;
  let afterAssetId = process.env.REPAIR_AFTER_ASSET_ID || undefined;
  const db = await getDb();
  const totals = {
    scanned: 0,
    assets: 0,
    attachmentsRetyped: new Set<string>(),
    madeBinary: 0,
    madeText: 0,
    textCleared: 0,
    textRegistered: 0,
  };
  try {
    do {
      const page = await repairAssetFileTypes(db, { spaceId, afterAssetId, apply, limit: 200 });
      totals.scanned += page.scanned;
      totals.assets += page.changes.length;
      for (const change of page.changes) {
        if (change.mimeType) totals.attachmentsRetyped.add(change.attachmentId);
        if (change.contentKind?.to === "binary") totals.madeBinary += 1;
        if (change.contentKind?.to === "text") totals.madeText += 1;
        if (change.text === "cleared") totals.textCleared += 1;
        if (change.text === "registered") totals.textRegistered += 1;
      }
      console.log(JSON.stringify({ event: "page", spaceId, afterAssetId, ...page }));
      afterAssetId = page.nextCursor;
    } while (afterAssetId);
    console.log(
      JSON.stringify({
        event: "summary",
        apply,
        spaceId,
        scanned: totals.scanned,
        assetsChanged: totals.assets,
        attachmentsRetyped: totals.attachmentsRetyped.size,
        madeBinary: totals.madeBinary,
        madeText: totals.madeText,
        textCleared: totals.textCleared,
        textRegistered: totals.textRegistered,
      }),
    );
    if (!apply && totals.assets > 0) {
      console.error("Dry run: nothing was written. Rerun with -- --apply after review.");
    }
  } finally {
    const client = db.$client;
    if ("end" in client) await client.end({ timeout: 5 });
    else await client.close();
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
