import { describe, expect, it } from "vitest";
import {
  buildNodeSkillUrl,
  type NodeSkillTarget,
  parseNodeSkillUrl,
  workspacePagePath,
} from "./node-skill-url";
import { buildWorkspaceGuideMarkdown } from "./workspace-guide";

const SPACE = "orgItALYE8bUNkvC4zz";
const parse = (address: string) => {
  const url = new URL(address, "https://busabase.com");
  return parseNodeSkillUrl(url.pathname, url.searchParams);
};
const doc = (target: NodeSkillTarget, mode: "cloud" | "local" = "cloud", space = SPACE) => {
  const parsed = parse(buildNodeSkillUrl("https://busabase.com", space, target));
  if (!parsed) throw new Error("not an agent address");
  return buildWorkspaceGuideMarkdown({ site: "https://busabase.com/", mode, target: parsed });
};

describe("node agent address", () => {
  const targets: [string, NodeSkillTarget][] = [
    ["a node", { nodeType: "doc", nodeId: "nod_1" }],
    ["a record", { nodeType: "base", nodeId: "nod_1", recordId: "rec_1" }],
    ["a field", { nodeType: "base", nodeId: "nod_1", fieldSlug: "负责人" }],
    ["a cell", { nodeType: "base", nodeId: "nod_1", recordId: "rec_1", fieldSlug: "owner" }],
    ["create in a folder", { nodeType: "folder", nodeId: "nod_1", create: true }],
    ["create at the root", { create: true }],
  ];

  it.each(targets)("round-trips %s", (_, target) => {
    const address = buildNodeSkillUrl("https://busabase.com", SPACE, target);
    expect(parse(address)).toMatchObject({ space: SPACE, ...target });
  });

  it("is the page address plus .skill", () => {
    const target = { nodeType: "base", nodeId: "nod_1", recordId: "rec_1" };
    const page = `/dashboard/${SPACE}/base/nod_1/rec_1`;
    expect(buildNodeSkillUrl("https://busabase.com", SPACE, target)).toBe(
      `https://busabase.com${page}.skill`,
    );
    const parsed = parse(`${page}.skill`);
    expect(parsed && workspacePagePath(parsed)).toBe(page);
  });

  it.each([
    `/dashboard/${SPACE}/base/nod_1`,
    `/dashboard/${SPACE}/nonsense/nod_1.skill`,
    `/dashboard/${SPACE}/doc/nod_1/rec_1.skill`,
    `/dashboard/${SPACE}/base/nod_1/rec_1/extra.skill`,
    // Printed into shell commands an agent runs.
    `/dashboard/${SPACE}/base/nod_1;rm%20-rf.skill`,
    `/dashboard/${SPACE}/base/$(id).skill`,
    `/dashboard/a\`b/base/nod_1.skill`,
    "/t/gbrain.skill",
  ])("is not %s", (path) => {
    expect(parse(path)).toBeNull();
  });

  it("drops a field that is not a slug", () => {
    expect(
      parse(`/dashboard/${SPACE}/base/nod_1.skill?field=${encodeURIComponent("a` b")}`),
    ).not.toHaveProperty("fieldSlug");
  });
});

describe("node guide", () => {
  it("does not ask again after a copied prompt, which already carries the request", () => {
    expect(doc({ nodeType: "base", nodeId: "nod_1" })).not.toContain("Ask before you set");
  });

  it("carries what the copied prompt no longer does", () => {
    const text = doc({ nodeType: "base", nodeId: "nod_1" });
    expect(text).toContain(
      `nodes get --node-id nod_1 --type base --output json --space-id ${SPACE}`,
    );
    expect(text).toContain(`https://busabase.com/SETUP_SKILL.md?space=${SPACE}`);
    expect(text).toContain("Do not choose a merge policy");
    expect(text).toContain("Do not approve a change that is already waiting");
    expect(text).toContain("Reply in the language of the user's message");
    expect(text).not.toMatch(/undefined|\n{4}/);
  });

  it("fences a narrowed target", () => {
    expect(doc({ nodeType: "base", nodeId: "n", recordId: "rec_1" })).toContain(
      "Work on record `rec_1` only. Do not change other records.",
    );
    expect(doc({ nodeType: "base", nodeId: "n", fieldSlug: "owner" })).toContain(
      "Work on field `owner` only. Do not change other fields.",
    );
    expect(doc({ nodeType: "base", nodeId: "n", recordId: "rec_1", fieldSlug: "owner" })).toContain(
      "Work on field `owner` of record `rec_1` only.",
    );
  });

  it("offers the install command on a skill only", () => {
    expect(doc({ nodeType: "skill", nodeId: "nod_s" })).toContain(
      `skill link --node-id nod_s --space-id ${SPACE}`,
    );
    expect(doc({ nodeType: "doc", nodeId: "nod_s" })).not.toContain("skill link");
  });

  it("names no space on Desktop", () => {
    const text = doc({ nodeType: "doc", nodeId: "nod_1" }, "local", "local");
    expect(text).not.toContain("--space-id");
    expect(text).not.toContain("SETUP_SKILL.md?space");
  });

  it("explains a hand-typed web name, which commands do not accept", () => {
    expect(doc({ nodeType: "doc", nodeId: "n" }, "cloud", "nanfeng")).toContain("space list");
    expect(doc({ nodeType: "doc", nodeId: "n" })).not.toContain("space list");
  });
});
