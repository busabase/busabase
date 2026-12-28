import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import * as tar from "tar-stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HELP, runCli } from "./run";
import {
  checkBusabaseSkillUpdates,
  describeSkillUpdates,
  formatSkillUpdateNotices,
  gitBlobSha,
  type SkillUpdateEnv,
  skillUpdateCheckDue,
  takeSkillUpdateNotices,
  updateBusabaseSkills,
} from "./skill-auto-update";

/**
 * Real directories and a real lock file in a temp HOME; only GitHub is faked —
 * by a tiny in-memory repo answering the same four URL shapes the updater uses,
 * with real git blob ids so the download verification is exercised for real.
 */

const OLD_TREE = "1".repeat(40);
const NEW_TREE = "2".repeat(40);
const APP_TREE = "3".repeat(40);
const OLD_COMMIT = "a".repeat(40);
const NEW_COMMIT = "b".repeat(40);

type Files = Record<string, string>;

const OLD_FILES: Files = {
  "SKILL.md": "---\nname: busabase\n---\n\nold manual\n",
  LICENSE: "MIT\n",
  "references/cli-cookbook.md": "old cookbook\n",
};
const NEW_FILES: Files = {
  "SKILL.md": "---\nname: busabase\n---\n\nnew manual\n",
  LICENSE: "MIT\n",
  "references/cli-cookbook.md": "new cookbook\n",
  "references/links.md": "a new reference\n",
};
const APP_FILES: Files = { "SKILL.md": "---\nname: busabase-app-creator\n---\n" };

let home: string;
let originalCI: string | undefined;
let originalNoCheck: string | undefined;
let originalNoSkill: string | undefined;

interface FakeGithub {
  commit: string;
  trees: Record<string, Files>;
  /** Folder name → tree sha at `commit`. */
  folders: Record<string, string>;
  calls: string[];
  /** Serve this body instead of the real file for a raw path ending in the key. */
  corrupt?: Record<string, string>;
  down?: boolean;
  /** raw.githubusercontent.com unreachable (as on networks that poison its DNS). */
  rawDown?: boolean;
  /** Raw paths that fail once with a network error, then succeed. */
  flakyOnce?: Set<string>;
  /** The published tree marks every file executable. */
  executable?: boolean;
  /** codeload.github.com answers 500. */
  tarballDown?: boolean;
}

/** A codeload-shaped tarball: everything under `skills-<sha>/`, one folder per skill. */
async function tarball(gh: FakeGithub): Promise<Buffer> {
  const pack = tar.pack();
  const chunks: Buffer[] = [];
  pack.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise((r) => pack.on("end", r));
  const root = `skills-${gh.commit}`;
  pack.entry({ name: `${root}/`, type: "directory" });
  pack.entry({ name: `${root}/README.md` }, "not a skill\n");
  for (const [folder, sha] of Object.entries(gh.folders)) {
    for (const [rel, content] of Object.entries(gh.trees[sha] ?? {})) {
      pack.entry({ name: `${root}/skills/${folder}/${rel}` }, content);
    }
  }
  pack.finalize();
  await done;
  return gzipSync(Buffer.concat(chunks));
}

const treeBody = (files: Files, mode = "100644") => ({
  sha: "x",
  truncated: false,
  tree: [
    ...new Set(
      Object.keys(files).flatMap((p) => {
        const parts = p.split("/");
        return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
      }),
    ),
  ]
    .map((p) => ({ path: p, mode: "040000", type: "tree", sha: "f".repeat(40) }))
    .concat(
      Object.entries(files).map(([p, content]) => ({
        path: p,
        mode,
        type: "blob",
        sha: gitBlobSha(Buffer.from(content)),
      })),
    ),
});

function makeFetch(gh: FakeGithub): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    gh.calls.push(url);
    if (gh.down) throw new TypeError("fetch failed");
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url === "https://api.github.com/repos/busabase/skills/commits/HEAD") {
      return new Response(gh.commit, { status: 200 });
    }
    if (url === `https://api.github.com/repos/busabase/skills/contents/skills?ref=${gh.commit}`) {
      return json(Object.entries(gh.folders).map(([name, sha]) => ({ name, type: "dir", sha })));
    }
    const tree = /\/git\/trees\/([0-9a-f]{40})\?recursive=1$/.exec(url);
    if (tree) {
      const files = gh.trees[tree[1]];
      return files
        ? json(treeBody(files, gh.executable ? "100755" : undefined))
        : new Response("{}", { status: 404 });
    }
    if (url === `https://codeload.github.com/busabase/skills/tar.gz/${gh.commit}`) {
      return gh.tarballDown
        ? new Response("", { status: 500 })
        : new Response(new Uint8Array(await tarball(gh)), { status: 200 });
    }
    if (gh.rawDown && url.startsWith("https://raw.githubusercontent.com/")) {
      throw new TypeError("fetch failed");
    }
    const raw = new RegExp(
      `^https://raw\\.githubusercontent\\.com/busabase/skills/${gh.commit}/skills/([^/]+)/(.+)$`,
    ).exec(url);
    if (raw) {
      const rel = raw[2].split("/").map(decodeURIComponent).join("/");
      if (gh.flakyOnce?.delete(rel)) throw new TypeError("fetch failed");
      const corrupt = gh.corrupt?.[rel];
      if (corrupt !== undefined) return new Response(corrupt, { status: 200 });
      const sha = gh.folders[raw[1]];
      const content = sha ? gh.trees[sha]?.[rel] : undefined;
      return content === undefined
        ? new Response("", { status: 404 })
        : new Response(content, { status: 200 });
    }
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
}

