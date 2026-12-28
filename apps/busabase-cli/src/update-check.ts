import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeBaseUrl } from "busabase-sdk";

/**
 * Read-only "a new version exists" notices for `busabase` / `busabase-cli` — no
 * self-install, no `update` subcommand, never touches anything but this cache
 * file. Both npm packages call `checkForUpdate` with their OWN name/version:
 * `busabase` (the self-hosted server) already depends on `busabase-cli` as a
 * workspace package, so it reuses this instead of a second copy.
 *
 * Two questions, answered from two places:
 * - `checkForUpdate` — is npm carrying a newer release than the one running?
 * - `checkServerVersion` — is the server this CLI just talked to newer than the
 *   CLI? A self-hosted or Desktop server upgraded ahead of a global CLI install
 *   has endpoints the CLI cannot call, and a registry the machine cannot reach
 *   (an intranet mirror, a blocked registry.npmjs.org) never says so.
 *
 * Only "the CLI is behind" is ever reported. A CLI newer than its server is the
 * normal state against Busabase Cloud — its reported version is the last
 * release-note label, while the code it runs is newer — so warning about it
 * would be noise; the CLI already explains a missing endpoint per command.
 */

interface CacheEntry {
  lastCheckedAt: number;
  /** For `server:<url>` entries this is the server's version. `""` = unknown. */
  latestVersion: string;
  /** Set when the last attempt failed, so an offline machine does not pay the timeout on every run. */
  failedAt?: number;
}

type Cache = Record<string, CacheEntry>;

/** 24h — frequent enough to notice a new release, rare enough to never matter for latency. */
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * After a failed attempt (offline, DNS, a blocked registry), wait this long
 * before paying the timeout again. Agents call the CLI dozens of times a
 * session; without a backoff a machine that cannot reach the registry would
 * add the full timeout to every one of those calls.
 */
const RETRY_AFTER_FAILURE_MS = 60 * 60 * 1000;

/**
 * Only paid on the (at most once per 24h, per package) cache-refresh path, and
 * only for a real network round trip — not on every command. A live check
 * against the real npm registry measured a cold DNS+TLS handshake at ~800ms
 * on its own, so anything near that cuts it too close and turns "occasionally
 * shows the notice a run late" into "usually misses it on the first try
 * after 24h" — 1500ms leaves real headroom while still being far short of
 * anything a human would perceive as the command hanging.
 */
const FETCH_TIMEOUT_MS = 1500;

export function updateCacheDir(): string {
  return process.env.BUSABASE_UPDATE_CACHE_DIR || join(homedir(), ".cache", "busabase");
}

function cacheFile(): string {
  return join(updateCacheDir(), "update-check.json");
}

async function readCache(): Promise<Cache> {
  try {
    const raw = await readFile(cacheFile(), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Cache) : {};
  } catch {
    // Missing file, unreadable, or corrupt JSON — treat as "no cache yet".
    return {};
  }
}

/**
 * The CLI runs the npm and server checks concurrently, and both rewrite the same
 * file: without this queue the second read-modify-write would drop the first's key.
 */
let cacheWrites: Promise<void> = Promise.resolve();

function writeCacheEntry(key: string, entry: CacheEntry): Promise<void> {
  cacheWrites = cacheWrites.then(async () => {
    try {
      await mkdir(updateCacheDir(), { recursive: true });
      const all = await readCache();
      all[key] = entry;
      await writeFile(cacheFile(), JSON.stringify(all), "utf8");
    } catch {
      // Best-effort only. A cache write failure (read-only home dir, disk full,
      // permissions…) must never surface as a command failure — worst case, the
      // next run just checks again.
    }
  });
  return cacheWrites;
}

function isStale(entry: CacheEntry | undefined, now: number): boolean {
  if (entry?.failedAt !== undefined && now - entry.failedAt < RETRY_AFTER_FAILURE_MS) return false;
  return !entry || now - entry.lastCheckedAt > CHECK_INTERVAL_MS;
}

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    // Offline, DNS failure, timeout, registry down, malformed response — all
    // the same outcome: no notice this run, try again later.
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

const versionField = (data: unknown): string | null =>
  data && typeof data === "object" && typeof (data as { version?: unknown }).version === "string"
    ? (data as { version: string }).version
    : null;

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Semver order of `a` against `b`: negative, zero or positive. `null` when either
 * is not a version at all (Cloud's health route says `"unknown"` when its build
 * carried no version) — callers treat that as "cannot tell", never as "older".
 * A prerelease sorts before its release (`1.2.0-rc.1` < `1.2.0`); prerelease
 * identifiers compare as plain strings, which is enough to order our own tags.
 */
export function compareVersions(a: string, b: string): number | null {
  const pa = SEMVER.exec(a.trim());
  const pb = SEMVER.exec(b.trim());
  if (!pa || !pb) return null;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) return diff;
  }
  if (pa[4] === pb[4]) return 0;
  if (pa[4] === undefined) return 1;
  if (pb[4] === undefined) return -1;
  return pa[4] < pb[4] ? -1 : 1;
}

