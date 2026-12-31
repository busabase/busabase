import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { deleteAttachmentSafely } from "open-domains/attachments/logic";
import { storage } from "openlib/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCAL_SPACE_ID, runWithAnonymousContext, runWithBusabaseContext } from "../src/context";
import { getDb } from "../src/db";
import { attachments, busabaseAssets } from "../src/db/schema";
import { resolveAssetContent } from "../src/domains/assets/logic/asset-content-logic";
import { buildAssetContentUrl } from "../src/domains/assets/utils/asset-content-url";
import { setNodeShare } from "../src/logic/node-share";
import { busabaseRouter } from "../src/router";

/**
 * Integration coverage for the Asset library + attachment content-hash dedup,
 * driven through the real oRPC router (`createRouterClient(busabaseRouter)`) so the
 * tests exercise the exact request → confirm → merge code paths a caller hits.
 *
 * Covers: content-addressed storage keys, request-time + confirm-time dedup, the
 * legacy-key fallback, `ensureAsset` surfacing uploads in the library, the
 * Where-Used reverse index synced from Base record merges, and the refcount-safe
 * `deleteAttachmentSafely`. PGlite migrations resolve from the reference app.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const API = "http://busabase.test/api/v1";
const fixtureBodies = new Map<string, Buffer>();
const fixtureHash = (label: string, size = 99) => {
  const bytes = Buffer.alloc(size, label);
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  fixtureBodies.set(digest, bytes);
  return digest;
};
const HASH_A = fixtureHash("a", 1234);
const HASH_B = fixtureHash("b", 10);

const expectDefined = <T>(value: T | undefined): T => {
  expect(value).toBeDefined();
  if (value === undefined) {
    throw new Error("Expected value to be defined");
  }
  return value;
};

describe("Assets + attachment dedup — oRPC integration", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-assets-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-assets-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) {
      process.chdir(originalCwd);
    }
    if (dataDir) {
      await rm(dataDir, { recursive: true, force: true });
    }
    if (storageDir) {
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  const storeFixture = async (input: {
    storageKey: string;
    sizeBytes: number;
    mimeType: string;
    contentHash?: string;
  }) => {
    const bytes = input.contentHash
      ? fixtureBodies.get(input.contentHash)
      : Buffer.alloc(input.sizeBytes);
    if (!bytes || bytes.length !== input.sizeBytes) throw new Error("Invalid upload fixture bytes");
    await storage.uploadFileToKey(bytes, input.storageKey, input.mimeType);
  };
  const confirmUploaded = async (input: Parameters<Client["assets"]["confirm"]>[0]) => {
    await storeFixture(input);
    return client.assets.confirm(input);
  };

  const callOpenApi = async (method: string, routePath: string, body?: unknown) => {
    if (routePath === "/assets/confirmations") {
      await storeFixture(body as Parameters<Client["assets"]["confirm"]>[0]);
    }
    const handler = new OpenAPIHandler(busabaseRouter);
    const request = new Request(`${API}${routePath}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await handler.handle(request, { context: {} });
    if (!result.matched) {
      throw new Error(`no OpenAPI route matched ${method} ${routePath}`);
    }
    const payload = await result.response.json();
    if (result.response.status >= 400) {
      throw new Error(
        `${method} ${routePath} -> ${result.response.status}: ${JSON.stringify(payload)}`,
      );
    }
    return payload;
  };

  /** Upload a distinct 1-file asset and return its Asset library entry. */
  const uploadAsset = async (fileName: string, contentHash: string) => {
    const req = await client.assets.createUploadUrl({
      fileName,
      mimeType: "image/png",
      sizeBytes: 99,
      contentHash,
    });
    await confirmUploaded({
      storageKey: req.storageKey,
      fileName,
      mimeType: "image/png",
      sizeBytes: 99,
      contentHash,
    });
    return expectDefined((await client.assets.list()).find((a) => a.contentHash === contentHash));
  };

  /** Create a Doc, then MERGE a body embedding `assetId` (the merge is what syncs usages). */
  const embedInDoc = async (slug: string, name: string, assetId: string) => {
    const doc = await client.docs.create({ autoMerge: true, slug, name, body: "# start" });
    const cr = await client.nodes.updateContent({
      nodeId: doc.node.id,
      content: { kind: "doc", body: `# ${name}\n\n![](${buildAssetContentUrl(assetId)})\n` },
    });
    await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
    await client.changeRequests.merge({ changeRequestIds: [cr.id] });
    return doc.node.id;
  };

  describe("content-addressed key + dedup", () => {
    it("hashes to a blobs/sha256 key and dedups same-scope re-uploads", async () => {
      const req1 = await client.assets.createUploadUrl({
        fileName: "logo.png",
        mimeType: "image/png",
        sizeBytes: 1234,
        contentHash: HASH_A,
      });
      // Git/OCI-style content-addressed key (algorithm segment + 2-char fan-out),
      // namespaced under its owner and Space so independent tenants never
      // overwrite the same object through separate upload confirmations.
      expect(req1.storageKey).toContain(
        `attachments/local/spaces/local/blobs/sha256/${HASH_A.slice(7, 9)}/`,
      );
      expect(req1.storageKey).toMatch(/\.png$/);
      expect(req1.duplicate).toBe(false);

      const conf1 = await confirmUploaded({
        storageKey: req1.storageKey,
        fileName: "logo.png",
        mimeType: "image/png",
        sizeBytes: 1234,
        contentHash: HASH_A,
      });
      expect(conf1.attachmentId).toBeTruthy();
      expect(conf1.assetId).toBeTruthy();

      // Request-time dedup: identical bytes in the same scope → skip the upload,
      // reuse the existing key + attachment id.
      const req2 = await client.assets.createUploadUrl({
        fileName: "logo-copy.png",
        mimeType: "image/png",
        sizeBytes: 1234,
        contentHash: HASH_A,
      });
      expect(req2.duplicate).toBe(true);
      expect(req2.attachmentId).toBe(conf1.attachmentId);
      expect(req2.assetId).toBeTruthy();
      expect(req2.assetId).not.toBe(conf1.assetId);
      expect(req2.storageKey).toBe(req1.storageKey);
    });

    it("confirm safety-net dedups a duplicate content hash to the same row", async () => {
      const req = await client.assets.createUploadUrl({
        fileName: "a.png",
        mimeType: "image/png",
        sizeBytes: 10,
        contentHash: HASH_B,
      });
      const c1 = await confirmUploaded({
        storageKey: req.storageKey,
        fileName: "a.png",
        mimeType: "image/png",
        sizeBytes: 10,
        contentHash: HASH_B,
      });
      // A second confirm with a different storageKey but the same hash still
      // resolves to the first row (no duplicate registry entry).
      const c2 = await confirmUploaded({
        storageKey: "attachments/local/elsewhere/x.png",
        fileName: "b.png",
        mimeType: "image/png",
        sizeBytes: 10,
        contentHash: HASH_B,
      });
      expect(c2.attachmentId).toBe(c1.attachmentId);
      expect(c2.assetId).toBeTruthy();
      expect(c2.assetId).not.toBe(c1.assetId);
    });

    /**
     * Namespace crossing — the symmetric counterpart of the `putText` guard in
     * `drive-grep-retrieval.test.ts` ("only rejects a storageKey outside the
     * pending prefix", which proves an `attachments/…` key can't be bound as
     * text). This proves the other direction: an `asset-texts/…` key can't be
     * registered as a binary attachment.
     *
     * It matters because the two endpoints are NOT equally privileged:
     * `assets.createTextUploadUrl` needs only per-asset write, while
     * `assets.confirm` sits at workspace-level changeRequest. Without the guard
     * the cheap endpoint mints a writable key that the privileged endpoint then
     * blesses as an attachment.
     */
    it("rejects a text-namespace storageKey while a normal binary confirm still succeeds", async () => {
      const hash = fixtureHash("3", 42);
      const req = await client.assets.createUploadUrl({
        fileName: "namespace.png",
        mimeType: "image/png",
        sizeBytes: 42,
        contentHash: hash,
      });
      // Control: the binary path a real client walks still works end to end.
      const confirmed = await confirmUploaded({
        storageKey: req.storageKey,
        fileName: "namespace.png",
        mimeType: "image/png",
        sizeBytes: 42,
        contentHash: hash,
      });
      expect(confirmed.attachmentId).toBeTruthy();
      expect(confirmed.assetId).toBeTruthy();
      expect(confirmed.storageKey).toBe(req.storageKey);

      // A REAL key minted by the cheap text endpoint, not a hand-written string.
      const textUpload = await client.assets.createTextUploadUrl({
        assetId: expectDefined(confirmed.assetId),
        sizeBytes: 42,
      });
      expect(textUpload.storageKey).toMatch(/^asset-texts\/pending\//);

      await expect(
        client.assets.confirm({
          storageKey: textUpload.storageKey,
          fileName: "stolen.png",
          mimeType: "image/png",
          sizeBytes: 42,
        }),
      ).rejects.toThrow(/attachments\//);

      // The hand-written shape from the spec, for good measure.
      await expect(
        client.assets.confirm({
          storageKey: "asset-texts/pending/x.txt",
          fileName: "stolen.png",
          mimeType: "image/png",
          sizeBytes: 42,
        }),
      ).rejects.toThrow(/attachments\//);

      // Prefix-only checks are defeated by traversal: the local storage adapter
      // resolves keys with a bare `path.join(root, key)`.
      await expect(
        client.assets.confirm({
          storageKey: "attachments/../asset-texts/pending/x.txt",
          fileName: "stolen.png",
          mimeType: "image/png",
          sizeBytes: 42,
        }),
      ).rejects.toThrow(/attachments\//);

      // Nothing was registered for any of the rejected keys.
      const db = await getDb();
      const stolen = await db
        .select({ id: attachments.id })
        .from(attachments)
        .where(eq(attachments.fileName, "stolen.png"));
      expect(stolen).toHaveLength(0);
    });

    it("falls back to the legacy per-owner key when no hash is supplied", async () => {
      const req = await client.assets.createUploadUrl({
        fileName: "nohash.png",
        mimeType: "image/png",
        sizeBytes: 10,
      });
      expect(req.storageKey).not.toMatch(/blobs\/sha256/);
      expect(req.storageKey).toMatch(/^attachments\//);
      expect(req.duplicate).toBe(false);
    });

    it("dedups repeat uploads through the asset route only", async () => {
      const hash = fixtureHash("8", 18);
      const req = await client.assets.createUploadUrl({
        fileName: "compat.png",
        mimeType: "image/png",
        sizeBytes: 18,
        contentHash: hash,
      });
      const confirmed = await confirmUploaded({
        storageKey: req.storageKey,
        fileName: "compat.png",
        mimeType: "image/png",
        sizeBytes: 18,
        contentHash: hash,
      });
      expect(confirmed.assetId).toBeTruthy();
      const duplicate = await client.assets.createUploadUrl({
        fileName: "compat-copy.png",
        mimeType: "image/png",
        sizeBytes: 18,
        contentHash: hash,
      });
      expect(duplicate.duplicate).toBe(true);
      expect(duplicate.assetId).toBeTruthy();
      expect(duplicate.assetId).not.toBe(confirmed.assetId);
    });
  });

  describe("asset library (ensureAsset on confirm)", () => {
    it("resolves a directly-created file node's Asset from its usage row, not node metadata", async () => {
      // The `autoMerge` (direct-write) half of file-node creation. The
      // reviewed half is covered by the next test; this path had no coverage at
      // all, so nothing would have caught a node created unable to find its own
      // bytes.
      //
      // `node.metadata` must stay EMPTY: the backing Asset lives in the
      // `busabase_asset_usages` row that `getFileNodeAssetId` reads. Keeping a
      // second copy in the free-form metadata bag gave two sources of truth for
      // one fact — see spec node-content-storage.md (D1).
      await runWithBusabaseContext(
        { spaceId: LOCAL_SPACE_ID, actorId: "direct-writer", isSpaceManager: true },
        async () => {
          const upload = await client.assets.createUploadUrl({
            fileName: "direct.txt",
            mimeType: "text/plain",
            sizeBytes: 6,
          });
          const confirmed = await confirmUploaded({
            storageKey: upload.storageKey,
            fileName: "direct.txt",
            mimeType: "text/plain",
            sizeBytes: 6,
          });

          const created = await client.files.create({
            slug: "direct-file",
            name: "Direct File",
            assetId: confirmed.assetId,
            autoMerge: true,
          });
          if (!created.materialized) throw new Error("expected an immediate materialization");

          const detail = await client.nodes.get({ nodeId: "direct-file", type: "file" });
          if (detail.type !== "file") throw new Error("expected a file detail");
          expect(detail.asset.id).toBe(confirmed.assetId);
          expect(detail.node.metadata.assetId).toBeUndefined();
        },
      );
    });

    it("lets an uploader propose an unmounted asset and a different reviewer materialize it", async () => {
      const confirmed = await runWithBusabaseContext(
        {
          spaceId: LOCAL_SPACE_ID,
          actorId: "asset-uploader",
          isSpaceManager: false,
          permissionLevel: "changeRequest",
          credentialPermissionCeiling: "changeRequest",
        },
        async () => {
          const upload = await client.assets.createUploadUrl({
            fileName: "review-me.txt",
            mimeType: "text/plain",
            sizeBytes: 9,
          });
          return confirmUploaded({
            storageKey: upload.storageKey,
            fileName: "review-me.txt",
            mimeType: "text/plain",
            sizeBytes: 9,
          });
        },
      );

      await runWithBusabaseContext(
        {
          spaceId: LOCAL_SPACE_ID,
          actorId: "asset-uploader",
          isSpaceManager: false,
          permissionLevel: "changeRequest",
          credentialPermissionCeiling: "changeRequest",
        },
        async () => {
          expect((await client.assets.get({ assetId: confirmed.assetId })).asset.id).toBe(
            confirmed.assetId,
          );
        },
      );
      await runWithBusabaseContext(
        {
          spaceId: LOCAL_SPACE_ID,
          actorId: "asset-stranger",
          isSpaceManager: false,
          permissionLevel: "read",
        },
        async () => {
          await expect(client.assets.get({ assetId: confirmed.assetId })).rejects.toMatchObject({
            code: "NOT_FOUND",
          });
          expect((await client.assets.list()).some((asset) => asset.id === confirmed.assetId)).toBe(
            false,
          );
        },
      );

      const pending = await runWithBusabaseContext(
        {
          spaceId: LOCAL_SPACE_ID,
          actorId: "asset-uploader",
          isSpaceManager: false,
          permissionLevel: "changeRequest",
          credentialPermissionCeiling: "changeRequest",
        },
        () =>
          client.files.create({
            slug: "review-me",
            name: "Review Me",
            assetId: confirmed.assetId,
            autoMerge: false,
          }),
      );
      if (pending.materialized) throw new Error("expected pending file ChangeRequest");

      await runWithBusabaseContext(
        { spaceId: LOCAL_SPACE_ID, actorId: "asset-reviewer", isSpaceManager: true },
        async () => {
          await client.changeRequests.review({
            changeRequestIds: [pending.id],
            verdict: "approved",
          });
          const merged = await client.changeRequests.merge({ changeRequestIds: [pending.id] });
          expect(merged.results[0]).toMatchObject({ ok: true, status: "merged" });

          // Read the merged file node back and prove it still resolves its
          // backing Asset. The create→read round trip was previously untested:
          // the test stopped at "merged", so nothing would have noticed if the
          // node came out unable to find its own bytes.
          //
          // This is the assertion that pins where that link lives.
          // `getFileNodeAssetId` reads the `busabase_asset_usages` row, NOT
          // `node.metadata.assetId` — the metadata copy is gone (spec D1: no
          // product-enforced field in the free-form bag). If someone restores
          // the metadata read, this still passes; if someone drops the usage
          // row that IS the reference, this fails.
          const detail = await client.nodes.get({ nodeId: "review-me", type: "file" });
          if (detail.type !== "file") throw new Error("expected a file detail");
          expect(detail.asset.id).toBe(confirmed.assetId);
          expect(detail.node.metadata.assetId).toBeUndefined();
        },
      );
    });

    it("surfaces each confirmed upload as a logical asset while attachments dedupe by content", async () => {
      const list = await client.assets.list();
      expect(list.map((a) => a.name)).toContain("logo.png");
      // Two uploads of HASH_A bytes reuse one Attachment but keep separate Asset identities.
      expect(list.filter((a) => a.contentHash === HASH_A).length).toBeGreaterThanOrEqual(2);
    });

    it("assets.get returns detail with an empty where-used list initially", async () => {
      const list = await client.assets.list();
      const asset = expectDefined(list.find((a) => a.contentHash === HASH_A));
      const detail = await client.assets.get({ assetId: asset.id });
      expect(detail.asset.id).toBe(asset.id);
      expect(detail.usages).toEqual([]);
    });

    it("updates AI-readable Asset metadata through the public OpenAPI route", async () => {
      const hash = fixtureHash("5", 72);
      const upload = await callOpenApi("POST", "/assets/upload-urls", {
        fileName: "ai-readable-brochure.pdf",
        mimeType: "application/pdf",
        sizeBytes: 72,
        contentHash: hash,
      });
      const confirmed = await callOpenApi("POST", "/assets/confirmations", {
        storageKey: upload.storageKey,
        fileName: "ai-readable-brochure.pdf",
        mimeType: "application/pdf",
        sizeBytes: 72,
        contentHash: hash,
      });

      const detail = await callOpenApi("PATCH", `/assets/${confirmed.assetId}/metadata`, {
        metadata: {
          summary: "AI-readable brochure summary",
          extractedText: "issuer: ACME\nproduct: Wealth Guide\n",
          tags: ["brochure", "insurance"],
        },
        mode: "replace",
      });

      expect(detail.asset.metadata).toMatchObject({
        summary: "AI-readable brochure summary",
        extractedText: "issuer: ACME\nproduct: Wealth Guide\n",
        tags: ["brochure", "insurance"],
      });
    });
  });

  describe("Where-Used (synced from Base record merges)", () => {
    it("records a usage when a record references the asset, and clears it on delete", async () => {
      const base = await client.bases.create({
        autoMerge: true,
        slug: "assets-wu",
        name: "Where Used",
        fields: [
          { slug: "title", name: "Title", type: "text", required: true },
          { slug: "cover", name: "Cover", type: "attachment" },
        ],
      });
      const asset = expectDefined(
        (await client.assets.list()).find((a) => a.contentHash === HASH_A),
      );

      const createCr = await client.bases.createChangeRequest({
        baseId: base.id,
        fields: {
          title: "Post",
          cover: [
            {
              id: asset.id,
              assetId: asset.id,
              attachmentId: asset.attachmentId,
              url: asset.url,
              fileName: asset.fileName,
              mimeType: asset.mimeType,
              size: asset.size,
            },
          ],
        },
        message: "add cover",
        submittedBy: "agent",
        autoMerge: false,
      });
      await client.changeRequests.review({ changeRequestIds: [createCr.id], verdict: "approved" });
      const merged = await client.changeRequests.merge({ changeRequestIds: [createCr.id] });
      const mergeResult = merged.results[0];
      if (!mergeResult?.ok) throw new Error(mergeResult?.error ?? "Merge returned no result");
      const recordId = mergeResult.record?.id;
      expect(recordId).toBeTruthy();

      const detail = await client.assets.get({ assetId: asset.id });
      const usage = detail.usages.find((u) => u.fieldSlug === "cover");
      expect(usage).toBeDefined();
      expect(usage?.nodeType).toBe("base");
      expect(usage?.nodeSlug).toBe("assets-wu");

      // Archiving a recoverable record retains its attachment ownership.
      const deleteCr = await client.records.changeRequest({
        operation: "delete",
        recordId: recordId as string,
      });
      await client.changeRequests.review({ changeRequestIds: [deleteCr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [deleteCr.id] });

      const after = await client.assets.get({ assetId: asset.id });
      expect(after.usages.find((u) => u.nodeSlug === "assets-wu")).toBeDefined();
      const restoreCr = await client.records.changeRequest({
        operation: "restore",
        recordId: recordId as string,
      });
      await client.changeRequests.review({ changeRequestIds: [restoreCr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [restoreCr.id] });
      expect(
        (await client.assets.get({ assetId: asset.id })).usages.filter(
          (u) => u.nodeSlug === "assets-wu",
        ),
      ).toHaveLength(1);
    });

    it("indexes legacy attachmentId-only refs into Assets", async () => {
      const hashG = fixtureHash("9", 12);
      const req = await client.assets.createUploadUrl({
        fileName: "legacy.png",
        mimeType: "image/png",
        sizeBytes: 12,
        contentHash: hashG,
      });
      await confirmUploaded({
        storageKey: req.storageKey,
        fileName: "legacy.png",
        mimeType: "image/png",
        sizeBytes: 12,
        contentHash: hashG,
      });
      const asset = expectDefined(
        (await client.assets.list()).find((a) => a.contentHash === hashG),
      );

      const base = await client.bases.create({
        autoMerge: true,
        slug: "legacy-attachment-ref",
        name: "Legacy Attachment Ref",
        fields: [
          { slug: "title", name: "Title", type: "text", required: true },
          { slug: "file", name: "File", type: "attachment" },
        ],
      });
      const cr = await client.bases.createChangeRequest({
        baseId: base.id,
        fields: {
          title: "Legacy",
          file: [
            {
              attachmentId: asset.attachmentId,
              url: asset.url,
              fileName: asset.fileName,
              mimeType: asset.mimeType,
              size: asset.size,
            },
          ],
        },
        message: "legacy attachment id",
        submittedBy: "agent",
        autoMerge: false,
      });
      await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [cr.id] });

      const detail = await client.assets.get({ assetId: asset.id });
      expect(detail.usages.some((u) => u.nodeSlug === "legacy-attachment-ref")).toBe(true);
    });
  });

  describe("Where-Used (Doc body embeds)", () => {
    it("does not record a usage when a Doc body embeds a resolved storage URL", async () => {
      const hashD = fixtureHash("d", 99);
      const req = await client.assets.createUploadUrl({
        fileName: "diagram.png",
        mimeType: "image/png",
        sizeBytes: 99,
        contentHash: hashD,
      });
      await confirmUploaded({
        storageKey: req.storageKey,
        fileName: "diagram.png",
        mimeType: "image/png",
        sizeBytes: 99,
        contentHash: hashD,
      });
      const asset = expectDefined(
        (await client.assets.list()).find((a) => a.contentHash === hashD),
      );

      const doc = await client.docs.create({
        autoMerge: true,
        slug: "wu-doc",
        name: "WU Doc",
        body: "# start",
      });
      // `asset.url` is `storage.getPublicUrl(storageKey)` — the pre-asset embed
      // form. Matching it carried no asset id, so the only way to find it was to
      // pull every attachment in the space and `body.includes(storageKey)` each,
      // on every Doc merge. That scan is gone on purpose (see
      // `syncDocAssetUsages`), so this body yields no usage row.
      //
      // The embed itself still renders — a resolved storage URL is served
      // straight from storage and never passes through the asset ACL. What a
      // pre-switch body gives up is the `deleteAsset` reference guard.
      const cr = await client.nodes.updateContent({
        nodeId: doc.node.id,
        content: { kind: "doc", body: `# Spec\n\n![diagram](${asset.url})\n` },
      });
      await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [cr.id] });

      const detail = await client.assets.get({ assetId: asset.id });
      expect(detail.usages.find((u) => u.nodeType === "doc")).toBeUndefined();
    });

    it("records a usage for the stable /api/assets/{id}/raw form the editor writes today", async () => {
      const asset = await uploadAsset("stable-ref.png", fixtureHash("0c"));
      const doc = await client.docs.create({
        autoMerge: true,
        slug: "wu-doc-stable",
        name: "WU Doc Stable",
        body: "# start",
      });

      const cr = await client.nodes.updateContent({
        nodeId: doc.node.id,
        content: {
          kind: "doc",
          // Exactly what `useDocImageUpload` -> Crepe serializes: the asset id
          // is in the body, so one indexed lookup resolves it.
          body: `# Spec\n\n![1.00](${buildAssetContentUrl(asset.id)})\n`,
        },
      });
      expect(cr.id).toBeTruthy();
      await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [cr.id] });

      const detail = await client.assets.get({ assetId: asset.id });
      const usage = detail.usages.find((u) => u.nodeSlug === "wu-doc-stable");
      expect(usage).toBeDefined();
      expect(usage?.nodeType).toBe("doc");
      expect(usage?.recordId).toBeNull();
      expect(usage?.fieldSlug).toBeNull();

      // Replace semantics: drop the embed, lose the usage.
      const removeCr = await client.nodes.updateContent({
        nodeId: doc.node.id,
        content: { kind: "doc", body: "# Spec\n\nNo more diagram here.\n" },
      });
      await client.changeRequests.review({ changeRequestIds: [removeCr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [removeCr.id] });
      const after = await client.assets.get({ assetId: asset.id });
      expect(after.usages.find((u) => u.nodeSlug === "wu-doc-stable")).toBeUndefined();
    });

    it("indexes only the stable form in a mixed body, and ignores an id that names no asset", async () => {
      const legacy = await uploadAsset("mixed-legacy.png", fixtureHash("0d"));
      const stable = await uploadAsset("mixed-stable.png", fixtureHash("0e"));
      const doc = await client.docs.create({
        autoMerge: true,
        slug: "wu-doc-mixed",
        name: "WU Doc Mixed",
        body: "# start",
      });

      const cr = await client.nodes.updateContent({
        nodeId: doc.node.id,
        content: {
          kind: "doc",
          body:
            `![old](${legacy.url})\n\n![new](${buildAssetContentUrl(stable.id)})\n\n` +
            // A hand-written / stale id must not mint a usage row: the parse is
            // followed by an existence check scoped to this space.
            "![ghost](/api/assets/astdoesnotexist/raw)\n",
        },
      });
      await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [cr.id] });

      // The realistic shape of a pre-switch Doc that later gains a new image:
      // the stable embed is indexed, the resolved storage URL beside it is not
      // (that match cost a full scan of the space's attachments — see
      // `syncDocAssetUsages`), and both keep rendering regardless.
      const stableDetail = await client.assets.get({ assetId: stable.id });
      expect(stableDetail.usages.some((u) => u.nodeSlug === "wu-doc-mixed")).toBe(true);
      const legacyDetail = await client.assets.get({ assetId: legacy.id });
      expect(legacyDetail.usages.some((u) => u.nodeSlug === "wu-doc-mixed")).toBe(false);

      await expect(client.assets.get({ assetId: "astdoesnotexist" })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });
  });

  describe("Raw asset content (the /api/assets/{id}/raw route's gate)", () => {
    it("resolves a live storage URL for a caller who can see the asset", async () => {
      const asset = await uploadAsset("raw-owner.png", fixtureHash("0f"));
      const content = await resolveAssetContent(asset.id);
      expect(content.assetId).toBe(asset.id);
      expect(content.fileName).toBe("raw-owner.png");
      expect(content.mimeType).toBe("image/png");
      // Resolved at read time from the CURRENT storage config, never persisted.
      expect(content.url).toContain("/api/test/storage/");
    });

    it("404s (NOT_FOUND) for an unknown asset instead of throwing something a route would 500 on", async () => {
      await expect(resolveAssetContent("astnope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    /**
     * The ACL risk this whole change turns on. A Doc-embedded image used to be
     * fetched from the unauthenticated storage route, so a public Doc's images
     * always loaded. Now they go through the asset ACL — which must still say
     * yes for the anonymous visitor a public share creates, and no otherwise.
     */
    it("lets an anonymous visitor read an image embedded in a PUBLICLY SHARED doc, and refuses one that is not shared", async () => {
      const shared = await uploadAsset("public-pixel.png", fixtureHash("1a"));
      const secret = await uploadAsset("private-pixel.png", fixtureHash("1b"));

      // The usage row is what carries authority, and it is written by the Doc
      // MERGE (syncDocAssetUsages) — so go through the real create-then-merge
      // path rather than seeding a body at create time.
      const publicDocId = await embedInDoc("anon-public-doc", "Anon Public Doc", shared.id);
      await embedInDoc("anon-private-doc", "Anon Private Doc", secret.id);
      await runWithBusabaseContext({}, () =>
        setNodeShare(publicDocId, { scope: "public", capability: "read" }),
      );

      await runWithAnonymousContext({}, async () => {
        const content = await resolveAssetContent(shared.id);
        expect(content.fileName).toBe("public-pixel.png");

        await expect(resolveAssetContent(secret.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      });
    });
  });

  describe("Where-Used (File nodes)", () => {
    it("creates first-class File nodes that reference Assets and appear in search", async () => {
      const hash = fixtureHash("7", 88);
      const req = await client.assets.createUploadUrl({
        fileName: "board-plan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 88,
        contentHash: hash,
        context: "file-node",
      });
      const confirmed = await confirmUploaded({
        storageKey: req.storageKey,
        fileName: "board-plan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 88,
        contentHash: hash,
        context: "file-node",
      });
      expect(confirmed.assetId).toBeTruthy();

      const cr = await client.nodes.createChangeRequest({
        operations: [
          {
            kind: "create",
            nodeType: "file",
            slug: "board-plan",
            name: "Board Plan",
            description: "Planning PDF for the board review",
            metadata: { assetId: confirmed.assetId },
          },
        ],
        autoMerge: false,
      });
      expect(cr.status).toBe("in_review");
      expect(cr.primaryOperation?.operation).toBe("node_create");
      await expect(client.nodes.get({ nodeId: "board-plan", type: "file" })).rejects.toThrow(
        /Node not found/,
      );
      await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
      const merged = await client.changeRequests.merge({ changeRequestIds: [cr.id] });
      expect(merged.results[0]).toMatchObject({ ok: true, status: "merged" });

      const file = await client.nodes.get({ nodeId: "board-plan", type: "file" });
      expect(file.node.type).toBe("file");
      expect(file.asset.id).toBe(confirmed.assetId);
      expect(file.asset.fileName).toBe("board-plan.pdf");

      const assetDetail = await client.assets.get({ assetId: confirmed.assetId as string });
      const usage = assetDetail.usages.find((item) => item.nodeType === "file");
      expect(usage).toBeDefined();
      expect(usage?.nodeSlug).toBe("board-plan");
      expect(usage?.fieldSlug).toBe("file:asset");

      const search = await client.search({ query: "board-plan.pdf", limit: 10 });
      expect(search.results.some((result) => result.href === "/file/board-plan")).toBe(true);
    });

    it("creates File nodes through the public OpenAPI Change Request route", async () => {
      const hash = fixtureHash("6", 96);
      const upload = await callOpenApi("POST", "/assets/upload-urls", {
        fileName: "openapi-board-plan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 96,
        contentHash: hash,
        context: "file-node",
      });
      const confirmed = await callOpenApi("POST", "/assets/confirmations", {
        storageKey: upload.storageKey,
        fileName: "openapi-board-plan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 96,
        contentHash: hash,
        context: "file-node",
      });

      const changeRequest = await callOpenApi("POST", "/nodes/change-requests", {
        message: "Create OpenAPI FileNode",
        operations: [
          {
            kind: "create",
            nodeType: "file",
            slug: "openapi-board-plan",
            name: "OpenAPI Board Plan",
            metadata: { assetId: confirmed.assetId },
          },
        ],
        autoMerge: false,
      });
      expect(changeRequest.status).toBe("in_review");
      await expect(callOpenApi("GET", "/nodes/openapi-board-plan?type=file")).rejects.toThrow(
        /Node not found/,
      );
      await callOpenApi("POST", "/change-requests/reviews", {
        changeRequestIds: [changeRequest.id],
        verdict: "approved",
      });
      const merged = await callOpenApi("POST", "/change-requests/merge", {
        changeRequestIds: [changeRequest.id],
      });
      expect(merged.results[0]).toMatchObject({ ok: true, status: "merged" });

      const file = await callOpenApi("GET", "/nodes/openapi-board-plan?type=file");
      expect(file.type).toBe("file");
      expect(file.node.type).toBe("file");
      expect(file.node.slug).toBe("openapi-board-plan");
      expect(file.asset.id).toBe(confirmed.assetId);
      expect(file.asset.fileName).toBe("openapi-board-plan.pdf");
    });
  });

  describe("assets.delete (refcount-guarded)", () => {
    it("deletes an unreferenced asset and removes it from the library", async () => {
      const hashE = fixtureHash("e", 7);
      const req = await client.assets.createUploadUrl({
        fileName: "temp.png",
        mimeType: "image/png",
        sizeBytes: 7,
        contentHash: hashE,
      });
      await confirmUploaded({
        storageKey: req.storageKey,
        fileName: "temp.png",
        mimeType: "image/png",
        sizeBytes: 7,
        contentHash: hashE,
      });
      const asset = expectDefined(
        (await client.assets.list()).find((a) => a.contentHash === hashE),
      );

      const res = await client.assets.delete({ assetId: asset.id });
      expect(res.deleted).toBe(true);
      expect((await client.assets.list()).some((a) => a.id === asset.id)).toBe(false);
    });

    it("refuses to delete an asset that is still referenced", async () => {
      const hashF = fixtureHash("f", 8);
      const req = await client.assets.createUploadUrl({
        fileName: "used.png",
        mimeType: "image/png",
        sizeBytes: 8,
        contentHash: hashF,
      });
      await confirmUploaded({
        storageKey: req.storageKey,
        fileName: "used.png",
        mimeType: "image/png",
        sizeBytes: 8,
        contentHash: hashF,
      });
      const asset = expectDefined(
        (await client.assets.list()).find((a) => a.contentHash === hashF),
      );

      const base = await client.bases.create({
        autoMerge: true,
        slug: "del-guard",
        name: "Delete Guard",
        fields: [
          { slug: "title", name: "Title", type: "text", required: true },
          { slug: "img", name: "Img", type: "attachment" },
        ],
      });
      const cr = await client.bases.createChangeRequest({
        baseId: base.id,
        fields: {
          title: "x",
          img: [
            {
              id: asset.id,
              assetId: asset.id,
              attachmentId: asset.attachmentId,
              url: asset.url,
              fileName: asset.fileName,
              mimeType: asset.mimeType,
              size: asset.size,
            },
          ],
        },
        message: "add",
        submittedBy: "agent",
        autoMerge: false,
      });
      await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [cr.id] });

      // With a code of its own: a plain Error reaches the caller as "Internal server error".
      await expect(client.assets.delete({ assetId: asset.id })).rejects.toMatchObject({
        code: "CONFLICT",
        message: "Asset is still referenced by 1 place(s); remove those references first.",
      });
    });

    it("does not delete the Attachment while another Asset row still points at it", async () => {
      const db = await getDb();
      const hashG = fixtureHash("1", 9);
      const hashH = fixtureHash("2", 10);
      const reqA = await client.assets.createUploadUrl({
        fileName: "shared-a.png",
        mimeType: "image/png",
        sizeBytes: 9,
        contentHash: hashG,
      });
      await confirmUploaded({
        storageKey: reqA.storageKey,
        fileName: "shared-a.png",
        mimeType: "image/png",
        sizeBytes: 9,
        contentHash: hashG,
      });
      const assetA = expectDefined(
        (await client.assets.list()).find((a) => a.contentHash === hashG),
      );
      const reqB = await client.assets.createUploadUrl({
        fileName: "shared-b.png",
        mimeType: "image/png",
        sizeBytes: 10,
        contentHash: hashH,
      });
      await confirmUploaded({
        storageKey: reqB.storageKey,
        fileName: "shared-b.png",
        mimeType: "image/png",
        sizeBytes: 10,
        contentHash: hashH,
      });
      const assetB = expectDefined(
        (await client.assets.list()).find((a) => a.contentHash === hashH),
      );

      // Simulate two logical Assets deduped onto the same physical Attachment
      // (e.g. a file-tree replace that repointed assetA's attachmentId onto
      // assetB's upload — see `upsertFileAssetAtPath`).
      await db
        .update(busabaseAssets)
        .set({ attachmentId: assetB.attachmentId })
        .where(eq(busabaseAssets.id, assetA.id));

      const res = await client.assets.delete({ assetId: assetB.id });
      expect(res.deleted).toBe(true);
      expect((await client.assets.list()).some((a) => a.id === assetB.id)).toBe(false);

      // assetA still resolves — its (shared) Attachment must not have been removed.
      const stillReadable = await client.assets.get({ assetId: assetA.id });
      expect(stillReadable.asset.attachmentId).toBe(assetB.attachmentId);
      const [attachmentRow] = await db
        .select({ id: attachments.id })
        .from(attachments)
        .where(eq(attachments.id, assetB.attachmentId));
      expect(attachmentRow).toBeDefined();
    });
  });

  describe("deleteAttachmentSafely (refcount by storageKey)", () => {
    it("keeps the shared object until the last referencing row is gone", async () => {
      const db = await getDb();
      const sharedKey = `attachments/blobs/sha256/cc/${"c".repeat(64)}.png`;
      await storage.uploadFileToKey(Buffer.from("bytes"), sharedKey, "image/png");
      // Two registry rows share one physical key (the cross-space dedup shape).
      await db.insert(attachments).values([
        {
          storageKey: sharedKey,
          fileName: "x.png",
          mimeType: "image/png",
          sizeBytes: 5,
          userId: "local",
        },
        {
          storageKey: sharedKey,
          fileName: "y.png",
          mimeType: "image/png",
          sizeBytes: 5,
          userId: "local",
        },
      ]);
      const rows = await db
        .select({ id: attachments.id })
        .from(attachments)
        .where(eq(attachments.storageKey, sharedKey));
      expect(rows).toHaveLength(2);

      const first = await deleteAttachmentSafely(rows[0].id, db, attachments);
      expect(first).toEqual({ deletedRow: true, deletedObject: false });
      await expect(storage.getObject(sharedKey)).resolves.toBeInstanceOf(Buffer);

      const second = await deleteAttachmentSafely(rows[1].id, db, attachments);
      expect(second).toEqual({ deletedRow: true, deletedObject: true });
      await expect(storage.getObject(sharedKey)).rejects.toThrow();
    });
  });
});
