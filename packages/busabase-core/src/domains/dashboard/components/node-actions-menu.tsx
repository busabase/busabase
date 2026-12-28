"use client";

// The single "•••" actions menu shared by BOTH the sidebar row (via
// `dashboard-shell.tsx`'s `buildNavItem`, which renders it through
// `openlib/ui/dashboard`'s `NavMain` using the same `NavItemAction[]` shape)
// and every node-detail topbar (this component). Rather than each detail
// page getting its own standalone Settings/Rename/Permissions/Share buttons
// sitting side by side, the topbar gets exactly ONE "•••" trigger that opens
// the same kind of dropdown the sidebar row does — same actions, same icons,
// same dialogs underneath (`NodeSettingsDialog`/`NodeShareDialog`), just
// rendered with `kui/dropdown-menu` directly here instead of through
// `NavMain` (a detail page's topbar isn't a sidebar row, so it can't reuse
// `NavMain`'s internal JSX — but it reuses every actual *behavior*: the same
// dialogs, the same mutation calls, the same permission-aware rename
// semantics). Share is omitted when the caller couldn't supply a `nodeSlug`,
// when the node has no sharing capability, or when the current workspace role
// cannot call the manage-level share procedures (see `canShare`).
//
// "Settings" and "Rename" are deliberately BOTH here even though they open
// the same dialog on the same General tab. `NodeSettingsDialog` absorbed the
// old standalone Rename dialog, the inline Info popover, and the Permissions
// dialog — so the General tab now holds the node's icon and description too,
// and the Info tab has no other entry point at all. Leaving "Rename" as the
// only way in meant every one of those surfaces was reachable only by
// clicking a menu item that claims to do something else; the label named the
// shortcut and hid the feature. So: "Settings" is the honest entry point (it
// lands neutral, on General), "Rename" stays as the fast path it always was
// (same tab, but it focuses and selects the name field via `focusField`).
// Do not "de-duplicate" these two back into one — the duplication is the
// point, and `focusField` is the only thing that differs.
//
// Delete lives in here too, last, behind a separator and in destructive red.
// It used to be a standalone always-visible toolbar button sitting next to
// this menu, on the theory that a destructive action shouldn't hide in a
// dropdown — but that left every detail topbar rendering a row of four-plus
// naked buttons (Agent prompts / Permissions / Share / Delete on the Base
// page), which is exactly the clutter this menu exists to remove. The confirm
// dialog (`NodeDeleteDialog`) is what actually guards the destruction, and it
// is unchanged; the separator + red text keep the item from being hit by
// muscle memory aimed at the row above it.
//
// Agent prompts is the deliberate exception to that "keep the toolbar to one
// trigger" rule, and it no longer appears here: it is now its own toolbar
// button (`NodeAgentPromptsButton`). For node types with no GUI editor — Form
// most of all — asking your agent IS the edit path, so hiding its entry point
// behind an unlabelled "•••" hid the product. It is in exactly one place per
// toolbar; do not re-add a duplicate item to this menu.
//
// "Install in my agent" (Skill nodes only) copies a prompt that puts a pointer to the
// skill on the person's own computer. A menu item and nothing louder: an agent connected
// to the space finds every skill already, so this is for the few someone calls by name.
//
// Subscribe / Unsubscribe sits right after Activity: both are about following
// what happens to this node. Its label carries the CURRENT state ("Subscribed",
// "Subscribed via <folder>", "Not subscribed") so the person knows whether
// clicking it changes something here or only for this one child — unsubscribing
// a node inside a subscribed folder mutes just that node. The state is fetched
// only while the menu is open, so a detail page pays nothing until it's used.
//
// Favorites isn't included here — that action depends on the sidebar's own
// `nodes.listFavorites` cache + toggle context, which isn't naturally
// available to a lone detail page, and Favorites was never part of the
// original ask for this button.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { publicAccessOf } from "busabase-contract/domains";
import { Button } from "kui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import {
  Bell,
  BellOff,
  Download,
  Globe,
  History,
  Info,
  MapPin,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Settings,
  Shield,
  Trash2,
} from "lucide-react";
import { type ReactNode, useContext, useRef, useState } from "react";
import { toast } from "sonner";
import { useLocation } from "wouter";
import { fmt, useCoreI18n } from "../../../i18n";
import { useCopyLocator, useNodeLocator } from "../hooks/use-copy-locator";
import { useIsAnonymousVisitor } from "../visitor-context";
import { useCanManageEmbedLinks } from "./embed-link-section";
import { NodeDeleteDialog } from "./file-tree-browser";
import { openNodeCommentsTab } from "./node-comments";
import { NodeSettingsDialog, type NodeSettingsTab } from "./node-settings-dialog";
import { NodeSettingsPermissionsSlotContext } from "./node-settings-permissions-slot";
import { NodeShareDialog } from "./node-share-button";
import { useWorkspacePermissionLevel } from "./split-submit-button";

