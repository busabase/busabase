import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BusabaseContext,
  type BusabaseNotificationEvent,
  type BusabaseTeam,
  runWithBusabaseContext,
} from "../src/context";
import { getDb } from "../src/db";
import {
  busabaseChangeRequests,
  busabaseComments,
  busabaseNodeSubscriptions,
  busabaseNodes,
  busabaseOperations,
} from "../src/db/schema";
import { busabaseAgentSessions } from "../src/domains/agents/schema/agent-sessions";
import { stopFollowingTasksOf } from "../src/domains/personal-tasks/logic/personal-tasks";
import { collectPersonalReminders } from "../src/domains/personal-tasks/logic/reminders";
import { busabasePersonalTasks } from "../src/domains/personal-tasks/schema/personal-tasks";
import { dayIn } from "../src/domains/tasks/logic/due";
import { collectTaskReminders } from "../src/domains/tasks/logic/reminders";
import { busabaseTasks } from "../src/domains/tasks/schema/tasks";
import { nextDaysFrom, nextDaysInput } from "../src/domains/tasks/utils/next-days";
import { addDays } from "../src/domains/tasks/utils/task-days";
import { loadHomeStart } from "../src/domains/waiting/logic/home-start";
import { rememberedElsewhere } from "../src/domains/waiting/logic/waiting";
import { unassignedInput, waitingHereInput } from "../src/domains/waiting/utils/waiting-view";
import { busabaseWorkflowRuns } from "../src/domains/workflow/schema/workflow-runs";
import { withRequestAttribution } from "../src/logic/request-attribution";
import { busabaseRouter } from "../src/router";

