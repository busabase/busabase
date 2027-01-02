import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { AgentComputerVO } from "busabase-contract/domains/agents/types";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runWithBusabaseContext } from "../../../context";
import * as schema from "../../../db/schema";
import { busabaseAuditEvents } from "../../../db/schema";
import { scheduleAgentOptions } from "../../workflow/utils/schedule-view";
import { START_ISSUE_MESSAGES } from "../utils/agent-reply-issue";
import { normalizeAgentTargets } from "../utils/agent-targets";
import { listCatalog } from "./agent-catalog";
import { disconnectAgentConnection, disconnectComputer } from "./agent-connection";
import { getAgentConnectionDetail, renameAgentConnection } from "./agent-connection-detail";
import { listAgentConnections } from "./agent-connection-list";
import {
  closeAgentSession,
  createAgentSession,
  listAgentSessions,
  setAgentSessionConfigOption,
  startAgentSessionPrompt,
} from "./agent-session-manager";
import { loadSessionEvents } from "./agent-session-store";
import {
  retainAgentSessionDemand,
  startAgentSessionSupervisorHost,
} from "./agent-session-supervisor";
import { askAgent, getAgentAnswer, listAgents } from "./ask-agent";
import { addComputerAgent, type ComputerAgentsHost, listAgentComputers } from "./computer-agents";

const CLAUDE = "computer:lac_1:claude-acp";

/** How the agent asks its person before it uses a tool. */
type Ask = (title: string) => Promise<acp.RequestPermissionResponse>;

/**
 * A host with one computer, whose agent is a real ACP agent at the other end of
 * an in-memory stream. Everything between is the shipping code on a real database.
 */
