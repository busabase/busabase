import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCAL_SPACE_ID, runWithAnonymousContext, runWithBusabaseContext } from "../src/context";
import { getDb } from "../src/db";
import { busabaseNodeShares } from "../src/db/schema";
import { DEMO_BASES, DEMO_FOLDERS } from "../src/demo/dataset";
import {
  createForm,
  getFormByNodeId,
  listForms,
  updateForm,
} from "../src/domains/form/logic/form-ops";
import { busabaseForms } from "../src/domains/form/schema";
import { getPublicScopeOf } from "../src/logic/node-acl";
import { getNodeShare } from "../src/logic/node-share";
import { seedScenario } from "../src/logic/seed";
import { busabaseRouter } from "../src/router";

/**
 * A public Form over the API: `share.isPublic: true` must leave the Form
 * actually reachable (its node link published, like the dashboard switch), and
 * the response must carry the address a visitor opens — and only when that
 * address works.
 */
const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const ORIGIN = "https://busabase.example";
const withOrigin = <T>(fn: () => Promise<T>) => runWithBusabaseContext({ embedOrigin: ORIGIN }, fn);
const urlFor = (slug: string) => `${ORIGIN}/dashboard/${LOCAL_SPACE_ID}/form/${slug}`;

describe("Form public link + share.publicUrl", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
  let blogBaseId = "";
  const nodeIds: Record<string, string> = {};

  const makeForm = async (slug: string) => {
    await createForm({ nodeId: nodeIds[slug], targetBaseId: blogBaseId, name: slug });
    return nodeIds[slug];
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-form-link-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-form-link-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    await seedScenario({ folders: DEMO_FOLDERS, bases: DEMO_BASES });
    blogBaseId = (await client.bases.list({})).find((b) => b.slug === "blog")?.id ?? "";

    const slugs = [
      "pl-never-shared",
      "pl-private",
      "pl-revoked-read",
      "pl-live-read",
      "pl-no-origin",
      "pl-echo",
      "pl-name-only",
      "pl-node-origin",
      "pl-created-public",
      "pl-expired-read",
    ];
    await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: slugs.map((slug) => ({
        kind: "create" as const,
        nodeType: "form" as const,
        slug,
        name: slug,
      })),
    });
    const walk = (list: unknown[]) => {
      for (const raw of list) {
        const n = raw as { id: string; slug: string; type: string; children?: unknown[] };
        if (n.type === "form" && slugs.includes(n.slug)) nodeIds[n.slug] = n.id;
        if (n.children?.length) walk(n.children);
      }
    };
    walk((await client.nodes.list({})) as unknown[]);
    expect(Object.keys(nodeIds)).toHaveLength(slugs.length);
  }, 120_000);

  afterAll(async () => {
    process.chdir(originalCwd);
    await rm(dataDir, { force: true, recursive: true });
    await rm(storageDir, { force: true, recursive: true });
  });

  it("publishes a never-shared node's link and returns its public address", async () => {
    const nodeId = await makeForm("pl-never-shared");
    expect(await getNodeShare(nodeId)).toBeNull();

    const updated = await withOrigin(() =>
      updateForm(nodeId, { share: { isPublic: true, anonymousSubmit: true } }),
    );

    expect(updated.share.publicUrl).toBe(urlFor("pl-never-shared"));
    expect(await getNodeShare(nodeId)).toMatchObject({ scope: "public", capability: "submit" });
    expect(await getPublicScopeOf(nodeId)).toBe("submit");
    const read = await withOrigin(() => getFormByNodeId(nodeId));
    expect(read?.share.publicUrl).toBe(urlFor("pl-never-shared"));
    // An anonymous visitor really can load it now.
    await runWithAnonymousContext({}, async () => {
      expect(await client.forms.getByNode({ nodeId })).toMatchObject({ nodeId });
    });
  });

  it("returns no address while the form is private", async () => {
    const nodeId = await makeForm("pl-private");
    const read = await withOrigin(() => getFormByNodeId(nodeId));
    expect(read?.share.isPublic).toBe(false);
    expect(read?.share.publicUrl).toBeUndefined();
    expect(await getNodeShare(nodeId)).toBeNull();
  });

  it("re-enables a revoked link with its stored capability instead of widening it", async () => {
    const nodeId = await makeForm("pl-revoked-read");
    await client.nodes.share.set({ nodeId, scope: "public", capability: "read" });
    await client.nodes.share.set({ nodeId, scope: "none" });

    const updated = await withOrigin(() =>
      updateForm(nodeId, { share: { isPublic: true, anonymousSubmit: true } }),
    );

    expect(await getNodeShare(nodeId)).toMatchObject({ scope: "public", capability: "read" });
    expect(updated.share.publicUrl).toBe(urlFor("pl-revoked-read"));
  });

  it("leaves a live link alone", async () => {
    const nodeId = await makeForm("pl-live-read");
    const before = await client.nodes.share.set({
      nodeId,
      scope: "public",
      capability: "read",
      password: "letmein",
    });
    await updateForm(nodeId, { share: { isPublic: true, anonymousSubmit: true } });
    const after = await getNodeShare(nodeId);
    expect(after).toMatchObject({ scope: "public", capability: "read", hasPassword: true });
    expect(after?.updatedAt.toISOString()).toBe(before?.updatedAt);
  });

  it("does not re-publish a revoked link on an edit that does not ask for public", async () => {
    const nodeId = await makeForm("pl-name-only");
    await withOrigin(() =>
      updateForm(nodeId, { share: { isPublic: true, anonymousSubmit: true } }),
    );
    await client.nodes.share.set({ nodeId, scope: "none" });

    const renamed = await withOrigin(() => updateForm(nodeId, { name: "Renamed" }));

    expect(renamed.share.isPublic).toBe(true);
    expect(await getNodeShare(nodeId)).toMatchObject({ scope: "none" });
    // isPublic but unreachable → no address, rather than one that sends visitors to sign in.
    expect(renamed.share.publicUrl).toBeUndefined();
  });

  it("returns no address when the host configured no web origin", async () => {
    const nodeId = await makeForm("pl-no-origin");
    const updated = await updateForm(nodeId, { share: { isPublic: true, anonymousSubmit: true } });
    expect(await getPublicScopeOf(nodeId)).toBe("submit");
    expect(updated.share.publicUrl).toBeUndefined();
  });

  it("prefers the host's node web origin over the embed origin", async () => {
    const nodeId = await makeForm("pl-node-origin");
    const updated = await runWithBusabaseContext(
      { embedOrigin: "https://team.busabase.example", nodeWebOrigin: ORIGIN },
      () => updateForm(nodeId, { share: { isPublic: true, anonymousSubmit: true } }),
    );
    expect(updated.share.publicUrl).toBe(urlFor("pl-node-origin"));
  });

  it("does not return an expired public URL to authenticated reads", async () => {
    const nodeId = await makeForm("pl-expired-read");
    await withOrigin(() =>
      updateForm(nodeId, { share: { isPublic: true, anonymousSubmit: true } }),
    );
    const db = await getDb();
    await db
      .update(busabaseNodeShares)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(busabaseNodeShares.nodeId, nodeId));

    const listed = await withOrigin(() => listForms({ targetBaseId: blogBaseId }));
    const listedForm = listed.forms.find((form) => form.nodeId === nodeId);
    const read = await withOrigin(() => getFormByNodeId(nodeId));

    expect(listedForm?.share.publicUrl).toBeUndefined();
    expect(read?.share.publicUrl).toBeUndefined();
    expect(await getNodeShare(nodeId)).toMatchObject({ scope: "none" });
  });

  it("publishes the link when a form is created public", async () => {
    const nodeId = nodeIds["pl-created-public"];
    const created = await withOrigin(() =>
      createForm({
        nodeId,
        targetBaseId: blogBaseId,
        name: "Created public",
        share: { isPublic: true, anonymousSubmit: true },
      }),
    );
    expect(created.share.publicUrl).toBe(urlFor("pl-created-public"));
    expect(await getNodeShare(nodeId)).toMatchObject({ scope: "public", capability: "submit" });
  });

  it("never stores a publicUrl echoed back through the API input", async () => {
    const nodeId = await makeForm("pl-echo");
    const first = await withOrigin(() =>
      client.forms.update({ nodeId, share: { isPublic: true, anonymousSubmit: true } }),
    );
    expect(first.share.publicUrl).toBe(urlFor("pl-echo"));
    await withOrigin(() =>
      client.forms.update({
        nodeId,
        share: { ...first.share, publicUrl: "https://evil.example/x" } as typeof first.share,
      }),
    );
    const [row] = await (await getDb())
      .select({ share: busabaseForms.share })
      .from(busabaseForms)
      .where(eq(busabaseForms.nodeId, nodeId));
    expect(row?.share).not.toHaveProperty("publicUrl");
    const read = await withOrigin(() => client.forms.getByNode({ nodeId }));
    expect(read.share.publicUrl).toBe(urlFor("pl-echo"));
  });
});
