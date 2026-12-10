import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { busabaseRouter } from "../src/router";

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type ListedRecord = { id: string; headCommit: { payload: Record<string, unknown> } };

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");

// Created one at a time in THIS order, so under the default order (createdAt
// desc) the target is the LAST row and never on a 3-row first page. A filter
// the server silently skips therefore cannot pass for one it applied.
const CLASSMATES: { name: string; verified?: boolean; donation?: number }[] = [
  { name: "Zhang Target", donation: 1234 },
  { name: "Li One", verified: true },
  { name: "Wang Two" },
  { name: "Zhao Three", verified: true },
  { name: "Chen Four" },
  { name: "Liu Five" },
];

const names = (records: ListedRecord[]) => records.map((record) => record.headCommit.payload.name);

/**
 * A view `filter` with no `fieldType` — the shape the AirApp SDK examples use —
 * used to be skipped by `records.list`'s push-down: the server handed back the
 * Base's first page unfiltered, with a `nextCursor`, so a "search by name" that
 * narrows one page found nobody past it. The type now comes from the Base's
 * schema for text-like and checkbox fields. `records.listPage`, `records.count`
 * and `records.groupBy` resolve filters against the schema already; they are
 * asserted here so the four stay in agreement.
 */
describe("records filters without fieldType - oRPC integration (PGLite)", () => {
  let client: Client;
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let baseId = "";

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-filter-field-type-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-filter-field-type-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    const base = await client.bases.create({
      slug: "classmates",
      name: "Classmates",
      fields: [
        { slug: "name", name: "Name", type: "text", required: true, options: {} },
        { slug: "verified", name: "Verified", type: "checkbox", required: false, options: {} },
        {
          slug: "donation",
          name: "Donation",
          type: "number",
          required: false,
          // The grid shows "$1,234.00"; the projection stores "1234".
          options: { number: { format: "currency", currency: "USD" } },
        },
      ],
      autoMerge: true,
    });
    baseId = base.id;

    for (const classmate of CLASSMATES) {
      const cr = await client.bases.createBulkChangeRequest({
        baseId,
        records: [classmate],
        message: `Seed ${classmate.name}`,
      });
      await client.changeRequests.review({ changeRequestIds: [cr.id], verdict: "approved" });
      await client.changeRequests.merge({ changeRequestIds: [cr.id] });
      // Distinct createdAt per record, so the default order is the creation order.
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  const byName = { fieldSlug: "name", operator: "contains" as const, value: "Target" };

  it("the target is not on an unfiltered 3-row first page (guards the test itself)", async () => {
    const page = await client.records.list({ baseId, limit: 3 });
    expect(names(page.records)).not.toContain("Zhang Target");
    expect(page.nextCursor).toBeTruthy();
  });

  it("records.list pushes a text filter down when fieldType is omitted", async () => {
    const page = await client.records.list({ baseId, limit: 3, filters: [byName] });
    expect(names(page.records)).toEqual(["Zhang Target"]);
    expect(page.nextCursor).toBeNull();
  });

  it("records.list across the whole space pushes it down too", async () => {
    const page = await client.records.list({ limit: 3, filters: [byName] });
    expect(names(page.records)).toEqual(["Zhang Target"]);
  });

  it("omitting fieldType gives exactly what passing the real type gives", async () => {
    const omitted = await client.records.list({ baseId, limit: 3, filters: [byName] });
    const explicit = await client.records.list({
      baseId,
      limit: 3,
      filters: [{ ...byName, fieldType: "text" }],
    });
    expect(omitted.records.map((record) => record.id)).toEqual(
      explicit.records.map((record) => record.id),
    );
  });

  it("records.list pushes a checkbox is_true filter down when fieldType is omitted", async () => {
    const page = await client.records.list({
      baseId,
      filters: [{ fieldSlug: "verified", operator: "is_true" }],
    });
    expect(names(page.records)).toEqual(["Zhao Three", "Li One"]);
  });

  it("does not fill in a number's type: a formatted value must not drop the matching row", async () => {
    // Pushed down, `contains "1,234"` would be ILIKE '%1,234%' on the stored
    // "1234" and drop the row the caller's own narrowing ("$1,234.00") keeps.
    const page = await client.records.list({
      baseId,
      limit: 50,
      filters: [{ fieldSlug: "donation", operator: "contains", value: "1,234" }],
    });
    expect(names(page.records)).toContain("Zhang Target");
  });

  it("records.listPage, records.count and records.groupBy agree without fieldType", async () => {
    const page = await client.records.listPage({ baseId, filters: [byName] });
    expect(names(page.records)).toEqual(["Zhang Target"]);
    expect(page.total).toBe(1);

    expect(await client.records.count({ baseId, filters: [byName] })).toMatchObject({ total: 1 });

    const grouped = await client.records.groupBy({
      baseId,
      fieldSlug: "verified",
      filters: [{ fieldSlug: "name", operator: "contains", value: "Three" }],
    });
    const total = grouped.groups.reduce((sum, group) => sum + group.count, 0);
    expect(total).toBe(1);
  });
});
