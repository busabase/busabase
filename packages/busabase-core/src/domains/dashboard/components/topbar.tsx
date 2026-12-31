import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "kui/breadcrumb";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { SidebarTrigger } from "kui/sidebar";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "kui/tooltip";
import { Info, MoreHorizontal } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { markdownWithoutMarks } from "openlib/utils/markdown-preview";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearch } from "wouter";
import { useCoreI18n } from "../../../i18n";
import type { BusabaseBreadcrumbItem } from "../helpers/view-types";
import { useNodeLocator } from "../hooks/use-copy-locator";
import { useTopbarNodeActionsStore } from "../store/topbar-node-actions-store";
import { useTopbarNodeInfoStore } from "../store/topbar-node-info-store";
import { useIsAnonymousVisitor } from "../visitor-context";
import { CopyLocatorIconButton } from "./copy-locator-button";
import { NodeSettingsDialog, type NodeSettingsTab } from "./node-settings-dialog";
import { RecordToolbarTooltip } from "./record-toolbar-button";

/**
 * The workbench topbar row: sidebar toggle, breadcrumb, then whatever the
 * caller appends. The member workbench appends its node actions; a host that
 * wraps a chromeless dashboard in its own sidebar (Cloud's public shared
 * folder) renders it bare, so both get the same toggle and the same trail.
 * Needs a `SidebarProvider` above it, as `SidebarTrigger` does.
 */
export function BusabaseTopbar({
  items,
  showNodeInfo,
  recordToolbar,
  children,
}: {
  items: BusabaseBreadcrumbItem[];
  showNodeInfo?: boolean;
  recordToolbar?: ReactNode;
  children?: ReactNode;
}) {
  const messages = useCoreI18n();
  if (recordToolbar) {
    return (
      <TooltipProvider delayDuration={250}>
        <div
          className="flex h-12 shrink-0 items-center border-b bg-background/80 px-1 backdrop-blur-sm sm:gap-2 sm:px-4"
          data-dashboard-topbar
        >
          <RecordToolbarTooltip label={messages.shell.toggleSidebar}>
            <SidebarTrigger
              aria-label={messages.shell.toggleSidebar}
              className="size-8 shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground max-sm:size-11 sm:pointer-coarse:size-10"
            />
          </RecordToolbarTooltip>
          {recordToolbar}
        </div>
      </TooltipProvider>
    );
  }
  // Compact spacing keeps the node name readable beside the phone's actions.
  return (
    <div
      className="flex h-10 shrink-0 items-center gap-1 border-b bg-background/80 px-2 py-1.5 backdrop-blur-sm sm:gap-2 sm:px-4 md:h-12"
      data-dashboard-topbar
    >
      <SidebarTrigger
        aria-label={messages.shell.toggleSidebar}
        className="h-8 w-8 shrink-0"
        title={messages.shell.toggleSidebar}
      />
      <BusabaseTopbarBreadcrumb items={items} showNodeInfo={showNodeInfo} />
      {children}
    </div>
  );
}

