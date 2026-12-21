import type { NodeType } from "busabase-contract/domains";

/**
 * What the sidebar's "Workspace" group is currently showing. `workspace` is the
 * canonical node TREE (the resting state); every other key replaces that tree
 * with a FLAT list, which is why the default matters so much here — see
 * `STORAGE_KEY` below.
 *
 * Deliberately NOT a key per node type. Favorites already has its own permanent
 * group directly above this one, and the format-variant types (doc/html/file/
 * form/whiteboard/workflow/base/folder/drive) are what the tree is FOR — a
 * filter per format would just be a worse tree. The two type filters that earn
 * their place are the two node types people reach for as a library rather than
 * as a location: AirApps and Skills.
 *
 * `shared` is a third kind again: not a node type and not a client-side cache,
 * but a server question — "what have I published to the internet?" — answered
 * by `nodes.share.list`. It lists only nodes carrying their OWN live public
 * share row, exactly the set the tree already marks with a globe
 * (`NodeVO.shared`), never the inherited `effectivePublicScope`. A Doc inside
 * a shared folder is reachable, but nobody published the Doc, and there is no
 * grant on it to revoke.
 *
 * `agents` is not a node at all: the agents connected to this space
 * (`agents.connections.list`, scope `space` — the same list the side panel's
 * agent picker reads). They sit here because they are the other thing people
 * reach for by name while working, and a row opens the agent's own page in the
 * main area, the way a node row opens the node. Space-wide by nature, so it is
 * not offered inside a folder (see `isSpaceOnlyWorkspaceFilter`).
 */
export type WorkspaceFilterKey = "workspace" | "recent" | "shared" | "airapp" | "skill" | "agents";

/**
 * Menu order. `workspace` leads because it is the default and the way back.
 * `recent` and `shared` sit together above the two object-class options: both
 * answer "which slice of MY stuff", where `airapp`/`skill` answer "which kind
 * of thing". `agents` comes last: it is not workspace content but who works on
 * it.
 */
export const WORKSPACE_FILTERS: readonly WorkspaceFilterKey[] = [
  "workspace",
  "recent",
  "shared",
  "airapp",
  "skill",
  "agents",
];

/**
 * Filters that list the whole space no matter where you are, so they have no
 * meaning inside a folder: there every option lists only that folder's
 * contents, and an agent is not inside any folder.
 */
export const isSpaceOnlyWorkspaceFilter = (key: WorkspaceFilterKey): boolean => key === "agents";

/**
 * The `nodes.list({ types })` argument for a filter, or `null` when the filter
 * is not a `nodes.list` type query at all (`workspace` reads the already-loaded
 * tree, `recent` reads the client-side known-node cache, `shared` has its
 * own endpoint, `nodes.share.list`, and `agents` reads
 * `agents.connections.list`). `null` means "do not fetch THIS way", not
 * "fetch everything" — a caller that treats it as the latter would fire a full
 * untyped `nodes.list` on every tree render, and a caller that treats it as
 * "nothing to fetch at all" would leave `shared` permanently empty.
 */
export const nodeTypesForWorkspaceFilter = (key: WorkspaceFilterKey): NodeType[] | null => {
  switch (key) {
    case "airapp":
      return ["airapp"];
    case "skill":
      return ["skill"];
    default:
      return null;
  }
};

export const isWorkspaceFilterKey = (value: unknown): value is WorkspaceFilterKey =>
  value === "workspace" ||
  value === "recent" ||
  value === "shared" ||
  value === "airapp" ||
  value === "skill" ||
  value === "agents";

/**
 * Where the active filter survives a reload. `sessionStorage`, NOT
 * `localStorage`, and the difference is not a style preference:
 *
 * This filter REPLACES the workspace tree rather than sitting beside it. A
 * preference that survived a browser restart would greet someone, days later,
 * with a flat list of Skills and no visible tree anywhere — "where did my
 * workspace go". Session scope keeps the choice sticky while you navigate
 * around within one visit (which is the whole point: pick "Apps", open three of
 * them, the group does not snap back), and quietly resets to the tree on a
 * fresh one.
 *
 * Same reasoning, and the same shape, as `busabase.dashboard.lastContextualNav.v1`
 * in `dashboard-shell.tsx` — "what I'm working through right now", not a durable
 * setting.
 */
