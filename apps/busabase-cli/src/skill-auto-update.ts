import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, posix, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import * as tar from "tar-stream";
import {
  type NoticeAudience,
  noticeAudience,
  updateCacheDir,
  updateChecksDisabled,
} from "./update-check.js";

/**
 * Keep the Busabase agent skills that `npx skills add busabase/skills` installed
 * current, without anyone remembering to run `npx skills update`.
 *
 * Why the CLI does this: an installed skill is a copy taken on the day it was
 * installed. Nothing tells an agent it is old, so it keeps following a manual that
 * predates the commands, endpoints and rules it is meant to describe. The CLI is
 * the one Busabase program every agent already runs, so it is the natural place to
 * notice — once a day, after the command has printed its result.
 *
 * Scope, deliberately narrow:
 * - Only `busabase` and `busabase-app-creator`, only the user-level copy that the
 *   `npx skills` lock (`~/.agents/.skill-lock.json`) says came from GitHub
 *   `busabase/skills` with no pinned ref. A skill copied by hand, installed into a
 *   project (often committed with it), pinned to a ref, or installed some other way
 *   is never touched.
 * - Same source and same identity as `npx skills update`: the folder's git tree
 *   hash in `busabase/skills`, which is exactly what the lock records as
 *   `skillFolderHash`. After an update the lock is rewritten the way `npx skills`
 *   would, so the two tools never disagree about which version is installed.
 * - Local edits win. Every installed file is compared with the version the lock
 *   says was installed; anything that differs means someone edited it, and the
 *   copy is left alone with a one-line note saying how to replace it.
 * - Atomic. The new version is fully downloaded, verified blob by blob against
 *   the tree, and written to a sibling directory before a rename swaps it in.
 *
 * An agent that is already running has loaded the old copy; the new one takes
 * effect in its next session.
 */

export const BUSABASE_SKILLS_REPO = "busabase/skills";
export const AUTO_UPDATED_SKILLS = ["busabase", "busabase-app-creator"] as const;

const GITHUB_API = "https://api.github.com";
const GITHUB_RAW = "https://raw.githubusercontent.com";
const GITHUB_CODELOAD = "https://codeload.github.com";

/** The `npx skills` global lock format this code understands; any other version is left alone. */
const SUPPORTED_LOCK_VERSIONS = new Set([3]);

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 60 * 60 * 1000;
/**
 * Per GitHub API request, body included. This runs in the background (see
 * background-refresh.ts), so it can afford to wait out a slow resolver, and a
 * request that fails at the network level gets one more try before the whole
 * check is postponed by an hour.
 */
const API_TIMEOUT_MS = 8000;
/**
 * Downloading a new version — only ever spent when there is one. File by file
 * first (a few small requests); a file that fails is retried once, and if that
 * route fails at all, the whole commit comes as one tarball instead.
 * `raw.githubusercontent.com` is the GitHub host most often unreachable (DNS
 * poisoning on some networks, flaky IPv6 on others) while `codeload.github.com`
 * still answers — the fallback exists for exactly that.
 */
const RAW_FILE_TIMEOUT_MS = 3000;
/**
 * A healthy raw request answers in well under a second; one that has not after a
 * few is a stalled connection (measured: a stalled one stays stalled on retry), so
 * give up on the route quickly and take the tarball, which arrived in ~1–2.5s.
 */
const RAW_BUDGET_MS = 5000;
const TARBALL_TIMEOUT_MS = 15_000;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_TARBALL_BYTES = 50 * 1024 * 1024;
const DOWNLOAD_CONCURRENCY = 6;
/** Another CLI process holding the run slot for longer than this has died. */
const STALE_RUN_CLAIM_MS = 2 * 60 * 1000;
/** Same mutex protocol, stale age and waits as `npx skills` (1.12) uses for its lock file. */
const LOCK_MUTEX_STALE_MS = 5000;
const LOCK_MUTEX_WAIT_MS = 10_000;
const LOCK_RECOVER_WAIT_MS = 2000;
/** Windows refuses a rename while something (often antivirus) has a file open; retry briefly. */
const WINDOWS_RENAME_ATTEMPTS = 5;

/** Mirrors `npx skills`: what it never copies into an installed skill, so never counts as an edit. */
const EXCLUDED_FILES = new Set(["metadata.json"]);
const EXCLUDED_DIRS = new Set([".git", "__pycache__", "__pypackages__"]);

const SHA1 = /^[0-9a-f]{40}$/;

export interface SkillAutoUpdateEnv {
  /** The `npx skills` global lock. */
  lockPath: string;
  /** Every user-level skills directory an agent loads from — where an installed copy may live. */
  skillDirs: string[];
  /** Where this module keeps its own once-a-day state. */
  stateDir: string;
  fetch: typeof fetch;
  now: () => number;
  githubToken?: string;
}

/**
 * The user-level skills directory of every agent `npx skills` can install into
 * (its agent registry, as of skills 1.11). Where a global install lands depends
 * on which agents the user picked: the shared `~/.agents/skills` with symlinks
 * from each agent, or — for a single agent such as Claude Code alone — a plain
 * copy straight in that agent's own directory, with no `~/.agents` copy at all.
 * The lock does not record which, so every one is looked at; a missing directory
 * costs one failed `lstat`, once a day.
 */
