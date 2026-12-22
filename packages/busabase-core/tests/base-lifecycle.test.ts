import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithAnonymousContext, runWithBusabaseContext } from "../src/context";
import { DEMO_BASES, DEMO_FOLDERS } from "../src/demo/dataset";
import { setNodeShare } from "../src/logic/node-share";
import { seedScenario } from "../src/logic/store";
import { busabaseRouter } from "../src/router";

/**
 * Base-domain DB lifecycle: the CRUD paths that mutate canonical tables —
 * creating Bases (tables) and fields (columns), the View change-request →
 * review → merge loop, record deletion, and the field-text projection lookup.
 *
 * These are the operations that must stay rock-solid for the database to be
 * trustworthy; they were previously exercised only indirectly. Each test runs
 * against a real PGLite database seeded from the apps/busabase migrations, so
 * the assertions cover the actual SQL writes, not mocks.
 */

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

describe("Base-domain DB lifecycle — oRPC", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let blogBaseId = "";

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-lifecycle-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-lifecycle-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    await seedScenario({ folders: DEMO_FOLDERS, bases: DEMO_BASES });
    const bases = await client.bases.list({});
    blogBaseId = bases.find((base) => base.slug === "blog")?.id ?? "";
    expect(blogBaseId).not.toBe("");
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

  const approveAndMerge = async (changeRequestId: string) => {
    await client.changeRequests.review({
      changeRequestIds: [changeRequestId],
      verdict: "approved",
    });
    const [result] = (await client.changeRequests.merge({ changeRequestIds: [changeRequestId] }))
      .results;
    if (!result?.ok)
      throw Object.assign(new Error(result?.error ?? "Change request merge returned no result"), {
        code: result?.code,
        data: result?.data,
      });
    return result;
  };

  const createRecord = async (fields: Record<string, unknown>) => {
    const cr = await client.bases.createChangeRequest({
      baseId: blogBaseId,
      fields,
      message: "Create",
      submittedBy: "agent",
      autoMerge: false,
    });
    const merged = await approveAndMerge(cr.id);
    if (!merged.record) {
      throw new Error("expected a created record");
    }
    return merged.record.id;
  };

  describe("record layouts", () => {
    const createLayoutBase = async (slug: string) => {
      const base = await client.bases.create({
        slug,
        name: "Customers",
        fields: [
          { slug: "title", name: "Title", type: "text" },
          { slug: "stage", name: "Stage", type: "text" },
          { slug: "notes", name: "Notes", type: "longtext" },
        ],
        autoMerge: true,
      });
      if (!base.materialized) throw new Error("Expected materialized Base");
      return base;
    };

    it("resolves slugs once and reviews, archives and restores a layout by stable ID", async () => {
      const base = await createLayoutBase("layout-lifecycle");
      const baseId = base.id;
      const list = () => client.bases.listRecordLayouts({ baseId });
      expect(await list()).toEqual([]);
      const pending = await runWithBusabaseContext(
        { actorId: "designer", isSpaceManager: false, permissionLevel: "changeRequest" },
        () =>
          client.bases.createRecordLayoutChangeRequest({
            baseId,
            name: "Sales",
            config: {
              pinnedFieldIds: ["stage"],
              sections: [{ fieldIds: ["notes"], title: "History" }],
            },
            autoMerge: true,
          }),
      );
      expect(pending.materialized).toBe(false);
      expect(await list()).toEqual([]);
      await approveAndMerge(pending.id);
      const [layout] = await list();
      expect(layout?.config).toEqual({
        pinnedFieldIds: [base.fields[1]?.id],
        hideEmptyFields: false,
        sections: [{ fieldIds: [base.fields[2]?.id], title: "History", collapsed: false }],
      });
      if (!layout) throw new Error("Expected merged layout");
      const target = { baseId, layoutId: layout.id };
      const stale = await client.bases.updateRecordLayoutChangeRequest({
        ...target,
        name: "Old",
        autoMerge: false,
      });
      if (stale.materialized) throw new Error("Expected a pending proposal");
      expect(stale.primaryOperation?.baseFields).toMatchObject({
        name: "Sales",
        config: layout.config,
      });
      expect(
        await client.bases.updateRecordLayoutChangeRequest({ ...target, name: "New" }),
      ).toMatchObject({ materialized: true, id: layout.id, name: "New" });
      await expect(approveAndMerge(stale.id)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await client.changeRequests.get({ changeRequestId: stale.id })).toMatchObject({
        status: "conflict",
        mergeSummary: { conflict: { reason: "record_layout_changed", layoutId: layout.id } },
      });
      expect(await client.bases.getRecordLayout(target)).toMatchObject({ name: "New" });
      expect(await client.bases.getRecordLayout({ ...target, baseId: blogBaseId })).toBeNull();
      expect(await client.bases.deleteRecordLayoutChangeRequest(target)).toMatchObject({
        materialized: true,
        status: "archived",
      });
      expect(await client.bases.getRecordLayout(target)).toBeNull();
      expect(await client.bases.listRecordLayouts({ baseId, status: "archived" })).toHaveLength(1);
      expect(await client.bases.restoreRecordLayoutChangeRequest(target)).toMatchObject({
        materialized: true,
        id: layout.id,
        status: "active",
      });
    });

    it("reviews a rename after a pinned field is deleted without rebinding its slug", async () => {
      const base = await createLayoutBase("layout-rename");
      const baseId = base.id;
      const stage = base.fields[1];
      if (!stage) throw new Error("Expected stage field");
      const layout = await client.bases.createRecordLayoutChangeRequest({
        baseId,
        name: "Sales",
        config: {
          pinnedFieldIds: ["stage"],
          hideEmptyFields: false,
          sections: [{ title: "History", fieldIds: ["notes"], collapsed: true }],
        },
      });
      if (!layout.materialized) throw new Error("Expected a merged layout");
      const target = { baseId, layoutId: layout.id };
      const explicit = await client.bases.updateRecordLayoutChangeRequest({
        ...target,
        config: layout.config,
        autoMerge: false,
      });
      await client.bases.fieldChangeRequest({ baseId, operation: "delete", fieldId: stage.id });
      await client.bases.fieldChangeRequest({
        baseId,
        operation: "create",
        slug: "stage",
        name: "Replacement",
        type: "text",
      });
      await expect(approveAndMerge(explicit.id)).rejects.toMatchObject({ code: "CONFLICT" });

      const rename = await client.bases.updateRecordLayoutChangeRequest({
        ...target,
        name: "Follow-up",
        autoMerge: false,
      });
      if (rename.materialized) throw new Error("Expected a pending rename");
      const config = { ...layout.config, pinnedFieldIds: [] };
      expect(rename.primaryOperation?.baseFields).toMatchObject({ config: layout.config });
      expect(rename.primaryOperation?.headCommit.payload.config).toEqual(config);
      await approveAndMerge(rename.id);
      expect(await client.bases.getRecordLayout(target)).toMatchObject({
        name: "Follow-up",
        config,
      });
    });

    it("restores an archived layout after its section field disappears and a pin becomes long text", async () => {
      const base = await createLayoutBase("layout-restore");
      const baseId = base.id;
      const [, stage, notes] = base.fields;
      if (!stage || !notes) throw new Error("Expected stage and notes fields");
      const layout = await client.bases.createRecordLayoutChangeRequest({
        baseId,
        name: "Sales",
        config: {
          pinnedFieldIds: ["stage"],
          sections: [{ title: "History", fieldIds: ["notes"] }],
        },
      });
      const target = { baseId, layoutId: layout.id };
      await client.bases.deleteRecordLayoutChangeRequest(target);
      await client.bases.fieldChangeRequest({ baseId, operation: "delete", fieldId: notes.id });
      await client.bases.fieldChangeRequest({
        baseId,
        operation: "convert",
        fieldId: stage.id,
        newType: "longtext",
      });
      const restored = await client.bases.restoreRecordLayoutChangeRequest(target);
      expect(restored).toMatchObject({
        materialized: true,
        status: "active",
        config: {
          pinnedFieldIds: [],
          sections: [{ title: "", collapsed: false, fieldIds: [stage.id] }],
        },
      });
    });

    it("removes the new primary field when editing the description", async () => {
      const base = await createLayoutBase("layout-primary");
      const baseId = base.id;
      const [title, stage, notes] = base.fields;
      if (!title || !stage || !notes) throw new Error("Expected all three fields");
      const layout = await client.bases.createRecordLayoutChangeRequest({
        baseId,
        name: "Sales",
        config: { sections: [{ title: "History", fieldIds: ["stage", "notes"] }] },
      });
      await client.bases.fieldChangeRequest({
        baseId,
        operation: "reorder",
        fieldIds: [stage.id, title.id, notes.id],
      });
      const updated = await client.bases.updateRecordLayoutChangeRequest({
        baseId,
        layoutId: layout.id,
        description: "New title field",
      });
      expect(updated).toMatchObject({
        materialized: true,
        config: { sections: [{ title: "History", fieldIds: [notes.id] }] },
      });
    });

    it("validates fields and duplicate names before materializing changes", async () => {
      const base = await createLayoutBase("layout-validation");
      const params = { baseId: base.id, name: "Sales" };
      const propose = (pinnedFieldIds: string[]) =>
        client.bases.createRecordLayoutChangeRequest({ ...params, config: { pinnedFieldIds } });
      for (const fields of [
        ["title"],
        ["notes"],
        ["missing"],
        ["stage", base.fields[1]?.id ?? ""],
      ]) {
        await expect(propose(fields)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }
      const config = { pinnedFieldIds: ["stage"] };
      const pending = await client.bases.createRecordLayoutChangeRequest({
        ...params,
        config,
        autoMerge: false,
      });
      await propose(["stage"]);
      await expect(approveAndMerge(pending.id)).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(propose(["stage"])).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await client.bases.listRecordLayouts({ baseId: base.id })).toHaveLength(1);
    });

    it("does not apply a rejected proposal or silently rebind a deleted field by slug", async () => {
      const base = await createLayoutBase("layout-review");
      const baseId = base.id;
      const stage = base.fields[1];
      if (!stage) throw new Error("Expected stage field");
      const propose = () =>
        client.bases.createRecordLayoutChangeRequest({
          baseId,
          name: "Sales",
          config: { pinnedFieldIds: ["stage"] },
          autoMerge: false,
        });
      const rejected = await propose();
      await client.changeRequests.review({ changeRequestIds: [rejected.id], verdict: "rejected" });
      const result = await client.changeRequests.merge({ changeRequestIds: [rejected.id] });
      expect(result.results[0]?.ok).toBe(false);
      const stale = await propose();
      await client.bases.fieldChangeRequest({ baseId, operation: "delete", fieldId: stage.id });
      await client.bases.fieldChangeRequest({
        baseId,
        operation: "create",
        slug: "stage",
        name: "Replacement",
        type: "text",
      });
      await expect(approveAndMerge(stale.id)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await client.bases.listRecordLayouts({ baseId })).toEqual([]);
    });

    it("allows only the specified layout on a shared Base and enforces read-only access", async () => {
      const base = await createLayoutBase("layout-public");
      const baseId = base.id;
      const layout = await client.bases.createRecordLayoutChangeRequest({
        baseId,
        name: "Operations",
        config: { pinnedFieldIds: ["stage"] },
      });
      const target = { baseId, layoutId: layout.id };
      const asGuest = () => runWithAnonymousContext({}, () => client.bases.getRecordLayout(target));
      expect(await asGuest()).toBeNull();
      await setNodeShare(base.nodeId, { scope: "public", capability: "read" });
      expect(await asGuest()).toMatchObject({ id: layout.id });
      await runWithAnonymousContext({}, async () => {
        await expect(client.bases.listRecordLayouts({ baseId })).rejects.toThrow(/anonymous/i);
        await expect(client.bases.deleteRecordLayoutChangeRequest(target)).rejects.toThrow(
          /anonymous/i,
        );
      });
      await runWithBusabaseContext(
        { actorId: "reader", isSpaceManager: false, permissionLevel: "read" },
        async () => {
          expect(await client.bases.listRecordLayouts({ baseId })).toHaveLength(1);
          await expect(client.bases.deleteRecordLayoutChangeRequest(target)).rejects.toMatchObject({
            code: "FORBIDDEN",
          });
        },
      );
    });
  });

  // ── Bases (tables) ────────────────────────────────────────────────────────
  describe("bases.create", () => {
    it("creates a new Base with fields and surfaces it in bases.list", async () => {
      const created = await client.bases.create({
        slug: "lc-projects",
        name: "Projects",
        description: "Lifecycle test base",
        fields: [
          { slug: "title", name: "Title", type: "text", required: true },
          { slug: "owner", name: "Owner", type: "text" },
        ],
        autoMerge: true,
      });
      if ("status" in created) throw new Error("Expected materialized BaseVO");

      expect(created.slug).toBe("lc-projects");
      expect(created.fields.map((f) => f.slug)).toEqual(["title", "owner"]);
      // Positions are assigned by insertion order.
      expect(created.fields.map((f) => f.position)).toEqual([0, 1]);

      const all = await client.bases.list({});
      expect(all.some((b) => b.slug === "lc-projects")).toBe(true);

      const [bySlug, byBaseId, byNodeId] = await Promise.all([
        client.bases.get({ baseId: created.slug }),
        client.bases.get({ baseId: created.id }),
        client.bases.get({ baseId: created.nodeId }),
      ]);
      expect(bySlug.id).toBe(created.id);
      expect(byBaseId.id).toBe(created.id);
      expect(byNodeId.id).toBe(created.id);
    });

    it("resolves exact Base and Node ids before a colliding slug", async () => {
      const original = await client.bases.create({
        slug: "lc-id-priority",
        name: "Original",
        fields: [{ slug: "title", name: "Title", type: "text" }],
        autoMerge: true,
      });
      if ("status" in original) throw new Error("Expected materialized BaseVO");
      const collision = await client.bases.create({
        slug: original.id,
        name: "Collision",
        fields: [{ slug: "title", name: "Title", type: "text" }],
        autoMerge: true,
      });
      if ("status" in collision) throw new Error("Expected materialized BaseVO");

      expect((await client.bases.get({ baseId: original.id })).id).toBe(original.id);
      expect((await client.bases.get({ baseId: original.nodeId })).id).toBe(original.id);
      expect((await client.bases.get({ baseId: collision.id })).id).toBe(collision.id);
    });

    it("keeps an active slug ahead of an archived Base id", async () => {
      const archived = await client.bases.create({
        slug: "lc-archive-id-priority",
        name: "Archived",
        fields: [{ slug: "title", name: "Title", type: "text" }],
        autoMerge: true,
      });
      if ("status" in archived) throw new Error("Expected materialized BaseVO");
      const archiveRequest = await client.bases.lifecycleChangeRequest({
        operation: "archive",
        baseId: archived.id,
        submittedBy: "agent",
      });
      await approveAndMerge(archiveRequest.id);
      const active = await client.bases.create({
        slug: archived.id,
        name: "Active",
        fields: [{ slug: "title", name: "Title", type: "text" }],
        autoMerge: true,
      });
      if ("status" in active) throw new Error("Expected materialized BaseVO");

      expect((await client.bases.get({ baseId: archived.id })).id).toBe(active.id);
    });

    it("is idempotent on a duplicate slug + matching name (returns the existing Base)", async () => {
      const first = await client.bases.create({
        slug: "lc-dup",
        name: "Dup One",
        fields: [{ slug: "title", name: "Title", type: "text" }],
        autoMerge: true,
      });
      if ("status" in first) throw new Error("Expected materialized BaseVO");
      // Same slug + same name = legitimate idempotent retry (e.g. a seed/
      // migration script safely re-running bases.create) — still succeeds and
      // returns the ORIGINAL base's fields untouched, ignoring the resubmitted
      // `fields`.
      const second = await client.bases.create({
        slug: "lc-dup",
        name: "Dup One",
        fields: [{ slug: "other", name: "Other", type: "text" }],
        autoMerge: true,
      });
      if ("status" in second) throw new Error("Expected materialized BaseVO");

      expect(second.id).toBe(first.id);
      expect(second.name).toBe("Dup One");
      expect(second.fields.map((f) => f.slug)).toEqual(["title"]);
    });

    it("rejects a duplicate slug with a DIFFERENT name as a conflict, instead of silently discarding it", async () => {
      const first = await client.bases.create({
        slug: "lc-dup-conflict",
        name: "Dup One",
        fields: [{ slug: "title", name: "Title", type: "text" }],
        autoMerge: true,
      });
      if ("status" in first) throw new Error("Expected materialized BaseVO");

      // A genuinely different submission colliding on slug is a real
      // conflict — it must NOT silently return the existing base's data.
      await expect(
        client.bases.create({
          slug: "lc-dup-conflict",
          name: "Dup Two — a different Base",
          fields: [{ slug: "other", name: "Other", type: "text" }],
          autoMerge: true,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("rejects an unknown parent node id", async () => {
      await expect(
        client.bases.create({
          parentNodeId: "pnd_does_not_exist",
          slug: "lc-orphan",
          name: "Orphan",
          fields: [{ slug: "title", name: "Title", type: "text" }],
        }),
      ).rejects.toThrow(/Parent node not found/);
    });
  });

  // ── Fields (columns) ──────────────────────────────────────────────────────
  describe("bases.createField", () => {
    it("appends a field at the next position", async () => {
      const base = await client.bases.create({
        slug: "lc-fields",
        name: "Fields",
        fields: [{ slug: "title", name: "Title", type: "text", required: true }],
        autoMerge: true,
      });
      if ("status" in base) throw new Error("Expected materialized BaseVO");
      const updated = await client.bases.createField({
        baseId: base.id,
        slug: "status",
        name: "Status",
        type: "text",
      });

      const status = updated.fields.find((f) => f.slug === "status");
      expect(status).toBeDefined();
      expect(status?.position).toBe(1);
    });

    it("rejects a duplicate field slug", async () => {
      await expect(
        client.bases.createField({
          baseId: blogBaseId,
          slug: "title",
          name: "Title Again",
          type: "text",
        }),
      ).rejects.toThrow(/Field already exists/);
    });

    it("rejects a relation field with no target Base", async () => {
      await expect(
        client.bases.createField({
          baseId: blogBaseId,
          slug: "lc-rel",
          name: "Related",
          type: "relation",
        }),
      ).rejects.toThrow(/Relation field requires a target Base/);
    });

    it("rejects an unknown Base", async () => {
      await expect(
        client.bases.createField({
          baseId: "qbs_missing",
          slug: "x",
          name: "X",
          type: "text",
        }),
      ).rejects.toThrow(/Base not found/);
    });
  });

  // ── Views: create → review → merge → update → delete ──────────────────────
  describe("view change-request lifecycle", () => {
    // Every proposal in this block pins the review-first branch: the endpoint
    // auto-merges by default for a write-capable actor, and this block's whole
    // subject is the propose -> approve -> merge lifecycle (the TOCTOU race test
    // below literally needs two CRs pending at once).
    const proposeView = async (input: Parameters<Client["views"]["changeRequest"]>[0]) => {
      const result = await client.views.changeRequest({ ...input, autoMerge: false });
      if (result.materialized) {
        throw new Error("Expected autoMerge: false to yield a pending change request");
      }
      return result;
    };
    const activeSlugs = async (baseId: string) =>
      (await client.bases.listViews({ baseId })).map((v) => v.slug);

    it("creates, updates, and deletes a View through merged change requests", async () => {
      // Create.
      const createCr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-view",
        name: "Lifecycle View",
      });
      await approveAndMerge(createCr.id);

      let views = await client.bases.listViews({ baseId: blogBaseId });
      const created = views.find((v) => v.slug === "lc-view");
      expect(created).toBeDefined();
      expect(created?.name).toBe("Lifecycle View");
      const viewId = created?.id ?? "";

      // Update the name.
      const updateCr = await proposeView({
        operation: "update",
        viewId,
        name: "Renamed View",
      });
      await approveAndMerge(updateCr.id);
      views = await client.bases.listViews({ baseId: blogBaseId });
      expect(views.find((v) => v.id === viewId)?.name).toBe("Renamed View");

      // Delete (archive) — drops out of the active list.
      const deleteCr = await proposeView({ operation: "delete", viewId });
      await approveAndMerge(deleteCr.id);
      expect(await activeSlugs(blogBaseId)).not.toContain("lc-view");
    });

    it("round-trips a gallery view type and its cover config through merge", async () => {
      const createCr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-gallery",
        name: "Gallery",
        type: "gallery",
        config: {
          filters: [],
          sorts: [],
          coverFieldSlug: "cover",
          coverFit: "fit",
          cardSize: "large",
          showFieldLabels: true,
        },
      });
      await approveAndMerge(createCr.id);

      const views = await client.bases.listViews({ baseId: blogBaseId });
      const gallery = views.find((v) => v.slug === "lc-gallery");
      expect(gallery?.type).toBe("gallery");
      expect(gallery?.config.coverFieldSlug).toBe("cover");
      expect(gallery?.config.coverFit).toBe("fit");
      expect(gallery?.config.cardSize).toBe("large");
      expect(gallery?.config.showFieldLabels).toBe(true);

      // Switching a gallery back to a table via update persists the new type.
      const updateCr = await proposeView({
        operation: "update",
        viewId: gallery?.id ?? "",
        type: "table",
      });
      await approveAndMerge(updateCr.id);
      const afterUpdate = await client.bases.listViews({ baseId: blogBaseId });
      expect(afterUpdate.find((v) => v.slug === "lc-gallery")?.type).toBe("table");
    });

    it("round-trips table field order and widths through a view change request", async () => {
      const createCr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-table-layout",
        name: "Table layout",
        type: "table",
        config: {
          filters: [],
          sorts: [],
          visibleFieldSlugs: ["status", "title"],
          fieldWidths: { status: 168, title: 312 },
        },
      });
      await approveAndMerge(createCr.id);

      const view = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.slug === "lc-table-layout",
      );
      expect(view?.config.visibleFieldSlugs).toEqual(["status", "title"]);
      expect(view?.config.fieldWidths).toEqual({ status: 168, title: 312 });
    });

    it("preserves omitted view config while applying a partial update and allows explicit clearing", async () => {
      const createCr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-partial-config",
        name: "Partial config",
        config: {
          filters: [{ fieldSlug: "status", operator: "equals", value: "published" }],
          sorts: [{ fieldSlug: "title", direction: "desc" }],
          visibleFieldSlugs: ["status", "title"],
          fieldWidths: { title: 312 },
          coverFieldSlug: "cover",
        },
      });
      await approveAndMerge(createCr.id);
      const viewId = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.slug === "lc-partial-config",
      )?.id;
      expect(viewId).toBeDefined();

      const updateCr = await proposeView({
        operation: "update",
        viewId: viewId ?? "",
        config: { visibleFieldSlugs: ["title", "status"] },
      });
      await approveAndMerge(updateCr.id);
      let view = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.id === viewId,
      );
      expect(view?.config.visibleFieldSlugs).toEqual(["title", "status"]);
      expect(view?.config.filters).toMatchObject([
        { fieldSlug: "status", operator: "equals", value: "published" },
      ]);
      expect(view?.config.sorts).toMatchObject([{ fieldSlug: "title", direction: "desc" }]);
      expect(view?.config.fieldWidths).toEqual({ title: 312 });
      expect(view?.config.coverFieldSlug).toBe("cover");

      const clearCr = await proposeView({
        operation: "update",
        viewId: viewId ?? "",
        config: { sorts: [] },
      });
      await approveAndMerge(clearCr.id);
      view = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.id === viewId,
      );
      expect(view?.config.sorts).toEqual([]);
      expect(view?.config.filters).toHaveLength(1);
      expect(view?.config.visibleFieldSlugs).toEqual(["title", "status"]);
      expect(view?.config.fieldWidths).toEqual({ title: 312 });

      const resetCr = await proposeView({
        operation: "update",
        viewId: viewId ?? "",
        config: { fieldWidths: {}, coverFieldSlug: null },
      });
      await approveAndMerge(resetCr.id);
      view = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.id === viewId,
      );
      expect(view?.config.fieldWidths).toBeUndefined();
      expect(view?.config.coverFieldSlug).toBeNull();
      expect(view?.config.filters).toHaveLength(1);
      expect(view?.config.sorts).toEqual([]);
    });

    it("round-trips kanban and calendar view config through merge", async () => {
      const kanbanCr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-kanban",
        name: "Board",
        type: "kanban",
        config: { filters: [], sorts: [], stackByFieldSlug: "status" },
      });
      await approveAndMerge(kanbanCr.id);

      const calendarCr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-calendar",
        name: "Calendar",
        type: "calendar",
        config: { filters: [], sorts: [], dateFieldSlug: "published_at" },
      });
      await approveAndMerge(calendarCr.id);

      const views = await client.bases.listViews({ baseId: blogBaseId });
      const kanban = views.find((v) => v.slug === "lc-kanban");
      const calendar = views.find((v) => v.slug === "lc-calendar");
      expect(kanban?.type).toBe("kanban");
      expect(kanban?.config.stackByFieldSlug).toBe("status");
      expect(kanban?.config.showFieldLabels).toBe(true);
      expect(kanban?.config.coverFieldSlug).toBeUndefined();
      expect(calendar?.type).toBe("calendar");
      expect(calendar?.config.dateFieldSlug).toBe("published_at");
      expect(calendar?.config.showFieldLabels).toBeUndefined();
    });

    it("persists opt-in Kanban covers and clears them without losing board configuration", async () => {
      const createCr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-kanban-cover",
        name: "Board with cover",
        type: "kanban",
        config: {
          filters: [],
          sorts: [],
          stackByFieldSlug: "status",
          coverFieldSlug: "cover",
          coverFit: "fit",
        },
      });
      await approveAndMerge(createCr.id);
      let board = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.slug === "lc-kanban-cover",
      );
      expect(board?.config.coverFieldSlug).toBe("cover");
      expect(board?.config.coverFit).toBe("fit");
      const viewId = board?.id ?? "";
      const cropCr = await proposeView({
        operation: "update",
        viewId,
        config: { coverFit: "cover" },
      });
      await approveAndMerge(cropCr.id);
      board = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.id === viewId,
      );
      expect(board?.config.coverFieldSlug).toBe("cover");
      expect(board?.config.coverFit).toBe("cover");
      expect(board?.config.stackByFieldSlug).toBe("status");
      const clearCr = await proposeView({
        operation: "update",
        viewId,
        config: { coverFieldSlug: null },
      });
      await approveAndMerge(clearCr.id);
      board = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.id === viewId,
      );
      expect(board?.config.coverFieldSlug).toBeNull();
      expect(board?.config.stackByFieldSlug).toBe("status");
      expect(board?.config.showFieldLabels).toBe(true);
    });

    it("persists an explicit Kanban label preference through partial updates and reloads", async () => {
      const createCr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-kanban-labels",
        name: "Board without labels",
        type: "kanban",
        config: {
          filters: [{ fieldSlug: "status", operator: "equals", value: "published" }],
          sorts: [{ fieldSlug: "title", direction: "desc" }],
          visibleFieldSlugs: ["title", "status"],
          stackByFieldSlug: "status",
          showFieldLabels: false,
        },
      });
      await approveAndMerge(createCr.id);
      const board = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.slug === "lc-kanban-labels",
      );
      expect(board?.config.showFieldLabels).toBe(false);
      const renameCr = await proposeView({
        operation: "update",
        viewId: board?.id ?? "",
        name: "Renamed board",
      });
      await approveAndMerge(renameCr.id);
      let reloaded = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.id === board?.id,
      );
      expect(reloaded?.config.showFieldLabels).toBe(false);
      const labelsCr = await proposeView({
        operation: "update",
        viewId: board?.id ?? "",
        config: { showFieldLabels: true },
      });
      await approveAndMerge(labelsCr.id);
      reloaded = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (item) => item.id === board?.id,
      );
      expect(reloaded?.config).toMatchObject({
        showFieldLabels: true,
        stackByFieldSlug: "status",
        visibleFieldSlugs: ["title", "status"],
        filters: [{ fieldSlug: "status", operator: "equals", value: "published" }],
        sorts: [{ fieldSlug: "title", direction: "desc" }],
      });
    });

    it("round-trips gantt view config through merge", async () => {
      const cr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-gantt",
        name: "Timeline",
        type: "gantt",
        config: {
          filters: [],
          sorts: [],
          startFieldSlug: "start_at",
          endFieldSlug: "end_at",
          ganttScale: "week",
        },
      });
      await approveAndMerge(cr.id);
      const gantt = (await client.bases.listViews({ baseId: blogBaseId })).find(
        (v) => v.slug === "lc-gantt",
      );
      expect(gantt?.type).toBe("gantt");
      expect(gantt?.config.startFieldSlug).toBe("start_at");
      expect(gantt?.config.endFieldSlug).toBe("end_at");
      expect(gantt?.config.ganttScale).toBe("week");
    });

    it("rejects a duplicate view slug", async () => {
      const cr = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-view-dup",
        name: "Dup",
      });
      await approveAndMerge(cr.id);
      await expect(
        client.views.changeRequest({
          operation: "create",
          baseId: blogBaseId,
          slug: "lc-view-dup",
          name: "Dup Again",
        }),
      ).rejects.toThrow(/View slug already exists/);
    });

    // TOCTOU race: two CRs proposed before either merges, both targeting the
    // same slug on the same Base. createViewChangeRequest's propose-time check
    // only sees views that exist at proposal time, so neither sees the other —
    // both reach merge, and mergeViewCreate must catch the second one with a
    // clean CONFLICT instead of an unclassified unique-constraint 500.
    it("returns a CONFLICT (not a crash) when two view_create CRs race on the same slug", async () => {
      const crA = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-view-race",
        name: "Race A",
      });
      const crB = await proposeView({
        operation: "create",
        baseId: blogBaseId,
        slug: "lc-view-race",
        name: "Race B",
      });

      await approveAndMerge(crA.id);
      await expect(approveAndMerge(crB.id)).rejects.toMatchObject({ code: "CONFLICT" });

      // The successful first merge is unaffected — exactly one view with this
      // slug exists, and it's Race A.
      const views = await client.bases.listViews({ baseId: blogBaseId });
      const matches = views.filter((v) => v.slug === "lc-view-race");
      expect(matches).toHaveLength(1);
      expect(matches[0]?.name).toBe("Race A");
    });

    it("rejects update/delete of an unknown View", async () => {
      await expect(
        client.views.changeRequest({ operation: "update", viewId: "qvw_missing", name: "x" }),
      ).rejects.toThrow(/View not found/);
      await expect(
        client.views.changeRequest({ operation: "delete", viewId: "qvw_missing" }),
      ).rejects.toThrow(/View not found/);
    });
  });

  // ── Records: delete + projection lookup ───────────────────────────────────
  describe("record deletion and field-text lookup", () => {
    it("archives a record so it leaves the active list", async () => {
      const recordId = await createRecord({
        title: "To Be Deleted",
        body: "body",
        channel: "blog",
      });

      const beforeIds = (await client.records.list()).records.map((r) => r.id);
      expect(beforeIds).toContain(recordId);

      // Permission-aware: the seeded local actor holds `write`, so an omitted
      // `autoMerge` archives the record in this one call — no separate approve.
      const deleted = await client.records.changeRequest({
        operation: "delete",
        recordId,
        message: "Remove",
      });
      expect(deleted.materialized).toBe(true);

      const afterIds = (await client.records.list()).records.map((r) => r.id);
      expect(afterIds).not.toContain(recordId);
    });

    it("persists a single-field update through merge (kanban drag-to-move path)", async () => {
      const recordId = await createRecord({
        title: "Move Me",
        body: "body",
        channel: "blog",
      });
      const before = await client.records.get({ recordId });
      // Mirror submitMoveRecord: resubmit all fields with just the stack field changed.
      const moveCr = await client.records.changeRequest({
        operation: "update",
        recordId,
        fields: { ...before.headCommit.payload, channel: "social" },
        message: "Move",
        autoMerge: false,
      });
      await approveAndMerge(moveCr.id);
      const after = await client.records.get({ recordId });
      expect(after.headCommit.payload.channel).toBe("social");
    });

    it("refuses to delete an already-archived record", async () => {
      const recordId = await createRecord({ title: "Twice", body: "b", channel: "blog" });
      await client.records.changeRequest({ operation: "delete", recordId });

      // The code matters as much as the message: this guard used to throw a bare
      // Error, which the transport turned into a 500 with the message swallowed.
      // Asserting only the message passes either way.
      await expect(
        client.records.changeRequest({ operation: "delete", recordId }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringMatching(/already archived/),
      });
    });

    it("refuses to delete an unknown record", async () => {
      await expect(
        client.records.changeRequest({ operation: "delete", recordId: "qrc_missing" }),
      ).rejects.toThrow(/Record not found/);
    });

    it("finds records by exact field text and filters by Base", async () => {
      const uniqueTitle = "Lifecycle Lookup Marker 4821";
      const recordId = await createRecord({
        title: uniqueTitle,
        body: "body",
        channel: "blog",
      });

      const hits = await client.records.search({
        baseId: blogBaseId,
        fieldSlug: "title",
        valueText: uniqueTitle,
      });
      expect(hits.map((r) => r.id)).toContain(recordId);

      // No matching value → empty result, not an error.
      const misses = await client.records.search({
        fieldSlug: "title",
        valueText: "definitely-not-present-9999",
      });
      expect(misses).toEqual([]);
    });

    it("gets one record by exact field value and returns 404 on a miss", async () => {
      const uniqueTitle = "Lifecycle Point Lookup 7714";
      const recordId = await createRecord({
        title: uniqueTitle,
        body: "body",
        channel: "blog",
      });

      const found = await client.records.get({
        baseId: blogBaseId,
        fieldSlug: "title",
        valueText: uniqueTitle,
      });
      expect(found.id).toBe(recordId);

      await expect(
        client.records.get({
          baseId: blogBaseId,
          fieldSlug: "title",
          valueText: "definitely-not-present-7714",
        }),
      ).rejects.toThrow(/Record not found/);
    });

    it("throws when getting a non-existent record", async () => {
      await expect(client.records.get({ recordId: "qrc_nope" })).rejects.toThrow(
        /Record not found/,
      );
    });
  });
});
