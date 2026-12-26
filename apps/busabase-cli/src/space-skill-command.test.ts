import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./run";
import { readSpaceSkillMarker } from "./space-skill";

/**
 * `skill space`, `space overview` and the legacy-index cleanup, driven through the real
 * CLI entry point against a stubbed server. The pure rules live in space-skill.test.ts
 * and space-index.test.ts; this file holds the wiring.
 */

const exists = async (path: string) =>
  readFile(path, "utf8").then(
    () => true,
    () => false,
  );

const originalFetch = global.fetch;
let home: string;
let cwd: string;
let originalHome: string | undefined;

const SPACE = { id: "spc_1", name: "南风 AI 大脑", slug: "nanfeng" };
const OTHER = { id: "spc_2", name: "Side Project", slug: "side" };
const SKILL = { name: "nanfeng", displayName: "南风 skill", description: "门店与库存。" };

const summary = (id: string, type: string, name: string) => ({
  id,
  parentId: null,
  type,
  slug: id,
  name,
  description: "",
  metadata: {},
  position: 0,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  baseId: null,
  children: [],
});

const NODES = [summary("nod_crm", "base", "门店日报"), summary("nod_wr", "skill", "weekly-report")];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Seen {
  method: string;
  path: string;
  space: string | null;
}

interface StubOptions {
  skill?: typeof SKILL | null;
  skillRouteMissing?: boolean;
  nameRefused?: string;
  instructions?: string;
}

const stubServer = (options: StubOptions = {}): Seen[] => {
  const seen: Seen[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const spaceHeader = request.headers.get("x-busabase-space");
    seen.push({ method: request.method, path: url.pathname + url.search, space: spaceHeader });
    const targeted = spaceHeader === OTHER.id ? OTHER : SPACE;
    if (url.pathname === "/api/v1/auth") {
      return json({ user: { id: "usr_1" }, space: targeted, spaces: [SPACE, OTHER] });
    }
    if (url.pathname === "/api/v1/space-skill") {
      if (options.skillRouteMissing) return json({ message: "not found" }, 404);
      const skill =
        targeted.id === SPACE.id ? (options.skill === undefined ? SKILL : options.skill) : null;
      return json({ spaceId: targeted.id, skill, updatedAt: "2026-12-17T00:00:00.000Z" });
    }
    if (url.pathname === "/api/v1/space-skill/name-new-space") {
      if (options.nameRefused) return json({ code: "CONFLICT", error: options.nameRefused }, 409);
      const body = (await request.json()) as { name: string; displayName: string };
      options.skill = { ...body, description: "" };
      return json({ spaceId: targeted.id, spaceName: body.displayName, skillName: body.name });
    }
    if (url.pathname === "/api/v1/nodes" && request.method === "GET") return json(NODES);
    if (url.pathname === "/api/v1/space-instructions") {
      return json({
        spaceId: targeted.id,
        body: options.instructions ?? "",
        version: 1,
        updatedAt: null,
      });
    }
    if (request.method === "POST") return json(summary("nod_new", "base", "Leads"));
    return json({ message: `unexpected ${request.method} ${url.pathname}` }, 404);
  }) as typeof fetch;
  return seen;
};

const skillPath = (dir: string, name = "nanfeng") => join(dir, name, "SKILL.md");
const claudeSkills = () => join(home, ".claude", "skills");

const base = ["--base-url", "http://localhost:15419"];

let stdout: string[];
let stderr: string[];

beforeEach(async () => {
  originalHome = process.env.HOME;
  home = await mkdtemp(join(tmpdir(), "busabase-space-skill-home-"));
  cwd = await mkdtemp(join(tmpdir(), "busabase-space-skill-cwd-"));
  process.env.HOME = home;
  for (const key of [
    "BUSABASE_API_KEY",
    "BUSABASE_BASE_URL",
    "BUSABASE_SPACE_ID",
    "WORKBUDDY_CONFIG_DIR",
    "CODEBUDDY_CONFIG_DIR",
  ]) {
    vi.stubEnv(key, undefined);
  }
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  stdout = [];
  stderr = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    stdout.push(args.join(" "));
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    stderr.push(args.join(" "));
  });
});

afterEach(async () => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.env.HOME = originalHome;
  await rm(home, { force: true, recursive: true });
  await rm(cwd, { force: true, recursive: true });
});