const AGENT_SKILL_DIRS = [
  ".agents/skills",
  ".codex/skills",
  ".adal/skills",
  ".aider-desk/skills",
  ".astrbot/data/skills",
  ".augment/skills",
  ".bob/skills",
  ".codeartsdoer/skills",
  ".codebuddy/skills",
  ".codeium/windsurf/skills",
  ".codemaker/skills",
  ".codestudio/skills",
  ".commandcode/skills",
  ".config/crush/skills",
  ".config/kimchi/harness/skills",
  ".continue/skills",
  ".copilot/skills",
  ".cursor/skills",
  ".deepagents/agent/skills",
  ".factory/skills",
  ".firebender/skills",
  ".forge/skills",
  ".gemini/config/skills",
  ".gemini/skills",
  ".iflow/skills",
  ".inferencesh/skills",
  ".jazz/skills",
  ".junie/skills",
  ".kilo/skills",
  ".kiro/skills",
  ".kode/skills",
  ".lingma/skills",
  ".mcpjam/skills",
  ".minimax/skills",
  ".moxby/skills",
  ".mux/skills",
  ".neovate/skills",
  ".ona/skills",
  ".openhands/skills",
  ".pochi/skills",
  ".posit/assistant/skills",
  ".qoder-cn/skills",
  ".qoder/skills",
  ".qwen/skills",
  ".roo/skills",
  ".rovodev/skills",
  ".snowflake/cortex/skills",
  ".tabnine/agent/skills",
  ".terramind/skills",
  ".tinycloud/skills",
  ".trae-cn/skills",
  ".trae/skills",
  ".zcode/skills",
  ".zencoder/skills",
  ".openclaw/skills",
  ".clawdbot/skills",
  ".moltbot/skills",
];

/** Agents whose home can be moved by an environment variable, resolved the way `npx skills` does. */
const ENV_HOMED_SKILL_DIRS: Array<[envVar: string, fallback: string]> = [
  ["CLAUDE_CONFIG_DIR", ".claude"],
  ["VIBE_HOME", ".vibe"],
  ["HERMES_HOME", ".hermes"],
  ["GROK_HOME", ".grok"],
  ["AUTOHAND_HOME", ".autohand"],
  ["REASONIX_HOME", ".reasonix"],
];

/** `$XDG_CONFIG_HOME` (else `~/.config`) based ones. */
const CONFIG_HOME_SKILL_DIRS = ["agents/skills", "opencode/skills", "goose/skills", "devin/skills"];

export function agentSkillDirs(home: string): string[] {
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return [
    ...AGENT_SKILL_DIRS.map((rel) => join(home, rel)),
    ...ENV_HOMED_SKILL_DIRS.map(([envVar, fallback]) =>
      join(process.env[envVar]?.trim() || join(home, fallback), "skills"),
    ),
    ...CONFIG_HOME_SKILL_DIRS.map((rel) => join(configHome, rel)),
  ];
}

/** Same paths `npx skills` resolves: `$XDG_STATE_HOME/skills/` for the lock when set. */
export function defaultSkillAutoUpdateEnv(): SkillAutoUpdateEnv {
  const home = homedir();
  const xdgState = process.env.XDG_STATE_HOME;
  return {
    lockPath: xdgState
      ? join(xdgState, "skills", ".skill-lock.json")
      : join(home, ".agents", ".skill-lock.json"),
    skillDirs: agentSkillDirs(home),
    stateDir: updateCacheDir(),
    fetch: (...args) => globalThis.fetch(...args),
    now: Date.now,
    githubToken: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined,
  };
}

export type SkillUpdateOutcome =
  | { name: string; status: "up-to-date"; version: string }
  | {
      name: string;
      status: "updated";
      from: string;
      to: string;
      /** Copies rewritten. Empty when they were already current and only the lock was behind. */
      paths: string[];
      /** Other copies of the same skill with local edits, left as they were. */
      keptEdited: string[];
    }
  | { name: string; status: "local-edits"; path: string }
  | { name: string; status: "skipped"; reason: string }
  | { name: string; status: "failed"; reason: string };

export interface SkillAutoUpdateResult {
  /** `false` when this run did not go to GitHub (checked within the day, or another process is). */
  checked: boolean;
  outcomes: SkillUpdateOutcome[];
}

interface LockEntry {
  source?: unknown;
  sourceType?: unknown;
  ref?: unknown;
  skillPath?: unknown;
  skillFolderHash?: unknown;
  [key: string]: unknown;
}

interface SkillLock {
  version?: unknown;
  skills?: Record<string, LockEntry>;
  [key: string]: unknown;
}

interface TrackedSkill {
  name: string;
  /** Folder inside the repo, e.g. `skills/busabase`. */
  folder: string;
  installedHash: string;
}

interface State {
  lastCheckedAt: number;
  failedAt?: number;
  outcomes: SkillUpdateOutcome[];
  /**
   * The run happens in a background process that cannot talk to anyone, so what it
   * found waits here until the next foreground run prints it — once.
   */
  announced?: boolean;
}

