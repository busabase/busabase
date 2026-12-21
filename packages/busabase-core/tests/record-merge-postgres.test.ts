import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRouterClient } from "@orpc/server";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithBusabaseContext } from "../src/context";
import * as schema from "../src/db/schema";
import { mergeChangeRequest } from "../src/logic/cr-lifecycle";
import { busabaseRouter } from "../src/router";

const socket = process.env.BUSABASE_MERGE_TEST_SOCKET;

describe.runIf(socket?.startsWith("/"))("record merge on isolated PostgreSQL", () => {
  const pg = postgres({
    host: socket,
    database: "busabase_merge_test",
    user: "merge_test",
    prepare: false,
    onnotice: () => {},
  });
  const queries: string[] = [];
  const db = drizzle({ client: pg, schema, logger: { logQuery: (query) => queries.push(query) } });
  const spaceId = `merge-test-${Date.now()}`;
  const scoped = <Result>(run: () => Promise<Result>) =>
    runWithBusabaseContext({ db, spaceId, actorId: "tester", isSpaceManager: true }, run);
  const client = createRouterClient(busabaseRouter);
  let baseId: string;
  let recordIds: string[];

  beforeAll(async () => {
    await migrate(db, {
      migrationsFolder: path.resolve(__dirname, "../../../apps/busabase/src/db/migrations"),
    });
    await scoped(async () => {
      const base = await client.bases.create({
        slug: "contacts",
        name: "Contacts",
        autoMerge: true,
        fields: [
          { slug: "name", name: "Name", type: "text", required: true, options: {} },
          { slug: "score", name: "Score", type: "number", options: {} },
        ],
      });
      baseId = base.id;
      await client.bases.createBulkChangeRequest({
        baseId,
        autoMerge: true,
        records: Array.from({ length: 500 }, (_, index) => ({ name: `Name ${index}`, score: 0 })),
      });
      recordIds = (
        await pg`select id from busabase_records where base_id = ${baseId} order by id`
      ).map((row) => row.id);
      expect(recordIds).toHaveLength(500);
    });
  }, 90000);
  afterAll(() => pg.end());

  const propose = async (targets: string[], score: number, idempotencyKey?: string) => {
    const request = await client.bases.createBulkUpdateChangeRequest({
      baseId,
      autoMerge: false,
      idempotencyKey,
      updates: targets.map((recordId) => ({ recordId, fields: { score } })),
    });
    await client.changeRequests.review({ changeRequestIds: [request.id], verdict: "approved" });
    return request.id;
  };

  it(
    "merges 500 partial updates without per-record SQL",
    () =>
      scoped(async () => {
        queries.length = 0;
        const requestId = await propose(recordIds, 42);
        expect(
          queries.filter((query) => query.startsWith('insert into "busabase_operations"')),
        ).toHaveLength(1);
        queries.length = 0;
        const started = performance.now();
        const result = await mergeChangeRequest(requestId);
        const begin = queries.findIndex((query) =>
          query.startsWith('update "busabase_change_requests"'),
        );
        const end = queries.findIndex((query) => query.includes('set "merge_summary"'));
        console.log({
          mergeMs: Math.round(performance.now() - started),
          queries: queries.length,
          claimToSummary: end - begin + 1,
        });
        expect(result.changeRequest.status).toBe("merged");
        const [counts] = await pg`select count(*)::int as total,
      count(*) filter (where values.field_slug = 'score' and values.value_number = 42)::int as changed
      from busabase_field_values as values join busabase_records as records
      on values.record_id = records.id and values.commit_id = records.head_commit_id
      where records.base_id = ${baseId}`;
        expect(counts).toEqual({ total: 1000, changed: 500 });
        expect(begin).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(begin);
        expect(end - begin).toBeLessThan(40);
        expect(
          queries.filter((query) =>
            query.startsWith('select "slug", "type" from "busabase_base_fields"'),
          ),
        ).toHaveLength(1);
      }),
    90000,
  );

  const waitForBlocker = async (pid: number) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const [waiting] = await pg`select pid from pg_stat_activity where datname = current_database()
        and ${pid} = any(pg_blocking_pids(pid))`;
      if (waiting) return waiting.pid;
      await delay(20);
    }
    throw new Error(`No session blocked by ${pid}`);
  };

  it("queues large batches across connections but lets unrelated edits proceed and rejects duplicate claims", () =>
    scoped(async () => {
      const first = await propose(recordIds.slice(0, 100), 10);
      const second = await propose(recordIds.slice(100, 200), 20);
      const single = await propose([recordIds[300]], 30);
      let merging: Promise<unknown> | undefined;
      let queued: Promise<unknown> | undefined;
      await pg.begin(async (holder) => {
        const [locked] =
          await holder`select pg_backend_pid() as pid from busabase_records where id = ${recordIds[0]} for no key update`;
        merging = mergeChangeRequest(first);
        const worker = await waitForBlocker(locked.pid);
        queued = mergeChangeRequest(second);
        await waitForBlocker(worker);
        await expect(mergeChangeRequest(first)).rejects.toMatchObject({
          code: "CONFLICT",
          data: { reason: "claim_busy", retryable: true, changeRequestId: first },
        });
        expect((await mergeChangeRequest(single)).changeRequest.status).toBe("merged");
        const [lock] =
          await holder`select id from busabase_bases where id = ${baseId} for no key update skip locked`;
        expect(lock).toBeUndefined();
      });
      await Promise.all([merging, queued]);
      const rows =
        await pg`select status from busabase_change_requests where id in ${pg([first, second])}`;
      expect(rows.map((row) => row.status)).toEqual(["merged", "merged"]);
    }));

  it("rechecks the record after waiting and aborts the entire stale batch", () =>
    scoped(async () => {
      const [unchanged, contested] = recordIds.slice(410, 412);
      const requestId = await propose([unchanged, contested], 72);
      const [before] =
        await pg`select head_commit_id from busabase_records where id = ${unchanged}`;
      let rejected: Promise<unknown> | undefined;
      await pg.begin(async (holder) => {
        const [locked] =
          await holder`update busabase_records set status = 'archived', archived_at = now() where id = ${contested} returning pg_backend_pid() as pid`;
        rejected = expect(mergeChangeRequest(requestId)).rejects.toThrow(
          /changed while this request was merging/,
        );
        await waitForBlocker(locked.pid);
      });
      await rejected;
      const [after] = await pg`select head_commit_id from busabase_records where id = ${unchanged}`;
      expect(after).toEqual(before);
      const [pending] =
        await pg`select status from busabase_change_requests where id = ${requestId}`;
      expect(pending.status).toBe("approved");
    }));

  it("rolls back on a lock timeout and retries the same approved request without duplicating it", () =>
    scoped(async () => {
      const key = `retry-${spaceId}`;
      const requestId = await propose([recordIds[0], recordIds[1]], 56, key);
      await pg.begin(async (holder) => {
        await holder`select id from busabase_records where id = ${recordIds[1]} for no key update`;
        await expect(mergeChangeRequest(requestId)).rejects.toMatchObject({
          code: "CONFLICT",
          data: { reason: "lock_timeout", retryable: true, changeRequestId: requestId },
        });
        const [pending] =
          await holder`select status from busabase_change_requests where id = ${requestId}`;
        expect(pending.status).toBe("approved");
      });
      const existing = await client.bases.createBulkUpdateChangeRequest({
        baseId,
        autoMerge: false,
        idempotencyKey: key,
        updates: [recordIds[0], recordIds[1]].map((recordId) => ({
          recordId,
          fields: { score: 56 },
        })),
      });
      expect(existing.id).toBe(requestId);
      expect((await mergeChangeRequest(existing.id)).changeRequest.status).toBe("merged");
    }));

  it("resumes an auto-approved bulk update on same-key retry after an advisory lock timeout", () =>
    scoped(async () => {
      const targets = recordIds.slice(200, 300);
      const input = {
        baseId,
        autoMerge: true,
        idempotencyKey: `auto-retry-${spaceId}`,
        updates: targets.map((recordId) => ({ recordId, fields: { score: 83 } })),
      };
      const requestId = await pg.begin(async (holder) => {
        await holder`select pg_advisory_xact_lock(hashtextextended(${`busabase:bulk:${baseId}`}, 0))`;
        await expect(client.bases.createBulkUpdateChangeRequest(input)).rejects.toMatchObject({
          code: "CONFLICT",
          data: { reason: "lock_timeout", retryable: true },
        });
        const [pending] = await holder`select id, status from busabase_change_requests
          where base_id = ${baseId} and idempotency_key = ${input.idempotencyKey}`;
        expect(pending.status).toBe("approved");
        return pending.id;
      });
      const manual = await client.bases.createBulkUpdateChangeRequest({
        ...input,
        autoMerge: false,
      });
      expect(manual).toMatchObject({ id: requestId, status: "approved" });
      const restricted = await runWithBusabaseContext(
        {
          db,
          spaceId,
          actorId: "tester",
          isSpaceManager: true,
          credentialPermissionCeiling: "changeRequest",
        },
        () => client.bases.createBulkUpdateChangeRequest(input),
      );
      expect(restricted).toMatchObject({ id: requestId, status: "approved" });
      const merged = await client.bases.createBulkUpdateChangeRequest(input);
      expect(merged).toMatchObject({ id: requestId, status: "merged" });
      const replay = await client.bases.createBulkUpdateChangeRequest(input);
      expect(replay).toMatchObject({ id: requestId, status: "merged", mergedAt: merged.mergedAt });
      const requests = await pg`select id from busabase_change_requests
        where base_id = ${baseId} and idempotency_key = ${input.idempotencyKey}`;
      expect(requests).toEqual([{ id: requestId }]);
      const [result] = await pg`select count(*)::int as changed from busabase_records records
        join busabase_commits commits on commits.id = records.head_commit_id
        where records.id in ${pg(targets)} and commits.payload->>'score' = '83'`;
      expect(result.changed).toBe(targets.length);
    }));

  it("reports a retryable conflict when an unrelated writer holds the approved request", () =>
    scoped(async () => {
      const requestId = await propose([recordIds[305]], 51);
      await pg.begin(async (holder) => {
        await holder`update busabase_change_requests set updated_at = now() where id = ${requestId}`;
        await expect(mergeChangeRequest(requestId)).rejects.toMatchObject({
          code: "CONFLICT",
          data: { reason: "claim_busy", retryable: true, changeRequestId: requestId },
        });
      });
      expect((await mergeChangeRequest(requestId)).changeRequest.status).toBe("merged");
    }));

  it("allocates distinct auto numbers for concurrent creates", () =>
    scoped(async () => {
      const numbered = await client.bases.create({
        slug: "numbered",
        name: "Numbered",
        autoMerge: true,
        fields: [
          { slug: "name", name: "Name", type: "text", options: {} },
          { slug: "sequence", name: "Sequence", type: "auto_number", options: {} },
        ],
      });
      await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          client.bases.createChangeRequest({
            baseId: numbered.id,
            fields: { name: `Name ${index}` },
            autoMerge: true,
          }),
        ),
      );
      const numbers =
        await pg`select value_number from busabase_field_values where base_id = ${numbered.id}
      and field_slug = 'sequence' and record_id is not null order by value_number`;
      expect(numbers.map((row) => row.value_number)).toEqual([1, 2, 3, 4, 5, 6]);
    }));
});
