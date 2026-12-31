import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BusabaseContext,
  type BusabaseNotificationEvent,
  LOCAL_SPACE_ID,
  runWithBusabaseContext,
} from "../src/context";
import { getDb } from "../src/db";
import { DEMO_BASES, DEMO_FOLDERS } from "../src/demo/dataset";
import { countWaitingBySpace } from "../src/domains/waiting/logic/elsewhere";
import { seedScenario } from "../src/logic/store";
import { busabaseRouter } from "../src/router";

/** Naming an agent or a colleague in the words of a review: the change is sent back AND they are told. */

const agents = vi.hoisted(() => ({
  /** What the change looked like when the agent was started, and what it was told. */
  started: [] as { slug: string; status: string }[],
  prompts: [] as string[],
  statusNow: async () => "",
  isMissing: false,
}));
vi.mock("../src/domains/agents/logic/agent-session-manager", async (original) => ({
  ...(await original<object>()),
  createAgentSession: async ({ slug }: { slug: string }) => {
    if (agents.isMissing) throw new Error("not installed");
    agents.started.push({ slug, status: await agents.statusNow() });
    return { id: "ses_1", agentName: "Claude" };
  },
  promptAgentSession: async (_id: string, prompt: string) => {
    agents.prompts.push(prompt);
  },
}));

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const KIM = "r-kim";
const LIN = "r-lin";
const MEI = "r-mei";
const NAMES: Record<string, string> = { [KIM]: "Kim", [LIN]: "Lin", [MEI]: "Mei" };
const people = Object.entries(NAMES).map(([id, name]) => ({
  id,
  name,
  email: `${name.toLowerCase()}@example.com`,
  image: null,
  role: "member",
}));

