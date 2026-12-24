/**
 * Integrations inside playbook discovery (agent-playbook-discovery.md §18),
 * against a real PGLite database and real skill files: skills declare what
 * they need in `SKILL.md` (`metadata.integrations`), and the host hook
 * (`BusabaseContext.integrations`, which Busabase Cloud fills from its
 * integration tables) says what this caller has connected.
 *
 * The host is faked here on purpose — core has no integration tables. The
 * Cloud visibility rules behind the hook are covered by the Cloud test
 * `integrations-in-playbooks.integration.test.ts`.
 */
import { createRouterClient } from "@orpc/server";
import type {
  PlaybookIntegrationsSnapshot,
  PlaybookIntegrationVO,
} from "busabase-contract/contract/playbook-schemas";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  type BusabaseIntegrationsHost,
  LOCAL_SPACE_ID,
  runWithBusabaseContext,
} from "../src/context";
import { busabaseRouter } from "../src/router";
import { seedScenario } from "./helpers/seed-scenario";

type RawClient = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const connected = (overrides: Partial<PlaybookIntegrationVO>): PlaybookIntegrationVO => ({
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

const SNAPSHOT: PlaybookIntegrationsSnapshot = {
  connected: [
    connected({}),
    connected({
      slug: "notion",
      name: "Notion",
      provider: "notion",
      description: "Search, read and update pages and databases.",
      scope: "space",
      status: "needs_reauth",
      statusMessage: "Notion needs to be reconnected.",
    }),
  ],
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

const host = (list: BusabaseIntegrationsHost["list"]) => ({ list: vi.fn(list) });

const as = <T>(fn: () => Promise<T>, integrations?: BusabaseIntegrationsHost) =>
  runWithBusabaseContext(
    { spaceId: LOCAL_SPACE_ID, actorId: "alice", isSpaceManager: true, integrations },
    fn,
  );

const skillMd = (slug: string, description: string, metadata: string) =>
  `---\nname: ${slug}\ndescription: ${description}\n${metadata}---\n\n# ${slug}\n\nSteps.\n`;

describe("integrations in playbooks", () => {
  let raw: RawClient;
  const ids = new Map<string, string>();

  beforeAll(async () => {
    await seedScenario("playbook-integrations");
    raw = createRouterClient(busabaseRouter);
    const skills: [string, string, string][] = [
      [
        "weekly-report",
        "Every Friday pull Linear progress into the weekly report",
        'metadata:\n  integrations: "linear"\n',
      ],
      [
        "release-notes",
        "Draft the release notes from merged work",
        'metadata:\n  integrations: "github, notion"\n',
      ],
      ["plain-skill", "A skill that needs no other tool", ""],
      // Malformed: not a string. Must declare nothing and break nothing.
      [
        "broken-skill",
        "A skill with a malformed integrations value",
        "metadata:\n  integrations: 42\n",
      ],
    ];
    await as(async () => {
      const cr = await raw.nodes.createChangeRequest({
        autoMerge: true,
        message: "seed integration skills",
        operations: skills.map(([slug, description]) => ({
          kind: "create" as const,
          nodeType: "skill" as const,
          slug,
          name: slug,
          description,
        })),
      });
      expect(cr.status).toBe("merged");
      const tree = await raw.nodes.list();
      const flat = (nodes: typeof tree): typeof tree =>
        nodes.flatMap((node) => [node, ...flat(node.children)]);
      for (const node of flat(tree)) ids.set(node.slug, node.id);
      for (const [slug, description, metadata] of skills) {
        const nodeId = ids.get(slug) as string;
        const current = await raw.fileTrees.readFile({
          type: "skill",
          nodeId,
          filePath: "SKILL.md",
        });
        const edit = await raw.fileTrees.createChangeRequest({
          type: "skill",
          nodeId,
          autoMerge: true,
          message: `Declare ${slug}'s integrations`,
          operations: [
            {
              kind: "update",
              path: "SKILL.md",
              content: skillMd(slug, description, metadata),
              baseContentHash: current.contentHash,
            },
          ],
        });
        expect(edit.status).toBe("merged");
      }
    });
  }, 120_000);

  const idOf = (slug: string) => {
    const id = ids.get(slug);
    if (!id) throw new Error(`fixture ${slug} missing`);
    return id;
  };

  it("search returns the connected integrations that match, in their own section", async () => {
    const integrations = host(async () => SNAPSHOT);
    const result = await as(
      () => raw.playbooks.search({ queries: ["这周还有哪些 bug", "bugs", "issues"] }),
      integrations,
    );
    expect(result.coverage.integrations).toBe("searched");
    expect(result.integrations?.items.map((item) => item.slug)).toEqual(["linear"]);
    expect(result.integrations?.items[0]).toMatchObject({
      scope: "personal",
      status: "active",
      canCall: true,
      matchedOn: ["description"],
    });
    // Never mixed into the ranked playbooks.
    expect(result.items.every((item) => item.kind === "skill" || item.kind === "prompt")).toBe(
      true,
    );
    // One host read per request, however many places need it.
    expect(integrations.list).toHaveBeenCalledTimes(1);
  });

  it("search finds no integration for a phrasing none is about", async () => {
    const result = await as(
      () => raw.playbooks.search({ queries: ["payroll", "工资单"] }),
      host(async () => SNAPSHOT),
    );
    expect(result.coverage.integrations).toBe("searched");
    expect(result.integrations).toEqual({ items: [], total: 0, truncated: false });
  });

  it("flags a found skill whose declared integration is not ready for this caller", async () => {
    const result = await as(
      () => raw.playbooks.search({ queries: ["weekly report", "release notes"] }),
      host(async () => SNAPSHOT),
    );
    const byId = new Map(result.items.map((item) => [item.nodeId, item]));
    expect(byId.get(idOf("weekly-report"))?.missingIntegrations).toBeUndefined();
    expect(byId.get(idOf("release-notes"))?.missingIntegrations).toEqual(["github", "notion"]);
  });

  it("get checks a skill's declared integrations for this caller, without minting a link", async () => {
    const integrations = host(async () => SNAPSHOT);
    const weekly = await as(
      () => raw.playbooks.get({ kind: "skill", nodeId: idOf("weekly-report") }),
      integrations,
    );
    expect(weekly.requiredIntegrations).toEqual([
      expect.objectContaining({
        provider: "linear",
        status: "ready",
        integration: expect.objectContaining({ slug: "linear", scope: "personal" }),
      }),
    ]);

    const release = await as(
      () => raw.playbooks.get({ kind: "skill", nodeId: idOf("release-notes") }),
      integrations,
    );
    expect(release.requiredIntegrations?.map((item) => [item.provider, item.status])).toEqual([
      ["github", "not_connected"],
      ["notion", "needs_attention"],
    ]);
    const github = release.requiredIntegrations?.[0];
    expect(github?.name).toBe("GitHub");
    expect(github?.hint).toContain("integrations connect --provider github");
    expect(github?.hint).not.toMatch(/https?:\/\//);
  });

  it("get says nothing about integrations for a skill that declares none, or a malformed value", async () => {
    for (const slug of ["plain-skill", "broken-skill"]) {
      const result = await as(
        () => raw.playbooks.get({ kind: "skill", nodeId: idOf(slug) }),
        host(async () => SNAPSHOT),
      );
      expect(result.content).toContain(`name: ${slug}`);
      expect(result.requiredIntegrations).toBeUndefined();
    }
  });

  it("on a host without Integrations: requirements are unknown and the search section says unsupported", async () => {
    const weekly = await as(() =>
      raw.playbooks.get({ kind: "skill", nodeId: idOf("weekly-report") }),
    );
    expect(weekly.requiredIntegrations).toEqual([
      expect.objectContaining({ provider: "linear", status: "unknown", integration: null }),
    ]);
    const search = await as(() => raw.playbooks.search({ queries: ["issues"] }));
    expect(search.coverage.integrations).toBe("unsupported");
    expect(search.integrations?.message).toMatch(/has no Integrations/);
    const list = await as(() => raw.playbooks.list({}));
    expect(list.integrations).toBeUndefined();
  });

  it("a failing host read degrades loudly instead of failing the search", async () => {
    const search = await as(
      () => raw.playbooks.search({ queries: ["weekly report"] }),
      host(async () => {
        throw new Error("db down");
      }),
    );
    expect(search.items.map((item) => item.nodeId)).toContain(idOf("weekly-report"));
    expect(search.coverage.integrations).toBe("error");
    expect(search.integrations?.message).toContain("could not be read");
  });

  it("the Playbooks page lists integrations with the skills that need them", async () => {
    const list = await as(
      () => raw.playbooks.list({}),
      host(async () => SNAPSHOT),
    );
    expect(
      list.integrations?.items.map((item) => [
        item.key,
        item.status,
        item.skills.map((s) => s.nodeSlug),
      ]),
    ).toEqual([
      ["personal:linear", "ready", ["weekly-report"]],
      ["space:notion", "needs_attention", ["release-notes"]],
      ["missing:github", "not_connected", ["release-notes"]],
    ]);
    expect(list.integrations?.settingsUrls.personal).toContain("tab=integrations");
    // "All" still counts playbooks only.
    expect(list.total).toBe(list.items.length);
    expect(list.items.every((item) => item.kind === "skill" || item.kind === "prompt")).toBe(true);
  });
});