let clock = Date.parse("2026-12-21T00:00:00Z");

function env(gh: FakeGithub): SkillUpdateEnv {
  return {
    lockPath: path.join(home, ".agents", ".skill-lock.json"),
    skillDirs: [
      path.join(home, ".agents", "skills"),
      path.join(home, ".claude", "skills"),
      path.join(home, ".codex", "skills"),
    ],
    stateDir: path.join(home, ".cache", "busabase"),
    fetch: makeFetch(gh),
    now: () => clock,
  };
}

async function writeTree(dir: string, files: Files) {
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), content);
  }
}

async function readTree(dir: string): Promise<Files> {
  const out: Files = {};
  const walk = async (abs: string, rel: string) => {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(abs, e.name), r);
      else out[r] = await readFile(path.join(abs, e.name), "utf8");
    }
  };
  await walk(dir, "");
  return out;
}

const lockEntry = (folder: string, hash: string, extra: Record<string, unknown> = {}) => ({
  commit: OLD_COMMIT,
  installedAt: "2026-09-26T14:12:01.342Z",
  skillFolderHash: hash,
  skillPath: `skills/${folder}/SKILL.md`,
  source: "busabase/skills",
  sourceType: "github",
  sourceUrl: "https://github.com/busabase/skills.git",
  updatedAt: "2026-12-14T03:24:46.960Z",
  ...extra,
});

async function writeLock(skills: Record<string, unknown>) {
  const lock = { dismissed: { findSkillsPrompt: true }, skills, version: 3 };
  await mkdir(path.join(home, ".agents"), { recursive: true });
  await writeFile(
    path.join(home, ".agents", ".skill-lock.json"),
    `${JSON.stringify(lock, null, 2)}\n`,
  );
}

const readLock = async () =>
  JSON.parse(await readFile(path.join(home, ".agents", ".skill-lock.json"), "utf8"));

/** The common install: an older busabase + a current app-creator, Claude Code symlinked in. */
async function installOldBusabase() {
  await writeTree(path.join(home, ".agents", "skills", "busabase"), OLD_FILES);
  await writeTree(path.join(home, ".agents", "skills", "busabase-app-creator"), APP_FILES);
  await mkdir(path.join(home, ".claude", "skills"), { recursive: true });
  await symlink("../../.agents/skills/busabase", path.join(home, ".claude", "skills", "busabase"));
  await writeLock({
    busabase: lockEntry("busabase", OLD_TREE),
    "busabase-app-creator": lockEntry("busabase-app-creator", APP_TREE),
  });
}

const newRelease = (): FakeGithub => ({
  commit: NEW_COMMIT,
  trees: { [OLD_TREE]: OLD_FILES, [NEW_TREE]: NEW_FILES, [APP_TREE]: APP_FILES },
  folders: { busabase: NEW_TREE, "busabase-app-creator": APP_TREE, "busabase-ops": "4".repeat(40) },
  calls: [],
});

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "busabase-skill-update-"));
  clock = Date.parse("2026-12-21T00:00:00Z");
  originalCI = process.env.CI;
  originalNoCheck = process.env.BUSABASE_NO_UPDATE_CHECK;
  originalNoSkill = process.env.BUSABASE_NO_SKILL_UPDATE;
  // CI runners set CI=true, which (rightly) turns the feature off; these tests are about the feature.
  delete process.env.CI;
  delete process.env.BUSABASE_NO_UPDATE_CHECK;
  delete process.env.BUSABASE_NO_SKILL_UPDATE;
});

