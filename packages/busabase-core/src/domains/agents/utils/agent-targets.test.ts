import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import { describe, expect, it } from "vitest";
import { agentListItems, chooseAgentTarget, normalizeAgentTargets } from "./agent-targets";

const entry = (over: Partial<AgentCatalogEntryVO>): AgentCatalogEntryVO => ({
  slug: "claude-acp",
  name: "Claude Code",
  description: "",
  transport: "local-subprocess",
  version: null,
  available: false,
  comingSoon: false,
  unavailableReason: null,
  connectionRequired: false,
  connectedAgentName: null,
  connectedAgents: [],
  ...over,
});

const ready = (slug: string, name: string, via: string | null) => ({
  slug,
  name,
  via,
  available: true,
  unavailableReason: null,
});
const missing = (slug: string, name: string, unavailableReason: string) => ({
  slug,
  name,
  via: null,
  available: false,
  unavailableReason,
});

describe("normalizeAgentTargets", () => {
  it("takes a local row only when its binary is actually there", () => {
    const targets = normalizeAgentTargets([
      entry({ slug: "claude-acp", available: true }),
      entry({
        slug: "codex-acp",
        name: "Codex CLI",
        available: false,
        unavailableReason: "`npx` was not found on this machine.",
      }),
    ]);

    expect(targets.map((target) => target.slug)).toEqual(["claude-acp"]);
  });

  it("never offers a coming-soon row", () => {
    const targets = normalizeAgentTargets([
      entry({ slug: "someday", available: false, comingSoon: true }),
    ]);

    expect(targets).toEqual([]);
  });

  // The bug this pins: reading only `available` would offer the bare `buda`
  // connector row, and `sessions.create` would then pick whichever connection
  // happened to be first — a coin toss the user never asked us to make.
  it("expands a connector into one addressable target per connected agent", () => {
    const targets = normalizeAgentTargets([
      entry({
        slug: "buda",
        name: "Buda AI Agent",
        transport: "remote-websocket",
        available: true,
        connectedAgentName: "Research",
        connectedAgents: [
          { slug: "buda:research", name: "Research" },
          { slug: "buda:writer", name: "Writer" },
        ],
      }),
    ]);

    expect(targets).toEqual([
      {
        slug: "buda:research",
        name: "Research",
        transport: "remote-websocket",
        catalogSlug: "buda",
        connectorName: "Buda AI Agent",
      },
      {
        slug: "buda:writer",
        name: "Writer",
        transport: "remote-websocket",
        catalogSlug: "buda",
        connectorName: "Buda AI Agent",
      },
    ]);
    expect(targets.map((target) => target.slug)).not.toContain("buda");
  });

  it("mixes both shapes in one list", () => {
    const targets = normalizeAgentTargets([
      entry({ slug: "claude-acp", available: true }),
      entry({
        slug: "buda",
        transport: "remote-websocket",
        available: true,
        connectedAgents: [{ slug: "buda:research", name: "Research" }],
      }),
    ]);

    expect(targets.map((target) => target.slug)).toEqual(["claude-acp", "buda:research"]);
  });
});

describe("chooseAgentTarget", () => {
  it("reports nothing to pick when the catalog is genuinely empty", () => {
    expect(chooseAgentTarget([])).toEqual({ kind: "none" });
  });

  it("skips the picker for a single target", () => {
    const targets = normalizeAgentTargets([entry({ available: true })]);
    expect(chooseAgentTarget(targets)).toEqual({ kind: "single", target: targets[0] });
  });

  it("asks when there is a real choice", () => {
    const targets = normalizeAgentTargets([
      entry({ slug: "claude-acp", available: true }),
      entry({ slug: "codex-acp", name: "Codex CLI", available: true }),
    ]);
    expect(chooseAgentTarget(targets)).toEqual({ kind: "choose", targets });
  });
});

describe("agentListItems", () => {
  it("lists what can be asked first, one row per connected agent, then what is missing and why", () => {
    const items = agentListItems([
      entry({ slug: "codex-acp", name: "Codex CLI", unavailableReason: "Install Node.js." }),
      entry({ slug: "claude-acp", available: true }),
      entry({
        slug: "buda",
        name: "Buda AI Agent",
        available: true,
        connectedAgents: [
          { slug: "buda:research", name: "Research" },
          { slug: "buda:unnamed", name: "" },
        ],
      }),
      entry({ slug: "acprouter", name: "ACPRouter" }),
      entry({ slug: "someday", comingSoon: true, unavailableReason: "Coming soon." }),
    ]);

    expect(items).toEqual([
      ready("claude-acp", "Claude Code", null),
      ready("buda:research", "Research", "Buda AI Agent"),
      ready("buda:unnamed", "Buda AI Agent", "Buda AI Agent"),
      missing("codex-acp", "Codex CLI", "Install Node.js."),
      missing("acprouter", "ACPRouter", "ACPRouter is not connected here."),
    ]);
  });

  // A connection whose connector is switched off cannot be launched.
  it("does not offer the agents of a connector that is unavailable", () => {
    const items = agentListItems([
      entry({
        slug: "acprouter",
        name: "ACPRouter",
        available: false,
        unavailableReason: "Not configured.",
        connectedAgents: [{ slug: "acprouter:1", name: "Laptop" }],
      }),
    ]);
    expect(items).toEqual([missing("acprouter", "ACPRouter", "Not configured.")]);
  });
});
