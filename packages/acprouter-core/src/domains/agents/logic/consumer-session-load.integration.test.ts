import { randomUUID } from "node:crypto";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { AcpServer } from "@agentclientprotocol/sdk/experimental/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { runWithMemberContext } from "../../../context";
import { type Database, getDb } from "../../../db";
import {
  acprouterAgentCredentials,
  acprouterAgentSessionEvents,
  acprouterAgentSessions,
  acprouterAgents,
  acprouterConsumerApiKeys,
  acprouterMachines,
} from "../../../db/schema";
import { streamFromWebSocket } from "./acp-ws-stream";
import { createConsumerAcpAgentApp, resolveConsumerAcpAuth } from "./consumer-acp-connection";
import { mintConsumerApiKey } from "./consumer-api-keys-logic";
import { registerMachineBridge } from "./machine-bridge-registry";
import { connectRemoteAcpAgent } from "./remote-agents-logic";
import { closeRemoteSessionConnection } from "./remote-session-registry";
import { emitSessionUpdate, flushSessionEvents } from "./session-relay-registry";

describe("consumer session/load with real PGlite and WebSockets", () => {
  let db: Database;
  let upstream: WebSocketServer;
  let consumers: WebSocketServer;
  const sockets = new Set<WebSocket>();
  const sessions = new Set<string>();
  const upstreamParents: string[] = [];
  const upstreamConnections: string[] = [];
  const upstreamExtensionCalls: string[] = [];
  let newCalls = 0;
  let loadCalls = 0;
  let promptCalls = 0;
  let cancellations: string[] = [];
  let loadSupported = true;
  let waitForPrompt: (() => Promise<void>) | undefined;
  let settersSupported = true;
  let requireApproval = false;
  let notificationOverridesRequest = false;
  const setterCalls: Array<{ method: string; sessionId: string; value: string }> = [];
  const requestScopes: Array<{ cwd: string; mcpServers: acp.McpServer[] }> = [];
  const snapshots = new Map<string, acp.LoadSessionResponse>();
  let waitForLoad: (() => Promise<void>) | undefined;
  let authorizeHistory: ((keyId: string) => Promise<boolean>) | undefined;
  const metadata = {
    modes: {
      currentModeId: "normal",
      availableModes: [
        { id: "normal", name: "Normal" },
        { id: "full", name: "Full access" },
      ],
    },
    configOptions: [
      {
        id: "permissions",
        name: "Permissions",
        type: "select" as const,
        category: "mode",
        currentValue: "default",
        options: [
          { value: "default", name: "Default" },
          { value: "full-access", name: "Full access" },
        ],
      },
      {
        id: "model",
        name: "Model",
        type: "select" as const,
        currentValue: "model-a",
        options: [{ value: "model-a", name: "Model A" }],
      },
    ],
  };

  beforeAll(async () => {
    process.env.PG_DATABASE_URL = `pglite://memory://consumer-load-${randomUUID()}`;
    process.env.ACPROUTER_CREDENTIAL_ENCRYPTION_KEY = "consumer-load-isolated-test-key";
    // The upstream agents below listen on this machine.
    process.env.ACPROUTER_ALLOW_PRIVATE_ENDPOINTS = "true";
    db = await getDb({
      migrationsFolder: path.resolve(
        __dirname,
        "../../../../../../apps/acprouter/src/db/migrations",
      ),
    });
    upstream = new WebSocketServer({ port: 0 });
    upstream.on("connection", (socket, request) => {
      sockets.add(socket);
      upstreamParents.push(String(request.headers["x-acp-parent-connection-id"] ?? ""));
      upstreamConnections.push(String(request.headers["x-acp-connection-id"] ?? ""));
      const oldCli = request.url?.includes("oldCli=1");
      let app = acp
        .agent({ name: "fixture-runtime" })
        .onRequest(acp.methods.agent.initialize, () => ({
          protocolVersion: acp.PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: loadSupported,
            _meta: {
              "buda.im": {
                eventStream: 1,
                journalCoverage: 1,
                commandReceipts: 1,
                writerEpoch: 1,
                targetedCancel: 1,
              },
            },
          },
        }))
        .onRequest("_buda.im/client/register_writer", z.record(z.string(), z.unknown()), () => {
          upstreamExtensionCalls.push("register_writer");
          return { registered: true };
        })
        .onRequest("_buda.im/command/receipt", z.record(z.string(), z.unknown()), () => {
          upstreamExtensionCalls.push("command_receipt");
          return { receipt: null };
        })
        .onRequest("_buda.im/session/cancel_turn", z.record(z.string(), z.unknown()), () => {
          upstreamExtensionCalls.push("cancel_turn");
          return { outcome: "stale" };
        })
        .onRequest(acp.methods.agent.session.new, (ctx) => {
          requestScopes.push({ cwd: ctx.params.cwd, mcpServers: ctx.params.mcpServers });
          newCalls += 1;
          const sessionId = `load-test-${randomUUID()}`;
          sessions.add(sessionId);
          snapshots.set(sessionId, structuredClone(metadata));
          return { sessionId, ...snapshots.get(sessionId) };
        })
        .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
          promptCalls += 1;
          await waitForPrompt?.();
          if (requireApproval) {
            const policy = snapshots
              .get(ctx.params.sessionId)
              ?.configOptions?.find((entry) => entry.id === "permissions");
            if (policy?.currentValue !== "full-access") {
              const decision = await ctx.client.request(
                acp.methods.client.session.requestPermission,
                {
                  sessionId: ctx.params.sessionId,
                  toolCall: { toolCallId: "manual-tool", title: "Read a local file", kind: "read" },
                  options: [
                    { optionId: "allow", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                  ],
                },
              );
              if (decision.outcome.outcome !== "selected" || decision.outcome.optionId !== "allow")
                return { stopReason: "refusal" };
            }
          }
          for (const text of ["first", "second"]) {
            await ctx.client.notify(acp.methods.client.session.update, {
              sessionId: ctx.params.sessionId,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text },
              },
            });
          }
          return { stopReason: "end_turn" };
        })
        .onRequest(acp.methods.agent.session.setConfigOption, async (ctx) => {
          if (!settersSupported) throw new acp.RequestError(-32601, "Unsupported setter");
          setterCalls.push({
            method: "config",
            sessionId: ctx.params.sessionId,
            value: String(ctx.params.value),
          });
          const snapshot = snapshots.get(ctx.params.sessionId);
          if (!snapshot?.configOptions) throw new Error("Unknown fixture session");
          snapshot.configOptions = snapshot.configOptions.map((option) =>
            option.id === ctx.params.configId
              ? ({ ...option, currentValue: ctx.params.value } as acp.SessionConfigOption)
              : option,
          );
          const staleResponse = structuredClone(snapshot.configOptions);
          if (notificationOverridesRequest) {
            snapshot.configOptions = snapshot.configOptions.map((option) =>
              option.id === "permissions"
                ? ({ ...option, currentValue: "default" } as acp.SessionConfigOption)
                : option,
            );
          }
          await ctx.client.notify(acp.methods.client.session.update, {
            sessionId: ctx.params.sessionId,
            update: {
              sessionUpdate: "config_option_update",
              configOptions: snapshot.configOptions,
            },
          });
          return { configOptions: staleResponse };
        })
        .onRequest(acp.methods.agent.session.setMode, async (ctx) => {
          if (!settersSupported) throw new acp.RequestError(-32601, "Unsupported setter");
          setterCalls.push({
            method: "mode",
            sessionId: ctx.params.sessionId,
            value: ctx.params.modeId,
          });
          const snapshot = snapshots.get(ctx.params.sessionId);
          if (!snapshot?.modes) throw new Error("Unknown fixture session");
          snapshot.modes.currentModeId = notificationOverridesRequest
            ? "normal"
            : ctx.params.modeId;
          await ctx.client.notify(acp.methods.client.session.update, {
            sessionId: ctx.params.sessionId,
            update: {
              sessionUpdate: "current_mode_update",
              currentModeId: snapshot.modes.currentModeId,
            },
          });
          return {};
        })
        .onNotification(acp.methods.agent.session.cancel, (ctx) => {
          cancellations.push(ctx.params.sessionId);
        });
      if (!oldCli) {
        app = app.onRequest(acp.methods.agent.session.load, async (ctx) => {
          requestScopes.push({ cwd: ctx.params.cwd, mcpServers: ctx.params.mcpServers });
          loadCalls += 1;
          await waitForLoad?.();
          // A real remote load commonly replays its own transcript. The Router
          // must neither store it again nor send it alongside its durable log.
          await ctx.client.notify(acp.methods.client.session.update, {
            sessionId: ctx.params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "underlying history replay" },
            },
          });
          return snapshots.get(ctx.params.sessionId) ?? metadata;
        });
      }
      app.connect(streamFromWebSocket(socket));
    });
    consumers = new WebSocketServer({ port: 0 });
    consumers.on("connection", (socket, request) => {
      sockets.add(socket);
      const req = new Request(new URL(request.url ?? "", "http://localhost"), {
        headers: {
          authorization: request.headers.authorization ?? "",
          "x-acp-connection-id": String(request.headers["x-acp-connection-id"] ?? ""),
        },
      });
      const dbPromise = Promise.resolve(db);
      new AcpServer({
        agent: createConsumerAcpAgentApp(
          dbPromise,
          resolveConsumerAcpAuth(dbPromise, req),
          req,
          async (identity) => (authorizeHistory ? authorizeHistory(identity.keyId) : true),
        ),
      })
        .prepareWebSocketUpgrade()
        .accept(socket);
    });
  });

  afterEach(async () => {
    for (const id of sessions) {
      await flushSessionEvents(id);
      closeRemoteSessionConnection(id);
    }
    for (const socket of sockets) socket.terminate();
    sockets.clear();
    sessions.clear();
    await db.delete(acprouterConsumerApiKeys);
    await db.delete(acprouterAgentSessionEvents);
    await db.delete(acprouterAgentSessions);
    await db.delete(acprouterAgentCredentials);
    await db.delete(acprouterAgents);
    await db.delete(acprouterMachines);
    newCalls = 0;
    upstreamExtensionCalls.length = 0;
    loadCalls = 0;
    promptCalls = 0;
    cancellations = [];
    loadSupported = true;
    waitForLoad = undefined;
    waitForPrompt = undefined;
    settersSupported = true;
    requireApproval = false;
    notificationOverridesRequest = false;
    setterCalls.length = 0;
    requestScopes.length = 0;
    snapshots.clear();
    authorizeHistory = undefined;
  });

  afterAll(() => {
    upstream.close();
    consumers.close();
  });

  async function waitUntil(predicate: () => boolean | Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 3000;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error("Fixture condition timed out");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async function createAgent(ownerId = "tenant-a") {
    return runWithMemberContext({ db, ownerId }, async () => {
      const agent = await connectRemoteAcpAgent(db, {
        label: "Recovery fixture",
        endpoint: `ws://127.0.0.1:${(upstream.address() as { port: number }).port}`,
        apiKey: "isolated-test-token",
      });
      const { rawKey } = await mintConsumerApiKey(db, agent.id, "test", "http://localhost");
      return { agentId: agent.id, rawKey };
    });
  }

  async function connectConsumer(
    agent: { agentId: string; rawKey: string },
    connectionId?: string,
    requestBudaExtensions = false,
    requestResumeWithoutReplay = false,
    requestHistoryPages = false,
  ) {
    const socket = new WebSocket(
      `ws://127.0.0.1:${(consumers.address() as { port: number }).port}?agentId=${agent.agentId}`,
      {
        headers: {
          authorization: `Bearer ${agent.rawKey}`,
          ...(connectionId ? { "x-acp-connection-id": connectionId } : {}),
        },
      },
    );
    sockets.add(socket);
    const updates: acp.SessionNotification[] = [];
    const permissions: acp.RequestPermissionRequest[] = [];
    const stream = await new Promise<ReturnType<typeof streamFromWebSocket>>((resolve, reject) => {
      socket.once("open", () => resolve(streamFromWebSocket(socket)));
      socket.once("error", reject);
    });
    const client = acp
      .client({ name: "reconnecting-consumer" })
      .onRequest(acp.methods.client.session.requestPermission, (ctx) => {
        permissions.push(ctx.params);
        return { outcome: { outcome: "selected", optionId: "reject" } };
      })
      .onNotification(acp.methods.client.session.update, (ctx) => {
        updates.push(ctx.params);
      })
      .connect(stream);
    const initialized = await client.agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: requestHistoryPages
        ? { _meta: { acprouter: { historyPage: 1 } } }
        : requestBudaExtensions
          ? {
              _meta: {
                "buda.im": {
                  eventStream: 1,
                  journalCoverage: 1,
                  commandReceipts: 1,
                  writerEpoch: 1,
                  targetedCancel: 1,
                },
              },
            }
          : requestResumeWithoutReplay
            ? { _meta: { acprouter: { resumeWithoutReplay: 1 } } }
            : {},
    });
    expect(initialized.agentCapabilities).toEqual({
      loadSession: true,
      promptCapabilities: { image: true, audio: false, embeddedContext: false },
      ...(requestHistoryPages
        ? {
            _meta: {
              acprouter: {
                historyPage: 1,
                cursorVersion: 1,
                sourceCoverage: "unknown",
                topology: "single-active-relay",
              },
            },
          }
        : requestResumeWithoutReplay
          ? { _meta: { acprouter: { resumeWithoutReplay: 1 } } }
          : {}),
    });
    return { client, socket, updates, permissions, initialized };
  }

  function load(client: acp.ClientConnection, sessionId: string) {
    return client.agent.request(acp.methods.agent.session.load, {
      sessionId,
      cwd: "/consumer-must-not-select-server-cwd",
      mcpServers: [],
    });
  }

  function prompt(client: acp.ClientConnection, sessionId: string) {
    return client.agent.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text: "continue" }],
    });
  }

  async function history(sessionId: string) {
    await flushSessionEvents(sessionId);
    return db
      .select()
      .from(acprouterAgentSessionEvents)
      .where(eq(acprouterAgentSessionEvents.sessionId, sessionId))
      .orderBy(acprouterAgentSessionEvents.seq);
  }

  it("preserves validated consumer correlation through a real Router to upstream ACP round-trip", async () => {
    const agent = await createAgent();
    const connectionId = `acp_consumer_${randomUUID()}`;
    const consumer = await connectConsumer(agent, connectionId);
    const created = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    await prompt(consumer.client, created.sessionId);
    expect(upstreamParents.at(-1)).toBe(connectionId);
    expect(upstreamConnections.at(-1)).toMatch(/^acp_[A-Za-z0-9_-]+$/);
    expect(upstreamConnections.at(-1)).not.toBe(connectionId);
    expect((await history(created.sessionId)).length).toBeGreaterThan(0);
  });

  it("truthfully keeps a generic profile when its upstream advertises Buda receipt and coverage extensions", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent, undefined, true);
    expect(consumer.initialized.agentCapabilities?._meta?.["buda.im"]).toBeUndefined();
    const created = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    const bindingId = `binding_${randomUUID()}`;
    await expect(
      consumer.client.agent.request("_buda.im/client/register_writer", {
        bindingId,
        writerEpoch: 1,
      }),
    ).rejects.toMatchObject({ code: -32601 });
    await expect(
      consumer.client.agent.request("_buda.im/command/receipt", { bindingId, commandId: "probe" }),
    ).rejects.toMatchObject({ code: -32601 });
    await expect(
      consumer.client.agent.request("_buda.im/session/cancel_turn", {
        bindingId,
        writerEpoch: 1,
        commandId: "cancel",
        targetCommandId: "probe",
        sessionId: created.sessionId,
        turnId: "fixture-turn",
      }),
    ).rejects.toMatchObject({ code: -32601 });
    expect(upstreamExtensionCalls).toEqual([]);
    expect(await prompt(consumer.client, created.sessionId)).toMatchObject({
      stopReason: "end_turn",
    });
    expect((await history(created.sessionId)).length).toBeGreaterThan(0);
  });

  it("negotiates warm resume without replaying the Router cache while retaining native load and control ACL", async () => {
    const agent = await createAgent();
    let consumer = await connectConsumer(agent);
    const created = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    await prompt(consumer.client, created.sessionId);
    for (let index = 0; index < 1000; index += 1)
      emitSessionUpdate(Promise.resolve(db), created.sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `saved-${index}` },
      });
    await flushSessionEvents(created.sessionId);
    const prior = await history(created.sessionId);
    expect(prior.length).toBeGreaterThanOrEqual(1000);
    consumer.client.close();
    consumer.socket.close();
    consumer = await connectConsumer(agent, undefined, false, true);
    const initialized = consumer.initialized;
    expect(initialized.agentCapabilities?._meta?.acprouter).toEqual({ resumeWithoutReplay: 1 });
    consumer.updates.length = 0;
    closeRemoteSessionConnection(created.sessionId);
    const loaded = await consumer.client.agent.request(acp.methods.agent.session.load, {
      sessionId: created.sessionId,
      cwd: "/ignored",
      mcpServers: [],
      _meta: { acprouter: { replayHistory: false } },
    });
    expect(loaded._meta?.acprouter).toEqual({ replayHistory: false });
    expect(loadCalls).toBe(1);
    expect(consumer.updates).toEqual([]);
    expect(await history(created.sessionId)).toEqual(prior);
    expect((await prompt(consumer.client, created.sessionId)).stopReason).toBe("end_turn");
    expect(newCalls).toBe(1);
    expect(promptCalls).toBe(2);
  });

  it("stops paged history when a real consumer credential is revoked after the first page starts", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    const [session] = await db
      .select()
      .from(acprouterAgentSessions)
      .where(eq(acprouterAgentSessions.id, sessionId));
    const firstSeq = (await history(sessionId)).at(-1)?.seq ?? 0;
    await db.insert(acprouterAgentSessionEvents).values(
      Array.from({ length: 1000 }, (_, index) => ({
        id: `page-revocation-${randomUUID()}`,
        sessionId,
        seq: firstSeq + index + 1,
        eventType: "session_update",
        payload: {
          type: "session_update",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `saved page ${index}` },
          },
        },
      })),
    );
    consumer.updates.length = 0;
    let checks = 0;
    authorizeHistory = async (keyId) => {
      checks += 1;
      // Commit a real revoke when the service asks for the next page's
      // authority, after one complete page has been offered to the socket.
      if (checks === 4)
        await db
          .update(acprouterConsumerApiKeys)
          .set({ revokedAt: new Date() })
          .where(eq(acprouterConsumerApiKeys.id, keyId));
      const [credential] = await db
        .select()
        .from(acprouterConsumerApiKeys)
        .where(eq(acprouterConsumerApiKeys.id, keyId));
      return Boolean(credential && !credential.revokedAt);
    };
    await expect(load(consumer.client, sessionId)).rejects.toBeTruthy();
    expect(consumer.updates.length).toBeGreaterThan(0);
    expect(consumer.updates.length).toBeLessThanOrEqual(256);
    const [revoked] = await db
      .select()
      .from(acprouterConsumerApiKeys)
      .where(eq(acprouterConsumerApiKeys.id, session.consumerId ?? ""));
    expect(revoked.revokedAt).not.toBeNull();
    expect(newCalls).toBe(1);
    expect(promptCalls).toBe(0);
  });

  it("negotiates opaque history pages over real WebSocket without native restore and rejects revoked continuations", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent, undefined, false, false, true);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    const from = (await history(sessionId)).at(-1)?.seq ?? 0;
    await db.insert(acprouterAgentSessionEvents).values(
      Array.from({ length: 300 }, (_, i) => ({
        id: `opaque-${randomUUID()}`,
        sessionId,
        seq: from + i + 1,
        eventType: "session_update",
        payload: {
          type: "session_update",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `line ${i}` },
          },
        },
      })),
    );
    const beforeLoad = loadCalls;
    const first = (await consumer.client.agent.request("_acprouter/history/page", {
      sessionId,
      limit: 64,
    })) as { events: unknown[]; nextCursor: string; throughSeq: number; coverage: string };
    expect(first.events).toHaveLength(64);
    expect(first.nextCursor).toBeTypeOf("string");
    expect(first.coverage).toBe("unknown");
    expect(loadCalls).toBe(beforeLoad);
    const second = (await consumer.client.agent.request("_acprouter/history/page", {
      sessionId,
      cursor: first.nextCursor,
      limit: 64,
    })) as { sequences: number[] };
    expect(second.sequences[0]).toBe(65);
    const foreign = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    await expect(
      consumer.client.agent.request("_acprouter/history/page", {
        sessionId: foreign.sessionId,
        cursor: first.nextCursor,
      }),
    ).rejects.toBeTruthy();
    await db
      .update(acprouterConsumerApiKeys)
      .set({ revokedAt: new Date() })
      .where(eq(acprouterConsumerApiKeys.agentId, agent.agentId));
    await expect(
      consumer.client.agent.request("_acprouter/history/page", {
        sessionId,
        cursor: first.nextCursor,
      }),
    ).rejects.toBeTruthy();
  });

  it("reconnects, replays once before response, and restores remote runtime without a new session", async () => {
    const agent = await createAgent();
    const first = await connectConsumer(agent);
    const created = await first.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    expect(created).toEqual({
      sessionId: created.sessionId,
      ...metadata,
      _meta: { promptCapabilities: {} },
    });
    await prompt(first.client, created.sessionId);
    const original = await history(created.sessionId);
    expect(original).toHaveLength(3);
    first.client.close();
    first.socket.close();

    const second = await connectConsumer(agent);
    expect(await load(second.client, created.sessionId)).toEqual({
      ...metadata,
      _meta: { promptCapabilities: {} },
    });
    expect(second.updates).toEqual(first.updates);
    expect(await history(created.sessionId)).toEqual(original);
    expect(loadCalls).toBe(0);
    second.updates.length = 0;
    closeRemoteSessionConnection(created.sessionId);
    expect(await load(second.client, created.sessionId)).toEqual({
      ...metadata,
      _meta: { promptCapabilities: {} },
    });
    expect(second.updates).toEqual(first.updates);
    expect(await history(created.sessionId)).toEqual(original);
    expect(loadCalls).toBe(1);
    expect(newCalls).toBe(1);

    // Simulate the lost process-local sequence counter with durable history intact.
    const state = globalThis as typeof globalThis & {
      __acprouterSessionPersistence?: Map<string, unknown>;
    };
    state.__acprouterSessionPersistence?.delete(created.sessionId);
    await prompt(second.client, created.sessionId);
    expect((await history(created.sessionId)).map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(promptCalls).toBe(2);
  });

  it("rejects unsupported remote restore without creating or replaying anything", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    await prompt(consumer.client, sessionId);
    const original = await history(sessionId);
    consumer.updates.length = 0;
    closeRemoteSessionConnection(sessionId);
    loadSupported = false;
    await expect(load(consumer.client, sessionId)).rejects.toThrow("does not support reopening");
    expect(consumer.updates).toEqual([]);
    expect(await history(sessionId)).toEqual(original);
    expect(newCalls).toBe(1);
    expect(loadCalls).toBe(0);
  });

  it("denies same-tenant other-agent, foreign-tenant, unknown, and ended sessions uniformly", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent);
    const deniedIds = ["unknown-session"];
    for (const owner of ["tenant-a", "tenant-b"]) {
      const other = await createAgent(owner);
      const otherConsumer = await connectConsumer(other);
      const { sessionId } = await otherConsumer.client.agent.request(
        acp.methods.agent.session.new,
        {
          cwd: "/",
          mcpServers: [],
        },
      );
      deniedIds.push(sessionId);
    }
    const own = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    await db
      .update(acprouterAgentSessions)
      .set({ status: "ended" })
      .where(eq(acprouterAgentSessions.id, own.sessionId));
    deniedIds.push(own.sessionId);
    for (const id of deniedIds) {
      await expect(load(consumer.client, id)).rejects.toThrow(
        "Session is unavailable for this agent.",
      );
    }
    await expect(prompt(consumer.client, own.sessionId)).rejects.toThrow("Session is unavailable");
    expect(consumer.updates).toEqual([]);
    expect(loadCalls).toBe(0);
    expect(promptCalls).toBe(0);
  });

  it("cancellation during a delayed restore wins and cancels the eventual runtime", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    closeRemoteSessionConnection(sessionId);
    let releaseLoad = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    waitForLoad = () => gate;
    const loading = load(consumer.client, sessionId);
    const rejected = expect(loading).rejects.toThrow("Session restore was cancelled");
    await waitUntil(() => loadCalls === 1);
    await consumer.client.agent.notify(acp.methods.agent.session.cancel, { sessionId });
    // Give the notification its independent control boundary; stopping a load
    // records a bounded pending cancel, without permanently ending history.
    await new Promise((resolve) => setTimeout(resolve, 50));
    releaseLoad();
    await rejected;
    await waitUntil(() => cancellations.includes(sessionId));
    const [row] = await db
      .select()
      .from(acprouterAgentSessions)
      .where(eq(acprouterAgentSessions.id, sessionId));
    expect(row.status).not.toBe("ended");
    expect(newCalls).toBe(1);
    expect(promptCalls).toBe(0);
    expect(consumer.updates).toEqual([]);
    waitForLoad = undefined;
    await load(consumer.client, sessionId);
    expect((await prompt(consumer.client, sessionId)).stopReason).toBe("end_turn");
  });

  it("forwards confirmed config and legacy modes, persists updates once, and restores values", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    const changed = await consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
      sessionId,
      configId: "permissions",
      value: "full-access",
    });
    expect(changed.configOptions.find((option) => option.id === "permissions")?.currentValue).toBe(
      "full-access",
    );
    await consumer.client.agent.request(acp.methods.agent.session.setMode, {
      sessionId,
      modeId: "full",
    });
    expect(setterCalls).toEqual([
      { method: "config", sessionId, value: "full-access" },
      { method: "mode", sessionId, value: "full" },
    ]);
    expect(consumer.updates.map((value) => value.update.sessionUpdate)).toEqual([
      "config_option_update",
      "current_mode_update",
    ]);
    expect(await history(sessionId)).toHaveLength(2);
    const loaded = await load(consumer.client, sessionId);
    expect(loaded.configOptions?.find((option) => option.id === "permissions")?.currentValue).toBe(
      "full-access",
    );
    expect(loaded.modes?.currentModeId).toBe("full");
    closeRemoteSessionConnection(sessionId);
    const restored = await load(consumer.client, sessionId);
    expect(restored).toEqual(loaded);
    expect(await history(sessionId)).toHaveLength(2);
    await consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
      sessionId,
      configId: "permissions",
      value: "default",
    });
    requireApproval = true;
    expect((await prompt(consumer.client, sessionId)).stopReason).toBe("refusal");
    expect(consumer.permissions).toHaveLength(1);
    expect(consumer.permissions[0].options.map((option) => option.kind)).toEqual([
      "allow_once",
      "reject_once",
    ]);
  });

  it("keeps newer authoritative notifications over stale config responses and requested legacy modes", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    notificationOverridesRequest = true;
    const confirmed = await consumer.client.agent.request(
      acp.methods.agent.session.setConfigOption,
      { sessionId, configId: "permissions", value: "full-access" },
    );
    expect(
      confirmed.configOptions.find((option) => option.id === "permissions")?.currentValue,
    ).toBe("default");
    await consumer.client.agent.request(acp.methods.agent.session.setMode, {
      sessionId,
      modeId: "full",
    });
    const loaded = await load(consumer.client, sessionId);
    expect(loaded.configOptions?.find((option) => option.id === "permissions")?.currentValue).toBe(
      "default",
    );
    expect(loaded.modes?.currentModeId).toBe("normal");
    expect(
      consumer.updates
        .filter((entry) => entry.update.sessionUpdate === "current_mode_update")
        .every(
          (entry) =>
            entry.update.sessionUpdate === "current_mode_update" &&
            entry.update.currentModeId === "normal",
        ),
    ).toBe(true);
    expect(await history(sessionId)).toHaveLength(2);
  });

  it("rejects invalid, unsupported, foreign, and busy setting changes before downstream mutation", async () => {
    const agent = await createAgent();
    const consumer = await connectConsumer(agent);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    for (const [configId, value] of [
      ["permissions", "invented"],
      ["missing", "full-access"],
    ]) {
      await expect(
        consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
          sessionId,
          configId,
          value,
        }),
      ).rejects.toThrow("advertised");
    }
    await expect(
      consumer.client.agent.request(acp.methods.agent.session.setMode, {
        sessionId,
        modeId: "invented",
      }),
    ).rejects.toThrow("advertised");
    for (const owner of ["tenant-a", "tenant-b"]) {
      const other = await createAgent(owner);
      const otherConsumer = await connectConsumer(other);
      const foreign = await otherConsumer.client.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      await expect(
        consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
          sessionId: foreign.sessionId,
          configId: "permissions",
          value: "full-access",
        }),
      ).rejects.toThrow();
      await expect(
        consumer.client.agent.request(acp.methods.agent.session.setMode, {
          sessionId: foreign.sessionId,
          modeId: "full",
        }),
      ).rejects.toThrow();
    }
    expect(setterCalls).toHaveLength(0);
    settersSupported = false;
    await expect(
      consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
        sessionId,
        configId: "permissions",
        value: "full-access",
      }),
    ).rejects.toThrow("does not support changing");
    settersSupported = true;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    waitForPrompt = () => gate;
    const running = prompt(consumer.client, sessionId);
    await waitUntil(() => promptCalls === 1);
    try {
      await expect(
        consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
          sessionId,
          configId: "permissions",
          value: "full-access",
        }),
      ).rejects.toThrow("busy");
      await expect(
        consumer.client.agent.request(acp.methods.agent.session.setMode, {
          sessionId,
          modeId: "full",
        }),
      ).rejects.toThrow("busy");
      expect(setterCalls).toHaveLength(0);
    } finally {
      release();
    }
    await running;
  });

  it("restores and configures a reconnected bridge using only the server's cwd and MCP scope", async () => {
    const agent = await createAgent();
    const machineId = randomUUID();
    await db.insert(acprouterMachines).values({
      id: machineId,
      ownerId: "tenant-a",
      label: "config-bridge",
      tunnelId: randomUUID(),
    });
    await db
      .update(acprouterAgents)
      .set({ kind: "bridged", machineId, registrySlug: "codex-acp", cwd: "/pinned-project" })
      .where(eq(acprouterAgents.id, agent.agentId));
    async function connectBridge() {
      const socket = new WebSocket(
        `ws://127.0.0.1:${(upstream.address() as { port: number }).port}`,
      );
      sockets.add(socket);
      const connection = await new Promise<acp.ClientConnection>((resolve, reject) => {
        socket.once("open", () =>
          resolve(
            acp
              .client({ name: "config-test-bridge" })
              .onNotification(acp.methods.client.session.update, (ctx) =>
                emitSessionUpdate(Promise.resolve(db), ctx.params.sessionId, ctx.params.update),
              )
              .connect(streamFromWebSocket(socket)),
          ),
        );
        socket.once("error", reject);
      });
      registerMachineBridge(machineId, connection);
      return { socket, connection };
    }
    const firstBridge = await connectBridge();
    const consumer = await connectConsumer(agent);
    const { sessionId, configOptions, modes } = await consumer.client.agent.request(
      acp.methods.agent.session.new,
      {
        cwd: "/untrusted",
        mcpServers: [{ name: "untrusted", command: "never-run", args: [], env: [] }],
      },
    );
    expect(configOptions).toEqual(metadata.configOptions);
    expect(modes).toEqual(metadata.modes);
    await consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
      sessionId,
      configId: "permissions",
      value: "full-access",
    });
    firstBridge.connection.close();
    firstBridge.socket.terminate();
    await connectBridge();
    await consumer.client.agent.request(acp.methods.agent.session.setMode, {
      sessionId,
      modeId: "full",
    });
    expect(newCalls).toBe(1);
    expect(loadCalls).toBe(2);
    expect(setterCalls.map((call) => call.method)).toEqual(["config", "mode"]);
    expect(
      requestScopes.every(
        (scope) => scope.cwd === "/pinned-project" && scope.mcpServers.length === 0,
      ),
    ).toBe(true);
    const loaded = await load(consumer.client, sessionId);
    expect(loaded.configOptions?.find((option) => option.id === "permissions")?.currentValue).toBe(
      "full-access",
    );
    expect(loaded.modes?.currentModeId).toBe("full");
    expect(await history(sessionId)).toHaveLength(2);
  });

  it("gives an actionable error for an old bridge without session/load", async () => {
    const agent = await createAgent();
    const machineId = randomUUID();
    await db.insert(acprouterMachines).values({
      id: machineId,
      ownerId: "tenant-a",
      label: "old-cli",
      tunnelId: randomUUID(),
    });
    await db
      .update(acprouterAgents)
      .set({ kind: "bridged", machineId, registrySlug: "codex-acp" })
      .where(eq(acprouterAgents.id, agent.agentId));
    const socket = new WebSocket(
      `ws://127.0.0.1:${(upstream.address() as { port: number }).port}?oldCli=1`,
    );
    sockets.add(socket);
    const connection = await new Promise<acp.ClientConnection>((resolve, reject) => {
      socket.once("open", () => {
        resolve(
          acp
            .client({ name: "old-bridge-router" })
            .onNotification(acp.methods.client.session.update, (ctx) => {
              emitSessionUpdate(Promise.resolve(db), ctx.params.sessionId, ctx.params.update);
            })
            .connect(streamFromWebSocket(socket)),
        );
      });
      socket.once("error", reject);
    });
    registerMachineBridge(machineId, connection);
    const consumer = await connectConsumer(agent);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/",
      mcpServers: [],
    });
    await expect(load(consumer.client, sessionId)).rejects.toThrow("Update the CLI and reconnect");
    expect(newCalls).toBe(1);
    expect(consumer.updates).toEqual([]);
  });
});
