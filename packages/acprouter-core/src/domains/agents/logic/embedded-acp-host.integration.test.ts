import { rmSync } from "node:fs";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { runWithMemberContext } from "../../../context";
import { type Database, getDb } from "../../../db";
import { acprouterAgents, acprouterConsumerApiKeys, acprouterMachines } from "../../../db/schema";
import { streamFromWebSocket } from "./acp-ws-stream";
import { upsertBridgedAgent } from "./agents-logic";
import type { ConsumerAcpIdentity } from "./consumer-acp-connection";
import { mintConsumerApiKey, revokeConsumerApiKey } from "./consumer-api-keys-logic";
import {
  closeEmbeddedBridge,
  createEmbeddedAcpHost,
  createLocalSocketPair,
  drainEmbeddedBridges,
  EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE,
  EMBEDDED_BRIDGE_RESTARTING_CLOSE_CODE,
  enrollEmbeddedMachine,
  ensureEmbeddedMachine,
  findEmbeddedMachineByCredential,
  revokeEmbeddedMachineCredentials,
} from "./embedded-acp-host";
import { getMachineBridge } from "./machine-bridge-registry";

const SCRATCH_DIR = ".data/embedded-acp-host-test";

describe("embedded ACP host", () => {
  let db: Database;
  let server: WebSocketServer;
  let port: number;
  const allowed = new Set<string>();
  /** Computers whose product keeps connections open between messages. */
  const keeping = new Set<string>();
  const host = createEmbeddedAcpHost({ channelPrefix: "test:embedded-acp:" });
  /** The same, for a product that keeps a conversation's connection between messages. */
  const keepingHost = createEmbeddedAcpHost({
    channelPrefix: "test:embedded-acp:",
    closeConsumersWithComputer: true,
  });

  beforeAll(async () => {
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
    process.env.PG_DATABASE_URL = `pglite://${SCRATCH_DIR}`;
    delete process.env.REDIS_URL;
    db = await getDb({
      migrationsFolder: path.resolve(
        __dirname,
        "../../../../../../apps/acprouter/src/db/migrations",
      ),
    });
    server = new WebSocketServer({ port: 0 });
    port = (server.address() as { port: number }).port;
    server.on("connection", (client, request) => {
      const machineId = new URL(request.url ?? "", "http://x").searchParams.get("machineId") ?? "";
      const header = request.headers.authorization?.replace(/^Bearer /, "");
      void (keeping.has(machineId) ? keepingHost : host).acceptBridge(db, {
        machineId,
        client,
        credential: header ? { presentation: "header", value: header } : { presentation: "none" },
        isAllowed: async () => allowed.has(machineId),
      });
    });
  });

  afterAll(() => {
    server?.close();
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
  });

  /** A connected computer that answers every prompt and records what each session was given. */
  async function connectComputer(machineId: string, ownerId: string) {
    await ensureEmbeddedMachine(db, { machineId, ownerId, label: "laptop" });
    allowed.add(machineId);
    const started: acp.NewSessionRequest[] = [];
    let sessions = 0;
    const app = acp
      .agent({ name: "computer" })
      .onRequest(acp.methods.agent.initialize, () => ({
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        authMethods: [],
      }))
      .onRequest(acp.methods.agent.session.new, (ctx) => {
        started.push(ctx.params);
        sessions += 1;
        return { sessionId: `${machineId}-s${sessions}` };
      })
      .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
        if (ctx.params.prompt.some((block) => block.type === "text" && block.text === "hang"))
          return new Promise<never>(() => {});
        if (ctx.params.prompt.some((block) => block.type === "text" && block.text === "slow"))
          await new Promise((resolve) => setTimeout(resolve, 1_500));
        await ctx.client.notify(acp.methods.client.session.update, {
          sessionId: ctx.params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "hello from the laptop" },
          },
        });
        return { stopReason: "end_turn" as const };
      });
    const socket = new WebSocket(`ws://127.0.0.1:${port}?machineId=${machineId}`);
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
    );
    socket.once("open", () => app.connect(streamFromWebSocket(socket)));
    await expect.poll(() => Boolean(getMachineBridge(machineId))).toBe(true);
    return { socket, started, closed };
  }

  async function identityFor(machineId: string, ownerId: string): Promise<ConsumerAcpIdentity> {
    await upsertBridgedAgent(db, {
      ownerId,
      machineId,
      registrySlug: "codex-acp",
      label: "Codex",
      cwd: null,
      detectedVersion: null,
      status: "connected",
    });
    const [agent] = await db
      .select({ id: acprouterAgents.id })
      .from(acprouterAgents)
      .where(
        and(
          eq(acprouterAgents.machineId, machineId),
          eq(acprouterAgents.registrySlug, "codex-acp"),
        ),
      );
    if (!agent) throw new Error("no agent");
    const minted = await runWithMemberContext({ db, ownerId }, () =>
      mintConsumerApiKey(db, agent.id, "in-process", "http://embedded.invalid"),
    );
    return { agentId: agent.id, keyId: minted.key.id, ownerId };
  }

  function open(identity: ConsumerAcpIdentity, from = host) {
    let text = "";
    const connection = acp
      .client({ name: "product" })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        const { update } = params;
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text")
          text += update.content.text;
      })
      .connect(from.connectConsumer(db, identity));
    const initialize = () =>
      connection.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
    return { connection, initialize, text: () => text };
  }

  it("runs a conversation on a connected computer from this process, without a key or an address", async () => {
    const computer = await connectComputer("m-local", "usr_1");
    const identity = await identityFor("m-local", "usr_1");
    const { connection, initialize, text } = open(identity);
    await initialize();
    const { sessionId } = await connection.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
      _meta: { hostAccess: { key: "k" } },
    });
    // The computer gets what the product sent for this conversation, and nothing else.
    expect(computer.started[0]?._meta).toEqual({
      registrySlug: "codex-acp",
      hostAccess: { key: "k" },
    });
    const result = await connection.agent.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text: "hi" }],
    });
    expect(result.stopReason).toBe("end_turn");
    expect(text()).toBe("hello from the laptop");

    // Revoking the row ends the open channel, though it never carried a key.
    await runWithMemberContext({ db, ownerId: "usr_1" }, () =>
      revokeConsumerApiKey(db, identity.keyId),
    );
    await connection.closed.catch(() => undefined);
    expect(connection.signal.aborted).toBe(true);
    await expect(open(identity).initialize()).rejects.toThrow();
    computer.socket.close();
  });

  it("refuses an identity whose row names another owner or another agent", async () => {
    const computer = await connectComputer("m-owner", "usr_2");
    const identity = await identityFor("m-owner", "usr_2");
    await expect(open({ ...identity, ownerId: "usr_other" }).initialize()).rejects.toThrow();
    await expect(open({ ...identity, agentId: "agt_other" }).initialize()).rejects.toThrow();
    await expect(open(identity).initialize()).resolves.toMatchObject({
      agentCapabilities: { loadSession: true },
    });
    computer.socket.close();
  });

  it("reports a computer that is not connected instead of waiting for it", async () => {
    const computer = await connectComputer("m-offline", "usr_3");
    const identity = await identityFor("m-offline", "usr_3");
    computer.socket.close();
    await expect.poll(() => Boolean(getMachineBridge("m-offline"))).toBe(false);
    const { connection, initialize } = open(identity);
    await initialize();
    await expect(
      connection.agent.request(acp.methods.agent.session.new, { cwd: "/", mcpServers: [] }),
    ).rejects.toThrow(/connect/i);
  });

  it("ends a kept connection with the computer's line, after telling the message under way", async () => {
    const computer = await connectComputer("m-restart", "usr_5");
    const identity = await identityFor("m-restart", "usr_5");
    const kept = open(identity, keepingHost);
    const plain = open(identity);
    await Promise.all([kept.initialize(), plain.initialize()]);
    const { sessionId } = await kept.connection.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    const message = kept.connection.agent.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text: "hang" }],
    });
    let openWhenTold: boolean | undefined;
    const told = message.catch((error: unknown) => {
      openWhenTold = !kept.connection.signal.aborted;
      return error;
    });
    computer.socket.close();

    // The agent's own error, not merely "connection closed".
    expect(await told).toBeInstanceOf(acp.RequestError);
    expect(openWhenTold).toBe(true);
    await kept.connection.closed.catch(() => undefined);
    // A product that opens one connection per message is not affected.
    expect(plain.connection.signal.aborted).toBe(false);
    plain.connection.close();
  });

  it("keeps its line when news of an older one elsewhere arrives late", async () => {
    const handlers = new Map<string, (message: unknown) => void>();
    createEmbeddedAcpHost({
      channelPrefix: "test:late-news:",
      closeConsumersWithComputer: true,
      bus: {
        enabled: () => true,
        ready: async () => {},
        on: (channel, handler) => {
          handlers.set(channel, handler);
          return () => handlers.delete(channel);
        },
        publish: async () => true,
      },
    }).connectConsumer(db, { agentId: "agt_none", keyId: "cak_none", ownerId: "usr_late" });
    await expect.poll(() => handlers.has("machine-moved")).toBe(true);
    const moved = (at: number) =>
      handlers.get("machine-moved")?.({ machineId: "m-late", podId: "another", at });

    await connectComputer("m-late", "usr_late");
    await expect.poll(() => getMachineBridge("m-late")?.connection).toBeDefined();
    moved(Date.now() - 60_000);
    expect(getMachineBridge("m-late")).toBeDefined();
    moved(Date.now() + 1);
    expect(getMachineBridge("m-late")).toBeUndefined();
  });

  it("moves a kept connection off a line that only looks alive when the computer dials again", async () => {
    keeping.add("m-woke-up");
    const first = await connectComputer("m-woke-up", "usr_6");
    const identity = await identityFor("m-woke-up", "usr_6");
    const kept = open(identity, keepingHost);
    await kept.initialize();
    const firstLine = getMachineBridge("m-woke-up")?.connection;

    // The first socket never closes: nobody told this side that the laptop slept.
    const second = await connectComputer("m-woke-up", "usr_6");
    await expect.poll(() => getMachineBridge("m-woke-up")?.connection).not.toBe(firstLine);
    await kept.connection.closed.catch(() => undefined);
    expect(first.socket.readyState).toBe(WebSocket.OPEN);

    const again = open(identity, keepingHost);
    await again.initialize();
    await again.connection.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    expect([first.started.length, second.started.length]).toEqual([0, 1]);

    // The old socket ending much later changes nothing for the new one.
    first.socket.close();
    await first.closed;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(again.connection.signal.aborted).toBe(false);
    const [row] = await db
      .select({ status: acprouterMachines.status })
      .from(acprouterMachines)
      .where(eq(acprouterMachines.id, "m-woke-up"));
    expect(row?.status).toBe("online");
    again.connection.close();
  });

  it("hands its computers over when the server stops: idle ones at once, a reply first", async () => {
    const ask = async (machineId: string, text: string) => {
      const computer = await connectComputer(machineId, "usr_drain");
      const { connection, initialize } = open(await identityFor(machineId, "usr_drain"));
      await initialize();
      const { sessionId } = await connection.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      const order: string[] = [];
      void computer.closed.then(() => order.push("line closed"));
      const reply = connection.agent
        .request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text }],
        })
        .then(
          ({ stopReason }) => order.push(stopReason),
          () => order.push("cut off"),
        );
      return { ...computer, order, reply };
    };
    const idle = await connectComputer("m-drain-idle", "usr_drain");
    const slow = await ask("m-drain-slow", "slow");
    const stuck = await ask("m-drain-stuck", "hang");
    await expect.poll(() => getMachineBridge("m-drain-stuck")?.prompts).toBe(1);
    await expect.poll(() => getMachineBridge("m-drain-slow")?.prompts).toBe(1);
    try {
      const drained = drainEmbeddedBridges(3_000);
      expect((await idle.closed).code).toBe(EMBEDDED_BRIDGE_RESTARTING_CLOSE_CODE);
      expect(slow.order).toEqual([]);

      // Nothing new comes in while it stops.
      allowed.add("m-drain-late");
      const late = new WebSocket(`ws://127.0.0.1:${port}?machineId=m-drain-late`);
      const code = await new Promise((resolve) => late.once("close", resolve));
      expect(code).toBe(EMBEDDED_BRIDGE_RESTARTING_CLOSE_CODE);

      await Promise.all([slow.reply, slow.closed]);
      expect(slow.order).toEqual(["end_turn", "line closed"]);
      expect(stuck.order).toEqual([]);
      // One that never ends does not hold the server.
      await drained;
      expect((await stuck.closed).code).toBe(EMBEDDED_BRIDGE_RESTARTING_CLOSE_CODE);
    } finally {
      Reflect.deleteProperty(globalThis, "__acprouterEmbeddedBridgesDraining");
    }
  });

  it("ends a removed computer's bridge with the code that stops it redialing", async () => {
    const computer = await connectComputer("m-removed", "usr_4");
    allowed.delete("m-removed");
    closeEmbeddedBridge("m-removed", "Computer removed");
    expect(await computer.closed).toEqual({
      code: EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE,
      reason: "Computer removed",
    });
  });

  it("lets a computer in only with the credential of its latest enrolment", async () => {
    const enroll = () =>
      enrollEmbeddedMachine(db, {
        machineId: "m-enrolled",
        ownerId: "usr_7",
        label: "Studio",
        platform: "darwin",
        cliVersion: "1.0.0",
      });
    allowed.add("m-enrolled");
    const dial = (credential?: string) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}?machineId=m-enrolled`, {
        headers: credential ? { authorization: `Bearer ${credential}` } : {},
      });
      const closed = new Promise<number>((resolve) => socket.once("close", resolve));
      socket.once("open", () =>
        acp
          .agent({ name: "computer" })
          .onRequest(acp.methods.agent.initialize, () => ({
            protocolVersion: acp.PROTOCOL_VERSION,
            agentCapabilities: {},
          }))
          .connect(streamFromWebSocket(socket)),
      );
      return { socket, closed };
    };
    const first = await enroll();
    expect(await dial().closed).toBe(EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE);
    expect(await dial("abc_wrong").closed).toBe(EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE);

    const second = await enroll();
    expect(second.credential).not.toBe(first.credential);
    expect(await dial(first.credential).closed).toBe(EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE);
    expect(await findEmbeddedMachineByCredential(db, first.credential)).toBeNull();
    expect(await findEmbeddedMachineByCredential(db, second.credential)).toEqual({
      machineId: "m-enrolled",
      ownerId: "usr_7",
    });

    const live = dial(second.credential);
    await expect.poll(() => Boolean(getMachineBridge("m-enrolled"))).toBe(true);
    await revokeEmbeddedMachineCredentials(db, "m-enrolled");
    await host.closeMachine("m-enrolled", "Disconnected");
    expect(await live.closed).toBe(EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE);
    expect(await dial(second.credential).closed).toBe(EMBEDDED_BRIDGE_ACCESS_ENDED_CLOSE_CODE);

    // Somebody else naming the same machine changes nothing about it.
    await expect(
      enrollEmbeddedMachine(db, {
        machineId: "m-enrolled",
        ownerId: "usr_8",
        label: "Stolen",
        platform: null,
        cliVersion: null,
      }),
    ).rejects.toThrow("another owner");
    const [row] = await db
      .select({ label: acprouterMachines.label })
      .from(acprouterMachines)
      .where(eq(acprouterMachines.id, "m-enrolled"));
    expect(row?.label).toBe("Studio");
  });

  it("never adopts another owner's computer", async () => {
    await ensureEmbeddedMachine(db, { machineId: "m-taken", ownerId: "usr_5", label: "one" });
    await expect(
      ensureEmbeddedMachine(db, { machineId: "m-taken", ownerId: "usr_6", label: "two" }),
    ).rejects.toThrow("another owner");
    const [row] = await db
      .select({ ownerId: acprouterMachines.ownerId })
      .from(acprouterMachines)
      .where(eq(acprouterMachines.id, "m-taken"));
    expect(row?.ownerId).toBe("usr_5");
  });

  it("keeps the key row's secret out of reach: only its hash is stored", async () => {
    const identity = await identityFor("m-taken", "usr_5");
    const [row] = await db
      .select()
      .from(acprouterConsumerApiKeys)
      .where(eq(acprouterConsumerApiKeys.id, identity.keyId));
    expect(JSON.stringify(row)).not.toMatch(/Bearer|sk_/);
  });
});

describe("createLocalSocketPair", () => {
  it("delivers in order, and closing one end closes both once", async () => {
    const [a, b] = createLocalSocketPair();
    const seen: unknown[] = [];
    b.on("message", (data) => seen.push(data));
    b.on("close", (code) => seen.push(`b:${code}`));
    a.on("close", (code) => seen.push(`a:${code}`));
    a.send("1");
    a.send("2");
    a.close(4000, "done");
    b.close(1000, "too late");
    a.send("3");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(seen).toEqual(["1", "2", "a:4000", "b:4000"]);
    expect(b.readyState).not.toBe(1);
  });
});
