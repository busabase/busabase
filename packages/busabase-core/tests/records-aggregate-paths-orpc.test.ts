import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../src/db";
import { busabaseFieldValues } from "../src/db/schema";
import { PER_RECORD_GROUP_LIMIT } from "../src/domains/base/logic/queries";
import { busabaseRouter } from "../src/router";

/**
 * `records.groupBy` answers from two different queries depending on how many
 * records are in scope — each record's own value for a few, one read of the
 * field joined to the records for many — and `records.count` applies
 * `valueFilters` as intersected id sets. Every other suite works on a handful
 * of records, so this one holds enough of them to reach the joined query, and
 * checks each answer against the same arithmetic done in JavaScript.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type Row = {
  name: string;
  status?: "c_a" | "c_b" | "c_c";
  flag?: boolean;
  amount?: number;
  due: string;
};
type ValueFilter = { fieldSlug: string; operator: string; value: string | number | boolean };
type ValueFilterNode = ValueFilter | { any: ValueFilter[] };

const DATES = ["2026-01-10", "2026-02-10", "2026-03-10"];
const STATUSES = ["c_a", "c_b", "c_c"] as const;
const rows: Row[] = Array.from({ length: PER_RECORD_GROUP_LIMIT + 120 }, (_, i) => ({
  name: `R${i}`,
  // Some records have no status, no flag or no amount at all.
  ...(i % 10 === 9 ? {} : { status: STATUSES[i % 3] }),
  ...(i % 11 === 10 ? {} : { flag: i % 4 === 0 }),
  ...(i % 7 === 6 ? {} : { amount: i }),
  due: DATES[i % 3] as string,
}));

/** A value filter in JavaScript: a record without the field never matches. */
const matchesLeaf = (row: Row, filter: ValueFilter): boolean => {
  const actual = row[filter.fieldSlug as keyof Row];
  if (actual === undefined) return false;
  if (filter.operator === "eq") return actual === filter.value;
  if (filter.operator === "ne") return actual !== filter.value;
  if (filter.operator === "gte") return Number(actual) >= Number(filter.value);
  if (filter.operator === "lt") return Number(actual) < Number(filter.value);
  throw new Error(`unhandled operator ${filter.operator}`);
};
const matching = (nodes: ValueFilterNode[]) =>
  rows.filter((row) =>
    nodes.every((node) =>
      "any" in node ? node.any.some((leaf) => matchesLeaf(row, leaf)) : matchesLeaf(row, node),
    ),
  );

const expectedGroups = (scope: Row[]) => {
  const byStatus = new Map<string | null, Row[]>();
  for (const row of scope) {
    const key = row.status ?? null;
    byStatus.set(key, [...(byStatus.get(key) ?? []), row]);
  }
  return [...byStatus.entries()]
    .sort(([left], [right]) => {
      if (left === null) return 1;
      if (right === null) return -1;
      return left < right ? -1 : 1;
    })
    .map(([value, members]) => {
      const amounts = members.flatMap((row) => (row.amount === undefined ? [] : [row.amount]));
      const sum = amounts.reduce((total, amount) => total + amount, 0);
      return {
        value,
        count: members.length,
        aggregates: {
          "count:amount": amounts.length,
          "sum:amount": amounts.length ? sum : null,
          "avg:amount": amounts.length ? expect.closeTo(sum / amounts.length, 6) : null,
          "min:amount": amounts.length ? Math.min(...amounts) : null,
          "max:amount": amounts.length ? Math.max(...amounts) : null,
        },
      };
    });
};
const ALL_AGGREGATES = (["count", "sum", "avg", "min", "max"] as const).map((fn) => ({
  fn,
  fieldSlug: "amount",
}));

const notFlagged: ValueFilter = { fieldSlug: "flag", operator: "eq", value: false };
const SCOPES: Array<[string, ValueFilterNode[]]> = [
  ["no condition", []],
  ["one condition that keeps most records", [{ fieldSlug: "amount", operator: "gte", value: 3 }]],
  ["one condition that keeps few", [{ fieldSlug: "amount", operator: "lt", value: 40 }]],
  ["a checkbox that some records never set", [notFlagged]],
  ["two conditions", [notFlagged, { fieldSlug: "status", operator: "ne", value: "c_c" }]],
  [
    "an OR",
    [
      {
        any: [
          { fieldSlug: "status", operator: "eq", value: "c_a" },
          { fieldSlug: "status", operator: "eq", value: "c_b" },
        ],
      },
    ],
  ],
  [
    "a condition and an OR",
    [
      { fieldSlug: "amount", operator: "gte", value: 100 },
      {
        any: [
          { fieldSlug: "status", operator: "eq", value: "c_a" },
          notFlagged,
          { fieldSlug: "amount", operator: "lt", value: 130 },
        ],
      },
    ],
  ],
  ["a condition nothing meets", [{ fieldSlug: "amount", operator: "gte", value: 1_000_000 }]],
];

