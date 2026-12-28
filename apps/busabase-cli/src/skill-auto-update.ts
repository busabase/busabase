import { createHash, randomBytes } from "node:crypto";
import {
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
  busabaseCliCommand,
  type NoticeAudience,
  noticeAudience,
  updateCacheDir,
  updateChecksDisabled,
} from "./update-check.js";

/**
 * Notice when the Busabase agent skills that `npx skills add busabase/skills`
 * installed have a newer version, and update them when the user asks.
 *
 * Why the CLI does this: an installed skill is a copy taken on the day it was
 * installed. Nothing tells an agent it is old, so it keeps following a manual that
 * predates the commands, endpoints and rules it is meant to describe. The CLI is
 * the one Busabase program every agent already runs, so it is the natural place to
 * notice — once a day, after the command has printed its result.
 *
 * Two halves, and only the second one writes:
 * - {@link checkBusabaseSkillUpdates} — the daily background check. It compares the
 *   installed copies with GitHub and records what it found; it never touches a
 *   skills directory or the lock. The next command turns that into a notice: a
 *   person at a terminal gets the command, an agent is told to ask the user first.
 *   Replacing the instructions an agent follows is the user's call, the same way
 *   updating the global CLI is (see `updateCommandHint`).
 * - {@link updateBusabaseSkills} — `busabase-cli skill update`, run on request. All
 *   the safety machinery below lives on this path.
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
 *   copy is left alone with a one-line note saying how to replace it — which
 *   `skill update --force` does only because the user asked for exactly that.
 * - Atomic. The new version is fully downloaded, verified blob by blob against
 *   the tree, and written to a sibling directory before a rename swaps it in.
 *
 * An agent that is already running has loaded the old copy; the new one takes
 * effect in its next session.
 */

export const BUSABASE_SKILLS_REPO = "busabase/skills";
export const TRACKED_SKILLS = ["busabase", "busabase-app-creator"] as const;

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
/** `skill update` waits this long for a background check that holds the run slot. */
const UPDATE_CLAIM_WAIT_MS = 30_000;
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

