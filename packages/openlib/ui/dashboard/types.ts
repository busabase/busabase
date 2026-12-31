import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export interface NavItemAction {
  title: string;
  icon?: LucideIcon;
  action?: string;
  url?: string;
  onSelect?: () => void;
  variant?: "default" | "destructive";
  /**
   * Renders a `DropdownMenuSeparator` immediately above this item. Use to fence
   * a destructive action (Delete) off from the ordinary ones so it can't be hit
   * by muscle memory aimed at the item above it. Ignored on the first item of a
   * menu (a leading rule would just be a stray line).
   */
  separatorBefore?: boolean;
}

/** A row's extra hover control (`NavItem.rowAction`). */
export interface NavItemRowAction {
  icon: LucideIcon;
  /** Tooltip and accessible name. */
  title: string;
  href?: string;
  onSelect?: () => void;
}

export interface NavItem {
  title: string;
  /** Supplemental content shown after dwelling on the expanded desktop row. */
  preview?: ReactNode | (() => ReactNode);
  /** Stable identity for rebuilt preview JSX. Change it whenever the preview data changes. */
  previewKey?: string;
  url: string;
  icon?: LucideIcon;
  isActive?: boolean;
  /**
   * Whether a row without sub-items stands for the open page, when its `url` does
   * not tell: some of its pages have another address. Left out, the `url` tells.
   */
  isCurrent?: boolean;
  /**
   * Sub-items, recursively — a sub-item is itself a full `NavItem`, so it may
   * carry its own `items` and render as a nested collapsible folder at any
   * depth (see NavMain, which renders rows recursively). An item with no
   * `items` (or an empty array) is a plain leaf row. This is a
   * backward-compatible widening of the previous flat, leaf-only sub-item
   * shape: a flat list of leaves is still valid, since a leaf is just a
   * `NavItem` whose `items` is undefined. `id` (below) doubles as the
   * drag-and-drop identity at every depth — a sub-item needs one to
   * participate in drag-and-drop (see NavMain's `onNodeDrop`).
   */
  items?: NavItem[];
  /**
   * Whether this item has children beyond what `items` carries. When `true`
   * and `items` is empty/undefined, NavMain still renders the row as an
   * expandable folder (chevron + `Collapsible`) instead of a leaf — for a
   * consumer that lazy-loads a folder's contents on first expand rather than
   * eagerly loading the whole tree. Omit/`false` is the existing behavior:
   * a row with no `items` renders as a plain leaf.
   */
  hasChildren?: boolean;
  /**
   * Shows a loading row inside this folder's `CollapsibleContent` (e.g. a
   * skeleton/spinner) while its children are being fetched — pair with
   * `hasChildren` + `onExpand` for a lazy-loaded folder. Ignored for a leaf
   * row (no `items`/`hasChildren`).
   */
  isLoadingChildren?: boolean;
  /**
   * Optional ID for the item (e.g., task ID for delete operations). Also
   * doubles as the drag-and-drop identity when NavMain's `onNodeDrop` is
   * supplied — items without an `id` are never draggable/droppable.
   */
  id?: string;
  /**
   * Optional delete callback for items that can be deleted
   * @param id - The ID of the item to delete
   */
  onDelete?: (id: string) => void;
  /**
   * Optional "add child" callback (e.g. a folder's hover "+"). Renders a Plus
   * action on the item that invokes this when clicked.
   */
  onAddChild?: () => void;
  addChildTitle?: string;
  /**
   * Optional extra hover control, drawn in the row's hover cluster just before
   * the "+" (e.g. busabase's "Enter" on a folder row, which narrows the sidebar
   * to it). `onSelect` wins over `href`; an internal `href` navigates in place
   * (wouter `~` paths included), an external one opens a new tab. Omit it and
   * the row renders exactly as before.
   */
  rowAction?: NavItemRowAction;
  /**
   * Optional handler for a quick double-click on the row's name or icon (not the
   * expand arrow or hover buttons). A double-click on the row no longer selects
   * its text. A single click keeps its usual behavior (the
   * row link navigates, the chevron toggles), so a double-click still runs
   * that first click before this. Omit it and nothing about the row changes.
   */
  onRowDoubleClick?: () => void;
  /**
   * Optional dropdown actions rendered from a row's hover "more" affordance.
   */
  actions?: NavItemAction[];
  moreActionsTitle?: string;
  /**
   * Optional click action key (e.g., "billing") for items that trigger actions instead of navigation
   */
  onClick?: string;
  /**
   * Optional badge content to display next to the item (e.g., counts)
   */
  badge?: string | number;
  /**
   * Optional persistent status icon at the trailing edge of the row — a state
   * marker (e.g. "this node is publicly shared"), NOT an action: no click
   * handler, skipped by the keyboard order.
   *
   * Unlike the hover cluster (`renderRowActions`) this is visible while the row
   * is IDLE, which is the whole point — you can scan a tree for the marked rows
   * without hovering each one. It shares that cluster's trailing slot, so it
   * fades out on hover/focus exactly as the controls fade in.
   */
  statusIcon?: LucideIcon;
  /** Tooltip/accessible label for `statusIcon`. Required for it to render. */
  statusIconTitle?: string;
  /**
   * `muted` draws `statusIcon` a step fainter — for a state the row inherits
   * rather than carries itself (e.g. public only because a parent folder is
   * shared), so it reads as secondary next to the rows that own the state.
   */
  statusIconTone?: "default" | "muted";
  /**
   * Right-clicking the row opens its `actions` menu (the same "•••" list)
   * instead of the browser's context menu. Opt-in, because it takes away the
   * native "Open link in new tab" — Shift+right-click still reaches it.
   */
  openActionsOnContextMenu?: boolean;
  /**
   * Optional space name for recent task items
   */
  spaceName?: string;
  /**
   * Optional ISO timestamp for item creation time
   */
  createdAt?: string;
  /**
   * Optional status for recent task items
   */
  status?: "pending" | "in_progress" | "waiting_for_input" | "completed" | "failed" | "cancelled";
  /** Structured creation source for recent session items. */
  source?: "acp" | null;
}

