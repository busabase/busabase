"use client";

import type { FolderFocusRefVO } from "busabase-contract/domains/folder-focus/types";
import type { NodeIcon } from "busabase-contract/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "kui/sidebar";
import { ArrowLeft, Check, ChevronsUpDown, Repeat, X } from "lucide-react";
import { SPALink, type Space } from "openlib/ui/dashboard";
import { fillFolderModeCopy, type folderModeMessages } from "../../../i18n/folder-mode";
import { nodeIconGlyph, resolveNodeIcon } from "../helpers/node-icons";

type FolderModeCopy = (typeof folderModeMessages)["en"];

/** Why a folder sits in the selector's "Mine" block (see `FolderFocusMineVO`). */
export type FolderMineReason = "pinned" | "active" | "recent" | "default";

export interface FolderMineEntry extends FolderFocusRefVO {
  reason: FolderMineReason;
}

const folderGlyph = (icon: unknown) =>
  nodeIconGlyph(resolveNodeIcon({ type: "folder", icon: (icon ?? null) as NodeIcon | null }));

interface FolderModeSidebarHeaderProps {
  folder: { slug: string; name: string; icon?: unknown };
  mine: FolderMineEntry[];
  allFolders: FolderFocusRefVO[];
  /** Absolute (wouter `~`) link into folder mode for a slug. */
  enterHref: (slug: string) => string;
  /** Absolute (wouter `~`) link back to the whole space's home. */
  exitHref: string;
  /** Called when the person chooses the whole space — persists that choice. */
  onExit: () => void;
  spaceName?: string;
  /** Cloud only: the person's other spaces. Absent on a single-space install. */
  spaces?: Space[];
  activeSpaceId?: string;
  onSpaceChange?: (space: Space) => void;
  copy: FolderModeCopy;
}

/**
 * The top-left of the sidebar while the workbench is narrowed to a folder —
 * the folder itself, in the place the space selector normally sits, and a
 * selector of its own: the person's folders first, then every top-level
 * folder, then the way back out.
 */
