import { describe, expect, it } from "vitest";
import { createBusabaseORPCClient } from "./react-query";

describe("createBusabaseORPCClient batching", () => {
  it("keeps the AirApp runtime event stream out of concurrent RPC batches", async () => {
    const requests: Array<{ body: string; path: string }> = [];
    const client = createBusabaseORPCClient("http://localhost/api/rpc", {
      fetch: async (request) => {
        requests.push({
          body: await request.clone().text(),
          path: new URL(request.url).pathname,
        });
        return new Response("", { status: 500 });
      },
    });

    await Promise.allSettled([
      client.airapps.runLocal({
        engine: "remote",
        files: {},
        nodeId: "nod_airapp_batch_regression",
      }),
      client.nodes.list({}),
      client.bases.list({}),
    ]);

    expect(requests).toHaveLength(2);

    const streamRequest = requests.find((request) => request.path.includes("airapps/runLocal"));
    expect(streamRequest?.path).toBe("/api/rpc/airapps/runLocal");

    const batchRequest = requests.find((request) => request.path.endsWith("/__batch__"));
    expect(batchRequest).toBeDefined();
    expect(batchRequest?.body).not.toContain("airapps/runLocal");
  });

  it("keeps the agent-session event stream out of concurrent RPC batches", async () => {
    const requests: Array<{ body: string; path: string }> = [];
    const client = createBusabaseORPCClient("http://localhost/api/rpc", {
      fetch: async (request) => {
        requests.push({
          body: await request.clone().text(),
          path: new URL(request.url).pathname,
        });
        return new Response("", { status: 500 });
      },
    });

    await Promise.allSettled([
      client.agents.sessions.subscribe({
        sessionId: "ags_batch_regression",
        afterSeq: -1,
      }),
      client.nodes.list({}),
      client.bases.list({}),
    ]);

    expect(requests).toHaveLength(2);

    const streamRequest = requests.find((request) =>
      request.path.includes("agents/sessions/subscribe"),
    );
    expect(streamRequest?.path).toBe("/api/rpc/agents/sessions/subscribe");

    const batchRequest = requests.find((request) => request.path.endsWith("/__batch__"));
    expect(batchRequest).toBeDefined();
    expect(batchRequest?.body).not.toContain("agents/sessions/subscribe");
  });

  it("sends AirApp file reads on their own so the responses can be compressed", async () => {
    const paths: string[] = [];
    const client = createBusabaseORPCClient("http://localhost/api/rpc", {
      fetch: async (request) => {
        paths.push(new URL(request.url).pathname);
        return new Response("", { status: 500 });
      },
    });

    await Promise.allSettled([
      client.fileTrees.readFile({ nodeId: "nod_a", filePath: "a.js", type: "airapp" }),
      client.fileTrees.readFile({ nodeId: "nod_a", filePath: "b.js", type: "airapp" }),
      client.nodes.list({}),
      client.bases.list({}),
    ]);

    expect(paths.filter((path) => path === "/api/rpc/fileTrees/readFile")).toHaveLength(2);
    expect(paths.filter((path) => path.endsWith("/__batch__"))).toHaveLength(1);
    expect(paths).toHaveLength(3);
  });

  it("sends a Base record page on its own so the response can be compressed", async () => {
    const requests: Array<{ body: string; path: string }> = [];
    const client = createBusabaseORPCClient("http://localhost/api/rpc", {
      fetch: async (request) => {
        requests.push({
          body: await request.clone().text(),
          path: new URL(request.url).pathname,
        });
        return new Response("", { status: 500 });
      },
    });

    await Promise.allSettled([
      client.records.listPage({ baseId: "bse_batch_regression", page: 1, pageSize: 1000 }),
      client.nodes.list({}),
      client.bases.list({}),
    ]);

    expect(requests).toHaveLength(2);

    const pageRequest = requests.find((request) => request.path.includes("records/listPage"));
    expect(pageRequest?.path).toBe("/api/rpc/records/listPage");

    const batchRequest = requests.find((request) => request.path.endsWith("/__batch__"));
    expect(batchRequest).toBeDefined();
    expect(batchRequest?.body).not.toContain("records/listPage");
  });
});
