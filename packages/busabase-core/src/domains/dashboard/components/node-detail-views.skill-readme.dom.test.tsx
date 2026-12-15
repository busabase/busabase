// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { DashboardVisitorProvider } from "../visitor-context";

vi.mock("wouter", () => ({ useLocation: () => ["/skill/shared", vi.fn()], useSearch: () => "" }));
vi.mock("../hooks/use-node-agent-prompts", () => ({ useNodeAgentPrompts: vi.fn() }));
// The prompts tab itself is covered elsewhere; here it only reports which
// prompt it was asked to open, so the hand-off from the Overview bar is visible.
vi.mock("./agent-prompts-view", () => ({
  AgentPromptsView: ({ focusPrompt }: { focusPrompt?: { key: string } | null }) => (
    <div data-focus={focusPrompt?.key ?? ""} data-testid="prompts-view" />
  ),
}));
vi.mock("./lazy-streamdown", () => ({
  LazyStreamdown: ({ children }: { children: string }) => <div>{children}</div>,
}));

const { DriveDetailView, SkillDetailView } = await import("./node-detail-views");
const { useNodeAgentPrompts } = await import("../hooks/use-node-agent-prompts");
const { SubmitPermissionProvider } = await import("./split-submit-button");
const { pickSkillOverviewActions } = await import("./skill-overview-action-bar");

const FILE_CONTENT: Record<string, string> = {
  "SKILL.md": "Agent instructions",
  "README.md": "Readme for people",
  "README.html": "<h1>Html readme</h1>",
  "references/README.md": "Nested readme",
};

function makeOrpc(type: "skill" | "drive", paths: string[]) {
  const node = {
    id: `nod_${type}`,
    type,
    slug: "shared",
    name: "Shared",
    description: "",
    metadata: {},
    settings: {},
    icon: null,
    children: [],
  };
  const files = paths.map((path) => ({
    path,
    name: path,
    assetId: `asset_${path}`,
    mimeType: path.endsWith(".html") ? "text/html" : "text/markdown",
    displayName: path,
    size: 20,
    updatedAt: null,
  }));
  const readFile = vi.fn(async (filePath: string) => ({
    nodeId: node.id,
    path: filePath,
    content: FILE_CONTENT[filePath] ?? "",
    encoding: "utf8",
    mimeType: filePath.endsWith(".html") ? "text/html" : "text/markdown",
    assetId: `asset_${filePath}`,
    assetUrl: `/${filePath}`,
    contentHash: "test",
  }));
  const orpc = {
    nodes: {
      get: {
        queryOptions: () => ({
          queryKey: ["nodes", type],
          queryFn: async () => ({ type, node, entryFile: paths[0], files }),
        }),
      },
    },
    fileTrees: {
      readFile: {
        queryOptions: ({ input }: { input: { filePath: string } }) => ({
          queryKey: ["file", type, input.filePath],
          queryFn: () => readFile(input.filePath),
        }),
      },
      previewConfig: { queryOptions: () => ({ queryKey: ["preview-config"], queryFn: vi.fn() }) },
      createChangeRequest: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
      preparePreview: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    },
  } as unknown as BusabaseQueryUtils;
  return { orpc, readFile };
}

const renderAnonymous = (ui: React.ReactNode) =>
  render(
    <CoreI18nProvider locale="en">
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <DashboardVisitorProvider visitorKind="anonymous">{ui}</DashboardVisitorProvider>
      </QueryClientProvider>
    </CoreI18nProvider>,
  );

const renderMember = (
  ui: React.ReactNode,
  permissionLevel: "read" | "write" | "manage" = "manage",
) =>
  render(
    <CoreI18nProvider locale="en">
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <DashboardVisitorProvider visitorKind="member">
          <SubmitPermissionProvider permissionLevel={permissionLevel}>
            {ui}
          </SubmitPermissionProvider>
        </DashboardVisitorProvider>
      </QueryClientProvider>
    </CoreI18nProvider>,
  );

const prompt = (key: string, label: string, source: string) =>
  ({ key, label, source, tier: "scenario", group: "Content", body: label }) as never;
const RUN = prompt("skill-run", "Use this skill", "built-in-scenario");
const EXPLAIN = prompt("skill-explain", "Explain this skill", "built-in-scenario");

const mockPrompts = (scenarios: unknown[], customCount: number) =>
  vi.mocked(useNodeAgentPrompts).mockReturnValue({
    scenarios,
    capabilities: [],
    customPrompts: Array.from({ length: customCount }, () => ({})),
    canSaveCustomPrompts: true,
    saving: false,
    saveCustomPrompts: vi.fn(),
    loading: false,
  } as never);