afterEach(async () => {
  for (const [key, value] of [
    ["CI", originalCI],
    ["BUSABASE_NO_UPDATE_CHECK", originalNoCheck],
    ["BUSABASE_NO_SKILL_UPDATE", originalNoSkill],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(home, { recursive: true, force: true });
});

/** Every file under `dir` plus the lock bytes — what "nothing was written" is checked against. */
const snapshot = async () => ({
  agents: await readTree(path.join(home, ".agents", "skills")),
  lock: await readFile(path.join(home, ".agents", ".skill-lock.json"), "utf8"),
  listing: (await readdir(path.join(home, ".agents", "skills"))).sort(),
});

const downloadedAnything = (gh: FakeGithub) =>
  gh.calls.some(
    (u) =>
      u.startsWith("https://raw.githubusercontent.com") ||
      u.startsWith("https://codeload.github.com"),
  );

describe("checkBusabaseSkillUpdates — the daily background check only looks", () => {
  it("reports a newer version and writes nothing: not the copies, not the lock", async () => {
    await installOldBusabase();
    const before = await snapshot();
    const gh = newRelease();

    const result = await checkBusabaseSkillUpdates(env(gh));

    expect(result?.checked).toBe(true);
    expect(result?.outcomes).toEqual([
      {
        name: "busabase",
        status: "available",
        from: OLD_TREE,
        to: NEW_TREE,
        paths: [path.join(home, ".agents", "skills", "busabase")],
        keptEdited: [],
      },
      { name: "busabase-app-creator", status: "up-to-date", version: APP_TREE },
    ]);
    expect(await snapshot()).toEqual(before);
    expect(downloadedAnything(gh)).toBe(false);
  });

  it("reports local edits without downloading or touching anything", async () => {
    await installOldBusabase();
    const edited = path.join(home, ".agents", "skills", "busabase", "SKILL.md");
    await writeFile(edited, `${OLD_FILES["SKILL.md"]}\nmy own team rule\n`);
    const before = await snapshot();
    const gh = newRelease();

    const result = await checkBusabaseSkillUpdates(env(gh));

    expect(result?.outcomes[0]).toEqual({
      name: "busabase",
      status: "local-edits",
      path: path.join(home, ".agents", "skills", "busabase"),
      from: OLD_TREE,
      to: NEW_TREE,
    });
    expect(await snapshot()).toEqual(before);
    expect(downloadedAnything(gh)).toBe(false);
  });

  it("costs two small API calls and nothing else when everything is current", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.folders.busabase = OLD_TREE;

    const result = await checkBusabaseSkillUpdates(env(gh));

    expect(result?.outcomes.map((o) => o.status)).toEqual(["up-to-date", "up-to-date"]);
    expect(gh.calls).toEqual([
      "https://api.github.com/repos/busabase/skills/commits/HEAD",
      `https://api.github.com/repos/busabase/skills/contents/skills?ref=${NEW_COMMIT}`,
    ]);
    expect(formatSkillUpdateNotices(result, "agent")).toEqual([]);
  });

  it("goes to GitHub at most once a day", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.folders.busabase = OLD_TREE;
    await checkBusabaseSkillUpdates(env(gh));
    const after = gh.calls.length;

    clock += 23 * 60 * 60 * 1000;
    const again = await checkBusabaseSkillUpdates(env(gh));
    expect(again?.checked).toBe(false);
    expect(formatSkillUpdateNotices(again, "agent")).toEqual([]);
    expect(gh.calls.length).toBe(after);

    clock += 2 * 60 * 60 * 1000;
    expect((await checkBusabaseSkillUpdates(env(gh)))?.checked).toBe(true);
    expect(gh.calls.length).toBeGreaterThan(after);
  });

  it("after a network failure, retries within the hour instead of the day — and not on every run", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.down = true;

    const failed = await checkBusabaseSkillUpdates(env(gh));
    expect(failed?.outcomes.map((o) => o.status)).toEqual(["failed", "failed"]);
    expect(formatSkillUpdateNotices(failed, "agent")).toEqual([]);

    const calls = gh.calls.length;
    clock += 10 * 60 * 1000;
    expect((await checkBusabaseSkillUpdates(env(gh)))?.checked).toBe(false);
    expect(gh.calls.length).toBe(calls);

    gh.down = false;
    clock += 60 * 60 * 1000;
    const retried = await checkBusabaseSkillUpdates(env(gh));
    expect(retried?.outcomes[0]?.status).toBe("available");
  });

  it("only looks at busabase/skills installs on the default branch", async () => {
    await installOldBusabase();
    await writeLock({
      busabase: lockEntry("busabase", OLD_TREE, { ref: "v1" }),
      "busabase-app-creator": lockEntry("busabase-app-creator", APP_TREE, {
        source: "someone/fork",
      }),
      "other-skill": lockEntry("other-skill", OLD_TREE),
    });
    const gh = newRelease();

    expect(await checkBusabaseSkillUpdates(env(gh))).toBeNull();
    expect(gh.calls).toEqual([]);
  });

  it("is off with BUSABASE_NO_SKILL_UPDATE, BUSABASE_NO_UPDATE_CHECK or CI=true", async () => {
    await installOldBusabase();
    const gh = newRelease();
    for (const [key, value] of [
      ["BUSABASE_NO_SKILL_UPDATE", "1"],
      ["BUSABASE_NO_UPDATE_CHECK", "1"],
      ["CI", "true"],
    ] as const) {
      process.env[key] = value;
      expect(await checkBusabaseSkillUpdates(env(gh))).toBeNull();
      expect(await skillUpdateCheckDue(env(gh))).toBe(false);
      delete process.env[key];
    }
    expect(gh.calls).toEqual([]);
  });

  it("lets only one of several concurrent CLI processes go to GitHub", async () => {
    await installOldBusabase();
    const gh = newRelease();

    const results = await Promise.all([
      checkBusabaseSkillUpdates(env(gh)),
      checkBusabaseSkillUpdates(env(gh)),
      checkBusabaseSkillUpdates(env(gh)),
    ]);

    expect(results.filter((r) => r?.checked)).toHaveLength(1);
    expect(gh.calls.filter((u) => u.endsWith("/commits/HEAD"))).toHaveLength(1);
    // The run slot is released afterwards.
    await expect(
      stat(path.join(home, ".cache", "busabase", "skill-update.lock")),
    ).rejects.toThrow();
  });
});

