// @vitest-environment jsdom

/**
 * The sidebar's Workspace filter inside folder mode.
 *
 * Folder mode is a SCOPE for the same menu, not a second sidebar: the same
 * dropdown sits where "Workspace ▾" does in the whole space, its first option
 * is named for the folder, and every other option lists only what is under the
 * folder — however deep, not just the levels the lazy tree has loaded.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { NodeVO } from "busabase-contract/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import type { CoreLocale } from "../../../i18n/locales";
import { createKnownNodeCache, knownNodeCacheScope } from "../helpers/known-node-cache";
import { BusabaseDashboardShell } from "./dashboard-shell";
import { BusabaseFolderModeRouter } from "./folder-mode-router";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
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
globalThis.CSS ??= { escape: (value: string) => value } as unknown as typeof globalThis.CSS;
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
document.elementFromPoint ??= () => null;

/** The query of the address, as wouter hands it out: without its question mark. */
let search = "";
const useStaticSearch = () => search;

const nodeVO = (
  overrides: Partial<NodeVO> & Pick<NodeVO, "id" | "slug" | "name" | "type">,
): NodeVO => ({
  baseId: null,
  children: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  description: "",
  explicitVisibility: null,
  icon: null,
  metadata: {},
  parentId: null,
  position: 0,
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

// Sales Kit › Decks › Archive › (Deep Deck, Deep Calculator) — the last level
// is NOT in the loaded tree (Archive reports children it has not fetched), so
// only the server can say those two are inside the folder.
const DOC_IN = nodeVO({
  id: "nd_doc_in",
  name: "Pitch Notes",
  slug: "pitch-notes",
  type: "doc",
  parentId: "nd_sales",
});
const ARCHIVE = nodeVO({
  id: "nd_archive",
  name: "Archive",
  slug: "archive",
  type: "folder",
  parentId: "nd_decks",
  hasChildren: true,
});
const DECKS = nodeVO({
  id: "nd_decks",
  name: "Decks",
  slug: "decks",
  type: "folder",
  parentId: "nd_sales",
  children: [ARCHIVE],
  hasChildren: true,
});
const SALES = nodeVO({
  id: "nd_sales",
  name: "Sales Kit",
  slug: "sales-kit",
  type: "folder",
  parentId: "nd_root",
  children: [DOC_IN, DECKS],
  hasChildren: true,
});
const DOC_OUT = nodeVO({
  id: "nd_doc_out",
  name: "Payroll Memo",
  slug: "payroll-memo",
  type: "doc",
  parentId: "nd_finance",
});
const FINANCE = nodeVO({
  id: "nd_finance",
  name: "Finance",
  slug: "finance",
  type: "folder",
  parentId: "nd_root",
  children: [DOC_OUT],
  hasChildren: true,
});
// The space's system root, which the sidebar unwraps (see `getSidebarTopLevelNodes`).
const ROOT = nodeVO({
  id: "nd_root",
  name: "Root",
  slug: "root",
  type: "folder",
  children: [SALES, FINANCE],
  hasChildren: true,
});
const DEEP_DOC = nodeVO({
  id: "nd_deep_doc",
  name: "Deep Deck",
  slug: "deep-deck",
  type: "doc",
  parentId: "nd_archive",
});
const DEEP_APP = nodeVO({
  id: "nd_deep_app",
  name: "Deep Calculator",
  slug: "deep-calculator",
  type: "airapp",
  parentId: "nd_archive",
});
const APP_OUT = nodeVO({
  id: "nd_app_out",
  name: "Budget App",
  slug: "budget-app",
  type: "airapp",
  parentId: "nd_finance",
});

const listCalls: unknown[] = [];
const agentListCalls: unknown[] = [];
let agentConnections: unknown[] = [];

const stubOrpc = () =>
  ({
    nodes: {
      ancestors: {
        queryOptions: ({ input }: { input: { nodeId: string } }) => ({
          queryKey: ["nodes", "ancestors", input.nodeId],
          queryFn: async () => ({ ancestorIds: [], ancestors: [] }),
        }),
      },
      listFavorites: {
        queryOptions: () => ({ queryKey: ["nodes", "listFavorites"], queryFn: async () => [] }),
      },
      toggleFavorite: { mutationOptions: () => ({ mutationFn: async () => ({ ok: true }) }) },
      list: {
        queryOptions: ({ input }: { input: { types: string[]; parentId?: string } }) => {
          listCalls.push(input);
          return {
            queryKey: ["nodes", "list", input],
            // The server's answer: the whole space, or the folder's subtree.
            queryFn: async () =>
              [DEEP_APP, APP_OUT].filter(
                (node) =>
                  input.types.includes(node.type) && (!input.parentId || node.id === "nd_deep_app"),
              ),
          };
        },
      },
      share: {
        list: {
          queryOptions: () => ({
            queryKey: ["nodes", "share", "list"],
            queryFn: async () => [
              { nodeId: "nd_deep_doc", name: "Deep Deck", slug: "deep-deck", type: "doc" },
              { nodeId: "nd_doc_out", name: "Payroll Memo", slug: "payroll-memo", type: "doc" },
            ],
          }),
        },
      },
      updateSettings: { mutationOptions: () => ({ mutationFn: async () => ({ ok: true }) }) },
      createChangeRequest: {
        mutationOptions: () => ({ mutationFn: async () => ({ status: "merged" }) }),
      },
      icon: {
        createUploadUrl: { mutationOptions: () => ({ mutationFn: async () => ({}) }) },
        confirm: { mutationOptions: () => ({ mutationFn: async () => ({}) }) },
      },
    },
    agents: {
      connections: {
        list: {
          queryOptions: ({ input }: { input: { scope: string } }) => {
            agentListCalls.push(input);
            return {
              queryKey: ["agents", "connections", "list", input],
              queryFn: async () => agentConnections,
            };
          },
        },
      },
    },
    folderFocus: {
      get: {
        queryOptions: () => ({
          queryKey: ["folderFocus", "get"],
          queryFn: async () => ({
            focusFolder: { id: "nd_sales", slug: "sales-kit", name: "Sales Kit", icon: null },
            chosen: true,
            defaultFolder: null,
            mine: { pinned: [], active: [], recent: [] },
          }),
        }),
      },
      set: { mutationOptions: () => ({ mutationFn: async () => ({}) }) },
      setDefault: { mutationOptions: () => ({ mutationFn: async () => ({}) }) },
      subtree: {
        queryOptions: ({ input }: { input: { folderNodeId: string } }) => ({
          queryKey: ["folderFocus", "subtree", input.folderNodeId],
          queryFn: async () => ({
            nodeIds: ["nd_doc_in", "nd_decks", "nd_archive", "nd_deep_doc", "nd_deep_app"],
            truncated: false,
          }),
        }),
      },
    },
  }) as unknown as BusabaseQueryUtils;

function renderShell(
  location: string,
  locale: CoreLocale = "en",
  navigate: (path: string) => void = () => undefined,
  waitingCount = 0,
) {
  const useLocation = (): [string, (path: string) => void] => [location, navigate];
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Router hook={useLocation} searchHook={useStaticSearch}>
        <BusabaseFolderModeRouter>
          <BusabaseDashboardShell
            waitingCount={waitingCount}
            chrome={{
              hideUserMenu: true,
              onSignOut: () => undefined,
              user: { avatar: "", email: "tester@example.com", name: "Tester" },
            }}
            locale={locale}
            nodes={[ROOT]}
            onCreateClick={() => undefined}
            onSearchClick={() => undefined}
            orpc={stubOrpc()}
            submitPermissionLevel="manage"
          >
            <span />
          </BusabaseDashboardShell>
        </BusabaseFolderModeRouter>
      </Router>
    </QueryClientProvider>,
  );
}

const sidebarNav = () => {
  const nav = document.querySelector("[data-busabase-sidebar-nav]");
  if (!nav) throw new Error("no sidebar nav");
  return nav as HTMLElement;
};

const filterTrigger = (name: string) => screen.getByRole("button", { name });

/** Open the Workspace filter and list (or pick) its options. */
async function openFilterMenu(triggerName: string): Promise<HTMLElement> {
  const trigger = filterTrigger(triggerName);
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(trigger);
  return waitFor(() => {
    const menu = document.querySelector('[role="menu"]');
    if (!menu) throw new Error("menu did not open");
    return menu as HTMLElement;
  });
}

async function pickFilter(triggerName: string, option: string) {
  const menu = await openFilterMenu(triggerName);
  fireEvent.click(within(menu).getByRole("menuitem", { name: option }));
}

const visit = (node: NodeVO, at: string) =>
  createKnownNodeCache(knownNodeCacheScope("local")).recordVisit(
    {
      id: node.id,
      type: node.type,
      name: node.name,
      slug: node.slug,
      path: `/${node.type}/${node.slug}`,
    },
    at,
  );

beforeEach(() => {
  listCalls.length = 0;
  agentListCalls.length = 0;
  agentConnections = [];
});

afterEach(() => {
  cleanup();
  search = "";
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  createKnownNodeCache(knownNodeCacheScope("local")).clear();
  vi.clearAllMocks();
});

const TRIGGER = "Filter workspace contents";

const atTheTop = () =>
  ["Home", "Folder home", "Inbox", "Tasks"].flatMap(
    (name) => screen.queryByRole("link", { name })?.closest("li")?.textContent ?? [],
  );

describe("what is at the top", () => {
  it("is Home with the number of what waits, and neither the Inbox nor the tasks", async () => {
    renderShell("/home", "en", undefined, 3);
    await screen.findByRole("link", { name: "Home" });
    expect(atTheTop()).toEqual(["Home3"]);
  });

  it("has no number when nothing waits", async () => {
    renderShell("/home");
    await screen.findByRole("link", { name: "Home" });
    expect(atTheTop()).toEqual(["Home"]);
  });

  it.each([
    ["/inbox", "Inbox"],
    ["/tasks", "Tasks"],
    ["/tasks/tsk_1", "Tasks"],
    ["/tasks/personal", "Tasks"],
  ])("has the way back while somebody is at %s", async (at, name) => {
    renderShell(at, "en", undefined, 3);
    await screen.findByRole("link", { name });
    expect(atTheTop()).toEqual(["Home3", name]);
  });

  it("says in a folder that something waits, since its page does not, and says it once", async () => {
    renderShell("/f/sales-kit", "en", undefined, 3);
    await screen.findByRole("link", { name: "Folder home" });
    expect(atTheTop()).toEqual(["Folder home", "Inbox3"]);
    cleanup();
    renderShell("/f/sales-kit/inbox", "en", undefined, 3);
    await screen.findByRole("link", { name: "Folder home" });
    expect(screen.getAllByRole("link", { name: "Inbox" })).toHaveLength(1);
    cleanup();
    // Somebody who was not there: the row of the last place would stay.
    window.sessionStorage.clear();
    renderShell("/f/sales-kit");
    await screen.findByRole("link", { name: "Folder home" });
    expect(atTheTop()).toEqual(["Folder home"]);
  });
});

describe("coming back to the folder last worked in", () => {
  it("keeps what the address asked for, such as a settings tab from a mail", async () => {
    search = "settings=account&tab=api-keys";
    const navigate = vi.fn();
    renderShell("/home", "en", navigate);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        "/f/sales-kit?settings=account&tab=api-keys",
        expect.objectContaining({ replace: true }),
      ),
    );
  });

  it("adds nothing to a plain address", async () => {
    const navigate = vi.fn();
    renderShell("/home", "en", navigate);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        "/f/sales-kit",
        expect.objectContaining({ replace: true }),
      ),
    );
  });
});

