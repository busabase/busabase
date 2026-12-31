import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type BusabaseContext, runWithBusabaseContext } from "../src/context";
import { getDb } from "../src/db";
import { busabaseComments, busabaseNodes } from "../src/db/schema";
import { busabaseRouter } from "../src/router";

/** Finding a discussion again without knowing which page it is on. */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type Subject = { subjectType: "node" | "task" | "change_request"; subjectId: string };

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "talk-space";
const OWNER = "t-owner";
const ANA = "t-ana";
const BEN = "t-ben";
const ROSTER = [OWNER, ANA, BEN].map((id) => ({
  id,
  name: id.slice(2),
  email: null,
  image: null,
  role: id === OWNER ? "owner" : "member",
}));

describe("discussions of a space", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let menu = "";
  let prices = "";
  let minute = 0;

  const as = <T>(actorId: string, fn: () => Promise<T>) =>
    runWithBusabaseContext(
      {
        spaceId: SPACE,
        actorId,
        isSpaceManager: actorId === OWNER,
        permissionLevel: actorId === OWNER ? "manage" : "write",
        listMembers: async () => ROSTER as never,
        resolveUsers: async () => new Map(ROSTER.map((person) => [person.id, person as never])),
      } as BusabaseContext,
      fn,
    );
  const createFolder = (slug: string) =>
    as(OWNER, async () => {
      await client.nodes.createChangeRequest({
        operations: [{ kind: "create", nodeType: "folder", slug, name: `The ${slug}` }],
        autoMerge: true,
      });
      const [row] = await (await getDb())
        .select({ id: busabaseNodes.id })
        .from(busabaseNodes)
        .where(and(eq(busabaseNodes.spaceId, SPACE), eq(busabaseNodes.slug, slug)));
      if (!row) throw new Error(`missing node ${slug}`);
      return row.id;
    });
  /** One minute after the one before, so that the order is known. */
  const say = async (actorId: string, on: string | Subject, body: string, replyTo?: string) => {
    const subject: Subject = typeof on === "string" ? { subjectType: "node", subjectId: on } : on;
    const { id } = await as(actorId, () =>
      client.comments.create({ ...subject, body, replyToCommentId: replyTo }),
    );
    minute += 1;
    await (await getDb())
      .update(busabaseComments)
      .set({ createdAt: new Date(Date.UTC(2026, 11, 1, 0, minute)) })
      .where(eq(busabaseComments.id, id));
    return id;
  };
  const list = (actorId: string, view: "joined" | "open", more = {}) =>
    as(actorId, () => client.comments.listDiscussions({ view, ...more }));
  const openings = async (actorId: string, view: "joined" | "open") =>
    (await list(actorId, view)).items.map(({ first }) => first.body);

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-talk-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-talk-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    menu = await createFolder("menu");
    prices = await createFolder("prices");
  }, 120_000);

  beforeEach(async () => {
    await (await getDb()).delete(busabaseComments);
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it("finds what somebody wrote in, the one with the newest word first", async () => {
    const tea = await say(ANA, menu, "Tea for 72?");
    await say(BEN, prices, "Not about Ana");
    const cake = await say(BEN, prices, "Which cake?");
    await say(ANA, prices, "The round one", cake);
    await say(BEN, menu, "Yes, 72", tea);

    const { hasMore, items } = await list(ANA, "joined");
    expect(items.map(({ first }) => first.body)).toEqual(["Tea for 72?", "Which cake?"]);
    expect(hasMore).toBe(false);
    expect(items[0]).toMatchObject({
      id: tea,
      place: "The menu",
      open: true,
      replies: 1,
      first: { authorId: ANA, author: { name: "ana" } },
      last: { authorId: BEN, body: "Yes, 72" },
    });
    // The page opens on the newest word, not on the first.
    expect(items[0]?.href).toBe(`/folder/menu?comment=${items[0]?.last?.commentId}`);
  });

  it("lists what nobody has resolved, whoever wrote it", async () => {
    const tea = await say(ANA, menu, "Tea for 72?");
    await say(BEN, prices, "Which cake?");
    expect(await openings(OWNER, "open")).toEqual(["Which cake?", "Tea for 72?"]);
    expect(await openings(OWNER, "joined")).toEqual([]);

    await as(ANA, () => client.comments.resolve({ commentId: tea }));
    expect(await openings(OWNER, "open")).toEqual(["Which cake?"]);
    // Whoever took part still finds it, and sees that it is over.
    expect((await list(ANA, "joined")).items).toMatchObject([{ id: tea, open: false, last: null }]);
  });

  it("knows that a discussion ends with the change it is about", async () => {
    const { id: subjectId } = await as(BEN, () =>
      client.nodes.createChangeRequest({
        operations: [{ kind: "create", nodeType: "folder", slug: "later", name: "Later" }],
        autoMerge: false,
      }),
    );
    await say(ANA, { subjectType: "change_request", subjectId }, "Why later?");
    expect(await openings(BEN, "open")).toEqual(["Why later?"]);

    await as(BEN, () => client.changeRequests.close({ changeRequestId: subjectId }));
    expect(await openings(BEN, "open")).toEqual([]);
    expect((await list(ANA, "joined")).items).toMatchObject([{ open: false }]);
  });

  it("has what is said in a task once, and only among one's own", async () => {
    const { tasks } = await as(ANA, () =>
      client.tasks.create({ tasks: [{ title: "Hang the lights", assignee: BEN }] }),
    );
    const subject: Subject = { subjectType: "task", subjectId: tasks[0]?.id ?? "" };
    await say(BEN, subject, "Which lights?");
    await say(ANA, subject, "The warm ones");

    const { items } = await list(BEN, "joined");
    expect(items).toMatchObject([
      {
        id: subject.subjectId,
        place: "Hang the lights",
        replies: 1,
        first: { body: "Which lights?" },
        last: { body: "The warm ones" },
      },
    ]);
    expect(await openings(BEN, "open")).toEqual([]);
  });

  it("shows nobody what they may not open, and still fills the page", async () => {
    await say(ANA, menu, "First");
    await say(ANA, menu, "Second");
    for (const body of ["Secret 1", "Secret 2", "Secret 3"]) await say(BEN, prices, body);
    await say(ANA, menu, "Third");
    const hide = (visibility: "private" | "workspace") =>
      as(OWNER, () => client.nodes.updateVisibility({ nodeId: prices, visibility }));

    await hide("private");
    try {
      const page = await list(ANA, "open", { pageSize: 2 });
      expect(page.items.map(({ first }) => first.body)).toEqual(["Third", "Second"]);
      expect(page.hasMore).toBe(true);
      const next = await list(ANA, "open", { pageSize: 2, page: 2 });
      expect(next.items.map(({ first }) => first.body)).toEqual(["First"]);
      expect(next.hasMore).toBe(false);
      // Having written there does not open the door again.
      expect(await openings(BEN, "joined")).toEqual([]);
    } finally {
      await hide("workspace");
    }
    expect(await openings(BEN, "joined")).toEqual(["Secret 3", "Secret 2", "Secret 1"]);
  });

  it("looks past a whole batch of what the reader may not open", async () => {
    await say(ANA, menu, "The only one for Ana");
    const secret = await say(BEN, prices, "Secret");
    const db = await getDb();
    const [row] = await db.select().from(busabaseComments).where(eq(busabaseComments.id, secret));
    if (!row) throw new Error("missing comment");
    await db.insert(busabaseComments).values(
      Array.from({ length: 230 }, (_, index) => ({
        ...row,
        id: `com_secret_${index}`,
        createdAt: new Date(Date.UTC(2026, 11, 2, 0, index)),
      })),
    );
    await as(OWNER, () => client.nodes.updateVisibility({ nodeId: prices, visibility: "private" }));
    try {
      const page = await list(ANA, "open");
      expect(page.items.map(({ first }) => first.body)).toEqual(["The only one for Ana"]);
      expect(page.hasMore).toBe(false);
    } finally {
      await as(OWNER, () =>
        client.nodes.updateVisibility({ nodeId: prices, visibility: "workspace" }),
      );
    }
  });

  it("leaves out what was deleted", async () => {
    const gone = await say(ANA, menu, "Never mind");
    const tea = await say(ANA, menu, "Tea for 72?");
    const typo = await say(BEN, menu, "Yse", tea);
    await as(ANA, () => client.comments.delete({ commentId: gone }));
    await as(BEN, () => client.comments.delete({ commentId: typo }));
    expect((await list(ANA, "joined")).items).toMatchObject([{ id: tea, replies: 0, last: null }]);
    expect(await openings(BEN, "joined")).toEqual([]);

    // Its first comment is gone, what was answered to it is not.
    await say(BEN, menu, "Yes", tea);
    await as(ANA, () => client.comments.delete({ commentId: tea }));
    expect((await list(BEN, "open")).items).toMatchObject([
      { id: tea, first: { body: "Yes" }, last: null },
    ]);
  });
});
