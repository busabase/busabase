import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBusabaseClient,
  DEFAULT_BASE_URL,
  normalizeBaseUrl,
  resolveConfig,
} from "./client.js";

/**
 * These cover everything the SDK decides *before* the network: how a base URL is
 * normalised, how config falls back through explicit → env → default, and how
 * auth / space / extra headers are assembled onto each request. A regression
 * here silently mis-targets or mis-authenticates every `busabase-cli` command,
 * so they run with no live backend by capturing the outgoing `Request`.
 */

describe("normalizeBaseUrl", () => {
  it("strips trailing slashes", () => {
    expect(normalizeBaseUrl("https://busabase.com/")).toBe("https://busabase.com");
    expect(normalizeBaseUrl("https://busabase.com///")).toBe("https://busabase.com");
  });

  it("strips a redundant /api/v1 suffix (the link re-appends it)", () => {
    expect(normalizeBaseUrl("https://busabase.com/api/v1")).toBe("https://busabase.com");
    expect(normalizeBaseUrl("http://localhost:15419/api/v1/")).toBe("http://localhost:15419");
  });

  it("leaves a plain root untouched", () => {
    expect(normalizeBaseUrl("http://localhost:15419")).toBe("http://localhost:15419");
  });
});

describe("resolveConfig", () => {
  const ENV_KEYS = [
    "BUSABASE_BASE_URL",
    "BUSABASE_WEB_URL",
    "BUSABASE_API_KEY",
    "BUSABASE_SPACE_ID",
  ] as const;
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) delete process.env[k];
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("defaults to Busabase Cloud when nothing is set", () => {
    const resolved = resolveConfig();
    expect(resolved.baseUrl).toBe(DEFAULT_BASE_URL);
    expect(resolved.apiKey).toBeUndefined();
    expect(resolved.spaceId).toBeUndefined();
  });

  it("reads BUSABASE_* env vars", () => {
    process.env.BUSABASE_BASE_URL = "http://localhost:15419";
    process.env.BUSABASE_API_KEY = "sk_env";
    process.env.BUSABASE_SPACE_ID = "spc_env";
    const resolved = resolveConfig();
    expect(resolved).toMatchObject({
      baseUrl: "http://localhost:15419",
      apiKey: "sk_env",
      spaceId: "spc_env",
    });
  });

  it("prefers an explicit field over the env var", () => {
    process.env.BUSABASE_API_KEY = "sk_env";
    process.env.BUSABASE_BASE_URL = "http://env-host";
    const resolved = resolveConfig({ apiKey: "sk_explicit", baseUrl: "http://explicit-host" });
    expect(resolved.apiKey).toBe("sk_explicit");
    expect(resolved.baseUrl).toBe("http://explicit-host");
  });

  it("defaults webUrl to baseUrl, since API and dashboard are same-origin almost always", () => {
    const resolved = resolveConfig({ baseUrl: "http://localhost:15419" });
    expect(resolved.webUrl).toBe("http://localhost:15419");
  });

  it("lets webUrl diverge from baseUrl, which is the whole point of the field", () => {
    // A gateway that mounts the API on its own host: only the caller knows.
    const resolved = resolveConfig({
      baseUrl: "https://api.internal.example.com",
      webUrl: "https://busabase.example.com",
    });
    expect(resolved.baseUrl).toBe("https://api.internal.example.com");
    expect(resolved.webUrl).toBe("https://busabase.example.com");
  });

  it("reads BUSABASE_WEB_URL, and an explicit field still wins", () => {
    process.env.BUSABASE_BASE_URL = "https://api.example.com";
    process.env.BUSABASE_WEB_URL = "https://web-from-env.example.com";
    expect(resolveConfig().webUrl).toBe("https://web-from-env.example.com");
    expect(resolveConfig({ webUrl: "https://explicit.example.com" }).webUrl).toBe(
      "https://explicit.example.com",
    );
  });

  it("normalizes webUrl the same way as baseUrl", () => {
    expect(resolveConfig({ webUrl: "https://busabase.com/api/v1/" }).webUrl).toBe(
      "https://busabase.com",
    );
  });

  it("treats an empty-string env var as unset", () => {
    process.env.BUSABASE_API_KEY = "";
    expect(resolveConfig().apiKey).toBeUndefined();
  });

  it("normalises the resolved base URL", () => {
    expect(resolveConfig({ baseUrl: "https://busabase.com/api/v1/" }).baseUrl).toBe(
      "https://busabase.com",
    );
  });
});

