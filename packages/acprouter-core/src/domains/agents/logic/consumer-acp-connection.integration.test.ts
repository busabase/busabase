import { rmSync } from "node:fs";
import path from "node:path";
import { agentTurnFailureData } from "@acprouter/contract";
import * as acp from "@agentclientprotocol/sdk";
import { AcpServer } from "@agentclientprotocol/sdk/experimental/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { runWithMemberContext } from "../../../context";
import { type Database, getDb } from "../../../db";
import {
  acprouterAgentSessionEvents,
  acprouterAgentSessions,
  acprouterAgents,
  acprouterConsumerApiKeys,
  acprouterMachines,
} from "../../../db/schema";
import { streamFromWebSocket } from "./acp-ws-stream";
import { listAgents } from "./agents-logic";
import { createConsumerAcpAgentApp, resolveConsumerAcpAuth } from "./consumer-acp-connection";
import { mintConsumerApiKey } from "./consumer-api-keys-logic";
import { acceptMachineBridgeConnection } from "./machine-bridge-connection";
import { getMachineBridge } from "./machine-bridge-registry";
import { mintEnrollmentToken, redeemEnrollmentToken } from "./machines-logic";

const SCRATCH_DIR = ".data/consumer-acp-connection-test";

/**
 * Proves task #14's actual deliverable: a real external ACP consumer,
 * speaking real ACP over a real WebSocket to `wss://.../api/acp?agentId=...`,
 * driving a real `bridged` agent end to end — `initialize` → `session/new` →
 * `session/prompt`, including a real `session/request_permission` round trip
 * answered by the CONSUMER'S OWN `ctx.client`, not the dashboard's queue.
 *
 * Mirrors `machine-bridge-connection.integration.test.ts`'s house style: a
 * bare `WebSocketServer` driving the same functions the real Next.js route
 * (`apps/acprouter/src/app/api/acp/route.ts`) calls, a fake in-process ACP
 * agent standing in for a real bridged machine (same fixture shape as that
 * file's `buildFakeMachineAgent`, extended with a real `session/new`/
 * `session/prompt` implementation), and a real consumer-side `acp.client()`
 * app standing in for Zed/Busabase/a script — nothing about the ACP
 * transport, the credential check, or the relay is mocked.
 */
