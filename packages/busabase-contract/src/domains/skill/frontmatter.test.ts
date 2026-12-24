import { describe, expect, it } from "vitest";
import {
  parseSkillIntegrations,
  SKILL_INTEGRATIONS_MAX,
  SkillFrontmatterSchema,
} from "./frontmatter";

describe("parseSkillIntegrations", () => {
  it("reads a space-separated string, the Agent Skills metadata shape", () => {
    expect(parseSkillIntegrations({ integrations: "linear notion" })).toEqual(["linear", "notion"]);
  });

  it("accepts commas, mixed separators, case and duplicates", () => {
    expect(parseSkillIntegrations({ integrations: " Linear,notion ,  GitHub linear " })).toEqual([
      "linear",
      "notion",
      "github",
    ]);
  });

  it("accepts a YAML list of strings, because people write one", () => {
    expect(parseSkillIntegrations({ integrations: ["linear", "qq-mail, notion", 7] })).toEqual([
      "linear",
      "qq-mail",
      "notion",
    ]);
  });

  it("skips names that cannot be a provider or a slug", () => {
    expect(
      parseSkillIntegrations({ integrations: "linear <script> ../etc -dash snake_case my-server" }),
    ).toEqual(["linear", "my-server"]);
  });

  it("caps the list instead of failing", () => {
    const many = Array.from({ length: 30 }, (_, index) => `tool-${index}`).join(" ");
    expect(parseSkillIntegrations({ integrations: many })).toHaveLength(SKILL_INTEGRATIONS_MAX);
  });

  // The negative side: none of these may declare anything, and none may throw.
  it.each([
    ["no metadata", undefined],
    ["null metadata", null],
    ["metadata that is a string", "linear"],
    ["metadata that is a list", ["linear"]],
    ["no integrations key", { category: "reports" }],
    ["a number", { integrations: 42 }],
    ["a boolean", { integrations: true }],
    ["an object", { integrations: { linear: true } }],
    ["an empty string", { integrations: "   " }],
    ["only separators", { integrations: " , ,, " }],
  ])("declares nothing for %s", (_label, metadata) => {
    expect(parseSkillIntegrations(metadata)).toEqual([]);
  });

  it("never fails the frontmatter that carries a malformed value", () => {
    // A typo in `integrations` must not cost the skill its name and description,
    // which discovery ranks on.
    const parsed = SkillFrontmatterSchema.safeParse({
      name: "weekly-report",
      description: "Pull Linear progress into the weekly report",
      metadata: { integrations: { not: "a string" } },
    });
    expect(parsed.success).toBe(true);
  });
});
