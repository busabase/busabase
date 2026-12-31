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
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Ellipsis,
  History,
  Info,
  Loader2,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  PanelsTopLeft,
  Pencil,
  Pin,
  Share2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type MouseEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useSearch } from "wouter";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { recordToolbarMessages } from "../../../i18n/record-toolbar";
import { getRecordTitle } from "../helpers/change-request";
import { mergeSearchIntoHref } from "../helpers/link-search";
import { useSourceViewSlug } from "../helpers/source-view-context";
import { withRecordLayout, withSourceView } from "../helpers/source-view-url";
import type { BusabaseBreadcrumbItem } from "../helpers/view-types";
import type { RecordNavigationState } from "../hooks/use-record-navigation";
import { useDashboardOrpc } from "../orpc-context";
import { useSidePanelStore } from "../store/side-panel-store";
import { useIsAnonymousVisitor } from "../visitor-context";
import { NodeAgentPromptsButton } from "./node-agent-prompts-button";
import { nodeSidePanelTabId } from "./node-pin-button";
import { NodeSettingsDialog } from "./node-settings-dialog";
import {
  RecordLayoutDesignPrompt,
  RecordLayoutMenuItems,
  RecordLayoutPicker,
  useRecordLayout,
} from "./record-layout";
import { RecordPageHeading } from "./record-page-heading";
import {
  RecordToolbarButton,
  RecordToolbarTooltip,
  restoreToolbarFocus,
} from "./record-toolbar-button";

interface Props {
  presentation: "dialog" | "page";
  editing?: boolean;
  canEdit: boolean;
  canLeave?: () => boolean;
  onEdit: () => void;
  onTogglePresentation?: () => void;
  onReturn?: () => void;
  returnLabel?: string;
  breadcrumbs?: BusabaseBreadcrumbItem[];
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

type ToolbarSize = "phone" | "compact" | "wide";

// An open workspace side panel can leave a desktop page narrower than a tablet.
// The menu is portalled, so it needs the same measured breakpoint as its trigger.
function useToolbarSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<ToolbarSize>("wide");
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const measure = () => {
      const width = bar.clientWidth || window.innerWidth;
      if (window.innerWidth < 640 || width < 384) setSize("phone");
      else if (window.innerWidth < 1024 || width < 640) setSize("compact");
      else setSize("wide");
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(bar);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref]);
  return size;
}

interface WindowProps extends Pick<Props, "presentation" | "onTogglePresentation"> {
  fullPageHref: string;
  inMenu: boolean;
  disabled?: boolean;
}

function TogglePresentation({
  presentation,
  onTogglePresentation,
  fullPageHref,
  inMenu,
  disabled,
}: WindowProps) {
  const { recordView } = useCoreI18n();
  const copy = recordToolbarMessages[useCoreLocale()];
  if (presentation === "page") {
    if (!onTogglePresentation) return null;
    return inMenu ? (
      <DropdownMenuItem data-testid="record-minimize" onSelect={onTogglePresentation}>
        <Minimize2 aria-hidden />
        {copy.minimize}
      </DropdownMenuItem>
    ) : (
      <RecordToolbarButton
        label={copy.minimize}
        data-testid="record-minimize"
        onClick={onTogglePresentation}
      >
        <Minimize2 aria-hidden />
      </RecordToolbarButton>
    );
  }
  // Keep a real link for copy-address and open-in-new-tab. The host handles
  // ordinary activations so it can capture the view, scroll and history entry.
  const expand = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onTogglePresentation || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    onTogglePresentation();
  };
  const link = (
    <Link inert={disabled} href={fullPageHref} onClick={expand}>
      <Maximize2 aria-hidden />
      {inMenu && recordView.openFullPage}
    </Link>
  );
  return inMenu ? (
    <DropdownMenuItem asChild>{link}</DropdownMenuItem>
  ) : (
    <RecordToolbarButton asChild label={recordView.openFullPage}>
      {link}
    </RecordToolbarButton>
  );
}

interface MenuProps
  extends Pick<
    Props,
    "onShare" | "onDelete" | "deleteDisabled" | "presentation" | "onTogglePresentation" | "canLeave"
  > {
  size: ToolbarSize;
  fullPageHref: string;
  menuRef: RefObject<HTMLButtonElement | null>;
  activityHref: string;
  onEdit?: () => void;
  onPin?: () => void;
  onAgent: () => void;
  onDesignLayout: () => void;
  onBaseInfo?: () => void;
}

