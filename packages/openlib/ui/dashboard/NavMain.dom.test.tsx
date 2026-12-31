/**
 * @vitest-environment jsdom
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SidebarProvider } from "kui/sidebar";
import { Folder, LogIn } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  it("skips equivalent large preview trees but updates an open nested preview", () => {
    const Label = vi.fn(() => <span>Workspace</span>);
    const renderPreview = vi.fn((version: string) => <span>{version}</span>);
    const tree = (lastVersion: string) => {
      const items = Array.from({ length: 100 }, (_, index) => {
        const version = index === 99 ? lastVersion : "original";
        return {
          title: `Doc ${index}`,
          url: `/doc/${index}`,
          preview: () => renderPreview(version),
          previewKey: version,
        };
      });
      const folder = { title: "Folder", url: "/folder", isActive: true, items };
      return <NavMain items={[{ label: "Workspace", labelSlot: <Label />, items: [folder] }]} />;
    };
    vi.useFakeTimers();
    try {
      const view = render(tree("original"), { wrapper: SidebarProvider });
      expect(Label).toHaveBeenCalledTimes(1);
      view.rerender(tree("original"));
      expect(Label).toHaveBeenCalledTimes(1);
      expect(renderPreview).not.toHaveBeenCalled();
      const trigger = rowOf("/doc/99").querySelector("a");
      if (!trigger) throw new Error("Missing nested preview trigger");
      fireEvent.pointerOver(trigger);
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByRole("tooltip").textContent).toBe("original");
      view.rerender(tree("updated"));
      expect(Label).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("tooltip").textContent).toBe("updated");
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits independently on each preview and dismisses it on Escape", () => {
    vi.useFakeTimers();
    try {
      mount([
        {
          title: "Folder",
          url: "/folder",
          preview: "Folder preview",
          isActive: true,
          items: [{ title: "Nested", url: "/nested", preview: "Nested preview" }],
        },
        { title: "Top", url: "/top", preview: "Top preview" },
      ]);
      const folder = screen.getByRole("link", { name: "Folder" });
      expect(folder.hasAttribute("title")).toBe(false);
      fireEvent.pointerOver(folder);
      act(() => vi.advanceTimersByTime(500));
      fireEvent.pointerOut(folder);
      const nested = screen.getByRole("link", { name: "Nested" });
      fireEvent.pointerOver(nested);
      act(() => vi.advanceTimersByTime(500));
      expect(screen.queryByRole("tooltip")).toBeNull();
      act(() => vi.advanceTimersByTime(500));
      expect(screen.getByRole("tooltip").textContent).toBe("Nested preview");
      fireEvent.pointerOut(nested);
      fireEvent.pointerLeave(nested);
      expect(screen.getByRole("tooltip").textContent).toBe("Nested preview");
      fireEvent.pointerMove(document.body, { clientX: 500, clientY: 500 });
      expect(screen.queryByRole("tooltip")).toBeNull();
      const top = screen.getByRole("link", { name: "Top" });
      fireEvent.pointerOver(top);
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByRole("tooltip").textContent).toBe("Top preview");
      fireEvent.keyDown(top, { key: "Escape" });
      expect(screen.queryByRole("tooltip")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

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

  it("marks the row of the open page, also when another page's address is below it", () => {
    const marked = () =>
      [...document.querySelectorAll("[data-nav-url]")]
        .filter(
          (row) => row.querySelector('[data-active="true"]') || row.matches('[data-active="true"]'),
        )
        .map((row) => row.getAttribute("data-nav-url"));
    const inbox = { title: "Inbox", url: "/inbox" };
    const changes = { title: "Change requests", url: "/change-requests" };
    mount([inbox, changes], "/inbox/crq1");
    expect(marked()).toEqual(["/inbox"]);
    cleanup();
    mount(
      [
        { ...inbox, isCurrent: false },
        { ...changes, isCurrent: true },
      ],
      "/inbox/crq1",
    );
    expect(marked()).toEqual(["/change-requests"]);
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

  /** Two presses on `target`, `gap` ms apart, then the browser's `dblclick`. */
  const doubleClick = (target: Element, gap = 100) => {
    const press = (detail: number, at: number) => {
      const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail });
      Object.defineProperty(event, "timeStamp", { value: at });
      fireEvent(target, event);
      return event;
    };
    press(1, 1000);
    const second = press(2, 1000 + gap);
    fireEvent.doubleClick(target);
    return second;
  };

  const doubleClickRows = () => {
    const onRowDoubleClick = vi.fn();
    mount([
      { title: "Sales", url: "/folder/sales", icon: Folder, items: [], onRowDoubleClick },
      { title: "Price list", url: "/doc/price", onRowDoubleClick },
    ]);
    return onRowDoubleClick;
  };

  it("runs a row's double-click without selecting text, and a single click does not run it", () => {
    const onRowDoubleClick = doubleClickRows();
    fireEvent.click(rowOf("/folder/sales"));
    expect(onRowDoubleClick).not.toHaveBeenCalled();

    expect(doubleClick(screen.getByText("Sales")).defaultPrevented).toBe(true);
    expect(onRowDoubleClick).toHaveBeenCalledTimes(1);

    doubleClick(screen.getByText("Price list"));
    expect(onRowDoubleClick).toHaveBeenCalledTimes(2);
  });

  it("ignores two presses that are too far apart to be a deliberate double-click", () => {
    const onRowDoubleClick = doubleClickRows();
    doubleClick(screen.getByText("Sales"), 300);
    expect(onRowDoubleClick).not.toHaveBeenCalled();
  });

  it("ignores a double-click on the expand arrow", () => {
    const onRowDoubleClick = doubleClickRows();
    const arrow = rowOf("/folder/sales").querySelector("button");
    if (!arrow) throw new Error("no expand arrow");
    doubleClick(arrow);
    expect(onRowDoubleClick).not.toHaveBeenCalled();
  });
});

