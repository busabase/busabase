import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import { extractZip, parseGithubUrl } from "busabase-package/github";
import { describe, expect, it } from "vitest";
import { createSetupSkillUrl } from "../src/domains/dashboard/components/agent-skill-button";
import {
  buildAgentInstallCommand,
  buildAgentInstallPrompt,
  skillNameForSource,
} from "../src/domains/dashboard/helpers/agent-install-prompt";
import { coreMessagesByLocale } from "../src/i18n/catalog";
import { fmt } from "../src/i18n/fmt";
import { coreMessagesEn } from "../src/i18n/messages";

/**
 * The Agent install tab's whole product is one command line the user pastes into
 * a terminal. It is worth asserting rather than eyeballing: a wrong skill name
 * fails in the user's shell, several minutes and one context switch away from
 * the screen that produced it.
 */
describe("agent install prompt", () => {
  const catalogSource = {
    owner: "busabase",
    repo: "skills",
    ref: "main",
    subdir: "skills/kelly-email",
  };
  const templateSource = {
    owner: "busabase",
    repo: "templates",
    ref: "main",
    subdir: "templates/busa-email",
  };

  it("installs template resources and the local skill from the same main ref", () => {
    const url = "https://github.com/busabase/templates/tree/main/templates/busa-email";
    const expected = `npx --yes busabase-cli@latest install ${url}\nnpx skills add ${url}`;
    expect(buildAgentInstallCommand(templateSource)).toBe(expected);
    expect(buildAgentInstallCommand({ ...templateSource, ref: undefined })).toBe(expected);
    expect(buildAgentInstallCommand({ ...templateSource, subdir: "/templates/busa-email/" })).toBe(
      expected,
    );
  });

  it("scopes the CLI file limit to the selected template before package discovery", async () => {
    const command = buildAgentInstallCommand({ ...templateSource, subdir: "templates/b2b-crm" });
    const [install] = command.split("\n");
    const { subdir } = parseGithubUrl(
      install.replace("npx --yes busabase-cli@latest install ", ""),
    );
    const writer = new ZipWriter(new BlobWriter("application/zip"));
    await writer.add("repo/templates/b2b-crm/busabase.json", new TextReader("crm"));
    await writer.add("repo/templates/other/busabase.json", new TextReader("other"));
    const blob = await writer.close();
    const zip = Buffer.from(await blob.arrayBuffer());

    await expect(extractZip(zip, { maxFiles: 1 })).rejects.toThrow("above the 1-file limit");
    const files = await extractZip(zip, { subdir, maxFiles: 1 });
    expect(files.get("busabase.json")?.toString()).toBe("crm");
  });

  it("preserves non-default template versions with the CLI's GitHub tree URL", () => {
    expect(buildAgentInstallCommand({ ...templateSource, ref: "v1.2.3" })).toBe(
      "npx --yes busabase-cli@latest install https://github.com/busabase/templates/tree/v1.2.3/templates/busa-email\nnpx skills add https://github.com/busabase/templates/tree/v1.2.3/templates/busa-email",
    );
  });

  it("uses a decoded fragment ref for skills when the branch contains a slash", () => {
    expect(
      buildAgentInstallCommand({
        ...templateSource,
        ref: "chore/declare-template-video",
        subdir: "templates/busa-drama",
      }),
    ).toBe(
      "npx --yes busabase-cli@latest install https://github.com/busabase/templates/tree/chore%2Fdeclare-template-video/templates/busa-drama\nnpx skills add busabase/templates/templates/busa-drama#chore%2Fdeclare-template-video",
    );
  });

  it("selects the skill by its directory name inside a skills repository", () => {
    expect(skillNameForSource(catalogSource)).toBe("kelly-email");
    expect(buildAgentInstallCommand(catalogSource)).toBe(
      "npx skills add busabase/skills --skill kelly-email",
    );
  });

  it("omits --skill when the repository root IS the package", () => {
    const source = { owner: "mr-kelly", repo: "kelly-email" };
    expect(skillNameForSource(source)).toBeNull();
    expect(buildAgentInstallCommand(source)).toBe("npx skills add mr-kelly/kelly-email");
  });

  it("never passes the ref as a flag `skills add` may not have", () => {
    // The ref is surfaced as prose next to the box instead — a command that
    // fails to parse is worse than one that installs the default branch.
    expect(buildAgentInstallCommand(catalogSource)).not.toContain("main");
  });

  it("builds a prompt that carries the command and tells the agent not to write", () => {
    const setupUrl = createSetupSkillUrl("https://app.busabase.com", "cloud", true, "space_target");
    const prompt = buildAgentInstallPrompt({
      source: catalogSource,
      packageName: "Kelly Email",
      setupUrl,
      targetSpaceId: "space_target",
      template: coreMessagesEn.install.agentPromptBody,
      connectionCheck: coreMessagesEn.agentPrompts.connectionCheck,
      fmt,
    });
    expect(prompt).toContain("npx skills add busabase/skills --skill kelly-email");
    expect(prompt).toContain("kelly-email");
    expect(prompt).toContain("space_target");
    expect(prompt).toContain(setupUrl);
    expect(prompt).toContain("edition=cloud");
    expect(prompt).toContain("editionConfirmed=1");
    expect(prompt).toContain("space=space_target");
    expect(prompt).toMatch(/do not create, change or delete anything/i);
    expect(prompt).not.toMatch(/\{[a-zA-Z]+\}/);
    expect(prompt).not.toMatch(/api[_ -]?key|access[_ -]?token|secret/i);
  });

  it("falls back to the package name when there is no subdirectory to name", () => {
    const prompt = buildAgentInstallPrompt({
      source: { owner: "acme", repo: "crm-package" },
      packageName: "Acme CRM",
      setupUrl: createSetupSkillUrl("http://localhost:15419", "desktop", true),
      template: coreMessagesEn.install.agentPromptBody,
      connectionCheck: coreMessagesEn.agentPrompts.connectionCheck,
      fmt,
    });
    expect(prompt).toContain("Acme CRM");
  });

  it("keeps Cloud space information out of Desktop setup guidance", () => {
    const setupUrl = createSetupSkillUrl(
      "http://localhost:15419",
      "desktop",
      true,
      "must_not_leak",
    );
    const prompt = buildAgentInstallPrompt({
      source: catalogSource,
      packageName: "Kelly Email",
      setupUrl,
      template: coreMessagesEn.install.agentPromptBody,
      connectionCheck: coreMessagesEn.agentPrompts.connectionCheck,
      fmt,
    });

    expect(prompt).toContain("edition=desktop");
    expect(prompt).toContain("editionConfirmed=1");
    expect(prompt).not.toContain("space=");
    expect(prompt).not.toContain("must_not_leak");
  });

  it("resolves every connection placeholder in every supported locale", () => {
    const setupUrl = createSetupSkillUrl(
      "https://app.busabase.com",
      "cloud",
      true,
      "space_localized",
    );

    for (const messages of Object.values(coreMessagesByLocale)) {
      const prompt = buildAgentInstallPrompt({
        source: catalogSource,
        packageName: "Kelly Email",
        setupUrl,
        targetSpaceId: "space_localized",
        template: messages.install.agentPromptBody,
        connectionCheck: messages.agentPrompts.connectionCheck,
        fmt,
      });

      expect(prompt).toContain(setupUrl);
      expect(prompt).toContain("space_localized");
      expect(prompt).not.toMatch(/\{[a-zA-Z]+\}/);
      expect(prompt).not.toMatch(/api[_ -]?key|access[_ -]?token|secret/i);

      const templatePrompt = buildAgentInstallPrompt({
        source: templateSource,
        packageName: "Busa Email",
        setupUrl,
        targetSpaceId: "space_localized",
        template: messages.install.agentTemplatePromptBody,
        connectionCheck: messages.agentPrompts.connectionCheck,
        fmt,
      });
      expect(templatePrompt).toContain(buildAgentInstallCommand(templateSource));
      expect(templatePrompt).toContain(setupUrl);
      expect(templatePrompt).toContain("space_localized");
      expect(templatePrompt).toContain("SKILL.md");
      expect(templatePrompt).not.toMatch(/\{[a-zA-Z]+\}/);
      expect(templatePrompt).not.toMatch(/do not create, change or delete anything/i);
    }
  });

  it("asks the agent to read its local skill, reuse resources and distinguish partial failure", () => {
    const prompt = buildAgentInstallPrompt({
      source: templateSource,
      packageName: "Busa Email",
      setupUrl: createSetupSkillUrl("http://localhost:15419", "desktop", true),
      template: coreMessagesEn.install.agentTemplatePromptBody,
      connectionCheck: coreMessagesEn.agentPrompts.connectionCheck,
      fmt,
    });

    expect(prompt).toContain("Read the installed local SKILL.md");
    expect(prompt).toContain("resolving file paths relative to its directory");
    expect(prompt).toContain("do not repeat initialization or resubmit pending requests");
    expect(prompt).toContain("Report the local skill path, each installation's result");
    expect(prompt).toContain(
      "If either command fails, report which step failed and what succeeded",
    );
  });
});