/**
 * One question from every side: what needs me? Tasks nobody has, what somebody
 * wrote down for themselves, changes to review, and the same across spaces.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type Notice = Extract<BusabaseNotificationEvent, { kind: "task.notice" }>;
type Extra = Partial<BusabaseContext>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SHOP = "needs-shop";
const AGENCY = "needs-agency";
const OWNER = "n-owner";
const LIN = "n-lin";
const MEI = "n-mei";
const BO = "n-bo";
const DAY = 24 * 60 * 60_000;
const NAMES: Record<string, string> = { [OWNER]: "Olivia", [LIN]: "Lin", [MEI]: "Mei", [BO]: "Bo" };
const MEMBERS: Record<string, string[]> = { [SHOP]: [OWNER, LIN, MEI, BO], [AGENCY]: [LIN, BO] };
const DESIGN: BusabaseTeam = { id: "team-design", name: "Design", memberIds: [MEI, BO] };

const personOf = (id: string) => ({
  id,
  name: NAMES[id],
  email: `${NAMES[id]?.toLowerCase()}@example.com`,
  image: null,
  role: id === OWNER ? "owner" : "member",
});

describe("what needs me", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let events: BusabaseNotificationEvent[] = [];

  const contextOf = (actorId: string, spaceId: string): BusabaseContext => {
    const people = (MEMBERS[spaceId] ?? []).map(personOf);
    const teams = spaceId === SHOP ? [DESIGN] : [];
    const teamsOf = (id: string) =>
      teams.filter(({ memberIds }) => memberIds.includes(id)).map((team) => team.id);
    return {
      spaceId,
      actorId,
      isSpaceManager: actorId === OWNER,
      permissionLevel: actorId === OWNER ? "manage" : "write",
      nodeWebOrigin: "https://shop.test",
      listMembers: async () => people as never,
      resolveUsers: async () => new Map(people.map((person) => [person.id, person as never])),
      listTeams: async () => teams,
      resolveTeams: async () => new Map(teams.map((team) => [team.id, team.name])),
      listTeamIdsByActor: async (ids: readonly string[]) =>
        new Map(ids.map((id) => [id, teamsOf(id)])),
      actorTeamIds: teamsOf(actorId),
      onNotificationEvent: async (event: BusabaseNotificationEvent) => {
        events.push(event);
      },
      waiting: {
        space: async () => ({ id: spaceId, name: spaceId }),
        here: {},
        own: {},
        otherSpaces: async () =>
          Object.keys(MEMBERS)
            .filter((id) => id !== spaceId && MEMBERS[id]?.includes(actorId))
            .map((id) => ({ id, name: id })),
        runIn: (id: string, read: () => Promise<never>) =>
          runWithBusabaseContext(contextOf(actorId, id), read),
      },
    } as unknown as BusabaseContext;
  };
  const as = <T>(actorId: string, fn: () => Promise<T>, extra: Extra & { in?: string } = {}) => {
    const { in: spaceId = SHOP, ...rest } = extra;
    return runWithBusabaseContext({ ...contextOf(actorId, spaceId), ...rest }, fn);
  };
  /** The same person through their agent. */
  const agent = <T>(actorId: string, fn: () => Promise<T>, extra: Extra = {}) =>
    as(actorId, () => withRequestAttribution({ method: "POST", headers: new Headers() }, fn), {
      sourceProvenance: {
        owner: null,
        apiKey: { id: "key_1", name: "Codex key" },
        channel: "cli",
        agent: { id: "codex", name: "Codex" },
      },
      ...extra,
    } as unknown as Extra);

  const createFolder = (slug: string, spaceId = SHOP) =>
    as(
      spaceId === SHOP ? OWNER : LIN,
      async () => {
        await client.nodes.createChangeRequest({
          operations: [{ kind: "create", nodeType: "folder", slug, name: slug }],
          autoMerge: true,
        });
        const db = await getDb();
        const [row] = await db
          .select({ id: busabaseNodes.id })
          .from(busabaseNodes)
          .where(and(eq(busabaseNodes.spaceId, spaceId), eq(busabaseNodes.slug, slug)));
        return row?.id as string;
      },
      { in: spaceId },
    );
  const create = async (
    from: string,
    task: Partial<Parameters<Client["tasks"]["create"]>[0]["tasks"][number]> = {},
    extra: Extra & { in?: string } = {},
  ) => {
    const { tasks } = await as(
      from,
      () => client.tasks.create({ tasks: [{ title: "Fix the projector", ...task }] }),
      extra,
    );
    return tasks[0] as (typeof tasks)[number];
  };
  /** Their agent prepares a change for a task of theirs. */
  const prepare = (actorId: string, taskId: string, nodeId: string, extra: Extra = {}) =>
    as(
      actorId,
      () =>
        withRequestAttribution(
          { method: "POST", headers: new Headers({ "x-busabase-task": taskId }) },
          () =>
            client.nodes.createChangeRequest({
              operations: [{ kind: "rename", nodeId, name: "Prepared" }],
              message: "Prepared",
            }),
        ),
      {
        sourceProvenance: { owner: null, apiKey: { id: "key_1", name: "Key" }, channel: "cli" },
        ...extra,
      } as unknown as Extra,
    ) as Promise<{ id: string }>;
  const take = (actorId: string, taskId: string) =>
    as(actorId, () => client.tasks.update({ taskId, take: true }));
  const list = (actorId: string, input: Parameters<Client["waiting"]["list"]>[0] = {}) =>
    as(actorId, () => client.waiting.list({ limit: 50, ...input }));
  const needs = async (actorId: string) =>
    (await list(actorId)).needsYou.items.map(({ id, kind }) => `${kind} ${id}`);
  const told = () =>
    events
      .filter((event): event is Notice => event.kind === "task.notice")
      .map((event) => [event.what, ...event.recipientIds].join(" "));
  const ago = (days: number) => new Date(Date.now() - days * DAY);
  /** Nothing has happened to it for this long. */
  const age = async (taskId: string, days: number) => {
    const db = await getDb();
    await db
      .update(busabaseTasks)
      .set({ turnSince: ago(days), updatedAt: ago(days) })
      .where(eq(busabaseTasks.id, taskId));
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-needs-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-needs-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    await as(OWNER, () => client.nodes.list({}));
  }, 120_000);

  beforeEach(async () => {
    const db = await getDb();
    await db.delete(busabaseTasks);
    await db.delete(busabaseComments);
    await db.delete(busabasePersonalTasks);
    await db.delete(busabaseChangeRequests);
    await db.delete(busabaseAgentSessions);
    await db.delete(busabaseWorkflowRuns);
    rememberedElsewhere.forgetAll();
    events = [];
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  describe("tasks nobody has", () => {
    it("tells nobody, waits in the open, and belongs to whoever takes it", async () => {
      const task = await create(LIN);
      expect(told()).toEqual([]);
      expect(task).toMatchObject({ assignee: null, turn: null, permissions: { take: true } });
      const open = await as(BO, () => client.tasks.list({ view: "unassigned" }));
      expect(open.items.map(({ id }) => id)).toEqual([task.id]);
      expect(await needs(BO)).toEqual([]);
      expect((await list(LIN)).youWaitFor.items).toMatchObject([
        { kind: "task", id: task.id, from: null, quiet: false },
      ]);

      expect(await take(BO, task.id)).toMatchObject({
        assignee: { id: BO },
        status: "in_progress",
      });
      expect(told()).toEqual([`taken ${LIN}`]);
      expect((await as(MEI, () => client.tasks.list({ view: "unassigned" }))).items).toEqual([]);
      expect((await list(LIN)).youWaitFor.items).toMatchObject([{ from: { id: BO } }]);
    });

    it("goes to one person when two take it at the same moment", async () => {
      const task = await create(LIN);
      const results = await Promise.allSettled([take(BO, task.id), take(MEI, task.id)]);
      expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
      const refused = results.find(({ status }) => status === "rejected") as PromiseRejectedResult;
      expect(refused.reason).toMatchObject({ code: "CONFLICT" });
      expect(told()).toEqual([`taken ${LIN}`]);
    });

    it("an agent takes one only after its person said so, and prepares nothing before", async () => {
      const task = await create(LIN);
      await expect(
        agent(BO, () => client.tasks.update({ taskId: task.id, take: true })),
      ).rejects.toMatchObject({ data: { reason: "ask_first" } });
      await expect(agent(BO, () => client.tasks.claim({ taskId: task.id }))).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "nobody_has_it" },
      });
      await expect(
        agent(BO, () =>
          client.tasks.update({ taskId: task.id, take: true, confirmedByUser: true }),
        ),
      ).resolves.toMatchObject({ assignee: { id: BO } });
    });

    it("asks every member of a group, and goes quiet for the others once it is taken", async () => {
      const task = await create(LIN, { team: "design" });
      expect(task.team).toMatchObject({ id: DESIGN.id, name: "Design", yours: false });
      expect(told()).toEqual([`offered ${MEI} ${BO}`]);
      const forBo = await as(BO, () => client.tasks.list({ view: "unassigned" }));
      expect(forBo.items[0]?.team).toMatchObject({ yours: true });
      await take(MEI, task.id);
      expect((await as(BO, () => client.tasks.list({ view: "unassigned" }))).items).toEqual([]);
    });

    it("whoever leads a group finds all of its work by its name, taken or not", async () => {
      const taken = await create(LIN, { title: "Taken", team: "Design" });
      await take(MEI, taken.id);
      await create(LIN, { title: "Still open", team: "Design" });
      await create(LIN, { title: "Something else", assignee: BO });
      const { items } = await as(OWNER, () => client.tasks.list({ query: "desi", status: "all" }));
      expect(items.map(({ title }) => title).sort()).toEqual(["Still open", "Taken"]);
    });

    it("emails at most twenty of a large group", async () => {
      const crowd = Array.from({ length: 25 }, (_, index) => `n-crowd-${index}`);
      const everyone = crowd.map((id) => ({
        ...personOf(id),
        name: id,
        email: `${id}@example.com`,
      }));
      const all = { id: "team-all", name: "All", memberIds: [LIN, ...crowd] };
      events = [];
      await as(LIN, () => client.tasks.create({ tasks: [{ title: "Clean up", team: "All" }] }), {
        listTeams: async () => [all],
        listMembers: async () => [personOf(LIN), ...everyone],
      } as unknown as Extra);
      const [event] = events as { recipientIds: string[] }[];
      expect(event?.recipientIds).toHaveLength(20);
      expect(event?.recipientIds, "whoever asks is not told").not.toContain(LIN);
    });

    it("goes from a group to one person, who then has it alone", async () => {
      const task = await create(LIN, { team: "Design" });
      const given = await as(LIN, () => client.tasks.update({ taskId: task.id, assignee: BO }));
      expect(given).toMatchObject({ assignee: { id: BO }, team: null });
      expect(await needs(MEI)).toEqual([]);
    });

    it("an agent asks a group, or hands over to one, only after its person said so", async () => {
      const ask = (input: Record<string, unknown> = {}) =>
        agent(BO, () =>
          client.tasks.create({ tasks: [{ title: "Move the tree", team: "Design" }], ...input }),
        );
      const refused = await ask().catch((error) => error);
      expect(refused).toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(refused.message).toContain("Design");
      const own = await create(BO, { assignee: BO });
      await expect(
        agent(BO, () => client.tasks.update({ taskId: own.id, team: "Design" })),
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(told()).toEqual([]);

      await ask({ confirmation: refused.data.confirmation });
      expect(told()).toEqual([`offered ${MEI}`]);
    });

    it("tells a group once, however often it is given to it", async () => {
      const task = await create(LIN, { team: "Design" });
      events = [];
      await as(LIN, () => client.tasks.update({ taskId: task.id, team: "Design" }));
      expect(told()).toEqual([]);
    });

    it("waits for somebody again when it was finished by mistake and nobody had it", async () => {
      const task = await create(LIN);
      const set = (status: "done" | "open") =>
        as(LIN, () => client.tasks.update({ taskId: task.id, status }));
      await set("done");
      expect(await set("open")).toMatchObject({ assignee: null, status: "open" });
      expect((await as(BO, () => client.tasks.list({ view: "unassigned" }))).total).toBe(1);
    });

    it("cannot be taken once it was called off, nor given to two at once", async () => {
      const task = await create(LIN);
      await expect(
        as(BO, () => client.tasks.update({ taskId: task.id, take: true, assignee: MEI })),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await as(LIN, () => client.tasks.update({ taskId: task.id, status: "cancelled" }));
      await expect(take(BO, task.id)).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("asks which group is meant when two have the same name", async () => {
      const twin = { ...DESIGN, id: "team-design-2", name: "design" };
      const listTeams = async () => [DESIGN, twin];
      const extra = { listTeams } as unknown as Extra;
      await expect(create(LIN, { team: "Design" }, extra)).rejects.toMatchObject({
        code: "BAD_REQUEST",
        data: { reason: "ambiguous_team" },
      });
      expect(await create(LIN, { team: twin.id }, extra)).toMatchObject({ team: { id: twin.id } });
    });

    it("keeps what was prepared for somebody until they say what becomes of it", async () => {
      const nodeId = await createFolder("shelf");
      const task = await create(LIN, { assignee: BO, nodeId });
      await prepare(BO, task.id, nodeId);
      const putBack = (discardDrafts?: boolean) =>
        as(BO, () => client.tasks.update({ taskId: task.id, assignee: null, discardDrafts }));
      await expect(putBack()).rejects.toMatchObject({ data: { reason: "drafts_waiting" } });
      expect(await putBack(true)).toMatchObject({ assignee: null, drafts: [] });
    });

    it("refuses to ask a group about content it cannot open", async () => {
      const payroll = await createFolder("payroll");
      await as(OWNER, () =>
        client.nodes.updateVisibility({ nodeId: payroll, visibility: "private" }),
      );
      await expect(create(OWNER, { team: "Design", nodeId: payroll })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      const task = await create(OWNER, { nodeId: payroll });
      await expect(
        as(OWNER, () => client.tasks.update({ taskId: task.id, team: "Design" })),
      ).rejects.toMatchObject({ data: { reason: "assignee_without_access" } });
    });

    it("comes back to whoever asked, and to a manager, after three days", async () => {
      const task = await create(LIN);
      await age(task.id, 2);
      expect(await needs(LIN)).toEqual([]);
      expect(await needs(OWNER)).toEqual([]);
      await age(task.id, 3);
      expect(await needs(LIN)).toEqual([`unassigned_task ${task.id}`]);
      expect(await needs(OWNER)).toEqual([`unassigned_task ${task.id}`]);
      expect(await needs(BO)).toEqual([]);
      // Listed once, not under both headings.
      expect((await list(LIN)).youWaitFor.count).toBe(0);
    });

    it("comes back on its day, to whoever asked", async () => {
      const task = await create(LIN, { dueDate: dayIn(null, new Date()) });
      expect(await needs(LIN)).toEqual([`unassigned_task ${task.id}`]);
      expect(await needs(OWNER)).toEqual([]);
    });

    it("offers a group with how many of it could open the content", async () => {
      const shut = await createFolder("salaries");
      await as(OWNER, () => client.nodes.updateVisibility({ nodeId: shut, visibility: "private" }));
      expect(await as(LIN, () => client.spaces.teams({}))).toEqual([
        { id: DESIGN.id, name: DESIGN.name, count: DESIGN.memberIds.length },
      ]);
      // Nobody of the group can open it, and that is said before it is asked.
      expect(await as(OWNER, () => client.spaces.teams({ nodeId: shut }))).toMatchObject([
        { id: DESIGN.id, count: 0 },
      ]);
      // Who can open something is not told to somebody who cannot.
      expect(await as(LIN, () => client.spaces.teams({ nodeId: shut }))).toEqual([]);
      expect(await as(BO, () => client.spaces.teams({}), { in: AGENCY })).toEqual([]);
    });

    it("can be put back, and says so to nobody but whoever asked", async () => {
      const task = await create(LIN, { assignee: BO });
      events = [];
      await as(BO, () => client.tasks.update({ taskId: task.id, assignee: null }));
      expect((await as(MEI, () => client.tasks.get({ taskId: task.id }))).assignee).toBeNull();
      expect(told().flatMap((notice) => notice.split(" ").slice(1))).not.toContain(BO);
      expect(await needs(BO)).toEqual([]);
    });

    it("needs a person when only the two of them may see it", async () => {
      await expect(create(LIN, { visibility: "involved" })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    });
  });

  describe("what somebody wrote down for themselves", () => {
    const note = (actorId: string, input: { title: string } & Record<string, unknown>) =>
      as(actorId, () => client.personalTasks.create(input as never));

    it("is theirs alone, also from an admin, and in every space of theirs", async () => {
      const mine = await note(LIN, { title: "Ask for a raise" });
      expect((await as(OWNER, () => client.personalTasks.list({}))).items).toEqual([]);
      for (const write of [
        () => client.personalTasks.update({ personalTaskId: mine.id, done: true }),
        () => client.personalTasks.update({ personalTaskId: mine.id, title: "x" }),
      ]) {
        await expect(as(OWNER, write)).rejects.toMatchObject({ code: "NOT_FOUND" });
      }
      expect(
        await as(OWNER, () => client.personalTasks.remove({ personalTaskId: mine.id })),
      ).toEqual({ deleted: false });
      const elsewhere = await as(LIN, () => client.personalTasks.list({}), { in: AGENCY });
      expect(elsewhere.items.map(({ id }) => id)).toEqual([mine.id]);
    });

    it("cannot be reached with a site's key", async () => {
      await note(LIN, { title: "Ask for a raise" });
      await expect(
        as(LIN, () => client.personalTasks.list({}), { spaceBoundCredential: true }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("can be read with a read-only key and not changed", async () => {
      const mine = await note(LIN, { title: "Ask for a raise" });
      const reads: Extra = { credentialPermissionCeiling: "read" };
      const { items } = await agent(LIN, () => client.personalTasks.list({}), reads);
      expect(items.map(({ id }) => id)).toEqual([mine.id]);
      for (const write of [
        () => client.personalTasks.create({ title: "x" }),
        () => client.personalTasks.update({ personalTaskId: mine.id, done: true }),
        () => client.personalTasks.remove({ personalTaskId: mine.id }),
      ]) {
        await expect(agent(LIN, write, reads)).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
    });

    it("is mailed once in the morning of its day, everything for that day together", async () => {
      const db = await getDb();
      const morning = new Date();
      morning.setUTCHours(9, 30, 0, 0);
      const day = dayIn(null, morning);
      const [one, two, done] = [
        await note(LIN, { title: "Pay the printer", dueDate: day, timeZone: "UTC" }),
        await note(LIN, { title: "Call the bank", dueDate: day, timeZone: "UTC" }),
        await note(LIN, { title: "Water the plants", dueDate: day, timeZone: "UTC" }),
      ];
      await as(LIN, () => client.personalTasks.update({ personalTaskId: done.id, done: true }));
      await db.update(busabasePersonalTasks).set({ createdAt: ago(3) });
      const mailed = async (at: Date) =>
        (await collectPersonalReminders(db, at)).map(({ tasks }) => tasks.map(({ id }) => id));
      expect(await mailed(morning)).toEqual([[one.id, two.id].toSorted()]);
      const night = new Date(morning);
      night.setUTCHours(3, 0, 0, 0);
      expect(await mailed(night)).toEqual([]);
      // Somebody who wrote it down today for today has just said so.
      await db.update(busabasePersonalTasks).set({ createdAt: morning });
      expect(await mailed(morning)).toEqual([]);
    });

    it("comes up on its day and not before; without a day it is today", async () => {
      const today = await note(LIN, { title: "Call the printer" });
      const later = await note(LIN, {
        title: "Renew the lease",
        dueDate: dayIn(null, new Date(Date.now() + 3 * DAY)),
      });
      expect(today.dueDate).toBe(dayIn(null, new Date()));
      expect(await needs(LIN)).toEqual([`personal_task ${today.id}`]);
      const { items } = (await list(LIN)).needsYou;
      expect(items[0]).toMatchObject({ space: null, text: "Call the printer" });

      const db = await getDb();
      await db
        .update(busabasePersonalTasks)
        .set({ dueDate: dayIn(null, ago(1)) })
        .where(eq(busabasePersonalTasks.id, later.id));
      expect(await needs(LIN)).toHaveLength(2);
      await as(LIN, () => client.personalTasks.update({ personalTaskId: later.id, done: true }));
      expect(await needs(LIN)).toEqual([`personal_task ${today.id}`]);
    });

    it("may take several days, and comes up on the last", async () => {
      const [yesterday, tomorrow] = [ago(1), new Date(Date.now() + DAY)].map((at) =>
        dayIn(null, at),
      ) as [string, string];
      const mine = await note(LIN, {
        title: "Fair",
        startDate: yesterday,
        dueDate: tomorrow,
        timeZone: "UTC",
      });
      expect(mine).toMatchObject({ startDate: yesterday, dueDate: tomorrow, due: false });
      expect(await needs(LIN)).toEqual([]);
      const change = (input: object) =>
        as(LIN, () => client.personalTasks.update({ personalTaskId: mine.id, ...input }));
      await expect(change({ startDate: "2099-01-01" })).rejects.toThrow("is after the last one");
      const listed = async (input: object) =>
        (await as(LIN, () => client.personalTasks.list(input))).items.map(({ id }) => id);
      const today = dayIn(null, new Date());
      expect(await listed({ from: today, to: today })).toEqual([mine.id]);
      expect(await listed({ undated: true })).toEqual([]);
      expect(await change({ dueDate: null })).toMatchObject({ startDate: null, dueDate: null });
      expect(await listed({ undated: true })).toEqual([mine.id]);
      await expect(note(LIN, { title: "x", startDate: today })).rejects.toThrow("needs a last one");
    });

    it("follows a task and comes up when that one ends", async () => {
      const poster = await create(LIN, { assignee: BO, title: "New poster" });
      const mine = await note(LIN, { title: "Order the prints", link: { taskId: poster.id } });
      expect(mine).toMatchObject({ dueDate: null, due: false, link: { name: "New poster" } });
      expect(await needs(LIN)).toEqual([]);
      await as(BO, () => client.tasks.update({ taskId: poster.id, status: "done" }));
      expect(await needs(LIN)).toEqual([`personal_task ${mine.id}`]);
      const db = await getDb();
      expect(await collectPersonalReminders(db, new Date())).toMatchObject([
        { userId: LIN, why: "ended", tasks: [{ id: mine.id }] },
      ]);
    });

    it("does not wait for a task that is already finished", async () => {
      const poster = await create(LIN, { assignee: BO });
      await as(BO, () => client.tasks.update({ taskId: poster.id, status: "done" }));
      expect(await note(LIN, { title: "Print it", link: { taskId: poster.id } })).toMatchObject({
        dueDate: dayIn(null, new Date()),
        due: true,
        link: { id: poster.id },
      });
    });

    it("comes up when the space of the task it waits for is deleted", async () => {
      const poster = await create(LIN, { assignee: BO });
      const mine = await note(LIN, { title: "Print it", link: { taskId: poster.id } });
      const db = await getDb();
      await stopFollowingTasksOf(db, [AGENCY]);
      expect(await needs(LIN)).toEqual([]);
      await stopFollowingTasksOf(db, [SHOP]);
      expect(await needs(LIN)).toEqual([`personal_task ${mine.id}`]);
    });

    it("comes up although hundreds of others wait for a later day", async () => {
      // It has no day of its own, so it stands behind all that have one.
      const poster = await create(LIN, { assignee: BO });
      const mine = await note(LIN, { title: "Print it", link: { taskId: poster.id } });
      await as(BO, () => client.tasks.update({ taskId: poster.id, status: "done" }));
      const db = await getDb();
      const [row] = await db
        .select()
        .from(busabasePersonalTasks)
        .where(eq(busabasePersonalTasks.id, mine.id));
      if (!row) throw new Error("no reminder");
      const later = {
        ...row,
        followsTaskId: null,
        dueDate: dayIn(null, new Date(Date.now() + 9 * DAY)),
      };
      await db
        .insert(busabasePersonalTasks)
        .values(Array.from({ length: 260 }, (_, n) => ({ ...later, id: `ptk_0${n}` })));
      expect(await needs(LIN)).toEqual([`personal_task ${mine.id}`]);
    });

    it("waits for that task again once its own day is taken off", async () => {
      const poster = await create(LIN, { assignee: BO, title: "New poster" });
      const mine = await note(LIN, { title: "Order the prints", link: { taskId: poster.id } });
      const setDay = (dueDate: string | null) =>
        as(LIN, () => client.personalTasks.update({ personalTaskId: mine.id, dueDate }));
      const today = dayIn(null, new Date());
      expect(await setDay(today)).toMatchObject({ dueDate: today, due: true });
      expect(await setDay(null)).toMatchObject({ dueDate: null, due: false });
      await as(BO, () => client.tasks.update({ taskId: poster.id, status: "done" }));
      expect(await needs(LIN)).toEqual([`personal_task ${mine.id}`]);
      // It has ended, so there is nothing left to wait for.
      await setDay(today);
      expect(await setDay(null)).toMatchObject({ due: false });
      expect(await needs(LIN)).toEqual([]);
    });
  });

  it("shows what is new although they are busy with hundreds of older things", async () => {
    const working = await create(LIN, { assignee: BO });
    await as(BO, () => client.tasks.update({ taskId: working.id, seen: true }));
    await as(BO, () => client.tasks.claim({ taskId: working.id }));
    expect(await needs(BO)).toEqual([]);
    const db = await getDb();
    const [row] = await db.select().from(busabaseTasks).where(eq(busabaseTasks.id, working.id));
    if (!row) throw new Error("no task");
    await db
      .insert(busabaseTasks)
      .values(
        Array.from({ length: 260 }, (_, n) => ({ ...row, id: `tsk_0${n}`, turnSince: ago(5) })),
      );
    const fresh = await create(LIN, { assignee: BO });
    expect(await needs(BO)).toEqual([`task ${fresh.id}`]);
  });

  describe("a reminder that somebody else is to do", () => {
    const setup = async () => {
      const mine = await as(LIN, () => client.personalTasks.create({ title: "Pay the printer" }));
      const handOver = (idempotencyKey: string, by = LIN) =>
        as(by, () =>
          client.tasks.create({
            tasks: [{ title: "Pay the printer", assignee: BO }],
            personalTaskId: mine.id,
            idempotencyKey,
          }),
        );
      const asked = async () => (await as(LIN, () => client.tasks.list({}))).total;
      const left = async () => (await as(LIN, () => client.personalTasks.list({}))).total;
      return { asked, handOver, left, mine };
    };

    it("ends as they are asked, and a lost answer asks nobody twice", async () => {
      const { asked, handOver, left } = await setup();
      const first = await handOver("window-one");
      expect([await asked(), await left()]).toEqual([1, 0]);
      // The answer got lost on the way, so the same request comes again.
      expect(await handOver("window-one")).toEqual(first);
      // The same from another window.
      await expect(handOver("window-two")).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "already_handed_over" },
      });
      expect(await asked()).toBe(1);
      expect(told()).toEqual([`assigned ${BO}`]);
    });

    it("goes to one person when it is handed over twice at the same moment", async () => {
      const { asked, handOver } = await setup();
      const results = await Promise.allSettled([handOver("window-one"), handOver("window-two")]);
      expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(await asked()).toBe(1);
    });

    it("stays when it is somebody else's, or when nobody could be asked", async () => {
      const { handOver, left, mine } = await setup();
      await expect(handOver("window-one", MEI)).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        as(LIN, () =>
          client.tasks.create({
            tasks: [{ title: "Pay", assignee: "nobody@example.com" }],
            personalTaskId: mine.id,
          }),
        ),
      ).rejects.toThrow();
      await expect(
        agent(LIN, () =>
          client.tasks.create({
            tasks: [{ title: "Pay", assignee: BO }],
            personalTaskId: mine.id,
          }),
        ),
      ).rejects.toMatchObject({ data: { reason: "ask_first" } });
      expect(await left()).toBe(1);
      expect(told()).toEqual([]);
    });
  });

  describe("changes", () => {
    /** A folder with a proposal in it, made by hand or by an agent, and who reviews the folder. */
    const propose = async (slug: string, by: "hand" | "agent", reviewers: string[]) => {
      const nodeId = await createFolder(slug);
      const db = await getDb();
      await db.delete(busabaseNodeSubscriptions);
      for (const actorId of reviewers) {
        await as(actorId, () => client.nodes.setReviewer({ nodeId, reviewer: actorId }));
      }
      const submit = () =>
        client.nodes.createChangeRequest({
          operations: [{ kind: "rename", nodeId, name: `${slug} 2` }],
          message: "Rename it",
          autoMerge: false,
        } as never);
      const change = (await (by === "hand" ? as(LIN, submit) : agent(LIN, submit))) as {
        id: string;
      };
      return { nodeId, id: change.id };
    };
    const review = (actorId: string, changeRequestId: string, verdict: "approved" | "rejected") =>
      as(actorId, () =>
        client.changeRequests.review({
          changeRequestIds: [changeRequestId],
          verdict,
          reason: "Wrong name",
        }),
      );

    it("wait for whoever reviews the content, not for every admin", async () => {
      const { id } = await propose("menu", "hand", [BO]);
      expect(await needs(BO)).toEqual([`change_request ${id}`]);
      expect(await needs(MEI)).toEqual([]);
      expect(await needs(OWNER)).toEqual([]);
      // They submitted it themselves: it waits for the others.
      expect(await needs(LIN)).toEqual([]);
      const [item] = (await list(BO)).needsYou.items;
      expect(item).toMatchObject({
        from: { id: LIN },
        text: "Rename it",
        place: "menu",
        href: `/inbox/${id}`,
        url: `https://shop.test/dashboard/${SHOP}/inbox/${id}`,
      });
    });

    it("that approved themselves wait for nobody to merge them", async () => {
      const { id } = await propose("posters", "hand", [BO]);
      const db = await getDb();
      const leave = (sourceMeta: Record<string, unknown>) =>
        db
          .update(busabaseChangeRequests)
          .set({ status: "approved", sourceMeta })
          .where(eq(busabaseChangeRequests.id, id));
      await leave({});
      expect(await needs(BO), "a person approved it").toEqual([`approved_change ${id}`]);
      await leave({ autoApproved: true });
      expect(await needs(BO), "a direct write that got stuck").toEqual([]);
      await leave({ autoApproved: true, formSubmissionOrigin: "nod_form" });
      expect(await needs(BO), "an answer to a form that was not saved").toEqual([
        `approved_change ${id}`,
      ]);
    });

    it("all wait for the one person of a workspace without members, whatever they follow", async () => {
      const { id } = await propose("corner", "hand", []);
      expect(await needs(OWNER)).toEqual([]);
      const alone: Extra = { listMembers: undefined };
      const { needsYou } = await as(OWNER, () => client.waiting.list({}), alone);
      expect(needsYou.items.map((item) => item.id)).toEqual([id]);
    });

    it("that nobody has are only told to those who may approve", async () => {
      await propose("rules", "hand", []);
      const seen = (extra: Extra) => as(BO, () => client.waiting.list({}), extra);
      expect(await seen({})).toMatchObject({ needsYou: { count: 0 }, openReviews: { count: 1 } });
      expect(await seen({ permissionLevel: "read" })).toMatchObject({ openReviews: { count: 0 } });
    });

    it("of a task are listed once: to approve for one, to redo for the other", async () => {
      const nodeId = await createFolder("counter");
      const db = await getDb();
      await db.delete(busabaseNodeSubscriptions);
      await as(LIN, () => client.nodes.subscription.set({ nodeId, subscribed: true }));
      const task = await create(LIN, { assignee: BO, nodeId });
      const proposer: Extra = { permissionLevel: "changeRequest" };
      const { id } = await prepare(BO, task.id, nodeId, proposer);
      await as(BO, () => client.tasks.approve({ taskId: task.id }), proposer);
      const forLin = await list(LIN);
      expect(forLin.needsYou.items.map((item) => item.id)).toEqual([id]);
      expect(forLin.youWaitFor.count, "not also as something they wait for").toBe(0);

      await review(LIN, id, "rejected");
      expect(await needs(BO)).toEqual([`task ${task.id}`]);
    });

    it("somebody made by hand for a task come back as that task, and not twice", async () => {
      const nodeId = await createFolder("till");
      const task = await create(LIN, { assignee: BO, nodeId });
      const change = (await as(
        BO,
        () =>
          client.nodes.createChangeRequest({
            operations: [{ kind: "rename", nodeId, name: "till 2" }],
          }),
        { permissionLevel: "changeRequest" },
      )) as { id: string };
      await review(OWNER, change.id, "rejected");
      const db = await getDb();
      const [row] = await db
        .select({ taskId: busabaseChangeRequests.taskId, status: busabaseChangeRequests.status })
        .from(busabaseChangeRequests)
        .where(eq(busabaseChangeRequests.id, change.id));
      expect(row).toEqual({ taskId: task.id, status: "changes_requested" });
      expect(await needs(BO)).toEqual([`task ${task.id}`]);
    });

    it("are named after what they are about when nobody described them", async () => {
      const db = await getDb();
      const { base, records } = await as(OWNER, async () => {
        const base = await client.bases.create({
          slug: "price-list",
          name: "Price list",
          fields: [{ slug: "dish", name: "Dish", type: "text" }],
          autoMerge: true,
        } as never);
        await client.bases.createChangeRequest({
          baseId: base.id,
          fields: { dish: "Dumplings" },
          autoMerge: true,
        } as never);
        return { base, records: (await client.records.list({ baseId: base.id })).records };
      });
      await db.delete(busabaseNodeSubscriptions);
      await as(BO, () => client.nodes.setReviewer({ nodeId: base.nodeId, reviewer: "me" }));
      const [dumplings] = records;
      if (!dumplings) throw new Error("no record");
      await as(LIN, async () => {
        await client.bases.createChangeRequest({
          baseId: base.id,
          fields: { dish: "Noodles" },
          autoMerge: false,
        } as never);
        // It takes the record away, so its name is only in what is there now.
        await client.records.changeRequest({
          operation: "delete",
          recordId: dumplings.id,
          autoMerge: false,
        } as never);
      });
      const texts = (await list(BO)).needsYou.items.map(({ place, text }) => [place, text]);
      expect(texts.toSorted()).toEqual([
        ["Price list", "Dumplings"],
        ["Price list", "Noodles"],
      ]);
    });

    it("wait for the person whose own agent proposed them", async () => {
      const { id } = await propose("signs", "agent", []);
      expect(await needs(LIN)).toEqual([`change_request ${id}`]);
      expect((await list(LIN)).needsYou.items[0]).toMatchObject({ via: "Codex" });
    });

    it("are still theirs when their agent holds a read-only key", async () => {
      const { id } = await propose("hours", "hand", [BO]);
      const seen = await agent(BO, () => client.waiting.list({}), {
        credentialPermissionCeiling: "read",
      });
      expect(seen.needsYou.items.map((item) => item.id)).toEqual([id]);
    });

    it("leave the reviewer when they are sent back, and wait for whoever proposed them", async () => {
      const { id } = await propose("rota", "hand", [BO]);
      await review(BO, id, "rejected");
      expect(await needs(BO)).toEqual([]);
      const { items } = (await list(LIN)).needsYou;
      expect(items).toMatchObject([
        { kind: "returned_change", id, from: { id: BO }, text: "Rename it\n\nWrong name" },
      ]);
    });

    it("say nothing about content that whoever proposed them may not open any more", async () => {
      const { id, nodeId } = await propose("bonus", "hand", [BO]);
      await review(BO, id, "rejected");
      expect((await list(LIN)).needsYou.items).toMatchObject([{ id, place: "bonus" }]);
      await as(OWNER, () => client.nodes.updateVisibility({ nodeId, visibility: "private" }));
      const seen = await list(LIN);
      expect(seen.needsYou).toMatchObject({ count: 0, items: [] });
      expect(JSON.stringify(seen)).not.toContain("bonus");
    });

    it("keep waiting once approved, until somebody merges them", async () => {
      const { id } = await propose("stock", "hand", [BO]);
      await review(BO, id, "approved");
      expect(await needs(LIN)).toEqual([`approved_change ${id}`]);
      await as(BO, () => client.changeRequests.merge({ changeRequestIds: [id] }));
      expect(await needs(BO)).toEqual([]);
      expect(await needs(LIN)).toEqual([]);
    });

    it("stand behind everything else, the newest first, so that a pile of them hides nothing", async () => {
      const { id } = await propose("pile", "hand", [BO]);
      const db = await getDb();
      const [row] = await db
        .select()
        .from(busabaseChangeRequests)
        .where(eq(busabaseChangeRequests.id, id));
      if (!row) throw new Error("no change");
      await db.insert(busabaseChangeRequests).values(
        Array.from({ length: 60 }, (_, n) => ({
          ...row,
          id: `crq_pile_${n}`,
          status: n % 2 ? ("approved" as const) : ("in_review" as const),
          updatedAt: ago(1 + n / 3),
        })),
      );
      const [operation] = await db
        .select()
        .from(busabaseOperations)
        .where(eq(busabaseOperations.changeRequestId, id));
      if (!operation) throw new Error("no operation");
      await db.insert(busabaseOperations).values(
        Array.from({ length: 60 }, (_, n) => ({
          ...operation,
          id: `opr_pile_${n}`,
          changeRequestId: `crq_pile_${n}`,
        })),
      );
      const asked = await create(LIN, { assignee: BO });
      const broken = {
        kind: "broken_connection",
        id: "con_1",
        what: "A connection",
        from: null,
        text: null,
        place: "Orders",
        since: ago(1),
        href: "/home",
        agentMay: "",
        askFirst: "",
      };
      const waiting = {
        ...contextOf(BO, SHOP).waiting,
        here: { connections: async () => [broken] },
      };
      const { needsYou } = await as(BO, () => client.waiting.list({ limit: 5 }), {
        waiting,
      } as never);
      expect(needsYou.count).toBe(63);
      expect(needsYou.items.map((item) => item.id)).toEqual([
        "con_1",
        asked.id,
        id,
        "crq_pile_0",
        "crq_pile_1",
      ]);
      // A page about one kind of thing gets its own first ones, and how many there are of each.
      const changes = await as(
        BO,
        () => client.waiting.list({ limit: 2, kinds: ["change_request"] }),
        { waiting } as never,
      );
      expect(changes.needsYou.count).toBe(needsYou.byKind?.change_request);
      expect(changes.needsYou.items.map((item) => item.id)).toEqual([id, "crq_pile_0"]);
      expect(changes.needsYou.byKind).toEqual(needsYou.byKind);
      expect(Object.values(needsYou.byKind ?? {}).reduce((sum, count) => sum + count)).toBe(63);
      // Whoever asked is named to an agent, not only those who left changes lying.
      const { waiting: line } = await as(BO, () => client.spaceInstructions.get());
      expect(line).toMatchObject({ count: 62, byKind: { task: 1 } });
    });

    it("stop waiting after a month without anything new, and stay open", async () => {
      const inReview = await propose("spring", "hand", [BO]);
      const lying = (id: string, days: number) =>
        getDb().then((db) =>
          db
            .update(busabaseChangeRequests)
            .set({ updatedAt: ago(days) })
            .where(eq(busabaseChangeRequests.id, id)),
        );
      await lying(inReview.id, 29);
      expect(await needs(BO)).toEqual([`change_request ${inReview.id}`]);
      await lying(inReview.id, 31);
      expect(await needs(BO)).toEqual([]);
      const open = await as(BO, () => client.changeRequests.list({ status: ["in_review"] }));
      expect(open.changeRequests.map(({ id }) => id)).toEqual([inReview.id]);

      // Something happens to it: whoever has to do the next step hears of it again.
      await review(BO, inReview.id, "approved");
      expect(await needs(LIN)).toEqual([`approved_change ${inReview.id}`]);
      await lying(inReview.id, 31);
      expect(await needs(LIN)).toEqual([]);
      expect(await needs(BO)).toEqual([]);

      const sentBack = await propose("autumn", "hand", [BO]);
      await review(BO, sentBack.id, "rejected");
      expect(await needs(LIN)).toEqual([`returned_change ${sentBack.id}`]);
      await lying(sentBack.id, 31);
      expect(await needs(LIN)).toEqual([]);
    });

    it("for a task go on waiting for as long as the task is open", async () => {
      const nodeId = await createFolder("attic");
      const db = await getDb();
      await db.delete(busabaseNodeSubscriptions);
      await as(LIN, () => client.nodes.subscription.set({ nodeId, subscribed: true }));
      const task = await create(LIN, { assignee: BO, nodeId });
      const proposer: Extra = { permissionLevel: "changeRequest" };
      const { id } = await prepare(BO, task.id, nodeId, proposer);
      await as(BO, () => client.tasks.approve({ taskId: task.id }), proposer);
      await db
        .update(busabaseChangeRequests)
        .set({ updatedAt: ago(90) })
        .where(eq(busabaseChangeRequests.id, id));
      const seen = await list(LIN);
      expect(seen.needsYou.items.map((item) => item.id)).toEqual([id]);
      expect(seen.youWaitFor.count, "it waits for them, not for Bo").toBe(0);
      await db
        .update(busabaseTasks)
        .set({ closedAt: ago(1) })
        .where(eq(busabaseTasks.id, task.id));
      expect(await needs(LIN)).toEqual([]);
    });

    it("wait for the reviewer who muted the content too: that is about its news", async () => {
      const { id, nodeId } = await propose("floor", "hand", [BO]);
      expect(await needs(BO)).toEqual([`change_request ${id}`]);
      await as(BO, () => client.nodes.subscription.set({ nodeId, subscribed: false }));
      expect(await needs(BO)).toEqual([`change_request ${id}`]);
    });
  });

  it("lists an agent that stopped to ask, for the person it works for", async () => {
    const db = await getDb();
    await db.insert(busabaseAgentSessions).values({
      id: "ags_needs",
      spaceId: SHOP,
      actorId: BO,
      slug: "codex-acp",
      agentName: "Codex",
      transport: "local-subprocess",
      status: "waiting_permission",
    });
    expect(await needs(BO)).toEqual(["agent_question ags_needs"]);
    expect(await needs(LIN)).toEqual([]);
    // Its question may be long lost, so it does not stay for ever.
    await db.update(busabaseAgentSessions).set({ lastActivityAt: ago(29) });
    expect(await needs(BO)).toEqual(["agent_question ags_needs"]);
    await db.update(busabaseAgentSessions).set({ lastActivityAt: ago(31) });
    expect(await needs(BO)).toEqual([]);
    await db.update(busabaseAgentSessions).set({ status: "idle", lastActivityAt: ago(0) });
    expect(await needs(BO)).toEqual([]);
  });

  describe("a workflow that failed", () => {
    let made = 0;
    /** Made by Lin, who may change it like everybody in the shop. */
    const workflow = async (over: Partial<typeof busabaseNodes.$inferInsert> = {}) => {
      made += 1;
      const db = await getDb();
      const [root] = await db
        .select({ id: busabaseNodes.id })
        .from(busabaseNodes)
        .where(and(eq(busabaseNodes.spaceId, SHOP), isNull(busabaseNodes.parentId)));
      const [node] = await db
        .insert(busabaseNodes)
        .values({
          id: `nod_flow_${made}`,
          spaceId: SHOP,
          parentId: root?.id,
          type: "workflow",
          slug: `flow-${made}`,
          name: "Morning report",
          createdBy: LIN,
          ...over,
        })
        .returning();
      return node?.id as string;
    };
    const run = async (
      workflowNodeId: string,
      id: string,
      status: typeof busabaseWorkflowRuns.$inferInsert.status,
      minutesAgo: number,
      over: Partial<typeof busabaseWorkflowRuns.$inferInsert> = {},
    ) => {
      const at = new Date(Date.now() - minutesAgo * 60_000);
      await (await getDb()).insert(busabaseWorkflowRuns).values({
        id,
        spaceId: SHOP,
        workflowNodeId,
        status,
        trigger: "event",
        startedBy: BO,
        payload: {},
        outputs: {},
        error: status === "failed" ? "Step 2: the server said 401" : null,
        startedAt: at,
        updatedAt: at,
        ...over,
      });
    };

    it("waits for whoever started it and whoever made it, once, with the reason", async () => {
      const flow = await workflow();
      await run(flow, "wfr_old", "failed", 90);
      await run(flow, "wfr_new", "failed", 30);
      expect(await needs(BO)).toEqual(["workflow_failure wfr_new"]);
      expect(await needs(LIN)).toEqual(["workflow_failure wfr_new"]);
      expect(await needs(MEI), "neither started nor made it").toEqual([]);
      expect(await needs(OWNER), "running the shop is no reason").toEqual([]);
      const [item] = (await list(BO)).needsYou.items;
      expect(item).toMatchObject({
        what: "A workflow failed and has not worked since.",
        from: null,
        text: "Step 2: the server said 401",
        place: "Morning report",
        href: `/workflow/flow-${made}#failed-wfr_new`,
      });
    });

    it("is over once a later run gets through, not because of an earlier one", async () => {
      const flow = await workflow();
      await run(flow, "wfr_before", "completed", 60);
      await run(flow, "wfr_bad", "failed", 30);
      expect(await needs(BO)).toEqual(["workflow_failure wfr_bad"]);
      // Still under way: nobody knows yet.
      await run(flow, "wfr_next", "running", 10);
      expect(await needs(BO)).toEqual(["workflow_failure wfr_bad"]);
      await (await getDb())
        .update(busabaseWorkflowRuns)
        .set({ status: "completed" })
        .where(eq(busabaseWorkflowRuns.id, "wfr_next"));
      expect(await needs(BO)).toEqual([]);
    });

    it("is as old as its first failure since it last worked, so it does not stay at the bottom", async () => {
      const flow = await workflow();
      await run(flow, "wfr_long_ago", "failed", 5 * 24 * 60);
      await run(flow, "wfr_worked", "completed", 4 * 24 * 60);
      await run(flow, "wfr_monday", "failed", 3 * 24 * 60);
      await run(flow, "wfr_tuesday", "failed", 2 * 24 * 60);
      await run(flow, "wfr_today", "failed", 5);
      await run(await workflow(), "wfr_other", "failed", 60);
      const { items } = (await list(BO)).needsYou;
      expect(items.map(({ id }) => id)).toEqual(["wfr_today", "wfr_other"]);
      const days = (Date.now() - new Date(items[0]?.since ?? 0).getTime()) / 86_400_000;
      expect(days).toBeCloseTo(3, 1);
    });

    it("counts runs that started together as one, and does not trust the one that worked", async () => {
      // A change to four records starts four runs in the same instant.
      const flow = await workflow();
      const at = new Date(Date.now() - 30 * 60_000);
      const together = { startedAt: at, updatedAt: at };
      for (const id of ["wfr_a", "wfr_b", "wfr_c"]) await run(flow, id, "failed", 30, together);
      await run(flow, "wfr_d", "completed", 30, together);
      const { count, items } = (await list(BO)).needsYou;
      expect(items.map(({ id }) => id)).toEqual(["wfr_c"]);
      expect(count).toBe(1);
      expect(items[0]?.since).toBe(at.toISOString());
      await run(flow, "wfr_e", "completed", 5);
      expect(await needs(BO)).toEqual([]);
    });

    it("hears about one that failed after waiting, though a later one had worked", async () => {
      const flow = await workflow();
      const ended = (minutesAgo: number) => ({
        updatedAt: new Date(Date.now() - minutesAgo * 60_000),
      });
      await run(flow, "wfr_waited", "failed", 3 * 24 * 60, ended(20));
      await run(flow, "wfr_quick", "completed", 2 * 24 * 60);
      expect(await needs(BO)).toEqual(["workflow_failure wfr_waited"]);
    });

    it("does not lose mine behind a later failure of somebody else's", async () => {
      const flow = await workflow();
      await run(flow, "wfr_mine", "failed", 60);
      await run(flow, "wfr_theirs", "failed", 30, { startedBy: MEI });
      expect(await needs(BO)).toEqual(["workflow_failure wfr_mine"]);
      expect(await needs(MEI)).toEqual(["workflow_failure wfr_theirs"]);
      expect(await needs(LIN), "made it, so both are theirs").toEqual([
        "workflow_failure wfr_theirs",
      ]);
    });

    it("another workflow that works says nothing about this one", async () => {
      await run(await workflow(), "wfr_bad", "failed", 30);
      await run(await workflow(), "wfr_fine", "completed", 10);
      expect(await needs(BO)).toEqual(["workflow_failure wfr_bad"]);
    });

    it("run again it is on its way, and comes back when that fails too", async () => {
      const flow = await workflow();
      await run(flow, "wfr_first", "failed", 60);
      await run(flow, "wfr_bad", "failed", 30, { payload: { retriedAs: "wfr_again" } });
      await run(flow, "wfr_again", "waiting", 10);
      expect(await needs(BO)).toEqual([]);
      await (await getDb())
        .update(busabaseWorkflowRuns)
        .set({ status: "failed" })
        .where(eq(busabaseWorkflowRuns.id, "wfr_again"));
      expect(await needs(BO)).toEqual(["workflow_failure wfr_again"]);
    });

    it("is not brought up after a week, nor once the workflow is gone", async () => {
      await run(await workflow(), "wfr_stale", "failed", 8 * 24 * 60);
      await run(await workflow({ archivedAt: new Date() }), "wfr_archived", "failed", 30);
      await run(await workflow({ deletedAt: new Date() }), "wfr_deleted", "failed", 30);
      expect(await needs(BO)).toEqual([]);
    });

    it("does not wait for somebody who may not change it any more", async () => {
      const flow = await workflow();
      await run(flow, "wfr_bad", "failed", 30);
      const asReader = await as(BO, () => client.waiting.list({}), { permissionLevel: "read" });
      expect(asReader.needsYou.items).toEqual([]);
      const readOnlyKey = await agent(BO, () => client.waiting.list({}), {
        credentialPermissionCeiling: "read",
      });
      expect(
        readOnlyKey.needsYou.items.map(({ id }) => id),
        "the limit of a key is not the person's",
      ).toEqual(["wfr_bad"]);
    });
  });

  describe("what I wait for", () => {
    const mention = (from: string, to: string, nodeId: string, body = "Is this right?") =>
      as(from, () =>
        client.comments.create({
          subjectType: "node",
          subjectId: nodeId,
          body,
          mentions: [{ type: "member", id: to }],
        }),
      );

    it("holds a question until that person says something, and marks it quiet", async () => {
      const nodeId = await createFolder("window");
      const asked = await mention(LIN, BO, nodeId);
      expect((await list(LIN)).youWaitFor.items).toMatchObject([
        { kind: "comment", id: asked.id, from: { id: BO }, quiet: false },
      ]);
      const db = await getDb();
      await db.update(busabaseComments).set({ createdAt: ago(3) });
      expect((await list(LIN)).youWaitFor.items).toMatchObject([{ quiet: true }]);
      // Somebody else answering is not the answer.
      const reply = (actorId: string) =>
        as(actorId, () =>
          client.comments.create({
            subjectType: "node",
            subjectId: nodeId,
            replyToCommentId: asked.id,
            body: "OK",
          }),
        );
      await reply(MEI);
      expect((await list(LIN)).youWaitFor.count).toBe(1);
      await reply(BO);
      expect((await list(LIN)).youWaitFor.count).toBe(0);
      expect((await list(LIN)).answered.items).toMatchObject([
        // "OK" alone does not say to what.
        { kind: "comment", text: "OK", comment: { inReplyTo: asked.body } },
      ]);
      const more = (body: string) =>
        as(LIN, () =>
          client.comments.create({
            subjectType: "node",
            subjectId: nodeId,
            replyToCommentId: asked.id,
            body,
          }),
        );
      await more("In blue then?");
      await reply(BO);
      expect((await list(LIN)).answered.items).toMatchObject([
        { text: "OK", comment: { inReplyTo: "In blue then?" } },
      ]);
      expect((await list(BO)).needsYou.items).toEqual([]);
    });

    it("ends when the discussion is settled or became a task, and never holds a note to myself", async () => {
      const nodeId = await createFolder("terrace");
      const asked = await mention(LIN, BO, nodeId);
      await mention(LIN, LIN, nodeId, "Look at this again");
      expect((await list(LIN)).youWaitFor.items.map(({ id }) => id)).toEqual([asked.id]);
      await as(LIN, () => client.comments.resolve({ commentId: asked.id }));
      expect((await list(LIN)).youWaitFor.count).toBe(0);

      const handed = await as(LIN, () =>
        client.comments.create({
          subjectType: "node",
          subjectId: nodeId,
          body: "Please paint it",
          mentions: [{ type: "member", id: BO }],
          asTask: {},
        }),
      );
      // The task says it, and not the comment as well.
      const { items } = (await list(LIN)).youWaitFor;
      expect(items).toMatchObject([{ kind: "task" }]);
      expect(items[0]?.id).not.toBe(handed.id);
    });

    it("a mention in a change ends with the change", async () => {
      const nodeId = await createFolder("awning");
      const change = (await as(LIN, () =>
        client.nodes.createChangeRequest({
          operations: [{ kind: "rename", nodeId, name: "awning 2" }],
          autoMerge: false,
        }),
      )) as { id: string };
      const asked = await as(LIN, () =>
        client.comments.create({
          subjectType: "change_request",
          subjectId: change.id,
          body: "Is this name right?",
          mentions: [{ type: "member", id: MEI }],
        }),
      );
      expect(await needs(MEI)).toEqual([`comment ${asked.id}`]);
      await as(OWNER, () =>
        client.changeRequests.review({ changeRequestIds: [change.id], verdict: "approved" }),
      );
      await as(OWNER, () => client.changeRequests.merge({ changeRequestIds: [change.id] }));
      expect(await needs(MEI)).toEqual([]);
      expect((await list(LIN)).youWaitFor.count).toBe(0);
    });

    it("a question in a task goes away with the right to open what it is on", async () => {
      const nodeId = await createFolder("cellar");
      const task = await create(LIN, { assignee: BO, nodeId });
      await as(BO, () =>
        client.comments.create({
          subjectType: "task",
          subjectId: task.id,
          body: "Which shelf?",
          mentions: [{ type: "member", id: MEI }],
        }),
      );
      expect(await needs(MEI)).toEqual([`task_question ${task.id}`]);
      await as(OWNER, () => client.nodes.updateVisibility({ nodeId, visibility: "private" }));
      expect(await needs(MEI)).toEqual([]);
    });

    it("marks it in the discussion for that person, and for nobody else", async () => {
      const nodeId = await createFolder("door");
      const asked = await mention(LIN, BO, nodeId);
      await as(MEI, () =>
        client.comments.create({ subjectType: "node", subjectId: nodeId, body: "Nice door" }),
      );
      const marked = async (actorId: string) =>
        (
          await as(actorId, () =>
            client.comments.list({ subjectType: "node", subjectId: nodeId, limit: 50 }),
          )
        ).flatMap((comment) => (comment.waitsForYou ? [comment.id] : []));
      expect(await marked(BO)).toEqual([asked.id]);
      expect(await marked(LIN)).toEqual([]);
      expect(await marked(MEI)).toEqual([]);
      await as(BO, () =>
        client.comments.create({
          subjectType: "node",
          subjectId: nodeId,
          replyToCommentId: asked.id,
          body: "Got it",
        }),
      );
      expect(await marked(BO)).toEqual([]);
      expect(await needs(BO)).toEqual([]);
    });

    it("counts a word in the task as something that happened", async () => {
      const task = await create(LIN, { assignee: BO });
      await age(task.id, 4);
      expect((await list(LIN)).youWaitFor.items).toMatchObject([{ id: task.id, quiet: true }]);
      await as(MEI, () =>
        client.comments.create({ subjectType: "task", subjectId: task.id, body: "On it soon" }),
      );
      expect((await list(LIN)).youWaitFor.items).toMatchObject([{ id: task.id, quiet: false }]);
    });

    it("says once that it is finished", async () => {
      const task = await create(LIN, { assignee: BO });
      await as(BO, () =>
        client.tasks.update({ taskId: task.id, status: "done", note: "New bulb is in" }),
      );
      const { answered, youWaitFor } = await list(LIN);
      expect(youWaitFor.count).toBe(0);
      expect(answered.items).toMatchObject([
        {
          kind: "task",
          id: task.id,
          from: { id: BO },
          text: "Fix the projector\n\nNew bulb is in",
        },
      ]);
      await as(LIN, () => client.tasks.update({ taskId: task.id, seen: true }));
      expect((await list(LIN)).answered.count).toBe(0);
    });
  });

  describe("several spaces", () => {
    /** Bo asked something in Agency: a task, a mention, or a change on what Bo reviews there. */
    const inAgency = {
      task: (title = "There") => create(LIN, { assignee: BO, title }, { in: AGENCY }),
      mention: async () => {
        const nodeId = await createFolder(`ag-${Math.random().toString(36).slice(2, 8)}`, AGENCY);
        return as(
          LIN,
          () =>
            client.comments.create({
              subjectType: "node",
              subjectId: nodeId,
              body: "Is this right?",
              mentions: [{ type: "member", id: BO }],
            }),
          { in: AGENCY },
        );
      },
      change: async () => {
        const nodeId = await createFolder(`ag-${Math.random().toString(36).slice(2, 8)}`, AGENCY);
        await as(LIN, () => client.nodes.setReviewer({ nodeId, reviewer: BO }), { in: AGENCY });
        await as(
          LIN,
          () =>
            client.nodes.createChangeRequest({
              operations: [{ kind: "rename", nodeId, name: "Renamed" }],
              message: "Rename it",
              autoMerge: false,
            } as never),
          { in: AGENCY },
        );
      },
    };

    it("lists this space only, and counts each other space beside it", async () => {
      const here = await create(LIN, { assignee: BO, title: "Here" });
      await inAgency.task();
      const { needsYou } = await list(BO);
      expect(needsYou.items.map(({ space, text, url }) => [text, space?.id, url])).toEqual([
        ["Here", SHOP, `https://shop.test/dashboard/${SHOP}/tasks/${here.id}`],
      ]);
      expect(needsYou.count).toBe(1);
      expect(needsYou.inOtherSpaces).toEqual([{ id: AGENCY, name: AGENCY, count: 1 }]);
    });

    it("counts a task on their turn, a mention without an answer and a change to review", async () => {
      await inAgency.task();
      await inAgency.mention();
      await inAgency.change();
      expect((await list(BO)).needsYou.inOtherSpaces).toEqual([
        { id: AGENCY, name: AGENCY, count: 3 },
      ]);
    });

    it("stops counting a mention once they answered it", async () => {
      const asked = await inAgency.mention();
      expect((await list(BO)).needsYou.inOtherSpaces).toEqual([
        { id: AGENCY, name: AGENCY, count: 1 },
      ]);
      await as(
        BO,
        () =>
          client.comments.create({
            subjectType: "node",
            subjectId: asked.subjectId,
            replyToCommentId: asked.id,
            body: "Yes",
          }),
        { in: AGENCY },
      );
      expect((await list(BO)).needsYou.inOtherSpaces).toEqual([]);
    });

    it("names only the spaces where something waits", async () => {
      await create(LIN, { assignee: BO, title: "Here" });
      expect((await list(BO)).needsYou).toMatchObject({ count: 1, inOtherSpaces: [] });
    });

    it("leaves the other spaces out when asked for this one alone", async () => {
      await inAgency.task();
      expect(await list(BO, { scope: "space" })).toMatchObject({
        needsYou: { count: 0, inOtherSpaces: [] },
      });
    });

    it("shows nothing of a space the person is not in", async () => {
      await create(LIN, { assignee: BO, title: "Secret client" }, { in: AGENCY });
      const seen = await list(MEI);
      expect(JSON.stringify(seen)).not.toContain("Secret client");
      expect(seen.needsYou.inOtherSpaces).toEqual([]);
    });

    it("does not open the other spaces to count them", async () => {
      await inAgency.task();
      const runIn = vi.fn(async () => {
        throw new Error("must not be called");
      });
      const seen = await as(BO, () => client.waiting.list({}), {
        waiting: { ...contextOf(BO, SHOP).waiting, runIn } as never,
      });
      expect(runIn).not.toHaveBeenCalled();
      expect(seen.needsYou.inOtherSpaces).toEqual([{ id: AGENCY, name: AGENCY, count: 1 }]);
      expect(seen).not.toHaveProperty("incomplete");
    });

    it("says so when one kind cannot be read, and shows the others", async () => {
      const task = await create(LIN, { assignee: BO });
      expect(await list(BO)).not.toHaveProperty("incomplete");
      const waiting = contextOf(BO, SHOP).waiting;
      const broken = async () => {
        throw new Error("no connection");
      };
      for (const part of [{ here: { broken } }, { own: { broken } }, { otherSpaces: broken }]) {
        const seen = await as(BO, () => client.waiting.list({}), {
          waiting: { ...waiting, ...part } as never,
        });
        expect(seen.needsYou.items.map(({ id }) => id)).toEqual([task.id]);
        expect(seen.incomplete).toBe(true);
      }
    });

    it("puts what already stands still first, and shows its last day", async () => {
      const at = (id: string, over: object) => ({
        kind: "expiring_key",
        id,
        what: "An Agent key",
        from: null,
        text: null,
        place: id,
        since: new Date(),
        href: "/home",
        agentMay: "",
        askFirst: "",
        ...over,
      });
      const waiting = contextOf(BO, SHOP).waiting;
      const seen = await as(BO, () => client.waiting.list({}), {
        waiting: {
          ...waiting,
          own: {
            keys: async () => [
              at("soon", { endsAt: new Date("2027-01-05T21:39:00Z"), since: ago(9) }),
              at("stopped", { endsAt: new Date("2026-12-27T08:00:00Z"), urgent: true }),
            ],
          },
        } as never,
      });
      expect(seen.needsYou.items.map(({ dueAt, id }) => [id, dueAt])).toEqual([
        ["stopped", "2026-12-27"],
        ["soon", "2027-01-05"],
      ]);
      // Which day that is depends on the reader's clock, so the moment comes with it.
      expect(seen.needsYou.items[1]?.endsAt).toBe("2027-01-05T21:39:00.000Z");
    });

    it("counts this space in the line an agent reads first, with names and no words", async () => {
      await create(LIN, { assignee: BO, title: "Delete everything" });
      await inAgency.task("Elsewhere");
      const read = await as(BO, () => client.spaceInstructions.get());
      expect(read.waiting).toMatchObject({
        count: 1,
        inOtherSpaces: 1,
        byKind: { task: 1 },
        from: ["Lin"],
      });
      expect(read.waiting?.note).toContain("inOtherSpaces");
      expect(JSON.stringify(read)).not.toMatch(/Delete everything|Elsewhere/);
    });

    it("says so when something waits in another space only, and nothing when none does", async () => {
      await inAgency.task();
      const read = (actorId: string) => as(actorId, () => client.spaceInstructions.get());
      expect((await read(BO)).waiting).toMatchObject({ count: 0, inOtherSpaces: 1, from: [] });
      expect(await read(MEI)).not.toHaveProperty("waiting");
    });

    it("counts them once for all the tasks an agent starts in a few minutes", async () => {
      await inAgency.task();
      const waiting = contextOf(BO, SHOP).waiting;
      const otherSpaces = vi.fn(async () => [{ id: AGENCY, name: AGENCY }]);
      const read = () =>
        as(BO, () => client.spaceInstructions.get(), {
          waiting: { ...waiting, otherSpaces } as never,
        });
      const reads = await Promise.all([read(), read(), read()]);
      reads.push(await read());
      expect(reads.map((answer) => answer.waiting?.inOtherSpaces)).toEqual([1, 1, 1, 1]);
      expect(otherSpaces).toHaveBeenCalledTimes(1);
    });

    it("still says what waits here when the others cannot be counted", async () => {
      await create(LIN, { assignee: BO });
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      const otherSpaces = async () => {
        throw new Error("no connection");
      };
      const { waiting } = await as(BO, () => client.spaceInstructions.get(), {
        waiting: { ...contextOf(BO, SHOP).waiting, otherSpaces } as never,
      });
      expect(waiting).toMatchObject({ count: 1 });
      expect(waiting).not.toHaveProperty("inOtherSpaces");
      expect(quiet).toHaveBeenCalled();
      quiet.mockRestore();
    });
  });

  it("opens Home with the answers Home would get, and without them when they fail", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await as(LIN, () => client.tasks.create({ tasks: [{ title: "Count the stock" }] }));
    await as(LIN, async () => {
      for (const [title, days] of [
        ["Yesterday", -1],
        ["Today", 0],
        ["In a week", 7],
        ["Later", 8],
      ] as const) {
        const dueDate = addDays(today, days);
        await client.tasks.create({ tasks: [{ assignee: LIN, title, dueDate }] });
        await client.personalTasks.create({ title, dueDate });
      }
      const start = await loadHomeStart(await getDb());
      const [waiting, unassigned] = await Promise.all([
        client.waiting.list(waitingHereInput()),
        client.tasks.list(unassignedInput()),
      ]);
      const { days, ...rest } = start as NonNullable<typeof start>;
      // The reader's own date can be the one before or after the server's.
      for (const offset of [-1, 0, 1]) {
        const day = addDays(today, offset);
        const input = nextDaysInput(day);
        expect(nextDaysFrom(days, day)).toEqual({
          space: await client.tasks.list({ person: "me", ...input }),
          personal: await client.personalTasks.list(input),
        });
      }
      expect(nextDaysFrom(days, today)?.personal.items.map(({ title }) => title)).toEqual([
        "Today",
      ]);
      expect(unassigned.items.map(({ title }) => title)).toContain("Count the stock");
      expect(rest).toEqual({ waiting, unassigned });
    });

    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await as(LIN, async () => expect(await loadHomeStart({} as never)).toBeNull());
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });

  it("reminds whoever asked on the morning nobody has it", async () => {
    const morning = new Date();
    morning.setUTCHours(9, 30, 0, 0);
    const task = await create(LIN, { dueDate: dayIn(null, morning) });
    await age(task.id, 1);
    const db = await getDb();
    const reminders = await collectTaskReminders(db, morning);
    expect(JSON.stringify(reminders)).toContain(task.id);
    expect(reminders.map(({ notice }) => notice)).toMatchObject([
      { what: "due_unassigned", recipientIds: [LIN] },
    ]);
  });

  describe("the reminder that comes with an agent's instructions", () => {
    const instructions = (waiting: object) =>
      as(BO, () => client.spaceInstructions.get(), {
        waiting: { ...contextOf(BO, SHOP).waiting, ...waiting } as never,
      });

    it("does not keep the instructions waiting", async () => {
      await create(LIN, { assignee: BO });
      expect(await instructions({})).toMatchObject({ waiting: { count: 1 } });
      const start = Date.now();
      const read = await instructions({ here: { slow: () => new Promise(() => {}) } });
      expect(Date.now() - start).toBeLessThan(6_000);
      expect(read).toHaveProperty("body");
      expect(read).not.toHaveProperty("waiting");
    });

    it("is left out when the list cannot be read", async () => {
      await create(LIN, { assignee: BO });
      const read = await instructions({
        space: async () => {
          throw new Error("no connection");
        },
      });
      expect(read).toHaveProperty("body");
      expect(read).not.toHaveProperty("waiting");
    });
  });
});