afterEach(() => {
  cleanup();
  vi.mocked(useNodeAgentPrompts).mockReset();
});

describe("Skill README overview tab", () => {
  it("opens a Skill on its root README.md, ahead of the files", async () => {
    const state = makeOrpc("skill", ["SKILL.md", "README.md"]);
    renderAnonymous(<SkillDetailView orpc={state.orpc} slug="shared" />);

    const overview = await screen.findByRole("tab", { name: "Overview" });
    expect(overview.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Files" })).toBeTruthy();
    const readme = await screen.findByTestId("skill-readme");
    expect(readme.textContent).toContain("Readme for people");
    expect(state.readFile).toHaveBeenCalledWith("README.md");
  });

  it("prefers README.html and renders it in the sandboxed frame", async () => {
    const state = makeOrpc("skill", ["SKILL.md", "README.md", "README.html"]);
    renderAnonymous(<SkillDetailView orpc={state.orpc} slug="shared" />);

    const readme = await screen.findByTestId("skill-readme");
    await waitFor(() => expect(readme.querySelector("[data-readme-format='html']")).not.toBeNull());
    expect(state.readFile).toHaveBeenCalledWith("README.html");
    expect(state.readFile).not.toHaveBeenCalledWith("README.md");
  });

  it("shows no Overview tab when the README is not at the root", async () => {
    const state = makeOrpc("skill", ["SKILL.md", "references/README.md"]);
    renderAnonymous(<SkillDetailView orpc={state.orpc} slug="shared" />);

    expect(await screen.findByText("Agent instructions")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Overview" })).toBeNull();
    expect(screen.queryByTestId("skill-readme")).toBeNull();
  });

  it("leaves a Drive's README.md as an ordinary file", async () => {
    const state = makeOrpc("drive", ["README.md"]);
    renderAnonymous(<DriveDetailView orpc={state.orpc} slug="shared" />);

    expect(await screen.findByText("Readme for people")).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
  });
});

describe("Skill Overview action bar", () => {
  it("offers the skill's own prompts first, then the built-in run prompt", () => {
    const pay = prompt("custom:pay", "Start a payment", "custom-scenario");
    const chase = prompt("custom:chase", "Chase an approval", "custom-scenario");
    expect(pickSkillOverviewActions([RUN, EXPLAIN, pay, chase]).map((p) => p.key)).toEqual([
      "custom:pay",
      "custom:chase",
    ]);
    expect(pickSkillOverviewActions([RUN, EXPLAIN]).map((p) => p.key)).toEqual(["skill-run"]);
  });

  it("reads its buttons from Agent prompts and opens the clicked one in that tab", async () => {
    mockPrompts([RUN, EXPLAIN, prompt("custom:pay", "Start a payment", "custom-scenario")], 1);
    const state = makeOrpc("skill", ["SKILL.md", "README.html"]);
    renderMember(<SkillDetailView orpc={state.orpc} slug="shared" />);

    const bar = await screen.findByTestId("skill-overview-actions");
    const primary = await screen.findByRole("button", { name: "Start a payment" });
    expect(bar.contains(primary)).toBe(true);
    expect(screen.getByRole("button", { name: "Use this skill" })).toBeTruthy();
    // The skill has its own prompt, so there is nothing to invite adding.
    expect(screen.queryByRole("button", { name: "Add a prompt for this skill" })).toBeNull();

    fireEvent.click(primary);
    const prompts = screen.getByRole("tab", { name: "Agent prompts" });
    await waitFor(() => expect(prompts.getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByTestId("prompts-view").getAttribute("data-focus")).toBe("custom:pay");
  });

  it("invites an editor to add the first prompt, and not a reader", async () => {
    mockPrompts([RUN, EXPLAIN], 0);
    const state = makeOrpc("skill", ["SKILL.md", "README.html"]);
    renderMember(<SkillDetailView orpc={state.orpc} slug="shared" />, "write");
    expect(await screen.findByRole("button", { name: "Use this skill" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a prompt for this skill" })).toBeTruthy();
    cleanup();

    renderMember(<SkillDetailView orpc={state.orpc} slug="shared" />, "read");
    expect(await screen.findByRole("button", { name: "Use this skill" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a prompt for this skill" })).toBeNull();
  });

  it("is not shown to an anonymous visitor, who has no prompts tab", async () => {
    const state = makeOrpc("skill", ["SKILL.md", "README.html"]);
    renderAnonymous(<SkillDetailView orpc={state.orpc} slug="shared" />);
    await screen.findByTestId("skill-readme");
    expect(screen.queryByTestId("skill-overview-actions")).toBeNull();
  });
});
