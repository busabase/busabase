import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient, ORPCError } from "@orpc/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import { storage } from "openlib/storage";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  type BusabaseContext,
  type BusabaseNotificationEvent,
  runWithBusabaseContext,
  runWithEmbedContext,
} from "../src/context";
import { getDb } from "../src/db";
import {
  busabaseChangeRequests,
  busabaseComments,
  busabaseNodes,
  busabaseOperations,
  busabaseReviews,
} from "../src/db/schema";
import { resolveAssetContent } from "../src/domains/assets/logic/asset-content-logic";
import { noteDraftPrepared } from "../src/domains/tasks/logic/drafts";
import { handOverTasksOf, loadUndecidedChanges } from "../src/domains/tasks/logic/finish";
import { collectTaskReminders } from "../src/domains/tasks/logic/reminders";
import { busabaseTasks } from "../src/domains/tasks/schema/tasks";
import { id } from "../src/logic/kernel";
import { withRequestAttribution } from "../src/logic/request-attribution";
import { busabaseRouter } from "../src/router";

/**
 * Tasks from end to end on the real router and a real database: who sees one,
 * whose turn it is, what an agent may only prepare, and who is told what.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type Notice = Extract<BusabaseNotificationEvent, { kind: "task.notice" }>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "tasks-space";
const OWNER = "t-owner";
const LIN = "t-lin";
const ZHE = "t-zhe";
const ZHOU = "t-zhou";
const READER = "t-reader";
const ROSTER = [
  { id: OWNER, name: "Olivia", email: "olivia@example.com", image: null, role: "owner" },
  { id: LIN, name: "Lin", email: "lin@example.com", image: null, role: "member" },
  { id: ZHE, name: "Zhe", email: "zhe@example.com", image: null, role: "member" },
  { id: ZHOU, name: "Zhou", email: "zhou@example.com", image: null, role: "member" },
  { id: READER, name: "Rae", email: "rae@example.com", image: null, role: "member" },
];
const CODEX = {
  sourceProvenance: {
    owner: null,
    apiKey: { id: "key_1", name: "Zhe's key" },
    channel: "cli",
    agent: { id: "codex", name: "Codex" },
  },
} as unknown as Partial<BusabaseContext>;

describe("tasks", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let open = "";
  let finance = "";
  let baseId = "";
  let recordId = "";
  let events: BusabaseNotificationEvent[] = [];

  const as = <T>(actorId: string, fn: () => Promise<T>, extra: Partial<BusabaseContext> = {}) =>
    runWithBusabaseContext(
      {
        spaceId: SPACE,
        actorId,
        isSpaceManager: actorId === OWNER,
        permissionLevel: actorId === OWNER ? "manage" : actorId === READER ? "read" : "write",
        listMembers: async () => ROSTER as never,
        resolveUsers: async () => new Map(ROSTER.map((person) => [person.id, person as never])),
        onNotificationEvent: async (event: BusabaseNotificationEvent) => {
          events.push(event);
        },
        ...extra,
      } as BusabaseContext,
      fn,
    );
  /** A request of `actorId`'s agent, for a task when one is named. */
  const agent = <T>(
    actorId: string,
    fn: () => Promise<T>,
    taskId?: string,
    extra: Partial<BusabaseContext> = {},
  ) =>
    as(
      actorId,
      () =>
        withRequestAttribution(
          { method: "POST", headers: new Headers(taskId ? { "x-busabase-task": taskId } : {}) },
          fn,
        ),
      { ...CODEX, ...extra },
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

  const ask = async (
    from: string,
    to: string,
    more: Partial<Parameters<Client["tasks"]["create"]>[0]["tasks"][number]> = {},
  ) => {
    const { tasks } = await as(from, () =>
      client.tasks.create({ tasks: [{ title: "Change the price", assignee: to, ...more }] }),
    );
    return tasks[0] as (typeof tasks)[number];
  };
  const get = (actorId: string, taskId: string) => as(actorId, () => client.tasks.get({ taskId }));
  const say = (
    actorId: string,
    taskId: string,
    body: string,
    mention?: string,
    extra: Partial<BusabaseContext> = {},
  ) =>
    as(
      actorId,
      () =>
        client.comments.create({
          subjectType: "task",
          subjectId: taskId,
          body,
          mentions: mention ? [{ type: "member", id: mention }] : [],
        }),
      extra,
    );
  const waiting = async (actorId: string) => {
    const { needsYou } = await as(actorId, () => client.waiting.list({ limit: 50 }));
    expect(needsYou.count).toBe(needsYou.items.length);
    return needsYou.items;
  };
  const rename = (name: string) =>
    client.records.changeRequest({ operation: "update", recordId, fields: { name } });
  const recordName = async () => {
    const record = await as(OWNER, () => client.records.get({ recordId }));
    return record.headCommit.payload.name;
  };
  /** Approve, send back or merge one change request, as the review page does. */
  const decide = async (
    actorId: string,
    changeRequestId: string,
    what: "approved" | "rejected" | "merge",
  ) => {
    const changeRequestIds = [changeRequestId];
    const { results } = await as(actorId, () =>
      what === "merge"
        ? client.changeRequests.merge({ changeRequestIds })
        : client.changeRequests.review({ changeRequestIds, verdict: what, reason: "Because" }),
    );
    return results[0];
  };
  const changeRow = async (changeRequestId: string) => {
    const db = await getDb();
    const [row] = await db
      .select()
      .from(busabaseChangeRequests)
      .where(eq(busabaseChangeRequests.id, changeRequestId));
    if (!row) throw new Error(`missing change ${changeRequestId}`);
    return row;
  };
  const told = (what?: string) =>
    events
      .filter((event): event is Notice => event.kind === "task.notice")
      .filter((event) => !what || event.what === what)
      .map((event) => [event.what, ...event.recipientIds].join(" "));

  /** For notices whose order of people is not the point. */
  const sorted = (line: string) => line.split(" ").sort().join(" ");

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-tasks-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-tasks-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    open = await createFolder("open");
    finance = await createFolder("finance");
    await as(OWNER, async () => {
      await client.nodes.updateVisibility({ nodeId: finance, visibility: "private" });
      const base = await client.bases.create({
        slug: "prices",
        name: "Prices",
        fields: [{ slug: "name", name: "Name", type: "text", options: {} }],
        autoMerge: true,
      });
      if (!base.materialized) throw new Error("base");
      baseId = base.id;
      const record = await client.bases.createChangeRequest({
        baseId: base.id,
        fields: { name: "30" },
        autoMerge: true,
      });
      recordId = (record as { id: string }).id;
    });
  }, 120_000);

  beforeEach(async () => {
    const db = await getDb();
    await db.delete(busabaseTasks);
    await db.delete(busabaseComments);
    events = [];
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  it("goes from asking to done without any agent", async () => {
    const task = await ask(LIN, "zhou@example.com", { nodeId: open, dueDate: "2099-01-01" });
    expect(task).toMatchObject({
      status: "open",
      requester: { id: LIN },
      assignee: { id: ZHOU },
      turn: { id: ZHOU },
      place: { nodeId: open, name: "open", href: "/folder/open" },
      dueDate: "2099-01-01",
      overdue: false,
    });
    expect(told()).toEqual([`assigned ${ZHOU}`]);
    expect(await waiting(ZHOU)).toMatchObject([
      { kind: "task", from: { id: LIN }, text: "Change the price", href: `/tasks/${task.id}` },
    ]);
    expect(await waiting(LIN)).toEqual([]);

    const done = await as(ZHOU, () => client.tasks.update({ taskId: task.id, status: "done" }));
    expect(done).toMatchObject({ status: "done", turn: null });
    expect(told("done")).toEqual([`done ${LIN}`]);
    expect(await waiting(ZHOU)).toEqual([]);

    const { history } = await get(LIN, task.id);
    expect(history.map(({ action, actor }) => [action, actor?.id])).toEqual([
      ["task.created", LIN],
      ["task.completed", ZHOU],
    ]);
  });

  describe("an agent asking for its person", () => {
    const request = (input: object = {}) => ({
      tasks: [{ title: "Change the price", assignee: "zhou@example.com", dueDate: "2099-01-01" }],
      ...input,
    });

    /** The code that comes back with what has to be shown. */
    const codeFor = async (input: Parameters<typeof client.tasks.create>[0]): Promise<string> => {
      const refused = await agent(LIN, () => client.tasks.create(input)).catch(
        (error: { data?: { confirmation?: string } }) => error,
      );
      return (refused as { data: { confirmation: string } }).data.confirmation;
    };

    it("sends nothing until its person was shown what goes out", async () => {
      const before = (await as(OWNER, () => client.tasks.list({}))).total;
      const refusal = agent(LIN, () => client.tasks.create(request()));
      await expect(refusal).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        data: { reason: "ask_first" },
      });
      // What it has to show, with the person already looked up.
      await expect(refusal).rejects.toThrow(
        "Zhou (zhou@example.com): Change the price, by Thursday, 2099-01-01",
      );
      await expect(refusal).rejects.toThrow("find that first and add its nodeId");
      const confirmation = await codeFor(request());
      await expect(refusal).rejects.toThrow(`(CLI: --confirmation ${confirmation})`);
      expect(told()).toEqual([]);
      expect((await as(OWNER, () => client.tasks.list({}))).total).toBe(before);

      const { tasks } = await agent(LIN, () => client.tasks.create(request({ confirmation })));
      expect(tasks).toMatchObject([{ requester: { id: LIN }, assignee: { id: ZHOU } }]);
      expect(told()).toEqual([`assigned ${ZHOU}`]);
    });

    it("takes the yes only for the person, the words and the day that were shown", async () => {
      const confirmation = await codeFor(request());
      const shown = { title: "Change the price", assignee: "zhou@example.com" };
      for (const other of [
        { ...shown, dueDate: "2099-01-02" },
        { ...shown },
        { ...shown, dueDate: "2099-01-01", title: "Drop the price" },
        { ...shown, dueDate: "2099-01-01", assignee: ZHE },
      ]) {
        const input = { tasks: [other], confirmation };
        await expect(agent(LIN, () => client.tasks.create(input))).rejects.toThrow(
          "it is for another person or group, title or day",
        );
        // Not a dead end: the new code comes along, for when the user asked for just this.
        const next = await codeFor(input);
        expect(next).not.toBe(confirmation);
        await agent(LIN, () => client.tasks.create({ ...input, confirmation: next }));
      }
      // Guessing gets nowhere, and another person's agent cannot use it either.
      for (const guess of ["yes", "true", "00000000"]) {
        await expect(
          agent(LIN, () => client.tasks.create(request({ confirmation: guess }))),
        ).rejects.toMatchObject({ data: { reason: "ask_first" } });
      }
      await expect(
        agent(ZHE, () => client.tasks.create(request({ confirmation }))),
      ).rejects.toMatchObject({ data: { reason: "ask_first" } });
    });

    it("takes one yes for several people, with the details filled in afterwards", async () => {
      const tasks = [
        { title: "Site", assignee: ZHOU },
        { title: "Own part", assignee: "me" },
        { title: "Poster", assignee: ZHE, dueDate: "2099-01-01" },
      ];
      const confirmation = await codeFor({ tasks });
      const detailed = tasks.map((task) => ({ ...task, brief: { why: "The price changes" } }));
      const created = await agent(LIN, () =>
        client.tasks.create({ tasks: detailed.reverse(), confirmation }),
      );
      expect(created.tasks).toHaveLength(3);
    });

    it("needs no yes for a note to its own person, and people need none at all", async () => {
      await agent(LIN, () => client.tasks.create({ tasks: [{ title: "Own", assignee: "me" }] }));
      await as(LIN, () => client.tasks.create(request()));
      expect(told()).toEqual([`assigned ${ZHOU}`]);
    });

    it("changes nothing the other person is told about without that word", async () => {
      const task = await ask(LIN, ZHOU);
      const update = (input: object) => () => client.tasks.update({ taskId: task.id, ...input });
      const refused = { data: { reason: "ask_first" } };
      for (const input of [
        { status: "done" },
        { dueDate: "2099-01-01" },
        { assignee: ZHE },
        { note: "Hi" },
      ]) {
        await expect(agent(ZHOU, update(input))).rejects.toMatchObject(refused);
      }
      expect(await get(LIN, task.id)).toMatchObject({ status: "open", assignee: { id: ZHOU } });
      expect(told()).toEqual([`assigned ${ZHOU}`]);
      await agent(ZHOU, update({ seen: true }));
      await agent(ZHOU, update({ status: "done", confirmedByUser: true }));
      expect(told("done")).toEqual([`done ${LIN}`]);

      const { tasks } = await agent(LIN, () =>
        client.tasks.create({ tasks: [{ title: "Own", assignee: "me" }] }),
      );
      await agent(LIN, () =>
        client.tasks.update({ taskId: tasks[0]?.id as string, status: "done" }),
      );
    });

    it("asks before a task of one's own goes to somebody else", async () => {
      const task = await ask(ZHE, ZHE);
      await expect(
        agent(ZHE, () => client.tasks.update({ taskId: task.id, assignee: ZHOU })),
      ).rejects.toMatchObject({ data: { reason: "ask_first" } });
      expect(told()).toEqual([]);
      expect(await get(ZHE, task.id)).toMatchObject({ assignee: { id: ZHE } });
      // "They agreed" is ticked too easily: like for a new task, it takes the code that comes
      // with what they have to be shown, and that code stands for this person only.
      const handTo = (assignee: string, confirmation?: string) =>
        agent(ZHE, () =>
          client.tasks.update({ taskId: task.id, assignee, confirmation, confirmedByUser: true }),
        );
      const refused = await handTo(ZHOU).catch((error) => error);
      expect(refused.data).toMatchObject({ reason: "ask_first" });
      const { confirmation } = refused.data;
      await expect(handTo(LIN, confirmation)).rejects.toMatchObject({
        data: { reason: "ask_first" },
      });
      expect(told()).toEqual([]);
      expect(await handTo(ZHOU, confirmation)).toMatchObject({ assignee: { id: ZHOU } });
      expect(told()).toEqual([`assigned ${ZHOU}`]);
    });

    it("holds an agent nobody can name to the same rules", async () => {
      // A self-hosted server knows that its API is for agents, not which one calls.
      const nameless = { agentSurface: true, sourceProvenance: undefined };
      await expect(
        as(
          LIN,
          () => client.tasks.create({ tasks: [{ title: "Change the price", assignee: ZHE }] }),
          nameless,
        ),
      ).rejects.toMatchObject({ data: { reason: "ask_first" } });
      const task = await ask(LIN, ZHE, { recordId });
      const change = (await agent(ZHE, () => rename("Nameless"), task.id)) as { id: string };
      const before = await recordName();
      await expect(
        as(ZHE, () => client.tasks.approve({ taskId: task.id }), nameless),
      ).rejects.toMatchObject({ data: { reason: "ask_first" } });
      const { results } = await as(
        ZHE,
        () => client.changeRequests.review({ changeRequestIds: [change.id], verdict: "approved" }),
        nameless,
      );
      expect(results).toMatchObject([{ ok: false }]);
      expect(await recordName()).toBe(before);
    });

    it("cannot get around it by handing over a comment", async () => {
      const body = "@Zhou change the price";
      const handOver = () =>
        client.comments.create({
          subjectType: "node",
          subjectId: open,
          body,
          mentions: [{ type: "member", id: ZHOU, start: 0, end: 5 }],
          asTask: {},
        });
      await expect(agent(LIN, handOver)).rejects.toMatchObject({
        data: { reason: "cannot_become_task" },
      });
      expect(told()).toEqual([]);
      await as(LIN, handOver);
      expect(told()).toEqual([`assigned ${ZHOU}`]);
    });
  });

  describe("whose turn it is", () => {
    it("moves to whoever the assignee asks, and back with the answer", async () => {
      const task = await ask(LIN, ZHOU);
      await say(ZHOU, task.id, "@Lin which price?", LIN);
      expect(await get(ZHOU, task.id)).toMatchObject({ status: "waiting", turn: { id: LIN } });
      expect(told("asked")).toEqual([`asked ${LIN}`]);
      expect(await waiting(ZHOU)).toEqual([]);
      const [question] = await waiting(LIN);
      expect(question).toMatchObject({ kind: "task_question", from: { id: ZHOU } });
      expect(question?.text).toContain("which price?");
      expect(question?.comment).toMatchObject({ subjectType: "task", subjectId: task.id });

      await say(LIN, task.id, "35");
      expect(await get(ZHOU, task.id)).toMatchObject({ status: "in_progress", turn: { id: ZHOU } });
      expect(told("answered")).toEqual([`answered ${ZHOU}`]);
      expect(await waiting(LIN)).toEqual([]);
      expect(await waiting(ZHOU)).toHaveLength(1);
    });

    it("stays when somebody other than the assignee mentions a person", async () => {
      const task = await ask(LIN, ZHOU);
      await say(LIN, task.id, "@Zhe can you help here?", ZHE);
      expect(await get(LIN, task.id)).toMatchObject({ status: "open", turn: { id: ZHOU } });
      expect(await waiting(ZHE)).toMatchObject([{ kind: "comment", from: { id: LIN } }]);
      expect(told()).toEqual([`assigned ${ZHOU}`, `mentioned ${ZHE}`, `message ${ZHOU}`]);
    });

    it("tells the other side about words that mention nobody, and asks nothing of them", async () => {
      const task = await ask(LIN, ZHOU);
      await say(ZHOU, task.id, "Half of it is done");
      expect(told("message")).toEqual([`message ${LIN}`]);
      expect(await waiting(LIN)).toEqual([]);
      expect(await get(LIN, task.id)).toMatchObject({ status: "in_progress" });
    });

    it("comes back when the question is deleted", async () => {
      const task = await ask(LIN, ZHOU);
      const question = await say(ZHOU, task.id, "@Lin which price?", LIN);
      await as(ZHOU, () => client.comments.delete({ commentId: question.id }));
      expect(await get(LIN, task.id)).toMatchObject({ status: "in_progress", turn: { id: ZHOU } });
      expect(await waiting(LIN)).toEqual([]);
    });

    it("counts one task once, also when the person is mentioned in it", async () => {
      const task = await ask(LIN, ZHOU);
      await say(LIN, task.id, "@Zhou it is urgent", ZHOU);
      expect(await waiting(ZHOU)).toMatchObject([{ kind: "task" }]);
      await as(ZHOU, () => client.tasks.update({ taskId: task.id, status: "done" }));
      expect(await waiting(ZHOU)).toEqual([]);
    });

    it("stops waiting for someone who knows and works on it, until the day comes", async () => {
      const task = await ask(LIN, ZHOU, { dueDate: "2099-01-01" });
      await say(ZHOU, task.id, "On it");
      expect(await waiting(ZHOU)).toEqual([]);
      await as(LIN, () => client.tasks.update({ taskId: task.id, dueDate: "2020-01-01" }));
      expect(told("due_changed")).toEqual([`due_changed ${ZHOU}`]);
      expect(await waiting(ZHOU)).toMatchObject([{ dueAt: "2020-01-01", task: { overdue: true } }]);
    });

    it("does not take an agent's words for its person knowing", async () => {
      const task = await ask(LIN, ZHE);
      await say(ZHE, task.id, "Codex is on it", undefined, CODEX);
      expect(await waiting(ZHE)).toHaveLength(1);
      await as(ZHE, () => client.tasks.update({ taskId: task.id, seen: true }));
      expect(await waiting(ZHE)).toEqual([]);
    });
  });

  describe("who sees a task", () => {
    it("shows one on private content only to its two people and the managers", async () => {
      await as(OWNER, () =>
        client.nodes.principals.add({
          nodeId: finance,
          principalType: "user",
          principalId: LIN,
          role: "read",
        }),
      );
      await expect(ask(LIN, ZHOU, { nodeId: finance })).rejects.toMatchObject({
        data: { reason: "assignee_without_access", names: ["Zhou"] },
      });
      const task = await ask(LIN, OWNER, { nodeId: finance });
      await expect(get(ZHOU, task.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await as(ZHOU, () => client.tasks.list({}))).items).toEqual([]);
      expect((await as(OWNER, () => client.tasks.list({}))).items).toHaveLength(1);
    });

    it("keeps a limited one between its two people in every list", async () => {
      const task = await ask(LIN, ZHOU, { nodeId: open, visibility: "involved", title: "Secret" });
      await say(ZHOU, task.id, "The secret answer is 42");
      for (const outsider of [ZHE, READER]) {
        await expect(get(outsider, task.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
        await expect(say(outsider, task.id, "hi")).rejects.toMatchObject({ code: "NOT_FOUND" });
        const everywhere = await as(outsider, async () =>
          JSON.stringify([
            await client.tasks.list({ status: "all", nodeId: open }),
            await client.activity.listPaged({ page: 1, pageSize: 100 } as never),
            await client.auditEvents.list({ limit: 100 } as never),
            await client.waiting.list({ limit: 50 }),
          ]),
        );
        expect(everywhere).not.toContain("ecret");
        expect(everywhere).not.toContain(task.id);
      }
      expect(await get(OWNER, task.id)).toMatchObject({ title: "Secret" });
      await expect(say(LIN, task.id, "@Zhe look", ZHE)).rejects.toMatchObject({
        data: { reason: "mention_without_access" },
      });
      await expect(
        as(LIN, () => client.tasks.update({ taskId: task.id, assignee: ZHE })),
      ).rejects.toMatchObject({ data: { reason: "involved_only" } });
    });

    it("gives link holders and a published site's key nothing", async () => {
      const task = await ask(LIN, ZHOU, { nodeId: open });
      await expect(
        runWithEmbedContext({ spaceId: SPACE, embedTargetNodeId: open } as never, () =>
          client.tasks.get({ taskId: task.id }),
        ),
      ).rejects.toThrow();
      await expect(
        as(LIN, () => client.tasks.list({}), { spaceBoundCredential: true }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("lets a read-only member ask, but not a read-only key", async () => {
      expect((await ask(READER, ZHOU)).requester.id).toBe(READER);
      await expect(
        as(LIN, () => client.tasks.create({ tasks: [{ title: "x", assignee: ZHOU }] }), {
          ...CODEX,
          credentialPermissionCeiling: "read",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  describe("asking", () => {
    it("asks several people in one go: one message each, one when all is done", async () => {
      const request = () =>
        as(LIN, () =>
          client.tasks.create({
            groupTitle: "Price change",
            idempotencyKey: "price-change-1",
            tasks: [
              { title: "Website", assignee: "Zhou" },
              { title: "Plugin", assignee: "Zhou" },
              { title: "Poster", assignee: "Zhe" },
            ],
          }),
        );
      const { groupId, tasks } = await request();
      expect(told()).toEqual([`assigned ${ZHOU}`, `assigned ${ZHE}`]);
      expect((events[0] as Notice).tasks.map(({ title }) => title)).toEqual(["Website", "Plugin"]);
      expect(tasks[0]?.group).toEqual({ id: groupId, title: "Price change", done: 0, total: 3 });

      const again = await request();
      expect(again.tasks.map(({ id }) => id)).toEqual(tasks.map(({ id }) => id));
      expect(told()).toHaveLength(2);

      for (const task of tasks) {
        expect(told("done")).toEqual([]);
        await as(task.assignee?.id as string, () =>
          client.tasks.update({ taskId: task.id, status: "done" }),
        );
      }
      expect(told("done")).toEqual([`done ${LIN}`]);
    });

    it("creates none of them when one person is unknown", async () => {
      await expect(
        as(LIN, () =>
          client.tasks.create({
            tasks: [
              { title: "One", assignee: ZHOU },
              { title: "Two", assignee: "Nobody" },
            ],
          }),
        ),
      ).rejects.toMatchObject({ data: { reason: "not_a_member", given: "Nobody" } });
      expect((await as(LIN, () => client.tasks.list({}))).total).toBe(0);
      expect(events).toEqual([]);
    });

    it("turns a comment into a task that replaces the mention", async () => {
      const body = "@Zhou change it to 35\nCosts went up.";
      await as(LIN, () =>
        client.comments.create({
          subjectType: "record",
          subjectId: recordId,
          body,
          mentions: [{ type: "member", id: ZHOU }],
          asTask: { dueDate: "2099-01-01", timeZone: "Asia/Shanghai" },
        }),
      );
      const { items } = await as(ZHOU, () => client.tasks.list({ recordId }));
      expect(items).toMatchObject([
        {
          title: "change it to 35",
          brief: { why: "change it to 35\nCosts went up." },
          dueDate: "2099-01-01",
          assignee: { id: ZHOU },
          place: { recordId, name: "Prices / 30" },
        },
      ]);
      expect(await waiting(ZHOU)).toMatchObject([{ kind: "task" }]);
      expect(events.map((event) => event.kind)).toEqual(["task.notice"]);
      await expect(
        as(LIN, () =>
          client.comments.create({
            subjectType: "record",
            subjectId: recordId,
            body: "somebody should",
            asTask: {},
          }),
        ),
      ).rejects.toMatchObject({ data: { reason: "cannot_become_task" } });
    });
  });

  it("keeps a mention for whoever did not get the task that came from it", async () => {
    const body = "@Zhou @Zhe please check the price";
    const comment = await as(LIN, () =>
      client.comments.create({
        subjectType: "record",
        subjectId: recordId,
        body,
        mentions: [
          { type: "member", id: ZHOU },
          { type: "member", id: ZHE },
        ],
      }),
    );
    const { tasks } = await as(LIN, () =>
      client.tasks.create({
        tasks: [{ title: "Check the price", assignee: ZHE, recordId }],
        sourceCommentId: comment.id,
      }),
    );
    expect((await waiting(ZHE)).map(({ kind }) => kind)).toEqual(["task"]);
    expect((await waiting(ZHOU)).map(({ kind }) => kind)).toEqual(["comment"]);
    // Handed over, it does not come back to the one who had it.
    await as(ZHE, () => client.tasks.update({ taskId: tasks[0]?.id as string, assignee: OWNER }));
    expect(await waiting(ZHE)).toEqual([]);
  });

  describe("something that takes several days", () => {
    const DAYS = { startDate: "2099-01-01", dueDate: "2099-01-03" };
    const move = (taskId: string, input: object) =>
      as(ZHOU, () => client.tasks.update({ taskId, ...input }));
    const falling = async (input: object) =>
      (await as(LIN, () => client.tasks.list(input))).items.map(({ title }) => title).toSorted();

    it("needs a last day, not before the first", async () => {
      await expect(ask(LIN, ZHOU, { startDate: "2099-01-01" })).rejects.toThrow("needs a last one");
      await expect(ask(LIN, ZHOU, { ...DAYS, startDate: "2099-01-04" })).rejects.toThrow(
        "is after the last one",
      );
      const task = await ask(LIN, ZHOU, DAYS);
      expect(task).toMatchObject(DAYS);
      await expect(move(task.id, { startDate: "2099-01-04" })).rejects.toThrow("is after");
      await expect(move(task.id, { dueDate: null, startDate: "2099-01-01" })).rejects.toThrow(
        "needs a last one",
      );
      expect((await get(LIN, task.id)).startDate).toBe(DAYS.startDate);
      // One day is one day, however it was written.
      expect(await ask(LIN, ZHOU, { ...DAYS, startDate: DAYS.dueDate })).toMatchObject({
        startDate: null,
        dueDate: DAYS.dueDate,
      });
    });

    it("moves as a whole when the last day goes before the first, and keeps what it was", async () => {
      const task = await ask(LIN, ZHOU, DAYS);
      expect(await move(task.id, { dueDate: "2098-12-20" })).toMatchObject({
        startDate: "2098-12-18",
        dueDate: "2098-12-20",
      });
      expect(await move(task.id, { startDate: null })).toMatchObject({ startDate: null });
      expect(await move(task.id, { dueDate: "2098-12-21" })).toMatchObject({ startDate: null });
      expect(told("due_changed")).toEqual(Array(3).fill(`due_changed ${LIN}`));
      const { history } = await get(LIN, task.id);
      expect(history.slice(1).map(({ detail }) => detail)).toEqual([
        {
          from: "2099-01-03",
          to: "2098-12-20",
          fromStart: "2099-01-01",
          toStart: "2098-12-18",
        },
        { from: "2098-12-20", to: "2098-12-20", fromStart: "2098-12-18", toStart: null },
        { from: "2098-12-20", to: "2098-12-21" },
      ]);
      // The same days again are no change: nobody hears of it.
      await move(task.id, { dueDate: "2098-12-21", startDate: "2098-12-21" });
      expect(told("due_changed")).toHaveLength(3);
    });

    it("is found on each of its days, and what has no day apart from them", async () => {
      await ask(LIN, ZHOU, { ...DAYS, title: "Window" });
      await ask(LIN, ZHOU, { dueDate: "2099-01-05", title: "Menu" });
      await ask(LIN, ZHOU, { title: "Some day" });
      const on = (day: string) => falling({ person: "me", from: day, to: day });
      expect(await on("2098-12-31")).toEqual([]);
      for (const day of ["2099-01-01", "2099-01-02", "2099-01-03"]) {
        expect(await on(day), day).toEqual(["Window"]);
      }
      expect(await on("2099-01-04")).toEqual([]);
      expect(await falling({ from: "2099-01-03", to: "2099-01-05" })).toEqual(["Menu", "Window"]);
      expect(await falling({ from: "2099-01-04" })).toEqual(["Menu"]);
      expect(await falling({ undated: true })).toEqual(["Some day"]);
      expect(await falling({ undated: false })).toEqual(["Menu", "Window"]);
    });

    it("waits for its last day, not for its first", async () => {
      const task = await ask(LIN, ZHOU, { startDate: "2020-01-01", dueDate: "2099-01-03" });
      await move(task.id, { seen: true });
      await say(ZHOU, task.id, "On it");
      expect(task.overdue).toBe(false);
      expect(await waiting(ZHOU)).toEqual([]);
    });

    it("shows both days to whoever has to say yes, and takes the yes for these only", async () => {
      const wanted = { title: "Window", assignee: "zhou@example.com", ...DAYS };
      const refusal = async (task: object, confirmation?: string) =>
        (await agent(LIN, () =>
          client.tasks.create({ tasks: [task as typeof wanted], confirmation }),
        ).catch((error: unknown) => error)) as Error & { data: { confirmation: string } };
      const first = await refusal(wanted);
      expect(first.message).toContain("Window, from Thursday, 2099-01-01, by Saturday, 2099-01-03");
      const { confirmation } = first.data;
      expect(
        (await refusal({ ...wanted, startDate: "2099-01-02" }, confirmation)).message,
      ).toContain("title or day");
      const { tasks } = await agent(LIN, () =>
        client.tasks.create({ tasks: [wanted], confirmation }),
      );
      expect(tasks).toMatchObject([DAYS]);
    });
  });

  describe("changing", () => {
    it("lets either side finish or reopen it, and only the one who asked call it off", async () => {
      const task = await ask(LIN, ZHOU);
      await expect(
        as(ZHOU, () => client.tasks.update({ taskId: task.id, status: "cancelled" })),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        as(ZHE, () => client.tasks.update({ taskId: task.id, status: "done" })),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await as(LIN, () => client.tasks.update({ taskId: task.id, status: "done" }));
      expect(told("done")).toEqual([`done ${ZHOU}`]);
      await as(ZHOU, () =>
        client.tasks.update({ taskId: task.id, status: "open", note: "The poster is missing" }),
      );
      expect(await get(ZHOU, task.id)).toMatchObject({
        status: "open",
        turn: { id: ZHOU },
        messages: [{ body: "The poster is missing" }],
      });
      expect(told("reopened")).toEqual([`reopened ${LIN}`]);
      await as(LIN, () => client.tasks.update({ taskId: task.id, status: "cancelled" }));
      expect(told("cancelled")).toEqual([`cancelled ${ZHOU}`]);
    });

    it("corrects one part of what was asked and keeps the rest", async () => {
      const task = await ask(LIN, ZHOU, {
        brief: { why: "Costs went up", doneWhen: "It says 36" },
      });
      const change = { taskId: task.id, brief: { doneWhen: "It says 39" } };
      expect((await as(LIN, () => client.tasks.update(change))).brief).toEqual({
        why: "Costs went up",
        materials: null,
        doneWhen: "It says 39",
      });
    });

    it("keeps what was edited as it was and as it is, and nothing when it reads the same", async () => {
      const task = await ask(LIN, ZHOU, { title: "Poster", brief: { doneWhen: "It says 36" } });
      const edit = (change: Record<string, unknown>) =>
        as(LIN, () => client.tasks.update({ taskId: task.id, ...change }));
      await edit({ title: "Poster", brief: { doneWhen: "It says 36" } });
      await edit({ title: "Two posters", brief: { why: "Costs went up", doneWhen: "It says 36" } });
      const { history } = await get(ZHOU, task.id);
      expect(history.filter(({ action }) => action === "task.edited")).toMatchObject([
        {
          actor: { id: LIN },
          detail: {
            from: { title: "Poster", why: null },
            to: { title: "Two posters", why: "Costs went up" },
          },
        },
      ]);
    });

    it("hands it over with a word, and tells the one who asked", async () => {
      const task = await ask(LIN, ZHE);
      await as(ZHE, () =>
        client.tasks.update({ taskId: task.id, assignee: "Zhou", note: "He owns the site" }),
      );
      expect(told()).toEqual([`assigned ${ZHE}`, `assigned ${ZHOU}`, `handed_over ${LIN}`]);
      expect(await waiting(ZHE)).toEqual([]);
      expect(await waiting(ZHOU)).toHaveLength(1);
    });
  });

  describe("an agent working on one", () => {
    it("lets only one of two agents take it", async () => {
      const task = await ask(LIN, ZHE);
      const results = await Promise.allSettled(
        [1, 2].map(() => agent(ZHE, () => client.tasks.claim({ taskId: task.id }))),
      );
      const won = results.filter((result) => result.status === "fulfilled");
      const lost = results.filter((result) => result.status === "rejected");
      expect(won).toHaveLength(1);
      expect(lost).toMatchObject([
        { reason: { data: { reason: "already_claimed", by: "Codex" } } },
      ]);
      const claimId = (won[0] as PromiseFulfilledResult<{ claimId: string }>).value.claimId;
      expect(await get(LIN, task.id)).toMatchObject({ claim: { by: "Codex" } });
      await agent(ZHE, () => client.tasks.claim({ taskId: task.id, claimId }));
      await agent(ZHE, () => client.tasks.claim({ taskId: task.id, claimId, release: true }));
      await agent(ZHE, () => client.tasks.claim({ taskId: task.id }));
      await expect(
        agent(ZHOU, () => client.tasks.claim({ taskId: task.id })),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("keeps its change as a draft until the person says yes", async () => {
      const before = await recordName();
      const task = await ask(LIN, ZHE, { recordId });
      const change = (await agent(ZHE, () => rename("35"), task.id)) as {
        id: string;
        task?: { next?: string };
      };
      expect(await recordName()).toBe(before);
      // Their agent hears at once that it is their own yes, not that of whoever asked.
      expect(change.task).toMatchObject({ id: task.id, heldFor: { id: ZHE }, heldForYou: true });
      expect(change.task?.next).toContain("the person you work for, and for nobody else's");
      // And with what it passes the yes on: the version it is about.
      const { draftsVersion } = await get(ZHE, task.id);
      expect(change.task).toMatchObject({ draftsVersion });
      expect(change.task?.next).toContain(`--drafts-version ${draftsVersion} --confirmed-by-user`);
      expect(await get(LIN, task.id)).toMatchObject({
        status: "in_progress",
        turn: { id: ZHE },
        drafts: [{ changeRequestId: change.id, state: "needs_yes", via: "Codex" }],
      });
      // Nobody is asked to review it, and nobody else can decide about it.
      expect(told()).toEqual([`assigned ${ZHE}`]);
      expect(events.filter(({ kind }) => kind !== "task.notice")).toEqual([]);
      for (const actorId of [OWNER, ZHOU]) {
        const inbox = await as(actorId, () =>
          client.changeRequests.inboxSnapshot({ status: ["in_review"], page: 1, pageSize: 20 }),
        );
        expect(inbox).toMatchObject({ total: 0, counts: { review: 0 } });
        for (const what of ["approved", "rejected", "merge"] as const) {
          expect(await decide(actorId, change.id, what)).toMatchObject({ ok: false });
        }
        await expect(
          as(actorId, () => client.tasks.approve({ taskId: task.id })),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      expect(await waiting(ZHE)).toMatchObject([
        { kind: "task", task: { drafts: [{ changeRequestId: change.id }] } },
      ]);
      await expect(
        as(ZHE, () => client.tasks.update({ taskId: task.id, status: "done" })),
      ).rejects.toMatchObject({ data: { reason: "drafts_waiting" } });

      // Neither the task nor the review page lets their agent say it for them.
      await expect(
        agent(ZHE, () =>
          client.tasks.approve({ taskId: task.id, draftsVersion: draftsVersion as string }),
        ),
      ).rejects.toMatchObject({ data: { reason: "ask_first" } });
      const { results } = await agent(ZHE, () =>
        client.changeRequests.review({ changeRequestIds: [change.id], verdict: "approved" }),
      );
      expect(results).toMatchObject([{ ok: false }]);
      expect(await recordName()).toBe(before);

      const yes = (version?: string) =>
        agent(ZHE, () =>
          client.tasks.approve({
            taskId: task.id,
            confirmedByUser: true,
            draftsVersion: version,
          }),
        );
      // A yes to what? They may have been shown something older.
      await expect(yes()).rejects.toMatchObject({
        message: expect.stringContaining("--drafts-version"),
        data: { reason: "ask_first" },
      });
      expect(await recordName()).toBe(before);
      expect(await yes(draftsVersion as string)).toMatchObject({ status: "done" });
      expect(await recordName()).toBe("35");
      expect(told("done")).toEqual([`done ${LIN}`]);
    });

    it("refuses what cannot wait, and a task that is closed or somebody else's", async () => {
      const task = await ask(LIN, ZHE);
      await expect(
        agent(
          ZHE,
          () => client.nodes.updateMetadata({ nodeId: open, metadata: { note: "x" } }),
          task.id,
        ),
      ).rejects.toThrow(/cannot wait as a draft/);
      await expect(agent(ZHOU, () => rename("99"), task.id)).rejects.toMatchObject({
        data: { reason: "not_your_task" },
      });
      await expect(agent(ZHE, () => rename("99"), "nonsense")).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await as(LIN, () => client.tasks.update({ taskId: task.id, status: "cancelled" }));
      await expect(agent(ZHE, () => rename("99"), task.id)).rejects.toMatchObject({
        data: { reason: "task_closed" },
      });
      expect(await recordName()).not.toBe("99");
    });

    it("refuses settings of the whole space, which no key level turns into a draft", async () => {
      const task = await ask(LIN, OWNER);
      const hook = { name: "Hook", url: "https://example.com/hook", events: ["record.created"] };
      for (const call of [
        () => client.webhooks.create(hook as never),
        () => client.spaceInstructions.update({ content: "x" } as never),
        () => client.dump.importBegin({} as never),
      ]) {
        await expect(agent(OWNER, call, task.id)).rejects.toMatchObject({
          data: { reason: "no_drafts_here" },
        });
      }
      expect(await as(OWNER, () => client.webhooks.list())).toEqual([]);
      // Looking is fine, and so is putting a file up for the draft.
      await agent(OWNER, () => client.webhooks.list(), task.id);
    });

    it("shows words said after the draft first, and throws a draft away on request", async () => {
      const task = await ask(LIN, ZHE, { recordId });
      const before = await recordName();
      const change = (await agent(ZHE, () => rename("36"), task.id)) as { id: string };
      await say(LIN, task.id, "Make it 37 instead");
      expect(await get(ZHE, task.id)).toMatchObject({ newWords: { text: "Make it 37 instead" } });
      await as(ZHE, () =>
        client.tasks.update({ taskId: task.id, status: "done", discardDrafts: true }),
      );
      const db = await getDb();
      const [row] = await db
        .select()
        .from(busabaseChangeRequests)
        .where(eq(busabaseChangeRequests.id, change.id));
      expect(row).toMatchObject({ status: "abandoned", heldFor: null, taskId: task.id });
      expect(await recordName()).toBe(before);
    });

    it("goes to a reviewer where the person may not decide, and ends with the review", async () => {
      const task = await ask(LIN, READER, { recordId });
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      const change = (await agent(READER, () => rename("38"), task.id, proposer)) as {
        id: string;
      };
      const approved = await as(READER, () => client.tasks.approve({ taskId: task.id }), proposer);
      expect(approved).toMatchObject({
        status: "waiting",
        turn: null,
        drafts: [{ state: "in_review" }],
      });
      expect(events.map(({ kind }) => kind)).toContain("change_request.pending_review");

      await as(ZHOU, () => client.tasks.update({ taskId: task.id, join: true }));
      events = [];
      expect(await decide(OWNER, change.id, "rejected")).toMatchObject({ ok: true });
      expect(await get(LIN, task.id)).toMatchObject({ status: "open", turn: { id: READER } });
      // Whoever has it hears it once, as the one who submitted the change.
      expect(told()).toEqual([`sent_back ${LIN} ${ZHOU}`]);
      expect(events.filter(({ kind }) => kind !== "task.notice")).toMatchObject([
        { changeRequestId: change.id },
      ]);
      // Voted on again, the task is where it was.
      events = [];
      await decide(OWNER, change.id, "rejected");
      expect(told()).toEqual([]);

      // As it is after all: only somebody who has seen what was sent back can say so.
      const { draftsVersion } = await get(READER, task.id);
      await as(
        READER,
        () => client.tasks.approve({ taskId: task.id, draftsVersion: draftsVersion as string }),
        proposer,
      );
      await decide(OWNER, change.id, "approved");
      expect(await decide(OWNER, change.id, "merge")).toMatchObject({ ok: true });
      expect(await get(LIN, task.id)).toMatchObject({ status: "done" });
      expect(await recordName()).toBe("38");
      expect(told("done")).toEqual([`done ${LIN} ${ZHOU}`]);
    });

    it("tells whoever asked when a reviewer closes the change, not when it is taken back", async () => {
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      for (const [actorId, expected] of [
        [OWNER, [`sent_back ${LIN}`]],
        [READER, []],
        // Whoever asked closed it themselves: only the other one has something to hear.
        [LIN, []],
      ] as const) {
        const task = await ask(LIN, READER, { recordId });
        const change = (await agent(READER, () => rename("Closed"), task.id, proposer)) as {
          id: string;
        };
        await as(READER, () => client.tasks.approve({ taskId: task.id }), proposer);
        events = [];
        await as(
          actorId,
          () => client.changeRequests.close({ changeRequestId: change.id }),
          actorId === READER ? proposer : {},
        );
        expect(told(), actorId).toEqual(expected);
        expect(await get(LIN, task.id)).toMatchObject({ status: "open", turn: { id: READER } });
      }
    });

    it("tells whoever has the task that their change could not be merged", async () => {
      const task = await ask(LIN, READER, { recordId });
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      const change = (await agent(READER, () => rename("Too late"), task.id, proposer)) as {
        id: string;
      };
      await as(READER, () => client.tasks.approve({ taskId: task.id }), proposer);
      await decide(OWNER, change.id, "approved");
      await as(OWNER, () => rename("Faster"));
      events = [];
      expect(await decide(OWNER, change.id, "merge")).toMatchObject({ ok: false });
      expect(await changeRow(change.id)).toMatchObject({ status: "conflict" });
      // Nothing else tells them, though they submitted it.
      expect(told()).toEqual([`sent_back ${LIN} ${READER}`]);
    });

    it("takes a yes on the review page for the same yes", async () => {
      const task = await ask(LIN, ZHE, { recordId });
      const change = (await agent(ZHE, () => rename("39"), task.id)) as { id: string };
      await decide(ZHE, change.id, "approved");
      expect(await decide(ZHE, change.id, "merge")).toMatchObject({ ok: true });
      expect(await get(LIN, task.id)).toMatchObject({ status: "done" });
    });

    it("redoes a draft the person wants different, on their words", async () => {
      const task = await ask(LIN, ZHE, { recordId });
      const change = (await agent(ZHE, () => rename("40"), task.id)) as { id: string };
      expect(await get(ZHE, task.id)).toMatchObject({
        you: { assignee: true, requester: false, turn: true, needed: true },
      });
      await as(ZHE, () => client.tasks.update({ taskId: task.id, seen: true }));
      await as(ZHE, () =>
        client.changeRequests.review({
          changeRequestIds: [change.id],
          verdict: "rejected",
          reason: "A bigger number",
        }),
      );
      expect(await get(ZHE, task.id)).toMatchObject({
        you: { turn: true, needed: false },
        drafts: [{ state: "redoing", feedback: "A bigger number" }],
      });
      // Nothing for the person to do, but their agent has to hear about it.
      expect(await waiting(ZHE)).toMatchObject([
        { what: expect.stringContaining("sent the draft back"), task: { drafts: [] } },
      ]);
      expect(told("done")).toEqual([]);
      // No reviewer is called: everybody involved in the change is the person themself.
      expect(events.map(({ kind }) => kind)).not.toContain("change_request.pending_review");

      const { operations } = await as(ZHE, () =>
        client.changeRequests.get({ changeRequestId: change.id }),
      );
      await agent(
        ZHE,
        () =>
          client.operations.revise({
            operationId: operations[0]?.id as string,
            fields: { name: "41" },
          }),
        task.id,
      );
      expect(await get(ZHE, task.id)).toMatchObject({
        you: { needed: true },
        seen: false,
        drafts: [{ changeRequestId: change.id, state: "needs_yes", feedback: null }],
      });
      await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      expect(await recordName()).toBe("41");
      // Told in order, with the words each step was made with.
      const { history } = await get(LIN, task.id);
      expect(history.map(({ action, via, detail }) => [action, via, detail.words ?? null])).toEqual(
        [
          ["task.created", null, null],
          ["task.draft_prepared", "Codex", null],
          ["task.draft_sent_back", null, "A bigger number"],
          ["task.draft_reworked", "Codex", null],
          ["task.draft_approved", null, null],
          ["task.completed", null, null],
        ],
      );
    });

    it("leaves out of a yes what the person sent back", async () => {
      const before = await recordName();
      const task = await ask(LIN, ZHE);
      const prepare = (fn: () => Promise<unknown>) =>
        agent(ZHE, fn, task.id) as Promise<{ id: string }>;
      const wrong = await prepare(() => rename("Wrong"));
      const fine = await prepare(() =>
        client.bases.createChangeRequest({ baseId, fields: { name: "Fine" } }),
      );
      await decide(ZHE, wrong.id, "rejected");

      const after = await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      // The one they said no to is not in effect, so the task is not finished either.
      expect(await recordName()).toBe(before);
      expect(after).toMatchObject({
        status: "in_progress",
        turn: { id: ZHE },
        you: { needed: false },
        drafts: [{ changeRequestId: wrong.id, state: "redoing" }],
      });
      expect(told("done")).toEqual([]);
      const settled = await as(ZHE, () => client.changeRequests.get({ changeRequestId: fine.id }));
      expect(settled.status).toBe("merged");

      // The same yes once more does not reach it: that takes looking at it again.
      await expect(as(ZHE, () => client.tasks.approve({ taskId: task.id }))).rejects.toMatchObject({
        data: { reason: "only_sent_back" },
      });
      expect(await recordName()).toBe(before);

      // They changed their mind and take it as it is.
      const { draftsVersion } = await get(ZHE, task.id);
      await as(ZHE, () =>
        client.tasks.approve({ taskId: task.id, draftsVersion: draftsVersion as string }),
      );
      expect(await recordName()).toBe("Wrong");
      expect(await get(LIN, task.id)).toMatchObject({ status: "done" });
    });

    it("counts one yes when two arrive at once", async () => {
      const task = await ask(LIN, ZHE, { recordId });
      await agent(ZHE, () => rename("Once"), task.id);
      const yes = () => as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      const answers = await Promise.allSettled([yes(), yes()]);
      expect(answers.some(({ status }) => status === "fulfilled")).toBe(true);
      expect(await recordName()).toBe("Once");
      expect(await get(LIN, task.id)).toMatchObject({ status: "done", drafts: [] });
      expect(told("done")).toEqual([`done ${LIN}`]);
    });

    it("does not revive a task that was called off while the yes was on its way", async () => {
      const task = await ask(LIN, ZHE, { recordId });
      await agent(ZHE, () => rename("Too late"), task.id);
      const before = await recordName();
      await Promise.allSettled([
        as(LIN, () => client.tasks.update({ taskId: task.id, status: "cancelled" })),
        as(ZHE, () => client.tasks.approve({ taskId: task.id })),
      ]);
      // Whichever came first counts, whole: never open again, never half of each.
      const { status, drafts } = await get(LIN, task.id);
      expect(drafts).toEqual([]);
      expect([
        ["cancelled", before],
        ["done", "Too late"],
      ]).toContainEqual([status, await recordName()]);
    });

    it("takes a change back from its reviewer when the task is called off", async () => {
      const before = await recordName();
      const task = await ask(LIN, READER, { recordId });
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      const change = (await agent(READER, () => rename("Not wanted"), task.id, proposer)) as {
        id: string;
      };
      await as(READER, () => client.tasks.approve({ taskId: task.id }), proposer);
      await as(LIN, () => client.tasks.update({ taskId: task.id, status: "cancelled" }));
      expect(await decide(OWNER, change.id, "approved")).toMatchObject({
        ok: false,
        code: "CONFLICT",
      });
      expect(await recordName()).toBe(before);
    });

    it("leaves what a person proposed on their own with its reviewer when the task is called off", async () => {
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      const task = await ask(LIN, READER, { recordId });
      const own = (await as(READER, () => rename("My own idea"), proposer)) as { id: string };
      const prepared = (await agent(READER, () => rename("For the task"), task.id, proposer)) as {
        id: string;
      };
      expect((await get(READER, task.id)).drafts).toHaveLength(2);
      await as(LIN, () => client.tasks.update({ taskId: task.id, status: "cancelled" }));
      expect(await changeRow(own.id)).toMatchObject({ status: "in_review", taskId: null });
      expect(await changeRow(prepared.id)).toMatchObject({ status: "abandoned", heldFor: null });
      expect(await decide(OWNER, own.id, "approved")).toMatchObject({ ok: true });
      expect(await decide(OWNER, own.id, "merge")).toMatchObject({ ok: true });
      expect(await recordName()).toBe("My own idea");
    });

    it("cannot be called off once the change is in effect", async () => {
      const db = await getDb();
      const task = await ask(LIN, ZHE, { recordId });
      await agent(ZHE, () => rename("In effect"), task.id);
      await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      // The moment between the change taking effect and the task ending with it.
      await db
        .update(busabaseTasks)
        .set({ status: "waiting", waitingOnId: null, closedAt: null })
        .where(eq(busabaseTasks.id, task.id));
      await expect(
        as(LIN, () => client.tasks.update({ taskId: task.id, status: "cancelled" })),
      ).rejects.toMatchObject({ data: { reason: "task_closed" } });
    });

    it("applies only what the person was shown", async () => {
      const before = await recordName();
      const task = await ask(LIN, ZHE);
      const first = (await agent(ZHE, () => rename("Shown"), task.id)) as { id: string };
      const shown = (await get(ZHE, task.id)).draftsVersion as string;
      expect(shown).toBeTruthy();
      const yes = (draftsVersion?: string) =>
        as(ZHE, () => client.tasks.approve({ taskId: task.id, draftsVersion }));

      // Their agent goes on meanwhile: one more change, then other words for the first.
      await agent(
        ZHE,
        () => client.bases.createChangeRequest({ baseId, fields: { name: "Unseen" } }),
        task.id,
      );
      await expect(yes(shown)).rejects.toMatchObject({ data: { reason: "drafts_changed" } });
      const both = (await get(ZHE, task.id)).draftsVersion as string;
      const { operations } = await as(ZHE, () =>
        client.changeRequests.get({ changeRequestId: first.id }),
      );
      const revise = (actorId: string) =>
        agent(actorId, () =>
          client.operations.revise({
            operationId: operations[0]?.id as string,
            fields: { name: "Reworked" },
          }),
        );
      // Somebody else who may propose here cannot swap what Zhe looks at.
      await expect(revise(ZHOU)).rejects.toMatchObject({ data: { reason: "held_for_task" } });
      await revise(ZHE);
      await expect(yes(both)).rejects.toMatchObject({ data: { reason: "drafts_changed" } });
      expect(await recordName()).toBe(before);

      await yes((await get(ZHE, task.id)).draftsVersion as string);
      expect(await recordName()).toBe("Reworked");
      expect(await get(LIN, task.id)).toMatchObject({ status: "done", draftsVersion: null });
    });

    it("can be tried again after it could not take effect", async () => {
      const db = await getDb();
      const task = await ask(LIN, ZHE, { recordId });
      const change = (await agent(ZHE, () => rename("Second try"), task.id)) as { id: string };
      // A fault in the middle of it, not a conflict: it can go away by itself.
      await db.execute(sql`create function broken() returns trigger language plpgsql
        as $$ begin raise exception 'disk full'; end $$`);
      await db.execute(sql`create trigger broken before update on busabase_records
        for each row execute function broken()`);
      try {
        await expect(
          as(ZHE, () => client.tasks.approve({ taskId: task.id })),
        ).rejects.toMatchObject({ code: "CONFLICT", data: { reason: "draft_not_applied" } });
      } finally {
        await db.execute(sql`drop function broken() cascade`);
      }
      const [held] = await db
        .select({ status: busabaseChangeRequests.status, heldFor: busabaseChangeRequests.heldFor })
        .from(busabaseChangeRequests)
        .where(eq(busabaseChangeRequests.id, change.id));
      expect(held).toEqual({ status: "in_review", heldFor: ZHE });
      await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      expect(await recordName()).toBe("Second try");
    });

    it("lets a newer draft of the same content take the place of the older one", async () => {
      const task = await ask(LIN, ZHE, { recordId });
      const older = (await agent(ZHE, () => rename("118"), task.id)) as { id: string };
      await decide(ZHE, older.id, "rejected");
      // Told to rework that one, agents at times send a new one instead.
      const newer = (await agent(ZHE, () => rename("108"), task.id)) as {
        id: string;
        task?: { next?: string; draftsVersion: string | null };
      };
      // Its answer is about what waits now, not about both of them.
      expect(newer.task?.draftsVersion).toBe((await get(ZHE, task.id)).draftsVersion);
      expect(newer.task?.next).toContain(`your earlier draft for the same content (${older.id})`);
      expect(await changeRow(older.id)).toMatchObject({ status: "abandoned", heldFor: null });
      expect(await get(ZHE, task.id)).toMatchObject({
        drafts: [{ changeRequestId: newer.id, state: "needs_yes" }],
      });
      // One yes, and nothing is left over from the first try.
      expect(await as(ZHE, () => client.tasks.approve({ taskId: task.id }))).toMatchObject({
        status: "done",
      });
      expect(await recordName()).toBe("108");
    });

    /** A Base of dishes, all at 98. */
    const createMenu = (...dishes: string[]) =>
      as(OWNER, async () => {
        const base = await client.bases.create({
          slug: `menu-${id("x")}`,
          name: "Menu",
          fields: ["dish", "price", "note"].map((slug) => ({
            slug,
            name: slug,
            type: "text" as const,
            options: {},
          })),
          autoMerge: true,
        });
        if (!base.materialized) throw new Error("base");
        const recordIds: string[] = [];
        for (const dish of dishes) {
          const record = await client.bases.createChangeRequest({
            baseId: base.id,
            fields: { dish, price: "98", note: "" },
            autoMerge: true,
          });
          recordIds.push((record as { id: string }).id);
        }
        return { baseId: base.id, recordIds };
      });
    type Draft = {
      id: string;
      operations: { id: string }[];
      task?: { next?: string; draftsVersion: string | null };
    };
    const draftFor = async (
      taskId: string,
      recordId: string,
      fields: Record<string, string>,
      message?: string,
    ) =>
      (await agent(
        ZHE,
        () => client.records.changeRequest({ operation: "update", recordId, fields, message }),
        taskId,
      )) as Draft;
    const payloadOf = async (recordId: string) =>
      (await as(OWNER, () => client.records.get({ recordId }))).headCommit.payload;

    it("lets a correction win over one part of a bigger draft, and keeps the rest", async () => {
      const db = await getDb();
      const menu = await createMenu("Cake", "Tart", "Pie");
      const [cake, tart, pie] = menu.recordIds as [string, string, string];
      const task = await ask(LIN, ZHE);
      const bulk = (await agent(
        ZHE,
        () =>
          client.bases.createBulkUpdateChangeRequest({
            baseId: menu.baseId,
            updates: [
              { recordId: cake, fields: { price: "118", note: "New" } },
              { recordId: tart, fields: { price: "119" } },
              { recordId: pie, fields: { price: "120" } },
            ],
          }),
        task.id,
      )) as Draft;
      const about = bulk.operations[1]?.id as string;
      const { id: said } = await as(ZHE, () =>
        client.comments.create({ subjectType: "operation", subjectId: about, body: "Make it 108" }),
      );
      const first = await draftFor(task.id, tart, { price: "108" });
      expect(first.task?.next).toContain(`taken out of your earlier draft (${bulk.id})`);
      expect(first.task?.next).toContain("The same yes also puts into effect");
      // The note is only sent along as it is now, which takes nothing back.
      const second = await draftFor(task.id, cake, { price: "109", note: "" });
      expect(second.task?.draftsVersion).toBe((await get(ZHE, task.id)).draftsVersion);

      // What they said about the part that is gone is still there.
      const [comment] = await db
        .select()
        .from(busabaseComments)
        .where(eq(busabaseComments.id, said));
      expect(comment).toMatchObject({ subjectType: "change_request", subjectId: bulk.id });
      const left = await as(ZHE, () => client.changeRequests.get({ changeRequestId: bulk.id }));
      expect(left.operations.map((step) => step.headCommit.payload)).toEqual([
        { note: "New" },
        { price: "120" },
      ]);

      // One yes, and every price is the last one that was said.
      const done = await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      expect(done).toMatchObject({ status: "done" });
      expect(await payloadOf(cake)).toMatchObject({ price: "109", note: "New" });
      expect(await payloadOf(tart)).toMatchObject({ price: "108" });
      expect(await payloadOf(pie)).toMatchObject({ price: "120" });
    });

    it("names everything else that the same yes puts into effect", async () => {
      const { recordIds } = await createMenu("Cake", "Tart", "Pie");
      const [cake, tart, pie] = recordIds as [string, string, string];
      const task = await ask(LIN, ZHE);
      const first = await draftFor(task.id, cake, { price: "108" }, "Cake costs 108");
      expect(first.task?.next).not.toContain("The same yes also");
      await decide(ZHE, first.id, "rejected");
      const second = await draftFor(task.id, tart, { price: "109" }, "Tart costs 109");
      expect(second.task?.next).not.toContain("The same yes also");
      expect(second.task?.next).toContain(
        `Sent back, and not part of this yes: "Cake costs 108" (/inbox/${first.id})`,
      );
      const third = await draftFor(task.id, pie, { price: "110" });
      expect(third.task?.next).toContain(
        `also puts into effect what was prepared before: "Tart costs 109" (/inbox/${second.id})`,
      );
    });

    it("takes a value that is live already for an answer when nothing else is sent", async () => {
      const { recordIds } = await createMenu("Cake");
      const [cake] = recordIds as [string];
      const task = await ask(LIN, ZHE);
      const older = await draftFor(task.id, cake, { price: "118", note: "New" });
      // Along with another change it says nothing for sure, so the agent is told.
      const along = await draftFor(task.id, cake, { price: "98", note: "Newer" });
      expect(along.task?.next).toContain(
        `You sent these as they are now, which does not take back an earlier draft: "price" (now "98", and ${older.id} changes it to "118")`,
      );
      const back = await draftFor(task.id, cake, { price: "98" });
      expect(back.task?.next).not.toContain("You sent these as they are now");
      expect(await changeRow(older.id)).toMatchObject({ status: "abandoned" });
      expect(
        await as(ZHE, () =>
          client.tasks.approve({
            taskId: task.id,
            draftsVersion: back.task?.draftsVersion as string,
          }),
        ),
      ).toMatchObject({ status: "done" });
      expect(await payloadOf(cake)).toMatchObject({ price: "98", note: "Newer" });
    });

    it("leaves a draft alone that is still being saved, which then takes over itself", async () => {
      const db = await getDb();
      const { recordIds } = await createMenu("Cake");
      const [cake] = recordIds as [string];
      const task = await ask(LIN, ZHE);
      const slow = await draftFor(task.id, cake, { price: "118" });
      const itsSteps = eq(busabaseOperations.changeRequestId, slow.id);
      const steps = await db.select().from(busabaseOperations).where(itsSteps);
      await db.delete(busabaseOperations).where(itsSteps);
      const fast = await draftFor(task.id, cake, { price: "108" });
      expect(await changeRow(slow.id)).toMatchObject({ status: "in_review", heldFor: ZHE });
      await db.insert(busabaseOperations).values(steps);
      await agent(ZHE, () => noteDraftPrepared(slow.id), task.id);
      expect(await changeRow(slow.id)).toMatchObject({ status: "in_review", heldFor: ZHE });
      expect(await changeRow(fast.id)).toMatchObject({ status: "abandoned", heldFor: null });
    });

    it("says so when a draft was given up while it was saved", async () => {
      const db = await getDb();
      const { recordIds } = await createMenu("Cake");
      const task = await ask(LIN, ZHE);
      await db.execute(sql`create function given_up() returns trigger language plpgsql
        as $$ begin
          update busabase_change_requests set status = 'abandoned', held_for = null,
            rejected_reason = 'A newer draft took its place' where id = new.change_request_id;
          return new;
        end $$`);
      await db.execute(sql`create trigger given_up after insert on busabase_operations
        for each row execute function given_up()`);
      try {
        await expect(
          draftFor(task.id, recordIds[0] as string, { price: "108" }),
        ).rejects.toMatchObject({ code: "CONFLICT", data: { reason: "draft_given_up" } });
      } finally {
        await db.execute(sql`drop function given_up() cascade`);
      }
    });

    describe("links that are set from the other side", () => {
      /** People see their visits; the link itself is kept in the guests of a visit. */
      const createVisits = (multiple = true) =>
        as(OWNER, async () => {
          const create = async (slug: string, fields: Record<string, unknown>[]) =>
            (
              await client.bases.create({
                slug: id(slug),
                name: slug,
                fields: [{ slug: "name", name: "Name", type: "text" }, ...fields] as never,
                autoMerge: true,
              })
            ).id;
          const record = async (baseId: string, fields: Record<string, unknown>) =>
            (
              (await client.bases.createChangeRequest({ baseId, fields, autoMerge: true })) as {
                id: string;
              }
            ).id;
          const people = await create("people", []);
          const visits = await create("visits", [
            {
              slug: "guests",
              name: "Guests",
              type: "relation",
              options: { targetBaseId: people, multiple },
            },
          ]);
          const guests = (await client.bases.get({ baseId: visits })).fields.find(
            ({ slug }) => slug === "guests",
          );
          await client.bases.fieldChangeRequest({
            operation: "create",
            baseId: people,
            slug: "visits",
            name: "Visits",
            type: "relation",
            options: { reverseOfFieldId: guests?.id },
            autoMerge: true,
          });
          const [ann, bea, cid] = [
            await record(people, { name: "Ann" }),
            await record(people, { name: "Bea" }),
            await record(people, { name: "Cid" }),
          ] as const;
          const monday = await record(visits, { name: "Monday", guests: [cid] });
          return { people, visits, ann, bea, cid, monday };
        });
      const visitsOf = (taskId: string, person: string, visits: string[], more = {}) =>
        draftFor(taskId, person, { visits, ...more } as never);
      const approve = (taskId: string) => as(ZHE, () => client.tasks.approve({ taskId }));
      const guestsOf = async (visit: string) => (await payloadOf(visit)).guests;

      it("keeps both when two are added one after the other", async () => {
        const { ann, bea, cid, monday } = await createVisits();
        const task = await ask(LIN, ZHE);
        const first = await visitsOf(task.id, ann, [monday]);
        await visitsOf(task.id, bea, [monday]);
        expect(await changeRow(first.id)).toMatchObject({ status: "abandoned" });
        expect(await approve(task.id)).toMatchObject({ status: "done" });
        expect(await guestsOf(monday)).toEqual([cid, ann, bea]);
      });

      it("takes back one that was added, and one that was taken out", async () => {
        const { ann, bea, cid, monday } = await createVisits();
        const task = await ask(LIN, ZHE);
        await visitsOf(task.id, ann, [monday]);
        await visitsOf(task.id, bea, [monday]);
        await visitsOf(task.id, cid, []);
        // Sent along with something else it says nothing for sure.
        await expect(visitsOf(task.id, ann, [], { name: "Anna" })).rejects.toMatchObject({
          code: "CONFLICT",
          data: { reason: "links_in_draft", slug: "visits" },
        });
        await visitsOf(task.id, ann, []);
        await visitsOf(task.id, cid, [monday]);
        expect((await get(ZHE, task.id)).drafts).toHaveLength(1);
        expect(await approve(task.id)).toMatchObject({ status: "done" });
        expect(await guestsOf(monday)).toEqual([bea, cid]);
      });

      it.each([
        ["many links", true],
        ["one link", false],
      ])("moves one from one place to another, with %s", async (_, multiple) => {
        const { visits, ann, cid, monday } = await createVisits(multiple);
        const { id: tuesday } = (await as(OWNER, () =>
          client.bases.createChangeRequest({
            baseId: visits,
            fields: { name: "Tuesday" },
            autoMerge: true,
          }),
        )) as { id: string };
        const task = await ask(LIN, ZHE);
        const wrong = await visitsOf(task.id, ann, [monday]);
        await visitsOf(task.id, ann, [tuesday]);
        expect(await changeRow(wrong.id)).toMatchObject({ status: "abandoned" });
        expect(await approve(task.id)).toMatchObject({ status: "done" });
        expect([await guestsOf(monday), await guestsOf(tuesday)]).toEqual([[cid], [ann]]);
      });

      it("leaves the only link where it was when a move is taken back", async () => {
        const { ann, cid, monday } = await createVisits(false);
        const task = await ask(LIN, ZHE);
        await visitsOf(task.id, ann, [monday]);
        await visitsOf(task.id, ann, []);
        expect(await approve(task.id)).toMatchObject({ status: "done" });
        expect(await guestsOf(monday)).toEqual([cid]);
      });

      it("names what the new version of a list leaves out", async () => {
        const { ann, bea, monday } = await createVisits();
        const task = await ask(LIN, ZHE);
        const first = await visitsOf(task.id, ann, [monday]);
        await decide(ZHE, first.id, "rejected");
        const second = await visitsOf(task.id, bea, [monday]);
        expect(second.task?.next).toContain(
          `Not in the new version of a list: "guests" had also ["${ann}"]`,
        );
      });

      it("prepares two pairs of columns between the same tables", async () => {
        const { people, visits } = await createVisits();
        const task = await ask(LIN, ZHE);
        const pair = async (slug: string, requestId?: string) =>
          (await agent(
            ZHE,
            () =>
              client.bases.fieldChangeRequest({
                operation: "create",
                baseId: visits,
                slug,
                name: slug,
                type: "relation",
                options: { targetBaseId: people, multiple: true },
                reverse: { name: `As ${slug}` },
                requestId,
              }),
            task.id,
          )) as Draft;
        const hosts = await pair("hosts");
        await decide(ZHE, hosts.id, "rejected");
        await pair("drivers");
        // The same pair again takes the place of the first one, as ever.
        const requestId = randomUUID();
        const again = await pair("hosts", requestId);
        expect(await changeRow(hosts.id)).toMatchObject({ status: "abandoned" });
        expect((await get(ZHE, task.id)).drafts).toHaveLength(2);
        await pair("hosts");
        expect(await changeRow(again.id)).toMatchObject({ status: "abandoned" });
        // Asked for once more, one that was given up does not look like one that waits.
        await expect(pair("hosts", requestId)).rejects.toMatchObject({
          data: { reason: "draft_given_up" },
        });
        expect(await approve(task.id)).toMatchObject({ status: "done" });
        const { fields } = await as(OWNER, () => client.bases.get({ baseId: people }));
        expect(fields.map(({ name }) => name)).toEqual(
          expect.arrayContaining(["As hosts", "As drivers"]),
        );
      });
    });

    it("says that a repeated request is for a draft that was given up", async () => {
      const { baseId, recordIds } = await createMenu("Cake");
      const [cake] = recordIds as [string];
      const task = await ask(LIN, ZHE);
      const bulk = async () =>
        (await agent(
          ZHE,
          () =>
            client.bases.createBulkUpdateChangeRequest({
              baseId,
              updates: [{ recordId: cake, fields: { price: "118" } }],
              idempotencyKey: `again-${task.id}`,
            }),
          task.id,
        )) as Draft;
      const { id: first } = await bulk();
      expect((await bulk()).id).toBe(first);
      await draftFor(task.id, cake, { price: "108" });
      await expect(bulk()).rejects.toMatchObject({ data: { reason: "draft_given_up" } });
    });

    it("does not let a reworked draft take back what a later one says", async () => {
      const { recordIds } = await createMenu("Cake");
      const [cake] = recordIds as [string];
      const task = await ask(LIN, ZHE);
      const older = await draftFor(task.id, cake, { price: "118", note: "New" });
      await draftFor(task.id, cake, { price: "108" });
      const rework = (fields: Record<string, string>) =>
        agent(ZHE, () =>
          client.operations.revise({ operationId: older.operations[0]?.id as string, fields }),
        );
      const before = await get(ZHE, task.id);
      await expect(rework({ price: "118", note: "Newer" })).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "said_by_other_draft", fields: ["price"] },
      });
      expect((await get(ZHE, task.id)).draftsVersion).toBe(before.draftsVersion);
      // Without naming the task, the answer still says whose yes it waits for.
      const reworked = (await rework({ note: "Newer" })) as Draft;
      expect(reworked.task?.next).toContain("Not in effect yet");
      expect(reworked.task?.draftsVersion).toBe((await get(ZHE, task.id)).draftsVersion);
      await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      expect(await payloadOf(cake)).toMatchObject({ price: "108", note: "Newer" });
    });

    it("keeps one of two new pages with the same name", async () => {
      const task = await ask(LIN, ZHE);
      const slug = id("offer");
      const create = async (name: string) =>
        (await agent(
          ZHE,
          () =>
            client.nodes.createChangeRequest({
              operations: [{ kind: "create", nodeType: "folder", slug, name }],
            }),
          task.id,
        )) as Draft;
      const older = await create("Long offer");
      await create("Offer");
      expect(await changeRow(older.id)).toMatchObject({ status: "abandoned", heldFor: null });
      expect(await as(ZHE, () => client.tasks.approve({ taskId: task.id }))).toMatchObject({
        status: "done",
      });
      const db = await getDb();
      const made = await db.select().from(busabaseNodes).where(eq(busabaseNodes.slug, slug));
      expect(made.map(({ name }) => name)).toEqual(["Offer"]);
    });

    describe("a draft with several new pages", () => {
      type Page = { slug: string; name: string; ref?: string; parentNodeRef?: string };
      const create = async (taskId: string, pages: (Page & { parentNodeId?: string })[]) =>
        (await agent(
          ZHE,
          () =>
            client.nodes.createChangeRequest({
              operations: pages.map((page) => ({
                kind: "create" as const,
                nodeType: "folder" as const,
                ...page,
              })),
            }),
          taskId,
        )) as Draft;
      const nameOf = async (slug: string) => {
        const db = await getDb();
        const [node] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.slug, slug));
        return node?.name;
      };

      it("loses only the one that was sent again", async () => {
        const task = await ask(LIN, ZHE);
        const [lunch, dinner] = [id("lunch"), id("dinner")] as const;
        const both = await create(task.id, [
          { slug: lunch, name: "Lunch" },
          { slug: dinner, name: "Dinner" },
        ]);
        const again = await create(task.id, [{ slug: lunch, name: "Lunch for two" }]);
        expect(again.task?.next).toContain(`taken out of your earlier draft (${both.id})`);
        expect(await as(ZHE, () => client.tasks.approve({ taskId: task.id }))).toMatchObject({
          status: "done",
        });
        expect([await nameOf(lunch), await nameOf(dinner)]).toEqual(["Lunch for two", "Dinner"]);
      });

      it("keeps the one that others are placed in, until all of it is sent again", async () => {
        const task = await ask(LIN, ZHE);
        const [menu, wine] = [id("menu"), id("wine")] as const;
        const inside = { slug: wine, name: "Wine", parentNodeRef: "menu" };
        const first = await create(task.id, [{ slug: menu, name: "Menu", ref: "menu" }, inside]);
        const before = (await get(ZHE, task.id)).draftsVersion;
        await expect(create(task.id, [{ slug: menu, name: "Menu 2" }])).rejects.toMatchObject({
          code: "CONFLICT",
          data: { reason: "already_in_draft", changeRequestId: first.id },
        });
        const { drafts, draftsVersion } = await get(ZHE, task.id);
        expect(drafts.map(({ changeRequestId }) => changeRequestId)).toEqual([first.id]);
        expect(draftsVersion).toBe(before);
        await create(task.id, [
          { slug: menu, name: "Menu 2", ref: "other" },
          {
            ...inside,
            parentNodeRef: "other",
          },
        ]);
        expect(await changeRow(first.id)).toMatchObject({ status: "abandoned" });
        await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
        expect([await nameOf(menu), await nameOf(wine)]).toEqual(["Menu 2", "Wine"]);
      });

      it("does not take a page of that name in another place for the same one", async () => {
        const task = await ask(LIN, ZHE);
        const slug = id("offer");
        const first = await create(task.id, [{ slug, name: "Offer" }]);
        await expect(
          create(task.id, [{ slug, name: "Offer", parentNodeId: open }]),
        ).rejects.toMatchObject({
          data: { reason: "already_in_draft", changeRequestId: first.id },
          message: expect.stringContaining("give it another slug"),
        });
        expect(await changeRow(first.id)).toMatchObject({ status: "in_review", heldFor: ZHE });
        // Whoever gets the task next cannot close it, so their agent is told what else to do.
        await as(ZHE, () => client.tasks.update({ taskId: task.id, assignee: "Zhou" }));
        await expect(
          agent(
            ZHOU,
            () =>
              client.nodes.createChangeRequest({
                operations: [
                  { kind: "create", nodeType: "folder", slug, name: "Offer", parentNodeId: open },
                ],
              }),
            task.id,
          ),
        ).rejects.toMatchObject({ message: expect.stringContaining("rework that draft") });
      });

      it("cannot be reworked into a page that another draft adds", async () => {
        const task = await ask(LIN, ZHE);
        const [one, two] = [id("one"), id("two")] as const;
        await create(task.id, [{ slug: one, name: "One" }]);
        const other = await create(task.id, [{ slug: two, name: "Two" }]);
        await expect(
          agent(ZHE, () =>
            client.operations.revise({
              operationId: other.operations[0]?.id as string,
              fields: { nodeType: "folder", slug: one, name: "Two" },
            }),
          ),
        ).rejects.toMatchObject({ data: { reason: "said_by_other_draft" } });
      });
    });

    it("keeps one of two new columns with the same name", async () => {
      const { baseId } = await createMenu();
      const task = await ask(LIN, ZHE);
      const add = async (name: string) =>
        (await agent(
          ZHE,
          () =>
            client.bases.fieldChangeRequest({
              operation: "create",
              baseId,
              slug: "spicy",
              name,
              type: "text",
              options: {},
            }),
          task.id,
        )) as Draft;
      const older = await add("Spicy?");
      await add("How spicy");
      expect(await changeRow(older.id)).toMatchObject({ status: "abandoned", heldFor: null });
      expect(await as(ZHE, () => client.tasks.approve({ taskId: task.id }))).toMatchObject({
        status: "done",
      });
      const { fields } = await as(OWNER, () => client.bases.get({ baseId }));
      expect(fields.filter(({ slug }) => slug === "spicy").map(({ name }) => name)).toEqual([
        "How spicy",
      ]);
    });

    it("cannot be reworked into a column that an earlier draft adds", async () => {
      const { baseId } = await createMenu();
      const task = await ask(LIN, ZHE);
      const add = async (slug: string) =>
        (await agent(
          ZHE,
          () =>
            client.bases.fieldChangeRequest({
              operation: "create",
              baseId,
              slug,
              name: slug,
              type: "text",
              options: {},
            }),
          task.id,
        )) as Draft;
      await add("spicy");
      const later = await add("sweet");
      await expect(
        agent(ZHE, () =>
          client.operations.revise({
            operationId: later.operations[0]?.id as string,
            fields: { slug: "spicy", name: "Sweet", type: "text", required: false, options: {} },
          }),
        ),
      ).rejects.toMatchObject({ data: { reason: "said_by_other_draft" } });
      expect(await changeRow(later.id)).toMatchObject({ status: "in_review", heldFor: ZHE });
    });

    it("waits for nobody any more once it is closed", async () => {
      const { recordIds } = await createMenu("Cake");
      const task = await ask(LIN, ZHE);
      const { id: changeRequestId } = await draftFor(task.id, recordIds[0] as string, {
        price: "108",
      });
      const closed = (await agent(ZHE, () =>
        client.changeRequests.close({ changeRequestId }),
      )) as unknown as Draft;
      expect(closed.task?.next).toBeUndefined();
      expect(await changeRow(changeRequestId)).toMatchObject({ status: "rejected", heldFor: null });
      expect((await get(ZHE, task.id)).draftsVersion).toBeNull();
    });

    it("tells an agent which drafts it cannot take back", async () => {
      const { recordIds } = await createMenu("Cake", "Tart");
      const [cake, tart] = recordIds as [string, string];
      const task = await ask(LIN, ZHE);
      const theirs = await draftFor(task.id, cake, { price: "108" }, "Cake costs 108");
      await as(ZHE, () => client.tasks.update({ taskId: task.id, assignee: "Zhou" }));
      const next = (
        (await agent(
          ZHOU,
          () =>
            client.records.changeRequest({
              operation: "update",
              recordId: tart,
              fields: { price: "109" },
            }),
          task.id,
        )) as Draft
      ).task?.next;
      expect(next).toContain(`"Cake costs 108" (/inbox/${theirs.id})`);
      expect(next).toContain(
        `cannot take back what came with the task from somebody else (${theirs.id})`,
      );
      expect(next).not.toContain("change-requests close");
    });

    it("never gives two versions of a draft the same number", async () => {
      const { recordIds } = await createMenu("Cake");
      const task = await ask(LIN, ZHE);
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const draft = await draftFor(task.id, recordIds[0] as string, { price: "108" });
        const reworked = (await agent(ZHE, () =>
          client.operations.revise({
            operationId: draft.operations[0]?.id as string,
            fields: { price: "118" },
          }),
        )) as Draft;
        expect(reworked.task?.draftsVersion).not.toBe(draft.task?.draftsVersion);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ["handed over", `assignee_id = '${ZHOU}'`, "not_your_task"],
      ["called off", "status = 'cancelled'", "task_closed"],
    ])("does not keep a draft whose task was %s while it was saved", async (_, change, reason) => {
      const db = await getDb();
      const task = await ask(LIN, ZHE, { recordId });
      await db.execute(sql`create function moved() returns trigger language plpgsql
        as $$ begin
          update busabase_tasks set ${sql.raw(change)};
          return new;
        end $$`);
      await db.execute(sql`create trigger moved after insert on busabase_change_requests
        for each row execute function moved()`);
      try {
        await expect(agent(ZHE, () => rename("Too late"), task.id)).rejects.toMatchObject({
          data: { reason },
        });
      } finally {
        await db.execute(sql`drop function moved() cascade`);
      }
      const rows = await db
        .select()
        .from(busabaseChangeRequests)
        .where(eq(busabaseChangeRequests.taskId, task.id));
      expect(rows.map(({ status, heldFor }) => ({ status, heldFor }))).toEqual([
        { status: "abandoned", heldFor: null },
      ]);
      expect(await recordName()).not.toBe("Too late");
    });

    it("names what each draft changes, for those who may open it", async () => {
      const { recordIds } = await createMenu("Cake", "Latte");
      const task = await ask(LIN, ZHE);
      for (const recordId of recordIds) {
        await agent(
          ZHE,
          () =>
            client.records.changeRequest({
              operation: "update",
              recordId,
              fields: { price: "108" },
              message: "98 is 108 now",
            }),
          task.id,
        );
      }
      const drafts = async (reader: string) => (await get(reader, task.id)).drafts;
      expect((await drafts(ZHE)).map(({ place }) => place)).toEqual([
        "Menu / Cake",
        "Menu / Latte",
      ]);
      expect((await waiting(ZHE)).find(({ id }) => id === task.id)?.task?.drafts).toMatchObject([
        { place: "Menu / Cake", message: "98 is 108 now" },
        { place: "Menu / Latte", message: "98 is 108 now" },
      ]);
    });

    it("does not name the place of a change to those who cannot open it", async () => {
      const { baseId: menu, recordIds } = await createMenu("Bob");
      const { nodeId } = await as(OWNER, () => client.bases.get({ baseId: menu }));
      await as(OWNER, () =>
        client.nodes.updateVisibility({ nodeId: nodeId as string, visibility: "private" }),
      );
      const task = await ask(ZHE, OWNER, { title: "Sort it out" });
      await agent(
        OWNER,
        () =>
          client.records.changeRequest({
            operation: "update",
            recordId: recordIds[0] as string,
            fields: { price: "108" },
          }),
        task.id,
      );
      expect((await get(OWNER, task.id)).drafts).toMatchObject([{ place: "Menu / Bob" }]);
      const theirs = await get(ZHE, task.id);
      expect(theirs.drafts).toMatchObject([{ place: null, message: null, href: null }]);
      expect(JSON.stringify(theirs)).not.toMatch(/\b(?:Menu|Bob)\b/);
    });

    it("keeps two drafts that change different things, and applies them in order", async () => {
      const db = await getDb();
      const { recordIds } = await createMenu("Cake");
      const row = { id: recordIds[0] as string };
      const task = await ask(LIN, ZHE);
      const change = async (fields: Record<string, string>) => {
        const made = await agent(
          ZHE,
          () => client.records.changeRequest({ operation: "update", recordId: row.id, fields }),
          task.id,
        );
        return (made as { id: string }).id;
      };
      const price = await change({ price: "118", note: "New" });
      const dish = await change({ dish: "Big cake" });
      const states = async () =>
        Promise.all([price, dish].map(async (id) => (await changeRow(id)).status));
      expect(await states()).toEqual(["in_review", "in_review"]);
      // It says less than the first one did, so that one is not covered by it.
      const less = await change({ price: "108" });
      expect(await states()).toEqual(["in_review", "in_review"]);
      const all = await change({ price: "108", note: "Newer" });
      expect(await states()).toEqual(["abandoned", "in_review"]);
      expect((await changeRow(less)).status).toBe("abandoned");

      // Made first is what counts, not where the rows happen to lie.
      const madeAt = async (changeRequestId: string, createdAt: Date) =>
        db
          .update(busabaseChangeRequests)
          .set({ createdAt })
          .where(eq(busabaseChangeRequests.id, changeRequestId));
      const { createdAt } = await changeRow(dish);
      for (const [first, second] of [
        [all, dish],
        [dish, all],
      ] as const) {
        await madeAt(second, new Date(createdAt.getTime() + 1));
        await madeAt(first, createdAt);
        const inOrder = await loadUndecidedChanges(db, task.id);
        expect(inOrder.map(({ id }) => id)).toEqual([first, second]);
      }
      await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      const record = await as(OWNER, () => client.records.get({ recordId: row.id }));
      expect(record.headCommit.payload).toMatchObject({
        dish: "Big cake",
        price: "108",
        note: "Newer",
      });
      const [first, second] = [await changeRow(dish), await changeRow(all)];
      expect(first.mergedAt?.getTime()).toBeLessThan(second.mergedAt?.getTime() as number);
    });

    it("goes back to whoever has the task now when it could not take effect", async () => {
      const db = await getDb();
      const task = await ask(LIN, ZHE, { recordId });
      const change = (await agent(ZHE, () => rename("Handed over"), task.id)) as { id: string };
      // Handed over in the moment between the yes and the change taking effect.
      await db.execute(sql`create function moved() returns trigger language plpgsql
        as $$ begin
          update busabase_tasks set assignee_id = '${sql.raw(ZHOU)}';
          return new;
        end $$`);
      await db.execute(sql`create trigger moved after insert on busabase_reviews
        for each row execute function moved()`);
      await db.execute(sql`create function broken() returns trigger language plpgsql
        as $$ begin raise exception 'disk full'; end $$`);
      await db.execute(sql`create trigger broken before update on busabase_records
        for each row execute function broken()`);
      try {
        await expect(
          as(ZHE, () => client.tasks.approve({ taskId: task.id })),
        ).rejects.toMatchObject({ data: { reason: "draft_not_applied" } });
      } finally {
        await db.execute(sql`drop function broken() cascade`);
        await db.execute(sql`drop function moved() cascade`);
      }
      expect(await changeRow(change.id)).toMatchObject({ status: "in_review", heldFor: ZHOU });
    });

    it("is given up when whoever has the task now cannot open it either", async () => {
      const db = await getDb();
      const menu = await createMenu("Cake");
      const { nodeId: menuNode } = await as(OWNER, () => client.bases.get({ baseId: menu.baseId }));
      await as(OWNER, () =>
        client.nodes.updateVisibility({ nodeId: menuNode as string, visibility: "private" }),
      );
      const task = await ask(LIN, OWNER);
      const change = (await agent(
        OWNER,
        () =>
          client.records.changeRequest({
            operation: "update",
            recordId: menu.recordIds[0] as string,
            fields: { price: "108" },
          }),
        task.id,
      )) as Draft;
      await db.execute(sql`create function moved() returns trigger language plpgsql
        as $$ begin
          update busabase_tasks set assignee_id = '${sql.raw(ZHOU)}';
          return new;
        end $$`);
      await db.execute(sql`create trigger moved after insert on busabase_reviews
        for each row execute function moved()`);
      await db.execute(sql`create function broken() returns trigger language plpgsql
        as $$ begin raise exception 'disk full'; end $$`);
      await db.execute(sql`create trigger broken before update on busabase_records
        for each row execute function broken()`);
      try {
        await expect(
          as(OWNER, () => client.tasks.approve({ taskId: task.id })),
        ).rejects.toMatchObject({ data: { reason: "draft_not_applied" } });
      } finally {
        await db.execute(sql`drop function broken() cascade`);
        await db.execute(sql`drop function moved() cascade`);
      }
      expect(await changeRow(change.id)).toMatchObject({ status: "abandoned", heldFor: null });
    });

    it("waits for another try when the plan has no room for it", async () => {
      const task = await ask(LIN, ZHE);
      const change = (await agent(
        ZHE,
        () => client.bases.createChangeRequest({ baseId, fields: { name: "One too many" } }),
        task.id,
      )) as { id: string };
      const full = {
        creationLimit: {
          check: async () => {},
          guard: async () => {
            throw new ORPCError("FORBIDDEN", {
              message: "The plan is full",
              data: { code: "USAGE_LIMIT_EXCEEDED" },
            });
          },
        },
      } as unknown as Partial<BusabaseContext>;
      await expect(
        as(ZHE, () => client.tasks.approve({ taskId: task.id }), full),
      ).rejects.toMatchObject({ message: expect.stringContaining("The plan is full") });
      expect(await changeRow(change.id)).toMatchObject({ status: "in_review", heldFor: ZHE });
      expect(await as(ZHE, () => client.tasks.approve({ taskId: task.id }))).toMatchObject({
        status: "done",
      });
    });

    /**
     * Two requests at once, the second a little later each time, so that it falls
     * into every gap between two queries of the first one.
     */
    const atEveryMoment = async (
      first: () => Promise<unknown>,
      second: () => Promise<unknown>,
      queriesLater: number,
    ) => {
      const db = await getDb();
      const [, answer] = await Promise.all([
        first().catch(() => null),
        (async () => {
          for (let n = 0; n < queriesLater; n += 1) await db.execute(sql`select 1`);
          return second().then(
            () => "went through",
            () => "refused",
          );
        })(),
      ]);
      return answer;
    };

    it("never counts a review of a change that was called off at the same moment", async () => {
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      const db = await getDb();
      for (let later = 0; later < 14; later += 1) {
        const task = await ask(LIN, READER, { recordId });
        const change = (await agent(
          READER,
          () => rename(`Review ${later}`),
          task.id,
          proposer,
        )) as { id: string };
        await as(READER, () => client.tasks.approve({ taskId: task.id }), proposer);
        const cancelled = await atEveryMoment(
          () => decide(OWNER, change.id, "approved"),
          () => as(LIN, () => client.tasks.update({ taskId: task.id, status: "cancelled" })),
          later,
        );
        expect(cancelled).toBe("went through");
        expect(await changeRow(change.id)).toMatchObject({ status: "abandoned" });
      }
      // Nothing half done either: a vote that did not count is not there.
      const votes = await db
        .select({ verdict: busabaseReviews.verdict })
        .from(busabaseReviews)
        .innerJoin(
          busabaseChangeRequests,
          eq(busabaseChangeRequests.id, busabaseReviews.changeRequestId),
        )
        .where(
          and(
            eq(busabaseChangeRequests.status, "abandoned"),
            isNull(busabaseChangeRequests.reviewedAt),
          ),
        );
      expect(votes).toEqual([]);
    }, 60_000);

    it("never applies words that were changed at the moment of the yes", async () => {
      // All in one millisecond, which is what happens now and then on a fast server.
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => void vi.useRealTimers());
      for (let later = 0; later < 24; later += 1) {
        const task = await ask(LIN, ZHE, { recordId });
        const change = (await agent(ZHE, () => rename(`Shown ${later}`), task.id)) as {
          id: string;
        };
        const page = await as(ZHE, () => client.changeRequests.get({ changeRequestId: change.id }));
        const draftsVersion = page.task?.draftsVersion as string;
        for (const [first, second] of [
          ["yes", "rework"],
          ["rework", "yes"],
        ].slice(later % 2, (later % 2) + 1)) {
          const act = {
            yes: () => as(ZHE, () => client.tasks.approve({ taskId: task.id, draftsVersion })),
            rework: () =>
              agent(ZHE, () =>
                client.operations.revise({
                  operationId: page.operations[0]?.id as string,
                  fields: { name: `Unseen ${later}` },
                }),
              ),
          } as const;
          await atEveryMoment(
            act[first as keyof typeof act],
            act[second as keyof typeof act],
            Math.floor(later / 2) * 2,
          );
        }
        expect(await recordName()).not.toBe(`Unseen ${later}`);
        const { status, heldFor } = await changeRow(change.id);
        // Applied as shown, or still waiting for them. Nothing in between.
        expect([
          ["merged", null],
          ["in_review", ZHE],
        ]).toContainEqual([status, heldFor]);
      }
    }, 60_000);

    it("does not wait for somebody who cannot open it when a reviewer sends it back", async () => {
      const db = await getDb();
      const menu = await createMenu("Cake");
      const task = await ask(LIN, READER);
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      const change = (await agent(
        READER,
        () =>
          client.records.changeRequest({
            operation: "update",
            recordId: menu.recordIds[0] as string,
            fields: { price: "108" },
          }),
        task.id,
        proposer,
      )) as Draft;
      await as(READER, () => client.tasks.approve({ taskId: task.id }), proposer);
      // Handed over while the reviewer has it, and closed to most people since.
      await db.update(busabaseTasks).set({ assigneeId: ZHOU }).where(eq(busabaseTasks.id, task.id));
      const { nodeId: menuNode } = await as(OWNER, () => client.bases.get({ baseId: menu.baseId }));
      await as(OWNER, () =>
        client.nodes.updateVisibility({ nodeId: menuNode as string, visibility: "private" }),
      );
      await decide(OWNER, change.id, "rejected");
      expect(await changeRow(change.id)).toMatchObject({
        status: "changes_requested",
        heldFor: null,
      });
      expect(await get(ZHOU, task.id)).toMatchObject({ turn: { id: ZHOU } });
      // They can finish the task without it.
      expect(
        await as(ZHOU, () => client.tasks.update({ taskId: task.id, status: "done" })),
      ).toMatchObject({ status: "done" });
      // Whoever proposed it and the reviewer can still settle it.
      await decide(OWNER, change.id, "approved");
      expect(await decide(OWNER, change.id, "merge")).toMatchObject({ ok: true });
    });

    it("does not go along when it was sent back to a person who proposed it themselves", async () => {
      const task = await ask(LIN, READER, { recordId });
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      const own = (await as(READER, () => rename("My own words"), proposer)) as { id: string };
      expect(await changeRow(own.id)).toMatchObject({ taskId: task.id, heldFor: null });
      await decide(OWNER, own.id, "rejected");
      expect(await changeRow(own.id)).toMatchObject({ taskId: task.id });
      await as(LIN, () => client.tasks.update({ taskId: task.id, assignee: "Zhou" }));
      // Zhou can open it, so it is still part of the task.
      expect(await changeRow(own.id)).toMatchObject({ taskId: task.id });
      const db = await getDb();
      const { nodeId: place } = await as(OWNER, () => client.records.get({ recordId })).then(
        ({ baseId }) => as(OWNER, () => client.bases.get({ baseId })),
      );
      await as(OWNER, () =>
        client.nodes.updateVisibility({ nodeId: place as string, visibility: "private" }),
      );
      try {
        await db
          .update(busabaseTasks)
          .set({ nodeId: null, recordId: null, assigneeId: READER })
          .where(eq(busabaseTasks.id, task.id));
        await as(LIN, () => client.tasks.update({ taskId: task.id, assignee: "Zhou" }));
        expect(await changeRow(own.id)).toMatchObject({ taskId: null });
        expect(
          await as(ZHOU, () => client.tasks.update({ taskId: task.id, status: "done" })),
        ).toMatchObject({ status: "done" });
      } finally {
        await as(OWNER, () =>
          client.nodes.updateVisibility({ nodeId: place as string, visibility: "workspace" }),
        );
      }
    });

    it("does not go along to somebody who cannot open what it changes", async () => {
      const task = await ask(ZHE, OWNER, { title: "Set the salaries" });
      const secret = (await agent(
        OWNER,
        () =>
          client.docs.create({
            slug: `salary-over-${Date.now()}`,
            name: "Salaries",
            body: "5000",
            parentNodeId: finance,
            message: "Set Bob's salary to 5000",
          }),
        task.id,
      )) as { id: string };
      const fine = (await agent(OWNER, () => rename("Public price"), task.id)) as { id: string };
      const changeOf = async (what: { id: string; changeRequestId?: string }) =>
        changeRow(what.changeRequestId ?? what.id);
      await as(OWNER, () => client.tasks.update({ taskId: task.id, assignee: "Zhou" }));
      expect(await changeOf(secret)).toMatchObject({ status: "abandoned", heldFor: null });
      expect(await changeOf(fine)).toMatchObject({ status: "in_review", heldFor: ZHOU });
      const theirs = await get(ZHOU, task.id);
      expect(theirs.drafts).toHaveLength(1);
      expect(JSON.stringify(theirs)).not.toContain("5000");

      // Held for somebody is not the same as open to them.
      const db = await getDb();
      await db
        .update(busabaseChangeRequests)
        .set({ status: "in_review", heldFor: ZHOU })
        .where(
          eq(
            busabaseChangeRequests.rejectedReason,
            "Whoever has the task now cannot open this content",
          ),
        );
      const after = await get(ZHOU, task.id);
      expect(after.drafts).toHaveLength(2);
      expect(JSON.stringify(after)).not.toContain("5000");
    });

    it("keeps the words of a change from those who cannot open what it changes", async () => {
      const task = await ask(ZHE, OWNER, { title: "Set the salaries" });
      const prepare = (message: string) =>
        agent(
          OWNER,
          () =>
            client.docs.create({
              slug: `salary-${Date.now()}`,
              name: "Salaries",
              body: "5000",
              parentNodeId: finance,
              message,
            }),
          task.id,
        );
      await prepare("Set Bob's salary to 5000");
      const [mine, theirs] = [await get(OWNER, task.id), await get(ZHE, task.id)];
      expect(mine.drafts).toMatchObject([{ message: "Set Bob's salary to 5000" }]);
      expect(theirs.drafts).toMatchObject([
        { message: null, place: null, href: null, state: "needs_yes" },
      ]);
      expect(JSON.stringify(theirs)).not.toContain("5000");
      const { items } = await as(ZHE, () => client.tasks.list({}));
      expect(JSON.stringify(items)).not.toContain("5000");
    });

    it("says on the review page whose yes a draft waits for", async () => {
      const task = await ask(LIN, ZHE, { recordId, visibility: "involved" });
      const change = (await agent(ZHE, () => rename("42"), task.id)) as { id: string };
      const page = (actorId: string) =>
        as(actorId, () => client.changeRequests.get({ changeRequestId: change.id }));
      expect(await page(ZHE)).toMatchObject({
        viewerCanApprove: true,
        task: {
          id: task.id,
          title: task.title,
          heldFor: { name: "Zhe" },
          heldForYou: true,
          // The words on the page and the version of them come in one answer.
          draftsVersion: (await get(ZHE, task.id)).draftsVersion,
        },
      });
      // Zhou can open the content, not the task: whose yes, but not what for.
      expect(await page(ZHOU)).toMatchObject({
        viewerCanApprove: false,
        task: {
          id: null,
          title: null,
          heldFor: { name: "Zhe" },
          heldForYou: false,
          draftsVersion: null,
        },
      });
      await as(ZHE, () => client.tasks.approve({ taskId: task.id }));
      expect(await page(ZHE)).toMatchObject({ task: { heldFor: null, heldForYou: false } });
    });

    it("counts a person's own proposal on the content as part of their task", async () => {
      const proposer = { permissionLevel: "changeRequest" } as Partial<BusabaseContext>;
      const task = await ask(LIN, READER, { recordId });
      const change = (await as(READER, () => rename("43"), proposer)) as { id: string };
      expect(await get(READER, task.id)).toMatchObject({
        drafts: [{ changeRequestId: change.id, state: "in_review" }],
      });
      const said = await as(
        READER,
        () => client.tasks.update({ taskId: task.id, status: "done" }),
        proposer,
      );
      expect(said).toMatchObject({ status: "waiting", turn: null });
      await decide(OWNER, change.id, "approved");
      await decide(OWNER, change.id, "merge");
      expect(await get(LIN, task.id)).toMatchObject({ status: "done" });

      // Two tasks on the same record: no telling which one it is for.
      await ask(LIN, READER, { recordId });
      await ask(ZHOU, READER, { recordId });
      const unclear = (await as(READER, () => rename("44"), proposer)) as { id: string };
      expect(
        await as(READER, () => client.changeRequests.get({ changeRequestId: unclear.id })),
      ).toMatchObject({ task: null });
      // Somebody without a task there proposes: nothing to link.
      const other = (await as(ZHOU, () => rename("45"), proposer)) as { id: string };
      expect(
        await as(ZHOU, () => client.changeRequests.get({ changeRequestId: other.id })),
      ).toMatchObject({ task: null });
    });

    it("does not take what an agent wrote for a sign that its person knows", async () => {
      // One that gave no name, and one that did.
      for (const extra of [{ agentSurface: true } as Partial<BusabaseContext>, CODEX]) {
        const task = await ask(LIN, ZHE);
        await say(ZHE, task.id, "I have started on it", undefined, extra);
        expect(await get(ZHE, task.id)).toMatchObject({ seen: false });
      }
      const task = await ask(LIN, ZHE);
      await say(ZHE, task.id, "I have started on it");
      expect(await get(ZHE, task.id)).toMatchObject({ seen: true });
    });

    it("cannot call another agent from a task", async () => {
      const task = await ask(LIN, ZHE);
      await expect(
        as(LIN, () =>
          client.comments.create({
            subjectType: "task",
            subjectId: task.id,
            body: "@codex do it",
            mentions: [{ type: "agent", id: "codex", start: 0, end: 6 }],
          }),
        ),
      ).rejects.toMatchObject({ data: { reason: "agent_mention_in_task" } });
    });
  });

  it("hands over what a person who leaves was part of", async () => {
    const theirs = await ask(LIN, ZHE);
    const draft = (await agent(ZHE, () => rename("Theirs"), theirs.id)) as { id: string };
    const asked = await ask(ZHE, ZHOU);
    const stuck = await ask(LIN, ZHOU);
    // Their own proposal, sent back: nobody is left to redo it.
    const other = await ask(LIN, ZHE, { recordId });
    const own = (await as(ZHE, () => rename("Their own"), {
      permissionLevel: "changeRequest",
    })) as { id: string };
    expect(await changeRow(own.id)).toMatchObject({ taskId: other.id });
    await decide(OWNER, own.id, "rejected");
    await say(ZHOU, stuck.id, "@Zhe do you know?", ZHE);
    const notices = await as(OWNER, async () =>
      handOverTasksOf(await getDb(), {
        spaceId: SPACE,
        userId: ZHE,
        takenOverBy: OWNER,
        endedBy: OWNER,
      }),
    );
    // Each hears once about each task: what is theirs again, what is theirs to follow up,
    // and who follows up what they have.
    expect(
      notices
        .map(({ what, recipientIds, tasks }) => [what, ...recipientIds, tasks.length].join(" "))
        .sort(),
    ).toEqual([
      `requester_left ${ZHOU} 1`,
      `returned ${LIN} 2`,
      `returned ${ZHOU} 1`,
      `taken_over ${OWNER} 1`,
    ]);
    expect(new Set(notices.map(({ actorId }) => actorId))).toEqual(new Set([ZHE]));
    expect(await get(OWNER, theirs.id)).toMatchObject({ assignee: { id: LIN }, status: "open" });
    // What was prepared for them goes with them: Lin may not even be able to open it.
    expect(await changeRow(draft.id)).toMatchObject({ status: "abandoned", heldFor: null });
    expect(
      await as(LIN, () => client.tasks.update({ taskId: other.id, status: "done" })),
    ).toMatchObject({ status: "done" });
    expect(await get(OWNER, asked.id)).toMatchObject({ requester: { id: OWNER } });
    expect(await get(OWNER, stuck.id)).toMatchObject({ turn: { id: ZHOU }, status: "open" });
    // Who has it now, and why, stays with the task.
    const handedOver = async (taskId: string) =>
      (await get(OWNER, taskId)).history
        .filter(({ action }) => action === "task.reassigned")
        .map(({ actor, detail }) => ({ by: actor?.id, ...detail }));
    expect(await handedOver(theirs.id)).toMatchObject([
      { by: OWNER, from: { id: ZHE }, to: { id: LIN }, left: "assignee" },
    ]);
    expect(await handedOver(asked.id)).toMatchObject([
      { by: OWNER, from: { id: ZHE }, to: { id: OWNER }, left: "requester" },
    ]);
    expect(await handedOver(stuck.id)).toEqual([]);
  });

  it("tells the one who takes over once, whatever the person who left was in a task", async () => {
    const leave = async (userId: string, takenOverBy: string) =>
      (
        await as(OWNER, async () =>
          handOverTasksOf(await getDb(), { spaceId: SPACE, userId, takenOverBy, endedBy: userId }),
        )
      ).map(({ what, recipientIds }) => [what, ...recipientIds].join(" "));
    // Asked themselves for it, so it is all somebody else's now.
    await ask(ZHE, ZHE);
    expect(await leave(ZHE, OWNER)).toEqual([`returned ${OWNER}`]);
    // Whoever has it is the one who takes over.
    await ask(ZHOU, LIN);
    expect(await leave(ZHOU, LIN)).toEqual([`taken_over ${LIN}`]);
    // Nobody had it yet.
    await as(READER, () => client.tasks.create({ tasks: [{ title: "For anybody" }] }));
    expect(await leave(READER, OWNER)).toEqual([`taken_over ${OWNER}`]);
  });

  it("reopens for the one who asked when the other has left", async () => {
    const task = await ask(LIN, ZHE, { visibility: "involved" });
    await as(ZHE, () => client.tasks.update({ taskId: task.id, status: "done" }));
    events = [];
    const without = { listMembers: async () => ROSTER.filter(({ id }) => id !== ZHE) as never };
    const after = await as(
      LIN,
      () => client.tasks.update({ taskId: task.id, status: "open", note: "Not quite" }),
      without,
    );
    expect(after).toMatchObject({ status: "open", assignee: { id: LIN }, turn: { id: LIN } });
    expect(told().filter((line) => line.includes(ZHE))).toEqual([]);

    // Somebody who is still here gets it back, as before.
    const other = await ask(LIN, ZHOU);
    await as(ZHOU, () => client.tasks.update({ taskId: other.id, status: "done" }));
    expect(
      await as(LIN, () => client.tasks.update({ taskId: other.id, status: "open" }), without),
    ).toMatchObject({ assignee: { id: ZHOU }, turn: { id: ZHOU } });
    expect(told("reopened")).toEqual([`reopened ${ZHOU}`]);
  });

  describe("several people doing one task", () => {
    type Change = Omit<Parameters<Client["tasks"]["update"]>[0], "taskId">;
    const change = (actorId: string, taskId: string, input: Change) =>
      as(actorId, () => client.tasks.update({ taskId, ...input }));
    const joinedIn = async (taskId: string) =>
      (await get(OWNER, taskId)).participants.map(({ id }) => id);
    const waitsFor = async (actorId: string, taskId: string) =>
      (await waiting(actorId)).filter(({ id }) => id === taskId);
    const wentThrough = async (taskId: string) =>
      (await get(OWNER, taskId)).history.map(({ action, actor }) => `${action} ${actor?.id}`);

    it("goes from one to the next until the last one finishes it", async () => {
      const { tasks } = await as(LIN, () => client.tasks.create({ tasks: [{ title: "Relay" }] }));
      const taskId = tasks[0]?.id as string;
      await change(ZHE, taskId, { take: true });
      events = [];
      // Joining takes it from nobody; the two people see it in the app.
      expect((await get(ZHOU, taskId)).permissions).toMatchObject({ join: true, take: false });
      expect(await change(ZHOU, taskId, { join: true })).toMatchObject({
        assignee: { id: ZHE },
        turn: { id: ZHE },
        participants: [{ id: ZHOU }],
        you: { assignee: false, joined: true, turn: false, needed: false },
        permissions: { join: false, leave: true, complete: true, reassign: false, edit: false },
      });
      expect(told()).toEqual([`joined ${LIN} ${ZHE}`]);
      expect(await waitsFor(ZHOU, taskId)).toEqual([]);

      events = [];
      await change(ZHE, taskId, { assignee: ZHOU, note: "My part is done" });
      expect(told()).toEqual([`assigned ${ZHOU}`, `handed_over ${LIN}`]);
      expect(await waitsFor(ZHE, taskId)).toEqual([]);
      expect(await waitsFor(ZHOU, taskId)).toMatchObject([{ kind: "task", id: taskId }]);
      expect(await joinedIn(taskId)).toEqual([ZHOU, ZHE].filter((id) => id !== ZHOU));

      // The next one need not have joined, and can be handed it all the same.
      await change(ZHOU, taskId, { assignee: READER });
      events = [];
      await change(READER, taskId, { status: "done", note: "All of it" });
      expect(await get(LIN, taskId)).toMatchObject({
        status: "done",
        closedBy: { id: READER },
        participants: [{ id: ZHOU }, { id: ZHE }],
      });
      // Everybody in it hears once that there is nothing left to do.
      expect(told()).toEqual([`done ${LIN} ${ZHOU} ${ZHE}`]);
      expect(await wentThrough(taskId)).toEqual([
        `task.created ${LIN}`,
        `task.reassigned ${ZHE}`,
        `task.joined ${ZHOU}`,
        `task.reassigned ${ZHE}`,
        `task.reassigned ${ZHOU}`,
        `task.completed ${READER}`,
      ]);
    });

    it("counts somebody once, however often they join and at whatever moment", async () => {
      const task = await ask(LIN, ZHE);
      await Promise.all([ZHOU, ZHOU, READER].map((id) => change(id, task.id, { join: true })));
      await change(ZHOU, task.id, { join: true });
      // The two people are in it already.
      await change(LIN, task.id, { join: true });
      await change(ZHE, task.id, { join: true });
      expect((await joinedIn(task.id)).sort()).toEqual([READER, ZHOU].sort());
      const joins = (await wentThrough(task.id)).filter((line) => line.startsWith("task.joined"));
      expect(joins).toHaveLength(2);
    });

    it("lets whoever joined finish and reopen it, and leaves the rest to the two people", async () => {
      const task = await ask(LIN, ZHE, { dueDate: "2099-01-01" });
      await expect(change(ZHOU, task.id, { status: "done" })).rejects.toThrow("Join it first");
      await change(ZHOU, task.id, { join: true });
      for (const input of [
        { dueDate: "2099-02-02" },
        { title: "Something else" },
        { visibility: "involved" },
        { status: "cancelled" },
        // It is Zhe's turn: nobody takes it away from them.
        { assignee: ZHOU },
        { assignee: READER },
        { assignee: null },
      ] satisfies Change[]) {
        await expect(change(ZHOU, task.id, input), JSON.stringify(input)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      }
      events = [];
      await change(ZHOU, task.id, { status: "done" });
      expect(told()).toEqual([`done ${LIN} ${ZHE}`]);
      expect((await get(ZHOU, task.id)).permissions).toMatchObject({ reopen: true });
      expect(await change(ZHOU, task.id, { status: "open" })).toMatchObject({
        assignee: { id: ZHE },
        turn: { id: ZHE },
        closedBy: null,
      });
    });

    it("tells somebody who asked and had it themselves who finished it", async () => {
      const own = await ask(LIN, LIN);
      await change(ZHOU, own.id, { join: true });
      await change(ZHOU, own.id, { status: "done", note: "Done for you" });
      const { answered } = await as(LIN, () => client.waiting.list({ limit: 50 }));
      expect(answered.items).toMatchObject([{ id: own.id, from: { id: ZHOU } }]);
      expect(answered.items[0]?.text).toContain("Done for you");
      await change(LIN, own.id, { seen: true });
      expect((await as(LIN, () => client.waiting.list({ limit: 50 }))).answered.items).toEqual([]);
    });

    it("is passed on by naming the next one, and back when somebody names nobody", async () => {
      const task = await ask(LIN, ZHE);
      await say(ZHE, task.id, "@Zhou your part", ZHOU);
      expect(await get(ZHOU, task.id)).toMatchObject({
        turn: { id: ZHOU },
        you: { joined: true, turn: true },
        permissions: { complete: true, reassign: true, leave: false },
      });
      events = [];
      await say(ZHOU, task.id, "Mine is done. @Rae now you", READER);
      expect(await get(LIN, task.id)).toMatchObject({
        assignee: { id: ZHE },
        turn: { id: READER },
      });
      expect(told()).toEqual([`asked ${READER}`, `message ${LIN} ${ZHE}`]);
      expect(await waitsFor(ZHOU, task.id)).toEqual([]);
      expect(await waitsFor(READER, task.id)).toMatchObject([
        { kind: "task_question", id: task.id },
      ]);
      await say(READER, task.id, "That was the last part");
      expect(await get(LIN, task.id)).toMatchObject({ turn: { id: ZHE } });
      expect(await joinedIn(task.id)).toEqual([ZHOU, READER]);
    });

    it("tells everybody in it what the others say and change, for as long as they are in it", async () => {
      const task = await ask(LIN, ZHE);
      await say(ZHE, task.id, "@Zhou your part", ZHOU);
      events = [];
      await say(LIN, task.id, "Please use the large poster");
      expect(told()).toEqual([`message ${ZHE} ${ZHOU}`]);
      events = [];
      await change(LIN, task.id, { dueDate: "2027-01-08" });
      await change(LIN, task.id, { brief: { why: "We open on Saturday" } });
      expect(told()).toEqual([`due_changed ${ZHE} ${ZHOU}`, `edited ${ZHE} ${ZHOU}`]);
      // Also when it is somebody else's turn.
      await say(ZHOU, task.id, "My part is done");
      await change(READER, task.id, { join: true });
      events = [];
      await say(LIN, task.id, "Thank you");
      await change(LIN, task.id, { dueDate: "2027-01-09" });
      expect(told()).toEqual([
        `message ${ZHE} ${ZHOU} ${READER}`,
        `due_changed ${ZHE} ${ZHOU} ${READER}`,
      ]);
      // Whoever does not want that leaves.
      events = [];
      await change(ZHOU, task.id, { leave: true });
      await say(LIN, task.id, "And the back");
      expect(told()).toEqual([`left ${LIN} ${ZHE}`, `message ${ZHE} ${READER}`]);
    });

    it("tells everybody in it who has it next, and each of them once", async () => {
      const task = await ask(LIN, ZHE);
      await change(ZHOU, task.id, { join: true });
      await change(READER, task.id, { join: true });
      events = [];
      await change(LIN, task.id, { assignee: ZHOU });
      expect(told()).toEqual([`assigned ${ZHOU}`, `handed_over ${ZHE} ${READER}`]);
      const handedOver = events.find(
        (event): event is Notice => event.kind === "task.notice" && event.what === "handed_over",
      );
      expect(handedOver).toMatchObject({ hadItId: ZHE });

      // Nobody has it, and then one of those who were in it takes it.
      events = [];
      await change(ZHOU, task.id, { assignee: null });
      expect(told().map(sorted)).toEqual([`handed_over ${LIN} ${ZHE} ${READER}`].map(sorted));
      events = [];
      await change(READER, task.id, { take: true });
      expect(told().map(sorted)).toEqual([`taken ${LIN} ${ZHE} ${ZHOU}`].map(sorted));

      const tellsAfter = async (input: Change) => {
        events = [];
        await change(READER, task.id, input);
        return told();
      };
      await tellsAfter({ status: "done" });
      expect((await tellsAfter({ status: "open" })).map(sorted)).toEqual(
        [`reopened ${LIN} ${ZHE} ${ZHOU}`].map(sorted),
      );
    });

    it("says nothing about joining to whoever hears something else of the same step", async () => {
      const task = await ask(LIN, ZHE);
      events = [];
      await change(ZHOU, task.id, { join: true, note: "I can do the photos" });
      expect(told()).toEqual([`message ${LIN} ${ZHE}`]);
      events = [];
      await change(READER, task.id, { join: true, status: "done" });
      expect(told()).toEqual([`done ${LIN} ${ZHE} ${ZHOU}`]);
    });

    it("goes back to whoever passed it on when their words are deleted", async () => {
      const task = await ask(LIN, ZHE);
      await say(ZHE, task.id, "@Zhou your part", ZHOU);
      const words = await say(ZHOU, task.id, "@Rae now you", READER);
      await as(ZHOU, () => client.comments.delete({ commentId: words.id }));
      expect(await get(LIN, task.id)).toMatchObject({ turn: { id: ZHOU }, status: "waiting" });
      expect(await waitsFor(READER, task.id)).toEqual([]);
    });

    it("lets whoever's turn it is hand it on, also when they were only named", async () => {
      const task = await ask(LIN, ZHE);
      await say(ZHE, task.id, "@Zhou your part", ZHOU);
      events = [];
      expect(await change(ZHOU, task.id, { assignee: READER })).toMatchObject({
        assignee: { id: READER },
        status: "open",
      });
      expect(told()).toEqual([`assigned ${READER}`, `handed_over ${ZHE} ${LIN}`]);
      expect(await joinedIn(task.id)).toEqual([ZHOU, ZHE]);
    });

    it("can be left, but not by whoever's turn it is, or by the two people", async () => {
      const task = await ask(LIN, ZHE);
      await change(ZHOU, task.id, { join: true });
      await say(ZHE, task.id, "@Zhou your part", ZHOU);
      for (const actorId of [LIN, ZHE, ZHOU]) {
        await expect(change(actorId, task.id, { leave: true })).rejects.toMatchObject({
          data: { reason: "cannot_leave" },
        });
      }
      await say(ZHOU, task.id, "Here you are");
      expect(await change(ZHOU, task.id, { leave: true })).toMatchObject({
        participants: [],
        permissions: { join: true, leave: false, complete: false },
      });
      expect((await wentThrough(task.id)).at(-1)).toBe(`task.left ${ZHOU}`);
      await expect(change(ZHOU, task.id, { leave: true, status: "done" })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    });

    it("cannot be joined when it is limited to two, closed, or out of sight", async () => {
      const limited = await ask(LIN, ZHE, { visibility: "involved" });
      await expect(change(ZHOU, limited.id, { join: true })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      // An admin can look at it, and is still not one of the two.
      expect((await get(OWNER, limited.id)).permissions).toMatchObject({ join: false });
      await expect(change(OWNER, limited.id, { join: true })).rejects.toMatchObject({
        data: { reason: "involved_only" },
      });
      const closed = await ask(LIN, ZHE);
      await change(ZHE, closed.id, { status: "done" });
      expect((await get(ZHOU, closed.id)).permissions).toMatchObject({ join: false });
      await expect(change(ZHOU, closed.id, { join: true })).rejects.toMatchObject({
        data: { reason: "task_closed" },
      });
    });

    it("shuts out whoever joined once it is limited to two, and says who that was", async () => {
      const task = await ask(LIN, ZHE);
      await change(ZHOU, task.id, { join: true });
      await say(ZHE, task.id, "@Zhou your part", ZHOU);
      events = [];
      await change(LIN, task.id, {
        visibility: "involved",
        title: "Just between us",
        note: "Not for Zhou",
      });
      expect(told()).toEqual([`limited ${ZHOU}`, `edited ${ZHE}`]);
      // They hear that they are out, and nothing they could not have read before.
      const [notice] = events as [Notice];
      expect(notice).toMatchObject({ path: "/tasks", body: null });
      expect(JSON.stringify(notice)).not.toMatch(/Just between us|Not for Zhou/);
      expect(await get(LIN, task.id)).toMatchObject({ participants: [], turn: { id: ZHE } });
      await expect(get(ZHOU, task.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      const listed = await as(ZHOU, () => client.tasks.list({ person: "me", status: "all" }));
      expect(listed.items).toEqual([]);
      expect((await get(LIN, task.id)).history.at(-1)).toMatchObject({
        action: "task.limited",
        detail: { removed: [ZHOU] },
      });
    });

    it("is among the tasks of whoever joined, and found by their name", async () => {
      const joined = await ask(LIN, ZHE, { title: "Joined" });
      const other = await ask(LIN, ZHE, { title: "Other" });
      await change(ZHOU, joined.id, { join: true });
      const titles = async (input: Parameters<Client["tasks"]["list"]>[0], actorId = ZHOU) =>
        (await as(actorId, () => client.tasks.list(input))).items.map(({ title }) => title);
      expect(await titles({ person: "me" })).toEqual(["Joined"]);
      expect(await titles({ view: "others" })).toEqual(["Other"]);
      // Nobody asked it of them.
      expect(await titles({ view: "assigned" })).toEqual([]);
      expect(await titles({ query: "zhou" }, LIN)).toEqual(["Joined"]);
      expect(other.id).not.toBe(joined.id);
    });

    it("leaves what was prepared for whoever has it to them", async () => {
      const task = await ask(LIN, ZHE, { recordId });
      const draft = (await agent(ZHE, () => rename("77"), task.id)) as { id: string };
      expect(await change(ZHOU, task.id, { join: true })).toMatchObject({
        permissions: { complete: false, approve: false },
      });
      for (const discardDrafts of [false, true]) {
        await expect(
          change(ZHOU, task.id, { status: "done", discardDrafts }),
        ).rejects.toMatchObject({ data: { reason: "drafts_waiting" } });
      }
      expect(await changeRow(draft.id)).toMatchObject({ status: "in_review", heldFor: ZHE });
    });

    it("tells nobody how it ended who cannot open it any more", async () => {
      const task = await ask(LIN, ZHE, { nodeId: open });
      await change(ZHOU, task.id, { join: true });
      await change(READER, task.id, { join: true });
      events = [];
      const without = { listMembers: async () => ROSTER.filter(({ id }) => id !== ZHOU) as never };
      await as(ZHE, () => client.tasks.update({ taskId: task.id, status: "done" }), without);
      expect(told()).toEqual([`done ${LIN} ${READER}`]);
      // Nor what is said and changed in it.
      events = [];
      await as(LIN, () => client.tasks.update({ taskId: task.id, status: "open" }), without);
      await say(LIN, task.id, "One more thing", undefined, without);
      expect(told()).toEqual([`reopened ${ZHE} ${READER}`, `message ${ZHE} ${READER}`]);
    });

    it("does not write to a crowd: the two people first, then whoever joined before", async () => {
      const crowd = Array.from({ length: 25 }, (_, index) => `t-crowd-${index}`);
      const everybody = {
        listMembers: async () =>
          [
            ...ROSTER,
            ...crowd.map((id) => ({ ...ROSTER[1], id, email: `${id}@example.com` })),
          ] as never,
      };
      const task = await ask(LIN, ZHE);
      const db = await getDb();
      await db
        .update(busabaseTasks)
        .set({ participantIds: crowd })
        .where(eq(busabaseTasks.id, task.id));
      events = [];
      await as(
        OWNER,
        () => client.tasks.update({ taskId: task.id, dueDate: "2099-05-05" }),
        everybody,
      );
      const [notice] = events as [Notice];
      expect(notice.recipientIds).toEqual([LIN, ZHE, ...crowd.slice(0, 18)]);
    });

    it("says that one of several is finished to whoever joined it, not only at the end", async () => {
      const { tasks } = await as(LIN, () =>
        client.tasks.create({
          groupTitle: "Shop",
          tasks: [
            { title: "One", assignee: ZHE },
            { title: "Two", assignee: ZHE },
          ],
        }),
      );
      const [one, two] = tasks.map(({ id: taskId }) => taskId) as [string, string];
      await change(ZHOU, one, { join: true });
      events = [];
      await change(ZHE, one, { status: "done" });
      expect(told()).toEqual([`done ${ZHOU}`]);
      await change(ZHE, two, { status: "done" });
      expect(told()).toEqual([`done ${ZHOU}`, `done ${LIN}`]);
    });

    it("forgets whoever leaves the space, and says so", async () => {
      const task = await ask(LIN, ZHE);
      await change(ZHOU, task.id, { join: true });
      const notices = await as(OWNER, async () =>
        handOverTasksOf(await getDb(), {
          spaceId: SPACE,
          userId: ZHOU,
          takenOverBy: OWNER,
          endedBy: OWNER,
        }),
      );
      expect(notices).toEqual([]);
      expect(await get(LIN, task.id)).toMatchObject({
        assignee: { id: ZHE },
        participants: [],
        status: "open",
      });
      expect((await get(LIN, task.id)).history.at(-1)).toMatchObject({
        action: "task.left",
        actor: { id: OWNER },
        detail: { person: { name: "Zhou" } },
      });
    });

    it("needs the word of its person before an agent joins for them", async () => {
      const task = await ask(LIN, ZHE);
      const join = (more: Change = {}) =>
        agent(ZHOU, () => client.tasks.update({ taskId: task.id, join: true, ...more }));
      await expect(join()).rejects.toMatchObject({ data: { reason: "ask_first" } });
      expect(await joinedIn(task.id)).toEqual([]);
      expect(await join({ confirmedByUser: true })).toMatchObject({ you: { joined: true } });
    });
  });

  describe("reminders", () => {
    /** 09:30 on the due day in Shanghai. */
    const MORNING = new Date("2099-03-02T01:30:00Z");
    const DUE = { dueDate: "2099-03-02" };
    const askWithDay = async (titles: string[], timeZone = "Asia/Shanghai", from = LIN, to = ZHE) =>
      as(from, () =>
        client.tasks.create({
          timeZone,
          tasks: titles.map((title) => ({ title, assignee: to, ...DUE })),
        }),
      );
    const collect = async (at: Date) =>
      (await collectTaskReminders(await getDb(), at)).map(({ key, notice }) => ({
        key,
        what: notice.what,
        to: notice.recipientIds,
        titles: notice.tasks.map(({ title }) => title).sort(),
      }));
    const hours = (count: number) => count * 60 * 60_000;

    it("tells the assignee once, in the morning where the day is meant", async () => {
      await askWithDay(["Poster", "Site"]);
      expect(await collect(MORNING)).toMatchObject([
        { what: "due", to: [ZHE], titles: ["Poster", "Site"] },
      ]);
      const again = await collect(new Date(MORNING.getTime() + 60_000));
      expect(again.map(({ key }) => key)).toEqual((await collect(MORNING)).map(({ key }) => key));
      expect(await collect(new Date(MORNING.getTime() - hours(1)))).toEqual([]);
      expect(await collect(new Date(MORNING.getTime() + hours(6)))).toEqual([]);
      expect(await collect(new Date(MORNING.getTime() - hours(24)))).toEqual([]);
    });

    it("keeps a day in another time zone for that morning", async () => {
      await askWithDay(["Poster"]);
      await askWithDay(["Flyer"], "America/New_York");
      expect((await collect(MORNING)).map(({ titles }) => titles)).toEqual([["Poster"]]);
      const newYork = await collect(new Date("2099-03-02T14:30:00Z"));
      expect(newYork.map(({ titles }) => titles)).toEqual([["Flyer"]]);
    });

    it("tells whoever asked the morning after, and nobody about what is finished", async () => {
      const { tasks } = await askWithDay(["Poster", "Site"]);
      await askWithDay(["My own"], "Asia/Shanghai", ZHE, ZHE);
      await as(ZHE, () => client.tasks.update({ taskId: tasks[0]?.id as string, status: "done" }));
      expect(await collect(new Date(MORNING.getTime() + hours(24)))).toMatchObject([
        { what: "overdue", to: [LIN], titles: ["Site"] },
      ]);
    });

    it("does not repeat on the same morning what was only just asked", async () => {
      const db = await getDb();
      await askWithDay(["Poster"]);
      await db.update(busabaseTasks).set({ turnSince: new Date(MORNING.getTime() - hours(1)) });
      expect(await collect(MORNING)).toEqual([]);
    });

    it("tells somebody about a draft their agent did not mention", async () => {
      const task = await ask(LIN, ZHE, { recordId });
      await agent(ZHE, () => rename("41"), task.id);
      const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
      expect(await collect(later(5))).toEqual([]);
      expect(await collect(later(11))).toMatchObject([{ what: "draft_ready", to: [ZHE] }]);
      // Working on it: it will say so itself.
      const { claimId } = await agent(ZHE, () => client.tasks.claim({ taskId: task.id }));
      expect(await collect(later(11))).toEqual([]);
      await agent(ZHE, () =>
        client.tasks.claim({ taskId: task.id, claimId: claimId as string, release: true }),
      );
      expect(await collect(later(11))).toHaveLength(1);
      await agent(ZHE, () => client.tasks.update({ taskId: task.id, seen: true }));
      expect(await collect(later(11))).toEqual([]);
    });

    it("tells about a reworked draft again, but not about one they sent back", async () => {
      const db = await getDb();
      const task = await ask(LIN, ZHE, { recordId });
      const change = (await agent(ZHE, () => rename("51"), task.id)) as { id: string };
      const later = new Date(Date.now() + 11 * 60_000);
      const keys = async () => (await collectTaskReminders(db, later)).map(({ key }) => key);
      const [first] = await keys();
      expect(first).toBeTruthy();
      await decide(ZHE, change.id, "rejected");
      await db
        .update(busabaseTasks)
        .set({ turnKnownAt: null })
        .where(eq(busabaseTasks.id, task.id));
      expect(await keys()).toEqual([]);
      const { operations } = await as(ZHE, () =>
        client.changeRequests.get({ changeRequestId: change.id }),
      );
      await agent(ZHE, () =>
        client.operations.revise({
          operationId: operations[0]?.id as string,
          fields: { name: "52" },
        }),
      );
      const [second] = await keys();
      expect(second).toBeTruthy();
      expect(second).not.toBe(first);

      // Words in the task do not make it a new draft, another person does.
      await say(LIN, task.id, "Thanks!");
      expect(await keys()).toEqual([second]);
      await as(ZHE, () => client.tasks.update({ taskId: task.id, assignee: "Zhou" }));
      const [third] = await keys();
      expect(third).toBeTruthy();
      expect(third).not.toBe(second);
    });
  });

  it("puts what was said with a change right after that change", async () => {
    const task = await ask(LIN, ZHE);
    await as(ZHE, () => client.tasks.update({ taskId: task.id, status: "done" }));
    const back = await as(LIN, async () => {
      await client.tasks.update({ taskId: task.id, status: "open", note: "The back too" });
      return client.tasks.get({ taskId: task.id });
    });
    expect(back.messages).toMatchObject([{ body: "The back too" }]);
    expect(back.history.at(-1)).toMatchObject({
      action: "task.reopened",
      createdAt: back.messages[0]?.createdAt,
    });
  });

  it("tells what a person has a part in from what they have not", async () => {
    await ask(LIN, ZHE, { title: "Lin to Zhe" });
    const asked = await ask(ZHE, ZHOU, { title: "Zhe to Zhou" });
    const inReview = await ask(ZHOU, READER, { title: "Zhou to Reader" });
    await (await getDb())
      .update(busabaseTasks)
      .set({ status: "waiting", waitingOnId: null })
      .where(eq(busabaseTasks.id, inReview.id));
    const others = async (actorId: string) =>
      (await as(actorId, () => client.tasks.list({ view: "others" }))).items
        .map(({ title }) => title)
        .sort();
    expect(await others(LIN)).toEqual(["Zhe to Zhou", "Zhou to Reader"]);
    expect(await others(ZHE)).toEqual(["Zhou to Reader"]);
    // Being asked in a task is a part in it.
    await say(ZHOU, asked.id, "Which one? @Lin", LIN);
    expect(await others(LIN)).toEqual(["Zhou to Reader"]);
  });

  it("opens a picture in a task for whoever can see the task, and for nobody else", async () => {
    const upload = (actorId: string) =>
      as(actorId, async () => {
        const body = Buffer.from(`picture ${randomUUID()}`);
        const file = {
          fileName: "shelf.png",
          mimeType: "image/png",
          sizeBytes: body.byteLength,
          contentHash: `sha256:${createHash("sha256").update(body).digest("hex")}`,
        };
        const { storageKey } = await client.assets.createUploadUrl(file);
        await storage.uploadFileToKey(body, storageKey, file.mimeType);
        const { assetId } = await client.assets.confirm({ storageKey, ...file });
        if (!assetId) throw new Error("Expected an asset");
        return assetId;
      });
    const canOpen = (actorId: string, assetId: string, extra: Partial<BusabaseContext> = {}) =>
      as(actorId, () => resolveAssetContent(assetId), extra).then(
        () => true,
        (error: unknown) => {
          expect(error).toMatchObject({ code: "NOT_FOUND" });
          return false;
        },
      );
    const show = (assetId: string) => ({
      brief: { materials: `Like this:\n![the shelf](/api/assets/${assetId}/raw)` },
    });

    const shelf = await upload(LIN);
    expect(await canOpen(LIN, shelf)).toBe(true);
    expect(await canOpen(ZHE, shelf)).toBe(false);
    const task = await ask(LIN, ZHE, show(shelf));
    expect(await canOpen(ZHE, shelf)).toBe(true);
    expect(await canOpen(READER, shelf)).toBe(true);
    // It can be looked at, no more than that.
    await expect(
      as(ZHE, () => client.assets.updateMetadata({ assetId: shelf, metadata: { mine: true } })),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await canOpen(ZHE, shelf, { spaceBoundCredential: true } as never)).toBe(false);

    await as(LIN, () => client.tasks.update({ taskId: task.id, visibility: "involved" }));
    expect(await canOpen(ZHE, shelf)).toBe(true);
    expect(await canOpen(READER, shelf)).toBe(false);
    await as(LIN, () => client.tasks.update({ taskId: task.id, brief: { materials: null } }));
    expect(await canOpen(ZHE, shelf)).toBe(false);

    // Naming somebody else's upload in a task of one's own opens nothing.
    const secret = await upload(LIN);
    await ask(ZHE, ZHOU, show(secret));
    expect(await canOpen(ZHE, secret)).toBe(false);
    expect(await canOpen(ZHOU, secret)).toBe(false);
    // With the content the task is on, the picture is out of reach as well.
    const price = await upload(OWNER);
    await ask(OWNER, OWNER, { ...show(price), nodeId: finance });
    expect(await canOpen(ZHE, price)).toBe(false);
  });

  it("keeps a file that a task or a comment shows, and opens it for whoever can read them", async () => {
    const upload = (actorId: string, fileName = "offer.pdf", mimeType = "application/pdf") =>
      as(actorId, async () => {
        const body = Buffer.from(`file ${randomUUID()}`);
        const file = {
          fileName,
          mimeType,
          sizeBytes: body.byteLength,
          contentHash: `sha256:${createHash("sha256").update(body).digest("hex")}`,
        };
        const { storageKey } = await client.assets.createUploadUrl(file);
        await storage.uploadFileToKey(body, storageKey, file.mimeType);
        const { assetId } = await client.assets.confirm({ storageKey, ...file });
        if (!assetId) throw new Error("Expected an asset");
        return assetId;
      });
    const canOpen = (actorId: string, assetId: string, extra: Partial<BusabaseContext> = {}) =>
      as(actorId, () => resolveAssetContent(assetId), extra).then(
        () => true,
        (error: unknown) => {
          expect(error).toMatchObject({ code: "NOT_FOUND" });
          return false;
        },
      );
    const link = (assetId: string) => `[offer.pdf](/api/assets/${assetId}/raw)`;
    const post = (
      actorId: string,
      subject: { subjectId: string; subjectType: "node" | "record" | "task" },
      body: string,
      extra = {},
    ) => as(actorId, () => client.comments.create({ ...subject, body, mentions: [] }), extra);
    const remove = (assetId: string) => as(OWNER, () => client.assets.delete({ assetId }));
    const detail = (actorId: string, assetId: string) =>
      as(actorId, () => client.assets.get({ assetId }));

    // A file in the answer to a task, whatever kind of file it is.
    const task = await ask(LIN, ZHE, { title: "Check the offer", visibility: "involved" });
    const onTask = { subjectId: task.id, subjectType: "task" as const };
    const offer = await upload(ZHE);
    expect(await canOpen(LIN, offer)).toBe(false);
    const comment = await post(ZHE, onTask, `Here it is\n\n${link(offer)}`);
    expect(await canOpen(LIN, offer)).toBe(true);
    expect(await canOpen(READER, offer)).toBe(false);
    expect(await canOpen(LIN, offer, { spaceBoundCredential: true } as never)).toBe(false);
    expect(await detail(LIN, offer)).toMatchObject({
      asset: { usageCount: 1 },
      mentions: [{ kind: "comment", id: comment.id, title: "Check the offer" }],
      usages: [],
    });

    // It is in use, so nobody can delete it.
    await expect(remove(offer)).rejects.toThrow("still referenced by 1 place(s)");
    const listed = await as(ZHE, () => client.assets.list({ limit: 100 }));
    expect(listed.find(({ id: assetId }) => assetId === offer)?.usageCount).toBe(1);

    // Taking the words back closes the file again, and then it can go.
    await as(ZHE, () => client.comments.delete({ commentId: comment.id }));
    expect(await canOpen(LIN, offer)).toBe(false);
    await remove(offer);
    await expect(detail(OWNER, offer)).rejects.toMatchObject({ code: "NOT_FOUND" });

    // In the task itself: shown twice in one text is one place.
    const plan = await upload(LIN);
    const second = await ask(LIN, ZHE, { brief: { why: link(plan), materials: link(plan) } });
    expect(await detail(ZHE, plan)).toMatchObject({
      asset: { usageCount: 1 },
      mentions: [{ kind: "task", id: second.id, title: second.title, href: `/tasks/${second.id}` }],
    });
    await expect(remove(plan)).rejects.toThrow("still referenced by 1 place(s)");

    // Naming somebody else's upload neither opens it nor keeps it.
    const secret = await upload(LIN);
    await post(ZHE, onTask, link(secret));
    expect(await canOpen(ZHE, secret)).toBe(false);
    await remove(secret);

    // On content, the file is as far as the content is.
    const price = await upload(OWNER);
    await post(OWNER, { subjectId: finance, subjectType: "node" }, link(price));
    expect(await canOpen(OWNER, price)).toBe(true);
    expect(await canOpen(ZHE, price)).toBe(false);

    // It still counts where its owner can no longer look.
    const folder = await as(OWNER, () => createFolder("menus"));
    const menu = await upload(LIN);
    await post(LIN, { subjectId: folder, subjectType: "node" }, link(menu));
    expect(await canOpen(ZHE, menu)).toBe(true);
    await as(OWNER, () => client.nodes.updateVisibility({ nodeId: folder, visibility: "private" }));
    expect(await canOpen(ZHE, menu)).toBe(false);
    expect(await detail(LIN, menu)).toMatchObject({ asset: { usageCount: 1 }, mentions: [] });
  });

  it("finds a task by its words or by who is in it", async () => {
    await ask(LIN, ZHE, { title: "Poster 100% done" });
    await ask(ZHE, ZHOU, { title: "Website" });
    const find = async (query: string) =>
      (await as(OWNER, () => client.tasks.list({ query, status: "all" }))).items
        .map(({ title }) => title)
        .sort();
    expect(await find("poster")).toEqual(["Poster 100% done"]);
    expect(await find("100%")).toEqual(["Poster 100% done"]);
    expect(await find("%")).toEqual(["Poster 100% done"]);
    expect(await find("zhou")).toEqual(["Website"]);
    expect(await find("zhe@")).toEqual(["Poster 100% done", "Website"]);
    expect(await find("nothing like this")).toEqual([]);
  });

  it("shows public tasks in the activity, and names who one was handed to", async () => {
    const task = await ask(LIN, ZHE, { title: "In the open" });
    const secret = await ask(LIN, ZHE, { title: "Between us", visibility: "involved" });
    await as(ZHE, () => client.tasks.update({ taskId: task.id, assignee: ZHOU }));
    const feed = async (actorId: string) =>
      (await as(actorId, () => client.activity.listPaged({ limit: 50 }))).items.flatMap((item) =>
        item.kind === "audit" && item.task ? `${item.auditEvent.action} ${item.task.title}` : [],
      );
    for (const actorId of [READER, ZHE]) {
      expect((await feed(actorId)).sort()).toEqual([
        "task.created In the open",
        "task.reassigned In the open",
      ]);
    }
    expect(secret.id).not.toBe(task.id);
    const { history } = await get(LIN, task.id);
    expect(history.at(-1)).toMatchObject({
      action: "task.reassigned",
      actor: { name: "Zhe" },
      detail: { from: { name: "Zhe" }, to: { name: "Zhou" } },
    });
  });

  it("lists by person, state and content, what is due first", async () => {
    await ask(LIN, ZHOU, { title: "No day" });
    await ask(LIN, ZHOU, { title: "Later", dueDate: "2099-02-01" });
    await ask(LIN, ZHE, { title: "Sooner", dueDate: "2099-01-01", nodeId: baseId && open });
    const titles = async (input: Parameters<Client["tasks"]["list"]>[0]) =>
      (await as(LIN, () => client.tasks.list(input))).items.map(({ title }) => title);
    expect(await titles({})).toEqual(["Sooner", "Later", "No day"]);
    expect(await titles({ view: "assigned", person: "Zhou" })).toEqual(["Later", "No day"]);
    expect(await titles({ view: "assigned" })).toEqual([]);
    expect(await titles({ view: "requested" })).toHaveLength(3);
    expect(await titles({ nodeId: open })).toEqual(["Sooner"]);
    expect(await titles({ status: "closed" })).toEqual([]);
  });
});
