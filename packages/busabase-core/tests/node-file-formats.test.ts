/**
 * Node listings carry a File node's current `{ fileName, mimeType }`, which is
 * what lets the sidebar draw a per-format icon without opening each file.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { storage } from "openlib/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithBusabaseContext } from "../src/context";
import { busabaseRouter } from "../src/router";

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("File node formats in node listings", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let nodeId = "";
  let folderId = "";
  const client = createRouterClient(busabaseRouter);
  const run = <T>(fn: () => Promise<T>) =>
    runWithBusabaseContext(
      {
        spaceId: "file-formats",
        actorId: "ff-owner",
        isSpaceManager: true,
        permissionLevel: "manage",
      },
      fn,
    );

  const uploadAsset = async (fileName: string, mimeType: string) => {
    const body = Buffer.from(fileName);
    const input = {
      fileName,
      mimeType,
      sizeBytes: body.length,
      contentHash: `sha256:${createHash("sha256").update(body).digest("hex")}`,
    };
    const upload = await client.assets.createUploadUrl(input);
    await storage.uploadFileToKey(body, upload.storageKey, mimeType);
    const asset = await client.assets.confirm({ ...input, storageKey: upload.storageKey });
    return asset.assetId as string;
  };

  const flatten = <T extends { children: T[] }>(nodes: T[]): T[] =>
    nodes.flatMap((node) => [node, ...flatten(node.children)]);

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-formats-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-formats-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;

    await run(async () => {
      await client.nodes.createChangeRequest({
        operations: [{ kind: "create", nodeType: "folder", slug: "ff-folder", name: "Folder" }],
        autoMerge: true,
      });
      folderId = (await client.nodes.list({ types: ["folder"] })).find(
        (node) => node.slug === "ff-folder",
      )?.id as string;
      const created = await client.files.create({
        slug: "ff-handbook",
        // No extension in the node name: the format has to come from the file.
        name: "训练营手册",
        assetId: await uploadAsset("handbook.pdf", "application/pdf"),
        parentNodeId: folderId,
        autoMerge: true,
      });
      if (!created.materialized) throw new Error("file should merge");
      nodeId = created.node.id;
      await client.nodes.toggleFavorite({ nodeId });
      await client.nodes.share.set({ nodeId, scope: "public", capability: "read" });
    });
  }, 120_000);

  afterAll(async () => {
    await (await import("../src/db")).closeDb();
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    await rm(storageDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });

  const pdf = { fileName: "handbook.pdf", mimeType: "application/pdf" };

  it("is present on every listing the sidebar renders", async () => {
    await run(async () => {
      const listings = {
        tree: flatten(await client.nodes.list({})),
        bounded: flatten(await client.nodes.list({ depth: 3 })),
        children: await client.nodes.list({ parentId: folderId, depth: 1 }),
        byType: await client.nodes.list({ types: ["file"] }),
        favorites: await client.nodes.listFavorites(),
        folderDetail: await (async () => {
          const detail = await client.nodes.get({ nodeId: folderId });
          if (detail.type !== "folder") throw new Error("expected folder detail");
          return detail.children;
        })(),
      };
      for (const [name, nodes] of Object.entries(listings)) {
        expect(nodes.find((node) => node.id === nodeId)?.file, name).toEqual(pdf);
      }
      expect(listings.tree.find((node) => node.id === folderId)?.file).toBeUndefined();
      const shared = await client.nodes.share.list();
      expect(shared.find((node) => node.nodeId === nodeId)?.file).toEqual(pdf);
    });
  });

  it("follows the current file after a new version of another format", async () => {
    await run(async () => {
      await client.nodes.updateContent({
        nodeId,
        content: { kind: "file", assetId: await uploadAsset("handbook.docx", DOCX) },
        autoMerge: true,
      });
      const nodes = await client.nodes.list({ types: ["file"] });
      expect(nodes.find((node) => node.id === nodeId)?.file).toEqual({
        fileName: "handbook.docx",
        mimeType: DOCX,
      });
    });
  });
});
