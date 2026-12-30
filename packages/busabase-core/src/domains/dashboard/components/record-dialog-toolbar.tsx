"use client";

import type { RecordVO } from "busabase-contract/types";
import { DialogClose, DialogTitle } from "kui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { TooltipProvider } from "kui/tooltip";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Ellipsis,
  History,
  Loader2,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
  PanelsTopLeft,
  Pencil,
  Share2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type RefObject, useRef, useState } from "react";
import { useSearch } from "wouter";
import { useCoreI18n } from "../../../i18n";
import { getRecordTitle } from "../helpers/change-request";
import { mergeSearchIntoHref } from "../helpers/link-search";
import { useSourceViewSlug } from "../helpers/source-view-context";
import { withRecordLayout, withSourceView } from "../helpers/source-view-url";
import type { RecordNavigationState } from "../hooks/use-record-navigation";
import { useIsAnonymousVisitor } from "../visitor-context";
import { NodeAgentPromptsButton } from "./node-agent-prompts-button";
import {
  RecordLayoutDesignPrompt,
  RecordLayoutMenuItems,
  RecordLayoutPicker,
  useRecordLayout,
} from "./record-layout";
import {
  RecordToolbarButton,
  RecordToolbarTooltip,
  restoreToolbarFocus,
} from "./record-toolbar-button";

interface Props {
  record: RecordVO | null;
  baseSlug: string;
  navigation?: RecordNavigationState;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onShare: (trigger: HTMLButtonElement) => void;
  onDelete?: () => void;
  deleteDisabled: boolean;
}

function RecordNavigation({ navigation }: { navigation: RecordNavigationState }) {
  const { recordView } = useCoreI18n();
  const { currentIndex, total, canGoPrevious, canGoNext, isNavigating, direction } = navigation;
  const spinner = <Loader2 aria-hidden className="motion-safe:animate-spin" />;
  return (
    <div className="flex shrink-0 items-center gap-1 border-border sm:border-r sm:pr-2">
      <RecordToolbarButton
        aria-disabled={!canGoPrevious || isNavigating}
        className={direction === "previous" ? "aria-disabled:opacity-100" : undefined}
        aria-keyshortcuts="Alt+ArrowUp"
        data-testid="record-previous"
        label={recordView.previousRecord}
        onClick={() => {
          if (canGoPrevious && !isNavigating) void navigation.goPrevious();
        }}
      >
        {direction === "previous" ? spinner : <ChevronUp aria-hidden />}
      </RecordToolbarButton>
      <RecordToolbarButton
        aria-disabled={!canGoNext || isNavigating}
        className={direction === "next" ? "aria-disabled:opacity-100" : undefined}
        aria-keyshortcuts="Alt+ArrowDown"
        data-testid="record-next"
        label={recordView.nextRecord}
        onClick={() => {
          if (canGoNext && !isNavigating) void navigation.goNext();
        }}
      >
        {direction === "next" ? spinner : <ChevronDown aria-hidden />}
      </RecordToolbarButton>
      <span className="hidden text-muted-foreground text-xs tabular-nums sm:inline">
        {currentIndex + 1}
        {total !== null ? ` / ${total}` : null}
      </span>
    </div>
  );
}

interface MenuProps extends Pick<Props, "onShare" | "onDelete" | "deleteDisabled"> {
  fullPageHref: string;
  menuRef: RefObject<HTMLButtonElement | null>;
  activityHref: string;
  editHref: string;
  onAgent: () => void;
  onDesignLayout: () => void;
}