export interface NavGroup {
  label: string;
  icon?: LucideIcon;
  items: NavItem[];
  /**
   * Optional variant hint for SidebarTaskList rendering when this group is dynamic (e.g., Recent Tasks).
   */
  taskListVariant?: "dashboard" | "agent-manager";
  /**
   * Icon component for header action button (e.g., Plus icon for add button)
   */
  headerAction?: LucideIcon;
  /**
   * Accessible title/tooltip for the header action button
   */
  headerActionTitle?: string;
  /**
   * Whether items should be loaded dynamically (e.g., recent tasks)
   */
  isDynamic?: boolean;
  /**
   * Additional CSS class for the SidebarGroup
   * e.g., "group-data-[collapsible=icon]:hidden" to hide when sidebar is collapsed
   */
  className?: string;
  /**
   * Whether the task list is expanded (showing all tasks with scroll)
   */
  isExpanded?: boolean;
  /**
   * Callback when "See All" / "Show Less" is clicked
   */
  onExpandToggle?: () => void;
  /**
   * Total count of tasks (used to show "See All" when there are more)
   */
  totalCount?: number;
  /**
   * Default visible count before expansion
   */
  defaultVisibleCount?: number;
  /**
   * Whether this group's rows participate in drag-and-drop (requires NavMain's
   * `onNodeDrop`). Opt-in per group, NOT "every non-dynamic group", because a
   * group may legitimately render rows for ids that ANOTHER group already
   * renders — busabase's Favorites shows the same nodes as the Workspace tree.
   * Registering one dnd-kit id from two DOM rows made the drop indicator light
   * up on both rows at once and left it ambiguous which one a drop referred to.
   * Only the group that owns the canonical tree should set this.
   */
  draggable?: boolean;
  /**
   * Replaces the plain text inside this group's `SidebarGroupLabel` with custom
   * content — e.g. a dropdown that filters the group. Purely presentational:
   * `label` is still required and is still both the React key and the argument
   * handed to `onHeaderActionClick`, so the group's `+` action keeps working.
   */
  labelSlot?: ReactNode;
}

/** Labels for the built-in sidebar actions; omitted labels retain English defaults. */
export interface NavMainLabels {
  dragToReorder?: string;
  new?: string;
  delete?: string;
  more?: string;
  toggle?: string;
  expand?: string;
  collapse?: string;
}

export interface Space {
  name: string;
  logo: LucideIcon | string; // Support both icon components and custom image URLs
  plan?: string;
  /**
   * Optional one-line subtitle rendered UNDER the space name, in place of the
   * uppercase plan badge. Strictly additive: a space without `description`
   * renders byte-for-byte as it always has (plan badge). Used by white-label
   * hosts that replace the plan badge with a product tagline.
   */
  description?: string;
  id?: string;
  /**
   * Discriminates persisted workspace/developer spaces and synthetic remote
   * tunnel spaces. `SpaceSelector` only renders the Remote treatment for
   * `remote_tunnel`; the other values remain visually unchanged.
   */
  kind?: "workspace" | "developer" | "remote_tunnel" | null;
  /**
   * Whether a `kind: "remote_tunnel"` space's connection is currently live.
   * Undefined/irrelevant for a real space.
   */
  online?: boolean;
}

export interface UserData {
  name: string;
  email: string;
  avatar: string;
}

/** Labels for the user menu. Optional per key — each falls back to English. */
export interface NavUserLabels {
  accountSettings?: string;
  notifications?: string;
  logOut?: string;
  /** Account-switcher entries; only rendered when a switcher is present. */
  addAccount?: string;
  accountsFull?: string;
  logOutCurrent?: string;
  logOutAll?: string;
}

/**
 * One account signed in on this device, as `NavUser` renders it.
 *
 * Presentational only — deliberately structural rather than an import from
 * `share-domains`, so `openlib` stays free of an auth dependency. The
 * `SwitchableAccount` that `useAccountSwitcher` produces satisfies this shape.
 */
export interface SwitchableAccountView {
  userId: string;
  /** Identifies the row and is what gets handed back to `onSwitchAccount`. */
  sessionToken: string;
  name: string;
  email: string;
  image: string | null;
  isActive: boolean;
}

export interface UserMenuItem {
  label: string;
  href?: string;
  icon?: React.ComponentType<{ className?: string }>;
  external?: boolean;
  onClick?: () => void;
  /**
   * Draw a separator above this item, so it reads as the head of its own
   * section rather than one more line in a long list. Use it for the few
   * entries that must not be scanned past — a support channel buried tenth in
   * an undifferentiated list is effectively invisible. Ignored on the first
   * item (the group already has a separator above it).
   */
  startsSection?: boolean;
}

export interface AppBranding {
  name: string;
  /** URL path to the logo image */
  logo: string;
  href?: string;
  /** Optional description shown below the name */
  description?: string;
}