export function FolderModeSidebarHeader({
  folder,
  mine,
  allFolders,
  enterHref,
  exitHref,
  onExit,
  spaceName,
  spaces,
  activeSpaceId,
  onSpaceChange,
  copy,
}: FolderModeSidebarHeaderProps) {
  const { isMobile, setOpenMobile } = useSidebar();
  const FolderIcon = folderGlyph(folder.icon);
  const reasonLabel: Record<FolderMineReason, string> = {
    pinned: copy.minePinned,
    active: copy.mineActive,
    recent: copy.mineRecent,
    default: copy.mineDefault,
  };
  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  const otherSpaces = (spaces ?? []).filter((space) => space.id && space.id !== activeSpaceId);

  const folderRow = (entry: FolderFocusRefVO, hint?: string) => {
    const Icon = folderGlyph(entry.icon);
    const current = entry.slug === folder.slug;
    return (
      <DropdownMenuItem asChild key={`${hint ?? "all"}-${entry.id}`}>
        <SPALink
          aria-current={current ? "page" : undefined}
          className="flex min-w-0 items-center gap-2"
          data-folder-mode-option={entry.slug}
          href={enterHref(entry.slug)}
          onClick={closeMobile}
        >
          <Icon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          {hint ? <span className="shrink-0 text-muted-foreground text-xs">{hint}</span> : null}
          {current ? <Check className="size-4 shrink-0" /> : null}
        </SPALink>
      </DropdownMenuItem>
    );
  };

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              aria-label={fillFolderModeCopy(copy.selectorLabel, { name: folder.name })}
              className="h-auto data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:!p-1"
              data-folder-mode-header={folder.slug}
              size="lg"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-sidebar-accent-foreground">
                <FolderIcon className="size-4" />
              </span>
              <span className="grid min-w-0 flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:!hidden">
                <span className="line-clamp-2 break-words font-medium" title={folder.name}>
                  {folder.name}
                </span>
                {spaceName ? (
                  <span className="truncate text-muted-foreground text-xs">{spaceName}</span>
                ) : null}
              </span>
              <ChevronsUpDown className="ml-auto shrink-0 group-data-[collapsible=icon]:hidden" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="flex max-h-[min(40rem,var(--radix-dropdown-menu-content-available-height))] w-72 flex-col overflow-hidden p-0"
            data-folder-mode-selector
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            {/* The folder lists scroll; the way out stays in view below them,
                however many folders the space has. */}
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {mine.length > 0 ? (
                <>
                  <DropdownMenuLabel className="text-muted-foreground text-xs">
                    {copy.mine}
                  </DropdownMenuLabel>
                  {mine.map((entry) => folderRow(entry, reasonLabel[entry.reason]))}
                  <DropdownMenuSeparator />
                </>
              ) : null}
              {allFolders.length > 0 ? (
                <>
                  <DropdownMenuLabel className="text-muted-foreground text-xs">
                    {copy.allFolders}
                  </DropdownMenuLabel>
                  {allFolders.map((entry) => folderRow(entry))}
                </>
              ) : null}
            </div>
            <DropdownMenuSeparator className="my-0" />
            <div className="shrink-0 p-1">
              <DropdownMenuItem asChild>
                <SPALink
                  className="flex items-center gap-2"
                  data-folder-mode-exit
                  href={exitHref}
                  onClick={() => {
                    onExit();
                    closeMobile();
                  }}
                >
                  <ArrowLeft className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    {spaceName
                      ? fillFolderModeCopy(copy.backToSpace, { space: spaceName })
                      : copy.backToSpaceFallback}
                  </span>
                </SPALink>
              </DropdownMenuItem>
              {onSpaceChange && otherSpaces.length > 0 ? (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="flex items-center gap-2">
                    <Repeat className="size-4 shrink-0" />
                    <span>{copy.switchSpace}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-80 w-64 overflow-y-auto">
                    {otherSpaces.map((space) => (
                      <DropdownMenuItem
                        key={space.id}
                        onSelect={() => {
                          closeMobile();
                          onSpaceChange(space);
                        }}
                      >
                        <span className="min-w-0 truncate">{space.name}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ) : null}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/**
 * The way back after a search result, a mention or a pasted link took the
 * person out of the folder they were working in.
 */
export function FolderReturnChip({
  name,
  href,
  onDismiss,
  copy,
}: {
  name: string;
  href: string;
  onDismiss: () => void;
  copy: FolderModeCopy;
}) {
  return (
    <div
      className="mx-2 mb-1 flex items-center gap-1 rounded-md border border-sidebar-border bg-sidebar-accent/50 text-sm group-data-[collapsible=icon]:hidden"
      data-folder-mode-return
    >
      <SPALink
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-sidebar-foreground hover:text-sidebar-accent-foreground"
        href={href}
      >
        <ArrowLeft className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{fillFolderModeCopy(copy.returnTo, { name })}</span>
      </SPALink>
      <button
        aria-label={copy.dismissReturn}
        className="mr-1 rounded p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        onClick={onDismiss}
        type="button"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/**
 * Which folder the person was in before a link took them out of it. Per tab
 * (sessionStorage): "the folder I was just working in" is about this tab's
 * trip, while the durable "my folder" choice lives on the server.
 */
const RETURN_FOLDER_KEY = "busabase.dashboard.folderModeReturn.v1";

export interface FolderReturnTarget {
  slug: string;
  name: string;
}

export const readFolderReturnTarget = (scope: string): FolderReturnTarget | null => {
  try {
    const raw = window.sessionStorage.getItem(RETURN_FOLDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FolderReturnTarget & { scope: string }>;
    if (parsed.scope !== scope || !parsed.slug || !parsed.name) return null;
    return { slug: parsed.slug, name: parsed.name };
  } catch {
    return null;
  }
};

export const writeFolderReturnTarget = (scope: string, target: FolderReturnTarget | null) => {
  try {
    if (target) {
      window.sessionStorage.setItem(RETURN_FOLDER_KEY, JSON.stringify({ ...target, scope }));
    } else {
      window.sessionStorage.removeItem(RETURN_FOLDER_KEY);
    }
  } catch {
    // Storage unavailable — the chip simply does not survive a reload.
  }
};
