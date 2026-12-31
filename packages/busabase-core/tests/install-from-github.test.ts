import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient, ORPCError } from "@orpc/server";
import { BlobReader, BlobWriter, ZipWriter } from "@zip.js/zip.js";
import { PACKAGE_FORMAT } from "busabase-contract/domains/package/types";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type BusabaseCreationCounts,
  type BusabaseCreationLimit,
  runWithBusabaseContext,
} from "../src/context";
import { getDb } from "../src/db";
import { busabaseAuditEvents, busabaseChangeRequests, busabaseNodes } from "../src/db/schema";
import { busabaseRouter } from "../src/router";

/**
 * Server-side "Install from GitHub" (spec §15), end to end: a synthetic
 * GitHub-shaped zipball served by an intercepted `global.fetch`, a real PGLite DB
 * and local object storage, and the real `install.*` procedures called through an
 * oRPC router client.
 *
 * The zipball interception is the same pattern `apps/busabase/tests/package-roundtrip.test.ts`
 * proved: serving the exact URL `downloadGithubZip` builds means install runs its
 * TRUE code path (codeload URL → SSRF guard → zip → extract → read → plan →
 * five-pass apply), not a mock of it.
 */

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

/** GitHub zipballs nest everything under one `<repo>-<ref>/` directory; extractZip strips it. */
const zipFiles = async (files: Map<string, string>, archiveRoot: string): Promise<Buffer> => {
  const writer = new ZipWriter(new BlobWriter("application/zip"));
  for (const [relativePath, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    await writer.add(
      `${archiveRoot}/${relativePath}`,
      new BlobReader(new Blob([new TextEncoder().encode(content)])),
    );
  }
  const blob = await writer.close();
  return Buffer.from(await blob.arrayBuffer());
};

/** A small but structurally complete package: manifest + folder + doc + base + records. */
const buildPackageFiles = (packageName: string): Map<string, string> =>
  new Map<string, string>([
    [
      "busabase.json",
      JSON.stringify({
        format: PACKAGE_FORMAT,
        name: packageName,
        description: "A test package",
        version: "1.0.0",
        tags: ["test"],
      }),
    ],
    ["content/getting-started.md", "---\nname: Getting Started\n---\n\nRead me first.\n"],
    ["content/guides/_folder.json", JSON.stringify({ name: "Guides", position: 1 })],
    ["content/guides/faq.md", "---\nname: FAQ\n---\n\nFrequently asked questions.\n"],
    [
      "content/articles/base.json",
      JSON.stringify({
        name: "Articles",
        description: "Editorial pipeline",
        position: 2,
        fields: [
          { slug: "title", name: "Title", type: "text", required: true, position: 0, options: {} },
          {
            slug: "status",
            name: "Status",
            type: "select",
            required: false,
            position: 1,
            options: {
              choices: [
                { id: "choice_draft", name: "Draft", color: "gray" },
                { id: "choice_live", name: "Live", color: "green" },
              ],
            },
          },
        ],
        views: [],
      }),
    ],
    [
      "content/articles/records.ndjson",
      [
        JSON.stringify({ key: "rec_a", fields: { title: "First post", status: "Draft" } }),
        JSON.stringify({ key: "rec_b", fields: { title: "Second post", status: "Live" } }),
      ].join("\n"),
    ],
  ]);

/**
 * A package whose records carry a relation VALUE — the one shape that genuinely
 * cannot be installed review-first (a relation stores the ids of records that
 * only exist once they are merged). Used to pin `applicable`'s meaning below.
 */
const buildRelationPackageFiles = (packageName: string): Map<string, string> =>
  new Map<string, string>([
    [
      "busabase.json",
      JSON.stringify({ format: PACKAGE_FORMAT, name: packageName, description: "Relations" }),
    ],
    [
      "content/authors/base.json",
      JSON.stringify({
        name: "Authors",
        description: "",
        position: 0,
        fields: [
          { slug: "title", name: "Title", type: "text", required: true, position: 0, options: {} },
        ],
        views: [],
      }),
    ],
    [
      "content/authors/records.ndjson",
      JSON.stringify({ key: "rec_author", fields: { title: "Ada" } }),
    ],
    [
      "content/posts/base.json",
      JSON.stringify({
        name: "Posts",
        description: "",
        position: 1,
        fields: [
          { slug: "title", name: "Title", type: "text", required: true, position: 0, options: {} },
          {
            slug: "author",
            name: "Author",
            type: "relation",
            required: false,
            position: 1,
            options: { targetBaseSlug: "authors" },
          },
        ],
        views: [],
      }),
    ],
    [
      "content/posts/records.ndjson",
      JSON.stringify({ key: "rec_post", fields: { title: "Hello", author: ["rec_author"] } }),
    ],
  ]);

describe("install.fromGithub — server-side install (real PGLite + synthetic zipball)", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let zipball: Buffer = Buffer.alloc(0);
  let codeloadRequests = 0;
  const originalFetch = global.fetch;

  const inSpace = <T>(spaceId: string, fn: () => Promise<T>): Promise<T> =>
    runWithBusabaseContext({ spaceId }, fn);

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-install-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-install-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    // Boot PGLite (and run migrations) BEFORE swapping `global.fetch`. PGLite
    // loads its wasm/data through fetch, so a test-owned fetch installed first
    // would sit in the middle of database startup.
    await runWithBusabaseContext({ spaceId: "space_install_warmup" }, () => client.nodes.list());

    zipball = await zipFiles(buildPackageFiles("test-kb"), "acme-test-kb-main");
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      // Read the URL as a string and delegate untouched otherwise: constructing a
      // `Request` here would throw on the non-http URLs other machinery may fetch.
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (rawUrl.startsWith("https://codeload.github.com/")) {
        codeloadRequests++;
        return new Response(new Uint8Array(zipball), {
          status: 200,
          headers: { "content-type": "application/zip" },
        });
      }
      return originalFetch(input as RequestInfo, init);
    }) as typeof fetch;
  });

  afterAll(async () => {
    global.fetch = originalFetch;
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  // ── planFromGithub: a dry run that creates nothing ──────────────────────────
  it("planFromGithub reports the tree, per-base record counts, and creates nothing", async () => {
    const spaceId = "space_install_plan";
    const plan = await inSpace(spaceId, () =>
      client.install.planFromGithub({ repoUrl: "https://github.com/acme/test-kb" }),
    );

    expect(plan.package.name).toBe("test-kb");
    expect(plan.package.version).toBe("1.0.0");
    expect(plan.source).toMatchObject({ owner: "acme", repo: "test-kb" });
    expect(plan.targetFolderSlug).toBe("test-kb");
    expect(plan.counts).toMatchObject({ folders: 1, docs: 2, bases: 1, records: 2 });
    expect(plan.collisions).toEqual([]);
    expect(plan.applicable).toBe(true);
    // No relation VALUES, so a review-first install is fine.
    expect(plan.requiresAutoMerge).toBe(false);

    const articles = plan.nodes.find((node) => node.slug === "articles");
    expect(articles).toMatchObject({ type: "base", fieldCount: 2, recordCount: 2 });
    // `faq` is nested under `guides`, so the outline must carry the nesting.
    expect(plan.nodes.find((node) => node.slug === "faq")).toMatchObject({
      depth: 1,
      path: "guides/faq",
    });

    // Nothing was created.
    const nodes = await inSpace(spaceId, () => client.nodes.list());
    const roots = nodes.length === 1 && nodes[0].children ? nodes[0].children : nodes;
    expect(roots.map((node) => node.slug)).not.toContain("test-kb");
  });

  describe("the host's allowance includes the installation folder", () => {
    const inLimitedSpace = <T>(
      spaceId: string,
      check: (added: BusabaseCreationCounts) => Promise<void>,
      fn: () => Promise<T>,
    ) => {
      const creationLimit: BusabaseCreationLimit = {
        check,
        guard: async (added, write) => {
          await check(added);
          return write();
        },
      };
      return runWithBusabaseContext({ spaceId, isSpaceManager: true, creationLimit }, fn);
    };
    const nodeRows = async (spaceId: string) =>
      (await getDb())
        .select({ id: busabaseNodes.id })
        .from(busabaseNodes)
        .where(eq(busabaseNodes.spaceId, spaceId));
    const prepareSpace = async (spaceId: string, used: number, existingTarget = false) => {
      await inSpace(spaceId, () =>
        client.nodes.createChangeRequest({
          autoMerge: true,
          operations: Array.from({ length: used - 1 }, (_, index) => ({
            kind: "create" as const,
            nodeType: "folder" as const,
            slug: existingTarget && index === 0 ? "existing-target" : `fixture-${index}`,
            name: `Fixture ${index}`,
          })),
        }),
      );
      // The workspace root is itself a node and consumes one slot.
      expect(await nodeRows(spaceId)).toHaveLength(used);
    };
    const quota = (spaceId: string) =>
      vi.fn(async (added: BusabaseCreationCounts) => {
        const used = (await nodeRows(spaceId)).length;
        if (used + (added.nodes ?? 0) > 20) {
          throw new ORPCError("FORBIDDEN", {
            data: {
              code: "USAGE_LIMIT_EXCEEDED",
              label: "Nodes",
              used,
              limit: 20,
              adding: added.nodes,
            },
          });
        }
      });

    it.each([
      ["new independent folder", { newFolder: {} }],
      ["named folder that does not exist", { intoFolder: "new-target" }],
    ])(
      "refuses a %s before creating anything when only its contents would fit",
      async (name, target) => {
        const spaceId = `space_install_quota_refused_${name.replaceAll(" ", "_")}`;
        await prepareSpace(spaceId, 16);
        const check = quota(spaceId);
        const db = await getDb();
        const requestsBefore = await db
          .select({ id: busabaseChangeRequests.id })
          .from(busabaseChangeRequests);
        const nodesBefore = await nodeRows(spaceId);
        const input = { repoUrl: "https://github.com/acme/test-kb", ...target };

        // Four nodes are inside the package; its new container is a fifth. Before
        // this fix the preview passed and apply stopped after writing part of it.
        for (const run of [
          () => client.install.planFromGithub(input),
          () => client.install.fromGithub(input),
        ]) {
          await expect(inLimitedSpace(spaceId, check, run)).rejects.toMatchObject({
            data: { code: "USAGE_LIMIT_EXCEEDED", used: 16, limit: 20, adding: 5 },
          });
        }
        expect(check).toHaveBeenCalledTimes(2);
        expect(await nodeRows(spaceId)).toEqual(nodesBefore);
        expect(
          await db.select({ id: busabaseChangeRequests.id }).from(busabaseChangeRequests),
        ).toEqual(requestsBefore);
      },
    );

    it.each([
      ["new", false, 15, 5],
      ["existing", true, 16, 4],
    ])(
      "allows the whole install to land exactly on the limit with a %s folder",
      async (name, existingTarget, used, adding) => {
        const spaceId = `space_install_quota_exact_${name}`;
        await prepareSpace(spaceId, used, existingTarget);
        const check = quota(spaceId);
        const input = {
          repoUrl: "https://github.com/acme/test-kb",
          ...(existingTarget ? { intoFolder: "existing-target" } : { newFolder: {} }),
        };

        await inLimitedSpace(spaceId, check, () => client.install.planFromGithub(input));
        expect(check).toHaveBeenLastCalledWith({ nodes: adding, records: 2 });
        expect(await nodeRows(spaceId)).toHaveLength(used);

        const result = await inLimitedSpace(spaceId, check, () => client.install.fromGithub(input));
        expect(result.created.folders).toBe(existingTarget ? 1 : 2);
        expect(result.created.docs).toBe(2);
        expect(result.created.bases).toBe(1);
        expect(result.created.records).toBe(2);
        expect(await nodeRows(spaceId)).toHaveLength(20);
      },
    );
  });

  // ── fromGithubStream: the same install, but it speaks while it works ────────
  it("allocates one preview identity and installs Unicode names into independent folders", async () => {
    const spaceId = "space_install_unicode";
    const names = [
      "Kelvin企业邮箱工作台",
      "チームの受信箱",
      "팀 받은편지함",
      "صندوق بريد الفريق",
      "Командная почта",
      "Café e\u0301 📬",
    ];
    const slugs = new Set<string>();
    for (const name of names) {
      const plan = await inSpace(spaceId, () =>
        client.install.planFromGithub({
          repoUrl: "https://github.com/acme/test-kb",
          newFolder: {},
        }),
      );
      expect(plan.newFolder?.slug).toMatch(/^f-[a-f0-9-]{36}$/);
      expect(slugs.has(plan.targetFolderSlug)).toBe(false);
      slugs.add(plan.targetFolderSlug);
      const replanned = await inSpace(spaceId, () =>
        client.install.planFromGithub({
          repoUrl: "https://github.com/acme/test-kb",
          newFolder: { slug: plan.targetFolderSlug, name },
        }),
      );
      expect(replanned.newFolder).toEqual({ slug: plan.targetFolderSlug, name });
      const result = await inSpace(spaceId, () =>
        client.install.fromGithub({
          repoUrl: "https://github.com/acme/test-kb",
          newFolder: { slug: plan.targetFolderSlug, name },
        }),
      );
      expect(result.targetFolderName).toBe(name);
      expect(result.targetFolderSlug).toBe(plan.targetFolderSlug);
      const installed = await inSpace(spaceId, () =>
        client.nodes.get({ nodeId: result.targetFolderNodeId, type: "folder" }),
      );
      expect(installed.node.name).toBe(name);
      expect(installed.node.slug).toBe(plan.targetFolderSlug);
    }
  });

  it("rejects invalid or ambiguous targets before downloading or creating anything", async () => {
    const spaceId = "space_install_invalid_target";
    const before = codeloadRequests;
    for (const input of [
      { intoFolder: "Kelvin企业邮箱工作台" },
      { newFolder: { slug: "Uppercase" } },
      { newFolder: { name: "  " } },
      { newFolder: {}, intoFolder: "existing" },
    ]) {
      await expect(
        inSpace(spaceId, () =>
          client.install.fromGithub({ repoUrl: "https://github.com/acme/test-kb", ...input }),
        ),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(codeloadRequests).toBe(before);
    const nodes = await inSpace(spaceId, () => client.nodes.list());
    expect(nodes.flatMap((node) => node.children ?? [])).toEqual([]);
  });

  it("never reuses an existing folder in the independent installation flow", async () => {
    const spaceId = "space_install_new_target_conflict";
    const original = await inSpace(spaceId, () =>
      client.install.fromGithub({
        repoUrl: "https://github.com/acme/test-kb",
        newFolder: { slug: "f-owned", name: "Original" },
      }),
    );
    await expect(
      inSpace(spaceId, () =>
        client.install.fromGithub({
          repoUrl: "https://github.com/acme/test-kb",
          newFolder: { slug: "f-owned", name: "Must not rename or reuse" },
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const folder = await inSpace(spaceId, () =>
      client.nodes.get({ nodeId: original.targetFolderNodeId, type: "folder" }),
    );
    expect(folder.node.name).toBe("Original");
    expect(folder.node.slug).toBe("f-owned");
  });

  //
  // The bug this route exists for: `fromGithub` does the whole install inside one
  // silent request, and a proxy in front of the app closes a connection that has
  // carried no bytes for minutes. The install keeps running server-side, so the
  // user is told it failed while it actually succeeded — and their retry then
  // collides with what the "failed" attempt created.
  it("fromGithubStream reports progress BEFORE the result, then the same result", async () => {
    const spaceId = "space_install_stream";
    const seen: { kind: string; message?: string }[] = [];
    let result: Awaited<ReturnType<Client["install"]["fromGithub"]>> | null = null;

    // Iterate INSIDE the space context, not just obtain the generator there. A
    // generator body does not run until the first `next()`, so draining it
    // outside would run the whole install with no ambient space — which is
    // exactly what a real request does NOT do (the handler and its iteration
    // share one request scope).
    await inSpace(spaceId, async () => {
      const events = await client.install.fromGithubStream({
        repoUrl: "https://github.com/acme/test-kb",
        intoFolder: "streamed-kb",
        autoMerge: true,
      });
      for await (const event of events) {
        seen.push({
          kind: event.kind,
          ...(event.kind === "progress" ? { message: event.message } : {}),
        });
        if (event.kind === "done") result = event.result;
      }
    });

    // Order is the whole point: progress has to arrive while the work is still
    // happening. A stream that yielded everything at the end would satisfy a
    // "did we get progress" assertion and still time out at the gateway.
    const kinds = seen.map((event) => event.kind);
    expect(kinds.at(-1)).toBe("done");
    expect(kinds.slice(0, -1).every((kind) => kind === "progress")).toBe(true);
    expect(kinds.filter((kind) => kind === "progress").length).toBeGreaterThan(1);

    // The first one is emitted before the zipball fetch — the longest step, and
    // the one `applyInstall` cannot report on because it runs before apply.
    expect(seen[0]?.message).toMatch(/GitHub/i);

    // Everybody in the space can see where all this came from.
    const recorded = await (await getDb())
      .selectDistinct({ action: busabaseAuditEvents.action })
      .from(busabaseAuditEvents)
      .where(eq(busabaseAuditEvents.spaceId, spaceId));
    expect(recorded.map(({ action }) => action)).toEqual(
      expect.arrayContaining([
        "change_request.created",
        "change_request.reviewed",
        "change_request.merged",
      ]),
    );

    // Same outcome as the non-streaming route.
    expect(result?.targetFolderSlug).toBe("streamed-kb");
    expect(result?.created.docs).toBe(2);
    expect(result?.created.bases).toBe(1);
    expect(result?.created.records).toBe(2);

    const nodes = await inSpace(spaceId, () => client.nodes.list());
    const roots = nodes.length === 1 && nodes[0].children ? nodes[0].children : nodes;
    expect(roots.map((node) => node.slug)).toContain("streamed-kb");
  });

  it("fromGithubStream surfaces a refusal as a thrown error, not a silent stream", async () => {
    const spaceId = "space_install_stream_conflict";
    // Same folder twice: the second is a slug collision, which the plan refuses
    // before creating anything. A stream that ended quietly here would look
    // exactly like success to a caller that only watches for `done`.
    await inSpace(spaceId, async () => {
      const first = await client.install.fromGithubStream({
        repoUrl: "https://github.com/acme/test-kb",
        intoFolder: "collide-kb",
        autoMerge: true,
      });
      for await (const _event of first) {
        // drain
      }
    });

    await expect(
      inSpace(spaceId, async () => {
        const again = await client.install.fromGithubStream({
          repoUrl: "https://github.com/acme/test-kb",
          intoFolder: "collide-kb",
          autoMerge: true,
        });
        for await (const _event of again) {
          // drain — the throw happens here, mid-iteration
        }
      }),
    ).rejects.toThrow();
  });

  // ── fromGithub: the content really materializes ─────────────────────────────
  it("fromGithub materializes the folder, docs, base and records in the DB", async () => {
    const spaceId = "space_install_apply";
    const result = await inSpace(spaceId, () =>
      client.install.fromGithub({
        repoUrl: "https://github.com/acme/test-kb",
        autoMerge: true,
      }),
    );

    expect(result.targetFolderSlug).toBe("test-kb");
    expect(result.targetFolderNodeId).toBeTruthy();
    expect(result.created.folders).toBe(2); // the target folder + `guides`
    expect(result.created.docs).toBe(2);
    expect(result.created.bases).toBe(1);
    expect(result.created.records).toBe(2);
    expect(result.pendingChangeRequests).toBe(0);

    // Node tree.
    const nodes = await inSpace(spaceId, () => client.nodes.list());
    const roots = nodes.length === 1 && nodes[0].children ? nodes[0].children : nodes;
    const installed = roots.find((node) => node.slug === "test-kb");
    expect(installed?.type).toBe("folder");
    expect(installed?.children?.map((node) => node.slug).sort()).toEqual([
      "articles",
      "getting-started",
      "guides",
    ]);

    // Doc bodies.
    const gettingStarted = installed?.children?.find((node) => node.slug === "getting-started");
    const doc = await inSpace(spaceId, () =>
      client.nodes.get({ nodeId: gettingStarted?.id ?? "", type: "doc" }),
    );
    expect(doc.body).toContain("Read me first.");

    // Base schema + records.
    const bases = await inSpace(spaceId, () => client.bases.list({}));
    const articles = bases.find((base) => base.slug === "articles");
    expect(articles).toBeTruthy();
    expect(articles?.fields.map((field) => field.slug).sort()).toEqual(["status", "title"]);

    const { records } = await inSpace(spaceId, () =>
      client.records.list({ baseId: articles?.id ?? "" }),
    );
    const titles = records
      .map((record) => record.headCommit?.payload?.title)
      .filter(Boolean)
      .sort();
    expect(titles).toEqual(["First post", "Second post"]);
    // Select values survive the round trip through the package format.
    expect(records.map((record) => record.headCommit?.payload?.status).sort()).toEqual([
      "Draft",
      "Live",
    ]);
  });

  // ── content: permission-aware by default, reviewable on request ─────────────
  it("with autoMerge: false, records land as change requests instead of live rows", async () => {
    const spaceId = "space_install_review";
    const result = await inSpace(spaceId, () =>
      client.install.fromGithub({
        repoUrl: "https://github.com/acme/test-kb",
        // Explicit — this is now the only way to ask for review. Omitting it is
        // the permission-aware default, covered by the test below.
        autoMerge: false,
      }),
    );

    // Structure is always materialized (a pending Base has no id to attach a
    // record to); content is proposed.
    expect(result.created.bases).toBe(1);
    expect(result.created.records).toBe(0);
    expect(result.pendingChangeRequests).toBeGreaterThan(0);

    const bases = await inSpace(spaceId, () => client.bases.list({}));
    const articles = bases.find((base) => base.slug === "articles");
    const { records } = await inSpace(spaceId, () =>
      client.records.list({ baseId: articles?.id ?? "" }),
    );
    expect(records).toHaveLength(0);
  });

  it("by default, records go live — installing is already the trust decision", async () => {
    const spaceId = "space_install_default";
    const result = await inSpace(spaceId, () =>
      client.install.fromGithub({ repoUrl: "https://github.com/acme/test-kb" }),
    );

    expect(result.created.bases).toBe(1);
    expect(result.created.records).toBeGreaterThan(0);
    expect(result.pendingChangeRequests).toBe(0);

    const bases = await inSpace(spaceId, () => client.bases.list({}));
    const articles = bases.find((base) => base.slug === "articles");
    const { records } = await inSpace(spaceId, () =>
      client.records.list({ baseId: articles?.id ?? "" }),
    );
    expect(records.length).toBeGreaterThan(0);
  });

  // ── collisions ──────────────────────────────────────────────────────────────
  it("refuses a second install into the same space, and reports the colliding slugs", async () => {
    const spaceId = "space_install_collision";
    await inSpace(spaceId, () =>
      client.install.fromGithub({
        repoUrl: "https://github.com/acme/test-kb",
        autoMerge: true,
      }),
    );

    const plan = await inSpace(spaceId, () =>
      client.install.planFromGithub({ repoUrl: "https://github.com/acme/test-kb" }),
    );
    expect(plan.applicable).toBe(false);
    // Base slugs are unique per SPACE, so `articles` collides regardless of folder.
    // The reason travels structurally (no CLI-worded `blockedReason` in the VO —
    // a dialog with checkboxes can't render "re-run with --rename").
    expect(plan.collisions.map((collision) => collision.slug)).toContain("articles");
    expect(plan.collisions.every((collision) => collision.renamedTo === undefined)).toBe(true);

    await expect(
      inSpace(spaceId, () =>
        client.install.fromGithub({
          repoUrl: "https://github.com/acme/test-kb",
          autoMerge: true,
        }),
      ),
    ).rejects.toThrow(/collide/i);
  });

  // ── security: the install gate is workspace `write` ─────────────────────────
  //
  // Installing performs nothing a writer cannot already do by hand, so a member
  // (`write`) may install; a read-only member, or a write role held through a
  // credential capped below `write`, may not — not even the dry run, which
  // fetches a caller-named repo and reports what already exists in the space.
  const asMember = {
    spaceId: "space_install_member",
    isSpaceManager: false,
    permissionLevel: "write",
  } as const;
  const asReadOnly = {
    spaceId: "space_install_rbac",
    isSpaceManager: false,
    permissionLevel: "read",
  } as const;

  it("lets a member with write permission install, not just an owner/admin", async () => {
    const plan = await runWithBusabaseContext(asMember, () =>
      client.install.planFromGithub({ repoUrl: "https://github.com/acme/test-kb" }),
    );
    expect(plan.applicable).toBe(true);
    const result = await runWithBusabaseContext(asMember, () =>
      client.install.fromGithub({ repoUrl: "https://github.com/acme/test-kb" }),
    );
    expect(result.targetFolderNodeId).toBeTruthy();
    expect(result.pendingChangeRequests).toBe(0);
  });

  it("FORBIDS a read-only member from installing", async () => {
    await expect(
      runWithBusabaseContext(asReadOnly, () =>
        client.install.fromGithub({
          repoUrl: "https://github.com/acme/test-kb",
          autoMerge: true,
        }),
      ),
    ).rejects.toThrow(/needs edit permission/i);
  });

  it("FORBIDS a read-only member from even dry-running an install", async () => {
    await expect(
      runWithBusabaseContext(asReadOnly, () =>
        client.install.planFromGithub({ repoUrl: "https://github.com/acme/test-kb" }),
      ),
    ).rejects.toThrow(/needs edit permission/i);
  });

  it("FORBIDS a member whose credential is capped below write", async () => {
    await expect(
      runWithBusabaseContext({ ...asMember, credentialPermissionCeiling: "changeRequest" }, () =>
        client.install.planFromGithub({ repoUrl: "https://github.com/acme/test-kb" }),
      ),
    ).rejects.toThrow(/needs edit permission/i);
  });

  it("does not fetch anything when the caller cannot write", async () => {
    const before = codeloadRequests;
    await expect(
      runWithBusabaseContext(asReadOnly, () =>
        client.install.planFromGithub({ repoUrl: "https://github.com/acme/test-kb" }),
      ),
    ).rejects.toThrow();
    expect(codeloadRequests).toBe(before);
  });

  // ── `applicable` answers "with THESE options", not "is this package ok" ─────
  //
  // Regression: the plan used to hardcode `autoMerge: false`, so a package whose
  // records carry relation values always came back `applicable: false` — the
  // exact packages auto-merge exists to install. A client gating its submit
  // button on that flag would have made them permanently uninstallable.
  it("reports a relation-values package as applicable unless review is forced", async () => {
    const previous = zipball;
    zipball = await zipFiles(buildRelationPackageFiles("rel-kb"), "acme-rel-kb-main");
    try {
      const spaceId = "space_install_applicable";
      const forcedReview = await inSpace(spaceId, () =>
        client.install.planFromGithub({
          repoUrl: "https://github.com/acme/rel-kb",
          autoMerge: false,
        }),
      );
      const byDefault = await inSpace(spaceId, () =>
        client.install.planFromGithub({ repoUrl: "https://github.com/acme/rel-kb" }),
      );
      const withAutoMerge = await inSpace(spaceId, () =>
        client.install.planFromGithub({
          repoUrl: "https://github.com/acme/rel-kb",
          autoMerge: true,
        }),
      );

      // Same package, same collisions (none) — only the asked-for options differ.
      // `requiresAutoMerge` is a property of the PACKAGE and never moves; what
      // moves is whether this caller's install would satisfy it.
      expect(forcedReview.requiresAutoMerge).toBe(true);
      expect(byDefault.requiresAutoMerge).toBe(true);
      expect(withAutoMerge.requiresAutoMerge).toBe(true);
      expect(forcedReview.applicable).toBe(false);
      // The plan now answers for what this caller would ACTUALLY get, so the
      // no-flag preview matches the no-flag install rather than assuming review.
      expect(byDefault.applicable).toBe(true);
      expect(withAutoMerge.applicable).toBe(true);
    } finally {
      zipball = previous;
    }
  });

  // ── security: SSRF / host allowlist ─────────────────────────────────────────
  //
  // These fail if the allowlist or `checkUrlIsSafeToFetch` is removed. Each
  // asserts the refusal happens BEFORE any network I/O, which is the whole point
  // of a guard: a check that runs after the request has already left is not one.
  it.each([
    ["a non-GitHub host", "https://evil.example.com/acme/test-kb"],
    ["a host that merely contains github.com", "https://evil.example/github.com/acme/test-kb"],
    ["an internal address", "http://169.254.169.254/latest/meta-data"],
    ["localhost", "http://localhost:8080/acme/test-kb"],
    ["a non-http scheme", "file:///etc/passwd"],
  ])("refuses %s before any fetch", async (_label, repoUrl) => {
    const before = codeloadRequests;
    await expect(
      inSpace("space_install_ssrf", () => client.install.planFromGithub({ repoUrl })),
    ).rejects.toThrow();
    expect(codeloadRequests).toBe(before);
  });

  it("refuses a non-GitHub host on the write path too", async () => {
    const before = codeloadRequests;
    await expect(
      inSpace("space_install_ssrf", () =>
        client.install.fromGithub({
          repoUrl: "https://evil.example.com/acme/test-kb",
          autoMerge: true,
        }),
      ),
    ).rejects.toThrow();
    expect(codeloadRequests).toBe(before);
  });
});
