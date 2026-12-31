"use client";

import type { CollisionDetection, DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import {
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "kui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "kui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "kui/tooltip";
import {
  ChevronRight,
  ExternalLink,
  GripVertical,
  MoreHorizontal,
  Plus,
  Trash2,
} from "lucide-react";
import {
  type CSSProperties,
  Fragment,
  memo,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useSearch } from "wouter";
import { SidebarTaskList } from "./SidebarTaskList";
import { mergeSearchIntoHref, SPALink } from "./SPALink";
import { resolveTreeDrop, type TreeDropRow, type TreeDropTarget } from "./tree-drop";
import type { NavGroup, NavItem, NavItemAction, NavItemRowAction, NavMainLabels } from "./types";

export type { NavDropPosition } from "./tree-drop";

import type { NavDropPosition } from "./tree-drop";

export interface NavNodeDropParams {
  /** The `id` of the dragged NavItem/sub-item. */
  draggedId: string;
  /** The `id` of the NavItem/sub-item the drag ended on. */
  targetId: string;
  position: NavDropPosition;
}

/**
 * Wraps a sidebar row to make it BOTH a drag source and a drop target.
 *
 * Deliberately `useDraggable` + `useDroppable`, NOT `useSortable`: a sortable
 * row belongs to a one-dimensional `SortableContext` whose strategy translates
 * every row mid-drag to preview a flat-list reorder. On a tree that preview is
 * meaningless (rows jump around) and actively harmful — the shifted rects fed
 * the drop-position maths, so reordering two children inside a folder resolved
 * against the folder's own header and moved the node out to the root. See
 * `tree-drop.ts` for the measurements. Plain draggable/droppable rows never
 * move, so their rects stay in the same coordinate space as the pointer.
 *
 * Rendered as its own component (rather than calling the hooks inline inside a
 * `.map()`) so they are called with a stable identity per row, matching the
 * rules of hooks.
 */
export interface NavRowDragProps {
  setNodeRef: (element: HTMLElement | null) => void;
  attributes: ReturnType<typeof useDraggable>["attributes"];
  listeners: ReturnType<typeof useDraggable>["listeners"];
  style: CSSProperties;
}

function DraggableRow({
  id,
  depth,
  isContainer,
  render,
}: {
  id: string;
  depth: number;
  isContainer: boolean;
  render: (p: NavRowDragProps) => ReactNode;
}) {
  const { attributes, listeners, setNodeRef: setDragRef, isDragging } = useDraggable({ id });
  // `depth`/`isContainer` ride along on the droppable so collision detection can
  // read them straight off the container it is already iterating, instead of
  // closing over a separate lookup table that could drift out of sync.
  const { setNodeRef: setDropRef } = useDroppable({ id, data: { depth, isContainer } });
  // One DOM node, two dnd-kit registrations — the row is its own drop target.
  const setNodeRef = useCallback(
    (element: HTMLElement | null) => {
      setDragRef(element);
      setDropRef(element);
    },
    [setDragRef, setDropRef],
  );
  return (
    <>
      {render({
        setNodeRef,
        attributes,
        listeners,
        // No transform/transition: the row stays exactly where it is for the
        // whole drag. The only feedback is this dimming plus the drop indicator
        // drawn on the target row (and the DragOverlay following the cursor).
        style: { opacity: isDragging ? 0.4 : 1 },
      })}
    </>
  );
}

interface NavKeyItem {
  title: string;
  url: string;
  id?: string;
  onClick?: string;
}

const getNavItemKey = (item: NavKeyItem, index: number, prefix = "item") =>
  [prefix, item.id, item.onClick, item.url, item.title, String(index)]
    .filter((v) => v !== undefined && v !== null && v !== "")
    .join(":");

const isExternalUrl = (url: string) => url.startsWith("http://") || url.startsWith("https://");

/**
 * Renders nothing; asks the consumer to load `item`'s children exactly once
 * per mount. Rendered only inside an OPEN folder that declares `hasChildren`
 * but has no loaded `items` yet, so mounting IS the "this folder is showing
 * and has nothing to show" signal.
 *
 * Why this and not the `Collapsible`'s own `onOpenChange`: a folder also opens
 * with no toggle event at all. `isOpen` is true whenever the folder — or any
 * descendant — is the active route, so merely NAVIGATING to a folder expands
 * it. Radix only fires `onOpenChange` for interactions with the trigger, so
 * that route-driven open never reached `onExpand`, and any folder past the
 * host's eager prefetch depth (whose children only ever arrive lazily) stayed
 * permanently, silently empty in the sidebar while its own detail page listed
 * the children just fine. Reacting to the rendered `isOpen` state instead of
 * to one of the events that can produce it covers every route into it.
 */
function NavLazyExpandTrigger({
  item,
  onExpand,
}: {
  item: NavItem;
  onExpand: (item: NavItem) => void;
}) {
  // Read through a ref so `item` — a fresh object on every parent render —
  // stays out of the dependency list. One ask per mount is exactly right: the
  // folder row this renders inside is keyed by the node's id, so a different
  // folder is a different mount.
  const itemRef = useRef(item);
  itemRef.current = item;
  useEffect(() => {
    onExpand(itemRef.current);
  }, [onExpand]);
  return null;
}

/**
 * The ONE button footprint for every hover-revealed row control, at every depth.
 *
 * `size-5` + a `size-4` icon deliberately matches kui's own `SidebarMenuAction`
 * (`w-5`, `[&>svg]:size-4`) rather than inventing a fourth size: leaf rows across
 * every app already render at those metrics, so folder rows converge onto the
 * existing design-system standard instead of everything converging onto a new one.
 */
const NAV_ROW_ACTION_BUTTON =
  "flex size-5 shrink-0 items-center justify-center rounded-md p-0 outline-none ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0";

/**
 * Keeps the cluster visible while its "•••" dropdown is open — without this the
 * menu closes the moment the pointer leaves the row to travel to the menu.
 */
const NAV_ROW_ACTIONS_OPEN_CLASS = "has-[[data-state=open]]:opacity-100";

/**
 * Trailing room a row's title must leave for its hover cluster, indexed by how
 * many controls that row renders.
 *
 * Derived rather than guessed: the cluster sits at `right-1` (4px) and packs N
 * `size-5` (20px) buttons with `gap-0.5` (2px), so it occupies 4 + 20N + 2(N−1)
 * px — 24, 46, 68, 90 for N = 1..4. Each entry is the next Tailwind spacing step
 * at or above that. Folder rows previously reserved a flat 96px for what is
 * really 68px of controls, which is why long names ("Personal Knowledge")
 * truncated on a 255px sidebar while ~28px of the row sat empty.
 */
/**
 * Longest pause between two presses that still counts as a double-click on a
 * row. The browser's own `dblclick` follows the OS setting (often 500ms or
 * more), which also catches two unrelated clicks on the same row.
 */
const ROW_DOUBLE_CLICK_MAX_MS = 250;

/**
 * True when a press landed on the row's name or icon. The expand arrow and the
 * hover buttons are excluded, and so is anything rendered in a portal (the "•••"
 * menu), whose events still bubble to the row through React.
 */
const isRowNamePress = (event: ReactMouseEvent) =>
  event.target instanceof Element &&
  event.currentTarget.contains(event.target) &&
  !event.target.closest("button");

const NAV_ROW_TRAILING_PADDING = ["pr-2", "pr-7", "pr-12", "pr-[4.5rem]", "pr-24"] as const;

const navRowTrailingPadding = (actionCount: number) =>
  NAV_ROW_TRAILING_PADDING[Math.min(actionCount, NAV_ROW_TRAILING_PADDING.length - 1)];

interface NavRowPreviewProps {
  children: ReactNode;
  preview: NavItem["preview"];
  disabled: boolean;
}

function NavRowPreview({ children, preview, disabled }: NavRowPreviewProps) {
  // SidebarProvider has a zero delay. Give every row its own dwell time,
  // including when moving straight from another open preview.
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const dismiss = useCallback(() => {
    cancel();
    setVisible(false);
  }, [cancel]);
  useEffect(() => {
    if (disabled) dismiss();
    return cancel;
  }, [disabled, dismiss, cancel]);

  const schedule = () => {
    if (disabled || visible || timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setVisible(true);
    }, 900);
  };

  const open = visible && !disabled;
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
    >
      <TooltipTrigger
        asChild
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch" && !event.buttons) schedule();
        }}
        // Cancel pending opens. Once open, Radix tracks movement across the gap to the card.
        onPointerLeave={cancel}
        onPointerCancel={dismiss}
        onPointerDown={dismiss}
        onClick={dismiss}
        onFocus={(event) => {
          if (event.target.matches(":focus-visible")) schedule();
        }}
        onBlur={dismiss}
        onKeyDown={(event) => {
          if (event.key === "Escape") dismiss();
        }}
      >
        {children}
      </TooltipTrigger>
      {open &&
        createPortal(
          <TooltipContent
            side="right"
            className="z-[100] w-72 max-w-[calc(100vw-24px)] whitespace-normal [overflow-wrap:anywhere] p-3"
          >
            {typeof preview === "function" ? preview() : preview}
          </TooltipContent>,
          document.body,
        )}
    </Tooltip>
  );
}

