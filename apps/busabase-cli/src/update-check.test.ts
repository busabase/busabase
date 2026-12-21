import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentUpdateNoticeDue,
  busabaseCliCommand,
  checkForUpdate,
  checkServerVersion,
  compareVersions,
  markAgentUpdateNoticeShown,
  noticeAudience,
  updateCommandHint,
} from "./update-check";

/**
 * Real temp directory as the cache path (not a mocked fs) — only `fetch` is
 * mocked. Proves the cache file actually gets written/read on disk, not just
 * that the mock plumbing was called correctly.
 */
let cacheDir: string;
let originalFetch: typeof fetch;
let originalCI: string | undefined;
let originalNoCheck: string | undefined;
let originalIsTTY: boolean | undefined;

beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), "busabase-update-check-"));
  process.env.BUSABASE_UPDATE_CACHE_DIR = cacheDir;
  originalFetch = global.fetch;
  originalCI = process.env.CI;
  originalNoCheck = process.env.BUSABASE_NO_UPDATE_CHECK;
  originalIsTTY = process.stdout.isTTY;
  delete process.env.CI;
  delete process.env.BUSABASE_NO_UPDATE_CHECK;
  // The whole feature is a no-op unless the terminal is interactive — force
  // it on for these tests, restored in afterEach.
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
});

afterEach(async () => {
  global.fetch = originalFetch;
  delete process.env.BUSABASE_UPDATE_CACHE_DIR;
  if (originalCI === undefined) delete process.env.CI;
  else process.env.CI = originalCI;
  if (originalNoCheck === undefined) delete process.env.BUSABASE_NO_UPDATE_CHECK;
  else process.env.BUSABASE_NO_UPDATE_CHECK = originalNoCheck;
  Object.defineProperty(process.stdout, "isTTY", { value: originalIsTTY, configurable: true });
  await rm(cacheDir, { recursive: true, force: true });
});

const mockRegistryVersion = (
  version: string | null,
  opts: { ok?: boolean; delayMs?: number } = {},
) => {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (opts.delayMs) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, opts.delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    }
    return {
      ok: opts.ok ?? true,
      json: async () => (version ? { version } : {}),
    } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