describe("Workspace filter inside folder mode", () => {
  it("shows the same menu, its first option named for the folder", async () => {
    renderShell("/f/sales-kit", "zh-CN");
    const trigger = await screen.findByRole("button", { name: "筛选工作区内容" });
    expect(trigger.textContent).toBe("本文件夹");

    const menu = await openFilterMenu("筛选工作区内容");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["本文件夹", "最近打开", "公开分享", "应用", "技能"]);
  });

  it("lists apps from the folder's whole subtree, three levels down", async () => {
    renderShell("/f/sales-kit");
    await pickFilter(TRIGGER, "Apps");

    expect(await within(sidebarNav()).findByText("Deep Calculator")).toBeTruthy();
    expect(within(sidebarNav()).queryByText("Budget App")).toBeNull();
    expect(listCalls).toContainEqual({ types: ["airapp"], parentId: "nd_sales" });
  });

  it("lists only recent visits inside the folder, including unloaded levels", async () => {
    visit(DOC_OUT, "2026-12-12T10:00:00.000Z");
    visit(DEEP_DOC, "2026-12-12T09:00:00.000Z");
    renderShell("/f/sales-kit");
    await pickFilter(TRIGGER, "Recent");

    expect(await within(sidebarNav()).findByText("Deep Deck")).toBeTruthy();
    expect(within(sidebarNav()).queryByText("Payroll Memo")).toBeNull();
  });

  it("lists only public shares inside the folder", async () => {
    renderShell("/f/sales-kit");
    await pickFilter(TRIGGER, "Public shares");

    expect(await within(sidebarNav()).findByText("Deep Deck")).toBeTruthy();
    expect(within(sidebarNav()).queryByText("Payroll Memo")).toBeNull();
  });

  // Scoped BEFORE the sidebar's cap: 30+ newer visits elsewhere in the space
  // must not crowd the folder's own visit out of its Recent list.
  it("keeps a folder's visit even behind a full page of newer ones elsewhere", async () => {
    visit(DEEP_DOC, "2026-12-01T09:00:00.000Z");
    for (let index = 0; index < 40; index += 1) {
      visit(
        nodeVO({
          id: `nd_out_${index}`,
          name: `Outside ${index}`,
          slug: `outside-${index}`,
          type: "doc",
          parentId: "nd_finance",
        }),
        `2026-12-12T10:${String(index).padStart(2, "0")}:00.000Z`,
      );
    }
    renderShell("/f/sales-kit");
    await pickFilter(TRIGGER, "Recent");

    expect(await within(sidebarNav()).findByText("Deep Deck")).toBeTruthy();
    expect(within(sidebarNav()).queryByText("Outside 39")).toBeNull();
  });

  it("names the folder when a filter is empty there", async () => {
    renderShell("/f/sales-kit");
    await pickFilter(TRIGGER, "Skills");

    expect(await within(sidebarNav()).findByText("No skills in Sales Kit.")).toBeTruthy();
  });

  it("does not carry a folder's filter into the whole space", async () => {
    window.sessionStorage.setItem(
      "busabase.dashboard.sidebarWorkspaceFilter.v1",
      JSON.stringify({ space: "workspace", folder: { scope: "sales-kit", filter: "recent" } }),
    );
    renderShell("/");

    await waitFor(() => expect(filterTrigger(TRIGGER).textContent).toBe("Workspace"));
    expect(within(sidebarNav()).getByText("Sales Kit")).toBeTruthy();
  });
});

