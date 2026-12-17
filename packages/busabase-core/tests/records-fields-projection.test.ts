import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { busabaseRouter } from "../src/router";

/**
 * `fields` on the record listings, and the public batched read by id.
 *
 * The projection has one rule that is easy to break while every obvious test
 * stays green: it narrows what LEAVES, not what the server may read. Filters,
 * sorts, find and read-time formulas all depend on fields the caller did not
 * ask for, so each of them is exercised here with its input left out of
 * `fields`, and compared with the unprojected answer.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type RecordRow = Awaited<ReturnType<Client["records"]["get"]>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const API = "http://localhost/api/v1";
const LONG_NOTES = "n".repeat(12_000);

/** Two reads of the same record differ only in when its lookups were resolved. */
const withoutReadTime = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value, (key, entry) => (key === "dependencyReadAt" ? undefined : entry)),
  );

const keys = (record: RecordRow) => Object.keys(record.headCommit.payload).sort();
const names = (records: ReadonlyArray<RecordRow>) =>
  records.map((record) => record.headCommit.payload.name);

describe("record field projection and batched reads (real PGLite)", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let handler: OpenAPIHandler<Record<never, never>>;
  let expensesId = "";
  let projectsId = "";
  let trainId = "";
  let launchId = "";
  let smallId = "";

  const create = async (baseId: string, fields: Record<string, unknown>) =>
    (await client.bases.createChangeRequest({ baseId, fields, autoMerge: true })).id;

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-projection-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-projection-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    handler = new OpenAPIHandler(busabaseRouter);

    const expenses = await client.bases.create({
      slug: "projection-expenses",
      name: "Expenses",
      autoMerge: true,
      fields: [
        { slug: "name", name: "Name", type: "text", required: true },
        { slug: "amount", name: "Amount", type: "number" },
      ],
    });
    expensesId = expenses.id;
    const projects = await client.bases.create({
      slug: "projection-projects",
      name: "Projects",
      autoMerge: true,
      fields: [
        { slug: "name", name: "Name", type: "text", required: true },
        {
          slug: "status",
          name: "Status",
          type: "select",
          options: {
            choices: [
              { id: "c_open", name: "Open" },
              { id: "c_done", name: "Done" },
            ],
          },
        },
        { slug: "budget", name: "Budget", type: "number" },
        { slug: "secret", name: "Secret", type: "text" },
        { slug: "notes", name: "Notes", type: "longtext" },
        {
          slug: "expenses",
          name: "Expenses",
          type: "relation",
          options: { targetBaseSlug: expenses.slug, multiple: true },
        },
        {
          slug: "spent",
          name: "Spent",
          type: "lookup",
          options: {
            lookup: { relationFieldSlug: "expenses", targetFieldSlug: "amount", rollup: "sum" },
          },
        },
        {
          slug: "remaining",
          name: "Remaining",
          type: "formula",
          options: { formula: { expression: "{budget} - {spent}" } },
        },
        {
          slug: "tripled",
          name: "Tripled",
          type: "formula",
          options: { formula: { expression: "{budget} * 3" } },
        },
      ],
    });
    projectsId = projects.id;

    trainId = await create(expensesId, { name: "Train", amount: 100 });
    const hotelId = await create(expensesId, { name: "Hotel", amount: 30 });
    launchId = await create(projectsId, {
      name: "Launch",
      status: "c_open",
      budget: 500,
      secret: "kestrel",
      notes: LONG_NOTES,
      expenses: [trainId],
    });
    smallId = await create(projectsId, {
      name: "Small",
      status: "c_done",
      budget: 120,
      secret: "heron",
      notes: "short",
      expenses: [trainId, hotelId],
    });

    const forward = (await client.bases.get({ baseId: projectsId })).fields.find(
      (field) => field.slug === "expenses",
    );
    if (!forward) throw new Error("no forward relation field");
    await client.bases.fieldChangeRequest({
      operation: "create",
      baseId: expensesId,
      slug: "projects",
      name: "Projects",
      type: "relation",
      options: { reverseOfFieldId: forward.id },
      autoMerge: true,
    });
  }, 120_000);

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  const get = async (url: string) => {
    const result = await handler.handle(new Request(`${API}${url}`), { context: {} });
    if (!result.matched) throw new Error(`no OpenAPI route matched GET ${url}`);
    return { status: result.response.status, body: await result.response.json() };
  };

  describe("records.list", () => {
    it("returns only the requested values and field definitions", async () => {
      const { records } = await client.records.list({
        baseId: projectsId,
        fields: ["name", "status"],
      });
      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(keys(record)).toEqual(["name", "status"]);
        expect(record.base.fields.map((field) => field.slug).sort()).toEqual(["name", "status"]);
        expect(record.computedFields).toBeUndefined();
      }
    });

    it("leaves a read without `fields` exactly as it was", async () => {
      const { records } = await client.records.list({ baseId: projectsId });
      const launch = records.find((record) => record.id === launchId);
      expect(withoutReadTime(launch)).toEqual(
        withoutReadTime(await client.records.get({ recordId: launchId })),
      );
    });

    it("returns a requested long value complete, and compact only with summary", async () => {
      const full = await client.records.list({ baseId: projectsId, fields: ["notes"] });
      expect(full.records.find((record) => record.id === launchId)?.headCommit.payload.notes).toBe(
        LONG_NOTES,
      );

      const compact = await client.records.list({
        baseId: projectsId,
        fields: ["name", "notes"],
        summary: true,
      });
      const launch = compact.records.find((record) => record.id === launchId);
      expect(Object.keys(launch?.headCommit.payload ?? {}).sort()).toEqual(["name", "notes"]);
      expect(launch?.headCommit.payload.notes).not.toBe(LONG_NOTES);
      expect(String(launch?.headCommit.payload.notes).length).toBeLessThan(500);
    });

    it("answers a requested lookup the same as the unprojected read", async () => {
      const whole = await client.records.get({ recordId: smallId });
      const { records } = await client.records.list({ baseId: projectsId, fields: ["spent"] });
      const small = records.find((record) => record.id === smallId);
      expect(small?.headCommit.payload).toEqual({ spent: 130 });
      expect(Object.keys(small?.computedFields ?? {})).toEqual(["spent"]);
      expect(withoutReadTime(small?.computedFields?.spent)).toEqual(
        withoutReadTime(whole.computedFields?.spent),
      );
    });

    it.each([false, true])(
      "computes a formula over a lookup whose inputs were not requested (summary: %s)",
      async (summary) => {
        const { records } = await client.records.list({
          baseId: projectsId,
          fields: ["remaining"],
          summary,
        });
        const byId = new Map(records.map((record) => [record.id, record.headCommit.payload]));
        expect(byId.get(launchId)).toEqual({ remaining: 400 });
        expect(byId.get(smallId)).toEqual({ remaining: -10 });
      },
    );

    it("returns a stored formula without its input", async () => {
      const { records } = await client.records.list({ baseId: projectsId, fields: ["tripled"] });
      expect(records.find((record) => record.id === launchId)?.headCommit.payload).toEqual({
        tripled: 1500,
      });
    });

    it("sorts by a number field that is not returned", async () => {
      const { records } = await client.records.list({
        baseId: projectsId,
        fields: ["name"],
        sort: { fieldSlug: "budget", direction: "asc" },
      });
      expect(names(records)).toEqual(["Small", "Launch"]);
      expect(records.map(keys)).toEqual([["name"], ["name"]]);
    });

    it.each([false, true])(
      "sorts by a read-time formula that is not returned (summary: %s)",
      async (summary) => {
        const { records } = await client.records.list({
          baseId: projectsId,
          fields: ["name"],
          summary,
          sort: { fieldSlug: "remaining", fieldType: "number", direction: "asc" },
        });
        expect(names(records)).toEqual(["Small", "Launch"]);
        expect(records.map(keys)).toEqual([["name"], ["name"]]);
      },
    );

    it("filters by a field that is not returned", async () => {
      const { records } = await client.records.list({
        baseId: projectsId,
        fields: ["name"],
        valueFilters: [{ fieldSlug: "status", operator: "eq", value: "c_done" }],
      });
      expect(names(records)).toEqual(["Small"]);
    });

    it("keeps paging with a cursor", async () => {
      const first = await client.records.list({ baseId: projectsId, fields: ["name"], limit: 1 });
      expect(first.nextCursor).not.toBeNull();
      const second = await client.records.list({
        baseId: projectsId,
        fields: ["name"],
        limit: 1,
        cursor: first.nextCursor ?? undefined,
      });
      expect([...names(first.records), ...names(second.records)].sort()).toEqual([
        "Launch",
        "Small",
      ]);
    });

    it("includes a reverse relation column only when it is requested", async () => {
      const without = await client.records.list({ baseId: expensesId, fields: ["name"] });
      for (const record of without.records) expect(keys(record)).toEqual(["name"]);

      const withReverse = await client.records.list({
        baseId: expensesId,
        fields: ["name", "projects"],
      });
      const train = withReverse.records.find((record) => record.id === trainId);
      expect([...((train?.headCommit.payload.projects as string[]) ?? [])].sort()).toEqual(
        [launchId, smallId].sort(),
      );
    });

    it("refuses a slug the Base does not have, naming the ones it does", async () => {
      await expect(
        client.records.list({ baseId: projectsId, fields: ["name", "nmae"] }),
      ).rejects.toThrow(/Unknown field in fields: nmae\. This Base has: .*name/);
    });

    it("refuses `fields` without a Base", async () => {
      await expect(client.records.list({ fields: ["name"] })).rejects.toThrow(
        /fields requires baseId/,
      );
    });
  });

  describe("records.listPage", () => {
    it("projects a full page", async () => {
      const page = await client.records.listPage({ baseId: projectsId, fields: ["name"] });
      expect(page.total).toBe(2);
      expect(page.records.map(keys)).toEqual([["name"], ["name"]]);
    });

    it("projects a table page, including its schema and computed values", async () => {
      const page = await client.records.listPage({
        baseId: projectsId,
        listMode: "table",
        fields: ["name", "spent"],
      });
      const launch = page.records.find((record) => record.id === launchId);
      expect(launch?.headCommit.payload).toEqual({ name: "Launch", spent: 100 });
      expect(launch?.base.fields.map((field) => field.slug).sort()).toEqual(["name", "spent"]);
      expect(Object.keys(launch?.computedFields ?? {})).toEqual(["spent"]);
    });

    it("finds by a field that is not returned", async () => {
      const page = await client.records.listPage({
        baseId: projectsId,
        fields: ["name"],
        find: { query: "kestrel" },
      });
      expect(page.total).toBe(1);
      expect(names(page.records)).toEqual(["Launch"]);
      expect(page.records.map(keys)).toEqual([["name"]]);
    });

    it("filters by a read-time formula that is not returned", async () => {
      const page = await client.records.listPage({
        baseId: projectsId,
        fields: ["name"],
        filters: [{ fieldSlug: "remaining", operator: "equals", value: "-10" }],
      });
      expect(page.total).toBe(1);
      expect(names(page.records)).toEqual(["Small"]);
    });
  });

  describe("archived records", () => {
    it("projects the archived listing too", async () => {
      const doomed = await create(projectsId, { name: "Doomed", secret: "osprey" });
      await client.records.changeRequest({
        operation: "delete",
        recordId: doomed,
        autoMerge: true,
      } as never);
      const { records } = await client.records.list({
        baseId: projectsId,
        status: "archived",
        fields: ["name"],
      });
      expect(names(records)).toEqual(["Doomed"]);
      expect(records.map(keys)).toEqual([["name"]]);
    });
  });

  describe("records.getMany", () => {
    it("returns the records in request order and reports unknown ids", async () => {
      const result = await client.records.getMany({
        recordIds: [smallId, "rec_missing", launchId, smallId],
      });
      expect(result.records.map((record) => record.id)).toEqual([smallId, launchId]);
      expect(result.missingIds).toEqual(["rec_missing"]);
      expect(withoutReadTime(result.records[1])).toEqual(
        withoutReadTime(await client.records.get({ recordId: launchId })),
      );
    });

    it("compacts long values with summary", async () => {
      const result = await client.records.getMany({ recordIds: [launchId], summary: true });
      expect(result.records[0]?.headCommit.payload.notes).not.toBe(LONG_NOTES);
    });
  });

  describe("over /api/v1", () => {
    it("accepts `fields` as a comma-separated query parameter", async () => {
      const { status, body } = await get(`/records?baseId=${projectsId}&fields=name,status`);
      expect(status).toBe(200);
      for (const record of body.records as RecordRow[]) {
        expect(keys(record)).toEqual(["name", "status"]);
      }
    });

    it("accepts a single field, and the bracket encoding", async () => {
      const single = await get(`/records/page?baseId=${projectsId}&fields=name`);
      expect(single.status).toBe(200);
      expect((single.body.records as RecordRow[]).map(keys)).toEqual([["name"], ["name"]]);

      const bracket = await get(`/records?baseId=${projectsId}&fields[0]=name&fields[1]=budget`);
      expect(bracket.status).toBe(200);
      for (const record of bracket.body.records as RecordRow[]) {
        expect(keys(record)).toEqual(["budget", "name"]);
      }
    });

    it("serves the batched read by comma-separated ids", async () => {
      const { status, body } = await get(
        `/records/batch?recordIds=${launchId},${smallId},rec_missing&summary=true`,
      );
      expect(status).toBe(200);
      expect((body.records as RecordRow[]).map((record) => record.id)).toEqual([launchId, smallId]);
      expect(body.missingIds).toEqual(["rec_missing"]);
      expect((body.records as RecordRow[])[0]?.headCommit.payload.notes).not.toBe(LONG_NOTES);
    });

    it("serves the batched read for a single id", async () => {
      const { status, body } = await get(`/records/batch?recordIds=${launchId}`);
      expect(status).toBe(200);
      expect((body.records as RecordRow[]).map((record) => record.id)).toEqual([launchId]);
    });

    it("refuses more than 100 ids", async () => {
      const ids = Array.from({ length: 101 }, (_, index) => `rec_${index}`).join(",");
      const { status } = await get(`/records/batch?recordIds=${ids}`);
      expect(status).toBe(400);
    });
  });
});
