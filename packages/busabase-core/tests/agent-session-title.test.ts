/**
 * What a conversation is called, against a real database: its first message
 * names it, the agent's title replaces that one, and a person's name is final,
 * for an agent on this machine and for one reached over a socket.
 */
import type { Stream } from "@agentclientprotocol/sdk";
import * as acp from "@agentclientprotocol/sdk";
import { createRouterClient } from "@orpc/server";
import { eq, inArray, sql } from "drizzle-orm";
import { storage } from "openlib/storage";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runWithBusabaseContext } from "../src/context";
import { busabaseAgentSessions } from "../src/db/schema";
import { subscribeAgentSessionObservationHints } from "../src/domains/agents/logic/agent-session-observation-signals";
import { loadSessionEvents } from "../src/domains/agents/logic/agent-session-store";
import {
  loadSessionTitle,
  nameSessionFromAgent,
  nameSessionFromPrompt,
} from "../src/domains/agents/logic/agent-session-title";
import { restoreActivityKey } from "../src/domains/dump/logic/restore-activity";
import { seedScenario } from "./helpers/seed-scenario";

const launch = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  createWebSocketStream: vi.fn<() => Stream>(),
}));
vi.mock("@agentclientprotocol/sdk/experimental/ws-client", () => ({
  createWebSocketStream: launch.createWebSocketStream,
}));
vi.mock("../src/domains/agents/logic/agent-workspace", async () => ({
  prepareAgentWorkspace: async () => (await import("node:os")).tmpdir(),
}));
vi.mock("../src/domains/agents/logic/agent-workspace-guide", () => ({
  resolveBusabaseMcpUrl: () => "http://localhost/mcp",
}));
vi.mock("../src/domains/agents/logic/agent-catalog", () => ({
  listCatalog: async () => [],
  resolveLaunch: async (slug: string) => ({ slug, name: "Title Agent", ...launch.current }),
}));

const { agentsRouter } = await import("../src/domains/agents/router");
const client = createRouterClient(agentsRouter);

/** A real agent process speaking ACP over stdio. It answers "title: X" by titling itself X. */
const LOCAL_AGENT = `
import { Readable } from "node:stream";
const acp = await import(process.env.ACP_SDK_URL);
// What it says within a moment arrives in one piece, as on a busy machine.
let held = [];
const output = new WritableStream({
  write(chunk) {
    if (held.push(chunk) > 1) return;
    setTimeout(() => process.stdout.write(Buffer.concat(held.splice(0))), 20);
  },
});
acp.agent()
  .onRequest(acp.methods.agent.initialize, async () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: { promptCapabilities: { image: true } },
  }))
  .onRequest(acp.methods.agent.session.new, async () => ({ sessionId: "local-acp" }))
  .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
    const text = ctx.params.prompt.find((block) => block.type === "text")?.text ?? "";
    const title = /^title: (.*)$/.exec(text)?.[1];
    if (title !== undefined)
      await ctx.client.notify(acp.methods.client.session.update, {
        sessionId: ctx.params.sessionId, update: { sessionUpdate: "session_info_update", title },
      });
    return { stopReason: "end_turn" };
  })
  .connectWith(
    acp.ndJsonStream(output, Readable.toWeb(process.stdin)),
    () => new Promise(() => {}),
  );
`;

const useLocalAgent = () => {
  launch.current = {
    transport: "local-subprocess",
    command: process.execPath,
    args: ["--input-type=module", "-e", LOCAL_AGENT],
    env: { ...process.env, ACP_SDK_URL: import.meta.resolve("@agentclientprotocol/sdk") },
    direct: true,
  };
};

/** The same agent behind a socket, with a model to choose. */
const useRemoteAgent = () => {
  launch.current = { transport: "remote-websocket", url: "wss://agent.test/acp" };
  const toAgent = new TransformStream();
  const toClient = new TransformStream();
  launch.createWebSocketStream.mockReturnValue({
    writable: toAgent.writable,
    readable: toClient.readable,
  });
  const configOptions = (currentValue: string): acp.SessionConfigOption[] => [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue,
      options: [
        { value: "auto", name: "Auto" },
        { value: "fast", name: "Fast" },
      ],
    },
  ];
  acp
    .agent()
    .onRequest(acp.methods.agent.initialize, async () => ({
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
    }))
    .onRequest(acp.methods.agent.session.new, async () => ({
      sessionId: "remote-acp",
      configOptions: configOptions("auto"),
    }))
    .onRequest(acp.methods.agent.session.setConfigOption, async () => ({
      configOptions: configOptions("fast"),
    }))
    .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
      const block = ctx.params.prompt.find((item) => item.type === "text");
      const title = /^title: (.*)$/.exec(block?.type === "text" ? block.text : "")?.[1];
      if (title !== undefined)
        await ctx.client.notify(acp.methods.client.session.update, {
          sessionId: ctx.params.sessionId,
          update: { sessionUpdate: "session_info_update", title },
        });
      return { stopReason: "end_turn" as const };
    })
    .connectWith(
      { readable: toAgent.readable, writable: toClient.writable },
      () => new Promise(() => {}),
    )
    .catch(() => {});
};

