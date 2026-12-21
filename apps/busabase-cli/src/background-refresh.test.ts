import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKGROUND_REFRESH_COMMAND,
  runBackgroundRefresh,
  startBackgroundRefresh,
} from "./background-refresh";

/** Real temp HOME and cache dir; the spawn is captured instead of run. */
let home: string;
let cacheDir: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["HOME", "BUSABASE_UPDATE_CACHE_DIR", "CI", "BUSABASE_NO_UPDATE_CHECK"] as const;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "busabase-bg-refresh-"));
  cacheDir = path.join(home, ".cache", "busabase");
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  process.env.HOME = home;
  process.env.BUSABASE_UPDATE_CACHE_DIR = cacheDir;
  delete process.env.CI;
  delete process.env.BUSABASE_NO_UPDATE_CHECK;
});

afterEach(async () => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

const freshCache = async (entries: Record<string, unknown>) => {
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path.join(cacheDir, "update-check.json"), JSON.stringify(entries));
};

describe("startBackgroundRefresh", () => {
  it("starts one detached child with the server it talked to when a check is due", async () => {
    const spawnImpl = vi.fn();

    const started = await startBackgroundRefresh({
      baseUrl: "https://busabase.com",
      entry: "/x/bin/busabase-cli.mjs",
      spawnImpl,
    });

    expect(started).toBe(true);
    expect(spawnImpl).toHaveBeenCalledWith(process.execPath, [
      "/x/bin/busabase-cli.mjs",
      BACKGROUND_REFRESH_COMMAND,
      "https://busabase.com",
    ]);
  });

  it("starts nothing when every cache is fresh and no skill is tracked", async () => {
    const now = Date.now();
    await freshCache({
      "busabase-cli": { lastCheckedAt: now, latestVersion: "1.0.0" },
      "server:https://busabase.com": { lastCheckedAt: now, latestVersion: "1.0.0" },
    });
    const spawnImpl = vi.fn();

    expect(
      await startBackgroundRefresh({ baseUrl: "https://busabase.com", entry: "/x", spawnImpl }),
    ).toBe(false);
    expect(spawnImpl).not.toHaveBeenCalled();
  });

  it("starts one child for a burst of parallel commands, and another once it has finished", async () => {
    const spawnImpl = vi.fn();
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => startBackgroundRefresh({ entry: "/x", spawnImpl })),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(spawnImpl).toHaveBeenCalledTimes(1);

    // The child releases the marker when done (here: a run with the network off).
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    await runBackgroundRefresh([], "1.0.0");
    await expect(stat(path.join(cacheDir, "background-refresh.lock"))).rejects.toThrow();
  });

  it("takes over from a child that died holding the marker", async () => {
    await mkdir(cacheDir, { recursive: true });
    const marker = path.join(cacheDir, "background-refresh.lock");
    await writeFile(marker, "");
    const old = new Date(Date.now() - 3 * 60 * 1000);
    await import("node:fs/promises").then((fs) => fs.utimes(marker, old, old));
    const spawnImpl = vi.fn();

    expect(await startBackgroundRefresh({ entry: "/x", spawnImpl })).toBe(true);
  });

  it("is off with BUSABASE_NO_UPDATE_CHECK or CI=true", async () => {
    const spawnImpl = vi.fn();
    process.env.BUSABASE_NO_UPDATE_CHECK = "1";
    expect(await startBackgroundRefresh({ entry: "/x", spawnImpl })).toBe(false);
    delete process.env.BUSABASE_NO_UPDATE_CHECK;
    process.env.CI = "true";
    expect(await startBackgroundRefresh({ entry: "/x", spawnImpl })).toBe(false);
    expect(spawnImpl).not.toHaveBeenCalled();
  });
});

describe("runBackgroundRefresh", () => {
  it("refreshes the registry and server caches so the next command can answer from them", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      const body = url.startsWith("https://registry.npmjs.org/")
        ? { version: "9.0.0" }
        : { version: "8.0.0" };
      return new Response(JSON.stringify(body), { status: 200 });
    });

    await runBackgroundRefresh(["http://self-hosted.example"], "1.0.0");

    const cache = JSON.parse(
      await import("node:fs/promises").then((fs) =>
        fs.readFile(path.join(cacheDir, "update-check.json"), "utf8"),
      ),
    );
    expect(cache["busabase-cli"].latestVersion).toBe("9.0.0");
    expect(cache["server:http://self-hosted.example"].latestVersion).toBe("8.0.0");
  });
});
