import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as acp from "@agentclientprotocol/sdk";
import { AcpServer } from "@agentclientprotocol/sdk/experimental/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createBridgeAgentApp } from "../../../../../../apps/acprouter-cli/src/daemon/bridge-agent";
import { type Database, getDb } from "../../../db";
import { streamFromWebSocket } from "./acp-ws-stream";
import { listAgents } from "./agents-logic";
import { createConsumerAcpAgentApp, resolveConsumerAcpAuth } from "./consumer-acp-connection";
import { mintConsumerApiKey } from "./consumer-api-keys-logic";
import { acceptMachineBridgeConnection } from "./machine-bridge-connection";
import { getMachineBridge } from "./machine-bridge-registry";
import { mintEnrollmentToken, redeemEnrollmentToken } from "./machines-logic";
import { listSessionEvents } from "./session-events-logic";
import { flushSessionEvents } from "./session-relay-registry";

const FIXTURE = fileURLToPath(
  new URL(
    "../../../../../../apps/acprouter-cli/src/daemon/__fixtures__/fake-stdio-agent.mjs",
    import.meta.url,
  ),
);

// This acceptance path uses both production WebSocket handlers, the real CLI
// bridge, a real stdio subprocess and an isolated migrated database. The final
// agent is a deterministic ACP fixture; no user bridge, credentials or LLM calls.
describe("consumer → Router → CLI bridge session recovery", () => {
  let scratch: string;
  let db: Database;
  let bridgeWss: WebSocketServer;
  let consumerWss: WebSocketServer;
  const sockets = new Set<WebSocket>();
  const bridges: ReturnType<typeof createBridgeAgentApp>[] = [];

  beforeAll(async () => {
    scratch = mkdtempSync(path.join(tmpdir(), "acprouter-recovery-acceptance-"));
    process.env.PG_DATABASE_URL = "pglite://memory://consumer-bridge-recovery";
    db = await getDb({
      migrationsFolder: path.resolve(
        __dirname,
        "../../../../../../apps/acprouter/src/db/migrations",
      ),
    });
    bridgeWss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => bridgeWss.once("listening", resolve));
    bridgeWss.on("connection", (socket, request) => {
      sockets.add(socket);
      const machineId = new URL(request.url ?? "", "http://localhost").searchParams.get(
        "machineId",
      );
      acceptMachineBridgeConnection(Promise.resolve(db), machineId, socket);
    });
    consumerWss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => consumerWss.once("listening", resolve));
    consumerWss.on("connection", (socket, request) => {
      sockets.add(socket);
      const url = new URL(request.url ?? "", "http://localhost");
      const identity = resolveConsumerAcpAuth(
        Promise.resolve(db),
        new Request(url, { headers: { authorization: request.headers.authorization ?? "" } }),
      );
      new AcpServer({ agent: createConsumerAcpAgentApp(Promise.resolve(db), identity) })
        .prepareWebSocketUpgrade()
        .accept(socket);
    });
  });

  afterAll(async () => {
    for (const bridge of bridges) await bridge.disposeAllSessions();
    for (const socket of sockets) socket.terminate();
    if (bridgeWss) await new Promise<void>((resolve) => bridgeWss.close(() => resolve()));
    if (consumerWss) await new Promise<void>((resolve) => consumerWss.close(() => resolve()));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  const waitUntil = async (check: () => boolean | Promise<boolean>) => {
    await expect.poll(check, { timeout: 8000, interval: 25 }).toBe(true);
  };

  const connectBridge = async (
    machineId: string,
    bridge: ReturnType<typeof createBridgeAgentApp>,
  ) => {
    const previous = getMachineBridge(machineId)?.connection;
    const address = bridgeWss.address() as { port: number };
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}?machineId=${machineId}`);
    sockets.add(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.once("open", () => {
        bridge.app.connect(streamFromWebSocket(socket));
        resolve();
      });
    });
    await waitUntil(() => {
      const current = getMachineBridge(machineId)?.connection;
      return current !== undefined && current !== previous;
    });
    return socket;
  };

  const connectConsumer = async (agentId: string, key: string) => {
    const address = consumerWss.address() as { port: number };
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}?agentId=${agentId}`, {
      headers: { authorization: `Bearer ${key}` },
    });
    sockets.add(socket);
    const messages: string[] = [];
    let permissions = 0;
    const client = await new Promise<acp.ClientConnection>((resolve, reject) => {
      socket.once("error", reject);
      socket.once("open", () => {
        resolve(
          acp
            .client({ name: "recovery-acceptance" })
            .onNotification(acp.methods.client.session.update, (ctx) => {
              const update = ctx.params.update;
              if (
                update.sessionUpdate === "agent_message_chunk" &&
                update.content.type === "text"
              ) {
                messages.push(update.content.text);
              }
            })
            .onRequest(acp.methods.client.session.requestPermission, () => {
              permissions += 1;
              return { outcome: { outcome: "selected" as const, optionId: "allow" } };
            })
            .connect(streamFromWebSocket(socket)),
        );
      });
    });
    const initialized = await client.agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: { _meta: { acprouter: { resumeWithoutReplay: 1 } } },
    });
    expect(initialized.agentCapabilities?.loadSession).toBe(true);
    return { socket, client, messages, permissions: () => permissions };
  };

  it("recovers a prompt interrupted before a permission request without replaying it", async () => {
    const dir = mkdtempSync(path.join(scratch, "mid-turn-"));
    const audit = () => readFileSync(path.join(dir, ".fake-stdio-events.jsonl"), "utf8");
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: "codex-acp",
      authStatus: { state: "ok" },
      resolveDistribution: () => ({
        command: process.execPath,
        args: [FIXTURE, "--unique-sessions", "--policies"],
      }),
      log: () => {},
    });
    bridges.push(bridge);
    const enrollment = await mintEnrollmentToken(db, {}, "http://localhost");
    const { machineId } = await redeemEnrollmentToken(db, { token: enrollment.token });
    const first = await connectBridge(machineId, bridge);
    const currentAgent = async () => (await listAgents(db)).find((a) => a.machineId === machineId);
    await waitUntil(async () => (await currentAgent())?.status === "connected");
    const agent = await currentAgent();
    if (!agent) throw new Error("Agent was not registered");
    const credential = await mintConsumerApiKey(db, agent.id, "recovery", "http://localhost");
    const consumer = await connectConsumer(agent.id, credential.rawKey);
    const { sessionId } = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/agent",
      mcpServers: [],
    });
    const interrupted = expect(
      consumer.client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "wait-for-reconnect" }],
      }),
    ).rejects.toThrow();
    await waitUntil(() => audit().includes("wait-for-reconnect"));
    first.terminate();
    await interrupted;
    consumer.socket.terminate();
    await waitUntil(async () => (await currentAgent())?.status === "disconnected");

    const second = await connectBridge(machineId, bridge);
    await waitUntil(async () => (await currentAgent())?.status === "connected");
    expect((await currentAgent())?.id).toBe(agent.id);
    const resumed = await connectConsumer(agent.id, credential.rawKey);
    const load = () =>
      resumed.client.agent.request(acp.methods.agent.session.load, {
        sessionId,
        cwd: "/agent",
        mcpServers: [],
        _meta: { acprouter: { replayHistory: false } },
      });
    // The CLI still has the original prompt. Its next permission request no
    // longer has an owning consumer, so it cannot wait on a dashboard answer.
    await expect(load()).rejects.toThrow();
    const outcomes: unknown[] = [];
    second.on("message", (frame) => {
      const { result } = JSON.parse(frame.toString());
      if (result?.outcome) outcomes.push(result.outcome);
    });
    writeFileSync(path.join(dir, ".fake-stdio-release"), "");
    await expect
      .poll(() => load().catch(() => null), { timeout: 8000, interval: 50 })
      .toMatchObject({ _meta: { acprouter: { replayHistory: false } } });
    expect(outcomes).toEqual([{ outcome: "cancelled" }]);
    expect(resumed.messages).toEqual([]);
    expect(resumed.permissions()).toBe(0);
    expect(audit().match(/"method":"session\/prompt"/g)).toHaveLength(1);
    await resumed.client.agent.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text: "continue" }],
    });
    expect(resumed.messages).toEqual(["PONG"]);
    expect(resumed.permissions()).toBe(1);
    expect(audit().match(/"method":"session\/new"/g)).toHaveLength(1);
    expect(audit().match(/"method":"session\/prompt"/g)).toHaveLength(2);
    second.terminate();
    resumed.socket.terminate();
  });

  it("continues one conversation after consumer reconnect, bridge reconnect and bridge restart", async () => {
    const logs: string[] = [];
    const makeBridge = () => {
      const bridge = createBridgeAgentApp({
        dir: scratch,
        registrySlug: "codex-acp",
        authStatus: { state: "ok" },
        resolveDistribution: (slug) =>
          slug === "codex-acp"
            ? { command: process.execPath, args: [FIXTURE, "--policies"] }
            : null,
        log: (line) => logs.push(line),
      });
      bridges.push(bridge);
      return bridge;
    };
    const enrollment = await mintEnrollmentToken(db, {}, "http://localhost");
    const machine = await redeemEnrollmentToken(db, { token: enrollment.token, label: "recovery" });
    const bridge = makeBridge();
    let bridgeSocket = await connectBridge(machine.machineId, bridge);
    await waitUntil(async () =>
      (await listAgents(db)).some((a) => a.machineId === machine.machineId),
    );
    const agent = (await listAgents(db)).find((a) => a.machineId === machine.machineId);
    if (!agent) throw new Error("Agent was not registered");
    const credential = await mintConsumerApiKey(db, agent.id, "recovery", "http://localhost");
    let consumer = await connectConsumer(agent.id, credential.rawKey);
    const created = await consumer.client.agent.request(acp.methods.agent.session.new, {
      cwd: "/ignored-consumer-directory",
      mcpServers: [],
    });

    const prompt = async () => {
      expect(
        await consumer.client.agent.request(acp.methods.agent.session.prompt, {
          sessionId: created.sessionId,
          prompt: [{ type: "text", text: "reply PONG" }],
        }),
      ).toEqual({ stopReason: "end_turn" });
    };
    await prompt();
    expect(consumer.messages).toEqual(["PONG"]);
    expect(consumer.permissions()).toBe(1);

    for (const recovery of ["consumer", "bridge", "restart"] as const) {
      consumer.client.close();
      consumer.socket.terminate();
      if (recovery !== "consumer") {
        bridgeSocket.terminate();
        await waitUntil(() => getMachineBridge(machine.machineId) === undefined);
        if (recovery === "restart") {
          await bridge.disposeAllSessions();
          await flushSessionEvents(created.sessionId);
          (
            globalThis as typeof globalThis & {
              __acprouterSessionPersistence?: Map<string, unknown>;
            }
          ).__acprouterSessionPersistence?.clear();
        }
        bridgeSocket = await connectBridge(
          machine.machineId,
          recovery === "restart" ? makeBridge() : bridge,
        );
      }
      consumer = await connectConsumer(agent.id, credential.rawKey);
      await consumer.client.agent.request(acp.methods.agent.session.load, {
        sessionId: created.sessionId,
        cwd: "/ignored-on-recovery",
        mcpServers: [],
      });
      const turn = ["consumer", "bridge", "restart"].indexOf(recovery) + 1;
      // History has arrived before load resolves, without a new permission request.
      expect(consumer.messages).toEqual(Array(turn).fill("PONG"));
      expect(consumer.permissions()).toBe(0);
      await prompt();
      expect(consumer.messages).toEqual(Array(turn + 1).fill("PONG"));
      expect(consumer.permissions()).toBe(1);
    }
    await waitUntil(async () => {
      const history = await listSessionEvents(db, created.sessionId);
      return (
        history.filter(
          (event) =>
            event.type === "session_update" && event.update.sessionUpdate === "agent_message_chunk",
        ).length === 4
      );
    });
    expect(logs.filter((line) => line.includes("spawning "))).toHaveLength(2);
    expect(logs.filter((line) => line.includes("failed to relay"))).toEqual([]);
    const audit = readFileSync(path.join(scratch, ".fake-stdio-events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string });
    expect(audit.filter((event) => event.method === "session/new")).toHaveLength(1);
    expect(audit.filter((event) => event.method === "session/load")).toHaveLength(1);
    expect(audit.filter((event) => event.method === "session/prompt")).toHaveLength(4);
    expect(
      JSON.parse(readFileSync(path.join(scratch, ".fake-stdio-session.json"), "utf8")),
    ).toEqual({
      sessionId: created.sessionId,
      turns: 4,
      policy: "default",
      mode: "default",
    });

    expect(
      created.configOptions?.find((option) => option.id === "permission_mode")?.currentValue,
    ).toBe("default");
    expect(created.modes?.availableModes.map((mode) => mode.id)).toEqual(["default", "full"]);
    const config = await consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
      sessionId: created.sessionId,
      configId: "permission_mode",
      value: "full",
    });
    expect(
      config.configOptions.find((option) => option.id === "permission_mode")?.currentValue,
    ).toBe("full");
    await consumer.client.agent.request(acp.methods.agent.session.setMode, {
      sessionId: created.sessionId,
      modeId: "full",
    });
    expect(
      JSON.parse(readFileSync(path.join(scratch, ".fake-stdio-session.json"), "utf8")),
    ).toMatchObject({ policy: "full", mode: "full" });
    bridgeSocket.terminate();
    await waitUntil(() => getMachineBridge(machine.machineId) === undefined);
    const lastBridge = bridges.at(-1);
    if (!lastBridge) throw new Error("Expected live fixture bridge");
    await lastBridge.disposeAllSessions();
    bridgeSocket = await connectBridge(machine.machineId, makeBridge());
    const loaded = await consumer.client.agent.request(acp.methods.agent.session.load, {
      sessionId: created.sessionId,
      cwd: "/must-stay-ignored",
      mcpServers: [],
    });
    expect(
      loaded.configOptions?.find((option) => option.id === "permission_mode")?.currentValue,
    ).toBe("full");
    expect(loaded.modes?.currentModeId).toBe("full");
    await consumer.client.agent.request(acp.methods.agent.session.setConfigOption, {
      sessionId: created.sessionId,
      configId: "permission_mode",
      value: "default",
    });
    await consumer.client.agent.request(acp.methods.agent.session.setMode, {
      sessionId: created.sessionId,
      modeId: "default",
    });
    const permissionsBefore = consumer.permissions();
    await prompt();
    expect(consumer.permissions()).toBe(permissionsBefore + 1);
    const updatedAudit = readFileSync(path.join(scratch, ".fake-stdio-events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string });
    expect(
      updatedAudit.filter((event) => event.method === "session/set_config_option"),
    ).toHaveLength(2);
    expect(updatedAudit.filter((event) => event.method === "session/set_mode")).toHaveLength(2);
    expect(
      JSON.parse(readFileSync(path.join(scratch, ".fake-stdio-session.json"), "utf8")),
    ).toMatchObject({ turns: 5, policy: "default", mode: "default" });
  });
});
