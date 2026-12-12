import { createHash } from "node:crypto";
/**
 * `nodes.searchByName` — the cheap, name/slug-only lookup backing the
 * dashboard quick-jump palette's `KnownNode` cache-miss path. Covers:
 *  - every built-in node type is findable by name, and by slug
 *  - exact-slug matches sort first
 *  - node-visibility ACL scoping (same pattern as node-acl.test.ts)
 *  - the demo-mode counterpart over the seeded in-memory dataset
 */
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { createRouterClient } from "@orpc/server";
import { storage } from "openlib/storage";
import { describe, expect, it } from "vitest";
import { LOCAL_SPACE_ID, runWithBusabaseContext } from "../src/context";
import { busabaseRouter } from "../src/router";
import { busabaseDemoRouter } from "../src/router-demo";
import { seedScenario } from "./helpers/seed-scenario";

const API = "http://busabase.test/api/v1";

type RawClient = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const asManager = <T>(actorId: string, fn: () => Promise<T>) =>
  runWithBusabaseContext({ spaceId: LOCAL_SPACE_ID, actorId, isSpaceManager: true }, fn);

const asMember = <T>(actorId: string, fn: () => Promise<T>, opts: { restricted?: boolean } = {}) =>
  runWithBusabaseContext(
    {
      spaceId: LOCAL_SPACE_ID,
      actorId,
      isSpaceManager: false,
      restrictedVisibility: opts.restricted ?? false,
    },
    fn,
  );