export function BusabaseTopbarBreadcrumb({
  items,
  showNodeInfo = true,
}: {
  items: BusabaseBreadcrumbItem[];
  /** Mirrors the guard the topbar puts on `TopbarNodeActionsSlot`: hidden while
   *  the current node route is anything but active, so a still-mounted view
   *  cannot flash its Info button over an archived/unavailable route. */
  showNodeInfo?: boolean;
}) {
  const messages = useCoreI18n();
  const visibleItems = items.length > 0 ? items : [{ label: messages.inbox.title }];
  // Which crumb names the node? A Base's view/record/design routes append the
  // view name, the record title or "Design" AFTER it, so "the last crumb" is
  // the wrong answer there — the Info button would sit against "Ready to
  // publish" while opening the settings of "Posts". Routes with no node at all
  // (Inbox, Agents, …) mark nothing, and fall back to the last crumb so their
  // topbar is unchanged.
  const markedNodeIndex = visibleItems.findIndex((item) => item.isNode);
  const nodeIndex = markedNodeIndex === -1 ? visibleItems.length - 1 : markedNodeIndex;
  // Keep the phone's node name readable beside its actions, while every
  // hidden step remains reachable through the path menu.
  const collapsedItems = visibleItems.filter((_, index) => index !== nodeIndex);

  return (
    <Breadcrumb aria-label={messages.shell.breadcrumb} className="min-w-0 flex-1">
      <BreadcrumbList className="flex-nowrap gap-1.5 overflow-hidden text-xs sm:gap-2">
        {visibleItems.map((item, index) => {
          const isLast = index === visibleItems.length - 1;
          // A phone keeps only the node's own name. With the node actions
          // beside it, the path above ("Workspace > …") and a Base's view or
          // record crumb after it squeezed the name down to one character —
          // and the page itself already shows the view tabs and record title.
          const hideOnMobile = index !== nodeIndex;
          // The node crumb carries the page's visual focus now that node-detail
          // views no longer render a big in-page title: one step up in size,
          // semibold, full-contrast. Every other crumb stays the small muted
          // path it always was.
          const isNodeCrumb = index === nodeIndex;
          const emphasis = isNodeCrumb
            ? "font-semibold text-foreground text-sm"
            : "font-normal text-muted-foreground";
          const truncate = "block max-w-48 min-w-0 truncate md:max-w-64";

          return (
            <Fragment key={`${item.label}-${index}`}>
              {index === nodeIndex && collapsedItems.length > 0 ? (
                <>
                  <BreadcrumbItem className="shrink-0 sm:hidden">
                    <CollapsedBreadcrumbMenu items={collapsedItems} />
                  </BreadcrumbItem>
                  <BreadcrumbSeparator className="shrink-0 text-muted-foreground/70 sm:hidden" />
                </>
              ) : null}
              {index > 0 ? (
                <BreadcrumbSeparator className="hidden shrink-0 text-muted-foreground/70 sm:inline-flex" />
              ) : null}
              <BreadcrumbItem
                className={`min-w-0 ${isNodeCrumb ? "group/node-crumb" : ""} ${hideOnMobile ? "hidden sm:inline-flex" : ""}`}
              >
                {item.href && !isLast ? (
                  <BreadcrumbLink asChild className={`${truncate} ${emphasis}`}>
                    <Link
                      href={item.href}
                      title={item.label}
                      /* Stable hook for "which node am I on": this text used to
                         be an in-page <h1> that the e2e suite asserted on. */
                      data-topbar-current-item={isNodeCrumb ? "" : undefined}
                    >
                      {item.label}
                    </Link>
                  </BreadcrumbLink>
                ) : (
                  <BreadcrumbPage
                    className={`${truncate} ${isNodeCrumb ? emphasis : "font-normal text-foreground"}`}
                    data-topbar-current-item={isNodeCrumb ? "" : undefined}
                    title={item.label}
                  >
                    {item.label}
                  </BreadcrumbPage>
                )}
                {/* Inside the node's own BreadcrumbItem on purpose: the
                    Breadcrumb itself is `min-w-0 flex-1`, so anything rendered
                    as its sibling in the topbar row would be pushed to the far
                    right instead of sitting against the node's name. */}
                {isNodeCrumb && showNodeInfo ? <TopbarNodeInfoButton /> : null}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/** Folders the narrow header hides, listed so each one is still one click away. */
function CollapsedBreadcrumbMenu({ items }: { items: BusabaseBreadcrumbItem[] }) {
  const messages = useCoreI18n();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={messages.shell.more}
        className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        type="button"
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {items.map((item, index) =>
          item.href ? (
            <DropdownMenuItem asChild key={`${item.label}-${index}`}>
              <Link href={item.href} title={item.label}>
                {item.label}
              </Link>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={`${item.label}-${index}`} title={item.label}>
              {item.label}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The one Info affordance for every node type: hover for the node's
 * description, click for the node settings dialog on its Info tab. Reads
 * whatever the visible node-detail view registered via
 * `useRegisterTopbarNodeInfo`, so the views themselves carry no title/
 * description/dialog markup at all.
 *
 * The dialog stays mounted (rather than being conditionally rendered) so a
 * re-registration while it is open cannot tear it down mid-interaction; it
 * only fetches once `open` is true.
 */
export function TopbarNodeInfoButton() {
  const messages = useCoreI18n();
  const info = useTopbarNodeInfoStore((state) => state.info);
  const [open, setOpen] = useState(false);
  const search = useSearch();
  const [initialTab, setInitialTab] = useState<NodeSettingsTab>("info");
  const openedByLinkFor = useRef<string | null>(null);

  // Links that land on one tab of this node's settings: `?siteEnvironment=1` (repair a
  // Site's Vault items) and `?nodeSettings=permissions` (an access request's email).
  useEffect(() => {
    if (!info?.nodeId) return;
    const params = new URLSearchParams(search);
    const entry =
      info.nodeType === "airapp" && params.has("siteEnvironment")
        ? ({ param: "siteEnvironment", tab: "environment" } as const)
        : params.get("nodeSettings") === "permissions"
          ? ({ param: "nodeSettings", tab: "permissions" } as const)
          : null;
    if (!entry || openedByLinkFor.current === info.nodeId) return;
    openedByLinkFor.current = info.nodeId;
    setInitialTab(entry.tab);
    setOpen(true);
    // The new tab has consumed its entry point. Closing Settings must not reopen it.
    const url = new URL(window.location.href);
    url.searchParams.delete(entry.param);
    window.history.replaceState(window.history.state, "", url);
  }, [info?.nodeId, info?.nodeType, search]);

  if (!info) {
    return null;
  }

  const description = info.description?.trim();

  return (
    <>
      <TooltipProvider delayDuration={250}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label={messages.nodeDetail.details}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:hidden"
              onClick={() => {
                setInitialTab("info");
                setOpen(true);
              }}
              type="button"
            >
              <Info aria-hidden="true" className="size-3.5" />
            </button>
          </TooltipTrigger>
          {/* Escape the blurred topbar's stacking context so the node body can't cover the description. */}
          {typeof document !== "undefined" &&
            createPortal(
              <TooltipContent
                className="max-w-xs whitespace-pre-line wrap-break-word"
                side="bottom"
              >
                {description ? markdownWithoutMarks(description) : messages.nodeDetail.details}
              </TooltipContent>,
              document.body,
            )}
        </Tooltip>
      </TooltipProvider>
      <TopbarNodeLocatorButton
        nodeId={info.nodeId}
        nodeName={info.nodeName}
        nodeType={info.nodeType}
      />
      <NodeSettingsDialog
        initialSiteEnvironment={initialTab === "environment"}
        initialTab={initialTab}
        nodeId={info.nodeId}
        nodeName={info.nodeName}
        nodeSlug={info.nodeSlug}
        nodeType={info.nodeType}
        onOpenChange={setOpen}
        open={open}
        orpc={info.orpc}
      />
    </>
  );
}

/**
 * Copy this node's locator (target line + connection check) for an agent —
 * Notion's "copy link" icon, but producing something an agent can act on.
 * Revealed with the Info marker's row on hover/focus so the resting topbar is
 * unchanged; always shown where there is no hover (touch). Below `sm` both
 * this and the Info marker move into the node's "•••" menu
 * (`NodeActionsMenu`), so the node's name keeps the room.
 */
function TopbarNodeLocatorButton({
  nodeId,
  nodeName,
  nodeType,
}: {
  nodeId: string;
  nodeName: string;
  nodeType: string;
}) {
  const isAnon = useIsAnonymousVisitor();
  const locator = useNodeLocator({ nodeId, nodeName, nodeType });
  if (isAnon) return null;
  return (
    <CopyLocatorIconButton
      className="opacity-0 focus-visible:opacity-100 group-focus-within/node-crumb:opacity-100 group-hover/node-crumb:opacity-100 max-sm:hidden [@media(hover:none)]:opacity-100"
      locator={locator}
    />
  );
}

/**
 * Renders whatever node-detail action cluster (Edit-if-Doc + Pin + "..."
 * menu) the currently visible node-detail view registered via
 * `useRegisterTopbarNodeActions`. Kept as its own component (rather than
 * reading the store directly in `dashboard/index.tsx`) so a registration
 * change only re-renders this small slot, not the whole dashboard shell.
 *
 * This slot supplements page-level navigation with node actions only.
 */
export function TopbarNodeActionsSlot({ readOnly = false }: { readOnly?: boolean }) {
  const actions = useTopbarNodeActionsStore((state) =>
    readOnly ? state.readActions : state.actions,
  );
  if (!actions) {
    return null;
  }
  return <div className="flex shrink-0 items-center gap-1.5">{actions}</div>;
}
