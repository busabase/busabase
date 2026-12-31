import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { type BusabaseContext, runWithBusabaseContext } from "../src/context";
import { busabaseAuditEvents, busabaseNodes } from "../src/db/schema";
import { insertAuditEvent } from "../src/logic/audit-writer";
import { busabaseRouter } from "../src/router";
import { seedScenario } from "./helpers/seed-scenario";

/**
 * How activity is recorded, beyond that it is (`activity-coverage.test.ts`): once,
 * only for a change, only by the server, and only for those who may see it.
 */

const SPACE = "recording-space";
const OWNER = "rec-owner";
const LIN = "rec-lin";
const ROSTER = [OWNER, LIN].map((id) => ({
  id,
  name: id === LIN ? "Lin" : "Olivia",
  email: `${id}@example.com`,
  image: null,
  role: id === OWNER ? "owner" : "member",
}));

let client: ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
let db: Awaited<ReturnType<typeof seedScenario>>["db"];

const as = <T>(actorId: string, fn: () => Promise<T>, spaceId = SPACE) =>
  runWithBusabaseContext(
    {
      spaceId,
      actorId,
      isSpaceManager: actorId === OWNER,
      permissionLevel: actorId === OWNER ? "manage" : "write",
      listMembers: async () => ROSTER as never,
      resolveUsers: async () => new Map(ROSTER.map((person) => [person.id, person as never])),
    } as BusabaseContext,
    fn,
  );
const owner = <T>(fn: () => Promise<T>, spaceId?: string) => as(OWNER, fn, spaceId);

const recorded = async (spaceId = SPACE) =>
  (
    await db
      .select({ action: busabaseAuditEvents.action })
      .from(busabaseAuditEvents)
      .where(eq(busabaseAuditEvents.spaceId, spaceId))
  ).map(({ action }) => action);

const createDoc = (slug: string, spaceId?: string) =>
  owner(async () => {
    const made = await client.docs.create({ slug, name: slug, body: "one", autoMerge: true });
    if (!("node" in made)) throw new Error("expected a doc");
    return made.node.id;
  }, spaceId);

const actionsOn = (actorId: string, nodeId: string) =>
  as(actorId, async () =>
    (await client.activity.listForNode({ nodeId, limit: 50 })).flatMap((item) =>
      item.kind === "audit" && !item.auditEvent.changeRequestId ? [item] : [],
    ),
  );

beforeAll(async () => {
  ({ db } = await seedScenario("activity-recording"));
  client = createRouterClient(busabaseRouter);
}, 120_000);

describe("a call that changes nothing", () => {
  it("records nothing the second time", async () => {
    const doc = await createDoc("rec-same");
    const form = await owner(async () => {
      const made = await client.bases.create({
        slug: "rec-base",
        name: "Base",
        fields: [{ slug: "name", name: "Name", type: "text" }],
        autoMerge: true,
      });
      if ("status" in made) throw new Error("expected a base");
      await client.nodes.createChangeRequest({
        operations: [{ kind: "create", nodeType: "form", slug: "rec-form", name: "Form" }],
        autoMerge: true,
      });
      const [node] = await db
        .select({ id: busabaseNodes.id })
        .from(busabaseNodes)
        .where(and(eq(busabaseNodes.spaceId, SPACE), eq(busabaseNodes.slug, "rec-form")));
      if (!node) throw new Error("expected a form");
      await client.forms.create({
        nodeId: node.id,
        targetBaseId: made.id,
        name: "Sign up",
        bindings: [{ inputName: "who", fieldSlug: "name" }],
      });
      return node.id;
    });
    const { id: hook, commentId } = await owner(async () => ({
      id: (
        await client.webhooks.create({
          name: "Hook",
          eventType: "record.created",
          actionKind: "webhook",
          config: { targetUrl: "https://hooks.example.com/x" },
        })
      ).id,
      commentId: (
        await client.comments.create({ subjectType: "node", subjectId: doc, body: "First" })
      ).id,
    }));
    const lin = { nodeId: doc, principalType: "user" as const, principalId: LIN };
    let instructions = 0;
    let welcome = 0;
    const twice: Record<string, () => Promise<unknown>> = {
      visibility: () => client.nodes.updateVisibility({ nodeId: doc, visibility: "workspace" }),
      grant: () => client.nodes.principals.add({ ...lin, role: "write" }),
      revoke: () => client.nodes.principals.remove(lin),
      share: () => client.nodes.share.set({ nodeId: doc, scope: "public" }),
      "stop sharing": () => client.nodes.share.disable({ nodeId: doc }),
      reviewer: () => client.nodes.setReviewer({ nodeId: doc, reviewer: LIN }),
      instructions: async () => {
        const { version } = await client.spaceInstructions.update({
          body: "Be brief",
          expectedVersion: instructions,
        });
        instructions = version;
      },
      "welcome page": async () => {
        const { version } = await client.spaceWelcome.update({
          nodeId: doc,
          expectedVersion: welcome,
        });
        welcome = version;
      },
      metadata: () => client.nodes.updateMetadata({ nodeId: doc, metadata: { topic: "price" } }),
      "agent prompts": () =>
        client.nodes.updateAgentPrompts({
          nodeId: doc,
          agentPrompts: [{ key: "sum", label: "Sum up", body: "Sum it up" }],
        }),
      "default folder": () => client.folderFocus.setDefault({ folderNodeId: null }),
      webhook: () =>
        client.webhooks.update({
          id: hook,
          name: "Hook 2",
          eventType: "record.created",
          actionKind: "webhook",
          config: { targetUrl: "https://hooks.example.com/x" },
        }),
      form: () => client.forms.update({ nodeId: form, name: "Sign up here" }),
      vault: () => client.vault.update({ items: [{ kind: "variable", key: "A", value: "1" }] }),
      "empty vault": () => client.vault.clear(),
      "comment resolved": () => client.comments.resolve({ commentId }),
      "comment reopened": () => client.comments.reopen({ commentId }),
    };
    for (const [what, call] of Object.entries(twice)) {
      await owner(call);
      const before = await recorded();
      // Refusing it is as good as doing nothing.
      await owner(call).catch(() => undefined);
      expect(await recorded(), what).toEqual(before);
    }
  });
});