export const skillAutoUpdateDisabled = (): boolean =>
  Boolean(process.env.BUSABASE_NO_SKILL_UPDATE) || updateChecksDisabled({ interactiveOnly: false });

// ── The lock `npx skills` keeps ─────────────────────────────────────────────

async function readSkillLock(lockPath: string): Promise<SkillLock | null> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const lock = parsed as SkillLock;
    if (!SUPPORTED_LOCK_VERSIONS.has(lock.version as number)) return null;
    if (!lock.skills || typeof lock.skills !== "object") return null;
    return lock;
  } catch {
    return null;
  }
}

/** The skills this module may update: GitHub `busabase/skills`, default branch, a real tree hash. */
export function trackedBusabaseSkills(lock: SkillLock): TrackedSkill[] {
  const tracked: TrackedSkill[] = [];
  for (const name of AUTO_UPDATED_SKILLS) {
    const entry = lock.skills?.[name];
    if (!entry || typeof entry !== "object") continue;
    if (entry.sourceType !== "github") continue;
    if (typeof entry.source !== "string" || entry.source.toLowerCase() !== BUSABASE_SKILLS_REPO) {
      continue;
    }
    // A pinned ref is the user's choice of version; following the default branch would undo it.
    if (entry.ref !== undefined && entry.ref !== null && entry.ref !== "") continue;
    if (typeof entry.skillPath !== "string" || posix.basename(entry.skillPath) !== "SKILL.md") {
      continue;
    }
    const folder = posix.dirname(entry.skillPath);
    if (folder === "." || folder.includes("..")) continue;
    if (typeof entry.skillFolderHash !== "string" || !SHA1.test(entry.skillFolderHash)) continue;
    tracked.push({ name, folder, installedHash: entry.skillFolderHash });
  }
  return tracked;
}

const stringifyLock = (lock: SkillLock): string =>
  // Byte-compatible with `npx skills`: keys sorted at every level, 2-space indent.
  `${JSON.stringify(
    lock,
    (_key, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          )
        : value,
    2,
  )}\n`;

const randomSuffix = () => randomBytes(6).toString("hex");

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;

/** EPERM / EBUSY on Windows mean "someone has it open right now", not "forbidden". */
const isWindowsBusy = (error: unknown) =>
  process.platform === "win32" && (errorCode(error) === "EPERM" || errorCode(error) === "EBUSY");

/** `rename`, retried on Windows while another process briefly holds a file open. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt >= WINDOWS_RENAME_ATTEMPTS || !isWindowsBusy(error)) throw error;
      await sleep(attempt * 15);
    }
  }
}

async function writeFileAtomic(path: string, content: string): Promise<void> {
  const target = await realpath(path).catch(() => path);
  const temp = `${target}.${process.pid}.${randomSuffix()}.tmp`;
  try {
    await writeFile(temp, content, "utf8");
    await renameWithRetry(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

// `npx skills`' own mutex protocol for its lock file (skills 1.12, `withFileLock`),
// mirrored step for step so the two programs exclude each other:
// - `<lock>.lock` is created exclusively and holds an owner token;
// - only the owner removes it, and only while holding `<lock>.lock.recover`;
// - a mutex older than 5s is broken, also under `.recover`, and only if it is still
//   the same file (mtime + inode) that was judged stale.

const isLockContention = (error: unknown) => errorCode(error) === "EEXIST" || isWindowsBusy(error);

type RecoverResult = "acquired" | "busy" | "unavailable";

async function withRecoverLock(
  recoverPath: string,
  wait: boolean,
  fn: () => Promise<void>,
): Promise<RecoverResult> {
  const deadline = Date.now() + LOCK_RECOVER_WAIT_MS;
  for (;;) {
    try {
      await (await open(recoverPath, "wx")).close().catch(() => {});
      break;
    } catch (error) {
      if (!isLockContention(error)) return "unavailable";
      const held = await lstat(recoverPath).catch(() => null);
      if (held && !held.isFile()) return "unavailable";
      if (Date.now() >= deadline) return "busy";
      if (held && Date.now() - held.mtimeMs > LOCK_MUTEX_STALE_MS) {
        if (
          (await unlink(recoverPath).then(
            () => true,
            () => false,
          )) &&
          Date.now() < deadline
        ) {
          continue;
        }
      }
      if (!wait) return "busy";
      await sleep(5 + Math.floor(Math.random() * 10));
    }
  }
  try {
    await fn();
    return "acquired";
  } finally {
    await unlink(recoverPath).catch(() => {});
  }
}

async function breakStaleMutex(
  mutex: string,
  recoverPath: string,
  stale: { mtimeMs: number; ino: number },
): Promise<boolean> {
  let removed = false;
  await withRecoverLock(recoverPath, false, async () => {
    const now = await lstat(mutex).catch(() => null);
    if (
      now?.isFile() &&
      Date.now() - now.mtimeMs > LOCK_MUTEX_STALE_MS &&
      now.mtimeMs === stale.mtimeMs &&
      now.ino === stale.ino
    ) {
      removed = await unlink(mutex).then(
        () => true,
        () => false,
      );
    }
  });
  return removed;
}

/** Run `fn` holding `npx skills`' mutex; `null` when it stays busy (the next daily run retries). */
async function withLockMutex<T>(lockPath: string, fn: () => Promise<T>): Promise<T | null> {
  const mutex = `${resolve(lockPath)}.lock`;
  const recoverPath = `${mutex}.recover`;
  const deadline = Date.now() + LOCK_MUTEX_WAIT_MS;
  const token = `${process.pid}:${randomSuffix()}`;
  for (;;) {
    try {
      const handle = await open(mutex, "wx");
      try {
        await handle.writeFile(token, "utf8");
      } catch (error) {
        await handle.close().catch(() => {});
        await unlink(mutex).catch(() => {});
        throw error;
      }
      await handle.close().catch(() => {});
      break;
    } catch (error) {
      if (!isLockContention(error)) throw error;
      const held = await lstat(mutex).catch(() => null);
      if (held && !held.isFile()) return null;
      if (Date.now() >= deadline) return null;
      if (held && Date.now() - held.mtimeMs > LOCK_MUTEX_STALE_MS) {
        if ((await breakStaleMutex(mutex, recoverPath, held)) && Date.now() < deadline) continue;
      }
      await sleep(10 + Math.floor(Math.random() * 15));
    }
  }
  const releaseOwned = async () => {
    if ((await readFile(mutex, "utf8").catch(() => null)) === token) {
      await unlink(mutex).catch(() => {});
    }
  };
  try {
    return await fn();
  } finally {
    if ((await withRecoverLock(recoverPath, true, releaseOwned)) === "unavailable") {
      await releaseOwned();
    }
  }
}

