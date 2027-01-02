import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BeginChannelFilesOutputSchema,
  CHANNEL_FILE_LIMITS,
  CHANNEL_FILE_METHODS,
  ChannelFilesCapabilitySchema,
  CommitChannelFilesOutputSchema,
  ReadChannelFileOutputSchema,
} from "@acprouter/contract";
import * as acp from "@agentclientprotocol/sdk";
import { AcpServer } from "@agentclientprotocol/sdk/experimental/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createBridgeAgentApp } from "../../../../../../apps/acprouter-cli/src/daemon/bridge-agent";
import { supportsChannelFiles } from "../../../../../../apps/acprouter-cli/src/daemon/channel-files";
import { type Database, getDb } from "../../../db";
import { streamFromWebSocket } from "./acp-ws-stream";
import { listAgents } from "./agents-logic";
import { createConsumerAcpAgentApp, resolveConsumerAcpAuth } from "./consumer-acp-connection";
import { mintConsumerApiKey } from "./consumer-api-keys-logic";
import { acceptMachineBridgeConnection } from "./machine-bridge-connection";
import { getMachineBridge } from "./machine-bridge-registry";
import { mintEnrollmentToken, redeemEnrollmentToken } from "./machines-logic";
import { listSessionEvents } from "./session-events-logic";
import { promptAgentSession, startAgentSession } from "./sessions-logic";

const FIXTURE = fileURLToPath(
  new URL(
    "../../../../../../apps/acprouter-cli/src/daemon/__fixtures__/fake-file-stdio-agent.mjs",
    import.meta.url,
  ),
);
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

