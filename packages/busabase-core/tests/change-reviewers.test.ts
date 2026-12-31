import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type BusabaseContext,
  type BusabaseNotificationEvent,
  type BusabaseTeam,
  runWithBusabaseContext,
} from "../src/context";
import { getDb } from "../src/db";
import { busabaseChangeRequests, busabaseComments, busabaseNodes } from "../src/db/schema";
import { busabaseAgentSessions } from "../src/domains/agents/schema/agent-sessions";
import { busabasePersonalTasks } from "../src/domains/personal-tasks/schema/personal-tasks";
import { busabaseTasks } from "../src/domains/tasks/schema/tasks";
import { busabaseWorkflowRuns } from "../src/domains/workflow/schema/workflow-runs";
import { withRequestAttribution } from "../src/logic/request-attribution";
import { busabaseRouter } from "../src/router";

/** As on a GitHub pull request: a change waits for its reviewer, not for everybody who could. */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type Extra = Partial<BusabaseContext>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SHOP = "needs-shop";
const AGENCY = "needs-agency";
const OWNER = "n-owner";
const LIN = "n-lin";
const MEI = "n-mei";
const BO = "n-bo";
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

describe("who reviews a change", () => {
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
  const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000);
  const propose = (actorId: string, nodeId: string, through: typeof as | typeof agent = agent) =>
    through(actorId, () =>
      client.nodes.createChangeRequest({
        operations: [{ kind: "rename", nodeId, name: `New ${Math.random()}` }],
        autoMerge: false,
      }),
    ) as Promise<{ id: string }>;
  const list = (actorId: string) => as(actorId, () => client.waiting.list({ limit: 50 }));
  const needs = async (actorId: string) =>
    (await list(actorId)).needsYou.items.map(({ id, kind }) => `${kind} ${id}`);
  const open = async (actorId: string) => (await list(actorId)).openReviews?.count;
  const ask = (actorId: string, changeRequestId: string, who: object) =>
    as(actorId, () => client.changeRequests.setReviewer({ changeRequestId, ...who }));
  const setDefault = (nodeId: string, who: object) =>
    as(OWNER, () => client.nodes.setReviewer({ nodeId, ...who }));
  const mailed = () =>
    events.flatMap((event) =>
      event.kind === "change_request.pending_review" ? [event.reviewerIds ?? null] : [],
    );
  const follow = (actorId: string, nodeId: string) =>
    as(actorId, () => client.nodes.subscription.set({ nodeId, subscribed: true }));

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
    events = [];
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  it("a pile on one page is nobody's inbox but the proposer's, and one line there", async () => {
    const page = await createFolder("pile");
    for (const person of [LIN, MEI, BO]) await follow(person, page);
    for (let index = 0; index < 12; index += 1) await propose(LIN, page);

    const mine = (await list(LIN)).needsYou;
    expect(mine.count).toBe(1);
    expect(mine.items[0]).toMatchObject({ kind: "agent_changes", amount: 12, via: "Codex" });
    expect(await needs(MEI)).toEqual([]);
    expect(await needs(OWNER)).toEqual([]);
    expect(await open(MEI)).toBe(0);

    // Left lying for days, it is a number for whoever may approve them.
    const db = await getDb();
    await db.update(busabaseChangeRequests).set({ updatedAt: ago(4) });
    expect(await open(MEI)).toBe(12);
    expect(await needs(MEI)).toEqual([]);
  });

  it("the number on a line is the list behind it, whoever reads it", async () => {
    const page = await createFolder("behind-line");
    const theirs = [];
    for (let index = 0; index < 4; index += 1) theirs.push((await propose(MEI, page)).id);
    const byHand = (await propose(LIN, page, as)).id;
    const [first = "", ...rest] = theirs;
    await as(OWNER, () =>
      client.changeRequests.review({ changeRequestIds: [first], verdict: "approved" }),
    );
    const listed = async (actorId: string, waitingId: string) => {
      const [paged, numbered, inbox] = await as(actorId, () =>
        Promise.all([
          client.changeRequests.list({ waitingId }),
          client.changeRequests.listPage({ waitingId }),
          client.changeRequests.inboxSnapshot({ waitingId, pageSize: 1 }),
        ]),
      );
      const ids = paged.changeRequests.map(({ id }) => id).sort();
      expect(numbered.changeRequests.map(({ id }) => id).sort()).toEqual(ids);
      expect([numbered.total, inbox.total]).toEqual([ids.length, ids.length]);
      return ids;
    };

    const [line] = (await list(MEI)).needsYou.items;
    expect(line).toMatchObject({ kind: "agent_changes", amount: 4 });
    expect(await listed(MEI, line?.id ?? "")).toEqual([...theirs].sort());
    // Somebody else's line is theirs alone; what nobody has is for whoever may approve it.
    expect(await listed(BO, line?.id ?? "")).toEqual([]);
    for (const person of [MEI, BO, OWNER]) {
      expect(await listed(person, "unassigned"), person).toEqual([byHand]);
    }
    expect(await listed(LIN, "unassigned")).toEqual([]);

    // Fewer than make a line are still behind the link that was opened.
    await as(MEI, () => client.changeRequests.merge({ changeRequestIds: [first] }));
    await as(MEI, () =>
      client.changeRequests.close({ changeRequestId: rest[0] ?? "", reason: "No" }),
    );
    expect(await listed(MEI, line?.id ?? "")).toEqual(rest.slice(1).sort());
  });

  it("two agents of one person are two lines, each with its own changes", async () => {
    const page = await createFolder("two-agents");
    const viaCursor: typeof agent = (actorId, fn) =>
      agent(actorId, fn, {
        sourceProvenance: {
          owner: null,
          apiKey: { id: "key_2", name: "Cursor key" },
          channel: "cli",
          agent: { id: "cursor", name: "Cursor" },
        },
      } as unknown as Extra);
    for (let index = 0; index < 3; index += 1) await propose(MEI, page);
    for (let index = 0; index < 4; index += 1) await propose(MEI, page, viaCursor);
    const lines = (await list(MEI)).needsYou.items;
    expect(lines.map(({ amount, via }) => [via, amount]).sort()).toEqual([
      ["Codex", 3],
      ["Cursor", 4],
    ]);
    for (const { amount, id } of lines) {
      const behind = await as(MEI, () => client.changeRequests.listPage({ waitingId: id }));
      expect(behind.total).toBe(amount);
    }
  });

  it("what somebody changed by hand waits for nobody until one is asked", async () => {
    const page = await createFolder("by-hand");
    const { id } = await propose(LIN, page, as);
    expect([await needs(LIN), await needs(MEI), await open(MEI), await open(LIN)]).toEqual([
      [],
      [],
      1,
      0,
    ]);

    events = [];
    const asked = await ask(LIN, id, { reviewer: "Mei" });
    expect(asked).toMatchObject({ by: "asked", person: { id: MEI }, canTake: true });
    expect(await needs(MEI)).toEqual([`change_request ${id}`]);
    expect([await needs(BO), await open(BO)]).toEqual([[], 0]);
    expect(mailed()).toEqual([[MEI]]);

    expect(await ask(LIN, id, { reviewer: "none" })).toMatchObject({ by: null, person: null });
    expect([await needs(MEI), await open(BO)]).toEqual([[], 1]);
    expect(mailed(), "nobody hears that they were not asked").toHaveLength(1);
  });

  it("a group has it until the first of them takes it", async () => {
    const page = await createFolder("for-group");
    const { id } = await propose(LIN, page);
    await ask(LIN, id, { team: "Design" });
    expect(mailed().at(-1)).toEqual([MEI, BO]);
    expect([await needs(MEI), await needs(BO)]).toEqual([
      [`change_request ${id}`],
      [`change_request ${id}`],
    ]);

    await ask(BO, id, { take: true });
    expect([await needs(MEI), await needs(BO)]).toEqual([[], [`change_request ${id}`]]);
  });

  it("the default of a folder covers what is in it, open changes too, and the nearest wins", async () => {
    const folder = await createFolder("shop-files");
    const { id: before } = await propose(LIN, folder);
    await setDefault(folder, { reviewer: MEI });
    expect(await needs(MEI)).toEqual([`change_request ${before}`]);
    expect(await needs(LIN)).toEqual([]);

    const inside = await createFolder("inside");
    const db = await getDb();
    await db.update(busabaseNodes).set({ parentId: folder }).where(eq(busabaseNodes.id, inside));
    events = [];
    const { id } = await propose(LIN, inside);
    expect(mailed()).toEqual([[MEI]]);
    expect(
      await as(LIN, () => client.changeRequests.getReviewer({ changeRequestId: id })),
    ).toMatchObject({ by: "default", from: { id: folder }, person: { id: MEI } });
    await setDefault(inside, { reviewer: BO });
    expect(await needs(BO)).toEqual([`change_request ${id}`]);
    expect(await needs(MEI)).toEqual([`change_request ${before}`]);

    await setDefault(inside, { reviewer: null });
    expect((await needs(MEI)).length).toBe(2);
  });

  it("a pile that falls to somebody by a default is one line for them too", async () => {
    const page = await createFolder("pile-default");
    await setDefault(page, { team: "Design" });
    for (let index = 0; index < 4; index += 1) await propose(LIN, page);
    for (const person of [MEI, BO]) {
      const { count, items } = (await list(person)).needsYou;
      expect(count).toBe(1);
      expect(items[0]).toMatchObject({ kind: "agent_changes", amount: 4, from: { id: LIN } });
    }
    expect(await needs(LIN)).toEqual([]);
  });

  it("nobody is asked about what they changed by hand themselves", async () => {
    const page = await createFolder("own-default");
    await setDefault(page, { reviewer: MEI });
    await propose(MEI, page, as);
    expect([await needs(MEI), await open(BO)]).toEqual([[], 1]);
  });

  it("being asked gives no access, and only who may decide can ask", async () => {
    const page = await createFolder("rights");
    const { id } = await propose(LIN, page, as);
    const reading = { permissionLevel: "read" } as unknown as Extra;
    await expect(
      as(BO, () => client.changeRequests.setReviewer({ changeRequestId: id, take: true }), reading),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(BO, () => client.nodes.setReviewer({ nodeId: page, reviewer: "me" }), reading),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await ask(LIN, id, { reviewer: BO });
    const [result] = (
      await as(
        BO,
        () => client.changeRequests.review({ changeRequestIds: [id], verdict: "approved" }),
        reading,
      )
    ).results;
    expect(result?.ok).toBe(false);
  });

  it("no longer tells somebody about a change on a page that was closed to them", async () => {
    const page = await createFolder("closed-to-them");
    const other = await createFolder("still-open");
    const { id } = await propose(LIN, page, as);
    const { id: seen } = await propose(LIN, other, as);
    for (const changeRequestId of [id, seen]) await ask(LIN, changeRequestId, { reviewer: BO });
    expect((await needs(BO)).sort()).toEqual(
      [id, seen].map((each) => `change_request ${each}`).sort(),
    );

    await as(OWNER, () => client.nodes.updateVisibility({ nodeId: page, visibility: "private" }));
    const { needsYou } = await list(BO);
    expect(needsYou.items.map((item) => item.id)).toEqual([seen]);
    expect(needsYou.count).toBe(1);
    // Asked to say what they think, somebody who can only read still hears of it.
    const reading = { permissionLevel: "read" } as unknown as Extra;
    const readOnly = await as(BO, () => client.waiting.list({ limit: 50 }), reading);
    expect(readOnly.needsYou.items.map((item) => item.id)).toEqual([seen]);
  });

  it("a change made for a task is for whoever asked for the task", async () => {
    const page = await createFolder("asked-for");
    const { tasks } = await as(MEI, () =>
      client.tasks.create({ tasks: [{ title: "New menu", assignee: LIN, nodeId: page }] }),
    );
    const { id } = await propose(LIN, page);
    const db = await getDb();
    await db
      .update(busabaseChangeRequests)
      .set({ taskId: tasks[0]?.id, heldFor: null })
      .where(eq(busabaseChangeRequests.id, id));
    expect(await needs(MEI)).toEqual([`change_request ${id}`]);
    expect((await needs(LIN)).filter((item) => item.startsWith("change"))).toEqual([]);
  });

  it("somebody who left is not waited for", async () => {
    const page = await createFolder("left");
    const { id } = await propose(LIN, page, as);
    const db = await getDb();
    await db
      .update(busabaseChangeRequests)
      .set({ reviewerId: "n-gone" })
      .where(eq(busabaseChangeRequests.id, id));
    expect(await open(MEI)).toBe(1);
  });

  it("counts for another space what is theirs to review, not what they follow", async () => {
    const nodeId = await createFolder("elsewhere", AGENCY);
    const there = { in: AGENCY } as Extra;
    const change = (through: typeof as | typeof agent, by = LIN) =>
      through(
        by,
        () =>
          client.nodes.createChangeRequest({
            operations: [{ kind: "rename", nodeId, name: `New ${Math.random()}` }],
            autoMerge: false,
          }),
        there,
      ) as Promise<{ id: string }>;
    const beside = async () =>
      (await as(BO, () => client.waiting.list({}))).needsYou.inOtherSpaces.map(
        ({ count }) => count,
      );
    const setReviewer = (who: object) =>
      as(LIN, () => client.nodes.setReviewer({ nodeId, ...who }), there);

    await as(BO, () => client.nodes.subscription.set({ nodeId, subscribed: true }), there);
    const [first] = [await change(agent), await change(agent), await change(agent)];
    expect(await beside(), "following is not reviewing").toEqual([]);

    await as(
      LIN,
      () => client.changeRequests.setReviewer({ changeRequestId: first.id, reviewer: BO }),
      there,
    );
    expect(await beside(), "asked by name").toEqual([1]);

    await setReviewer({ reviewer: BO });
    expect(await beside(), "what an agent proposed is one thing more").toEqual([2]);
    const byHand = await change(as);
    expect(await beside(), "by hand is one each").toEqual([3]);
    await change(as, BO);
    expect(await beside(), "not their own").toEqual([3]);

    await as(
      LIN,
      () => client.changeRequests.setReviewer({ changeRequestId: first.id, reviewer: LIN }),
      there,
    );
    expect(await beside(), "somebody else was asked").toEqual([2]);

    const approve = async (sourceMeta: Record<string, unknown>) =>
      (await getDb())
        .update(busabaseChangeRequests)
        .set({ status: "approved", sourceMeta })
        .where(eq(busabaseChangeRequests.id, byHand.id));
    await approve({});
    expect(await beside(), "approved by a person, to be merged").toEqual([2]);
    await approve({ autoApproved: true });
    expect(await beside(), "a direct write that got stuck").toEqual([1]);
  });
});