describe("NavMain scrolls the row you navigated to into view", () => {
  const LEAF = "/doc/leaf";
  const tree = (withLeaf: boolean): NavGroup[] => [
    {
      label: "Workspace",
      items: [
        { title: "Projects", url: "/folder/projects", icon: Folder, items: [] },
        ...(withLeaf ? [{ title: "Leaf", url: LEAF }] : []),
      ],
    },
  ];

  /** Mounts at `LEAF`; `load()` later adds the row, as a slow lazy fetch would. */
  const mountTree = (withLeaf: boolean) => {
    const location = memoryLocation({ path: LEAF });
    const ui = (leaf: boolean) => (
      <SidebarProvider>
        <Router hook={location.hook} searchHook={location.searchHook}>
          <NavMain items={tree(leaf)} />
        </Router>
      </SidebarProvider>
    );
    const view = render(ui(withLeaf));
    return { load: () => view.rerender(ui(true)) };
  };

  const scrolled = vi.fn();
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const originalElementFromPoint = document.elementFromPoint;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    scrolled.mockReset();
    Element.prototype.scrollIntoView = scrolled;
    // jsdom has no layout, so nothing is "painted" at any point: the row always
    // reads as off-screen, and every check that finds it would scroll to it.
    document.elementFromPoint = () => null;
  });

  afterEach(() => {
    vi.useRealTimers();
    Element.prototype.scrollIntoView = originalScrollIntoView;
    document.elementFromPoint = originalElementFromPoint;
  });

  it("scrolls to a row that is already there", () => {
    mountTree(true);
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it("still scrolls to a row that only loads after several seconds", async () => {
    const { load } = mountTree(false);
    await vi.advanceTimersByTimeAsync(6000);
    expect(scrolled).not.toHaveBeenCalled();
    load();
    await vi.advanceTimersByTimeAsync(100);
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it("stops watching once the user scrolls the sidebar themselves", async () => {
    const { load } = mountTree(false);
    await vi.advanceTimersByTimeAsync(1000);
    fireEvent.wheel(rowOf("/folder/projects"));
    load();
    await vi.advanceTimersByTimeAsync(100);
    expect(scrolled).not.toHaveBeenCalled();
  });

  /** A real DOM change inside the tree, as a folder's children arriving would make. */
  const mutateTree = () => {
    rowOf(LEAF).parentElement?.appendChild(document.createElement("span"));
  };

  it("keeps correcting while the tree settles, then stops a few seconds after the row appeared", async () => {
    mountTree(true);
    expect(scrolled).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    mutateTree();
    await vi.advanceTimersByTimeAsync(100);
    expect(scrolled).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3000);
    mutateTree();
    await vi.advanceTimersByTimeAsync(100);
    expect(scrolled).toHaveBeenCalledTimes(2);
  });
});