describe("skill space", () => {
  it("installs the admin's skill as a pointer — no table names in it", async () => {
    stubServer();
    expect(await runCli([...base, "skill", "space"])).toBe(0);
    const doc = await readFile(skillPath(claudeSkills()), "utf8");
    expect(doc).toContain("name: nanfeng");
    expect(doc).toContain("space overview --space-id spc_1");
    expect(doc).not.toContain("门店日报");
    expect(readSpaceSkillMarker(doc)).toEqual({ spaceId: "spc_1", name: "nanfeng" });
    expect(stdout.join("\n")).toContain('Installed "南风 skill" (/nanfeng)');
  });

  it("installs into WorkBuddy too when WorkBuddy is on this machine", async () => {
    await mkdir(join(home, ".workbuddy"), { recursive: true });
    await mkdir(join(claudeSkills(), "busabase"), { recursive: true });
    await writeFile(join(claudeSkills(), "busabase", "SKILL.md"), "---\nname: busabase\n---\n");
    stubServer();
    expect(await runCli([...base, "--output", "json", "skill", "space"])).toBe(0);
    expect(await exists(skillPath(join(home, ".workbuddy", "skills")))).toBe(true);
    expect(await exists(skillPath(claudeSkills()))).toBe(true);
    const report = JSON.parse(stdout.join("\n"));
    expect(report.skill).toEqual(SKILL);
    expect(report.results).toHaveLength(2);
  });

  it("installs into CodeBuddy, following CODEBUDDY_CONFIG_DIR when it is set", async () => {
    await mkdir(join(home, ".codebuddy"), { recursive: true });
    stubServer();
    expect(await runCli([...base, "skill", "space"])).toBe(0);
    expect(await exists(skillPath(join(home, ".codebuddy", "skills")))).toBe(true);

    const moved = join(home, "cb-config");
    await mkdir(moved, { recursive: true });
    vi.stubEnv("CODEBUDDY_CONFIG_DIR", moved);
    stubServer();
    expect(await runCli([...base, "skill", "space"])).toBe(0);
    expect(await exists(skillPath(join(moved, "skills")))).toBe(true);
  });

  it("installs nothing for a space without a skill, and removes the one installed earlier", async () => {
    stubServer();
    expect(await runCli([...base, "skill", "space"])).toBe(0);
    expect(await exists(skillPath(claudeSkills()))).toBe(true);

    stubServer({ skill: null });
    expect(await runCli([...base, "skill", "space"])).toBe(0);
    expect(await exists(skillPath(claudeSkills()))).toBe(false);
    expect(stdout.join("\n")).toContain("has no space skill");
  });

  it("names a new space and installs its skill in one go", async () => {
    const seen = stubServer({ skill: null });
    const flags = ["--set-name", "qingshan", "--set-display-name", "青山茶铺"];
    expect(await runCli([...base, "skill", "space", "--space", "spc_1", ...flags])).toBe(0);
    expect(seen.find((call) => call.path.endsWith("/name-new-space"))).toMatchObject({
      method: "POST",
      space: "spc_1",
    });
    const doc = await readFile(skillPath(claudeSkills(), "qingshan"), "utf8");
    expect(doc).toContain("| Space | 青山茶铺 (`spc_1`) |");
    expect(doc).toContain('says \\"青山茶铺\\", or asks');
    expect(stdout.join("\n")).toContain("(/qingshan)");
  });

  it("installs nothing when the server refuses the name, and says why", async () => {
    stubServer({ skill: null, nameRefused: "This space is no longer new." });
    const flags = ["--set-name", "qingshan", "--set-display-name", "青山茶铺"];
    expect(await runCli([...base, "skill", "space", ...flags])).not.toBe(0);
    expect(stderr.join("\n")).toContain("no longer new");
    expect(await exists(skillPath(claudeSkills(), "qingshan"))).toBe(false);
  });

  it("wants both names together, before it calls anything", async () => {
    const seen = stubServer();
    expect(await runCli([...base, "skill", "space", "--set-name", "qingshan"])).not.toBe(0);
    expect(seen).toEqual([]);
  });

  it("treats a server without the route (open-source / Desktop) as no skill", async () => {
    stubServer({ skillRouteMissing: true });
    expect(await runCli([...base, "--output", "json", "skill", "space"])).toBe(0);
    expect(JSON.parse(stdout.join("\n"))).toMatchObject({ skill: null, installed: [] });
  });

  it("targets another of the account's spaces with --space", async () => {
    const seen = stubServer();
    expect(await runCli([...base, "--output", "json", "skill", "space", "--space", "side"])).toBe(
      0,
    );
    expect(JSON.parse(stdout.join("\n"))).toMatchObject({ space: { id: "spc_2" }, skill: null });
    expect(seen.find((req) => req.path === "/api/v1/space-skill")?.space).toBe("spc_2");
  });

  it("never overwrites a hand-written skill of the same name without --force", async () => {
    await mkdir(join(claudeSkills(), "nanfeng"), { recursive: true });
    await writeFile(skillPath(claudeSkills()), "my own nanfeng");
    stubServer();
    expect(await runCli([...base, "skill", "space"])).not.toBe(0);
    expect(await readFile(skillPath(claudeSkills()), "utf8")).toBe("my own nanfeng");
    expect(await runCli([...base, "skill", "space", "--force"])).toBe(0);
    expect(await readFile(skillPath(claudeSkills()), "utf8")).toContain("busabase-space-skill");
  });

  it("--remove deletes this space's skill", async () => {
    stubServer();
    await runCli([...base, "skill", "space"]);
    expect(await runCli([...base, "skill", "space", "--remove"])).toBe(0);
    expect(await exists(skillPath(claudeSkills()))).toBe(false);
  });
});

