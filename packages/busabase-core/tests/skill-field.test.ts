import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { storage } from "openlib/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../src/db";
import { busabaseAssetUsages } from "../src/db/schema";
import { busabaseRouter } from "../src/router";

/**
 * The `skill` field type end-to-end against a real PGLite database. Its value is
 * a `drive` value, so this covers what is its own: the enum migration, the same
 * path rules on the write path, the where-used index, and drive ⇄ skill
 * conversion leaving every file and folder exactly as it was.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");

const hash = (char: string) => `sha256:${char.repeat(64)}`;

describe("skill field — end-to-end", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let baseId = "";

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-skill-field-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-skill-field-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    const base = await client.bases.create({
      slug: "clients",
      name: "Clients",
      fields: [
        { slug: "title", name: "Title", type: "text", required: true },
        { slug: "playbook", name: "Playbook", type: "skill" },
        { slug: "docs", name: "Docs", type: "drive" },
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
  const upload = async (fileName: string, contentHash: string) => {
    const bytes = Buffer.alloc(42, contentHash);
    contentHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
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

  const mergeCr = async (crId: string) => {
    await client.changeRequests.review({ changeRequestIds: [crId], verdict: "approved" });
    const merged = await client.changeRequests.merge({ changeRequestIds: [crId] });
    const result = merged.results[0];
    if (!result?.ok) throw new Error(result?.error ?? "merge returned no result");
    return result;
  };

  const createRecord = async (fields: Record<string, unknown>) => {
    const cr = await client.bases.createChangeRequest({ baseId, fields, autoMerge: false });
    const result = await mergeCr(cr.id);
    if (!result.record) throw new Error("expected a created record");
    return result.record.id;
  };

  /** The where-used rows of one record, as `fieldSlug:path:assetId`, sorted. */
  const usagesOf = async (recordId: string) => {
    const db = await getDb();
    const rows = await db
      .select({
        assetId: busabaseAssetUsages.assetId,
        fieldSlug: busabaseAssetUsages.fieldSlug,
        path: busabaseAssetUsages.path,
      })
      .from(busabaseAssetUsages)
      .where(
        and(eq(busabaseAssetUsages.recordId, recordId), eq(busabaseAssetUsages.ownerType, "base")),
      );
    return rows.map((row) => `${row.fieldSlug}:${row.path}:${row.assetId}`).sort();
  };

  const fieldOf = async (slug: string) => {
    const field = (await client.bases.list({}))
      .find((base) => base.id === baseId)
      ?.fields.find((item) => item.slug === slug);
    if (!field) throw new Error(`${slug} field missing`);
    return field;
  };

  const convert = async (slug: string, newType: "drive" | "skill") => {
    const { id: fieldId } = await fieldOf(slug);
    const preview = await client.bases.previewFieldConversion({ baseId, fieldId, newType });
    expect(preview.conflicts).toEqual([]);
    const cr = await client.bases.fieldChangeRequest({
      operation: "convert",
      baseId,
      fieldId,
      newType,
    });
    await mergeCr(cr.id);
    expect((await fieldOf(slug)).type).toBe(newType);
  };

  it("stores a skill folder and indexes each file under its path", async () => {
    const entry = await upload("SKILL.md", hash("1"));
    const checklist = await upload("checklist.md", hash("2"));
    const recordId = await createRecord({
      title: "Acme",
      playbook: [
        { ...entry, path: "SKILL.md" },
        { ...checklist, path: "references/checklist.md" },
      ],
    });
    expect(await usagesOf(recordId)).toEqual(
      [
        `playbook:SKILL.md:${entry.assetId}`,
        `playbook:references/checklist.md:${checklist.assetId}`,
      ].sort(),
    );
  });

  it("applies the drive path rules, and accepts a folder that has no SKILL.md yet", async () => {
    const file = await upload("notes.md", hash("3"));
    const propose = (playbook: unknown) =>
      client.bases.createChangeRequest({
        baseId,
        fields: { title: "Draft", playbook },
        autoMerge: false,
      });
    await expect(propose([{ ...file, path: "../notes.md" }])).rejects.toThrow(/invalid file path/);
    await expect(propose([{ ...file, path: "notes.md" }])).resolves.toBeTruthy();
  });

  it("converts drive ⇄ skill without touching a file or a folder", async () => {
    const entry = await upload("SKILL.md", hash("4"));
    const script = await upload("run.py", hash("5"));
    const docs = [
      { ...entry, path: "SKILL.md" },
      { ...script, path: "scripts/run.py" },
    ];
    const recordId = await createRecord({ title: "Convert", docs });
    const stored = async () => (await client.records.get({ recordId })).headCommit.payload.docs;
    const before = await stored();
    await convert("docs", "skill");
    expect(await stored()).toEqual(before);
    expect(await usagesOf(recordId)).toEqual(
      [`docs:SKILL.md:${entry.assetId}`, `docs:scripts/run.py:${script.assetId}`].sort(),
    );
    await convert("docs", "drive");
    expect(await stored()).toEqual(before);
  });
});
