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
 * The activity feed and the audit list look at the newest 2000 rows one by one and read
 * the whole space only when those do not fill the page (`logic/newest-first.ts`).
 *
 * Here everything Lee did lately, more than that and all at the same moment, as an import
 * does, is on a page closed to Kim. What Kim may see is older.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "newest-space";
const KIM = "newest-kim";
const LEE = "newest-lee";
const HIDDEN = 2_300;
const OPEN = 30;

describe("the newest a person may see", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;

  const as = <T>(actorId: string, fn: () => Promise<T>, isSpaceManager = false) =>
    runWithBusabaseContext(
      {
        spaceId: SPACE,
        actorId,
        isSpaceManager,
        permissionLevel: isSpaceManager ? "manage" : "write",
        resolveUsers: async () => new Map(),
      } as BusabaseContext,
      fn,
    );

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-newest-first-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-newest-first-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local://${storageDir}`;
    client = createRouterClient(busabaseRouter);
    await as(LEE, () => client.nodes.list({}), true);
    const root = rootNodeIdForSpace(SPACE);
    await (await getPgliteClient()).exec(`
      insert into busabase_nodes(id, space_id, parent_id, type, slug, name, effective_visibility) values
        ('nod_open', '${SPACE}', '${root}', 'base', 'open', 'Open', null),
        ('nod_closed', '${SPACE}', '${root}', 'base', 'closed', 'Closed', 'private');
      insert into busabase_bases(id, space_id, node_id, slug, name) values
        ('bse_open', '${SPACE}', 'nod_open', 'open', 'Open'), ('bse_closed', '${SPACE}', 'nod_closed', 'closed', 'Closed');
      create temp table made as
        select 'o' || lpad(g::text, 5, '0') as n, 'open' as place, timestamp '2026-01-01' + g * interval '1 minute' as at from generate_series(1, ${OPEN}) g
        union all select 'h' || lpad(g::text, 5, '0'), 'closed', timestamp '2026-02-01' from generate_series(1, ${HIDDEN}) g;
      insert into busabase_change_requests(id, space_id, base_id, node_id, status, submitted_by, created_at, updated_at)
        select 'crq_' || n, '${SPACE}', 'bse_' || place, 'nod_' || place, 'merged', '${LEE}', at, at from made;
      insert into busabase_commits(id, space_id, base_id, payload, author, created_at)
        select 'cmt_' || n, '${SPACE}', 'bse_' || place, '{}', '${LEE}', at from made;
      insert into busabase_operations(id, space_id, change_request_id, base_id, node_id, operation, head_commit_id, position, created_at, updated_at)
        select 'opr_' || n, '${SPACE}', 'crq_' || n, 'bse_' || place, 'nod_' || place, 'record_create', 'cmt_' || n, 0, at, at from made;
      insert into busabase_records(id, space_id, base_id, head_commit_id, status, created_by, created_at, updated_at)
        select 'rec_' || n, '${SPACE}', 'bse_' || place, 'cmt_' || n, 'active', '${LEE}', at, at from made;
      insert into busabase_audit_events(id, space_id, action, actor_id, base_id, record_id, metadata, created_at)
        select 'aud_' || n, '${SPACE}', 'record.viewed', '${LEE}', 'bse_' || place, 'rec_' || n, '{}', at from made;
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

  const newestFirst = (prefix: string) =>
    Array.from({ length: OPEN }, (_, i) => `${prefix}_o${String(OPEN - i).padStart(5, "0")}`);

  const readFeed = async () => {
    const seen: Record<string, string[]> = {};
    let cursor: string | undefined;
    do {
      const { items, nextCursor } = await client.activity.listPaged({ limit: 25, cursor });
      for (const item of items) {
        const id =
          item.kind === "operation"
            ? item.operationId
            : item.kind === "record"
              ? item.record.id
              : item.kind === "audit"
                ? item.auditEvent.id
                : item.changeRequest.id;
        seen[item.kind] = [...(seen[item.kind] ?? []), id];
      }
      cursor = nextCursor ?? undefined;
    } while (cursor);
    return seen;
  };

  it("is found in the activity feed behind thousands of newer ones, page by page", async () => {
    expect(await as(KIM, readFeed)).toEqual({
      change_request: newestFirst("crq"),
      operation: newestFirst("opr"),
      record: newestFirst("rec"),
      audit: newestFirst("aud"),
    });
  });

  it("is found in the audit list", async () => {
    const events = await as(KIM, () => client.auditEvents.list({ limit: 100 }));
    expect(events.map(({ id }) => id)).toEqual(newestFirst("aud"));
  });

  it("asks for the whole space only when the newest do not fill the page", async () => {
    const database = await getPgliteClient();
    const whole = async (actorId: string, isSpaceManager: boolean) => {
      const spy = vi.spyOn(database, "query");
      try {
        await as(actorId, () => client.auditEvents.list({ limit: 20 }), isSpaceManager);
        return spy.mock.calls.filter(([query]) => query.includes("interval '0'")).length;
      } finally {
        spy.mockRestore();
      }
    };
    expect(await whole(LEE, true)).toBe(0);
    expect(await whole(KIM, false)).toBe(1);
  });
});