describe("space overview", () => {
  it("prints the rules and what is here, read live", async () => {
    const seen = stubServer({ instructions: "回复用简体中文。" });
    expect(await runCli([...base, "space", "overview"])).toBe(0);
    const out = stdout.join("\n");
    expect(out).toContain("回复用简体中文。");
    expect(out).toContain("门店日报");
    expect(out).toContain("weekly-report");
    expect(seen.some((req) => req.path.startsWith("/api/v1/nodes"))).toBe(true);
  });

  it("reports JSON with --output json", async () => {
    stubServer();
    expect(await runCli([...base, "--output", "json", "space", "overview"])).toBe(0);
    const report = JSON.parse(stdout.join("\n"));
    expect(report.space).toEqual(SPACE);
    expect(report.nodes.map((node: { id: string }) => node.id)).toEqual(["nod_crm", "nod_wr"]);
  });
});

describe("the retired automatic index", () => {
  const legacy = (spaceId: string) =>
    `---\nname: busabase-space-vika-team\ndescription: x\n---\n\n# Vika Team\n\n<!-- busabase-space-index fingerprint=${"a".repeat(64)} space=${spaceId} -->\n`;

  it("is removed on any run, only where the CLI wrote it; a hand-written one stays", async () => {
    vi.stubEnv("BUSABASE_NO_LEGACY_SKILL_CLEANUP", undefined);
    const generated = skillPath(claudeSkills(), "busabase-space-vika-team");
    const handWritten = skillPath(claudeSkills(), "busabase-space-mine");
    const inProject = skillPath(join(cwd, ".claude", "skills"), "busabase-space-vika-team");
    for (const [path, content] of [
      [generated, legacy("spc_1")],
      [handWritten, "---\nname: busabase-space-mine\n---\nmine"],
      [inProject, legacy("spc_1")],
    ] as const) {
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, content);
    }
    expect(await runCli(["--help"]).catch(() => 0)).toBeDefined();
    expect(await exists(generated)).toBe(false);
    expect(await exists(handWritten)).toBe(true);
    expect(await exists(inProject)).toBe(true);
    expect(stderr.join("\n")).toContain("older busabase-cli generated");

    // A project folder is cleaned only when asked.
    expect(
      await runCli(["skill", "space", "--forget", "--dir", join(cwd, ".claude", "skills")]),
    ).toBe(0);
    expect(await exists(inProject)).toBe(false);
  });

  it("is not written any more after login-style and structure-changing commands", async () => {
    const seen = stubServer();
    expect(
      await runCli([
        ...base,
        "--output",
        "json",
        "nodes",
        "create",
        "--type",
        "base",
        "--slug",
        "leads",
        "--name",
        "Leads",
      ]),
    ).toBe(0);
    expect(await exists(join(home, ".claude", "skills"))).toBe(false);
    expect(seen.map((req) => req.path)).not.toContain("/api/v1/space-skill");
    expect(
      seen.filter((req) => req.method === "GET" && req.path.startsWith("/api/v1/nodes")),
    ).toEqual([]);
  });
});
