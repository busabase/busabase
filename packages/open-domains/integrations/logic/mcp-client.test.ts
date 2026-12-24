import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  callValidatedRemoteMcpTool,
  createMcpServerUrl,
  isMcpAuthorizationError,
  listRemoteMcpTools,
  McpToolNotExposedError,
} from "./mcp-client";

describe("createMcpServerUrl", () => {
  it("accepts HTTPS server URLs unchanged", () => {
    expect(createMcpServerUrl("https://mcp.example.com/sse").toString()).toBe(
      "https://mcp.example.com/sse",
    );
  });

  it("accepts loopback HTTP for local development", () => {
    for (const url of [
      "http://localhost:3111/mcp",
      "http://127.0.0.1:3111/mcp",
      "http://[::1]:3111/mcp",
    ]) {
      expect(createMcpServerUrl(url).toString()).toBe(url);
    }
  });

  it("rejects non-loopback HTTP", () => {
    expect(() => createMcpServerUrl("http://mcp.example.com/sse")).toThrow(
      "MCP server URL must use HTTPS outside local development",
    );
  });
});

// ── Against real MCP servers on loopback ────────────────────────────────────

function echoServer() {
  const server = new McpServer({ name: "echo", version: "1.0.0" });
  server.registerTool(
    "echo",
    { description: "Echo text back", inputSchema: {} },
    async (args: Record<string, unknown>) => ({
      content: [{ type: "text" as const, text: JSON.stringify(args) }],
    }),
  );
  return server;
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(() => r(null)))));
});

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Streamable HTTP, stateless, requiring `Authorization: Bearer good`. */
const streamableServer = (expectedQuery?: Record<string, string>) =>
  listen(async (req, res) => {
    const requestUrl = new URL(req.url ?? "/", "http://localhost");
    for (const [name, value] of Object.entries(expectedQuery ?? {})) {
      if (requestUrl.searchParams.get(name) !== value) {
        res.writeHead(400).end();
        return;
      }
    }
    if (expectedQuery && req.headers.token) {
      res.writeHead(400).end();
      return;
    }
    if (expectedQuery === undefined && req.headers.authorization !== "Bearer good") {
      res.writeHead(401).end();
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await echoServer().connect(transport);
    await transport.handleRequest(req, res);
  });

/** Only the older HTTP+SSE transport: a POST to /mcp is a 405. */
const sseOnlyServer = () => {
  const sessions = new Map<string, SSEServerTransport>();
  return listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/mcp") {
      const transport = new SSEServerTransport("/messages", res);
      sessions.set(transport.sessionId, transport);
      await echoServer().connect(transport);
      return;
    }
    if (req.method === "POST" && url.pathname === "/messages") {
      const transport = sessions.get(url.searchParams.get("sessionId") ?? "");
      if (!transport) {
        res.writeHead(404).end();
        return;
      }
      await transport.handlePostMessage(req, res);
      return;
    }
    res.writeHead(405).end();
  });
};

describe("remote MCP sessions", () => {
  it("adds per-connection query parameters without changing the stored URL", async () => {
    const base = await streamableServer({ token: "official-token", tool_group_aid: "orders" });
    const connection = {
      serverUrl: `${base}/mcp`,
      queryParameters: { token: "official-token", tool_group_aid: "orders" },
    };
    expect(connection.serverUrl).toBe(`${base}/mcp`);
    expect((await listRemoteMcpTools(connection)).map((tool) => tool.name)).toEqual(["echo"]);
  });

  it("lists and calls tools over Streamable HTTP with the bearer token", async () => {
    const base = await streamableServer();
    const connection = { serverUrl: `${base}/mcp`, accessToken: "good" };
    expect((await listRemoteMcpTools(connection)).map((tool) => tool.name)).toEqual(["echo"]);
    const result = await callValidatedRemoteMcpTool({
      ...connection,
      toolName: "echo",
      arguments: {},
    });
    expect(result.isError).not.toBe(true);
  });

  it("reports a refused token as an authorization error", async () => {
    const base = await streamableServer();
    const error = await listRemoteMcpTools({ serverUrl: `${base}/mcp`, accessToken: "bad" }).catch(
      (caught: unknown) => caught,
    );
    expect(isMcpAuthorizationError(error)).toBe(true);
  });

  it("refuses to call a tool the server does not list", async () => {
    const base = await streamableServer();
    await expect(
      callValidatedRemoteMcpTool({
        serverUrl: `${base}/mcp`,
        accessToken: "good",
        toolName: "delete_everything",
        arguments: {},
      }),
    ).rejects.toBeInstanceOf(McpToolNotExposedError);
  });

  it("falls back to HTTP+SSE for a server that only speaks it", async () => {
    const base = await sseOnlyServer();
    expect((await listRemoteMcpTools({ serverUrl: `${base}/mcp` })).map((t) => t.name)).toEqual([
      "echo",
    ]);
  });

  it("sends every request through the caller's fetch", async () => {
    const base = await streamableServer();
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(String(input instanceof Request ? input.url : input));
      return fetch(input, init);
    }) as typeof fetch;
    await listRemoteMcpTools({ serverUrl: `${base}/mcp`, accessToken: "good", fetchImpl });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((url) => url.startsWith(base))).toBe(true);
  });
});