describe("the feed of a page", () => {
  it("says who was given access, by the name they have now, to those who can open it", async () => {
    const doc = await createDoc("rec-access");
    await owner(async () => {
      await client.nodes.updateVisibility({ nodeId: doc, visibility: "private" });
      await client.nodes.principals.add({
        nodeId: doc,
        principalType: "user",
        principalId: LIN,
        role: "read",
      });
    });
    for (const reader of [OWNER, LIN]) {
      const [granted, hidden] = await actionsOn(reader, doc);
      expect(granted).toMatchObject({
        auditEvent: { action: "node.access_granted", metadata: { principalName: "Lin" } },
        node: { id: doc, name: "rec-access", slug: "rec-access" },
      });
      expect(hidden).toMatchObject({ auditEvent: { action: "node.visibility_updated" } });
    }
    await owner(() =>
      client.nodes.principals.remove({ nodeId: doc, principalType: "user", principalId: LIN }),
    );
    await expect(actionsOn(LIN, doc)).rejects.toThrow();
    const seen = await as(LIN, () => client.auditEvents.list({ limit: 100 }));
    expect(seen.filter(({ metadata }) => metadata.nodeId === doc)).toEqual([]);
  });

  it("outlives the page, without a name or an address to go to", async () => {
    const doc = await createDoc("rec-purged");
    await owner(async () => {
      await client.nodes.updateVisibility({ nodeId: doc, visibility: "workspace" });
      await client.nodes.createChangeRequest({
        operations: [{ kind: "delete", nodeId: doc }],
        autoMerge: true,
      });
      await client.nodes.purge({ nodeId: doc });
    });
    const { items } = await owner(() => client.activity.listPaged({ limit: 50 }));
    const about = items.flatMap((item) =>
      item.kind === "audit" && item.auditEvent.metadata.nodeId === doc
        ? [[item.auditEvent.action, item.node ?? null]]
        : [],
    );
    expect(about).toEqual([
      ["node.purged", null],
      ["node.visibility_updated", null],
    ]);
  });
});

describe("what only the server can say", () => {
  it.each(["node.access_granted", "space.data_exported", "member.joined"])(
    "refuses %s from a caller",
    async (action) => {
      const before = await recorded();
      await expect(
        owner(() => client.auditEvents.create({ action, metadata: {} } as never)),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await recorded()).toEqual(before);
    },
  );
});

describe("taking the space out and putting it back", () => {
  const exports = async () =>
    (await recorded()).filter((action) => action === "space.data_exported");

  it("records one export for all its tables, and the next one an hour later", async () => {
    const takeOut = () =>
      owner(async () => {
        for (const table of ["nodes", "bases", "records"] as const)
          await client.dump.exportTables({ table });
      });
    await takeOut();
    await takeOut();
    expect(await exports()).toHaveLength(1);
    await db
      .update(busabaseAuditEvents)
      .set({ createdAt: new Date(Date.now() - 61 * 60_000) })
      .where(eq(busabaseAuditEvents.action, "space.data_exported"));
    await takeOut();
    expect(await exports()).toHaveLength(2);
  });

  it("restores into a space people were invited to, and an archive older than the column", async () => {
    const target = "recording-target";
    const doc = await createDoc("rec-archived");
    await owner(() => client.nodes.updateVisibility({ nodeId: doc, visibility: "workspace" }));
    const [{ rows: nodes }, { rows: events }] = await owner(async () => [
      await client.dump.exportTables({ table: "nodes" }),
      await client.dump.exportTables({ table: "auditEvents", limit: 500 }),
    ]);
    const { nodeId: _column, ...event } =
      events.find((row) => row.nodeId === doc && row.action === "node.visibility_updated") ?? {};
    expect(event.id).toBeDefined();
    // It says nothing about the people: the space it goes to has its own.
    expect(events.map((row) => row.action)).not.toContain("space.data_exported");

    await owner(async () => {
      await insertAuditEvent(db, { action: "member.joined", actorId: LIN });
      const { sessionId } = await client.dump.importBegin({ sourceSpaceId: SPACE });
      const node = nodes.find((row) => row.id === doc);
      const id = "nod_rec_restored";
      await client.dump.importTables({
        sessionId,
        table: "nodes",
        rows: [{ ...node, id, parentId: null }],
      });
      await client.dump.importTables({
        sessionId,
        table: "auditEvents",
        rows: [{ ...event, id: "aud_rec_restored" }],
      });
      expect(await client.dump.importCommit({ sessionId })).toMatchObject({ ok: true });
    }, target);

    expect((await recorded(target)).sort()).toEqual([
      "member.joined",
      "node.visibility_updated",
      "space.data_restored",
    ]);
  });

  it("does not restore over a space where something was done already", async () => {
    const used = "recording-used";
    const doc = await createDoc("rec-used", used);
    await db
      .delete(busabaseNodes)
      .where(and(eq(busabaseNodes.spaceId, used), eq(busabaseNodes.id, doc)));
    await expect(
      owner(() => client.dump.importBegin({ sourceSpaceId: SPACE }), used),
    ).rejects.toThrow();
  });
});