function RecordActionsMenu({
  menuRef,
  size,
  presentation,
  fullPageHref,
  onTogglePresentation,
  onShare,
  activityHref,
  onEdit,
  onPin,
  onAgent,
  onDesignLayout,
  onBaseInfo,
  onDelete,
  deleteDisabled,
  canLeave,
}: MenuProps) {
  const { common, recordView, agentPrompts, share, nodeDetail } = useCoreI18n();
  const toolbarCopy = recordToolbarMessages[useCoreLocale()];
  const { select, pending } = useRecordLayout();
  const [layouts, setLayouts] = useState(false);
  const phone = size === "phone";
  const offerLayout = select && size !== "wide";
  const offerPin = onPin && size !== "wide";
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
        className={`max-h-[min(75dvh,var(--radix-dropdown-menu-content-available-height))] max-w-[90vw] overflow-y-auto max-sm:[&_[role=menuitem]]:min-h-11 ${layouts ? "w-64" : "w-56"}`}
        onCloseAutoFocus={(event) => restoreToolbarFocus(event, menuRef.current)}
      >
        {phone && !layouts && (
          <>
            <DropdownMenuItem
              disabled={pending}
              onSelect={() => {
                if (menuRef.current) onShare(menuRef.current);
              }}
            >
              <Share2 aria-hidden />
              {share.title}
            </DropdownMenuItem>
            <TogglePresentation
              presentation={presentation}
              fullPageHref={fullPageHref}
              onTogglePresentation={onTogglePresentation}
              inMenu
            />
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onAgent}>
              <Sparkles aria-hidden />
              {agentPrompts.title}
            </DropdownMenuItem>
          </>
        )}
        {/* On phones a side-opening submenu would extend beyond the viewport. */}
        {(offerLayout || layouts) && (
          <DropdownMenuItem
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
            {phone && onEdit && (
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil aria-hidden />
                {recordView.edit}
              </DropdownMenuItem>
            )}
            {offerPin && (
              <DropdownMenuItem onSelect={onPin}>
                <Pin aria-hidden />
                {nodeDetail.pinToSidePanel}
              </DropdownMenuItem>
            )}
            {(phone || offerLayout || offerPin) && <DropdownMenuSeparator />}
            <DropdownMenuItem asChild>
              <Link
                href={activityHref}
                onClick={(event) => {
                  if (canLeave && !canLeave()) event.preventDefault();
                }}
              >
                <History aria-hidden />
                {recordView.viewActivity}
              </Link>
            </DropdownMenuItem>
            {onBaseInfo ? (
              <DropdownMenuItem onSelect={onBaseInfo}>
                <Info aria-hidden />
                {toolbarCopy.baseInfo}
              </DropdownMenuItem>
            ) : null}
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

interface ActionProps extends Props {
  record: RecordVO;
  size: ToolbarSize;
  title: string;
  activityHref: string;
  fullPageHref: string;
}

function RecordToolbarActions({
  presentation,
  record,
  size,
  title,
  navigation,
  onShare,
  onTogglePanel,
  panelOpen,
  onDelete,
  deleteDisabled,
  onTogglePresentation,
  canEdit,
  onEdit,
  fullPageHref,
  activityHref,
  canLeave,
}: ActionProps) {
  const messages = useCoreI18n();
  const copy = recordToolbarMessages[useCoreLocale()];
  const orpc = useDashboardOrpc();
  const { pending } = useRecordLayout();
  const [agentOpen, setAgentOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const [designOpen, setDesignOpen] = useState(false);
  const [baseInfoOpen, setBaseInfoOpen] = useState(false);
  const phone = size === "phone";
  const wide = size === "wide";
  const pin = () =>
    useSidePanelStore.getState().openTab({
      id: nodeSidePanelTabId("record", record.id),
      type: "record-preview",
      title,
      payload: { recordId: record.id },
    });
  return (
    <div className="flex shrink-0 items-center gap-1" inert={navigation?.isNavigating}>
      <div className={phone ? "hidden" : "contents"}>
        <NodeAgentPromptsButton
          compact={{ open: agentOpen, onOpenChange: setAgentOpen, menuRef }}
          orpc={null}
          nodeId={record.base.nodeId}
          nodeName={record.base.name}
          nodeType="base"
          scope={{ kind: "record", recordId: record.id, recordTitle: title }}
        />
      </div>
      {wide && <RecordLayoutPicker base={record.base} compact />}
      {!phone && canEdit && (
        <RecordToolbarButton
          label={messages.recordView.edit}
          data-testid="record-edit"
          onClick={onEdit}
        >
          <Pencil aria-hidden />
        </RecordToolbarButton>
      )}
      {!phone && (
        <RecordToolbarButton
          data-testid="record-share"
          disabled={pending}
          label={messages.share.title}
          onClick={(event) => onShare(event.currentTarget)}
        >
          <Share2 aria-hidden />
        </RecordToolbarButton>
      )}
      {wide && presentation === "page" && (
        <RecordToolbarButton label={messages.nodeDetail.pinToSidePanel} onClick={pin}>
          <Pin aria-hidden />
        </RecordToolbarButton>
      )}
      {wide && (
        <RecordToolbarButton
          aria-expanded={panelOpen}
          label={panelOpen ? copy.collapseDetails : copy.openDetails}
          onClick={onTogglePanel}
        >
          {panelOpen ? <PanelRightClose aria-hidden /> : <PanelRightOpen aria-hidden />}
        </RecordToolbarButton>
      )}
      <RecordActionsMenu
        size={size}
        presentation={presentation}
        menuRef={menuRef}
        onShare={onShare}
        fullPageHref={fullPageHref}
        activityHref={activityHref}
        onTogglePresentation={onTogglePresentation}
        onEdit={canEdit ? onEdit : undefined}
        onPin={presentation === "page" ? pin : undefined}
        onAgent={() => setAgentOpen(true)}
        onDesignLayout={() => setDesignOpen(true)}
        onBaseInfo={presentation === "page" && orpc ? () => setBaseInfoOpen(true) : undefined}
        onDelete={onDelete}
        deleteDisabled={deleteDisabled}
        canLeave={canLeave}
      />
      {designOpen && (
        <RecordLayoutDesignPrompt
          base={record.base}
          onOpenChange={setDesignOpen}
          returnFocusTo={menuRef}
        />
      )}
      {baseInfoOpen && orpc && (
        <NodeSettingsDialog
          initialTab="info"
          nodeId={record.base.nodeId}
          nodeName={record.base.name}
          nodeSlug={record.base.slug}
          nodeType="base"
          onCloseAutoFocus={(event) => restoreToolbarFocus(event, menuRef.current)}
          onOpenChange={setBaseInfoOpen}
          open
          orpc={orpc}
        />
      )}
    </div>
  );
}

export function RecordToolbar(props: Props) {
  const {
    presentation,
    editing,
    record,
    baseSlug,
    navigation,
    onTogglePresentation,
    breadcrumbs,
    onReturn,
    returnLabel,
  } = props;
  const messages = useCoreI18n();
  const copy = recordToolbarMessages[useCoreLocale()];
  const search = useSearch();
  const sourceViewSlug = useSourceViewSlug();
  const isAnon = useIsAnonymousVisitor();
  const bar = useRef<HTMLElement>(null);
  const size = useToolbarSize(bar);
  const page = presentation === "page";
  const title = record ? getRecordTitle(record, messages) : messages.common.record;
  const loadingLabel =
    navigation?.direction === "previous"
      ? messages.recordView.loadingPreviousRecord
      : messages.recordView.loadingNextRecord;
  const heading = navigation?.showSkeleton ? loadingLabel : title;
  const path = `/base/${baseSlug}/${record?.id}`;
  const fullPageHref = mergeSearchIntoHref(
    withRecordLayout(withSourceView(path, sourceViewSlug), search),
    search,
  );
  const activityHref = mergeSearchIntoHref(
    withSourceView(`${path}/activity`, sourceViewSlug),
    search,
  );
  const EditTitle = page ? "div" : DialogTitle;

  return (
    <TooltipProvider delayDuration={250}>
      <header
        ref={bar}
        className={
          page
            ? "flex h-12 min-w-0 flex-1 items-center gap-1 sm:gap-2"
            : "flex h-12 shrink-0 items-center gap-1 border-border/60 border-b px-1 sm:gap-2 sm:px-3"
        }
      >
        {page && onReturn && (
          <div className="flex shrink-0 items-center sm:border-l sm:pl-2">
            <RecordToolbarButton
              data-testid="record-back"
              label={fmt(copy.back, {
                name: editing ? title : (returnLabel ?? record?.base.name ?? messages.nav.base),
              })}
              onClick={onReturn}
            >
              <ArrowLeft aria-hidden />
            </RecordToolbarButton>
          </div>
        )}
        {!page && !editing && navigation && record && <RecordNavigation navigation={navigation} />}
        <div className="min-w-0 flex-1">
          {editing ? (
            <EditTitle className="flex min-w-0 items-center gap-2 truncate font-medium text-sm">
              {!page && <Pencil aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
              <span className="truncate">{messages.recordView.editRecord}</span>
              <span className="hidden min-w-0 truncate border-l pl-2 text-muted-foreground sm:block">
                {title}
              </span>
            </EditTitle>
          ) : page ? (
            <RecordPageHeading
              record={record}
              title={title}
              onReturn={onReturn}
              breadcrumbs={breadcrumbs}
            />
          ) : (
            <RecordToolbarTooltip label={heading}>
              <DialogTitle
                aria-live="polite"
                className="truncate font-medium text-sm max-sm:sr-only"
              >
                {heading}
              </DialogTitle>
            </RecordToolbarTooltip>
          )}
        </div>
        {record && !isAnon && !editing && (
          <RecordToolbarActions
            key={record.id}
            {...props}
            size={size}
            record={record}
            title={title}
            fullPageHref={fullPageHref}
            activityHref={activityHref}
          />
        )}
        <div className="flex shrink-0 items-center gap-1 border-border border-l pl-1 empty:hidden sm:pl-2">
          {record && !editing && (size !== "phone" || isAnon) && (
            <TogglePresentation
              presentation={presentation}
              onTogglePresentation={onTogglePresentation}
              fullPageHref={fullPageHref}
              inMenu={false}
              disabled={navigation?.isNavigating}
            />
          )}
          {page ? (
            onReturn && (
              <RecordToolbarButton
                data-testid="record-close"
                label={messages.common.close}
                onClick={onReturn}
              >
                <X aria-hidden />
              </RecordToolbarButton>
            )
          ) : (
            <DialogClose asChild>
              <RecordToolbarButton label={messages.common.close}>
                <X aria-hidden />
              </RecordToolbarButton>
            </DialogClose>
          )}
        </div>
      </header>
    </TooltipProvider>
  );
}
