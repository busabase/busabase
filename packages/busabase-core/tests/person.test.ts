import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import type { UserRefVO } from "busabase-contract/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BusabaseContext, runWithBusabaseContext } from "../src/context";
import { getDb } from "../src/db";
import { busabaseAuditEvents, busabaseComments, busabaseTasks } from "../src/db/schema";
import { busabaseRouter } from "../src/router";

/** Who somebody is, as their card and their page say it: `spaces.person`. */

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "person-space";

const account = (id: string, name: string, more: Partial<UserRefVO> = {}): UserRefVO => ({
  id,
  name,
  email: `${id}@example.com`,
  image: null,
  role: "member",
  ...more,
});
const OLIVIA = account("p-olivia", "Olivia", { role: "owner" });
const LIN = account("p-lin", "Lin");
/** They were here: one left a comment, the other only did something. */
const TALKER = account("p-talker", "Tam", { role: null, formerMember: true });
const DOER = account("p-doer", "Dee", { role: null, formerMember: true });
/** These never did anything here, but a cell or a task still names them. */
const KEEPER = account("p-keeper", "Kim", { role: null, formerMember: true });
const CHECKER = account("p-checker", "Cho", { role: null, formerMember: true });
const ASKED = account("p-asked", "Ash", { role: null, formerMember: true });
/** An account of the host that never was in this space. */
const STRANGER = account("p-stranger", "Sten", { role: null, formerMember: true });
const ACCOUNTS = [OLIVIA, LIN, TALKER, DOER, KEEPER, CHECKER, ASKED, STRANGER];

describe("spaces.person", () => {
  let dataDir = "";
  let originalCwd = "";
  const client = createRouterClient(busabaseRouter);

  const acting = <T>(viewer: UserRefVO, work: () => Promise<T>, spaceId = SPACE) =>
    runWithBusabaseContext(
      {
        spaceId,
        actorId: viewer.id,
        isSpaceManager: viewer.role === "owner",
        permissionLevel: viewer.role === "owner" ? "manage" : "write",
        listMembers: async () => [OLIVIA, LIN],
        listTeams: async () => [
          { id: "t-shop", name: "Shop", memberIds: [LIN.id] },
          { id: "t-design", name: "Design", memberIds: [LIN.id, OLIVIA.id] },
          { id: "t-press", name: "Press", memberIds: [OLIVIA.id] },
        ],
        resolveUsers: async (ids: string[]) =>
          new Map(ACCOUNTS.filter((one) => ids.includes(one.id)).map((one) => [one.id, one])),
      } as unknown as BusabaseContext,
      work,
    );
  const as = (viewer: UserRefVO, id: string) => acting(viewer, () => client.spaces.person({ id }));

  const addStore = async (slug: string, people: Record<string, unknown>, spaceId = SPACE) =>
    acting(
      OLIVIA,
      async () => {
        const base = await client.bases.create({
          slug,
          name: slug,
          fields: [
            { slug: "title", name: "Title", type: "text", required: true },
            { slug: "keeper", name: "Keeper", type: "member", options: { multiple: false } },
            { slug: "checkers", name: "Checkers", type: "member" },
          ],
          autoMerge: true,
        });
        await client.bases.createChangeRequest({
          baseId: base.id,
          fields: { title: "Harbour shop", ...people },
          autoMerge: true,
        });
      },
      spaceId,
    );

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-person-db-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    const db = await getDb();
    await db.insert(busabaseComments).values({
      id: "com-person-1",
      spaceId: SPACE,
      subjectType: "node",
      subjectId: "n-1",
      body: "Bye",
      authorId: TALKER.id,
    });
    await db.insert(busabaseAuditEvents).values([
      { id: "aud-person-1", spaceId: SPACE, action: "record.viewed", actorId: DOER.id },
      { id: "aud-person-2", spaceId: "another", action: "record.viewed", actorId: STRANGER.id },
    ]);
    await db.insert(busabaseTasks).values({
      id: "tsk-person-1",
      spaceId: SPACE,
      title: "Count the cups",
      requesterId: OLIVIA.id,
      assigneeId: ASKED.id,
    });
    await addStore("stores", { keeper: KEEPER.id, checkers: [LIN.id, CHECKER.id] });
    await addStore("other-stores", { keeper: STRANGER.id, checkers: [STRANGER.id] }, "another");
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true });
  });

  it("names a member with their role and the groups they are in", async () => {
    expect(await as(OLIVIA, LIN.id)).toEqual({
      id: LIN.id,
      name: "Lin",
      image: null,
      role: "member",
      email: LIN.email,
      formerMember: false,
      groups: [
        { id: "t-design", name: "Design" },
        { id: "t-shop", name: "Shop" },
      ],
    });
  });

  it("gives an email to owners and to the person themself only", async () => {
    expect((await as(LIN, OLIVIA.id)).email).toBeNull();
    expect((await as(LIN, LIN.id)).email).toBe(LIN.email);
  });

  it("still knows somebody who left, by what they did here", async () => {
    expect(await as(LIN, TALKER.id)).toMatchObject({
      name: "Tam",
      formerMember: true,
      email: null,
    });
    expect(await as(LIN, DOER.id)).toMatchObject({ name: "Dee", formerMember: true });
  });

  it("still knows somebody who left, by what names them here", async () => {
    for (const person of [KEEPER, CHECKER, ASKED]) {
      expect(await as(LIN, person.id)).toMatchObject({ name: person.name, formerMember: true });
    }
  });

  it("does not tell that an account exists which never was in this space", async () => {
    for (const id of [STRANGER.id, "p-nobody"]) {
      await expect(as(OLIVIA, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });
});