const STORAGE_KEY = "busabase.dashboard.sidebarWorkspaceFilter.v1";

/** The resting state, and the fallback for every failure below. */
export const DEFAULT_WORKSPACE_FILTER: WorkspaceFilterKey = "workspace";

/**
 * The filter choices in effect: one for the whole space, and one for the folder
 * it was last made in (its slug as `scope`). The same menu serves both — inside
 * a folder every option lists only that folder's contents — so a choice
 * belongs to the place it was picked: entering (or switching) a folder starts
 * on its tree, and leaving it finds the whole space exactly as it was left,
 * whatever was picked inside.
 */
export interface WorkspaceFilterChoice {
  space: WorkspaceFilterKey;
  folder: { scope: string; filter: WorkspaceFilterKey } | null;
}

export const DEFAULT_WORKSPACE_FILTER_CHOICE: WorkspaceFilterChoice = {
  space: DEFAULT_WORKSPACE_FILTER,
  folder: null,
};

/** What the group shows in `scope` (`null` = the whole space). */
export const workspaceFilterForScope = (
  choice: WorkspaceFilterChoice,
  scope: string | null,
): WorkspaceFilterKey => {
  if (scope === null) return choice.space;
  // A space-only filter is never offered inside a folder; one found here (a
  // hand-edited or future-format stored value) falls back to the tree rather
  // than showing the whole space under a folder's name.
  return choice.folder?.scope === scope && !isSpaceOnlyWorkspaceFilter(choice.folder.filter)
    ? choice.folder.filter
    : DEFAULT_WORKSPACE_FILTER;
};

/** `choice` with `filter` picked in `scope`; the other scope's choice is kept. */
export const withWorkspaceFilter = (
  choice: WorkspaceFilterChoice,
  scope: string | null,
  filter: WorkspaceFilterKey,
): WorkspaceFilterChoice =>
  scope === null ? { ...choice, space: filter } : { ...choice, folder: { scope, filter } };

const parseStoredChoice = (stored: string | null): WorkspaceFilterChoice => {
  // The original format: a bare key, the whole space's choice.
  if (isWorkspaceFilterKey(stored)) return { space: stored, folder: null };
  if (!stored) return DEFAULT_WORKSPACE_FILTER_CHOICE;
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value !== "object" || value === null) return DEFAULT_WORKSPACE_FILTER_CHOICE;
    const { space, folder } = value as Record<string, unknown>;
    const parsedSpace = isWorkspaceFilterKey(space) ? space : DEFAULT_WORKSPACE_FILTER;
    if (typeof folder !== "object" || folder === null) return { space: parsedSpace, folder: null };
    const { scope, filter } = folder as Record<string, unknown>;
    return {
      space: parsedSpace,
      folder: typeof scope === "string" && isWorkspaceFilterKey(filter) ? { scope, filter } : null,
    };
  } catch {
    return DEFAULT_WORKSPACE_FILTER_CHOICE;
  }
};

/**
 * Read the stored choice, degrading to the whole-space tree on anything
 * unexpected: SSR (no `window`), private browsing / disabled storage (throws on
 * access), or a value written by an older or corrupted build. Never throws —
 * the sidebar rendering at all matters more than restoring a filter.
 */
export const readStoredWorkspaceFilter = (): WorkspaceFilterChoice => {
  try {
    return parseStoredChoice(window.sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_WORKSPACE_FILTER_CHOICE;
  }
};

/** Best-effort persist. A failure here costs the stickiness, nothing else. */
export const writeStoredWorkspaceFilter = (choice: WorkspaceFilterChoice): void => {
  try {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      // With no folder choice, the original bare-key format.
      choice.folder === null ? choice.space : JSON.stringify(choice),
    );
  } catch {
    // Storage unavailable — the component's own state still carries the choice
    // for this render; only surviving a reload is lost.
  }
};
