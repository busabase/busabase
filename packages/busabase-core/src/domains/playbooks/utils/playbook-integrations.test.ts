import type {
  PlaybookIntegrationsSnapshot,
  PlaybookIntegrationVO,
  PlaybookSearchResultVO,
} from "busabase-contract/contract/playbook-schemas";
import { describe, expect, it } from "vitest";
import {
  assembleListIntegrations,
  type IntegrationsRead,
  resolveRequiredIntegrations,
  searchConnectedIntegrations,
  withSearchIntegrations,
} from "./playbook-integrations";

const integration = (overrides: Partial<PlaybookIntegrationVO>): PlaybookIntegrationVO => ({
  slug: "linear",
  name: "Linear",
  provider: "linear",
  description: "Find, create and update issues, projects and comments.",
  scope: "personal",
  status: "active",
  statusMessage: null,
  canCall: true,
  ...overrides,
});

const linear = integration({});
const spaceNotion = integration({
  slug: "notion",
  name: "Notion",
  provider: "notion",
  description: "Search, read and update pages and databases.",
  scope: "space",
  status: "needs_reauth",
  statusMessage:
    'Notion needs to be reconnected. Call integrations connect with provider "notion" and scope space, and give the link to a space owner or admin.',
});
const customServer = integration({
  slug: "acme-tools",
  name: "Acme internal tools",
  provider: null,
  description: null,
});

const snapshot: PlaybookIntegrationsSnapshot = {
  connected: [linear, customServer, spaceNotion],
  catalog: [
    { provider: "linear", name: "Linear", description: "Issues" },
    { provider: "notion", name: "Notion", description: "Pages" },
    { provider: "github", name: "GitHub", description: "Repositories" },
  ],
  settingsUrls: {
    personal: "/dashboard?settings=account&tab=integrations",
    space: "/dashboard?settings=space&tab=space-integrations",
  },
};
const ok: IntegrationsRead = { kind: "ok", snapshot };

describe("searchConnectedIntegrations", () => {
  it("finds Linear from a phrasing that never names it, through its catalog description", () => {
    const result = searchConnectedIntegrations(
      ["这周还有哪些 bug", "bugs", "issues"],
      snapshot.connected,
    );
    expect(result.items.map((item) => item.slug)).toEqual(["linear"]);
    expect(result.items[0]?.matchedOn).toEqual(["description"]);
  });

  it("ranks a name hit above a description hit, and more phrasings above fewer", () => {
    const result = searchConnectedIntegrations(["notion", "pages", "issues"], snapshot.connected);
    expect(result.items.map((item) => item.slug)).toEqual(["notion", "linear"]);
  });

  it("finds one a longer phrasing names as a word, in English or around Chinese", () => {
    for (const query of ["pull linear progress into the weekly report", "把linear进度写进周报"]) {
      const result = searchConnectedIntegrations([query], snapshot.connected);
      expect(result.items.map((item) => item.slug)).toEqual(["linear"]);
      expect(result.items[0]?.matchedOn).toEqual(["name", "slug", "provider"]);
    }
  });

  it("does not take a word that merely contains the name", () => {
    const result = searchConnectedIntegrations(
      ["nonlinear regression", "linearly"],
      snapshot.connected,
    );
    expect(result.items).toEqual([]);
  });

  it("returns nothing for a phrasing nothing is about", () => {
    const result = searchConnectedIntegrations(["payroll", "工资单"], snapshot.connected);
    expect(result).toEqual({ items: [], total: 0, truncated: false });
  });

  it("lists every connected one on a browse, bounded", () => {
    const result = searchConnectedIntegrations([], snapshot.connected, 2);
    expect(result.items.map((item) => item.slug)).toEqual(["linear", "acme-tools"]);
    expect(result).toMatchObject({ total: 3, truncated: true });
  });
});

