/**
 * A direct write approves itself and merges in one go. When the merge does not go
 * through, the caller gets the error and writes again, so the Change Request must not
 * stay "approved": hundreds of them once filled people's Inbox, and merging one weeks
 * later would have undone newer work.
 *
 * Failures are injected through the host's creation guard, which wraps the real merge.
 */
import { createRouterClient, ORPCError } from "@orpc/server";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type BusabaseCreationLimit, LOCAL_SPACE_ID, runWithBusabaseContext } from "../src/context";
import { getDb } from "../src/db";
import { busabaseChangeRequests } from "../src/db/schema";
import { abandonInterruptedWrites } from "../src/logic/cr-lifecycle";
import { busabaseRouter } from "../src/router";
import { seedScenario } from "./helpers/seed-scenario";

const HOUR = 60 * 60_000;

describe("a direct write that does not go through", () => {
  const raw = createRouterClient(busabaseRouter);
  let baseId = "";
  let around: (write: () => Promise<unknown>) => Promise<unknown> = (write) => write();
  const creationLimit: BusabaseCreationLimit = {
    check: async () => {},
    guard: async (_added, write) => around(write) as ReturnType<typeof write>,
  };
  const as = <T>(fn: () => Promise<T>) =>
    runWithBusabaseContext(
      { spaceId: LOCAL_SPACE_ID, actorId: "alice", isSpaceManager: true, creationLimit },
      fn,
    );
  const fail = (error: Error) => {
    around = async () => {
      throw error;
    };
  };
  const rowsSince = async (step: () => Promise<unknown>) => {
    const db = await getDb();
    const read = () => db.select().from(busabaseChangeRequests);
    const before = new Set((await read()).map((row) => row.id));
    await step();
    return (await read()).filter((row) => !before.has(row.id));
  };
  const titles = async () => {
    const { records } = await as(() => raw.records.list({ baseId, limit: 100 }));
    return records.map((record) => record.headCommit.payload.title);
  };

  beforeAll(async () => {
    await seedScenario("creation-limits");
    await as(async () => {
      const base = await raw.bases.create({ name: "Writes", slug: "writes", autoMerge: true });
      baseId = base.id;
      await raw.bases.createField({ baseId, name: "Title", slug: "title", type: "text" });
    });
  });
  beforeEach(() => {
    around = (write) => write();
  });

  it.each([
    [
      "one record",
      () => raw.bases.createChangeRequest({ baseId, fields: { title: "one" }, autoMerge: true }),
    ],
    [
      "many records",
      () =>
        raw.bases.createBulkChangeRequest({
          baseId,
          records: [{ title: "a" }, { title: "b" }],
          autoMerge: true,
        }),
    ],
    [
      "a folder",
      () =>
        raw.nodes.createChangeRequest({
          autoMerge: true,
          operations: [{ kind: "create", nodeType: "folder", slug: "f-fail", name: "F" }],
        }),
    ],
  ])("leaves nothing approved behind: %s", async (_name, write) => {
    // What Drizzle throws: the whole query, with the customer's data in it.
    fail(new Error("Failed query: insert into busabase_records values ('secret')"));
    const rows = await rowsSince(() => expect(as(write)).rejects.toThrow());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "abandoned",
      rejectedReason: "Not saved: the server could not finish it",
    });
  });

  it.each([
    [
      "a view",
      "busabase_views",
      async () =>
        raw.views.changeRequest({
          operation: "create",
          baseId,
          slug: "v-fail",
          name: "V",
          autoMerge: true,
        }),
    ],
    [
      "an archived record",
      "busabase_records",
      async (recordId: string) =>
        raw.records.changeRequest({ operation: "delete", recordId, autoMerge: true }),
    ],
    [
      "an edited record",
      "busabase_records",
      async (recordId: string) =>
        raw.records.changeRequest({
          operation: "update",
          recordId,
          fields: { title: "edited" },
          autoMerge: true,
        }),
    ],
  ])("nor when the database itself refuses: %s", async (_name, table, write) => {
    const db = await getDb();
    const record = await as(() =>
      raw.bases.createChangeRequest({ baseId, fields: { title: "target" }, autoMerge: true }),
    );
    await db.execute(sql`create or replace function refuse_write() returns trigger as
      $$ begin raise exception 'canceling statement due to statement timeout'; end $$
      language plpgsql`);
    await db.execute(
      sql`create trigger refuse_write before insert or update on ${sql.identifier(table)}
          for each row execute function refuse_write()`,
    );
    try {
      const rows = await rowsSince(() => expect(as(() => write(record.id))).rejects.toThrow());
      expect(rows.map((row) => row.status)).toEqual(["abandoned"]);
    } finally {
      await db.execute(sql`drop trigger refuse_write on ${sql.identifier(table)}`);
    }
  });

  it("says why when the refusal was meant for the caller", async () => {
    fail(new ORPCError("CONFLICT", { message: "Base is archived" }));
    const [row] = await rowsSince(() =>
      expect(
        as(() =>
          raw.bases.createChangeRequest({ baseId, fields: { title: "x" }, autoMerge: true }),
        ),
      ).rejects.toThrow("Base is archived"),
    );
    expect(row).toMatchObject({
      status: "abandoned",
      rejectedReason: "Not saved: Base is archived",
    });
  });

  it("saves it once when the same request is sent again", async () => {
    const write = () =>
      as(() =>
        raw.bases.createBulkChangeRequest({
          baseId,
          records: [{ title: "retried" }],
          autoMerge: true,
          idempotencyKey: "retry-me",
        }),
      );
    fail(new Error("statement timeout"));
    await expect(write()).rejects.toThrow();
    around = (merge) => merge();
    const second = await write();
    expect(second.status).toBe("merged");
    expect((await write()).id).toBe(second.id);
    expect((await titles()).filter((title) => title === "retried")).toHaveLength(1);
  });

  describe("because the Base is busy", () => {
    const busy = () =>
      fail(
        new ORPCError("CONFLICT", {
          message: "Base is busy. Retry merging this change request.",
          data: { reason: "lock_timeout", retryable: true },
        }),
      );

    it("can be merged by its id, as the error says", async () => {
      busy();
      const [row] = await rowsSince(() =>
        expect(
          as(() =>
            raw.bases.createChangeRequest({ baseId, fields: { title: "busy" }, autoMerge: true }),
          ),
        ).rejects.toThrow("Base is busy"),
      );
      expect(row).toMatchObject({ status: "approved", rejectedReason: null });
      around = (write) => write();
      const { results } = await as(() => raw.changeRequests.merge({ changeRequestIds: [row.id] }));
      expect(results[0]).toMatchObject({ ok: true, status: "merged" });
      expect((await titles()).filter((title) => title === "busy")).toHaveLength(1);
    });

    it("goes on with the same bulk update when its key is sent again", async () => {
      await as(() =>
        raw.bases.createChangeRequest({ baseId, fields: { title: "before" }, autoMerge: true }),
      );
      const { records } = await as(() => raw.records.list({ baseId, limit: 100 }));
      const target = records.find((record) => record.headCommit.payload.title === "before");
      const update = () =>
        as(() =>
          raw.bases.createBulkUpdateChangeRequest({
            baseId,
            updates: [{ recordId: target?.id ?? "", fields: { title: "after" } }],
            autoMerge: true,
            idempotencyKey: "busy-update",
          }),
        );
      // An update creates nothing, so it never meets the guard: Postgres refuses it here.
      const db = await getDb();
      await db.execute(sql`create or replace function lock_not_available() returns trigger as
        $$ begin raise exception 'busy' using errcode = '55P03'; end $$ language plpgsql`);
      await db.execute(sql`create trigger busy before update on busabase_records
        for each row execute function lock_not_available()`);
      const [row] = await rowsSince(() => expect(update()).rejects.toThrow("Base is busy")).finally(
        () => db.execute(sql`drop trigger busy on busabase_records`),
      );
      expect(row).toMatchObject({ status: "approved", idempotencyKey: "busy-update" });
      expect(await update()).toMatchObject({ id: row.id, status: "merged" });
      expect(await titles()).toContain("after");
    });

    it("is given up when nobody tries again for an hour", async () => {
      busy();
      const [row] = await rowsSince(() =>
        expect(
          as(() =>
            raw.bases.createChangeRequest({ baseId, fields: { title: "left" }, autoMerge: true }),
          ),
        ).rejects.toThrow("Base is busy"),
      );
      const db = await getDb();
      expect(await abandonInterruptedWrites(db)).toBe(0);
      expect(await abandonInterruptedWrites(db, { at: new Date(Date.now() + 2 * HOUR) })).toBe(1);
      const [after] = await db
        .select()
        .from(busabaseChangeRequests)
        .where(eq(busabaseChangeRequests.id, row.id));
      expect(after.status).toBe("abandoned");
    });
  });

  it("stays merged when only the answer got lost", async () => {
    around = async (write) => {
      await write();
      throw new Error("connection closed");
    };
    const [row] = await rowsSince(() =>
      expect(
        as(() =>
          raw.bases.createChangeRequest({ baseId, fields: { title: "landed" }, autoMerge: true }),
        ),
      ).rejects.toThrow("connection closed"),
    );
    expect(row).toMatchObject({ status: "merged", rejectedReason: null });
    expect(await titles()).toContain("landed");
  });

  it("keeps what a person approved, so that the same click can work later", async () => {
    const change = await as(() =>
      raw.bases.createChangeRequest({ baseId, fields: { title: "voted" }, autoMerge: false }),
    );
    await as(() =>
      raw.changeRequests.review({ changeRequestIds: [change.id], verdict: "approved" }),
    );
    fail(new Error("statement timeout"));
    const { results } = await as(() => raw.changeRequests.merge({ changeRequestIds: [change.id] }));
    expect(results[0]).toMatchObject({ ok: false });
    around = (write) => write();
    const again = await as(() => raw.changeRequests.merge({ changeRequestIds: [change.id] }));
    expect(again.results[0]).toMatchObject({ ok: true, status: "merged" });
  });

  describe("whose process stopped halfway", () => {
    /** As a restart leaves it: approved by itself, and nobody left to merge it. */
    const interrupted = async (
      values: Partial<typeof busabaseChangeRequests.$inferInsert> = {},
    ) => {
      const db = await getDb();
      const change = await as(() =>
        raw.bases.createChangeRequest({ baseId, fields: { title: "half" }, autoMerge: false }),
      );
      await db
        .update(busabaseChangeRequests)
        .set({
          status: "approved",
          reviewedAt: new Date(Date.now() - 2 * HOUR),
          sourceMeta: { autoApproved: true },
          idempotencyKey: `half-${change.id}`,
          ...values,
        })
        .where(eq(busabaseChangeRequests.id, change.id));
      return change.id;
    };
    const statusOf = async (id: string) => {
      const db = await getDb();
      const [row] = await db
        .select()
        .from(busabaseChangeRequests)
        .where(eq(busabaseChangeRequests.id, id));
      return row;
    };

    it("gives up only on those", async () => {
      const db = await getDb();
      const stuck = await interrupted();
      const kept = {
        recent: await interrupted({ reviewedAt: new Date(Date.now() - HOUR / 2) }),
        votedByAPerson: await interrupted({ sourceMeta: {} }),
        formResponse: await interrupted({
          sourceMeta: { autoApproved: true, formSubmissionOrigin: "nod_form" },
        }),
        fromBeforeThisExisted: await interrupted({
          createdAt: new Date(Date.now() - 30 * 24 * HOUR),
        }),
      };
      expect(await abandonInterruptedWrites(db)).toBe(1);
      expect(await statusOf(stuck)).toMatchObject({
        status: "abandoned",
        rejectedReason: "Not saved: it was interrupted",
        idempotencyKey: null,
      });
      for (const id of Object.values(kept)) expect((await statusOf(id))?.status).toBe("approved");
      expect(await abandonInterruptedWrites(db)).toBe(0);
    });

    it("can tell a direct write from an approval somebody gave", async () => {
      const marked = async (step: () => Promise<unknown>) =>
        (await rowsSince(() => as(step))).map((row) => row.sourceMeta.autoApproved ?? false);
      expect(
        await marked(() =>
          raw.bases.createChangeRequest({ baseId, fields: { title: "m1" }, autoMerge: true }),
        ),
      ).toEqual([true]);
      expect(
        await marked(() =>
          raw.nodes.createChangeRequest({
            autoMerge: true,
            operations: [{ kind: "create", nodeType: "folder", slug: "f-mark", name: "M" }],
          }),
        ),
      ).toEqual([true]);
      expect(
        await marked(async () => {
          const change = await raw.bases.createChangeRequest({
            baseId,
            fields: { title: "m2" },
            autoMerge: false,
          });
          await raw.changeRequests.review({ changeRequestIds: [change.id], verdict: "approved" });
        }),
      ).toEqual([false]);
    });
  });
});
