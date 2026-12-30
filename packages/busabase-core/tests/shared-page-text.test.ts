import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithAnonymousContext } from "../src/context";
import { getDb } from "../src/db";
import { busabaseNodeShares } from "../src/db/schema";
import { disableNodeShare, expireElapsedNodeShares, setNodeShare } from "../src/logic/node-share";
import { readSharedPageText, SHARED_PAGE_MAX_CHARS } from "../src/logic/shared-page-text";
import { parseWorkspacePath } from "../src/node-skill-url";
import { busabaseRouter } from "../src/router";

/**
 * What an agent without an account is told a shared page says. The positive cases check it is the
 * page a visitor sees; the negative ones, that it is never more than that.
 */

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SITE = "https://busabase.test";
type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const read = (pathname: string, page = 1) => {
  const target = parseWorkspacePath(`/dashboard/local${pathname}`, new URLSearchParams());
  if (!target) throw new Error(`not a workspace page: ${pathname}`);
  // As the host does (`runAsAnonymousVisitor`): shares past their end date close before the read.
  return runWithAnonymousContext({}, async () => {
    await expireElapsedNodeShares();
    return readSharedPageText({ target, spaceUrl: `${SITE}/dashboard/local`, site: SITE, page });
  });
};

describe("shared page text: real router, PGLite and object storage", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  const ids: Record<string, string> = {};

  const createNode = async (
    nodeType: "folder" | "doc" | "html" | "whiteboard" | "form",
    slug: string,
    parentNodeId?: string,
  ) => {
    const change = await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [
        { kind: "create", nodeType, slug, name: slug, ...(parentNodeId ? { parentNodeId } : {}) },
      ],
    });
    ids[slug] = String(change.mergeSummary.mergedNodeIds[0]);
    return ids[slug];
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-shared-text-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-shared-text-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    const doc = await createNode("doc", "guide");
    await client.nodes.updateContent({
      nodeId: doc,
      content: { kind: "doc", body: "# Travel guide\n\nBring an umbrella." },
    });
    const html = await createNode("html", "poster");
    await client.nodes.updateContent({
      nodeId: html,
      content: {
        kind: "html",
        document: {
          version: 1,
          source: "<style>p{}</style><p>Open &amp; free</p><script>steal()</script>",
        },
      },
    });
    const folder = await createNode("folder", "handbook");
    await createNode("doc", "inside", folder);
    await createNode("whiteboard", "board");
    await createNode("doc", "secret-plan");

    const base = await client.bases.create({
      autoMerge: true,
      slug: "customers",
      name: "Customers",
      fields: [
        { slug: "name", name: "Name", type: "text", required: true },
        {
          slug: "status",
          name: "Status",
          type: "select",
          options: { choices: [{ id: "opt_signed", name: "Signed" }] },
        },
        { slug: "margin", name: "Margin", type: "text" },
      ],
    });
    if (!base.materialized) throw new Error("expected a materialized Base");
    ids.customers = base.nodeId;
    for (const fields of [
      { name: "North | Wind", status: "opt_signed", margin: "41%" },
      { name: "South", margin: "12%" },
    ]) {
      await client.bases.createChangeRequest({ baseId: base.id, fields, autoMerge: true });
    }
    const [view] = await client.bases.listViews({ baseId: base.id });
    ids.view = view.id;
    await client.views.changeRequest({
      autoMerge: true,
      operation: "update",
      viewId: view.id,
      config: { hiddenFieldSlugs: ["margin"], autoShowNewFields: true },
    });
    const list = await client.records.listPage({ baseId: base.id });
    ids.record = list.records.find((record) => record.headCommit.payload.name === "North | Wind")
      ?.id as string;

    for (const [type, file] of [
      ["skill", "SKILL.md"],
      ["drive", "README.md"],
    ] as const) {
      const tree = await client.fileTrees.create({
        type,
        autoMerge: true,
        slug: `team-${type}`,
        name: `Team ${type}`,
        files: [
          { path: file, content: `How to use this ${type}.\n` },
          { path: "notes/today.md", content: "Second file\n" },
        ],
      });
      if (!("node" in tree)) throw new Error("expected a materialized file tree");
      ids[`team-${type}`] = tree.node.id;
    }
    const notes = await client.fileTrees.readFile({
      type: "drive",
      nodeId: ids["team-drive"],
      filePath: "notes/today.md",
    });
    for (const slug of ["notes", "unread-notes"]) {
      const file = await client.files.create({
        autoMerge: true,
        slug,
        name: slug,
        assetId: notes.assetId,
      });
      if (!file.materialized) throw new Error("expected a materialized file");
      ids[slug] = file.node.id;
    }
    ids.asset = notes.assetId;
    await client.forms.create({
      nodeId: await createNode("form", "signup"),
      targetBaseId: base.id,
      name: "Sign up",
      bindings: [
        { inputName: "who", fieldSlug: "name", required: true },
        { inputName: "state", fieldSlug: "status", required: false },
      ],
    });

    for (const slug of [
      "guide",
      "poster",
      "handbook",
      "board",
      "customers",
      "team-skill",
      "team-drive",
      "notes",
      "signup",
    ]) {
      await setNodeShare(ids[slug], { scope: "public", capability: "read" });
    }
  }, 300_000);

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it("gives a document's own text, by id and by web name", async () => {
    expect(await read(`/doc/${ids.guide}`)).toEqual({
      title: "guide",
      body: "# Travel guide\n\nBring an umbrella.",
    });
    expect((await read("/doc/guide"))?.body).toContain("Bring an umbrella.");
  });

  it("gives an HTML page's words without its scripts and styles", async () => {
    expect((await read(`/html/${ids.poster}`))?.body).toBe("Open & free");
  });

  it("lists a folder with addresses that can be opened next", async () => {
    const folder = await read(`/folder/${ids.handbook}`);
    expect(folder?.body).toContain(`- inside (doc): ${SITE}/dashboard/local/doc/${ids.inside}`);
    expect(await read(`/doc/${ids.inside}`)).not.toBeNull();
  });

  it("lists a skill's and a drive's files and gives the one to read first", async () => {
    for (const type of ["skill", "drive"]) {
      const text = await read(`/${type}/${ids[`team-${type}`]}`);
      expect(text?.title).toBe(`Team ${type}`);
      expect(text?.body).toContain("- notes/today.md");
      expect(text?.body).toContain(`How to use this ${type}.`);
      expect(text?.body).not.toContain("Second file");
    }
  });

  it("gives a file's address, and its text once there is any", async () => {
    const address = `${SITE}/api/assets/${ids.asset}/raw`;
    expect((await read(`/file/${ids.notes}`))?.body).toContain(address);
    await client.assets.putText({ assetId: ids.asset, text: "Line one\nLine two" });
    expect((await read(`/file/${ids.notes}`))?.body).toContain("Line one\nLine two");
    // The same file under a node nobody shared.
    expect(await read(`/file/${ids["unread-notes"]}`)).toBeNull();
  });

  it("gives a form's questions once the form itself is open, never the answers", async () => {
    expect(await read(`/form/${ids.signup}`)).toBeNull();
    await client.forms.update({ nodeId: ids.signup, share: { isPublic: true } });
    // A visitor who has not signed in does not see these questions on the page either.
    expect((await read(`/form/${ids.signup}`))?.body).not.toContain("Name");
    await client.forms.update({
      nodeId: ids.signup,
      share: { isPublic: true, anonymousSubmit: true },
    });
    const text = await read(`/form/${ids.signup}`);
    expect(text?.body).toContain("- Name *");
    expect(text?.body).toContain("- Status (Signed)");
    expect(text?.body).not.toContain("North");
  });

  it("shows a table as its first view does: names for choices, no hidden column", async () => {
    const table = await read(`/base/${ids.customers}`);
    expect(table?.title).toBe("Customers");
    expect(table?.body).toContain("Records 1–2 of 2");
    expect(table?.body).toContain("| Name | Status | (record id) |");
    expect(table?.body).toContain(`| North \\| Wind | Signed | ${ids.record} |`);
    expect(table?.body).not.toContain("Margin");
    expect(table?.body).not.toContain("41%");
    expect((await read(`/base/${ids.customers}/${ids.view}`))?.body).toBe(table?.body);
    expect(await read(`/base/${ids.customers}/viwnosuchview`)).toBeNull();
  });

  it("gives one record, only at its own table's address", async () => {
    const record = await read(`/base/${ids.customers}/${ids.record}`);
    expect(record?.title).toBe("North | Wind");
    expect(record?.body).toContain("- Status: Signed");
    expect(await read(`/base/${ids.customers}/recnosuchrecord`)).toBeNull();
  });

  it("answers the same for private, missing and drawn pages", async () => {
    expect(await read(`/doc/${ids["secret-plan"]}`)).toBeNull();
    expect(await read("/doc/nodnosuchnode")).toBeNull();
    expect(await read(`/whiteboard/${ids.board}`)).toBeNull();
  });

  it("stops with the share: a password, an end date, or turning it off", async () => {
    const at = `/doc/${ids.guide}`;
    await setNodeShare(ids.guide, { scope: "public", password: "hunter2" });
    expect(await read(at)).toBeNull();
    await setNodeShare(ids.guide, { scope: "public", password: null });
    expect(await read(at)).not.toBeNull();

    const db = await getDb();
    await db
      .update(busabaseNodeShares)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(busabaseNodeShares.nodeId, ids.guide));
    expect(await read(at)).toBeNull();

    await setNodeShare(ids.guide, { scope: "public", expiresAt: null });
    expect(await read(at)).not.toBeNull();
    await disableNodeShare(ids.guide);
    expect(await read(at)).toBeNull();
  });

  it("cuts a very long page and says so", async () => {
    const long = await createNode("doc", "long");
    await client.nodes.updateContent({
      nodeId: long,
      content: { kind: "doc", body: "word ".repeat(20_000) },
    });
    await setNodeShare(long, { scope: "public" });
    const text = await read(`/doc/${long}`);
    expect(text?.body).toHaveLength(SHARED_PAGE_MAX_CHARS);
    expect(text?.more).toContain("start of a long page");
  });

  it("refuses to run with a member's authority", async () => {
    const target = parseWorkspacePath(`/dashboard/local/doc/${ids.guide}`, new URLSearchParams());
    if (!target) throw new Error("expected a target");
    await expect(
      readSharedPageText({ target, spaceUrl: SITE, site: SITE, page: 1 }),
    ).rejects.toThrow("anonymous visitor");
  });
});