describe("checkForUpdate", () => {
  it("returns a notice and writes the cache on a cold (no cache file) check", async () => {
    const fetchMock = mockRegistryVersion("2.0.0");

    const notice = await checkForUpdate("busabase-cli", "1.0.0");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://registry.npmjs.org/busabase-cli/latest",
      expect.anything(),
    );
    expect(notice).toContain("1.0.0 → 2.0.0");
    expect(notice).toContain("npm i -g busabase-cli@latest");

    const cacheRaw = await readFile(path.join(cacheDir, "update-check.json"), "utf8");
    const cache = JSON.parse(cacheRaw);
    expect(cache["busabase-cli"].latestVersion).toBe("2.0.0");
  });

  it("returns null when already on the latest version", async () => {
    mockRegistryVersion("1.0.0");
    const notice = await checkForUpdate("busabase-cli", "1.0.0");
    expect(notice).toBeNull();
  });

  it("does not re-fetch when the cache is fresh (within 24h)", async () => {
    const first = mockRegistryVersion("2.0.0");
    await checkForUpdate("busabase-cli", "1.0.0");
    expect(first).toHaveBeenCalledTimes(1);

    // A second call within the same run reuses the cache written above.
    const second = mockRegistryVersion("3.0.0"); // would be a DIFFERENT answer if re-fetched
    const notice = await checkForUpdate("busabase-cli", "1.0.0");

    expect(second).not.toHaveBeenCalled();
    // Still reports the version from the FIRST (cached) check, not a phantom re-fetch.
    expect(notice).toContain("1.0.0 → 2.0.0");
  });

  it("re-fetches once the cache entry is older than 24h", async () => {
    mockRegistryVersion("2.0.0");
    await checkForUpdate("busabase-cli", "1.0.0");

    // Age the cache file past the 24h window.
    const cacheFile = path.join(cacheDir, "update-check.json");
    const cache = JSON.parse(await readFile(cacheFile, "utf8"));
    cache["busabase-cli"].lastCheckedAt = Date.now() - 25 * 60 * 60 * 1000;
    await import("node:fs/promises").then((fs) => fs.writeFile(cacheFile, JSON.stringify(cache)));

    const second = mockRegistryVersion("3.0.0");
    const notice = await checkForUpdate("busabase-cli", "1.0.0");

    expect(second).toHaveBeenCalledTimes(1);
    expect(notice).toContain("1.0.0 → 3.0.0");
  });

  it("stays silent and never throws on a network failure", async () => {
    global.fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;

    await expect(checkForUpdate("busabase-cli", "1.0.0")).resolves.toBeNull();
  });

  it("stays silent and never throws when the registry responds with a non-OK status", async () => {
    mockRegistryVersion("2.0.0", { ok: false });
    await expect(checkForUpdate("busabase-cli", "1.0.0")).resolves.toBeNull();
  });

  it("aborts a slow request instead of hanging the caller", async () => {
    // Slower than the module's own fetch timeout — must resolve null, not hang.
    mockRegistryVersion("2.0.0", { delayMs: 5_000 });
    const notice = await checkForUpdate("busabase-cli", "1.0.0");
    expect(notice).toBeNull();
  }, 2_000);

  it("skips entirely (no fetch) when BUSABASE_NO_UPDATE_CHECK is set", async () => {
    process.env.BUSABASE_NO_UPDATE_CHECK = "1";
    const fetchMock = mockRegistryVersion("2.0.0");
    const notice = await checkForUpdate("busabase-cli", "1.0.0");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notice).toBeNull();
  });

  it("skips entirely (no fetch) when CI=true", async () => {
    process.env.CI = "true";
    const fetchMock = mockRegistryVersion("2.0.0");
    const notice = await checkForUpdate("busabase-cli", "1.0.0");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notice).toBeNull();
  });

  it("skips entirely (no fetch) when stdout is not a TTY", async () => {
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    const fetchMock = mockRegistryVersion("2.0.0");
    const notice = await checkForUpdate("busabase-cli", "1.0.0");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notice).toBeNull();
  });

  it("keeps a corrupt cache file from breaking the check — treats it as no cache", async () => {
    await import("node:fs/promises").then((fs) =>
      fs
        .mkdir(cacheDir, { recursive: true })
        .then(() => fs.writeFile(path.join(cacheDir, "update-check.json"), "{ not valid json")),
    );
    const fetchMock = mockRegistryVersion("2.0.0");
    const notice = await checkForUpdate("busabase-cli", "1.0.0");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(notice).toContain("1.0.0 → 2.0.0");
  });

  it("keys cache entries per package — checking busabase does not clobber busabase-cli's entry", async () => {
    mockRegistryVersion("2.0.0");
    await checkForUpdate("busabase-cli", "1.0.0");

    mockRegistryVersion("5.0.0");
    await checkForUpdate("busabase", "4.0.0");

    const cache = JSON.parse(await readFile(path.join(cacheDir, "update-check.json"), "utf8"));
    expect(cache["busabase-cli"].latestVersion).toBe("2.0.0");
    expect(cache.busabase.latestVersion).toBe("5.0.0");
  });

  it("resolves near-instantly on a cache hit — the whole point of caching (perf/no-block regression guard)", async () => {
    mockRegistryVersion("2.0.0");
    await checkForUpdate("busabase-cli", "1.0.0"); // warms the cache

    mockRegistryVersion("2.0.0", { delayMs: 5_000 }); // would hang if this path re-fetched
    const start = Date.now();
    await checkForUpdate("busabase-cli", "1.0.0");
    expect(Date.now() - start).toBeLessThan(200);
  });
});

