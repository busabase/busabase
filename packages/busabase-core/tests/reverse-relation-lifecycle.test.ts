import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { busabaseRouter } from "../src/router";

/**
 * Two-way relations across the field lifecycle: option edits, conversions,
 * delete/restore of either side, required flags, views and review-first writes.
 * `reverse-relation.test.ts` covers reading and writing through the column;
 * this file covers what can happen to the two fields themselves.
 */
describe("reverse relation field lifecycle", () => {
  const client = createRouterClient(busabaseRouter);
  let originalCwd = "";
  let dataDir = "";
  let storageDir = "";
  let pairCount = 0;

  const createRecord = async (baseId: string, fields: Record<string, unknown>) => {
    const result = await client.bases.createChangeRequest({ baseId, fields, autoMerge: true });
    if (!result.materialized) throw new Error("record must be materialized");
    return result.id;
  };
  const update = (recordId: string, fields: Record<string, unknown>) =>
    client.records.changeRequest({ operation: "update", recordId, fields, autoMerge: true });
  const payloadOf = async (recordId: string) =>
    (await client.records.get({ recordId })).headCommit.payload;
  const fieldOf = async (baseId: string, slug: string) => {
    const base = await client.bases.get({ baseId });
    return base.fields.find((candidate) => candidate.slug === slug);
  };
  const addReverse = (baseId: string, slug: string, forwardFieldId: string) =>
    client.bases.fieldChangeRequest({
      operation: "create",
      baseId,
      slug,
      name: slug,
      type: "relation",
      options: { reverseOfFieldId: forwardFieldId },
      autoMerge: true,
    });

  /** Targets ← Sources.target, with a reverse column `sources` on Targets. */
  const createPair = async (opts: { multiple?: boolean; reverse?: boolean } = {}) => {
    pairCount += 1;
    const tag = `lc${pairCount}`;
    const targets = await client.bases.create({
      slug: `${tag}-targets`,
      name: `Targets ${tag}`,
      fields: [{ slug: "name", name: "Name", type: "text" }],
      autoMerge: true,
    });
    const sources = await client.bases.create({
      slug: `${tag}-sources`,
      name: `Sources ${tag}`,
      fields: [
        { slug: "name", name: "Name", type: "text" },
        {
          slug: "target",
          name: "Target",
          type: "relation",
          options: { targetBaseId: targets.id, multiple: opts.multiple ?? false },
        },
      ],
      autoMerge: true,
    });
    const forward = await fieldOf(sources.id, "target");
    if (!forward) throw new Error("no forward field");
    let reverseId = "";
    if (opts.reverse !== false) {
      await addReverse(targets.id, "sources", forward.id);
      reverseId = (await fieldOf(targets.id, "sources"))?.id ?? "";
    }
    const t1 = await createRecord(targets.id, { name: "T1" });
    const t2 = await createRecord(targets.id, { name: "T2" });
    const s1 = await createRecord(sources.id, { name: "S1", target: [t1] });
    const s2 = await createRecord(sources.id, { name: "S2", target: [t1] });
    return {
      targetsId: targets.id,
      sourcesId: sources.id,
      forwardId: forward.id,
      reverseId,
      t1,
      t2,
      s1,
      s2,
    };
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(path.resolve(__dirname, "../../../apps/busabase"));
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-reverse-lifecycle-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-reverse-lifecycle-assets-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  describe("required flag", () => {
    it("refuses to create a reverse column as required", async () => {
      const p = await createPair({ reverse: false });
      await expect(
        client.bases.fieldChangeRequest({
          operation: "create",
          baseId: p.targetsId,
          slug: "sources",
          name: "Sources",
          type: "relation",
          required: true,
          options: { reverseOfFieldId: p.forwardId },
          autoMerge: true,
        }),
      ).rejects.toMatchObject({ data: { reason: "reverse_relation_read_only" } });
      expect(await fieldOf(p.targetsId, "sources")).toBeUndefined();
    });

    it("refuses to make an existing reverse column required", async () => {
      const p = await createPair();
      await expect(
        client.bases.fieldChangeRequest({
          operation: "update",
          baseId: p.targetsId,
          fieldId: p.reverseId,
          patch: { required: true },
          autoMerge: true,
        }),
      ).rejects.toMatchObject({ data: { reason: "reverse_relation_read_only" } });
      expect((await fieldOf(p.targetsId, "sources"))?.required).toBe(false);
    });
  });

  describe("option edits", () => {
    it("renames a reverse column without losing its links", async () => {
      const p = await createPair();
      await client.bases.fieldChangeRequest({
        operation: "update",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        patch: { name: "Linked sources" },
        autoMerge: true,
      });
      const renamed = await fieldOf(p.targetsId, "sources");
      expect(renamed?.options).toMatchObject({ reverseOfFieldId: p.forwardId, multiple: true });
      expect((await payloadOf(p.t1)).sources).toEqual([p.s1, p.s2]);
    });

    it("refuses to repoint, retarget or make a reverse column single-value", async () => {
      const p = await createPair();
      const other = await createPair({ reverse: false });
      const patch = (options: Record<string, unknown>) =>
        client.bases.fieldChangeRequest({
          operation: "update",
          baseId: p.targetsId,
          fieldId: p.reverseId,
          patch: { options },
          autoMerge: true,
        });
      await expect(patch({ reverseOfFieldId: other.forwardId })).rejects.toMatchObject({
        data: { reason: "reverse_immutable" },
      });
      await expect(
        patch({ reverseOfFieldId: p.forwardId, targetBaseId: other.sourcesId }),
      ).rejects.toMatchObject({ data: { reason: "reverse_immutable" } });
      await expect(patch({ reverseOfFieldId: p.forwardId, multiple: false })).rejects.toMatchObject(
        { data: { reason: "single_value" } },
      );
      expect((await fieldOf(p.targetsId, "sources"))?.options).toMatchObject({
        reverseOfFieldId: p.forwardId,
        targetBaseId: p.sourcesId,
        multiple: true,
      });
      expect((await payloadOf(p.t1)).sources).toEqual([p.s1, p.s2]);
    });

    it("refuses to retarget a forward field that has a reverse column", async () => {
      const p = await createPair();
      const elsewhere = await createPair({ reverse: false });
      await expect(
        client.bases.fieldChangeRequest({
          operation: "update",
          baseId: p.sourcesId,
          fieldId: p.forwardId,
          patch: { options: { targetBaseId: elsewhere.targetsId, multiple: false } },
          autoMerge: true,
        }),
      ).rejects.toMatchObject({ data: { reason: "forward_has_reverse" } });
      expect((await payloadOf(p.s1)).target).toEqual([p.t1]);
    });

    it("lets a forward field switch single ↔ multi and the reverse column follows", async () => {
      const p = await createPair({ multiple: false });
      await client.bases.fieldChangeRequest({
        operation: "update",
        baseId: p.sourcesId,
        fieldId: p.forwardId,
        patch: { options: { targetBaseId: p.targetsId, multiple: true } },
        autoMerge: true,
      });
      // Now multi-value: adding S1 to T2 through the reverse column APPENDS.
      await update(p.t2, { sources: [p.s1] });
      expect((await payloadOf(p.s1)).target).toEqual([p.t1, p.t2]);
      expect(((await payloadOf(p.t1)).sources as string[]).slice().sort()).toEqual(
        [p.s1, p.s2].sort(),
      );
      expect((await payloadOf(p.t2)).sources).toEqual([p.s1]);
      // The pairing survived the options patch.
      expect((await fieldOf(p.sourcesId, "target"))?.options.inverseFieldId).toBe(p.reverseId);
    });

    it("turns an empty plain relation into a reverse column, but not one with data", async () => {
      const p = await createPair({ reverse: false });
      const plain = (slug: string) =>
        client.bases.fieldChangeRequest({
          operation: "create",
          baseId: p.targetsId,
          slug,
          name: slug,
          type: "relation",
          options: { targetBaseId: p.sourcesId, multiple: true },
          autoMerge: true,
        });
      await plain("filled");
      const filled = await fieldOf(p.targetsId, "filled");
      await update(p.t2, { filled: [p.s1] });
      await expect(
        client.bases.fieldChangeRequest({
          operation: "update",
          baseId: p.targetsId,
          fieldId: filled?.id ?? "",
          patch: { options: { reverseOfFieldId: p.forwardId } },
          autoMerge: true,
        }),
      ).rejects.toMatchObject({ data: { reason: "has_data" } });
      expect((await payloadOf(p.t2)).filled).toEqual([p.s1]);

      await plain("empty");
      const empty = await fieldOf(p.targetsId, "empty");
      await client.bases.fieldChangeRequest({
        operation: "update",
        baseId: p.targetsId,
        fieldId: empty?.id ?? "",
        patch: { options: { reverseOfFieldId: p.forwardId } },
        autoMerge: true,
      });
      expect((await fieldOf(p.targetsId, "empty"))?.options).toMatchObject({
        reverseOfFieldId: p.forwardId,
        multiple: true,
      });
      // Existing forward links show up immediately — nothing to backfill.
      expect((await payloadOf(p.t1)).empty).toEqual([p.s1, p.s2]);
    });
  });

  describe("conversions", () => {
    it("refuses to convert a reverse column to another type", async () => {
      const p = await createPair();
      await expect(
        client.bases.fieldChangeRequest({
          operation: "convert",
          baseId: p.targetsId,
          fieldId: p.reverseId,
          newType: "text",
          autoMerge: true,
        }),
      ).rejects.toThrow();
      expect((await fieldOf(p.targetsId, "sources"))?.type).toBe("relation");
      expect((await payloadOf(p.t1)).sources).toEqual([p.s1, p.s2]);
    });

    it("refuses to convert a forward field away from relation, so the reverse column keeps its data", async () => {
      const p = await createPair();
      await expect(
        client.bases.fieldChangeRequest({
          operation: "convert",
          baseId: p.sourcesId,
          fieldId: p.forwardId,
          newType: "text",
          autoMerge: true,
        }),
      ).rejects.toThrow(/Cannot convert from "relation"/);
      expect((await fieldOf(p.sourcesId, "target"))?.type).toBe("relation");
      expect((await payloadOf(p.t1)).sources).toEqual([p.s1, p.s2]);
    });
  });

  describe("delete and restore", () => {
    it("deleting the reverse column leaves the forward links intact and unblocks the forward delete", async () => {
      const p = await createPair();
      await client.bases.fieldChangeRequest({
        operation: "delete",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        autoMerge: true,
      });
      expect(await fieldOf(p.targetsId, "sources")).toBeUndefined();
      expect((await payloadOf(p.t1)).sources).toBeUndefined();
      expect((await payloadOf(p.s1)).target).toEqual([p.t1]);
      // Moving a link on the forward side still works with no reverse column.
      await update(p.s1, { target: [p.t2] });
      expect((await payloadOf(p.s1)).target).toEqual([p.t2]);
      // And the forward field is deletable now.
      await client.bases.fieldChangeRequest({
        operation: "delete",
        baseId: p.sourcesId,
        fieldId: p.forwardId,
        autoMerge: true,
      });
      expect(await fieldOf(p.sourcesId, "target")).toBeUndefined();
    });

    it("a restored reverse column reads the current links, including ones made while it was gone", async () => {
      const p = await createPair();
      await client.bases.fieldChangeRequest({
        operation: "delete",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        autoMerge: true,
      });
      await update(p.s2, { target: [p.t2] });
      await client.bases.fieldChangeRequest({
        operation: "restore",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        autoMerge: true,
      });
      expect((await payloadOf(p.t1)).sources).toEqual([p.s1]);
      expect((await payloadOf(p.t2)).sources).toEqual([p.s2]);
      // And it is editable again.
      await update(p.t2, { sources: [p.s1, p.s2] });
      expect((await payloadOf(p.s1)).target).toEqual([p.t2]);
    });

    it("refuses to restore a reverse column whose forward field is gone", async () => {
      const p = await createPair();
      await client.bases.fieldChangeRequest({
        operation: "delete",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        autoMerge: true,
      });
      await client.bases.fieldChangeRequest({
        operation: "delete",
        baseId: p.sourcesId,
        fieldId: p.forwardId,
        autoMerge: true,
      });
      await expect(
        client.bases.fieldChangeRequest({
          operation: "restore",
          baseId: p.targetsId,
          fieldId: p.reverseId,
          autoMerge: true,
        }),
      ).rejects.toMatchObject({ data: { reason: "forward_not_found" } });
      expect(await fieldOf(p.targetsId, "sources")).toBeUndefined();
      // Restoring the forward field first makes the reverse column restorable again.
      await client.bases.fieldChangeRequest({
        operation: "restore",
        baseId: p.sourcesId,
        fieldId: p.forwardId,
        autoMerge: true,
      });
      await client.bases.fieldChangeRequest({
        operation: "restore",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        autoMerge: true,
      });
      expect((await payloadOf(p.t1)).sources).toEqual([p.s1, p.s2]);
    });

    it("allows a new reverse column once the old one is deleted", async () => {
      const p = await createPair();
      await client.bases.fieldChangeRequest({
        operation: "delete",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        autoMerge: true,
      });
      await addReverse(p.targetsId, "sources-again", p.forwardId);
      expect((await payloadOf(p.t1))["sources-again"]).toEqual([p.s1, p.s2]);
      // Only one live reverse per forward: the old one cannot come back now.
      await expect(
        client.bases.fieldChangeRequest({
          operation: "restore",
          baseId: p.targetsId,
          fieldId: p.reverseId,
          autoMerge: true,
        }),
      ).rejects.toMatchObject({ data: { reason: "duplicate_reverse" } });
      expect(await fieldOf(p.targetsId, "sources")).toBeUndefined();
    });

    it("re-checks a review-first restore at merge time", async () => {
      const p = await createPair();
      await client.bases.fieldChangeRequest({
        operation: "delete",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        autoMerge: true,
      });
      const pending = await client.bases.fieldChangeRequest({
        operation: "restore",
        baseId: p.targetsId,
        fieldId: p.reverseId,
        autoMerge: false,
      });
      // While it waits for review, someone adds another reverse column.
      await addReverse(p.targetsId, "sources-new", p.forwardId);
      await client.changeRequests.review({ changeRequestIds: [pending.id], verdict: "approved" });
      const { results } = await client.changeRequests.merge({ changeRequestIds: [pending.id] });
      expect(results[0]?.ok).toBe(false);
      expect(JSON.stringify(results[0])).toMatch(/another reverse column/);
      expect(await fieldOf(p.targetsId, "sources")).toBeUndefined();
      expect((await payloadOf(p.t1))["sources-new"]).toEqual([p.s1, p.s2]);
    });
  });

  describe("review-first writes", () => {
    it("lands both sides when a pending reverse edit is approved", async () => {
      const p = await createPair();
      const pending = await client.records.changeRequest({
        operation: "update",
        recordId: p.t2,
        fields: { sources: [p.s1] },
        autoMerge: false,
      });
      if (pending.materialized) throw new Error("expected a pending change request");
      expect((await payloadOf(p.s1)).target).toEqual([p.t1]);
      await client.changeRequests.review({ changeRequestIds: [pending.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [pending.id] });
      expect((await payloadOf(p.s1)).target).toEqual([p.t2]);
      expect((await payloadOf(p.t1)).sources).toEqual([p.s2]);
      expect((await payloadOf(p.t2)).sources).toEqual([p.s1]);
    });

    it("leaves both sides untouched when a pending reverse edit is rejected", async () => {
      const p = await createPair();
      const pending = await client.records.changeRequest({
        operation: "update",
        recordId: p.t1,
        fields: { sources: [] },
        autoMerge: false,
      });
      if (pending.materialized) throw new Error("expected a pending change request");
      await client.changeRequests.review({ changeRequestIds: [pending.id], verdict: "rejected" });
      expect((await payloadOf(p.s1)).target).toEqual([p.t1]);
      expect((await payloadOf(p.t1)).sources).toEqual([p.s1, p.s2]);
    });
  });

  describe("creation paths", () => {
    it("refuses a non-empty reverse value in a bulk create, writing none of the records", async () => {
      const p = await createPair();
      const before = (await client.records.list({ baseId: p.targetsId })).length;
      await expect(
        client.bases.createBulkChangeRequest({
          baseId: p.targetsId,
          records: [{ name: "Ok" }, { name: "Bad", sources: [p.s1] }],
          autoMerge: true,
        }),
      ).rejects.toThrow(/cannot be set while creating a record/);
      expect((await client.records.list({ baseId: p.targetsId })).length).toBe(before);
      expect((await payloadOf(p.s1)).target).toEqual([p.t1]);
    });

    it("refuses a reverse column inside a brand-new Base definition", async () => {
      const p = await createPair({ reverse: false });
      await expect(
        client.bases.create({
          slug: `lc-inline-${Date.now()}`,
          name: "Inline",
          fields: [
            { slug: "name", name: "Name", type: "text" },
            {
              slug: "sources",
              name: "Sources",
              type: "relation",
              options: { reverseOfFieldId: p.forwardId },
            },
          ],
          autoMerge: true,
        }),
      ).rejects.toThrow();
    });
  });

  describe("views and queries", () => {
    it("shows a reverse column in a view but refuses a view that filters or sorts by it", async () => {
      const p = await createPair();
      await expect(
        client.views.changeRequest({
          operation: "create",
          baseId: p.targetsId,
          name: "By sources",
          config: {
            filters: [{ fieldSlug: "sources", operator: "not_empty" }],
            sorts: [],
          },
          autoMerge: true,
        } as never),
      ).rejects.toThrow(/reverse relation/);
      await expect(
        client.views.changeRequest({
          operation: "create",
          baseId: p.targetsId,
          name: "Sorted by sources",
          config: { filters: [], sorts: [{ fieldSlug: "sources", direction: "asc" }] },
          autoMerge: true,
        } as never),
      ).rejects.toThrow(/reverse relation/);
      await expect(
        client.views.changeRequest({
          operation: "create",
          baseId: p.targetsId,
          name: "Board by sources",
          type: "kanban",
          config: { filters: [], sorts: [], stackByFieldSlug: "sources" },
          autoMerge: true,
        } as never),
      ).rejects.toThrow(/reverse relation/);
      const plain = (await client.views.changeRequest({
        operation: "create",
        baseId: p.targetsId,
        name: "Plain",
        config: { filters: [], sorts: [] },
        autoMerge: true,
      } as never)) as { id: string };
      await expect(
        client.views.changeRequest({
          operation: "update",
          viewId: plain.id,
          config: { filters: [{ fieldSlug: "sources", operator: "not_empty" }] },
          autoMerge: true,
        } as never),
      ).rejects.toThrow(/reverse relation/);
      // A plain view of the Base still lists the reverse values.
      const page = await client.records.listPage({ baseId: p.targetsId, page: 1, pageSize: 10 });
      expect(page.records.find((record) => record.id === p.t1)?.headCommit.payload.sources).toEqual(
        [p.s1, p.s2],
      );
    });

    it("keeps the reverse column consistent across many sources", async () => {
      const p = await createPair({ multiple: true });
      const extra: string[] = [];
      for (let index = 0; index < 30; index += 1) {
        extra.push(await createRecord(p.sourcesId, { name: `X${index}`, target: [p.t2] }));
      }
      expect((await payloadOf(p.t2)).sources).toEqual(extra);
      // Remove every other one through the reverse column.
      const keep = extra.filter((_, index) => index % 2 === 0);
      await update(p.t2, { sources: keep });
      expect((await payloadOf(p.t2)).sources).toEqual(keep);
      for (const [index, sourceId] of extra.entries()) {
        expect((await payloadOf(sourceId)).target ?? []).toEqual(index % 2 === 0 ? [p.t2] : []);
      }
    });
  });
});
