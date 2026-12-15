import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { storage } from "openlib/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../src/db";
import { attachments, busabaseAssets } from "../src/db/schema";
import { repairAssetFileTypes } from "../src/domains/assets/logic/asset-file-type-repair-logic";
import { warmAssetTextProjection } from "../src/domains/assets/logic/asset-text-search-logic";
import { autoRegisterAssetText } from "../src/domains/assets/logic/asset-texts-logic";
import { busabaseAssetTextSearch } from "../src/domains/assets/schema/asset-text-search";
import { busabaseAssetTexts } from "../src/domains/assets/schema/asset-texts";
import { busabaseRouter } from "../src/router";

/**
 * Files stored with the wrong type, through the real oRPC router on PGlite:
 *
 * - a re-upload of identical bytes deduplicates onto the stored row, and must
 *   improve a generic `application/octet-stream` there instead of keeping it;
 * - a generic declaration with a known extension is stored as the extension's
 *   type in the first place;
 * - an Office file must never have its zip bytes registered as text, and the
 *   repair removes the rows the pre-#9236 rule left behind.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const OCTET = "application/octet-stream";

/** Bytes that look like what they are: a zip local-file header, then a slide part. */
const zipBytes = (label: string) =>
  Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]),
    Buffer.from(`ppt/slides/slide1.xml ${label} ZIPMARKER`),
  ]);
const hashOf = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