/**
 * Record the new version in the lock — only if the entry still names the version
 * this run replaced. If `npx skills` changed it meanwhile, its write stands.
 */
async function recordInLock(
  lockPath: string,
  name: string,
  fromHash: string,
  toHash: string,
  commit: string,
  now: number,
): Promise<boolean> {
  const done = await withLockMutex(lockPath, async () => {
    const lock = await readSkillLock(lockPath);
    const entry = lock?.skills?.[name];
    if (!lock || !entry || entry.skillFolderHash !== fromHash) return false;
    (lock.skills as Record<string, LockEntry>)[name] = {
      ...entry,
      skillFolderHash: toHash,
      commit,
      updatedAt: new Date(now).toISOString(),
    };
    await writeFileAtomic(lockPath, stringifyLock(lock));
    return true;
  });
  return done === true;
}

// ── GitHub ───────────────────────────────────────────────────────────────────

interface TreeBlob {
  path: string;
  mode: string;
  sha: string;
}

class GithubHttpError extends Error {}

/** The response body of one API call. An HTTP error is final; a network failure is tried twice. */
async function githubApi(env: SkillAutoUpdateEnv, path: string, accept: string): Promise<string> {
  const attempt = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    try {
      const res = await env.fetch(`${GITHUB_API}${path}`, {
        signal: controller.signal,
        headers: {
          accept,
          "user-agent": "busabase-cli",
          ...(env.githubToken ? { authorization: `Bearer ${env.githubToken}` } : {}),
        },
      });
      if (!res.ok) throw new GithubHttpError(`GitHub ${path} answered ${res.status}`);
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    return await attempt();
  } catch (error) {
    if (error instanceof GithubHttpError) throw error;
    return attempt();
  }
}

async function latestCommit(env: SkillAutoUpdateEnv): Promise<string> {
  const sha = (
    await githubApi(
      env,
      `/repos/${BUSABASE_SKILLS_REPO}/commits/HEAD`,
      "application/vnd.github.sha",
    )
  ).trim();
  if (!SHA1.test(sha)) throw new Error("GitHub did not return a commit sha");
  return sha;
}

/** Tree hash of every directory directly inside `parent` at `commit` — one request for both skills. */
async function folderHashes(
  env: SkillAutoUpdateEnv,
  parent: string,
  commit: string,
): Promise<Map<string, string>> {
  const res = await githubApi(
    env,
    `/repos/${BUSABASE_SKILLS_REPO}/contents/${parent.split("/").map(encodeURIComponent).join("/")}?ref=${commit}`,
    "application/vnd.github+json",
  );
  const entries = JSON.parse(res) as unknown;
  const out = new Map<string, string>();
  if (!Array.isArray(entries)) return out;
  for (const e of entries as Array<{ name?: unknown; type?: unknown; sha?: unknown }>) {
    if (
      e.type === "dir" &&
      typeof e.name === "string" &&
      typeof e.sha === "string" &&
      SHA1.test(e.sha)
    ) {
      out.set(e.name, e.sha);
    }
  }
  return out;
}

