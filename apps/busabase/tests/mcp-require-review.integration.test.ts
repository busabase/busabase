import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * "Let me look first" has to hold whichever tool an agent picks. The task tools
 * say `requireReview`, the endpoint tools beside them said only `autoMerge`, and
 * the unknown key was dropped: the record went live without anyone being asked.
 *
 * Driven through the real `/api/mcp` and `/api/v1` routes on a real database.
 */
describe("self-hosted MCP writes that ask for review", () => {
  let dataDir = "";
  let storageDir = "";
  let v1: typeof import("../src/app/api/v1/[[...rest]]/route");
  let mcp: typeof import("../src/app/api/mcp/route");
  let baseId = "";
  let docNodeId = "";

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-mcp-review-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-mcp-review-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    v1 = await import("../src/app/api/v1/[[...rest]]/route");
    mcp = await import("../src/app/api/mcp/route");
    // Tool calls go back to this same server over HTTP; hand them to its route.
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return v1[request.method as "GET" | "POST"](request);
    });

    const base = await call("node_create", {
      type: "base",
      slug: "leads",
      name: "Leads",
      fields: [{ slug: "name", name: "Name", type: "text" }],
    });
    baseId = String(base.id);
    const doc = await call("node_create", { type: "doc", slug: "plan", name: "Plan", body: "v1" });
    docNodeId = (doc.node as { id: string }).id;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    // Close PGLite before deleting its data dir, or it keeps flushing into it.
    await (await import("busabase-core/db")).closeDb();
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  const rpc = async (method: string, params?: Record<string, unknown>) => {
    const response = await mcp.POST(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
      }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { result: Record<string, unknown> }).result;
  };

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await rpc("tools/call", { name, arguments: args })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return JSON.parse(result.content[0]?.text ?? "null") as Record<string, unknown>;
  };

  const recordNames = async () => {
    const { records } = (await call("record_query", { baseId })) as {
      records: Array<{ headCommit: { payload: { name: string } } }>;
    };
    return records.map((record) => record.headCommit.payload.name).sort();
  };

  it("offers `requireReview` on every tool that can hold a write back", async () => {
    const { tools } = (await rpc("tools/list")) as {
      tools: Array<{ name: string; inputSchema: Record<string, unknown> }>;
    };
    const holding = tools.filter((tool) =>
      JSON.stringify(tool.inputSchema).includes('"autoMerge"'),
    );
    expect(holding.map((tool) => tool.name)).toContain("bases_create_change_request");
    expect(
      holding
        .filter((tool) => !JSON.stringify(tool.inputSchema).includes('"requireReview"'))
        .map((tool) => tool.name),
    ).toEqual([]);
  });

  it("keeps new records waiting instead of publishing them", async () => {
    await call("bases_create_change_request", { baseId, fields: { name: "live" } });
    const single = await call("bases_create_change_request", {
      baseId,
      fields: { name: "held" },
      requireReview: true,
    });
    const bulk = await call("bases_create_bulk_change_request", {
      baseId,
      records: [{ name: "held in bulk" }],
      requireReview: true,
    });
    const conflicting = await call("bases_create_change_request", {
      baseId,
      fields: { name: "held although autoMerge says true" },
      autoMerge: true,
      requireReview: true,
    });

    expect([single.status, bulk.status, conflicting.status]).toEqual([
      "in_review",
      "in_review",
      "in_review",
    ]);
    expect(await recordNames()).toEqual(["live"]);
  });

  it("keeps new nodes and document edits waiting", async () => {
    const node = await call("nodes_create_change_request", {
      operations: [{ kind: "create", nodeType: "folder", slug: "ops", name: "Ops" }],
      requireReview: true,
    });
    const edit = await call("nodes_update_content", {
      nodeId: docNodeId,
      content: { kind: "doc", body: "v2" },
      requireReview: true,
    });
    expect([node.status, edit.status]).toEqual(["in_review", "in_review"]);
  });
});
