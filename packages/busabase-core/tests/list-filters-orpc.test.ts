import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCAL_SPACE_ID, runWithBusabaseContext } from "../src/context";
import { busabaseRouter } from "../src/router";

/** The lists of a space, narrowed to one person: activity, change requests and comments. */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const ANA = { id: "ana", name: "Ana", email: "ana@x.co", image: null };
const BEN = { id: "ben", name: "Ben", email: "ben@x.co", image: null };

describe("lists narrowed to a person", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let nodeId = "";
  let before = "";

  const as = <T>(
    { id }: { id: string },
    run: () => Promise<T>,
    isSpaceManager = true,
  ): Promise<T> =>
    runWithBusabaseContext(
      {
        spaceId: LOCAL_SPACE_ID,
        actorId: id,
        isSpaceManager,
        permissionLevel: isSpaceManager ? "manage" : "write",
        listMembers: async () => [ANA, BEN],
      },
      run,
    );

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-list-filters-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-list-filters-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    const base = await as(ANA, () =>
      client.bases.create({
        slug: "leads",
        name: "Leads",
        fields: [{ slug: "name", name: "Name", type: "text", required: true, options: {} }],
        autoMerge: true,
      }),
    );
    if (!base.materialized) throw new Error("expected a base");
    nodeId = base.nodeId;
    const add = (name: string, autoMerge: boolean) =>
      client.bases.createChangeRequest({ baseId: base.id, fields: { name }, autoMerge });
    await as(ANA, () => add("by ana", true));
    await as(ANA, () => add("ana waits", false));
    await new Promise((resolve) => setTimeout(resolve, 5));
    before = new Date().toISOString();
    await as(BEN, () => add("by ben", true));
    await as(BEN, () => add("ben waits", false));
    await as(BEN, () => add("ben waits too", false));

    const on = { subjectType: "node" as const, subjectId: nodeId };
    await as(ANA, () => client.comments.create({ ...on, body: "only ana" }));
    const talk = await as(ANA, () => client.comments.create({ ...on, body: "ana starts" }));
    await as(BEN, () =>
      client.comments.create({ ...on, body: "ben answers", replyToCommentId: talk.id }),
    );
    await as(BEN, () =>
      client.comments.create({
        ...on,
        body: "@Ana look",
        mentions: [{ type: "member", id: "ana" }],
      }),
    );
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  type Filters = NonNullable<Parameters<Client["activity"]["listPaged"]>[0]>;
  type Item = Awaited<ReturnType<Client["activity"]["listPaged"]>>["items"][number];
  const actorOf = (item: Item) =>
    item.kind === "audit"
      ? item.auditEvent.actorId
      : item.kind === "record"
        ? item.record.headCommit.author
        : item.kind === "change_request"
          ? item.changeRequest.submittedBy
          : item.changeRequest.operations.find(({ id }) => id === item.operationId)?.headCommit
              .author;
  const idOf = (item: Item) =>
    item.kind === "audit"
      ? item.auditEvent.id
      : item.kind === "record"
        ? item.record.id
        : item.kind === "change_request"
          ? item.changeRequest.id
          : item.operationId;
  const readAll = async (filters: Filters, limit = 3) => {
    const items: Item[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.activity.listPaged({ ...filters, cursor, limit });
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return items;
  };

  it.each([true, false])("activity of one person, on every page (manager: %s)", async (manager) => {
    await as(
      ANA,
      async () => {
        const all = await readAll({}, 100);
        for (const actorId of ["ana", "ben"]) {
          const found = await readAll({ actorId });
          expect(new Set(found.map(({ kind }) => kind)).size).toBe(4);
          expect(found.map(idOf)).toEqual(all.filter((i) => actorOf(i) === actorId).map(idOf));
        }
        expect(await readAll({ actorId: "nobody" })).toEqual([]);
      },
      manager,
    );
  });

  it("says which change an event is about", async () => {
    await as(ANA, async () => {
      const events = (await readAll({ type: "changes" }, 4)).flatMap((item) =>
        item.kind === "audit" && item.auditEvent.changeRequestId ? [item] : [],
      );
      expect(events.length).toBeGreaterThan(4);
      for (const { auditEvent, changeRequest } of events) {
        expect(changeRequest?.id).toBe(
          auditEvent.recordId ? undefined : auditEvent.changeRequestId,
        );
      }
    });
  });

  it("activity of one type, and of a time", async () => {
    await as(ANA, async () => {
      const comments = await readAll({ type: "comments" });
      expect(comments).toHaveLength(4);
      const bens = await readAll({ type: "comments", actorId: "ben" });
      expect(bens).toHaveLength(2);
      const changes = await readAll({ type: "changes" });
      expect(new Set(changes.map(({ kind }) => kind)).size).toBe(4);
      expect(await readAll({ type: "tasks" })).toEqual([]);

      const all = await readAll({}, 100);
      const late = await readAll({ from: before });
      const early = await readAll({ to: before });
      expect(late.length).toBeGreaterThan(0);
      expect(early.length).toBeGreaterThan(0);
      expect([...late, ...early].map(idOf)).toEqual(all.map(idOf));
    });
  });

  it.each([true, false])("change requests and their numbers (manager: %s)", async (manager) => {
    await as(
      ANA,
      async () => {
        const read = (submittedBy?: string) =>
          client.changeRequests.inboxSnapshot({ status: ["in_review"], submittedBy });
        const [all, bens] = [await read(), await read("ben")];
        expect([all.total, all.counts.review, all.counts.merged]).toEqual([3, 3, 3]);
        // `created` is what the reader sent, whoever is chosen.
        expect([bens.total, bens.counts.review, bens.counts.merged]).toEqual([2, 2, 1]);
        expect(bens.counts.created).toBe(all.counts.created);
        expect(bens.changeRequests.every(({ submittedBy }) => submittedBy === "ben")).toBe(true);
        const page = await client.changeRequests.listPage({ submittedBy: "ana" });
        expect(page.changeRequests.every(({ submittedBy }) => submittedBy === "ana")).toBe(true);
        expect(page.total).toBe(3);
      },
      manager,
    );
  });

  it("discussions somebody wrote in, and who mentioned the reader", async () => {
    await as(ANA, async () => {
      const bodies = async (authorId?: string) =>
        (await client.comments.listDiscussions({ view: "open", authorId })).items
          .map(({ first }) => first.body)
          .sort();
      expect(await bodies()).toEqual(["@Ana look", "ana starts", "only ana"]);
      expect(await bodies("ben")).toEqual(["@Ana look", "ana starts"]);

      const mentions = (authorId?: string) => client.comments.listMentions({ authorId });
      expect((await mentions("ben")).items).toHaveLength(1);
      // The badge is for all of them, whoever is chosen.
      expect(await mentions("ana")).toMatchObject({ items: [], total: 0, unreadCount: 1 });
    });
  });
});
