import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Folder mode is one person's sidebar view, so `folderFocus.*` is dashboard-only:
 * no REST route, and the OSS `/api/v1` router drops it so the path oRPC would
 * infer is not served either. The dashboard keeps reaching it over `/api/rpc`.
 */
describe("folder focus is UI-only over the real OSS OpenAPI boundary", () => {
  let dataDir = "";
  let storageDir = "";
  let route: typeof import("../src/app/api/v1/[[...rest]]/route");

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-folder-focus-ui-only-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-folder-focus-ui-only-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    route = await import("../src/app/api/v1/[[...rest]]/route");
  });

  afterAll(async () => {
    // Close PGLite before deleting its data dir (see node-purge-ui-only).
    await (await import("busabase-core/db")).closeDb();
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("is neither documented nor served on /api/v1", async () => {
    const specResponse = await route.GET(
      new Request("http://localhost/api/v1/openapi.json", { method: "GET" }),
    );
    const spec = await specResponse.json();
    expect(Object.keys(spec.paths).some((key) => key.includes("folder-focus"))).toBe(false);
    expect(Object.keys(spec.paths).some((key) => key.toLowerCase().includes("folderfocus"))).toBe(
      false,
    );

    // The paths oRPC infers for route-less procedures. Non-vacuous: without the
    // drop in the route, the first one answers 200 and moves the person's view.
    for (const procedure of ["set", "setDefault", "get", "subtree"]) {
      const inferred = await route.POST(
        new Request(`http://localhost/folderFocus/${procedure}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ folderNodeId: null }),
        }),
      );
      expect(inferred.status).toBe(404);
    }
  });

  it("still serves the dashboard over /api/rpc", async () => {
    const { createORPCClient } = await import("@orpc/client");
    const { RPCLink } = await import("@orpc/client/fetch");
    const rpcRoute = await import("../src/app/api/rpc/[[...rest]]/route");
    const client = createORPCClient<{
      folderFocus: {
        set: (input: { folderNodeId: string | null }) => Promise<{ chosen: boolean }>;
        get: () => Promise<{ chosen: boolean; focusFolder: unknown }>;
      };
    }>(
      new RPCLink({ url: "http://localhost/api/rpc", fetch: (request) => rpcRoute.POST(request) }),
    );

    await expect(client.folderFocus.get()).resolves.toMatchObject({ chosen: false });
    await expect(client.folderFocus.set({ folderNodeId: null })).resolves.toMatchObject({
      chosen: true,
    });
  });
});