describe("conversation titles", () => {
  let db: Awaited<ReturnType<typeof seedScenario>>["db"];
  const mine = { spaceId: "titles_mine", actorId: "person-a" };
  const rows: string[] = [];
  let ordinal = 0;

  const as = <T>(scope: { spaceId: string; actorId: string | null }, run: () => Promise<T>) =>
    runWithBusabaseContext(
      { db, spaceId: scope.spaceId, actorId: scope.actorId ?? undefined, isSpaceManager: true },
      run,
    );

  beforeAll(async () => {
    ({ db } = await seedScenario("agent-session-title"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await storage.deleteObject(restoreActivityKey(mine.spaceId));
    if (rows.length)
      await db.delete(busabaseAgentSessions).where(inArray(busabaseAgentSessions.id, rows));
    rows.length = 0;
  });

  const insert = async (scope: { spaceId: string; actorId: string | null } = mine) => {
    const id = `ags_title_${++ordinal}`;
    rows.push(id);
    await db.insert(busabaseAgentSessions).values({
      id,
      ...scope,
      slug: "title-agent",
      agentName: "Title Agent",
      transport: "remote-websocket",
      status: "idle",
      lastActivityAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    return id;
  };
  const row = async (id: string) => {
    const [found] = await db
      .select()
      .from(busabaseAgentSessions)
      .where(eq(busabaseAgentSessions.id, id));
    if (!found) throw new Error(`Missing session ${id}`);
    return found;
  };
  const named = async (id: string) => {
    const { title, titleSource } = await row(id);
    return [title, titleSource];
  };

  it("goes from the first message, to the agent's title, to a person's name", async () => {
    const id = await insert();
    await as(mine, async () => {
      expect((await client.sessions.list()).find((item) => item.id === id)?.title).toBeNull();

      await nameSessionFromPrompt(id, "## Merge duplicate companies\nby domain", mine);
      expect(await named(id)).toEqual(["Merge duplicate companies", "prompt"]);
      // Only the first message counts.
      await nameSessionFromPrompt(id, "Now the contacts", mine);
      expect(await named(id)).toEqual(["Merge duplicate companies", "prompt"]);

      // An agent that has no title yet leaves the message's.
      for (const none of [null, undefined, " ", "New session"])
        await nameSessionFromAgent(id, none, mine);
      expect(await named(id)).toEqual(["Merge duplicate companies", "prompt"]);

      await nameSessionFromAgent(id, "Company dedupe", mine);
      expect(await named(id)).toEqual(["Company dedupe", "agent"]);
      await nameSessionFromAgent(id, "Company and contact dedupe", mine);
      expect(await named(id)).toEqual(["Company and contact dedupe", "agent"]);
      await nameSessionFromPrompt(id, "One more thing", mine);
      expect(await named(id)).toEqual(["Company and contact dedupe", "agent"]);

      const renamed = await client.sessions.rename({ sessionId: id, title: "  Q1 cleanup " });
      expect(renamed).toMatchObject({ id, title: "Q1 cleanup" });
      expect(renamed).not.toHaveProperty("titleSource");
      await nameSessionFromAgent(id, "Agent insists", mine);
      await nameSessionFromPrompt(id, "Message insists", mine);
      expect(await named(id)).toEqual(["Q1 cleanup", "user"]);

      await client.sessions.rename({ sessionId: id, title: "Q1 cleanup, part 2" });
      expect(await named(id)).toEqual(["Q1 cleanup, part 2", "user"]);
      // Renaming is not activity: the list keeps its order.
      expect((await row(id)).lastActivityAt.toISOString()).toBe("2026-12-01T00:00:00.000Z");

      expect((await client.sessions.list()).find((item) => item.id === id)?.title).toBe(
        "Q1 cleanup, part 2",
      );
      const page = await client.sessions.listPaged({ slug: "title-agent", limit: 5 });
      expect(page.items.find((item) => item.id === id)?.title).toBe("Q1 cleanup, part 2");
    });
  });

  it("keeps a person's name however it interleaves with the agent's", async () => {
    await as(mine, async () => {
      for (let round = 0; round < 10; round += 1) {
        const id = await insert();
        const writes = [
          () => nameSessionFromAgent(id, `Agent ${round}`, mine),
          () => client.sessions.rename({ sessionId: id, title: `Mine ${round}` }),
          () => nameSessionFromPrompt(id, "First message", mine),
          () => nameSessionFromAgent(id, `Agent again ${round}`, mine),
        ];
        await Promise.all(
          writes
            .slice(round % 4)
            .concat(writes.slice(0, round % 4))
            .map((w) => w()),
        );
        expect(await named(id)).toEqual([`Mine ${round}`, "user"]);
      }
    });
  });

  it("renames an ended conversation, which stays in the list", async () => {
    const id = await insert();
    await db
      .update(busabaseAgentSessions)
      .set({ status: "ended" })
      .where(eq(busabaseAgentSessions.id, id));
    await as(mine, async () => {
      expect(await client.sessions.rename({ sessionId: id, title: "Kept" })).toMatchObject({
        status: "ended",
        title: "Kept",
      });
    });
  });

  it("never reaches a conversation of another person or space", async () => {
    const id = await insert();
    await as(mine, () => client.sessions.rename({ sessionId: id, title: "Mine" }));
    for (const other of [
      { spaceId: mine.spaceId, actorId: "person-b" },
      { spaceId: "titles_other", actorId: mine.actorId },
      { spaceId: mine.spaceId, actorId: null },
    ]) {
      await as(other, async () => {
        await expect(client.sessions.rename({ sessionId: id, title: "Taken" })).rejects.toThrow(
          `Unknown agent session: ${id}`,
        );
        expect(await loadSessionTitle(id)).toBeNull();
      });
      const unnamed = await insert();
      await nameSessionFromPrompt(unnamed, "Hello", other);
      await nameSessionFromAgent(unnamed, "Hello", other);
      expect(await named(unnamed)).toEqual([null, null]);
    }
    expect(await named(id)).toEqual(["Mine", "user"]);
    // The same wording as a conversation that does not exist at all.
    await as(mine, () =>
      expect(client.sessions.rename({ sessionId: "ags_none", title: "x" })).rejects.toThrow(
        "Unknown agent session: ags_none",
      ),
    );
  });

  it("refuses an empty or an over-long name", async () => {
    const id = await insert();
    await as(mine, async () => {
      for (const title of ["", "   ", "x".repeat(121), "\u0000"])
        await expect(client.sessions.rename({ sessionId: id, title })).rejects.toThrow();
      expect(await named(id)).toEqual([null, null]);
      await client.sessions.rename({ sessionId: id, title: "x".repeat(120) });
    });
  });

  it("tells open conversations when a title is written, and only then", async () => {
    const id = await insert();
    await as(mine, async () => {
      const { getDb } = await import("../src/db");
      const heard = vi.fn();
      const hints = subscribeAgentSessionObservationHints(await getDb(), mine, id, heard);
      try {
        await nameSessionFromPrompt(id, "First", mine);
        await nameSessionFromAgent(id, "Agent", mine);
        await client.sessions.rename({ sessionId: id, title: "Mine" });
        expect(heard).toHaveBeenCalledTimes(3);
        await nameSessionFromPrompt(id, "Second", mine);
        await nameSessionFromAgent(id, "Agent 2", mine);
        expect(heard).toHaveBeenCalledTimes(3);
      } finally {
        hints.release();
      }
    });
  });

  it("holds every title while the workspace is being restored", async () => {
    const id = await insert();
    await storage.uploadFileToKey(
      Buffer.from(
        JSON.stringify({
          version: 1,
          spaceId: mine.spaceId,
          sessionId: "dumpsess_test",
          sourceSpaceId: "source-fixture",
          startedAt: "2020-01-01T00:00:00.000Z",
        }),
      ),
      restoreActivityKey(mine.spaceId),
    );
    await nameSessionFromPrompt(id, "First", mine);
    await nameSessionFromAgent(id, "Agent", mine);
    await as(mine, () =>
      expect(client.sessions.rename({ sessionId: id, title: "Mine" })).rejects.toMatchObject({
        code: "CONFLICT",
      }),
    );
    expect(await named(id)).toEqual([null, null]);
  });

  describe.each([
    ["on this machine", useLocalAgent],
    ["behind a socket", useRemoteAgent],
  ])("with an agent %s", (_where, useAgent) => {
    const open = async () => {
      useAgent();
      const session = await client.sessions.create({ slug: "title-agent" });
      rows.push(session.id);
      expect(session.title).toBeNull();
      return session.id;
    };
    const listed = async (id: string) =>
      (await client.sessions.list()).find((item) => item.id === id);
    /** Send a message, waiting out the moment a finished turn takes to let go of its slot. */
    const say = (
      id: string,
      text: string,
      more: Omit<Parameters<typeof client.sessions.prompt>[0], "sessionId" | "text"> = {},
    ) =>
      vi.waitFor(() => client.sessions.prompt({ sessionId: id, text, ...more }), {
        timeout: 5_000,
        interval: 20,
      });
    const settled = (id: string) =>
      vi.waitFor(async () => expect((await listed(id))?.status).toBe("idle"), {
        timeout: 10_000,
        interval: 20,
      });

    /** When the agent titled itself, among the ends of its turns. */
    const order = async (id: string) =>
      (await loadSessionEvents(id, -1))
        .map(({ acpExtension, acpUpdate }) =>
          acpUpdate
            ? acpUpdate.sessionUpdate
            : (acpExtension?.params as { event?: { type?: string } } | undefined)?.event?.type,
        )
        .filter((type) => type === "session_info_update" || type === "turn_finished");

    it("has a name by the time the first message is accepted, and follows the rules after", async () => {
      await as(mine, async () => {
        const id = await open();
        try {
          await say(id, "Compare the two price lists");
          expect((await listed(id))?.title).toBe("Compare the two price lists");
          await settled(id);

          await say(id, "title: Price list comparison");
          await settled(id);
          // The turn ends after what the agent said in it, even when both arrive together.
          await vi.waitFor(async () =>
            expect(await order(id)).toEqual([
              "turn_finished",
              "session_info_update",
              "turn_finished",
            ]),
          );
          expect((await listed(id))?.title).toBe("Price list comparison");

          await client.sessions.rename({ sessionId: id, title: "Prices" });
          await say(id, "title: Something else");
          await settled(id);
          expect((await listed(id))?.title).toBe("Prices");
          const page = await client.sessions.listPaged({ slug: "title-agent", limit: 5 });
          expect(page.items.find((item) => item.id === id)?.title).toBe("Prices");
          expect(await named(id)).toEqual(["Prices", "user"]);
        } finally {
          await client.sessions.close({ sessionId: id }).catch(() => {});
        }
      });
    });

    it("skips a message of files alone and uses what the person typed, not what was added", async () => {
      await as(mine, async () => {
        const id = await open();
        try {
          await say(id, "Context: node nod_1 in space s_1", {
            presentation: { version: 1, source: "node-context", text: "" },
            attachments: [{ kind: "image", mimeType: "image/png", data: "aGk=" }],
          });
          await settled(id);
          expect(await named(id)).toEqual([null, null]);
          await say(id, "Context: node nod_1 in space s_1\n\nTidy this up", {
            presentation: { version: 1, source: "node-context", text: "Tidy this up" },
          });
          await settled(id);
          expect(await named(id)).toEqual(["Tidy this up", "prompt"]);
        } finally {
          await client.sessions.close({ sessionId: id }).catch(() => {});
        }
      });
    });

    it("answers even when the title cannot be written", async () => {
      await as(mine, async () => {
        const id = await open();
        await db.execute(sql`create function refuse_title() returns trigger language plpgsql as
          $$ begin raise exception 'title storage is down'; end $$`);
        await db.execute(sql`create trigger refuse_title before update of title
          on busabase_agent_sessions for each row execute function refuse_title()`);
        try {
          await expect(say(id, "title: Still working")).resolves.toMatchObject({ accepted: true });
          await settled(id);
          expect((await listed(id))?.error).toBeNull();
          expect(await named(id)).toEqual([null, null]);
        } finally {
          await db.execute(sql`drop trigger refuse_title on busabase_agent_sessions`);
          await db.execute(sql`drop function refuse_title()`);
          await client.sessions.close({ sessionId: id }).catch(() => {});
        }
      });
    });
  });

  it("keeps the title when the model is changed", async () => {
    await as(mine, async () => {
      useRemoteAgent();
      const { id } = await client.sessions.create({ slug: "title-agent" });
      rows.push(id);
      try {
        await client.sessions.rename({ sessionId: id, title: "Prices" });
        const changed = await client.sessions.setConfigOption({
          sessionId: id,
          configId: "model",
          value: "fast",
        });
        expect(changed).toMatchObject({ title: "Prices", modelOption: { currentValue: "fast" } });
      } finally {
        await client.sessions.close({ sessionId: id }).catch(() => {});
      }
    });
  });
});