describe("createBusabaseClient request assembly", () => {
  // Capture the outgoing Request without hitting a server; return an empty list
  // so the (GET /api/v1/bases) call the client makes deserialises cleanly.
  const captureFetch = () => {
    const requests: Request[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    return { fetchImpl, requests };
  };

  it("targets <baseUrl>/api/v1/<path> using the normalised base URL", async () => {
    const { fetchImpl, requests } = captureFetch();
    const client = createBusabaseClient({
      baseUrl: "http://localhost:15419/api/v1",
      fetch: fetchImpl,
    });
    await client.bases.list({});
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("http://localhost:15419/api/v1/bases");
  });

  it("attaches the bearer token and space header when configured", async () => {
    const { fetchImpl, requests } = captureFetch();
    const client = createBusabaseClient({
      baseUrl: "https://busabase.com",
      apiKey: "sk_secret",
      spaceId: "spc_42",
      fetch: fetchImpl,
    });
    await client.bases.list({});
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer sk_secret");
    expect(requests[0]?.headers.get("x-busabase-space")).toBe("spc_42");
    expect(requests[0]?.headers.get("x-busabase-channel")).toBe("sdk");
  });

  it("lets callers override the default SDK source channel", async () => {
    const { fetchImpl, requests } = captureFetch();
    const client = createBusabaseClient({
      baseUrl: "https://busabase.com",
      fetch: fetchImpl,
      sourceChannel: "automation",
    });
    await client.bases.list({});
    expect(requests[0]?.headers.get("x-busabase-channel")).toBe("automation");
  });

  it("sends the playbook header (trimmed) when a playbook is configured", async () => {
    const { fetchImpl, requests } = captureFetch();
    const client = createBusabaseClient({
      baseUrl: "https://busabase.com",
      fetch: fetchImpl,
      playbook: "  prompt:nod_123:log-visit ",
    });
    await client.bases.list({});
    expect(requests[0]?.headers.get("x-busabase-playbook")).toBe("prompt:nod_123:log-visit");
  });

  it("sends no playbook header when the playbook is unset or blank", async () => {
    for (const playbook of [undefined, "", "   "]) {
      const { fetchImpl, requests } = captureFetch();
      const client = createBusabaseClient({
        baseUrl: "https://busabase.com",
        fetch: fetchImpl,
        playbook,
      });
      await client.bases.list({});
      expect(requests[0]?.headers.get("x-busabase-playbook")).toBeNull();
    }
  });

  it("names the task on every request, and none when unset or blank", async () => {
    for (const [task, sent] of [
      [" tsk_1 ", "tsk_1"],
      ["  ", null],
      [undefined, null],
    ] as const) {
      const { fetchImpl, requests } = captureFetch();
      const client = createBusabaseClient({
        baseUrl: "https://busabase.com",
        fetch: fetchImpl,
        task,
      });
      await client.bases.list({});
      expect(requests[0]?.headers.get("x-busabase-task")).toBe(sent);
    }
  });

  it("sends no auth header for an open local server", async () => {
    const { fetchImpl, requests } = captureFetch();
    const client = createBusabaseClient({ baseUrl: "http://localhost:15419", fetch: fetchImpl });
    await client.bases.list({});
    expect(requests[0]?.headers.get("authorization")).toBeNull();
    expect(requests[0]?.headers.get("x-busabase-space")).toBeNull();
  });

  it("merges extra static headers, which win over auth on conflict", async () => {
    const { fetchImpl, requests } = captureFetch();
    const client = createBusabaseClient({
      baseUrl: "https://busabase.com",
      apiKey: "sk_secret",
      headers: {
        "x-trace-id": "abc",
        authorization: "Bearer override",
        "x-busabase-channel": "webhook",
      },
      fetch: fetchImpl,
    });
    await client.bases.list({});
    expect(requests[0]?.headers.get("x-trace-id")).toBe("abc");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer override");
    expect(requests[0]?.headers.get("x-busabase-channel")).toBe("webhook");
  });

  it("supports an async header factory", async () => {
    const { fetchImpl, requests } = captureFetch();
    const client = createBusabaseClient({
      baseUrl: "https://busabase.com",
      headers: async () => ({ "x-dynamic": "live" }),
      fetch: fetchImpl,
    });
    await client.bases.list({});
    expect(requests[0]?.headers.get("x-dynamic")).toBe("live");
  });

  it("sends FileNode Change Requests with Asset metadata through /nodes/change-requests", async () => {
    const requests: Request[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      return new Response(JSON.stringify({ id: "crq_1", status: "in_review" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const client = createBusabaseClient({
      baseUrl: "http://localhost:15419",
      fetch: fetchImpl,
    });

    await client.nodes.createChangeRequest({
      message: "Create board plan",
      operations: [
        {
          kind: "create",
          nodeType: "file",
          slug: "board-plan",
          name: "Board Plan",
          metadata: { assetId: "ast_1" },
        },
      ],
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe("http://localhost:15419/api/v1/nodes/change-requests");
    expect(await requests[0]?.json()).toEqual({
      message: "Create board plan",
      operations: [
        {
          kind: "create",
          metadata: { assetId: "ast_1" },
          name: "Board Plan",
          nodeType: "file",
          slug: "board-plan",
        },
      ],
    });
  });

  it("sends Asset metadata updates through PATCH /assets/{assetId}/metadata", async () => {
    const requests: Request[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      return new Response(JSON.stringify({ asset: { id: "ast_1", metadata: {} }, usages: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const client = createBusabaseClient({
      baseUrl: "http://localhost:15419",
      fetch: fetchImpl,
    });

    await client.assets.updateMetadata({
      assetId: "ast_1",
      metadata: {
        summary: "AI-readable PDF summary",
        extractedText: "customer: ACME",
      },
      mode: "replace",
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("PATCH");
    expect(requests[0]?.url).toBe("http://localhost:15419/api/v1/assets/ast_1/metadata");
    expect(await requests[0]?.json()).toEqual({
      metadata: {
        summary: "AI-readable PDF summary",
        extractedText: "customer: ACME",
      },
      mode: "replace",
    });
  });

  it("routes FileNode lookups through the unified /nodes/{nodeId}", async () => {
    const requests: Request[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const client = createBusabaseClient({
      baseUrl: "http://localhost:15419",
      fetch: fetchImpl,
    });

    // `files.get` / `GET /files/{nodeId}` is retired: a File node is read the
    // same way every other node type is, and `type` only disambiguates a slug.
    await client.nodes.get({ nodeId: "board-plan", type: "file" });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe("http://localhost:15419/api/v1/nodes/board-plan?type=file");
  });

  it("lists one node type through /nodes?types=…, not a per-type list route", async () => {
    const requests: Request[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const client = createBusabaseClient({
      baseUrl: "http://localhost:15419",
      fetch: fetchImpl,
    });

    await client.nodes.list({ types: ["doc"] });

    expect(requests).toHaveLength(1);
    const url = new URL(requests[0]?.url ?? "");
    expect(url.pathname).toBe("/api/v1/nodes");
    expect(url.search).toContain("doc");
  });
});

/**
 * The server's OpenAPI error body is a bespoke `{ error, code, data }` shape
 * (encodeOpenApiError in apps/busabase/src/app/api/v1/[[...rest]]/route.ts),
 * not oRPC's own `{ defined, code, status, message, data }` JSON shape.
 * Without `customErrorResponseBodyDecoder` in createBusabaseClient, OpenAPILink
 * can't recognize that body and falls back to a generic per-status message
 * ("Bad Request" / "Conflict"), discarding the server's real error text and
 * (for a 400) every `data.issues` field-path detail. These assert the real
 * content survives into the thrown error's `.message`.
 */
describe("createBusabaseClient error decoding", () => {
  const errorFetch = (status: number, statusText: string, body: unknown) =>
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          statusText,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

  it("surfaces the real server message for a 409 instead of the generic status phrase", async () => {
    const client = createBusabaseClient({
      baseUrl: "http://localhost:15419",
      fetch: errorFetch(409, "Conflict", {
        error: "ChangeRequest must be approved before merge",
        code: "CONFLICT",
        data: { status: "in_review" },
      }),
    });

    await expect(client.bases.list({})).rejects.toThrow(
      "ChangeRequest must be approved before merge",
    );
  });

  it("surfaces field-path validation detail from data.issues for a 400", async () => {
    const client = createBusabaseClient({
      baseUrl: "http://localhost:15419",
      fetch: errorFetch(400, "Bad Request", {
        error: "Input validation failed",
        code: "BAD_REQUEST",
        data: {
          issues: [{ path: ["fields", "score"], message: "Expected number, received string" }],
        },
      }),
    });

    await expect(client.bases.list({})).rejects.toThrow(
      /Input validation failed.*fields\.score: Expected number, received string/,
    );
  });

  it("falls back to OpenAPILink's default decoding for a body that isn't the {error} shape", async () => {
    const client = createBusabaseClient({
      baseUrl: "http://localhost:15419",
      fetch: errorFetch(500, "Internal Server Error", { unexpected: "shape" }),
    });

    await expect(client.bases.list({})).rejects.toThrow();
  });
});