const isNewer = (candidate: string, current: string) =>
  (compareVersions(candidate, current) ?? 0) > 0;

export interface UpdateCheckOptions {
  /**
   * Default `true`: only check when stdout is an interactive terminal — right for
   * the server's boot banner, which nobody reads when it runs under Docker or
   * systemd. The CLI passes `false`: its usual caller is an agent running it
   * non-interactively, which reads stderr and is exactly the caller most likely
   * to be running a stale global install without knowing it.
   */
  interactiveOnly?: boolean;
  /**
   * Answer from the cache only, never the network — however old the cache is. The
   * CLI's foreground uses this and leaves refreshing to a detached background
   * process (see background-refresh.ts): a request can be timed out, but a stuck
   * DNS lookup underneath it cannot, and Node waits for that lookup before the
   * process exits — measured at ~7s on a flaky resolver. An agent's command must
   * never pay that.
   */
  cacheOnly?: boolean;
}

/** Opted out via env, CI, or (when asked to) a non-interactive terminal. */
export function updateChecksDisabled(options: UpdateCheckOptions = {}): boolean {
  if (process.env.BUSABASE_NO_UPDATE_CHECK) return true;
  if (process.env.CI === "true") return true;
  if ((options.interactiveOnly ?? true) && !process.stdout.isTTY) return true;
  return false;
}

/**
 * `npx` keeps each package it runs in `~/.npm/_npx/<hash>/node_modules`. Running
 * out of there and still being out of date means the caller wrote a bare
 * `npx busabase-cli`, which reuses whatever copy is cached instead of asking npm.
 */
const runningFromNpxCache = (scriptPath = process.argv[1] ?? "") =>
  /[\\/]_npx[\\/]/.test(scriptPath);

/**
 * How to spell a busabase-cli command in a notice so it runs the way this one did:
 * an agent calling `npx --yes busabase-cli@latest` may have no global install at all.
 */
export const busabaseCliCommand = (scriptPath?: string): string =>
  runningFromNpxCache(scriptPath) ? "npx --yes busabase-cli@latest" : "busabase-cli";

/**
 * Who reads a notice on stderr. A person at a terminal runs the command themselves.
 * An agent's shell tool captures stderr, and the agent is the one that should act —
 * but updating a global install changes the user's machine, so the notice tells it
 * to ask the user first and then run the command itself, not to hand them a command.
 */
export type NoticeAudience = "person" | "agent";

export const noticeAudience = (): NoticeAudience => (process.stderr.isTTY ? "person" : "agent");

/** The exact next step that gets this package current, worded for whoever reads the notice. */
export function updateCommandHint(
  packageName: string,
  audience: NoticeAudience = noticeAudience(),
): string {
  if (packageName === "busabase-cli" && runningFromNpxCache()) {
    return audience === "agent"
      ? "This is an old copy from npx's cache. Call it as `npx --yes busabase-cli@latest` from now on — that installs nothing on the user's machine, so there is nothing to ask them."
      : "Call it as `npx --yes busabase-cli@latest` — without `@latest`, npx reuses the old cached copy.";
  }
  if (packageName === "busabase-cli" && audience === "agent") {
    return (
      "Ask the user once, in plain words, whether to update it now. If they agree, run " +
      "`npm i -g busabase-cli@latest` yourself instead of handing them the command; if they " +
      "decline, do not ask again this session. Until it is updated, call " +
      "`npx --yes busabase-cli@latest`, which runs the latest without installing anything."
    );
  }
  const npx =
    packageName === "busabase-cli"
      ? " (or call `npx --yes busabase-cli@latest`, which always runs the latest)"
      : "";
  return `Run \`npm i -g ${packageName}@latest\` to update${npx}.`;
}

function formatNotice(packageName: string, currentVersion: string, latestVersion: string): string {
  return (
    `\nA new version of ${packageName} is available: ${currentVersion} → ${latestVersion}\n` +
    `${updateCommandHint(packageName)}\n`
  );
}

/** Cache key recording when an agent was last shown an update notice. */
const AGENT_NOTICE_KEY = "notice:agent";

/**
 * For an agent an update notice is a question to put to the user. Shown on every
 * call it would be asked again and again — once a day is enough, and a user who
 * said "not now" is asked again tomorrow at the earliest.
 */
const AGENT_NOTICE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Whether an agent may be shown an update notice now (none in the last day). */
export async function agentUpdateNoticeDue(): Promise<boolean> {
  const shownAt = (await readCache())[AGENT_NOTICE_KEY]?.lastCheckedAt ?? 0;
  return Date.now() - shownAt >= AGENT_NOTICE_INTERVAL_MS;
}

/** Record that an agent was just shown an update notice. */
export const markAgentUpdateNoticeShown = (): Promise<void> =>
  writeCacheEntry(AGENT_NOTICE_KEY, { lastCheckedAt: Date.now(), latestVersion: "" });

/** True the first time in a day for `key`, and remembers that it was shown. */
export async function takeDailyNotice(key: string): Promise<boolean> {
  const cacheKey = `notice:${key}`;
  const shownAt = (await readCache())[cacheKey]?.lastCheckedAt ?? 0;
  if (Date.now() - shownAt < CHECK_INTERVAL_MS) return false;
  await writeCacheEntry(cacheKey, { lastCheckedAt: Date.now(), latestVersion: "" });
  return true;
}

