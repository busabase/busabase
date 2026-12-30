import type { TemplateCatalogVO } from "busabase-contract/domains/templates/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentBrandConfig } from "../src/agent-brand";
import { CORE_LOCALES } from "../src/i18n/locales";

const VIKABASE: Partial<AgentBrandConfig> = {
  displayName: "VikaBase",
  cliPackage: "vikabase-cli",
  skillName: "vikabase",
  publicDomain: "vikabase.com",
};
const SITE = "https://vikabase.com";
const SPACE = "orgABCDEFGH12";

/** The brand is fixed when a build is compiled, so each test loads the modules again. */
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_AGENT_BRAND", JSON.stringify(VIKABASE));
});
afterEach(() => vi.unstubAllEnvs());

describe("agent addresses in another brand's build", () => {
  it.each(CORE_LOCALES)("opens a prompt with the brand's name in %s", async (locale) => {
    const { createGuide, nodeGuide } = await import("../src/domains/dashboard/helpers/node-guide");
    const node = { nodeId: "nod_1", nodeName: "Clients", nodeType: "base" as const };
    const field = { fieldSlug: "f", fieldName: "F" };
    const leads = [
      nodeGuide(node, locale),
      nodeGuide({ ...node, scope: { kind: "record", recordId: "rec_1" } }, locale),
      nodeGuide({ ...node, scope: { kind: "field", ...field } }, locale),
      nodeGuide({ ...node, scope: { kind: "cell", recordId: "rec_1", ...field } }, locale),
      nodeGuide(
        { ...node, scope: { kind: "cell", recordId: "rec_1", ...field, fieldType: "skill" } },
        locale,
      ),
      createGuide({ parentNodeId: "nod_2", parentName: "Sales" }, locale),
      createGuide({ spaceName: "Acme" }, locale),
      createGuide({}, locale),
    ].map((guide) => guide.lead);
    for (const lead of leads) {
      expect(lead).toContain("VikaBase");
      expect(lead).not.toMatch(/busabase|\$\{/i);
    }
  });

  it("keeps the names people chose", async () => {
    const { nodeGuide } = await import("../src/domains/dashboard/helpers/node-guide");
    const { lead } = nodeGuide(
      { nodeId: "nod_1", nodeName: "Busabase notes", nodeType: "doc" },
      "en",
    );
    expect(lead).toBe('Follow this address to work on the VikaBase Doc "Busabase notes":');
  });

  it("names the brand's skill and CLI at every workspace page", async () => {
    const { WORKSPACE_ADDRESSES } = await import("../src/agent-addresses");
    const { buildWorkspaceGuideMarkdown } = await import("../src/workspace-guide");
    const base = { space: SPACE, path: "/", nodeType: "base", nodeId: "nod_1" };
    const targets = [
      ...WORKSPACE_ADDRESSES.map(({ id }) => ({ ...base, address: id })),
      { ...base, address: "record", recordId: "rec_1", fieldSlug: "f" },
      { ...base, address: "node", nodeType: "skill" },
      { ...base, address: "node", space: "acme" },
      { space: SPACE, path: "/home", address: "home", create: true },
    ];
    for (const target of targets) {
      for (const plainAddress of [false, true]) {
        const doc = buildWorkspaceGuideMarkdown({
          site: SITE,
          mode: "cloud",
          target,
          plainAddress,
        });
        expect(doc).toContain("name: vikabase-target");
        expect(doc).toContain("npx --yes vikabase-cli@latest");
        expect(doc).not.toMatch(/busabase/i);
      }
    }
  });

  it("names the brand where only the person can act", async () => {
    const { buildHandToPersonMarkdown } = await import("../src/workspace-guide");
    const doc = buildHandToPersonMarkdown({ site: SITE, about: "the sign-in page" });
    expect(doc).toContain("name: vikabase-hand-to-user");
    expect(doc).not.toMatch(/busabase/i);
  });

  it("names the brand around a shared page's own text", async () => {
    const { buildSharedPageMarkdown } = await import("../src/workspace-guide");
    const doc = buildSharedPageMarkdown({
      site: SITE,
      target: { space: SPACE, path: "/", address: "node", nodeType: "doc", nodeId: "nod_1" },
      page: { title: "Trip", body: "Meet at the gate." },
      marker: "=== shared page 1 ===",
    });
    expect(doc).toContain("name: vikabase-shared-page");
    expect(doc).toContain("This VikaBase page is shared publicly");
    expect(doc).not.toMatch(/busabase/i);
  });

  it("names the brand in the template picker", async () => {
    const { buildTemplatePickerMarkdown } = await import(
      "../src/domains/templates/utils/template-picker-skill"
    );
    const catalog = {
      repo: "vikabase/templates",
      ref: "main",
      templates: [{ id: "templates/crm", name: "crm", category: "Sales", description: "CRM" }],
    } as unknown as TemplateCatalogVO;
    for (const templateAddress of [undefined, (id: string) => `${SITE}/t/${id}.skill`]) {
      const doc = buildTemplatePickerMarkdown({ site: SITE, catalog, templateAddress });
      expect(doc).toContain("name: vikabase-template-picker");
      expect(doc).not.toMatch(/busabase/i);
    }
  });

  it("names the brand in the connect prompt", async () => {
    const { createAgentSkillPrompt } = await import(
      "../src/domains/dashboard/components/agent-skill-button"
    );
    for (const locale of CORE_LOCALES) {
      const prompt = createAgentSkillPrompt(`${SITE}/SETUP_SKILL.md`, locale);
      expect(prompt).toContain("VikaBase");
      expect(prompt).not.toMatch(/busabase/i);
    }
  });
});