describe("asset file types — dedupe, declarations and the repair", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-type-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-type-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  /** Upload through the asset routes exactly like the CLI: request, PUT unless deduped, confirm. */
  const upload = async (fileName: string, mimeType: string, bytes: Buffer) => {
    const contentHash = hashOf(bytes);
    const requested = await client.assets.createUploadUrl({
      fileName,
      mimeType,
      sizeBytes: bytes.length,
      contentHash,
    });
    if (requested.duplicate) {
      if (!requested.assetId) throw new Error("duplicate upload without an asset");
      return requested.assetId;
    }
    await storage.uploadFileToKey(bytes, requested.storageKey, mimeType);
    const confirmed = await client.assets.confirm({
      storageKey: requested.storageKey,
      fileName,
      mimeType,
      sizeBytes: bytes.length,
      contentHash,
    });
    return confirmed.assetId;
  };

  const storedType = async (assetId: string) => {
    const db = await getDb();
    const [row] = await db
      .select({ mimeType: attachments.mimeType, contentKind: busabaseAssets.contentKind })
      .from(busabaseAssets)
      .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
      .where(eq(busabaseAssets.id, assetId))
      .limit(1);
    if (!row) throw new Error(`asset ${assetId} not found`);
    return row;
  };

  /** Put a stored row back into a state only an older build could create. */
  const forceStoredMimeType = async (assetId: string, mimeType: string) => {
    const db = await getDb();
    const [asset] = await db
      .select({ attachmentId: busabaseAssets.attachmentId })
      .from(busabaseAssets)
      .where(eq(busabaseAssets.id, assetId));
    if (!asset) throw new Error("asset not found");
    await db.update(attachments).set({ mimeType }).where(eq(attachments.id, asset.attachmentId));
  };

  /** Recreate what the pre-#9236 rule did to an Office upload: text kind + its own bytes as text. */
  const makeLegacyOfficeText = async (assetId: string) => {
    const db = await getDb();
    await db
      .update(busabaseAssets)
      .set({ contentKind: "text" })
      .where(eq(busabaseAssets.id, assetId));
    const [row] = await db
      .select({
        spaceId: busabaseAssets.spaceId,
        storageKey: attachments.storageKey,
        contentHash: attachments.contentHash,
      })
      .from(busabaseAssets)
      .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
      .where(eq(busabaseAssets.id, assetId));
    if (!row) throw new Error("asset not found");
    await db.insert(busabaseAssetTexts).values({
      id: `atx_legacy_${assetId}`,
      spaceId: row.spaceId,
      assetId,
      status: "present",
      textStorageKey: row.storageKey,
      textContentHash: row.contentHash,
      writtenBy: "auto",
    });
    await warmAssetTextProjection(db, assetId);
  };

  /** Search finds files through the nodes they are mounted on. */
  const mountAsFileNode = async (slug: string, assetId: string) => {
    const cr = await client.nodes.createChangeRequest({
      operations: [{ kind: "create", nodeType: "file", slug, name: slug, metadata: { assetId } }],
    });
    await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
    await client.changeRequests.merge({ changeRequestIds: [cr.id] });
  };

  const textRows = async (assetId: string) => {
    const db = await getDb();
    return db.select().from(busabaseAssetTexts).where(eq(busabaseAssetTexts.assetId, assetId));
  };
  const projectionRows = async (assetId: string) => {
    const db = await getDb();
    return db
      .select({ assetId: busabaseAssetTextSearch.assetId })
      .from(busabaseAssetTextSearch)
      .where(eq(busabaseAssetTextSearch.assetId, assetId));
  };

  describe("uploads", () => {
    it("stores the extension's type when the client declared only octet-stream", async () => {
      const assetId = await upload("deck.pptx", OCTET, zipBytes("fresh-generic"));
      expect(await storedType(assetId)).toEqual({ mimeType: PPTX, contentKind: "binary" });
    });

    it("keeps a specific declared type", async () => {
      const assetId = await upload("deck.pptx", "application/pdf", zipBytes("declared-pdf"));
      expect((await storedType(assetId)).mimeType).toBe("application/pdf");
    });

    it("a re-upload of the same bytes repairs a stored octet-stream for every file over them", async () => {
      const bytes = zipBytes("dedupe-upgrade");
      const first = await upload("deck.pptx", OCTET, bytes);
      await forceStoredMimeType(first, OCTET); // as stored by busabase-cli before 1.8.0
      expect((await storedType(first)).mimeType).toBe(OCTET);

      const second = await upload("deck r2.pptx", PPTX, bytes);
      expect(second).not.toBe(first);
      expect((await storedType(second)).mimeType).toBe(PPTX);
      expect((await storedType(first)).mimeType).toBe(PPTX);
      expect((await client.assets.get({ assetId: first })).asset.mimeType).toBe(PPTX);
    });

    it("the stored file name's extension wins over a re-upload's declaration", async () => {
      const bytes = zipBytes("dedupe-ext-wins");
      const first = await upload("deck.pptx", OCTET, bytes);
      await forceStoredMimeType(first, OCTET);
      await upload("page.html", "text/html", bytes);
      expect((await storedType(first)).mimeType).toBe(PPTX);
    });

    it("never overwrites a specific stored type", async () => {
      const bytes = zipBytes("dedupe-specific");
      const first = await upload("deck.pptx", PPTX, bytes);
      const second = await upload("deck.pdf", "application/pdf", bytes);
      expect((await storedType(first)).mimeType).toBe(PPTX);
      expect((await storedType(second)).mimeType).toBe(PPTX);
    });

    it("a deduped re-upload takes its content kind from the stored type, not the declaration", async () => {
      const bytes = Buffer.from("id,city\n1,Taipei\n");
      await upload("cities.csv", "text/csv", bytes);
      const again = await upload("cities-export", OCTET, bytes);
      expect(await storedType(again)).toEqual({ mimeType: "text/csv", contentKind: "text" });
      // …and, like a fresh text upload, its text is registered right away.
      expect((await client.assets.get({ assetId: again })).asset.textStatus).toBe("present");
    });

    it("a text file declared as octet-stream is stored, and indexed, as text", async () => {
      const csv = Buffer.from("name,score\nAda,3\nCSVMARKER,9\n");
      const assetId = await upload("scores.csv", OCTET, csv);
      expect(await storedType(assetId)).toEqual({ mimeType: "text/csv", contentKind: "text" });
      expect((await client.assets.get({ assetId })).asset.textStatus).toBe("present");
    });

    it("an Office asset still marked text never gets its zip bytes registered as text", async () => {
      const assetId = await upload("plan.pptx", PPTX, zipBytes("guard"));
      const db = await getDb();
      await db
        .update(busabaseAssets)
        .set({ contentKind: "text" })
        .where(eq(busabaseAssets.id, assetId));
      await autoRegisterAssetText(assetId, db);
      expect(await textRows(assetId)).toEqual([]);
    });
  });

  describe("repairAssetFileTypes", () => {
    let octetPptx = "";
    let octetCsv = "";
    let legacyOffice = "";
    let healthyPdf = "";
    let writerText = "";

    beforeAll(async () => {
      octetPptx = await upload("pitch.pptx", PPTX, zipBytes("repair-octet"));
      await forceStoredMimeType(octetPptx, OCTET);

      octetCsv = await upload("leads.csv", "text/csv", Buffer.from("a,b\nREPAIRCSV,1\n"));
      await forceStoredMimeType(octetCsv, OCTET);
      const db = await getDb();
      await db
        .update(busabaseAssets)
        .set({ contentKind: "binary" })
        .where(eq(busabaseAssets.id, octetCsv));
      await db.delete(busabaseAssetTexts).where(eq(busabaseAssetTexts.assetId, octetCsv));

      legacyOffice = await upload("model.pptx", PPTX, zipBytes("repair-legacy"));
      await mountAsFileNode("legacy-model", legacyOffice);
      await makeLegacyOfficeText(legacyOffice);

      healthyPdf = await upload("price.pdf", "application/pdf", Buffer.from("%PDF-1.7 healthy"));

      writerText = await upload("brief.pptx", PPTX, zipBytes("repair-writer"));
      await client.assets.putText({ assetId: writerText, text: "Real slide text WRITERMARKER" });
    });

    it("the legacy Office row really does serve zip bytes before the repair", async () => {
      expect((await client.assets.get({ assetId: legacyOffice })).asset.textStatus).toBe("present");
      const lines = await client.assets.readTextLines({
        assetId: legacyOffice,
        startLine: 1,
        endLine: 2,
      });
      expect(lines.lines.join("\n")).toContain("PK");
      const search = await client.search({ query: "ZIPMARKER", limit: 20 });
      expect(search.results.some((result) => result.href === "/file/legacy-model")).toBe(true);
    });

    it("a dry run lists exactly the bad rows and writes nothing", async () => {
      const db = await getDb();
      const page = await repairAssetFileTypes(db, { limit: 1000 });
      expect(page.apply).toBe(false);
      const byAsset = new Map(page.changes.map((change) => [change.assetId, change]));

      expect(byAsset.get(octetPptx)).toMatchObject({
        extension: "pptx",
        mimeType: { from: OCTET, to: PPTX },
      });
      expect(byAsset.get(octetPptx)?.contentKind).toBeUndefined();
      expect(byAsset.get(octetCsv)).toMatchObject({
        mimeType: { from: OCTET, to: "text/csv" },
        contentKind: { from: "binary", to: "text" },
        text: "registered",
      });
      expect(byAsset.get(legacyOffice)).toMatchObject({
        contentKind: { from: "text", to: "binary" },
        text: "cleared",
      });
      expect(byAsset.has(healthyPdf)).toBe(false);
      expect(byAsset.has(writerText)).toBe(false);

      expect((await storedType(octetPptx)).mimeType).toBe(OCTET);
      expect(await textRows(legacyOffice)).toHaveLength(1);
    });

    it("applying fixes them; a second run finds nothing", async () => {
      const db = await getDb();
      const applied = await repairAssetFileTypes(db, { limit: 1000, apply: true });
      expect(applied.changes.map((change) => change.assetId)).toEqual(
        expect.arrayContaining([octetPptx, octetCsv, legacyOffice]),
      );

      expect(await storedType(octetPptx)).toEqual({ mimeType: PPTX, contentKind: "binary" });
      expect(await storedType(octetCsv)).toEqual({ mimeType: "text/csv", contentKind: "text" });
      expect((await client.assets.get({ assetId: octetCsv })).asset.textStatus).toBe("present");
      expect(await storedType(legacyOffice)).toEqual({ mimeType: PPTX, contentKind: "binary" });
      expect(await textRows(legacyOffice)).toEqual([]);
      expect(await projectionRows(legacyOffice)).toEqual([]);
      expect((await client.assets.get({ assetId: legacyOffice })).asset.textStatus).toBe("missing");

      // A writer's real text on an Office file is kept.
      expect((await client.assets.get({ assetId: writerText })).asset.textStatus).toBe("present");

      const again = await repairAssetFileTypes(db, { limit: 1000, apply: true });
      expect(again.changes).toEqual([]);
    });

    it("search no longer returns the zip bytes", async () => {
      const search = await client.search({ query: "ZIPMARKER", limit: 20 });
      expect(search.results.some((result) => result.href === "/file/legacy-model")).toBe(false);
    });

    it("a later page still fixes another file over bytes an earlier page retyped", async () => {
      const db = await getDb();
      const bytes = Buffer.from("k,v\nSIBLINGCSV,1\n");
      const first = await upload("pair.csv", "text/csv", bytes);
      const second = await upload("pair copy.csv", "text/csv", bytes);
      await forceStoredMimeType(first, OCTET);
      for (const assetId of [first, second]) {
        await db
          .update(busabaseAssets)
          .set({ contentKind: "binary" })
          .where(eq(busabaseAssets.id, assetId));
        await db.delete(busabaseAssetTexts).where(eq(busabaseAssetTexts.assetId, assetId));
      }
      // One asset per page: the first retypes the shared attachment, so the
      // second page reads a stored text/csv and must still make its file text.
      let afterAssetId: string | undefined;
      do {
        const page = await repairAssetFileTypes(db, { limit: 1, apply: true, afterAssetId });
        afterAssetId = page.nextCursor;
      } while (afterAssetId);
      for (const assetId of [first, second]) {
        expect(await storedType(assetId)).toEqual({ mimeType: "text/csv", contentKind: "text" });
        expect((await client.assets.get({ assetId })).asset.textStatus).toBe("present");
      }
    });

    it("pages by asset id and can be scoped to a space", async () => {
      const db = await getDb();
      const first = await repairAssetFileTypes(db, { limit: 1 });
      expect(first.scanned).toBe(1);
      expect(first.nextCursor).toBeDefined();
      const other = await repairAssetFileTypes(db, { spaceId: "no-such-space" });
      expect(other).toMatchObject({ scanned: 0, changes: [] });
      expect(other.nextCursor).toBeUndefined();
    });
  });
});
