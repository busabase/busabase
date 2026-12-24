import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport, SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export const MCP_REQUEST_TIMEOUT_MS = 30_000;
const MAX_TOOL_PAGES = 20;

/**
 * Only HTTPS, except loopback HTTP for local development. `allowInsecureHttp`
 * is for self-hosted deployments whose MCP servers live on their own network.
 *
 * Exported for testing — not part of the module's intended public surface.
 */
export function createMcpServerUrl(
  value: string,
  options: { allowInsecureHttp?: boolean } = {},
): URL {
  const url = new URL(value);
  // `new URL("http://[::1]:port").hostname` keeps the brackets, so both forms must be listed or
  // a local MCP dev server bound to IPv6 loopback is wrongly rejected as non-HTTPS.
  const loopbackHttp =
    url.protocol === "http:" &&
    (url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "::1" ||
      url.hostname === "[::1]");
  const allowedHttp = url.protocol === "http:" && options.allowInsecureHttp === true;
  if (url.protocol !== "https:" && !loopbackHttp && !allowedHttp) {
    throw new Error("MCP server URL must use HTTPS outside local development");
  }
  return url;
}

export interface RemoteMcpConnection {
  serverUrl: string;
  /** Sent as `Authorization: Bearer …`. */
  accessToken?: string;
  /** Extra headers, e.g. a pasted API token. */
  headers?: Record<string, string>;
  /** Query parameters added to the MCP endpoint for this connection. */
  queryParameters?: Record<string, string>;
  /**
   * Every request of the session goes through it — pass an SSRF-guarded fetch
   * when the server URL came from a person rather than a reviewed catalog.
   */
  fetchImpl?: FetchLike;
  allowInsecureHttp?: boolean;
}

/** The tool asked for is not in the server's list. */
export class McpToolNotExposedError extends Error {
  readonly toolName: string;
  constructor(toolName: string) {
    super(`MCP tool is not exposed by the connected provider: ${toolName}`);
    this.name = "McpToolNotExposedError";
    this.toolName = toolName;
  }
}

/** The server refused the credential (HTTP 401/403). */
export const isMcpAuthorizationError = (error: unknown): boolean =>
  (error instanceof StreamableHTTPError && (error.code === 401 || error.code === 403)) ||
  (error instanceof SseError && (error.code === 401 || error.code === 403));

/** A server that does not speak Streamable HTTP answers its POST with one of these. */
const isTransportMismatch = (error: unknown) =>
  error instanceof StreamableHTTPError &&
  (error.code === 404 || error.code === 405 || error.code === 400);

async function connect(input: RemoteMcpConnection, transportKind: "streamable" | "sse") {
  const client = new Client({ name: "agent-integrations", version: "1.0.0" }, { capabilities: {} });
  const options = {
    ...(input.fetchImpl ? { fetch: input.fetchImpl } : {}),
    requestInit: {
      headers: {
        ...(input.accessToken ? { Authorization: `Bearer ${input.accessToken}` } : {}),
        Accept: "application/json, text/event-stream",
        ...input.headers,
      },
      signal: AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS),
    },
  };
  const url = createMcpServerUrl(input.serverUrl, { allowInsecureHttp: input.allowInsecureHttp });
  for (const [name, value] of Object.entries(input.queryParameters ?? {})) {
    url.searchParams.set(name, value);
  }
  const transport =
    transportKind === "streamable"
      ? new StreamableHTTPClientTransport(url, options)
      : new SSEClientTransport(url, options);
  await client.connect(transport, { timeout: MCP_REQUEST_TIMEOUT_MS });
  return client;
}

/**
 * Opens an MCP session (Streamable HTTP, falling back to the older HTTP+SSE
 * transport for servers that only speak it), runs `operation`, and closes it.
 */
export async function withMcpClient<T>(
  input: RemoteMcpConnection,
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  let client: Client;
  try {
    client = await connect(input, "streamable");
  } catch (error) {
    if (!isTransportMismatch(error)) throw error;
    try {
      client = await connect(input, "sse");
    } catch {
      // The Streamable HTTP answer says more about the server than the fallback's.
      throw error;
    }
  }
  try {
    return await operation(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function listAllTools(client: Client): Promise<Tool[]> {
  const tools: Tool[] = [];
  let cursor: string | undefined;
  // Bounded: a server paginating forever must not hold the request.
  for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
    const result = await client.listTools(cursor ? { cursor } : {}, {
      timeout: MCP_REQUEST_TIMEOUT_MS,
    });
    tools.push(...result.tools);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return tools;
}

export async function listRemoteMcpTools(input: RemoteMcpConnection) {
  return withMcpClient(input, listAllTools);
}

export async function callRemoteMcpTool(
  input: RemoteMcpConnection & { toolName: string; arguments: Record<string, unknown> },
) {
  return withMcpClient(input, (client) =>
    client.callTool({ name: input.toolName, arguments: input.arguments }, undefined, {
      timeout: MCP_REQUEST_TIMEOUT_MS,
    }),
  );
}

/** Calls a tool only after confirming the server lists it. */
export async function callValidatedRemoteMcpTool(
  input: RemoteMcpConnection & { toolName: string; arguments: Record<string, unknown> },
) {
  return withMcpClient(input, async (client) => {
    const tools = await listAllTools(client);
    if (!tools.some((tool) => tool.name === input.toolName)) {
      throw new McpToolNotExposedError(input.toolName);
    }
    return client.callTool({ name: input.toolName, arguments: input.arguments }, undefined, {
      timeout: MCP_REQUEST_TIMEOUT_MS,
    });
  });
}
