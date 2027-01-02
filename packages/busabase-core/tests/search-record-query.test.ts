import type { PGlite } from "@electric-sql/pglite";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { LOCAL_SPACE_ID, runWithBusabaseContext } from "../src/context";
import * as schema from "../src/db/schema";
import {
  busabaseBases,
  busabaseCommits,
  busabaseFieldValues,
  busabaseNodes,
  busabaseRecords,
} from "../src/db/schema";
import { findRecordMatches } from "../src/logic/search-record-query";
import { busabaseRouter } from "../src/router";
import { seedScenario } from "./helpers/seed-scenario";

const raw = () => createRouterClient(busabaseRouter);
const member = <T>(fn: () => Promise<T>) =>
  runWithBusabaseContext({ spaceId: LOCAL_SPACE_ID, actorId: "reader", isSpaceManager: false }, fn);

describe("record search with existing indexes", () => {
  it("finds short Chinese substrings and treats LIKE metacharacters literally", async () => {
    const { client } = await seedScenario("literal-record-search");
    const base = await client.bases.create({ slug: "literal", name: "Literal" });
    for (const title of ["人工智能帮助", "cost 50%", "snake_case", "C:\\files", "ordinary text"]) {
      await client.records.createChangeRequest({
        baseId: base.id,
        fields: { title },
        mergeImmediately: true,
      });
    }
    for (const [query, expected] of [
      ["人工", "人工智能帮助"],
      ["智", "人工智能帮助"],
      ["%", "cost 50%"],
      ["_", "snake_case"],
      ["\\", "C:\\files"],
    ]) {
      const result = await raw().search({ query, sources: ["records"], limit: 100 });
      expect(result.results.filter((row) => row.kind === "record").map((row) => row.title)).toEqual(
        [expected],
      );
    }
    expect((await raw().search({ query: "不存在", sources: ["records"] })).results).toEqual([]);
    expect((await raw().search({ query: " ", sources: ["records"] })).results).toEqual([]);
  });

  it("keeps short-query pagination, ACL revocation, creator/date and Base narrowing", async () => {
    const { client } = await seedScenario("short-record-acl-pages");
    const base = await client.bases.create({ slug: "inside", name: "Inside" });
    const hidden = await client.bases.create({ slug: "hidden", name: "Hidden" });
    for (let index = 0; index < 4; index++) {
      await client.records.createChangeRequest({
        baseId: base.id,
        fields: { title: `中文 ${index}` },
        submittedBy: "writer",
        mergeImmediately: true,
      });
    }
    await client.records.createChangeRequest({
      baseId: hidden.id,
      fields: { title: "中文 hidden" },
      mergeImmediately: true,
    });
    await raw().nodes.updateVisibility({ nodeId: hidden.nodeId, visibility: "private" });
    const options = {
      query: "中文",
      sources: ["records"] as ["records"],
      sort: "created_asc" as const,
    };
    const all = await member(() => raw().search({ ...options, limit: 100 }));
    expect(all.results.some((row) => row.title.includes("hidden"))).toBe(false);
    const pages = [];
    for (let offset = 0; offset < all.results.length; offset += 2) {
      const page = await member(() => raw().search({ ...options, offset, limit: 2 }));
      pages.push(...page.results);
      expect(page.hasMore).toBe(offset + 2 < all.results.length);
    }
    expect(pages.map((row) => `${row.kind}:${row.id}`)).toEqual(
      all.results.map((row) => `${row.kind}:${row.id}`),
    );
    const scoped = await member(() =>
      raw().search({
        ...options,
        inNodeId: base.nodeId,
        createdBy: all.results.find((row) => row.kind === "record")?.createdBy ?? undefined,
        limit: 100,
        updatedAfter: "2000-01-01T00:00:00.000Z",
      }),
    );
    expect(scoped.results.filter((row) => row.kind === "record")).toHaveLength(4);
    expect(
      (
        await member(() =>
          raw().search({
            ...options,
            updatedBefore: "2000-01-01T00:00:00.000Z",
          }),
        )
      ).results,
    ).toEqual([]);
    await raw().nodes.updateVisibility({ nodeId: base.nodeId, visibility: "private" });
    expect((await member(() => raw().search(options))).results).toEqual([]);
  });

  it("keeps short inputs off the trigram indexes and keeps historical field slugs", async () => {
    const { client, db } = await seedScenario("short-record-query-plan");
    const base = await client.bases.create({ slug: "plans", name: "Plans" });
    await client.records.createChangeRequest({
      baseId: base.id,
      fields: { title: "人工智能 uniqueneedle" },
      mergeImmediately: true,
    });
    const pending = await raw().bases.createChangeRequest({
      baseId: base.id,
      fields: { title: "人工智能 pending" },
      autoMerge: false,
    });
    const pg = (db as unknown as { $client: PGlite }).$client;
    const queries: { query: string; params: unknown[] }[] = [];
    const observedDb = drizzle(pg, {
      schema,
      logger: {
        logQuery(query, params) {
          queries.push({ query, params });
        },
      },
    });
    const search = (query: string) =>
      runWithBusabaseContext(
        {
          db: observedDb,
          spaceId: LOCAL_SPACE_ID,
          isSpaceManager: true,
        },
        () => raw().search({ query, sources: ["records"] }),
      );
    const scans = () => queries.filter(({ query }) => query.includes("strpos("));
    await search("人工");
    // A pattern with no trigrams turns a trigram lookup into a scan of the
    // whole index across every space; short inputs scan with strpos instead.
    const [short] = scans();
    if (!short) throw new Error("Missing actual short-query scan SQL");
    expect(short.query).not.toMatch(/\bi?like\b/i);
    const plan = await pg.query(`explain ${short.query}`, short.params);
    expect(JSON.stringify(plan.rows)).not.toContain("trgm_idx");

    queries.length = 0;
    const long = await search("uniqueneedle");
    expect(long.results.some((row) => row.kind === "record")).toBe(true);

    await db
      .update(busabaseFieldValues)
      .set({ fieldSlug: "historic" })
      .where(eq(busabaseFieldValues.baseId, base.id));
    const history = await raw().search({ query: "hi", sources: ["records"] });
    expect(history.results.some((row) => row.kind === "record")).toBe(true);

    const [record] = await db
      .select({ id: busabaseRecords.id })
      .from(busabaseRecords)
      .where(eq(busabaseRecords.baseId, base.id));
    if (!record) throw new Error("Missing canonical record");
    await db
      .update(busabaseRecords)
      .set({ status: "archived" })
      .where(eq(busabaseRecords.id, record.id));
    const archived = await raw().search({ query: "人工", sources: ["records"] });
    expect(archived.results.some((row) => row.kind === "record" && row.id === record.id)).toBe(
      false,
    );
    // Pending CR projections remain searchable when the canonical record is archived.
    expect(
      archived.results.some((row) => row.kind === "change_request" && row.id === pending.id),
    ).toBe(true);
  });

  it("finds the same values by reading a small space as by asking the indexes", async () => {
    const { client, db } = await seedScenario("record-search-paths");
    const base = await client.bases.create({ slug: "paths", name: "Paths" });
    const [own] = await db.select().from(busabaseBases).where(eq(busabaseBases.id, base.id));
    const [node] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.id, base.nodeId));
    if (!own || !node) throw new Error("Missing seeded Base");
    await db.insert(busabaseNodes).values({ ...node, id: "nod_other", spaceId: "other_space" });
    await db
      .insert(busabaseBases)
      .values({ ...own, id: "bse_other", nodeId: "nod_other", spaceId: "other_space" });
    const at = Date.UTC(2026, 0, 1);
    const values: [id: string, text: string, slug?: string][] = [
      ["1contract", "租赁合同已签"],
      ["2apart", "合作的同事"],
      ["3single", "税"],
      ["4mixed", "关注 A股 走势"],
      ["5slug", "no Chinese here", "合同编号"],
      ["6words", "付款 合同"],
      ["7kana", "データベース"],
      ["8english", "Pricing page, and a page on pricing"],
      ["9reverse", "the page about Pricing"],
    ];
    for (const [spaceId, baseId, prefix] of [
      [own.spaceId, base.id, "own"],
      ["other_space", "bse_other", "oth"],
    ] as const) {
      await db.insert(busabaseCommits).values({
        id: `cmt_${prefix}`,
        spaceId,
        baseId,
        payload: {},
        author: "test",
        createdAt: new Date(at),
      });
      await db.insert(busabaseFieldValues).values(
        values.map(([id, valueText, fieldSlug = "title"], index) => ({
          id: `fvl${(at + index).toString(36)}${prefix}${id}`,
          spaceId,
          baseId,
          commitId: `cmt_${prefix}`,
          fieldSlug,
          fieldType: "text" as const,
          valueText,
          createdAt: new Date(at + index),
          updatedAt: new Date(at + index),
        })),
      );
    }

    for (const [query, expected] of [
      ["合同", ["6words", "5slug", "1contract"]],
      ["税", ["3single"]],
      ["a股", ["4mixed"]],
      ["合同 付款", ["6words"]],
      ["データ", ["7kana"]],
      ["租赁合同", ["1contract"]],
      ["pricing page", ["9reverse", "8english"]],
      ["同合", []],
    ] as const) {
      // Zero sends a space of any size down the path of a large one.
      for (const smallSpaceValues of [undefined, 0]) {
        const found = await findRecordMatches(db, {
          query,
          spaceId: own.spaceId,
          eligibility: eq(busabaseFieldValues.spaceId, own.spaceId),
          rows: 50,
          oldestFirst: false,
          scanUntil: Number.POSITIVE_INFINITY,
          indexTimeoutMs: 5_000,
          // The first step reads one value, so what comes after it has to find the rest.
          chunkRows: 1,
          smallSpaceValues,
        });
        expect(
          found.rows.map((row) => row.id.split("own")[1]),
          `${query}, small space: ${smallSpaceValues !== 0}`,
        ).toEqual(expected);
        expect(found.truncated).toBe(false);
      }
    }
  });
});