async function fetchTree(env: SkillAutoUpdateEnv, treeSha: string): Promise<TreeBlob[]> {
  const res = await githubApi(
    env,
    `/repos/${BUSABASE_SKILLS_REPO}/git/trees/${treeSha}?recursive=1`,
    "application/vnd.github+json",
  );
  const body = JSON.parse(res) as {
    truncated?: unknown;
    tree?: Array<{ path?: unknown; mode?: unknown; type?: unknown; sha?: unknown }>;
  };
  if (body.truncated) throw new Error(`tree ${treeSha} is too large to list`);
  const blobs: TreeBlob[] = [];
  for (const e of body.tree ?? []) {
    if (e.type === "tree") continue;
    if (
      e.type !== "blob" ||
      typeof e.path !== "string" ||
      typeof e.sha !== "string" ||
      typeof e.mode !== "string"
    ) {
      throw new Error(`tree ${treeSha} has an entry this updater does not handle`);
    }
    // Symlinks (120000) and submodules have no place in a skill; refuse rather than guess.
    if (e.mode !== "100644" && e.mode !== "100755") {
      throw new Error(`tree ${treeSha} has ${e.path} with mode ${e.mode}`);
    }
    if (isExcludedPath(e.path)) continue;
    blobs.push({ path: e.path, mode: e.mode, sha: e.sha });
  }
  if (!blobs.some((b) => b.path === "SKILL.md")) throw new Error(`tree ${treeSha} has no SKILL.md`);
  return blobs;
}

const isExcludedPath = (relativePath: string): boolean => {
  const parts = relativePath.split("/").filter(Boolean);
  return parts.some((part, i) =>
    i < parts.length - 1 ? EXCLUDED_DIRS.has(part) : EXCLUDED_FILES.has(part),
  );
};

/** Git's blob id — the same identity the tree lists, so a downloaded or local file can be checked against it. */
export const gitBlobSha = (content: Buffer): string =>
  createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");

interface DownloadedFile {
  path: string;
  mode: string;
  content: Buffer;
}

/** GET `url` and read the whole body before `timeoutMs` (or `signal`) runs out. */
async function fetchBuffer(
  env: SkillAutoUpdateEnv,
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    const res = await env.fetch(url, {
      signal: controller.signal,
      headers: { "user-agent": "busabase-cli" },
    });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function verified(blob: TreeBlob, content: Buffer): DownloadedFile {
  if (gitBlobSha(content) !== blob.sha) {
    throw new Error(`downloaded ${blob.path} does not match the published version`);
  }
  return { path: blob.path, mode: blob.mode, content };
}

async function downloadFiles(
  env: SkillAutoUpdateEnv,
  blobs: TreeBlob[],
  commit: string,
  folder: string,
): Promise<DownloadedFile[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RAW_BUDGET_MS);
  const files: DownloadedFile[] = [];
  let total = 0;
  try {
    const queue = [...blobs];
    const worker = async () => {
      for (let blob = queue.shift(); blob; blob = queue.shift()) {
        const path = `${folder}/${blob.path}`.split("/").map(encodeURIComponent).join("/");
        const url = `${GITHUB_RAW}/${BUSABASE_SKILLS_REPO}/${commit}/${path}`;
        let content: Buffer;
        try {
          content = await fetchBuffer(env, url, RAW_FILE_TIMEOUT_MS, controller.signal);
        } catch {
          if (controller.signal.aborted) throw new Error("file downloads ran out of time");
          content = await fetchBuffer(env, url, RAW_FILE_TIMEOUT_MS, controller.signal);
        }
        total += content.length;
        if (total > MAX_DOWNLOAD_BYTES) throw new Error("the new version is unexpectedly large");
        files.push(verified(blob, content));
      }
    };
    await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, worker));
    return files;
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** The same files out of one tarball of the whole commit (`<repo>-<sha>/…`). */
async function downloadTarball(
  env: SkillAutoUpdateEnv,
  blobs: TreeBlob[],
  commit: string,
  folder: string,
): Promise<DownloadedFile[]> {
  const gz = await fetchBuffer(
    env,
    `${GITHUB_CODELOAD}/${BUSABASE_SKILLS_REPO}/tar.gz/${commit}`,
    TARBALL_TIMEOUT_MS,
  );
  if (gz.length > MAX_TARBALL_BYTES)
    throw new Error("the repository tarball is unexpectedly large");
  const archive = gunzipSync(gz, { maxOutputLength: 4 * MAX_TARBALL_BYTES });
  const wanted = new Map(blobs.map((b) => [b.path, b]));
  const prefix = `${folder}/`;
  const files: DownloadedFile[] = [];
  await new Promise<void>((resolvePromise, reject) => {
    const extract = tar.extract();
    extract.on("entry", (header, stream, next) => {
      // Drop the `<repo>-<sha>/` directory codeload wraps everything in.
      const inRepo = header.name.slice(header.name.indexOf("/") + 1);
      const blob =
        header.type === "file" && inRepo.startsWith(prefix)
          ? wanted.get(inRepo.slice(prefix.length))
          : undefined;
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => {
        if (blob) chunks.push(chunk);
      });
      stream.on("error", reject);
      stream.on("end", () => {
        try {
          if (blob) files.push(verified(blob, Buffer.concat(chunks)));
          next();
        } catch (error) {
          reject(error);
          extract.destroy();
        }
      });
    });
    extract.on("finish", resolvePromise);
    extract.on("error", reject);
    extract.end(archive);
  });
  if (files.length !== blobs.length) {
    const missing = blobs.find((b) => !files.some((f) => f.path === b.path));
    throw new Error(`the tarball is missing ${missing?.path}`);
  }
  return files;
}