describe("Workspace filter across scopes", () => {
  it("starts a folder on its tree and finds the whole space as it was left", async () => {
    renderShell("/");
    await pickFilter(TRIGGER, "Skills");
    await waitFor(() => expect(filterTrigger(TRIGGER).textContent).toBe("Skills"));
    cleanup();

    renderShell("/f/sales-kit");
    await waitFor(() => expect(filterTrigger(TRIGGER).textContent).toBe("This folder"));
    await pickFilter(TRIGGER, "Recent");
    await waitFor(() => expect(filterTrigger(TRIGGER).textContent).toBe("Recent"));
    cleanup();

    renderShell("/");
    await waitFor(() => expect(filterTrigger(TRIGGER).textContent).toBe("Skills"));
  });
});

describe("Workspace filter in the whole space (unchanged)", () => {
  it("keeps the Workspace label and the same options", async () => {
    renderShell("/");
    expect(filterTrigger(TRIGGER).textContent).toBe("Workspace");
    const menu = await openFilterMenu(TRIGGER);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Workspace", "Recent", "Public shares", "Apps", "Skills", "Agents"]);
  });

  it("lists recent visits and apps from the whole space", async () => {
    visit(DOC_OUT, "2026-12-12T10:00:00.000Z");
    visit(DEEP_DOC, "2026-12-12T09:00:00.000Z");
    renderShell("/");
    await pickFilter(TRIGGER, "Recent");
    expect(await within(sidebarNav()).findByText("Payroll Memo")).toBeTruthy();
    expect(within(sidebarNav()).getByText("Deep Deck")).toBeTruthy();

    await pickFilter(TRIGGER, "Apps");
    expect(await within(sidebarNav()).findByText("Budget App")).toBeTruthy();
    expect(listCalls).toContainEqual({ types: ["airapp"] });
  });
});