describe("updateBusabaseSkills — `busabase-cli skill update`", () => {
  it("replaces an unedited older copy and records it in the lock", async () => {
    await installOldBusabase();
    const gh = newRelease();

    const result = await updateBusabaseSkills(env(gh));

    expect(result?.checked).toBe(true);
    expect(result?.outcomes).toEqual([
      {
        name: "busabase",
        status: "updated",
        from: OLD_TREE,
        to: NEW_TREE,
        paths: [path.join(home, ".agents", "skills", "busabase")],
        keptEdited: [],
      },
      { name: "busabase-app-creator", status: "up-to-date", version: APP_TREE },
    ]);
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(NEW_FILES);
    // Claude Code's symlink still resolves, now to the new copy.
    expect(
      await readFile(path.join(home, ".claude", "skills", "busabase", "SKILL.md"), "utf8"),
    ).toBe(NEW_FILES["SKILL.md"]);
    expect((await lstat(path.join(home, ".claude", "skills", "busabase"))).isSymbolicLink()).toBe(
      true,
    );

    const lock = await readLock();
    expect(lock.skills.busabase).toEqual({
      ...lockEntry("busabase", NEW_TREE),
      commit: NEW_COMMIT,
      updatedAt: new Date(clock).toISOString(),
    });
    expect(lock.skills["busabase-app-creator"]).toEqual(
      lockEntry("busabase-app-creator", APP_TREE),
    );
    expect(lock.dismissed).toEqual({ findSkillsPrompt: true });
    // Written the way `npx skills` writes it: keys sorted, 2-space indent, trailing newline.
    const raw = await readFile(path.join(home, ".agents", ".skill-lock.json"), "utf8");
    expect(raw.endsWith("}\n")).toBe(true);
    expect(raw.indexOf('"dismissed"')).toBeLessThan(raw.indexOf('"skills"'));
    expect(raw.indexOf('"skills"')).toBeLessThan(raw.indexOf('"version"'));

    // Nothing staged or retired is left beside the skill.
    expect((await readdir(path.join(home, ".agents", "skills"))).sort()).toEqual([
      "busabase",
      "busabase-app-creator",
    ]);
    // It counts as the day's check, and leaves nothing for the next command to announce.
    expect(await skillUpdateCheckDue(env(gh))).toBe(false);
    expect(await takeSkillUpdateNotices(env(gh), "agent")).toEqual([]);
  });

  it("never overwrites a copy with local edits — leaves files and lock alone", async () => {
    await installOldBusabase();
    const edited = path.join(home, ".agents", "skills", "busabase", "SKILL.md");
    await writeFile(edited, `${OLD_FILES["SKILL.md"]}\nmy own team rule\n`);
    const gh = newRelease();

    const result = await updateBusabaseSkills(env(gh));

    expect(result?.outcomes[0]).toEqual({
      name: "busabase",
      status: "local-edits",
      path: path.join(home, ".agents", "skills", "busabase"),
      from: OLD_TREE,
      to: NEW_TREE,
    });
    expect(await readFile(edited, "utf8")).toContain("my own team rule");
    expect((await readLock()).skills.busabase.skillFolderHash).toBe(OLD_TREE);
    expect(downloadedAnything(gh)).toBe(false);
  });

  it("replaces an edited copy only when forced — the user asked to drop the edits", async () => {
    await installOldBusabase();
    const edited = path.join(home, ".agents", "skills", "busabase", "SKILL.md");
    await writeFile(edited, `${OLD_FILES["SKILL.md"]}\nmy own team rule\n`);

    const result = await updateBusabaseSkills(env(newRelease()), { force: true });

    expect(result?.outcomes[0]).toEqual(
      expect.objectContaining({
        status: "updated",
        paths: [path.join(home, ".agents", "skills", "busabase")],
        keptEdited: [],
      }),
    );
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(NEW_FILES);
    expect((await readLock()).skills.busabase.skillFolderHash).toBe(NEW_TREE);
  });

  it("treats an added file as an edit too", async () => {
    await installOldBusabase();
    await writeFile(path.join(home, ".agents", "skills", "busabase", "references", "mine.md"), "x");

    const result = await updateBusabaseSkills(env(newRelease()));

    expect(result?.outcomes[0]?.status).toBe("local-edits");
  });

  it("still updates a copy whose user deleted a file (nothing there to preserve)", async () => {
    await installOldBusabase();
    await rm(path.join(home, ".agents", "skills", "busabase", "LICENSE"));

    const result = await updateBusabaseSkills(env(newRelease()));

    expect(result?.outcomes[0]?.status).toBe("updated");
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(NEW_FILES);
  });

  it("goes to GitHub whenever asked, ignoring the daily throttle", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.folders.busabase = OLD_TREE;
    await checkBusabaseSkillUpdates(env(gh));
    gh.folders.busabase = NEW_TREE;

    // Checked a minute ago; the user asks anyway.
    clock += 60 * 1000;
    const result = await updateBusabaseSkills(env(gh));

    expect(result?.outcomes[0]?.status).toBe("updated");
  });

  it("works with the daily check turned off — running it is the request", async () => {
    await installOldBusabase();
    process.env.BUSABASE_NO_SKILL_UPDATE = "1";

    const result = await updateBusabaseSkills(env(newRelease()));

    expect(result?.outcomes[0]?.status).toBe("updated");
  });

  it("retries a file whose download failed once", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.flakyOnce = new Set(["SKILL.md"]);

    const result = await updateBusabaseSkills(env(gh));

    expect(result?.outcomes[0]?.status).toBe("updated");
    expect(gh.calls.some((u) => u.startsWith("https://codeload.github.com"))).toBe(false);
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(NEW_FILES);
  });

  it("falls back to one tarball of the commit when raw.githubusercontent.com is unreachable", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.rawDown = true;

    const result = await updateBusabaseSkills(env(gh));

    expect(result?.outcomes[0]?.status).toBe("updated");
    expect(gh.calls).toContain(`https://codeload.github.com/busabase/skills/tar.gz/${NEW_COMMIT}`);
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(NEW_FILES);
  });

  it("never makes a downloaded file executable, whatever the published tree says", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.executable = true;

    expect((await updateBusabaseSkills(env(gh)))?.outcomes[0]?.status).toBe("updated");

    const dir = path.join(home, ".agents", "skills", "busabase");
    expect(await readTree(dir)).toEqual(NEW_FILES);
    for (const file of Object.keys(NEW_FILES)) {
      expect((await lstat(path.join(dir, file))).mode & 0o111).toBe(0);
    }
  });

  it("keeps the old copy intact when a downloaded file does not match the published version", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.corrupt = { "references/links.md": "tampered\n" };
    gh.tarballDown = true;

    const result = await updateBusabaseSkills(env(gh));

    expect(result?.outcomes[0]).toEqual(
      expect.objectContaining({ name: "busabase", status: "failed" }),
    );
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(OLD_FILES);
    expect((await readLock()).skills.busabase.skillFolderHash).toBe(OLD_TREE);
    expect((await readdir(path.join(home, ".agents", "skills"))).sort()).toEqual([
      "busabase",
      "busabase-app-creator",
    ]);
  });

  it("refuses a tarball whose files do not match the published version", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.rawDown = true;
    // The tarball is built from `trees`, so tampering with the new tree's content (but not
    // the blob ids the API reported a moment earlier) is a tarball that lies.
    const realTree = gh.trees[NEW_TREE];
    const fetchImpl = makeFetch(gh);
    const lyingEnv = {
      ...env(gh),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).startsWith("https://codeload.github.com/")) {
          gh.trees[NEW_TREE] = { ...realTree, "SKILL.md": "evil\n" };
          try {
            return await fetchImpl(input, init);
          } finally {
            gh.trees[NEW_TREE] = realTree;
          }
        }
        return fetchImpl(input, init);
      }) as typeof fetch,
    };

    const result = await updateBusabaseSkills(lyingEnv);

    expect(result?.outcomes[0]).toEqual(expect.objectContaining({ status: "failed" }));
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(OLD_FILES);
  });

  it("updates a copy that lives only in Claude Code's own directory (a Claude-Code-only install)", async () => {
    // `npx skills add … -g --agent claude-code` copies straight into ~/.claude/skills
    // and creates no ~/.agents/skills copy at all.
    await writeTree(path.join(home, ".claude", "skills", "busabase"), OLD_FILES);
    await writeLock({ busabase: lockEntry("busabase", OLD_TREE) });

    const result = await updateBusabaseSkills(env(newRelease()));

    expect(result?.outcomes[0]).toEqual(
      expect.objectContaining({
        status: "updated",
        paths: [path.join(home, ".claude", "skills", "busabase")],
        keptEdited: [],
      }),
    );
    expect(await readTree(path.join(home, ".claude", "skills", "busabase"))).toEqual(NEW_FILES);
  });

  it("updates every real copy it finds and keeps an edited one as it is", async () => {
    await installOldBusabase();
    // Codex got a real copy (an install made with --copy).
    await writeTree(path.join(home, ".codex", "skills", "busabase"), OLD_FILES);
    // Claude Code's entry is replaced by a hand-edited copy.
    await rm(path.join(home, ".claude", "skills", "busabase"));
    await writeTree(path.join(home, ".claude", "skills", "busabase"), {
      ...OLD_FILES,
      "SKILL.md": "mine\n",
    });

    const result = await updateBusabaseSkills(env(newRelease()));

    expect(result?.outcomes[0]).toEqual(
      expect.objectContaining({
        status: "updated",
        paths: [
          path.join(home, ".agents", "skills", "busabase"),
          path.join(home, ".codex", "skills", "busabase"),
        ],
        keptEdited: [path.join(home, ".claude", "skills", "busabase")],
      }),
    );
    expect(await readTree(path.join(home, ".codex", "skills", "busabase"))).toEqual(NEW_FILES);
    expect((await readTree(path.join(home, ".claude", "skills", "busabase")))["SKILL.md"]).toBe(
      "mine\n",
    );
  });

  it("repairs the lock without downloading when an earlier run already swapped the files in", async () => {
    await installOldBusabase();
    await rm(path.join(home, ".agents", "skills", "busabase"), { recursive: true });
    await writeTree(path.join(home, ".agents", "skills", "busabase"), NEW_FILES);
    const gh = newRelease();

    // The daily check does not repair it (it writes nothing) and has nothing to announce…
    const checked = await checkBusabaseSkillUpdates(env(gh));
    expect(checked?.outcomes[0]).toEqual(
      expect.objectContaining({ status: "available", paths: [] }),
    );
    expect(formatSkillUpdateNotices(checked, "agent")).toEqual([]);
    expect((await readLock()).skills.busabase.skillFolderHash).toBe(OLD_TREE);

    // …`skill update` does.
    const result = await updateBusabaseSkills(env(gh));
    expect(result?.outcomes[0]).toEqual(expect.objectContaining({ status: "updated", paths: [] }));
    expect(downloadedAnything(gh)).toBe(false);
    expect((await readLock()).skills.busabase.skillFolderHash).toBe(NEW_TREE);
  });

  it("only manages busabase/skills installs on the default branch", async () => {
    await installOldBusabase();
    await writeLock({
      busabase: lockEntry("busabase", OLD_TREE, { ref: "v1" }),
      "busabase-app-creator": lockEntry("busabase-app-creator", APP_TREE, {
        source: "someone/fork",
      }),
      "other-skill": lockEntry("other-skill", OLD_TREE),
    });
    const gh = newRelease();

    expect(await updateBusabaseSkills(env(gh))).toBeNull();
    expect(gh.calls).toEqual([]);
  });

  it("does nothing without an `npx skills` lock, or with a lock format it does not know", async () => {
    await writeTree(path.join(home, ".agents", "skills", "busabase"), OLD_FILES);
    const gh = newRelease();
    expect(await updateBusabaseSkills(env(gh))).toBeNull();

    await mkdir(path.join(home, ".agents"), { recursive: true });
    await writeFile(
      path.join(home, ".agents", ".skill-lock.json"),
      JSON.stringify({ version: 4, skills: { busabase: lockEntry("busabase", OLD_TREE) } }),
    );
    expect(await updateBusabaseSkills(env(gh))).toBeNull();
    expect(gh.calls).toEqual([]);
  });

  it("leaves a canonical copy that is a symlink (someone pointed it at their own checkout)", async () => {
    await writeLock({ busabase: lockEntry("busabase", OLD_TREE) });
    const checkout = path.join(home, "checkout", "busabase");
    await writeTree(checkout, OLD_FILES);
    await mkdir(path.join(home, ".agents", "skills"), { recursive: true });
    await symlink(checkout, path.join(home, ".agents", "skills", "busabase"));

    const result = await updateBusabaseSkills(env(newRelease()));

    expect(result?.outcomes[0]?.status).toBe("skipped");
    expect(await readTree(checkout)).toEqual(OLD_FILES);
  });

  it("waits for a background check holding the run slot, then updates", async () => {
    await installOldBusabase();
    const slot = path.join(home, ".cache", "busabase", "skill-update.lock");
    await mkdir(path.dirname(slot), { recursive: true });
    await writeFile(slot, "");
    const freed = setTimeout(() => void rm(slot, { force: true }), 300);
    try {
      const result = await updateBusabaseSkills(env(newRelease()), { waitMs: 5000 });
      expect(result?.outcomes[0]?.status).toBe("updated");
    } finally {
      clearTimeout(freed);
    }
  });

  it("says so, and changes nothing, when the run slot stays taken", async () => {
    await installOldBusabase();
    const slot = path.join(home, ".cache", "busabase", "skill-update.lock");
    await mkdir(path.dirname(slot), { recursive: true });
    await writeFile(slot, "");
    const gh = newRelease();

    const result = await updateBusabaseSkills(env(gh), { waitMs: 300 });

    expect(result?.outcomes[0]).toEqual(
      expect.objectContaining({
        status: "failed",
        reason: expect.stringContaining("another busabase-cli process"),
      }),
    );
    expect(gh.calls).toEqual([]);
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(OLD_FILES);
  });
});