describe("records.count / records.groupBy over more than a handful of records", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let baseId = "";

  const group = (input: Record<string, unknown>, nodes: ValueFilterNode[] = []) =>
    client.records.groupBy({
      baseId,
      ...input,
      ...(nodes.length ? { valueFilters: nodes } : {}),
    } as never);

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(path.resolve(__dirname, "../../../apps/busabase"));
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-aggregate-paths-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-aggregate-paths-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    const base = await client.bases.create({
      slug: "orders",
      name: "Orders",
      fields: [
        { slug: "name", name: "Name", type: "text", required: true, options: {} },
        {
          slug: "status",
          name: "Status",
          type: "select",
          required: false,
          options: { choices: STATUSES.map((id) => ({ id, name: id })) },
        },
        { slug: "flag", name: "Flag", type: "checkbox", required: false, options: {} },
        { slug: "amount", name: "Amount", type: "number", required: false, options: {} },
        { slug: "due", name: "Due", type: "date", required: false, options: {} },
      ],
      autoMerge: true,
    });
    baseId = base.id;
    const bulk = await client.bases.createBulkChangeRequest({
      baseId,
      records: rows,
      message: "Seed orders",
    });
    await client.changeRequests.review({ changeRequestIds: [bulk.id], verdict: "approved" });
    const merged = await client.changeRequests.merge({ changeRequestIds: [bulk.id] });
    expect(merged.results[0]?.ok).toBe(true);
  }, 240_000);

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it("the scopes below fall on both sides of the per-record limit", () => {
    const sizes = SCOPES.map(([, nodes]) => matching(nodes).length);
    expect(sizes.some((size) => size > PER_RECORD_GROUP_LIMIT)).toBe(true);
    expect(sizes.some((size) => size > 0 && size <= PER_RECORD_GROUP_LIMIT)).toBe(true);
    expect(sizes).toContain(0);
  });

  describe.each(SCOPES)("%s", (_label, nodes) => {
    const scope = matching(nodes);

    it("counts the records", async () => {
      const counted = await client.records.count({
        baseId,
        ...(nodes.length ? { valueFilters: nodes } : {}),
      } as never);
      expect(counted).toEqual({ total: scope.length });
    });

    it("counts them per select value", async () => {
      expect(await group({ fieldSlug: "status" }, nodes)).toEqual({
        groups: expectedGroups(scope).map(({ value, count }) => ({ value, count })),
        total: scope.length,
      });
    });

    it("sums, averages and bounds a number per select value", async () => {
      expect(await group({ fieldSlug: "status", aggregates: ALL_AGGREGATES }, nodes)).toEqual({
        groups: expectedGroups(scope),
        total: scope.length,
      });
    });

    it("sums a number with no group field", async () => {
      const amounts = scope.flatMap((row) => (row.amount === undefined ? [] : [row.amount]));
      expect(await group({ aggregates: [{ fn: "sum", fieldSlug: "amount" }] }, nodes)).toEqual({
        groups: scope.length
          ? [
              {
                value: null,
                count: scope.length,
                aggregates: {
                  "sum:amount": amounts.length ? amounts.reduce((a, b) => a + b, 0) : null,
                },
              },
            ]
          : [],
        total: scope.length,
      });
    });
  });

  it("gives a date the same bucket key whichever query answered", async () => {
    const all = await group({ fieldSlug: "due", bucketing: "sql" });
    const few = await group({ fieldSlug: "due", bucketing: "sql" }, [
      { fieldSlug: "amount", operator: "lt", value: 40 },
    ]);
    expect(all.total).toBe(rows.length);
    expect(all.groups.map((entry) => entry.count)).toEqual(
      DATES.map((date) => rows.filter((row) => row.due === date).length),
    );
    expect(few.groups.map((entry) => entry.value)).toEqual(all.groups.map((entry) => entry.value));
  });

  it("counts and sums a record once when it has a stray second value row", async () => {
    const before = await group({ fieldSlug: "status", aggregates: ALL_AGGREGATES });
    const target = await client.records.list({
      baseId,
      limit: 1,
      valueFilters: [{ fieldSlug: "name", operator: "eq", value: "R30" }],
    } as never);
    const recordId = target.records[0]?.id as string;
    const db = await getDb();
    const live = await db
      .select()
      .from(busabaseFieldValues)
      .where(
        and(
          eq(busabaseFieldValues.recordId, recordId),
          inArray(busabaseFieldValues.fieldSlug, ["status", "amount"]),
        ),
      );
    expect(live).toHaveLength(2);
    // What a projection that failed to delete its previous rows leaves behind:
    // a second, older live row per field, holding the old value.
    await db.insert(busabaseFieldValues).values(
      live.map((row) => ({
        ...row,
        id: `${row.id}_stale`,
        valueText: row.fieldSlug === "status" ? "c_b" : "999999",
        valueNumber: row.fieldSlug === "amount" ? 999_999 : null,
        createdAt: new Date("2000-01-01"),
        updatedAt: new Date("2000-01-01"),
      })),
    );
    try {
      expect(await group({ fieldSlug: "status", aggregates: ALL_AGGREGATES })).toEqual(before);
      expect(await group({ fieldSlug: "status" })).toEqual({
        groups: expectedGroups(rows).map(({ value, count }) => ({ value, count })),
        total: rows.length,
      });
    } finally {
      await db.delete(busabaseFieldValues).where(
        inArray(
          busabaseFieldValues.id,
          live.map((row) => `${row.id}_stale`),
        ),
      );
    }
  });
});
