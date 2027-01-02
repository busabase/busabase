// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  type BusabaseQueryUtils,
  createBusabaseQueryUtils,
} from "busabase-contract/api-client/react-query";
import type { NodeDetailVO } from "busabase-contract/contract/node-detail-schemas";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { IdentityCardsProvider } from "../../people/components/identity-cards";
import { useRegisterTopbarNodeInfo } from "../hooks/use-register-topbar-node-info";
import { useTopbarNodeInfoStore } from "../store/topbar-node-info-store";
import { BusabaseTopbarBreadcrumb } from "./topbar";

const messages = coreMessagesByLocale.en;

const detail: NodeDetailVO = {
  type: "doc",
  body: "",
  storagePrefix: "busabase/nodes/nod_handbook/doc/",
  node: {
    id: "nod_handbook",
    parentId: null,
    type: "doc",
    slug: "handbook",
    name: "Handbook",
    description: "Team reference",
    metadata: {},
    settings: {},
    explicitVisibility: null,
    icon: null,
    position: 0,
    createdAt: "2026-09-15T00:00:00.000Z",
    updatedAt: "2026-09-15T00:00:00.000Z",
    baseId: null,
    children: [],
  },
};

const orpc = {
  nodes: {
    get: {
      queryOptions: () => ({
        queryKey: ["nodes", "get", detail.node.id],
        queryFn: async () => detail,
      }),
    },
    share: {
      get: {
        queryOptions: () => ({
          queryKey: ["nodes", "share", "get", detail.node.id],
          queryFn: async () => null,
        }),
      },
    },
    list: { queryOptions: () => ({ queryKey: ["nodes", "list"] }) },
    updateSettings: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    createChangeRequest: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
  },
  activity: {
    listForNode: {
      queryOptions: () => ({
        queryKey: ["activity", "listForNode", detail.node.id],
        queryFn: async () => [],
      }),
    },
  },
} as unknown as BusabaseQueryUtils;

/** Stands in for a node-detail view: registers, and nothing else. */
function RegisterProbe({
  description,
  enabled = true,
  name = "Handbook",
}: {
  description?: string | null;
  enabled?: boolean;
  name?: string;
}) {
  useRegisterTopbarNodeInfo(
    {
      description,
      nodeId: detail.node.id,
      nodeName: name,
      nodeSlug: detail.node.slug,
      nodeType: "doc",
      orpc,
    },
    enabled,
  );
  return null;
}

function renderTopbar(children: ReactNode, label = "Handbook") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CoreI18nProvider locale="en">
        <Router>
          <IdentityCardsProvider orpc={createBusabaseQueryUtils("/api/rpc")}>
            {children}
            <div data-testid="topbar">
              <BusabaseTopbarBreadcrumb
                items={[{ href: "/home", label: "Workspace" }, { label }]}
              />
            </div>
          </IdentityCardsProvider>
        </Router>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  delete detail.attribution;
  useTopbarNodeInfoStore.getState().setInfo(null);
});