describe("nodes.searchByName", () => {
  it("finds every node type by name and by slug, scoped to the same node-visibility ACL as other node queries", async () => {
    await seedScenario("search-by-name-all-types");
    const raw: RawClient = createRouterClient(busabaseRouter);

    // "file" nodes are asset-backed — need a real uploaded+confirmed asset
    // before a `file` create operation is accepted (mirrors
    // search-asset-content.test.ts's recipe).
    const content = "roadmap file body";
    const hash = `sha256:${createHash("sha256").update(content).digest("hex")}`;
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const uploadReq = await raw.assets.createUploadUrl({
      fileName: "roadmap.txt",
      mimeType: "text/plain",
      sizeBytes,
      contentHash: hash,
    });
    await storage.uploadFileToKey(Buffer.from(content, "utf8"), uploadReq.storageKey, "text/plain");
    const confirmedAsset = await raw.assets.confirm({
      storageKey: uploadReq.storageKey,
      fileName: "roadmap.txt",
      mimeType: "text/plain",
      sizeBytes,
      contentHash: hash,
    });

    const cr = await raw.nodes.createChangeRequest({
      autoMerge: true,
      message: "Seed one of every node type",
      operations: [
        { kind: "create", nodeType: "folder", slug: "roadmap-folder", name: "Roadmap Folder" },
        { kind: "create", nodeType: "base", slug: "roadmap-base", name: "Roadmap Base" },
        { kind: "create", nodeType: "skill", slug: "roadmap-skill", name: "Roadmap Skill" },
        { kind: "create", nodeType: "drive", slug: "roadmap-drive", name: "Roadmap Drive" },
        { kind: "create", nodeType: "airapp", slug: "roadmap-app", name: "Roadmap App" },
        {
          kind: "create",
          nodeType: "file",
          slug: "roadmap-file",
          name: "Roadmap File",
          metadata: { assetId: confirmedAsset.assetId },
        },
        { kind: "create", nodeType: "doc", slug: "roadmap-doc", name: "Roadmap Doc" },
        {
          kind: "create",
          nodeType: "whiteboard",
          slug: "roadmap-whiteboard",
          name: "Roadmap Whiteboard",
        },
        {
          kind: "create",
          nodeType: "workflow",
          slug: "roadmap-workflow",
          name: "Roadmap Workflow",
        },
        { kind: "create", nodeType: "html", slug: "roadmap-html", name: "Roadmap HTML" },
        { kind: "create", nodeType: "folder", slug: "unrelated", name: "Completely Unrelated" },
      ],
    });
    expect(cr.status).toBe("merged");

    const byName = await raw.nodes.searchByName({ query: "Roadmap" });
    const foundTypes = new Set(byName.map((r) => r.type));
    expect(foundTypes).toEqual(
      new Set([
        "folder",
        "base",
        "skill",
        "drive",
        "airapp",
        "file",
        "doc",
        "whiteboard",
        "workflow",
        "html",
      ]),
    );
    expect(byName.some((r) => r.name === "Completely Unrelated")).toBe(false);
    // `path` mirrors the server's `/${type}/${slug}` route convention.
    const base = byName.find((r) => r.type === "base");
    expect(base?.path).toBe("/base/roadmap-base");
    expect(base?.slug).toBe("roadmap-base");

    // Slug-only match (name doesn't contain the query at all).
    const bySlug = await raw.nodes.searchByName({ query: "roadmap-skill" });
    expect(bySlug.some((r) => r.slug === "roadmap-skill")).toBe(true);

    // Case-insensitive.
    const lowerCase = await raw.nodes.searchByName({ query: "roadmap" });
    expect(lowerCase.length).toBe(byName.length);
  });

  // Regression coverage for the bug this closes: the Search dialog's Recent
  // tab (and the Home page's Recently Visited cards, and both side-panel
  // "Recent" lists) all fall back to `nodes.searchByName` on a cache miss —
  // if this endpoint dropped `icon`, every one of those surfaces would show a
  // node's custom icon in the Skills/Apps tabs and silently lose it the
  // instant the same node reached them through this path instead. Exercised
  // against the REAL database (a genuine `jsonb` column round trip), not a
  // mock, since the whole bug was a column that was already being SELECTed
  // but never reached the response shape.
  it("carries a node's custom icon through to the search-by-name result", async () => {
    await seedScenario("search-by-name-icon");
    const raw: RawClient = createRouterClient(busabaseRouter);

    const cr = await raw.nodes.createChangeRequest({
      autoMerge: true,
      message: "Seed a skill and an app",
      operations: [
        { kind: "create", nodeType: "skill", slug: "icon-skill", name: "Icon Skill" },
        { kind: "create", nodeType: "airapp", slug: "icon-app", name: "Icon App" },
      ],
    });
    expect(cr.status).toBe("merged");

    const [skillNode] = await raw.nodes.searchByName({ query: "Icon Skill" });
    const rename = await raw.nodes.createChangeRequest({
      autoMerge: true,
      message: "Give the skill a custom icon",
      operations: [
        { kind: "rename", nodeId: skillNode?.id ?? "", icon: { type: "emoji", value: "📊" } },
      ],
    });
    expect(rename.status).toBe("merged");

    const withIcon = await raw.nodes.searchByName({ query: "Icon Skill" });
    expect(withIcon[0]?.icon).toEqual({ type: "emoji", value: "📊" });

    const cleared = await raw.nodes.createChangeRequest({
      autoMerge: true,
      message: "Clear the skill icon",
      operations: [{ kind: "rename", nodeId: skillNode?.id ?? "", icon: null }],
    });
    expect(cleared.status).toBe("merged");

    const restored = await raw.nodes.searchByName({ query: "Icon Skill" });
    expect(restored[0]?.icon ?? null).toBeNull();

    // A node that never had a custom icon set must not silently inherit one —
    // this is the "no false positive" half of the same assertion.
    const withoutIcon = await raw.nodes.searchByName({ query: "Icon App" });
    expect(withoutIcon[0]?.icon ?? null).toBeNull();
  });

  it("ranks an exact slug match first, ahead of a merely-substring match", async () => {
    await seedScenario("search-by-name-exact-match-order");
    const raw: RawClient = createRouterClient(busabaseRouter);

    await raw.nodes.createChangeRequest({
      autoMerge: true,
      message: "Seed an exact + a partial match",
      operations: [
        { kind: "create", nodeType: "base", slug: "invoices", name: "Invoices" },
        {
          kind: "create",
          nodeType: "base",
          slug: "invoices-archive",
          name: "Invoices Archive",
        },
      ],
    });

    const results = await raw.nodes.searchByName({ query: "invoices" });
    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results[0]?.slug).toBe("invoices");
  });

  it("treats SQL LIKE wildcard characters as literal search text", async () => {
    await seedScenario("search-by-name-literal-wildcards");
    const raw: RawClient = createRouterClient(busabaseRouter);

    await raw.nodes.createChangeRequest({
      autoMerge: true,
      message: "Seed literal wildcard names",
      operations: [
        { kind: "create", nodeType: "base", slug: "percent-plan", name: "Budget 100% Plan" },
        { kind: "create", nodeType: "base", slug: "underscore-plan", name: "Budget_Q3 Plan" },
        { kind: "create", nodeType: "base", slug: "ordinary-plan", name: "Ordinary Plan" },
      ],
    });

    const percentResults = await raw.nodes.searchByName({ query: "%" });
    expect(percentResults.map((result) => result.slug)).toEqual(["percent-plan"]);

    const underscoreResults = await raw.nodes.searchByName({ query: "_" });
    expect(underscoreResults.map((result) => result.slug)).toEqual(["underscore-plan"]);
  });

  it("inNodeId keeps only that folder's subtree, however deep (folder mode's quick jump)", async () => {
    await seedScenario("search-by-name-in-node");
    const raw: RawClient = createRouterClient(busabaseRouter);

    await raw.nodes.createChangeRequest({
      autoMerge: true,
      message: "Two areas, one deep match inside the first",
      operations: [
        { kind: "create", ref: "kit", nodeType: "folder", slug: "sales-kit", name: "Sales Kit" },
        {
          kind: "create",
          ref: "product",
          parentNodeRef: "kit",
          nodeType: "folder",
          slug: "moonrouter",
          name: "MoonRouter",
        },
        {
          kind: "create",
          ref: "history",
          parentNodeRef: "product",
          nodeType: "folder",
          slug: "moonrouter-history",
          name: "History",
        },
        {
          kind: "create",
          parentNodeRef: "history",
          nodeType: "doc",
          slug: "price-list-r3",
          name: "Price list r3",
        },
        { kind: "create", ref: "crm", nodeType: "folder", slug: "crm", name: "CRM" },
        {
          kind: "create",
          parentNodeRef: "crm",
          nodeType: "doc",
          slug: "price-list-crm-copy",
          name: "Price list (CRM copy)",
        },
      ],
    });
    const kit = (await raw.nodes.searchByName({ query: "sales-kit" })).find(
      (node) => node.slug === "sales-kit",
    );
    expect(kit).toBeDefined();

    const everywhere = await raw.nodes.searchByName({ query: "Price list" });
    expect(everywhere.map((node) => node.slug).sort()).toEqual([
      "price-list-crm-copy",
      "price-list-r3",
    ]);

    const inKit = await raw.nodes.searchByName({ query: "Price list", inNodeId: kit?.id });
    expect(inKit.map((node) => node.slug)).toEqual(["price-list-r3"]);

    // The folder itself counts as inside its own scope.
    const self = await raw.nodes.searchByName({ query: "Sales", inNodeId: kit?.id });
    expect(self.map((node) => node.slug)).toEqual(["sales-kit"]);
  });

  it("hides a private node from a non-granted member, same as nodes.list", async () => {
    await seedScenario("search-by-name-acl-hide");
    const raw: RawClient = createRouterClient(busabaseRouter);

    const nodeId = await asManager("alice", async () => {
      const base = await raw.bases.create({
        name: "Payroll Base",
        slug: "payroll-base",
        autoMerge: true,
      });
      if ("status" in base) throw new Error("expected materialized base");
      await raw.nodes.updateVisibility({ nodeId: base.nodeId, visibility: "private" });
      return base.nodeId;
    });
    expect(nodeId).toBeTruthy();

    // Manager still finds it.
    await asManager("alice", async () => {
      const hits = await raw.nodes.searchByName({ query: "Payroll" });
      expect(hits.some((r) => r.slug === "payroll-base")).toBe(true);
    });

    // Non-granted member: hidden, same as it would be from `nodes.list`.
    await asMember("bob", async () => {
      const hits = await raw.nodes.searchByName({ query: "Payroll" });
      expect(hits.some((r) => r.slug === "payroll-base")).toBe(false);
    });

    // Grant bob read → now findable.
    await asManager("alice", () =>
      raw.nodes.principals.add({
        nodeId,
        principalType: "user",
        principalId: "bob",
        role: "read",
      }),
    );
    await asMember("bob", async () => {
      const hits = await raw.nodes.searchByName({ query: "Payroll" });
      expect(hits.some((r) => r.slug === "payroll-base")).toBe(true);
    });
  });

  it("a whitespace-only query returns no results without erroring", async () => {
    await seedScenario("search-by-name-blank-query");
    const raw: RawClient = createRouterClient(busabaseRouter);
    const results = await raw.nodes.searchByName({ query: "   " });
    expect(results).toEqual([]);
  });

  it("accepts ?limit= as a real GET query string, not just an in-process number", async () => {
    // `createRouterClient` above calls the procedure in-process with a real JS
    // number for `limit` — it never exercises the HTTP query-string decode path,
    // so it can't catch a schema that only works for in-process callers. `limit`
    // over HTTP arrives as the STRING "20"; a plain `z.number()` (rather than
    // `z.coerce.number()`) rejected every real `GET /nodes/search?limit=` call
    // with "expected number, received string".
    await seedScenario("search-by-name-limit-query-string");
    const raw: RawClient = createRouterClient(busabaseRouter);
    await raw.nodes.createChangeRequest({
      autoMerge: true,
      message: "Seed enough matches for --limit to matter",
      operations: [
        { kind: "create", nodeType: "base", slug: "quota-one", name: "Quota One" },
        { kind: "create", nodeType: "base", slug: "quota-two", name: "Quota Two" },
        { kind: "create", nodeType: "base", slug: "quota-three", name: "Quota Three" },
      ],
    });

    const handler = new OpenAPIHandler(busabaseRouter);
    const request = new Request(`${API}/nodes/search?query=Quota&limit=2`);
    const result = await handler.handle(request, { context: {} });
    if (!result.matched) throw new Error("no OpenAPI route matched GET /nodes/search");
    expect(result.response.status).toBe(200);
    const body = (await result.response.json()) as unknown[];
    expect(body).toHaveLength(2);
  });
});

