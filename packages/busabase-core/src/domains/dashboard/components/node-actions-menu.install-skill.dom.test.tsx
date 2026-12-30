// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CoreLocale, coreMessagesByLocale } from "../../../i18n/catalog";
import { copySkillInstallPrompt, nodeLocator } from "../hooks/use-copy-locator";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const copy = vi.hoisted(() => vi.fn(async (_snapshot: { text: string }) => undefined));

vi.mock("sonner", () => ({ toast }));
vi.mock("wouter", () => ({ useLocation: () => ["/", vi.fn()] }));
vi.mock("../helpers/agent-prompt-clipboard", () => ({ copyAgentPromptSnapshot: copy }));
vi.mock("./embed-link-section", () => ({ useCanManageEmbedLinks: () => false }));
vi.mock("./file-tree-browser", () => ({ NodeDeleteDialog: () => null }));
vi.mock("./node-settings-dialog", () => ({ NodeSettingsDialog: () => null }));
vi.mock("./node-share-button", () => ({ NodeShareDialog: () => null }));
vi.mock("./split-submit-button", () => ({ useWorkspacePermissionLevel: () => "write" }));

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => undefined;

const { CoreI18nProvider } = await import("../../../i18n");
const { NodeActionsMenu } = await import("./node-actions-menu");

const orpc = {
  nodes: {
    subscription: {
      get: { queryOptions: () => ({ queryKey: ["s"], queryFn: async () => null }) },
      set: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    },
  },
} as unknown as BusabaseQueryUtils;

const openMenu = (nodeType: string) => {
  render(
    <CoreI18nProvider locale="en">
      <QueryClientProvider client={new QueryClient()}>
        <NodeActionsMenu
          nodeId="nod_wr"
          nodeName="Weekly report"
          nodeSlug="weekly-report"
          nodeType={nodeType}
          orpc={orpc}
        />
      </QueryClientProvider>
    </CoreI18nProvider>,
  );
  fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Install in my agent", () => {
  it("copies a prompt that names the skill and runs `skill link` for it", async () => {
    openMenu("skill");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Install in my agent" }));
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    const { text } = copy.mock.calls[0][0];
    expect(text).toContain("Weekly report");
    expect(text).toContain("npx --yes busabase-cli@latest skill link --node-id nod_wr");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Install prompt copied", expect.anything()),
    );
  });

  it("is not offered on other node types", async () => {
    openMenu("doc");
    await screen.findByRole("menuitem", { name: /Rename/ });
    expect(screen.queryByRole("menuitem", { name: "Install in my agent" })).toBeNull();
  });

  it.each(Object.entries(coreMessagesByLocale))(
    "carries the command itself when the locator has no agent address (%s)",
    async (locale, messages) => {
      await copySkillInstallPrompt(
        {
          messages,
          locale: locale as CoreLocale,
          integration: {
            edition: "cloud",
            targetSpaceId: "spc_1",
            promptOrigin: "https://busabase.com",
          },
        },
        { target: "Target", exampleKind: "skill" },
        "nod_wr",
      );
      const { text } = copy.mock.calls[0][0];
      const command = "skill link --node-id nod_wr --space-id spc_1\n";
      expect(text).toContain(command);
      expect(text.indexOf("SETUP_SKILL.md")).toBeGreaterThan(text.indexOf(command));
    },
  );

  it("leaves the command to the skill's agent address when there is one", async () => {
    await copySkillInstallPrompt(
      {
        messages: coreMessagesByLocale["zh-CN"],
        locale: "zh-CN",
        integration: {
          edition: "cloud",
          targetSpaceId: "spc_1",
          promptOrigin: "https://busabase.com",
        },
      },
      nodeLocator({ nodeId: "nod_wr", nodeName: "周报", nodeType: "skill" }, "zh-CN"),
      "nod_wr",
    );
    expect(copy.mock.calls[0][0].text).toBe(
      "照这个网址，处理 Busabase 的 Skill「周报」：\nhttps://busabase.com/dashboard/spc_1/skill/nod_wr.skill\n\n把这个技能装到我的电脑上，以后我在任何对话里都能叫它的名字来用。",
    );
  });
});
