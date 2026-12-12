import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FILE_VERSIONS_UNSUPPORTED } from "./file-version-command";
import { runCli } from "./run";

interface SeenRequest {
  method?: string;
  path?: string;
  channel?: string;
  body?: unknown;
}

type Handler = (
  request: IncomingMessage,
  response: ServerResponse,
  body: Buffer,
  origin: string,
) => void;

const withServer = async (
  handler: Handler,
  run: (baseArgs: string[]) => Promise<void>,
): Promise<{ requests: SeenRequest[]; stdout: string[]; stderr: string[] }> => {
  const requests: SeenRequest[] = [];
  let origin = "";
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const json = request.headers["content-type"]?.includes("json") && body.length > 0;
    requests.push({
      method: request.method,
      path: request.url,
      channel: request.headers["x-busabase-channel"] as string | undefined,
      ...(json ? { body: JSON.parse(body.toString()) } : {}),
    });
    handler(request, response, body, origin);
  });
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await run([
      "--base-url",
      origin,
      "--api-key",
      "fixture-key",
      "--space-id",
      "spc_acme",
      "--output",
      "json",
      "--retries",
      "0",
      "files",
      "upload-version",
    ]);
    return {
      requests,
      stdout: stdout.mock.calls.map((call) => String(call[0])),
      stderr: stderr.mock.calls.map((call) => String(call[0])),
    };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
};

const sendJson = (response: ServerResponse, status: number, value: unknown) => {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(value));
};

/** A server that has file versions: every route the command chains. */
const currentServer =
  (changeRequestStatus = "merged"): Handler =>
  (request, response, _body, origin) => {
    const url = request.url ?? "";
    if (request.method === "GET" && url === "/api/v1/files/price-list/versions") {
      return sendJson(response, 200, { nodeId: "nod_price", versions: [] });
    }
    if (request.method === "POST" && url === "/api/v1/assets/upload-urls") {
      return sendJson(response, 200, {
        uploadUrl: `${origin}/bytes?key=space/price-list-r2.pdf`,
        storageKey: "space/price-list-r2.pdf",
        publicUrl: `${origin}/public/price-list-r2.pdf`,
      });
    }
    if (request.method === "PUT" && url.startsWith("/bytes")) {
      response.statusCode = 200;
      return response.end();
    }
    if (request.method === "POST" && url === "/api/v1/assets/confirmations") {
      return sendJson(response, 200, {
        assetId: "ast_r2",
        attachmentId: "att_r2",
        publicUrl: `${origin}/public/price-list-r2.pdf`,
      });
    }
    if (request.method === "PUT" && url === "/api/v1/nodes/nod_price/content") {
      return sendJson(response, 200, { id: "crq_version", status: changeRequestStatus });
    }
    sendJson(response, 500, { error: `unexpected ${request.method} ${url}` });
  };

describe("busabase-cli files upload-version", () => {
  let dir = "";
  let file = "";

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "busabase-cli-file-version-"));
    file = path.join(dir, "price-list-r2.pdf");
    await writeFile(file, "%PDF-1.4 revision two");
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("uploads the bytes and points the same node at them, by the id the slug resolved to", async () => {
    const output = await withServer(currentServer(), async (args) => {
      expect(
        await runCli([
          ...args,
          "--node-id",
          "price-list",
          "--file",
          file,
          "--message",
          "Q1 prices",
        ]),
      ).toBe(0);
    });
    expect(output.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      "GET /api/v1/files/price-list/versions",
      "POST /api/v1/assets/upload-urls",
      "PUT /bytes?key=space/price-list-r2.pdf",
      "POST /api/v1/assets/confirmations",
      "PUT /api/v1/nodes/nod_price/content",
    ]);
    expect(output.requests[1]?.body).toMatchObject({
      fileName: "price-list-r2.pdf",
      mimeType: "application/pdf",
      context: "file-node",
    });
    expect(output.requests[4]).toMatchObject({
      channel: "cli",
      body: { content: { kind: "file", assetId: "ast_r2" }, message: "Q1 prices" },
    });
    expect(output.requests[4]?.body).not.toHaveProperty("autoMerge");
    expect(JSON.parse(output.stdout.at(-1) ?? "{}")).toMatchObject({
      nodeId: "nod_price",
      assetId: "ast_r2",
      fileName: "price-list-r2.pdf",
      changeRequestId: "crq_version",
      status: "merged",
      current: true,
    });
  });

  it("asks for review with --require-review and says the version is not current yet", async () => {
    const output = await withServer(currentServer("in_review"), async (args) => {
      expect(
        await runCli([...args, "--node-id", "price-list", "--file", file, "--require-review"]),
      ).toBe(0);
    });
    expect(output.requests.at(-1)?.body).toMatchObject({
      content: { kind: "file", assetId: "ast_r2" },
      autoMerge: false,
    });
    expect(JSON.parse(output.stdout.at(-1) ?? "{}")).toMatchObject({
      status: "in_review",
      current: false,
    });
  });

  it("tells the user to upgrade an older server, before uploading anything", async () => {
    const output = await withServer(
      (_request, response) => {
        // What an older server's router answers for a route it does not have.
        response.statusCode = 404;
        response.setHeader("content-type", "text/plain");
        response.end("Not Found");
      },
      async (args) => {
        expect(await runCli([...args, "--node-id", "price-list", "--file", file])).toBe(4);
      },
    );
    expect(output.requests).toHaveLength(1);
    expect(output.stderr.join("\n")).toContain(FILE_VERSIONS_UNSUPPORTED);
  });

  it("treats the OSS router's JSON 404 for an unknown route as an older server too", async () => {
    const output = await withServer(
      (_request, response) => sendJson(response, 404, { error: "Not found", path: "/x" }),
      async (args) => {
        expect(await runCli([...args, "--node-id", "price-list", "--file", file])).toBe(4);
      },
    );
    expect(output.requests).toHaveLength(1);
    expect(output.stderr.join("\n")).toContain(FILE_VERSIONS_UNSUPPORTED);
  });

  it("reports a missing File node as missing, not as an old server, and uploads nothing", async () => {
    const output = await withServer(
      (_request, response) =>
        sendJson(response, 404, {
          defined: false,
          code: "NOT_FOUND",
          status: 404,
          message: "File not found: price-list",
        }),
      async (args) => {
        expect(await runCli([...args, "--node-id", "price-list", "--file", file])).toBe(4);
      },
    );
    expect(output.requests).toHaveLength(1);
    const stderr = output.stderr.join("\n");
    expect(stderr).toContain("File not found: price-list");
    expect(stderr).not.toContain(FILE_VERSIONS_UNSUPPORTED);
  });
});
