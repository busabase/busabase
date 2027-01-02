"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { isEmbeddableNodeType } from "busabase-contract/contract/embed-link-schemas";
import type { SharedNodeVO } from "busabase-contract/contract/schemas";
import { hasCapability, publicAccessOf } from "busabase-contract/domains";
import type { AgentConnectionVO } from "busabase-contract/domains/agents/types";
import type { FolderFocusStateVO } from "busabase-contract/domains/folder-focus/types";
import type { NodeVO } from "busabase-contract/types";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
} from "kui/sidebar";
import { Skeleton } from "kui/skeleton";
import {
  Activity,
  Archive,
  BookOpen,
  Bot,
  CalendarClock,
  Download,
  FolderOpen,
  FolderTree,
  GitPullRequest,
  Globe,
  House,
  Images,
  Inbox,
  LayoutGrid,
  Link2,
  ListTodo,
  Lock,
  LogIn,
  MapPin,
  MessageCircle,
  Network,
  Pencil,
  Plus,
  Search,
  Settings,
  Shapes,
  Shield,
  Sparkles,
  Star,
  Trash2,
  UserPlus,
} from "lucide-react";
import type { NavDropPosition, NavItemAction, NavNodeDropParams } from "openlib/ui/dashboard";
import {
  DashboardLayout,
  mergeSearchIntoHref,
  type NavGroup,
  type NavItem,
  NavMain,
} from "openlib/ui/dashboard";
import type { ComponentProps, ReactNode } from "react";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { useLocation, useSearch } from "wouter";
import { CoreI18nProvider, useCoreMessages } from "../../../i18n";
import { agentAvailabilityCopy } from "../../../i18n/agent-availability-copy";
import { fillFolderModeCopy, folderModeMessages } from "../../../i18n/folder-mode";
import { isCoreLocale } from "../../../i18n/locales";
import { AirAppEngineAvailabilityProvider } from "../../airapp/components/engine-availability-context";
import type { AirAppRunnerKind } from "../../airapp/components/runners/types";
import type { AirAppEnginePlanGate } from "../../airapp/utils/engine-plan-gate";
import { IdentityCardsProvider } from "../../people/components/identity-cards";
import { OpenVaultSettingsProvider } from "../../workflow/components/vault-settings-link";
import { locatorExampleKind } from "../helpers/agent-locator";
import { decideFolderFocusPersist } from "../helpers/folder-focus-persist";
import { claimFolderModeIntro } from "../helpers/folder-mode-intro";
import {
  createKnownNodeCache,
  type KnownNode,
  knownNodeCacheScope,
} from "../helpers/known-node-cache";
import { buildNavItems, type NavTreeOptions, nodeHref } from "../helpers/nav-tree";
import { nodeIconGlyph, resolveNodeIcon } from "../helpers/node-icons";
import { isNotFoundError, retryUnlessNotFound } from "../helpers/query-state";
import { buildAgentNavItems } from "../helpers/sidebar-agent-nav-items";
import {
  DEFAULT_WORKSPACE_FILTER,
  DEFAULT_WORKSPACE_FILTER_CHOICE,
  isSpaceOnlyWorkspaceFilter,
  nodeTypesForWorkspaceFilter,
  readStoredWorkspaceFilter,
  WORKSPACE_FILTERS,
  type WorkspaceFilterChoice,
  type WorkspaceFilterKey,
  withWorkspaceFilter,
  workspaceFilterForScope,
  writeStoredWorkspaceFilter,
} from "../helpers/sidebar-workspace-filter";
import {
  type AgentLocator,
  type CopyLocatorEnv,
  copyAgentLocator,
  copySkillInstallPrompt,
  nodeLocator,
} from "../hooks/use-copy-locator";
import { useLoadNodePath } from "../hooks/use-load-node-path";
import type { MoveNodePayload } from "../hooks/use-move-node";
import { DashboardOrpcProvider } from "../orpc-context";
import { folderHomePath } from "../utils/folder-mode-route";
import { visibleAncestorPath } from "../utils/node-path-loading";
import { parseSidebarNodeRoute } from "../utils/node-route";
import { getSidebarTopLevelNodes } from "../utils/sidebar-node-tree";
import type { AgentIntegrationTarget } from "./agent-install-panel";
import { NodeDeleteDialog } from "./file-tree-browser";
import {
  BusabaseFolderModeRouter,
  FolderScopeContext,
  folderModeEnterHref,
  folderModeExitHref,
  useFolderModeRoute,
} from "./folder-mode-router";
import {
  type FolderMineEntry,
  FolderModeSidebarHeader,
  FolderReturnChip,
  type FolderReturnTarget,
  readFolderReturnTarget,
  writeFolderReturnTarget,
} from "./folder-mode-sidebar";
import { NodeAgentPromptsDialog } from "./node-agent-prompts-dialog";
import { NodeMoveDialog } from "./node-move-dialog";
import { nodePreview } from "./node-preview";
import { NodeSettingsDialog, type NodeSettingsTab } from "./node-settings-dialog";
import { NodeSettingsPermissionsSlotContext } from "./node-settings-permissions-slot";
import { NodeShareDialog } from "./node-share-button";
import { SidebarWorkspaceFilterMenu } from "./sidebar-workspace-filter-menu";
import { SubmitPermissionProvider, useWorkspacePermissionLevel } from "./split-submit-button";
import "./busabase-sidebar-nav.css";

/** Stable, always-disabled query used in place of `orpc.nodes.listFavorites.queryOptions({})`
 * when a host omitted `orpc` — keeps the `useQuery` call unconditional (rules of
 * hooks) while never actually firing a request. */
const DISABLED_FAVORITES_QUERY = {
  queryKey: ["busabase-dashboard-shell", "favorites-disabled"],
  queryFn: async () => [] as NodeVO[],
  enabled: false,
};

/** Same always-disabled stand-in, for `orpc.nodes.ancestors` (see above). */
const DISABLED_ANCESTORS_QUERY = {
  queryKey: ["busabase-dashboard-shell", "ancestors-disabled"],
  queryFn: async () => ({ ancestorIds: [] as string[] }),
  enabled: false,
};

/** Same always-disabled stand-in, for the focused folder's own ancestry (folder mode). */
const DISABLED_FOCUS_ANCESTORS_QUERY = {
  queryKey: ["busabase-dashboard-shell", "focus-ancestors-disabled"],
  queryFn: async () => ({
    ancestorIds: [] as string[],
    ancestors: [] as Array<{ id: string }>,
  }),
  enabled: false,
};

/** Same always-disabled stand-in, for `orpc.folderFocus.get` (no host `orpc`). */
const DISABLED_FOLDER_FOCUS_QUERY = {
  queryKey: ["busabase-dashboard-shell", "folder-focus-disabled"],
  queryFn: async () => null,
  enabled: false,
};

const DISABLED_FOLDER_SUBTREE_QUERY = {
  queryKey: ["busabase-dashboard-shell", "folder-subtree-disabled"],
  queryFn: async () => null,
  enabled: false,
};

/** Where an unqualified workbench URL lands; the only place folder mode is restored. */
const isLandingPath = (location: string): boolean => location === "/" || location === "/home";

/**
 * Same always-disabled stand-in, for the sidebar's `orpc.nodes.list({ types })`
 * filter. Swapped in whenever the active filter is NOT a type query (the
 * workspace tree, or Recent), so looking at the tree never quietly fetches the
 * Apps list behind it.
 */
const DISABLED_NODE_TYPE_LIST_QUERY = {
  queryKey: ["busabase-dashboard-shell", "node-type-list-disabled"],
  queryFn: async () => [] as NodeVO[],
  enabled: false,
};

/**
 * Same always-disabled stand-in, for the sidebar's `orpc.nodes.share.list`
 * ("Shared") filter. Swapped in outside that one mode, and also whenever this
 * viewer may not read the listing at all — the endpoint is `workspace("manage")`,
 * and firing a request that can only 403 is not a way to find that out.
 */
const DISABLED_SHARED_LIST_QUERY = {
  queryKey: ["busabase-dashboard-shell", "shared-list-disabled"],
  queryFn: async () => [] as SharedNodeVO[],
  enabled: false,
};

/**
 * Same always-disabled stand-in, for the sidebar's "Agents" filter
 * (`orpc.agents.connections.list`). Swapped in outside that one mode, so the
 * tree never polls the agent list behind it.
 */
const DISABLED_AGENT_CONNECTION_LIST_QUERY = {
  queryKey: ["busabase-dashboard-shell", "agent-connection-list-disabled"],
  queryFn: async () => [] as AgentConnectionVO[],
  enabled: false,
};

/**
 * How often the "Agents" rows refresh while they are on screen. Their markers
 * (replying / needs input / last chat failed) are live state with no push
 * channel to the sidebar, so this polls — but slower than the side panel's
 * picker (4s), which is open for the length of a choice, where this list can
 * stay up for a whole visit.
 */
const AGENT_SIDEBAR_REFETCH_MS = 10_000;

/**
 * Does this error mean "you are not allowed", as opposed to "it broke"?
 *
 * Duck-typed rather than `instanceof ORPCError`: the value TanStack Query hands
 * back has crossed the oRPC client boundary, and every host in this repo throws
 * `ORPCError("FORBIDDEN")` (see busabase-cloud's `openapi/router.ts`) which
 * arrives carrying `code`, while a plain HTTP failure carries `status`. Both
 * spellings are accepted so a transport change cannot silently turn "denied"
 * into "broken", which would leave a dead menu entry behind.
 */
const isPermissionDeniedError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  return code === "FORBIDDEN" || code === "UNAUTHORIZED" || status === 403 || status === 401;
};

/**
 * How many rows "Recent" shows. The known-node cache holds up to 1000 entries
 * (see `known-node-cache.ts`), which is a search index, not a sidebar section —
 * past roughly a screenful the list stops being "where was I" and becomes
 * another thing to scroll past, inside a sidebar that already has a tree below
 * it.
 */
const MAX_RECENT_SIDEBAR_ITEMS = 30;

const WORKSPACE_SKELETON_ROWS = [
  { id: "workspace-node-skeleton-1", width: "w-3/5" },
  { id: "workspace-node-skeleton-2", width: "w-1/2" },
  { id: "workspace-node-skeleton-3", width: "w-2/3" },
  { id: "workspace-node-skeleton-4", width: "w-5/12" },
  { id: "workspace-node-skeleton-5", width: "w-7/12" },
] as const;

/**
 * Top-level destinations that no longer sit permanently in the sidebar — hosts
 * expose them in the Space Selector menu instead, so the resting sidebar is
 * just the pinned rows + the node tree.
 *
 * Entering one of these surfaces it as a SINGLE contextual sidebar row (never
 * the whole set), which then *lingers* as "the last functional area you were
 * in" — so the round trip "look at the activity → go check a Base → back to
 * Activity" costs one click instead of another trip through the menu.
 */
const CONTEXTUAL_NAV_KEYS = [
  "inbox",
  "tasks",
  "change-requests",
  "comments",
  "activity",
  "schedules",
  "archived",
  "assets",
  "embed-links",
  "shared",
  "playbooks",
  "agents",
  "apps",
  "templates",
  "graph",
] as const;
type ContextualNavKey = (typeof CONTEXTUAL_NAV_KEYS)[number];

/**
 * A host-only destination that should behave exactly like the built-in ones
 * above — surfaced as the contextual row while on it, lingering afterwards.
 * For routes that exist in one host alone (the cloud's `/insights`), which the
 * shared shell cannot name itself without leaking a host feature into the
 * open-source package. Every item a host adds to its Space Selector menu that
 * navigates to a page belongs either in the built-in list or here.
 */
export interface HostContextualNavItem {
  /** Route root, e.g. `"/insights"`. Also matches its sub-paths. Doubles as the stored key. */
  url: string;
  title: string;
  icon: NonNullable<NavItem["icon"]>;
}

/** Maps a wouter location onto its contextual destination, or null for everything else. */
const contextualNavKeyForPath = (location: string): ContextualNavKey | null => {
  const path = location.split("?")[0] ?? location;
  if (path === "/inbox") return "inbox";
  // One change request is at `/inbox/<id>`, and has been since before they had a page.
  if (/^\/(inbox\/|change-requests(\/|$))/.test(path)) return "change-requests";
  if (path === "/comments") return "comments";
  if (path === "/tasks" || path.startsWith("/tasks/")) return "tasks";
  if (path === "/activity") return "activity";
  if (path === "/schedules") return "schedules";
  if (path === "/archived") return "archived";
  if (path === "/assets" || path.startsWith("/assets/")) return "assets";
  if (path === "/embed-links") return "embed-links";
  if (path === "/shared") return "shared";
  if (path === "/playbooks") return "playbooks";
  if (path === "/agents" || path.startsWith("/agents/")) return "agents";
  if (path === "/apps" || path.startsWith("/apps/")) return "apps";
  if (path === "/templates" || path.startsWith("/templates/")) return "templates";
  if (path === "/graph") return "graph";
  return null;
};

/**
 * The contextual key for `location` across built-in AND host destinations. Host
 * keys are their `url`, which can never collide with a built-in key (those
 * carry no leading slash).
 */
const contextualKeyForPath = (
  location: string,
  hostItems: readonly HostContextualNavItem[],
): string | null => {
  const builtIn = contextualNavKeyForPath(location);
  if (builtIn) return builtIn;
  const path = location.split("?")[0] ?? location;
  const host = hostItems.find((item) => path === item.url || path.startsWith(`${item.url}/`));
  return host ? host.url : null;
};

/**
 * Where the lingering row survives a reload. Session-scoped (per tab) because
 * it represents "what I'm working through right now", not a durable preference —
 * a brand-new tab correctly starts back at the resting Home + Search sidebar.
 *
 * Component state alone is NOT enough: the shell remounts on every hard
 * navigation (reload, opening a link in a new tab, an SSR-rendered deep link),
 * which would drop the row exactly when someone reloads mid-review.
 */
const CONTEXTUAL_NAV_STORAGE_KEY = "busabase.dashboard.lastContextualNav.v1";

const isContextualNavKey = (value: string | null): value is ContextualNavKey =>
  CONTEXTUAL_NAV_KEYS.some((key) => key === value);

const readStoredContextualNavKey = (hostItems: readonly HostContextualNavItem[]): string | null => {
  try {
    const stored = window.sessionStorage.getItem(CONTEXTUAL_NAV_STORAGE_KEY);
    if (isContextualNavKey(stored)) return stored;
    // A host key survives only while that host still offers it — a stale key
    // from another host (or a removed route) resolves to no row at all.
    return hostItems.some((item) => item.url === stored) ? stored : null;
  } catch {
    // Private mode / storage disabled — the row just falls back to session-only.
    return null;
  }
};

type DashboardLayoutProps = ComponentProps<typeof DashboardLayout>;