describe("topbar node info slot", () => {
  it("shows no Info button until a detail view registers one", () => {
    renderTopbar(null);

    expect(screen.queryByRole("button", { name: messages.nodeDetail.details })).toBeNull();
  });

  it("renders the Info button beside the current breadcrumb item once registered", async () => {
    renderTopbar(<RegisterProbe description="Team reference" />);

    const button = await screen.findByRole("button", { name: messages.nodeDetail.details });
    const currentItem = screen
      .getByTestId("topbar")
      .querySelector("[data-topbar-current-item]") as HTMLElement | null;
    expect(currentItem?.textContent).toBe("Handbook");
    // Against the node's name, not pushed to the far end of the topbar row.
    expect(currentItem?.parentElement?.contains(button)).toBe(true);
  });

  it("renders the node description outside the topbar stacking context", async () => {
    renderTopbar(<RegisterProbe description="Team reference" />);

    const button = await screen.findByRole("button", { name: messages.nodeDetail.details });
    fireEvent.focus(button);

    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Team reference");
    expect(screen.getByTestId("topbar").contains(tooltip)).toBe(false);
  });

  it("falls back to the generic label instead of an empty tooltip", async () => {
    renderTopbar(<RegisterProbe description="   " />);

    const button = await screen.findByRole("button", { name: messages.nodeDetail.details });
    fireEvent.focus(button);

    // A whitespace-only description must not produce a blank bubble.
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe(messages.nodeDetail.details);
  });

  it("opens the node settings dialog on its Info tab when clicked", async () => {
    renderTopbar(<RegisterProbe description="Team reference" />);

    fireEvent.click(await screen.findByRole("button", { name: messages.nodeDetail.details }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(messages.nodeSettings.dialogTitle);
    // Info is the active tab, not General: the rail marks it, and its
    // read-only property list is what is rendered in the pane.
    expect(screen.getByRole("button", { name: messages.nodeSettings.tabInfo }).className).toContain(
      "bg-accent",
    );
    await waitFor(() => {
      expect(screen.getAllByText(messages.common.slug).length).toBeGreaterThan(0);
    });
    expect(screen.getByText(messages.common.created)).toBeTruthy();
    expect(screen.getByText(messages.common.updated)).toBeTruthy();
    expect(screen.getByText(detail.node.id)).toBeTruthy();
    expect(screen.getByText(messages.nodeDetail.workspaceRoot)).toBeTruthy();
    expect(screen.getAllByText("2026", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getByText(messages.nodeDetail.recentActivity)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole("dialog").textContent ?? "").toContain(
        messages.nodeDetail.activityEmptyBody,
      );
    });
  });

  it("does not let a disabled instance claim or clear the slot", async () => {
    // The page's own view registers; a side-panel/keep-alive twin stays mounted
    // with `enabled: false` and must not overwrite or clear that registration.
    const view = renderTopbar(
      <>
        <RegisterProbe description="Team reference" />
        <RegisterProbe description="Pinned copy" enabled={false} name="Pinned Handbook" />
      </>,
    );

    await screen.findByRole("button", { name: messages.nodeDetail.details });
    expect(useTopbarNodeInfoStore.getState().info?.description).toBe("Team reference");
    expect(useTopbarNodeInfoStore.getState().info?.nodeName).toBe("Handbook");

    view.unmount();
    expect(useTopbarNodeInfoStore.getState().info).toBeNull();
  });

  it("shows the creator and latest editor and leads to their pages", async () => {
    detail.attribution = {
      createdBy: "alice",
      createdByUser: { id: "alice", name: "Alice", email: null, image: null },
      updatedBy: "bob",
      updatedByUser: { id: "bob", name: "Bob", email: null, image: null },
    };
    renderTopbar(<RegisterProbe />);
    fireEvent.click(await screen.findByRole("button", { name: messages.nodeDetail.details }));

    expect(await screen.findByText(messages.fieldTypes.created_by)).toBeTruthy();
    expect(screen.getByText(messages.fieldTypes.updated_by)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Alice" }).getAttribute("href")).toBe("/members/alice");
    expect(screen.getByRole("link", { name: "Bob" }).getAttribute("href")).toBe("/members/bob");
  });

  it("shows unknown identities without inventing a clickable member", async () => {
    detail.attribution = {
      createdBy: null,
      createdByUser: null,
      updatedBy: null,
      updatedByUser: null,
    };
    renderTopbar(<RegisterProbe />);
    fireEvent.click(await screen.findByRole("button", { name: messages.nodeDetail.details }));

    await waitFor(() => expect(screen.getAllByText(messages.identity.unknownUser)).toHaveLength(2));
    expect(screen.queryByRole("button", { name: messages.identity.unknownUser })).toBeNull();
  });

  it("clears the slot when the registering view unmounts", async () => {
    const view = renderTopbar(<RegisterProbe description="Team reference" />);
    await screen.findByRole("button", { name: messages.nodeDetail.details });

    view.unmount();

    expect(useTopbarNodeInfoStore.getState().info).toBeNull();
  });

  it("sits against the node crumb, not the last one, on a Base view route", async () => {
    // `/base/blog/ready-to-publish` reads Workspace › Posts › Ready to publish.
    // Hanging the Info button off the LAST crumb would put it against the view
    // name while opening the settings of the Base — so it follows `isNode`.
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <CoreI18nProvider locale="en">
          <Router>
            <RegisterProbe description="Team reference" name="Posts" />
            <div data-testid="topbar">
              <BusabaseTopbarBreadcrumb
                items={[
                  { href: "/home", label: "Workspace" },
                  { href: "/base/blog", isNode: true, label: "Posts" },
                  { label: "Ready to publish" },
                ]}
              />
            </div>
          </Router>
        </CoreI18nProvider>
      </QueryClientProvider>,
    );

    const button = await screen.findByRole("button", { name: messages.nodeDetail.details });
    const marked = screen
      .getByTestId("topbar")
      .querySelector("[data-topbar-current-item]") as HTMLElement | null;
    // The marker — and the e2e suite's "which node am I on" hook — names the
    // Base, never the view.
    expect(marked?.textContent).toBe("Posts");
    expect(marked?.closest("li")?.contains(button)).toBe(true);
    // And the emphasis goes with it: the view name stays muted path text.
    expect(marked?.className).toContain("font-semibold");
  });

  it("stays hidden while the node route is not active", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CoreI18nProvider locale="en">
          <Router>
            <RegisterProbe description="Team reference" />
            <BusabaseTopbarBreadcrumb items={[{ label: "Handbook" }]} showNodeInfo={false} />
          </Router>
        </CoreI18nProvider>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("button", { name: messages.nodeDetail.details })).toBeNull();
  });
});
