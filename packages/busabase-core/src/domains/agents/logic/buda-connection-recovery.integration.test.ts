import { createServer, type Server } from "node:http";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { RPCHandler } from "@orpc/server/fetch";
import { AgentConnectionIssueVOSchema } from "busabase-contract/domains/agents/types";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { runWithBusabaseContext } from "../../../context";
import * as schema from "../../../db/schema";
import { decodeVaultValue, encodeVaultValue } from "../../vault/logic/vault-crypto";
import { busabaseVaultItems } from "../../vault/schema/vault-items";
import { agentsRouter } from "../router";
import { listCatalog } from "./agent-catalog";
import { getAgentConnectionDetail } from "./agent-connection-detail";
import { listAgentConnections } from "./agent-connection-list";
import { describeAgentSessionStorageError } from "./agent-session-diagnostics";
import { connectBudaAcp } from "./buda-acp-connection";
import {
  getBudaConnection,
  listBudaConnections,
  markBudaConnectionRejected,
  saveBudaConnection,
} from "./buda-connection";
import {
  budaConnectionError,
  budaConnectionIssue,
  getBudaConnectionIssue,
} from "./buda-connection-issue";
import { createAgentWebSocketStream, normalizeBudaConnectionFailure } from "./buda-websocket";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Required fixture value missing");
  return value;
}

const LEGACY_AUTH_MESSAGE =
  "Unauthorized: connect with a valid ACP OAuth token or `Authorization: Bearer sk_...` personal API key, plus `?agentId=<id>` naming an agent you have access to.";