/** Whether `key`'s cache entry is old enough (or missing) that a network check is due. */
async function cacheEntryDue(key: string): Promise<boolean> {
  return isStale((await readCache())[key], Date.now());
}

/** A registry check for `packageName` is due (missing, older than a day, or an hour after a failure). */
export const updateCheckDue = (packageName: string) => cacheEntryDue(packageName);

/** A version check of the server at `baseUrl` is due. */
export async function serverCheckDue(baseUrl: string): Promise<boolean> {
  try {
    return await cacheEntryDue(serverCacheKey(baseUrl));
  } catch {
    return false;
  }
}

/**
 * Returns an update notice string if a newer version is known, else `null` —
 * caller decides where that goes (stderr for `busabase-cli`, the server boot
 * banner for `busabase`). Never throws.
 *
 * Cache hit (checked within the last 24h): synchronous-fast, no network call.
 * Cache miss/stale: pays for ONE bounded (`FETCH_TIMEOUT_MS`) registry round
 * trip so this run can already show the notice if a new version just shipped;
 * a genuinely slow/dead network just means this run stays silent, and the next
 * attempt waits `RETRY_AFTER_FAILURE_MS`. With `cacheOnly` there is no round
 * trip at all: the answer is whatever the last check found.
 */
export async function checkForUpdate(
  packageName: string,
  currentVersion: string,
  options: UpdateCheckOptions = {},
): Promise<string | null> {
  if (updateChecksDisabled(options)) return null;

  const cache = await readCache();
  const cached = cache[packageName];
  const now = Date.now();

  if (options.cacheOnly || !isStale(cached, now)) {
    return cached?.latestVersion && isNewer(cached.latestVersion, currentVersion)
      ? formatNotice(packageName, currentVersion, cached.latestVersion)
      : null;
  }

  const latest = versionField(await fetchJson(`https://registry.npmjs.org/${packageName}/latest`));
  if (!latest) {
    await writeCacheEntry(packageName, {
      lastCheckedAt: cached?.lastCheckedAt ?? 0,
      latestVersion: cached?.latestVersion ?? "",
      failedAt: now,
    });
    return null;
  }
  await writeCacheEntry(packageName, { lastCheckedAt: now, latestVersion: latest });
  return isNewer(latest, currentVersion) ? formatNotice(packageName, currentVersion, latest) : null;
}

/** Cache key for one server; the normalized base URL, so `https://x/` and `https://x` share it. */
export const serverCacheKey = (baseUrl: string) => `server:${normalizeBaseUrl(baseUrl)}`;

/**
 * The server's own version from `GET /api/health`. `reachable: false` is a failed
 * request (worth retrying later); `version: null` on a reachable server means it does
 * not say — an older open-source build, or Cloud's `"unknown"` — and is cached as such.
 */
export async function fetchServerVersion(
  baseUrl: string,
): Promise<{ reachable: boolean; version: string | null }> {
  const body = await fetchJson(`${normalizeBaseUrl(baseUrl)}/api/health`);
  if (body === null) return { reachable: false, version: null };
  const version = versionField(body);
  return {
    reachable: true,
    version: version && compareVersions(version, version) !== null ? version : null,
  };
}

/**
 * A notice when the server at `baseUrl` reports a NEWER version than this CLI, else
 * `null`. Same 24h cache and failure backoff as `checkForUpdate`, keyed per server,
 * so pointing the CLI at a second server checks that one too. Never throws.
 *
 * Open-source and Desktop servers report a version from this release on; older ones
 * (and any server whose health route says nothing) simply produce no notice.
 */
export async function checkServerVersion(
  baseUrl: string,
  cliVersion: string,
  options: UpdateCheckOptions = {},
): Promise<string | null> {
  if (updateChecksDisabled(options)) return null;
  let key: string;
  try {
    key = serverCacheKey(baseUrl);
  } catch {
    return null;
  }

  const cache = await readCache();
  const cached = cache[key];
  const now = Date.now();
  let serverVersion = cached?.latestVersion ?? "";

  if (!options.cacheOnly && isStale(cached, now)) {
    const fetched = await fetchServerVersion(baseUrl);
    if (!fetched.reachable) {
      await writeCacheEntry(key, {
        lastCheckedAt: cached?.lastCheckedAt ?? 0,
        latestVersion: serverVersion,
        failedAt: now,
      });
      return null;
    }
    serverVersion = fetched.version ?? "";
    await writeCacheEntry(key, { lastCheckedAt: now, latestVersion: serverVersion });
  }

  if (!serverVersion || !isNewer(serverVersion, cliVersion)) return null;
  return (
    `\nThe Busabase server at ${normalizeBaseUrl(baseUrl)} runs ${serverVersion}, newer than this busabase-cli ${cliVersion}: commands it added are missing here.\n` +
    `${updateCommandHint("busabase-cli")}\n`
  );
}