export interface SkillUpdateEnv {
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
export function defaultSkillUpdateEnv(): SkillUpdateEnv {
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
      /** The daily check found a newer version. Nothing was changed. */
      status: "available";
      from: string;
      to: string;
      /** Unedited copies `skill update` would replace. Empty when only the lock is behind. */
      paths: string[];
      /** Copies with local edits, which `skill update` leaves alone unless forced. */
      keptEdited: string[];
    }
  | {
      name: string;
      /** `skill update` replaced the copies below. */
      status: "updated";
      from: string;
      to: string;
      /** Copies rewritten. Empty when they were already current and only the lock was behind. */
      paths: string[];
      /** Other copies of the same skill with local edits, left as they were. */
      keptEdited: string[];
    }
  | {
      name: string;
      /** A newer version exists, but every copy has local edits, so none is replaced. */
      status: "local-edits";
      path: string;
      /** Absent in state written by busabase-cli 1.11. */
      from?: string;
      to?: string;
    }
  | { name: string; status: "skipped"; reason: string }
  | { name: string; status: "failed"; reason: string };

export interface SkillUpdateResult {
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
   * The check happens in a background process that cannot talk to anyone, so what it
   * found waits here until the next foreground run prints it — once per check, so at
   * most once a day.
   */
  announced?: boolean;
}

/** The daily check is off. `skill update` still works: running it is an explicit request. */
export const skillUpdateCheckDisabled = (): boolean =>
  Boolean(process.env.BUSABASE_NO_SKILL_UPDATE) || updateChecksDisabled({ interactiveOnly: false });

/** The command that applies an update, spelled the way this CLI was invoked. */
export const skillUpdateCommand = (options: { force?: boolean } = {}): string =>
  `${busabaseCliCommand()} skill update${options.force ? " --force" : ""}`;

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
  for (const name of TRACKED_SKILLS) {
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
  sha: string;
}

class GithubHttpError extends Error {}

/** The response body of one API call. An HTTP error is final; a network failure is tried twice. */
async function githubApi(env: SkillUpdateEnv, path: string, accept: string): Promise<string> {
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

async function latestCommit(env: SkillUpdateEnv): Promise<string> {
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
  env: SkillUpdateEnv,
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

async function fetchTree(env: SkillUpdateEnv, treeSha: string): Promise<TreeBlob[]> {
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
    blobs.push({ path: e.path, sha: e.sha });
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
  content: Buffer;
}

/** GET `url` and read the whole body before `timeoutMs` (or `signal`) runs out. */
async function fetchBuffer(
  env: SkillUpdateEnv,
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
  return { path: blob.path, content };
}

async function downloadFiles(
  env: SkillUpdateEnv,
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
  env: SkillUpdateEnv,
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
  env: SkillUpdateEnv,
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
      // Never executable, whatever the repository says: a skill is text an agent reads, and
      // an update must not leave a downloaded program on the machine.
      await writeFile(dest, file.content, { mode: 0o644 });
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

const stateFile = (env: SkillUpdateEnv) => join(env.stateDir, "skill-update.json");

async function readState(env: SkillUpdateEnv): Promise<State | null> {
  try {
    const parsed = JSON.parse(await readFile(stateFile(env), "utf8")) as State;
    return typeof parsed?.lastCheckedAt === "number" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeState(env: SkillUpdateEnv, state: State): Promise<void> {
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

/** One attempt at the run slot; `null` when a live process holds it. */
async function tryClaimRun(env: SkillUpdateEnv): Promise<(() => Promise<void>) | null> {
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
 * Agents run several CLI processes at once; only one of them goes to GitHub. The
 * background check gives up at once when the slot is taken; `skill update`, which
 * someone is waiting on, waits up to `waitMs` for it.
 */
async function claimRun(env: SkillUpdateEnv, waitMs = 0): Promise<(() => Promise<void>) | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const release = await tryClaimRun(env);
    if (release || Date.now() >= deadline) return release;
    await sleep(200);
  }
}

/**
 * Real directories holding `name` across the agents' skill directories, one per
 * physical copy. A symlink is skipped: either it points at a copy found here
 * anyway (`~/.claude/skills/busabase` → `~/.agents/skills/busabase`), or at
 * something this module did not install, such as someone's own checkout.
 */
async function installedCopies(env: SkillUpdateEnv, name: string): Promise<string[]> {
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

/** What an update of one skill would do, worked out without changing anything. */
interface UpdatePlan {
  skill: TrackedSkill;
  latestHash: string;
  current: TreeBlob[];
  /** Unedited copies still holding the installed version. */
  behind: string[];
  /** Copies with local edits. */
  edited: string[];
  /** Copies that already hold the latest version (the lock is what is behind). */
  alreadyCurrent: number;
}

const isPlan = (value: UpdatePlan | SkillUpdateOutcome): value is UpdatePlan => "behind" in value;

/** Read-only: compare every installed copy of `skill` with the published versions. */
async function planOne(
  env: SkillUpdateEnv,
  skill: TrackedSkill,
  latestHash: string | undefined,
): Promise<UpdatePlan | SkillUpdateOutcome> {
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

  const behind: string[] = [];
  const edited: string[] = [];
  let alreadyCurrent = 0;
  for (const copy of copies) {
    const state = await classifyCopy(copy, previous, current);
    if (state === "previous") behind.push(copy);
    else if (state === "edited") edited.push(copy);
    else alreadyCurrent++;
  }
  return { skill, latestHash, current, behind, edited, alreadyCurrent };
}

/** What the daily check reports for a plan: it never acts on one. */
function availability(plan: UpdatePlan): SkillUpdateOutcome {
  const { skill, latestHash, behind, edited, alreadyCurrent } = plan;
  if (behind.length === 0 && alreadyCurrent === 0) {
    return {
      name: skill.name,
      status: "local-edits",
      path: edited[0] as string,
      from: skill.installedHash,
      to: latestHash,
    };
  }
  return {
    name: skill.name,
    status: "available",
    from: skill.installedHash,
    to: latestHash,
    paths: behind,
    keptEdited: edited,
  };
}

/** Carry out a plan: download, verify, swap each copy in, record it in the lock. */
async function applyPlan(
  env: SkillUpdateEnv,
  plan: UpdatePlan,
  commit: string,
  now: number,
  force: boolean,
): Promise<SkillUpdateOutcome> {
  const { skill, latestHash } = plan;
  // `--force` is the user saying "drop my edits": only then is an edited copy a target.
  const targets = force ? [...plan.behind, ...plan.edited] : plan.behind;
  const keptEdited = force ? [] : plan.edited;
  if (targets.length === 0 && plan.alreadyCurrent === 0) {
    return {
      name: skill.name,
      status: "local-edits",
      path: keptEdited[0] as string,
      from: skill.installedHash,
      to: latestHash,
    };
  }

  if (targets.length > 0) {
    const files = await downloadTree(env, plan.current, commit, skill.folder);
    for (const target of targets) await replaceDirectory(target, files);
  }
  // Also when the files were already current: a run that swapped them in and then
  // could not write the lock (busy, crashed) left exactly this state to repair.
  await recordInLock(env.lockPath, skill.name, skill.installedHash, latestHash, commit, now);
  return {
    name: skill.name,
    status: "updated",
    from: skill.installedHash,
    to: latestHash,
    paths: targets,
    keptEdited,
  };
}

async function trackedSkills(env: SkillUpdateEnv): Promise<TrackedSkill[]> {
  const lock = await readSkillLock(env.lockPath);
  return lock ? trackedBusabaseSkills(lock) : [];
}

/**
 * Resolve the latest published version of every tracked skill and run `each` on it.
 * A failure is an outcome — for one skill, or for all when GitHub cannot be reached.
 */
async function forEachTracked(
  env: SkillUpdateEnv,
  tracked: TrackedSkill[],
  each: (
    skill: TrackedSkill,
    latestHash: string | undefined,
    commit: string,
  ) => Promise<SkillUpdateOutcome>,
): Promise<SkillUpdateOutcome[]> {
  try {
    const commit = await latestCommit(env);
    const parents = [...new Set(tracked.map((s) => posix.dirname(s.folder)))];
    const hashes = new Map<string, Map<string, string>>();
    for (const parent of parents) hashes.set(parent, await folderHashes(env, parent, commit));
    const outcomes: SkillUpdateOutcome[] = [];
    for (const skill of tracked) {
      const latest = hashes.get(posix.dirname(skill.folder))?.get(posix.basename(skill.folder));
      try {
        outcomes.push(await each(skill, latest, commit));
      } catch (error) {
        outcomes.push({ name: skill.name, status: "failed", reason: (error as Error).message });
      }
    }
    return outcomes;
  } catch (error) {
    return tracked.map((s) => ({
      name: s.name,
      status: "failed" as const,
      reason: (error as Error).message,
    }));
  }
}

/**
 * The daily check: is there a newer version of the tracked Busabase skills? At most
 * once a day, and read-only — it never writes into a skills directory or the
 * `npx skills` lock; what it finds is left for the next command to announce.
 * Resolves to `null` when there is nothing it may look at (disabled, no lock, not
 * installed from `busabase/skills`). Never throws: a failure is an outcome, retried
 * within the hour.
 */
export async function checkBusabaseSkillUpdates(
  env: SkillUpdateEnv = defaultSkillUpdateEnv(),
  options: { force?: boolean } = {},
): Promise<SkillUpdateResult | null> {
  try {
    if (skillUpdateCheckDisabled()) return null;
    const tracked = await trackedSkills(env);
    if (tracked.length === 0) return null;

    const state = await readState(env);
    const now = env.now();
    if (!options.force && !isDue(state, now)) {
      return { checked: false, outcomes: state?.outcomes ?? [] };
    }
    const release = await claimRun(env);
    if (!release) return { checked: false, outcomes: state?.outcomes ?? [] };

    try {
      const outcomes = await forEachTracked(env, tracked, async (skill, latest) => {
        const plan = await planOne(env, skill, latest);
        return isPlan(plan) ? availability(plan) : plan;
      });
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
 * `busabase-cli skill update`: bring every installed copy of the tracked skills up to
 * date now. Unedited copies are replaced; edited ones only with `force`, which the
 * user asks for knowing it drops their edits. Runs even when the daily check is off —
 * someone asked for it. Resolves to `null` when no skill is tracked.
 */
export async function updateBusabaseSkills(
  env: SkillUpdateEnv = defaultSkillUpdateEnv(),
  options: { force?: boolean; waitMs?: number } = {},
): Promise<SkillUpdateResult | null> {
  const tracked = await trackedSkills(env);
  if (tracked.length === 0) return null;

  const release = await claimRun(env, options.waitMs ?? UPDATE_CLAIM_WAIT_MS);
  if (!release) {
    return {
      checked: false,
      outcomes: tracked.map((s) => ({
        name: s.name,
        status: "failed" as const,
        reason: "another busabase-cli process is checking for skill updates; try again in a minute",
      })),
    };
  }
  try {
    const state = await readState(env);
    const now = env.now();
    const outcomes = await forEachTracked(env, tracked, async (skill, latest, commit) => {
      const plan = await planOne(env, skill, latest);
      return isPlan(plan) ? applyPlan(env, plan, commit, now, Boolean(options.force)) : plan;
    });
    const failed = outcomes.some((o) => o.status === "failed");
    // This run is also the day's check; what it did was printed by the command itself.
    await writeState(env, {
      lastCheckedAt: failed ? (state?.lastCheckedAt ?? 0) : now,
      ...(failed ? { failedAt: now } : {}),
      outcomes,
      announced: true,
    });
    return { checked: true, outcomes };
  } finally {
    await release();
  }
}

/**
 * Whether a check is due — the background refresh is only started when one is, so
 * an ordinary command costs two small file reads and no process.
 */
export async function skillUpdateCheckDue(
  env: SkillUpdateEnv = defaultSkillUpdateEnv(),
): Promise<boolean> {
  try {
    if (skillUpdateCheckDisabled()) return false;
    const lock = await readSkillLock(env.lockPath);
    if (!lock || trackedBusabaseSkills(lock).length === 0) return false;
    return isDue(await readState(env), env.now());
  } catch {
    return false;
  }
}

/**
 * Drop what was found pending but has been dealt with since — the lock no longer
 * names the version the check saw installed (`skill update` or `npx skills update`
 * ran in between), so a "new version" notice would be stale.
 */
function stillPending(
  outcomes: SkillUpdateOutcome[],
  lock: SkillLock | null,
): SkillUpdateOutcome[] {
  return outcomes.filter((o) => {
    if (o.status !== "available" && o.status !== "local-edits") return true;
    if (o.from === undefined) return true;
    return lock?.skills?.[o.name]?.skillFolderHash === o.from;
  });
}

/**
 * The notices from the last background check that nobody has seen yet, marked seen
 * as they are taken. Two commands finishing at the same moment may both print
 * them; that is harmless, and a lock for it would not be.
 */
export async function takeSkillUpdateNotices(
  env: SkillUpdateEnv = defaultSkillUpdateEnv(),
  audience: NoticeAudience = noticeAudience(),
): Promise<string[]> {
  try {
    if (skillUpdateCheckDisabled()) return [];
    const state = await readState(env);
    if (!state || state.announced !== false) return [];
    await writeState(env, { ...state, announced: true });
    const outcomes = stillPending(state.outcomes, await readSkillLock(env.lockPath));
    return formatSkillUpdateNotices({ checked: true, outcomes }, audience);
  } catch {
    return [];
  }
}

/**
 * What the reader of stderr needs to know after a check — one line per fact, none
 * when quiet. Nothing has changed on disk, and replacing the skill an agent follows
 * is the user's decision: an agent is told to ask once and run the command only on
 * a yes; a person at a terminal gets the command itself. An edited copy is worse
 * still to replace (the edits are lost), so for it an agent only tells the user.
 */
export function formatSkillUpdateNotices(
  result: SkillUpdateResult | null,
  audience: NoticeAudience = noticeAudience(),
): string[] {
  if (!result?.checked) return [];
  const notices: string[] = [];
  const available = result.outcomes.filter((o) => o.status === "available" && o.paths.length > 0);
  if (available.length > 0) {
    const several = available.length > 1;
    const names = available.map((o) => o.name).join(" and ");
    const command = skillUpdateCommand();
    notices.push(
      `A new version of the ${names} agent skill${several ? "s is" : " is"} available from github.com/${BUSABASE_SKILLS_REPO}; nothing has been changed. ` +
        (audience === "agent"
          ? `Ask the user once, in plain words, whether to update ${several ? "them" : "it"} now. If they agree, run \`${command}\` yourself; if they decline, do not ask again this session. A running agent keeps the copy it loaded; the update applies from its next session.`
          : `Run \`${command}\` to update.`),
    );
  }
  for (const o of result.outcomes) {
    const editedPaths =
      o.status === "local-edits" ? [o.path] : o.status === "available" ? o.keptEdited : [];
    for (const path of editedPaths) {
      const command = skillUpdateCommand({ force: true });
      notices.push(
        `A new version of the ${o.name} agent skill is available, but the copy at ${path} has local edits, so it is left as it is. ` +
          (audience === "agent"
            ? `Tell the user in plain words; only if they would rather have the latest version and drop those edits, run \`${command}\` for them.`
            : `To replace it with the latest version (dropping those edits): ${command}`),
      );
    }
  }
  return notices;
}

/** One line per skill for `skill update`'s text output. */
export function describeSkillUpdateOutcome(outcome: SkillUpdateOutcome): string {
  const short = (hash: string) => hash.slice(0, 7);
  switch (outcome.status) {
    case "updated": {
      const lines = [
        outcome.paths.length > 0
          ? `Updated ${outcome.name} (${short(outcome.from)} → ${short(outcome.to)}) at:\n${outcome.paths.map((p) => `  ${p}`).join("\n")}`
          : `${outcome.name} was already current on disk; recorded ${short(outcome.to)} in the npx skills lock.`,
      ];
      for (const path of outcome.keptEdited) {
        lines.push(
          `Left ${path} as it is: it has local edits. \`${skillUpdateCommand({ force: true })}\` replaces it, dropping them.`,
        );
      }
      lines.push(
        "A running agent keeps the copy it loaded; the update applies from its next session.",
      );
      return lines.join("\n");
    }
    case "local-edits":
      return `Did not update ${outcome.name}: ${outcome.path} has local edits. \`${skillUpdateCommand({ force: true })}\` replaces it, dropping them.`;
    case "up-to-date":
      return `${outcome.name} is already up to date.`;
    case "available":
      return `${outcome.name} has a newer version: run \`${skillUpdateCommand()}\`.`;
    case "skipped":
      return `Skipped ${outcome.name}: ${outcome.reason}.`;
    case "failed":
      return `Could not update ${outcome.name}: ${outcome.reason}. Nothing was changed for it.`;
  }
}

export interface SkillUpdateStatus {
  state: "ok" | "warn" | "n-a";
  detail: string;
  fix?: string;
}

/** `doctor`'s view: what is tracked and what the last check found. Local reads only, no network. */
export async function describeSkillUpdates(
  env: SkillUpdateEnv = defaultSkillUpdateEnv(),
): Promise<SkillUpdateStatus> {
  if (skillUpdateCheckDisabled()) {
    return {
      state: "n-a",
      detail: `daily check off (BUSABASE_NO_UPDATE_CHECK, BUSABASE_NO_SKILL_UPDATE or CI); \`${skillUpdateCommand()}\` still updates on request`,
    };
  }
  const lock = await readSkillLock(env.lockPath);
  const tracked = lock ? trackedBusabaseSkills(lock) : [];
  if (tracked.length === 0) {
    return {
      state: "n-a",
      detail: `not tracked — only skills installed with \`npx skills add ${BUSABASE_SKILLS_REPO} -g\` are checked for updates`,
    };
  }
  const state = await readState(env);
  const names = tracked.map((s) => s.name).join(", ");
  if (!state) return { state: "ok", detail: `${names} — tracked; not checked yet` };
  const when = new Date(state.lastCheckedAt || state.failedAt || 0).toISOString();
  const outcomes = stillPending(state.outcomes, lock);
  const available = outcomes.find((o) => o.status === "available" && o.paths.length > 0);
  if (available) {
    return {
      state: "warn",
      detail: `a newer version of ${available.name} is available (checked ${when}); nothing is updated until you ask`,
      fix: skillUpdateCommand(),
    };
  }
  const edited = outcomes.find(
    (o) =>
      o.status === "local-edits" ||
      ((o.status === "available" || o.status === "updated") && o.keptEdited.length > 0),
  );
  if (edited) {
    return {
      state: "warn",
      detail: `${edited.name} has a newer version, but a copy has local edits and is left as it is (checked ${when})`,
      fix: skillUpdateCommand({ force: true }),
    };
  }
  const failure = outcomes.find((o) => o.status === "failed");
  if (failure) {
    return {
      state: "warn",
      detail: `last check failed (${failure.reason}); retried within the hour`,
      fix: skillUpdateCommand(),
    };
  }
  return {
    state: "ok",
    detail: `${names} — up to date with ${BUSABASE_SKILLS_REPO} (last checked ${when})`,
  };
}