interface NavMainProps {
  items: NavGroup[];
  labels?: NavMainLabels;
  /**
   * Callback when a group's header action button is clicked
   * @param groupLabel - The label of the group whose action was clicked
   */
  onHeaderActionClick?: (groupLabel: string) => void;
  /**
   * Callback when a nav item with an action property is clicked
   * @param action - The action key from the nav item
   */
  onNavItemAction?: (action: string) => void;
  /**
   * Whether the task list is expanded (controlled externally)
   */
  isTaskListExpanded?: boolean;
  /**
   * Callback when task list expand/collapse is toggled
   */
  onTaskListExpandToggle?: () => void;
  /**
   * Called when a drag-and-drop of a nav item/sub-item row ends over another
   * row. Only rows whose NavItem carries an `id` participate in drag-and-drop
   * (rows without one, like static shortcut links, are never draggable/droppable).
   * The consumer is responsible for translating this into whatever "move" op
   * makes sense for its own tree (NavMain has no concept of node types).
   */
  onNodeDrop?: (params: NavNodeDropParams) => void;
  /**
   * Called while dragging to ask whether `draggedId` may be dropped at
   * `position` relative to `targetId` — consulted for EVERY drop band, not
   * just "inside": a "before"/"after" drop reparents the dragged node into
   * the target's own parent, which can be just as cycle-prone as dropping
   * directly inside a descendant folder (e.g. dragging an ancestor folder to
   * sit as a sibling inside one of its own descendants). Return false to
   * show a not-allowed cue and reject the drop. Omit to always allow (the
   * consumer can still reject in `onNodeDrop`).
   */
  isDropAllowed?: (draggedId: string, targetId: string, position: NavDropPosition) => boolean;
  /**
   * Called for a folder row that is rendered OPEN while it has no loaded
   * `items` yet (`item.hasChildren: true`, `items` empty/undefined) — the
   * signal for a consumer that lazy-loads a folder's children to kick off
   * that fetch. Never called for a folder that already has `items` loaded.
   *
   * Deliberately tied to the rendered open STATE, not to a toggle event: a
   * folder also opens by simply being (or containing) the active route, with
   * no `onOpenChange` ever firing. Expect it once per such row per mount, so
   * it must be idempotent — re-opening a folder whose children are already
   * cached will call it again.
   */
  onExpand?: (item: NavItem) => void;
  /**
   * Ids of the folders on the path to the currently-active row — its ancestor
   * chain, supplied by the consumer (which is the only side that can resolve
   * it; see below). Any row whose `id` is in here is treated as being on the
   * active path: it renders open, and if its children are not loaded yet the
   * usual `onExpand` fetch fires for it.
   *
   * Needed because "am I an ancestor of the active row?" is otherwise answered
   * by walking `items` — which only sees children ALREADY LOADED. For a tree
   * that is lazily expanded, landing directly on a deep url (a refresh, a
   * bookmark, a shared link) means none of the ancestors have been fetched, so
   * that walk finds nothing, nothing expands, and nothing can ever expand:
   * without an expansion there is no fetch, and without a fetch there is
   * nothing to expand. This breaks the deadlock — each expanded ancestor loads
   * the next level, which contains the next ancestor, and so on down to the
   * active row.
   *
   * Omit for a consumer that loads its whole tree eagerly; the `items` walk
   * already covers that case.
   */
  activeAncestorIds?: ReadonlySet<string>;
  /**
   * Set when this nav sits directly under the sidebar header: the first group's
   * top padding drops from 8px to 4px. With the header's own 4px bottom padding
   * the first row then starts 8px below the header — the same inset the header
   * has on its other sides.
   *
   * Split 4 + 4 rather than taking all 8px off one side: the header's half keeps
   * scrolled rows from touching it, and the group's half leaves room for the
   * first row's focus ring, which the scroll container would otherwise clip.
   */
  underHeader?: boolean;
}