export function NodeActionsMenu({
  orpc,
  nodeId,
  nodeName,
  nodeSlug,
  nodeType,
  viewerPermissionLevel,
  onRenamed,
  childCount,
  onDeleted,
  extraActions,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  nodeName: string;
  /** The node's route slug — every detail-page `*.get` query is keyed by
   *  this (not the database id), so it's needed to invalidate the CALLING
   *  page's own query after a rename. See `NodeRenameDialog`'s `nodeSlug`
   *  doc for the full "why". */
  nodeSlug?: string;
  /** Base nodes keep their own independent rename path (Design Tab) — the
   *  Rename item is omitted entirely for `nodeType === "base"`. Every other
   *  caller of this component is a non-Base detail view, so this only ever
   *  matters if a future host reuses it for a Base header too. */
  nodeType: string;
  /** Effective permission level for the current node when resolved by the detail query. */
  viewerPermissionLevel?: ApiKeyPermissionLevel;
  /** Fired after a successful immediate rename (not on a submitted-for-review
   *  request) — lets the detail page refresh its own locally-held name/slug. */
  onRenamed?: (name: string) => void;
  /** Number of descendants, so a folder's delete confirm can warn about the
   *  cascade instead of reading like a single-node delete. */
  childCount?: number;
  /** Fired after a successful delete — e.g. an airapp tearing down its live
   *  Nodepod runner rather than leaking it. */
  onDeleted?: () => void;
  /** Node-specific actions; their dialogs stay mounted outside this menu. */
  extraActions?: ReactNode;
}) {
  const messages = useCoreI18n();
  const [, setLocation] = useLocation();
  // Which tab of the one shared `NodeSettingsDialog` is open (and whether to
  // land with the name field focused), or `null` when it's closed — Rename and
  // Permissions used to be two separate dialogs (`NodeRenameDialog`/
  // `NodePermissionsDialog`), now they're tabs of the same one.
  //
  // `focusField` is carried explicitly rather than derived from `tab`, because
  // Settings and Rename both open the SAME General tab and differ only in
  // this: Rename lands with the name selected (it's a rename shortcut),
  // Settings lands neutral (you may well be here for the icon or description).
  const [settings, setSettings] = useState<{
    tab: NodeSettingsTab;
    focusField?: "name";
  } | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const subscriptionQueryOptions = orpc.nodes.subscription.get.queryOptions({
    input: { nodeId },
  });
  const subscriptionQuery = useQuery({
    ...subscriptionQueryOptions,
    enabled: menuOpen,
    retry: false,
  });
  const setSubscription = useMutation(orpc.nodes.subscription.set.mutationOptions());
  // Permissions is a cloud-only surface — see `node-settings-permissions-slot.tsx`.
  // Absent from the menu entirely (not disabled) when no host injected a panel.
  const hasPermissionsPanel = useContext(NodeSettingsPermissionsSlotContext) !== null;
  // Every action in this menu is a write/manage action — a public read-only
  // visitor never sees the trigger at all, same self-gate every individual
  // action button in this domain uses.
  const isAnon = useIsAnonymousVisitor();
  const workspacePermissionLevel = useWorkspacePermissionLevel();
  const permissionLevel = viewerPermissionLevel ?? workspacePermissionLevel;
  const canManageShareSettings = !isAnon && hasApiKeyLevel(permissionLevel, "manage");
  // Whether the Share dialog's embed half would have anything to offer. This
  // toolbar renders INSIDE `BusabaseDashboard`'s `SubmitPermissionProvider`,
  // so the level here is the host's real one — a Cloud viewer/editor correctly
  // gets `false` and never sees Share on an embed-only type.
  const canEmbedLink = useCanManageEmbedLinks({ type: "node", typeId: nodeId, nodeType });
  // Below `sm` the topbar drops the Info and locator markers beside the node's
  // name (see `topbar.tsx`) so the name keeps its room; these two phone-only
  // items are where they went.
  const locator = useNodeLocator({ nodeId, nodeName, nodeType });
  const { copyLocator, copySkillInstall } = useCopyLocator();
  if (isAnon) {
    return null;
  }

  // Base nodes reach the very same `NodeSettingsDialog` through the Design
  // tab's "Base Info" card → Edit button, so both entries that would open it
  // from here are omitted for them — not because the dialog can't handle a
  // Base, but to keep exactly one entry point per node type.
  const canOpenSettings = nodeType !== "base";
  // NodeShareDialog requires a real slug (it builds the public URL from it);
  // this prop is optional here only because Rename can invalidate its
  // caller's query without one. Every current call site does pass it.
  // Share now opens a dialog with TWO independent capability halves —
  // share-to-web and embed links — so a manager sees it when EITHER is
  // available. Both procedure families require manage, so node capability
  // never grants a lower workspace role a management entry point.
  // Drive / Skill declare `publicAccess: "no"` (no working anonymous detail
  // route) yet are fully embeddable, and before the embed half existed they had
  // no Share affordance anywhere in the product even though the server has
  // supported minting an embed link for them all along. An AirApp gets Share
  // through BOTH halves: `publicAccess: "runtime"` for the public link, and
  // `canEmbedLink` for embeds.
  const canShare =
    Boolean(nodeSlug) &&
    canManageShareSettings &&
    (publicAccessOf(nodeType) !== "no" || canEmbedLink);
  // The routed activity sub-page (`/base/:slug/activity` or
  // `/{type}/:slug/activity`, see routes.tsx + use-dashboard-routes.ts) keys
  // off the same slug-or-id every other detail route uses.
  const activityHref = `/${nodeType}/${nodeSlug ?? nodeId}/activity`;

  const subscription = subscriptionQuery.data;
  const isSubscribed = subscription?.state === "subscribed" || subscription?.state === "inherited";
  const subscriptionStateLabel = !subscription
    ? messages.common.loading
    : subscription.state === "subscribed"
      ? messages.nodeSubscription.subscribed
      : subscription.state === "inherited" && subscription.via
        ? fmt(messages.nodeSubscription.subscribedVia, { name: subscription.via.name })
        : messages.nodeSubscription.notSubscribed;
  const toggleSubscription = async () => {
    const subscribed = !isSubscribed;
    try {
      const next = await setSubscription.mutateAsync({ nodeId, subscribed });
      queryClient.setQueryData(subscriptionQueryOptions.queryKey, next);
      toast.success(
        fmt(
          subscribed
            ? messages.nodeSubscription.subscribedToast
            : messages.nodeSubscription.unsubscribedToast,
          { name: nodeName },
        ),
      );
    } catch {
      toast.error(messages.nodeSubscription.updateFailed);
    }
  };

  return (
    <>
      <DropdownMenu onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={messages.common.moreActions}
            className="size-8 text-muted-foreground shadow-none hover:bg-muted/70 hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground"
            ref={menuTriggerRef}
            size="icon"
            title={messages.common.moreActions}
            type="button"
            variant="ghost"
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem className="sm:hidden" onSelect={() => setSettings({ tab: "info" })}>
            <Info className="mr-2 size-3.5" />
            {messages.nodeDetail.details}
          </DropdownMenuItem>
          <DropdownMenuItem className="sm:hidden" onSelect={() => void copyLocator(locator)}>
            <MapPin className="mr-2 size-3.5" />
            {messages.agentPrompts.copyLocator}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="sm:hidden"
            onSelect={() =>
              openNodeCommentsTab(nodeId, nodeName, `${messages.comments.comments} · ${nodeName}`)
            }
          >
            <MessageSquare className="mr-2 size-3.5" />
            {messages.comments.comments}
          </DropdownMenuItem>
          {nodeType === "skill" && (
            <DropdownMenuItem onSelect={() => void copySkillInstall(locator, nodeId)}>
              <Download className="mr-2 size-3.5" />
              {messages.agentPrompts.installSkill}
            </DropdownMenuItem>
          )}
          {canOpenSettings && (
            <DropdownMenuItem onSelect={() => setSettings({ tab: "general" })}>
              <Settings className="mr-2 size-3.5" />
              {messages.nodeSettings.menuLabel}
            </DropdownMenuItem>
          )}
          {canOpenSettings && (
            <DropdownMenuItem onSelect={() => setSettings({ tab: "general", focusField: "name" })}>
              <Pencil className="mr-2 size-3.5" />
              {messages.rename.title}
            </DropdownMenuItem>
          )}
          {hasPermissionsPanel && (
            <DropdownMenuItem onSelect={() => setSettings({ tab: "permissions" })}>
              <Shield className="mr-2 size-3.5" />
              {messages.permissions.title}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setLocation(activityHref)}>
            <History className="mr-2 size-3.5" />
            {messages.nodeDetail.activity}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!subscription || setSubscription.isPending}
            onSelect={() => void toggleSubscription()}
          >
            {isSubscribed ? (
              <BellOff className="mr-2 size-3.5" />
            ) : (
              <Bell className="mr-2 size-3.5" />
            )}
            <span className="flex min-w-0 flex-col">
              <span>
                {isSubscribed
                  ? messages.nodeSubscription.unsubscribe
                  : messages.nodeSubscription.subscribe}
              </span>
              <span className="max-w-56 truncate text-muted-foreground text-xs">
                {subscriptionStateLabel}
              </span>
            </span>
          </DropdownMenuItem>
          {canShare && (
            <DropdownMenuItem onSelect={() => setShareOpen(true)}>
              <Globe className="mr-2 size-3.5" />
              {messages.share.title}
            </DropdownMenuItem>
          )}
          {extraActions}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDeleteOpen(true)} variant="destructive">
            <Trash2 className="mr-2 size-3.5" />
            {messages.nodeDetail.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {settings && (
        <NodeSettingsDialog
          focusField={settings.focusField}
          initialTab={settings.tab}
          nodeId={nodeId}
          nodeName={nodeName}
          nodeSlug={nodeSlug}
          nodeType={nodeType}
          onOpenChange={(next) => {
            if (!next) setSettings(null);
          }}
          onRenamed={onRenamed}
          open
          orpc={orpc}
        />
      )}
      {deleteOpen && (
        <NodeDeleteDialog
          childCount={childCount}
          nodeId={nodeId}
          nodeName={nodeName}
          nodeType={nodeType}
          onDeleted={onDeleted}
          onOpenChange={setDeleteOpen}
          open={deleteOpen}
          orpc={orpc}
          returnFocusRef={menuTriggerRef}
        />
      )}
      {shareOpen && canShare && nodeSlug && (
        <NodeShareDialog
          nodeId={nodeId}
          nodeName={nodeName}
          nodeSlug={nodeSlug}
          nodeType={nodeType}
          viewerPermissionLevel={viewerPermissionLevel}
          onOpenChange={setShareOpen}
          open={shareOpen}
          orpc={orpc}
        />
      )}
    </>
  );
}
