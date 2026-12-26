import { describe, expect, it } from "vitest";
import { buildSkillMarkdown } from "../src/skill-doc";
import { MIN_BUSABASE_SKILL_VERSION, renderInstallOrUpdateSkills } from "../src/skill-version";

describe("the skill version a server's guides ask for", () => {
  it("leaves a new enough copy alone and never reinstalls over an old one", () => {
    const rule = renderInstallOrUpdateSkills();
    expect(rule).toContain(`**${MIN_BUSABASE_SKILL_VERSION}**`);
    expect(rule).toContain("Same or newer: leave it.");
    expect(rule).toContain("npx --yes busabase-cli@latest skill update");
    expect(rule).toContain("Do not reinstall");
    expect(rule).not.toContain("--force");
    expect(rule.match(/npx skills add/g)).toHaveLength(1);
  });

  it.each(["cloud", "local"] as const)("is in the %s setup guide", (mode) => {
    const doc = buildSkillMarkdown(
      mode === "cloud" ? "https://busabase.com" : "http://localhost:15419",
      { mode, stage: "bootstrap", editionConfirmed: true },
    );
    expect(doc).toContain(renderInstallOrUpdateSkills());
  });
});
