import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type BusabaseContext, runWithBusabaseContext } from "../src/context";
import { getPgliteClient } from "../src/db";
import { rootNodeIdForSpace } from "../src/logic/kernel";
import { busabaseRouter } from "../src/router";

/**
 * What waits for somebody is asked all day: by every open page, and by every agent
 * at the start of every task. On 2026-12-29 one of its queries took the production
 * database down: right, but priced so high that PostgreSQL compiled it on every call.
 *
 * So this looks at the price and not at the time. Above `jit_above_cost` (100,000
 * unless somebody changed it) a query is compiled, whatever it finds.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "cost-space";
const KIM = "cost-kim";
const LEE = "cost-lee";
const JIT_ABOVE_COST = 100_000;

describe("asking what waits stays cheap", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;

  const as = <T>(actorId: string, fn: () => Promise<T>, extra: Partial<BusabaseContext> = {}) =>
    runWithBusabaseContext(
      {
        spaceId: SPACE,
        actorId,
        isSpaceManager: false,
        permissionLevel: "write",
        resolveUsers: async () => new Map(),
        ...extra,
      } as BusabaseContext,
      fn,
    );

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-waiting-cost-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-waiting-cost-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local://${storageDir}`;
    client = createRouterClient(busabaseRouter);
    await as(LEE, () => client.nodes.list({}), { isSpaceManager: true, permissionLevel: "manage" });
    const root = rootNodeIdForSpace(SPACE);
    // A space people work in: 5000 pages, half of them closed to Kim, and a month of talk.
    await (await getPgliteClient()).exec(`
      -- PGLite switches these off. A server has them, and they decide the price.
      ${["seqscan", "bitmapscan", "hashjoin", "mergejoin", "hashagg", "material", "sort"].map((way) => `set enable_${way} = on;`).join(" ")}
      insert into busabase_nodes(id, space_id, parent_id, type, slug, name, effective_visibility)
        select 'nod_cost_' || g, '${SPACE}', '${root}', 'folder', 'c' || g, 'Folder ' || g, case when g % 2 = 0 then 'private' end
        from generate_series(1, 5000) g;
      insert into busabase_change_requests(id, space_id, target_type, node_id, status, submitted_by)
        select 'crq_cost_' || g, '${SPACE}', 'node', 'nod_cost_' || g, 'in_review', '${LEE}' from generate_series(1, 600) g;
      insert into busabase_commits(id, space_id, payload, author)
        select 'cmt_cost_' || g, '${SPACE}', '{}', '${LEE}' from generate_series(1, 600) g;
      insert into busabase_operations(id, space_id, change_request_id, node_id, operation, head_commit_id, position)
        select 'opr_cost_' || g, '${SPACE}', 'crq_cost_' || g, 'nod_cost_' || g, 'node_rename', 'cmt_cost_' || g, 0 from generate_series(1, 600) g;
      insert into busabase_audit_events(id, space_id, action, actor_id, node_id, change_request_id, metadata, created_at)
        select 'aud_cost_' || g, '${SPACE}', case when g % 2 = 0 then 'doc.updated' else 'change_request.merged' end, '${LEE}',
          case when g % 2 = 0 then 'nod_cost_' || n end, case when g % 2 = 1 then 'crq_cost_' || n end, '{}', now() - g * interval '1 minute'
        from generate_series(1, 6000) g, lateral (select 1 + g % 600 as n) x;
      insert into busabase_comments(id, space_id, subject_type, subject_id, change_request_id, node_id, author_id, body, created_at)
        select 'com_cost_' || g, '${SPACE}', (case when g % 3 = 0 then 'node' else 'change_request' end)::busabase_comment_subject,
          case when g % 3 = 0 then 'nod_cost_' else 'crq_cost_' end || n, case when g % 3 <> 0 then 'crq_cost_' || n end, case when g % 3 = 0 then 'nod_cost_' || n end,
          case when g % 5 = 0 then '${KIM}' else '${LEE}' end, 'What about this?', now() - g * interval '15 minutes'
        from generate_series(1, 2500) g, lateral (select 1 + g % 600 as n) x;
      -- Every newer one that Kim may not open names Kim, and so do a few that Kim may.
      insert into busabase_comment_mentions(id, comment_id, target_type, target_id, start_offset, end_offset)
        select 'com_mention_' || g, 'com_cost_' || g, 'member', '${KIM}', 0, 4 from generate_series(1, 2500) g
        where g % 5 <> 0 and ((1 + g % 600) % 2 = 0 or g > 2300);
      insert into busabase_comment_mentions(id, comment_id, target_type, target_id, start_offset, end_offset)
        select 'com_asked_' || g, 'com_cost_' || g, 'member', '${LEE}', 0, 4 from generate_series(5, 2500, 5) g;
      analyze;
    `);
  }, 120_000);

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  /** The most PostgreSQL thinks any query of `ask` costs. */
  const highestPrice = async (ask: () => Promise<unknown>) => {
    const database = await getPgliteClient();
    const sent: { query: string; params: unknown[] }[] = [];
    const spy = vi.spyOn(database, "query").mockImplementation(((
      query: string,
      params: unknown[],
      options: never,
    ) => {
      sent.push({ query, params });
      return Object.getPrototypeOf(database).query.call(database, query, params, options);
    }) as never);
    try {
      await ask();
    } finally {
      spy.mockRestore();
    }
    let highest = { cost: 0, query: "" };
    for (const { params, query } of sent) {
      if (!/^\s*(select|with)/i.test(query)) continue;
      const { rows } = await database.query<{ "QUERY PLAN": [{ Plan: { "Total Cost": number } }] }>(
        `explain (format json) ${query}`,
        params as never,
      );
      const cost = rows[0]?.["QUERY PLAN"][0].Plan["Total Cost"] ?? 0;
      if (cost > highest.cost) highest = { cost, query };
    }
    expect(sent.length).toBeGreaterThan(0);
    return highest;
  };

  it("sees a price, also a high one", async () => {
    const database = await getPgliteClient();
    const { cost } = await highestPrice(() =>
      database.query("select count(*) from busabase_comments a, busabase_comments b", []),
    );
    expect(cost).toBeGreaterThan(JIT_ABOVE_COST / 2);
  });

  it.each([
    ["the list", () => client.waiting.list({})],
    // As if this space were one of the others: then there is something to count in it.
    [
      "the numbers of the other spaces",
      () => client.waiting.list({ scope: "everywhere", limit: 1 }),
    ],
    ["the reminder every agent gets with its instructions", () => client.spaceInstructions.get()],
    ["what somebody took part in", () => client.comments.listDiscussions({ view: "joined" })],
    ["the open discussions", () => client.comments.listDiscussions({ view: "open" })],
    ["the mentions", () => client.comments.listMentions({ page: 1, pageSize: 20 })],
    [
      "the comments of one page",
      () => client.comments.list({ subjectType: "node", subjectId: "nod_cost_3" }),
    ],
    ["the activity feed", () => client.activity.listPaged({ limit: 50 })],
    ["the audit list", () => client.auditEvents.list({ limit: 50 })],
    ["the activity of one page", () => client.activity.listForNode({ nodeId: "nod_cost_3" })],
  ])("%s", async (_what, ask) => {
    for (const isSpaceManager of [false, true]) {
      const { cost, query } = await as(KIM, () => highestPrice(ask), {
        isSpaceManager,
        waiting: { otherSpaces: async () => [{ id: SPACE, name: "Cost" }], space: () => null },
      } as unknown as Partial<BusabaseContext>);
      expect(cost, query.slice(0, 300)).toBeLessThan(JIT_ABOVE_COST);
    }
  });

  it("counts in the other spaces what is still open there", async () => {
    const { needsYou } = await as(
      KIM,
      () => client.waiting.list({ scope: "everywhere", limit: 1 }),
      {
        waiting: { otherSpaces: async () => [{ id: SPACE, name: "Cost" }], space: () => null },
      } as unknown as Partial<BusabaseContext>,
    );
    expect(needsYou.inOtherSpaces[0]?.count).toBeGreaterThan(20);
  });

  it("still finds what may be opened behind hundreds that may not", async () => {
    const { needsYou } = await as(KIM, () => client.waiting.list({ limit: 50 }));
    const comments = needsYou.items.filter(({ kind }) => kind === "comment");
    expect(comments.length).toBeGreaterThan(20);
    for (const { comment } of comments) {
      const on = Number(comment?.subjectId.replace(/^\D+/, ""));
      expect(on % 2).toBe(1);
    }
  });
});