describe("sharing the lock file with `npx skills`", () => {
  const mutexPath = () => path.join(home, ".agents", ".skill-lock.json.lock");

  it("waits while a running `npx skills` holds its mutex, without touching it, then records the update", async () => {
    await installOldBusabase();
    // `npx skills` 1.12 writes its owner token into the mutex while it holds it.
    await writeFile(mutexPath(), "4242:abcdef");
    const seenWhileHeld: Array<string | null> = [];
    const watcher = setTimeout(async () => {
      seenWhileHeld.push(await readFile(mutexPath(), "utf8").catch(() => null));
      await rm(mutexPath(), { force: true });
    }, 400);
    try {
      const result = await updateBusabaseSkills(env(newRelease()));
      expect(result?.outcomes[0]).toEqual(expect.objectContaining({ status: "updated" }));
    } finally {
      clearTimeout(watcher);
    }

    // Still the other process's mutex, untouched, until it let go.
    expect(seenWhileHeld).toEqual(["4242:abcdef"]);
    expect((await readLock()).skills.busabase.skillFolderHash).toBe(NEW_TREE);
    expect((await readdir(path.join(home, ".agents"))).sort()).toEqual([
      ".skill-lock.json",
      "skills",
    ]);
  });

  it("breaks a mutex left behind by a crashed `npx skills` (older than 5s) and cleans up after itself", async () => {
    await installOldBusabase();
    await writeFile(mutexPath(), "4242:crashed");
    const minuteAgo = new Date(Date.now() - 60_000);
    await utimes(mutexPath(), minuteAgo, minuteAgo);

    const result = await updateBusabaseSkills(env(newRelease()));

    expect(result?.outcomes[0]).toEqual(expect.objectContaining({ status: "updated" }));
    expect((await readLock()).skills.busabase.skillFolderHash).toBe(NEW_TREE);
    // Neither the mutex nor its `.recover` guard is left behind.
    expect((await readdir(path.join(home, ".agents"))).sort()).toEqual([
      ".skill-lock.json",
      "skills",
    ]);
  });
});