describe("createConsumerAcpAgentApp / resolveConsumerAcpAuth", () => {
  let db: Database;
  let bridgeWss: WebSocketServer;
  let bridgePort: number;
  let consumerWss: WebSocketServer;
  let consumerPort: number;
  let hostAuthorized = true;
  let hostChecks = 0;

  beforeAll(async () => {
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
    process.env.PG_DATABASE_URL = `pglite://${SCRATCH_DIR}`;
    db = await getDb({
      migrationsFolder: path.resolve(
        __dirname,
        "../../../../../../apps/acprouter/src/db/migrations",
      ),
    });

    // The machine-bridge leg (task #7) — sets up a real `bridged` agent this
    // test's consumer will drive.
    bridgeWss = new WebSocketServer({ port: 0 });
    bridgePort = (bridgeWss.address() as { port: number }).port;
    bridgeWss.on("connection", (socket, req) => {
      const machineId = new URL(req.url ?? "", "http://localhost").searchParams.get("machineId");
      acceptMachineBridgeConnection(Promise.resolve(db), machineId, socket);
    });

    // The new consumer-facing leg (task #14) — the SAME call
    // `apps/acprouter/src/app/api/acp/route.ts`'s `UPGRADE` makes, against a
    // bare `WebSocketServer` instead of `next-ws` (a `WebSocketServer`'s
    // `connection` socket is already open/upgraded the same way `next-ws`
    // hands `UPGRADE` an already-open socket — same same-tick contract).
    consumerWss = new WebSocketServer({ port: 0 });
    consumerPort = (consumerWss.address() as { port: number }).port;
    consumerWss.on("connection", (socket, req) => {
      const url = new URL(req.url ?? "", "http://localhost");
      const request = new Request(url, {
        headers: req.headers.authorization ? { authorization: req.headers.authorization } : {},
      });
      const dbPromise = Promise.resolve(db);
      const identityPromise = resolveConsumerAcpAuth(dbPromise, request);
      const server = new AcpServer({
        agent: createConsumerAcpAgentApp(dbPromise, identityPromise, undefined, async () => {
          hostChecks++;
          return hostAuthorized;
        }),
      });
      server.prepareWebSocketUpgrade().accept(socket);
    });
  });

  afterAll(async () => {
    bridgeWss.close();
    consumerWss.close();
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    hostAuthorized = true;
    await db.delete(acprouterConsumerApiKeys);
    await db.delete(acprouterAgentSessionEvents);
    await db.delete(acprouterAgentSessions);
    await db.delete(acprouterAgents);
    await db.delete(acprouterMachines);
  });

  async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`condition not met within ${timeoutMs}ms`);
  }

  /** A real ACP AGENT app standing in for a bridged machine's CLI — implements enough of `session/new`/`session/prompt` (including a mid-turn permission round trip) to drive this test end to end. */
  function buildFakeBridgedMachine(
    sessionId: string,
    promptCapabilities?: acp.PromptCapabilities,
  ): acp.AgentApp {
    let cancelHeldPrompt: (() => void) | undefined;
    return acp
      .agent({ name: "fake-cli" })
      .onRequest(acp.methods.agent.initialize, () => ({
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: { loadSession: false },
        authMethods: [],
        _meta: {
          registrySlug: "claude-acp",
          cwd: "/home/user/projects/demo",
          detectedVersion: "1.4.0",
          authState: "ok",
          authDetail: null,
        },
      }))
      .onRequest(acp.methods.agent.session.new, () => ({
        sessionId,
        ...(promptCapabilities ? { _meta: { promptCapabilities } } : {}),
      }))
      .onNotification(acp.methods.agent.session.cancel, (ctx) => {
        machineCancellations.push(ctx.params.sessionId);
        cancelHeldPrompt?.();
      })
      .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
        machinePrompts.push(ctx.params.prompt);
        const [first] = ctx.params.prompt;
        if (first?.type === "text" && first.text === "signed-out")
          throw acp.RequestError.authRequired(agentTurnFailureData("sign_in"));
        if (first?.type === "text" && first.text === "usage-limit")
          throw new acp.RequestError(
            -32003,
            "Limit reached for /home/private",
            agentTurnFailureData("usage_limit"),
          );
        // No reason from the bridge: the agent may have been lost midway.
        if (first?.type === "text" && first.text === "unmarked")
          throw new acp.RequestError(-32000, "Authentication required");
        const outcome = await ctx.client.request(acp.methods.client.session.requestPermission, {
          sessionId: ctx.params.sessionId,
          toolCall: {
            toolCallId: "tc_consumer_e2e",
            title: "run `echo hi`",
            kind: "execute",
            status: "pending",
          },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        });
        machinePermissionOutcomes.push(outcome);
        if (
          ctx.params.prompt.some(
            (block) => block.type === "text" && block.text === "hold-until-stop",
          )
        ) {
          await new Promise<void>((resolve) => {
            cancelHeldPrompt = resolve;
            machineHeldSessions.add(ctx.params.sessionId);
          });
          machineHeldSessions.delete(ctx.params.sessionId);
          cancelHeldPrompt = undefined;
          return { stopReason: "cancelled" };
        }
        if (
          ctx.params.prompt.some(
            (block) => block.type === "text" && block.text === "parallel-permissions",
          )
        ) {
          machineParallelPermissionOutcomes = await Promise.all(
            ["first", "second"].map((name) =>
              ctx.client.request(acp.methods.client.session.requestPermission, {
                sessionId: ctx.params.sessionId,
                toolCall: { toolCallId: name, title: name, status: "pending" },
                options: [{ optionId: `allow-${name}`, name: "Allow", kind: "allow_once" }],
                _meta: { original: name },
              }),
            ),
          );
        }
        if (
          ctx.params.prompt.some(
            (block) => block.type === "text" && block.text === "form-questions",
          )
        ) {
          machineFormOutcomes = await Promise.all(
            ["first", "second"].map((name) =>
              ctx.client.request("elicitation/create", {
                sessionId: ctx.params.sessionId,
                mode: "form",
                message: `Question ${name}`,
                requestedSchema: {
                  type: "object",
                  properties: { answer: { type: "string", title: name } },
                  required: ["answer"],
                },
                _meta: { original: name },
              }),
            ),
          );
        }
        await ctx.client.notify(acp.methods.client.session.update, {
          sessionId: ctx.params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PONG" } },
        });
        return { stopReason: "end_turn" };
      });
  }

  let machinePermissionOutcomes: acp.RequestPermissionResponse[] = [];
  let machineFormOutcomes: acp.CreateElicitationResponse[] = [];
  let machineParallelPermissionOutcomes: acp.RequestPermissionResponse[] = [];
  let machineCancellations: string[] = [];
  const machinePrompts: acp.ContentBlock[][] = [];
  const machineHeldSessions = new Set<string>();

  async function connectFakeBridgedMachine(
    ownerId = "local",
    sessionId = "sess_consumer_e2e_1",
    promptCapabilities?: acp.PromptCapabilities,
  ): Promise<string> {
    return runWithMemberContext({ db, ownerId }, async () => {
      const minted = await mintEnrollmentToken(db, {}, "http://example.test");
      const redeemed = await redeemEnrollmentToken(db, {
        token: minted.token,
        label: "test-machine",
      });

      const cliSocket = new WebSocket(
        `ws://127.0.0.1:${bridgePort}?machineId=${redeemed.machineId}`,
      );
      const agentApp = buildFakeBridgedMachine(sessionId, promptCapabilities);
      await new Promise<acp.AgentConnection>((resolve, reject) => {
        cliSocket.once("open", () => resolve(agentApp.connect(streamFromWebSocket(cliSocket))));
        cliSocket.once("error", reject);
      });

      await waitFor(async () => {
        const agents = await listAgents(db);
        return agents.some((a) => a.machineId === redeemed.machineId);
      });
      const agents = await listAgents(db);
      const agent = agents.find((a) => a.machineId === redeemed.machineId);
      if (!agent) throw new Error("fake bridged agent never reported in");
      return agent.id;
    });
  }

  async function connectConsumer(
    agentId: string,
    rawKey: string,
    onElicitation?: (
      request: acp.CreateElicitationRequest,
    ) => Promise<acp.CreateElicitationResponse>,
    onPermission?: (
      request: acp.RequestPermissionRequest,
    ) => Promise<acp.RequestPermissionResponse>,
  ) {
    const socket = new WebSocket(`ws://127.0.0.1:${consumerPort}?agentId=${agentId}`, {
      headers: { authorization: `Bearer ${rawKey}` },
    });
    const stream = await new Promise<ReturnType<typeof streamFromWebSocket>>((resolve, reject) => {
      socket.once("open", () => resolve(streamFromWebSocket(socket)));
      socket.once("error", reject);
    });
    return {
      client: acp
        .client({ name: "tenant-test-consumer" })
        .onRequest(acp.methods.client.session.requestPermission, ({ params }) =>
          onPermission
            ? onPermission(params)
            : {
                outcome: { outcome: "selected" as const, optionId: "allow" },
              },
        )
        .onRequest("elicitation/create", ({ params }) =>
          onElicitation ? onElicitation(params) : { action: "decline" as const },
        )
        .connect(stream),
      socket,
    };
  }

  it.each(["tenant-a", "tenant-b"])(
    "rejects a valid key used with another agent belonging to %s",
    async (otherOwner) => {
      const agentId = await connectFakeBridgedMachine("tenant-a");
      const otherAgentId = await connectFakeBridgedMachine(otherOwner);
      const minted = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
        mintConsumerApiKey(db, agentId, "agent-a key", "http://127.0.0.1:15420"),
      );
      const { client, socket } = await connectConsumer(otherAgentId, minted.rawKey);
      await expect(
        client.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
        }),
      ).rejects.toBeTruthy();
      client.close();
      socket.close();
    },
  );

  it.each([true, false])(
    "uses the native session's image support (%s) across real consumer and bridge WebSockets",
    async (supported) => {
      const ownerId = "image-owner";
      const agentId = await connectFakeBridgedMachine(ownerId, `image-session-${supported}`, {
        image: supported,
      });
      const minted = await runWithMemberContext({ db, ownerId }, () =>
        mintConsumerApiKey(db, agentId, "image key", "http://127.0.0.1:15420"),
      );
      const { client, socket } = await connectConsumer(agentId, minted.rawKey);
      try {
        const initialized = await client.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
        });
        expect(initialized.agentCapabilities?.promptCapabilities?.image).toBe(true);
        const created = await client.agent.request(acp.methods.agent.session.new, {
          cwd: "/",
          mcpServers: [],
        });
        expect(created._meta?.promptCapabilities).toEqual({ image: supported });
        const prompt: acp.ContentBlock[] = [
          { type: "text", text: "Read the uploaded image" },
          {
            type: "image",
            data: Buffer.from("image-content").toString("base64"),
            mimeType: "image/png",
          },
          { type: "text", text: "Describe only what you can see" },
        ];
        const before = machinePrompts.length;
        const result = client.agent.request(acp.methods.agent.session.prompt, {
          sessionId: created.sessionId,
          prompt,
        });
        if (supported) {
          await expect(result).resolves.toEqual({ stopReason: "end_turn" });
          expect(machinePrompts.at(-1)).toEqual(prompt);
        } else {
          await expect(result).rejects.toBeTruthy();
          expect(machinePrompts.length).toBe(before);
        }
      } finally {
        client.close();
        socket.close();
      }
    },
  );

  it.each(["tenant-a", "tenant-b"])(
    "isolates concurrent sessions and rejects foreign prompt/cancel for owner %s",
    async (otherOwner) => {
      machineCancellations = [];
      const agentA = await connectFakeBridgedMachine("tenant-a", "session-a");
      const agentB = await connectFakeBridgedMachine(otherOwner, "session-b");
      const mintedA = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
        mintConsumerApiKey(db, agentA, "agent-a key", "http://127.0.0.1:15420"),
      );
      const mintedB = await runWithMemberContext({ db, ownerId: otherOwner }, () =>
        mintConsumerApiKey(db, agentB, "agent-b key", "http://127.0.0.1:15420"),
      );
      const a = await connectConsumer(agentA, mintedA.rawKey);
      const b = await connectConsumer(agentB, mintedB.rawKey);
      await Promise.all(
        [a.client, b.client].map((client) =>
          client.agent.request(acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: {},
          }),
        ),
      );
      const created = await Promise.all(
        [a.client, b.client].map((client) =>
          client.agent.request(acp.methods.agent.session.new, { cwd: "/", mcpServers: [] }),
        ),
      );
      expect(created.map((result) => result.sessionId)).toEqual(["session-a", "session-b"]);
      await expect(
        a.client.agent.request(acp.methods.agent.session.prompt, {
          sessionId: "session-b",
          prompt: [{ type: "text", text: "must not reach agent B" }],
        }),
      ).rejects.toBeTruthy();
      await a.client.agent.notify(acp.methods.agent.session.cancel, { sessionId: "session-b" });
      // Drain the async notification's ownership lookup before checking effects.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const [foreignSession] = await db
        .select()
        .from(acprouterAgentSessions)
        .where(eq(acprouterAgentSessions.id, "session-b"));
      expect(foreignSession.status).toBe("active");
      expect(machineCancellations).toEqual([]);
      await b.client.agent.notify(acp.methods.agent.session.cancel, { sessionId: "session-b" });
      await waitFor(async () => machineCancellations.length > 0);
      expect(machineCancellations).toEqual(["session-b"]);
      const [stopped] = await db
        .select()
        .from(acprouterAgentSessions)
        .where(eq(acprouterAgentSessions.id, "session-b"));
      expect(stopped.status).not.toBe("ended");
      expect(stopped.endedAt).toBeNull();
      for (const { client, socket } of [a, b]) {
        client.close();
        socket.close();
      }
    },
  );

  it.each([
    [{ code: -32000, message: "You are out of credits" }, "usage_limit"],
    [{ code: -32000, message: "Please log in" }, "sign_in"],
    [{ code: -32603, message: "Internal error" }, "failed"],
    [
      { code: -32603, message: "Still downloading", data: { reason: "agent_downloading" } },
      "failed",
    ],
  ])("says why a conversation could not be opened: %o", async (shape, agentTurnFailure) => {
    const agentId = await connectFakeBridgedMachine("tenant-a", `refused-${shape.message}`);
    const [agent] = await db.select().from(acprouterAgents).where(eq(acprouterAgents.id, agentId));
    const key = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
      mintConsumerApiKey(db, agentId, "consumer", "http://localhost"),
    );
    const bridge = getMachineBridge(agent.machineId as string);
    if (!bridge) throw new Error("no bridge");
    // Same shape as the SDK's RequestError, but not an instance of this copy's class.
    const foreign = Object.assign(new Error(shape.message), { name: "RequestError", ...shape });
    vi.spyOn(bridge.connection.agent, "request").mockRejectedValueOnce(foreign);
    const { client, socket } = await connectConsumer(agentId, key.rawKey);
    try {
      await client.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      await expect(
        client.agent.request(acp.methods.agent.session.new, { cwd: "/", mcpServers: [] }),
      ).rejects.toMatchObject({
        code: shape.code,
        data: { ...("data" in shape ? shape.data : {}), agentTurnFailure },
      });
    } finally {
      client.close();
      socket.close();
    }
  });
  it.each([
    ["signed-out", { code: -32000, data: { agentTurnFailure: "sign_in" } }],
    [
      "usage-limit",
      {
        code: -32603,
        message: "The agent ended this turn with an error.",
        data: { agentTurnFailure: "usage_limit" },
      },
    ],
    ["unmarked", { code: -32603, message: "Internal error" }],
  ])("reports a refused turn to the consumer as what it was: %s", async (text, expected) => {
    const agentId = await connectFakeBridgedMachine("tenant-a", `refused-${text}`);
    const key = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
      mintConsumerApiKey(db, agentId, "consumer", "http://localhost"),
    );
    const { client, socket } = await connectConsumer(agentId, key.rawKey);
    try {
      await client.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      const { sessionId } = await client.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      await expect(
        client.agent.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text }],
        }),
      ).rejects.toMatchObject(expected);
    } finally {
      client.close();
      socket.close();
    }
  });
  it("binds sessions to the creating consumer and preserves the session after stop", async () => {
    machineCancellations = [];
    const agentId = await connectFakeBridgedMachine("tenant-a", "bound-consumer-session");
    const [keyA, keyB] = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
      Promise.all([
        mintConsumerApiKey(db, agentId, "consumer A", "http://localhost"),
        mintConsumerApiKey(db, agentId, "consumer B", "http://localhost"),
      ]),
    );
    const a = await connectConsumer(agentId, keyA.rawKey);
    const b = await connectConsumer(agentId, keyB.rawKey);
    try {
      for (const connection of [a, b])
        await connection.client.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
        });
      const { sessionId } = await a.client.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      const [stored] = await db
        .select()
        .from(acprouterAgentSessions)
        .where(eq(acprouterAgentSessions.id, sessionId));
      expect(stored.consumerId).toBe(keyA.key.id);
      await expect(
        b.client.agent.request(acp.methods.agent.session.load, {
          sessionId,
          cwd: "/",
          mcpServers: [],
        }),
      ).rejects.toBeTruthy();
      await expect(
        b.client.agent.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: "foreign" }],
        }),
      ).rejects.toBeTruthy();
      await expect(
        b.client.agent.request(acp.methods.agent.session.setMode, { sessionId, modeId: "unsafe" }),
      ).rejects.toBeTruthy();
      await expect(
        b.client.agent.request(acp.methods.agent.session.setConfigOption, {
          sessionId,
          configId: "model",
          value: "other",
        }),
      ).rejects.toBeTruthy();
      await b.client.agent.notify(acp.methods.agent.session.cancel, { sessionId });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(machineCancellations).toEqual([]);
      await a.client.agent.notify(acp.methods.agent.session.cancel, { sessionId });
      await waitFor(async () => machineCancellations.length === 1);
      const response = await a.client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "continue after stop" }],
      });
      expect(response.stopReason).toBe("end_turn");
      const [continued] = await db
        .select()
        .from(acprouterAgentSessions)
        .where(eq(acprouterAgentSessions.id, sessionId));
      expect(continued.status).not.toBe("ended");
      await db
        .update(acprouterConsumerApiKeys)
        .set({ revokedAt: new Date() })
        .where(eq(acprouterConsumerApiKeys.id, keyA.key.id));
      await expect(
        a.client.agent.request(acp.methods.agent.session.load, {
          sessionId,
          cwd: "/",
          mcpServers: [],
        }),
      ).rejects.toBeTruthy();
    } finally {
      for (const connection of [a, b]) {
        connection.client.close();
        connection.socket.close();
      }
    }
  });

  it("forwards parallel typed forms with their original schema and distinct RPC answers", async () => {
    const agentId = await connectFakeBridgedMachine("tenant-a", "form-consumer-session");
    const key = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
      mintConsumerApiKey(db, agentId, "forms", "http://localhost"),
    );
    const seen: acp.CreateElicitationRequest[] = [];
    const consumer = await connectConsumer(agentId, key.rawKey, async (request) => {
      seen.push(request);
      return { action: "accept", content: { answer: String(request._meta?.original) } };
    });
    try {
      await consumer.client.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { elicitation: { form: {} } },
      });
      const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
        cwd: "/ignored",
        mcpServers: [],
      });
      const result = await consumer.client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "form-questions" }],
      });
      expect(result.stopReason).toBe("end_turn");
      expect(machineFormOutcomes).toEqual([
        { action: "accept", content: { answer: "first" } },
        { action: "accept", content: { answer: "second" } },
      ]);
      expect(seen).toHaveLength(2);
      expect(seen[0]).toMatchObject({
        mode: "form",
        requestedSchema: { required: ["answer"], properties: { answer: { title: "first" } } },
        _meta: { original: "first" },
      });
      expect(seen[0]?._meta?.["acprouter.interactionId"]).not.toBe(
        seen[1]?._meta?.["acprouter.interactionId"],
      );
    } finally {
      consumer.client.close();
      consumer.socket.close();
    }
  });

  it("keeps parallel consumer approvals independent and rejects an unoffered option", async () => {
    const agentId = await connectFakeBridgedMachine("tenant-a", "permission-consumer-session");
    const key = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
      mintConsumerApiKey(db, agentId, "permissions", "http://localhost"),
    );
    const ids: string[] = [];
    const consumer = await connectConsumer(agentId, key.rawKey, undefined, async (request) => {
      const id = request._meta?.["acprouter.interactionId"];
      if (typeof id === "string") ids.push(id);
      return {
        outcome: {
          outcome: "selected",
          optionId:
            request.toolCall.toolCallId === "second"
              ? "unoffered"
              : (request.options[0]?.optionId ?? ""),
        },
      };
    });
    try {
      await consumer.client.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      await consumer.client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "parallel-permissions" }],
      });
      expect(machineParallelPermissionOutcomes).toEqual([
        { outcome: { outcome: "selected", optionId: "allow-first" } },
        { outcome: { outcome: "cancelled" } },
      ]);
      expect(new Set(ids).size).toBe(3);
    } finally {
      consumer.client.close();
      consumer.socket.close();
    }
  });

  it("stops an active native turn and continues in the same remote conversation", async () => {
    const agentId = await connectFakeBridgedMachine("tenant-a", "active-stop-session");
    const key = await runWithMemberContext({ db, ownerId: "tenant-a" }, () =>
      mintConsumerApiKey(db, agentId, "stop", "http://localhost"),
    );
    const consumer = await connectConsumer(agentId, key.rawKey);
    try {
      await consumer.client.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      const prompt = consumer.client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "hold-until-stop" }],
      });
      await waitFor(async () => machineHeldSessions.has(sessionId));
      await consumer.client.agent.notify(acp.methods.agent.session.cancel, { sessionId });
      expect((await prompt).stopReason).toBe("cancelled");
      const [stopped] = await db
        .select()
        .from(acprouterAgentSessions)
        .where(eq(acprouterAgentSessions.id, sessionId));
      expect(stopped.endedAt).toBeNull();
      const resumed = await consumer.client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "continue" }],
      });
      expect(resumed.stopReason).toBe("end_turn");
    } finally {
      consumer.client.close();
      consumer.socket.close();
    }
  });

  it("rejects a wrong bearer credential at `initialize`, never at the upgrade itself", async () => {
    const agentId = await connectFakeBridgedMachine();
    await mintConsumerApiKey(db, agentId, undefined, "http://127.0.0.1:15420");

    const consumerSocket = new WebSocket(`ws://127.0.0.1:${consumerPort}?agentId=${agentId}`, {
      headers: { authorization: "Bearer ack_totally_wrong" },
    });
    const stream = await new Promise<ReturnType<typeof streamFromWebSocket>>((resolve, reject) => {
      consumerSocket.once("open", () => resolve(streamFromWebSocket(consumerSocket)));
      consumerSocket.once("error", reject);
    });

    const client = acp.client({ name: "test-consumer" }).connect(stream);
    await expect(
      client.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      }),
    ).rejects.toBeTruthy();

    client.close();
    consumerSocket.close();
  });

  it("rechecks hosted enrollment authority at the next control boundary", async () => {
    const agentId = await connectFakeBridgedMachine("host-authority", "host-authority-session");
    const key = await runWithMemberContext({ db, ownerId: "host-authority" }, () =>
      mintConsumerApiKey(db, agentId, "Buda", "http://localhost"),
    );
    const consumer = await connectConsumer(agentId, key.rawKey);
    try {
      await consumer.client.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      const checksBeforeRevocation = hostChecks;
      hostAuthorized = false;
      await expect(
        consumer.client.agent.request(acp.methods.agent.session.new, { cwd: "/", mcpServers: [] }),
      ).rejects.toBeTruthy();
      expect(hostChecks).toBeGreaterThan(checksBeforeRevocation);
      expect(
        await db
          .select()
          .from(acprouterAgentSessions)
          .where(eq(acprouterAgentSessions.id, "host-authority-session")),
      ).toHaveLength(0);
      const [stillLiveKey] = await db
        .select()
        .from(acprouterConsumerApiKeys)
        .where(eq(acprouterConsumerApiKeys.id, key.key.id));
      expect(stillLiveKey.revokedAt).toBeNull();
    } finally {
      consumer.client.close();
      consumer.socket.close();
    }
  });

  it.each(["local", "hosted-tenant"])(
    "a real minted key drives session/new -> session/prompt and permissions for owner %s",
    async (ownerId) => {
      machinePermissionOutcomes = [];
      const agentId = await connectFakeBridgedMachine(ownerId);
      const minted = await runWithMemberContext({ db, ownerId }, () =>
        mintConsumerApiKey(db, agentId, "test key", "http://127.0.0.1:15420"),
      );
      expect(minted.connectionUrl).toBe(`ws://127.0.0.1:15420/api/acp?agentId=${agentId}`);

      const consumerSocket = new WebSocket(`ws://127.0.0.1:${consumerPort}?agentId=${agentId}`, {
        headers: { authorization: `Bearer ${minted.rawKey}` },
      });
      const stream = await new Promise<ReturnType<typeof streamFromWebSocket>>(
        (resolve, reject) => {
          consumerSocket.once("open", () => resolve(streamFromWebSocket(consumerSocket)));
          consumerSocket.once("error", reject);
        },
      );

      const receivedUpdates: acp.SessionNotification[] = [];
      const client = acp
        .client({ name: "test-consumer" })
        .onNotification(acp.methods.client.session.update, (ctx) => {
          receivedUpdates.push(ctx.params);
        })
        .onRequest(acp.methods.client.session.requestPermission, () => ({
          outcome: { outcome: "selected", optionId: "allow" },
        }))
        .connect(stream);

      const initResult = await client.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      expect(initResult.agentCapabilities?.loadSession).toBe(true);

      const { sessionId } = await client.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      expect(sessionId).toBe("sess_consumer_e2e_1");

      const promptResult = await client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "hi" }],
      });
      expect(promptResult.stopReason).toBe("end_turn");

      // The consumer's OWN ctx.client received the real session/update — not
      // the dashboard's oRPC queue, which nothing in this test ever touches.
      expect(receivedUpdates).toEqual([
        {
          sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PONG" } },
        },
      ]);
      // The permission answer the CONSUMER gave really reached the spawned
      // agent (the fake bridged machine) — proving the round trip is real, not
      // just "the consumer's own request resolved."
      expect(machinePermissionOutcomes).toEqual([
        { outcome: { outcome: "selected", optionId: "allow" } },
      ]);

      client.close();
      consumerSocket.close();
    },
  );
});
