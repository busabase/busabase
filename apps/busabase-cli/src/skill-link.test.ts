import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import { runCli } from "./run";
import { buildSkillLinkDoc, readSkillLink, resolveSkillIdentity } from "./skill-link";

const node = (over: Partial<Record<"id" | "name" | "slug" | "description", string>> = {}) => ({
  id: "nod_wr",
  name: "Weekly Report",
  slug: "weekly-report",
  description: "",
  ...over,
});
const skillMd = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nSECRET STEPS\n`;

const frontmatter = (doc: string) =>
  parseYaml(/^---\n([\s\S]*?)\n---\n/.exec(doc)?.[1] ?? "") as Record<string, unknown>;

describe("resolveSkillIdentity", () => {
  it("uses the hosted name and description", () => {
    expect(
      resolveSkillIdentity({ content: skillMd("weekly-report", "Write it."), node: node() }),
    ).toEqual({ name: "weekly-report", description: "Write it." });
  });

  it("reads folded and quoted descriptions", () => {
    const folded = "---\nname: a-b\ndescription: >-\n  Create a\n  complete app.\n---\n";
    expect(resolveSkillIdentity({ content: folded, node: node({ name: "a-b" }) }).description).toBe(
      "Create a complete app.",
    );
    const quoted = '---\nname: a-b\ndescription: "Say \\"hi\\": now."\n---\n';
    expect(resolveSkillIdentity({ content: quoted, node: node({ name: "a-b" }) }).description).toBe(
      'Say "hi": now.',
    );
  });

  it("still reads a description whose unquoted colon is not legal YAML", () => {
    const content = "---\nname: cms\ndescription: Publish: posts, pages: all.\n---\n";
    expect(resolveSkillIdentity({ content, node: node({ name: "cms" }) })).toEqual({
      name: "cms",
      description: "Publish: posts, pages: all.",
    });
  });

  it("falls back to the slug for a name that is no skill name, and keeps the name findable", () => {
    const { name, description } = resolveSkillIdentity({
      content: skillMd("周报", "写销售周报。"),
      node: node({ name: "周报" }),
    });
    expect(name).toBe("weekly-report");
    expect(description).toBe('写销售周报。 Also called "周报".');
  });

  it("never lets a name choose where the file goes", () => {
    for (const bad of ["../../.ssh/x", "/etc/x", "..", "a/b", "C:\\x", "a".repeat(65)]) {
      const { name } = resolveSkillIdentity({
        content: skillMd(JSON.stringify(bad), "d"),
        node: node(),
      });
      expect(name).toBe("weekly-report");
      expect(() =>
        resolveSkillIdentity({
          content: skillMd(JSON.stringify(bad), "d"),
          node: node({ slug: bad }),
        }),
      ).toThrow(/cannot be used as a local skill name/);
    }
  });

  it("does not let a node stand in for Busabase's own skills", () => {
    const content = skillMd("busabase", "d");
    expect(() => resolveSkillIdentity({ content, node: node({ slug: "busabase" }) })).toThrow(
      /cannot be used/,
    );
  });

  it("strips invisible characters and caps the description", () => {
    const hidden = `Write it.\u{E0041}\u200B ${"x".repeat(2000)}`;
    const { description } = resolveSkillIdentity({
      content: skillMd("weekly-report", hidden),
      node: node(),
    });
    expect(description.startsWith("Write it. x")).toBe(true);
    expect(Array.from(description).length).toBeLessThanOrEqual(1024);
  });

  it("uses the node's description, and refuses a skill with nothing to go by", () => {
    const content = "# no frontmatter\n";
    expect(
      resolveSkillIdentity({ content, node: node({ description: "Sales weekly." }) }).description,
    ).toBe("Sales weekly.");
    expect(() => resolveSkillIdentity({ content, node: node() })).toThrow(/no `description`/);
  });
});

describe("buildSkillLinkDoc", () => {
  const input = {
    name: "weekly-report",
    description: 'Say "hi"\n---\nname: evil',
    nodeId: "nod_wr",
    space: { id: "spc_1", name: "南风 `x`" },
    baseUrl: "https://busabase.com/",
  };
  const doc = buildSkillLinkDoc(input);

  it("keeps any description inside the frontmatter", () => {
    expect(frontmatter(doc)).toEqual({ name: "weekly-report", description: input.description });
  });

  it("names the space in every command and never truncates the read", () => {
    const [read, readFileCommand] = [...doc.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
    for (const command of [read, readFileCommand]) {
      expect(command).toContain("npx --yes busabase-cli@latest");
      expect(command).toContain("--node-id nod_wr --space-id spc_1");
      expect(command).toContain("--output json");
    }
  });

  it("refuses ids that could change the command", () => {
    expect(() => buildSkillLinkDoc({ ...input, nodeId: "x; rm -rf ~" })).toThrow(/not a valid/);
  });

  it("is recognised as ours, and so is the file older versions wrote", () => {
    expect(readSkillLink(doc)).toEqual({ key: "nod_wr", name: "weekly-report" });
    const old =
      '---\nname: crm-visits\ndescription: "d"\n---\n\nThe body of this skill lives in Busabase, in the same folder as the resources it\nworks with\n\n```bash\nnpx --yes busabase-cli@latest skills read-file --node-id nod9 \\\n';
    expect(readSkillLink(old)).toEqual({ key: "nod9", name: "crm-visits" });
    expect(readSkillLink(skillMd("weekly-report", "mine"))).toBeNull();
  });
});