describe("checkForUpdate for an agent (interactiveOnly: false)", () => {
  it("checks without a TTY — an agent's stale global install is the case this exists for", async () => {
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    const fetchMock = mockRegistryVersion("2.0.0");

    const notice = await checkForUpdate("busabase-cli", "1.0.0", { interactiveOnly: false });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(notice).toContain("1.0.0 → 2.0.0");
    expect(notice).toContain("npx --yes busabase-cli@latest");
  });

  it("still honours BUSABASE_NO_UPDATE_CHECK and CI", async () => {
    const fetchMock = mockRegistryVersion("2.0.0");
    process.env.BUSABASE_NO_UPDATE_CHECK = "1";
    expect(await checkForUpdate("busabase-cli", "1.0.0", { interactiveOnly: false })).toBeNull();
    delete process.env.BUSABASE_NO_UPDATE_CHECK;
    process.env.CI = "true";
    expect(await checkForUpdate("busabase-cli", "1.0.0", { interactiveOnly: false })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never offers a downgrade to a build that is newer than npm's latest", async () => {
    mockRegistryVersion("1.11.0");
    expect(await checkForUpdate("busabase-cli", "1.12.0")).toBeNull();
    expect(await checkForUpdate("busabase-cli", "1.11.0")).toBeNull();
  });

  it("after a failed check, does not pay the timeout again for an hour", async () => {
    const failing = vi.fn(async () => {
      throw new Error("offline");
    });
    global.fetch = failing as unknown as typeof fetch;
    expect(await checkForUpdate("busabase-cli", "1.0.0")).toBeNull();
    expect(await checkForUpdate("busabase-cli", "1.0.0")).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);

    // An hour later it tries again.
    const cacheFile = path.join(cacheDir, "update-check.json");
    const cache = JSON.parse(await readFile(cacheFile, "utf8"));
    cache["busabase-cli"].failedAt = Date.now() - 61 * 60 * 1000;
    await import("node:fs/promises").then((fs) => fs.writeFile(cacheFile, JSON.stringify(cache)));
    const fetchMock = mockRegistryVersion("2.0.0");
    expect(await checkForUpdate("busabase-cli", "1.0.0")).toContain("1.0.0 → 2.0.0");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("cacheOnly (the CLI's foreground)", () => {
  it("never goes to the network, however stale the cache — and still answers from it", async () => {
    const fetchMock = mockRegistryVersion("2.0.0");
    expect(await checkForUpdate("busabase-cli", "1.0.0", { cacheOnly: true })).toBeNull();
    expect(await checkServerVersion("http://x.example", "1.0.0", { cacheOnly: true })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // What a background refresh wrote yesterday still produces today's notice.
    await import("node:fs/promises").then((fs) =>
      fs.writeFile(
        path.join(cacheDir, "update-check.json"),
        JSON.stringify({
          "busabase-cli": { lastCheckedAt: Date.now() - 48 * 3600_000, latestVersion: "2.0.0" },
          "server:http://x.example": { lastCheckedAt: 0, latestVersion: "3.0.0" },
        }),
      ),
    );
    expect(await checkForUpdate("busabase-cli", "1.0.0", { cacheOnly: true })).toContain(
      "1.0.0 → 2.0.0",
    );
    expect(await checkServerVersion("http://x.example", "1.0.0", { cacheOnly: true })).toContain(
      "runs 3.0.0",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("compareVersions", () => {
  it("orders by semver, prereleases before their release", () => {
    expect(compareVersions("1.12.0", "1.11.9")).toBeGreaterThan(0);
    expect(compareVersions("1.9.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0", "2.0.0")).toBe(0);
    expect(compareVersions("v2.0.0", "2.0.0")).toBe(0);
    expect(compareVersions("1.12.0-rc.1", "1.12.0")).toBeLessThan(0);
    expect(compareVersions("1.12.0", "1.12.0-rc.1")).toBeGreaterThan(0);
  });

  it("refuses to order things that are not versions", () => {
    expect(compareVersions("unknown", "1.0.0")).toBeNull();
    expect(compareVersions("1.0", "1.0.0")).toBeNull();
  });
});

describe("checkServerVersion", () => {
  const mockServer = (byUrl: Record<string, unknown>) => {
    const fetchMock = vi.fn(async (url: string) => {
      if (!(url in byUrl)) throw new Error(`unreachable: ${url}`);
      return { ok: true, json: async () => byUrl[url] } as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  it("tells the agent to update when the server is newer than the CLI", async () => {
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    mockServer({ "http://localhost:15419/api/health": { version: "1.12.0", edition: "local" } });

    const notice = await checkServerVersion("http://localhost:15419/", "1.11.0", {
      interactiveOnly: false,
    });

    expect(notice).toContain("The Busabase server at http://localhost:15419 runs 1.12.0");
    expect(notice).toContain("newer than this busabase-cli 1.11.0");
    expect(notice).toContain("npm i -g busabase-cli@latest");
  });

  it("stays quiet when the CLI is newer — Cloud's reported version is a release-note label that lags its code", async () => {
    mockServer({ "https://busabase.com/api/health": { version: "1.7.0", edition: "cloud" } });
    expect(await checkServerVersion("https://busabase.com", "1.11.0")).toBeNull();
  });

  it("stays quiet, and does not ask again for a day, when the server reports no version", async () => {
    const fetchMock = mockServer({
      "http://old.example/api/health": { service: "busabase", status: "ok" },
    });
    expect(await checkServerVersion("http://old.example", "1.11.0")).toBeNull();
    expect(await checkServerVersion("http://old.example", "1.11.0")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers from the cache per server, so a second server is checked on its own", async () => {
    const fetchMock = mockServer({
      "http://a.example/api/health": { version: "2.0.0" },
      "http://b.example/api/health": { version: "1.0.0" },
    });
    expect(await checkServerVersion("http://a.example", "1.5.0")).toContain("runs 2.0.0");
    expect(await checkServerVersion("http://b.example", "1.5.0")).toBeNull();
    expect(await checkServerVersion("http://a.example", "1.5.0")).toContain("runs 2.0.0");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the npm entry when both checks run at once (they share one cache file)", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const body = url.startsWith("https://registry.npmjs.org/")
        ? { version: "3.0.0" }
        : { version: "1.0.0" };
      return { ok: true, json: async () => body } as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await Promise.all([
      checkForUpdate("busabase-cli", "1.0.0"),
      checkServerVersion("http://c.example", "1.0.0"),
    ]);

    const cache = JSON.parse(await readFile(path.join(cacheDir, "update-check.json"), "utf8"));
    expect(cache["busabase-cli"].latestVersion).toBe("3.0.0");
    expect(cache["server:http://c.example"].latestVersion).toBe("1.0.0");
  });
});

describe("who the notice is written for", () => {
  let originalStderrTTY: PropertyDescriptor | undefined;
  let originalArgv1: string | undefined;
  beforeEach(() => {
    originalStderrTTY = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
    originalArgv1 = process.argv[1];
    process.argv[1] = "/usr/local/lib/node_modules/busabase-cli/bin/busabase-cli.mjs";
  });
  afterEach(() => {
    if (originalStderrTTY) Object.defineProperty(process.stderr, "isTTY", originalStderrTTY);
    else Reflect.deleteProperty(process.stderr, "isTTY");
    process.argv[1] = originalArgv1 as string;
    vi.useRealTimers();
  });
  const stderrIsTerminal = (value: boolean) =>
    Object.defineProperty(process.stderr, "isTTY", { value, configurable: true });

  it("gives a person at a terminal the command to run", () => {
    stderrIsTerminal(true);
    expect(noticeAudience()).toBe("person");
    const hint = updateCommandHint("busabase-cli");
    expect(hint).toBe(
      "Run `npm i -g busabase-cli@latest` to update (or call `npx --yes busabase-cli@latest`, which always runs the latest).",
    );
  });

  it("tells an agent to ask the user, then run the update itself — not to hand the user a command", () => {
    stderrIsTerminal(false);
    expect(noticeAudience()).toBe("agent");
    const hint = updateCommandHint("busabase-cli");
    expect(hint).toContain("Ask the user once, in plain words, whether to update it now.");
    expect(hint).toContain(
      "run `npm i -g busabase-cli@latest` yourself instead of handing them the command",
    );
    expect(hint).toContain("if they decline, do not ask again this session");
    expect(hint).toContain("`npx --yes busabase-cli@latest`");
  });

  it("lets an agent on an old npx-cache copy just switch to @latest — nothing on the machine changes, so nothing to ask", () => {
    stderrIsTerminal(false);
    process.argv[1] = "/home/u/.npm/_npx/0a1b2c/node_modules/busabase-cli/bin/busabase-cli.mjs";
    const hint = updateCommandHint("busabase-cli");
    expect(hint).toContain("Call it as `npx --yes busabase-cli@latest` from now on");
    expect(hint).toContain("nothing to ask them");
    expect(hint).not.toContain("Ask the user");
  });

  it("keeps the self-hosted server's boot banner a plain command (it is read by an operator)", () => {
    stderrIsTerminal(false);
    expect(updateCommandHint("busabase")).toBe("Run `npm i -g busabase@latest` to update.");
  });

  it("shows an agent the notice at most once a day, so the user is not asked over and over", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T09:00:00Z"));
    expect(await agentUpdateNoticeDue()).toBe(true);

    await markAgentUpdateNoticeShown();
    expect(await agentUpdateNoticeDue()).toBe(false);

    vi.setSystemTime(new Date("2026-12-22T08:59:00Z"));
    expect(await agentUpdateNoticeDue()).toBe(false);
    vi.setSystemTime(new Date("2026-12-22T09:00:00Z"));
    expect(await agentUpdateNoticeDue()).toBe(true);
  });

  it("does not let the agent's once-a-day record disturb the version caches beside it", async () => {
    mockRegistryVersion("2.0.0");
    await checkForUpdate("busabase-cli", "1.0.0", { interactiveOnly: false });
    await markAgentUpdateNoticeShown();

    const notice = await checkForUpdate("busabase-cli", "1.0.0", {
      interactiveOnly: false,
      cacheOnly: true,
    });
    expect(notice).toContain("1.0.0 → 2.0.0");
  });
});

describe("busabaseCliCommand", () => {
  it("spells a follow-up command the way this CLI was invoked", () => {
    expect(
      busabaseCliCommand("/usr/local/lib/node_modules/busabase-cli/bin/busabase-cli.mjs"),
    ).toBe("busabase-cli");
    // An agent calling `npx --yes busabase-cli@latest` may have no global install at all.
    expect(
      busabaseCliCommand("/home/u/.npm/_npx/0a1b2c/node_modules/busabase-cli/bin/busabase-cli.mjs"),
    ).toBe("npx --yes busabase-cli@latest");
    expect(
      busabaseCliCommand(
        "C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\0a1b\\node_modules\\busabase-cli\\bin\\busabase-cli.mjs",
      ),
    ).toBe("npx --yes busabase-cli@latest");
  });
});
