import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAirAppSourceCache,
  MAX_CACHED_APPS,
  openAirAppSource,
} from "../src/domains/airapp/components/runners/source-cache";
import type { AirAppMountedFile } from "../src/domains/airapp/components/runners/types";
import { createFakeCacheStorage } from "./helpers/fake-cache-storage";

const hashOf = (file: AirAppMountedFile) =>
  `sha256:${createHash("sha256").update(file).digest("hex")}`;

describe("openAirAppSource", () => {
  let fake: ReturnType<typeof createFakeCacheStorage>;
  beforeEach(() => {
    fake = createFakeCacheStorage();
    vi.stubGlobal("caches", fake.storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  /** One "open the app": returns what was mounted and which paths were downloaded. */
  const open = async (
    server: Record<string, AirAppMountedFile>,
    { nodeId = "nod_a", listed = server, hashed = true } = {},
  ) => {
    const downloaded: string[] = [];
    const source = openAirAppSource({
      nodeId,
      files: Object.entries(listed).map(([path, file]) => ({
        path,
        contentHash: hashed ? hashOf(file) : null,
      })),
      download: async (path) => {
        downloaded.push(path);
        return server[path] ?? null;
      },
    });
    const puts = fake.cache.put.mock.calls.length;
    const mounted = await source.readAll();
    // The refresh is deliberately not awaited by readAll. A download usually ends in
    // one, which on a busy machine takes longer than an open that has nothing to store.
    await vi
      .waitFor(() => expect(fake.cache.put.mock.calls.length).toBeGreaterThan(puts), {
        timeout: downloaded.length > 0 ? 2000 : 200,
      })
      .catch(() => undefined);
    // A write that has started is not readable yet: its entry appears when it settles.
    await Promise.allSettled(fake.cache.put.mock.results.slice(puts).map((result) => result.value));
    // Let what follows the write (dropping old apps) run too.
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { mounted, downloaded, source };
  };

  const app = {
    "server.js": "\uFEFFconsole.log('你好')",
    "vendor/sdk.js": "x".repeat(5000),
    "logo.png": new Uint8Array([0, 255, 137, 80]),
  };

  it("downloads nothing the second time and mounts identical content", async () => {
    expect((await open(app)).downloaded).toHaveLength(3);
    const second = await open(app);
    expect(second.downloaded).toEqual([]);
    expect(second.mounted).toEqual(app);
  });

  it("downloads only the file that changed, and never mounts its old content", async () => {
    await open(app);
    const edited = { ...app, "server.js": "// v2" };
    const second = await open(edited);
    expect(second.downloaded).toEqual(["server.js"]);
    expect(second.mounted).toEqual(edited);
    expect((await open(edited)).downloaded).toEqual([]);
  });

  it("does not file content under a hash it does not have", async () => {
    // Edited between the listing and the read: the listing still shows v1.
    const v1 = { "a.js": "v1" };
    await open({ "a.js": "v2" }, { listed: v1 });
    const again = await open(v1);
    expect(again.downloaded).toEqual(["a.js"]);
    expect(again.mounted).toEqual(v1);
  });

  it("keeps apps apart", async () => {
    await open(app);
    expect((await open(app, { nodeId: "nod_b" })).downloaded).toHaveLength(3);
  });

  it("downloads as before without listed hashes, CacheStorage, or a readable entry", async () => {
    await open(app, { hashed: false });
    expect((await open(app, { hashed: false })).downloaded).toHaveLength(3);
    expect(fake.entries.size).toBe(0);

    await open(app);
    for (const key of fake.entries.keys()) fake.entries.set(key, new ArrayBuffer(7));
    const corrupt = await open(app);
    expect(corrupt.downloaded).toHaveLength(3);
    expect(corrupt.mounted).toEqual(app);

    vi.stubGlobal("caches", undefined);
    expect((await open(app)).mounted).toEqual(app);
  });

  it("still runs when the disk is full", async () => {
    fake.cache.put.mockRejectedValue(new DOMException("full", "QuotaExceededError"));
    expect((await open(app)).mounted).toEqual(app);
  });

  it("reads a file once even when the manifest was read first", async () => {
    const download = vi.fn(async () => "{}");
    const source = openAirAppSource({
      nodeId: "nod_a",
      files: [{ path: "airapp.json", contentHash: null }],
      download,
    });
    await source.read("airapp.json");
    await source.readAll();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("fails the open when a file cannot be downloaded", async () => {
    const source = openAirAppSource({
      nodeId: "nod_a",
      files: [{ path: "a.js" }],
      download: async () => {
        throw new Error("HTTP 500");
      },
    });
    await expect(source.readAll()).rejects.toThrow("HTTP 500");
  });

  it("keeps a bounded number of apps, dropping the oldest", async () => {
    for (let i = 0; i <= MAX_CACHED_APPS; i++) await open({ "a.js": "a" }, { nodeId: `nod_${i}` });
    expect(fake.entries.size).toBe(MAX_CACHED_APPS);
    expect([...fake.entries.keys()].some((key) => key.endsWith("/nod_0"))).toBe(false);
  });

  it("clears everything on sign-out", async () => {
    await open(app);
    await clearAirAppSourceCache();
    expect((await open(app)).downloaded).toHaveLength(3);
  });
});
