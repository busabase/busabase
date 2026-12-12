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
import { busabaseCommits, busabaseNodes, busabaseOperations } from "../src/db/schema";
import { busabaseRouter } from "../src/router";

/**
 * A File node mounts the Asset its create payload names, and a mount is what
 * makes an Asset readable. So whoever picks that Asset must be able to read it
 * already — otherwise "create a File node" becomes "read any file in the
 * space", including one that only lives inside a folder hidden from you.
 *
 * `files.create` always checked this. Two other doors did not:
 *  - the generic `nodes.createChangeRequest` create op with `nodeType: "file"`;
 *  - revising a pending node_create, which swaps the payload under the
 *    reviser's identity after the author's check already passed.
 * Both are pinned here, together with the legitimate paths next to them.
 */

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "file-asset-guard";
const OWNER = "fag-owner";
const MEMBER = "fag-member";

type Run = <T>(fn: () => Promise<T>) => Promise<T>;

describe("a File node can only mount an Asset its proposer can read", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  const client = createRouterClient(busabaseRouter);
  const folders = { open: "", secret: "" };
  let secretAssetId = "";

  const asOwner: Run = (fn) =>
    runWithBusabaseContext(
      { spaceId: SPACE, actorId: OWNER, isSpaceManager: true, permissionLevel: "manage" },
      fn,
    );
  const asMember: Run = (fn) =>
    runWithBusabaseContext(
      { spaceId: SPACE, actorId: MEMBER, isSpaceManager: false, permissionLevel: "write" },
      fn,
    );

  const nodeIdBySlug = async (slug: string) => {
    const db = await getDb();
    const [row] = await db
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.spaceId, SPACE), eq(busabaseNodes.slug, slug)));
    return row?.id ?? null;
  };

  /** Stage an Asset the way every client does: upload URL → bytes → confirm. */
  const uploadAsset = async (fileName: string, text: string) => {
    const body = Buffer.from(text);
    const input = {
      fileName,
      mimeType: "text/plain",
      sizeBytes: body.length,
      contentHash: `sha256:${createHash("sha256").update(body).digest("hex")}`,
    };
    const upload = await client.assets.createUploadUrl(input);
    await storage.uploadFileToKey(body, upload.storageKey, input.mimeType);
    const asset = await client.assets.confirm({ ...input, storageKey: upload.storageKey });
    return asset.assetId as string;
  };

  /** The single operation of a pending change request, straight from the table. */
  const operationOf = async (changeRequestId: string) => {
    const db = await getDb();
    const [row] = await db
      .select({ id: busabaseOperations.id })
      .from(busabaseOperations)
      .where(eq(busabaseOperations.changeRequestId, changeRequestId));
    if (!row) throw new Error(`no operation for ${changeRequestId}`);
    return row.id;
  };

  /** The payload a revise starts from: the operation's head commit. */
  const headPayloadOf = async (changeRequestId: string) => {
    const db = await getDb();
    const [row] = await db
      .select({ payload: busabaseCommits.payload })
      .from(busabaseOperations)
      .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
      .where(eq(busabaseOperations.changeRequestId, changeRequestId));
    if (!row) throw new Error(`no head commit for ${changeRequestId}`);
    return row.payload as Record<string, unknown>;
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-asset-guard-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-asset-guard-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;

    await asOwner(async () => {
      for (const slug of ["fag-open", "fag-secret"]) {
        await client.nodes.createChangeRequest({
          operations: [{ kind: "create", nodeType: "folder", slug, name: slug }],
          autoMerge: true,
        });
      }
      folders.open = (await nodeIdBySlug("fag-open")) ?? "";
      folders.secret = (await nodeIdBySlug("fag-secret")) ?? "";
      await client.nodes.updateVisibility({ nodeId: folders.secret, visibility: "private" });
      secretAssetId = await uploadAsset("salaries.txt", "owner-only salary sheet");
      const created = await client.files.create({
        slug: "fag-salaries",
        name: "Salaries",
        assetId: secretAssetId,
        parentNodeId: folders.secret,
        autoMerge: true,
      });
      if (!created.materialized) throw new Error("owner file should merge");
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

  it("the member really cannot read the secret Asset (fixture sanity)", async () => {
    await expect(asMember(() => client.assets.get({ assetId: secretAssetId }))).rejects.toThrow();
  });

  it("refuses a generic node_create that mounts an Asset the proposer cannot read", async () => {
    await expect(
      asMember(() =>
        client.nodes.createChangeRequest({
          operations: [
            {
              kind: "create",
              nodeType: "file",
              slug: "fag-stolen",
              name: "Stolen",
              parentNodeId: folders.open,
              metadata: { assetId: secretAssetId },
            },
          ],
          autoMerge: true,
        }),
      ),
    ).rejects.toThrow();
    expect(await nodeIdBySlug("fag-stolen")).toBeNull();
  });

  it("refuses a generic file create with no Asset at all", async () => {
    await expect(
      asMember(() =>
        client.nodes.createChangeRequest({
          operations: [
            {
              kind: "create",
              nodeType: "file",
              slug: "fag-empty",
              name: "Empty",
              parentNodeId: folders.open,
            },
          ],
          autoMerge: true,
        }),
      ),
    ).rejects.toThrow(/assetId/);
  });

  it("still lets the member mount their own upload through the generic path", async () => {
    await asMember(async () => {
      const own = await uploadAsset("notes.txt", "member's own notes");
      await client.nodes.createChangeRequest({
        operations: [
          {
            kind: "create",
            nodeType: "file",
            slug: "fag-own",
            name: "Own notes",
            parentNodeId: folders.open,
            metadata: { assetId: own },
          },
        ],
        autoMerge: true,
      });
    });
    expect(await nodeIdBySlug("fag-own")).not.toBeNull();
  });

  it("refuses a revise that swaps a proposed file for one the reviser cannot read", async () => {
    const changeRequestId = await asMember(async () => {
      const own = await uploadAsset("draft.txt", "member's draft");
      const proposed = await client.files.create({
        slug: "fag-draft",
        name: "Draft",
        assetId: own,
        parentNodeId: folders.open,
        autoMerge: false,
      });
      if (proposed.materialized) throw new Error("expected a pending change request");
      return proposed.id as string;
    });
    const operationId = await operationOf(changeRequestId);
    const payload = await headPayloadOf(changeRequestId);

    await expect(
      asMember(() =>
        client.operations.revise({
          operationId,
          fields: {
            ...payload,
            metadata: {
              ...((payload.metadata as Record<string, unknown>) ?? {}),
              assetId: secretAssetId,
            },
          },
          message: "use the other file",
        }),
      ),
    ).rejects.toThrow(/cannot be changed in review/);

    // Name stays revisable, and the merge mounts the ORIGINAL file.
    await asMember(() =>
      client.operations.revise({
        operationId,
        fields: { ...payload, name: "Draft (renamed)" },
        message: "rename",
      }),
    );
    await asOwner(async () => {
      await client.changeRequests.review({
        verdict: "approved",
        changeRequestIds: [changeRequestId],
      });
      const merged = await client.changeRequests.merge({ changeRequestIds: [changeRequestId] });
      expect(merged.results[0]?.ok).toBe(true);
    });
    const merged = await asOwner(() => client.nodes.get({ nodeId: "fag-draft", type: "file" }));
    const detail = merged as unknown as { node: { name: string }; asset: { id: string } };
    expect(detail.node.name).toBe("Draft (renamed)");
    expect(detail.asset.id).not.toBe(secretAssetId);
  });

  it("refuses a revise that turns a proposed folder into a File node", async () => {
    const changeRequestId = await asMember(async () => {
      const result = await client.nodes.createChangeRequest({
        operations: [
          {
            kind: "create",
            nodeType: "folder",
            slug: "fag-folder",
            name: "Folder",
            parentNodeId: folders.open,
          },
        ],
        autoMerge: false,
      });
      return (result as unknown as { id: string }).id;
    });
    const operationId = await operationOf(changeRequestId);
    const payload = await headPayloadOf(changeRequestId);
    await expect(
      asMember(() =>
        client.operations.revise({
          operationId,
          fields: { ...payload, nodeType: "file", metadata: { assetId: secretAssetId } },
          message: "make it a file",
        }),
      ),
    ).rejects.toThrow(/cannot be changed in review/);
  });
});
