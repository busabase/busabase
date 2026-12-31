// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { RecordVO } from "busabase-contract/types";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { CoreI18nProvider } from "../../../i18n";
import { DashboardVisitorProvider } from "../visitor-context";
import { RecordToolbar } from "./record-dialog-toolbar";

const record = {
  id: "rec_123",
  base: {
    name: "Clients",
    nodeId: "node_clients",
    slug: "clients",
    fields: [{ slug: "company", position: 0, type: "text" }],
  },
  headCommit: { payload: { company: "Harbor Studio" } },
} as unknown as RecordVO;

const renderToolbar = (
  options: Partial<ComponentProps<typeof RecordToolbar>> = {},
  visitor: "anonymous" | "member" = "member",
) => {
  const location = memoryLocation({
    record: true,
    path: "/base/clients/rec_123?fromView=prospects",
  });
  const callbacks = {
    onReturn: vi.fn(),
    onTogglePresentation: vi.fn(),
    onEdit: vi.fn(),
    onShare: vi.fn(),
    onTogglePanel: vi.fn(),
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Router hook={location.hook} searchHook={location.searchHook}>
        <CoreI18nProvider locale="en">
          <DashboardVisitorProvider visitorKind={visitor}>
            <RecordToolbar
              {...callbacks}
              presentation="page"
              baseSlug="clients"
              record={record}
              panelOpen
              deleteDisabled={false}
              canEdit
              returnLabel="Prospects"
              breadcrumbs={[
                { href: "/home", label: "Workspace" },
                { href: "/folder/sales", label: "Sales" },
                { href: "/folder/eu", label: "Europe" },
                { href: "/folder/uk", label: "UK" },
                { href: "/base/clients/prospects", label: "Clients", isNode: true },
                { label: "Harbor Studio" },
              ]}
              {...options}
            />
          </DashboardVisitorProvider>
        </CoreI18nProvider>
      </Router>
    </QueryClientProvider>,
  );
  return { ...callbacks, location };
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openMenu = async (trigger: HTMLElement) => {
  fireEvent.keyDown(trigger, { key: "Enter" });
  return within(await screen.findByRole("menu"));
};

describe("record page toolbar", () => {
  it("uses the guarded return callback for the Base link, Back and Close", () => {
    const { onReturn, onTogglePresentation, location } = renderToolbar();
    expect(screen.getByTestId("record-page-heading").textContent).toContain("Clients");
    expect(screen.getByTestId("record-page-heading").textContent).toContain("Harbor Studio");
    expect(screen.getByRole("link", { name: "Clients" }).getAttribute("href")).toBe(
      "/base/clients/prospects",
    );
    expect(screen.queryByText("Sales")).toBeNull();
    expect(screen.getByText("Harbor Studio").getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("link", { name: "Clients" }));
    expect(location.history).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Back to Prospects" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Open as dialog" }));
    expect(onReturn).toHaveBeenCalledTimes(3);
    expect(onTogglePresentation).toHaveBeenCalledTimes(1);
  });

  it("leaves modified clicks to the browser", () => {
    const { onReturn } = renderToolbar();
    const link = screen.getByRole("link", { name: "Clients" });
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
      // Observe the event after React, then suppress jsdom's native navigation.
      let intercepted = true;
      window.addEventListener(
        "click",
        (event) => {
          intercepted = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      fireEvent.click(link, modifier);
      expect(intercepted).toBe(false);
    }
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("shows only the exit controls in edit mode", () => {
    const { onReturn } = renderToolbar({ editing: true });
    expect(screen.getByText("Edit record")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("record-back"));
    fireEvent.click(screen.getByTestId("record-close"));
    expect(onReturn).toHaveBeenCalledTimes(2);
  });

  it("on phones moves Share and Minimize to the first two menu positions and passes More as the focus target", async () => {
    vi.stubGlobal("innerWidth", 375);
    const { onShare } = renderToolbar();
    expect(screen.queryByTestId("record-share")).toBeNull();
    const more = screen.getByTestId("record-more");
    const menu = await openMenu(more);
    const items = menu.getAllByRole("menuitem");
    expect(items.slice(0, 2).map((item) => item.textContent)).toEqual(["Share", "Open as dialog"]);
    expect(menu.getByRole("menuitem", { name: "Pin to side panel" })).toBeTruthy();
    fireEvent.click(menu.getByRole("menuitem", { name: "Share" }));
    expect(onShare).toHaveBeenCalledWith(more);
  });

  it("hides member actions and the path for a standalone anonymous reader", () => {
    renderToolbar({ onReturn: undefined, onTogglePresentation: undefined }, "anonymous");
    expect(screen.getByText("Harbor Studio")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Workspace")).toBeNull();
  });

  it("omits editing for readers without a change-request grant on phones and wide screens", async () => {
    renderToolbar({ canEdit: false });
    expect(screen.queryByTestId("record-edit")).toBeNull();
    vi.stubGlobal("innerWidth", 375);
    fireEvent(window, new Event("resize"));
    const menu = await openMenu(screen.getByTestId("record-more"));
    expect(menu.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(menu.queryByRole("menuitem", { name: "Delete record" })).toBeNull();
  });
});
