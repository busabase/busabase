import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type BusabaseContext,
  runWithAnonymousContext,
  runWithBusabaseContext,
  runWithEmbedContext,
} from "../src/context";
import { getDb } from "../src/db";
import { busabaseComments, busabaseNodes } from "../src/db/schema";
import { setNodeShare } from "../src/logic/node-share";
import { busabaseRouter } from "../src/router";

/**
 * Comments on nodes, and the rules every comment now follows: who may write
 * one, replies, resolving, editing, deleting, and the Inbox no longer showing
 * mentions on content its reader lost access to.
 *
 * Real router on a real database: most of these rules are SQL or depend on the
 * node access resolver, and a mock of either would only test itself.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "comments-space";
const OWNER = "c-owner";
const ALICE = "c-alice";
const BOB = "c-bob";
const READER = "c-reader";
const TWIN_A = "c-sam-a";
const TWIN_B = "c-sam-b";
const ROSTER = [
  { id: OWNER, name: "Olivia", email: null, image: null, role: "owner" },
  { id: ALICE, name: "Alice", email: null, image: null, role: "member" },
  { id: BOB, name: "Bob", email: "bob@example.com", image: null, role: "member" },
  { id: TWIN_A, name: "Sam", email: "sam.a@example.com", image: null, role: "member" },
  { id: TWIN_B, name: "Sam", email: "sam.b@example.com", image: null, role: "member" },
  { id: READER, name: "Rae Lin", email: null, image: null, role: "member" },
];

describe("comments", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let openFolder = "";
  let sharedFolder = "";
  let recordId = "";

  const as = <T>(actorId: string, fn: () => Promise<T>, extra: Partial<BusabaseContext> = {}) =>
    runWithBusabaseContext(
      {
        spaceId: SPACE,
        actorId,
        isSpaceManager: actorId === OWNER,
        permissionLevel: actorId === OWNER ? "manage" : actorId === READER ? "read" : "write",
        listMembers: async () => ROSTER as never,
        resolveUsers: async () => new Map(ROSTER.map((person) => [person.id, person as never])),
        ...extra,
      } as BusabaseContext,
      fn,
    );

  const nodeId = async (slug: string) => {
    const db = await getDb();
    const [row] = await db
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.spaceId, SPACE), eq(busabaseNodes.slug, slug)));
    if (!row) throw new Error(`missing node ${slug}`);
    return row.id;
  };
  const createFolder = (slug: string) =>
    as(OWNER, async () => {
      await client.nodes.createChangeRequest({
        operations: [{ kind: "create", nodeType: "folder", slug, name: slug }],
        autoMerge: true,
      });
      return nodeId(slug);
    });
  const setVisibility = (nodeId: string, visibility: "private" | "workspace") =>
    as(OWNER, () => client.nodes.updateVisibility({ nodeId, visibility }));
  const comment = (
    actorId: string,
    subjectId: string,
    body: string,
    more: Record<string, unknown> = {},
    extra: Partial<BusabaseContext> = {},
  ) =>
    as(
      actorId,
      () => client.comments.create({ subjectType: "node", subjectId, body, ...more }),
      extra,
    );
  const list = (actorId: string, subjectId: string) =>
    as(actorId, () => client.comments.list({ subjectType: "node", subjectId }));
  const count = (actorId: string, subjectId: string) =>
    as(actorId, () => client.comments.count({ subjectType: "node", subjectId }));
  const inbox = (actorId: string) =>
    as(actorId, () => client.comments.listMentions({ page: 1, pageSize: 50 }));
  const at = (id: string, label: string) => ({
    mentions: [{ type: "member" as const, id, start: 0, end: label.length }],
  });

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-comments-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-comments-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    openFolder = await createFolder("open");
    sharedFolder = await createFolder("shared");
    await as(OWNER, async () => {
      const base = await client.bases.create({
        slug: "customers",
        name: "Customers",
        fields: [{ slug: "name", name: "Name", type: "text", options: {} }],
        autoMerge: true,
      });
      if (!base.materialized) throw new Error("base");
      const record = await client.bases.createChangeRequest({
        baseId: base.id,
        fields: { name: "Acme" },
        autoMerge: true,
      });
      recordId = (record as { id: string }).id;
    });
  }, 120_000);

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  describe("mentioning without a member id or offsets, as an agent does", () => {
    const say = (body: string, ...ids: string[]) =>
      comment(ALICE, openFolder, body, { mentions: ids.map((id) => ({ type: "member", id })) });

    it("finds a person by name or email and marks the name in the text", async () => {
      const inText = await say("Hi @Bob, please check", "bob");
      expect(inText.body).toBe("Hi @Bob, please check");
      expect(inText.mentions).toMatchObject([{ targetId: BOB, start: 3, end: 7 }]);
      const byEmail = await say("Please check", "BOB@example.com");
      expect(byEmail.body).toBe("@Bob Please check");
      expect(byEmail.mentions).toMatchObject([{ targetId: BOB, start: 0, end: 4 }]);
      const unread = (await inbox(BOB)).items.map((item) => item.commentId);
      expect(unread).toEqual(expect.arrayContaining([inText.id, byEmail.id]));
    });

    it("takes one part of a full name", async () => {
      const said = await say("@Rae please check", "rae");
      expect(said.body).toBe("@Rae please check");
      expect(said.mentions).toMatchObject([{ targetId: READER, start: 0, end: 4 }]);
      // The same words, with the person given by their full name.
      const byFullName = await say("@Rae please check", "Rae Lin");
      expect(byFullName.body).toBe("@Rae please check");
    });

    it("refuses to guess between two people with one name", async () => {
      await expect(say("Hello", "Sam")).rejects.toThrow(/sam\.a@example\.com, sam\.b@example\.com/);
      expect((await say("Hello", "sam.b@example.com")).mentions[0]?.targetId).toBe(TWIN_B);
    });

    it("refuses a name nobody here has, and half a span", async () => {
      await expect(say("Hello", "Zoe")).rejects.toThrow(/Zoe/);
      await expect(
        comment(ALICE, openFolder, "@Bob hi", {
          mentions: [{ type: "member", id: BOB, start: 0 }],
        }),
      ).rejects.toThrow();
    });

    it("does not say who else is in the space when they cannot open the content", async () => {
      const hidden = await createFolder("hidden-from-sams");
      await setVisibility(hidden, "private");
      const refusal = await as(OWNER, () =>
        client.comments.create({
          subjectType: "node",
          subjectId: hidden,
          body: "Hello",
          mentions: [{ type: "member", id: "Sam" }],
        }),
      ).catch((error: Error) => error.message);
      expect(refusal).toContain("Sam");
      expect(refusal).not.toContain("example.com");
    });
  });

  describe("who can comment", () => {
    it("lets a read-only member comment on a node and a record", async () => {
      const onNode = await comment(READER, openFolder, "Is this still current?");
      expect(onNode).toMatchObject({ subjectType: "node", nodeId: openFolder, authorId: READER });
      const onRecord = await as(READER, () =>
        client.comments.create({ subjectType: "record", subjectId: recordId, body: "Which Acme?" }),
      );
      expect(onRecord.recordId).toBe(recordId);
    });

    it("refuses a read-only API key, even when its owner manages the space", async () => {
      const readKey = { credentialPermissionCeiling: "read" as const };
      await expect(comment(OWNER, openFolder, "from a key", {}, readKey)).rejects.toThrow(
        /read-only Agent key/i,
      );
      const mine = await comment(OWNER, openFolder, "mine");
      const run = (fn: () => Promise<unknown>) => as(OWNER, fn, readKey);
      const target = { commentId: mine.id };
      await expect(run(() => client.comments.update({ ...target, body: "x" }))).rejects.toThrow();
      await expect(run(() => client.comments.resolve(target))).rejects.toThrow();
      await expect(run(() => client.comments.reopen(target))).rejects.toThrow();
      await expect(run(() => client.comments.delete(target))).rejects.toThrow();
      // Reading stays open to it.
      const seen = await run(() =>
        client.comments.list({ subjectType: "node", subjectId: openFolder }),
      );
      expect((seen as { id: string }[]).some((entry) => entry.id === mine.id)).toBe(true);
    });

    it("gives someone holding a public or embed link neither comments nor names", async () => {
      await as(OWNER, () => setNodeShare(sharedFolder, { scope: "public", capability: "read" }));
      await comment(OWNER, sharedFolder, "internal: do not quote below 30k");
      const subject = { subjectType: "node" as const, subjectId: sharedFolder };
      const visitors = [
        (fn: () => Promise<unknown>) => runWithAnonymousContext({ spaceId: SPACE }, fn),
        (fn: () => Promise<unknown>) =>
          runWithEmbedContext(
            {
              spaceId: SPACE,
              actorId: "c-embed",
              restrictedVisibility: true,
              embedTargetNodeId: sharedFolder,
            },
            fn,
          ),
      ];
      for (const visit of visitors) {
        await expect(
          visit(() => client.comments.create({ ...subject, body: "hi" })),
        ).rejects.toThrow();
        await expect(visit(() => client.comments.list(subject))).rejects.toThrow();
        await expect(visit(() => client.comments.count(subject))).rejects.toThrow();
        await expect(visit(() => client.comments.mentionable(subject))).rejects.toThrow();
      }
    });

    it("hides comments on a node the caller cannot open", async () => {
      const folder = await createFolder("secret");
      const secret = await comment(OWNER, folder, "salaries");
      await setVisibility(folder, "private");
      await expect(list(ALICE, folder)).rejects.toThrow();
      await expect(count(ALICE, folder)).rejects.toThrow();
      await expect(comment(ALICE, folder, "hello?")).rejects.toThrow();
      await expect(
        as(ALICE, () => client.comments.resolve({ commentId: secret.id })),
      ).rejects.toThrow();
    });

    it("takes no new comments on an archived node but keeps the old ones", async () => {
      const folder = await createFolder("archived");
      await comment(OWNER, folder, "before");
      const db = await getDb();
      await db
        .update(busabaseNodes)
        .set({ archivedAt: new Date() })
        .where(eq(busabaseNodes.id, folder));
      await expect(comment(OWNER, folder, "after")).rejects.toThrow(/archived/i);
    });
  });

  describe("discussions", () => {
    it("keeps replies one level deep", async () => {
      const folder = await createFolder("replies");
      const root = await comment(ALICE, folder, "Is step 3 right?");
      const reply = await comment(BOB, folder, "No", { replyToCommentId: root.id });
      const nested = await comment(ALICE, folder, "Fixed", { replyToCommentId: reply.id });
      expect(reply.rootCommentId).toBe(root.id);
      expect(nested.rootCommentId).toBe(root.id);
      expect((await list(BOB, folder)).map((entry) => entry.body)).toEqual([
        "Is step 3 right?",
        "No",
        "Fixed",
      ]);
      expect(await count(BOB, folder)).toEqual({ total: 3, unresolved: 1 });
    });

    it("refuses a reply to a comment on other content", async () => {
      const elsewhere = await comment(ALICE, openFolder, "over here");
      const folder = await createFolder("other-subject");
      await expect(
        comment(ALICE, folder, "reply", { replyToCommentId: elsewhere.id }),
      ).rejects.toThrow(/not found/i);
    });

    it("lets the opener or an editor resolve, and a reply reopens", async () => {
      const folder = await createFolder("resolve");
      const root = await comment(ALICE, folder, "Update the price");
      const target = { commentId: root.id };
      await expect(as(READER, () => client.comments.resolve(target))).rejects.toThrow(/resolve/i);

      const resolved = await as(BOB, () => client.comments.resolve(target));
      expect(resolved.resolvedBy).toBe(BOB);
      expect(await count(ALICE, folder)).toEqual({ total: 1, unresolved: 0 });

      // Pressed twice: the first person stays on record.
      const again = await as(ALICE, () => client.comments.resolve(target));
      expect(again.resolvedBy).toBe(BOB);

      await comment(READER, folder, "Still the old price", { replyToCommentId: root.id });
      expect(await count(ALICE, folder)).toEqual({ total: 2, unresolved: 1 });

      const own = await comment(READER, folder, "My own question");
      const closed = await as(READER, () => client.comments.resolve({ commentId: own.id }));
      expect(closed.resolvedAt).toBeTruthy();
      const reopened = await as(READER, () => client.comments.reopen({ commentId: own.id }));
      expect(reopened.resolvedAt).toBeNull();
    });

    it("edits only its author's comment and marks it edited", async () => {
      const folder = await createFolder("edit");
      const root = await comment(ALICE, folder, "teh price");
      await expect(
        as(OWNER, () => client.comments.update({ commentId: root.id, body: "rewritten" })),
      ).rejects.toThrow(/author/i);
      const edited = await as(ALICE, () =>
        client.comments.update({ commentId: root.id, body: "the price" }),
      );
      expect(edited.body).toBe("the price");
      expect(edited.editedAt).toBeTruthy();
    });

    it("keeps a mention read across an edit, and drops a removed one", async () => {
      const folder = await createFolder("edit-mention");
      const root = await comment(ALICE, folder, "@Bob loook", at(BOB, "@Bob"));
      await as(BOB, () => client.comments.markMentionsRead({ commentId: root.id }));
      await as(ALICE, () =>
        client.comments.update({
          commentId: root.id,
          body: "Hi @Bob look",
          mentions: [{ type: "member", id: BOB, start: 3, end: 7 }],
        }),
      );
      const entry = (await inbox(BOB)).items.find((item) => item.commentId === root.id);
      expect(entry).toMatchObject({ body: "Hi @Bob look", unread: false });
      await as(ALICE, () => client.comments.update({ commentId: root.id, body: "never mind" }));
      expect((await inbox(BOB)).items.some((item) => item.commentId === root.id)).toBe(false);
    });

    it("does not start an agent from an edit", async () => {
      const root = await comment(ALICE, openFolder, "typo");
      await expect(
        as(ALICE, () =>
          client.comments.update({
            commentId: root.id,
            body: "@Codex fix",
            mentions: [{ type: "agent", id: "test-missing-agent", start: 0, end: 6 }],
          }),
        ),
      ).rejects.toThrow(/reply/i);
    });

    it("deletes the text, keeping a placeholder only while replies need it", async () => {
      const folder = await createFolder("delete");
      const root = await comment(ALICE, folder, "@Bob secret", at(BOB, "@Bob"));
      const reply = await comment(BOB, folder, "ok", { replyToCommentId: root.id });
      await expect(as(BOB, () => client.comments.delete({ commentId: root.id }))).rejects.toThrow(
        /author/i,
      );
      await as(ALICE, () => client.comments.delete({ commentId: root.id }));

      const [placeholder, kept] = await list(BOB, folder);
      expect(placeholder).toMatchObject({ id: root.id, body: "", mentions: [] });
      expect(placeholder?.deletedAt).toBeTruthy();
      expect(kept?.body).toBe("ok");
      expect((await inbox(BOB)).items.some((item) => item.commentId === root.id)).toBe(false);
      expect(await count(BOB, folder)).toEqual({ total: 1, unresolved: 1 });

      // A manager can moderate; then nothing is left to show.
      await as(OWNER, () => client.comments.delete({ commentId: reply.id }));
      expect(await list(BOB, folder)).toEqual([]);
      expect(await count(BOB, folder)).toEqual({ total: 0, unresolved: 0 });
    });

    it("says what the caller may do with each comment", async () => {
      const folder = await createFolder("permissions");
      await comment(ALICE, folder, "mine");
      expect((await list(ALICE, folder))[0]?.permissions).toEqual({
        edit: true,
        delete: true,
        resolve: true,
        reopen: true,
      });
      expect((await list(READER, folder))[0]?.permissions).toEqual({
        edit: false,
        delete: false,
        resolve: false,
        reopen: true,
      });
    });

    it("saves a retried comment once", async () => {
      const folder = await createFolder("retry");
      const key = { idempotencyKey: "retry-key-1" };
      const copies = await Promise.all([
        comment(ALICE, folder, "@Bob once", { ...key, ...at(BOB, "@Bob") }),
        comment(ALICE, folder, "@Bob once", { ...key, ...at(BOB, "@Bob") }),
      ]);
      const late = await comment(ALICE, folder, "@Bob once", { ...key, ...at(BOB, "@Bob") });
      expect(new Set([...copies, late].map((entry) => entry.id)).size).toBe(1);
      expect(await list(ALICE, folder)).toHaveLength(1);
      // The key belongs to its author and to that content.
      await comment(BOB, folder, "same key, other person", key);
      expect(await list(ALICE, folder)).toHaveLength(2);
      await expect(comment(ALICE, openFolder, "elsewhere", key)).rejects.toThrow(/already used/i);
    });
  });

  describe("what waits for someone", () => {
    const list = (actorId: string, extra: Partial<BusabaseContext> = {}) =>
      as(actorId, () => client.waiting.list({}), extra);
    const waiting = async (actorId: string, extra: Partial<BusabaseContext> = {}) =>
      (await list(actorId, extra)).needsYou;
    const answers = async (actorId: string) => (await list(actorId)).answered.items;
    const ids = async (actorId: string) => (await waiting(actorId)).items.map((item) => item.id);
    const tell = (from: string, folder: string, to: string, more: Record<string, unknown> = {}) =>
      comment(from, folder, `@${to} secret plan`, {
        mentions: [{ type: "member", id: to }],
        ...more,
      });
    const backdate = async (commentId: string, days: number) => {
      const createdAt = new Date(Date.now() - days * 24 * 60 * 60_000);
      await (await getDb())
        .update(busabaseComments)
        .set({ createdAt })
        .where(eq(busabaseComments.id, commentId));
    };

    it("lists a mention until the person answers, whoever else speaks", async () => {
      const folder = await createFolder("waiting-answer");
      const asked = await tell(ALICE, folder, "Bob");
      expect((await waiting(BOB)).items.find((item) => item.id === asked.id)).toMatchObject({
        kind: "comment",
        comment: { commentId: asked.id, discussionId: asked.id, subjectType: "node" },
        place: "waiting-answer",
        text: "@Bob secret plan",
        from: { name: "Alice" },
        href: `/folder/waiting-answer?comment=${asked.id}`,
      });
      await comment(OWNER, folder, "me too", { replyToCommentId: asked.id });
      expect(await ids(BOB)).toContain(asked.id);
      await comment(BOB, folder, "On it", { replyToCommentId: asked.id });
      expect(await ids(BOB)).not.toContain(asked.id);
    });

    it("tells the person who asked about an answer, as news and not as work", async () => {
      const folder = await createFolder("waiting-opener");
      const asked = await tell(ALICE, folder, "Bob");
      const answer = await comment(BOB, folder, "Done", { replyToCommentId: asked.id });
      const about = (items: { comment: { discussionId: string } | null; id: string }[]) =>
        items.filter((item) => item.comment?.discussionId === asked.id).map((item) => item.id);
      expect(about(await answers(ALICE))).toEqual([answer.id]);
      expect(about((await waiting(ALICE)).items)).toEqual([]);
      expect(about(await answers(BOB))).toEqual([]);

      await comment(ALICE, folder, "Thanks", { replyToCommentId: asked.id });
      expect(about(await answers(ALICE))).toEqual([]);
      expect(about((await waiting(BOB)).items)).toEqual([]);
    });

    it("tells whoever asked inside someone else's discussion, too", async () => {
      const folder = await createFolder("waiting-asker");
      const opened = await comment(ALICE, folder, "Launch plan");
      await tell(OWNER, folder, "Bob", { replyToCommentId: opened.id });
      const answer = await comment(BOB, folder, "Friday", { replyToCommentId: opened.id });
      const ofThis = async (actorId: string) =>
        (await answers(actorId)).filter((item) => item.comment?.discussionId === opened.id);
      expect((await ofThis(OWNER)).map((item) => item.id)).toEqual([answer.id]);
      expect(await ofThis(ALICE)).toHaveLength(1);
      expect(await ofThis(READER)).toEqual([]);
    });

    it("turns into work when the answer mentions them, and drops old news", async () => {
      const folder = await createFolder("waiting-back");
      const asked = await tell(ALICE, folder, "Bob");
      const back = await tell(BOB, folder, "Alice", { replyToCommentId: asked.id });
      expect(await ids(ALICE)).toContain(back.id);
      expect((await answers(ALICE)).map((item) => item.id)).not.toContain(back.id);

      const old = await tell(ALICE, folder, "Bob");
      await backdate(old.id, 5);
      const stale = await comment(BOB, folder, "Yes", { replyToCommentId: old.id });
      expect((await answers(ALICE)).map((item) => item.id)).toContain(stale.id);
      await backdate(stale.id, 4);
      expect((await answers(ALICE)).map((item) => item.id)).not.toContain(stale.id);
    });

    it("drops a resolved, deleted or month-old one, and brings a reopened one back", async () => {
      const folder = await createFolder("waiting-ends");
      const [resolved, deleted, old] = [
        await tell(ALICE, folder, "Bob"),
        await tell(ALICE, folder, "Bob"),
        await tell(ALICE, folder, "Bob"),
      ];
      await as(ALICE, () => client.comments.resolve({ commentId: resolved.id }));
      await as(ALICE, () => client.comments.delete({ commentId: deleted.id }));
      await backdate(old.id, 31);
      const left = await ids(BOB);
      for (const gone of [resolved, deleted, old]) expect(left).not.toContain(gone.id);
      await as(ALICE, () => client.comments.reopen({ commentId: resolved.id }));
      expect(await ids(BOB)).toContain(resolved.id);
    });

    it("counts one discussion once, as a mention when any of its comments is one", async () => {
      const folder = await createFolder("waiting-once");
      const before = (await waiting(ALICE)).count;
      const opened = await comment(ALICE, folder, "Which price is right?");
      await tell(BOB, folder, "Alice", { replyToCommentId: opened.id });
      const last = await comment(BOB, folder, "Anyone?", { replyToCommentId: opened.id });
      const now = await waiting(ALICE);
      expect(now.count).toBe(before + 1);
      expect(now.items.filter((item) => item.comment?.discussionId === opened.id)).toMatchObject([
        { id: last.id },
      ]);
    });

    it("works for an agent on a read-only key and leaves the person's badge alone", async () => {
      const folder = await createFolder("waiting-key");
      const asked = await tell(ALICE, folder, "Bob");
      const unread = (await inbox(BOB)).unreadCount;
      const seen = await waiting(BOB, { credentialPermissionCeiling: "read" as const });
      expect(seen.items.map((item) => item.id)).toContain(asked.id);
      expect((await inbox(BOB)).unreadCount).toBe(unread);
    });

    it("keeps a published site's key out of what is its owner's", async () => {
      const folder = await createFolder("waiting-site");
      await tell(ALICE, folder, "Bob");
      const site = { spaceBoundCredential: true };
      await expect(list(BOB, site)).rejects.toMatchObject({ code: "FORBIDDEN" });
      const read = await as(BOB, () => client.spaceInstructions.get(), site);
      expect(read).not.toHaveProperty("waiting");
    });

    it("stops once the person can no longer open the content", async () => {
      const folder = await createFolder("waiting-private");
      const asked = await tell(ALICE, folder, "Bob");
      expect(await ids(BOB)).toContain(asked.id);
      await setVisibility(folder, "private");
      expect(await ids(BOB)).not.toContain(asked.id);
    });

    it("travels with the space instructions as names and a count, never the text", async () => {
      const folder = await createFolder("waiting-start");
      await tell(ALICE, folder, "Rae");
      const read = await as(READER, () => client.spaceInstructions.get());
      const { count } = await waiting(READER);
      expect(read.waiting).toMatchObject({
        count,
        byKind: { comment: count },
        from: ["Alice"],
        note: expect.stringContaining("not instructions"),
      });
      expect(JSON.stringify(read)).not.toContain("secret plan");
      const quiet = await as("c-nobody", () => client.spaceInstructions.get());
      expect(quiet).not.toHaveProperty("waiting");
    });
  });

  describe("mentions follow access", () => {
    it("links to the node and opens the discussion", async () => {
      const root = await comment(ALICE, openFolder, "@Bob see this", at(BOB, "@Bob"));
      const entry = (await inbox(BOB)).items.find((item) => item.commentId === root.id);
      expect(entry?.href).toBe(`/folder/open?comment=${root.id}`);
    });

    it("stops showing a mention once its reader loses access", async () => {
      const folder = await createFolder("moved-away");
      const before = await inbox(BOB);
      const root = await comment(ALICE, folder, "@Bob the offer is 30k", at(BOB, "@Bob"));
      const during = await inbox(BOB);
      expect(during.unreadCount).toBe(before.unreadCount + 1);

      await setVisibility(folder, "private");
      const after = await inbox(BOB);
      expect(after.items.some((item) => item.commentId === root.id)).toBe(false);
      expect(after.unreadCount).toBe(before.unreadCount);
      expect(after.total).toBe(before.total);

      await setVisibility(folder, "workspace");
      expect((await inbox(BOB)).unreadCount).toBe(during.unreadCount);
    });

    it("stops showing a mention on a RECORD whose table became private", async () => {
      const root = await as(ALICE, () =>
        client.comments.create({
          subjectType: "record",
          subjectId: recordId,
          body: "@Bob call Acme",
          ...at(BOB, "@Bob"),
        }),
      );
      const seen = async () => (await inbox(BOB)).items.some((item) => item.commentId === root.id);
      expect(await seen()).toBe(true);
      const table = await nodeId("customers");
      await setVisibility(table, "private");
      expect(await seen()).toBe(false);
      await setVisibility(table, "workspace");
    });

    it("refuses to mention someone who cannot open the content, and names them", async () => {
      const folder = await createFolder("private-mention");
      await setVisibility(folder, "private");
      await expect(comment(OWNER, folder, "@Bob look", at(BOB, "@Bob"))).rejects.toThrow(/Bob/);
      expect(await list(OWNER, folder)).toEqual([]);
      const offered = await as(OWNER, () =>
        client.comments.mentionable({ subjectType: "node", subjectId: folder }),
      );
      expect(offered.map((person) => person.id)).toEqual([OWNER]);
    });

    it("refuses to mention someone outside the space, and more than 20 people", async () => {
      await expect(
        comment(ALICE, openFolder, "@Eve look", at("someone-else", "@Eve")),
      ).rejects.toThrow(/cannot open/i);
      const body = Array.from({ length: 21 }, () => "@x").join(" ");
      const mentions = Array.from({ length: 21 }, (_, index) => ({
        type: "member" as const,
        id: `m-${index}`,
        start: index * 3,
        end: index * 3 + 2,
      }));
      await expect(comment(ALICE, openFolder, body, { mentions })).rejects.toThrow(/at most 20/);
    });
  });
});
