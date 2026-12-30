import { describe, expect, it } from "vitest";
import {
  type AgentBrandConfig,
  BUSABASE_AGENT_BRAND,
  renderAgentBrandText,
  renderAgentBrandValue,
  renderAgentNames,
  resolveAgentBrand,
} from "../src/agent-brand";
import { buildSkillMarkdown } from "../src/skill-doc";

const VIKABASE_AGENT_BRAND: AgentBrandConfig = {
  ...BUSABASE_AGENT_BRAND,
  displayName: "VikaBase",
  cliPackage: "vikabase-cli",
  sdkPackage: "vikabase-sdk",
  skillName: "vikabase",
  opsSkillName: "vikabase-ops",
  appCreatorSkillName: "vikabase-app-creator",
  skillsRepository: "vikabase/skills",
  skillsRepositoryUrl: "https://github.com/vikabase/skills",
  templatesRepository: "vikabase/templates",
  publicDomain: "vikabase.com",
  mcpProviderKey: "vikabase-cloud-mcp",
  mcpResourceScheme: "vikabase",
  envPrefix: "VIKABASE",
  configDirectory: "~/.vikabase-cli",
};

describe("agent brand rendering", () => {
  it("names the setup and invitation guides after the brand's skill", () => {
    expect(
      renderAgentBrandText(
        "name: busabase-template-setup\nname: busabase-join-invitation",
        VIKABASE_AGENT_BRAND,
      ),
    ).toBe("name: vikabase-template-setup\nname: vikabase-join-invitation");
  });

  it("keeps Busabase output unchanged by default", () => {
    expect(renderAgentBrandText("Busabase busabase-cli busabase/skills")).toBe(
      "Busabase busabase-cli busabase/skills",
    );
  });

  it("replaces public identity while preserving protocol identifiers", () => {
    const rendered = renderAgentBrandText(
      "Busabase: busabase-cli, busabase/skills, ~/.busabase/.env, BUSABASE_API_KEY, x-busabase-space, busabase-cloud-mcp",
      VIKABASE_AGENT_BRAND,
    );

    expect(rendered).toContain("VikaBase");
    expect(rendered).toContain("vikabase-cli");
    expect(rendered).toContain("vikabase/skills");
    expect(rendered).toContain("~/.vikabase-cli/.env");
    expect(rendered).toContain("VIKABASE_API_KEY");
    expect(rendered).toContain("x-busabase-space");
    expect(rendered).toContain("vikabase-cloud-mcp");
    expect(rendered).not.toContain("Busabase");
    expect(rendered).not.toContain("busabase-cli");
  });

  it.each(["skill", "airapp", "skill/{nodeId}", "skill/nod_1"])(
    "names the registered MCP resource %s for the current build",
    (path) => {
      const text = `Read \`busabase://${path}\``;
      expect(renderAgentBrandText(text, VIKABASE_AGENT_BRAND)).toBe(`Read \`vikabase://${path}\``);
      expect(renderAgentBrandText(text, BUSABASE_AGENT_BRAND)).toBe(text);
    },
  );

  // Each of these is looked up literally by a server, a package registry or a parser.
  it.each([
    "busabase://oauth/callback",
    "busabase://desktop/cloud-connect",
    "busabase://skills",
    "busabase://airapp/other",
    "my-busabase://skill",
    "x-busabase-space",
    "X-Busabase-Agent",
    "busabase_guide",
    "busabase.json",
    ".busabaseignore",
    "npx -y busabase@latest server",
    "docker run busabase/busabase",
    "https://github.com/busabase/busabase",
    "~/Library/LaunchAgents/com.busabase.server.plist",
    "systemctl --user enable --now busabase.service",
    "env.BUSABASE_API_KEY",
    "BUSABASE_AIRAPP_RUNTIME",
    "support@busabase.com",
    "https://s1.busabase.com/public/app.dmg",
    'import { Busabase } from "x"; new Busabase()',
  ])("keeps %s, which other software reads literally", (text) => {
    expect(renderAgentBrandText(text, VIKABASE_AGENT_BRAND)).toBe(text);
  });

  it("tells a new Busabase workspace from the SDK's constructor", () => {
    expect(renderAgentBrandText("Set up a new Busabase workspace", VIKABASE_AGENT_BRAND)).toBe(
      "Set up a new VikaBase workspace",
    );
  });

  it.each([
    ["npx --yes busabase-cli@latest login", "npx --yes vikabase-cli@latest login"],
    [
      "npx skills add busabase/skills --skill busabase busabase-app-creator",
      "npx skills add vikabase/skills --skill vikabase vikabase-app-creator",
    ],
    ["https://github.com/busabase/skills.git", "https://github.com/vikabase/skills.git"],
    ["/plugin install busabase@busabase", "/plugin install vikabase@vikabase"],
    ["claude mcp login plugin:busabase:busabase", "claude mcp login plugin:vikabase:vikabase"],
    ["type `/busabase` or $busabase", "type `/vikabase` or $vikabase"],
    ['. "$HOME/.busabase/.env"', '. "$HOME/.vikabase-cli/.env"'],
    ['"Bearer $BUSABASE_API_KEY"', '"Bearer $VIKABASE_API_KEY"'],
    ["BUSABASE_PLAYBOOK or BUSABASE_TASK", "VIKABASE_PLAYBOOK or VIKABASE_TASK"],
    ["https://acme.busabase.com/dashboard", "https://acme.vikabase.com/dashboard"],
    ['import x from "busabase-sdk/airapp-node"', 'import x from "vikabase-sdk/airapp-node"'],
  ])("renames %s", (source, expected) => {
    expect(renderAgentBrandText(source, VIKABASE_AGENT_BRAND)).toBe(expected);
  });

  it("leaves a bare name and connection names alone unless asked", () => {
    const text = "psql -U busabase; BUSABASE_API_KEY; https://busabase.com; busabase-cli";
    expect(renderAgentNames(text, VIKABASE_AGENT_BRAND, { connection: false })).toBe(
      "psql -U busabase; BUSABASE_API_KEY; https://busabase.com; vikabase-cli",
    );
  });

  it("renames the address but not the variables for software that can connect anywhere", () => {
    expect(
      renderAgentNames("BUSABASE_API_KEY https://busabase.com", VIKABASE_AGENT_BRAND, {
        connection: "address",
      }),
    ).toBe("BUSABASE_API_KEY https://vikabase.com");
  });

  it("reads the brand the build injected, and is Busabase without one", () => {
    expect(resolveAgentBrand(undefined)).toBe(BUSABASE_AGENT_BRAND);
    expect(resolveAgentBrand(JSON.stringify(VIKABASE_AGENT_BRAND))).toEqual(VIKABASE_AGENT_BRAND);
  });

  it("renders nested MCP payload values without changing protocol keys", () => {
    expect(
      renderAgentBrandValue(
        { title: "Busabase agent", setup: ["npx busabase-cli", "x-busabase-space"] },
        VIKABASE_AGENT_BRAND,
      ),
    ).toEqual({ title: "VikaBase agent", setup: ["npx vikabase-cli", "x-busabase-space"] });
  });

  it("renders the live setup document with the VikaBase identity", () => {
    const doc = buildSkillMarkdown("https://vikabase.com", {
      mode: "cloud",
      stage: "bootstrap",
      editionConfirmed: true,
      brand: VIKABASE_AGENT_BRAND,
    });

    expect(doc).toContain("# VikaBase — connect your user");
    expect(doc).toContain("npx --yes vikabase-cli@latest");
    expect(doc).toContain("npx skills add vikabase/skills --skill vikabase vikabase-app-creator");
    expect(doc).toContain("VIKABASE_BASE_URL");
    expect(doc).toContain("x-busabase-space");
    expect(doc).not.toContain("busabase-cli");
    expect(doc).not.toContain("busabase/skills");
    expect(doc).not.toContain("Busabase");
  });
});
