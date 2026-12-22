import { describe, expect, it } from "vitest";
import { fmt } from "../../../i18n/fmt";
import {
  buildTemplateCatalogAgentPrompt,
  buildTemplateCatalogInstallCommand,
  templateCatalogJsonUrl,
} from "./catalog-agent-prompt";

const source = { repo: "busabase/templates", ref: "main" };

describe("template catalog agent prompt", () => {
  it("points the agent at the catalog the gallery was built from", () => {
    expect(templateCatalogJsonUrl(source)).toBe(
      "https://raw.githubusercontent.com/busabase/templates/main/templates.json",
    );
  });

  it("prints the same two install commands as the per-template prompt, with placeholders", () => {
    expect(buildTemplateCatalogInstallCommand(source)).toBe(
      [
        "npx --yes busabase-cli@latest install https://github.com/busabase/templates/tree/main/<subdir> --skill <name>",
        "npx skills add https://github.com/busabase/templates/tree/main/<subdir>",
      ].join("\n"),
    );
  });

  it("fills every placeholder, including the connection check and target space", () => {
    const prompt = buildTemplateCatalogAgentPrompt({
      ...source,
      template: "Catalog {catalogUrl}\nBefore, {connectionCheck}\n{command}",
      connectionCheck: "connect to the space{targetSpace}: {setupUrl}",
      setupUrl: "https://busabase.com/SETUP-SKILL.md",
      targetSpaceId: "org_x",
      fmt,
    });
    expect(prompt).not.toMatch(/\{[a-zA-Z]+\}/);
    expect(prompt).toContain("templates.json");
    expect(prompt).toContain("(org_x)");
    expect(prompt).toContain("https://busabase.com/SETUP-SKILL.md");
  });
});
