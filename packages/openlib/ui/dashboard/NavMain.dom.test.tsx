/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SidebarProvider } from "kui/sidebar";
import { Folder, LogIn } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { NavMain } from "./NavMain";
import type { NavGroup, NavItem } from "./types";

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
// NavMain scrolls the active row into view with `CSS.escape`, which jsdom lacks.
globalThis.CSS ??= {} as typeof CSS;
globalThis.CSS.escape ??= (value: string) => value.replace(/["\\]/g, "\\$&");

const mount = (items: NavItem[], path = "/") => {
  const location = memoryLocation({ path, record: true });
  const groups: NavGroup[] = [{ label: "Workspace", items }];
  const view = render(
    <SidebarProvider>
      <Router hook={location.hook} searchHook={location.searchHook}>
        <NavMain items={groups} />
      </Router>
    </SidebarProvider>,
  );
  return { location, view };
};

/** The row container (`data-nav-url`) of the row titled `title`. */
const rowOf = (url: string) => {
  const row = document.querySelector(`[data-nav-url="${url}"]`);
  if (!row) throw new Error(`no row for ${url}`);
  return row as HTMLElement;
};

afterEach(cleanup);

describe("NavMain row extras are opt-in", () => {
  it("renders a row without them exactly as before: its + and no extra control", () => {
    const onAddChild = vi.fn();
    mount([
      { title: "Projects", url: "/folder/projects", icon: Folder, items: [], onAddChild },
      { title: "Notes", url: "/doc/notes", onAddChild },
    ]);
    expect(document.querySelectorAll("[data-nav-row-action]")).toHaveLength(0);
    const plusButtons = screen.getAllByTitle("New");
    expect(plusButtons).toHaveLength(2);
    fireEvent.click(plusButtons[0] as HTMLElement);
    expect(onAddChild).toHaveBeenCalledTimes(1);

    // No double-click behavior unless a row asks for it: the second press of a
    // double-click is left alone (text selection, the browser's default).
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 2 });
    rowOf("/folder/projects").dispatchEvent(press);
    expect(press.defaultPrevented).toBe(false);
  });

  it("draws a row action in the hover cluster and runs it", () => {
    const onSelect = vi.fn();
    const { location } = mount([
      {
        title: "Sales",
        url: "/folder/sales",
        icon: Folder,
        items: [],
        rowAction: { icon: LogIn, title: "Enter", onSelect },
      },
      {
        title: "CRM",
        url: "/folder/crm",
        icon: Folder,
        items: [],
        rowAction: { icon: LogIn, title: "Enter", href: "/f/crm" },
      },
    ]);
    expect(screen.queryAllByTitle("New")).toHaveLength(0);
    const enterButtons = screen.getAllByTitle("Enter");
    expect(enterButtons).toHaveLength(2);
    fireEvent.click(enterButtons[0] as HTMLElement);
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent.click(enterButtons[1] as HTMLElement);
    expect(location.history?.at(-1)).toBe("/f/crm");
  });

  it("runs a row's double-click without selecting text, and a single click does not run it", () => {
    const onRowDoubleClick = vi.fn();
    mount([
      { title: "Sales", url: "/folder/sales", icon: Folder, items: [], onRowDoubleClick },
      { title: "Price list", url: "/doc/price", onRowDoubleClick },
    ]);
    const folderRow = rowOf("/folder/sales");
    fireEvent.click(folderRow);
    expect(onRowDoubleClick).not.toHaveBeenCalled();

    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 2 });
    folderRow.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    fireEvent.doubleClick(folderRow);
    expect(onRowDoubleClick).toHaveBeenCalledTimes(1);

    fireEvent.doubleClick(rowOf("/doc/price"));
    expect(onRowDoubleClick).toHaveBeenCalledTimes(2);
  });
});