describe("skill link, through the CLI", () => {
  const originalFetch = global.fetch;
  const originalHome = process.env.HOME;
  const SPACE = { id: "spc_1", name: "南风", slug: "nanfeng" };
  let home: string;
  let hosted: { content: string; node: ReturnType<typeof node> };
  let spacesSeen: (string | null)[];
  let out: string[];
  let err: string[];

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "busabase-skill-link-"));
    process.env.HOME = home;
    for (const key of ["WORKBUDDY_CONFIG_DIR", "CODEBUDDY_CONFIG_DIR", "BUSABASE_SPACE_ID"]) {
      vi.stubEnv(key, "");
    }
    hosted = { content: skillMd("weekly-report", "Write it."), node: node() };
    spacesSeen = [];
    out = [];
    err = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m) => void err.push(String(m)));
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === "/api/v1/auth") {
        return json({ user: { id: "usr_1" }, space: SPACE, spaces: [SPACE] });
      }
      spacesSeen.push(request.headers.get("x-busabase-space"));
      if (pathname.includes("/file-trees/")) {
        return json({ path: "SKILL.md", content: hosted.content });
      }
      if (pathname === "/api/v1/nodes/nod_wr") return json({ type: "skill", node: hosted.node });
      return json({ message: `unexpected ${request.method} ${pathname}` }, 404);
    }) as typeof fetch;
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    process.env.HOME = originalHome;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(home, { recursive: true, force: true });
  });

  const link = (...args: string[]) =>
    runCli([
      "skill",
      "link",
      "--node-id",
      "nod_wr",
      "--base-url",
      "http://localhost:15419",
      ...args,
    ]);
  const put = async (path: string, content: string) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  const file = (agent: string, name = "weekly-report") =>
    join(home, agent, "skills", name, "SKILL.md");
  const read = (path: string) => readFile(path, "utf8").catch(() => null);

  it("installs a pointer, without the steps, beside every busabase skill", async () => {
    await put(file(".claude", "busabase"), "x");
    await put(file(".codex", "busabase"), "x");
    expect(await link()).toBe(0);
    for (const agent of [".claude", ".codex"]) {
      const doc = await read(file(agent));
      expect(doc).toContain("--node-id nod_wr --space-id spc_1");
      expect(doc).not.toContain("SECRET STEPS");
    }
    expect(await read(file(".agents"))).toBeNull();
    expect(out.join("\n")).toContain('Installed "Weekly Report" as /weekly-report');
  });

  it("reads the skill in the space it writes down", async () => {
    await link();
    expect(new Set(spacesSeen)).toEqual(new Set([null]));
    spacesSeen = [];
    await link("--space-id", "spc_1");
    expect(new Set(spacesSeen)).toEqual(new Set(["spc_1"]));
  });

  it("follows a rename on the next run, without --force", async () => {
    await link();
    hosted.content = skillMd("sales-weekly", "New words.");
    expect(await link()).toBe(0);
    expect(await read(file(".claude"))).toBeNull();
    expect(await read(file(".claude", "sales-weekly"))).toContain("New words.");
  });

  it("never replaces a skill it did not write, unless forced", async () => {
    await put(file(".claude"), "my own");
    expect(await link()).not.toBe(0);
    expect(await read(file(".claude"))).toBe("my own");
    expect(await link("--force")).toBe(0);
    expect(await read(file(".claude"))).toContain("nod_wr");
  });

  it("does not write through a symlink", async () => {
    const target = join(home, "elsewhere");
    await mkdir(target);
    await mkdir(join(home, ".claude", "skills"), { recursive: true });
    await symlink(target, join(home, ".claude", "skills", "weekly-report"));
    expect(await link("--force")).not.toBe(0);
    expect(await read(join(target, "SKILL.md"))).toBeNull();
  });

  it("removes only this skill's pointer, with no server", async () => {
    await link();
    await put(file(".claude", "mine"), "my own");
    global.fetch = vi.fn(async () => {
      throw new Error("offline");
    }) as typeof fetch;
    expect(await link("--remove")).toBe(0);
    expect(await read(file(".claude"))).toBeNull();
    expect(await read(file(".claude", "mine"))).toBe("my own");
  });
});
