import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../../../db";
import { busabaseChangeRequests, busabaseNodes, busabaseOperations } from "../../../db/schema";
import { busabaseRouter } from "../../../router";
import { listHandActiveAreaIds } from "./folder-focus";

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../../../../apps/busabase");

/**
 * "Areas you work in" must reflect what a person did with their own hands.
 * Their agents write through their key, so `submitted_by` names them on every
 * CLI / API / MCP change too — only the provenance channel tells them apart.
 */
describe("folder focus against real PGLite", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let originalDatabaseUrl: string | undefined;
  let originalStorageUrl: string | undefined;
  let client: ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

  const createNode = async (slug: string, nodeType: "folder" | "doc", parentNodeId?: string) => {
    await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [{ kind: "create", nodeType, slug, name: slug, parentNodeId }],
    });
    const db = await getDb();
    const [node] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.slug, slug));
    if (!node) throw new Error(`Missing fixture ${slug}`);
    return node;
  };

  /** Create a doc under `parent` and stamp the change request with `channel`. */
  const changeVia = async (
    slug: string,
    parentNodeId: string | undefined,
    channel: string,
    createdAt?: Date,
  ) => {
    const node = await createNode(slug, "doc", parentNodeId);
    const db = await getDb();
    // A node-tree change request has no node id of its own; its operation does.
    const rows = await db
      .select({ id: busabaseOperations.changeRequestId })
      .from(busabaseOperations)
      .where(eq(busabaseOperations.nodeId, node.id));
    expect(rows.length).toBeGreaterThan(0);
    await db
      .update(busabaseChangeRequests)
      .set({
        sourceMeta: { provenance: { channel } },
        ...(createdAt ? { createdAt } : {}),
      })
      .where(
        inArray(
          busabaseChangeRequests.id,
          rows.map((row) => row.id),
        ),
      );
    return node;
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    originalDatabaseUrl = process.env.PG_DATABASE_URL;
    originalStorageUrl = process.env.STORAGE_URL;
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-folder-focus-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-folder-focus-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
  });

  afterAll(async () => {
    if (originalDatabaseUrl === undefined) delete process.env.PG_DATABASE_URL;
    else process.env.PG_DATABASE_URL = originalDatabaseUrl;
    if (originalStorageUrl === undefined) delete process.env.STORAGE_URL;
    else process.env.STORAGE_URL = originalStorageUrl;
    if (originalCwd) process.chdir(originalCwd);
    if (dataDir) await rm(dataDir, { force: true, recursive: true });
    if (storageDir) await rm(storageDir, { force: true, recursive: true });
  });

  it("counts web UI changes and ignores CLI / API / MCP / agent changes by the same person", async () => {
    const sales = await createNode("ff-sales", "folder");
    const crm = await createNode("ff-crm", "folder");
    const devops = await createNode("ff-devops", "folder");
    const salesDeals = await createNode("ff-sales-deals", "folder", sales.id);

    // Fixture creation itself went through the router with no channel header,
    // which the provenance rule reads as `web_ui`. Re-stamp all of it as an
    // agent write so only the changes below decide the ranking.
    const db = await getDb();
    await db.update(busabaseChangeRequests).set({ sourceMeta: { provenance: { channel: "cli" } } });

    // By hand: two changes under Sales (one nested a level down), one under CRM.
    await changeVia("ff-sales-quote", sales.id, "web_ui");
    await changeVia("ff-sales-deal-1", salesDeals.id, "web_ui");
    await changeVia("ff-crm-note", crm.id, "browser");
    // By the same person's agents: many changes under DevOps, every agent channel.
    for (const channel of ["cli", "openapi", "sdk", "mcp", "skill", "automation"]) {
      await changeVia(`ff-devops-${channel}`, devops.id, channel);
    }
    // A hand change under DevOps, but long before the window.
    await changeVia("ff-devops-old", devops.id, "web_ui", new Date("2020-01-01T00:00:00Z"));

    const [anyChange] = await db
      .select({ submittedBy: busabaseChangeRequests.submittedBy })
      .from(busabaseChangeRequests)
      .limit(1);
    const actorId = anyChange?.submittedBy ?? "";
    expect(actorId).not.toBe("");

    const active = await listHandActiveAreaIds(db, { spaceId: "local", actorId });
    expect(active).toEqual([sales.id, crm.id]);
    expect(active).not.toContain(devops.id);
    // A different person's hand changes are not this person's areas.
    expect(await listHandActiveAreaIds(db, { spaceId: "local", actorId: "someone-else" })).toEqual(
      [],
    );

    // The same through the public procedure the selector calls.
    const state = await client.folderFocus.get({});
    expect(state.mine.active.map((ref) => ref.slug)).toEqual(["ff-sales", "ff-crm"]);
    expect(state.chosen).toBe(false);
    expect(state.focusFolder).toBeNull();
  });

  it("remembers the chosen folder and the recently entered ones, and a cleared choice", async () => {
    const db = await getDb();
    const [devops] = await db
      .select()
      .from(busabaseNodes)
      .where(eq(busabaseNodes.slug, "ff-devops"));
    const [crm] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.slug, "ff-crm"));
    if (!devops || !crm) throw new Error("fixtures from the previous test are missing");

    let state = await client.folderFocus.set({ folderNodeId: devops.id });
    expect(state.focusFolder?.slug).toBe("ff-devops");
    expect(state.chosen).toBe(true);
    // DevOps is not an active area (only agents worked there) — it shows up as recent.
    expect(state.mine.recent.map((ref) => ref.slug)).toEqual(["ff-devops"]);

    state = await client.folderFocus.set({ folderNodeId: crm.id });
    expect(state.focusFolder?.slug).toBe("ff-crm");
    // CRM is already in `active`, so it is not repeated under `recent`.
    expect(state.mine.recent.map((ref) => ref.slug)).toEqual(["ff-devops"]);

    state = await client.folderFocus.set({ folderNodeId: null });
    expect(state.focusFolder).toBeNull();
    expect(state.chosen).toBe(true);
    expect(state.mine.recent.map((ref) => ref.slug)).toEqual(["ff-devops"]);
  });

  it("rejects anything that is not a live folder, and stores the managers' default", async () => {
    const db = await getDb();
    const [doc] = await db
      .select()
      .from(busabaseNodes)
      .where(eq(busabaseNodes.slug, "ff-crm-note"));
    const [sales] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.slug, "ff-sales"));
    if (!doc || !sales) throw new Error("fixtures from the previous test are missing");

    await expect(client.folderFocus.set({ folderNodeId: doc.id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(client.folderFocus.set({ folderNodeId: "nod_missing" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    const state = await client.folderFocus.setDefault({ folderNodeId: sales.id });
    expect(state.defaultFolder?.slug).toBe("ff-sales");
    const cleared = await client.folderFocus.setDefault({ folderNodeId: null });
    expect(cleared.defaultFolder).toBeNull();
  });

  it("does not let top-level docs edited by hand push a real folder out of the areas", async () => {
    const db = await getDb();
    const [sales] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.slug, "ff-sales"));
    const [crm] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.slug, "ff-crm"));
    if (!sales || !crm) throw new Error("fixtures from the first test are missing");
    // Six top-level docs, each changed by hand once and more recently than CRM,
    // so they tie with CRM (1 change) and sort ahead of it. A doc is its own
    // top-level node, but it is not an area anyone can enter.
    for (let index = 1; index <= 6; index += 1) {
      await changeVia(`ff-top-doc-${index}`, undefined, "web_ui");
    }
    const [anyChange] = await db
      .select({ submittedBy: busabaseChangeRequests.submittedBy })
      .from(busabaseChangeRequests)
      .limit(1);
    const actorId = anyChange?.submittedBy ?? "";

    expect(await listHandActiveAreaIds(db, { spaceId: "local", actorId }, { limit: 2 })).toEqual([
      sales.id,
      crm.id,
    ]);
    const state = await client.folderFocus.get({});
    expect(state.mine.active.map((ref) => ref.slug)).toEqual(["ff-sales", "ff-crm"]);
  });

  it("lists every live node under a folder, however deep, and nothing outside it", async () => {
    const root = await createNode("ff-sub-root", "folder");
    const level1 = await createNode("ff-sub-l1", "folder", root.id);
    const level2 = await createNode("ff-sub-l2", "folder", level1.id);
    const deepDoc = await createNode("ff-sub-deep-doc", "doc", level2.id);
    const outside = await createNode("ff-sub-outside", "doc");

    const subtree = await client.folderFocus.subtree({ folderNodeId: root.id });
    expect(subtree.truncated).toBe(false);
    expect(new Set(subtree.nodeIds)).toEqual(new Set([level1.id, level2.id, deepDoc.id]));
    expect(subtree.nodeIds).not.toContain(outside.id);
    expect(subtree.nodeIds).not.toContain(root.id);

    // Only a live folder has a subtree to ask about.
    await expect(client.folderFocus.subtree({ folderNodeId: deepDoc.id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