function RecordDialogActionsMenu({
  menuRef,
  fullPageHref,
  onShare,
  activityHref,
  editHref,
  onAgent,
  onDesignLayout,
  onDelete,
  deleteDisabled,
}: MenuProps) {
  const { common, recordView, agentPrompts, share } = useCoreI18n();
  const { select, pending } = useRecordLayout();
  const [layouts, setLayouts] = useState(false);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) setLayouts(false);
      }}
    >
      <DropdownMenuTrigger asChild>
        <RecordToolbarButton label={common.moreActions} data-testid="record-more" ref={menuRef}>
          <Ellipsis aria-hidden />
        </RecordToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={`max-sm:[&_[role=menuitem]]:min-h-11 ${layouts ? "w-64 max-w-[90vw]" : "w-52"}`}
        onCloseAutoFocus={(event) => restoreToolbarFocus(event, menuRef.current)}
      >
        {!layouts && (
          <>
            <DropdownMenuItem
              className="sm:hidden"
              disabled={pending}
              onSelect={() => {
                if (menuRef.current) onShare(menuRef.current);
              }}
            >
              <Share2 aria-hidden />
              {share.title}
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="sm:hidden">
              <Link href={fullPageHref}>
                <Maximize2 aria-hidden />
                {recordView.openFullPage}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator className="sm:hidden" />
            <DropdownMenuItem className="sm:hidden" onSelect={onAgent}>
              <Sparkles aria-hidden />
              {agentPrompts.title}
            </DropdownMenuItem>
          </>
        )}
        {/* On phones a side-opening submenu would extend beyond the viewport. */}
        {select && (
          <DropdownMenuItem
            className="lg:hidden"
            onSelect={(event) => {
              event.preventDefault();
              setLayouts(!layouts);
            }}
          >
            {layouts ? (
              <>
                <ChevronLeft aria-hidden />
                {common.moreActions}
              </>
            ) : (
              <>
                <PanelsTopLeft aria-hidden />
                {recordView.layout}
                <ChevronRight className="ml-auto" aria-hidden />
              </>
            )}
          </DropdownMenuItem>
        )}
        {layouts ? (
          <RecordLayoutMenuItems onDesign={onDesignLayout} />
        ) : (
          <>
            <DropdownMenuItem asChild className="sm:hidden">
              <Link href={editHref}>
                <Pencil aria-hidden />
                {recordView.edit}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator className={select ? "lg:hidden" : "sm:hidden"} />
            <DropdownMenuItem asChild>
              <Link href={activityHref}>
                <History aria-hidden />
                {recordView.viewActivity}
              </Link>
            </DropdownMenuItem>
            {onDelete ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid="record-delete"
                  disabled={deleteDisabled}
                  onSelect={onDelete}
                  variant="destructive"
                >
                  <Trash2 aria-hidden />
                  {recordView.deleteRecord}
                </DropdownMenuItem>
              </>
            ) : null}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RecordDialogToolbar({
  record,
  baseSlug,
  navigation,
  panelOpen,
  onTogglePanel,
  onShare,
  onDelete,
  deleteDisabled,
}: Props) {
  const messages = useCoreI18n();
  const search = useSearch();
  const sourceViewSlug = useSourceViewSlug();
  const isAnon = useIsAnonymousVisitor();
  const { pending } = useRecordLayout();
  const [agentOpen, setAgentOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const [designOpen, setDesignOpen] = useState(false);
  const title = record ? getRecordTitle(record, messages) : messages.common.record;
  const loadingLabel =
    navigation?.direction === "previous"
      ? messages.recordView.loadingPreviousRecord
      : messages.recordView.loadingNextRecord;
  const heading = navigation?.showSkeleton ? loadingLabel : title;
  const path = `/base/${baseSlug}/${record?.id}`;
  const href = (suffix: string) => {
    const target = withSourceView(path + suffix, sourceViewSlug);
    return mergeSearchIntoHref(
      suffix === "/activity" ? target : withRecordLayout(target, search),
      search,
    );
  };
  const editHref = href("/edit");
  const fullPageHref = href("");

  return (
    <TooltipProvider delayDuration={250}>
      <header className="flex h-12 shrink-0 items-center gap-1 border-border/60 border-b px-1 sm:gap-2 sm:px-3">
        {navigation && record ? <RecordNavigation navigation={navigation} /> : null}
        <div className="min-w-0 flex-1">
          <RecordToolbarTooltip label={heading}>
            <DialogTitle aria-live="polite" className="truncate font-medium text-sm max-sm:sr-only">
              {heading}
            </DialogTitle>
          </RecordToolbarTooltip>
        </div>
        {record && !isAnon ? (
          <div className="flex shrink-0 items-center gap-1" inert={navigation?.isNavigating}>
            <NodeAgentPromptsButton
              compact={{ open: agentOpen, onOpenChange: setAgentOpen, menuRef }}
              orpc={null}
              nodeId={record.base.nodeId}
              nodeName={record.base.name}
              nodeType="base"
              scope={{ kind: "record", recordId: record.id, recordTitle: title }}
            />
            <RecordLayoutPicker base={record.base} compact />
            <RecordToolbarButton
              asChild
              className="hidden sm:inline-flex"
              label={messages.recordView.edit}
            >
              <Link href={editHref}>
                <Pencil aria-hidden />
              </Link>
            </RecordToolbarButton>
            <RecordToolbarButton
              className="hidden sm:inline-flex"
              data-testid="record-share"
              disabled={pending}
              label={messages.share.title}
              onClick={(event) => onShare(event.currentTarget)}
            >
              <Share2 aria-hidden />
            </RecordToolbarButton>
            <RecordToolbarButton
              aria-expanded={panelOpen}
              className="hidden lg:inline-flex"
              label={panelOpen ? messages.sidePanel.collapse : messages.sidePanel.open}
              onClick={onTogglePanel}
            >
              {panelOpen ? <PanelRightClose aria-hidden /> : <PanelRightOpen aria-hidden />}
            </RecordToolbarButton>
            <RecordDialogActionsMenu
              menuRef={menuRef}
              onShare={onShare}
              fullPageHref={fullPageHref}
              activityHref={href("/activity")}
              editHref={editHref}
              onAgent={() => setAgentOpen(true)}
              onDesignLayout={() => setDesignOpen(true)}
              onDelete={onDelete}
              deleteDisabled={deleteDisabled}
            />
            {designOpen ? (
              <RecordLayoutDesignPrompt
                base={record.base}
                onOpenChange={setDesignOpen}
                returnFocusTo={menuRef}
              />
            ) : null}
          </div>
        ) : null}
        <div className="flex shrink-0 items-center gap-1 border-border border-l pl-1 sm:pl-2">
          {record ? (
            <RecordToolbarButton
              asChild
              className={isAnon ? undefined : "hidden sm:inline-flex"}
              label={messages.recordView.openFullPage}
            >
              <Link inert={navigation?.isNavigating} href={fullPageHref}>
                <Maximize2 aria-hidden />
              </Link>
            </RecordToolbarButton>
          ) : null}
          <DialogClose asChild>
            <RecordToolbarButton label={messages.common.close}>
              <X aria-hidden />
            </RecordToolbarButton>
          </DialogClose>
        </div>
      </header>
    </TooltipProvider>
  );
}