describe("handing what the background check found to the next command", () => {
  it("is due when tracked and unchecked, and not again until tomorrow", async () => {
    await installOldBusabase();
    const gh = newRelease();
    expect(await skillUpdateCheckDue(env(gh))).toBe(true);
    await checkBusabaseSkillUpdates(env(gh));
    expect(await skillUpdateCheckDue(env(gh))).toBe(false);
    clock += 25 * 60 * 60 * 1000;
    expect(await skillUpdateCheckDue(env(gh))).toBe(true);
  });

  it("is never due for an install it does not manage", async () => {
    await writeTree(path.join(home, ".agents", "skills", "busabase"), OLD_FILES);
    expect(await skillUpdateCheckDue(env(newRelease()))).toBe(false);
  });

  it("asks an agent at most once a day — and again the next day if the user said no", async () => {
    await installOldBusabase();
    const gh = newRelease();
    await checkBusabaseSkillUpdates(env(gh));

    expect(await takeSkillUpdateNotices(env(gh), "agent")).toEqual([
      expect.stringContaining("Ask the user once, in plain words, whether to update it now."),
    ]);
    // Every later command that day: silent, and the daily check does not run again.
    expect(await takeSkillUpdateNotices(env(gh), "agent")).toEqual([]);
    clock += 23 * 60 * 60 * 1000;
    expect((await checkBusabaseSkillUpdates(env(gh)))?.checked).toBe(false);
    expect(await takeSkillUpdateNotices(env(gh), "agent")).toEqual([]);

    // The next day's check finds it still pending and asks once more.
    clock += 2 * 60 * 60 * 1000;
    expect((await checkBusabaseSkillUpdates(env(gh)))?.checked).toBe(true);
    expect(await takeSkillUpdateNotices(env(gh), "agent")).toHaveLength(1);
    expect(await takeSkillUpdateNotices(env(gh), "agent")).toEqual([]);
  });

  it("drops a notice the user already acted on (`npx skills update` ran in between)", async () => {
    await installOldBusabase();
    const gh = newRelease();
    await checkBusabaseSkillUpdates(env(gh));
    await writeLock({
      busabase: lockEntry("busabase", NEW_TREE),
      "busabase-app-creator": lockEntry("busabase-app-creator", APP_TREE),
    });

    expect(await takeSkillUpdateNotices(env(gh), "agent")).toEqual([]);
  });

  it("prints nothing when the daily check is off", async () => {
    await installOldBusabase();
    const gh = newRelease();
    await checkBusabaseSkillUpdates(env(gh));
    process.env.BUSABASE_NO_SKILL_UPDATE = "1";

    expect(await takeSkillUpdateNotices(env(gh), "agent")).toEqual([]);
  });
});