describe("mentions in a review", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let baseId = "";
  let events: BusabaseNotificationEvent[] = [];

  const as = <T>(actorId: string, fn: () => Promise<T>, extra: Partial<BusabaseContext> = {}) =>
    runWithBusabaseContext(
      {
        spaceId: LOCAL_SPACE_ID,
        actorId,
        permissionLevel: "write",
        listMembers: async () => people as never,
        resolveUsers: async () => new Map(people.map((person) => [person.id, person as never])),
        onNotificationEvent: async (event: BusabaseNotificationEvent) => {
          events.push(event);
        },
        ...extra,
      } as BusabaseContext,
      fn,
    );

  const propose = (title: string) =>
    as(LIN, () =>
      client.bases.createChangeRequest({
        baseId,
        fields: { title, body: "v1", channel: "blog" },
        message: title,
        autoMerge: false,
      }),
    );
  type Review = Parameters<Client["changeRequests"]["review"]>[0];
  const review = (input: Review, extra?: Partial<BusabaseContext>) =>
    as(KIM, () => client.changeRequests.review(input), extra);
  const get = (changeRequestId: string) =>
    as(KIM, () => client.changeRequests.get({ changeRequestId }));
  const commentsOf = (subjectId: string) =>
    as(KIM, () => client.comments.list({ subjectType: "change_request", subjectId }));
  const waitingFor = async (actorId: string) =>
    (await as(actorId, () => client.waiting.list({ limit: 50 }))).needsYou.items.map(
      ({ kind }) => kind,
    );
  const asksOpen = async (actorId: string) =>
    (await as(actorId, () => client.waiting.list({ limit: 50 }))).youWaitFor.items.map(
      ({ from }) => from?.id,
    );

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-review-mentions-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-review-mentions-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    await seedScenario({ folders: DEMO_FOLDERS, bases: DEMO_BASES });
    baseId = (await client.bases.list({})).find((base) => base.slug === "blog")?.id ?? "";
  });
  beforeEach(() => {
    agents.started = [];
    agents.prompts = [];
    agents.isMissing = false;
    events = [];
  });
  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  it("sends the change back first, then starts the agent on this same change", async () => {
    const change = await propose("Agent reworks it");
    agents.statusNow = async () => (await get(change.id)).status;
    const { results } = await review({
      changeRequestIds: [change.id],
      verdict: "rejected",
      reason: "@Claude shorten the title",
      mentions: [{ type: "agent", id: "claude-acp", start: 0, end: 7 }],
    });

    const [comment] = await commentsOf(change.id);
    expect(results[0]).toMatchObject({
      ok: true,
      status: "changes_requested",
      commentId: comment?.id,
    });
    expect(comment).toMatchObject({
      authorId: KIM,
      body: "@Claude shorten the title",
      via: null,
      mentions: [{ type: "agent", label: "Claude", dispatchStatus: "linked", sessionId: "ses_1" }],
    });
    expect((await get(change.id)).reviews).toMatchObject([
      { reviewerId: KIM, verdict: "rejected", reason: "@Claude shorten the title" },
    ]);
    expect(agents.started).toEqual([{ slug: "claude-acp", status: "changes_requested" }]);
    expect(agents.prompts[0]).toContain("Comment from Kim:\n@Claude shorten the title");
    expect(agents.prompts[0]).toContain("revise this one");
    expect(agents.prompts[0]).toContain(change.id);
  });

  it("shows it when the agent could not start; the change is sent back all the same", async () => {
    const change = await propose("No such agent here");
    agents.isMissing = true;
    const { results } = await review({
      changeRequestIds: [change.id],
      verdict: "rejected",
      reason: "@Claude shorten it",
      mentions: [{ type: "agent", id: "claude-acp", start: 0, end: 7 }],
    });
    expect(results[0]).toMatchObject({ ok: true, status: "changes_requested" });
    expect((await commentsOf(change.id))[0]?.mentions).toMatchObject([
      { dispatchStatus: "failed", error: "not installed" },
    ]);
  });

  it("counts no vote when the words cannot reach who they name", async () => {
    const change = await propose("Refused as a whole");
    const refused = async (input: Partial<Review>, extra?: Partial<BusabaseContext>) => {
      const { results } = await review(
        { changeRequestIds: [change.id], verdict: "rejected", reason: "@Claude do it", ...input },
        extra,
      );
      expect(results[0]?.ok).toBe(false);
      expect((await get(change.id)).status).toBe("in_review");
      expect((await get(change.id)).reviews).toEqual([]);
      expect(await commentsOf(change.id)).toEqual([]);
      return results[0]?.ok === false ? results[0].error : "";
    };
    const claude = [{ type: "agent" as const, id: "claude-acp", start: 0, end: 7 }];
    // The list in the box is no authorization: agents need write access to the space.
    expect(await refused({ mentions: claude }, { permissionLevel: "changeRequest" })).toMatch(
      /write workspace access/,
    );
    await refused({ reason: "@Zoe look", mentions: [{ type: "member", id: "zoe" }] });
    expect(await refused({ reason: undefined, mentions: claude })).toMatch(/reason/);
    await expect(
      review({
        changeRequestIds: [change.id, (await propose("Another")).id],
        verdict: "rejected",
        reason: "@Claude do it",
        mentions: claude,
      }),
    ).rejects.toThrow(/one Change Request at a time/);
    expect(agents.started).toEqual([]);
  });

  it("neither starts the agent twice nor sends its new version back on a retry", async () => {
    const change = await propose("Answer got lost");
    const input: Review = {
      changeRequestIds: [change.id],
      verdict: "rejected",
      reason: "@Claude shorten it",
      mentions: [{ type: "agent", id: "claude-acp", start: 0, end: 7 }],
      idempotencyKey: "review-attempt-1",
    };
    const first = await review(input);
    await as(LIN, () =>
      client.operations.revise({
        operationId: change.primaryOperation?.id ?? "",
        fields: { title: "Short", body: "v2", channel: "blog" },
      }),
    );
    const second = await review(input);

    expect(second.results[0]).toMatchObject({
      ok: true,
      status: "in_review",
      commentId: first.results[0]?.ok ? first.results[0].commentId : "none",
    });
    expect(await commentsOf(change.id)).toHaveLength(1);
    expect(agents.started).toHaveLength(1);
  });

  it("tells everybody once, with the words to whoever they are for", async () => {
    const change = await propose("One notice each");
    await review({
      changeRequestIds: [change.id],
      verdict: "rejected",
      reason: "@Lin the title is too long",
      mentions: [{ type: "member", id: LIN, start: 0, end: 4 }],
    });
    expect(events.filter(({ kind }) => kind !== "change_request.pending_review")).toMatchObject([
      { kind: "change_request.reviewed", verdict: "rejected", mentionedIds: [LIN] },
      { kind: "comment.mentioned", body: "@Lin the title is too long", mentionedIds: [LIN] },
    ]);
  });

  it("leaves one thing to do for whoever sent it in, and none once it is reworked", async () => {
    const before = await Promise.all([waitingFor(LIN), waitingFor(MEI), asksOpen(KIM)]);
    const elsewhere = async (actorId: string) =>
      as(actorId, async () =>
        (await countWaitingBySpace(await getDb(), actorId, [LOCAL_SPACE_ID])).get(LOCAL_SPACE_ID),
      );
    const countBefore = [(await elsewhere(LIN)) ?? 0, (await elsewhere(MEI)) ?? 0];
    const change = await propose("One to-do each");
    await review({
      changeRequestIds: [change.id],
      verdict: "rejected",
      reason: "@Lin shorten it, @Mei is the price right?",
      mentions: [
        { type: "member", id: LIN, start: 0, end: 4 },
        { type: "member", id: MEI, start: 17, end: 21 },
      ],
    });
    // The change itself waits for Lin; Mei was asked something.
    expect(await waitingFor(LIN)).toHaveLength(before[0].length + 1);
    expect((await waitingFor(LIN))[0]).toBe("returned_change");
    expect(await waitingFor(MEI)).toHaveLength(before[1].length + 1);
    expect((await waitingFor(MEI))[0]).toBe("comment");
    expect(await asksOpen(KIM)).toHaveLength(before[2].length + 1);
    expect((await asksOpen(KIM))[0]).toBe(MEI);
    expect([(await elsewhere(LIN)) ?? 0, (await elsewhere(MEI)) ?? 0]).toEqual([
      countBefore[0],
      (countBefore[1] ?? 0) + 1,
    ]);

    await as(LIN, () =>
      client.operations.revise({
        operationId: change.primaryOperation?.id ?? "",
        fields: { title: "Short", body: "v2", channel: "blog" },
      }),
    );
    expect(await waitingFor(LIN)).toHaveLength(before[0].length);
  });

  it("works for the note of an approval, where nothing is left to rework", async () => {
    const change = await propose("Approved with a note");
    const asked = async () => (await waitingFor(LIN)).filter((kind) => kind === "comment").length;
    const before = await asked();
    const { results } = await review({
      changeRequestIds: [change.id],
      verdict: "approved",
      reason: "@Lin please tell the shop",
      mentions: [{ type: "member", id: LIN, start: 0, end: 4 }],
    });
    expect(results[0]).toMatchObject({ ok: true, status: "approved" });
    expect(await asked()).toBe(before + 1);
  });

  it("finds a colleague by name, and keeps review and comment the same words", async () => {
    const change = await propose("Written by an agent");
    await review({
      changeRequestIds: [change.id],
      verdict: "rejected",
      reason: "is the price right?",
      mentions: [{ type: "member", id: "Mei" }],
    });
    const [comment] = await commentsOf(change.id);
    expect(comment?.body).toBe("@Mei is the price right?");
    expect((await get(change.id)).reviews[0]?.reason).toBe(comment?.body);
  });

  it("posts no comment for a review that names nobody", async () => {
    const change = await propose("As before");
    const { results } = await review({
      changeRequestIds: [change.id],
      verdict: "rejected",
      reason: "ask claude or Mei",
    });
    expect(results[0]).not.toHaveProperty("commentId");
    expect(await commentsOf(change.id)).toEqual([]);
  });
});