describe("Buda credential recovery — encrypted PGlite and real ACP sockets", () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let http: Server;
  let ws: WebSocketServer;
  let endpoint: string;
  let authFailure: "none" | "standard" | "legacy" = "none";
  let upgradeStatus = 0;
  let oauthReply: { status: number; body: unknown } = {
    status: 503,
    body: { error: "unavailable" },
  };
  const asOwner = <T>(operation: () => Promise<T>, spaceId = "recovery-space") =>
    runWithBusabaseContext({ db, actorId: "owner", spaceId }, operation);
  const credential = (agentId: string, accessToken = "private-fixture-token") => ({
    kind: "api-token" as const,
    endpoint: `${endpoint}?agentId=${agentId}`,
    accessToken,
    agentId,
    agentName: `Agent ${agentId}`,
  });

  beforeAll(async () => {
    vi.stubEnv("BUSABASE_VAULT_ENCRYPTION_KEY", "recovery-fixture-encryption-key");
    client = new PGlite({ extensions: { pg_trgm } });
    db = drizzle({ client, schema });
    await migrate(db, {
      migrationsFolder: path.resolve(
        import.meta.dirname,
        "../../../../../../apps/busabase/src/db/migrations",
      ),
    });
    http = createServer((_request, response) => {
      response.writeHead(oauthReply.status, { "content-type": "application/json" });
      response.end(JSON.stringify(oauthReply.body));
    });
    ws = new WebSocketServer({ noServer: true });
    http.on("upgrade", (request, socket, head) => {
      if (upgradeStatus) {
        socket.end(
          `HTTP/1.1 ${upgradeStatus} Rejected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
        );
        return;
      }
      ws.handleUpgrade(request, socket, head, (connection) =>
        ws.emit("connection", connection, request),
      );
    });
    ws.on("connection", (socket) => {
      socket.on("message", (message) => {
        const input = JSON.parse(String(message)) as { id: number; method: string };
        socket.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: input.id,
            ...(authFailure === "standard"
              ? {
                  error: {
                    code: -32000,
                    message: "Authentication required",
                    data: { reason: "credential_rejected", reconnectRequired: true },
                  },
                }
              : authFailure === "legacy"
                ? {
                    error: {
                      code: -32603,
                      message: "Internal error",
                      data: { details: LEGACY_AUTH_MESSAGE },
                    },
                  }
                : {
                    result: {
                      protocolVersion: 1,
                      agentCapabilities: {},
                      agentInfo: { name: "Fixture agent", version: "1" },
                    },
                  }),
          }),
        );
      });
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    if (!address || typeof address !== "object") throw new Error("Missing fixture address");
    endpoint = `ws://127.0.0.1:${address.port}/api/acp`;
    vi.stubEnv("BUDA_ACP_URL", endpoint);
    vi.stubEnv("BUDA_OAUTH_ORIGIN", `http://127.0.0.1:${address.port}`);
  });
  beforeEach(async () => {
    authFailure = "none";
    upgradeStatus = 0;
    oauthReply = { status: 503, body: { error: "unavailable" } };
    await db.delete(busabaseVaultItems);
  });
  afterAll(async () => {
    for (const socket of ws?.clients ?? []) socket.terminate();
    await new Promise<void>((resolve) => ws?.close(() => resolve()));
    await new Promise<void>((resolve) => http?.close(() => resolve()));
    await client?.close();
    vi.unstubAllEnvs();
  });

  it("isolates unreadable credentials, retains healthy rows and returns structured direct errors", async () =>
    asOwner(async () => {
      await saveBudaConnection(credential("healthy"));
      await saveBudaConnection(credential("unreadable"));
      const rows = await db.select().from(busabaseVaultItems);
      const bad = rows.find((row) => row.key.endsWith(":unreadable"));
      expect(bad).toBeDefined();
      await db
        .update(busabaseVaultItems)
        .set({
          valuePayload: {
            version: 1,
            encoding: "encrypted",
            algorithm: "aes-256-gcm",
            iv: "bad",
            tag: "bad",
            ciphertext: "DO_NOT_LOG_CIPHERTEXT",
          },
        })
        .where(eq(busabaseVaultItems.id, required(bad).id));
      const logs = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const list = await listAgentConnections("space");
        expect(list.find((row) => row.slug === "buda:healthy")).toMatchObject({ connected: true });
        expect(list.find((row) => row.slug === "buda:unreadable")).toMatchObject({
          connected: false,
          connectionIssue: {
            reason: "credential_unreadable",
            stage: "vault_decode",
            reconnectRequired: true,
            retryable: false,
          },
        });
        const issue = required(list.find((row) => row.slug === "buda:unreadable")?.connectionIssue);
        expect(AgentConnectionIssueVOSchema.safeParse(issue).success).toBe(true);
        await expect(getBudaConnection("buda:healthy")).resolves.toMatchObject({
          agentId: "healthy",
        });
        await expect(getAgentConnectionDetail("buda:missing")).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
        await expect(getBudaConnection("buda:unreadable")).rejects.toMatchObject({
          code: "AGENT_CONNECTION_RECONNECT_REQUIRED",
          status: 412,
          data: issue,
        });
        await listBudaConnections();
        expect(
          logs.mock.calls.filter((call) =>
            JSON.stringify(call).includes("buda_connection_unavailable"),
          ),
        ).toHaveLength(1);
        expect(JSON.stringify([list, logs.mock.calls])).not.toMatch(
          /private-fixture-token|DO_NOT_LOG_CIPHERTEXT|ciphertext|Bearer/,
        );
        await saveBudaConnection(credential("unreadable", "replacement-secret"));
        expect(await db.select().from(busabaseVaultItems)).toHaveLength(2);
        await expect(getBudaConnection("buda:unreadable")).resolves.toMatchObject({
          accessToken: "replacement-secret",
        });
      } finally {
        logs.mockRestore();
      }
    }));

  it("keeps the catalog available when saved connection JSON is invalid", async () =>
    asOwner(async () => {
      await saveBudaConnection(credential("broken"));
      const [row] = await db.select().from(busabaseVaultItems);
      await db
        .update(busabaseVaultItems)
        .set({ valuePayload: encodeVaultValue("{invalid fixture json") })
        .where(eq(busabaseVaultItems.id, required(row).id));
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(JSON.stringify({ agents: [] })));
      try {
        const catalog = await listCatalog();
        expect(catalog.find((entry) => entry.slug === "buda")).toMatchObject({
          available: false,
          connectedAgents: [],
        });
        await expect(getBudaConnection("buda:broken")).rejects.toMatchObject({
          data: { reason: "credential_invalid", stage: "payload_validation" },
        });
      } finally {
        fetchSpy.mockRestore();
      }
    }));

  it.each(["standard", "legacy"] as const)(
    "marks a deleted upstream API key after a real %s post-upgrade auth failure",
    async (mode) =>
      asOwner(async () => {
        await connectBudaAcp({
          endpoint,
          agentId: "deleted-key-agent",
          apiToken: "private-fixture-token",
        });
        const connection = await getBudaConnection("buda:deleted-key-agent");
        expect(connection).not.toBeNull();
        authFailure = mode;
        const launch = {
          slug: required(connection).slug,
          url: required(required(connection).endpoint),
          bindingRef: required(connection).bindingRef,
          authHeader: `Bearer ${required(connection).accessToken}`,
        };
        let upstreamError: unknown;
        try {
          await acp
            .client({ name: "recovery-test" })
            .connectWith(
              createAgentWebSocketStream(launch, { headers: { Authorization: launch.authHeader } }),
              (ctx) =>
                ctx.request(acp.methods.agent.initialize, {
                  protocolVersion: 1,
                  clientCapabilities: {},
                }),
            );
        } catch (error) {
          upstreamError = error;
        }
        const error = await normalizeBudaConnectionFailure(upstreamError, launch);
        expect(error).toMatchObject({
          code: "AGENT_CONNECTION_RECONNECT_REQUIRED",
          data: { reason: "credential_rejected", stage: "initialize" },
        });
        expect(
          (await listAgentConnections("space")).find(
            (row) => row.slug === required(connection).slug,
          ),
        ).toMatchObject({ connected: false, connectionIssue: { reason: "credential_rejected" } });
        await expect(getBudaConnection(required(connection).slug)).rejects.toMatchObject({
          code: "AGENT_CONNECTION_RECONNECT_REQUIRED",
        });
        authFailure = "none";
        await connectBudaAcp({
          endpoint,
          agentId: "deleted-key-agent",
          apiToken: "replacement-secret",
        });
        await expect(getBudaConnection(required(connection).slug)).resolves.toMatchObject({
          accessToken: "replacement-secret",
        });
      }),
  );

  it.each([
    [401, "credential_rejected"],
    [403, "access_denied"],
    [503, "upstream_unavailable"],
  ] as const)(
    "projects real HTTP %s without exposing or saving an invalid token",
    async (status, reason) =>
      asOwner(async () => {
        upgradeStatus = status;
        await expect(
          connectBudaAcp({ endpoint, agentId: "new-agent", apiToken: "DO_NOT_LOG_SECRET" }),
        ).rejects.toMatchObject({ data: { reason, stage: "websocket_upgrade" } });
        expect(await db.select().from(busabaseVaultItems)).toEqual([]);
      }),
  );

  it("fences a late rejection by revision, token and workspace", async () =>
    asOwner(async () => {
      await saveBudaConnection(credential("race", "old-token"));
      const original = required(await getBudaConnection("buda:race"));
      const issue = budaConnectionIssue("credential_rejected", "initialize", original.bindingRef);
      const [row] = await db.select().from(busabaseVaultItems);
      const stored = JSON.parse(decodeVaultValue(required(row).valuePayload));
      await db
        .update(busabaseVaultItems)
        .set({
          valuePayload: encodeVaultValue(
            JSON.stringify({ ...stored, accessToken: "refreshed-token" }),
          ),
        })
        .where(eq(busabaseVaultItems.id, required(row).id));
      await markBudaConnectionRejected(original.bindingRef, issue, original.accessToken);
      await expect(getBudaConnection("buda:race")).resolves.toMatchObject({
        bindingRef: original.bindingRef,
        accessToken: "refreshed-token",
      });
      await saveBudaConnection(credential("race", "reconnected-token"));
      await markBudaConnectionRejected(original.bindingRef, issue, original.accessToken);
      await expect(getBudaConnection("buda:race")).resolves.toMatchObject({
        accessToken: "reconnected-token",
      });
      const current = required(await getBudaConnection("buda:race"));
      await asOwner(
        () => markBudaConnectionRejected(current.bindingRef, issue, current.accessToken),
        "other-space",
      );
      await expect(getBudaConnection("buda:race")).resolves.toMatchObject({
        accessToken: "reconnected-token",
      });
    }));

  const expiredOAuth = () => ({
    accessToken: "old-private-access",
    refreshToken: "private-refresh",
    expiresAt: "2020-01-01T00:00:00.000Z",
    agentId: "oauth-agent",
    agentName: "OAuth agent",
  });

  it.each([
    null,
    {},
    { access_token: 42, refresh_token: "r", expires_in: 100 },
    { access_token: "a", refresh_token: "r", expires_in: 0 },
    { access_token: "a", refresh_token: "r", expires_in: "forever" },
  ])("returns a safe structured error for invalid refresh JSON: %j", async (body) =>
    asOwner(async () => {
      await saveBudaConnection(expiredOAuth());
      oauthReply = { status: 200, body };
      await expect(getBudaConnection("buda:oauth-agent")).rejects.toMatchObject({
        code: "AGENT_CONNECTION_UNAVAILABLE",
        data: {
          reason: "invalid_response",
          stage: "oauth_refresh",
          retryable: true,
          reconnectRequired: false,
        },
      });
      expect((await listBudaConnections())[0]?.connectionIssue).toBeUndefined();
    }),
  );

  it("distinguishes invalid_grant from a temporary OAuth provider outage", async () =>
    asOwner(async () => {
      await saveBudaConnection(expiredOAuth());
      oauthReply = {
        status: 503,
        body: { error: "temporarily_unavailable", description: "DO_NOT_LOG_PRIVATE" },
      };
      await expect(getBudaConnection("buda:oauth-agent")).rejects.toMatchObject({
        data: { reason: "upstream_unavailable", retryable: true, reconnectRequired: false },
      });
      expect((await listBudaConnections())[0]?.connectionIssue).toBeUndefined();
      oauthReply = {
        status: 400,
        body: { error: "invalid_grant", description: "DO_NOT_LOG_PRIVATE" },
      };
      await expect(getBudaConnection("buda:oauth-agent")).rejects.toMatchObject({
        data: { reason: "credential_rejected", stage: "oauth_refresh", reconnectRequired: true },
      });
      expect((await listBudaConnections())[0]?.connectionIssue).toMatchObject({
        reason: "credential_rejected",
      });
    }));

  it("preserves a structured connection outage through the real RPC error boundary", async () =>
    asOwner(async () => {
      const stopped = createServer();
      await new Promise<void>((resolve) => stopped.listen(0, "127.0.0.1", resolve));
      const address = stopped.address();
      if (!address || typeof address !== "object")
        throw new Error("Missing closed endpoint address");
      const unavailableEndpoint = `ws://127.0.0.1:${address.port}/api/acp`;
      await new Promise<void>((resolve) => stopped.close(() => resolve()));
      vi.stubEnv("BUDA_ACP_URL", unavailableEndpoint);
      try {
        const handler = new RPCHandler({ core: { agents: agentsRouter } });
        const result = await handler.handle(
          new Request("http://busabase.test/api/rpc/core/agents/connections/connectBuda", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              json: {
                endpoint: unavailableEndpoint,
                agentId: "offline-agent",
                apiToken: "sk_private_rpc_fixture_token",
              },
            }),
          }),
          { context: {}, prefix: "/api/rpc" },
        );
        expect(result.matched).toBe(true);
        if (!result.matched) throw new Error("Connection RPC did not match");
        expect(result.response.status).toBe(503);
        const body = await result.response.json();
        expect(body).toMatchObject({
          json: {
            code: "AGENT_CONNECTION_UNAVAILABLE",
            status: 503,
            message: "Buda is temporarily unavailable. Try again shortly.",
            data: {
              provider: "buda",
              reason: "upstream_unavailable",
              retryable: true,
              reconnectRequired: false,
            },
          },
        });
        expect(JSON.stringify(body)).not.toMatch(
          /sk_private_rpc_fixture_token|ECONNREFUSED|cause|Conversation history/,
        );
      } finally {
        vi.stubEnv("BUDA_ACP_URL", endpoint);
      }
    }));

  it("does not treat arbitrary provider messages as revoked credentials", async () =>
    asOwner(async () => {
      const arbitrary = new acp.RequestError(-32603, "Internal error", {
        details: `${LEGACY_AUTH_MESSAGE} echoed-token`,
      });
      const projected = await normalizeBudaConnectionFailure(arbitrary, {
        slug: "buda:test",
        url: endpoint,
      });
      expect(projected).toMatchObject({
        code: "AGENT_CONNECTION_UNAVAILABLE",
        data: { reason: "invalid_response", retryable: true, reconnectRequired: false },
      });
      expect(JSON.stringify(projected)).not.toContain("echoed-token");
      expect(
        await normalizeBudaConnectionFailure(arbitrary, { slug: "acprouter:test", url: endpoint }),
      ).toBe(arbitrary);
      const databaseError = Object.assign(new Error("private query failure"), { code: "42P01" });
      expect(
        await normalizeBudaConnectionFailure(databaseError, { slug: "buda:test", url: endpoint }),
      ).toBe(databaseError);
      expect(
        getBudaConnectionIssue(
          budaConnectionError(budaConnectionIssue("upstream_unavailable", "initialize")),
        ),
      ).toMatchObject({ retryable: true, reconnectRequired: false });
      const malformed = Object.assign(
        budaConnectionError(budaConnectionIssue("credential_invalid", "payload_validation")),
        { data: { reason: "injected-secret" } },
      );
      expect(getBudaConnectionIssue(malformed)).toBeUndefined();
      const network = await normalizeBudaConnectionFailure(
        Object.assign(new Error("DO_NOT_LOG_RAW"), { code: "ECONNREFUSED" }),
        { slug: "buda:test", url: endpoint },
      );
      expect(network).toMatchObject({
        data: { reason: "upstream_unavailable", retryable: true, reconnectRequired: false },
      });
      expect(describeAgentSessionStorageError(network).driverCode).toBe("ECONNREFUSED");
      expect((network as Error).cause).toEqual({ code: "ECONNREFUSED" });
      expect(Object.getOwnPropertyDescriptor(network, "cause")?.enumerable).toBe(false);
      expect(JSON.stringify(network)).not.toMatch(/DO_NOT_LOG_RAW|ECONNREFUSED/);
      expect(describeAgentSessionStorageError(projected).driverCode).toBeUndefined();
      const revoked = await normalizeBudaConnectionFailure(acp.RequestError.authRequired(), {
        slug: "buda:test",
        url: endpoint,
      });
      expect(getBudaConnectionIssue(revoked)).toMatchObject({
        reason: "credential_rejected",
        retryable: false,
      });
      expect(describeAgentSessionStorageError(revoked).driverCode).toBeUndefined();
    }));
});