describe("who the notices are written for", () => {
  const available = (...names: string[]) => ({
    checked: true,
    outcomes: names.map((name) => ({
      name,
      status: "available" as const,
      from: OLD_TREE,
      to: NEW_TREE,
      paths: [`/h/.agents/skills/${name}`],
      keptEdited: [],
    })),
  });
  const kept = {
    checked: true,
    outcomes: [
      { name: "busabase", status: "local-edits" as const, path: "/h/.claude/skills/busabase" },
    ],
  };

  it("asks an agent to put one yes/no question to the user, and to run the update only on a yes", () => {
    expect(formatSkillUpdateNotices(available("busabase"), "agent")).toEqual([
      "A new version of the busabase agent skill is available from github.com/busabase/skills; nothing has been changed. " +
        "Ask the user once, in plain words, whether to update it now. If they agree, run `busabase-cli skill update` yourself; " +
        "if they decline, do not ask again this session. A running agent keeps the copy it loaded; the update applies from its next session.",
    ]);
  });

  it("gives a person at a terminal the command", () => {
    const [line] = formatSkillUpdateNotices(available("busabase"), "person");
    expect(line).toBe(
      "A new version of the busabase agent skill is available from github.com/busabase/skills; nothing has been changed. Run `busabase-cli skill update` to update.",
    );
  });

  it("asks once about both skills", () => {
    const lines = formatSkillUpdateNotices(available("busabase", "busabase-app-creator"), "agent");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      "A new version of the busabase and busabase-app-creator agent skills is available",
    );
    expect(lines[0]).toContain("whether to update them now");
  });

  it("tells an agent about an edited copy, and to replace it only if the user wants to drop the edits", () => {
    const [line] = formatSkillUpdateNotices(kept, "agent");
    expect(line).toContain(
      "the copy at /h/.claude/skills/busabase has local edits, so it is left as it is.",
    );
    expect(line).toContain(
      "Tell the user in plain words; only if they would rather have the latest version and drop those edits, run `busabase-cli skill update --force` for them.",
    );
  });

  it("gives a person the command for an edited copy, saying what it drops", () => {
    const [line] = formatSkillUpdateNotices(kept, "person");
    expect(line).toContain(
      "To replace it with the latest version (dropping those edits): busabase-cli skill update --force",
    );
    expect(line).not.toContain("Tell the user");
  });

  it("never claims anything was updated", () => {
    for (const audience of ["agent", "person"] as const) {
      for (const line of [
        ...formatSkillUpdateNotices(available("busabase"), audience),
        ...formatSkillUpdateNotices(kept, audience),
      ]) {
        expect(line).not.toMatch(/\bUpdated\b|was updated|were updated/);
      }
    }
  });
});