async function downloadTree(
  env: SkillAutoUpdateEnv,
  blobs: TreeBlob[],
  commit: string,
  folder: string,
): Promise<DownloadedFile[]> {
  try {
    return await downloadFiles(env, blobs, commit, folder);
  } catch (fileError) {
    try {
      return await downloadTarball(env, blobs, commit, folder);
    } catch (tarballError) {
      throw new Error(
        `${(fileError as Error).message}; the tarball fallback failed too: ${(tarballError as Error).message}`,
      );
    }
  }
}

// ── The copy on disk ─────────────────────────────────────────────────────────

/** Blob ids of every file in `dir` (raw and LF-normalized), or `null` if it holds anything but plain files. */
async function localBlobs(dir: string): Promise<Map<string, Set<string>> | null> {
  const out = new Map<string, Set<string>>();
  const walk = async (abs: string, rel: string): Promise<boolean> => {
    for (const entry of await readdir(abs, { withFileTypes: true })) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        if (!(await walk(join(abs, entry.name), relPath))) return false;
      } else if (entry.isFile()) {
        if (EXCLUDED_FILES.has(entry.name)) continue;
        const content = await readFile(join(abs, entry.name));
        const ids = new Set([gitBlobSha(content)]);
        // A checkout with CRLF conversion is the same text, not an edit.
        if (content.includes(13)) {
          ids.add(
            gitBlobSha(Buffer.from(content.toString("latin1").replaceAll("\r\n", "\n"), "latin1")),
          );
        }
        out.set(relPath, ids);
      } else {
        // A symlink or anything else was not put there by an installer.
        return false;
      }
    }
    return true;
  };
  return (await walk(dir, "")) ? out : null;
}

type CopyState = "current" | "previous" | "edited";

/**
 * Which version a directory holds. `current` only when it is complete; `previous`
 * tolerates files the user deleted (nothing to preserve there), but any file that
 * is new or different means an edit, and edits are never overwritten.
 */
async function classifyCopy(
  dir: string,
  previous: TreeBlob[],
  current: TreeBlob[],
): Promise<CopyState> {
  const local = await localBlobs(dir);
  if (!local || local.size === 0) return "edited";
  const matches = (tree: TreeBlob[]) => {
    const byPath = new Map(tree.map((b) => [b.path, b.sha]));
    for (const [path, ids] of local) {
      const sha = byPath.get(path);
      if (!sha || !ids.has(sha)) return false;
    }
    return true;
  };
  if (matches(current) && current.every((b) => local.has(b.path))) return "current";
  if (matches(previous)) return "previous";
  return "edited";
}

async function isRealDirectory(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => null);
  return Boolean(info?.isDirectory());
}

/** Write the new version beside `target`, then swap it in with two renames. */
async function replaceDirectory(target: string, files: DownloadedFile[]): Promise<void> {
  const parent = dirname(target);
  const base = basename(target);
  const suffix = `${process.pid}-${randomSuffix()}`;
  const staged = join(parent, `.${base}.busabase-update-${suffix}`);
  const retired = join(parent, `.${base}.busabase-old-${suffix}`);
  try {
    for (const file of files) {
      const dest = join(staged, ...file.path.split("/"));
      if (!dest.startsWith(staged + sep)) throw new Error(`refusing to write ${file.path}`);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, file.content);
      await chmod(dest, file.mode === "100755" ? 0o755 : 0o644);
    }
    await renameWithRetry(target, retired);
    try {
      await renameWithRetry(staged, target);
    } catch (error) {
      await renameWithRetry(retired, target);
      throw error;
    }
  } finally {
    await rm(staged, { recursive: true, force: true }).catch(() => {});
  }
  await rm(retired, { recursive: true, force: true }).catch(() => {});
}

// ── Once a day ───────────────────────────────────────────────────────────────

const stateFile = (env: SkillAutoUpdateEnv) => join(env.stateDir, "skill-update.json");

