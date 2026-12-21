import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isSpaceOnlyWorkspaceFilter,
  isWorkspaceFilterKey,
  nodeTypesForWorkspaceFilter,
  readStoredWorkspaceFilter,
  WORKSPACE_FILTERS,
  type WorkspaceFilterKey,
  withWorkspaceFilter,
  workspaceFilterForScope,
  writeStoredWorkspaceFilter,
} from "./sidebar-workspace-filter";

const wholeSpace = (space: WorkspaceFilterKey) => ({ space, folder: null });

/**
 * The tests run under vitest's `node` environment, so there is no `window` at
 * all by default — which is itself one of the cases the helper has to survive
 * (SSR). Each test that needs storage installs its own fake, so nothing leaks
 * between them.
 */
const stubSessionStorage = (storage: Partial<Storage>): void => {
  vi.stubGlobal("window", { sessionStorage: storage });
};

const inMemorySessionStorage = (): Partial<Storage> => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("nodeTypesForWorkspaceFilter", () => {
  it("maps the two type filters onto their `nodes.list({ types })` argument", () => {
    expect(nodeTypesForWorkspaceFilter("airapp")).toEqual(["airapp"]);
    expect(nodeTypesForWorkspaceFilter("skill")).toEqual(["skill"]);
  });

  // `null` must mean "do not fetch THIS way" — a caller reading it as "no type
  // narrowing" would fire a full untyped `nodes.list` behind the tree, and a
  // caller reading it as "nothing to fetch" would leave `shared` empty forever
  // (it has its own endpoint, `nodes.share.list`).
  it("returns null for every filter that is not a `nodes.list({ types })` query", () => {
    expect(nodeTypesForWorkspaceFilter("workspace")).toBeNull();
    expect(nodeTypesForWorkspaceFilter("recent")).toBeNull();
    expect(nodeTypesForWorkspaceFilter("shared")).toBeNull();
    // Agents are not nodes at all; their list is `agents.connections.list`.
    expect(nodeTypesForWorkspaceFilter("agents")).toBeNull();
  });
});

describe("WORKSPACE_FILTERS", () => {
  // The order IS the menu. `workspace` first (default + way back), then the
  // two "which slice of my stuff" options, then the two object classes, then
  // the agents that work on all of it.
  it("lists the menu in its rendered order", () => {
    expect(WORKSPACE_FILTERS).toEqual([
      "workspace",
      "recent",
      "shared",
      "airapp",
      "skill",
      "agents",
    ]);
  });
});

describe("isSpaceOnlyWorkspaceFilter", () => {
  it("marks Agents as space-wide and every node filter as folder-scopable", () => {
    expect(isSpaceOnlyWorkspaceFilter("agents")).toBe(true);
    for (const key of WORKSPACE_FILTERS.filter((filter) => filter !== "agents")) {
      expect(isSpaceOnlyWorkspaceFilter(key)).toBe(false);
    }
  });
});

describe("isWorkspaceFilterKey", () => {
  it("accepts every key the menu renders", () => {
    for (const key of WORKSPACE_FILTERS) expect(isWorkspaceFilterKey(key)).toBe(true);
  });

  it("accepts the shared filter, which is neither a node type nor a cache read", () => {
    expect(isWorkspaceFilterKey("shared")).toBe(true);
  });

  it("rejects anything else, including a retired-looking node type", () => {
    expect(isWorkspaceFilterKey("doc")).toBe(false);
    expect(isWorkspaceFilterKey(null)).toBe(false);
    expect(isWorkspaceFilterKey(undefined)).toBe(false);
    expect(isWorkspaceFilterKey(3)).toBe(false);
  });
});