describe("describeSkillUpdates", () => {
  it("explains why an install is not tracked", async () => {
    const status = await describeSkillUpdates(env(newRelease()));
    expect(status.state).toBe("n-a");
    expect(status.detail).toContain("npx skills add busabase/skills -g");
  });

  it("reports a newer version with the command that applies it", async () => {
    await installOldBusabase();
    await checkBusabaseSkillUpdates(env(newRelease()));

    const status = await describeSkillUpdates(env(newRelease()));
    expect(status).toEqual(
      expect.objectContaining({ state: "warn", fix: "busabase-cli skill update" }),
    );
    expect(status.detail).toContain("nothing is updated until you ask");
  });

  it("reports local edits with the command that replaces them", async () => {
    await installOldBusabase();
    await writeFile(path.join(home, ".agents", "skills", "busabase", "SKILL.md"), "edited\n");
    await checkBusabaseSkillUpdates(env(newRelease()));

    const status = await describeSkillUpdates(env(newRelease()));
    expect(status).toEqual(
      expect.objectContaining({ state: "warn", fix: "busabase-cli skill update --force" }),
    );
  });

  it("reports a tracked, current install as ok", async () => {
    await installOldBusabase();
    await updateBusabaseSkills(env(newRelease()));

    const status = await describeSkillUpdates(env(newRelease()));
    expect(status.state).toBe("ok");
    expect(status.detail).toContain("up to date with busabase/skills");
  });

  it("says the check is off — and that `skill update` still works", async () => {
    await installOldBusabase();
    process.env.BUSABASE_NO_SKILL_UPDATE = "1";

    const status = await describeSkillUpdates(env(newRelease()));
    expect(status.state).toBe("n-a");
    expect(status.detail).toContain("`busabase-cli skill update` still updates on request");
  });
});

describe("`busabase-cli skill update`, through the real entry point", () => {
  let stdout: string[];
  let stderr: string[];

  beforeEach(() => {
    // The command resolves every path from HOME, exactly as a user's run would.
    vi.stubEnv("HOME", home);
    for (const key of [
      "XDG_STATE_HOME",
      "XDG_CONFIG_HOME",
      "CLAUDE_CONFIG_DIR",
      "VIBE_HOME",
      "HERMES_HOME",
      "GROK_HOME",
      "AUTOHAND_HOME",
      "REASONIX_HOME",
      "BUSABASE_UPDATE_CACHE_DIR",
      "BUSABASE_API_KEY",
      "BUSABASE_BASE_URL",
      "BUSABASE_SPACE_ID",
    ]) {
      vi.stubEnv(key, undefined);
    }
    stdout = [];
    stderr = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      stdout.push(args.join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      stderr.push(args.join(" "));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  const github = (gh: FakeGithub) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(makeFetch(gh));

  it("is listed in --help", () => {
    expect(HELP).toMatch(/^ {2}skill update\b.*Update the Busabase skills/m);
  });

  it("updates the installed skill and says where", async () => {
    await installOldBusabase();
    github(newRelease());

    expect(await runCli(["skill", "update"])).toBe(0);

    expect(stdout.join("\n")).toContain(
      `Updated busabase (1111111 → 2222222) at:\n  ${path.join(home, ".agents", "skills", "busabase")}`,
    );
    expect(stdout.join("\n")).toContain("busabase-app-creator is already up to date.");
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(NEW_FILES);
    expect((await readLock()).skills.busabase.skillFolderHash).toBe(NEW_TREE);
  });

  it("leaves an edited copy without --force and replaces it with --force", async () => {
    await installOldBusabase();
    const edited = path.join(home, ".agents", "skills", "busabase", "SKILL.md");
    await writeFile(edited, "my own manual\n");
    github(newRelease());

    expect(await runCli(["skill", "update"])).toBe(0);
    expect(stdout.join("\n")).toContain(
      `Did not update busabase: ${path.join(home, ".agents", "skills", "busabase")} has local edits. \`busabase-cli skill update --force\` replaces it, dropping them.`,
    );
    expect(await readFile(edited, "utf8")).toBe("my own manual\n");

    stdout = [];
    expect(await runCli(["skill", "update", "--force"])).toBe(0);
    expect(stdout.join("\n")).toContain("Updated busabase");
    expect(await readFile(edited, "utf8")).toBe(NEW_FILES["SKILL.md"]);
  });

  it("prints the outcomes as JSON with --output json", async () => {
    await installOldBusabase();
    github(newRelease());

    expect(await runCli(["--output", "json", "skill", "update"])).toBe(0);

    expect(JSON.parse(stdout.join("\n")).outcomes.map((o: { status: string }) => o.status)).toEqual(
      ["updated", "up-to-date"],
    );
  });

  it("exits non-zero when GitHub cannot be reached, having changed nothing", async () => {
    await installOldBusabase();
    const gh = newRelease();
    gh.down = true;
    github(gh);

    expect(await runCli(["skill", "update"])).toBe(1);
    expect(stdout.join("\n")).toContain("Could not update busabase: fetch failed.");
    expect(await readTree(path.join(home, ".agents", "skills", "busabase"))).toEqual(OLD_FILES);
  });

  it("says there is nothing to update when no skill came from `npx skills add busabase/skills`", async () => {
    const fetchSpy = github(newRelease());

    expect(await runCli(["skill", "update"])).toBe(4);
    expect(stderr.join("\n")).toContain("nothing to update");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