describe("Agents filter", () => {
  const agent = (slug: string, agentName: string, connected = true) => ({
    slug,
    agentName,
    transport: "remote-websocket",
    sessionCount: connected ? 0 : 1,
    latest: null,
    connected,
    ownedByCurrentUser: true,
  });

  it("lists the agents connected to the space, each opening its page in the main area", async () => {
    agentConnections = [
      agent("buda:old", "Old Helper", false),
      agent("codex-acp", "Codex"),
      agent("claude-acp", "Claude Code"),
    ];
    renderShell("/");
    await pickFilter(TRIGGER, "Agents");

    const claude = await within(sidebarNav()).findByText("Claude Code");
    expect(claude.closest("a")?.getAttribute("href")).toBe("/agents/claude-acp");
    expect(within(sidebarNav()).getByText("Codex").closest("a")?.getAttribute("href")).toBe(
      "/agents/codex-acp",
    );
    // The same list the side panel's picker reads, so the two never disagree.
    expect(agentListCalls).toContainEqual({ scope: "space" });
    // Connected first; the disconnected one is still there, marked.
    const titles = [...sidebarNav().querySelectorAll("a[href^='/agents/']")].map(
      (link) => link.textContent,
    );
    expect(titles.map((text) => text?.replace("Disconnected", "").trim())).toEqual([
      "Claude Code",
      "Codex",
      "Old Helper",
    ]);
    const old = within(sidebarNav()).getByText("Old Helper").closest("a");
    expect(old?.parentElement?.textContent).toContain("Disconnected");
  });

  // On an agent's page the group already lists (and highlights) the agent; the
  // lingering "Agents" row above it would be the same destination twice.
  it("drops the lingering Agents row while the group itself lists the agents", async () => {
    agentConnections = [agent("claude-acp", "Claude Code")];
    renderShell("/agents/claude-acp");
    const agentsRow = () =>
      [...sidebarNav().querySelectorAll("a")].find(
        (link) => link.getAttribute("href") === "/agents",
      );
    await waitFor(() => expect(agentsRow()).toBeTruthy());

    await pickFilter(TRIGGER, "Agents");
    await within(sidebarNav()).findByText("Claude Code");

    expect(agentsRow()).toBeUndefined();
  });

  it("does not fetch the agent list while the tree is showing", async () => {
    renderShell("/");
    await within(sidebarNav()).findByText("Sales Kit");

    expect(agentListCalls).toEqual([]);
  });

  it("turns the group's + into connecting an agent", async () => {
    const navigate = vi.fn();
    renderShell("/", "en", navigate);
    await pickFilter(TRIGGER, "Agents");
    await within(sidebarNav()).findByText("No agents connected yet");

    fireEvent.click(screen.getByRole("button", { name: "Connect an agent" }));

    // Router passes its own options argument along; only the path matters.
    expect(navigate.mock.calls.map(([path]) => path)).toContain("/agents/new");
  });

  it("says so when no agent is connected", async () => {
    renderShell("/", "zh-CN");
    await pickFilter("筛选工作区内容", "智能体");

    expect(await within(sidebarNav()).findByText("还没有连接任何智能体")).toBeTruthy();
  });

  it("is not offered inside a folder, and the space's choice does not follow you in", async () => {
    window.sessionStorage.setItem("busabase.dashboard.sidebarWorkspaceFilter.v1", "agents");
    renderShell("/f/sales-kit");

    await waitFor(() => expect(filterTrigger(TRIGGER).textContent).toBe("This folder"));
    const menu = await openFilterMenu(TRIGGER);
    expect(within(menu).queryByRole("menuitem", { name: "Agents" })).toBeNull();
    expect(agentListCalls).toEqual([]);
  });
});