// Both WebSocket legs, production auth/relay handlers, migrated storage, real stdio and real filesystem.
// The last agent is deterministic, so this proves transport, not a paid model's format understanding.
describe.skipIf(!supportsChannelFiles())("consumer → Router → CLI channel file transfer", () => {
  let scratch: string;
  let db: Database;
  let bridgeServer: WebSocketServer;
  let consumerServer: WebSocketServer;
  const sockets = new Set<WebSocket>();
  const bridges: ReturnType<typeof createBridgeAgentApp>[] = [];
  const resourceProfile = {
    frameCount: 0,
    largestFrameBytes: 0,
    rssAtFirstFileFrame: 0,
    peakRssAfterFileFrame: 0,
  };
  const sampleResources = () => {
    if (resourceProfile.rssAtFirstFileFrame)
      resourceProfile.peakRssAfterFileFrame = Math.max(
        resourceProfile.peakRssAfterFileFrame,
        process.memoryUsage().rss,
      );
  };
  const profileSocket = (socket: WebSocket) => {
    socket.on("message", (data) => {
      resourceProfile.frameCount += 1;
      const bytes = Array.isArray(data)
        ? data.reduce((sum, part) => sum + part.byteLength, 0)
        : data.byteLength;
      resourceProfile.largestFrameBytes = Math.max(resourceProfile.largestFrameBytes, bytes);
      if (!resourceProfile.rssAtFirstFileFrame && String(data).includes("_buda/channel_files/"))
        resourceProfile.rssAtFirstFileFrame = process.memoryUsage().rss;
      sampleResources();
    });
  };
  let profileTimer: ReturnType<typeof setInterval> | undefined;

  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "channel-files-relay-"));
    process.env.PG_DATABASE_URL = "pglite://memory://channel-files-relay";
    db = await getDb({
      migrationsFolder: path.resolve(
        __dirname,
        "../../../../../../apps/acprouter/src/db/migrations",
      ),
    });
    bridgeServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => bridgeServer.once("listening", resolve));
    bridgeServer.on("connection", (socket, request) => {
      sockets.add(socket);
      profileSocket(socket);
      acceptMachineBridgeConnection(
        Promise.resolve(db),
        new URL(request.url ?? "", "http://localhost").searchParams.get("machineId"),
        socket,
      );
    });
    consumerServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => consumerServer.once("listening", resolve));
    consumerServer.on("connection", (socket, request) => {
      sockets.add(socket);
      profileSocket(socket);
      const url = new URL(request.url ?? "", "http://localhost");
      const identity = resolveConsumerAcpAuth(
        Promise.resolve(db),
        new Request(url, { headers: { authorization: request.headers.authorization ?? "" } }),
      );
      new AcpServer({ agent: createConsumerAcpAgentApp(Promise.resolve(db), identity) })
        .prepareWebSocketUpgrade()
        .accept(socket);
    });
    profileTimer = setInterval(sampleResources, 10);
    profileTimer.unref();
  });

  afterAll(async () => {
    sampleResources();
    if (profileTimer) clearInterval(profileTimer);
    for (const bridge of bridges) await bridge.disposeAllSessions();
    for (const socket of sockets) socket.terminate();
    if (bridgeServer) await new Promise<void>((resolve) => bridgeServer.close(() => resolve()));
    if (consumerServer) await new Promise<void>((resolve) => consumerServer.close(() => resolve()));
    if (scratch) await rm(scratch, { recursive: true, force: true });
    if (process.env.CHANNEL_FILE_PROFILE_PATH)
      await writeFile(
        process.env.CHANNEL_FILE_PROFILE_PATH,
        JSON.stringify(resourceProfile, null, 2),
        { mode: 0o600 },
      );
  });

  async function connectBridge(machineId: string, app: acp.AgentApp) {
    const previous = getMachineBridge(machineId)?.connection;
    const socket = new WebSocket(
      `ws://127.0.0.1:${(bridgeServer.address() as { port: number }).port}?machineId=${machineId}`,
    );
    sockets.add(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.once("open", () => {
        app.connect(streamFromWebSocket(socket));
        resolve();
      });
    });
    await expect
      .poll(
        () => {
          const current = getMachineBridge(machineId)?.connection;
          return current !== undefined && current !== previous;
        },
        { timeout: 8000 },
      )
      .toBe(true);
    return socket;
  }

  async function consumer(agentId: string, key: string) {
    const socket = new WebSocket(
      `ws://127.0.0.1:${(consumerServer.address() as { port: number }).port}?agentId=${agentId}`,
      { headers: { authorization: `Bearer ${key}` } },
    );
    sockets.add(socket);
    const updates: string[] = [];
    const connection = await new Promise<acp.ClientConnection>((resolve, reject) => {
      socket.once("error", reject);
      socket.once("open", () =>
        resolve(
          acp
            .client({ name: "file-transport-test" })
            .onNotification(acp.methods.client.session.update, ({ params }) => {
              if (
                params.update.sessionUpdate === "agent_message_chunk" &&
                params.update.content.type === "text"
              )
                updates.push(params.update.content.text);
            })
            .connect(streamFromWebSocket(socket)),
        ),
      );
    });
    await connection.agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: { _meta: { acprouter: { resumeWithoutReplay: 1 } } },
    });
    return { connection, updates };
  }

  async function newMachine() {
    const enrollment = await mintEnrollmentToken(db, {}, "http://localhost");
    return redeemEnrollmentToken(db, { token: enrollment.token, label: "file-transport" });
  }

  it("moves exact binary bytes to a real native subprocess and returns its actual generated file", async () => {
    const machine = await newMachine();
    const bridge = createBridgeAgentApp({
      dir: scratch,
      registrySlug: "codex-acp",
      authStatus: { state: "ok" },
      resolveDistribution: () => ({ command: process.execPath, args: [FIXTURE] }),
    });
    bridges.push(bridge);
    let bridgeSocket = await connectBridge(machine.machineId, bridge.app);
    await expect
      .poll(
        async () => (await listAgents(db)).find((agent) => agent.machineId === machine.machineId),
        { timeout: 8000 },
      )
      .toBeDefined();
    const agent = (await listAgents(db)).find((item) => item.machineId === machine.machineId);
    if (!agent) throw new Error("Missing bridged Agent");
    const key = await mintConsumerApiKey(db, agent.id, "files", "http://localhost");
    const client = await consumer(agent.id, key.rawKey);
    const created = await client.connection.agent.request(acp.methods.agent.session.new, {
      cwd: "/ignored",
      mcpServers: [],
    });
    expect(ChannelFilesCapabilitySchema.parse(created._meta?.channelFiles)).toEqual(
      CHANNEL_FILE_LIMITS,
    );
    await expect(
      promptAgentSession(db, {
        agentId: agent.id,
        sessionId: created.sessionId,
        text: "wrong surface",
        receiveFiles: true,
      }).next(),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const bytes = randomBytes(CHANNEL_FILE_LIMITS.chunkBytes + 91);
    const params = {
      sessionId: created.sessionId,
      turnId: "file-turn",
      files: [
        {
          fileId: "input",
          name: "original.bin",
          mimeType: "application/octet-stream",
          sizeBytes: bytes.length,
          sha256: hash(bytes),
        },
      ],
    };
    const prepared = BeginChannelFilesOutputSchema.parse(
      await client.connection.agent.request(CHANNEL_FILE_METHODS.begin, params),
    );
    const scope = {
      sessionId: created.sessionId,
      turnId: params.turnId,
      transferId: prepared.transferId,
    };
    await expect(
      client.connection.agent.request(CHANNEL_FILE_METHODS.commit, scope),
    ).rejects.toThrow();
    await expect(
      client.connection.agent.request(acp.methods.agent.session.prompt, {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "must not execute" }],
        _meta: { channelFiles: { turnId: scope.turnId, transferId: scope.transferId } },
      }),
    ).rejects.toThrow();
    for (let offset = 0; offset < bytes.length; offset += CHANNEL_FILE_LIMITS.chunkBytes) {
      const chunk = bytes.subarray(offset, offset + CHANNEL_FILE_LIMITS.chunkBytes);
      const write = {
        ...scope,
        fileId: "input",
        offset,
        data: chunk.toString("base64"),
        sha256: hash(chunk),
      };
      await client.connection.agent.request(CHANNEL_FILE_METHODS.write, write);
      await client.connection.agent.request(CHANNEL_FILE_METHODS.write, write);
    }
    const committed = CommitChannelFilesOutputSchema.parse(
      await client.connection.agent.request(CHANNEL_FILE_METHODS.commit, scope),
    );
    expect(await readFile(committed.files[0]?.path as string)).toEqual(bytes);
    await client.connection.agent.request(acp.methods.agent.session.prompt, {
      sessionId: created.sessionId,
      prompt: [
        {
          type: "text",
          text: `CHANNEL_FILES_TEST:${JSON.stringify({ input: committed.files[0]?.path, output: committed.outputDirectory })}`,
        },
      ],
      _meta: { channelFiles: { turnId: scope.turnId, transferId: scope.transferId } },
    });
    expect(client.updates.at(-1)).toBe(`${hash(bytes)} [send:copy.bin]`);
    const output: Buffer[] = [];
    for (let offset = 0; offset < bytes.length; offset += CHANNEL_FILE_LIMITS.chunkBytes) {
      const chunk = ReadChannelFileOutputSchema.parse(
        await client.connection.agent.request(CHANNEL_FILE_METHODS.read, {
          ...scope,
          path: "copy.bin",
          offset,
          length: CHANNEL_FILE_LIMITS.chunkBytes,
        }),
      );
      expect(chunk.sha256).toBe(hash(bytes));
      output.push(Buffer.from(chunk.data, "base64"));
    }
    expect(Buffer.concat(output)).toEqual(bytes);
    expect(resourceProfile.largestFrameBytes).toBeLessThanOrEqual(512 * 1024);
    const audit = (await readFile(path.join(scratch, ".file-agent-events.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(audit).toHaveLength(1);
    expect(audit[0].params._meta.channelFiles).toBeUndefined();
    expect(JSON.stringify(await listSessionEvents(db, created.sessionId))).not.toContain(
      bytes.toString("base64"),
    );

    const otherKey = await mintConsumerApiKey(db, agent.id, "other", "http://localhost");
    const other = await consumer(agent.id, otherKey.rawKey);
    await expect(
      other.connection.agent.request(CHANNEL_FILE_METHODS.read, {
        ...scope,
        path: "copy.bin",
        offset: 0,
        length: 1,
      }),
    ).rejects.toThrow("Session is unavailable");
    await expect(
      client.connection.agent.request(CHANNEL_FILE_METHODS.read, {
        ...scope,
        path: "../../outside",
        offset: 0,
        length: 1,
      }),
    ).rejects.toThrow();
    await client.connection.agent.request(CHANNEL_FILE_METHODS.release, scope);

    const followUp = BeginChannelFilesOutputSchema.parse(
      await client.connection.agent.request(CHANNEL_FILE_METHODS.begin, {
        sessionId: created.sessionId,
        turnId: "follow-up",
        files: [],
      }),
    );
    const followUpScope = {
      sessionId: created.sessionId,
      turnId: "follow-up",
      transferId: followUp.transferId,
    };
    await client.connection.agent.request(CHANNEL_FILE_METHODS.commit, followUpScope);
    // A later native turn reads its previous staged file without uploading or reopening its old RPC handle.
    await client.connection.agent.request(acp.methods.agent.session.prompt, {
      sessionId: created.sessionId,
      prompt: [
        {
          type: "text",
          text: `CHANNEL_FILES_TEST:${JSON.stringify({ input: committed.files[0]?.path, output: followUp.outputDirectory })}`,
        },
      ],
      _meta: {
        channelFiles: { turnId: followUpScope.turnId, transferId: followUpScope.transferId },
      },
    });
    const followUpResult = ReadChannelFileOutputSchema.parse(
      await client.connection.agent.request(CHANNEL_FILE_METHODS.read, {
        ...followUpScope,
        path: "copy.bin",
        offset: 0,
        length: CHANNEL_FILE_LIMITS.chunkBytes,
      }),
    );
    expect(followUpResult.sha256).toBe(hash(bytes));
    await expect(
      client.connection.agent.request(CHANNEL_FILE_METHODS.read, {
        ...scope,
        path: "copy.bin",
        offset: 0,
        length: 1,
      }),
    ).rejects.toThrow("TRANSFER_UNAVAILABLE");
    await client.connection.agent.request(CHANNEL_FILE_METHODS.release, followUpScope);

    const stale = BeginChannelFilesOutputSchema.parse(
      await client.connection.agent.request(CHANNEL_FILE_METHODS.begin, {
        sessionId: created.sessionId,
        turnId: "stale",
        files: [],
      }),
    );
    bridgeSocket.terminate();
    await expect.poll(() => getMachineBridge(machine.machineId), { timeout: 8000 }).toBeUndefined();
    bridgeSocket = await connectBridge(machine.machineId, bridge.app);
    await client.connection.agent.request(acp.methods.agent.session.load, {
      sessionId: created.sessionId,
      cwd: "/ignored",
      mcpServers: [],
      _meta: { acprouter: { replayHistory: false } },
    });
    await expect(
      client.connection.agent.request(CHANNEL_FILE_METHODS.commit, {
        sessionId: created.sessionId,
        turnId: "stale",
        transferId: stale.transferId,
      }),
    ).rejects.toThrow("SCOPE_REVOKED");
    expect(
      (await readFile(path.join(scratch, ".file-agent-events.jsonl"), "utf8")).trim().split("\n"),
    ).toHaveLength(2);
    bridgeSocket.terminate();
  });

  it("downloads a dashboard upload and a follow-up export without journaling the payload", async () => {
    const machine = await newMachine();
    const bridge = createBridgeAgentApp({
      dir: scratch,
      registrySlug: "claude-acp",
      authStatus: { state: "ok" },
      resolveDistribution: () => ({ command: process.execPath, args: [FIXTURE] }),
    });
    bridges.push(bridge);
    await connectBridge(machine.machineId, bridge.app);
    const findAgent = async () =>
      (await listAgents(db)).find((item) => item.machineId === machine.machineId);
    await expect.poll(findAgent, { timeout: 8000 }).toBeDefined();
    const agent = await findAgent();
    if (!agent) throw new Error("Missing dashboard Agent");
    const { sessionId } = await startAgentSession(db, agent.id);
    const bytes = randomBytes(CHANNEL_FILE_LIMITS.chunkBytes + 5);
    const base = { agentId: agent.id, sessionId, text: "DASHBOARD_FILES_TEST" };
    for (const upload of [true, false]) {
      const events = await Array.fromAsync(
        promptAgentSession(db, {
          ...base,
          ...(upload
            ? {
                attachments: [
                  {
                    kind: "file" as const,
                    filename: "order.bin",
                    mimeType: "application/octet-stream",
                    data: bytes.toString("base64"),
                  },
                ],
              }
            : { receiveFiles: true }),
        }),
      );
      expect(events.at(-2)).toMatchObject({
        type: "session_update",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "resource",
            resource: {
              uri: "attachment:///copy.bin",
              blob: (upload ? bytes : Buffer.from("export")).toString("base64"),
            },
          },
        },
      });
      expect(events.at(-1)).toMatchObject({ type: "turn_ended", stopReason: "end_turn" });
    }
    const history = JSON.stringify(await listSessionEvents(db, sessionId));
    expect(history).toContain("DASHBOARD_FILES_TEST");
    expect(history).not.toContain(".buda-channel-files");
    expect(history).not.toContain(bytes.toString("base64"));
    expect(history).not.toContain("attachment:///copy.bin");
  });

  it("preserves text with an older CLI and refuses general files without inventing a capability", async () => {
    const machine = await newMachine();
    const legacy = acp
      .agent({ name: "legacy-bridge" })
      .onRequest(acp.methods.agent.initialize, () => ({
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        authMethods: [],
        _meta: {
          registrySlug: "claude-acp",
          cwd: scratch,
          detectedVersion: "legacy",
          authState: "ok",
          authDetail: null,
        },
      }))
      .onRequest(acp.methods.agent.session.new, () => ({
        sessionId: `legacy-${machine.machineId}`,
        _meta: { promptCapabilities: {} },
      }))
      .onRequest(acp.methods.agent.session.prompt, () => ({ stopReason: "end_turn" }));
    await connectBridge(machine.machineId, legacy);
    await expect
      .poll(
        async () => (await listAgents(db)).find((agent) => agent.machineId === machine.machineId),
        { timeout: 8000 },
      )
      .toBeDefined();
    const agent = (await listAgents(db)).find((item) => item.machineId === machine.machineId);
    if (!agent) throw new Error("Missing legacy Agent");
    const key = await mintConsumerApiKey(db, agent.id, "legacy", "http://localhost");
    const client = await consumer(agent.id, key.rawKey);
    const created = await client.connection.agent.request(acp.methods.agent.session.new, {
      cwd: "/ignored",
      mcpServers: [],
    });
    expect(created._meta?.channelFiles).toBeUndefined();
    await expect(
      client.connection.agent.request(CHANNEL_FILE_METHODS.begin, {
        sessionId: created.sessionId,
        turnId: "legacy-files",
        files: [],
      }),
    ).rejects.toThrow("CHANNEL_FILES_UNSUPPORTED");
    expect(
      await client.connection.agent.request(acp.methods.agent.session.prompt, {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "text remains supported" }],
      }),
    ).toEqual({ stopReason: "end_turn" });
  });
});