describe("sidebar workspace filter persistence", () => {
  it("defaults to the workspace tree when nothing has been stored", () => {
    stubSessionStorage(inMemorySessionStorage());

    expect(readStoredWorkspaceFilter()).toEqual(wholeSpace("workspace"));
  });

  it("round-trips a written filter", () => {
    stubSessionStorage(inMemorySessionStorage());

    writeStoredWorkspaceFilter(wholeSpace("skill"));

    expect(readStoredWorkspaceFilter()).toEqual(wholeSpace("skill"));
  });

  it("round-trips the agents filter in the whole space", () => {
    stubSessionStorage(inMemorySessionStorage());

    writeStoredWorkspaceFilter(wholeSpace("agents"));

    expect(readStoredWorkspaceFilter()).toEqual(wholeSpace("agents"));
  });

  it("round-trips the shared filter too", () => {
    stubSessionStorage(inMemorySessionStorage());

    writeStoredWorkspaceFilter(wholeSpace("shared"));

    expect(readStoredWorkspaceFilter()).toEqual(wholeSpace("shared"));
  });

  it("keeps the original bare-key format for whole-space choices", () => {
    const storage = inMemorySessionStorage();
    stubSessionStorage(storage);

    writeStoredWorkspaceFilter(wholeSpace("recent"));

    expect(storage.getItem?.("busabase.dashboard.sidebarWorkspaceFilter.v1")).toBe("recent");
  });

  it("round-trips a folder's choice beside the whole space's", () => {
    stubSessionStorage(inMemorySessionStorage());
    const choice = { space: "airapp", folder: { scope: "sales-kit", filter: "recent" } } as const;

    writeStoredWorkspaceFilter(choice);

    expect(readStoredWorkspaceFilter()).toEqual(choice);
  });

  // A value left by an older build (or hand-edited) must not select a mode the
  // UI has no menu entry for — that would show an empty group with no way back.
  it("falls back to the workspace tree for a corrupt or unknown stored value", () => {
    stubSessionStorage({
      getItem: () => "favourites-v0",
      setItem: () => undefined,
    });

    expect(readStoredWorkspaceFilter()).toEqual(wholeSpace("workspace"));
  });

  it("falls back to the workspace tree for stored JSON with an unknown filter", () => {
    stubSessionStorage({
      getItem: () =>
        JSON.stringify({ space: "favourites-v0", folder: { scope: "sales-kit", filter: "v0" } }),
      setItem: () => undefined,
    });

    expect(readStoredWorkspaceFilter()).toEqual(wholeSpace("workspace"));
  });

  it("degrades to the workspace tree when storage throws instead of propagating", () => {
    stubSessionStorage({
      getItem: () => {
        throw new Error("storage disabled");
      },
      setItem: () => {
        throw new Error("storage disabled");
      },
    });

    expect(readStoredWorkspaceFilter()).toEqual(wholeSpace("workspace"));
    expect(() => writeStoredWorkspaceFilter(wholeSpace("airapp"))).not.toThrow();
  });

  // SSR: the module is imported by a component that server-renders, where
  // `window` does not exist at all.
  it("degrades to the workspace tree when there is no window at all", () => {
    expect(readStoredWorkspaceFilter()).toEqual(wholeSpace("workspace"));
    expect(() => writeStoredWorkspaceFilter(wholeSpace("recent"))).not.toThrow();
  });
});

describe("workspaceFilterForScope", () => {
  it("applies a folder's choice only in that folder", () => {
    const choice = {
      space: "workspace",
      folder: { scope: "sales-kit", filter: "airapp" },
    } as const;

    expect(workspaceFilterForScope(choice, "sales-kit")).toBe("airapp");
    // Entering another folder starts on its tree.
    expect(workspaceFilterForScope(choice, "crm")).toBe("workspace");
    // Leaving folder mode does not carry a folder's list into the whole space.
    expect(workspaceFilterForScope(choice, null)).toBe("workspace");
  });

  it("starts every folder on its tree, whatever the whole space shows", () => {
    expect(workspaceFilterForScope(wholeSpace("recent"), null)).toBe("recent");
    expect(workspaceFilterForScope(wholeSpace("recent"), "sales-kit")).toBe("workspace");
    expect(workspaceFilterForScope(wholeSpace("agents"), "sales-kit")).toBe("workspace");
  });

  // The menu never offers Agents inside a folder; a stored value that says
  // otherwise must not put the whole space's agents under a folder's name.
  it("shows a folder's tree, not the space-wide agent list, for a stored folder Agents choice", () => {
    const choice = {
      space: "workspace",
      folder: { scope: "sales-kit", filter: "agents" },
    } as const;

    expect(workspaceFilterForScope(choice, "sales-kit")).toBe("workspace");
  });
});

describe("withWorkspaceFilter", () => {
  it("finds the whole space as it was left after picking inside a folder", () => {
    let choice = withWorkspaceFilter(wholeSpace("workspace"), null, "skill");
    choice = withWorkspaceFilter(choice, "sales-kit", "recent");

    expect(workspaceFilterForScope(choice, "sales-kit")).toBe("recent");
    expect(workspaceFilterForScope(choice, null)).toBe("skill");
  });

  it("keeps the folder's choice when the whole space's changes", () => {
    let choice = withWorkspaceFilter(wholeSpace("workspace"), "sales-kit", "airapp");
    choice = withWorkspaceFilter(choice, null, "recent");

    expect(workspaceFilterForScope(choice, "sales-kit")).toBe("airapp");
    expect(workspaceFilterForScope(choice, null)).toBe("recent");
  });
});
