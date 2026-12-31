// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesEn } from "../../../i18n/messages";
import { AgentIntegrationProvider } from "../agent-integration-context";

const setLocation = vi.fn();

vi.mock("wouter", () => ({ useLocation: () => ["/", setLocation] }));

const { CreateNodeModal } = await import("./create-node-modal");

afterEach(() => {
  cleanup();
  setLocation.mockClear();
  window.history.replaceState({}, "", "/");
});

describe("CreateNodeModal stable workspace identity", () => {
  it("targets the canonical workspace from context on a customized address", async () => {
    window.history.replaceState({}, "", "/dashboard/my-custom-slug/home");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <CoreI18nProvider locale="en">
        <QueryClientProvider client={client}>
          <AgentIntegrationProvider
            agentIntegration={{ edition: "cloud", targetSpaceId: "org_stable_workspace" }}
          >
            <CreateNodeModal
              apiClient={{} as unknown as BusabaseDashboardApiClient}
              onCreated={() => {}}
              onOpenChange={() => {}}
              open
              orpc={null}
            />
          </AgentIntegrationProvider>
        </QueryClientProvider>
      </CoreI18nProvider>,
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Let an Agent create it" }));
    // The prompt catalogue is lazy-loaded; wait for the prompts to render.
    await waitFor(() =>
      expect(screen.getByRole("tabpanel").textContent ?? "").toContain(
        "/dashboard/org_stable_workspace/home.skill?new=1",
      ),
    );
    const prompt = screen.getByRole("tabpanel").textContent ?? "";
    expect(prompt).not.toContain("my-custom-slug");
  });
});

describe("CreateNodeModal Form field support", () => {
  it("disables creation for a required whiteboard Base and recovers on a valid Base", async () => {
    const createNodeChangeRequest = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const orpc = {
      bases: {
        list: {
          queryOptions: () => ({
            queryKey: ["bases", "create-node-support"],
            queryFn: async () => [
              {
                id: "base-required-whiteboard",
                name: "Needs whiteboard",
                fields: [
                  { id: "title-1", slug: "title", name: "Title", type: "text", required: true },
                  {
                    id: "drawing-1",
                    slug: "drawing",
                    name: "Drawing",
                    type: "whiteboard",
                    required: true,
                  },
                ],
              },
              {
                id: "base-supported",
                name: "Supported Base",
                fields: [
                  { id: "title-2", slug: "title", name: "Title", type: "text", required: true },
                ],
              },
            ],
          }),
        },
      },
    } as unknown as BusabaseQueryUtils;
    render(
      <CoreI18nProvider locale="en">
        <QueryClientProvider client={queryClient}>
          <CreateNodeModal
            apiClient={{ createNodeChangeRequest } as unknown as BusabaseDashboardApiClient}
            onCreated={() => {}}
            onOpenChange={() => {}}
            open
            orpc={orpc}
          />
        </QueryClientProvider>
      </CoreI18nProvider>,
    );
    if (!screen.queryByRole("button", { name: /^Form/ })) {
      fireEvent.click(screen.getByRole("button", { name: /More types/ }));
    }
    fireEvent.click(screen.getByRole("button", { name: /^Form/ }));
    fireEvent.change(screen.getByPlaceholderText("Form name"), {
      target: { value: "Intake" },
    });
    const create = screen.getByRole("button", { name: coreMessagesEn.createNode.createNow });
    const picker = await screen.findByRole("combobox");
    fireEvent.change(picker, { target: { value: "base-required-whiteboard" } });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "make the whiteboard optional",
    );
    expect((create as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(create);
    expect(createNodeChangeRequest).not.toHaveBeenCalled();
    fireEvent.change(picker, { target: { value: "base-supported" } });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("CreateNodeModal at each permission level", () => {
  const renderAt = (level: "changeRequest" | "write", parent?: { id: string; name: string }) =>
    render(
      <CoreI18nProvider locale="en">
        <QueryClientProvider client={new QueryClient()}>
          <CreateNodeModal
            apiClient={{} as unknown as BusabaseDashboardApiClient}
            onCreated={() => {}}
            onOpenChange={() => {}}
            open
            orpc={null}
            parent={parent}
            submitPermissionLevel={level}
          />
        </QueryClientProvider>
      </CoreI18nProvider>,
    );

  it("tells someone who may only propose that approval comes first", () => {
    renderAt("changeRequest");
    expect(screen.getByText(coreMessagesEn.createNode.descriptionRequest)).toBeTruthy();
    expect(screen.queryByText(coreMessagesEn.createNode.description)).toBeNull();
    expect(screen.queryByRole("button", { name: coreMessagesEn.createNode.createNow })).toBeNull();
  });

  it("says the same inside a folder", () => {
    renderAt("changeRequest", { id: "nod_1", name: "Plans" });
    expect(screen.getByText(/inside "Plans" once someone approves it/)).toBeTruthy();
  });

  it("keeps offering both ways to someone who may write", () => {
    renderAt("write");
    expect(screen.getByText(coreMessagesEn.createNode.description)).toBeTruthy();
    expect(screen.getByRole("button", { name: coreMessagesEn.createNode.createNow })).toBeTruthy();
  });
});

/**
 * The Agent tab's wrapper around `AgentPromptsView` must scroll, not clip,
 * once content (the scenario/capability list, or an expanded target picker)
 * outgrows the row `TabsContent` leaves for it on a narrow viewport where
 * `AgentPromptsView` has no `sm:` height cap of its own — see the layout
 * comment in `create-node-modal.tsx`. `orpc={null}` keeps this a pure layout
 * check: no fetch, no Ask Agent action, just the tab shell and
 * `AgentPromptsView`'s built-in defaults.
 */
describe("CreateNodeModal Agent tab overflow", () => {
  it("scrolls the Agent tab body instead of clipping it", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <CoreI18nProvider locale="en">
        <QueryClientProvider client={client}>
          <CreateNodeModal
            apiClient={{} as unknown as BusabaseDashboardApiClient}
            onCreated={() => {}}
            onOpenChange={() => {}}
            open
            orpc={null}
          />
        </QueryClientProvider>
      </CoreI18nProvider>,
    );

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Let an Agent create it" }));

    const panel = screen.getByRole("tabpanel");
    // Scoped to a direct child of the tabpanel, since `AgentPromptsView`'s own
    // preview pane legitimately keeps its own internal `overflow-hidden` for
    // unrelated reasons — same scoping the dialog's equivalent test uses.
    const scrollBody = panel.querySelector(":scope > div.min-h-0");
    expect(scrollBody?.className).toContain("overflow-y-auto");
    expect(scrollBody?.className).not.toContain("overflow-hidden");
  });
});