function NavMainComponent({
  items,
  labels,
  onHeaderActionClick,
  onNavItemAction,
  isTaskListExpanded,
  onTaskListExpandToggle,
  onNodeDrop,
  isDropAllowed,
  onExpand,
  activeAncestorIds,
  underHeader = false,
}: NavMainProps) {
  const [location, setLocation] = useLocation();
  const currentSearch = useSearch();
  const { isMobile, state } = useSidebar();
  // A nav url is "active" for the current location on an exact match OR when the
  // location is a descendant route (e.g. a record under a base folder). This keeps
  // the parent folder highlighted and expanded while browsing its child pages.
  const isPathActive = (url?: string) =>
    !!url && (location === url || (url !== "/" && location.startsWith(`${url}/`)));
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  // Which row's "•••" menu is open. Controlled so a right-click on the row
  // (NavItem.openActionsOnContextMenu) can open the very same menu.
  const [openActionsKey, setOpenActionsKey] = useState<string | null>(null);
  // Per-folder manual expand/collapse override, by nav-item key.
  //
  // A COLLAPSE carries the location it was made at and expires the moment
  // location changes to anything else — see the pruning effect below, which
  // is what actually enforces "anything else". Comparing the override's `at`
  // against the CURRENT location on every render instead (no effect, no
  // pruning) was tried first and breaks the instant you navigate away and
  // back to the exact same path: collapse Brand Kit while on
  // `/folder/brand-kit`, go Home, click back down through 2026 Launch ->
  // Launch Assets -> Brand Kit — location is `/folder/brand-kit` again, so a
  // plain string comparison cannot tell "never left" from "left and
  // returned", and the stale collapse reappears hiding the very row you just
  // navigated to.
  //
  // Existing at all is what makes the chevron work on the folder you are
  // currently inside: that folder is pinned open by `isActiveTree`, so
  // Radix's `onOpenChange(!open)` — `open` always `true` — sends `false` on
  // every click, and nothing would move without an override to override it.
  //
  // An EXPAND has neither hazard, so it simply persists as you browse.
  const [openOverrides, setOpenOverrides] = useState<Record<string, { open: boolean; at: string }>>(
    {},
  );
  // Enforces "expires on navigation" for a collapse: fires on every location
  // change and drops any override whose `at` is not THIS location, before the
  // next render computes `isOpen`. An expand is untouched — it has no reason
  // to expire.
  useEffect(() => {
    setOpenOverrides((prev) => {
      let changed = false;
      const next: typeof prev = {};
      for (const [key, override] of Object.entries(prev)) {
        if (override.open || override.at === location) {
          next[key] = override;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  // Scrolls the row whose OWN url exactly matches the current location into
  // view. Exists because a depth-bounded, lazily-expanded tree can land the
  // just-navigated-to row anywhere: past the visible fold entirely, or
  // sitting behind a host's fixed sidebar footer (both look, to a user, like
  // the row never loaded — it did, it's just off-screen).
  //
  // Reacts to actual DOM mutations inside the tree (by a `data-nav-url`
  // attribute set on every row below), rather than a fixed-length poll or a
  // mount-triggered ref — both were tried first, and both guess at a timing
  // budget that real async loading doesn't respect:
  //
  // - A mount-triggered ref only fires for a row that GENUINELY mounts fresh.
  //   That covers a cold deep-link (refresh, bookmark, shared link), whose row
  //   only exists once `NavLazyExpandTrigger`'s ancestor-chain fetch resolves
  //   — but not clicking DOWN through an already-expanded tree (Product Ops
  //   -> 2026 Launch -> ... -> Brand Kit), which navigates onto a row that was
  //   ALREADY in the DOM before the click (you have to see a row to click it,
  //   so nothing mounts). No mount, so the ref never fires.
  // - A fixed settle-then-check poll (wait N x 100ms, hope nothing moves
  //   again after) covers that case, but Brand Kit's own further children
  //   loading in — a SEPARATE lazy fetch, on a real network, with no fixed
  //   upper bound — can keep shifting the row's position well past whatever
  //   budget seemed "generous enough" in testing, silently reintroducing the
  //   exact bug this is fixing.
  //
  // A MutationObserver has no such budget to guess: every time the tree's DOM
  // actually changes, it re-runs the same visibility check, however many
  // times that takes, however long the underlying fetches take.
  //
  // How long it keeps watching is measured from when the row FIRST APPEARS,
  // not from navigation: once it is there, only its own children arriving can
  // still move it, so `SETTLE_MS` after that is enough. Until it appears, it
  // waits up to `ROW_WAIT_MS` — a cold deep link into a large space can take
  // well over a few seconds to load its ancestor chain, and a window counted
  // from navigation ran out before the row even existed, leaving it below the
  // fold. Scrolling the sidebar or pressing a key in it ends the watch at
  // once, so it never fights a user who has started moving around themselves.
  const navContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ROW_WAIT_MS = 20_000;
    const SETTLE_MS = 4000;
    let deadline = Date.now() + ROW_WAIT_MS;
    let rowSeen = false;
    let stopped = false;
    let debounceId: ReturnType<typeof setTimeout> | undefined;
    let stopId: ReturnType<typeof setTimeout> | undefined;
    const container = navContainerRef.current;
    // The whole sidebar, not just this tree: the scroll wrapper a host puts
    // around it (and its empty space) is where a user's wheel usually lands.
    const interactionRoot =
      container?.closest<HTMLElement>('[data-sidebar="sidebar"]') ?? container;
    const userEvents = ["wheel", "touchmove", "keydown"] as const;

    const observer = new MutationObserver(() => {
      if (Date.now() > deadline) {
        stop();
        return;
      }
      // Coalesce a burst of mutations (a folder's children arriving is
      // several DOM insertions, not one) into a single re-check per burst.
      clearTimeout(debounceId);
      debounceId = setTimeout(evaluate, 50);
    });

    const stop = () => {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      clearTimeout(debounceId);
      clearTimeout(stopId);
      for (const type of userEvents) interactionRoot?.removeEventListener(type, stop);
    };

    const evaluate = () => {
      if (stopped) return;
      const headerEl = navContainerRef.current?.querySelector<HTMLElement>(
        `[data-nav-url="${CSS.escape(location)}"]`,
      );
      if (!headerEl) return;
      if (!rowSeen) {
        rowSeen = true;
        deadline = Date.now() + SETTLE_MS;
        clearTimeout(stopId);
        stopId = setTimeout(stop, SETTLE_MS);
      }
      // The `<li>` wrapping this row. For a leaf, `data-nav-url` already
      // lives on the `<li>` itself, so this is a no-op. For a FOLDER,
      // `data-nav-url` lives on its inner header `<div>` — the `<li>` also
      // wraps its `CollapsibleContent`, i.e. every currently-visible child —
      // and that's deliberately what gets checked and scrolled here, not just
      // the header. A folder whose OWN header is already on-screen but whose
      // children still land behind the footer is the exact scenario this fix
      // exists for: the whole point of navigating into a folder is to see
      // what's in it, so "the header made it, its contents didn't" is not
      // success.
      const el = headerEl.closest<HTMLElement>("li") ?? headerEl;
      // Gate on ACTUAL occlusion, not merely "call scrollIntoView and let the
      // browser decide" (`block: "nearest"` is a no-op when already visible,
      // but landed a couple of pixels short of the true fold in this
      // sidebar's doubly-nested scroll containers — a host's own wrapper
      // around this tree, inside kui's own `SidebarContent`, each scrolling
      // independently). A plain viewport-bounds check alone isn't enough
      // either: a row sitting exactly in a fixed footer's band still reports
      // a rect fully inside the window (the footer PAINTS OVER it, it isn't
      // clipped out of the layout). So also check the footer's own band
      // directly, if this host renders one (kui's `Sidebar` primitive, which
      // this component is built to run inside) — `elementFromPoint` alone
      // only samples ONE pixel, meaningless for a tall folder-plus-children
      // box, where the header can be clear while a child two rows down is
      // still covered.
      const rect = el.getBoundingClientRect();
      const footerRect = document.querySelector('[data-sidebar="footer"]')?.getBoundingClientRect();
      const overlapsFooter =
        !!footerRect && rect.bottom > footerRect.top && rect.top < footerRect.bottom;
      const paintedAtHeaderCenter = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + headerEl.getBoundingClientRect().height / 2,
      );
      const alreadyVisible =
        rect.top >= 0 &&
        rect.bottom <= window.innerHeight &&
        !overlapsFooter &&
        !!paintedAtHeaderCenter &&
        headerEl.contains(paintedAtHeaderCenter);
      if (alreadyVisible) return;
      // `block: "start"`, not `"center"`: a folder's children render BELOW
      // its header, never above, so pinning the header near the top of the
      // scrollport leaves the maximum possible room for them, where centering
      // would waste half that room above the header where there is nothing to
      // show. `"start"` clears the nested-container rounding shortfall
      // `"nearest"` suffered from just as reliably — the fix for that was
      // "give it real margin", and `"start"` gives just as much as `"center"`
      // did.
      el.scrollIntoView({ block: "start" });
    };

    if (container) {
      observer.observe(container, { childList: true, subtree: true });
    }
    for (const type of userEvents) {
      interactionRoot?.addEventListener(type, stop, { passive: true });
    }
    stopId = setTimeout(stop, ROW_WAIT_MS);
    evaluate(); // the "nothing more is going to change" case: no mutations, check once up front.

    return stop;
  }, [location]);

  const dragEnabled = Boolean(onNodeDrop);
  // Titles of every draggable row, for the `DragOverlay` chip that follows the
  // cursor. Only groups that opted into drag are walked — see `NavGroup.draggable`
  // for why a group must opt in rather than every non-dynamic group being swept
  // in: Favorites renders the SAME node ids as the tree, and two DOM rows
  // registering one dnd-kit id made the drop indicator light up on both at once.
  const dragRowTitles = useMemo(() => {
    const titles = new Map<string, string>();
    if (!dragEnabled) return titles;
    const visit = (list: NavItem[]) => {
      for (const item of list) {
        if (item.id) titles.set(item.id, item.title);
        if (item.items) visit(item.items);
      }
    };
    for (const group of items) {
      if (group.isDynamic || !group.draggable) continue;
      visit(group.items);
    }
    return titles;
  }, [items, dragEnabled]);

  type DragState = {
    activeId: string;
    overId: string | null;
    position: NavDropPosition | null;
    disallowed: boolean;
  } | null;
  const [dragState, setDragState] = useState<DragState>(null);
  // Mirrors `dragState` synchronously (no re-render lag). `onDragEnd` can fire
  // from the same native pointer-up sequence before React commits the last
  // `setDragState`, so reading the `dragState` closure there can return a STALE
  // value. The ref is always current.
  const dragStateRef = useRef<DragState>(null);
  const setDrag = (next: DragState) => {
    dragStateRef.current = next;
    setDragState(next);
  };
  // The drop resolved by `collisionDetection` below on the most recent pointer
  // tick. Both the visual indicator and the committed move read THIS — which is
  // what makes it structurally impossible for the two to disagree. They used to
  // be computed separately (indicator from our own before/after maths, commit
  // from dnd-kit's `over`), and mid-drag they genuinely diverged: the indicator
  // line drew on the sibling row while the request that fired named the parent
  // folder.
  const resolvedDropRef = useRef<TreeDropTarget | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  /**
   * Collision detection AND drop-position resolution in one pass, delegated to
   * the pure `resolveTreeDrop` (see `tree-drop.ts`).
   *
   * Not `closestCenter`: nearest-center snaps the drop onto whatever row happens
   * to be closest even when the pointer is nowhere near it, which on a tree
   * means a parent folder header repeatedly winning over the sibling row the
   * user is pointing at. This is strictly "the row the pointer is actually
   * inside, deepest first" — outside every row resolves to no target at all.
   */
  const collisionDetection: CollisionDetection = useCallback(
    ({ active, droppableContainers, droppableRects, pointerCoordinates }) => {
      if (!pointerCoordinates) {
        resolvedDropRef.current = null;
        return [];
      }
      const activeId = String(active.id);
      const rows: TreeDropRow[] = [];
      for (const container of droppableContainers) {
        const id = String(container.id);
        // A row is never its own drop target.
        if (id === activeId) continue;
        const rect = droppableRects.get(container.id);
        if (!rect) continue;
        const data = container.data.current as
          | { depth?: number; isContainer?: boolean }
          | undefined;
        rows.push({
          id,
          top: rect.top,
          height: rect.height,
          isContainer: Boolean(data?.isContainer),
          depth: data?.depth ?? 0,
        });
      }
      const resolved = resolveTreeDrop(rows, pointerCoordinates.y);
      resolvedDropRef.current = resolved;
      if (!resolved) return [];
      const winner = droppableContainers.find(
        (container) => String(container.id) === resolved.targetId,
      );
      return winner ? [{ id: winner.id }] : [];
    },
    [],
  );

  // Fires on every pointer tick. It only mirrors what `collisionDetection`
  // already resolved into React state so the indicator can render — all the
  // geometry lives in the pure function, none of it here.
  const handleDragMove = () => {
    const previous = dragStateRef.current;
    if (!previous) return;
    const resolved = resolvedDropRef.current;
    if (!resolved) {
      if (previous.overId === null) return;
      setDrag({ ...previous, overId: null, position: null, disallowed: false });
      return;
    }
    const disallowed = isDropAllowed
      ? !isDropAllowed(previous.activeId, resolved.targetId, resolved.position)
      : false;
    if (
      previous.overId === resolved.targetId &&
      previous.position === resolved.position &&
      previous.disallowed === disallowed
    ) {
      return;
    }
    setDrag({
      activeId: previous.activeId,
      overId: resolved.targetId,
      position: resolved.position,
      disallowed,
    });
  };

  const handleDragStart = (event: DragStartEvent) => {
    resolvedDropRef.current = null;
    setDrag({ activeId: String(event.active.id), overId: null, position: null, disallowed: false });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const resolved = resolvedDropRef.current;
    resolvedDropRef.current = null;
    setDrag(null);
    if (!onNodeDrop || !resolved) return;
    const activeId = String(event.active.id);
    if (activeId === resolved.targetId) return;
    if (isDropAllowed && !isDropAllowed(activeId, resolved.targetId, resolved.position)) return;
    onNodeDrop({
      draggedId: activeId,
      targetId: resolved.targetId,
      position: resolved.position,
    });
  };

  // Visual cue for the row currently under the drag pointer: an accent ring
  // for an "inside" (reparent) drop, or a border for a "before"/"after"
  // (reorder) drop. Uses semantic tokens only (primary/destructive), no
  // hardcoded colors, so the cue always matches theme + dark mode.
  const dropIndicatorClass = (id: string | undefined) => {
    if (!id || !dragState || dragState.overId !== id) return "";
    if (dragState.position === "inside") {
      return dragState.disallowed
        ? "ring-2 ring-destructive/60 bg-destructive/5"
        : "ring-2 ring-primary/50 bg-primary/5";
    }
    // A "before"/"after" drop can be disallowed too — it reparents into the
    // target's own parent, which is just as cycle-prone as an "inside" drop.
    const borderColor = dragState.disallowed ? "border-destructive" : "border-primary";
    if (dragState.position === "before") return `border-t-2 ${borderColor}`;
    if (dragState.position === "after") return `border-b-2 ${borderColor}`;
    return "";
  };

  /** Row `onContextMenu`: open the row's actions menu, if it opted in. */
  const rowContextMenuHandler = (item: NavItem, itemKey: string) =>
    item.openActionsOnContextMenu && item.actions && item.actions.length > 0
      ? (event: ReactMouseEvent) => {
          // Shift+right-click keeps the browser's own menu (open in new tab…).
          if (event.shiftKey) return;
          event.preventDefault();
          setOpenActionsKey(itemKey);
        }
      : undefined;

  // Time of the last press on a row's name, and how long before it the previous
  // one was. Refs: a press must not re-render the sidebar.
  const lastNamePressAtRef = useRef<number | null>(null);
  const namePressGapRef = useRef(Number.POSITIVE_INFINITY);

  /**
   * Row double-click, for a row that opted in (`NavItem.onRowDoubleClick`):
   * two quick presses on the row's name (see `ROW_DOUBLE_CLICK_MAX_MS`).
   * `onMouseDown` with `detail > 1` is the second press of a double-click:
   * cancelling it is what stops the browser selecting the row's text.
   */
  const rowDoubleClickHandlers = (item: NavItem) =>
    item.onRowDoubleClick
      ? {
          onDoubleClick: (event: ReactMouseEvent) => {
            if (!isRowNamePress(event)) return;
            if (namePressGapRef.current > ROW_DOUBLE_CLICK_MAX_MS) return;
            event.preventDefault();
            item.onRowDoubleClick?.();
          },
          onMouseDown: (event: ReactMouseEvent) => {
            if (event.detail > 1) event.preventDefault();
            const pressedAt = isRowNamePress(event) ? event.timeStamp : null;
            const previous = lastNamePressAtRef.current;
            namePressGapRef.current =
              pressedAt === null || previous === null
                ? Number.POSITIVE_INFINITY
                : pressedAt - previous;
            lastNamePressAtRef.current = pressedAt;
          },
        }
      : {};

  const runRowAction = (rowAction: NavItemRowAction) => {
    if (rowAction.onSelect) {
      rowAction.onSelect();
      return;
    }
    if (!rowAction.href) return;
    if (isExternalUrl(rowAction.href)) {
      window.open(rowAction.href, "_blank", "noopener,noreferrer");
    } else {
      setLocation(mergeSearchIntoHref(rowAction.href, currentSearch, location));
    }
  };

  const toggleGroupCollapse = (groupKey: string) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  const handleItemAction = (action: NavItemAction) => {
    if (action.onSelect) {
      action.onSelect();
      return;
    }
    if (action.action) {
      onNavItemAction?.(action.action);
      return;
    }
    if (action.url) {
      if (isExternalUrl(action.url)) {
        window.open(action.url, "_blank", "noopener,noreferrer");
      } else {
        setLocation(mergeSearchIntoHref(action.url, currentSearch, location));
      }
    }
  };

  /**
   * The body of a row's "•••" dropdown. Extracted because three separate rows
   * (group header, folder, leaf) render the identical action list — keeping it
   * in one place is what lets a change like `separatorBefore` land once instead
   * of three times, each an opportunity to miss one.
   */
  const renderActionItems = (actions: NavItemAction[], itemKey: string) =>
    actions.map((action, index) => (
      <Fragment key={`${itemKey}:action:${action.title}`}>
        {/* A separator above the first item would render as a stray leading
            rule, so the flag only takes effect from the second item on. */}
        {action.separatorBefore && index > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem onSelect={() => handleItemAction(action)} variant={action.variant}>
          {action.icon && <action.icon className="mr-2 size-3.5" />}
          {action.title}
        </DropdownMenuItem>
      </Fragment>
    ));

  /**
   * Every hover-revealed row control — drag grip, "+", delete, "•••" — at every
   * depth, in one place.
   *
   * These used to be three independent implementations (folder header, top-level
   * leaf, nested leaf) that had drifted apart on every axis at once. Measured on
   * a 255px sidebar: the "•••" button was 28px on a folder row and 20px on a
   * Base row, its icon 14px vs 12px, its right edge landed at x=243 vs x=206,
   * and the grip sat LEFTMOST on folder rows but RIGHTMOST on leaf rows — so the
   * same two controls swapped places depending which row you hovered. The old
   * `right-7`/`right-1` offsets also meant every new control needed another
   * hand-computed offset in three files' worth of places.
   *
   * One flex cluster, one button size, one order (grip → add → delete → more,
   * "more" always last), anchored `right-1` for every row type. Flex handles the
   * spacing, so adding a control never needs another magic offset again.
   */
  /**
   * A persistent state marker (see `NavItem.statusIcon`) — e.g. the globe on a
   * publicly shared node. Shares the trailing slot with `renderRowActions` and
   * fades out exactly as that cluster fades in, so an idle row shows state and
   * a hovered row shows controls. `pointer-events-none` keeps it from swallowing
   * the hover meant for the controls underneath.
   *
   * One implementation for all three row variants, which is only possible
   * because they now share the `group/nav-row` hover group.
   */
  const renderRowStatusIcon = (item: NavItem) => {
    const StatusIcon = item.statusIcon;
    if (!StatusIcon || !item.statusIconTitle) return null;
    return (
      <span
        className={`pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center transition-opacity group-focus-within/nav-row:opacity-0 group-hover/nav-row:opacity-0 group-data-[collapsible=icon]:hidden ${
          item.statusIconTone === "muted"
            ? "text-sidebar-foreground/30"
            : "text-sidebar-foreground/50"
        }`}
        data-status-tone={item.statusIconTone ?? "default"}
        title={item.statusIconTitle}
      >
        <StatusIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="sr-only">{item.statusIconTitle}</span>
      </span>
    );
  };

  const renderRowActions = ({
    itemKey,
    item,
    canDrag,
    dragProps,
    moreActionsTitle,
  }: {
    itemKey: string;
    item: NavItem;
    canDrag: boolean;
    dragProps?: NavRowDragProps;
    moreActionsTitle: string;
  }) => (
    <div
      className={`absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-focus-within/nav-row:opacity-100 group-hover/nav-row:opacity-100 group-data-[collapsible=icon]:hidden ${NAV_ROW_ACTIONS_OPEN_CLASS}`}
    >
      {canDrag && (
        // A dedicated, non-navigational handle carries the drag listeners —
        // NOT the row's <a>/SPALink. dnd-kit's PointerSensor calls
        // setPointerCapture on the actual event.target, so if the listeners
        // were spread onto a row wrapping a link, the browser fires a spurious
        // click (navigation) on that link right after the drop.
        <button
          className={`${NAV_ROW_ACTION_BUTTON} cursor-grab text-sidebar-foreground/50 active:cursor-grabbing`}
          onClick={(e) => e.stopPropagation()}
          title={labels?.dragToReorder ?? "Drag to reorder"}
          type="button"
          {...(dragProps?.attributes ?? {})}
          {...(dragProps?.listeners ?? {})}
        >
          <GripVertical />
          <span className="sr-only">{labels?.dragToReorder ?? "Drag to reorder"}</span>
        </button>
      )}
      {item.rowAction && (
        <button
          className={`${NAV_ROW_ACTION_BUTTON} text-sidebar-foreground/70`}
          data-nav-row-action=""
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (item.rowAction) runRowAction(item.rowAction);
          }}
          title={item.rowAction.title}
          type="button"
        >
          <item.rowAction.icon />
          <span className="sr-only">{item.rowAction.title}</span>
        </button>
      )}
      {item.onAddChild && (
        <button
          className={`${NAV_ROW_ACTION_BUTTON} text-sidebar-foreground/70`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            item.onAddChild?.();
          }}
          title={item.addChildTitle ?? labels?.new ?? "New"}
          type="button"
        >
          <Plus />
          <span className="sr-only">{item.addChildTitle ?? labels?.new ?? "New"}</span>
        </button>
      )}
      {item.onDelete && item.id && (
        <button
          className={`${NAV_ROW_ACTION_BUTTON} text-sidebar-foreground/70`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (item.id) item.onDelete?.(item.id);
          }}
          title={labels?.delete ?? "Delete"}
          type="button"
        >
          <Trash2 />
          <span className="sr-only">{labels?.delete ?? "Delete"}</span>
        </button>
      )}
      {item.actions && item.actions.length > 0 && (
        <DropdownMenu
          onOpenChange={(open) =>
            setOpenActionsKey((current) => (open ? itemKey : current === itemKey ? null : current))
          }
          open={openActionsKey === itemKey}
        >
          <DropdownMenuTrigger asChild>
            <button
              className={`${NAV_ROW_ACTION_BUTTON} text-sidebar-foreground/70 data-[state=open]:bg-sidebar-accent`}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              title={moreActionsTitle}
              type="button"
            >
              <MoreHorizontal />
              <span className="sr-only">{moreActionsTitle}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {renderActionItems(item.actions, itemKey)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );

  /** How many hover controls a row will render — drives its trailing padding. */
  const countRowActions = (item: NavItem, canDrag: boolean) =>
    (canDrag ? 1 : 0) +
    (item.rowAction ? 1 : 0) +
    (item.onAddChild ? 1 : 0) +
    (item.onDelete && item.id ? 1 : 0) +
    (item.actions?.length ? 1 : 0);

  /**
   * Trailing slots a row must reserve. The status marker is always visible, so
   * a row carrying one needs its slot reserved even when it has no hover
   * controls at all — otherwise a long title runs underneath it.
   */
  const countRowTrailingSlots = (item: NavItem, canDrag: boolean) =>
    Math.max(countRowActions(item, canDrag), item.statusIcon && item.statusIconTitle ? 1 : 0);

  // A subtree is "active" if the item itself, or ANY descendant at any depth,
  // matches the current route — used to auto-open every ancestor folder along
  // the path to the active row, regardless of nesting depth.
  const isDescendantActive = (candidate: NavItem): boolean =>
    isPathActive(candidate.url) || (candidate.items?.some(isDescendantActive) ?? false);

  /**
   * Renders a single nav row — folder or leaf — and recurses into `item.items`
   * for any nested children, so a folder gets the exact same chevron/hover
   * actions/drag-handle treatment no matter how deep it's nested. `depth` only
   * changes the wrapping list element (`SidebarMenuItem` at the top level vs.
   * `SidebarMenuSubItem` once nested inside a `SidebarMenuSub`) and, for plain
   * leaves, which existing leaf style to keep (top-level `SidebarMenuButton`
   * row vs. the more compact `SidebarMenuSubButton` row previously reserved
   * for one level of nesting) — every other behavior (active-route highlight,
   * open/collapse override, drag-and-drop) is identical at every depth.
   */
  const renderNavRow = (
    item: NavItem,
    index: number,
    keyPrefix: string,
    depth: number,
    isSiblingActiveMatch = false,
    /**
     * Whether the GROUP this row belongs to opted into drag-and-drop
     * (`NavGroup.draggable`). Threaded down the recursion rather than read from
     * a closure so a nested row can never disagree with its own group.
     */
    groupDraggable = false,
  ): ReactNode => {
    const rowDragEnabled = dragEnabled && groupDraggable;
    const preview = !isMobile && state === "expanded" ? item.preview : null;
    const withPreview = (trigger: ReactNode) =>
      preview ? (
        <NavRowPreview preview={preview} disabled={!!dragState || openActionsKey !== null}>
          {trigger}
        </NavRowPreview>
      ) : (
        trigger
      );
    const Icon = item.icon;
    const itemKey = getNavItemKey(item, index, keyPrefix);
    // Label for the per-row "•••" action menu — shared by the folder row and
    // both leaf rows (they all render `item.actions` the same way).
    const moreActionsTitle = item.moreActionsTitle ?? labels?.more ?? "More";
    // A folder is open when it (or one of its descendants, at any depth) is
    // the active route, or when manually expanded. Selecting a folder thus
    // also expands it, and navigating away collapses it again.
    const isActiveTree =
      Boolean(item.isActive) ||
      isPathActive(item.url) ||
      // Consumer-supplied ancestor chain FIRST-CLASS alongside the `items`
      // walk below, not as a fallback to it: the walk cannot see unloaded
      // children, which is exactly the cold-load case this covers.
      (!!item.id && (activeAncestorIds?.has(item.id) ?? false)) ||
      (item.items?.some((subItem) => isDescendantActive(subItem)) ?? false);
    // Whatever survived the pruning effect (see `openOverrides`) is by
    // definition still valid: an expand, or a collapse whose location has not
    // changed since. Its absence — never set, or since pruned — falls back to
    // the route-derived default.
    const override = openOverrides[itemKey];
    const isOpen = override !== undefined ? override.open : isActiveTree;

    // If item declares sub-items, render as a folder-style row, even when the
    // current folder is empty. `hasChildren` alone (no `items` loaded yet —
    // a lazy-loaded folder that hasn't been expanded/fetched) renders the
    // same expandable folder row, just with an empty/loading body until
    // `onExpand` populates it.
    if (item.items || item.hasChildren) {
      // Captured as a local so it stays narrowed to non-undefined inside
      // `renderFolderRow` below — TS doesn't carry a property narrow
      // (`item.items`) across a nested closure boundary.
      const folderItems = item.items ?? [];
      const canDrag = rowDragEnabled && Boolean(item.id);
      const hoverActionCount = countRowActions(item, canDrag);
      const hasHoverActions = hoverActionCount > 0;
      const trailingPadding = navRowTrailingPadding(countRowTrailingSlots(item, canDrag));
      const ItemWrapper = depth === 0 ? SidebarMenuItem : SidebarMenuSubItem;
      const renderFolderRow = (dragProps?: NavRowDragProps) => (
        <Collapsible
          key={itemKey}
          asChild
          open={isOpen}
          // Records the user's explicit intent only. The lazy-children fetch
          // is NOT kicked off from here — see `NavLazyExpandTrigger` below for
          // why it keys off the rendered open state instead of this event.
          onOpenChange={(open) => {
            setOpenOverrides((prev) => ({ ...prev, [itemKey]: { open, at: location } }));
          }}
          className="group/collapsible"
        >
          <ItemWrapper>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: the right-click only re-opens this row's own "•••" menu, which keyboard users reach through that button */}
            <div
              ref={dragProps?.setNodeRef}
              data-nav-url={item.url || undefined}
              style={dragProps?.style}
              // The sortable ref binds to just this header row, NOT the outer
              // list item — that <li> also wraps the expanded
              // CollapsibleContent subtree, so its rect would span the
              // folder's own children too. Since dnd-kit's closestCenter
              // compares rect centers, a folder's giant rect (header + all
              // expanded children) can out-compete its own children as the
              // "closest" drop target, making it nearly impossible to drop
              // between two rows inside an open folder.
              onContextMenu={rowContextMenuHandler(item, itemKey)}
              {...rowDoubleClickHandlers(item)}
              className={`group/nav-row relative flex h-8 min-w-0 items-center rounded-md transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground ${
                isPathActive(item.url) ? "bg-sidebar-accent text-sidebar-accent-foreground" : ""
              } ${dropIndicatorClass(item.id)}`}
            >
              <CollapsibleTrigger asChild>
                <button
                  // `relative z-10` — at deep nesting the row narrows enough that the
                  // absolutely-positioned hover-actions cluster (below) can render
                  // right on top of this button; an absolutely-positioned sibling
                  // always paints above a static one regardless of DOM order, so
                  // without this the toggle becomes unclickable once a folder is
                  // nested 3+ levels deep.
                  className="relative z-10 flex size-7 shrink-0 items-center justify-center rounded-md p-0 text-sidebar-foreground/70 outline-none ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 group-data-[collapsible=icon]:hidden"
                  title={labels?.toggle ?? "Toggle"}
                  type="button"
                >
                  <ChevronRight
                    className={`size-3.5 shrink-0 transition-transform duration-200 ${
                      isOpen ? "rotate-90" : ""
                    }`}
                  />
                  <span className="sr-only">{labels?.toggle ?? "Toggle"}</span>
                </button>
              </CollapsibleTrigger>
              {withPreview(
                item.url ? (
                  isExternalUrl(item.url) ? (
                    <a
                      className={`flex h-8 min-w-0 flex-1 items-center gap-2 py-1.5 text-sm ${trailingPadding}`}
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={preview ? undefined : item.title}
                    >
                      {Icon && <Icon className="size-4 shrink-0" />}
                      <span className="min-w-0 truncate group-data-[collapsible=icon]:hidden">
                        {item.title}
                      </span>
                      <ExternalLink className="ml-auto h-4 w-4 group-data-[collapsible=icon]:hidden" />
                    </a>
                  ) : (
                    <SPALink
                      className={`flex h-8 min-w-0 flex-1 items-center gap-2 py-1.5 text-sm ${trailingPadding}`}
                      href={item.url}
                      title={preview ? undefined : item.title}
                    >
                      {Icon && <Icon className="size-4 shrink-0" />}
                      <span className="min-w-0 truncate group-data-[collapsible=icon]:hidden">
                        {item.title}
                      </span>
                    </SPALink>
                  )
                ) : (
                  <CollapsibleTrigger asChild>
                    <button
                      className={`flex h-8 min-w-0 flex-1 items-center gap-2 py-1.5 text-left text-sm ${trailingPadding}`}
                      title={preview ? undefined : item.title}
                      type="button"
                    >
                      {Icon && <Icon className="size-4 shrink-0" />}
                      <span className="min-w-0 truncate group-data-[collapsible=icon]:hidden">
                        {item.title}
                      </span>
                    </button>
                  </CollapsibleTrigger>
                ),
              )}
              {renderRowStatusIcon(item)}
              {hasHoverActions &&
                renderRowActions({ itemKey, item, canDrag, dragProps, moreActionsTitle })}
            </div>
            <CollapsibleContent>
              {/* Tighter indentation than kui's default (mx-3.5/px-2.5) — this
                  margin+padding compounds with every nested SidebarMenuSub, so
                  a folder nested 3-4 levels deep can eat most of the sidebar's
                  width before any title text renders, truncating even short
                  names ("Purchase Orders" -> "Pu..."). Still keeps the
                  border-l hierarchy cue, just narrower.

                  LEFT-only (`ml`/`pl`, not `mx`/`px`): the indent is a
                  hierarchy cue and belongs on the leading edge. Applying it
                  symmetrically also pulled every child's RIGHT edge 13px in
                  from its parent folder's (measured: folder row ended at
                  x=247, its children at x=234 on a 255px sidebar), so the
                  hover controls of a folder and of its own children never
                  lined up in the same column. */}
              <SidebarMenuSub className="ml-2 mr-0 translate-x-0 pl-1.5 pr-0">
                {(() => {
                  // The active sub-item is the longest url that the location
                  // matches exactly or as a descendant route (e.g. a
                  // record/view under a base: /base/foo/rec_...). Longest-match
                  // keeps a single highlight when sibling urls overlap (a base
                  // and an item beneath it).
                  const activeSubUrl = folderItems.reduce<string | null>(
                    (best, s) =>
                      isPathActive(s.url) && (!best || s.url.length > best.length) ? s.url : best,
                    null,
                  );
                  return folderItems.map((subItem, subItemIndex) =>
                    renderNavRow(
                      subItem,
                      subItemIndex,
                      `${itemKey}:sub`,
                      depth + 1,
                      !!subItem.url && subItem.url === activeSubUrl,
                      // Children inherit the group's opt-in — a draggable group
                      // is draggable all the way down, at every depth.
                      groupDraggable,
                    ),
                  );
                })()}
                {/* Asks the consumer for this folder's children the first
                    time it is rendered open with none loaded — however it got
                    opened (chevron, folder-name navigation, or an active
                    descendant route). Renders nothing itself. */}
                {isOpen && item.hasChildren && folderItems.length === 0 && onExpand && (
                  <NavLazyExpandTrigger item={item} onExpand={onExpand} />
                )}
                {/* Lazy-load placeholder: shown only while a `hasChildren`
                    folder's children are being fetched (never alongside
                    already-loaded `items`, which render above instead). Plain
                    `<div>`, not a `SidebarMenuSubButton` — this row is
                    decorative only, not a real link/action. */}
                {item.isLoadingChildren && folderItems.length === 0 && (
                  <SidebarMenuSubItem className="pointer-events-none">
                    <div className="flex h-7 min-w-0 items-center gap-2 overflow-hidden rounded-md px-2">
                      <span className="h-3.5 w-2/3 animate-pulse rounded bg-sidebar-foreground/10" />
                    </div>
                  </SidebarMenuSubItem>
                )}
              </SidebarMenuSub>
            </CollapsibleContent>
          </ItemWrapper>
        </Collapsible>
      );
      return rowDragEnabled && item.id ? (
        <DraggableRow
          key={itemKey}
          id={item.id}
          depth={depth}
          isContainer
          render={renderFolderRow}
        />
      ) : (
        renderFolderRow()
      );
    }

    // Plain leaf row (no sub-items). The top level keeps the richer
    // SidebarMenuButton-based row (badge, delete action); any nested depth
    // keeps the more compact SidebarMenuSubButton row — same as before this
    // became recursive, just now available at every depth, not only depth 1.
    if (depth === 0) {
      const leafCanDrag = rowDragEnabled && Boolean(item.id);
      const leafActionCount = countRowActions(item, leafCanDrag);
      const renderLeafRow = (dragProps?: NavRowDragProps) => (
        <SidebarMenuItem
          key={itemKey}
          ref={dragProps?.setNodeRef}
          data-nav-url={item.url || undefined}
          style={dragProps?.style}
          className={`group/nav-row ${dropIndicatorClass(item.id)}`}
          onContextMenu={rowContextMenuHandler(item, itemKey)}
          {...rowDoubleClickHandlers(item)}
        >
          {withPreview(
            item.onClick ? (
              // Items with onClick trigger a callback instead of navigation
              <SidebarMenuButton
                tooltip={preview ? undefined : item.title}
                onClick={() => item.onClick && onNavItemAction?.(item.onClick)}
              >
                {Icon && <Icon />}
                <span className="group-data-[collapsible=icon]:hidden">{item.title}</span>
              </SidebarMenuButton>
            ) : (
              // Regular navigation items
              <SidebarMenuButton
                asChild
                tooltip={preview ? undefined : item.title}
                isActive={
                  item.isCurrent ??
                  (location === item.url ||
                    (item.url !== "/" && location.startsWith(`${item.url}/`)))
                }
                className={`hover:bg-accent data-[active=true]:bg-accent ${
                  item.statusIcon && item.statusIconTitle ? "pr-8" : ""
                }`}
              >
                {isExternalUrl(item.url) ? (
                  // External link - use regular anchor tag
                  <a href={item.url} target="_blank" rel="noopener noreferrer">
                    {Icon && <Icon />}
                    <span className="group-data-[collapsible=icon]:hidden">{item.title}</span>
                    <ExternalLink className="ml-auto h-4 w-4 group-data-[collapsible=icon]:hidden" />
                  </a>
                ) : (
                  // Internal link - use SPA Link
                  <SPALink href={item.url as any}>
                    {Icon && <Icon />}
                    <span className="group-data-[collapsible=icon]:hidden">{item.title}</span>
                  </SPALink>
                )}
              </SidebarMenuButton>
            ),
          )}
          {item.badge !== undefined && item.badge !== null && (
            <SidebarMenuBadge className="bg-primary/10 text-primary ring-1 ring-primary/20 group-data-[collapsible=icon]:hidden">
              {item.badge}
            </SidebarMenuBadge>
          )}
          {renderRowStatusIcon(item)}
          {leafActionCount > 0 &&
            renderRowActions({
              itemKey,
              item,
              canDrag: leafCanDrag,
              dragProps,
              moreActionsTitle,
            })}
        </SidebarMenuItem>
      );
      return rowDragEnabled && item.id ? (
        <DraggableRow
          key={itemKey}
          id={item.id}
          depth={depth}
          isContainer={false}
          render={renderLeafRow}
        />
      ) : (
        renderLeafRow()
      );
    }

    const isSubItemActive = isSiblingActiveMatch;
    const SubIcon = item.icon;
    const subCanDrag = rowDragEnabled && Boolean(item.id);
    const subActionCount = countRowActions(item, subCanDrag);
    const renderSubItemRow = (dragProps?: NavRowDragProps) => (
      <SidebarMenuSubItem
        key={itemKey}
        ref={dragProps?.setNodeRef}
        data-nav-url={item.url || undefined}
        style={dragProps?.style}
        className={`group/nav-row relative ${dropIndicatorClass(item.id)}`}
        onContextMenu={rowContextMenuHandler(item, itemKey)}
        {...rowDoubleClickHandlers(item)}
      >
        {withPreview(
          <SidebarMenuSubButton
            asChild
            isActive={isSubItemActive}
            className={navRowTrailingPadding(countRowTrailingSlots(item, subCanDrag))}
          >
            {isExternalUrl(item.url) ? (
              // External link - use regular anchor tag
              <a href={item.url} target="_blank" rel="noopener noreferrer">
                {SubIcon && <SubIcon />}
                <span>{item.title}</span>
                <ExternalLink className="ml-auto h-4 w-4" />
              </a>
            ) : (
              // Internal link - use SPA Link
              <SPALink href={item.url}>
                {SubIcon && <SubIcon />}
                <span>{item.title}</span>
              </SPALink>
            )}
          </SidebarMenuSubButton>,
        )}
        {renderRowStatusIcon(item)}
        {subActionCount > 0 &&
          renderRowActions({
            itemKey,
            item,
            canDrag: subCanDrag,
            dragProps,
            moreActionsTitle,
          })}
      </SidebarMenuSubItem>
    );
    return rowDragEnabled && item.id ? (
      <DraggableRow
        key={itemKey}
        id={item.id}
        depth={depth}
        isContainer={false}
        render={renderSubItemRow}
      />
    ) : (
      renderSubItemRow()
    );
  };

  // Check if any dynamic group exists (for flex layout)
  const hasDynamicGroup = items.some((group) => group.isDynamic);

  const content = (
    <div
      ref={navContainerRef}
      className={hasDynamicGroup ? "flex flex-col flex-1 min-h-0 gap-1" : "contents"}
    >
      {items.map((group, groupIndex) => {
        const HeaderActionIcon = group.headerAction;
        const GroupIcon = group.icon;
        const groupKey = group.label || `group-${groupIndex}`;
        const isCollapsed = collapsedGroups[groupKey] ?? false;
        const isUnderHeader = underHeader && groupIndex === 0;

        // For dynamic groups (task lists), use external expand state if provided
        const effectiveIsExpanded = group.isDynamic
          ? (isTaskListExpanded ?? group.isExpanded ?? false)
          : false;
        const effectiveOnExpandToggle = group.isDynamic
          ? (onTaskListExpandToggle ?? group.onExpandToggle)
          : undefined;

        return (
          <SidebarGroup
            key={groupKey}
            className={`${isUnderHeader ? "pt-1" : ""} ${group.className ?? ""} ${group.isDynamic ? "flex-1 min-h-0 flex flex-col" : ""} relative`}
          >
            {group.label && (
              <div className="flex items-center shrink-0 px-2">
                {group.isDynamic ? (
                  <button
                    type="button"
                    onClick={() => toggleGroupCollapse(groupKey)}
                    className="inline-flex items-center gap-1.5 py-1 rounded-md hover:bg-sidebar-accent transition-colors cursor-pointer"
                    title={
                      isCollapsed ? (labels?.expand ?? "Expand") : (labels?.collapse ?? "Collapse")
                    }
                  >
                    {GroupIcon && <GroupIcon className="size-3 text-sidebar-foreground/50" />}
                    <span className="text-[11px] uppercase tracking-wider font-medium text-sidebar-foreground/50">
                      {group.label}
                    </span>
                    <ChevronRight
                      className={`size-3 transition-transform duration-200 ${isCollapsed ? "" : "rotate-90"}`}
                    />
                  </button>
                ) : (
                  <SidebarGroupLabel className="flex-1 flex items-center gap-1.5 text-sidebar-foreground/50 text-[11px] uppercase tracking-wider font-medium h-6">
                    {/* `labelSlot` swaps the label's CONTENT only — the
                        `SidebarGroupLabel` wrapper and its typography stay
                        put, so a custom control (e.g. a filter dropdown)
                        inherits the exact same size/weight/colour as the
                        plain text it replaces instead of re-declaring it. */}
                    {group.labelSlot ?? (
                      <>
                        {GroupIcon && <GroupIcon className="size-3" />}
                        <span>{group.label}</span>
                      </>
                    )}
                  </SidebarGroupLabel>
                )}
              </div>
            )}
            {HeaderActionIcon && (
              <SidebarGroupAction
                title={group.headerActionTitle}
                onClick={() => onHeaderActionClick?.(group.label)}
                // Tracks the group's top padding, so the button stays level with the label.
                className={isUnderHeader ? "top-1" : "top-2"}
              >
                <HeaderActionIcon className="size-4" />
                {group.headerActionTitle && (
                  <span className="sr-only">{group.headerActionTitle}</span>
                )}
              </SidebarGroupAction>
            )}
            {group.isDynamic ? (
              !isCollapsed && (
                <div className="flex-1 min-h-0 flex flex-col">
                  <SidebarTaskList
                    tasks={group.items}
                    // SPALink signature doesn't exactly match, but is safe for our usage
                    LinkComponent={SPALink as any}
                    variant={group.taskListVariant ?? "dashboard"}
                    isExpanded={effectiveIsExpanded}
                    onExpandToggle={effectiveOnExpandToggle}
                    totalCount={group.totalCount}
                    defaultVisibleCount={group.defaultVisibleCount}
                  />
                </div>
              )
            ) : (
              <SidebarMenu>
                {group.items.map((item, itemIndex) =>
                  renderNavRow(item, itemIndex, "item", 0, false, group.draggable ?? false),
                )}
              </SidebarMenu>
            )}
          </SidebarGroup>
        );
      })}
    </div>
  );

  if (!dragEnabled) return content;

  const activeDragTitle = dragState ? dragRowTitles.get(dragState.activeId) : undefined;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      // `Always`, not the default "measure once before dragging": the sidebar is
      // a scroll container and folders stay interactive mid-drag, so a rect
      // captured at drag start goes stale the moment the list scrolls. Stale
      // rects are exactly what this rewrite exists to eliminate.
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        resolvedDropRef.current = null;
        setDrag(null);
      }}
    >
      {content}
      {/* Now that rows no longer translate, nothing would follow the cursor
          without this — the drag would read as "the row just faded". */}
      <DragOverlay dropAnimation={null}>
        {activeDragTitle ? (
          <div className="pointer-events-none flex h-8 max-w-56 items-center gap-2 truncate rounded-md border border-sidebar-border bg-sidebar px-2 text-sm text-sidebar-foreground shadow-lg">
            <GripVertical className="size-3.5 shrink-0 text-sidebar-foreground/50" />
            <span className="truncate">{activeDragTitle}</span>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

/**
 * Do `prev` and `next` carry the same status markers and previews on
 * the row itself AND every descendant?
 *
 * The rest of the memo comparison is deliberately shallow — top-level items
 * only, and for their children just the count. That is fine for fields a caller
 * changes on the row it rebuilds; a status marker is not one of those. Walks
 * only until the first difference.
 */
const sameRowDecorations = (prev: NavItem, next: NavItem): boolean => {
  if (
    prev.previewKey !== next.previewKey ||
    (prev.previewKey === undefined && prev.preview !== next.preview) ||
    prev.statusIcon !== next.statusIcon ||
    prev.statusIconTitle !== next.statusIconTitle
  ) {
    return false;
  }
  const prevChildren = prev.items ?? [];
  const nextChildren = next.items ?? [];
  if (prevChildren.length !== nextChildren.length) return false;
  return prevChildren.every((child, index) => {
    const nextChild = nextChildren[index];
    return nextChild !== undefined && sameRowDecorations(child, nextChild);
  });
};

// Memoize component with custom comparison to prevent unnecessary re-renders
export const NavMain = memo(NavMainComponent, (prevProps, nextProps) => {
  // Compare items array length
  if (prevProps.items.length !== nextProps.items.length) {
    return false;
  }

  // Compare each item's key properties (shallow comparison)
  for (let i = 0; i < prevProps.items.length; i++) {
    const prevGroup = prevProps.items[i];
    const nextGroup = nextProps.items[i];

    if (prevGroup.label !== nextGroup.label || prevGroup.items.length !== nextGroup.items.length) {
      return false;
    }

    if (prevGroup.taskListVariant !== nextGroup.taskListVariant) {
      return false;
    }

    if (prevGroup.isExpanded !== nextGroup.isExpanded) {
      return false;
    }

    if (prevGroup.totalCount !== nextGroup.totalCount) {
      return false;
    }

    if (prevGroup.defaultVisibleCount !== nextGroup.defaultVisibleCount) {
      return false;
    }

    // Compare items within each group
    for (let j = 0; j < prevGroup.items.length; j++) {
      const prevItem = prevGroup.items[j];
      const nextItem = nextGroup.items[j];

      if (
        prevItem.url !== nextItem.url ||
        prevItem.title !== nextItem.title ||
        prevItem.badge !== nextItem.badge ||
        // Recursive, unlike every other check here: a status marker flips on ONE
        // row at an arbitrary depth (publish a doc three folders down) while
        // nothing about its ancestors changes, so the shallow `items.length`
        // comparison below would keep the whole tree memoized and the marker
        // would only appear after some unrelated re-render.
        !sameRowDecorations(prevItem, nextItem) ||
        prevItem.status !== nextItem.status ||
        prevItem.spaceName !== nextItem.spaceName ||
        prevItem.createdAt !== nextItem.createdAt ||
        prevItem.onAddChild !== nextItem.onAddChild ||
        prevItem.addChildTitle !== nextItem.addChildTitle ||
        prevItem.rowAction?.title !== nextItem.rowAction?.title ||
        prevItem.rowAction?.href !== nextItem.rowAction?.href ||
        prevItem.rowAction?.onSelect !== nextItem.rowAction?.onSelect ||
        prevItem.onRowDoubleClick !== nextItem.onRowDoubleClick ||
        prevItem.moreActionsTitle !== nextItem.moreActionsTitle ||
        prevItem.hasChildren !== nextItem.hasChildren ||
        prevItem.isLoadingChildren !== nextItem.isLoadingChildren ||
        (prevItem.items?.length ?? 0) !== (nextItem.items?.length ?? 0) ||
        (prevItem.actions?.length ?? 0) !== (nextItem.actions?.length ?? 0)
      ) {
        return false;
      }

      for (let k = 0; k < (prevItem.actions?.length ?? 0); k++) {
        const prevAction = prevItem.actions?.[k];
        const nextAction = nextItem.actions?.[k];
        if (
          prevAction?.title !== nextAction?.title ||
          prevAction?.action !== nextAction?.action ||
          prevAction?.url !== nextAction?.url ||
          prevAction?.variant !== nextAction?.variant ||
          prevAction?.onSelect !== nextAction?.onSelect
        ) {
          return false;
        }
      }
    }
  }

  // Compare callback function references
  if (prevProps.onHeaderActionClick !== nextProps.onHeaderActionClick) {
    return false;
  }

  if (prevProps.onNavItemAction !== nextProps.onNavItemAction) {
    return false;
  }

  if (prevProps.isTaskListExpanded !== nextProps.isTaskListExpanded) {
    return false;
  }

  if (prevProps.onTaskListExpandToggle !== nextProps.onTaskListExpandToggle) {
    return false;
  }

  if (prevProps.labels !== nextProps.labels) {
    return false;
  }

  return true;
});