async function readState(env: SkillAutoUpdateEnv): Promise<State | null> {
  try {
    const parsed = JSON.parse(await readFile(stateFile(env), "utf8")) as State;
    return typeof parsed?.lastCheckedAt === "number" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeState(env: SkillAutoUpdateEnv, state: State): Promise<void> {
  try {
    await mkdir(env.stateDir, { recursive: true });
    await writeFile(stateFile(env), JSON.stringify(state), "utf8");
  } catch {
    // Best-effort: worst case the next run checks again.
  }
}

const isDue = (state: State | null, now: number): boolean => {
  if (!state) return true;
  if (state.failedAt !== undefined) return now - state.failedAt >= RETRY_AFTER_FAILURE_MS;
  return now - state.lastCheckedAt >= CHECK_INTERVAL_MS;
};

/** Agents run several CLI processes at once; only one of them goes to GitHub. */
async function claimRun(env: SkillAutoUpdateEnv): Promise<(() => Promise<void>) | null> {
  const path = join(env.stateDir, "skill-update.lock");
  try {
    await mkdir(env.stateDir, { recursive: true });
  } catch {
    return null;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await (await open(path, "wx")).close();
      return () => unlink(path).catch(() => {});
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
      // File times are wall-clock times, so compare with the wall clock, not `env.now`.
      const held = await stat(path).catch(() => null);
      if (!held || Date.now() - held.mtimeMs < STALE_RUN_CLAIM_MS) return null;
      await unlink(path).catch(() => {});
    }
  }
  return null;
}

/**
 * Real directories holding `name` across the agents' skill directories, one per
 * physical copy. A symlink is skipped: either it points at a copy found here
 * anyway (`~/.claude/skills/busabase` → `~/.agents/skills/busabase`), or at
 * something this module did not install, such as someone's own checkout.
 */
async function installedCopies(env: SkillAutoUpdateEnv, name: string): Promise<string[]> {
  const seen = new Set<string>();
  const copies: string[] = [];
  for (const dir of env.skillDirs) {
    const path = join(dir, name);
    if (!(await isRealDirectory(path))) continue;
    const real = await realpath(path).catch(() => path);
    if (seen.has(real)) continue;
    seen.add(real);
    copies.push(path);
  }
  return copies;
}

async function updateOne(
  env: SkillAutoUpdateEnv,
  skill: TrackedSkill,
  latestHash: string | undefined,
  commit: string,
  now: number,
): Promise<SkillUpdateOutcome> {
  const { name } = skill;
  if (!latestHash) {
    return { name, status: "skipped", reason: `no longer published in ${BUSABASE_SKILLS_REPO}` };
  }
  const copies = await installedCopies(env, name);
  if (copies.length === 0) {
    return {
      name,
      status: "skipped",
      reason:
        "no installed copy in any agent's skills directory (symlinks to elsewhere are left alone)",
    };
  }
  if (latestHash === skill.installedHash) {
    return { name, status: "up-to-date", version: latestHash };
  }

  const [previous, current] = await Promise.all([
    fetchTree(env, skill.installedHash),
    fetchTree(env, latestHash),
  ]);

  const targets: string[] = [];
  const edited: string[] = [];
  let alreadyCurrent = 0;
  for (const copy of copies) {
    const state = await classifyCopy(copy, previous, current);
    if (state === "previous") targets.push(copy);
    else if (state === "edited") edited.push(copy);
    else alreadyCurrent++;
  }
  if (targets.length === 0 && alreadyCurrent === 0) {
    return { name, status: "local-edits", path: edited[0] as string };
  }

  if (targets.length > 0) {
    const files = await downloadTree(env, current, commit, skill.folder);
    for (const target of targets) await replaceDirectory(target, files);
  }
  // Also when the files were already current: a run that swapped them in and then
  // could not write the lock (busy, crashed) left exactly this state to repair.
  await recordInLock(env.lockPath, name, skill.installedHash, latestHash, commit, now);
  return {
    name,
    status: "updated",
    from: skill.installedHash,
    to: latestHash,
    paths: targets,
    keptEdited: edited,
  };
}

/**
 * Bring the tracked Busabase skills up to date, at most once a day. Resolves to
 * `null` when there is nothing it may manage (disabled, no lock, not installed from
 * `busabase/skills`). Never throws: a failure is an outcome, retried within the hour.
 */
export async function autoUpdateBusabaseSkills(
  env: SkillAutoUpdateEnv = defaultSkillAutoUpdateEnv(),
  options: { force?: boolean } = {},
): Promise<SkillAutoUpdateResult | null> {
  try {
    if (skillAutoUpdateDisabled()) return null;
    const lock = await readSkillLock(env.lockPath);
    const tracked = lock ? trackedBusabaseSkills(lock) : [];
    if (tracked.length === 0) return null;

    const state = await readState(env);
    const now = env.now();
    if (!options.force && !isDue(state, now)) {
      return { checked: false, outcomes: state?.outcomes ?? [] };
    }
    const release = await claimRun(env);
    if (!release) return { checked: false, outcomes: state?.outcomes ?? [] };

    try {
      let outcomes: SkillUpdateOutcome[];
      try {
        const commit = await latestCommit(env);
        const parents = [...new Set(tracked.map((s) => posix.dirname(s.folder)))];
        const hashes = new Map<string, Map<string, string>>();
        for (const parent of parents) hashes.set(parent, await folderHashes(env, parent, commit));
        outcomes = [];
        for (const skill of tracked) {
          const latest = hashes.get(posix.dirname(skill.folder))?.get(posix.basename(skill.folder));
          try {
            outcomes.push(await updateOne(env, skill, latest, commit, now));
          } catch (error) {
            outcomes.push({ name: skill.name, status: "failed", reason: (error as Error).message });
          }
        }
      } catch (error) {
        outcomes = tracked.map((s) => ({
          name: s.name,
          status: "failed" as const,
          reason: (error as Error).message,
        }));
      }
      const failed = outcomes.some((o) => o.status === "failed");
      await writeState(env, {
        lastCheckedAt: failed ? (state?.lastCheckedAt ?? 0) : now,
        ...(failed ? { failedAt: now } : {}),
        outcomes,
        announced: false,
      });
      return { checked: true, outcomes };
    } finally {
      await release();
    }
  } catch {
    return null;
  }
}

/**
 * Whether a check is due — the background refresh is only started when one is, so
 * an ordinary command costs two small file reads and no process.
 */
export async function skillAutoUpdateDue(
  env: SkillAutoUpdateEnv = defaultSkillAutoUpdateEnv(),
): Promise<boolean> {
  try {
    if (skillAutoUpdateDisabled()) return false;
    const lock = await readSkillLock(env.lockPath);
    if (!lock || trackedBusabaseSkills(lock).length === 0) return false;
    return isDue(await readState(env), env.now());
  } catch {
    return false;
  }
}

/**
 * The notices from the last background run that nobody has seen yet, marked seen
 * as they are taken. Two commands finishing at the same moment may both print
 * them; that is harmless, and a lock for it would not be.
 */
export async function takeSkillAutoUpdateNotices(
  env: SkillAutoUpdateEnv = defaultSkillAutoUpdateEnv(),
): Promise<string[]> {
  try {
    if (skillAutoUpdateDisabled()) return [];
    const state = await readState(env);
    if (!state || state.announced !== false) return [];
    await writeState(env, { ...state, announced: true });
    return formatSkillAutoUpdateNotices({ checked: true, outcomes: state.outcomes });
  } catch {
    return [];
  }
}

/**
 * What the reader of stderr needs to know after a run — one line per fact, none when
 * quiet. Replacing an edited copy throws the edits away, so an agent is told to ask
 * the user and run the command only on a yes; a person gets the command itself.
 */
export function formatSkillAutoUpdateNotices(
  result: SkillAutoUpdateResult | null,
  audience: NoticeAudience = noticeAudience(),
): string[] {
  if (!result?.checked) return [];
  const notices: string[] = [];
  const updated = result.outcomes.filter((o) => o.status === "updated" && o.paths.length > 0);
  if (updated.length > 0) {
    const names = updated.map((o) => o.name).join(" and ");
    notices.push(
      `Updated the ${names} agent skill${updated.length > 1 ? "s" : ""} to the latest version from github.com/${BUSABASE_SKILLS_REPO}. A running agent keeps the copy it loaded; the update applies from its next session.`,
    );
  }
  for (const o of result.outcomes) {
    const editedPaths =
      o.status === "local-edits" ? [o.path] : o.status === "updated" ? o.keptEdited : [];
    for (const path of editedPaths) {
      const command = `npx skills update ${o.name} -g -y`;
      notices.push(
        `The ${o.name} agent skill at ${path} has local edits, so it was not updated automatically. ` +
          (audience === "agent"
            ? `Tell the user in plain words; only if they would rather have the latest version and drop those edits, run \`${command}\` for them.`
            : `To replace it with the latest version (dropping those edits): ${command}`),
      );
    }
  }
  return notices;
}

export interface SkillAutoUpdateStatus {
  state: "ok" | "warn" | "n-a";
  detail: string;
  fix?: string;
}

/** `doctor`'s view: what is tracked and what the last daily run found. Local reads only, no network. */
export async function describeSkillAutoUpdate(
  env: SkillAutoUpdateEnv = defaultSkillAutoUpdateEnv(),
): Promise<SkillAutoUpdateStatus> {
  if (skillAutoUpdateDisabled()) {
    return {
      state: "n-a",
      detail: "off (BUSABASE_NO_UPDATE_CHECK, BUSABASE_NO_SKILL_UPDATE or CI)",
    };
  }
  const lock = await readSkillLock(env.lockPath);
  const tracked = lock ? trackedBusabaseSkills(lock) : [];
  if (tracked.length === 0) {
    return {
      state: "n-a",
      detail: `not tracked — only skills installed with \`npx skills add ${BUSABASE_SKILLS_REPO} -g\` are updated automatically`,
    };
  }
  const state = await readState(env);
  const names = tracked.map((s) => s.name).join(", ");
  if (!state) return { state: "ok", detail: `${names} — tracked; not checked yet` };
  const when = new Date(state.lastCheckedAt || state.failedAt || 0).toISOString();
  const edited = state.outcomes.find(
    (o) => o.status === "local-edits" || (o.status === "updated" && o.keptEdited.length > 0),
  );
  if (edited) {
    return {
      state: "warn",
      detail: `${edited.name} has local edits, so that copy is not updated automatically (checked ${when})`,
      fix: `npx skills update ${edited.name} -g -y`,
    };
  }
  const failure = state.outcomes.find((o) => o.status === "failed");
  if (failure) {
    return {
      state: "warn",
      detail: `last check failed (${failure.reason}); retried within the hour`,
      fix: `npx skills update ${AUTO_UPDATED_SKILLS.join(" ")} -g -y`,
    };
  }
  return {
    state: "ok",
    detail: `${names} — kept current from ${BUSABASE_SKILLS_REPO} (last checked ${when})`,
  };
}