describe("nodes.searchByName (demo mode)", () => {
  const demoClient = createRouterClient(busabaseDemoRouter);

  it("matches seeded nodes by name/slug, in-memory, exact-slug-first", async () => {
    const tree = await demoClient.nodes.list();
    // Grab a real seeded node's exact name so this test doesn't hardcode
    // fixture content that could drift.
    const flatten = (nodes: (typeof tree)[number][]): (typeof tree)[number][] =>
      nodes.flatMap((node) => [node, ...flatten(node.children)]);
    const sample = flatten(tree).find((node) => node.name.trim().length > 2);
    expect(sample).toBeDefined();
    const query = (sample as (typeof tree)[number]).name.slice(0, 3);

    const results = await demoClient.nodes.searchByName({ query });
    expect(results.length).toBeGreaterThan(0);
    expect(
      results.every(
        (r) =>
          r.name.toLowerCase().includes(query.toLowerCase()) ||
          r.slug.toLowerCase().includes(query.toLowerCase()),
      ),
    ).toBe(true);
  });

  it("inNodeId keeps only that node's subtree in demo mode too", async () => {
    const tree = await demoClient.nodes.list();
    const flatten = (nodes: (typeof tree)[number][]): (typeof tree)[number][] =>
      nodes.flatMap((node) => [node, ...flatten(node.children)]);
    const folder = tree.find((node) => node.children.length > 0);
    expect(folder).toBeDefined();
    const inside = new Set(flatten([folder as (typeof tree)[number]]).map((node) => node.id));
    const child = (folder as (typeof tree)[number]).children[0] as (typeof tree)[number];
    const query = child.name.slice(0, 2);

    const scoped = await demoClient.nodes.searchByName({
      query,
      limit: 50,
      inNodeId: (folder as (typeof tree)[number]).id,
    });
    expect(scoped.some((node) => node.id === child.id)).toBe(true);
    expect(scoped.every((node) => inside.has(node.id))).toBe(true);
  });

  it("empty query returns no results", async () => {
    const results = await demoClient.nodes.searchByName({ query: "" }).catch((error) => {
      // Contract-level `min(1)` may reject an empty string outright — either
      // outcome (a validation rejection, or a handled empty array) satisfies
      // "no results for a blank query."
      expect(error).toBeTruthy();
      return [] as unknown[];
    });
    expect(results).toEqual([]);
  });
});
