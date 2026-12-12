import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A File node's new version, end to end over the real `/api/v1` surface:
 * PGlite + local storage + the same OpenAPIHandler the Next route mounts, with
 * `fetch` redirected in-process (no HTTP server). The CLI half runs the real
 * `busabase-cli files upload-version` against it.
 *
 * What it pins down:
 *  - the node keeps its id, slug and name; only the file it points at changes
 *  - the replaced file is listed, still downloadable, and can be made current
 *  - it is still protected (Asset delete refuses), and not double-counted in grep
 *  - review-first writes wait, and a revise cannot swap the file under review
 */

const BASE_URL = "http://localhost:15419";
const ENV_KEYS = ["BUSABASE_API_KEY", "BUSABASE_BASE_URL", "BUSABASE_SPACE_ID", "HOME"] as const;

interface VersionVO {
  assetId: string;
  fileName: string;
  size: number;
  url: string;
  current: boolean;
  kind: "created" | "version";
  message: string | null;
  changeRequestId: string | null;
}

describe("File node versions over the real /api/v1 boundary", () => {
  let dataDir = "";
  let storageDir = "";
  let homeDir = "";
  const originalFetch = global.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-versions-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-versions-storage-"));
    homeDir = await mkdtemp(path.join(os.tmpdir(), "busabase-file-versions-home-"));
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    // Absolute `upload_url`, as a self-hosted deployment sets it: the CLI only
    // follows an upload URL it can address.
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage&upload_url=${BASE_URL}/api/test/storage-upload`;
    delete process.env.BUSABASE_API_KEY;
    delete process.env.BUSABASE_BASE_URL;
    delete process.env.BUSABASE_SPACE_ID;
    process.env.HOME = homeDir;
    const { resetStorage } = await import("openlib/storage");
    resetStorage();

    const { busabaseRouter } = await import("busabase-core/router");
    const handler = new OpenAPIHandler(busabaseRouter);
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/api/test/storage-upload") {
        const key = decodeURIComponent(url.searchParams.get("key") ?? "");
        if (!key) return new Response("Missing key", { status: 400 });
        const target = path.join(storageDir, key);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, Buffer.from(await request.arrayBuffer()));
        return new Response(null, { status: 200 });
      }
      if (url.pathname.startsWith("/api/test/storage/")) {
        const key = decodeURIComponent(url.pathname.slice("/api/test/storage/".length));
        try {
          return new Response(new Uint8Array(await readFile(path.join(storageDir, key))));
        } catch {
          return new Response("not found", { status: 404 });
        }
      }
      if (!url.pathname.startsWith("/api/")) return originalFetch(input as RequestInfo, init);
      const result = await handler.handle(request, { context: {} });
      return result.matched
        ? result.response
        : Response.json({ error: "Not found", path: url.pathname }, { status: 404 });
    }) as typeof fetch;
  });

  afterAll(async () => {
    await (await import("busabase-core/db")).closeDb();
    global.fetch = originalFetch;
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    for (const dir of [dataDir, storageDir, homeDir]) {
      if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    }
  });

  const api = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${BASE_URL}/api/v1${route}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  const ok = async (method: string, route: string, body?: unknown) => {
    const response = await api(method, route, body);
    if (response.status !== 200) {
      throw new Error(`${method} ${route} → ${response.status} ${JSON.stringify(response.body)}`);
    }
    return response.body;
  };

  /** Upload → bytes → confirm, the way every client stages a file. */
  const uploadFile = async (fileName: string, content: string, mimeType = "text/plain") => {
    const bytes = Buffer.from(content);
    const contentHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const input = {
      fileName,
      mimeType,
      sizeBytes: bytes.byteLength,
      context: "file-node",
      contentHash,
    };
    const requested = await ok("POST", "/assets/upload-urls", input);
    const put = await fetch(requested.uploadUrl, { method: "PUT", body: new Uint8Array(bytes) });
    expect(put.ok).toBe(true);
    const confirmed = await ok("POST", "/assets/confirmations", {
      ...input,
      storageKey: requested.storageKey,
    });
    return confirmed.assetId as string;
  };

  const versionsOf = async (nodeId: string) =>
    (await ok("GET", `/files/${nodeId}/versions`)) as { nodeId: string; versions: VersionVO[] };

  const currentAssetOf = async (nodeId: string) =>
    (await ok("GET", `/nodes/${nodeId}?type=file`)).asset as { id: string; name: string };

  const writeVersion = (nodeId: string, assetId: string, extra: Record<string, unknown> = {}) =>
    api("PUT", `/nodes/${nodeId}/content`, { content: { kind: "file", assetId }, ...extra });

  let nodeId = "";
  let v1 = "";
  let v2 = "";

  it("uploads a new version: same node, new file, the old one listed", async () => {
    v1 = await uploadFile("price-list-r1.txt", "alpha-version-token\n");
    const created = await ok("POST", "/files", {
      slug: "price-list",
      name: "Price list",
      assetId: v1,
    });
    nodeId = created.node.id;
    expect(created.asset.id).toBe(v1);

    v2 = await uploadFile("price-list-r2.txt", "beta-version-token\n");
    const written = await writeVersion(nodeId, v2);
    expect(written.status).toBe(200);
    expect(written.body.status).toBe("merged");

    const node = await ok("GET", `/nodes/${nodeId}?type=file`);
    expect(node.node).toMatchObject({ id: nodeId, slug: "price-list", name: "Price list" });
    expect(node.asset.id).toBe(v2);

    const { versions } = await versionsOf(nodeId);
    expect(versions.map((v) => [v.assetId, v.kind, v.current])).toEqual([
      [v2, "version", true],
      [v1, "created", false],
    ]);
    expect(versions[0]).toMatchObject({
      fileName: "price-list-r2.txt",
      changeRequestId: written.body.id,
      // No message was sent: the default names the file, not "Update content".
      message: "Upload new version of Price list: price-list-r2.txt",
    });
    // The replaced file is still served.
    const download = await fetch(new URL(versions[1].url, BASE_URL));
    expect(await download.text()).toBe("alpha-version-token\n");
  });

  it("refuses the file that is already current, and a file nobody uploaded", async () => {
    const same = await writeVersion(nodeId, v2);
    expect(same.status).toBe(400);
    expect(same.body.message).toContain("already the current version");

    const missing = await writeVersion(nodeId, "ast_does_not_exist");
    expect(missing.status).toBe(404);
    expect((await currentAssetOf(nodeId)).id).toBe(v2);
  });

  it("refuses the file kind on a node that is not a File", async () => {
    const folder = await ok("POST", "/nodes/change-requests", {
      autoMerge: true,
      operations: [{ kind: "create", nodeType: "folder", name: "Not a file", slug: "not-a-file" }],
    });
    const folderId = folder.mergeSummary.mergedNodeIds[0] as string;
    const wrong = await writeVersion(folderId, v1);
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toContain('does not match node type "folder"');
  });

  it("keeps a replaced version protected from Asset delete", async () => {
    const refused = await api("DELETE", `/assets/${v1}`);
    expect(refused.status).not.toBe(200);
    const detail = await ok("GET", `/assets/${v1}`);
    expect(detail.asset.id).toBe(v1);
    expect(detail.usages.map((usage: { nodeId: string }) => usage.nodeId)).toContain(nodeId);
  });

  it("greps the current file, not every old revision of it", async () => {
    const grep = async (pattern: string) =>
      (await ok("POST", "/grep", { pattern, sources: ["files"] })) as {
        matches: Array<{ assetId?: string }>;
      };
    expect((await grep("beta-version-token")).matches.map((m) => m.assetId)).toContain(v2);
    expect((await grep("alpha-version-token")).matches).toEqual([]);
  });

  it("makes an earlier version current again, keeping the one it replaces", async () => {
    const restored = await writeVersion(nodeId, v1, { message: "Back to r1" });
    expect(restored.body.status).toBe("merged");
    expect((await currentAssetOf(nodeId)).id).toBe(v1);
    const { versions } = await versionsOf(nodeId);
    expect(versions.map((v) => [v.assetId, v.kind, v.current, v.message])).toEqual([
      [v1, "version", true, "Back to r1"],
      [v2, "version", false, "Upload new version of Price list: price-list-r2.txt"],
      [v1, "created", false, "Create file Price list"],
    ]);
    // v2 is now the replaced one, and keeps its protection.
    expect((await api("DELETE", `/assets/${v2}`)).status).not.toBe(200);
  });

  it("waits for review when asked, and a revise cannot swap the file", async () => {
    const v3 = await uploadFile("price-list-r3.txt", "gamma-version-token\n");
    const proposed = await writeVersion(nodeId, v3, { autoMerge: false });
    expect(proposed.body.status).toBe("in_review");
    expect((await currentAssetOf(nodeId)).id).toBe(v1);
    expect((await versionsOf(nodeId)).versions[0].assetId).toBe(v1);

    const operation = proposed.body.operations[0] as {
      id: string;
      headCommit: { payload: Record<string, unknown> };
    };
    expect(operation).toMatchObject({ operation: "file_version_update" });
    const swapped = await api("POST", `/operations/${operation.id}/revisions`, {
      fields: { ...operation.headCommit.payload, assetId: v2 },
      message: "swap",
    });
    expect(swapped.status).toBe(400);
    expect(swapped.body.message).toContain("cannot be changed in review");

    const reviewed = await ok("POST", "/change-requests/reviews", {
      changeRequestIds: [proposed.body.id],
      verdict: "approved",
    });
    expect(reviewed.results[0]).toMatchObject({ ok: true });
    const merged = await ok("POST", "/change-requests/merge", {
      changeRequestIds: [proposed.body.id],
    });
    expect(merged.results[0]).toMatchObject({ ok: true });
    expect((await currentAssetOf(nodeId)).id).toBe(v3);
  });

  it("uploads a version through `busabase-cli files upload-version`", async () => {
    const file = path.join(homeDir, "price-list-r4.txt");
    await writeFile(file, "delta-version-token\n");
    const { runCli } = await import("busabase-cli");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let printed: unknown;
    try {
      const exitCode = await runCli([
        "--base-url",
        BASE_URL,
        "--output",
        "json",
        "files",
        "upload-version",
        "--node-id",
        "price-list",
        "--file",
        file,
        "--message",
        "r4 from the CLI",
      ]);
      expect(exitCode, err.mock.calls.join("\n")).toBe(0);
      printed = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
    expect(printed).toMatchObject({
      nodeId,
      fileName: "price-list-r4.txt",
      status: "merged",
      current: true,
    });
    const current = await currentAssetOf(nodeId);
    expect(current.name).toBe("price-list-r4.txt");
    const { versions } = await versionsOf("price-list");
    expect(versions[0]).toMatchObject({ current: true, message: "r4 from the CLI" });
    expect(versions).toHaveLength(5);
  });
});
