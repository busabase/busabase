import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { AcpServer } from "@agentclientprotocol/sdk/experimental/server";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import {
  type BridgeAgentHandle,
  createBridgeAgentApp,
} from "../../../../../../apps/acprouter-cli/src/daemon/bridge-agent";
import { runWithMemberContext } from "../../../context";
import * as schema from "../../../db/schema";
import { streamFromWebSocket } from "./acp-ws-stream";
import { listAgents } from "./agents-logic";
import { createConsumerAcpAgentApp, resolveConsumerAcpAuth } from "./consumer-acp-connection";
import { mintConsumerApiKey } from "./consumer-api-keys-logic";
import { acceptMachineBridgeConnection } from "./machine-bridge-connection";
import { mintEnrollmentToken, redeemEnrollmentToken } from "./machines-logic";

const fixturePath = path.resolve(
  __dirname,
  "../../../../../../apps/acprouter-cli/src/daemon/__fixtures__/fake-stdio-agent.mjs",
);
const resources: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const release of resources.splice(0).reverse()) await release();
  vi.unstubAllEnvs();
});
async function waitFor(predicate: () => boolean | Promise<boolean>) {
  await expect.poll(predicate, { timeout: 5000, interval: 10 }).toBe(true);
}

/** Real child stdio → real CLI → machine WS → Router → consumer WS → native callback signal. */
describe("native single request cancellation across all transport hops", () => {
  it.each(["forms", "permissions"] as const)(
    "cancels one native %s request while its sibling and conversation remain live",
    async (kind) => {
      const dir = mkdtempSync(path.join(tmpdir(), "acprouter-native-cancel-"));
      resources.push(() => rmSync(dir, { recursive: true, force: true }));
      const isolatedHome = path.join(dir, "synthetic-home");
      vi.stubEnv("HOME", isolatedHome);
      vi.stubEnv("XDG_CONFIG_HOME", isolatedHome);
      vi.stubEnv("XDG_CACHE_HOME", isolatedHome);
      const database = await PGlite.create();
      resources.push(() => database.close());
      const db = drizzle({ client: database, schema });
      await migrate(db, {
        migrationsFolder: path.resolve(
          __dirname,
          "../../../../../../apps/acprouter/src/db/migrations",
        ),
      });
      const bridgeServer = new WebSocketServer({ port: 0 });
      const consumerServer = new WebSocketServer({ port: 0 });
      for (const server of [bridgeServer, consumerServer]) {
        resources.push(
          () =>
            new Promise<void>((resolve) => {
              for (const socket of server.clients) socket.terminate();
              server.close(() => resolve());
            }),
        );
      }
      bridgeServer.on("connection", (socket, request) => {
        acceptMachineBridgeConnection(
          Promise.resolve(db),
          new URL(request.url ?? "", "http://localhost").searchParams.get("machineId"),
          socket,
        );
      });
      consumerServer.on("connection", (socket, incoming) => {
        const request = new Request(new URL(incoming.url ?? "", "http://localhost"), {
          headers: { authorization: incoming.headers.authorization ?? "" },
        });
        new AcpServer({
          agent: createConsumerAcpAgentApp(
            Promise.resolve(db),
            resolveConsumerAcpAuth(Promise.resolve(db), request),
          ),
        })
          .prepareWebSocketUpgrade()
          .accept(socket);
      });
      const bridgePort = (bridgeServer.address() as { port: number }).port;
      const consumerPort = (consumerServer.address() as { port: number }).port;
      const enrollment = await runWithMemberContext({ db, ownerId: "cancel-owner" }, async () => {
        const minted = await mintEnrollmentToken(db, {}, "http://localhost");
        return redeemEnrollmentToken(db, {
          token: minted.token,
          label: "Native cancellation fixture",
        });
      });
      const bridge: BridgeAgentHandle = createBridgeAgentApp({
        dir,
        registrySlug: "fake-stdio-agent",
        resolveDistribution: () => ({ command: process.execPath, args: [fixturePath] }),
      });
      resources.push(() => bridge.disposeAllSessions());
      const machineSocket = new WebSocket(
        `ws://127.0.0.1:${bridgePort}?machineId=${enrollment.machineId}`,
      );
      const machineConnection = await new Promise<acp.AgentConnection>((resolve, reject) => {
        machineSocket.once("open", () =>
          resolve(bridge.app.connect(streamFromWebSocket(machineSocket))),
        );
        machineSocket.once("error", reject);
      });
      resources.push(() => {
        machineConnection.close();
        machineSocket.terminate();
      });
      let agentId = "";
      await waitFor(async () => {
        const agents = await runWithMemberContext({ db, ownerId: "cancel-owner" }, () =>
          listAgents(db),
        );
        agentId = agents.find((agent) => agent.machineId === enrollment.machineId)?.id ?? "";
        return Boolean(agentId);
      });
      const key = await runWithMemberContext({ db, ownerId: "cancel-owner" }, () =>
        mintConsumerApiKey(db, agentId, "consumer", "http://localhost"),
      );
      const consumerSocket = new WebSocket(`ws://127.0.0.1:${consumerPort}?agentId=${agentId}`, {
        headers: { authorization: `Bearer ${key.rawKey}` },
      });
      const consumerStream = await new Promise<ReturnType<typeof streamFromWebSocket>>(
        (resolve, reject) => {
          consumerSocket.once("open", () => resolve(streamFromWebSocket(consumerSocket)));
          consumerSocket.once("error", reject);
        },
      );
      const signals = new Map<string, AbortSignal>();
      const replies = new Map<string, (value: unknown) => void>();
      let firstAborted = false;
      const waitForAnswer = (name: string, signal: AbortSignal) => {
        signals.set(name, signal);
        return new Promise<unknown>((resolve) => {
          replies.set(name, resolve);
          signal.addEventListener(
            "abort",
            () => {
              if (name === "first") firstAborted = true;
              resolve(
                kind === "forms" ? { action: "cancel" } : { outcome: { outcome: "cancelled" } },
              );
            },
            { once: true },
          );
        });
      };
      const consumer = acp
        .client({ name: "cancellation-observer" })
        .onRequest(
          "elicitation/create",
          ({ params, signal }) =>
            waitForAnswer(
              String(params._meta?.original),
              signal,
            ) as Promise<acp.CreateElicitationResponse>,
        )
        .onRequest(acp.methods.client.session.requestPermission, ({ params, signal }) => {
          const name = params._meta?.original;
          return typeof name === "string"
            ? (waitForAnswer(name, signal) as Promise<acp.RequestPermissionResponse>)
            : {
                outcome: {
                  outcome: "selected" as const,
                  optionId: params.options[0]?.optionId ?? "allow",
                },
              };
        })
        .connect(consumerStream);
      resources.push(() => {
        consumer.close();
        consumerSocket.terminate();
      });
      await consumer.agent.request(acp.methods.agent.initialize, {
        protocolVersion: 1,
        clientCapabilities: { elicitation: { form: {} } },
      });
      const { sessionId } = await consumer.agent.request(acp.methods.agent.session.new, {
        cwd: "/ignored",
        mcpServers: [],
      });
      const prompt = consumer.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: `cancel-parallel-${kind}` }],
      });
      await waitFor(() => signals.size === 2);
      const start = Date.now();
      writeFileSync(
        path.join(dir, ".fake-cancel-first-request"),
        "cancel only native first request\n",
      );
      await waitFor(() => firstAborted);
      expect(Date.now() - start).toBeLessThan(1000);
      expect(signals.get("sibling")?.aborted).toBe(false);
      const siblingResponse =
        kind === "forms"
          ? { action: "accept", content: { answer: "sibling-answer" } }
          : { outcome: { outcome: "selected", optionId: "allow-sibling" } };
      replies.get("sibling")?.(siblingResponse);
      expect((await prompt).stopReason).toBe("end_turn");
      const childEvents = readFileSync(path.join(dir, ".fake-stdio-events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const received = childEvents.find(
        (event) => event.method === "native-parallel-cancellation-responses",
      )?.params?.replies;
      expect(received).toHaveLength(2);
      expect(received[1]).toMatchObject({ result: siblingResponse });
      expect(received[0]?.result).toEqual(
        kind === "forms" ? { action: "cancel" } : { outcome: { outcome: "cancelled" } },
      );
      expect(signals.get("sibling")?.aborted).toBe(false);
      // The same native conversation still executes the following explicit turn.
      expect(
        (
          await consumer.agent.request(acp.methods.agent.session.prompt, {
            sessionId,
            prompt: [{ type: "text", text: "next-explicit-turn" }],
          })
        ).stopReason,
      ).toBe("end_turn");
    },
  );
});
