import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { LOCAL_SPACE_ID, runWithBusabaseContext } from "../src/context";
import { busabaseBases, busabaseFieldValues, busabaseRecords } from "../src/db/schema";
import { busabaseRouter } from "../src/router";
import { seedScenario } from "./helpers/seed-scenario";

const asManager = <T>(fn: () => Promise<T>) =>
  runWithBusabaseContext({ spaceId: LOCAL_SPACE_ID, actorId: "alice", isSpaceManager: true }, fn);
const queries = () => import("../src/domains/base/logic/queries");
const raw = createRouterClient(busabaseRouter);
let fixture: Awaited<ReturnType<typeof seedScenario>>;
let sequence = 0;
let sourceBaseId = "";
let sourceRecordId = "";

const createRecord = async (baseId: string, fields: Record<string, unknown>) => {
  const result = await raw.bases.createChangeRequest({ baseId, fields, autoMerge: true });
  if (!result.materialized) throw new Error("Expected a materialized record");
  return result.id;
};

beforeAll(async () => {
  fixture = await seedScenario("record-field-get-active");
  await asManager(async () => {
    const source = await raw.bases.create({
      slug: "field-get-source",
      name: "Source",
      fields: [{ slug: "amount", name: "Amount", type: "number" }],
      autoMerge: true,
    });
    if (!source.materialized) throw new Error("Expected a materialized base");
    sourceBaseId = source.id;
    sourceRecordId = await createRecord(source.id, { amount: 42 });
  });
});

// Exercise both real SQL selection paths against an isolated migrated PGlite DB.
// The lookup value is computed from a relation; no query or hydration is mocked.
describe.each([false, true])("exact field lookup (dynamic=%s)", (dynamic) => {
  const setup = async () => {
    const base = await raw.bases.create({
      slug: `field-get-${++sequence}`,
      name: "Exact field lookup",
      fields: dynamic
        ? [
            {
              slug: "source",
              name: "Source",
              type: "relation",
              options: { targetBaseId: sourceBaseId },
            },
            {
              slug: "key",
              name: "Key",
              type: "lookup",
              options: {
                lookup: { relationFieldSlug: "source", targetFieldSlug: "amount", rollup: "sum" },
              },
            },
          ]
        : [{ slug: "key", name: "Key", type: "text" }],
      autoMerge: true,
    });
    if (!base.materialized) throw new Error("Expected a materialized base");
    const create = () =>
      createRecord(base.id, dynamic ? { source: [sourceRecordId] } : { key: "42" });
    const selector = { baseId: base.id, fieldSlug: "key", valueText: "42" };
    const lookup = async () => (await queries()).getRecordByField(selector);
    return { base, create, selector, lookup };
  };

  it("returns an exact active match and preserves base and value isolation", () =>
    asManager(async () => {
      const first = await setup();
      const id = await first.create();
      const second = await setup();
      await second.create();
      expect((await raw.records.get(first.selector)).id).toBe(id);
      expect(
        await (await queries()).getRecordByField({ ...first.selector, valueText: "missing" }),
      ).toBeNull();
      expect(
        await (await queries()).getRecordByField({ ...first.selector, baseId: "missing" }),
      ).toBeNull();
    }));

  it("ignores a newer archived duplicate before selecting the active match", () =>
    asManager(async () => {
      const { create, lookup, selector } = await setup();
      const active = await create();
      const archived = await create();
      await raw.records.changeRequest({ operation: "delete", recordId: archived, autoMerge: true });
      // Make ordering deterministic even on clocks with coarse timestamp precision.
      await fixture.db
        .update(busabaseFieldValues)
        .set({ createdAt: new Date("2099-01-01") })
        .where(eq(busabaseFieldValues.recordId, archived));
      expect((await lookup())?.id).toBe(active);
      expect((await raw.records.get(selector)).id).toBe(active);
      const matches = await (await queries()).listRecordsByFieldText({ ...selector, limit: 1 });
      expect(matches.map((record) => record.id)).toEqual([active]);
    }));

  it("returns null for archive-only matches while explicit ID reads still work", () =>
    asManager(async () => {
      const { create, lookup, selector } = await setup();
      const archived = await create();
      await raw.records.changeRequest({ operation: "delete", recordId: archived, autoMerge: true });
      expect(await lookup()).toBeNull();
      await expect(raw.records.get(selector)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await raw.records.get({ recordId: archived })).status).toBe("archived");
    }));

  it.each(["archivedAt", "deletedAt"] as const)("excludes a base with %s", (column) =>
    asManager(async () => {
      const { base, create, lookup } = await setup();
      await create();
      expect(await lookup()).not.toBeNull();
      await fixture.db
        .update(busabaseBases)
        .set({ [column]: new Date() })
        .where(eq(busabaseBases.id, base.id));
      expect(await lookup()).toBeNull();
    }),
  );

  it("preserves visibility and space isolation", () =>
    asManager(async () => {
      const { base, create, lookup } = await setup();
      const id = await create();
      await raw.nodes.updateVisibility({ nodeId: base.nodeId, visibility: "private" });
      expect((await lookup())?.id).toBe(id);
      expect(
        await runWithBusabaseContext(
          {
            spaceId: LOCAL_SPACE_ID,
            actorId: "bob",
            isSpaceManager: false,
            permissionLevel: "read",
          },
          lookup,
        ),
      ).toBeNull();
      // An otherwise matching record cannot cross the current space boundary.
      await fixture.db
        .update(busabaseRecords)
        .set({ spaceId: "other-space" })
        .where(eq(busabaseRecords.id, id));
      expect(await lookup()).toBeNull();
    }));
});

it("ignores deleted static projections before LIMIT", () =>
  asManager(async () => {
    const base = await raw.bases.create({
      slug: "deleted-field-get",
      name: "Deleted projection",
      fields: [{ slug: "key", name: "Key", type: "text" }],
      autoMerge: true,
    });
    if (!base.materialized) throw new Error("Expected a materialized base");
    const active = await createRecord(base.id, { key: "same" });
    const deleted = await createRecord(base.id, { key: "same" });
    await fixture.db
      .update(busabaseFieldValues)
      .set({ deletedAt: new Date(), createdAt: new Date("2099-01-01") })
      .where(
        and(eq(busabaseFieldValues.recordId, deleted), eq(busabaseFieldValues.fieldSlug, "key")),
      );
    const selector = { baseId: base.id, fieldSlug: "key", valueText: "same" };
    expect((await raw.records.get(selector)).id).toBe(active);
    await fixture.db
      .update(busabaseFieldValues)
      .set({ deletedAt: new Date() })
      .where(eq(busabaseFieldValues.recordId, active));
    expect(await (await queries()).getRecordByField(selector)).toBeNull();
  }));
