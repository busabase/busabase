import { HOSTED_AGENTS } from "@acprouter/contract/types/hosted-agents";
import { afterEach, describe, expect, it, vi } from "vitest";
import pinnedRegistry from "../registry/pinned-registry.json";
import {
  fetchProtocolMatrix,
  fetchRegistry,
  getAgentCatalog,
  resolvePinnedDistribution,
} from "./registry-sync";

describe("registry-sync", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("falls back to the pinned snapshot when the live registry is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("network down"))),
    );
    const { agents, source } = await fetchRegistry();
    expect(source).toBe("pinned");
    // The pinned snapshot must actually contain what the catalog resolves against —
    // an empty or wrong fallback would silently degrade the catalog to defaults.
    expect(agents.some((a) => a.id === "claude-acp")).toBe(true);
    expect(agents.some((a) => a.id === "codex-acp")).toBe(true);
    expect(agents.some((a) => a.id === "codebuddy-code")).toBe(true);
  });

  it("falls back to the pinned snapshot when the live registry returns a non-2xx status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("nope", { status: 500 }))),
    );
    const { source } = await fetchRegistry();
    expect(source).toBe("pinned");
  });

  it("falls back to the pinned protocol matrix when the live fetch fails, and still resolves known agents", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("network down"))),
    );
    const { byId, source } = await fetchProtocolMatrix();
    expect(source).toBe("pinned");
    expect(byId.has("claude-acp")).toBe(true);
    expect(byId.has("codex-acp")).toBe(true);
    expect(byId.has("codebuddy-code")).toBe(true);
  });

  it("getAgentCatalog resolves the upstream bridged entries plus local Antigravity and static Buda entries, never empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("network down"))),
    );
    const catalog = await getAgentCatalog();
    expect(catalog.map((entry) => entry.id)).toEqual([
      ...HOSTED_AGENTS.map((agent) => agent.slug),
      "buda",
    ]);

    const claude = catalog.find((e) => e.id === "claude-acp");
    expect(claude).toMatchObject({ kind: "bridged", source: "pinned" });
    expect(claude?.version).toMatch(/^\d+\.\d+\.\d+$/);

    const codex = catalog.find((e) => e.id === "codex-acp");
    expect(codex).toMatchObject({ kind: "bridged", source: "pinned" });
    expect(codex?.version).toMatch(/^\d+\.\d+\.\d+$/);

    // Antigravity has no counterpart in the upstream ACP registry that
    // claude-acp/codex-acp resolve against — it must still show up, sourced
    // locally rather than "pinned" (which would wrongly imply an upstream mirror).
    const antigravity = catalog.find((e) => e.id === "antigravity");
    expect(antigravity).toMatchObject({ kind: "bridged", source: "static", name: "Antigravity" });
    const codebuddy = catalog.find((e) => e.id === "codebuddy-code");
    expect(codebuddy).toMatchObject({
      kind: "bridged",
      name: "CodeBuddy",
      source: "pinned",
      version: "2.191.0",
    });

    const buda = catalog.find((e) => e.id === "buda");
    expect(buda).toMatchObject({ kind: "remote-acp", source: "static", version: null });
  });

  it("getAgentCatalog reports source: live when the registry fetch actually succeeds", async () => {
    const fakeRegistry = {
      version: "1.0.0",
      agents: [
        {
          id: "claude-acp",
          name: "Claude Agent",
          version: "9.9.9",
          description: "test override",
          distribution: { npx: { package: "@agentclientprotocol/claude-agent-acp@9.9.9" } },
        },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(fakeRegistry), { status: 200 }))),
    );
    const catalog = await getAgentCatalog();
    const claude = catalog.find((e) => e.id === "claude-acp");
    expect(claude).toMatchObject({ version: "9.9.9", source: "live" });
  });

  it("neither offers nor starts the retired Agoragentic agent, even with stale registry data", async () => {
    const id = "agoragentic-acp";
    vi.stubGlobal("fetch", async () => Response.json({ agents: [{ id, name: "Agoragentic" }] }));

    expect(resolvePinnedDistribution(id)).toBeNull();
    expect(await getAgentCatalog()).not.toContainEqual(expect.objectContaining({ id }));
  });

  it("resolvePinnedDistribution resolves Antigravity's pathBinary without a network call", () => {
    expect(resolvePinnedDistribution("antigravity")).toEqual({
      pathBinary: { command: "agy", args: ["acp"] },
    });
  });

  it("resolvePinnedDistribution still resolves upstream-mirrored slugs after adding local entries", () => {
    expect(resolvePinnedDistribution("claude-acp")).toEqual({
      npx: { package: "@agentclientprotocol/claude-agent-acp@0.67.0" },
    });
  });

  it("offers every agent in the pinned registry, and can start every agent it offers", () => {
    const offered = HOSTED_AGENTS.map((agent) => agent.slug);
    expect(new Set(offered).size).toBe(offered.length);
    expect(offered).toEqual(expect.arrayContaining(pinnedRegistry.agents.map((agent) => agent.id)));
    for (const agent of HOSTED_AGENTS) {
      const distribution = resolvePinnedDistribution(agent.slug);
      expect(distribution, agent.slug).not.toBeNull();
      // `requiresCli` is what tells people to install something first.
      expect(Boolean(agent.requiresCli), agent.slug).toBe(!distribution?.npx);
      expect(agent.setupUrl, agent.slug).toMatch(/^https:\/\//);
    }
  });

  it("starts archive-only agents through the CLI the person installed", () => {
    expect(resolvePinnedDistribution("opencode")).toEqual({
      pathBinary: { command: "opencode", args: ["acp"] },
    });
    expect(resolvePinnedDistribution("cursor")).toEqual({
      pathBinary: { command: "cursor-agent", args: ["acp", "--trust"] },
    });
    expect(resolvePinnedDistribution("poolside")).toEqual({
      pathBinary: { command: "pool", args: ["acp"] },
    });
    expect(resolvePinnedDistribution("doubao")).toEqual({
      pathBinary: { command: "doubao", args: ["acp", "serve"] },
    });
  });
});
