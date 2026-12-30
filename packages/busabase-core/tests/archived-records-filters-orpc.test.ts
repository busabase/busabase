/**
 * `records.list({ status: "archived" })` takes the same conditions as the live table.
 * It used to drop `valueFilters`, `filters` and `sort` in silence and answer with the
 * newest page of the trash, so "was this company archived?" came back with twenty
 * companies that had nothing to do with it.
 *
 * Every condition is asked of both statuses over the same rows, one half archived:
 * the trash has to answer what the live table answers, for its own rows.
 */
import { createRouterClient } from "@orpc/server";
import { beforeAll, describe, expect, it } from "vitest";
import { busabaseRouter } from "../src/router";
import { seedScenario } from "./helpers/seed-scenario";

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type ListInput = NonNullable<Parameters<Client["records"]["list"]>[0]>;

const ROWS = [
  { name: "alpha", score: 90, due: "2026-01-10T00:00:00.000Z", stage: "won", done: true },
  { name: "bravo", score: 0, due: "2026-02-20T00:00:00.000Z", stage: "open", done: false },
  { name: "charlie", score: -5, due: "2026-03-30T00:00:00.000Z", stage: "won", done: false },
  { name: "delta", score: 42, due: "2026-04-15T00:00:00.000Z", stage: "lost", done: true },
  // Everything but the name left out: in no comparison, and last in every sort.
  { name: "echo" },
];