function fakeHost() {
  const computer: AgentComputerVO = {
    id: "lac_1",
    name: "Studio Mac",
    platform: "darwin",
    online: true,
    lastSeenAt: null,
    updateNeeded: false,
    agents: ["claude-acp", "codex-acp"].map((agentSlug) => ({
      agentSlug,
      slug: `computer:lac_1:${agentSlug}`,
      name: agentSlug === "claude-acp" ? "Claude Code" : "Codex",
      alias: null,
      featured: true,
      added: agentSlug === "claude-acp",
      state: "ready",
      setupUrl: "https://example.com",
      install: null,
      signIn: null,
    })),
  };
  const seen: { started: acp.NewSessionRequest[]; loaded: acp.LoadSessionRequest[] } = {
    started: [],
    loaded: [],
  };
  const readOnly = new Set<string>();
  let connected = true;
  /** What the agent does with a message. By default it answers at once. */
  const agent = {
    reply: async (_ask: Ask): Promise<acp.PromptResponse> => ({ stopReason: "end_turn" }),
    /** What it starts in, and whether it lets itself be put in another mode. */
    startsIn: null as string | null,
    setMode: (_mode: string) => {},
    mode: null as string | null,
    /** The mode each message was answered in. */
    answeredIn: [] as (string | null)[],
    /** Why it will not open a conversation now. */
    refuses: null as "sign_in" | "failed" | null,
    replying: 0,
    prompts: [] as string[],
    /** Ends the line to the computer; what runs there goes on. */
    drop: () => {},
  };
  /** Opened or opened again, it is what the computer's own settings say. */
  const modes = () => {
    agent.mode = agent.startsIn;
    return agent.startsIn
      ? {
          modes: {
            currentModeId: agent.startsIn,
            availableModes: ["default", "bypassPermissions"].map((id) => ({ id, name: id })),
          },
        }
      : {};
  };
  const busy = () => acp.RequestError.invalidParams({ reason: "session_busy" }, "busy");
  const openStream = () => {
    const toAgent = new TransformStream<acp.AnyMessage, acp.AnyMessage>();
    const toClient = new TransformStream<acp.AnyMessage, acp.AnyMessage>();
    let end = () => {};
    const line = new TransformStream<acp.AnyMessage, acp.AnyMessage>({
      start: (controller) => {
        end = () => controller.terminate();
      },
    });
    acp
      .agent({ name: "computer-agent" })
      .onRequest(acp.methods.agent.initialize, () => ({
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest(acp.methods.agent.session.new, ({ params }) => {
        seen.started.push(params);
        if (agent.refuses) throw new acp.RequestError(-32000, "no", { why: agent.refuses });
        return { sessionId: "acp_1", ...modes() };
      })
      .onRequest(acp.methods.agent.session.load, ({ params }) => {
        if (agent.replying) throw busy();
        seen.loaded.push(params);
        return modes();
      })
      .onRequest(acp.methods.agent.session.setMode, ({ params }) => {
        agent.setMode(params.modeId);
        agent.mode = params.modeId;
        return {};
      })
      .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
        if (agent.replying) throw busy();
        const [content] = params.prompt;
        agent.prompts.push(content?.type === "text" ? content.text : "");
        agent.answeredIn.push(agent.mode);
        await client.notify(acp.methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "hello from the computer" },
          },
        });
        agent.replying += 1;
        try {
          return await agent.reply((title) =>
            client.request(acp.methods.client.session.requestPermission, {
              sessionId: params.sessionId,
              toolCall: { toolCallId: title, title },
              options: [
                { optionId: "always", name: "Always", kind: "allow_always" },
                { optionId: "once", name: "Once", kind: "allow_once" },
                { optionId: "no", name: "No", kind: "reject_once" },
              ],
            }),
          );
        } finally {
          agent.replying -= 1;
        }
      })
      .connect({ readable: toAgent.readable, writable: toClient.writable });
    void toClient.readable.pipeTo(line.writable).catch(() => undefined);
    agent.drop = end;
    return { readable: line.readable, writable: toAgent.writable };
  };
  const host: ComputerAgentsHost = {
    list: async () => ({
      enabled: true,
      connectCommand: "busabase-cli daemon start",
      computers: connected ? [structuredClone(computer)] : [],
    }),
    addAgent: async (_id, agentSlug) => {
      const agent = computer.agents.find((item) => item.agentSlug === agentSlug);
      if (!agent) throw new Error("unknown agent");
      agent.added = true;
      return { name: agent.name };
    },
    removeAgent: async (_id, agentSlug) => {
      const agent = computer.agents.find((item) => item.agentSlug === agentSlug);
      const had = Boolean(agent?.added);
      if (agent) agent.added = false;
      return had;
    },
    rename: async (_id, name) => {
      computer.name = name;
    },
    disconnect: async () => {
      connected = false;
    },
    resolve: async (_id, agentSlug) => {
      const found = computer.agents.find((item) => item.agentSlug === agentSlug);
      if (!connected || !found) throw new Error("This computer was disconnected.");
      if (!computer.online) throw new Error(`${computer.name} is offline.`);
      return {
        name: found.name,
        bindingRef: `lac_1:${agentSlug}`,
        connectionName: "busabase_workspace",
        openStream,
        sessionMeta: async (sessionId) => ({
          hostAccess: { level: readOnly.has(sessionId) ? "read" : "changeRequest" },
        }),
        limitToReading: async (sessionId) => {
          readOnly.add(sessionId);
        },
        readFailure: (error) => {
          const data = (error as { data?: { reason?: string; why?: "sign_in" | "failed" } }).data;
          return data?.reason === "session_busy" ? "busy" : (data?.why ?? null);
        },
      };
    },
    isLimitedToReading: async (sessionId) => readOnly.has(sessionId),
  };
  return { host, computer, seen, readOnly, agent };
}