describe("resolveRequiredIntegrations", () => {
  it("reports each declared integration's state, with the step to take first", () => {
    const required = resolveRequiredIntegrations(
      ["linear", "notion", "github", "acme-tools", "jira-on-prem"],
      ok,
    );
    expect(required.map(({ provider, status }) => [provider, status])).toEqual([
      ["linear", "ready"],
      ["notion", "needs_attention"],
      ["github", "not_connected"],
      ["acme-tools", "ready"],
      ["jira-on-prem", "not_connected"],
    ]);
    expect(required[0]?.integration?.slug).toBe("linear");
    expect(required[1]?.hint).toContain("needs to be reconnected");
    expect(required[1]?.hint).toContain("before starting the skill");
    // A ready-made provider: the connect command, never a link minted here.
    expect(required[2]).toMatchObject({ name: "GitHub", integration: null });
    expect(required[2]?.hint).toContain("busabase-cli integrations connect --provider github");
    expect(required[2]?.hint).toContain("`integrations_connect`");
    expect(required[2]?.hint).not.toMatch(/https?:\/\//);
    // Not in the catalog: ask for the server URL instead of inventing a provider.
    expect(required[4]?.hint).toContain("--server-url");
  });

  it("says a credential that cannot call it is not ready", () => {
    const readOnly: IntegrationsRead = {
      kind: "ok",
      snapshot: { ...snapshot, connected: [integration({ canCall: false })] },
    };
    const [required] = resolveRequiredIntegrations(["linear"], readOnly);
    expect(required?.status).toBe("needs_attention");
    expect(required?.hint).toContain("write-level");
  });

  it("prefers the usable connection when the same provider is connected twice", () => {
    const twice: IntegrationsRead = {
      kind: "ok",
      snapshot: {
        ...snapshot,
        connected: [
          integration({ status: "needs_reauth" }),
          integration({ slug: "team-linear", scope: "space" }),
        ],
      },
    };
    const [required] = resolveRequiredIntegrations(["linear"], twice);
    expect(required).toMatchObject({ status: "ready", integration: { slug: "team-linear" } });
  });

  it("is honest on a host without Integrations: unknown, never connected or missing", () => {
    const [required] = resolveRequiredIntegrations(["linear"], { kind: "unsupported" });
    expect(required).toMatchObject({ status: "unknown", integration: null });
    expect(required?.hint).toContain("cannot be checked here");
    expect(required?.hint).not.toContain("integrations_");
  });

  it("does not read a failed host read as not connected", () => {
    const [required] = resolveRequiredIntegrations(["linear"], { kind: "error", message: "x" });
    expect(required?.status).toBe("unknown");
    expect(required?.hint).toContain("could not be read");
  });
});

describe("withSearchIntegrations", () => {
  const ranked: PlaybookSearchResultVO = {
    items: [
      {
        kind: "skill",
        nodeId: "nod_weekly",
        nodeType: "skill",
        nodeName: "Weekly report",
        nodeSlug: "weekly-report",
        path: [],
        name: "Weekly report",
        description: "Pull Linear progress into the weekly report",
        matchedOn: ["name"],
        score: 3,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        kind: "skill",
        nodeId: "nod_release",
        nodeType: "skill",
        nodeName: "Release notes",
        nodeSlug: "release-notes",
        path: [],
        name: "Release notes",
        description: "",
        matchedOn: ["name"],
        score: 3,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    total: 2,
    truncated: false,
    coverage: { skillsScanned: 2, promptNodesScanned: 0 },
  };

  it("adds the section, marks coverage, and flags only skills with something missing", () => {
    const result = withSearchIntegrations(
      ranked,
      ["weekly report"],
      ok,
      new Map([
        ["nod_weekly", ["linear"]],
        ["nod_release", ["github", "linear"]],
      ]),
    );
    expect(result.coverage.integrations).toBe("searched");
    expect(result.integrations).toEqual({ items: [], total: 0, truncated: false });
    expect(result.items[0]?.missingIntegrations).toBeUndefined();
    expect(result.items[1]?.missingIntegrations).toEqual(["github"]);
  });

  it("marks the section unsupported, with a reason, when the host has none", () => {
    const result = withSearchIntegrations(ranked, ["linear"], { kind: "unsupported" });
    expect(result.coverage.integrations).toBe("unsupported");
    expect(result.integrations?.items).toEqual([]);
    expect(result.integrations?.message).toContain("does not mean the user has nothing connected");
    expect(result.items.every((item) => item.missingIntegrations === undefined)).toBe(true);
  });
});

describe("assembleListIntegrations", () => {
  it("lists what the viewer has, with the skills that need it, then what skills need and they lack", () => {
    const block = assembleListIntegrations(snapshot, [
      {
        nodeId: "nod_release",
        nodeType: "skill",
        nodeSlug: "release-notes",
        name: "Release notes",
        path: ["Eng"],
        declared: ["github", "notion"],
      },
      {
        nodeId: "nod_weekly",
        nodeType: "skill",
        nodeSlug: "weekly-report",
        name: "Weekly report",
        path: [],
        declared: ["linear", "github"],
      },
    ]);
    expect(
      block.items.map((item) => [item.key, item.status, item.skills.map((s) => s.nodeId)]),
    ).toEqual([
      ["personal:linear", "ready", ["nod_weekly"]],
      ["personal:acme-tools", "ready", []],
      ["space:notion", "needs_attention", ["nod_release"]],
      ["missing:github", "not_connected", ["nod_weekly", "nod_release"]],
    ]);
    expect(block.items[3]?.name).toBe("GitHub");
    expect(block.settingsUrls).toEqual(snapshot.settingsUrls);
  });
});