describe("records.list on archived records", () => {
  const client = createRouterClient(busabaseRouter);
  let baseId = "";

  beforeAll(async () => {
    await seedScenario("archived-filters");
    const base = await client.bases.create({
      slug: "leads",
      name: "Leads",
      autoMerge: true,
      fields: [
        { slug: "name", name: "Name", type: "text", required: true, options: {} },
        { slug: "score", name: "Score", type: "number", options: {} },
        { slug: "due", name: "Due", type: "date", options: {} },
        { slug: "done", name: "Done", type: "checkbox", options: {} },
        {
          slug: "stage",
          name: "Stage",
          type: "select",
          options: {
            choices: [
              { id: "open", name: "Open" },
              { id: "won", name: "Won" },
              { id: "lost", name: "Lost" },
            ],
          },
        },
      ],
    });
    baseId = base.id;
    // The same rows twice; the second set goes to the trash.
    for (const prefix of ["live", "old"]) {
      await client.bases.createBulkChangeRequest({
        baseId,
        records: ROWS.map((row) => ({ ...row, name: `${prefix} ${row.name}` })),
        autoMerge: true,
      });
    }
    const { records } = await client.records.list({ baseId, limit: 100 });
    for (const record of records) {
      if (!String(record.headCommit.payload.name).startsWith("old ")) continue;
      await client.records.changeRequest({
        operation: "delete",
        recordId: record.id,
        autoMerge: true,
      });
    }
  });

  const names = async (input: Omit<ListInput, "baseId">) => {
    const { records } = await client.records.list({ baseId, limit: 100, ...input });
    for (const record of records) expect(record.status).toBe(input.status ?? "active");
    return records.map((record) => String(record.headCommit.payload.name));
  };
  /** The same question to both; answers without the prefix, in the order given. */
  const both = async (input: Omit<ListInput, "baseId" | "status">) => {
    const live = (await names(input)).map((name) => name.replace("live ", ""));
    const archived = (await names({ ...input, status: "archived" })).map((name) =>
      name.replace("old ", ""),
    );
    return { live, archived };
  };

  it.each<[string, NonNullable<ListInput["valueFilters"]>, string[]]>([
    ["a number", [{ fieldSlug: "score", operator: "gte", value: 42 }], ["alpha", "delta"]],
    ["zero", [{ fieldSlug: "score", operator: "eq", value: 0 }], ["bravo"]],
    [
      "a date",
      [{ fieldSlug: "due", operator: "lt", value: "2026-03-01T00:00:00.000Z" }],
      ["alpha", "bravo"],
    ],
    ["a select", [{ fieldSlug: "stage", operator: "eq", value: "won" }], ["alpha", "charlie"]],
    ["a checkbox", [{ fieldSlug: "done", operator: "eq", value: true }], ["alpha", "delta"]],
    [
      "two at once",
      [
        { fieldSlug: "stage", operator: "eq", value: "won" },
        { fieldSlug: "score", operator: "gt", value: 0 },
      ],
      ["alpha"],
    ],
    [
      "either of two",
      [
        {
          any: [
            { fieldSlug: "stage", operator: "eq", value: "lost" },
            { fieldSlug: "stage", operator: "eq", value: "open" },
          ],
        },
      ],
      ["bravo", "delta"],
    ],
  ])("narrows by %s", async (_name, valueFilters, expected) => {
    const { live, archived } = await both({ valueFilters });
    expect(archived.toSorted()).toEqual(expected);
    expect(live.toSorted()).toEqual(expected);
  });

  it("finds one by its exact name, and nothing when only a live record has it", async () => {
    const byName = (value: string) =>
      names({
        status: "archived",
        valueFilters: [{ fieldSlug: "name", operator: "eq", value }],
      });
    expect(await byName("old delta")).toEqual(["old delta"]);
    expect(await byName("live delta")).toEqual([]);
    expect(await byName("nobody")).toEqual([]);
  });

  it("narrows by a view filter", async () => {
    const { live, archived } = await both({
      filters: [{ fieldSlug: "stage", operator: "equals", value: "Won" }],
    });
    expect(archived.toSorted()).toEqual(["alpha", "charlie"]);
    expect(live.toSorted()).toEqual(["alpha", "charlie"]);
  });

  it.each([
    ["asc", ["charlie", "bravo", "delta", "alpha", "echo"]],
    ["desc", ["alpha", "delta", "bravo", "charlie", "echo"]],
  ] as const)("sorts %s, and pages without a gap", async (direction, expected) => {
    const sort = { fieldSlug: "score", direction };
    expect(await both({ sort })).toEqual({ live: expected, archived: expected });

    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.records.list({
        baseId,
        status: "archived",
        sort,
        limit: 2,
        cursor,
      });
      paged.push(...page.records.map((record) => String(record.headCommit.payload.name)));
      cursor = page.nextCursor ?? undefined;
    } while (cursor && paged.length < 20);
    expect(paged).toEqual(expected.map((name) => `old ${name}`));
  });

  it("fills a page with matches only, and pages on through them", async () => {
    const input = {
      baseId,
      status: "archived" as const,
      limit: 1,
      valueFilters: [{ fieldSlug: "stage", operator: "eq" as const, value: "won" }],
    };
    const first = await client.records.list(input);
    const second = await client.records.list({ ...input, cursor: first.nextCursor ?? undefined });
    expect(
      [...first.records, ...second.records]
        .map((record) => record.headCommit.payload.name)
        .toSorted(),
    ).toEqual(["old alpha", "old charlie"]);
    expect(second.nextCursor).toBeNull();
  });

  it("refuses what it cannot answer, instead of leaving it out", async () => {
    const eq = (fieldSlug: string) => [{ fieldSlug, operator: "eq" as const, value: "x" }];
    await expect(names({ status: "archived", valueFilters: eq("nope") })).rejects.toThrow(
      'no field "nope"',
    );
    await expect(
      client.records.list({ status: "archived", valueFilters: eq("name") }),
    ).rejects.toThrow("requires baseId");
  });

  it("lists the whole trash when nothing is asked", async () => {
    expect((await names({ status: "archived" })).toSorted()).toEqual(
      ROWS.map((row) => `old ${row.name}`),
    );
    expect((await names({})).toSorted()).toEqual(ROWS.map((row) => `live ${row.name}`));
  });
});
