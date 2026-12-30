/**
 * @vitest-environment jsdom
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SidebarProvider, useSidebar } from "kui/sidebar";
import { Plus } from "lucide-react";
import { afterEach, describe, expect, it } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { AppSidebar } from "./AppSidebar";

// kui's sidebar asks for the mobile breakpoint through `matchMedia`, which jsdom lacks.
globalThis.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof globalThis.matchMedia;
// NavMain looks up the active row with `CSS.escape`, which jsdom lacks.
globalThis.CSS ??= {} as typeof CSS;
globalThis.CSS.escape ??= (value: string) => value.replace(/["\\]/g, "\\$&");

function Probe() {
  const { openMobile, setOpenMobile } = useSidebar();
  return (
    <>
      <button type="button" onClick={() => setOpenMobile(true)}>
        open drawer
      </button>
      <span data-testid="drawer">{String(openMobile)}</span>
    </>
  );
}

function mount(path: string) {
  const location = memoryLocation({ path });
  render(
    <SidebarProvider>
      <Router hook={location.hook} searchHook={location.searchHook}>
        <AppSidebar
          hideUserMenu
          mobileSidebarLabels={{ title: "Menu", description: "Navigation" }}
          onSignOut={() => {}}
          user={{ name: "", email: "", avatar: "" }}
        />
        <Probe />
      </Router>
    </SidebarProvider>,
  );
  fireEvent.click(screen.getByText("open drawer"));
  return location;
}

const drawer = () => screen.getByTestId("drawer").textContent;

afterEach(cleanup);

describe("AppSidebar on a phone", () => {
  it("closes an open drawer when the route's path changes", () => {
    const location = mount("/folder/a");
    expect(drawer()).toBe("true");
    act(() => location.navigate("/base/b"));
    expect(drawer()).toBe("false");
  });

  it("leaves an open drawer alone when only the query string changes", () => {
    const location = mount("/base/b/grid-view");
    expect(drawer()).toBe("true");
    act(() => location.navigate("/base/b/grid-view?filter=open"));
    expect(drawer()).toBe("true");
  });

  it("lets the toggle open the drawer again after it closed", () => {
    const location = mount("/folder/a");
    act(() => location.navigate("/doc/c"));
    expect(drawer()).toBe("false");
    fireEvent.click(screen.getByText("open drawer"));
    expect(drawer()).toBe("true");
  });
});

describe("AppSidebar spacing under the header", () => {
  it("tightens the header and the first nav group only", () => {
    const { container } = render(
      <SidebarProvider>
        <Router hook={memoryLocation({ path: "/elsewhere" }).hook}>
          <AppSidebar
            hideUserMenu
            navMain={[
              {
                label: "First",
                headerAction: Plus,
                headerActionTitle: "Add to first",
                items: [{ title: "Home", url: "/home" }],
              },
              {
                label: "Second",
                headerAction: Plus,
                headerActionTitle: "Add to second",
                items: [{ title: "Docs", url: "/docs" }],
              },
            ]}
            onSignOut={() => {}}
            user={{ name: "", email: "", avatar: "" }}
          />
        </Router>
      </SidebarProvider>,
    );
    const classesOf = (element: Element | null) => [...(element?.classList ?? [])];
    const [first, second] = container.querySelectorAll('[data-sidebar="group"]');

    expect(classesOf(container.querySelector('[data-sidebar="header"]'))).toContain("pb-1");
    expect(classesOf(first)).toContain("pt-1");
    expect(classesOf(second)).not.toContain("pt-1");
    // The "+" is positioned against the group, so it has to move up with the label.
    expect(classesOf(screen.getByTitle("Add to first"))).toContain("top-1");
    expect(classesOf(screen.getByTitle("Add to second"))).toContain("top-2");
  });
});