/**
 * Host-supplied identity + presentation for the workbench shell — the ONLY thing
 * that differs between the single-tenant open-source app (local stubs,
 * `hideUserMenu`, custom `sidebarHeader`) and the cloud (real session, Space
 * Selector, User menu). Everything else (the node-tree nav, the create/search
 * actions, the layout structure) is shared here.
 */
export type BusabaseDashboardChrome = Omit<
  DashboardLayoutProps,
  | "children"
  | "navMain"
  | "onHeaderActionClick"
  | "onNavItemAction"
  | "className"
  | "headerClassName"
  | "hideSidebarTrigger"
  | "pageClassName"
  | "sidebarClassName"
  | "defaultOpen"
>;

// Re-exported so a host's shell adapter can type its own forwarding prop without
// reaching past the package's exports map into `agent-install-panel`.
export type { AgentIntegrationTarget };

interface BusabaseDashboardShellProps {
  showNodePreviews?: boolean;
  children: ReactNode;
  nodes: NodeVO[];
  /** How many things need the reader: the number on the Inbox (`useWaitingCount`). */
  waitingCount?: number;
  onSearchClick: () => void;
  onCreateClick: (parent?: { id: string; name: string }) => void;
  /** Identity + presentation forwarded to the shared `DashboardLayout`. */
  chrome: BusabaseDashboardChrome;
  /**
   * oRPC query utils, needed to power the sidebar "•••" → Settings/Rename/
   * Permissions entries (all open the shared `NodeSettingsDialog`, differing
   * only in tab and focused field). Omit to leave the sidebar
   * without those actions — the node-detail topbars reach the same dialog
   * through their own `NodeActionsMenu` regardless.
   */
  orpc?: BusabaseQueryUtils;
  /** Active UI locale for the sidebar nav labels (defaults to English). */
  locale?: string;
  /** Server-resolved engines, also needed by settings opened from the sidebar shell. */
  availableAirAppEngines?: AirAppRunnerKind[];
  /** Engines an operator could turn on here. Shown disabled, with that reason. */
  notConfiguredAirAppEngines?: AirAppRunnerKind[];
  /** The host's plan gate on those engines — see `BusabaseDashboardProps.airAppEnginePlanGate`. */
  airAppEnginePlanGate?: AirAppEnginePlanGate;
  /**
   * Wires up sidebar drag-and-drop reordering/reparenting AND the sidebar
   * "•••" → "Move to…" dialog (see `NodeMoveDialog`) — both funnel through
   * this one callback. Omit to leave the tree read-only (no drag handles, no
   * Move action rendered). The host owns the actual mutation (see
   * `useMoveNode`, normally `moveNodeMutation.mutate`); this shell only
   * translates a drop/dialog selection into the `{ nodeId, parentNodeId?,
   * position? }` the `nodes.move` endpoint expects. The optional second
   * argument mirrors `useMutation`'s `mutate(variables, options)` — pass it
   * straight through (`(payload, options) => moveNodeMutation.mutate(payload,
   * options)`) so the explicit "Move to…" dialog gets a real success/error
   * callback; drag-and-drop ignores it (its own optimistic update + the
   * hook's built-in error toast are feedback enough).
   */
  onMoveNode?: (
    payload: MoveNodePayload,
    options?: { onSuccess?: () => void; onError?: () => void },
  ) => void;
  /**
   * Ids of nodes whose children are currently being lazy-fetched (see
   * `onExpandNode` below) — drives the folder's loading row. Omit/empty when
   * the host doesn't lazy-load (e.g. it fetched the whole tree up front).
   */
  loadingNodeIds?: Set<string>;
  /**
   * True only while the host is fetching the initial node tree. Keeps the real
   * Workspace group in place and fills it with row-shaped placeholders, rather
   * than leaving a blank section or drawing a second sidebar inside the page.
   */
  nodesLoading?: boolean;
  /**
   * Fired when a depth-boundary folder (`node.hasChildren` but no loaded
   * `node.children`) is expanded for the first time. The host owns fetching
   * + caching that folder's children (e.g. via `nodes.list({ parentId,
   * depth })`) and merging the result back into the `nodes` tree passed in —
   * this shell only relays the signal. Omit for a host that always loads the
   * whole tree up front (nothing ever has `hasChildren` with empty
   * `children` in that case, so the affordance never appears).
   */
  onExpandNode?: (nodeId: string) => void;
  /**
   * Server-authoritative "is `nodeId` a descendant of `potentialAncestorId`"
   * check (walks the parentId chain via `nodes.isDescendant`), consulted
   * before COMMITTING a cross-branch drag-and-drop drop — the full tree may
   * not be loaded client-side (lazy-loaded folders), so the local
   * `isValidParentId` walk below is only a fast pre-check/live-drag-visual
   * cue, not the actual gate. Omit when the host always loads the whole tree
   * up front, in which case the local walk alone is already authoritative.
   */
  checkIsDescendant?: (params: { nodeId: string; potentialAncestorId: string }) => Promise<boolean>;
  /**
   * Which edition/space the sidebar's Agent-prompts dialog should tell an agent
   * to connect to — the same value the host already passes `BusabaseDashboard`.
   *
   * Needed as a prop because the shell is chrome AROUND the dashboard, so it
   * sits outside the `AgentIntegrationProvider` mounted there. Omit it and the
   * sidebar row's prompts would be the one place that copies out a prompt with
   * no connection check.
   */
  agentIntegration?: AgentIntegrationTarget;
  /**
   * What THIS viewer may do in this space, resolved by the host (the cloud maps
   * the active space role through `permissionLevelForSpaceRole`; the
   * open-source single-owner install leaves the `"manage"` default).
   *
   * This shell is the chrome AROUND `BusabaseDashboard`, so it used to sit
   * outside the `SubmitPermissionProvider` that the dashboard mounts over its
   * own children: every `useWorkspacePermissionLevel()` reader in the sidebar
   * and in the dialogs the sidebar opens read the context DEFAULT (`"manage"`)
   * no matter who was looking — which is how a Cloud viewer got a sidebar
   * "•••" → Share entry on an embed-only node that could only ever open an
   * empty dialog. The value given here is provided to this whole subtree,
   * `children` included, so it is the ONE place a host states the level: a
   * nested `BusabaseDashboard` inherits it unless that host deliberately
   * overrides it (e.g. a chromeless render with no shell above it at all).
   */
  submitPermissionLevel?: ApiKeyPermissionLevel;
  /**
   * Which workspace the client-side known-node cache is scoped to — the SAME
   * value the host passes `BusabaseDashboard`. The sidebar's "Recent" filter
   * reads that cache, and the dashboard is what writes it.
   *
   * Needed as a prop for the same reason `agentIntegration` is: this shell is
   * chrome AROUND `BusabaseDashboard`, so it cannot read the dashboard's
   * context. Get it wrong and nothing errors — "Recent" simply stays empty
   * forever, because it is reading a different scope than the one being
   * written.
   */
  cacheSpaceKey?: string;
  /**
   * The viewer half of that same cache scope (see `cacheSpaceKey`). Omit it on
   * a single-tenant host that omits it for `BusabaseDashboard` too — both
   * resolve to the same `"anonymous"` suffix, which is what keeps the two
   * scopes identical.
   */
  currentUserId?: string | null;
  /**
   * Whether THIS viewer may manage workspace-level sharing — the gate on the
   * "Shared" filter and the `/shared` audit page, both of which sit behind the
   * manage-level `nodes.share.list`.
   *
   * A prop for the same reason `agentIntegration` and `cacheSpaceKey` are: the
   * shell is chrome AROUND `BusabaseDashboard`, so the permission context the
   * dashboard mounts does not reach up here, and the hook below resolves to its
   * `"manage"` default for everyone. The cloud already computes this exact
   * boolean (`usePermissions().canManage`) to gate the `/shared` menu entry — so
   * passing it keeps ONE capability behind ONE gate instead of two that can
   * disagree. Omit it on a single-owner host (open source), where manage is the
   * correct answer for the only user there is.
   */
  canManageShares?: boolean;
  /**
   * Host-only pages reachable from the host's Space Selector menu that should
   * surface as the contextual sidebar row like Activity does — see
   * `HostContextualNavItem`. Keep it referentially stable (memoize it); it
   * feeds the row's memo.
   */
  hostContextualNavItems?: readonly HostContextualNavItem[];
  /**
   * Opens the host's Vault settings, where a person saves the secrets a
   * workflow step or schedule names (`secrets.NAME`). Settings dialogs belong to
   * the host, so the "Open Vault settings" links inside the dashboard call this.
   * Omit it and those links open the Cloud settings URL in a new tab.
   */
  onOpenVaultSettings?: () => void;
}

const NO_HOST_CONTEXTUAL_NAV_ITEMS: readonly HostContextualNavItem[] = [];

/**
 * The Busabase workbench chrome (sidebar node tree + header), shared by every host.
 * Builds the nav from the space's node tree and renders sharelib's
 * `DashboardLayout`; the host passes its `chrome` (real session in the cloud,
 * local stubs in the open-source app).
 *
 * Thin permission wrapper over `DashboardShellInner`: the provider has to be
 * mounted by a component ABOVE the one that reads it, and the shell body itself
 * is a reader now (the sidebar row's Share action is manage-gated). Splitting
 * it here means every dialog the sidebar opens — Share above all — resolves the
 * host's real level through the ordinary `useWorkspacePermissionLevel()`
 * context instead of a second, parallel prop chain that could disagree with it.
 */
export function BusabaseDashboardShell({
  submitPermissionLevel = "manage",
  ...props
}: BusabaseDashboardShellProps) {
  return (
    // Folder mode (`/f/<slug>/…`) is read here, above the sidebar AND the
    // content, so both see the same narrowed router. A host that already
    // wrapped its whole tree turns this into a pass-through.
    <BusabaseFolderModeRouter>
      <SubmitPermissionProvider permissionLevel={submitPermissionLevel}>
        <CoreI18nProvider locale={props.locale}>
          {/* A public page has no shell: who is in a space is not for its visitors to know. */}
          <IdentityCardsProvider orpc={props.orpc} viewerId={props.currentUserId}>
            <DashboardShellInner {...props} />
          </IdentityCardsProvider>
        </CoreI18nProvider>
      </SubmitPermissionProvider>
    </BusabaseFolderModeRouter>
  );
}

