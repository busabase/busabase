import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { storage } from "openlib/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithBusabaseContext } from "../src/context";
import { getDb } from "../src/db";
import {
  attachments,
  busabaseAssets,
  busabaseAssetUsages,
  busabaseCommits,
} from "../src/db/schema";
import { busabaseRouter } from "../src/router";

/**
 * A record can hold a file whose attachment no longer exists: the demo seed
 * writes cover images that were never registered, and an attachment can be
 * purged after the record took it. Saving that record's OTHER fields used to
 * fail with "Attachment no longer exists", for good, because every merge
 * re-indexes every file the record holds. Only the file the write itself adds
 * should be held to that check.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");

describe("editing a record that holds a missing file", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let baseId = "";

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-missing-file-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-missing-file-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    const base = await client.bases.create({
      slug: "posts",
      name: "Posts",
      fields: [
        { slug: "title", name: "Title", type: "text", required: true },
        { slug: "cover", name: "Cover", type: "attachment" },
      ],
      autoMerge: true,
    });
    baseId = base.id;
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  /** Upload one file into the Asset library and return the ref a cell stores. */
  const upload = async (fileName: string, fill: string) => {
    const bytes = Buffer.alloc(42, fill);
    const contentHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const req = await client.assets.createUploadUrl({
      fileName,
      mimeType: "image/png",
      sizeBytes: 42,
      contentHash,
    });
    await storage.uploadFileToKey(bytes, req.storageKey, "image/png");
    await client.assets.confirm({
      storageKey: req.storageKey,
      fileName,
      mimeType: "image/png",
      sizeBytes: 42,
      contentHash,
    });
    const asset = (await client.assets.list()).find((item) => item.contentHash === contentHash);
    if (!asset) throw new Error(`upload of ${fileName} did not reach the library`);
    return {
      id: asset.id,
      assetId: asset.id,
      attachmentId: asset.attachmentId,
      url: asset.url,
      fileName,
      mimeType: "image/png",
      size: 42,
    };
  };

  /** The demo seed's cover shape: an attachment id nothing ever registered. */
  const unregisteredCover = (attachmentId: string) => ({
    id: attachmentId,
    attachmentId,
    fileName: `${attachmentId}.png`,
    mimeType: "image/png",
    size: 180000,
    url: "https://example.com/cover.png",
  });

  const mergeCr = async (crId: string) => {
    await client.changeRequests.review({ changeRequestIds: [crId], verdict: "approved" });
    const merged = await client.changeRequests.merge({ changeRequestIds: [crId] });
    const result = merged.results[0];
    if (!result?.ok) throw new Error(result?.error ?? "merge returned no result");
    return result;
  };

  const createRecord = async (fields: Record<string, unknown>, inBaseId = baseId) => {
    const cr = await client.bases.createChangeRequest({
      baseId: inBaseId,
      fields,
      autoMerge: false,
    });
    const result = await mergeCr(cr.id);
    if (!result.record) throw new Error("expected a created record");
    return result.record.id;
  };

  const updateRecord = (recordId: string, fields: Record<string, unknown>) =>
    client.records.changeRequest({ operation: "update", recordId, fields, autoMerge: true });

  const payloadOf = async (recordId: string) =>
    (await client.records.get({ recordId })).headCommit.payload as Record<string, unknown>;

  /** Write a cell straight into the head commit, the way the demo seed does. */
  const plantCell = async (recordId: string, fields: Record<string, unknown>) => {
    const record = await client.records.get({ recordId });
    const db = await getDb();
    await db
      .update(busabaseCommits)
      .set({ payload: { ...(record.headCommit.payload as Record<string, unknown>), ...fields } })
      .where(eq(busabaseCommits.id, record.headCommit.id));
  };

  const usageAssetIds = async (recordId: string) => {
    const db = await getDb();
    const rows = await db
      .select({ assetId: busabaseAssetUsages.assetId })
      .from(busabaseAssetUsages)
      .where(
        and(eq(busabaseAssetUsages.recordId, recordId), eq(busabaseAssetUsages.ownerType, "base")),
      );
    return rows.map((row) => row.assetId).sort();
  };

  it("saves another field of a record whose file was never registered", async () => {
    const recordId = await createRecord({ title: "Seeded post" });
    const cover = unregisteredCover("att_never_registered_1");
    await plantCell(recordId, { cover: [cover] });

    await updateRecord(recordId, { title: "Seeded post (edited)" });

    const payload = await payloadOf(recordId);
    expect(payload.title).toBe("Seeded post (edited)");
    // The file is left as it was, not silently dropped from the record.
    expect(payload.cover).toEqual([cover]);
    expect(await usageAssetIds(recordId)).toEqual([]);
  });

  it("saves another field after a file the record held was purged, and keeps indexing the rest", async () => {
    const kept = await upload("kept.png", "k");
    const purged = await upload("purged.png", "p");
    const recordId = await createRecord({ title: "Two covers", cover: [kept, purged] });
    expect(await usageAssetIds(recordId)).toEqual([kept.assetId, purged.assetId].sort());

    const db = await getDb();
    await db.delete(busabaseAssets).where(eq(busabaseAssets.id, purged.assetId));
    await db.delete(attachments).where(eq(attachments.id, purged.attachmentId));

    await updateRecord(recordId, { title: "Two covers (edited)" });

    expect((await payloadOf(recordId)).title).toBe("Two covers (edited)");
    expect(await usageAssetIds(recordId)).toEqual([kept.assetId]);
  });

  it("still rejects a missing file that the edit itself adds", async () => {
    const recordId = await createRecord({ title: "Clean post" });

    await expect(
      updateRecord(recordId, { cover: [unregisteredCover("att_never_registered_2")] }),
    ).rejects.toThrow("Attachment no longer exists");
    expect((await payloadOf(recordId)).cover ?? null).toBeNull();
  });

  it("still rejects a missing file added next to one the record already held", async () => {
    const recordId = await createRecord({ title: "Seeded post 2" });
    const held = unregisteredCover("att_never_registered_3");
    await plantCell(recordId, { cover: [held] });

    await expect(
      updateRecord(recordId, { cover: [held, unregisteredCover("att_never_registered_4")] }),
    ).rejects.toThrow("Attachment no longer exists");
  });

  it("converts the file column to drive even though a record holds a missing file", async () => {
    const recordId = await createRecord({ title: "Seeded post 3" });
    await plantCell(recordId, { cover: [unregisteredCover("att_never_registered_5")] });
    const coverFieldId = (await client.bases.list({}))
      .find((base) => base.id === baseId)
      ?.fields.find((field) => field.slug === "cover")?.id;
    if (!coverFieldId) throw new Error("cover field missing");

    const convert = await client.bases.fieldChangeRequest({
      operation: "convert",
      baseId,
      fieldId: coverFieldId,
      newType: "drive",
    });
    await mergeCr(convert.id);

    const cover = (await payloadOf(recordId)).cover as Array<{ attachmentId: string }>;
    expect(cover.map((ref) => ref.attachmentId)).toEqual(["att_never_registered_5"]);
  });

  it("behaves the same in a Cloud space, where a missing file fails the tenant check instead", async () => {
    await runWithBusabaseContext(
      { spaceId: "tenant-missing-file", actorId: "usr_tenant_owner", isSpaceManager: true },
      async () => {
        const tenantBase = await client.bases.create({
          slug: "tenant-posts",
          name: "Tenant posts",
          fields: [
            { slug: "title", name: "Title", type: "text", required: true },
            { slug: "cover", name: "Cover", type: "attachment" },
          ],
          autoMerge: true,
        });
        const recordId = await createRecord({ title: "Tenant post" }, tenantBase.id);
        const held = unregisteredCover("att_never_registered_6");
        await plantCell(recordId, { cover: [held] });

        await updateRecord(recordId, { title: "Tenant post (edited)" });
        expect((await payloadOf(recordId)).title).toBe("Tenant post (edited)");

        await expect(
          updateRecord(recordId, { cover: [held, unregisteredCover("att_never_registered_7")] }),
        ).rejects.toThrow("Attachment is not available in this space");
      },
    );
  });
});
