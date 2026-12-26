import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LOCAL_SPACE_ID, runWithBusabaseContext } from "../src/context";
import { closeDb, getDb } from "../src/db";
import {
  attachments,
  busabaseAssets,
  busabaseAssetTextSearch,
  busabaseAssetTextSearchChunks,
  busabaseAssetTexts,
  busabaseAssetUsages,
  busabaseNodes,
} from "../src/db/schema";
import { busabaseRouter } from "../src/router";

// Set FILE_SEARCH_PG_TEST_URL to a local PostgreSQL URL with CREATEDB access
// to run the same cases against a disposable database with the OSS migrations.
const adminUrl = process.env.FILE_SEARCH_PG_TEST_URL?.trim();
const ossApp = path.resolve(__dirname, "../../../apps/busabase");

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type NodeType = "file" | "drive" | "skill" | "airapp";

// Full search answers file names through the same lookup, so both modes owe the
// same rows.
describe.each(["quick", "full"] as const)("%s file search against live file metadata", (mode) => {
  const client: Client = createRouterClient(busabaseRouter);
  const originalCwd = process.cwd();
  let db: Awaited<ReturnType<typeof getDb>>;
  let tempDir: string | undefined;
  let admin: ReturnType<typeof postgres> | undefined;
  let createdDbName: string | undefined;

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-search-"));
    process.chdir(ossApp);
    vi.stubEnv("STORAGE_URL", `local:${path.join(tempDir, "storage")}?base_url=/api/test/storage`);
    let databaseUrl = `pglite://${path.join(tempDir, "db")}`;
    if (adminUrl) {
      const url = new URL(adminUrl);
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ) {
        throw new Error("FILE_SEARCH_PG_TEST_URL must point to local PostgreSQL");
      }
      admin = postgres(adminUrl, { max: 1, prepare: false });
      const dbName = `busabase_file_search_${randomUUID().replaceAll("-", "")}`;
      await admin.unsafe(`create database "${dbName}"`);
      createdDbName = dbName;
      url.pathname = `/${dbName}`;
      databaseUrl = url.toString();
    }
    vi.stubEnv("PG_DATABASE_URL", databaseUrl);
    db = await getDb();
    if (admin) {
      await migrate(db as Parameters<typeof migrate>[0], {
        migrationsFolder: path.join(ossApp, "src/db/migrations"),
      });
    }
  }, 60_000);

  afterAll(async () => {
    try {
      await closeDb();
      if (createdDbName) await admin?.unsafe(`drop database "${createdDbName}" with (force)`);
    } finally {
      await admin?.end();
      process.chdir(originalCwd);
      vi.unstubAllEnvs();
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
    }
  });

  // Insert independent source values so a match in one field cannot mask a
  // missing search branch for another field. Quick search needs no file bytes.
  const addAsset = async (id: string, name = "Library asset", fileName = "original.pdf") => {
    const attachmentId = `attachment-${id}`;
    await db.insert(attachments).values({
      id: attachmentId,
      spaceId: LOCAL_SPACE_ID,
      userId: "test-uploader",
      storageKey: `fixture/${attachmentId}`,
      fileName,
      sizeBytes: 1,
      mimeType: "application/pdf",
    });
    await db.insert(busabaseAssets).values({ id, spaceId: LOCAL_SPACE_ID, attachmentId, name });
    return id;
  };

  const addNode = async (slug: string, type: NodeType, name = "Holder", description = "") => {
    const id = `node-${slug}`;
    await db
      .insert(busabaseNodes)
      .values({ id, spaceId: LOCAL_SPACE_ID, slug, type, name, description });
    return { id, type };
  };

  const addUsage = async (
    assetId: string,
    node: Awaited<ReturnType<typeof addNode>>,
    usagePath: string,
    metadata: Record<string, unknown> = {},
    dates: { updatedAt?: Date; createdAt?: Date } = {},
  ) => {
    const id = `usage-${randomUUID()}`;
    await db.insert(busabaseAssetUsages).values({
      id,
      spaceId: LOCAL_SPACE_ID,
      assetId,
      nodeId: node.id,
      ownerType: node.type === "file" ? "file_node" : node.type,
      path: usagePath,
      metadata,
      ...dates,
    });
    return id;
  };

  const search = (query: string, options: Partial<Parameters<Client["search"]>[0]> = {}) =>
    client.search({ query, sources: ["files"], mode, ...options });

  it("matches each of the four file metadata fields independently", async () => {
    const asset = await addAsset(
      "metadata",
      "Before LibrAryNeedle after",
      "OriginalUploadNeedle.pdf",
    );
    const node = await addNode("metadata-fixture", "drive");
    await addUsage(asset, node, "folderPathNeedle/report.pdf", {
      displayName: "VisibleLabelNeedle",
    });

    for (const query of ["libraryneedle", "uploadneedle", "pathneedle", "labelneedle"]) {
      const response = await search(query);
      expect(response.results, query).toMatchObject([
        { kind: "file", title: "VisibleLabelNeedle", href: "/drive/metadata-fixture" },
      ]);
      expect(response.hasMore, query).toBe(false);
    }
  });

  it("matches node name, description and slug for Files and Drives only", async () => {
    const asset = await addAsset("node-metadata");
    for (const type of ["file", "drive", "skill", "airapp"] as const) {
      const node = await addNode(
        `${type}-holderslugneedle`,
        type,
        "Project HolderNameNeedle",
        "About HolderDescriptionNeedle",
      );
      await addUsage(asset, node, "neutral.pdf");
    }

    for (const query of ["holdernameneedle", "holderdescriptionneedle", "holderslugneedle"]) {
      const response = await search(query);
      const hrefs = response.results.map((row) => row.href);
      expect(hrefs.sort(), query).toEqual([
        "/drive/drive-holderslugneedle",
        "/file/file-holderslugneedle",
      ]);
    }
  });

  it("matches the literal characters %, _ and backslash", async () => {
    const node = await addNode("literal-fixture", "drive");
    const literal = "Before%_\\After";
    await addUsage(await addAsset("literal-match", literal), node, "literal.pdf");
    await addUsage(await addAsset("literal-decoy", "BeforexyAfter"), node, "decoy.pdf");

    expect((await search(literal.toLowerCase())).results.map((row) => row.title)).toEqual([
      "literal.pdf",
    ]);
  });

  it("requires a match within one field", async () => {
    const node = await addNode(
      "boundary-fixture",
      "drive",
      "HolderLeftNeedle",
      "HolderRightNeedle",
    );
    await addUsage(await addAsset("boundary-asset"), node, "nested/PathLeftNeedle.pdf", {
      displayName: "PathRightNeedle",
    });
    for (const separator of ["\n", "\\n"]) {
      expect((await search(`PathLeftNeedle.pdf${separator}PathRightNeedle`)).results).toEqual([]);
      expect((await search(`HolderLeftNeedle${separator}HolderRightNeedle`)).results).toEqual([]);
    }
  });

  it("paginates usages once across matching fields and retains separate mounts of an asset", async () => {
    const marker = "QzPagingNeedle";
    const shared = await addAsset("paging-shared", marker, `${marker}.pdf`);
    const another = await addAsset("paging-other");
    const holder = await addNode("paging-drive", "drive");
    const dates = (created: number, updated: number) => ({
      createdAt: new Date(Date.UTC(2026, 0, created)),
      updatedAt: new Date(Date.UTC(2026, 0, updated)),
    });
    await addUsage(shared, holder, "first.pdf", {}, dates(1, 5));
    await addUsage(shared, holder, "copies/second.pdf", {}, dates(2, 4));
    await addUsage(another, holder, "third.pdf", { displayName: marker }, dates(3, 6));
    // All matches are older than the 128 most recent usages.
    await db.insert(busabaseAssetUsages).values(
      Array.from({ length: 130 }, (_, index) => ({
        id: `paging-recent-${index}`,
        spaceId: LOCAL_SPACE_ID,
        assetId: another,
        nodeId: holder.id,
        ownerType: "drive" as const,
        path: `recent-${index}.pdf`,
        ...dates(7, 7),
      })),
    );

    for (const [query, sort, firstPageTitles, lastTitle] of [
      [marker, "updated_desc", [marker, "first.pdf"], "second.pdf"],
      ["qz", "updated_desc", [marker, "first.pdf"], "second.pdf"],
      [marker, "updated_asc", ["second.pdf", "first.pdf"], marker],
      [marker, "created_asc", ["first.pdf", "second.pdf"], marker],
      [marker, "created_desc", [marker, "second.pdf"], "first.pdf"],
    ] as const) {
      const first = await search(query, { sort, limit: 2 });
      const last = await search(query, { sort, limit: 2, offset: 2 });
      expect(first.results.map((row) => row.title)).toEqual(firstPageTitles);
      expect(first.hasMore).toBe(true);
      expect(last.results.map((row) => row.title)).toEqual([lastTitle]);
      expect(last.hasMore).toBe(false);
      expect(new Set([...first.results, ...last.results].map((row) => row.id)).size).toBe(3);
    }

    expect(await search("missing-qz-marker", { limit: 2 })).toMatchObject({
      results: [],
      hasMore: false,
      contentTruncated: false,
    });
  });

  it("applies current ACL and archive state to each matching usage", async () => {
    const marker = "UsageVisibilityNeedle";
    const asset = await addAsset("visibility-asset", marker);
    const visible = await addNode("visibility-open", "drive");
    const restricted = await addNode("visibility-restricted", "drive");
    await addUsage(asset, visible, "public.pdf");
    await addUsage(asset, restricted, "restricted.pdf");
    const asMember = () =>
      runWithBusabaseContext({ actorId: "search-member", isSpaceManager: false }, async () => {
        const result = await search(marker);
        return result.results.map((row) => row.title).sort();
      });
    expect(await asMember()).toEqual(["public.pdf", "restricted.pdf"]);

    await runWithBusabaseContext({ actorId: "search-manager", isSpaceManager: true }, () =>
      client.nodes.updateVisibility({ nodeId: restricted.id, visibility: "private" }),
    );
    expect(await asMember()).toEqual(["public.pdf"]);

    // Keep the usage row so its matching asset is still a candidate after archival.
    await db
      .update(busabaseNodes)
      .set({ archivedAt: new Date() })
      .where(eq(busabaseNodes.id, visible.id));
    expect(await asMember()).toEqual([]);
    expect((await search(marker)).results.map((row) => row.title)).toEqual(["restricted.pdf"]);
  });

  it("finds current source values immediately after metadata writes", async () => {
    const asset = await addAsset(
      "live-fixture",
      "ObsoleteLiveLibraryNeedle",
      "ObsoleteLiveAttachmentNeedle.pdf",
    );
    const node = await addNode("live-drive", "drive", "ObsoleteLiveHolderNeedle");
    const usage = await addUsage(asset, node, "ObsoleteLivePathNeedle/report.pdf", {
      displayName: "ObsoleteLiveLabelNeedle",
    });
    expect((await search("ObsoleteLive")).results.map((row) => row.title)).toEqual([
      "ObsoleteLiveLabelNeedle",
    ]);

    await db
      .update(busabaseAssets)
      .set({ name: "NewLibraryNeedle" })
      .where(eq(busabaseAssets.id, asset));
    await db
      .update(attachments)
      .set({ fileName: "NewAttachmentNeedle.pdf" })
      .where(eq(attachments.id, `attachment-${asset}`));
    await db
      .update(busabaseNodes)
      .set({ name: "NewHolderNeedle" })
      .where(eq(busabaseNodes.id, node.id));
    await db
      .update(busabaseAssetUsages)
      .set({ path: "NewPathNeedle/report.pdf", metadata: { displayName: "NewLabelNeedle" } })
      .where(eq(busabaseAssetUsages.id, usage));

    expect((await search("ObsoleteLive")).results).toEqual([]);
    for (const query of [
      "NewLibraryNeedle",
      "NewAttachmentNeedle",
      "NewHolderNeedle",
      "NewPathNeedle",
      "NewLabelNeedle",
    ]) {
      expect(
        (await search(query)).results.map((row) => row.title),
        query,
      ).toEqual(["NewLabelNeedle"]);
    }
  });

  // Each id used to be its own bound parameter in five places of one statement:
  // 70,000 here, and postgres.js refuses 65,534.
  it("finds a file inside a folder with 14,000 direct children, and only there", async () => {
    const folderId = "node-wide-folder";
    await db.insert(busabaseNodes).values({
      id: folderId,
      spaceId: LOCAL_SPACE_ID,
      slug: "wide-folder",
      type: "folder",
      name: "Wide folder",
    });
    const children = Array.from({ length: 14_000 }, (_, index) => ({
      id: `node-wide-${index}`,
      spaceId: LOCAL_SPACE_ID,
      slug: `wide-${index}`,
      type: "file" as const,
      name: "Wide child",
      parentId: folderId,
    }));
    for (let start = 0; start < children.length; start += 2_000) {
      await db.insert(busabaseNodes).values(children.slice(start, start + 2_000));
    }
    const inside = await addAsset("wide-inside", "specialInvoice inside");
    const outside = await addAsset("wide-outside", "specialInvoice outside");
    await addUsage(inside, { id: "node-wide-13999", type: "file" }, "inside.pdf");
    await addUsage(outside, await addNode("wide-elsewhere", "file"), "outside.pdf");

    for (const sort of ["created_asc", "updated_desc", "relevance"] as const) {
      const response = await search("specialInvoice", { inNodeId: folderId, sort });
      expect(
        response.results.map((row) => row.title),
        sort,
      ).toEqual(["inside.pdf"]);
    }
    // The other sources filter by the same folder.
    const everywhere = await search("specialInvoice", { inNodeId: folderId, sources: undefined });
    expect(everywhere.results.map((row) => row.title)).toEqual(["inside.pdf"]);
  }, 60_000);

  // Past 2,000 matching names the files are read in page order instead of
  // collecting every match. Same rows, in the same order, on every page.
  it("answers a word in thousands of names exactly, in every order and on every page", async () => {
    const word = "Zvertrag";
    const total = 3_600;
    const node = await addNode("common-word", "drive");
    const at = (index: number) => new Date(Date.UTC(2030, 0, 1) - index * 60_000);
    // The 1,300 newest files have other names, so the walk needs several steps.
    // Two of those, and one of the oldest, have the word only in their text.
    const inText = new Set([40, 700, 3_590]);
    const files = Array.from({ length: total }, (_, index) => ({
      index,
      id: `common-${index}`,
      named: index >= 1_300 && index !== 3_590 && index % 9 !== 0,
    }));
    for (let start = 0; start < total; start += 600) {
      const batch = files.slice(start, start + 600);
      const nameOf = (file: (typeof files)[number]) =>
        `${file.named ? word : "Scan"} ${file.index}.pdf`;
      await db.insert(attachments).values(
        batch.map((file) => ({
          id: `attachment-${file.id}`,
          spaceId: LOCAL_SPACE_ID,
          userId: "test-uploader",
          storageKey: `fixture/${file.id}`,
          fileName: "original.pdf",
          sizeBytes: 1,
          mimeType: "application/pdf",
        })),
      );
      await db.insert(busabaseAssets).values(
        batch.map((file) => ({
          id: file.id,
          spaceId: LOCAL_SPACE_ID,
          attachmentId: `attachment-${file.id}`,
          name: nameOf(file),
        })),
      );
      await db.insert(busabaseAssetUsages).values(
        batch.map((file) => ({
          id: `usage-${file.id}`,
          spaceId: LOCAL_SPACE_ID,
          assetId: file.id,
          nodeId: node.id,
          ownerType: "drive" as const,
          path: `${file.index}.pdf`,
          updatedAt: at(file.index),
          createdAt: at(total - file.index),
        })),
      );
    }
    for (const index of inText) {
      const slot = {
        assetId: `common-${index}`,
        spaceId: LOCAL_SPACE_ID,
        textStorageKey: `text/${index}`,
      };
      await db
        .insert(busabaseAssetTexts)
        .values({ id: `slot-${index}`, ...slot, writtenBy: "test" });
      await db.insert(busabaseAssetTextSearch).values({ ...slot, complete: true });
      await db
        .insert(busabaseAssetTextSearchChunks)
        .values({ assetId: slot.assetId, chunkIndex: 0, contentText: `Dieser ${word} gilt.` });
    }

    const matching = files.filter(
      (file) => file.named || (mode === "full" && inText.has(file.index)),
    );
    const newestFirst = matching.map((file) => `${file.index}.pdf`);
    const oldestFirst = [...newestFirst].reverse();
    const orders = {
      // Names before text, by design; see `mergeBySort`.
      relevance: files.filter((file) => file.named).map((file) => `${file.index}.pdf`),
      updated_desc: newestFirst,
      updated_asc: oldestFirst,
      created_desc: oldestFirst,
      created_asc: newestFirst,
    } as const;
    for (const [sort, expected] of Object.entries(orders)) {
      for (const offset of [0, 20]) {
        const page = await search(word, { sort: sort as keyof typeof orders, limit: 20, offset });
        expect(
          page.results.map((row) => row.title),
          `${sort} from ${offset}`,
        ).toEqual(expected.slice(offset, offset + 20));
        expect(page.hasMore, sort).toBe(true);
        expect(page.contentTruncated, sort).toBe(false);
      }
    }
    // A date range far down the order is reached directly, not walked to.
    const older = await search(word, {
      limit: 5,
      sort: "updated_desc",
      updatedBefore: at(3_200).toISOString(),
    });
    expect(older.results.map((row) => row.title)).toEqual(
      newestFirst.filter((title) => Number.parseInt(title, 10) >= 3_200).slice(0, 5),
    );
  }, 60_000);
});