function DashboardShellInner({
  showNodePreviews,
  children,
  nodes,
  waitingCount,
  onSearchClick,
  onCreateClick,
  chrome,
  orpc,
  locale,
  availableAirAppEngines,
  notConfiguredAirAppEngines,
  airAppEnginePlanGate,
  onMoveNode,
  loadingNodeIds,
  nodesLoading = false,
  onExpandNode,
  checkIsDescendant,
  agentIntegration,
  cacheSpaceKey = "local",
  currentUserId,
  canManageShares: canManageSharesProp,
  hostContextualNavItems = NO_HOST_CONTEXTUAL_NAV_ITEMS,
  onOpenVaultSettings,
}: BusabaseDashboardShellProps) {
  // The node targeted by the sidebar "•••" → Settings/Rename/Permissions
  // actions; drives the one shared `NodeSettingsDialog` rendered below (only
  // when a host wired `orpc`). Rename and Permissions used to be two separate
  // dialogs (`NodeRenameDialog`/`NodePermissionsDialog`) with their own
  // target state each — now they're tabs of the same dialog, so one target
  // (carrying which tab to land on, and whether to focus the name field)
  // replaces all three. Base nodes omit Settings, but offer Rename here as
  // well as the existing entry point in their Design tab.
  const [location, navigate] = useLocation();
  const currentSearch = useSearch();
  // A folder row's double-click follows the same link as its hover Enter (which
  // NavMain opens with the current query kept). Read through a ref so the nav
  // item context does not rebuild on every query-string change.
  const currentSearchRef = useRef(currentSearch);
  currentSearchRef.current = currentSearch;
  const enterFolderByHref = useCallback(
    (href: string) => navigate(mergeSearchIntoHref(href, currentSearchRef.current)),
    [navigate],
  );
  // Folder mode: which folder the URL narrows the workbench to (null = the
  // whole space). Everything below that scopes itself reads this one value.
  const folderRoute = useFolderModeRoute();
  const focusSlug = folderRoute.folderSlug;
  // Read back from the provider our own wrapper mounts below, so there is
  // exactly one resolved level in play for this subtree — the sidebar rows and
  // the dialogs they open answer from the same context rather than from
  // independently-threaded props that can disagree.
  //
  // NOTE for the `canManageShares` fallback below: develop's version of this
  // comment said the hook "outside that provider resolves to its `manage`
  // default". That was true when the shell sat outside the provider; this
  // branch is what moved the provider UP to wrap the shell, so the hook now
  // returns the host-stated level here too. The fallback is therefore no
  // longer a default-to-manage — it is the real level — which makes it
  // correct for a Cloud viewer as well, not only for the single-owner install.
  const permissionLevel = useWorkspacePermissionLevel();
  // All three `embedLinks.*` procedures are `workspace("manage")` — same
  // predicate `NodeActionsMenu` applies to the node-detail toolbar's Share
  // entry, so the sidebar row and the toolbar agree about a given node.
  const canManageShareSettings = hasApiKeyLevel(permissionLevel, "manage");
  // `nodes.share.list` behind the "Shared" filter and the `/shared` audit page
  // is `workspace("manage")` too, but it stays its OWN boolean: an explicit
  // host prop still wins, and the two are separate capabilities that merely
  // happen to require the same level today. The server's own "no"
  // (`sharedFilterDenied` below) remains the backstop either way.
  const canManageShares = canManageSharesProp ?? hasApiKeyLevel(permissionLevel, "manage");
  // The create dialog submits at the workspace level, so someone who may not
  // even propose here would open it onto a form with no button but Cancel.
  const canCreate = hasApiKeyLevel(permissionLevel, "changeRequest");
  const [settingsTarget, setSettingsTarget] = useState<{
    id: string;
    name: string;
    slug: string;
    type: string;
    tab: NodeSettingsTab;
    /** Carried explicitly rather than derived from `tab`: the Settings and
     *  Rename actions open the SAME General tab and differ only here — Rename
     *  lands with the name selected, Settings lands neutral. See
     *  `node-actions-menu.tsx`'s header for the full "why both exist". */
    focusField?: "name";
  } | null>(null);
  // Permissions is a cloud-only surface — see `node-settings-permissions-slot.tsx`.
  // The sidebar Permissions action is only offered when a host injected a panel.
  const hasPermissionsPanel = useContext(NodeSettingsPermissionsSlotContext) !== null;
  // The node targeted by the sidebar "•••" → "Move to…" action; drives the
  // `NodeMoveDialog` rendered below (only when a host wired `onMoveNode`).
  const [moveTarget, setMoveTarget] = useState<{ id: string; name: string } | null>(null);
  // The node targeted by the sidebar "•••" → "Agent prompts" action. Unlike
  // Move/Rename/Permissions this needs no mutation and no host wiring — the
  // dialog only reads the node-type registry and copies text — so it is offered
  // unconditionally on every node type.
  // No `metadata` here any more: the custom prompts it used to carry are their
  // own column now, fetched by the dialog when it opens. Keeping them on the
  // sidebar row was "free" only in the sense that the list already paid for it —
  // on every load, for every node, whether or not anyone opened this dialog.
  const [promptsTarget, setPromptsTarget] = useState<{
    id: string;
    name: string;
    type: string;
  } | null>(null);
  // The node targeted by the sidebar "•••" → "Share" / "Delete" actions. Both
  // carry more of the node than the other targets do: Share needs the slug to
  // build the public URL and the type to label the dialog, Delete needs the
  // type for its confirm copy and the child count so a folder warns about the
  // subtree it will archive along with it.
  const [shareTarget, setShareTarget] = useState<{
    id: string;
    name: string;
    slug: string;
    type: string;
  } | null>(null);
  const deleteReturnFocusRef = useRef<HTMLElement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
    type: string;
    childCount: number;
    /** The node's own route, captured at click time so the dialog can tell
     *  whether deleting it strands the user on a now-dead page. */
    href: string | null;
  } | null>(null);
  // Flat id → NodeVO index over the REAL tree (not the display-flattened
  // NavItem tree) so drag-and-drop can check a drop target's actual type and
  // walk its true ancestor chain, regardless of how the sidebar visually
  // nests/unwraps folders.
  const nodeIndex = useMemo(() => {
    const map = new Map<string, NodeVO>();
    const visit = (list: NodeVO[]) => {
      for (const node of list) {
        map.set(node.id, node);
        if (node.children.length > 0) visit(node.children);
      }
    };
    visit(nodes);
    return map;
  }, [nodes]);

  // A node may only become the child of `parentId` if that parent isn't the
  // node itself or one of its own descendants (would orphan the subtree in a
  // cycle). `parentId === null` means the space root, which is always valid.
  // Mirrors the server-side guard in `mergeNodeMove`.
  const isValidParentId = (draggedId: string, parentId: string | null): boolean => {
    if (parentId === null) return true;
    if (parentId === draggedId) return false;
    let cursor: NodeVO | undefined = nodeIndex.get(parentId);
    while (cursor) {
      if (cursor.id === draggedId) return false;
      cursor = cursor.parentId ? nodeIndex.get(cursor.parentId) : undefined;
    }
    return true;
  };

  // Shared by both the live drag-over indicator (NavMain's `isDropAllowed`
  // prop) and the final drop handler below, for EVERY drop position — not
  // just "inside". A "before"/"after" drop reparents the dragged node into
  // the target's OWN parent, which is just as capable of creating a cycle
  // (drag an ancestor folder to sit as a sibling inside one of its own
  // descendants) as dropping directly "inside" a descendant is. The one
  // "inside"-only extra rule: the target itself must actually be a container.
  const isDropAllowed = (
    draggedId: string,
    targetId: string,
    position: NavDropPosition,
  ): boolean => {
    const target = nodeIndex.get(targetId);
    if (!target) return false;
    if (position === "inside") {
      return hasCapability(target.type, "container") && isValidParentId(draggedId, targetId);
    }
    return isValidParentId(draggedId, target.parentId ?? null);
  };

  // Resolves the candidate new parent id for a drop at `position` on `target`
  // — `targetId` itself for "inside", `target`'s own parent for
  // "before"/"after" (a reorder reparents into the target's sibling level).
  // Shared by the local pre-check and the server gate below so both ask the
  // exact same question.
  const candidateParentIdFor = (targetId: string, position: NavDropPosition): string | null => {
    if (position === "inside") return targetId;
    return nodeIndex.get(targetId)?.parentId ?? null;
  };

  const handleNodeDrop = async ({ draggedId, targetId, position }: NavNodeDropParams) => {
    if (!onMoveNode) return;
    // Fast local pre-check (same as the live drag-over cue) — catches every
    // cycle detectable from whatever's currently loaded, and every non-cycle
    // rejection (e.g. dropping "inside" a non-container). Always run first
    // since it's free and covers the common case.
    if (!isDropAllowed(draggedId, targetId, position)) return;
    // Server-authoritative gate for the one thing the local check can't fully
    // rule out: `targetId`'s subtree may extend beyond what's loaded
    // client-side (lazy-loaded folders), so a candidate parent that's
    // actually a descendant of `draggedId` through an unloaded branch would
    // otherwise slip past `isValidParentId`'s local walk. Skipped when the
    // host doesn't supply `checkIsDescendant` (it always loads the whole
    // tree up front, so the local walk is already authoritative there).
    const candidateParentId = candidateParentIdFor(targetId, position);
    if (checkIsDescendant && candidateParentId !== null) {
      if (candidateParentId === draggedId) return;
      const candidateIsDescendantOfDragged = await checkIsDescendant({
        nodeId: candidateParentId,
        potentialAncestorId: draggedId,
      });
      if (candidateIsDescendantOfDragged) return;
    }
    if (position === "inside") {
      const target = nodeIndex.get(targetId);
      onMoveNode({
        nodeId: draggedId,
        parentNodeId: targetId,
        position: target?.children.length ?? 0,
      });
      return;
    }
    const target = nodeIndex.get(targetId);
    if (!target) return;
    onMoveNode({
      nodeId: draggedId,
      parentNodeId: target.parentId ?? undefined,
      position: position === "before" ? target.position : target.position + 1,
    });
  };

  const messages = useCoreMessages(locale);
  // Same fallback `useCoreMessages` applies, for the locator text it pairs with.
  const coreLocale = isCoreLocale(locale) ? locale : "en";
  const folderCopy = folderModeMessages[coreLocale];
  const nav = messages.nav;
  const navMainLabels = {
    dragToReorder: messages.shell.dragToReorder,
    new: nav.new,
    delete: messages.nodeDetail.delete,
    more: messages.shell.more,
    toggle: messages.shell.toggle,
    expand: messages.shell.expand,
    collapse: messages.shell.collapse,
  };
  // The "Workspace" group label doubles as the header-action key, so reuse one value.
  const workspaceLabel = nav.workspace;
  const assetsLabel = nav.assets;

  // Which functional area the contextual sidebar row points at. Seeded from the
  // current location only — reading sessionStorage during render would diverge
  // from the server's HTML and break hydration, so the restore happens in the
  // mount effect below instead. (`location` is declared once at the top of the
  // component, shared with the node-action dialogs.)
  const activeContextualKey = contextualKeyForPath(location, hostContextualNavItems);
  const [lastContextualKey, setLastContextualKey] = useState<string | null>(activeContextualKey);
  // Restore after a hard navigation (reload / new tab / SSR deep link), which
  // remounts the shell and would otherwise drop the row mid-review. Skipped when
  // the current route already supplies a key — that one is newer than storage.
  useEffect(() => {
    if (activeContextualKey) return;
    const stored = readStoredContextualNavKey(hostContextualNavItems);
    if (stored) setLastContextualKey(stored);
  }, [activeContextualKey, hostContextualNavItems]);
  useEffect(() => {
    if (!activeContextualKey) return;
    setLastContextualKey(activeContextualKey);
    try {
      window.sessionStorage.setItem(CONTEXTUAL_NAV_STORAGE_KEY, activeContextualKey);
    } catch {
      // Storage unavailable — the in-memory state above still carries the row.
    }
  }, [activeContextualKey]);

  // Which view the Workspace group is currently showing — the node tree
  // (default), or one of the flat lists that REPLACE it. Seeded with the
  // default rather than read from storage: this component server-renders, and
  // a storage read during init would produce HTML the server never emitted.
  // Restored in the mount effect below instead — the exact same shape as
  // `lastContextualKey` above, for the exact same reason.
  //
  // One menu, one choice, for the whole space and for a folder alike: folder
  // mode is only a narrower SCOPE for the same filters (see `isInScope`). The
  // choice remembers the scope it was made in, so entering a folder starts on
  // its tree and leaving finds the whole space as it was left.
  const [workspaceFilterChoice, setWorkspaceFilterChoice] = useState<WorkspaceFilterChoice>(
    DEFAULT_WORKSPACE_FILTER_CHOICE,
  );
  // Set once the server has actually refused `nodes.share.list` for this
  // viewer. See `DISABLED_SHARED_LIST_QUERY` / `isPermissionDeniedError`: on a
  // host that has not yet stated a permission level above this shell, a real
  // 403 is the only honest evidence available, so the option is offered, tried
  // once, and then withdrawn for the session rather than left as a dead entry.
  const [sharedFilterDenied, setSharedFilterDenied] = useState(false);
  // "Shared" is the one filter that can be unavailable: its endpoint is
  // manage-level, so a viewer/member has nothing behind it. Hidden rather than
  // disabled — a greyed row that explains nothing is worse than a menu that
  // only offers what this person can actually do.
  const canUseSharedFilter = canManageShares && !sharedFilterDenied;
  useEffect(() => {
    setWorkspaceFilterChoice(readStoredWorkspaceFilter());
  }, []);
  const workspaceFilterScope = focusSlug ?? null;
  const handleWorkspaceFilterChange = useCallback(
    (next: WorkspaceFilterKey) => {
      setWorkspaceFilterChoice((current) => {
        const choice = withWorkspaceFilter(current, workspaceFilterScope, next);
        writeStoredWorkspaceFilter(choice);
        return choice;
      });
    },
    [workspaceFilterScope],
  );
  // What the Workspace group actually shows in the current scope.
  const activeWorkspaceFilter = workspaceFilterForScope(
    workspaceFilterChoice,
    workspaceFilterScope,
  );

  // The known-node cache backing the "Recent" filter. Scoped through the shared
  // `knownNodeCacheScope` formula so this shell and the `BusabaseDashboard` it
  // wraps (which is what WRITES the cache) can never end up on two scopes.
  const nodeCache = useMemo(
    () => createKnownNodeCache(knownNodeCacheScope(cacheSpaceKey, currentUserId)),
    [cacheSpaceKey, currentUserId],
  );
  // `getServerSnapshot` is the same function as the client one on purpose: the
  // cache degrades to "empty" without `localStorage` (see `known-node-cache.ts`),
  // so on the server it returns an empty snapshot rather than throwing, and the
  // first client render matches it.
  const nodeCacheSnapshot = useSyncExternalStore(
    nodeCache.subscribe,
    nodeCache.getSnapshot,
    nodeCache.getSnapshot,
  );

  // Notion-style Favorites: the current actor's favorited nodes, kept in their
  // own TanStack Query entry (invalidated after every toggle below) — never
  // wired when a host omitted `orpc` (same gate the Permissions action uses),
  // in which case `DISABLED_FAVORITES_QUERY` keeps the `useQuery` call itself
  // unconditional (rules of hooks) while never firing a request.
  const queryClient = useQueryClient();
  // The node the current route points at — the sidebar's own reading of the
  // location, independent of whichever detail view is rendered.
  const activeNodeRef = useMemo(() => parseSidebarNodeRoute(location), [location]);

  // Which folders sit on the path to that node. The sidebar cannot work this
  // out from its own tree: the tree is depth-bounded and lazily expanded, so
  // on a cold load (refresh / bookmark / shared link / "recently visited"
  // jump) none of the ancestors have been fetched, and an ancestor that has
  // not been fetched cannot be recognised as one. Asking the server once
  // breaks that deadlock — NavMain opens each id it gets back, and
  // `useLoadNodePath` below asks for all of their levels at once.
  const ancestorsQuery = useQuery(
    orpc && activeNodeRef
      ? {
          ...orpc.nodes.ancestors.queryOptions({
            input: { nodeId: activeNodeRef.slug, type: activeNodeRef.type },
          }),
          // A node's ancestry only changes when the node is MOVED, which
          // invalidates the whole `nodes` family anyway — so this never needs
          // a time-based refetch of its own.
          staleTime: Number.POSITIVE_INFINITY,
        }
      : DISABLED_ANCESTORS_QUERY,
  );
  const activeAncestorIds = useMemo(
    () => new Set(ancestorsQuery.data?.ancestorIds ?? []),
    [ancestorsQuery.data],
  );
  const activePath = useMemo(() => visibleAncestorPath(ancestorsQuery.data), [ancestorsQuery.data]);
  useLoadNodePath({ nodes, path: activePath, onExpandNode });

  // ── Folder mode ─────────────────────────────────────────────────────────
  // The focused folder as a real node. Top-level folders are already in the
  // depth-bounded tree; a deeper one (entered from its "•••" menu, or opened
  // from a shared `/f/…` link) arrives once its ancestors have been loaded
  // below — the same way the active row's are.
  const focusFolderNode = useMemo(() => {
    if (!focusSlug) return null;
    for (const node of nodeIndex.values()) {
      if (node.type === "folder" && node.slug === focusSlug) return node;
    }
    return null;
  }, [focusSlug, nodeIndex]);
  const focusAncestorsQuery = useQuery(
    orpc && focusSlug
      ? {
          ...orpc.nodes.ancestors.queryOptions({ input: { nodeId: focusSlug, type: "folder" } }),
          staleTime: Number.POSITIVE_INFINITY,
          // "No such folder" is an answer; a network blip is not, so retry that.
          retry: retryUnlessNotFound,
        }
      : DISABLED_FOCUS_ANCESTORS_QUERY,
  );
  const focusAncestorIds = focusAncestorsQuery.data?.ancestorIds;
  // `ancestorIds` keeps ancestors this person cannot see (`ancestors` drops
  // them). The tree never shows anything below such a folder, so the folder
  // can never be loaded into it — waiting for it would be an endless skeleton.
  const focusHasHiddenAncestor = useMemo(() => {
    const data = focusAncestorsQuery.data;
    if (!data) return false;
    const visible = new Set(data.ancestors.map((ancestor) => ancestor.id));
    return data.ancestorIds.some((id) => !visible.has(id));
  }, [focusAncestorsQuery.data]);
  // Load the ancestors together, then the folder itself (its id is only known once
  // its row is in the tree), so its rows (and one level below them) are in the tree
  // the sidebar renders from.
  const focusPath = useMemo(
    () => visibleAncestorPath(focusAncestorsQuery.data),
    [focusAncestorsQuery.data],
  );
  useLoadNodePath({ nodes, path: focusPath, onExpandNode });
  useEffect(() => {
    if (!onExpandNode || !focusFolderNode) return;
    if (focusFolderNode.hasChildren && focusFolderNode.children.length === 0) {
      onExpandNode(focusFolderNode.id);
    }
  }, [onExpandNode, focusFolderNode]);
  // A folder that is gone, archived, or not visible to this person: say so and
  // show the whole space rather than an empty, unexplained sidebar.
  const focusAncestorsLoaded =
    focusAncestorIds?.every((id) => {
      const node = nodeIndex.get(id);
      return node ? !((node.hasChildren ?? false) && node.children.length === 0) : false;
    }) ?? false;
  // Only a real "no such folder" ends folder mode; a request that failed for
  // any other reason (retried above) leaves the person where they are.
  const focusFolderMissing =
    Boolean(focusSlug) &&
    !nodesLoading &&
    (isNotFoundError(focusAncestorsQuery.error) ||
      (focusAncestorsQuery.isSuccess && focusAncestorsLoaded && !focusFolderNode));
  useEffect(() => {
    if (!focusFolderMissing) return;
    toast.message(folderCopy.notFound);
    navigate(folderModeExitHref(folderRoute), { replace: true });
  }, [focusFolderMissing, folderCopy.notFound, navigate, folderRoute]);
  // A folder this person can open, under one they cannot: open the same page
  // in the whole space (the folder page itself at the folder's root) and say why.
  const focusFolderUnreachable =
    Boolean(focusSlug) &&
    !focusFolderNode &&
    focusAncestorsQuery.isSuccess &&
    focusHasHiddenAncestor;
  useEffect(() => {
    if (!focusFolderUnreachable) return;
    toast.message(folderCopy.opensAsPage);
    navigate(
      folderModeExitHref(folderRoute, `${location}${currentSearch ? `?${currentSearch}` : ""}`),
      { replace: true },
    );
  }, [
    focusFolderUnreachable,
    folderCopy.opensAsPage,
    navigate,
    folderRoute,
    location,
    currentSearch,
  ]);
  // The first time this browser lands in a folder, say where they are and how
  // to get out — once, not on every entry. Waits for the folder itself so the
  // tip names it rather than its slug, and so a folder that turns out to be
  // missing or unreachable (both leave folder mode) never spends the tip.
  const focusFolderLoadedName = focusFolderNode?.name ?? null;
  useEffect(() => {
    if (!focusFolderLoadedName || !claimFolderModeIntro()) return;
    toast.message(fillFolderModeCopy(folderCopy.introToast, { name: focusFolderLoadedName }));
  }, [focusFolderLoadedName, folderCopy.introToast]);
  // Every node id under the focused folder that the client has loaded — the
  // search scope, and half of what Favorites are narrowed to (see below).
  const focusSubtreeIds = useMemo(() => {
    if (!focusFolderNode) return null;
    const ids = new Set<string>();
    const visit = (list: NodeVO[]) => {
      for (const node of list) {
        ids.add(node.id);
        if (node.children.length > 0) visit(node.children);
      }
    };
    visit(focusFolderNode.children);
    return ids;
  }, [focusFolderNode]);
  // This person's folder choice + "Mine" shortlist, kept on the server so it
  // follows them across devices (Cloud spaces live on separate subdomains, so
  // browser storage would not).
  // Read defensively: a host (or a test) may hand over a partial client from
  // before folder focus existed — then the feature is simply off.
  const folderFocusApi = orpc?.folderFocus as BusabaseQueryUtils["folderFocus"] | undefined;
  const folderFocusQuery = useQuery(
    folderFocusApi
      ? { ...folderFocusApi.get.queryOptions({}), staleTime: 30_000, retry: false }
      : DISABLED_FOLDER_FOCUS_QUERY,
  );
  const folderFocusState = folderFocusQuery.data ?? null;
  // The focused folder's name, for the header, the group's screen-reader
  // label and the first-entry tip — the server's copy covers a folder the tree
  // has not loaded yet.
  const focusFolderName = focusSlug
    ? (focusFolderNode?.name ?? folderFocusState?.focusFolder?.name ?? focusSlug)
    : "";
  // Every node under the focused folder, however deep — what Favorites are
  // narrowed to while inside it. The tree is loaded lazily, so the client
  // alone only knows the levels it has expanded: a doc favorited three levels
  // down would otherwise vanish from the group.
  const focusSubtreeQuery = useQuery(
    folderFocusApi && focusFolderNode
      ? {
          ...folderFocusApi.subtree.queryOptions({
            input: { folderNodeId: focusFolderNode.id },
          }),
          staleTime: 30_000,
          retry: retryUnlessNotFound,
        }
      : DISABLED_FOLDER_SUBTREE_QUERY,
  );
  // Every node in the current scope, however deep — null in the whole space.
  // The loaded tree covers what was created or moved here since the server
  // answered; the server covers the levels the tree has not expanded. ONE set
  // behind every scoped list (Favorites, Recent, Shared) and the search dialog.
  const scopeNodeIds = useMemo(() => {
    if (!focusSubtreeIds) return null;
    const ids = new Set(focusSubtreeIds);
    for (const id of focusSubtreeQuery.data?.nodeIds ?? []) ids.add(id);
    return ids;
  }, [focusSubtreeIds, focusSubtreeQuery.data]);
  const isInScope = useCallback(
    (nodeId: string) => !focusSlug || Boolean(scopeNodeIds?.has(nodeId)),
    [focusSlug, scopeNodeIds],
  );
  const setFolderFocusMutation = useMutation(
    folderFocusApi
      ? folderFocusApi.set.mutationOptions()
      : { mutationFn: async () => Promise.reject(new Error("Folder focus requires orpc")) },
  );
  const setDefaultFolderMutation = useMutation(
    folderFocusApi
      ? folderFocusApi.setDefault.mutationOptions()
      : { mutationFn: async () => Promise.reject(new Error("Folder focus requires orpc")) },
  );
  // `set` and `setDefault` answer with the whole new state. Writing it into the
  // cache (rather than invalidating) saves a second round of the server's
  // heaviest query — the "areas you work in" scan — on every folder entry.
  const storeFolderFocusState = useCallback(
    (next: FolderFocusStateVO) => {
      if (!folderFocusApi) return;
      queryClient.setQueryData(folderFocusApi.get.queryOptions({}).queryKey, next);
    },
    [folderFocusApi, queryClient],
  );
  const persistFolderFocus = useCallback(
    (folderNodeId: string | null) => {
      if (!folderFocusApi) return;
      setFolderFocusMutation.mutate({ folderNodeId }, { onSuccess: storeFolderFocusState });
    },
    [folderFocusApi, setFolderFocusMutation, storeFolderFocusState],
  );
  // Entering a folder (by click, by link, by the selector) records it as this
  // person's place to come back to — once per folder, and never for the space
  // default the landing redirect opened or the folder the server already has
  // (see `decideFolderFocusPersist`).
  const handledFocusIdRef = useRef<string | null>(null);
  const landedDefaultFolderIdRef = useRef<string | null>(null);
  const focusFolderId = focusFolderNode?.id ?? null;
  const folderFocusUnavailable = !folderFocusApi || folderFocusQuery.isError;
  const serverFocusFolderId = folderFocusState?.focusFolder?.id ?? null;
  const serverChosen = folderFocusState?.chosen ?? null;
  const folderFocusPersistState = useMemo(() => {
    if (folderFocusUnavailable) return null;
    if (serverChosen === null) return undefined;
    return { focusFolderId: serverFocusFolderId, chosen: serverChosen };
  }, [folderFocusUnavailable, serverFocusFolderId, serverChosen]);
  useEffect(() => {
    // Leaving the default folder for another one ends "just following the default".
    if (focusFolderId && landedDefaultFolderIdRef.current !== focusFolderId) {
      landedDefaultFolderIdRef.current = null;
    }
    const decision = decideFolderFocusPersist({
      focusFolderId,
      handledFolderId: handledFocusIdRef.current,
      state: folderFocusPersistState,
      landedDefaultFolderId: landedDefaultFolderIdRef.current,
    });
    if (decision === "none" || decision === "wait") return;
    handledFocusIdRef.current = focusFolderId;
    if (decision === "persist") persistFolderFocus(focusFolderId);
  }, [focusFolderId, folderFocusPersistState, persistFolderFocus]);
  const handleExitFolderMode = useCallback(() => {
    handledFocusIdRef.current = null;
    landedDefaultFolderIdRef.current = null;
    writeFolderReturnTarget(cacheSpaceKey, null);
    persistFolderFocus(null);
  }, [cacheSpaceKey, persistFolderFocus]);

  // Opening the space at its landing URL brings the person back to the folder
  // they last worked in (or, if they never chose, the space's default folder
  // for new members). Decided once per mount: any other URL — a shared link,
  // a bookmark, a node page — is honoured exactly as written.
  const initialLocationRef = useRef(location);
  const landingHandledRef = useRef(false);
  useEffect(() => {
    if (landingHandledRef.current) return;
    if (
      focusSlug ||
      !isLandingPath(initialLocationRef.current) ||
      location !== initialLocationRef.current ||
      folderFocusQuery.isError ||
      !folderFocusApi
    ) {
      landingHandledRef.current = true;
      return;
    }
    if (!folderFocusState) return;
    landingHandledRef.current = true;
    const ownChoice = folderFocusState.focusFolder;
    const target = ownChoice ?? (folderFocusState.chosen ? null : folderFocusState.defaultFolder);
    if (!target) return;
    // Opening the default is not the person's choice: it must not be saved as one.
    if (!ownChoice) landedDefaultFolderIdRef.current = target.id;
    // Links such as "your key expires soon" open a settings tab with the query of this URL.
    const query = currentSearch ? `?${currentSearch}` : "";
    navigate(`${folderModeEnterHref(folderRoute, target.slug)}${query}`, { replace: true });
  }, [
    currentSearch,
    focusSlug,
    location,
    folderFocusQuery.isError,
    folderFocusApi,
    folderFocusState,
    navigate,
    folderRoute,
  ]);

  // Following a search result, mention or link to a node OUTSIDE the folder
  // leaves folder mode (ordinary URL, whole-space sidebar) and remembers where
  // the person came from, so the sidebar can offer the way back.
  useEffect(() => {
    if (!focusSlug || !focusFolderNode || !activeNodeRef || !ancestorsQuery.isSuccess) return;
    if (activeNodeRef.type === "folder" && activeNodeRef.slug === focusSlug) return;
    if (activeAncestorIds.has(focusFolderNode.id)) return;
    writeFolderReturnTarget(cacheSpaceKey, { slug: focusSlug, name: focusFolderNode.name });
    navigate(
      folderModeExitHref(folderRoute, `${location}${currentSearch ? `?${currentSearch}` : ""}`),
      { replace: true },
    );
  }, [
    focusSlug,
    focusFolderNode,
    activeNodeRef,
    ancestorsQuery.isSuccess,
    activeAncestorIds,
    cacheSpaceKey,
    navigate,
    folderRoute,
    location,
    currentSearch,
  ]);
  const [returnTarget, setReturnTarget] = useState<FolderReturnTarget | null>(null);
  useEffect(() => {
    if (focusSlug) {
      writeFolderReturnTarget(cacheSpaceKey, null);
      setReturnTarget(null);
      return;
    }
    setReturnTarget(readFolderReturnTarget(cacheSpaceKey));
  }, [focusSlug, cacheSpaceKey]);
  const dismissReturnTarget = useCallback(() => {
    writeFolderReturnTarget(cacheSpaceKey, null);
    setReturnTarget(null);
  }, [cacheSpaceKey]);

  const favoritesQuery = useQuery(
    orpc ? orpc.nodes.listFavorites.queryOptions({}) : DISABLED_FAVORITES_QUERY,
  );
  const favoriteNodes = favoritesQuery.data ?? [];
  const favoriteNodeIds = useMemo(
    () => new Set(favoriteNodes.map((node) => node.id)),
    [favoriteNodes],
  );
  const toggleFavoriteMutation = useMutation(
    orpc
      ? orpc.nodes.toggleFavorite.mutationOptions()
      : { mutationFn: async () => Promise.reject(new Error("Favorites require orpc")) },
  );
  // Plain invalidate-and-refetch (no optimistic cache write): the Favorites
  // list is small and this keeps the toggle handler simple — P0 tradeoff, see
  // the sidebar-favorites spec's Roadmap for the optimistic-update follow-up.
  const handleToggleFavorite = useCallback(
    (node: NodeVO) => {
      if (!orpc) return;
      const wasFavorited = favoriteNodeIds.has(node.id);
      toggleFavoriteMutation.mutate(
        { nodeId: node.id },
        {
          onSuccess: () => {
            queryClient.invalidateQueries({
              queryKey: orpc.nodes.listFavorites.queryOptions({}).queryKey,
            });
            toast.success(messages.favorites.updated);
          },
          onError: () => {
            toast.error(
              wasFavorited ? messages.favorites.removeFailed : messages.favorites.addFailed,
            );
          },
        },
      );
    },
    [
      orpc,
      queryClient,
      favoriteNodeIds,
      toggleFavoriteMutation,
      messages.favorites.updated,
      messages.favorites.removeFailed,
      messages.favorites.addFailed,
    ],
  );

  // Managers choose which folder a member who never picked one lands in. A
  // view default only — it grants nothing and hides nothing.
  const defaultFolderId = folderFocusState?.defaultFolder?.id ?? null;
  const canSetDefaultFolder = Boolean(folderFocusApi) && hasApiKeyLevel(permissionLevel, "manage");
  const handleToggleDefaultFolder = useCallback(
    (node: NodeVO) => {
      const clearing = defaultFolderId === node.id;
      setDefaultFolderMutation.mutate(
        { folderNodeId: clearing ? null : node.id },
        {
          onSuccess: (next) => {
            storeFolderFocusState(next);
            toast.success(clearing ? folderCopy.defaultCleared : folderCopy.defaultSet);
          },
          onError: () => toast.error(folderCopy.defaultFailed),
        },
      );
    },
    [defaultFolderId, setDefaultFolderMutation, storeFolderFocusState, folderCopy],
  );

  // Single source of truth for "top-level after root-unwrap" — the exact
  // NavItem list rendered as the Bases tree's top level today. Hoisted into
  // its own memo (rather than an inline call) so it can be reused as-is by
  // the sidebar without recomputing per render.
  // Everything `buildNavItem` needs, assembled once and threaded through the
  // whole recursive build as a single object. This used to be nine positional
  // parameters forwarded by hand at four call sites — and a forgotten forward
  // is invisible to TypeScript (every callback is optional), which is exactly
  // how the Agent-prompts menu item silently failed to render on Bases-tree
  // rows. One object means a new action is added in one place and cannot be
  // dropped in transit.
  const locatorEnv = useMemo<CopyLocatorEnv>(
    () => ({ messages, locale: coreLocale, integration: agentIntegration }),
    [messages, coreLocale, agentIntegration],
  );
  const navItemContext = useMemo<NavItemContext>(
    () => ({
      showNodePreviews,
      onCreateChild: canCreate
        ? (node) => onCreateClick({ id: node.id, name: node.name })
        : undefined,
      labels: {
        newLabel: nav.new,
        openLabel: messages.common.open,
        permissionsLabel: messages.permissions.title,
        settingsLabel: messages.nodeSettings.menuLabel,
        renameLabel: messages.rename.title,
        favoriteAddLabel: messages.favorites.add,
        favoriteRemoveLabel: messages.favorites.remove,
        moveLabel: messages.move.menuLabel,
        agentPromptsLabel: messages.agentPrompts.title,
        copyForAgentLabel: messages.agentPrompts.copyForAgent,
        installSkillLabel: messages.agentPrompts.installSkill,
        shareLabel: messages.share.title,
        sharedMarkerLabel: messages.share.sharedMarker,
        restrictedMarkerLabel: messages.share.restrictedMarker,
        sharedViaAncestorMarkerLabel: messages.share.sharedViaAncestorMarker,
        deleteLabel: messages.nodeDetail.delete,
        enterFolderLabel: folderCopy.enter,
        setDefaultFolderLabel: folderCopy.setDefault,
        clearDefaultFolderLabel: folderCopy.clearDefault,
      },
      enterFolderHref: (node) => folderModeEnterHref(folderRoute, node.slug),
      onEnterFolder: enterFolderByHref,
      defaultFolderContext: canSetDefaultFolder
        ? { defaultFolderId, onToggle: handleToggleDefaultFolder }
        : undefined,
      loadingNodeIds,
      // Only offer the sidebar Permissions action when a host wired orpc AND
      // injected a permissions panel (cloud-only) — the dialog can't do
      // anything without either.
      onOpenPermissions:
        orpc && hasPermissionsPanel
          ? (node) =>
              setSettingsTarget({
                id: node.id,
                name: node.name,
                slug: node.slug,
                type: node.type,
                tab: "permissions",
              })
          : undefined,
      // Same orpc gate for the Favorites toggle action — no persistence layer
      // to call without it.
      favoriteContext: orpc ? { favoriteNodeIds, onToggle: handleToggleFavorite } : undefined,
      // Same orpc gate for the Settings action — `buildNavItem` further
      // excludes Base nodes regardless (they reach this dialog through the
      // Design tab's "Base Info" → Edit button instead).
      onOpenSettings: orpc
        ? (node) =>
            setSettingsTarget({
              id: node.id,
              name: node.name,
              slug: node.slug,
              type: node.type,
              tab: "general",
            })
        : undefined,
      // Rename is the same dialog and the same tab as Settings above — the
      // only difference is `focusField`, which lands the caret in the name
      // field. Kept as its own entry because renaming is the high-frequency
      // action and shouldn't cost an extra click into a settings surface.
      onOpenRename: orpc
        ? (node) =>
            setSettingsTarget({
              id: node.id,
              name: node.name,
              slug: node.slug,
              type: node.type,
              tab: "general",
              focusField: "name",
            })
        : undefined,
      // Only offer "Move to…" when a host wired `onMoveNode` — the dialog
      // can't do anything without a mutation to call.
      onOpenMove: onMoveNode
        ? (node) => setMoveTarget({ id: node.id, name: node.name })
        : undefined,
      onOpenAgentPrompts: (node) =>
        setPromptsTarget({
          id: node.id,
          name: node.name,
          type: node.type,
        }),
      // Right-click → "Copy for Agent": the node's locator (target line +
      // connection check) straight to the clipboard, no dialog. This shell sits
      // outside the dashboard's i18n/integration providers, so it passes what
      // it holds instead of reading context (same reason the prompts dialog
      // below takes `agentIntegration` explicitly).
      onCopyForAgent: (node) => void copyAgentLocator(locatorEnv, rowLocator(node, locatorEnv)),
      onInstallSkill: (node) =>
        void copySkillInstallPrompt(locatorEnv, rowLocator(node, locatorEnv), node.id),
      // Share and Delete carry the same orpc gate as Permissions/Rename: both
      // dialogs are pure mutation surfaces (a public link toggle, a node_delete
      // change request) with nothing to call without a wired client.
      onOpenShare: orpc
        ? (node) =>
            setShareTarget({ id: node.id, name: node.name, slug: node.slug, type: node.type })
        : undefined,
      canManageShareSettings,
      onOpenDelete: orpc
        ? (node) => {
            // Capture the stable trigger before selecting the menu item closes
            // and unmounts its menu. The modal opens after that transition.
            const focused = document.activeElement;
            const triggerId = focused?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
            const trigger = triggerId ? document.getElementById(triggerId) : focused;
            deleteReturnFocusRef.current = trigger instanceof HTMLElement ? trigger : null;
            setDeleteTarget({
              id: node.id,
              name: node.name,
              type: node.type,
              childCount: node.children.length,
              href: nodeHref(node),
            });
          }
        : undefined,
    }),
    [
      showNodePreviews,
      canCreate,
      onCreateClick,
      nav.new,
      messages.common.open,
      messages.permissions.title,
      messages.nodeSettings.menuLabel,
      messages.rename.title,
      messages.favorites.add,
      messages.favorites.remove,
      messages.move.menuLabel,
      messages.agentPrompts.title,
      locatorEnv,
      messages.agentPrompts.copyForAgent,
      messages.agentPrompts.installSkill,
      messages.share.title,
      messages.share.sharedMarker,
      messages.share.restrictedMarker,
      messages.share.sharedViaAncestorMarker,
      messages.nodeDetail.delete,
      loadingNodeIds,
      orpc,
      hasPermissionsPanel,
      favoriteNodeIds,
      handleToggleFavorite,
      onMoveNode,
      canManageShareSettings,
      folderCopy,
      folderRoute,
      enterFolderByHref,
      canSetDefaultFolder,
      defaultFolderId,
      handleToggleDefaultFolder,
    ],
  );

  // Single source of truth for "top-level after root-unwrap" — the exact
  // NavItem list rendered as the Bases tree's top level today. Hoisted into
  // its own memo (rather than an inline call) so it can be reused as-is by
  // the sidebar without recomputing per render.
  //
  // The scope's top level: the space's, with the system root unwrapped (ACL-
  // promoted nodes beside it kept), or — in folder mode — the folder's
  // children, the way a spreadsheet Base lists its tables. One builder for
  // both. A single click on a folder's name opens its page at every level, in
  // both views; entering a folder is always deliberate: the row's hover Enter,
  // a double-click, "•••" → Enter, or the folder selector (see `decorateNavItem`).
  const scopeTopLevelNodes = useMemo(
    () => (focusSlug ? (focusFolderNode?.children ?? []) : getSidebarTopLevelNodes(nodes)),
    [focusSlug, focusFolderNode, nodes],
  );
  const baseNavItems = useMemo(
    () => buildNavItems(scopeTopLevelNodes, navTreeOptions(navItemContext)),
    [scopeTopLevelNodes, navItemContext],
  );

  // The `nodes.list({ types })` narrowing for the active filter, or null when
  // the filter isn't a server type query at all. Drives both the query below
  // and "is this a flat mode" everywhere else in this component.
  //
  // Memoized because it returns a fresh array literal per call, and it is a
  // dependency of `typeFilterNavItems` below — unmemoized, that `useMemo` would
  // see a new identity on every render and rebuild a `NavItem` (actions array,
  // closures and all) for every app in the space each time the shell re-renders
  // for an unrelated reason, which is exactly the work the memo exists to skip.
  const workspaceFilterTypes = useMemo(
    () => nodeTypesForWorkspaceFilter(activeWorkspaceFilter),
    [activeWorkspaceFilter],
  );
  // Flat, ACL-filtered summaries for the Apps / Skills filters. Deliberately
  // swapped for the always-disabled stand-in outside those two modes — the
  // sidebar must not fetch the Apps list while someone is looking at the tree.
  //
  // Inside a folder the same query narrows to the folder's whole subtree
  // (`parentId`, every level — not just what the tree has loaded), and waits
  // until the folder has resolved to an id.
  const scopeFolderId = focusFolderNode?.id ?? null;
  const scopeResolved = !focusSlug || scopeFolderId !== null;
  const typeFilterQuery = useQuery(
    orpc && workspaceFilterTypes && scopeResolved
      ? orpc.nodes.list.queryOptions({
          input: scopeFolderId
            ? { types: workspaceFilterTypes, parentId: scopeFolderId }
            : { types: workspaceFilterTypes },
        })
      : DISABLED_NODE_TYPE_LIST_QUERY,
  );

  // Apps / Skills rows. `nodes.list({ types })` returns full `NodeVO`s (the
  // contract's own `nodeSchema`, just with `children: []` and
  // `hasChildren: false`), so these go through the SAME `buildNavItem` every
  // tree row does and keep their "•••" menu — then get flattened, exactly like
  // Favorites, because a flat list has no subtree to expand into.
  //
  // Sorted by name: the server orders by `position`, which is a tree-ordering
  // concept and reads as random once the tree is gone. Locale-aware so CJK
  // names don't sort by code point.
  const typeFilterNavItems = useMemo(() => {
    if (!workspaceFilterTypes) return [];
    const rows = [...(typeFilterQuery.data ?? [])].sort((a, b) =>
      a.name.localeCompare(b.name, locale),
    );
    return rows.flatMap((node) =>
      buildNavItem(node, { ...navItemContext, onCreateChild: undefined }).map(toFlatNavItem),
    );
  }, [workspaceFilterTypes, typeFilterQuery.data, navItemContext, locale]);

  // "Shared" rows: every node in the space carrying its OWN live public share.
  // A dedicated endpoint rather than a `nodes.list({ types })` narrowing,
  // because "published" is not a node type — and NOT `NodeVO.shared` either,
  // which `listNodeSummaries` deliberately leaves unset on type-filtered
  // listings (it passes no 5th argument to `toNodeVO`, so the key is absent,
  // which is "unresolved", not "false").
  //
  // Same always-disabled stand-in discipline as the type filters: looking at
  // the tree must not fetch this list behind it.
  const sharedListQuery = useQuery(
    orpc && activeWorkspaceFilter === "shared" && canUseSharedFilter
      ? orpc.nodes.share.list.queryOptions({ input: {} })
      : DISABLED_SHARED_LIST_QUERY,
  );
  // Latch the server's "no" for the rest of the session. Without the latch the
  // entry would reappear the moment the failed query is swapped back out for
  // the disabled stand-in (different query key, so no cached error), and a
  // viewer could click it again, and again.
  useEffect(() => {
    if (isPermissionDeniedError(sharedListQuery.error)) setSharedFilterDenied(true);
  }, [sharedListQuery.error]);

  // Rows for the "Shared" filter. A dedicated builder, for the same reason
  // `buildRecentNavItems` is one: a `SharedNodeVO` is not a `NodeVO`. It has no
  // `children`, no `parentId`, no `settings` — all of which `buildNavItem`
  // reads to decide the "•••" menu and the folder chrome — so synthesizing one
  // would mean inventing answers. These rows navigate, and carry the marker
  // that is the whole reason they are here.
  //
  // Order is the server's: newest grant first, the order a manager scans.
  const sharedNavItems = useMemo(
    () =>
      activeWorkspaceFilter === "shared"
        ? buildSharedNavItems(
            (sharedListQuery.data ?? []).filter((node) => isInScope(node.nodeId)),
            messages.share.sharedMarker,
            showNodePreviews,
          )
        : [],
    [
      activeWorkspaceFilter,
      sharedListQuery.data,
      messages.share.sharedMarker,
      isInScope,
      showNodePreviews,
    ],
  );

  // "Recent" rows, newest-first — `snapshot.visited` is ALREADY sorted by
  // `lastVisitedAt` DESC, so this must not re-sort it (unlike the type filters
  // above, where name order is the only sensible one). Scoped BEFORE the cap,
  // so a folder shows its own latest visits, not the in-folder remainder of
  // the whole space's.
  const recentNavItems = useMemo(
    () =>
      activeWorkspaceFilter === "recent"
        ? buildRecentNavItems(
            nodeCacheSnapshot.visited
              .filter((node) => isInScope(node.id))
              .slice(0, MAX_RECENT_SIDEBAR_ITEMS),
            showNodePreviews,
          )
        : [],
    [activeWorkspaceFilter, nodeCacheSnapshot.visited, isInScope, showNodePreviews],
  );

  // "Agents" rows: the agents connected to this space, read from the same
  // `agents.connections.list({ scope: "space" })` the side panel's agent picker
  // uses, so the two lists can never disagree about who is connected. Fetched
  // only while the filter is on, like every other filter's list.
  const agentConnectionsQuery = useQuery(
    orpc && activeWorkspaceFilter === "agents"
      ? {
          ...orpc.agents.connections.list.queryOptions({ input: { scope: "space" } }),
          refetchInterval: AGENT_SIDEBAR_REFETCH_MS,
        }
      : DISABLED_AGENT_CONNECTION_LIST_QUERY,
  );
  const agentNavItems = useMemo(
    () =>
      activeWorkspaceFilter === "agents"
        ? buildAgentNavItems(
            agentConnectionsQuery.data ?? [],
            agentAvailabilityCopy(coreLocale),
            coreLocale,
          )
        : [],
    [activeWorkspaceFilter, agentConnectionsQuery.data, coreLocale],
  );

  // Favorites nav group: a FLAT list of the actor's favorited nodes (already
  // fully resolved `NodeVO`s from `nodes.listFavorites`, not a tree to walk),
  // built via the same `buildNavItem` every Bases-tree row uses — see
  // `buildFavoriteItems` below for why each result is flattened to a plain,
  // non-expandable row. Only ever rendered non-empty (see `scrollNav` below),
  // mirroring the existing `scrollShortcutItems.length > 0` pattern.
  const favoriteNavItems = useMemo(
    () =>
      buildFavoriteItems(
        favoriteNodes.filter((node) => isInScope(node.id)),
        navItemContext,
      ),
    [favoriteNodes, navItemContext, isInScope],
  );

  // The one transient row for the functional area last visited (see
  // `contextualNavKeyForPath`) — at most ONE, so the sidebar never regrows into
  // the shortcut list this design replaced.
  const contextualNavItem: NavItem | null = useMemo(() => {
    switch (lastContextualKey) {
      case "inbox":
        return { title: nav.inbox, url: "/inbox", icon: Inbox };
      case "tasks":
        return { title: nav.tasks, url: "/tasks", icon: ListTodo };
      case "change-requests":
        return {
          title: nav.changeRequests,
          url: "/change-requests",
          icon: GitPullRequest,
          isCurrent: contextualNavKeyForPath(location) === "change-requests",
        };
      case "comments":
        return { title: nav.comments, url: "/comments", icon: MessageCircle };
      case "activity":
        return { title: nav.activity, url: "/activity", icon: Activity };
      case "schedules":
        return { title: nav.schedules, url: "/schedules", icon: CalendarClock };
      case "archived":
        return { title: nav.archive, url: "/archived", icon: Archive };
      case "assets":
        return { title: assetsLabel, url: "/assets", icon: Images };
      case "embed-links":
        return canManageShareSettings
          ? { title: nav.embedLinks, url: "/embed-links", icon: Link2 }
          : null;
      case "shared":
        // Gated like the filter above it: `/shared` is a manage-level audit
        // screen, so the lingering row is not offered to someone who would
        // only land on its insufficient-permission state.
        return canUseSharedFilter ? { title: nav.shared, url: "/shared", icon: Globe } : null;
      case "playbooks":
        return { title: nav.playbooks, url: "/playbooks", icon: BookOpen };
      case "agents":
        return { title: nav.agents, url: "/agents", icon: Bot };
      case "apps":
        return { title: nav.apps, url: "/apps", icon: LayoutGrid };
      case "templates":
        return { title: nav.templates, url: "/templates", icon: Shapes };
      case "graph":
        return { title: nav.graph, url: "/graph", icon: Network };
      default: {
        const host = hostContextualNavItems.find((item) => item.url === lastContextualKey);
        return host ? { title: host.title, url: host.url, icon: host.icon } : null;
      }
    }
  }, [
    lastContextualKey,
    hostContextualNavItems,
    location,
    nav.inbox,
    nav.tasks,
    nav.changeRequests,
    nav.comments,
    nav.activity,
    nav.schedules,
    nav.archive,
    nav.embedLinks,
    nav.shared,
    nav.playbooks,
    nav.agents,
    nav.apps,
    nav.templates,
    nav.graph,
    assetsLabel,
    canManageShareSettings,
    canUseSharedFilter,
  ]);

  // Pinned nav (fixed at the top, never scrolls): Home and Search. Inbox, Tasks,
  // Activity and the rest are in the Space Selector menu, and stand here as the
  // one contextual row after somebody went there. What stops without the reader
  // is not something to go looking for: the number is on Home, which opens with
  // exactly those and leads on to the Inbox, the tasks and the calendar.
  //
  // In folder mode Home is the folder's own page and Search searches the folder.
  // What waits stays UNscoped: it is never hidden just because it is about
  // something outside the folder.
  const pinnedNav: NavGroup[] = [
    {
      label: "",
      // Trim the group's bottom padding (p-2 → pb-1 = 4px) so the gap between
      // the pinned Search row and the first scroll item equals the 4px gap
      // between menu items — the split must be invisible.
      className: "pb-1",
      items: [
        focusSlug
          ? { title: folderCopy.folderHome, url: folderHomePath(focusSlug), icon: House }
          : { title: nav.home, url: "/home", icon: House, badge: waitingCount || undefined },
        { title: nav.search, url: "", icon: Search, onClick: "search" },
        // A folder's own page does not say what waits, so there the Inbox does.
        ...(focusSlug && waitingCount
          ? [
              {
                title: nav.inbox,
                url: "/inbox",
                icon: Inbox,
                badge: waitingCount,
                isCurrent: contextualNavKeyForPath(location) === "inbox",
              },
            ]
          : []),
      ],
    },
  ];
  // Never show a destination twice: with the Agents filter on, the group below IS the agent list — an "Agents"
  // row above it would repeat it, and light up together with the agent row
  // whenever an agent's page is open.
  const isShownAlready =
    (activeWorkspaceFilter === "agents" && lastContextualKey === "agents") ||
    (Boolean(focusSlug && waitingCount) && lastContextualKey === "inbox");
  const visibleContextualNavItem = isShownAlready ? null : contextualNavItem;

  // Scrollable nav (everything below the pinned header): the contextual row (when
  // any) + Favorites (only when non-empty) + Workspace node tree.
  const scrollNavBeforeWorkspace: NavGroup[] = [
    ...(visibleContextualNavItem
      ? [
          {
            label: "",
            // Flush top (pt-0) so the row sits 4px under the pinned Search row, while
            // keeping the default bottom padding (pb-2) so the gap down to the Workspace
            // section header is unchanged.
            className: "pt-0",
            items: [visibleContextualNavItem],
          },
        ]
      : []),
    // An empty Favorites section is exactly the clutter this feature is meant
    // to reduce — only rendered once the actor has favorited at least one
    // (still-visible, non-archived) node.
    ...(favoriteNavItems.length > 0
      ? [
          {
            label: nav.favorites,
            items: favoriteNavItems,
            className: "group-data-[collapsible=icon]:hidden",
          },
        ]
      : []),
  ];
  const filterLabels = useMemo(
    () => ({
      trigger: messages.sidebarFilter.trigger,
      options: {
        // The same option in both scopes — the tree — named for where it is.
        workspace: focusSlug ? folderCopy.thisFolder : messages.sidebarFilter.workspace,
        recent: messages.sidebarFilter.recent,
        shared: messages.sidebarFilter.shared,
        airapp: messages.sidebarFilter.airapp,
        skill: messages.sidebarFilter.skill,
        agents: messages.sidebarFilter.agents,
      },
    }),
    [messages.sidebarFilter, focusSlug, folderCopy.thisFolder],
  );
  const availableFilters = useMemo(
    () =>
      WORKSPACE_FILTERS.filter(
        (key) =>
          (key !== "shared" || canUseSharedFilter) &&
          // Inside a folder every option lists that folder's contents; the
          // space-wide ones (Agents) have nothing to narrow to there.
          !(focusSlug && isSpaceOnlyWorkspaceFilter(key)),
      ),
    [canUseSharedFilter, focusSlug],
  );
  // A stored (or just-denied) "shared" must not strand someone on a section
  // with no rows and no entry in the menu to get back out of.
  useEffect(() => {
    if (activeWorkspaceFilter === "shared" && !canUseSharedFilter) {
      handleWorkspaceFilterChange(DEFAULT_WORKSPACE_FILTER);
    }
  }, [activeWorkspaceFilter, canUseSharedFilter, handleWorkspaceFilterChange]);
  const workspaceFilterMenu = (
    <SidebarWorkspaceFilterMenu
      filters={availableFilters}
      labels={filterLabels}
      onChange={handleWorkspaceFilterChange}
      value={activeWorkspaceFilter}
    />
  );
  // Which rows the group renders right now. Only `workspace` reads the tree;
  // the other three REPLACE it with a flat list.
  const workspaceGroupItems =
    activeWorkspaceFilter === "workspace"
      ? baseNavItems
      : activeWorkspaceFilter === "recent"
        ? recentNavItems
        : activeWorkspaceFilter === "shared"
          ? sharedNavItems
          : activeWorkspaceFilter === "agents"
            ? agentNavItems
            : typeFilterNavItems;
  // Show the existing row skeleton rather than an empty group in BOTH loading
  // cases — the host's initial tree fetch, and a type filter's own query —
  // so switching to "Apps" doesn't flash an empty section first.
  //
  // Three cases now, not two: `workspaceFilterTypes === null` used to mean
  // "tree or Recent", and Recent is the only one of those that never loads.
  // "Shared" is a third thing — `null` types, but a real query of its own.
  //
  // Inside a folder, each also waits on its scope: the tree on the folder's
  // contents, the type query on the folder's id, and Recent / Shared on the
  // membership set they are filtered by (see `scopeNodeIds`).
  const focusFolderLoading =
    Boolean(focusSlug) &&
    (!focusFolderNode ||
      Boolean(loadingNodeIds?.has(focusFolderNode.id)) ||
      ((focusFolderNode.hasChildren ?? false) && focusFolderNode.children.length === 0));
  const scopeMembersLoading =
    !scopeResolved || (focusSubtreeQuery.isPending && focusSubtreeQuery.fetchStatus !== "idle");
  const showWorkspaceSkeleton = workspaceFilterTypes
    ? !scopeResolved || (typeFilterQuery.isPending && typeFilterQuery.fetchStatus !== "idle")
    : activeWorkspaceFilter === "shared"
      ? scopeMembersLoading || (sharedListQuery.isPending && sharedListQuery.fetchStatus !== "idle")
      : activeWorkspaceFilter === "recent"
        ? scopeMembersLoading
        : activeWorkspaceFilter === "agents"
          ? agentConnectionsQuery.isPending && agentConnectionsQuery.fetchStatus !== "idle"
          : nodesLoading || focusFolderLoading;
  // A filter that genuinely resolved to nothing. Kept distinct from "still
  // loading" above: "Nothing here yet" is an answer, and showing it while the
  // answer is still in flight would be a lie that corrects itself.
  const showWorkspaceEmpty =
    (activeWorkspaceFilter !== "workspace" || Boolean(focusSlug)) &&
    !showWorkspaceSkeleton &&
    workspaceGroupItems.length === 0;
  // Inside a folder the empty line names it, per filter.
  const folderEmptyCopy: Record<WorkspaceFilterKey, string> = {
    workspace: folderCopy.emptyFolder,
    recent: folderCopy.emptyRecent,
    shared: folderCopy.emptyShared,
    airapp: folderCopy.emptyApps,
    skill: folderCopy.emptySkills,
    // Never reached: Agents is not offered inside a folder (`availableFilters`).
    agents: messages.sidebarFilter.agentsEmpty,
  };
  // "New" inside a folder creates in that folder, like any other folder's "+".
  const createInScope = () =>
    focusFolderNode
      ? onCreateClick({ id: focusFolderNode.id, name: focusFolderNode.name })
      : onCreateClick();
  // The group's "+" adds what the group is showing. Under Agents that is a new
  // agent connection, not a node: creating a Doc from a list of agents would
  // land somewhere the person cannot see, with nothing on screen explaining it.
  const headerActionTitle =
    activeWorkspaceFilter === "agents" ? messages.sidebarFilter.connectAgent : nav.new;
  const showHeaderAction = canCreate || activeWorkspaceFilter === "agents";
  const headerActionClick = () => {
    if (activeWorkspaceFilter === "agents") {
      navigate("/agents/new");
      return;
    }
    createInScope();
  };
  const workspaceNavGroup: NavGroup = {
    // Still the plain string: it remains this group's React key AND the
    // argument `onHeaderActionClick` matches on, so the `+` action keeps
    // working no matter what the dropdown is showing.
    label: workspaceLabel,
    // The same dropdown in both scopes; inside a folder its options list only
    // that folder's contents, and the "+" creates there (`createInScope`).
    labelSlot: workspaceFilterMenu,
    items: workspaceGroupItems,
    headerAction: showHeaderAction ? Plus : undefined,
    headerActionTitle,
    className: "group-data-[collapsible=icon]:hidden",
    // The canonical node tree, and the ONLY group whose rows may be dragged.
    // Favorites above renders the very same node ids (see `buildFavoriteItems`);
    // letting it register them too gave one dnd-kit id two DOM rows, which lit
    // the drop indicator on both at once.
    //
    // Off in every FILTERED mode, for an additional and different reason: a
    // flat list carries no parent/sibling context, so a drop would compute a
    // `{ parentNodeId, position }` from whichever row happened to be rendered
    // next to it — silently reparenting or reordering something the user never
    // pointed at. There is no correct answer to "where did you drop it" when
    // the structure isn't on screen, so the gesture is simply not offered.
    draggable: activeWorkspaceFilter === "workspace",
  };
  const scrollNav: NavGroup[] = [...scrollNavBeforeWorkspace, workspaceNavGroup];

  const handleHeaderActionClick = (groupLabel: string) => {
    if (groupLabel === workspaceLabel) {
      headerActionClick();
    }
  };

  // The selector's "Mine" block, in priority order, each folder once.
  const folderMineEntries = useMemo(() => {
    if (!folderFocusState) return [];
    const seen = new Set<string>();
    const entries: FolderMineEntry[] = [];
    const add = (
      refs: ReadonlyArray<Omit<FolderMineEntry, "reason">>,
      reason: FolderMineEntry["reason"],
    ) => {
      for (const ref of refs) {
        if (seen.has(ref.id)) continue;
        seen.add(ref.id);
        entries.push({ ...ref, reason });
      }
    };
    add(folderFocusState.mine.pinned, "pinned");
    add(folderFocusState.mine.active, "active");
    add(folderFocusState.mine.recent, "recent");
    if (folderFocusState.defaultFolder) add([folderFocusState.defaultFolder], "default");
    return entries;
  }, [folderFocusState]);
  const topLevelFolders = useMemo(
    () =>
      getSidebarTopLevelNodes(nodes)
        .filter((node) => node.type === "folder" && node.slug)
        .map((node) => ({
          id: node.id,
          slug: node.slug,
          name: node.name,
          icon: node.icon ?? null,
        })),
    [nodes],
  );
  const folderModeHeader = focusSlug ? (
    <FolderModeSidebarHeader
      activeSpaceId={chrome.activeSpace?.id}
      allFolders={topLevelFolders}
      copy={folderCopy}
      enterHref={(slug) => folderModeEnterHref(folderRoute, slug)}
      exitHref={folderModeExitHref(folderRoute)}
      folder={{
        slug: focusSlug,
        name: focusFolderName,
        icon: focusFolderNode?.icon ?? null,
      }}
      mine={folderMineEntries}
      onExit={handleExitFolderMode}
      onSpaceChange={chrome.onSpaceChange}
      spaceName={chrome.activeSpace?.name}
      spaces={chrome.spaces}
    />
  ) : undefined;
  const folderScope = useMemo(
    () =>
      focusFolderNode
        ? {
            id: focusFolderNode.id,
            slug: focusFolderNode.slug,
            name: focusFolderNode.name,
            icon: focusFolderNode.icon,
            nodeIds: scopeNodeIds ?? new Set<string>(),
          }
        : null,
    [focusFolderNode, scopeNodeIds],
  );
  const handleNavItemAction = (action: string) => {
    if (action === "search") {
      onSearchClick();
    }
  };

  // `locale` only fed `messages`/`nav` above (this shell's own labels) — every
  // dialog below (Permissions, Rename, Move, Share, Delete, Agent prompts)
  // reads `useCoreI18n()` instead, and without re-establishing the provider
  // here they'd silently read the default English context. `<BusabaseDashboard>`
  // (index.tsx) sets up its OWN `CoreI18nProvider`, but this shell is the
  // sibling chrome that wraps its `children` (see `dashboard-view.tsx`'s
  // "sits outside the CoreI18nProvider that lives inside it" note for the same
  // shape of bug on `InstallFromGithubModal`) — a nested provider here is
  // harmless since a descendant `<BusabaseDashboard>` overrides it anyway.
  return (
    <CoreI18nProvider locale={locale}>
      {/* No Toaster here: each host mounts one (OSS `providers.tsx`, Cloud's root
          shell) on the same `sonner` copy core's `toast()` resolves to. */}
      <div data-busabase-dashboard-layout className="h-full min-h-0">
        <DashboardLayout
          {...chrome}
          sidebarHeader={folderModeHeader ?? chrome.sidebarHeader}
          className="h-full min-h-0"
          defaultOpen
          navMain={pinnedNav}
          navMainLabels={navMainLabels}
          mobileSidebarLabels={{
            title: messages.shell.mobileSidebarTitle,
            description: messages.shell.mobileSidebarDescription,
          }}
          resizeSidebarLabel={messages.shell.resizeSidebar}
          sidebarExtra={
            <div
              className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden group-data-[collapsible=icon]:overflow-hidden"
              data-busabase-sidebar-nav
            >
              {!focusSlug && returnTarget ? (
                <FolderReturnChip
                  copy={folderCopy}
                  href={folderModeEnterHref(folderRoute, returnTarget.slug)}
                  name={returnTarget.name}
                  onDismiss={dismissReturnTarget}
                />
              ) : null}
              <NavMain
                items={showWorkspaceSkeleton ? scrollNavBeforeWorkspace : scrollNav}
                labels={navMainLabels}
                onHeaderActionClick={handleHeaderActionClick}
                onNavItemAction={handleNavItemAction}
                onNodeDrop={onMoveNode ? handleNodeDrop : undefined}
                isDropAllowed={onMoveNode ? isDropAllowed : undefined}
                onExpand={onExpandNode ? (item) => item.id && onExpandNode(item.id) : undefined}
                activeAncestorIds={activeAncestorIds}
              />
              {showWorkspaceSkeleton ? (
                <SidebarGroup
                  aria-busy="true"
                  className="relative group-data-[collapsible=icon]:hidden"
                  data-workspace-nodes-loading="true"
                >
                  <div className="flex shrink-0 items-center px-2">
                    <SidebarGroupLabel className="flex h-6 flex-1 items-center font-medium text-muted-foreground text-xs">
                      {/* This skeleton stands in for the whole group while it
                          loads, label included — so it renders the SAME filter
                          control, not a dead copy of the word "Workspace".
                          Otherwise the dropdown would vanish and reappear on
                          every switch into Apps/Skills, which is exactly when
                          someone is most likely to want to switch again. */}
                      {workspaceFilterMenu}
                    </SidebarGroupLabel>
                  </div>
                  {showHeaderAction ? (
                    <SidebarGroupAction
                      className="top-2"
                      onClick={headerActionClick}
                      title={headerActionTitle}
                    >
                      <Plus className="size-4" />
                      <span className="sr-only">{headerActionTitle}</span>
                    </SidebarGroupAction>
                  ) : null}
                  <SidebarMenu aria-hidden="true" className="gap-1">
                    {WORKSPACE_SKELETON_ROWS.map((row) => (
                      <SidebarMenuItem data-workspace-node-skeleton-row key={row.id}>
                        <div className="flex h-8 min-w-0 items-center gap-2 overflow-hidden rounded-md px-2">
                          <Skeleton className="size-4 shrink-0 rounded" />
                          <Skeleton className={`h-3.5 ${row.width}`} />
                        </div>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroup>
              ) : null}
              {showWorkspaceEmpty ? (
                // A plain muted line rather than a `NavItem`: `NavItem` has no
                // disabled/non-interactive variant, and every row it renders is
                // a link. Faking one with an empty `url` would put a clickable,
                // focusable dead row in the tab order. The Workspace group is
                // always last in `scrollNav`, so rendering this straight after
                // `<NavMain>` lands it exactly where the missing rows would be.
                <div
                  className="px-4 py-1 text-sidebar-foreground/50 text-xs"
                  data-workspace-filter-empty="true"
                >
                  {focusSlug
                    ? fillFolderModeCopy(folderEmptyCopy[activeWorkspaceFilter], {
                        name: focusFolderName,
                      })
                    : activeWorkspaceFilter === "agents"
                      ? messages.sidebarFilter.agentsEmpty
                      : messages.sidebarFilter.empty}
                </div>
              ) : null}
            </div>
          }
          onHeaderActionClick={handleHeaderActionClick}
          onNavItemAction={handleNavItemAction}
          headerClassName="!h-0 !min-h-0 overflow-hidden border-0"
          hideSidebarTrigger
          pageClassName="gap-0 p-0"
          sidebarClassName="h-full"
        >
          <FolderScopeContext.Provider value={folderScope}>
            <OpenVaultSettingsProvider value={onOpenVaultSettings ?? null}>
              {children}
            </OpenVaultSettingsProvider>
          </FolderScopeContext.Provider>
        </DashboardLayout>
        {orpc && settingsTarget && (
          <AirAppEngineAvailabilityProvider
            engines={availableAirAppEngines}
            notConfiguredEngines={notConfiguredAirAppEngines}
            planGate={airAppEnginePlanGate}
          >
            <NodeSettingsDialog
              focusField={settingsTarget.focusField}
              initialTab={settingsTarget.tab}
              nodeId={settingsTarget.id}
              nodeName={settingsTarget.name}
              nodeSlug={settingsTarget.slug}
              nodeType={settingsTarget.type}
              onOpenChange={(next) => {
                if (!next) setSettingsTarget(null);
              }}
              open
              orpc={orpc}
            />
          </AirAppEngineAvailabilityProvider>
        )}
        {promptsTarget && (
          // The shell is chrome AROUND the dashboard, so this dialog sits
          // outside the `DashboardOrpcProvider` that `BusabaseDashboard` mounts
          // over its own children — it needs its own, or the sidebar row's
          // prompts dialog would be the one place with no Ask Agent button.
          <DashboardOrpcProvider orpc={orpc}>
            <NodeAgentPromptsDialog
              agentIntegration={agentIntegration}
              orpc={orpc ?? null}
              nodeId={promptsTarget.id}
              nodeName={promptsTarget.name}
              nodeType={promptsTarget.type}
              onOpenChange={(next) => {
                if (!next) setPromptsTarget(null);
              }}
              open
            />
          </DashboardOrpcProvider>
        )}
        {orpc && shareTarget && (
          <NodeShareDialog
            nodeId={shareTarget.id}
            nodeName={shareTarget.name}
            nodeSlug={shareTarget.slug}
            nodeType={shareTarget.type}
            onOpenChange={(next) => {
              if (!next) setShareTarget(null);
            }}
            open
            orpc={orpc}
          />
        )}
        {orpc && deleteTarget && (
          <NodeDeleteDialog
            childCount={deleteTarget.childCount}
            /* Only bounce to the workbench root when the node being deleted is
             the one currently open — otherwise the route you're on is about to
             404. Deleting some OTHER node from the sidebar must leave you
             exactly where you were; a detail page's own "•••" menu always
             qualifies for the redirect and keeps the default. */
            navigateHome={Boolean(
              deleteTarget.href &&
                (location === deleteTarget.href || location.startsWith(`${deleteTarget.href}/`)),
            )}
            returnFocusRef={deleteReturnFocusRef}
            nodeId={deleteTarget.id}
            nodeName={deleteTarget.name}
            nodeType={deleteTarget.type}
            onOpenChange={(next) => {
              if (!next) setDeleteTarget(null);
            }}
            open
            orpc={orpc}
          />
        )}
        {onMoveNode && moveTarget && (
          <NodeMoveDialog
            node={moveTarget}
            nodes={nodes}
            onMoveNode={onMoveNode}
            onOpenChange={(next) => {
              if (!next) setMoveTarget(null);
            }}
            open
          />
        )}
      </div>
    </CoreI18nProvider>
  );
}

// Resolve a node's dashboard URL (null if it has no detail screen).
// Base nodes carry their own slug — no need to cross-reference the bases list.
//
// Takes the two fields it actually reads rather than a whole `NodeVO`, so the
// flat listings that are NOT NodeVOs (the "Shared" filter's `SharedNodeVO`)
// resolve their route through this one function instead of re-spelling the
// Base special case somewhere it could drift.
export interface NavItemLabels {
  newLabel: string;
  openLabel: string;
  permissionsLabel: string;
  settingsLabel: string;
  renameLabel: string;
  favoriteAddLabel: string;
  favoriteRemoveLabel: string;
  moveLabel: string;
  agentPromptsLabel: string;
  copyForAgentLabel: string;
  installSkillLabel: string;
  shareLabel: string;
  /** Tooltip on the always-visible "this node is published" sidebar marker. */
  sharedMarkerLabel: string;
  /** Tooltip on the always-visible "this node's access is restricted" marker. */
  restrictedMarkerLabel: string;
  /** Tooltip on the fainter marker for a node public only via a shared ancestor. */
  sharedViaAncestorMarkerLabel: string;
  deleteLabel: string;
  /** "•••" → narrow the workbench to this folder (folder mode). */
  enterFolderLabel: string;
  setDefaultFolderLabel: string;
  clearDefaultFolderLabel: string;
}

/**
 * Wires the sidebar "•••" → "Add to Favorites"/"Remove from Favorites" toggle
 * (label reflects current state) into `buildNavItem` — omit to leave the
 * action off entirely (no host wired `orpc`, same gate the Permissions action
 * uses, since there's no persistence layer to call without it).
 */
interface FavoriteActionContext {
  favoriteNodeIds: Set<string>;
  onToggle: (node: NodeVO) => void;
}

/**
 * Wires the manager-only "•••" → "Set as new members' folder" toggle on
 * folder rows. Omit to leave it off (not a manager, or no `orpc`).
 */
interface DefaultFolderActionContext {
  defaultFolderId: string | null;
  onToggle: (node: NodeVO) => void;
}

/** What a sidebar row's agent-facing copy actions point at. */
const rowLocator = (node: NodeVO, { locale, integration }: CopyLocatorEnv): AgentLocator =>
  nodeLocator(
    {
      nodeId: node.id,
      nodeName: node.name,
      nodeType: node.type,
      spaceId: integration?.targetSpaceId,
      spaceName: integration?.targetSpaceName,
    },
    locale,
  );

/**
 * Everything the recursive nav build needs, in one object. Passed unchanged
 * from the Bases tree / `buildFavoriteItems` down through
 * `buildNavItems` → `decorateNavItem` at every depth, so adding an action
 * means touching `decorateNavItem` alone. The previous shape —
 * nine optional positional parameters re-listed at each forwarding site — made
 * a dropped forward both easy to write and impossible for TypeScript to catch
 * (a missing optional argument is just `undefined`); that is precisely how the
 * Agent-prompts item ended up absent from Bases-tree rows while present
 * everywhere else.
 *
 * Every `onOpen*` is optional and its absence removes that item from the menu —
 * a host that never wired `orpc`/`onMoveNode` has no mutation to run, so the
 * action would be dead UI.
 */
/** Exported for the focused row tests only, like `buildNodeMenuActions`. */
export interface NavItemContext {
  showNodePreviews?: boolean;
  /** Create inside a container ("•••" → New). Absent on flat lists (Favorites, filters). */
  onCreateChild?: (node: NodeVO) => void;
  labels: NavItemLabels;
  loadingNodeIds?: Set<string>;
  onOpenPermissions?: (node: NodeVO) => void;
  favoriteContext?: FavoriteActionContext;
  onOpenSettings?: (node: NodeVO) => void;
  onOpenRename?: (node: NodeVO) => void;
  onOpenMove?: (node: NodeVO) => void;
  onOpenAgentPrompts?: (node: NodeVO) => void;
  onCopyForAgent?: (node: NodeVO) => void;
  /** Skill rows only: copy the prompt that installs this skill in the person's own agent. */
  onInstallSkill?: (node: NodeVO) => void;
  onOpenShare?: (node: NodeVO) => void;
  onOpenDelete?: (node: NodeVO) => void;
  /** Absolute link that enters folder mode on a folder row (see `folder-mode-router`). */
  enterFolderHref?: (node: NodeVO) => string | null;
  /** Follows an `enterFolderHref` link — what a folder row's double-click does. */
  onEnterFolder?: (href: string) => void;
  defaultFolderContext?: DefaultFolderActionContext;
  /**
   * May this viewer manage either sharing family (`nodes.share.*` and
   * `embedLinks.*` are both `manage`)? Passed down as a resolved boolean
   * because this build runs outside React, and because the shell body is the
   * one place that reads permission context for the whole sidebar.
   */
  canManageShareSettings: boolean;
}

interface NodeMenuActions {
  /** Only containers expose Open inside the context menu. */
  openAction?: NavItemAction | null;
  /** Folders only: narrow the workbench to this folder. Sits right after Open. */
  enterAction?: NavItemAction | null;
  /** Containers only: create inside this one. Sits right after Enter. */
  createAction?: NavItemAction | null;
  agentPromptsAction?: NavItemAction | null;
  /** "Copy for Agent" — sits with Agent prompts, ahead of it. */
  copyForAgentAction?: NavItemAction | null;
  /** Skills only. Last of the agent-facing group. */
  installSkillAction?: NavItemAction | null;
  managementActions: Array<NavItemAction | null>;
  deleteAction?: NavItemAction | null;
}

/**
 * Keeps the agent-facing action at the top of every node menu without losing
 * the familiar Open-first convention for containers. Management actions form
 * a separate group below it, while Delete remains independently fenced off at
 * the end by its own `separatorBefore` flag.
 *
 * Exported for the focused ordering tests; this is not part of the package's
 * public exports map.
 */
export function buildNodeMenuActions({
  openAction,
  enterAction,
  createAction,
  agentPromptsAction,
  copyForAgentAction,
  installSkillAction,
  managementActions,
  deleteAction,
}: NodeMenuActions): NavItemAction[] {
  const visibleManagementActions = managementActions.filter(
    (action): action is NavItemAction => action !== null,
  );
  const agentActions = [copyForAgentAction, agentPromptsAction, installSkillAction].filter(
    (action): action is NavItemAction => Boolean(action),
  );

  if (agentActions.length > 0 && visibleManagementActions.length > 0) {
    visibleManagementActions[0] = {
      ...visibleManagementActions[0],
      separatorBefore: true,
    };
  }

  return [
    ...(openAction ? [openAction] : []),
    ...(enterAction ? [enterAction] : []),
    ...(createAction ? [createAction] : []),
    ...agentActions,
    ...visibleManagementActions,
    ...(deleteAction ? [deleteAction] : []),
  ];
}

/**
 * What the member sidebar adds to a node's row on top of its shape (see
 * `buildNavItems`): the "•••" menu, add-child, and the shared/restricted
 * marker. Applied at EVERY depth, so a folder nested arbitrarily deep gets the
 * exact same chevron/add-child/actions treatment as a top-level one.
 */
function decorateNavItem(
  node: NodeVO,
  shape: "container" | "leaf",
  href: string | null,
  ctx: NavItemContext,
): Partial<NavItem> {
  const {
    onCreateChild,
    labels,
    onOpenPermissions,
    favoriteContext,
    onOpenSettings,
    onOpenRename,
    onOpenMove,
    onOpenAgentPrompts,
    onCopyForAgent,
    onInstallSkill,
    onOpenShare,
    onOpenDelete,
    enterFolderHref,
    onEnterFolder,
    defaultFolderContext,
    canManageShareSettings,
  } = ctx;
  const enterUrl = node.type === "folder" && node.slug ? enterFolderHref?.(node) : null;
  const enterAction: NavItemAction | null = enterUrl
    ? { title: labels.enterFolderLabel, url: enterUrl, icon: LogIn }
    : null;
  const createAction: NavItemAction | null = onCreateChild
    ? { title: labels.newLabel, icon: Plus, onSelect: () => onCreateChild(node) }
    : null;
  const defaultFolderAction: NavItemAction | null =
    defaultFolderContext && node.type === "folder"
      ? {
          title:
            defaultFolderContext.defaultFolderId === node.id
              ? labels.clearDefaultFolderLabel
              : labels.setDefaultFolderLabel,
          icon: UserPlus,
          onSelect: () => defaultFolderContext.onToggle(node),
        }
      : null;
  // The "•••" Permissions action, shared by container and leaf rows so every
  // node type surfaced in the sidebar can be managed in place (matches buda's
  // per-agent Permissions menu entry). Only present when the host wired orpc.
  const permissionsAction: NavItemAction | null = onOpenPermissions
    ? {
        title: labels.permissionsLabel,
        icon: Shield,
        onSelect: () => onOpenPermissions(node),
      }
    : null;
  // The "•••" Settings action — opens `NodeSettingsDialog` on its General
  // tab (icon / name / description), with Info and Permissions one click away
  // in the same dialog. Base Settings remain accessible from the Design
  // tab's "Base Info" → Edit button instead of a separate sidebar entry.
  const settingsAction: NavItemAction | null =
    onOpenSettings && node.type !== "base"
      ? {
          title: labels.settingsLabel,
          icon: Settings,
          onSelect: () => onOpenSettings(node),
        }
      : null;
  // The "•••" Rename action — same shared mechanism as Permissions/Favorite,
  // and the same dialog as Settings above, only with the name field focused.
  // Available for Base nodes too, alongside their Design tab entry point.
  const renameAction: NavItemAction | null = onOpenRename
    ? {
        title: labels.renameLabel,
        icon: Pencil,
        onSelect: () => onOpenRename(node),
      }
    : null;
  // The "•••" Favorites toggle — same shared mechanism, one click, same menu
  // as Open/Permissions.
  // Label reflects the node's CURRENT membership in `favoriteNodeIds`, so a
  // freshly-favorited row immediately reads "Remove from Favorites" the next
  // time this menu opens (driven by the `nodes.listFavorites` query, refetched
  // after every toggle).
  const favoriteAction: NavItemAction | null = favoriteContext
    ? {
        title: favoriteContext.favoriteNodeIds.has(node.id)
          ? labels.favoriteRemoveLabel
          : labels.favoriteAddLabel,
        icon: Star,
        onSelect: () => favoriteContext.onToggle(node),
      }
    : null;
  // The "•••" "Move to…" action — opens `NodeMoveDialog` for this node.
  // Offered on every node type, since
  // `nodes.move` is a generic node-reparenting endpoint. Only present when
  // the host wired `onMoveNode` (no dialog without a mutation to call).
  const moveAction: NavItemAction | null = onOpenMove
    ? {
        title: labels.moveLabel,
        icon: FolderTree,
        onSelect: () => onOpenMove(node),
      }
    : null;
  // The "•••" "Agent prompts" action — opens the copy-paste prompt dialog for
  // this node. Offered on every node type and needs no host mutation (the
  // dialog only reads the registry and writes to the clipboard), so unlike the
  // others it has no capability/`orpc` gate beyond the callback being wired.
  const agentPromptsAction: NavItemAction | null = onOpenAgentPrompts
    ? {
        title: labels.agentPromptsLabel,
        icon: Sparkles,
        onSelect: () => onOpenAgentPrompts(node),
      }
    : null;
  // "Copy for Agent" — the node's locator prompt, copied in one step. Same
  // menu, so the right-click on a row (NavItem.openActionsOnContextMenu)
  // reaches it too.
  const copyForAgentAction: NavItemAction | null = onCopyForAgent
    ? {
        title: labels.copyForAgentLabel,
        icon: MapPin,
        onSelect: () => onCopyForAgent(node),
      }
    : null;
  const installSkillAction: NavItemAction | null =
    onInstallSkill && node.type === "skill"
      ? {
          title: labels.installSkillLabel,
          icon: Download,
          onSelect: () => onInstallSkill(node),
        }
      : null;
  // The "•••" Share action — offered when EITHER half of the Share dialog has
  // something to offer: a public link (types whose registry definition opts
  // into a working anonymous detail route) or an embed link (AirApp / Drive /
  // Skill qualify for this one and only this one). Same predicate as
  // `NodeActionsMenu`'s `canShare`; the dialog re-checks both itself.
  //
  // Both halves also ask WHO is looking. `nodes.share.*` and `embedLinks.*`
  // are all manage-level procedures, so a Cloud viewer/member has nothing
  // actionable behind this entry even when the node type supports a public
  // page. Keep the management affordance absent rather than opening onto 403s.
  const shareAction: NavItemAction | null =
    onOpenShare &&
    node.slug &&
    canManageShareSettings &&
    (publicAccessOf(node.type) !== "no" || isEmbeddableNodeType(node.type))
      ? {
          title: labels.shareLabel,
          icon: Globe,
          onSelect: () => onOpenShare(node),
        }
      : null;
  // The "•••" Delete action — archives to Trash (recoverable) after a confirm
  // dialog. Rendered last, in destructive red, behind a separator, so it can't
  // be hit by muscle memory aimed at the item above it.
  const deleteAction: NavItemAction | null = onOpenDelete
    ? {
        title: labels.deleteLabel,
        icon: Trash2,
        onSelect: () => onOpenDelete(node),
        variant: "destructive",
        separatorBefore: true,
      }
    : null;
  // The always-visible "this node has its own live public link" marker (see
  // `NodeVO.shared`). Deliberately NOT a hover action: an admin scanning the
  // tree should be able to see WHICH nodes are published without opening every
  // "•••" → Share dialog, which was the only way to find out before. A node
  // that is merely reachable because an ANCESTOR is shared carries no marker —
  // `shared` is the node's own share row, not the inherited scope.
  // …and the same treatment for the opposite state: a node whose access is
  // explicitly restricted (`NodeVO.explicitVisibility === "private"`). Same
  // argument as the globe — before this, the only way to learn that a node was
  // locked down was to open its "•••" → 权限 dialog, one node at a time.
  //
  // `statusIcon` holds exactly one icon, so the two markers have to be ordered.
  // The globe wins: a node that is BOTH private to the space AND carrying a
  // live public link is the genuinely alarming combination (you believe it is
  // locked, anonymous visitors can read it), and the marker that must survive
  // is the one announcing the exposure, not the one announcing the intent.
  //
  // Between the two sits the INHERITED exposure (`NodeVO.sharedViaAncestor`):
  // the same globe, one step fainter. Without it a Doc added to a published
  // folder looked private while anyone with the link could read it; drawing it
  // at full strength would instead make every child look like its own grant.
  // It outranks the lock for the same reason the own-share globe does.
  const sharedMarker = node.shared
    ? { statusIcon: Globe, statusIconTitle: labels.sharedMarkerLabel }
    : node.sharedViaAncestor
      ? {
          statusIcon: Globe,
          statusIconTitle: labels.sharedViaAncestorMarkerLabel,
          statusIconTone: "muted" as const,
        }
      : node.explicitVisibility === "private"
        ? { statusIcon: Lock, statusIconTitle: labels.restrictedMarkerLabel }
        : {};
  if (shape === "container") {
    const url = href ?? "";
    // A folder's hover control is Enter, not "+": creating inside it moved to
    // "•••" → New. A double-click on the row enters too; a single click still
    // just opens the folder's page.
    const folderEntry: Partial<NavItem> = enterUrl
      ? {
          rowAction: { icon: LogIn, title: labels.enterFolderLabel, href: enterUrl },
          onRowDoubleClick: onEnterFolder ? () => onEnterFolder(enterUrl) : undefined,
        }
      : onCreateChild
        ? { onAddChild: () => onCreateChild(node), addChildTitle: labels.newLabel }
        : {};
    return {
      ...sharedMarker,
      // Right-click a row → this same menu, "Copy for Agent" included.
      openActionsOnContextMenu: true,
      ...folderEntry,
      actions: buildNodeMenuActions({
        openAction: url ? { title: labels.openLabel, url, icon: FolderOpen } : null,
        enterAction,
        createAction,
        agentPromptsAction,
        copyForAgentAction,
        managementActions: [
          settingsAction,
          renameAction,
          permissionsAction,
          favoriteAction,
          defaultFolderAction,
          moveAction,
          shareAction,
        ],
        deleteAction,
      }),
    };
  }
  const leafActions = buildNodeMenuActions({
    agentPromptsAction,
    copyForAgentAction,
    installSkillAction,
    managementActions: [
      settingsAction,
      renameAction,
      permissionsAction,
      favoriteAction,
      moveAction,
      shareAction,
    ],
    deleteAction,
  });
  return {
    ...sharedMarker,
    openActionsOnContextMenu: true,
    actions: leafActions.length > 0 ? leafActions : undefined,
  };
}

/** The row-building options every member-sidebar tree shares: its shape plus these decorations. */
function navTreeOptions(ctx: NavItemContext): NavTreeOptions {
  return {
    loadingNodeIds: ctx.loadingNodeIds,
    decorate: (node, shape, href) => ({
      ...decorateNavItem(node, shape, href, ctx),
      ...(ctx.showNodePreviews && nodePreview(node)),
    }),
  };
}

/**
 * The NavItem(s) for one node and, for a container, its whole subtree.
 * Exported for the focused row tests; not part of the package's exports map.
 */
export function buildNavItem(node: NodeVO, ctx: NavItemContext): NavItem[] {
  return buildNavItems([node], navTreeOptions(ctx));
}

// A node's own NavItem stripped of every container-only field
// (`items`/`hasChildren`/`isLoadingChildren`/`onAddChild`/`addChildTitle`) —
// every node type the sidebar renders has its own detail-page url (see
// `nodeHref`), so this never loses navigability, only the (here meaningless,
// since these NodeVOs carry no live `children`) folder chrome a container-type
// row would otherwise render.
//
// Used by every FLAT group: Favorites, and the Apps/Skills workspace filters.
function toFlatNavItem(item: NavItem): NavItem {
  const {
    items: _items,
    hasChildren: _hasChildren,
    isLoadingChildren: _isLoadingChildren,
    onAddChild: _onAddChild,
    addChildTitle: _addChildTitle,
    ...rest
  } = item;
  return rest;
}

/**
 * Build the Favorites nav group from a FLAT list of already-resolved
 * `NodeVO`s (`nodes.listFavorites`'s result) — NOT a tree to walk, unlike
 * the Bases tree (`baseNavItems`). Reuses `buildNavItem` (same
 * title/icon/actions treatment every Bases-tree row gets, including the
 * Favorites toggle itself so "Remove from Favorites" is available right from
 * this group too) against each node with no `onCreateChild` affordance (a
 * Favorites shortcut row never offers "add child here"), then flattens away
 * any container-only fields the underlying node type might otherwise render.
 */
function buildFavoriteItems(favoriteNodes: NodeVO[], ctx: NavItemContext): NavItem[] {
  // A Favorites shortcut row never offers "add child here" (no `onAddChild`,
  // no "•••" → New), so the create callback is left out — everything else is
  // the Bases tree's exact context, which is what keeps the two menus identical.
  return favoriteNodes.flatMap((node) =>
    buildNavItem(node, { ...ctx, onCreateChild: undefined }).map(toFlatNavItem),
  );
}

/**
 * Build the sidebar's "Shared" rows from `nodes.share.list`.
 *
 * A dedicated builder rather than `buildNavItem`, for the same reason
 * `buildRecentNavItems` below is one: a `SharedNodeVO` is not a `NodeVO`. It
 * deliberately carries only what an audit row needs (identity + the grant
 * facts) and has no `children`, `parentId`, `description` or `settings` — all
 * of which `buildNavItem` reads to build the "•••" menu and the folder chrome.
 * Faking them would mean inventing answers (a Delete action reporting zero
 * children for a folder that has twenty).
 *
 * The marker is the point of the group, so unlike Recent these rows DO carry
 * one — and it is the same globe, with the same label, the tree already shows
 * (`share.sharedMarker`), because it means exactly the same thing here: this
 * node has its own live public link. Every row in this list is shared, so the
 * marker is not distinguishing rows from each other; it is what ties the list
 * back to the marks scattered through the tree, so the two never read as two
 * different features.
 */
function buildSharedNavItems(
  sharedNodes: SharedNodeVO[],
  sharedMarkerLabel: string,
  showNodePreviews?: boolean,
): NavItem[] {
  return sharedNodes.flatMap((node) => {
    const url = nodeHref(node);
    return url
      ? [
          {
            title: node.name,
            url,
            icon: nodeIconGlyph(resolveNodeIcon(node)),
            id: node.nodeId,
            ...(showNodePreviews &&
              nodePreview({ name: node.name, type: node.type, shared: true })),
            statusIcon: Globe,
            statusIconTitle: sharedMarkerLabel,
          },
        ]
      : [];
  });
}

/**
 * Build the sidebar's "Recent" rows from the client-side known-node cache.
 *
 * A DEDICATED builder rather than `buildNavItem`, because a `KnownNode` is not
 * a `NodeVO` and the difference is not cosmetic: the cache stores only
 * `id`/`type`/`name`/`slug`/`path`/`icon`/`lastVisitedAt`. It has no
 * `children`, no `parentId`, no `shared`, no `description`, no `settings` — all
 * of which `buildNavItem` reads to decide the "•••" menu, the published marker
 * and the folder chrome. Synthesizing them would mean inventing answers (a
 * "not shared" marker for a node that IS shared; a Delete action reporting a
 * child count of zero for a folder that has twenty), so these rows are plain
 * navigation links and nothing more. The tree, or the node's own page, is
 * where those actions live.
 *
 * Order is the caller's: `snapshot.visited` is already newest-first.
 */
function buildRecentNavItems(recentNodes: KnownNode[], showNodePreviews?: boolean): NavItem[] {
  return recentNodes.map((node) => ({
    title: node.name,
    // The cache stores the node's route path at write time (`nodeRoutePath`),
    // so there is nothing to re-derive here.
    ...(showNodePreviews && nodePreview(node)),
    url: node.path,
    icon: nodeIconGlyph(resolveNodeIcon(node)),
    id: node.id,
  }));
}