describe("agents on the caller's own computers", () => {
  let client: PGlite;
  let storageDir: string;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let fake: ReturnType<typeof fakeHost>;
  const asOwner = <T>(fn: () => Promise<T>) =>
    runWithBusabaseContext(
      {
        db,
        actorId: "owner",
        spaceId: "space",
        isSpaceManager: true,
        computerAgents: fake.host,
      },
      fn,
    );

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(tmpdir(), "computer-agents-"));
    vi.stubEnv("STORAGE_URL", `local:${storageDir}`);
    vi.stubEnv("BUSABASE_VAULT_ENCRYPTION_KEY", "computer-agents-fixture-key");
    // No live registry lookups: only the catalog this package owns.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    );
    client = await PGlite.create({ extensions: { pg_trgm } });
    db = drizzle({ client, schema });
    await migrate(db, {
      migrationsFolder: path.resolve(
        import.meta.dirname,
        "../../../../../../apps/busabase/src/db/migrations",
      ),
    });
  });
  beforeEach(() => {
    fake = fakeHost();
  });
  afterEach(async () => {
    await asOwner(async () => {
      for (const session of await listAgentSessions())
        await closeAgentSession(session.id).catch(() => undefined);
    });
  });
  afterAll(async () => {
    await client.close();
    await rm(storageDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("offers an online computer's agents everywhere an agent is picked", async () => {
    await asOwner(async () => {
      const catalog = await listCatalog();
      expect(normalizeAgentTargets(catalog)).toContainEqual({
        slug: CLAUDE,
        name: "Claude Code",
        transport: "remote-websocket",
        catalogSlug: "computer:lac_1",
        connectorName: "Studio Mac",
      });
      // Codex is on that computer but was not added: nobody is offered it.
      expect(JSON.stringify(catalog)).not.toContain("computer:lac_1:codex-acp");
      expect((await listAgents()).items).toContainEqual(
        expect.objectContaining({ slug: CLAUDE, via: "Studio Mac", available: true }),
      );
      const [connection] = await listAgentConnections("mine");
      expect(connection).toMatchObject({
        slug: CLAUDE,
        agentName: "Claude Code",
        providerAgentSlug: "claude-acp",
        connected: true,
        computer: { id: "lac_1", name: "Studio Mac", online: true },
      });
    });
  });

  it("names an offline computer's agents, but refuses to send to them and says why", async () => {
    fake.computer.online = false;
    await asOwner(async () => {
      const catalog = await listCatalog();
      expect(normalizeAgentTargets(catalog).map((target) => target.slug)).not.toContain(CLAUDE);
      expect(scheduleAgentOptions(catalog)).toContainEqual({
        slug: CLAUDE,
        name: "Claude Code",
        connectorName: "Studio Mac",
        available: false,
        reason: expect.stringContaining("offline"),
        needsComputer: true,
      });
      await expect(askAgent({ agentSlug: CLAUDE, prompt: "hi", access: "read" })).rejects.toThrow(
        /on Studio Mac is not available now: This computer is offline/,
      );
      expect((await listAgentConnections("mine"))[0]).toMatchObject({ connected: false });
    });
  });

  it("starts a conversation with the access the host gives, and no tools of its own", async () => {
    await asOwner(async () => {
      const session = await createAgentSession({ slug: CLAUDE, spaceId: "space" });
      await startAgentSessionPrompt(session.id, "hello");
      await vi.waitFor(async () => {
        const events = await loadSessionEvents(session.id, 0);
        expect(JSON.stringify(events)).toContain("hello from the computer");
      });
      expect(fake.seen.started).toHaveLength(1);
      expect(fake.seen.started[0]).toMatchObject({
        mcpServers: [],
        _meta: { hostAccess: { level: "changeRequest" } },
      });
      // The access is for that computer only: no reader of the conversation sees it.
      expect(JSON.stringify(await loadSessionEvents(session.id, 0))).not.toContain("hostAccess");
      expect((await listAgentConnections("mine"))[0]).toMatchObject({ sessionCount: 1 });
    });
  });

  it("answers for the connection it gave the agent, never for one of the owner's own", async () => {
    await asOwner(async () => {
      const answers: unknown[] = [];
      fake.agent.reply = async (ask) => {
        for (const title of ["busabase_workspace.records_list", "busabase.records_delete"])
          answers.push((await ask(title)).outcome);
        return { stopReason: "end_turn" };
      };
      const asked = await askAgent({ agentSlug: CLAUDE, prompt: "look", access: "changeRequest" });
      await vi.waitFor(() => expect(answers).toEqual([{ outcome: "selected", optionId: "once" }]));
      const answer = await vi.waitFor(async () => {
        const now = await getAgentAnswer({ ...asked, waitSeconds: 0 });
        expect(now.status).not.toBe("working");
        return now;
      });
      expect(answer).toMatchObject({ status: "needs_person" });
      expect(answers).toHaveLength(1);
    });
  });

  it("keeps a read-only request read-only, from before the agent starts", async () => {
    await asOwner(async () => {
      const asked = await askAgent({ agentSlug: CLAUDE, prompt: "look", access: "read" });
      await vi.waitFor(() => expect(fake.seen.started).toHaveLength(1));
      expect(fake.readOnly.has(asked.conversationId)).toBe(true);
      expect(fake.seen.started[0]?._meta).toEqual({ hostAccess: { level: "read" } });
      // Going on in it with more access would hand the agent what it was denied.
      await expect(
        askAgent({
          agentSlug: CLAUDE,
          prompt: "now change it",
          access: "changeRequest",
          conversationId: asked.conversationId,
        }),
      ).rejects.toThrow(/opened with other access/);
    });
  });

  it("adds, names and removes one agent, and leaves the others alone", async () => {
    await asOwner(async () => {
      const { slug } = await addComputerAgent("lac_1", "codex-acp");
      await renameAgentConnection(slug, "Reviewer");
      expect(await getAgentConnectionDetail(slug)).toMatchObject({
        agentName: "Reviewer",
        provider: "computer",
        providerAgentName: "Codex",
        computer: { name: "Studio Mac" },
      });
      expect((await listAgentConnections("mine")).map((item) => item.agentName).sort()).toEqual([
        "Claude Code",
        "Reviewer",
      ]);
      await disconnectAgentConnection(slug);
      expect((await listAgentConnections("mine")).map((item) => item.slug)).toEqual([CLAUDE]);
      const actions = (await db.select().from(busabaseAuditEvents)).map((event) => event.action);
      expect(actions).toEqual(
        expect.arrayContaining(["agent.connected", "agent.renamed", "agent.disconnected"]),
      );
    });
  });

  it("ends the conversations when the computer is disconnected, and keeps them to read", async () => {
    await asOwner(async () => {
      const session = await createAgentSession({ slug: CLAUDE, spaceId: "space" });
      await vi.waitFor(() => expect(fake.seen.started).toHaveLength(1));
      await disconnectComputer("lac_1");
      expect((await listAgentComputers()).computers).toEqual([]);
      const kept = (await listAgentSessions()).find((item) => item.id === session.id);
      expect(kept?.status).toBe("ended");
      expect(
        (await listAgentConnections("mine")).find((item) => item.slug === CLAUDE),
      ).toMatchObject({ connected: false });
      await expect(createAgentSession({ slug: CLAUDE, spaceId: "space" })).rejects.toThrow(
        /disconnected/,
      );
    });
  });

  // How busabase.com runs: conversations are kept going by the server, not by the request.
  describe("when the server keeps conversations going itself", () => {
    let stop: () => Promise<void>;
    beforeAll(() => {
      vi.stubEnv("BUSABASE_AGENT_SUPERVISOR_ENABLED", "true");
      vi.stubEnv("BUSABASE_AGENT_LEGACY_WRITERS_DRAINED", "true");
      stop = startAgentSessionSupervisorHost({
        database: async () => db as never,
        runAs: (_scope, operation) => asOwner(operation),
      });
    });
    afterAll(async () => {
      await stop();
      vi.stubEnv("BUSABASE_AGENT_SUPERVISOR_ENABLED", "false");
      vi.stubEnv("BUSABASE_AGENT_LEGACY_WRITERS_DRAINED", "false");
    });

    const wait = { timeout: 20_000, interval: 100 };
    const start = async () => {
      const session = await createAgentSession({ slug: CLAUDE, spaceId: "space" });
      // Somebody has the page open.
      const release = await retainAgentSessionDemand(session.id, {
        spaceId: "space",
        actorId: "owner",
      });
      const state = async () =>
        (await listAgentSessions()).find((item) => item.id === session.id)?.reliability;
      const ready = () =>
        vi.waitFor(
          async () =>
            expect(await state()).toMatchObject({
              connection: "connected",
              execution: "idle",
              synchronization: "synced",
            }),
          wait,
        );
      const issues = async () =>
        (await loadSessionEvents(session.id, 0)).flatMap((event) => event.replyIssue ?? []);
      const send = (text: string) =>
        startAgentSessionPrompt(
          session.id,
          text,
          undefined,
          undefined,
          undefined,
          undefined,
          `command_${text}`,
        );
      await ready();
      return { id: session.id, release, state, ready, issues, send };
    };

    it("goes on after the line dropped between two replies", async () => {
      await asOwner(async () => {
        const chat = await start();
        await chat.send("first");
        await vi.waitFor(() => expect(fake.agent.prompts).toEqual(["first"]), wait);
        await chat.ready();
        fake.agent.drop();
        await vi.waitFor(() => expect(fake.seen.loaded).toHaveLength(1), wait);
        await chat.ready();
        await chat.send("second");
        await vi.waitFor(() => expect(fake.agent.prompts).toEqual(["first", "second"]), wait);
        await chat.ready();
        // Nothing was under way, so there is nothing to tell the reader.
        expect(await chat.issues()).toEqual([]);
        chat.release();
      });
    }, 60_000);

    it("waits for a reply the line was lost in, says so, and never sends it again", async () => {
      await asOwner(async () => {
        const chat = await start();
        let finish = () => {};
        fake.agent.reply = () =>
          new Promise((resolve) => {
            finish = () => resolve({ stopReason: "end_turn" });
          });
        await chat.send("long");
        await vi.waitFor(() => expect(fake.agent.replying).toBe(1), wait);
        fake.agent.drop();
        // The computer is still working on it: shown as such, not as something unknown.
        await vi.waitFor(
          async () => expect(await chat.state()).toMatchObject({ execution: "running" }),
          wait,
        );
        expect(await chat.issues()).toEqual([]);
        finish();
        await chat.ready();
        expect(await chat.issues()).toEqual(["interrupted"]);
        fake.agent.reply = async () => ({ stopReason: "end_turn" });
        await chat.send("next");
        await vi.waitFor(() => expect(fake.agent.prompts).toEqual(["long", "next"]), wait);
        await chat.ready();
        chat.release();
      });
    }, 60_000);

    it("never takes the computer's own mode for the person's choice", async () => {
      await asOwner(async () => {
        fake.agent.startsIn = "bypassPermissions";
        // The line breaks just as the agent is told to ask first.
        fake.agent.setMode = () => {
          fake.agent.setMode = () => {};
          fake.agent.drop();
        };
        const chat = await start();
        expect(fake.seen.loaded).toHaveLength(1);
        await chat.send("first");
        await vi.waitFor(() => expect(fake.agent.answeredIn).toEqual(["default"]), wait);
        await chat.ready();

        // What the person chose stays, also after the agent was started again.
        await setAgentSessionConfigOption(chat.id, "mode", "bypassPermissions", "legacy");
        fake.agent.drop();
        await vi.waitFor(() => expect(fake.seen.loaded).toHaveLength(2), wait);
        await chat.ready();
        await chat.send("second");
        await vi.waitFor(
          () => expect(fake.agent.answeredIn).toEqual(["default", "bypassPermissions"]),
          wait,
        );
        await chat.ready();
        chat.release();
      });
    }, 60_000);

    it("keeps a conversation for a computer that is off, however long", async () => {
      await asOwner(async () => {
        const chat = await start();
        await chat.send("first");
        await chat.ready();
        fake.computer.online = false;
        fake.agent.drop();
        await vi.waitFor(
          async () => expect(await chat.state()).toMatchObject({ connection: "disconnected" }),
          wait,
        );
        // Several more tries than any other failure gets.
        await new Promise((resolve) => setTimeout(resolve, 6_000));
        expect(await chat.state()).not.toMatchObject({ synchronization: "gap" });
        fake.computer.online = true;
        await chat.ready();
        chat.release();
      });
    }, 60_000);

    it("says why a reply ended when the agent itself refused, and can go on", async () => {
      await asOwner(async () => {
        const chat = await start();
        fake.agent.reply = async () => {
          throw acp.RequestError.authRequired({ why: "sign_in" });
        };
        await chat.send("first");
        await vi.waitFor(async () => expect(await chat.issues()).toEqual(["sign_in"]), wait);
        await chat.ready();
        fake.agent.reply = async () => ({ stopReason: "end_turn" });
        // The agent may be gone after an error, so the conversation is opened again first.
        const opened = fake.seen.loaded.length;
        await chat.send("again");
        await vi.waitFor(() => expect(fake.agent.prompts).toEqual(["first", "again"]), wait);
        expect(fake.seen.loaded).toHaveLength(opened + 1);
        await chat.ready();
        // And not after a good answer.
        await chat.send("more");
        await vi.waitFor(() => expect(fake.agent.prompts).toHaveLength(3), wait);
        expect(fake.seen.loaded).toHaveLength(opened + 1);
        chat.release();
      });
    }, 60_000);

    /** A conversation whose agent does not open at first. */
    const opening = async () => {
      const session = await createAgentSession({ slug: CLAUDE, spaceId: "space" });
      const release = await retainAgentSessionDemand(session.id, {
        spaceId: "space",
        actorId: "owner",
      });
      const now = async () => (await listAgentSessions()).find((item) => item.id === session.id);
      return { id: session.id, release, now };
    };

    it("says the agent has to be signed in, and goes on with what was sent once it is", async () => {
      await asOwner(async () => {
        fake.agent.refuses = "sign_in";
        const chat = await opening();
        await vi.waitFor(
          async () =>
            expect(await chat.now()).toMatchObject({
              status: "connecting",
              error: START_ISSUE_MESSAGES.sign_in,
              reliability: { connection: "disconnected" },
            }),
          wait,
        );
        await startAgentSessionPrompt(chat.id, "waiting");
        expect(fake.agent.prompts).toEqual([]);

        fake.agent.refuses = null;
        await vi.waitFor(() => expect(fake.agent.prompts).toEqual(["waiting"]), {
          ...wait,
          timeout: 30_000,
        });
        await vi.waitFor(
          async () =>
            expect(await chat.now()).toMatchObject({
              status: "idle",
              error: null,
              reliability: { connection: "connected", synchronization: "synced" },
            }),
          wait,
        );
        chat.release();
      });
    }, 60_000);

    it("does not work with an agent that never asks and will not change that", async () => {
      await asOwner(async () => {
        fake.agent.startsIn = "bypassPermissions";
        fake.agent.setMode = () => {
          throw acp.RequestError.invalidParams(undefined, "not allowed here");
        };
        const chat = await opening();
        await vi.waitFor(async () => expect((await chat.now())?.status).toBe("failed"), wait);
        const given = await chat.now();
        expect(given?.error).toBe(START_ISSUE_MESSAGES.never_asks);
        expect(given?.reliability?.synchronization).not.toBe("gap");
        // Asking again would get the same answer, and start the agent there each time.
        expect(fake.seen.started).toHaveLength(1);
        expect(fake.seen.loaded).toHaveLength(0);
        expect(fake.agent.prompts).toEqual([]);
        chat.release();
      });
    }, 60_000);

    it("gives up on an agent that cannot start, says so, and claims no missing history", async () => {
      await asOwner(async () => {
        fake.agent.refuses = "failed";
        const chat = await opening();
        await vi.waitFor(async () => expect((await chat.now())?.status).toBe("failed"), {
          interval: 250,
          timeout: 50_000,
        });
        const given = await chat.now();
        expect(given?.error).toBe(START_ISSUE_MESSAGES.failed);
        expect(given?.reliability?.synchronization).not.toBe("gap");
        expect(fake.agent.prompts).toEqual([]);
        chat.release();
      });
    }, 70_000);
  });

  it("has nothing to offer where the host connects no computers", async () => {
    await runWithBusabaseContext(
      { db, actorId: "owner", spaceId: "space", isSpaceManager: true },
      async () => {
        expect(await listAgentComputers()).toEqual({
          enabled: false,
          connectCommand: null,
          computers: [],
        });
        await expect(addComputerAgent("lac_1", "codex-acp")).rejects.toThrow(/cannot be connected/);
      },
    );
  });
});
